import { afterEach, describe, expect, it, vi } from "vitest";
import { basename, dirname, join } from "node:path";
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import {
  SESSION_ENTRY_BUSINESS_MODELING_STATE,
  SessionEventType,
  createProjectId,
  createSessionId,
  type ModelRequest,
  type ModelResult,
  type SessionEntryInfo,
  type SessionGoal,
  type SessionStorePort,
} from "@zcode/contracts";
import * as coverageAnalysis from "@zcode/shared/execution-coverage";
import { BusinessModelStore } from "../../src/runtime/business-modeling/store.js";
import type { AgentRuntimeInternal } from "../../src/runtime/internal.js";
import type { AgentRuntimeConfig, AgentRuntimeDeps } from "../../src/runtime/types.js";
import { createRecordingMessageStore } from "../runtime-output-token-continuation-test-helpers.js";
import { createTestAgentRuntime } from "../test-agent-runtime.js";
import { createTestSessionEventStore } from "../test-event-store.js";
import { createTestModelFactory } from "../test-runtime-model.js";

const WORKSPACE_KEY = "workspace-shop";
const WORKSPACE_ROOT = "C:\\workspace\\shop";
const READ_TOOL = "api_model_read";
const WRITE_TOOLS = ["api_model_submit", "source_model_submit", "api_model_done"];
const TEMP_DIRECTORY_PREFIX = "zcode-business-modeling-runtime-";
const stores: BusinessModelStore[] = [];
const tempDirectories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirectories.splice(0)) removeTemporaryWorkspaceSafely(directory);
  vi.restoreAllMocks();
});

function createTemporaryWorkspace(): string {
  const directory = mkdtempSync(join(tmpdir(), TEMP_DIRECTORY_PREFIX));
  tempDirectories.push(directory);
  return directory;
}

function removeTemporaryWorkspaceSafely(directory: string): void {
  const resolvedTempRoot = realpathSync(tmpdir());
  const resolvedDirectory = realpathSync(directory);
  const sameParent =
    process.platform === "win32"
      ? dirname(resolvedDirectory).toLowerCase() === resolvedTempRoot.toLowerCase()
      : dirname(resolvedDirectory) === resolvedTempRoot;

  if (!sameParent || !basename(resolvedDirectory).startsWith(TEMP_DIRECTORY_PREFIX)) {
    throw new Error("Refusing to remove an unexpected business-modeling test directory.");
  }

  rmSync(resolvedDirectory, { recursive: true, force: true });
}

function newStore(): BusinessModelStore {
  const store = new BusinessModelStore(":memory:");
  stores.push(store);
  return store;
}

function openApiDocument() {
  return {
    openapi: "3.1.0",
    info: { title: "Shop API", version: "1.0.0" },
    paths: {
      "/orders": {
        get: {
          responses: { "200": { description: "Order list" } },
        },
      },
    },
  };
}

function createModelingRuntime(
  options: {
    sessionId?: ReturnType<typeof createSessionId>;
    store?: BusinessModelStore;
    enabled?: boolean;
    taskType?: AgentRuntimeConfig["taskType"];
    sessionStore?: SessionStorePort;
    modelFactory?: AgentRuntimeDeps["modelFactory"];
    workspaceRoot?: string;
  } = {},
) {
  const sessionId = options.sessionId ?? createSessionId("business-modeling-runtime");
  const store = options.store ?? newStore();
  const workspaceRoot = options.workspaceRoot ?? WORKSPACE_ROOT;
  const businessModeling = {
    workspaceKey: WORKSPACE_KEY,
    sessionTitle: "Shop session",
    ...(options.enabled === undefined ? {} : { enabled: options.enabled }),
  };
  const runtime = createTestAgentRuntime(
    sessionId,
    {
      mode: "yolo",
      workingDirectory: workspaceRoot,
      workspacePath: workspaceRoot,
      titleGeneration: { enabled: false },
      businessModeling,
      ...(options.taskType ? { taskType: options.taskType } : {}),
    },
    {
      eventStore: createTestSessionEventStore(),
      businessModelingStore: store,
      ...(options.sessionStore ? { sessionStore: options.sessionStore } : {}),
      ...(options.modelFactory ? { modelFactory: options.modelFactory } : {}),
    },
  );
  return { runtime, sessionId, store };
}

