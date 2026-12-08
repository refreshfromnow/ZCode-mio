import { useEffect, useMemo, useState } from "react";
import { PROTOCOL_V4_LIMITS } from "@zcode/shared/zcode-protocol-v4";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import { hasOlderRows } from "@/v4/conversationProjectionStore.js";
import type { SessionLease } from "@/v4/sessionDataLayer.js";
import { acquireWorkspaceConnection } from "@/v4/workspaceConnectionRegistry.js";
import { useConversationProjection } from "@/v4/useConversationProjection.js";
import type { ExecutionMindmapParams, ExecutionMindmapState } from "./contract.js";
import { coverageFromProjection } from "./projection.js";

export function useExecutionCoverageMindmap({
  sessionId,
  workspacePath,
  workspaceIdentity,
  remoteSessionId,
}: ExecutionMindmapParams): ExecutionMindmapState {
  const target = useWorkspaceServicesResolution(workspacePath, remoteSessionId, workspaceIdentity);
  const agentService = target.rpcReady ? target.services.zcodeAgentService : null;
  const endpoint = target.remoteSessionId ?? undefined;
  const platform = useOptionalPlatform();
  const previewUrl = endpoint ? undefined : platform?.createLocalMediaPreviewUrl;
  const scope = useMemo(
    () => ({
      sessionId,
      workspacePath,
      workspaceIdentity,
      remoteSessionId: endpoint,
      agentService,
      previewUrl,
    }),
    [sessionId, workspacePath, workspaceIdentity, endpoint, agentService, previewUrl],
  );
  const [connection, setConnection] = useState<{ scope: typeof scope; lease: SessionLease }>();
  useEffect(() => {
    if (!scope.sessionId || !scope.agentService) return;
    // 主会话与面板须共用连接和 SessionDataLayer，同一连接重复订阅 topic 会替换主会话的订阅。
    const workspace = acquireWorkspaceConnection(scope, scope.agentService, scope.previewUrl);
    workspace.activateRemoteService();
    const lease = workspace.layer.acquire(scope.sessionId);
    setConnection({ scope, lease });
    return () => {
      lease.release();
      workspace.release();
    };
  }, [scope]);

  const lease = connection?.scope === scope ? connection.lease : null;
  const { snapshot, status, subscriptionId, projectionReady, loadingOlder } =
    useConversationProjection(lease);
  const more = hasOlderRows(snapshot);
  const cursor = snapshot?.rows.window[0]?.rowId;
  const epoch = snapshot?.logEpoch;
  const [attempt, setAttempt] = useState(0);
  const page = useMemo(
    () => ({ lease, cursor, epoch, subscriptionId, attempt }),
    [lease, cursor, epoch, subscriptionId, attempt],
  );
  const [attemptedPage, setAttemptedPage] = useState<typeof page>();
  useEffect(() => {
    if (!page.lease || status !== "live" || !more || loadingOlder || attemptedPage === page) return;
    setAttemptedPage(page);
    void page.lease.store.loadOlder(PROTOCOL_V4_LIMITS.rowsRangeMaxLimit);
  }, [attemptedPage, loadingOlder, more, page, status]);

  const rows = snapshot?.rows.window;
  const plan = snapshot?.plan;
  const goal = snapshot?.goal;
  const projection = useMemo(
    () => coverageFromProjection(rows ?? [], plan, goal),
    [rows, plan, goal],
  );
  return {
    ...projection,
    status:
      status === "error"
        ? "error"
        : !snapshot || status !== "live" || projectionReady === false
          ? "connecting"
          : more
            ? attemptedPage === page && !loadingOlder
              ? "partial"
              : "loadingHistory"
            : "live",
    retry() {
      if (status === "error") void lease?.store.retry();
      else setAttempt((previous) => previous + 1);
    },
  };
}
