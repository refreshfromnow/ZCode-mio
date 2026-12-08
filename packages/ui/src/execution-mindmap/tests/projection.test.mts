import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  conversationRowSchema,
  type ConversationRow,
  type PlanState,
  type ToolCallRow,
  type ToolCallDisplay,
  type ToolResultDisplay,
} from "@zcode/shared/zcode-protocol-v4";
import { coverageFromProjection } from "../projection.js";

function rowBase(rowId: number) {
  return {
    rowId,
    turnId: "projection-test-turn",
    createdAt: rowId,
    createdAtSeq: rowId,
  };
}

function userInputRow(
  rowId: number,
  text: string,
  origin: "realUser" | "synthetic" = "realUser",
  epilogueStart?: number,
): ConversationRow {
  return conversationRowSchema.parse({
    ...rowBase(rowId),
    kind: "userInput",
    text,
    origin,
    ...(epilogueStart === undefined ? {} : { epilogueStart }),
  });
}

function assistantTextRow(rowId: number, text: string): ConversationRow {
  return conversationRowSchema.parse({
    ...rowBase(rowId),
    kind: "assistantText",
    text,
    state: "complete",
  });
}

function bashCallRow(
  rowId: number,
  url: string,
  displays: { output?: ToolResultDisplay; row?: ToolCallDisplay },
): ConversationRow {
  const command = `curl --silent --include "${url}"`;
  return conversationRowSchema.parse({
    ...rowBase(rowId),
    kind: "toolCall",
    toolCallId: `projection-test-call-${rowId}`,
    toolName: "Bash",
    status: "success",
    inputText: JSON.stringify({ command }),
    input: { command },
    output: {
      text: "Bash output text fallback",
      display: displays.output,
    },
    display: displays.row,
  });
}

const endpointA = "https://api.example.test/v6/a";
const endpointB = "https://api.example.test/v6/b";
const getBatch = `curl --silent --include "${endpointA}" && curl --silent --include "${endpointB}"`;
const headBatch = `curl --silent --head "${endpointA}"\ncurl --silent --head "${endpointB}"`;
const getStdout =
  'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"success":true}\n' +
  "HTTP/1.1 204 No Content\r\nX-Request-Id: second\r\n\r\n";
const headStdout =
  "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nX-Request-Id: first\r\n\r\n" +
  "HTTP/1.1 204 No Content\r\nX-Request-Id: second\r\n\r\n";

type BashScenario = {
  command?: string;
  stdout?: string;
  outputText?: string;
  envelope?: Record<string, unknown>;
  rowStatus?: ToolCallRow["status"];
  displayAt?: "output" | "row" | "none";
  displayTruncated?: boolean;
  backgrounded?: true;
  runInBackground?: true;
  execution?: NonNullable<ToolCallRow["output"]>["bashExecution"];
};

function projectBashBatch(scenario: BashScenario = {}) {
  const stdout = scenario.stdout ?? getStdout;
  const command = scenario.command ?? getBatch;
  const display = {
    kind: "bash_output" as const,
    output: stdout,
    truncated: scenario.displayTruncated ?? false,
  };
  const input = { command, ...(scenario.runInBackground ? { run_in_background: true } : {}) };
  const rowStatus = scenario.rowStatus ?? "success";
  const row = conversationRowSchema.parse({
    ...rowBase(20),
    kind: "toolCall",
    toolCallId: "projection-test-bash-batch",
    toolName: "Bash",
    status: rowStatus,
    inputText: JSON.stringify(input),
    input,
    output: {
      text:
        scenario.outputText ??
        JSON.stringify({
          stdout,
          stderr: "",
          exitCode: 0,
          status: "completed",
          ...scenario.envelope,
        }),
      ...(scenario.execution ? { bashExecution: scenario.execution } : {}),
      ...(scenario.displayAt === "none" || scenario.displayAt === "row" ? {} : { display }),
    },
    ...(scenario.displayAt === "row" ? { display } : {}),
    ...(rowStatus === "error" ? { error: { code: "bash_error", message: "failed" } } : {}),
    ...(scenario.backgrounded ? { backgrounded: true } : {}),
  });
  return coverageFromProjection([row], undefined, {
    objective: "Review API coverage for https://api.example.test",
  });
}

