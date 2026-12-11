import {
  BusinessModelingEndWhileRunningError,
  inactiveBusinessModelingState,
  resolveBusinessModelWorkspaceKey,
} from "@zcode/core";
import {
  businessModelingProtocolMethods,
  zcodeProtocolErrorCodes,
  zcodeProtocolNotifications,
  zcodeSessionEndBusinessModelingParamsSchema,
  zcodeSessionEndBusinessModelingResultSchema,
  zcodeSessionGetBusinessModelingStateParamsSchema,
  zcodeSessionGetBusinessModelingStateResultSchema,
  zcodeSessionStartBusinessModelingParamsSchema,
  zcodeSessionStartBusinessModelingResultSchema,
  zcodeWorkspaceBusinessModelsChangedSchema,
  zcodeWorkspaceBusinessModelsDeleteParamsSchema,
  zcodeWorkspaceBusinessModelsDeleteResultSchema,
  zcodeWorkspaceBusinessModelsEndParamsSchema,
  zcodeWorkspaceBusinessModelsEndResultSchema,
  zcodeWorkspaceBusinessModelsExportParamsSchema,
  zcodeWorkspaceBusinessModelsExportResultSchema,
  zcodeWorkspaceBusinessModelsGetParamsSchema,
  zcodeWorkspaceBusinessModelsGetResultSchema,
  zcodeWorkspaceBusinessModelsListParamsSchema,
  zcodeWorkspaceBusinessModelsListResultSchema,
  type ZCodeProtocolTrace,
  type ZCodeWorkspaceRef,
} from "@zcode/shared";
import type { BusinessModelChange } from "@zcode/shared/business-modeling";
import {
  createProtocolRootTraceContext,
  parseParams,
  ProtocolRequestError,
  requireSession,
  type ZCodeProtocolAgentServerContext,
} from "./server-types.js";

const methods = businessModelingProtocolMethods;
const NOT_FOUND = "找不到此工作区中的业务建模记录。";
const DISABLED = "业务建模已禁用。";
const INVALID_PARAMS = -32602;
const SESSION_BUSY = -32010;

function workspaceKey(workspace: ZCodeWorkspaceRef): string {
  return resolveBusinessModelWorkspaceKey(workspace.workspacePath, workspace.workspaceIdentity);
}

function sessionRecord(
  context: ZCodeProtocolAgentServerContext,
  workspace: ZCodeWorkspaceRef,
  sessionId: string,
) {
  const record = requireSession(context, sessionId, { operation: "session/businessModeling" });
  if (workspaceKey(record.workspace) !== workspaceKey(workspace)) {
    throw new ProtocolRequestError(
      zcodeProtocolErrorCodes.sessionUnavailable,
      "会话不属于此工作区。",
    );
  }
  return record;
}

export function publishBusinessModelChange(
  context: ZCodeProtocolAgentServerContext,
  workspace: ZCodeWorkspaceRef,
  change: BusinessModelChange,
): void {
  context.notify({
    method: zcodeProtocolNotifications.workspaceBusinessModelsChanged,
    params: zcodeWorkspaceBusinessModelsChangedSchema.parse({ workspace, ...change }),
  });
}

export async function handleSessionBusinessModeling(
  context: ZCodeProtocolAgentServerContext,
  method:
    | typeof methods.sessionStartBusinessModeling
    | typeof methods.sessionEndBusinessModeling
    | typeof methods.sessionGetBusinessModelingState,
  rawParams: unknown,
  trace?: ZCodeProtocolTrace,
) {
  switch (method) {
    case methods.sessionStartBusinessModeling: {
      const { workspace, sessionId, scopeHint } = parseParams(
        zcodeSessionStartBusinessModelingParamsSchema,
        rawParams,
      );
      const record = sessionRecord(context, workspace, sessionId);
      if (
        (context.appRuntimePreferences.businessModelingEnabled ??
          record.businessModelingEnabled) === false
      ) {
        throw new ProtocolRequestError(INVALID_PARAMS, DISABLED);
      }
      if (!record.app.startBusinessModeling)
        throw new ProtocolRequestError(-32601, "会话不支持业务建模。");
      const traceContext = trace
        ? createProtocolRootTraceContext(record.app.sessionId, trace)
        : record.traceContext;
      const result = await record.app.startBusinessModeling({ scopeHint, traceContext });
      return zcodeSessionStartBusinessModelingResultSchema.parse({ sessionId, ...result });
    }
    case methods.sessionEndBusinessModeling: {
      const { workspace, sessionId, note } = parseParams(
        zcodeSessionEndBusinessModelingParamsSchema,
        rawParams,
      );
      const { app } = sessionRecord(context, workspace, sessionId);
      try {
        const result = await app.endBusinessModeling?.(note);
        return zcodeSessionEndBusinessModelingResultSchema.parse({
          sessionId,
          ...(result ?? { ended: false, state: inactiveBusinessModelingState() }),
        });
      } catch (error) {
        if (error instanceof BusinessModelingEndWhileRunningError) {
          throw new ProtocolRequestError(SESSION_BUSY, error.message);
        }
        throw error;
      }
    }
    case methods.sessionGetBusinessModelingState: {
      const { workspace, sessionId } = parseParams(
        zcodeSessionGetBusinessModelingStateParamsSchema,
        rawParams,
      );
      const { app } = sessionRecord(context, workspace, sessionId);
      return zcodeSessionGetBusinessModelingStateResultSchema.parse({
        sessionId,
        state: app.getBusinessModelingState?.() ?? inactiveBusinessModelingState(),
      });
    }
  }
}

