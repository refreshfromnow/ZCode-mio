import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { BusinessModelingSessionState } from "@zcode/shared/business-modeling";
import type { BusinessModelWorkspace, SessionBusinessModeling } from "./contract.js";
import { useBusinessModelWorkspace } from "./useWorkspaceBusinessModels.js";
import {
  isUnsupportedBusinessModeling,
  type BusinessModelLoad,
} from "./useBusinessModelRequest.js";

export function useSessionBusinessModeling(
  workspace: BusinessModelWorkspace | null,
  sessionId: string | null,
  enabled: boolean,
): SessionBusinessModeling {
  const { services, target, rpcReady } = useBusinessModelWorkspace(workspace);
  const agent = services.zcodeAgentService;
  const session = useMemo(
    () => (enabled && target && sessionId ? { ...target, sessionId } : null),
    [enabled, sessionId, target],
  );
  const [revision, refresh] = useReducer((previous: number) => previous + 1, 0);
  const [snapshot, setSnapshot] = useState<{
    owner: typeof session;
    result: BusinessModelLoad<BusinessModelingSessionState>;
  }>();
  const pendingAction = useRef<typeof session>(null);
  const [pendingSession, setPendingSession] = useState<typeof session>(null);

  useEffect(() => {
    if (!session || !target) return;
    let active = true;
    let version = 0;
    const publish = (result: BusinessModelLoad<BusinessModelingSessionState>) => {
      if (active) setSnapshot({ owner: session, result });
    };
    const read = () => {
      const requestVersion = ++version;
      void Promise.resolve()
        .then(() => agent.getBusinessModelingState(session))
        .then(
          ({ state }) => {
            if (requestVersion === version) publish({ status: "ready", data: state });
          },
          (error: unknown) => {
            if (requestVersion === version)
              publish(
                isUnsupportedBusinessModeling(error)
                  ? { status: "unsupported" }
                  : { status: "error", error },
              );
          },
        );
    };
    const subscription = agent.onDynamicBusinessModelsChanged?.(target)?.((change) => {
      if (change.reason === "preferences") {
        read();
        return;
      }
      if (change.sessionId !== session.sessionId) return;
      if (change.state) {
        // 通知可能早于首次 RPC 返回，旧读取结果不能覆盖刚收到的计数或结束状态。
        version++;
        publish({ status: "ready", data: change.state });
      } else {
        read();
      }
    });
    read();
    return () => {
      active = false;
      subscription?.dispose();
    };
  }, [agent, revision, session, target]);

  const run = useCallback(
    async <T>(action: (input: NonNullable<typeof session>) => Promise<T>) => {
      if (!session || pendingAction.current === session) return undefined;
      pendingAction.current = session;
      setPendingSession(session);
      try {
        const result = await action(session);
        if (pendingAction.current === session) refresh();
        return result;
      } finally {
        if (pendingAction.current === session) {
          pendingAction.current = null;
          setPendingSession(null);
        }
      }
    },
    [session],
  );

  const start = useCallback(
    (scopeHint?: string) => run((input) => agent.startBusinessModeling({ ...input, scopeHint })),
    [agent, run],
  );
  const end = useCallback(async () => {
    await run((input) => agent.endBusinessModeling(input));
  }, [agent, run]);

  const result = snapshot?.owner === session ? snapshot.result : null;
  const state = result?.status === "ready" ? result.data : null;
  const status = rpcReady ? (result?.status ?? "loading") : "connecting";
  const pending = session !== null && pendingSession === session;
  return useMemo(
    () => ({ state, status, pending, start, end, refresh }),
    [end, pending, start, state, status],
  );
}
