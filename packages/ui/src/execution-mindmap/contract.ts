import type { ExecutionCoverage } from "@zcode/shared/execution-coverage";
export { default as mindmapEnUS } from "./locales/en-US.js";
export { default as mindmapJaJP } from "./locales/ja-JP.js";
export { default as mindmapKoKR } from "./locales/ko-KR.js";
export { default as mindmapRuRU } from "./locales/ru-RU.js";
export { default as mindmapZhCN } from "./locales/zh-CN.js";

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
