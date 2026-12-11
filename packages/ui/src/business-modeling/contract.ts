import type { BusinessModelingSessionState, CodeLocation } from "@zcode/shared/business-modeling";

export type BusinessModelScope = "all" | "session";

export interface BusinessModelWorkspace {
  workspacePath: string;
  workspaceIdentity?: string;
  remoteSessionId?: string | null;
}

export interface OpenBusinessModels {
  id?: string;
  scope?: BusinessModelScope;
}

export interface BusinessModelingPageProps {
  workspace: BusinessModelWorkspace | null;
  workspaceName: string | null;
  sessionId: string | null;
  openRequest?: OpenBusinessModels | null;
  onOpenRequestConsumed?(): void;
  onBackToChat?(): void;
  onOpenFileLink(location: CodeLocation): void;
}

export interface SessionBusinessModeling {
  state: BusinessModelingSessionState | null;
  status: "loading" | "ready" | "error" | "unsupported" | "connecting";
  pending: boolean;
  start(scopeHint?: string): Promise<{ queued: boolean } | undefined>;
  end(): Promise<void>;
  refresh(): void;
}

export interface BusinessModelingCapsuleBinding {
  modeling: SessionBusinessModeling;
  onOpenRecords(request: OpenBusinessModels): void;
}

export { default as businessModelingEnUS } from "./locales/en-US.js";
export { default as businessModelingJaJP } from "./locales/ja-JP.js";
export { default as businessModelingKoKR } from "./locales/ko-KR.js";
export { default as businessModelingRuRU } from "./locales/ru-RU.js";
export { default as businessModelingZhCN } from "./locales/zh-CN.js";
