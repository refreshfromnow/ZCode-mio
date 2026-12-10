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
import { layoutTree } from "../layout.js";
import { buildMindmap, type MapNode } from "../tree.js";
import "./passive-projection.test.mts";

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

const testIntl = {
  formatMessage: ({ id }: { id: string }, values?: Record<string, string | number>) =>
    Object.entries(values ?? {}).reduce(
      (message, [key, value]) => message.replaceAll(`{${key}}`, String(value)),
      id,
    ),
};

function nodeById(root: MapNode, id: string): MapNode | undefined {
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const found = nodeById(child, id);
    if (found) return found;
  }
  return undefined;
}

describe("coverageFromProjection", () => {
  it("projects a primary goal and builds one prioritized asset tree with stable filters", () => {
    const objective = "Review API coverage for https://api.zeta.test/v1/items?page=1&token=hidden";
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
        bashCallRow(5, "https://docs.example.test/v3/app.js?orphan=1", {
          output: {
            kind: "bash_output",
            truncated: false,
            output: "HTTP/1.1 200 OK\r\n\r\n/* synthetic script fixture */",
          },
        }),
      ],
      plan,
      { objective },
    );

    assert.deepEqual(projection.targets, [
      "https://api.zeta.test/v1/items",
      "https://docs.example.test/v3/reference",
    ]);
    assert.deepEqual(
      projection.report.businessLines.map(({ rootDomain }) => rootDomain),
      ["example.test", "zeta.test"],
    );
    assert.deepEqual(
      projection.report.businessLines[0]?.domains.map(({ hostname }) => hostname).sort(),
      ["docs.example.test"],
    );
    assert.deepEqual(
      projection.report.businessLines[1]?.domains.map(({ hostname }) => hostname),
      ["api.zeta.test"],
    );
    assert.deepEqual(endpointNames(projection, "docs.example.test").sort(), [
      "GET /v3/from-output-display",
      "GET /v3/from-row-display-fallback",
      "GET /v3/legacy",
      "GET /v3/reference",
    ]);
    assert.deepEqual(
      domainFor(projection, "api.zeta.test").endpoints.map(
        ({ method, path, parameters, tested }) => ({ method, path, parameters, tested }),
      ),
      [{ method: "GET", path: "/v1/items", parameters: ["page", "token"], tested: false }],
    );
    assert.equal(domainFor(projection, "api.zeta.test").covered, false);
    assert.equal(projection.report.hasGaps, true);
    assert.deepEqual(projection.report.openIntents, [
      "Check whether an invalid page is rejected.",
      "Confirm invalid page behavior",
      "Inspect the API description",
    ]);
    assert.deepEqual(projection.report.facts, ["The API documents page as an integer."]);
    assert.equal(JSON.stringify(projection).includes("hidden"), false);
    assert.equal(JSON.stringify(projection).includes("discard"), false);

    const all = buildMindmap(projection, testIntl, "all");
    const gaps = buildMindmap(projection, testIntl, "gaps");
    const covered = buildMindmap(projection, testIntl, "covered");
    assert.deepEqual(
      all.tree.children?.map(({ id }) => id),
      ["domains", "intel", "intents", "facts"],
    );
    assert.equal(all.defaultExpanded.size, 0);
    const domains = nodeById(all.tree, "domains");
    assert.deepEqual(
      domains?.children?.map(({ label }) => label),
      ["zeta.test", "example.test"],
    );
    const docsDomainId = "domains/example.test/docs.example.test";
    const allDocsDomain = nodeById(all.tree, docsDomainId);
    const allEndpoints = allDocsDomain?.children?.filter(({ kind }) => kind === "endpoint") ?? [];
    const testedPositions = allEndpoints
      .map(({ subtitle }) =>
        subtitle?.includes("executionMindmap.untested") ? "untested" : "tested",
      )
      .map((status, index) => (status === "tested" ? index : -1))
      .filter((index) => index >= 0);
    const untestedPositions = allEndpoints
      .map(({ subtitle }) =>
        subtitle?.includes("executionMindmap.untested") ? "untested" : "tested",
      )
      .map((status, index) => (status === "untested" ? index : -1))
      .filter((index) => index >= 0);
    assert.ok(untestedPositions.length > 0);
    assert.ok(testedPositions.length > 0);
    assert.ok(Math.max(...untestedPositions) < Math.min(...testedPositions));
    assert.ok(
      allDocsDomain?.children?.some(
        ({ kind, label, children }) =>
          kind === "script" && label === "/v3/app.js" && children?.[0]?.label === "orphan",
      ),
    );

    const gapDocsDomain = nodeById(gaps.tree, docsDomainId);
    const coveredDocsDomain = nodeById(covered.tree, docsDomainId);
    assert.ok(gapDocsDomain?.children?.some(({ kind }) => kind === "script"));
    assert.equal(
      coveredDocsDomain?.children?.some(({ kind }) => kind === "script"),
      false,
    );
    assert.ok(
      gapDocsDomain?.children?.some(
        ({ kind, label }) => kind === "endpoint" && label === "GET /v3/from-output-display",
      ),
    );
    assert.equal(
      coveredDocsDomain?.children?.some(
        ({ kind, label }) => kind === "endpoint" && label === "GET /v3/from-output-display",
      ),
      false,
    );
    assert.ok(
      coveredDocsDomain?.children?.some(
        ({ kind, label }) => kind === "endpoint" && label === "GET /v3/reference",
      ),
    );
    assert.equal(nodeById(covered.tree, "domains/zeta.test/api.zeta.test"), undefined);
    assert.deepEqual(gaps.stats, all.stats);
    assert.deepEqual(covered.stats, all.stats);
    for (const result of [gaps, covered]) {
      assert.deepEqual(
        result.tree.children?.map(({ id }) => id),
        ["domains", "intel", "intents", "facts"],
      );
      assert.equal(result.defaultExpanded.size, 0);
      assert.deepEqual(
        nodeById(result.tree, "intents")?.children,
        nodeById(all.tree, "intents")?.children,
      );
      assert.deepEqual(
        nodeById(result.tree, "facts")?.children,
        nodeById(all.tree, "facts")?.children,
      );
    }
  });

  it("keeps the registrable domain from a real-user URL inside a generic goal", () => {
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

    assert.deepEqual(projection.targets, ["https://api.other.test/v1/catalog"]);
    assert.deepEqual(
      projection.report.businessLines.map(({ rootDomain }) => rootDomain),
      ["other.test"],
    );
    assert.equal(
      projection.report.businessLines.some(({ domains }) =>
        domains.some(({ hostname }) => hostname === "api.example.test"),
      ),
      false,
    );
    assert.deepEqual(endpointNames(projection, "api.other.test"), ["GET /v1/catalog"]);
  });

  it("keeps target-scoped counts and intel details stable across asset filters", () => {
    const secretValue = "SYNTHETIC_CONFIG_VALUE_MUST_NOT_RENDER";
    const projection = coverageFromProjection(
      [
        userInputRow(1, "Review https://api.example.test/v1/items?token=private-user-value"),
        assistantTextRow(
          2,
          "[Intent: identify configuration used by the site.] [Fact: The site exposes a runtime configuration script.]",
        ),
        bashCallRow(3, "https://api.example.test/v1/items?page=1", {
          output: {
            kind: "bash_output",
            truncated: false,
            output: "HTTP/1.1 200 OK\r\n\r\nGET /v1/items response",
          },
        }),
        bashCallRow(4, "https://static.example.test/runtime-config.js?tenant=fixture", {
          output: {
            kind: "bash_output",
            truncated: false,
            output:
              "HTTP/1.1 200 OK\r\n\r\n" +
              `window.RUNTIME_CONFIG = { API_BASE_URL: "https://api.example.test/v1", VITE_API_KEY: "${secretValue}" };`,
          },
        }),
        bashCallRow(5, "https://foreign.test/outside.js", {
          output: {
            kind: "bash_output",
            truncated: false,
            output: "HTTP/1.1 200 OK\r\n\r\nwindow.OUTSIDE = true;",
          },
        }),
        bashCallRow(6, "https://tn.gsp.example.test/v1/ping", {
          output: {
            kind: "bash_output",
            truncated: false,
            output: 'HTTP/1.1 200 OK\r\n\r\n{"ok":true}',
          },
        }),
      ],
      undefined,
      { objective: "Review API coverage for the current service." },
    );

    assert.deepEqual(projection.targets, ["https://api.example.test/v1/items"]);
    assert.deepEqual(
      projection.report.businessLines.map(({ rootDomain }) => rootDomain),
      ["example.test"],
    );
    const targetDomain = domainFor(projection, "api.example.test");
    const intelDomain = domainFor(projection, "static.example.test");
    assert.equal(targetDomain.role, "target");
    assert.equal(intelDomain.role, "intel");
    const intelScript = intelDomain.scripts.find(({ path }) => path === "/runtime-config.js");
    assert.ok(intelScript);
    assert.ok(intelScript.parameters.includes("tenant"));
    assert.ok(
      intelScript.intelClues?.includes("API_BASE_URL = https://api.example.test/v1"),
    );
    assert.ok(intelScript.intelClues?.includes(`VITE_API_KEY = ${secretValue}`));
    const testedItems = targetDomain.endpoints.find(({ path }) => path === "/v1/items");
    assert.ok(testedItems?.attempts?.length === 1);
    assert.equal(testedItems.attempts[0]?.tool, "Bash");
    assert.equal(testedItems.attempts[0]?.url, "https://api.example.test/v1/items?page=1");
    assert.equal(testedItems.attempts[0]?.status, 200);
    assert.ok(testedItems.attempts[0]?.command?.includes("curl --silent --include"));
    assert.ok(testedItems.attempts[0]?.responsePreview?.includes("GET /v1/items response"));
    assert.equal(projection.targets.join(",").includes("private-user-value"), false);

    const views = ["all", "gaps", "covered"] as const;
    const results = views.map((view) => buildMindmap(projection, testIntl, view));
    const all = results[0]!;
    assert.deepEqual(
      all.tree.children?.map(({ id }) => id),
      ["domains", "intel", "intents", "facts"],
    );
    assert.deepEqual(all.stats, {
      targets: 1,
      domains: 1,
      endpoints: 1,
      gaps: 1,
      intel: 1,
      intents: 1,
      facts: 1,
    });
    assert.equal(nodeById(all.tree, "intel")?.children?.[0]?.kind, "intel-domain");
    for (const result of results) {
      assert.equal(result.defaultExpanded.size, 0);
      assert.deepEqual(result.stats, all.stats);
      assert.deepEqual(
        result.tree.children?.map(({ id }) => id),
        ["domains", "intel", "intents", "facts"],
      );
      assert.deepEqual(
        nodeById(result.tree, "intel")?.children?.map(({ label }) => label),
        result === all ? ["static.example.test"] : [],
      );
      assert.deepEqual(
        nodeById(result.tree, "intents")?.children,
        nodeById(all.tree, "intents")?.children,
      );
      assert.deepEqual(
        nodeById(result.tree, "facts")?.children,
        nodeById(all.tree, "facts")?.children,
      );
    }

    const noIntel = coverageFromProjection(
      [userInputRow(1, "Review https://api.empty.test/v1/items")],
      undefined,
      { objective: "Review API coverage for the current service." },
    );
    for (const view of views) {
      const tree = buildMindmap(noIntel, testIntl, view);
      assert.equal(tree.defaultExpanded.size, 0);
      assert.deepEqual(nodeById(tree.tree, "intel")?.children, []);
      assert.equal(tree.stats.intel, 0);
    }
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

  it("scopes a generic goal to a real-user URL root and resolves its relative routes", () => {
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

    assert.deepEqual(projection.targets, ["https://api.example.test/v1/items"]);
    assert.equal(
      projection.targets.some((target) =>
        ["epilogue.invalid", "synthetic.invalid"].some((host) => target.includes(host)),
      ),
      false,
    );
    assert.deepEqual(
      projection.report.businessLines.map(({ rootDomain }) => rootDomain),
      ["example.test"],
    );
    assert.deepEqual(endpointNames(projection, "api.example.test").sort(), [
      "GET /v1/items",
      "GET /v1/relative",
    ]);
    assert.equal(JSON.stringify(projection).includes("private-value"), false);
    assert.equal(JSON.stringify(projection).includes("epilogue-value"), false);
  });

  it("does not add other historical roots when a generic goal has a real-user URL", () => {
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

    assert.deepEqual(projection.targets, ["https://api.example.test/v1/items"]);
    assert.equal(JSON.stringify(projection).includes("private-value"), false);
    assert.deepEqual(
      projection.report.businessLines.map(({ rootDomain }) => rootDomain),
      ["example.test"],
    );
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

  it("keeps a 10,000-endpoint mind map collapsed to its root cards", () => {
    const endpointCount = 10_000;
    const routes = Array.from(
      { length: endpointCount },
      (_, index) => `GET /api/generated/${index}`,
    ).join("\n");
    const projection = coverageFromProjection([assistantTextRow(1, routes)], undefined, {
      objective: "Review API coverage for https://api.large.test",
    });
    const domain = domainFor(projection, "api.large.test");
    assert.equal(domain.endpoints.length, endpointCount);

    const mindmap = buildMindmap(projection, testIntl);
    assert.equal(mindmap.defaultExpanded.size, 0);
    const collapsed = layoutTree(mindmap.tree, mindmap.defaultExpanded, false);
    assert.deepEqual(
      collapsed.nodes.map(({ node }) => node.id),
      ["root", "domains", "intel", "intents", "facts"],
    );

    const expandedDomains = layoutTree(mindmap.tree, new Set(["domains"]), false);
    assert.deepEqual(
      expandedDomains.nodes.map(({ node }) => node.id),
      ["root", "domains", "domains/large.test", "intel", "intents", "facts"],
    );
    assert.equal(
      expandedDomains.nodes.some(({ node }) => node.kind === "endpoint"),
      false,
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
