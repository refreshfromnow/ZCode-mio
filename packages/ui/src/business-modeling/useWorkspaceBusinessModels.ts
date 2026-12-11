import { useCallback, useEffect, useMemo, useReducer } from "react";
import type { BusinessModelExportFormat } from "@zcode/shared/business-modeling";
import { useWorkspaceServicesResolution } from "@/hooks/useWorkspaceServices.js";
import type { BusinessModelWorkspace } from "./contract.js";
import { useBusinessModelRequest } from "./useBusinessModelRequest.js";

export function useBusinessModelWorkspace(workspace: BusinessModelWorkspace | null) {
  const workspacePath = workspace?.workspacePath;
  const workspaceIdentity = workspace?.workspaceIdentity;
  const { services, remoteSessionId, rpcReady } = useWorkspaceServicesResolution(
    workspacePath,
    workspace?.remoteSessionId,
    workspaceIdentity,
  );
  const target = useMemo(
    () =>
      workspacePath && rpcReady
        ? { workspacePath, workspaceIdentity, remoteSessionId: remoteSessionId ?? undefined }
        : null,
    [remoteSessionId, rpcReady, workspaceIdentity, workspacePath],
  );
  return { services, target, rpcReady };
}

export function useWorkspaceBusinessModels(
  workspace: BusinessModelWorkspace,
  detailId: string | null,
) {
  const { services, target, rpcReady } = useBusinessModelWorkspace(workspace);
  const agent = services.zcodeAgentService;
  const [listRevision, reloadList] = useReducer((previous: number) => previous + 1, 0);
  const [detailRevision, reloadDetail] = useReducer((previous: number) => previous + 1, 0);
  const refresh = useCallback(() => {
    reloadList();
    reloadDetail();
  }, []);

  useEffect(() => {
    if (!target) return;
    const subscribe = agent.onDynamicBusinessModelsChanged?.(target);
    const subscription = subscribe?.((change) => {
      if (change.reason === "preferences") return;
      reloadList();
      if (detailId && (!change.recordId || change.recordId === detailId)) reloadDetail();
    });
    return () => subscription?.dispose();
  }, [agent, detailId, target]);

  const readList = useMemo(
    () => (target ? () => agent.listBusinessModels(target) : null),
    [agent, target],
  );
  const readDetail = useMemo(
    () => (target && detailId ? () => agent.getBusinessModel({ ...target, id: detailId }) : null),
    [agent, detailId, target],
  );
  const list = useBusinessModelRequest(readList, listRevision);
  const detail = useBusinessModelRequest(readDetail, detailRevision);

  const end = async (id: string) => {
    if (!target) return;
    const result = await agent.endBusinessModel({ ...target, id });
    if (!result.ok) throw new Error(result.error);
    refresh();
  };
  const remove = async (id: string) => {
    if (!target) return;
    const result = await agent.deleteBusinessModel({ ...target, id });
    if (!result.ok) throw new Error(result.error);
    refresh();
  };
  const exportRecord = async (id: string, format: BusinessModelExportFormat) => {
    if (!target) return;
    const result = await agent.exportBusinessModel({ ...target, id, format });
    const url = URL.createObjectURL(new Blob([result.content], { type: result.mimeType }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = result.filename;
    document.body.append(anchor);
    try {
      anchor.click();
    } finally {
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }
  };

  return { list, detail, rpcReady, refresh, end, remove, exportRecord };
}
