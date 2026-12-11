import { describe, expect, it, vi } from "vitest";
import {
  appRuntimePreferencesChangedBroadcastPayloadSchema,
  appSettingsPatchSchema,
  appSettingsSchema,
  zcodeProtocolMethods,
  zcodeWorkspaceUpdateExecutionMindmapPreferencesResultSchema,
  type ZCodeProtocolMessage,
} from "@zcode/shared";
import { updateExecutionMindmapPreferences } from "../src/zcode-protocol/execution-mindmap-preferences.js";
import { ZCodeProtocolAgentServer } from "../src/zcode-protocol/server.js";
import type { ZCodeProtocolAgentServerContext } from "../src/zcode-protocol/server-types.js";
import type { ZCodeAppOptions } from "../src/app/types.js";
import { createFakeApp } from "./helpers/fake-zcode-app.js";
import { answerReplyLanguageRequest } from "./helpers/fake-host-requests.js";
import { requestResult, workspace } from "./zcode-protocol-fixture.js";

function attachExecutionMindmapPreferencesResponder(server: ZCodeProtocolAgentServer) {
  const requests: ZCodeProtocolMessage[] = [];
  server.setNotificationSink((message) => {
    if (answerReplyLanguageRequest(server, message)) return;
    if (
      "id" in message &&
      "method" in message &&
      message.method === zcodeProtocolMethods.sessionRequestRuntimePreferences
    ) {
      requests.push(message);
      void server.handleMessage({
        id: message.id,
        result: {
          executionMindmapEnabled: false,
          nativeSearchEnhancementsEnabled: true,
        },
      });
    }
  });
  return requests;
}

function contextOf(server: ZCodeProtocolAgentServer) {
  return (server as unknown as { context: ZCodeProtocolAgentServerContext }).context;
}