function businessModelTools(
  runtime: ReturnType<typeof createModelingRuntime>["runtime"],
): string[] {
  return runtime
    .getToolRegistry()
    .list()
    .filter((name) => [READ_TOOL, ...WRITE_TOOLS].includes(name));
}

async function callModelingTool(
  runtime: ReturnType<typeof createModelingRuntime>["runtime"],
  name: string,
  input: unknown,
): Promise<unknown> {
  const entry = runtime.getToolRegistry().get(name);
  if (!entry) throw new Error("Missing tool: " + name);
  return entry.handler(input, { signal: new AbortController().signal } as never);
}

function seedOpenModel(
  store: BusinessModelStore,
  sessionId: ReturnType<typeof createSessionId>,
): string {
  const outcome = store.submitApi(
    {
      workspaceKey: WORKSPACE_KEY,
      sessionId,
      sessionTitle: "Shop session",
      workingDirectory: WORKSPACE_ROOT,
    },
    null,
    { openapi: openApiDocument() },
  );
  if (!outcome.ok) throw new Error(outcome.errors.join("\n"));
  return outcome.record.id;
}

function seedListedModel(
  store: BusinessModelStore,
  options: {
    sessionId: ReturnType<typeof createSessionId>;
    title: string;
    target: string;
    workspaceKey?: string;
  },
): string {
  const outcome = store.submitApi(
    {
      workspaceKey: options.workspaceKey ?? WORKSPACE_KEY,
      sessionId: options.sessionId,
      sessionTitle: options.title,
      workingDirectory: WORKSPACE_ROOT,
      target: options.target,
    },
    null,
    { title: options.title, target: options.target, openapi: openApiDocument() },
  );
  if (!outcome.ok) throw new Error(outcome.errors.join("\n"));
  return outcome.record.id;
}

function persistedSession(sessionId: ReturnType<typeof createSessionId>) {
  return {
    id: sessionId,
    projectID: createProjectId("business-modeling-tests"),
    directory: WORKSPACE_ROOT,
    slug: "shop",
    title: "Shop session",
    version: "test",
    taskType: "interactive",
    time: { created: 1, updated: 1 },
  };
}

function resumeStore(
  sessionId: ReturnType<typeof createSessionId>,
  data?: unknown,
): SessionStorePort {
  const entries: SessionEntryInfo[] =
    data === undefined
      ? []
      : [
          {
            id: String(sessionId) + ":business-modeling",
            sessionID: sessionId,
            type: SESSION_ENTRY_BUSINESS_MODELING_STATE,
            time: { created: 1, updated: 1 },
            data,
          },
        ];
  return {
    getSession: async () => persistedSession(sessionId) as never,
    messages: async () => [],
    sessionEntries: async ({ type }) =>
      type === SESSION_ENTRY_BUSINESS_MODELING_STATE ? entries : [],
    readTodos: async () => [],
    readTarget: async () => null,
    saveMessage: async () => {},
    savePart: async () => {},
    saveSessionEntry: async () => {},
    updateSession: async () => persistedSession(sessionId) as never,
  } as unknown as SessionStorePort;
}

