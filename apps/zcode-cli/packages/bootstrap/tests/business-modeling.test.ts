import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createSqliteSessionStore } from "@zcode/adapters/storage";
import type { ModelRequest } from "@zcode/contracts";
import {
  zcodeProtocolMethods,
  zcodeSessionEndBusinessModelingResultSchema,
  zcodeSessionGetBusinessModelingStateResultSchema,
  zcodeSessionStartBusinessModelingResultSchema,
  zcodeSessionStateSnapshotSchema,
  zcodeWorkspaceBusinessModelsChangedSchema,
  zcodeWorkspaceBusinessModelsDeleteResultSchema,
  zcodeWorkspaceBusinessModelsEndResultSchema,
  zcodeWorkspaceBusinessModelsExportResultSchema,
  zcodeWorkspaceBusinessModelsGetResultSchema,
  zcodeWorkspaceBusinessModelsListResultSchema,
  zcodeWorkspaceUpdateBusinessModelingPreferencesResultSchema,
  type ZCodeProtocolMethod,
} from "@zcode/shared";
import { BusinessModelStore } from "@zcode/core";
import { V4_METHODS } from "@zcode/shared/zcode-protocol-v4";
import type { ZCodeApp, ZCodeAppOptions } from "../src/app/types.js";
import { resolveBuiltinModelingCommand } from "../src/builtin-modeling-command.js";
import { ZCodeProtocolAgentServer } from "../src/zcode-protocol/server.js";
import { listProtocolSlashCommands } from "../src/zcode-protocol/slash-commands.js";
import { answerReplyLanguageRequest } from "./helpers/fake-host-requests.js";
import { createFakeApp } from "./helpers/fake-zcode-app.js";
import { createRegistryBackedTestApp } from "./helpers/registry-backed-test-app.js";

const counts = {
  apiCount: 0,
  entityCount: 0,
  operationCount: 0,
  pathCount: 0,
  ruleCount: 0,
  stateMachineCount: 0,
};

type TestModelingState = typeof counts & {
  active: boolean;
  runId: string | null;
  source?: string;
  startedAt?: string;
  target?: string;
  title?: string;
};

type ModelingSessionHarness = {
  getState(): TestModelingState;
  setRecord(record: { id: string } & Partial<typeof counts>): void;
  startBusinessModeling: ReturnType<typeof vi.fn>;
  endBusinessModeling: ReturnType<typeof vi.fn>;
  notifyExternalBusinessModelClosed: ReturnType<typeof vi.fn>;
};

type HarnessOptions = {
  startupEnabled?: boolean;
  createApp?: (options: ProtocolCreateAppOptions) => Promise<ZCodeApp>;
  sessionStore?: Awaited<ReturnType<typeof createSqliteSessionStore>>;
  waitForAppCreation?: {
    entered(): void;
    wait: Promise<void>;
  };
};

type ProtocolCreateAppOptions = NonNullable<
  Parameters<ConstructorParameters<typeof ZCodeProtocolAgentServer>[0]["createZCodeApp"]>[0]
>;

const exampleTarget = "https://catalog.example.test";
let requestSequence = 0;
const pluginPreparation: NonNullable<ZCodeAppOptions["pluginPreparation"]> = {
  signal: new AbortController().signal,
  startupDegraded: false,
  async resolvePlugins() {
    return {
      commandRoots: [],
      diagnostics: [],
      hooks: {},
      mcpServers: {},
      plugins: [],
      skillRoots: [],
    };
  },
  async prepare() {
    return [];
  },
  invalidate() {},
  async dispose() {},
};

