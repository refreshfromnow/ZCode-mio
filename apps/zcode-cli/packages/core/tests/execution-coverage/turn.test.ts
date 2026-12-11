import { describe, expect, it, vi } from "vitest";
import {
  HookEventName,
  createMessageId,
  createPartId,
  createRootTraceContext,
  createSessionId,
  formatGoalCompletionVerificationPrompt,
  formatGoalContinuationPrompt,
  type ModelRequest,
  type ModelResult,
  type SessionGoal,
} from "@zcode/contracts";
import * as coverageAnalysis from "@zcode/shared/execution-coverage";
import type { AgentRuntimeConfig, AgentRuntimeDeps } from "../../src/runtime/types.js";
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
const COVERAGE_REQUEST = "Review API coverage for https://api.example.test/v1/unverified";
const MAX_COVERAGE_REVIEW_CONTINUATIONS = 5;
const selection = { providerId: "test", modelId: "model" };

function textResult(text: string): ModelResult {
  return { finishReason: "stop", text, usage: {} };
}

function createCoverageRuntime(options: {
  responses: readonly ModelResult[];
  executionCoverage?: AgentRuntimeConfig["executionCoverage"];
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
      executionCoverage: options.executionCoverage,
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

function installActiveCoverageGoal(
  store: ReturnType<typeof createRecordingMessageStore>,
  sessionId: ReturnType<typeof createSessionId>,
  objective: string,
): SessionGoal {
  const goal = {
    sessionID: sessionId,
    targetID: "active-coverage-goal",
    objective,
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
  return goal;
}

async function persistCoverageText(
  store: ReturnType<typeof createRecordingMessageStore>,
  sessionId: ReturnType<typeof createSessionId>,
  id: string,
  text: string,
): Promise<void> {
  const messageId = createMessageId(id);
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
    type: "text",
    text,
  });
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
  it("runs only native goal verification when execution coverage starts disabled", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId();
    const goal = installActiveCoverageGoal(store, sessionId, `/goal ${COVERAGE_REQUEST}`);
    const analyzeCoverage = vi.spyOn(coverageAnalysis, "analyzeExecutionCoverage");
    const updateTargetStatus = vi.fn(async () => ({ ...goal, status: "complete" as const }));
    Object.assign(store, { updateTargetStatus });
    const { requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      executionCoverage: { enabled: false },
      responses: [
        textResult("[Intent: Confirm the recorded result.]"),
        textResult(JSON.stringify({ passed: true, reason: "Reviewed the records", nextAction: "" })),
      ],
    });

    await runtime.executeTurn(goal.objective);
    expect(requests).toHaveLength(1);
    expect(coverageNotices(store)).toHaveLength(0);
    expect(await runtime.continueActiveTargetIfIdle({ verifyBeforeContinue: true })).toBeNull();

    expect(requests).toHaveLength(2);
    expect(requestText(requests[1]!.messages.slice(-1))).toBe(
      formatGoalCompletionVerificationPrompt(goal),
    );
    expect(updateTargetStatus).toHaveBeenCalledWith({ sessionID: sessionId, status: "complete" });
    expect(analyzeCoverage).not.toHaveBeenCalled();
    analyzeCoverage.mockRestore();
  });

  it("restores coverage continuation in the same session after a runtime toggle", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId();
    const goal = installActiveCoverageGoal(store, sessionId, `/goal ${COVERAGE_REQUEST}`);
    const intent = "Confirm the recorded result.";
    const { requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      responses: [
        textResult(`[Intent: ${intent}]`),
        textResult("The result still needs review."),
        textResult("The result still needs review."),
      ],
      onRequest: (_request, index, runtime) => {
        if (index === 0) runtime.setExecutionCoverageEnabled(false);
      },
    });

    await runtime.executeTurn(goal.objective);
    expect(requests).toHaveLength(1);
    expect(coverageNotices(store)).toHaveLength(0);
    runtime.setExecutionCoverageEnabled(true);
    await runtime.executeTurn(goal.objective);
    expect(requests).toHaveLength(3);
    expect(coverageNotices(store)).toHaveLength(1);
  });

  it("stops after one unchanged active /goal continuation while keeping tools available", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-active-goal-deduplicated-targets");
    const goal = installActiveCoverageGoal(store, sessionId, `/goal ${COVERAGE_REQUEST}`);
    const intent = "Confirm the expected result for the requested route.";
    const { localToolExecutions, requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      responses: [
        textResult(`[Intent: ${intent}]`),
        textResult(`[Fact: An additional observation was recorded.]\n[Intent: ${intent}]`),
      ],
    });

    await runtime.executeTurn(goal.objective);

    expect(requests).toHaveLength(2);
    expect(requests[0]!.tools?.length).toBeGreaterThan(0);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    expect(remainingCounts(requestText(requests[1]!.messages)).at(-1)).toBe("4");

    const notices = coverageNotices(store);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.semantics.source).toBe(COVERAGE_GAP_SOURCE);
    const bodies = notices.map((message: any) => noticeText(store, message));
    expect(bodies.map((body) => remainingCounts(body).at(-1))).toEqual(["4"]);
    expect(bodies[0]).toContain("Remaining coverage continuations: 4");
    expect(bodies[0]).toContain(intent);
    expect(bodies[0]).toContain("available tools");
    expect(bodies[0]).not.toContain("in text only");
    expect(localToolExecutions()).toBe(0);
  });

  it("progressively closes multiple intents while other gaps remain, bounded to five continuations", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-active-goal-five-reviews");
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "/goal Review the recorded API coverage questions.",
    );
    const intents = [
      "Verify page boundary behavior.",
      "Confirm authentication failure behavior.",
      "Check the empty result behavior.",
      "Review the response content type.",
      "Confirm pagination metadata.",
    ];
    const { requests, runtime } = createCoverageRuntime({
      sessionId,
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

    await runtime.executeTurn(goal.objective);

    expect(requests).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS + 1);
    for (const request of requests) expect(request.tools?.length).toBeGreaterThan(0);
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
      goal.objective,
      createRootTraceContext({ sessionId }),
    );
    expect(finalReport?.openIntents).toEqual([]);
    expect(finalReport?.hasGaps).toBe(false);
  });

  it("keeps the five-continuation per-turn cap after a user steer", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-active-goal-five-cap-after-steer");
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "/goal Review the recorded API coverage questions.",
    );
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
      sessionId,
      store,
      onRequest: async (_request, requestIndex, currentRuntime) => {
        if (requestIndex !== 1) return;
        steerResult = await currentRuntime.steerTurn({
          input: "Continue the existing API coverage review.",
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

    await runtime.executeTurn(goal.objective);

    expect(steerResult?.kind).toBe("queued");
    expect(requests).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS + 2);
    for (const request of requests) expect(request.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS);
    expect(
      notices.map((message: any) => remainingCounts(noticeText(store, message)).at(-1)),
    ).toEqual(["4", "3", "2", "1", "0"]);
    expect(localToolExecutions()).toBe(0);
  });

  it("does not start a coverage review for a non-goal request without a session store", async () => {
    const { requests, runtime } = createCoverageRuntime({
      responses: [textResult("The requested summary is complete.")],
    });

    await runtime.executeTurn("Review API coverage for https://api.example.co.uk");

    expect(requests).toHaveLength(1);
    expect(requests[0]!.tools?.length).toBeGreaterThan(0);
  });

  it("ends an ordinary URL request without reading coverage records or adding a continuation", async () => {
    const store = createRecordingMessageStore();
    let coverageReportReads = 0;
    const readMessages = store.messages.bind(store);
    Object.assign(store, {
      async messages() {
        if (new Error().stack?.includes("coverage-self-check")) coverageReportReads += 1;
        return readMessages();
      },
    });
    const { requests, runtime } = createCoverageRuntime({
      store,
      responses: [textResult("The requested coverage summary is complete.")],
    });

    await runtime.executeTurn(COVERAGE_REQUEST);

    expect(requests).toHaveLength(1);
    expect(requests[0]!.tools?.length).toBeGreaterThan(0);
    expect(coverageNotices(store)).toEqual([]);
    expect(coverageReportReads).toBe(0);
  });

  it("uses the stored objective to scope a model-only goal continuation", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-goal-continuation-verifier-url");
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "Review API coverage for https://goal.example.test.",
    );
    const intent = "Verify the saved result for https://goal.example.test/v1/items.";
    await persistCoverageText(
      store,
      sessionId,
      "coverage-goal-continuation-history",
      `[Fact: A result for the requested route was saved.]\n[Intent: ${intent}]`,
    );
    const verifierUrl = "https://verifier.example.net";
    const continuation = wrapSystemReminderForSource(
      "target_continuation",
      formatGoalContinuationPrompt(goal, {
        reason: "Review the saved records for this goal.",
        nextAction: `Summarize the existing material related to ${verifierUrl}.`,
      }),
    );
    const { localToolExecutions, requests, runtime } = createCoverageRuntime({
      sessionId,
      store,
      responses: [
        textResult("The saved record leaves one question open."),
        textResult("The saved material answers the user's request."),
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
    expect(summary).toContain(intent);
    expect(summary).not.toContain("verifier.example.net");
    expect(summary).not.toContain("in text only");
    expect(summary).toContain("available tools");
    expect(summary).toContain("Remaining coverage continuations: 4");
    expect(localToolExecutions()).toBe(0);
  });

  it("retains tools in an active /goal continuation to verify high-value leads and skip low-value routes", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-active-goal-tool-continuation");
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "/goal Audit https://goal.example.test for admin privilege escalation.",
    );
    await persistCoverageText(
      store,
      sessionId,
      "coverage-active-goal-discovered-routes",
      "Extracted from JS chunk: GET https://goal.example.test/v1/admin/export and GET https://goal.example.test/v1/health",
    );
    const { requests, runtime, webFetchExecutions } = createCoverageRuntime({
      sessionId,
      store,
      mockWebFetch: () => JSON.stringify({ statusCode: 403, body: { error: "forbidden" } }),
      responses: [
        textResult("Initial summary before gap check."),
        {
          finishReason: "tool-calls",
          text: "",
          toolCalls: [
            {
              id: "goal-verify-admin-export",
              name: "WebFetch",
              input: { url: "https://goal.example.test/v1/admin/export" },
            },
          ],
          usage: {},
        },
        textResult(
          "Verified /v1/admin/export returns 403.\n[Fact: 跳过 /v1/health：静态健康检查，与权限提升目标无关]",
        ),
      ],
    });

    await runtime.executeTurn(goal.objective);

    expect(webFetchExecutions()).toBe(1);
    expect(requests).toHaveLength(3);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(1);
    expect(noticeText(store, notices[0]!)).toContain("/v1/admin/export");

    const finalReport = await readExecutionCoverage(
      runtime as never,
      goal.objective,
      createRootTraceContext({ sessionId }),
      goal,
    );
    expect(finalReport?.hasGaps).toBe(false);
    expect(finalReport?.businessLines[0]?.domains[0]?.endpoints).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/v1/admin/export", tested: true }),
        expect.objectContaining({ path: "/v1/health", tested: false, skipped: true }),
      ]),
    );
  });

  it("caps active /goal gap-filling continuations at five per turn while keeping tools enabled", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-active-goal-five-cap");
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "/goal Review the saved coverage questions.",
    );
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
    expect(requests).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS + 2);
    for (const request of requests) expect(request.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(MAX_COVERAGE_REVIEW_CONTINUATIONS);
    expect(
      notices.map((message: any) => remainingCounts(noticeText(store, message)).at(-1)),
    ).toEqual(["4", "3", "2", "1", "0"]);
  });

  it("ends early when a report-only goal's last open intent is concluded", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-report-only-goal");
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "/goal Review the recorded coverage questions.",
    );
    const intent = "Explain which result remains unknown.";
    await persistCoverageText(
      store,
      sessionId,
      "coverage-report-only-existing-intent",
      `[Intent: ${intent}]`,
    );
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
    expect(requests[0]!.tools?.length).toBeGreaterThan(0);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    const notices = coverageNotices(store);
    expect(notices).toHaveLength(1);
    const reminder = noticeText(store, notices[0]!);
    expect(reminder).toContain("Remaining coverage continuations: 4");
    expect(reminder).not.toContain("in text only");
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
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "/goal Review the saved API records for https://api.example.test.",
    );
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

    await runtime.executeTurn(goal.objective);

    expect(requests).toHaveLength(2);
    expect(requests[1]!.tools?.length).toBeGreaterThan(0);
    const firstReviewPrompt = requestText(requests[1]!.messages);
    expect(firstReviewPrompt).toContain("/persisted-native");
    expect(firstReviewPrompt).not.toContain("/abandoned-branch");
  });

  it("runs the Stop hook continuation before the active goal's coverage continuation", async () => {
    const store = createRecordingMessageStore();
    const sessionId = createSessionId("coverage-stop-hook-active-goal");
    const goal = installActiveCoverageGoal(
      store,
      sessionId,
      "/goal Review the recorded coverage question.",
    );
    const intent = "Explain the result recorded in the session.";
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
      sessionId,
      hookRunner,
      store,
      responses: [
        textResult(`[Intent: ${intent}]`),
        textResult("The Stop hook continuation is complete."),
        textResult(`[Concluded: ${intent}]`),
      ],
    });

    await runtime.executeTurn(goal.objective);

    expect(stopHookCalls).toBe(3);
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
    expect(requests[2]!.tools?.length).toBeGreaterThan(0);
    expect(coverageNotices(store)).toHaveLength(1);
  });
});
