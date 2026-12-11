import {
  zcodeWorkspaceUpdateExecutionMindmapPreferencesParamsSchema,
  type ZCodeWorkspaceUpdateExecutionMindmapPreferencesResult,
} from "@zcode/shared";
import { parseParams, type ZCodeProtocolAgentServerContext } from "./server-types.js";

export function updateExecutionMindmapPreferences(
  context: ZCodeProtocolAgentServerContext,
  rawParams: unknown,
): ZCodeWorkspaceUpdateExecutionMindmapPreferencesResult {
  const { workspace, preferences } = parseParams(
    zcodeWorkspaceUpdateExecutionMindmapPreferencesParamsSchema,
    rawParams,
  );
  const { enabled } = preferences;
  context.appRuntimePreferences.executionMindmapEnabled = enabled;

  let updatedSessionCount = 0;
  for (const record of context.sessions.values()) {
    if (!record.app.setExecutionMindmapEnabled) continue;
    record.app.setExecutionMindmapEnabled(enabled);
    updatedSessionCount += 1;
  }

  return { workspace, enabled, updatedSessionCount };
}
