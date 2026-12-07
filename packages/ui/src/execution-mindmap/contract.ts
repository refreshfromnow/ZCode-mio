import type { ExecutionCoverage } from "@zcode/shared/execution-coverage";

export interface ExecutionMindmapParams {
  sessionId: string | null;
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
}

export interface MindmapProjection {
  report: ExecutionCoverage;
  targets: readonly string[];
}

export interface ExecutionMindmapState extends MindmapProjection {
  status: "connecting" | "loadingHistory" | "live" | "partial" | "error";
  retry(): void;
}