describe("business-modeling runtime tool lifecycle", () => {
  it("registers the read tool by default and keeps all write tools unavailable", () => {
    const { runtime } = createModelingRuntime();

    expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
  });

  it("adds the three write tools when a main session starts modeling", async () => {
    const { runtime } = createModelingRuntime();

    const started = await runtime.startBusinessModeling({ scopeHint: "https://shop.example.test" });

    expect(started.state).toMatchObject({ active: true, runId: null });
    expect(started.briefing).toContain("shop.example.test");
    expect(businessModelTools(runtime)).toEqual([READ_TOOL, ...WRITE_TOOLS]);
  });

  it("keeps an invalid first submission out of the store, then accepts a valid first submission", async () => {
    const { runtime, store } = createModelingRuntime();
    await runtime.startBusinessModeling({ scopeHint: "https://shop.example.test" });
    expect(store.list(WORKSPACE_KEY)).toHaveLength(0);

    const invalid = await callModelingTool(runtime, "api_model_submit", {
      openapi: {
        openapi: "2.0",
        info: { title: "Old API", version: "1" },
        paths: {},
      },
    });
    expect(invalid).toMatchObject({ result: false });
    expect(store.list(WORKSPACE_KEY)).toHaveLength(0);
    expect(runtime.getBusinessModelingState()).toMatchObject({ active: true, runId: null });

    const accepted = await callModelingTool(runtime, "api_model_submit", {
      openapi: openApiDocument(),
    });
    expect(typeof accepted).toBe("string");
    const output = JSON.parse(String(accepted));
    expect(output.record.id).toBeTruthy();
    expect(store.list(WORKSPACE_KEY)).toHaveLength(1);
    expect(runtime.getBusinessModelingState()).toMatchObject({
      active: true,
      runId: output.record.id,
    });
  });

  it("lists records by target or current session with workspace isolation and current-session labels", async () => {
    const { runtime, sessionId, store } = createModelingRuntime();
    const otherSessionId = createSessionId("business-modeling-list-other-session");
    const currentTargetId = seedListedModel(store, {
      sessionId,
      title: "Current shop model",
      target: "https://shop.example.test",
    });
    const otherSessionTargetId = seedListedModel(store, {
      sessionId: otherSessionId,
      title: "Other session shop model",
      target: "shop.example.test",
    });
    const otherTargetId = seedListedModel(store, {
      sessionId: createSessionId("business-modeling-list-billing"),
      title: "Billing model",
      target: "https://billing.example.test",
    });
    const otherWorkspaceId = seedListedModel(store, {
      sessionId: otherSessionId,
      title: "Other workspace shop model",
      target: "https://shop.example.test",
      workspaceKey: "workspace-other",
    });

    const targetList = JSON.parse(
      String(await callModelingTool(runtime, READ_TOOL, { target: "https://shop.example.test" })),
    ) as {
      total: number;
      items: Array<{ id: string; title: string; currentSession: boolean; display: string }>;
    };
    expect(targetList.total).toBe(2);
    expect(targetList.items.map(({ id }) => id)).toEqual(
      expect.arrayContaining([currentTargetId, otherSessionTargetId]),
    );
    expect(targetList.items.map(({ id }) => id)).not.toContain(otherWorkspaceId);
    expect(targetList.items.map(({ id }) => id)).not.toContain(otherTargetId);
    expect(targetList.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: currentTargetId,
          title: "Current shop model",
          currentSession: true,
          display: expect.stringContaining("当前会话"),
        }),
        expect.objectContaining({
          id: otherSessionTargetId,
          title: "Other session shop model",
          currentSession: false,
        }),
      ]),
    );
    const bareTargetList = JSON.parse(
      String(await callModelingTool(runtime, READ_TOOL, { target: "shop.example.test" })),
    );
    expect(bareTargetList).toEqual(targetList);

    const currentSessionList = JSON.parse(
      String(await callModelingTool(runtime, READ_TOOL, { currentSessionOnly: true })),
    ) as { total: number; items: Array<{ id: string; title: string; currentSession: boolean }> };
    expect(currentSessionList.total).toBe(1);
    expect(currentSessionList.items.map(({ id }) => id)).toEqual([currentTargetId]);
    expect(currentSessionList.items.every(({ currentSession }) => currentSession)).toBe(true);
    expect(currentSessionList.items.map(({ id }) => id)).not.toContain(otherWorkspaceId);
  });

  it("rejects a source location that resolves to an actual nested directory", async () => {
    const workspaceRoot = createTemporaryWorkspace();
    mkdirSync(join(workspaceRoot, "src", "models"), { recursive: true });
    const { runtime, store } = createModelingRuntime({ workspaceRoot });
    await runtime.startBusinessModeling({ scopeHint: "https://shop.example.test" });

    const result = await callModelingTool(runtime, "source_model_submit", {
      entities: [{ name: "Order", locations: [{ file: "src/models", line: 1 }] }],
    });

    expect(result).toMatchObject({
      result: false,
      message: expect.stringContaining("必须指向文件"),
    });
    expect(store.list(WORKSPACE_KEY)).toEqual([]);
    expect(runtime.getBusinessModelingState()).toMatchObject({ active: true, runId: null });
  });

  it("does not create an empty record when modeling starts and ends without a submission", async () => {
    const { runtime, store } = createModelingRuntime();

    await runtime.startBusinessModeling();
    expect(store.list(WORKSPACE_KEY)).toHaveLength(0);

    const ended = await runtime.endBusinessModeling("No content was submitted.");
    expect(ended.ended).toBe(true);
    expect(ended.recordId).toBeUndefined();
    expect(ended.state.active).toBe(false);
    expect(store.list(WORKSPACE_KEY)).toHaveLength(0);
    expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
  });

  it("rejects manual end during a turn and allows api_model_done to close the record", async () => {
    const modelStarted = Promise.withResolvers<void>();
    const resumeModel = Promise.withResolvers<void>();
    const { runtime, store } = createModelingRuntime({
      modelFactory: createTestModelFactory({
        async generateText() {
          modelStarted.resolve();
          await resumeModel.promise;
          return {
            finishReason: "stop",
            text: "Modeling complete.",
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          };
        },
      }),
    });
    await runtime.startBusinessModeling({ scopeHint: "https://shop.example.test" });
    await callModelingTool(runtime, "api_model_submit", { openapi: openApiDocument() });

    const running = runtime.executeTurn("Continue modeling the shop APIs");
    try {
      await modelStarted.promise;
      const busyMessage = "Agent 正在运行，请先中止再结束业务建模。";
      await expect(runtime.endBusinessModeling()).rejects.toThrow(busyMessage);
      await expect(runtime.runBusinessModelingEndCommand("/modeling end", {})).rejects.toThrow(
        busyMessage,
      );
      expect(store.list(WORKSPACE_KEY)).toMatchObject([{ status: "modeling" }]);
      expect(businessModelTools(runtime)).toEqual([READ_TOOL, ...WRITE_TOOLS]);

      const result = await callModelingTool(runtime, "api_model_done", { status: "done" });
      expect(typeof result).toBe("string");
      expect(store.list(WORKSPACE_KEY)).toMatchObject([{ status: "done" }]);
      expect(runtime.getBusinessModelingState().active).toBe(false);
      expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
    } finally {
      resumeModel.resolve();
      await running;
    }
  });

  it("auto-disarms after an explicit end command", async () => {
    const { runtime, store } = createModelingRuntime();
    await runtime.startBusinessModeling({ scopeHint: "https://shop.example.test" });
    await callModelingTool(runtime, "api_model_submit", { openapi: openApiDocument() });

    const ended = await runtime.endBusinessModeling("Stopped by the operator.");

    expect(ended.ended).toBe(true);
    expect(ended.recordId).toBeTruthy();
    expect(ended.state.active).toBe(false);
    expect(store.list(WORKSPACE_KEY)).toMatchObject([{ status: "manual" }]);
    expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
  });

  it("rejects manual end while a turn start is reserved", async () => {
    const { runtime } = createModelingRuntime({
      modelFactory: createTestModelFactory({
        async generateText() {
          return { finishReason: "stop", text: "Continuing modeling.", usage: {} };
        },
      }),
    });
    await runtime.startBusinessModeling();
    const execution = runtime as unknown as AgentRuntimeInternal;
    const initialize = execution.ensureContextInitialized.bind(execution);
    const unblock = Promise.withResolvers<void>();
    vi.spyOn(execution, "ensureContextInitialized").mockImplementationOnce(async (...args) => {
      await unblock.promise;
      return initialize(...args);
    });

    const running = runtime.executeTurn("Continue modeling");
    try {
      expect(execution.activeTurnStartReservation).toBeDefined();
      expect(runtime.getActiveTurnInfo()).toBeUndefined();
      await expect(runtime.endBusinessModeling()).rejects.toThrow(
        "Agent 正在运行，请先中止再结束业务建模。",
      );
      expect(businessModelTools(runtime)).toEqual([READ_TOOL, ...WRITE_TOOLS]);
    } finally {
      unblock.resolve();
      await running;
    }
  });

  it("removes all business-modeling tools while globally disabled and restores the active tool set when enabled", async () => {
    const { runtime } = createModelingRuntime();
    await runtime.startBusinessModeling();
    expect(businessModelTools(runtime)).toEqual([READ_TOOL, ...WRITE_TOOLS]);

    runtime.setBusinessModelingEnabled(false);
    expect(businessModelTools(runtime)).toEqual([]);

    runtime.setBusinessModelingEnabled(true);
    expect(businessModelTools(runtime)).toEqual([READ_TOOL, ...WRITE_TOOLS]);
  });
});