function makeHarness(directory: string, options: HarnessOptions = {}) {
  const workspace = {
    workspaceKey: "workspace-business-modeling",
    workspaceIdentity: "workspace-business-modeling",
    workspacePath: join(directory, "workspace"),
  };
  const store = new BusinessModelStore(join(directory, "business-models.db"));
  const sessions = new Map<string, ModelingSessionHarness>();
  const notifications: unknown[] = [];
  const startupEnabled = options.startupEnabled ?? true;
  const dependencies = {
    businessModelingStore: store,
    pluginPreparation,
    sessionStore: options.sessionStore,
    createZCodeApp: async (appOptions: ProtocolCreateAppOptions) => {
      const app = options.createApp
        ? await options.createApp(appOptions)
        : makeModelingApp(appOptions, workspace.workspaceKey, store, sessions, startupEnabled);
      if (options.waitForAppCreation) {
        options.waitForAppCreation.entered();
        await options.waitForAppCreation.wait;
      }
      return app;
    },
    cwd: workspace.workspacePath,
    version: "test",
  } as ConstructorParameters<typeof ZCodeProtocolAgentServer>[0];
  const server = new ZCodeProtocolAgentServer(dependencies);

  server.setNotificationSink((message) => {
    notifications.push(message);
    if (answerReplyLanguageRequest(server, message)) return;
    if (
      "id" in message &&
      message.method === zcodeProtocolMethods.sessionRequestRuntimePreferences
    ) {
      void server.handleMessage({
        id: message.id,
        result: {
          askUserQuestionAutoResolutionEnabled: true,
          businessModelingEnabled: startupEnabled,
          executionMindmapEnabled: true,
          memoryEnabled: false,
          nativeSearchEnhancementsEnabled: true,
          toolSearchMode: "off",
          totalTokensReminderEnabled: false,
        },
      });
    }
  });

  return { notifications, server, sessions, store, workspace };
}

function makeModelingApp(
  options: ProtocolCreateAppOptions,
  workspaceKey: string,
  store: BusinessModelStore,
  sessions: Map<string, ModelingSessionHarness>,
  initiallyEnabled: boolean,
): ZCodeApp {
  let enabled = initiallyEnabled;
  let state: TestModelingState = { ...counts, active: false, runId: null };
  const sessionId = String(options.sessionId ?? "sess_business_modeling_test");
  const getBusinessModelingState = vi.fn(() => ({ ...state }));
  const startBusinessModeling = vi.fn(async (input: { scopeHint?: string }) => {
    if (!enabled) throw new Error("Business modeling is disabled");
    state = {
      ...counts,
      active: true,
      runId: null,
      startedAt: "2026-12-10T00:00:00.000Z",
      title: "Catalog APIs",
      ...(input.scopeHint?.startsWith("http")
        ? { target: input.scopeHint }
        : input.scopeHint
          ? { source: input.scopeHint }
          : {}),
    };
    return { queued: true, state: { ...state } };
  });
  const endBusinessModeling = vi.fn(async (note?: string) => {
    const ended = state.active;
    const recordId = state.runId ?? undefined;
    if (recordId) store.end(workspaceKey, recordId, { note, status: "done" });
    state = { ...state, active: false, runId: null };
    return { ended, ...(recordId ? { recordId } : {}), state: { ...state } };
  });
  const notifyExternalBusinessModelClosed = vi.fn(async (recordId: string) => {
    if (state.runId === recordId) state = { ...state, active: false, runId: null };
  });
  const setBusinessModelingEnabled = vi.fn((next: boolean) => {
    enabled = next;
  });
  const app = createFakeApp(options as ZCodeAppOptions);
  Object.assign(app, {
    endBusinessModeling,
    getBusinessModelingState,
    notifyExternalBusinessModelClosed,
    setBusinessModelingEnabled,
    startBusinessModeling,
  });

  sessions.set(sessionId, {
    endBusinessModeling,
    getState: () => ({ ...state }),
    notifyExternalBusinessModelClosed,
    setRecord: (record) => {
      state = {
        ...state,
        active: true,
        runId: record.id,
        title: record.title,
        target: record.target,
        source: record.source,
        pathCount: record.pathCount,
        operationCount: record.operationCount,
        entityCount: record.entityCount,
        apiCount: record.apiCount,
        stateMachineCount: record.stateMachineCount,
        ruleCount: record.ruleCount,
      };
    },
    startBusinessModeling,
  });
  return app;
}

async function createSession(
  server: ZCodeProtocolAgentServer,
  workspace: { workspaceKey: string; workspacePath: string },
  id = "create-business-modeling-session",
): Promise<string> {
  const response = await server.handleMessage({
    id,
    method: zcodeProtocolMethods.sessionCreate,
    params: { workspace },
  });
  expect(response, JSON.stringify(response)).toHaveProperty("result");
  const snapshot = zcodeSessionStateSnapshotSchema.parse(
    response && "result" in response ? response.result : undefined,
  );
  return snapshot.session.sessionId;
}

