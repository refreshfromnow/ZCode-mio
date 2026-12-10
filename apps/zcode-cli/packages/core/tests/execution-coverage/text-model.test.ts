import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createMessageId,
  createPartId,
  createSessionId,
  type Model,
  type ModelEvent,
  type ModelRequest,
  type ModelResult,
} from "@zcode/contracts";
import { createSqliteSessionStore } from "../../../adapters/src/storage/session-store/sqlite-session-store.js";
import { describe, expect, it } from "vitest";
import { textOnlyCoverageModel } from "../../src/runtime/execution-coverage/contract.js";
import { createTestAgentRuntime } from "../test-agent-runtime.js";
import { createTestModelFactory, createTestRuntimeModel } from "../test-runtime-model.js";
import { createTestSessionEventStore } from "../test-event-store.js";

const readTool = {
  name: "ReadOnlyExample",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
} as const;

const simulatedToolResult: ModelResult = {
  text: "",
  finishReason: "tool-calls",
  usage: {},
  toolCalls: [{ id: "call-1", name: readTool.name, input: {} }],
  toolResults: [{ id: "call-1", name: readTool.name, input: {}, output: "simulated" }],
};

const toolAttemptEvents: ModelEvent[] = [
  { type: "start" },
  { type: "tool_input_start", id: "call-1", toolName: readTool.name },
  { type: "tool_input_delta", id: "call-1", delta: "{}" },
  { type: "tool_input_end", id: "call-1" },
  { type: "tool_call", toolCall: { id: "call-1", name: readTool.name, input: {} } },
  {
    type: "provider_tool_result",
    toolCallId: "call-1",
    toolName: readTool.name,
    output: "simulated",
    isError: false,
  },
  { type: "text_start", id: "text-1" },
  { type: "text_delta", id: "text-1", text: "Coverage summary." },
  { type: "text_end", id: "text-1" },
  { type: "finish", finishReason: "tool-calls", usage: {} },
];

function makeModelRecorder(
  streamEvents: readonly ModelEvent[] = toolAttemptEvents,
  generateResult: ModelResult = simulatedToolResult,
) {
  const generateRequests: ModelRequest[] = [];
  const streamRequests: ModelRequest[] = [];

  const createModel = (options?: Model["options"]): Model => {
    const descriptor = createTestRuntimeModel({
      generateText: async () => generateResult,
      options,
    });

    return {
      ...descriptor,
      bind: (nextOptions) => createModel({ ...descriptor.options, ...nextOptions }),
      async generateText(request) {
        generateRequests.push(request);
        return generateResult;
      },
      async *streamText(request) {
        streamRequests.push(request);
        yield* streamEvents;
      },
    };
  };

  return { model: createModel(), generateRequests, streamRequests };
}

async function verifierRequestForObjective(
  objective: string,
  suffix: string,
  includeCoverageRecords = false,
): Promise<ModelRequest> {
  const root = await mkdtemp(join(tmpdir(), "zcode-coverage-goal-"));
  const store = await createSqliteSessionStore({ dbPath: join(root, "session.sqlite") });
  const sessionId = createSessionId(`coverage-goal-${suffix}`);
  const requests: ModelRequest[] = [];
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      modelStreaming: "off",
      titleGeneration: { enabled: false },
      workspacePath: root,
    },
    {
      eventStore: createTestSessionEventStore(),
      modelFactory: createTestModelFactory({
        async generateText(request) {
          requests.push(request);
          const isVerifier = JSON.stringify(request.messages).includes(
            "Verify whether the active session goal",
          );
          return {
            finishReason: "stop",
            text: isVerifier
              ? JSON.stringify({ passed: true, reason: "Read-only goal review complete." })
              : "The requested work has been reported.",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      }),
      sessionStore: store,
    },
  );

  try {
    await runtime.ensureSessionPersistedForExternalActivity(`/goal ${suffix}`);
    await store.setTarget({ sessionID: sessionId, objective });
    await runtime.executeTurn("The requested work has been reported.");
    if (includeCoverageRecords) {
      const records = [
        {
          url: "https://api.example.co.uk/v1/items?page=VALID_PAGE_VALUE",
          output: { statusCode: 200 },
        },
        {
          url: "https://api.example.co.uk/v1/items?page=INVALID_PAGE_VALUE",
          output: { statusCode: 422 },
        },
        {
          url: "https://www.example.co.uk/assets/app.js",
          output: {
            statusCode: 200,
            body: 'new URL(location.href).searchParams.get("page");\nnew URL(location.href).searchParams.get("filter");',
          },
        },
      ];
      for (const [index, record] of records.entries()) {
        const messageID = createMessageId(`${suffix}-coverage-record-${index}`);
        await store.saveMessage({
          id: messageID,
          sessionID: sessionId,
          role: "assistant",
          time: { created: Date.now() + index },
        });
        await store.savePart({
          id: createPartId(),
          messageID,
          sessionID: sessionId,
          type: "tool",
          callID: `${suffix}-coverage-call-${index}`,
          tool: "WebFetch",
          state: {
            status: "completed",
            input: { url: record.url },
            output: record.output,
            time: { start: Date.now() + index, end: Date.now() + index + 1 },
          },
        });
      }
    }
    await runtime.continueActiveTargetIfIdle({ verifyBeforeContinue: true });

    const request = requests.find((candidate) =>
      JSON.stringify(candidate.messages).includes("Verify whether the active session goal"),
    );
    if (!request) throw new Error("Expected a target completion verifier request");
    return request;
  } finally {
    await runtime.closeBrowserSession();
    store.close();
    await rm(root, { recursive: true, force: true });
  }
}