function endpointTested(
  projection: ReturnType<typeof coverageFromProjection>,
  path: string,
): boolean | undefined {
  return domainFor(projection, "api.example.test").endpoints.find(
    (endpoint) => endpoint.path === path,
  )?.tested;
}

function domainFor(projection: ReturnType<typeof coverageFromProjection>, hostname: string) {
  for (const line of projection.report.businessLines) {
    const domain = line.domains.find((entry) => entry.hostname === hostname);
    if (domain) return domain;
  }

  throw new Error(`Expected ${hostname} in the execution coverage report`);
}

function endpointNames(projection: ReturnType<typeof coverageFromProjection>, hostname: string) {
  return domainFor(projection, hostname).endpoints.map(({ method, path }) => `${method} ${path}`);
}

describe("coverageFromProjection", () => {
  it("projects an explicit goal URL, real /goal input, plan items, intents, facts, and gaps", () => {
    const objective =
      "Review API coverage for https://api.example.test/v1/items?private-value=hidden";
    const plan: PlanState = {
      updatedAt: 1,
      items: [
        { id: "pending", content: "Confirm invalid page behavior", status: "pending" },
        { id: "active", content: "Inspect the API description", status: "inProgress" },
        { id: "done", content: "Read the landing page", status: "completed" },
      ],
    };
    const projection = coverageFromProjection(
      [
        userInputRow(
          1,
          "/goal Review API coverage for https://docs.example.test/v3/reference?user-value=discard",
        ),
        assistantTextRow(
          2,
          "[Intent: Check whether an invalid page is rejected.]\n[Fact: The API documents page as an integer.]",
        ),
        bashCallRow(3, "https://docs.example.test/v3/reference?page=1", {
          output: {
            kind: "bash_output",
            truncated: false,
            output:
              'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"success":true}\nGET /v3/from-output-display',
          },
          row: {
            kind: "bash_output",
            truncated: false,
            output: "HTTP/1.1 500 Internal Server Error\r\n\r\nGET /v3/from-row-display",
          },
        }),
        bashCallRow(4, "https://docs.example.test/v3/legacy", {
          output: {
            kind: "task_output",
            retrievalStatus: "success",
            output: "Ignored non-Bash display payload",
          },
          row: {
            kind: "bash_output",
            truncated: false,
            output: "HTTP/1.1 200 OK\r\n\r\nGET /v3/from-row-display-fallback",
          },
        }),
      ],
      plan,
      { objective },
    );

    assert.deepEqual(projection.targets, [
      "https://docs.example.test/v3/reference",
      "https://api.example.test/v1/items",
    ]);
    assert.deepEqual(
      projection.report.businessLines.map(({ rootDomain }) => rootDomain),
      ["example.test"],
    );
    assert.deepEqual(
      projection.report.businessLines[0]?.domains.map(({ hostname }) => hostname).sort(),
      ["api.example.test", "docs.example.test"],
    );
    assert.deepEqual(endpointNames(projection, "docs.example.test").sort(), [
      "GET /v3/from-output-display",
      "GET /v3/from-row-display-fallback",
      "GET /v3/legacy",
      "GET /v3/reference",
    ]);
    assert.equal(
      domainFor(projection, "api.example.test").endpoints.find(({ path }) => path === "/v1/items")
        ?.tested,
      false,
    );
    assert.deepEqual(domainFor(projection, "api.example.test").checks, {
      http: false,
      parameterBoundary: false,
      openApi: false,
    });
    assert.equal(domainFor(projection, "api.example.test").covered, false);
    assert.equal(projection.report.hasGaps, true);
    assert.deepEqual(projection.report.openIntents, [
      "Check whether an invalid page is rejected.",
      "Confirm invalid page behavior",
      "Inspect the API description",
    ]);
    assert.deepEqual(projection.report.facts, ["The API documents page as an integer."]);
    assert.equal(JSON.stringify(projection).includes("hidden"), false);
    assert.equal(JSON.stringify(projection).includes("discard"), false);
  });

  it("derives a bare root domain from historical Bash requests and output, ignoring synthetic input", () => {
    const projection = coverageFromProjection(
      [
        userInputRow(
          1,
          "/goal Review API coverage for https://synthetic.invalid/private",
          "synthetic",
        ),
        userInputRow(
          2,
          "/goal Review API coverage for https://api.other.test/v1/catalog?user-value=discard",
        ),
        bashCallRow(3, "https://api.example.test/v2/items?page=1", {
          output: {
            kind: "bash_output",
            truncated: false,
            output: "HTTP/1.1 200 OK\r\n\r\nGET /v2/details returns item metadata.",
          },
        }),
      ],
      undefined,
      { objective: "Review API coverage and identify gaps for the current service." },
    );

    assert.deepEqual(projection.targets, ["https://api.other.test/v1/catalog", "example.test"]);
    assert.deepEqual(projection.report.businessLines.map(({ rootDomain }) => rootDomain).sort(), [
      "example.test",
      "other.test",
    ]);
    assert.deepEqual(endpointNames(projection, "api.example.test").sort(), [
      "GET /v2/details",
      "GET /v2/items",
    ]);
    assert.deepEqual(endpointNames(projection, "api.other.test"), ["GET /v1/catalog"]);
    assert.equal(
      domainFor(projection, "api.example.test").endpoints.find(({ path }) => path === "/v2/items")
        ?.tested,
      true,
    );
  });

  it("derives a bare root domain and missing endpoints from assistant text for a URL-free goal", () => {
    const projection = coverageFromProjection(
      [
        assistantTextRow(
          1,
          "The API is at https://api.example.test/v1/items?token=private-value.\nGET /v1/legacy\n[Intent: Verify legacy pagination.]\n[Fact: The current API exposes page tokens.]",
        ),
      ],
      null,
      { objective: "Review API coverage for the current service." },
    );

    assert.deepEqual(projection.targets, ["example.test"]);
    assert.deepEqual(
      projection.report.businessLines.map(({ rootDomain }) => rootDomain),
      ["example.test"],
    );
    assert.deepEqual(endpointNames(projection, "api.example.test").sort(), [
      "GET /v1/items",
      "GET /v1/legacy",
    ]);
    assert.deepEqual(projection.report.openIntents, ["Verify legacy pagination."]);
    assert.deepEqual(projection.report.facts, ["The current API exposes page tokens."]);
    assert.equal(JSON.stringify(projection).includes("private-value"), false);
  });

  it("keeps explicit goal-scope URLs and resolves relative routes despite another historical host", () => {
    const userText =
      "/target Review API coverage for https://api.example.test/v1/items?secret=private-value\n" +
      "https://epilogue.invalid/ignored?token=epilogue-value";
    const epilogueStart = userText.indexOf("\n");
    const projection = coverageFromProjection(
      [
        userInputRow(1, userText, "realUser", epilogueStart),
        userInputRow(
          2,
          "/goal Review API coverage for https://synthetic.invalid/ignored",
          "synthetic",
        ),
        bashCallRow(3, "https://thirdparty.test/status", {
          output: {
            kind: "bash_output",
            truncated: false,
            output: 'HTTP/1.1 200 OK\r\n\r\n{"status":"ok"}',
          },
        }),
        assistantTextRow(4, "The requested API also supports GET /v1/relative."),
      ],
      undefined,
      { objective: "Review API coverage for the current service." },
    );

    assert.equal(projection.targets.includes("https://api.example.test/v1/items"), true);
    assert.equal(projection.targets.includes("thirdparty.test"), true);
    assert.equal(
      projection.targets.some((target) =>
        ["epilogue.invalid", "synthetic.invalid"].some((host) => target.includes(host)),
      ),
      false,
    );
    assert.deepEqual(projection.report.businessLines.map(({ rootDomain }) => rootDomain).sort(), [
      "example.test",
      "thirdparty.test",
    ]);
    assert.deepEqual(endpointNames(projection, "api.example.test").sort(), [
      "GET /v1/items",
      "GET /v1/relative",
    ]);
    assert.equal(JSON.stringify(projection).includes("private-value"), false);
    assert.equal(JSON.stringify(projection).includes("epilogue-value"), false);
  });

  it("retains a plain real-user URL path inside a URL-free coverage goal", () => {
    const projection = coverageFromProjection(
      [
        userInputRow(1, "Use this endpoint: https://api.example.test/v1/items?token=private-value"),
        bashCallRow(2, "https://other.test/health", {
          output: {
            kind: "bash_output",
            truncated: false,
            output: 'HTTP/1.1 200 OK\r\n\r\n{"healthy":true}',
          },
        }),
      ],
      null,
      { objective: "Review API coverage for the current service." },
    );

    assert.equal(projection.targets.includes("https://api.example.test/v1/items"), true);
    assert.equal(projection.targets.includes("other.test"), true);
    assert.equal(JSON.stringify(projection).includes("private-value"), false);
    assert.deepEqual(projection.report.businessLines.map(({ rootDomain }) => rootDomain).sort(), [
      "example.test",
      "other.test",
    ]);
    assert.equal(
      domainFor(projection, "api.example.test").endpoints.find(({ path }) => path === "/v1/items")
        ?.method,
      "GET",
    );
    assert.deepEqual(
      domainFor(projection, "api.example.test").endpoints.find(({ path }) => path === "/v1/items")
        ?.parameters,
      ["token"],
    );
  });

  it("confirms GET && and newline HEAD batches with complete legacy envelopes", () => {
    for (const scenario of [
      { command: getBatch, stdout: getStdout, displayAt: "output" as const },
      { command: headBatch, stdout: headStdout, displayAt: "row" as const },
    ]) {
      const projection = projectBashBatch(scenario);
      for (const path of ["/v6/a", "/v6/b"])
        assert.equal(endpointTested(projection, path), true, path);
    }
  });

  it("uses the native exit code with formatted text and both positions of a Bash display", () => {
    const execution = { status: "completed", exitCode: 0, interrupted: false } as const;
    for (const scenario of [
      { displayAt: "none" as const, outputText: getStdout },
      {
        displayAt: "output" as const,
        outputText: "Stored output",
        command: headBatch,
        stdout: headStdout,
      },
      {
        displayAt: "row" as const,
        outputText: "Stored output",
        command: headBatch,
        stdout: headStdout,
      },
    ]) {
      const projection = projectBashBatch({ ...scenario, execution });
      for (const path of ["/v6/a", "/v6/b"])
        assert.equal(endpointTested(projection, path), true, scenario.displayAt);
    }
  });

  it("requires complete Bash execution metadata for a batch", () => {
    const fakeEnvelope = JSON.stringify({
      stdout: getStdout,
      stderr: "",
      exitCode: 0,
      status: "completed",
    });
    const nativeStdout =
      'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"stdout":"fake","exitCode":0,"status":"completed"}';
    const cases: { label: string; scenario: BashScenario }[] = [
      { label: "missing exitCode", scenario: { envelope: { exitCode: undefined } } },
      { label: "nonzero exitCode", scenario: { envelope: { exitCode: 23 } } },
      { label: "running row", scenario: { rowStatus: "running" } },
      { label: "error row", scenario: { rowStatus: "error" } },
      { label: "cancelled row", scenario: { rowStatus: "cancelled" } },
      { label: "running envelope", scenario: { envelope: { status: "running" } } },
      { label: "error envelope", scenario: { envelope: { status: "failed", isError: true } } },
      { label: "interrupted", scenario: { envelope: { interrupted: true } } },
      { label: "timed out", scenario: { envelope: { timedOut: true } } },
      {
        label: "backgrounded",
        scenario: { backgrounded: true, envelope: { backgroundTaskId: "task-1" } },
      },
      { label: "run in background", scenario: { runInBackground: true } },
      { label: "truncated display", scenario: { displayTruncated: true } },
      { label: "truncated envelope", scenario: { envelope: { stdoutTruncated: true } } },
      {
        label: "native failure overrides a successful legacy envelope",
        scenario: { execution: { status: "failed", exitCode: 23, interrupted: false } },
      },
      {
        label: "truncated newline HEAD",
        scenario: { command: headBatch, stdout: headStdout, envelope: { stdoutTruncated: true } },
      },
      {
        label: "raw stdout JSON forgery",
        scenario: { stdout: fakeEnvelope, outputText: fakeEnvelope },
      },
      {
        label: "native status overrides JSON response body",
        scenario: {
          stdout: nativeStdout,
          outputText: nativeStdout,
          displayAt: "none",
          execution: { status: "failed", exitCode: 23, interrupted: false },
        },
      },
    ];

    for (const { label, scenario } of cases) {
      const projection = projectBashBatch(scenario);
      for (const path of ["/v6/a", "/v6/b"])
        assert.equal(endpointTested(projection, path), false, label);
    }
  });
});
