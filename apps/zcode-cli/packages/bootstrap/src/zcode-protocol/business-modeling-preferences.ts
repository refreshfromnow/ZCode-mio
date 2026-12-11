import {
  zcodeWorkspaceUpdateBusinessModelingPreferencesParamsSchema,
  zcodeWorkspaceUpdateBusinessModelingPreferencesResultSchema,
} from "@zcode/shared";
import { publishBusinessModelChange } from "./business-modeling-handlers.js";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";
import { buildLiveWorkspaceConfigStateV4 } from "./v4-workspace-config.js";

export async function updateBusinessModelingPreferences(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
) {
  const {
    workspace,
    preferences: { enabled },
  } = parseParams(zcodeWorkspaceUpdateBusinessModelingPreferencesParamsSchema, rawParams);
  const previous = context.appRuntimePreferences.businessModelingEnabled;
  context.appRuntimePreferences.businessModelingEnabled = enabled;
  const workspaces = new Map([[workspace.workspaceKey, workspace]]);
  let updatedSessionCount = 0;
  for (const record of context.sessions.values()) {
    workspaces.set(record.workspace.workspaceKey, record.workspace);
    record.businessModelingEnabled = enabled;
    if (!record.app.setBusinessModelingEnabled) continue;
    record.app.setBusinessModelingEnabled(enabled);
    updatedSessionCount++;
  }
  if (previous !== enabled) {
    for (const item of workspaces.values())
      publishBusinessModelChange(context, item, { reason: "preferences" });
    if (context.v4Gateway) {
      await Promise.all(
        [...workspaces.keys()].map(async (key) => {
          const state = await buildLiveWorkspaceConfigStateV4(context, key);
          if (state && context.appRuntimePreferences.businessModelingEnabled === enabled) {
            context.v4Gateway?.publishWorkspaceConfig(key, state);
          }
        }),
      );
    }
  }
  return zcodeWorkspaceUpdateBusinessModelingPreferencesResultSchema.parse({
    workspace,
    enabled,
    updatedSessionCount,
  });
}
