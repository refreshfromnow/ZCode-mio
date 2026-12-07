import { describe, expect, it } from "vitest";
import {
  HookEventName,
  createMessageId,
  createPartId,
  createRootTraceContext,
  createSessionId,
  type ModelRequest,
  type ModelResult,
} from "@zcode/contracts";
import type { AgentRuntimeDeps } from "../../src/runtime/types.js";
import { readExecutionCoverage } from "../../src/runtime/execution-coverage/contract.js";
import type { ToolEntry } from "../../src/tool/types.js";
import {
  createRecordingMessageStore,
  requestText,
} from "../runtime-output-token-continuation-test-helpers.js";
import { createTestAgentRuntime } from "../test-agent-runtime.js";
import { createTestSessionEventStore } from "../test-event-store.js";
import { createTestModelFactory } from "../test-runtime-model.js";

const COVERAGE_GAP_SOURCE = "coverage_gap";
const LOCAL_TOOL_NAME = "CoverageLocalTool";
const COVERAGE_REQUEST = "Review API coverage for https://api.example.test";
const selection = { providerId: "test", modelId: "model" };

function textResult(text: string): ModelResult {
  return { finishReason: "stop", text, usage: {} };
}

function createCoverageRuntime(options: {
  responses: readonly ModelResult[];
  sessionId?: ReturnType<typeof createSessionId>;
  store?: ReturnType<typeof createRecordingMessageStore>;
  hookRunner?: NonNullable<AgentRuntimeDeps["hookRunner"]>;
}) {
  const requests: ModelRequest[] = [];
  let responseIndex = 0;
  let localToolExecutions = 0;
  const sessionId = options.sessionId ?? createSessionId();
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      compact: { enabled: false },
      mode: "yolo",
      modelSelection: selection,
      modelStreaming: "off",
      titleGeneration: { enabled: false },
    },
    {
      eventStore: createTestSessionEventStore(),
      ...(options.store ? { sessionStore: options.store as never } : {}),
      ...(options.hookRunner ? { hookRunner: options.hookRunner } : {}),
      modelFactory: createTestModelFactory({
        generateText: async (request) => {
          requests.push(request);
          const response = options.responses[responseIndex++];
          if (!response) throw new Error(`Unexpected model request ${responseIndex}`);
          return response;
        },
      }),
    },
  );

  runtime.getToolRegistry().register({
    inputSchema: {},
    metadata: {
      name: LOCAL_TOOL_NAME,
      description: "A harmless local test tool",
      readOnly: true,
      destructive: false,
      concurrentSafe: true,
      sideEffectScope: "none",
      riskLevel: "low",
      needsApproval: false,
    },
    handler: async () => {
      localToolExecutions += 1;
      return "local result";
    },
  } satisfies ToolEntry);
  runtime.invalidateToolCache();

  return { localToolExecutions: () => localToolExecutions, requests, runtime, sessionId };
}

function coverageNotices(store: ReturnType<typeof createRecordingMessageStore>) {
  return store.savedMessages.filter(
    (message: any) => message.semantics?.source === COVERAGE_GAP_SOURCE,
  );
}

function noticeText(
  store: ReturnType<typeof createRecordingMessageStore>,
  message: { id: string },
): string {
  const parts = store.savedParts.filter(
    (part: any) => part.messageID === message.id && part.type === "text",
  );
  expect(parts).toHaveLength(1);
  expect(parts[0]?.metadata?.runtimeMessage?.source).toBe(COVERAGE_GAP_SOURCE);
  return String(parts[0]?.text ?? "");
}

function remainingCounts(text: string): string[] {
  return [...text.matchAll(/Remaining review continuations:\s*(\d+)/giu)].map((match) => match[1]!);
}

async function persistFailedWebFetch(
  store: ReturnType<typeof createRecordingMessageStore>,
  sessionId: ReturnType<typeof createSessionId>,
  messageId: ReturnType<typeof createMessageId>,
  url: string,
): Promise<void> {
  await store.saveMessage({
    id: messageId,
    sessionID: sessionId,
    role: "assistant",
    time: { created: 1 },
  });
  await store.savePart({
    id: createPartId(),
    messageID: messageId,
    sessionID: sessionId,
    type: "tool",
    callID: `call-${messageId}`,
    tool: "WebFetch",
    state: {
      status: "error",
      input: { url },
      error: { name: "Error", message: "Recorded failure; no request was made" },
    },
  });
}

