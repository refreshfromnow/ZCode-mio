import { describe, expect, it } from "vitest";
import {
  bashResultForHistory,
  createMessageId,
  createPartId,
  createRootTraceContext,
  createSessionId,
  type SessionGoal,
  type ToolResultDisplayPayload,
} from "@zcode/contracts";
import { createRuntimeToolResultEntry } from "../../src/agent/message-history.js";
import { completedToolPartMetadata } from "../../src/runtime/methods/tool-part-metadata.js";
import { readExecutionCoverage } from "../../src/runtime/execution-coverage/contract.js";
import type { ToolExecutionResult } from "../../src/runtime/deps.js";
import { createRecordingMessageStore } from "../runtime-output-token-continuation-test-helpers.js";
import { createTestAgentRuntime } from "../test-agent-runtime.js";
import { createTestSessionEventStore } from "../test-event-store.js";

const COVERAGE_REQUEST = "Review API coverage for https://api.example.test";
const SUCCESS_STDOUT =
  'HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{"success":true}';

describe("native Bash records in execution coverage", () => {
  it("uses completed metadata for two-request batches and excludes failed or truncated batches", async () => {
    const sessionId = createSessionId("coverage-native-bash-history");
    const store = createRecordingMessageStore();
    const runtime = createTestAgentRuntime(
      sessionId,
      {},
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: store as never,
      },
    );

    await saveBashRecord(store, sessionId, {
      name: "native-completed-json-content",
      command:
        'curl -sS "https://api.example.test/v1/completed-first" && curl -sS "https://api.example.test/v1/completed-last"',
      modelContent: '{"status":"failed","exitCode":17}',
      stdout: `${SUCCESS_STDOUT}\r\n${SUCCESS_STDOUT}`,
      execution: {
        status: "completed",
        exitCode: 0,
        interrupted: false,
      },
    });
    await saveBashRecord(store, sessionId, {
      name: "native-incomplete-batch",
      command:
        'curl -sS "https://api.example.test/v1/incomplete-first" && curl -sS "https://api.example.test/v1/incomplete-last"',
      modelContent: "The command completed successfully.",
      stdout: `${SUCCESS_STDOUT}\r\n${SUCCESS_STDOUT}`,
      execution: {
        status: "failed",
        exitCode: 7,
        interrupted: false,
      },
    });
    await saveBashRecord(store, sessionId, {
      name: "native-truncated-batch",
      command:
        'curl -sS "https://api.example.test/v1/truncated-first" && curl -sS "https://api.example.test/v1/truncated-last"',
      modelContent: '{"status":"completed","exitCode":0}',
      stdout: `${SUCCESS_STDOUT}\r\n${SUCCESS_STDOUT}`,
      displayTruncated: true,
      execution: {
        status: "completed",
        exitCode: 0,
        interrupted: false,
        stdoutTruncated: true,
      },
    });

    const report = await readExecutionCoverage(
      runtime as never,
      COVERAGE_REQUEST,
      createRootTraceContext({ sessionId }),
    );
    const endpoints = report?.businessLines.flatMap(({ domains }) =>
      domains.flatMap(({ endpoints: entries }) => entries),
    );

    expect(endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/v1/completed-first", tested: true }),
        expect.objectContaining({ path: "/v1/completed-last", tested: true }),
        expect.objectContaining({ path: "/v1/incomplete-first", tested: false }),
        expect.objectContaining({ path: "/v1/incomplete-last", tested: false }),
        expect.objectContaining({ path: "/v1/truncated-first", tested: false }),
        expect.objectContaining({ path: "/v1/truncated-last", tested: false }),
      ]),
    );
  });

  it("uses the same completed Bash metadata from in-memory runtime history", async () => {
    const sessionId = createSessionId("coverage-live-bash-history");
    const runtime = createTestAgentRuntime(
      sessionId,
      {},
      {
        eventStore: createTestSessionEventStore(),
      },
    );
    const toolCallId = "live-native-bash";
    const command =
      'curl -sS "https://api.example.test/v1/live-first" && curl -sS "https://api.example.test/v1/live-last"';
    const modelContent = '{"status":"failed","exitCode":19}';
    const bashResult = bashResultForHistory({
      bashExecution: {
        status: "completed",
        exitCode: 0,
        interrupted: false,
      },
      display: {
        kind: "bash_output",
        output: `${SUCCESS_STDOUT}\r\n${SUCCESS_STDOUT}`,
        truncated: false,
      },
    });

    runtime.messageHistory.addEntries([
      {
        message: {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: toolCallId,
              name: "Bash",
              input: { command },
            },
          ],
        },
      },
      createRuntimeToolResultEntry(toolCallId, "Bash", modelContent, false, undefined, bashResult),
    ]);

    const report = await readExecutionCoverage(
      runtime as never,
      COVERAGE_REQUEST,
      createRootTraceContext({ sessionId }),
    );
    const endpoints = report?.businessLines.flatMap(({ domains }) =>
      domains.flatMap(({ endpoints: entries }) => entries),
    );

    expect(endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/v1/live-first", tested: true }),
        expect.objectContaining({ path: "/v1/live-last", tested: true }),
      ]),
    );
  });

  it("uses the unified transcript view for active /goal coverage reads so Python and Bash probes match the UI mindmap", async () => {
    const sessionId = createSessionId("coverage-active-goal-transcript-parity");
    const store = createRecordingMessageStore();
    const goal = {
      sessionID: sessionId,
      targetID: "coverage-active-goal-transcript-parity",
      objective: "/goal Review API coverage for https://goal.example.test.",
      summaryTitle: null,
      status: "active",
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      time: { created: 1, updated: 1 },
    } satisfies SessionGoal;
    Object.assign(store, {
      async readTarget() {
        return goal;
      },
    });
    const runtime = createTestAgentRuntime(
      sessionId,
      {},
      {
        eventStore: createTestSessionEventStore(),
        sessionStore: store as never,
      },
    );

    await saveBashRecord(store, sessionId, {
      name: "goal-python-probe",
      command: [
        "python3 - <<'PY'",
        "import requests, urllib3",
        "urllib3.disable_warnings()",
        'for p in ["/v1/health", "/openapi.json"]:',
        '    r = requests.get("https://goal.example.test" + p, verify=False)',
        "    print(p, r.status_code)",
        "PY",
      ].join("\n"),
      modelContent: "/v1/health 200\n/openapi.json 404\n",
      stdout: "/v1/health 200\n/openapi.json 404\n",
      execution: {
        status: "completed",
        exitCode: 0,
        interrupted: false,
      },
    });
    await saveBashRecord(store, sessionId, {
      name: "goal-bash-loop-probe",
      command: [
        'BASE="https://goal.example.test"',
        "for route in /v1/rate-limited; do",
        '  curl -sS -o /dev/null -w "$route %{http_code}\\n" "$BASE$route"',
        "done",
      ].join("\n"),
      modelContent: "/v1/rate-limited 429\n",
      stdout: "/v1/rate-limited 429\n",
      execution: {
        status: "completed",
        exitCode: 0,
        interrupted: false,
      },
    });

    const report = await readExecutionCoverage(
      runtime as never,
      goal.objective,
      createRootTraceContext({ sessionId }),
      goal,
    );

    expect(report).toBeDefined();
    expect(report?.businessLines[0]?.domains[0]).toMatchObject({
      hostname: "goal.example.test",
      checks: { http: true, openApi: true, parameterBoundary: false },
    });
    expect(report?.businessLines[0]?.domains[0]?.endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/v1/health", tested: true }),
        expect.objectContaining({ path: "/openapi.json", tested: true }),
        expect.objectContaining({ path: "/v1/rate-limited", tested: true }),
      ]),
    );
    expect(report?.facts).toContain("GET goal.example.test/openapi.json -> HTTP 404");
    expect(report?.facts).toContain("GET goal.example.test/v1/rate-limited -> HTTP 429");
  });
});

