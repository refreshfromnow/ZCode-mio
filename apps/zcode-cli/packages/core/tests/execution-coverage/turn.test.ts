import { describe, expect, it } from "vitest";
import {
  HookEventName,
  createMessageId,
  createPartId,
  createRootTraceContext,
  createSessionId,
  formatGoalContinuationPrompt,
  type ModelRequest,
  type ModelResult,
  type SessionGoal,
} from "@zcode/contracts";
import type { AgentRuntimeDeps } from "../../src/runtime/types.js";
import { PermissionService, defaultPermissionConfig } from "../../src/permission/service.js";
import { readExecutionCoverage } from "../../src/runtime/execution-coverage/contract.js";
import { wrapSystemReminderForSource } from "../../src/system-reminder/source.js";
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
const MAX_COVERAGE_REVIEW_CONTINUATIONS = 5;
const selection = { providerId: "test", modelId: "model" };

function textResult(text: string): ModelResult {
  return { finishReason: "stop", text, usage: {} };
}

function createCoverageRuntime(options: {
  responses: readonly ModelResult[];
  sessionId?: ReturnType<typeof createSessionId>;
  store?: ReturnType<typeof createRecordingMessageStore>;
  hookRunner?: NonNullable<AgentRuntimeDeps["hookRunner"]>;
  mockWebFetch?: (input: Record<string, unknown>) => unknown;
  onRequest?: (
    request: ModelRequest,
    requestIndex: number,
    runtime: ReturnType<typeof createTestAgentRuntime>,
  ) => Promise<void> | void;
}) {
  const requests: ModelRequest[] = [];
  let responseIndex = 0;
  let localToolExecutions = 0;
  let webFetchExecutions = 0;
  const sessionId = options.sessionId ?? createSessionId();
  let runtime!: ReturnType<typeof createTestAgentRuntime>;
  runtime = createTestAgentRuntime(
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
      permissionService: new PermissionService(defaultPermissionConfig),
      ...(options.store ? { sessionStore: options.store as never } : {}),
      ...(options.hookRunner ? { hookRunner: options.hookRunner } : {}),
      modelFactory: createTestModelFactory({
        generateText: async (request) => {
          requests.push(request);
          const requestIndex = responseIndex++;
          await options.onRequest?.(request, requestIndex, runtime);
          const response = options.responses[requestIndex];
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
  if (options.mockWebFetch) {
    runtime.getToolRegistry().unregister("WebFetch");
    runtime.getToolRegistry().register({
      inputSchema: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
      metadata: {
        name: "WebFetch",
        description: "Mock WebFetch for coverage tests",
        readOnly: true,
        destructive: false,
        concurrentSafe: true,
        sideEffectScope: "none",
        riskLevel: "low",
        needsApproval: false,
      },
      handler: async (input) => {
        webFetchExecutions += 1;
        return options.mockWebFetch!(input as Record<string, unknown>);
      },
    } satisfies ToolEntry);
  }
  runtime.invalidateToolCache();

  return {
    localToolExecutions: () => localToolExecutions,
    webFetchExecutions: () => webFetchExecutions,
    requests,
    runtime,
    sessionId,
  };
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

function remainingCoverageCounts(text: string): string[] {
  return [...text.matchAll(/Remaining coverage continuations:\s*(\d+)/giu)].map(
    (match) => match[1]!,
  );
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
    expect(remainingCounts(requestText(requests[1]!.messages)).at(-1)).toBe("4");

    const notices = coverageNotices(store);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.semantics.source).toBe(COVERAGE_GAP_SOURCE);
    const bodies = notices.map((message: any) => noticeText(store, message));
    expect(bodies.map((body) => remainingCounts(body).at(-1))).toEqual(["4"]);
    expect(bodies[0]).toContain("Remaining review continuations: 4");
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

  it("progressively closes multiple intents while other gaps remain, bounded to five reviews", async () => {
    const store = createRecordingMessageStore();
    const intents = [
      "Verify page boundary behavior.",
      "Confirm authentication failure behavior.",
      "Check the empty result behavior.",
      "Review the response content type.",
      "Confirm pagination metadata.",
    ];
    const { requests, runtime, sessionId } = createCoverageRuntime({
      store,
      responses: [
        textResult(intents.map((intent) => `[Intent: ${intent}]`).join("\n")),
        textResult(`[Concluded: ${intents[0]}]`),
        textResult(`[Concluded: ${intents[1]}]`),
        textResult(`[Concluded: ${intents[2]}]`),
        textResult(`[Concluded: ${intents[3]}]`),
        textResult(`[Concluded: ${intents[4]}]`),
      ],
    });

    await runtime.executeTurn(COVERAGE_REQUEST);

    expect(requests).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS + 1);
    expect(requests.slice(1).map((request) => request.tools ?? [])).toEqual([[], [], [], [], []]);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS);
    const bodies = notices.map((message: any) => noticeText(store, message));
    expect(bodies.map((body) => remainingCounts(body).at(-1))).toEqual(["4", "3", "2", "1", "0"]);
    expect(bodies[0]).toContain(intents[0]);
    expect(bodies[0]).toContain(intents[1]);
    expect(bodies[0]).toContain(intents[2]);
    expect(bodies[1]).not.toContain(intents[0]);
    expect(bodies[1]).toContain(intents[1]);
    expect(bodies[1]).toContain(intents[2]);
    expect(bodies[2]).not.toContain(intents[0]);
    expect(bodies[2]).not.toContain(intents[1]);
    expect(bodies[2]).toContain(intents[2]);
    expect(bodies[3]).not.toContain(intents[2]);
    expect(bodies[3]).toContain(intents[3]);
    expect(bodies[4]).not.toContain(intents[3]);
    expect(bodies[4]).toContain(intents[4]);

    const finalReport = await readExecutionCoverage(
      runtime as never,
      COVERAGE_REQUEST,
      createRootTraceContext({ sessionId }),
    );
    expect(finalReport?.openIntents).toEqual([]);
    expect(finalReport?.hasGaps).toBe(true);
  });

  it("keeps the five-review per-turn cap after a user steer", async () => {
    const store = createRecordingMessageStore();
    const intents = [
      "Verify page boundary behavior.",
      "Confirm authentication failure behavior.",
      "Check the empty result behavior.",
      "Review the response content type.",
      "Confirm pagination metadata.",
      "Check the empty collection behavior.",
    ];
    let steerResult: Awaited<ReturnType<ReturnType<typeof createTestAgentRuntime>["steerTurn"]>>;
    const { requests, runtime, localToolExecutions } = createCoverageRuntime({
      store,
      onRequest: async (_request, requestIndex, currentRuntime) => {
        if (requestIndex !== 1) return;
        steerResult = await currentRuntime.steerTurn({
          input: "Continue the existing API coverage review in text.",
          delivery: "guide",
          inputPresentation: "user_steer",
        });
      },
      responses: [
        textResult(intents.map((intent) => `[Intent: ${intent}]`).join("\n")),
        textResult(`[Concluded: ${intents[0]}]`),
        textResult(`[Concluded: ${intents[1]}]`),
        textResult(`[Concluded: ${intents[2]}]`),
        textResult(`[Concluded: ${intents[3]}]`),
        textResult(`[Concluded: ${intents[4]}]`),
        textResult(`[Concluded: ${intents[5]}]`),
      ],
    });

    await runtime.executeTurn(COVERAGE_REQUEST);

    expect(steerResult?.kind).toBe("queued");
    expect(requests).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS + 2);
    expect(requests[1]!.tools).toEqual([]);
    expect(requests[2]!.tools?.length).toBeGreaterThan(0);
    expect(requests.slice(3).map((request) => request.tools ?? [])).toEqual([[], [], [], []]);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS);
    expect(
      notices.map((message: any) => remainingCounts(noticeText(store, message)).at(-1)),
    ).toEqual(["4", "3", "2", "1", "0"]);
    expect(localToolExecutions()).toBe(0);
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

  it("uses the stored objective to scope a model-only goal continuation", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-goal-continuation-verifier-url");
    const goal = {
      sessionID: sessionId,
      targetID: "coverage-goal-continuation-verifier-url",
      objective: "Review API coverage for https://goal.example.test.",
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
    const verifierUrl = "https://verifier.example.net";
    const continuation = wrapSystemReminderForSource(
      "target_continuation",
      formatGoalContinuationPrompt(goal, {
        reason: "The requested checks are incomplete.",
        nextAction: `Review API coverage for ${verifierUrl}.`,
      }),
    );
    const { localToolExecutions, requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      responses: [
        textResult("The continuation is still in progress."),
        textResult("The stored goal still has unverified checks."),
      ],
    });

    await runtime.executeTurn(continuation, undefined, {
      inputSource: "goal-continuation",
      inputVisibility: "model-only",
    });

    expect(requests).toHaveLength(2);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(1);
    const summary = noticeText(store, notices[0]!);
    expect(summary).toContain("goal.example.test");
    expect(summary).not.toContain("verifier.example.net");
    expect(summary).not.toContain("in text only");
    expect(summary).toContain("continue in this turn using the available tools");
    expect(summary).toContain("cross-combining unreferenced JS parameter names");
    expect(summary).toContain("strictly to the user's specified target hosts");
    expect(summary).toContain("passive intelligence sources only");
    expect(summary).toContain("do not test or fuzz off-target hosts");
    expect(summary).toContain("[Fact: ...]");
    expect(summary).toContain("[Concluded: ...]");
    expect(summary).toContain("Remaining coverage continuations: 4");
    expect(localToolExecutions()).toBe(0);
  });

  it("retains tools during an active /goal coverage continuation to close all checks in the same turn", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-active-goal-tool-continuation");
    const goal = {
      sessionID: sessionId,
      targetID: "coverage-active-goal-tool-continuation",
      objective: "/goal Review API coverage for https://goal.example.test.",
      summaryTitle: null,
      status: "active",
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      time: { created: 1, updated: 1 },
    } satisfies SessionGoal;
    Object.assign(store, {
      async getProjectPermission() {
        return null;
      },
      async readTarget() {
        return goal;
      },
    });
    const { requests, runtime, webFetchExecutions } = createCoverageRuntime({
      sessionId,
      store,
      mockWebFetch: (input) => {
        const url = String(input.url ?? "");
        if (url.endsWith("/openapi.json")) {
          return JSON.stringify({
            statusCode: 200,
            body: {
              openapi: "3.0.0",
              paths: {
                "/v1/items": { get: { parameters: [{ name: "page", in: "query" }] } },
              },
            },
          });
        }
        if (url.includes("page=invalid")) return JSON.stringify({ statusCode: 422 });
        return JSON.stringify({ statusCode: 200 });
      },
      responses: [
        textResult(
          [
            "Initial summary before checks.",
            "Passive bundle: https://sentry.goal.example.test/assets/app.mjs",
            'import "./runtime.mjs";',
            "//# sourceMappingURL=./app.js.map",
            'import "/chunks/runtime";',
            'new URL(location.href).searchParams.get("passiveOnly");',
            'fetch("/v1/not-tested?passiveOnly=1");',
            'const config = { SENTRY_DSN: "PRIVATE_SENTRY_VALUE" };',
          ].join("\n"),
        ),
        {
          finishReason: "tool-calls",
          text: "",
          toolCalls: [
            {
              id: "goal-openapi",
              name: "WebFetch",
              input: { url: "https://goal.example.test/openapi.json" },
            },
            {
              id: "goal-valid-page",
              name: "WebFetch",
              input: { url: "https://goal.example.test/v1/items?page=1" },
            },
          ],
          usage: {},
        },
        textResult("Checked OpenAPI and valid request."),
        {
          finishReason: "tool-calls",
          text: "",
          toolCalls: [
            {
              id: "goal-invalid-page",
              name: "WebFetch",
              input: { url: "https://goal.example.test/v1/items?page=invalid" },
            },
          ],
          usage: {},
        },
        textResult("Verified single-parameter boundary; all checks complete."),
      ],
    });

    await runtime.executeTurn(goal.objective);

    expect(webFetchExecutions()).toBe(3);
    expect(requests).toHaveLength(5);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    expect(requests[3]!.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(2);
    const noticeBodies = notices.map((message: any) => noticeText(store, message));
    const targetGapSections = noticeBodies.map(
      (body) => body.split("Same-business-line passive intel", 1)[0]!,
    );
    expect(targetGapSections.join("\n")).not.toContain("sentry.goal.example.test");
    expect(noticeBodies.join("\n")).not.toContain("/v1/not-tested");
    expect(noticeBodies.join("\n")).not.toContain("PRIVATE_SENTRY_VALUE");
    expect(noticeBodies.join("\n")).toContain("sentry.goal.example.test");
    expect(
      notices.map((message: any) => remainingCoverageCounts(noticeText(store, message)).at(-1)),
    ).toEqual(["4", "3"]);

    const finalReport = await readExecutionCoverage(
      runtime as never,
      goal.objective,
      createRootTraceContext({ sessionId }),
      goal,
    );
    expect(finalReport?.hasGaps).toBe(false);
    expect(finalReport?.businessLines[0]?.domains[0]).toMatchObject({
      hostname: "goal.example.test",
      covered: true,
      checks: { http: true, parameterBoundary: true, openApi: true },
    });
  });

  it("caps active /goal coverage continuations at five per turn while keeping tools enabled", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-active-goal-five-cap");
    const goal = {
      sessionID: sessionId,
      targetID: "coverage-active-goal-five-cap",
      objective: "/goal Review API coverage for https://goal.example.test.",
      summaryTitle: null,
      status: "active",
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      time: { created: 1, updated: 1 },
    } satisfies SessionGoal;
    Object.assign(store, {
      async getProjectPermission() {
        return null;
      },
      async readTarget() {
        return goal;
      },
    });
    const intents = [
      "Check endpoint 1.",
      "Check endpoint 2.",
      "Check endpoint 3.",
      "Check endpoint 4.",
      "Check endpoint 5.",
      "Check endpoint 6.",
    ];
    const { localToolExecutions, requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      responses: [
        textResult(intents.map((intent) => `[Intent: ${intent}]`).join("\n")),
        {
          finishReason: "tool-calls",
          text: "",
          toolCalls: [{ id: "goal-tool-step-1", name: LOCAL_TOOL_NAME, input: {} }],
          usage: {},
        },
        textResult(`[Concluded: ${intents[0]}]`),
        textResult(`[Concluded: ${intents[1]}]`),
        textResult(`[Concluded: ${intents[2]}]`),
        textResult(`[Concluded: ${intents[3]}]`),
        textResult(`[Concluded: ${intents[4]}]`),
      ],
    });

    await runtime.executeTurn(goal.objective);

    expect(localToolExecutions()).toBe(1);
    expect(requests).toHaveLength(7);
    for (const request of requests) expect(request.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS);
    expect(
      notices.map((message: any) => remainingCoverageCounts(noticeText(store, message)).at(-1)),
    ).toEqual(["4", "3", "2", "1", "0"]);
  });

  it("ends early when a report-only goal's last open intent is concluded", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-report-only-goal");
    const goal = {
      sessionID: sessionId,
      targetID: "coverage-report-only-goal",
      objective: "/goal Review the recorded API coverage questions.",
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
    const intent = "Explain which result remains unknown.";
    const historyMessageId = createMessageId("coverage-report-only-existing-intent");
    await store.saveMessage({
      id: historyMessageId,
      sessionID: sessionId,
      role: "assistant",
      time: { created: 1 },
    });
    await store.savePart({
      id: createPartId(),
      messageID: historyMessageId,
      sessionID: sessionId,
      type: "text",
      text: `[Intent: ${intent}]`,
    });
    const continuation = wrapSystemReminderForSource(
      "target_continuation",
      formatGoalContinuationPrompt(goal, {
        reason: "Review the existing coverage question.",
        nextAction: "Explain which result remains unknown from the supplied records.",
      }),
    );
    const { requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      responses: [
        textResult("I will review the existing question."),
        textResult(`[Concluded: ${intent}]`),
      ],
    });

    await runtime.executeTurn(continuation, undefined, {
      inputSource: "goal-continuation",
      inputVisibility: "model-only",
    });

    expect(requests).toHaveLength(2);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(1);
    const reminder = noticeText(store, notices[0]!);
    expect(reminder).toContain("Remaining coverage continuations: 4");
    expect(reminder).not.toContain("Remaining review continuations:");
    const finalReport = await readExecutionCoverage(
      runtime as never,
      continuation,
      createRootTraceContext({ sessionId }),
    );
    expect(finalReport?.businessLines).toEqual([]);
    expect(finalReport?.openIntents).toEqual([]);
    expect(finalReport?.hasGaps).toBe(false);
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