describe("execution coverage continuation in a runtime turn", () => {
  it("stops after one unchanged review, ignores hallucinated tools, then restores tools for the next user turn", async () => {
    const store = createRecordingMessageStore();
    const { localToolExecutions, requests, runtime } = createCoverageRuntime({
      store,
      responses: [
        textResult("The first review response is complete."),
        {
          finishReason: "tool-calls",
          text: "The records are unchanged; the same questions remain.",
          toolCalls: [{ id: "coverage-hallucinated-call", name: LOCAL_TOOL_NAME, input: {} }],
          usage: {},
        },
        textResult("Hello. This is the ordinary follow-up response."),
      ],
    });

    await runtime.executeTurn(COVERAGE_REQUEST);

    expect(requests).toHaveLength(2);
    expect(requests[1]!.tools).toEqual([]);
    expect(remainingCounts(requestText(requests[1]!.messages)).at(-1)).toBe("2");

    const notices = coverageNotices(store);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.semantics.source).toBe(COVERAGE_GAP_SOURCE);
    const bodies = notices.map((message: any) => noticeText(store, message));
    expect(bodies.map((body) => remainingCounts(body).at(-1))).toEqual(["2"]);
    expect(localToolExecutions()).toBe(0);
    expect(
      store.savedParts.filter((part: any) => part.type === "tool" && part.tool === LOCAL_TOOL_NAME),
    ).toEqual([]);

    await runtime.executeTurn("Say hello in one sentence.");

    expect(requests).toHaveLength(3);
    expect(requests[2]!.tools?.length).toBeGreaterThan(0);
    expect(coverageNotices(store)).toHaveLength(1);
    expect(localToolExecutions()).toBe(0);
  });

  it("progressively closes multiple intents while other gaps remain, bounded to three reviews", async () => {
    const store = createRecordingMessageStore();
    const intents = [
      "Verify page boundary behavior.",
      "Confirm authentication failure behavior.",
      "Check the empty result behavior.",
    ];
    const { requests, runtime, sessionId } = createCoverageRuntime({
      store,
      responses: [
        textResult(intents.map((intent) => `[Intent: ${intent}]`).join("\n")),
        textResult(`[Concluded: ${intents[0]}]`),
        textResult(`[Concluded: ${intents[1]}]`),
        textResult(`[Concluded: ${intents[2]}]`),
      ],
    });

    await runtime.executeTurn(COVERAGE_REQUEST);

    expect(requests).toHaveLength(4);
    expect(requests.slice(1).map((request) => request.tools ?? [])).toEqual([[], [], []]);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(3);
    const bodies = notices.map((message: any) => noticeText(store, message));
    expect(bodies.map((body) => remainingCounts(body).at(-1))).toEqual(["2", "1", "0"]);
    expect(bodies[0]).toContain(intents[0]);
    expect(bodies[0]).toContain(intents[1]);
    expect(bodies[0]).toContain(intents[2]);
    expect(bodies[1]).not.toContain(intents[0]);
    expect(bodies[1]).toContain(intents[1]);
    expect(bodies[1]).toContain(intents[2]);
    expect(bodies[2]).not.toContain(intents[0]);
    expect(bodies[2]).not.toContain(intents[1]);
    expect(bodies[2]).toContain(intents[2]);

    const finalReport = await readExecutionCoverage(
      runtime as never,
      COVERAGE_REQUEST,
      createRootTraceContext({ sessionId }),
    );
    expect(finalReport?.openIntents).toEqual([]);
    expect(finalReport?.hasGaps).toBe(true);
  });

  it("runs the bounded review path without a session store", async () => {
    const { requests, runtime } = createCoverageRuntime({
      responses: [
        textResult("The available records do not establish the API behavior."),
        textResult("The first text-only review is complete."),
      ],
    });

    await runtime.executeTurn("Review API coverage for https://api.example.co.uk");

    expect(requests).toHaveLength(2);
    expect(requests[1]!.tools).toEqual([]);
  });

  it("does not start a review for an ordinary question that contains a URL", async () => {
    const store = createRecordingMessageStore();
    const { requests, runtime } = createCoverageRuntime({
      store,
      responses: [textResult("The link points to API documentation.")],
    });

    await runtime.executeTurn(
      "What does this documentation URL look like? https://api.example.test/docs",
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]!.tools?.length).toBeGreaterThan(0);
    expect(coverageNotices(store)).toEqual([]);
  });

  it("uses persisted native WebFetch records outside borrowed memory and excludes an abandoned branch", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-persisted-native-branch");
    const keptCallId = createMessageId("coverage-kept-native-call");
    const abandonedCallId = createMessageId("coverage-abandoned-native-call");
    const abandonedCutId = createMessageId("coverage-abandoned-cut");
    await persistFailedWebFetch(
      store,
      sessionId,
      keptCallId,
      "https://api.example.test/persisted-native",
    );
    await persistFailedWebFetch(
      store,
      sessionId,
      abandonedCallId,
      "https://api.example.test/abandoned-branch",
    );
    await store.saveMessage({
      id: abandonedCutId,
      sessionID: sessionId,
      role: "assistant",
      time: { created: 3 },
    });

    const { requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      responses: [
        textResult("The initial review response is complete."),
        textResult("The persisted history still leaves questions open."),
      ],
    });
    await runtime.ensureSessionPersistedForExternalActivity("Persisted history coverage setup");
    await store.updateSession({
      id: sessionId,
      revert: {
        targetMessageID: keptCallId,
        keptMessageIDs: [keptCallId],
        branchCutAfterMessageID: abandonedCutId,
      },
    });
    const borrowedEntries = (
      runtime as unknown as {
        messageHistory: { borrowReadOnlyRuntimeEntries(): unknown[] };
      }
    ).messageHistory.borrowReadOnlyRuntimeEntries();
    expect(JSON.stringify(borrowedEntries)).not.toContain("persisted-native");

    await runtime.executeTurn("Review API coverage for https://api.example.test");

    expect(requests).toHaveLength(2);
    const firstReviewPrompt = requestText(requests[1]!.messages);
    expect(firstReviewPrompt).toContain("/persisted-native");
    expect(firstReviewPrompt).not.toContain("/abandoned-branch");
  });

  it("runs the existing Stop hook continuation before persisting coverage reminders", async () => {
    const store = createRecordingMessageStore();
    let stopHookCalls = 0;
    const hookRunner: NonNullable<AgentRuntimeDeps["hookRunner"]> = {
      async run(input) {
        if (input.hookEventName !== HookEventName.Stop) return { additionalContexts: [] };
        stopHookCalls += 1;
        return stopHookCalls === 1
          ? {
              additionalContexts: ["STOP_HOOK_PERSISTED_CONTEXT"],
              stopShouldContinue: true,
            }
          : { additionalContexts: [], stopShouldContinue: false };
      },
    };
    const { requests, runtime } = createCoverageRuntime({
      hookRunner,
      store,
      responses: [
        textResult("The initial review response is complete."),
        textResult("The Stop hook continuation is complete."),
        textResult("The same coverage gaps remain after the hook continuation."),
      ],
    });

    await runtime.executeTurn("Review API coverage for https://api.example.co.uk");

    expect(stopHookCalls).toBe(2);
    const hookMessageIndex = store.savedMessages.findIndex(
      (message: any) => message.semantics?.source === "hook_context",
    );
    const coverageMessageIndex = store.savedMessages.findIndex(
      (message: any) => message.semantics?.source === COVERAGE_GAP_SOURCE,
    );
    expect(hookMessageIndex).toBeGreaterThanOrEqual(0);
    expect(coverageMessageIndex).toBeGreaterThan(hookMessageIndex);
    expect(requestText(requests[2]!.messages)).toContain("STOP_HOOK_PERSISTED_CONTEXT");
    expect(requests).toHaveLength(3);
    expect(requests[2]!.tools).toEqual([]);
    expect(coverageNotices(store)).toHaveLength(1);
  });
});