describe("business-modeling cold resume and child sessions", () => {
  it("leaves a null state read-only", async () => {
    const sessionId = createSessionId("business-modeling-null-resume");
    const { runtime } = createModelingRuntime({
      sessionId,
      sessionStore: resumeStore(sessionId, null),
    });

    await runtime.resumeFromStore();

    expect(runtime.getBusinessModelingState().active).toBe(false);
    expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
  });

  it("restores an unsubmitted active run when its persisted run ID is null", async () => {
    const sessionId = createSessionId("business-modeling-unsubmitted-resume");
    const { runtime, store } = createModelingRuntime({
      sessionId,
      sessionStore: resumeStore(sessionId, { active: true, runId: null }),
    });

    await runtime.resumeFromStore();

    expect(runtime.getBusinessModelingState()).toMatchObject({ active: true, runId: null });
    expect(store.list(WORKSPACE_KEY)).toHaveLength(0);
    expect(businessModelTools(runtime)).toEqual([READ_TOOL, ...WRITE_TOOLS]);
  });

  it("restores writes for an existing modeling record", async () => {
    const sessionId = createSessionId("business-modeling-open-resume");
    const store = newStore();
    const recordId = seedOpenModel(store, sessionId);
    const { runtime } = createModelingRuntime({
      sessionId,
      store,
      sessionStore: resumeStore(sessionId, { active: true, runId: recordId }),
    });

    await runtime.resumeFromStore();

    expect(runtime.getBusinessModelingState()).toMatchObject({ active: true, runId: recordId });
    expect(businessModelTools(runtime)).toEqual([READ_TOOL, ...WRITE_TOOLS]);
  });

  it("does not restore writes for a record that has already closed", async () => {
    const sessionId = createSessionId("business-modeling-closed-resume");
    const store = newStore();
    const recordId = seedOpenModel(store, sessionId);
    expect(store.end(WORKSPACE_KEY, recordId, { status: "done" }).ok).toBe(true);
    const { runtime } = createModelingRuntime({
      sessionId,
      store,
      sessionStore: resumeStore(sessionId, { active: true, runId: recordId }),
    });

    await runtime.resumeFromStore();

    expect(runtime.getBusinessModelingState().active).toBe(false);
    expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
  });

  it.each(["subagent_child", "workflow_child"] as const)(
    "keeps %s read-only even when the parent run is active",
    async (taskType) => {
      const sessionId = createSessionId("business-modeling-child-" + taskType);
      const store = newStore();
      const recordId = seedOpenModel(store, sessionId);
      const { runtime } = createModelingRuntime({
        sessionId,
        store,
        taskType,
        sessionStore: resumeStore(sessionId, { active: true, runId: recordId }),
      });

      await runtime.resumeFromStore();

      expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
    },
  );
});