async function saveBashRecord(
  store: ReturnType<typeof createRecordingMessageStore>,
  sessionId: ReturnType<typeof createSessionId>,
  record: {
    name: string;
    command: string;
    modelContent: string;
    stdout: string;
    displayTruncated?: boolean;
    execution: NonNullable<ToolExecutionResult["bashExecution"]>;
  },
): Promise<void> {
  const messageID = createMessageId(record.name);
  const toolCallId = `${record.name}-call`;
  await store.saveMessage({
    id: messageID,
    sessionID: sessionId,
    role: "assistant",
    time: { created: store.savedMessages.length + 1 },
  });

  const display: ToolResultDisplayPayload = {
    kind: "bash_output",
    output: record.stdout,
    truncated: record.displayTruncated ?? false,
  };
  const result = {
    toolCallId,
    toolName: "Bash",
    success: true,
    output: {
      ...record.execution,
      stdout: record.stdout,
      stderr: "",
    },
    modelContent: record.modelContent,
    display,
    bashExecution: record.execution,
    durationMs: 1,
    startedAt: new Date(0),
    completedAt: new Date(1),
  } satisfies ToolExecutionResult;

  await store.savePart({
    id: createPartId(),
    messageID,
    sessionID: sessionId,
    type: "tool",
    callID: toolCallId,
    tool: "Bash",
    state: {
      status: "completed",
      input: { command: record.command },
      output: record.modelContent,
      title: "Bash",
      metadata: completedToolPartMetadata(result),
      time: { start: result.startedAt.getTime(), end: result.completedAt.getTime() },
    },
  });
}