describe("textOnlyCoverageModel", () => {
  it("keeps the original tool-capable model intact and strips tool requests and results from its wrapper", async () => {
    const recorder = makeModelRecorder();
    const request: ModelRequest = {
      messages: [],
      tools: [readTool],
      toolSearchEnabled: true,
    };

    const originalResult = await recorder.model.generateText(request);
    expect(recorder.generateRequests[0]?.tools).toEqual([readTool]);
    expect(recorder.generateRequests[0]?.toolSearchEnabled).toBe(true);
    expect(originalResult.toolCalls).toEqual(simulatedToolResult.toolCalls);

    const wrapped = textOnlyCoverageModel(recorder.model);
    const wrappedResult = await wrapped.generateText(request);
    expect(recorder.generateRequests[1]).toMatchObject({ tools: [], toolSearchEnabled: false });
    expect(wrappedResult).toMatchObject({
      text: "",
      finishReason: "stop",
      toolCalls: [],
      toolResults: [],
    });

    const streamed = [];
    for await (const event of wrapped.streamText(request)) streamed.push(event);
    expect(recorder.streamRequests[0]).toMatchObject({ tools: [], toolSearchEnabled: false });
    expect(streamed.map((event) => event.type)).toEqual([
      "text_start",
      "text_delta",
      "text_end",
      "finish",
    ]);
    expect(streamed.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });

    const bound = wrapped.bind({ reasoningLevel: "high" });
    await bound.generateText(request);
    expect(recorder.generateRequests[2]).toMatchObject({ tools: [], toolSearchEnabled: false });
    for await (const event of bound.streamText(request)) streamed.push(event);
    expect(recorder.streamRequests[1]).toMatchObject({ tools: [], toolSearchEnabled: false });
    expect(streamed.slice(4).map((event) => event.type)).toEqual([
      "text_start",
      "text_delta",
      "text_end",
      "finish",
    ]);

    const failedRecorder = makeModelRecorder([
      { type: "tool_call", toolCall: { id: "call-1", name: readTool.name, input: {} } },
      { type: "error", error: new Error("simulated stream failure") },
    ]);
    const failedStream = [];
    for await (const event of textOnlyCoverageModel(failedRecorder.model).streamText(request)) {
      failedStream.push(event);
    }
    expect(failedStream.map((event) => event.type)).toEqual(["error"]);
  });

  it("uses the current gaps when a response contains tools but no text", async () => {
    const summary = "Unverified: /items";
    const recorder = makeModelRecorder([
      { type: "tool_call", toolCall: { id: "call-1", name: readTool.name, input: {} } },
      {
        type: "provider_tool_result",
        toolCallId: "call-1",
        toolName: readTool.name,
        output: "simulated",
        isError: false,
      },
      { type: "finish", finishReason: "tool-calls", usage: {} },
    ]);
    const wrapped = textOnlyCoverageModel(recorder.model, summary);
    const request: ModelRequest = { messages: [], tools: [readTool], toolSearchEnabled: true };

    const result = await wrapped.generateText(request);
    expect(result.text).toBe(summary);
    expect(result.finishReason).toBe("stop");
    expect(result.toolCalls).toEqual([]);
    expect(result.toolResults).toEqual([]);
    expect(recorder.generateRequests[0]).toMatchObject({ tools: [], toolSearchEnabled: false });

    const streamed = [];
    for await (const event of wrapped.streamText(request)) streamed.push(event);
    expect(
      streamed.flatMap((event) => (event.type === "text_delta" ? [event.text] : [])).join(""),
    ).toBe(summary);
    expect(streamed.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
    expect(recorder.streamRequests[0]).toMatchObject({ tools: [], toolSearchEnabled: false });
  });

  it.each([
    {
      label: "length finish reason",
      finishReason: "length",
      result: { text: "Partial verifier reply.", finishReason: "length", usage: {} },
      providerMetadata: undefined,
    },
    {
      label: "raw max_tokens finish reason",
      finishReason: "other",
      result: {
        text: "Partial verifier reply.",
        finishReason: "other",
        providerMetadata: { rawFinishReason: "max_tokens" },
        usage: {},
      },
      providerMetadata: { rawFinishReason: "max_tokens" },
    },
  ] as const)(
    "appends current gaps to truncated text and stops the model loop for $label",
    async (scenario) => {
      const summary = "Unverified: /items";
      const streamEvents: ModelEvent[] = [
        { type: "text_start", id: "text-1" },
        { type: "text_delta", id: "text-1", text: "Partial verifier reply." },
        { type: "text_end", id: "text-1" },
        {
          type: "finish",
          finishReason: scenario.finishReason,
          usage: {},
          ...(scenario.providerMetadata ? { providerMetadata: scenario.providerMetadata } : {}),
        },
      ];
      const recorder = makeModelRecorder(streamEvents, scenario.result);
      const wrapped = textOnlyCoverageModel(recorder.model, summary);

      const generated = await wrapped.generateText({ messages: [] });
      expect(generated.finishReason).toBe("stop");
      expect(generated.text.indexOf("Partial verifier reply.")).toBeGreaterThanOrEqual(0);
      expect(generated.text.indexOf(summary)).toBeGreaterThan(
        generated.text.indexOf("Partial verifier reply."),
      );

      const streamed = [];
      for await (const event of wrapped.streamText({ messages: [] })) streamed.push(event);
      const streamedText = streamed
        .flatMap((event) => (event.type === "text_delta" ? [event.text] : []))
        .join("");
      expect(streamedText.indexOf("Partial verifier reply.")).toBeGreaterThanOrEqual(0);
      expect(streamedText.indexOf(summary)).toBeGreaterThan(
        streamedText.indexOf("Partial verifier reply."),
      );
      expect(streamed.at(-1)).toMatchObject({ type: "finish", finishReason: "stop" });
    },
  );

  it("adds historical gaps to a read-only coverage goal verifier and omits them for unrelated goals", async () => {
    const coverageRequest = await verifierRequestForObjective(
      "Summarize the recorded API coverage for https://api.example.co.uk/v1/unobserved, https://www.example.co.uk/assets/app.js, and https://docs.example.co.uk/v1/guide. List any unknowns in those records.",
      "read-only-api-review",
      true,
    );
    const coveragePrompt = JSON.stringify(coverageRequest.messages);
    expect(coverageRequest.tools).toEqual([]);
    expect(coveragePrompt).toContain("Open items in the session records:");
    expect(coveragePrompt).toContain(
      "Judge completion against the user's actual /goal deliverable",
    );
    expect(coveragePrompt).toContain("do not treat clearing the execution mindmap as the goal");
    expect(coveragePrompt).toContain("reasoned [Fact: skipped <item>: <reason>]");
    expect(coveragePrompt).toContain("Report-only goals may identify unknowns.");
    expect(coveragePrompt).toContain(
      "Passive sibling hosts and clearly low-value static or unrelated routes do not require testing and cannot cause passed: false.",
    );
    expect(coveragePrompt).toContain(
      "Never direct testing of a passive sibling host in nextAction.",
    );
    expect(coveragePrompt).toContain(
      "name the highest-priority deliverable or target lead to verify next in nextAction",
    );
    expect(coveragePrompt).not.toContain("Evaluate HTTP connectivity");
    expect(coveragePrompt).not.toContain("route parameter boundary checks");
    expect(coveragePrompt).toContain("Pass only if");
    expect(coveragePrompt).toContain("api.example.co.uk");
    expect(coveragePrompt).toContain("www.example.co.uk");
    expect(coveragePrompt).toContain("docs.example.co.uk");
    expect(coveragePrompt).toContain("/v1/unobserved");
    expect(coveragePrompt).toContain("/assets/app.js");
    expect(coveragePrompt).toContain("filter");

    const unrelatedRequest = await verifierRequestForObjective(
      "Write a short poem about a rainy afternoon.",
      "unrelated-poem",
    );
    expect(JSON.stringify(unrelatedRequest.messages)).not.toContain(
      "Coverage gaps in the supplied records:",
    );
  });
});
