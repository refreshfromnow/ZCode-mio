import type {
  ApiModelSubmitInput,
  BusinessModelEvent,
  BusinessModelExport,
  BusinessModelExportFormat,
  BusinessModelFilters,
  BusinessModelRecord,
  BusinessModelSummary,
  BusinessModelTerminalStatus,
  ModelingSubmitOutcome,
  SourceModelSubmitInput,
  SourceSubmitOutcome,
} from "@zcode/shared/business-modeling";

// 工具列表初始化时只需读取名称，直接通过此接口读取可避免加载会话实现。
export const BUSINESS_MODELING_READ_TOOL_NAMES = ["api_model_read"] as const;
export const BUSINESS_MODELING_WRITE_TOOL_NAMES = [
  "api_model_submit",
  "source_model_submit",
  "api_model_done",
] as const;

export interface BusinessModelOrigin {
  workspaceKey: string;
  sessionId: string;
  sessionTitle: string;
  workingDirectory: string;
  target?: string;
  source?: string;
}

export class BusinessModelingEndWhileRunningError extends Error {
  constructor() {
    super("Agent 正在运行，请先中止再结束业务建模。");
  }
}

export interface BusinessModelDetails {
  record: BusinessModelRecord;
  events: BusinessModelEvent[];
}

export type BusinessModelCloseResult =
  | { ok: true; record: BusinessModelRecord; changed: boolean }
  | { ok: false; error: string };

export interface BusinessModelingStorePort {
  list(workspaceKey: string, filters?: BusinessModelFilters): BusinessModelSummary[];
  get(workspaceKey: string, id: string): BusinessModelDetails | undefined;
  getRecord(workspaceKey: string, id: string): BusinessModelRecord | undefined;
  submitApi(
    origin: BusinessModelOrigin,
    runId: string | null,
    input: ApiModelSubmitInput,
  ): ModelingSubmitOutcome;
  submitSource(
    origin: BusinessModelOrigin,
    runId: string | null,
    input: SourceModelSubmitInput,
  ): SourceSubmitOutcome;
  end(
    workspaceKey: string,
    id: string,
    options?: { status?: BusinessModelTerminalStatus; note?: string },
  ): BusinessModelCloseResult;
  delete(
    workspaceKey: string,
    id: string,
  ): { ok: true; deletedId: string } | { ok: false; error: string };
  export(
    workspaceKey: string,
    id: string,
    format: BusinessModelExportFormat,
  ): BusinessModelExport | undefined;
}