describe("Execution mindmap runtime preferences", () => {
  it("keeps the enabled default and explicit false across settings schemas", () => {
    expect(appSettingsSchema.parse({}).executionMindmapEnabled).toBe(true);
    expect(appSettingsSchema.parse({ executionMindmapEnabled: false }).executionMindmapEnabled).toBe(
      false,
    );

    expect(appSettingsPatchSchema.parse({})).not.toHaveProperty("executionMindmapEnabled");
    expect(appSettingsPatchSchema.parse({ executionMindmapEnabled: false })).toMatchObject({
      executionMindmapEnabled: false,
    });

    const broadcastDefaults = appRuntimePreferencesChangedBroadcastPayloadSchema.parse({
      askUserQuestionAutoResolutionEnabled: true,
    });
    expect(broadcastDefaults.executionMindmapEnabled).toBe(true);
    expect(
      appRuntimePreferencesChangedBroadcastPayloadSchema.parse({
        askUserQuestionAutoResolutionEnabled: true,
        executionMindmapEnabled: false,
      }).executionMindmapEnabled,
    ).toBe(false);
  });

  it("updates resident app setters, caches the value, and skips apps without a setter", async () => {
    const setFirst = vi.fn();
    const setSecond = vi.fn();
    const context = {
      appRuntimePreferences: { executionMindmapEnabled: false },
      sessions: new Map([
        [
          "sess_mindmap_first",
          { app: createFakeApp(undefined, { setExecutionMindmapEnabled: setFirst }) },
        ],
        ["sess_mindmap_without_setter", { app: createFakeApp() }],
        [
          "sess_mindmap_second",
          { app: createFakeApp(undefined, { setExecutionMindmapEnabled: setSecond }) },
        ],
      ]),
    } as unknown as ZCodeProtocolAgentServerContext;

    const result = zcodeWorkspaceUpdateExecutionMindmapPreferencesResultSchema.parse(
      await updateExecutionMindmapPreferences(context, {
        workspace,
        preferences: { enabled: true },
      }),
    );

    expect(result).toEqual({ workspace, enabled: true, updatedSessionCount: 2 });
    expect(context.appRuntimePreferences.executionMindmapEnabled).toBe(true);
    expect(setFirst).toHaveBeenCalledWith(true);
    expect(setSecond).toHaveBeenCalledWith(true);
  });

  it("uses the persisted startup preference and dispatches hot updates for current and new sessions", async () => {
    const createdOptions: ZCodeAppOptions[] = [];
    const setters: ReturnType<typeof vi.fn>[] = [];
    const server = new ZCodeProtocolAgentServer({
      createZCodeApp: (options) => {
        createdOptions.push(options as ZCodeAppOptions);
        const setExecutionMindmapEnabled = vi.fn();
        setters.push(setExecutionMindmapEnabled);
        return createFakeApp(options, { setExecutionMindmapEnabled });
      },
      cwd: workspace.workspacePath,
      version: "test-version",
    });
    const preferenceRequests = attachExecutionMindmapPreferencesResponder(server);

    try {
      await requestResult(server, {
        id: "mindmap-create-first",
        method: zcodeProtocolMethods.sessionCreate,
        params: { workspace },
      });

      expect(preferenceRequests).toHaveLength(1);
      expect(createdOptions[0]?.runtimeConfig?.executionCoverage?.enabled).toBe(false);

      const enabledResult = zcodeWorkspaceUpdateExecutionMindmapPreferencesResultSchema.parse(
        await requestResult(server, {
          id: "mindmap-enable",
          method: zcodeProtocolMethods.workspaceUpdateExecutionMindmapPreferences,
          params: { workspace, preferences: { enabled: true } },
        }),
      );
      expect(enabledResult).toEqual({ workspace, enabled: true, updatedSessionCount: 1 });
      expect(setters[0]).toHaveBeenCalledWith(true);

      await requestResult(server, {
        id: "mindmap-create-second",
        method: zcodeProtocolMethods.sessionCreate,
        params: { workspace },
      });
      expect(createdOptions[1]?.runtimeConfig?.executionCoverage?.enabled).toBe(true);

      const disabledResult = zcodeWorkspaceUpdateExecutionMindmapPreferencesResultSchema.parse(
        await requestResult(server, {
          id: "mindmap-disable",
          method: zcodeProtocolMethods.workspaceUpdateExecutionMindmapPreferences,
          params: { workspace, preferences: { enabled: false } },
        }),
      );
      expect(disabledResult).toEqual({ workspace, enabled: false, updatedSessionCount: 2 });
      expect(setters[0]).toHaveBeenLastCalledWith(false);
      expect(setters[1]).toHaveBeenCalledWith(false);
    } finally {
      await server.shutdown();
    }
  });

  it("applies an update received while the app factory is waiting before registering the session", async () => {
    const createdOptions: ZCodeAppOptions[] = [];
    const setExecutionMindmapEnabled = vi.fn();
    let signalFactoryEntered!: () => void;
    const factoryEntered = new Promise<void>((resolve) => {
      signalFactoryEntered = resolve;
    });
    let releaseFactory!: () => void;
    const factoryGate = new Promise<void>((resolve) => {
      releaseFactory = resolve;
    });
    const server = new ZCodeProtocolAgentServer({
      createZCodeApp: async (options) => {
        createdOptions.push(options as ZCodeAppOptions);
        signalFactoryEntered();
        await factoryGate;
        return createFakeApp(options, { setExecutionMindmapEnabled });
      },
      cwd: workspace.workspacePath,
      version: "test-version",
    });
    attachExecutionMindmapPreferencesResponder(server);

    try {
      const creating = requestResult(server, {
        id: "mindmap-create-pending",
        method: zcodeProtocolMethods.sessionCreate,
        params: { workspace },
      });
      await factoryEntered;
      expect(contextOf(server).sessions.size).toBe(0);
      expect(createdOptions[0]?.runtimeConfig?.executionCoverage?.enabled).toBe(false);

      const update = zcodeWorkspaceUpdateExecutionMindmapPreferencesResultSchema.parse(
        await requestResult(server, {
          id: "mindmap-enable-during-create",
          method: zcodeProtocolMethods.workspaceUpdateExecutionMindmapPreferences,
          params: { workspace, preferences: { enabled: true } },
        }),
      );
      expect(update).toEqual({ workspace, enabled: true, updatedSessionCount: 0 });

      releaseFactory();
      await creating;
      expect(contextOf(server).sessions.size).toBe(1);
      expect(setExecutionMindmapEnabled).toHaveBeenCalledWith(true);
    } finally {
      releaseFactory();
      await server.shutdown();
    }
  });
});