function submitCatalogRecord(
  store: BusinessModelStore,
  workspaceKey: string,
  workspacePath: string,
  sessionId: string,
  suffix: string,
) {
  const outcome = store.submitApi(
    {
      sessionId,
      sessionTitle: "Catalog APIs",
      target: exampleTarget,
      workingDirectory: workspacePath,
      workspaceKey,
    },
    null,
    {
      paths: {
        [`/catalog/${suffix}`]: {
          get: { responses: { "200": { description: "Catalog response" } } },
        },
      },
    },
  );
  if (!outcome.ok) throw new Error(outcome.errors.join("; "));
  return outcome.record;
}

describe("business-modeling protocol", () => {
  it("routes the nine JSON-RPC methods and immediately updates sessions on workspace close", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "zcode-business-modeling-protocol-"));
    await mkdir(join(tempRoot, "workspace"), { recursive: true });
    const harness = makeHarness(tempRoot);
    try {
      const sessionId = await createSession(harness.server, harness.workspace);
      const session = harness.sessions.get(sessionId);
      expect(session).toBeDefined();

      const started = zcodeSessionStartBusinessModelingResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.sessionStartBusinessModeling, {
          workspace: harness.workspace,
          sessionId,
          scopeHint: exampleTarget,
        }),
      );
      expect(started).toMatchObject({
        queued: true,
        sessionId,
        state: { active: true, runId: null, target: exampleTarget },
      });
      expect(session!.startBusinessModeling).toHaveBeenCalledWith(
        expect.objectContaining({ scopeHint: exampleTarget }),
      );

      const stateAfterStart = zcodeSessionGetBusinessModelingStateResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.sessionGetBusinessModelingState, {
          workspace: harness.workspace,
          sessionId,
        }),
      );
      expect(stateAfterStart.state).toMatchObject({ active: true, runId: null });
      expect(stateAfterStart.state).toHaveProperty("pathCount", 0);
      expect(stateAfterStart.state).toHaveProperty("operationCount", 0);
      expect(stateAfterStart.state).toHaveProperty("entityCount", 0);
      expect(stateAfterStart.state).toHaveProperty("apiCount", 0);
      expect(stateAfterStart.state).toHaveProperty("stateMachineCount", 0);
      expect(stateAfterStart.state).toHaveProperty("ruleCount", 0);

      const firstRecord = submitCatalogRecord(
        harness.store,
        harness.workspace.workspaceKey,
        harness.workspace.workspacePath,
        sessionId,
        "first",
      );
      session!.setRecord(firstRecord);

      const listed = zcodeWorkspaceBusinessModelsListResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.workspaceBusinessModelsList, {
          workspace: harness.workspace,
          filters: { sessionId, target: exampleTarget },
        }),
      );
      expect(listed.items.map((item) => item.id)).toContain(firstRecord.id);

      const detail = zcodeWorkspaceBusinessModelsGetResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.workspaceBusinessModelsGet, {
          workspace: harness.workspace,
          id: firstRecord.id,
        }),
      );
      expect(detail.record).toMatchObject({
        id: firstRecord.id,
        sessionId,
        status: "modeling",
        target: exampleTarget,
      });
      expect(detail.events.map((event) => event.kind)).toEqual(["created", "submitted"]);

      const exported = zcodeWorkspaceBusinessModelsExportResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.workspaceBusinessModelsExport, {
          workspace: harness.workspace,
          id: firstRecord.id,
          format: "record",
        }),
      );
      expect(exported.filename).toContain(".business-model.json");
      expect(exported.mimeType).toContain("json");
      expect(JSON.parse(exported.content)).toMatchObject({
        id: firstRecord.id,
        target: exampleTarget,
      });

      const externallyEnded = zcodeWorkspaceBusinessModelsEndResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.workspaceBusinessModelsEnd, {
          workspace: harness.workspace,
          id: firstRecord.id,
          note: "Reviewed in workspace settings",
        }),
      );
      expect(externallyEnded).toMatchObject({
        ok: true,
        record: { id: firstRecord.id, status: "manual" },
      });
      expect(session!.notifyExternalBusinessModelClosed).toHaveBeenCalledWith(firstRecord.id);
      expect(session!.getState()).toMatchObject({ active: false, runId: null });
      expect(changedNotifications(harness.notifications)).toContainEqual(
        expect.objectContaining({
          method: "workspace/businessModelsChanged",
          params: expect.objectContaining({ reason: "ended", recordId: firstRecord.id }),
        }),
      );

      await requestResult(harness.server, zcodeProtocolMethods.sessionStartBusinessModeling, {
        workspace: harness.workspace,
        sessionId,
        scopeHint: exampleTarget,
      });
      const secondRecord = submitCatalogRecord(
        harness.store,
        harness.workspace.workspaceKey,
        harness.workspace.workspacePath,
        sessionId,
        "second",
      );
      session!.setRecord(secondRecord);

      const deleted = zcodeWorkspaceBusinessModelsDeleteResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.workspaceBusinessModelsDelete, {
          workspace: harness.workspace,
          id: secondRecord.id,
        }),
      );
      expect(deleted).toEqual({ ok: true, deletedId: secondRecord.id });
      expect(session!.notifyExternalBusinessModelClosed).toHaveBeenCalledWith(secondRecord.id);
      expect(session!.getState()).toMatchObject({ active: false, runId: null });
      expect(changedNotifications(harness.notifications)).toContainEqual(
        expect.objectContaining({
          method: "workspace/businessModelsChanged",
          params: expect.objectContaining({ reason: "deleted", recordId: secondRecord.id }),
        }),
      );

      await requestResult(harness.server, zcodeProtocolMethods.sessionStartBusinessModeling, {
        workspace: harness.workspace,
        sessionId,
      });
      const sessionEnded = zcodeSessionEndBusinessModelingResultSchema.parse(
        await requestResult(harness.server, zcodeProtocolMethods.sessionEndBusinessModeling, {
          workspace: harness.workspace,
          sessionId,
          note: "Modeling complete",
        }),
      );
      expect(sessionEnded).toMatchObject({ ended: true, sessionId, state: { active: false } });
      expect(session!.endBusinessModeling).toHaveBeenCalledWith("Modeling complete");

      const preferences = zcodeWorkspaceUpdateBusinessModelingPreferencesResultSchema.parse(
        await requestResult(
          harness.server,
          zcodeProtocolMethods.workspaceUpdateBusinessModelingPreferences,
          { workspace: harness.workspace, preferences: { enabled: false } },
        ),
      );
      expect(preferences).toMatchObject({ enabled: false, updatedSessionCount: 1 });
      const rejectedStart = await harness.server.handleMessage({
        id: "business-modeling-disabled-start",
        method: zcodeProtocolMethods.sessionStartBusinessModeling,
        params: { workspace: harness.workspace, sessionId, scopeHint: exampleTarget },
      });
      expect(rejectedStart).toMatchObject({ error: { message: "业务建模已禁用。" } });
    } finally {
      await harness.server.shutdown();
      harness.store.close();
      await removeTestDirectory(tempRoot);
    }
  });

  it("uses the startup feature preference and applies an update while createRecord is waiting", async () => {
    const startupRoot = await mkdtemp(join(tmpdir(), "zcode-business-modeling-startup-"));
    await mkdir(join(startupRoot, "workspace"), { recursive: true });
    const disabledHarness = makeHarness(startupRoot, { startupEnabled: false });
    try {
      const sessionId = await createSession(disabledHarness.server, disabledHarness.workspace);
      const rejected = await disabledHarness.server.handleMessage({
        id: "business-modeling-disabled-at-startup",
        method: zcodeProtocolMethods.sessionStartBusinessModeling,
        params: { workspace: disabledHarness.workspace, sessionId, scopeHint: exampleTarget },
      });
      expect(rejected).toMatchObject({ error: { message: "业务建模已禁用。" } });
      expect(disabledHarness.sessions.get(sessionId)?.getState().active).toBe(false);
    } finally {
      await disabledHarness.server.shutdown();
      disabledHarness.store.close();
      await removeTestDirectory(startupRoot);
    }

    let releaseAppCreation!: () => void;
    let signalAppCreationStarted!: () => void;
    const appCreationWait = new Promise<void>((resolve) => {
      releaseAppCreation = resolve;
    });
    const appCreationStarted = new Promise<void>((resolve) => {
      signalAppCreationStarted = resolve;
    });
    const racingRoot = await mkdtemp(join(tmpdir(), "zcode-business-modeling-create-race-"));
    await mkdir(join(racingRoot, "workspace"), { recursive: true });
    const racingHarness = makeHarness(racingRoot, {
      startupEnabled: false,
      waitForAppCreation: { entered: signalAppCreationStarted, wait: appCreationWait },
    });
    try {
      const pendingCreate = racingHarness.server.handleMessage({
        id: "create-while-business-modeling-setting-updates",
        method: zcodeProtocolMethods.sessionCreate,
        params: { workspace: racingHarness.workspace },
      });
      await appCreationStarted;

      const update = zcodeWorkspaceUpdateBusinessModelingPreferencesResultSchema.parse(
        await requestResult(
          racingHarness.server,
          zcodeProtocolMethods.workspaceUpdateBusinessModelingPreferences,
          { workspace: racingHarness.workspace, preferences: { enabled: true } },
        ),
      );
      expect(update).toMatchObject({ enabled: true, updatedSessionCount: 0 });

      releaseAppCreation();
      const createResponse = await pendingCreate;
      expect(createResponse, JSON.stringify(createResponse)).toHaveProperty("result");
      const snapshot = zcodeSessionStateSnapshotSchema.parse(
        createResponse && "result" in createResponse ? createResponse.result : undefined,
      );
      const sessionId = snapshot.session.sessionId;
      const started = zcodeSessionStartBusinessModelingResultSchema.parse(
        await requestResult(
          racingHarness.server,
          zcodeProtocolMethods.sessionStartBusinessModeling,
          {
            workspace: racingHarness.workspace,
            sessionId,
            scopeHint: exampleTarget,
          },
        ),
      );
      expect(started).toMatchObject({
        queued: true,
        state: { active: true, target: exampleTarget },
      });
    } finally {
      releaseAppCreation();
      await racingHarness.server.shutdown();
      racingHarness.store.close();
      await removeTestDirectory(racingRoot);
    }
  });

  it("activates queued modeling on promotion and rejects manual end during a turn", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "zcode-business-modeling-app-command-"));
    const sessionStore = await createSqliteSessionStore({ dbPath: ":memory:" });
    const observed: { ordinary?: ModelRequest; modeling?: ModelRequest } = {};
    const finishOrdinary = Promise.withResolvers<void>();
    const finishModeling = Promise.withResolvers<void>();
    const writeTools = ["api_model_submit", "source_model_submit", "api_model_done"];
    const busyMessage = "Agent 正在运行，请先中止再结束业务建模。";
    let app: ZCodeApp | undefined;
    const { server, workspace } = makeHarness(tempRoot, {
      sessionStore,
      async createApp(options) {
        app = await createRegistryBackedTestApp({
          ...options,
          env: {
            ZCODE_ENV: "test",
            ZCODE_STORAGE_DIR: join(tempRoot, "storage"),
            ZCODE_DATA_BASE_DIR: tempRoot,
          },
          modelExecutor: {
            async generateText(request) {
              if (JSON.stringify(request.messages).includes("用户指定的范围")) {
                observed.modeling = request;
                await finishModeling.promise;
              } else {
                observed.ordinary = request;
                await finishOrdinary.promise;
              }
              return { finishReason: "stop", text: "Request received", usage: {} };
            },
          },
          runtimeConfig: {
            ...options.runtimeConfig,
            modelSelection: {
              providerId: "zai",
              modelId: "glm-4.6",
              options: { reasoningLevel: "medium" },
            },
            titleGeneration: { enabled: false },
          },
          sessionStore,
          skipUserConfig: true,
        });
        return app;
      },
    });
    try {
      await mkdir(workspace.workspacePath);
      const sessionId = await createSession(server, workspace);
      await app!.runtime.ensureSessionPersistedForExternalActivity("Ordinary request");
      const params = { workspace, sessionId };
      const sendText = (id: string, payload: { text: string; requestedDelivery?: "startNow" }) =>
        server.handleMessage({
          id,
          method: V4_METHODS.command,
          params: {
            clientId: "test-modeling",
            commandId: id,
            issuedAt: Date.now(),
            payload,
            sessionId,
            type: "sendText",
          },
        });
      const sent = await sendText("ordinary-request", { text: "Ordinary request" });
      expect(sent, JSON.stringify(sent)).toMatchObject({ result: { status: "accepted" } });
      await vi.waitFor(() => expect(observed.ordinary).toBeDefined());
      await expect(app!.startBusinessModeling?.({ scopeHint: "https://" })).rejects.toThrow(
        "请指定有效的目标站点或工作区内的源码范围。",
      );
      const queued = await requestResult(server, zcodeProtocolMethods.sessionStartBusinessModeling, {
        ...params,
        scopeHint: exampleTarget,
      });
      expect(queued).toMatchObject({ queued: true, state: { active: false } });
      const pendingInputs = (await app!.runtime.getProjection()).pendingSteerInputs;
      expect(pendingInputs.map(({ input }) => input)).toEqual([`/modeling ${exampleTarget}`]);
      const oldToolNames = observed.ordinary?.tools?.map(({ name }) => name) ?? [];
      expect(writeTools.filter((name) => oldToolNames.includes(name))).toEqual([]);
      expect(writeTools.filter((name) => app!.runtime.getToolRegistry().get(name))).toEqual([]);
      await expect(app!.submitPrompt("/modeling end")).rejects.toThrow(busyMessage);
      const legacyEnd = await server.handleMessage({
        id: "legacy-end-while-running",
        method: zcodeProtocolMethods.sessionSend,
        params: { sessionId, content: "/modeling end" },
      });
      expect(legacyEnd).toMatchObject({ error: { message: busyMessage } });

      finishOrdinary.resolve();
      await vi.waitFor(() => expect(observed.modeling).toBeDefined());
      const promoted = observed.modeling!;
      expect(JSON.stringify(promoted.messages)).toContain(exampleTarget);
      expect(promoted.tools?.map(({ name }) => name)).toEqual(expect.arrayContaining(writeTools));
      expect(app!.getBusinessModelingState?.()).toMatchObject({ active: true, target: exampleTarget });
      const endResponse = await server.handleMessage({
        id: "end-while-running",
        method: zcodeProtocolMethods.sessionEndBusinessModeling,
        params,
      });
      expect(endResponse).toMatchObject({ error: { code: -32010, message: busyMessage } });
      const sendNow = await sendText("v4-end-while-running", {
        text: "/modeling end",
        requestedDelivery: "startNow",
      });
      expect(JSON.stringify(sendNow)).toContain(busyMessage);
      expect(app!.getBusinessModelingState?.().active).toBe(true);

      finishModeling.resolve();
      await vi.waitFor(() => expect(app!.runtime.getActiveForegroundExecutionId()).toBeUndefined());
      const ended = await app!.submitPrompt("/modeling end");
      expect(ended.response).toContain("业务建模");
      expect(app!.getBusinessModelingState?.().active).toBe(false);
      const started = await requestResult(server, zcodeProtocolMethods.sessionStartBusinessModeling, {
        ...params,
        scopeHint: exampleTarget,
      });
      expect(started).toMatchObject({ queued: false, state: { active: true } });
      await vi.waitFor(() => expect(app!.runtime.getActiveForegroundExecutionId()).toBeUndefined());
    } finally {
      finishOrdinary.resolve();
      finishModeling.resolve();
      await server.shutdown();
      sessionStore.close();
      await removeTestDirectory(tempRoot);
    }
  });

  it("rejects raw /modeling input when modeling is disabled", async () => {
    const disabledRoot = await mkdtemp(join(tmpdir(), "zcode-business-modeling-app-disabled-"));
    const disabledSessionStore = await createSqliteSessionStore({ dbPath: ":memory:" });
    const disabledStore = new BusinessModelStore(join(disabledRoot, "business-models.db"));
    const disabledRequests: ModelRequest[] = [];
    let disabledApp: ZCodeApp | undefined;
    try {
      const workspace = join(disabledRoot, "workspace");
      await mkdir(workspace);
      disabledApp = await createRegistryBackedTestApp({
        businessModelingStore: disabledStore,
        env: {
          ZCODE_ENV: "test",
          ZCODE_STORAGE_DIR: join(disabledRoot, "storage"),
          ZCODE_DATA_BASE_DIR: disabledRoot,
        },
        pluginPreparation,
        modelExecutor: {
          async generateText(request) {
            disabledRequests.push(request);
            return {
              finishReason: "stop",
              text: "Unexpected provider response",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            };
          },
        },
        runtimeConfig: {
          businessModeling: { enabled: false },
          workingDirectory: workspace,
        },
        sessionStore: disabledSessionStore,
        skipUserConfig: true,
      });

      await expect(disabledApp.submitPrompt(`/modeling ${exampleTarget}`)).rejects.toThrow(
        "业务建模已禁用",
      );
      expect(disabledRequests).toEqual([]);
      expect(disabledApp.getBusinessModelingState?.().active).toBe(false);
    } finally {
      await disabledApp?.close?.();
      disabledStore.close();
      disabledSessionStore.close();
      await removeTestDirectory(disabledRoot);
    }
  });

  it("parses /modeling without capturing /model and hides disabled or shadowing commands", async () => {
    expect(resolveBuiltinModelingCommand(`/modeling ${exampleTarget}`)).toEqual({
      kind: "start",
      scopeHint: exampleTarget,
    });
    expect(resolveBuiltinModelingCommand("/modeling end")).toEqual({ kind: "end" });
    expect(resolveBuiltinModelingCommand("/model glm-5")).toBeUndefined();
    expect(resolveBuiltinModelingCommand("please /modeling end")).toBeUndefined();

    const tempRoot = await mkdtemp(join(tmpdir(), "zcode-business-modeling-slash-"));
    const workspacePath = join(tempRoot, "workspace");
    const home = join(tempRoot, "home");
    const userCommands = join(home, ".zcode", "commands");
    try {
      await mkdir(workspacePath, { recursive: true });
      await mkdir(userCommands, { recursive: true });
      for (const name of ["model", "modeling"]) {
        await writeFile(
          join(userCommands, `${name}.md`),
          ["---", `description: Custom ${name}`, "---", "", "Must not replace a builtin."].join(
            "\n",
          ),
        );
      }
      const options = {
        env: { ZCODE_ENV: "test", ZCODE_STORAGE_DIR: join(tempRoot, "storage") },
        homeDirectory: home,
        pluginPreparation,
        skipUserConfig: true,
        workingDirectory: workspacePath,
      };

      const enabled = await listProtocolSlashCommands({
        ...options,
        businessModelingEnabled: true,
      });
      expect(enabled.find((command) => command.name === "modeling")).toMatchObject({
        name: "modeling",
        source: "builtin",
      });
      expect(enabled.filter((command) => command.name === "model")).not.toContainEqual(
        expect.objectContaining({ source: "custom" }),
      );

      const disabled = await listProtocolSlashCommands({
        ...options,
        businessModelingEnabled: false,
      });
      expect(disabled.some((command) => command.name === "modeling")).toBe(false);
      expect(disabled.filter((command) => command.name === "model")).not.toContainEqual(
        expect.objectContaining({ source: "custom" }),
      );
    } finally {
      await removeTestDirectory(tempRoot);
    }
  });
});

async function removeTestDirectory(path: string): Promise<void> {
  const absolute = await realpath(path);
  const parent = await realpath(tmpdir());
  if (dirname(absolute) !== parent || !basename(absolute).startsWith("zcode-business-modeling-")) {
    throw new Error(`Unexpected test directory ${absolute}`);
  }
  await rm(absolute, { force: true, recursive: true });
}

function changedNotifications(messages: readonly unknown[]) {
  return messages.flatMap((message) => {
    if (!message || typeof message !== "object" || !("method" in message)) return [];
    const candidate = message as { method?: unknown; params?: unknown };
    if (candidate.method !== "workspace/businessModelsChanged") return [];
    return [
      {
        method: candidate.method,
        params: zcodeWorkspaceBusinessModelsChangedSchema.parse(candidate.params),
      },
    ];
  });
}

async function requestResult(
  server: ZCodeProtocolAgentServer,
  method: ZCodeProtocolMethod,
  params: unknown,
): Promise<unknown> {
  const response = await server.handleMessage({
    id: `${method}:${++requestSequence}`,
    method,
    params,
  });
  if (!response || !("result" in response)) {
    throw new Error(`Expected protocol success response: ${JSON.stringify(response)}`);
  }
  return response.result;
}