describe("business-modeling child preference bindings", () => {
  it("removes a child's read tool when the parent disables business modeling", () => {
    const { runtime: parent } = createModelingRuntime();
    const bindings = parent.getBusinessModelingChildBindings();
    if (!bindings) throw new Error("Business-modeling child bindings were not available.");

    const child = createTestAgentRuntime(
      createSessionId("business-modeling-child-toggle"),
      {
        mode: "yolo",
        workingDirectory: WORKSPACE_ROOT,
        workspacePath: WORKSPACE_ROOT,
        titleGeneration: { enabled: false },
        taskType: "subagent_child",
        ...bindings.config,
      },
      {
        eventStore: createTestSessionEventStore(),
        ...bindings.deps,
      },
    );

    expect(businessModelTools(child)).toEqual([READ_TOOL]);

    parent.setBusinessModelingEnabled(false);

    expect(businessModelTools(child)).toEqual([]);
  });
});

describe("business modeling and execution coverage in the same turn", () => {
  it.each(["armed", "queued"] as const)("checks /goal coverage with modeling %s", async (modelingState) => {
    const sessionStore = createRecordingMessageStore();
    const sessionId = createSessionId("business-modeling-goal-coverage");
    const goal = {
      sessionID: sessionId,
      targetID: "business-modeling-goal",
      objective: "/goal Review API coverage for https://shop.example.test/v1/orders",
      summaryTitle: null,
      status: "active",
      tokenBudget: null,
      tokensUsed: 0,
      timeUsedSeconds: 0,
      time: { created: 1, updated: 1 },
    } satisfies SessionGoal;
    Object.assign(sessionStore, {
      async getProjectPermission() {
        return null;
      },
      async readTarget() {
        return goal;
      },
      async updateTargetStatus() {
        return { ...goal, status: "complete" as const };
      },
    });

    const requests: ModelRequest[] = [];
    const modelStarted = Promise.withResolvers<void>();
    const resumeModel = Promise.withResolvers<void>();
    const modelFactory = createTestModelFactory({
      generateText: async (request) => {
        requests.push(request);
        modelStarted.resolve();
        await resumeModel.promise;
        return {
          finishReason: "stop",
          text: "[Intent: Review the saved API coverage result.]",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        } satisfies ModelResult;
      },
    });
    const { runtime } = createModelingRuntime({
      sessionId,
      sessionStore: sessionStore as unknown as SessionStorePort,
      modelFactory,
    });
    const analyzeCoverage = vi.spyOn(coverageAnalysis, "analyzeExecutionCoverage");

    const scopeHint = "https://shop.example.test";
    if (modelingState === "armed") await runtime.startBusinessModeling({ scopeHint });
    const queuedEvent = vi.fn();
    const unsubscribe = runtime.subscribeEvents({
      onSessionEvent(event) {
        if (event.type === SessionEventType.TurnSteerQueued) queuedEvent(event.payload);
      },
    });
    const running = runtime.executeTurn(goal.objective);
    try {
      await modelStarted.promise;
      if (modelingState === "queued") {
        const options = { scopeHint };
        const command = `/modeling ${scopeHint}`;
        const admission = await runtime.admitPrompt(
          runtime.prepareBusinessModeling(options),
          undefined,
          {
            businessModelingStart: options,
            displayInput: command,
            delivery: "auto",
            queueDelivery: "guide",
          },
        );
        expect(admission.kind).toBe("queued");
        expect(queuedEvent).toHaveBeenCalledWith(
          expect.objectContaining({ input: command, delivery: "queue" }),
        );
        expect(businessModelTools(runtime)).toEqual([READ_TOOL]);
      }
    } finally {
      resumeModel.resolve();
      unsubscribe();
      await running;
    }

    const notices = sessionStore.savedMessages.filter(
      (message: any) => message.semantics?.source === "coverage_gap",
    );
    if (modelingState === "armed") {
      expect(requests).toHaveLength(1);
      expect(analyzeCoverage).not.toHaveBeenCalled();
      expect(notices).toEqual([]);
    } else {
      expect(analyzeCoverage).toHaveBeenCalled();
      expect(notices).toHaveLength(1);
      expect(requests.length).toBeGreaterThan(1);
      for (const request of requests) {
        const toolNames = new Set(request.tools?.map(({ name }) => name));
        expect(WRITE_TOOLS.filter((name) => toolNames.has(name))).toEqual([]);
      }
    }
  });
});