async function closeSessionModeling(
  context: ZCodeProtocolAgentServerContext,
  workspace: ZCodeWorkspaceRef,
  id: string,
  sessionId?: string,
) {
  const key = workspaceKey(workspace);
  const matches = [...context.sessions.values()].filter(
    (record) =>
      workspaceKey(record.workspace) === key &&
      (record.app.sessionId === sessionId || record.app.getBusinessModelingState?.().runId === id),
  );
  await Promise.all(matches.map(({ app }) => app.notifyExternalBusinessModelClosed?.(id)));
  return matches.find(({ app }) => app.sessionId === sessionId)?.app.getBusinessModelingState?.();
}

export async function handleWorkspaceBusinessModels(
  context: ZCodeProtocolAgentServerContext,
  method:
    | typeof methods.workspaceBusinessModelsList
    | typeof methods.workspaceBusinessModelsGet
    | typeof methods.workspaceBusinessModelsEnd
    | typeof methods.workspaceBusinessModelsDelete
    | typeof methods.workspaceBusinessModelsExport,
  rawParams: unknown,
) {
  const store = context.businessModelingStore;
  if (!store) throw new ProtocolRequestError(-32601, "业务建模存储不可用。");
  switch (method) {
    case methods.workspaceBusinessModelsList: {
      const { workspace, filters } = parseParams(
        zcodeWorkspaceBusinessModelsListParamsSchema,
        rawParams,
      );
      return zcodeWorkspaceBusinessModelsListResultSchema.parse({
        items: store.list(workspaceKey(workspace), filters),
      });
    }
    case methods.workspaceBusinessModelsGet: {
      const { workspace, id } = parseParams(zcodeWorkspaceBusinessModelsGetParamsSchema, rawParams);
      const detail = store.get(workspaceKey(workspace), id);
      if (!detail) throw new ProtocolRequestError(INVALID_PARAMS, NOT_FOUND);
      return zcodeWorkspaceBusinessModelsGetResultSchema.parse(detail);
    }
    case methods.workspaceBusinessModelsEnd: {
      const { workspace, id, note } = parseParams(
        zcodeWorkspaceBusinessModelsEndParamsSchema,
        rawParams,
      );
      const result = store.end(workspaceKey(workspace), id, { note });
      if (!result.ok) return zcodeWorkspaceBusinessModelsEndResultSchema.parse(result);
      const { record } = result;
      const state = await closeSessionModeling(context, workspace, id, record.sessionId);
      if (result.changed || state)
        publishBusinessModelChange(context, workspace, {
          reason: "ended",
          recordId: id,
          sessionId: record.sessionId,
          state,
        });
      return zcodeWorkspaceBusinessModelsEndResultSchema.parse({ ok: true, record });
    }
    case methods.workspaceBusinessModelsDelete: {
      const { workspace, id } = parseParams(
        zcodeWorkspaceBusinessModelsDeleteParamsSchema,
        rawParams,
      );
      const key = workspaceKey(workspace);
      const sessionId = store.getRecord(key, id)?.sessionId;
      const result = store.delete(key, id);
      if (result.ok) {
        const state = await closeSessionModeling(context, workspace, id, sessionId);
        publishBusinessModelChange(context, workspace, {
          reason: "deleted",
          recordId: id,
          sessionId,
          state,
        });
      }
      return zcodeWorkspaceBusinessModelsDeleteResultSchema.parse(result);
    }
    case methods.workspaceBusinessModelsExport: {
      const { workspace, id, format } = parseParams(
        zcodeWorkspaceBusinessModelsExportParamsSchema,
        rawParams,
      );
      const result = store.export(workspaceKey(workspace), id, format);
      if (!result) throw new ProtocolRequestError(INVALID_PARAMS, NOT_FOUND);
      return zcodeWorkspaceBusinessModelsExportResultSchema.parse(result);
    }
  }
}
