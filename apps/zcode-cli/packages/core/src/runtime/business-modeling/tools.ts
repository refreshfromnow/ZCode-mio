import { toToolJsonSchema } from "@zcode/contracts";
import {
  apiModelOverview,
  boundedJson,
  modelingRecordLine,
  pageApiMappings,
  pageOf,
  pagePathItems,
} from "@zcode/shared/business-modeling";
import type {
  ApiModelSubmitInput,
  BusinessModelRecord,
  BusinessModelSummary,
  BusinessModelTerminalStatus,
  ModelingSubmitOutcome,
  SourceModelSubmitInput,
} from "@zcode/shared/business-modeling";
import { z } from "zod";
import type { ToolEntry, ToolHandler, ToolHandlerFailure } from "../../tool/types.js";
import { apiSchema, doneSchema, readSchema, sourceSchema } from "./tool-schemas.js";
import { businessModelSummary } from "./record-draft.js";
import {
  BUSINESS_MODELING_READ_TOOL_NAMES,
  BUSINESS_MODELING_WRITE_TOOL_NAMES,
  type BusinessModelingStorePort,
} from "./contract.js";

export { BUSINESS_MODELING_READ_TOOL_NAMES, BUSINESS_MODELING_WRITE_TOOL_NAMES };

const BUSINESS_MODELING_FAILURE_CODE = 400;
const MAX_INPUT_ERRORS = 20;
const DEFAULT_PAGE_SIZE = 20;
const TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 240_000;
const MAX_MODEL_CHARS = 60_000;

const outputSchema = z.string();
const chineseInputError = z.locales.zhCN().localeError;

export interface ModelingToolPorts {
  store: BusinessModelingStorePort;
  workspaceKey: string;
  sessionId: string;
  canRead(): boolean;
  submitApi(input: ApiModelSubmitInput, signal?: AbortSignal): Promise<ModelingSubmitOutcome>;
  submitSource(input: SourceModelSubmitInput, signal?: AbortSignal): Promise<ModelingSubmitOutcome>;
  finish(input: {
    status: BusinessModelTerminalStatus;
    note?: string;
  }): Promise<{ record?: BusinessModelRecord; error?: string }>;
}

export const BUSINESS_MODEL_READ_GUIDE = [
  "Use target or currentSessionOnly when listing. Keep models for different sites separate.",
  "Read an ID with part=overview, document, entities, apis, or logic.",
  "For logic, select entities, relations, stateMachines, rules or apiDependencies as section.",
  "Use search, page and pageSize to narrow a view, and module to filter API source mappings.",
].join(" ");

function failure(error: string | string[]): ToolHandlerFailure {
  const message = Array.isArray(error) ? error.join("\n") : error;
  return { result: false, errorCode: BUSINESS_MODELING_FAILURE_CODE, message };
}

function describeInvalidInput(schema: z.ZodType, input: unknown): ToolHandlerFailure | undefined {
  const parsed = schema.safeParse(input, {
    error: (issue) =>
      issue.code === "invalid_type" && issue.input === undefined
        ? "缺少必填字段。"
        : chineseInputError(issue),
  });
  if (parsed.success) return undefined;
  return failure(
    parsed.error.issues
      .slice(0, MAX_INPUT_ERRORS)
      .map((issue) => `${z.core.toDotPath(issue.path) || "输入参数"} ${issue.message}`),
  );
}

function body(data: Record<string, unknown>): string {
  return boundedJson(data).content;
}

function projectedRecord(summary: BusinessModelSummary, sessionId: string) {
  return {
    ...summary,
    currentSession: summary.sessionId === sessionId,
    display: modelingRecordLine(summary, sessionId),
  };
}

function readModel(raw: unknown, port: ModelingToolPorts) {
  if (!port.canRead()) return failure("当前会话未启用业务建模工具。");
  const input = readSchema.parse(raw);
  if (input.part === "guide") return body({ guide: BUSINESS_MODEL_READ_GUIDE });
  const query = {
    page: input.page ?? 1,
    pageSize: input.pageSize ?? DEFAULT_PAGE_SIZE,
    search: input.search,
  };
  if (!input.id) {
    const items = port.store.list(port.workspaceKey, {
      target: input.target,
      search: input.search,
      sessionId: input.currentSessionOnly ? port.sessionId : undefined,
    });
    return body({
      guide: BUSINESS_MODEL_READ_GUIDE,
      ...pageOf(
        items.map((item) => projectedRecord(item, port.sessionId)),
        { ...query, search: undefined },
      ),
    });
  }
  const record = port.store.getRecord(port.workspaceKey, input.id);
  if (!record) return failure("找不到此工作区中的业务建模记录。");
  const identity = {
    id: record.id,
    target: record.target,
    source: record.source,
    currentSession: record.sessionId === port.sessionId,
  };
  switch (input.part) {
    case "document":
      return body({ ...identity, ...pagePathItems(record.openapi, query) });
    case "entities":
      return body({ ...identity, ...pageOf(record.entities, query) });
    case "apis":
      return body({
        ...identity,
        ...pageApiMappings(record.apis, { ...query, module: input.module }),
      });
    case "logic":
      return input.section
        ? body({
            ...identity,
            section: input.section,
            ...pageOf<unknown>(record.logic[input.section], query),
          })
        : failure("读取业务逻辑时请指定 section。");
    default:
      return body({ ...apiModelOverview(record), ...identity, guide: BUSINESS_MODEL_READ_GUIDE });
  }
}

function submitResult(outcome: ModelingSubmitOutcome) {
  return outcome.ok
    ? body({ record: businessModelSummary(outcome.record), warnings: outcome.warnings })
    : failure(outcome.errors);
}

function tool(
  name: string,
  description: string,
  readOnly: boolean,
  schema: z.ZodType,
  handler: ToolHandler,
): ToolEntry {
  const sideEffectScope = readOnly ? "none" : "session";
  return {
    capability: description,
    metadata: {
      name,
      description,
      allowedInPlanMode: true,
      readOnly,
      destructive: false,
      concurrentSafe: readOnly,
      sideEffectScope,
      needsApproval: false,
      riskLevel: "low",
      timeoutMs: TIMEOUT_MS,
      maxOutputBytes: MAX_OUTPUT_BYTES,
    },
    inputSchema: toToolJsonSchema(schema),
    outputSchema: toToolJsonSchema(outputSchema),
    runtimeInputSchema: schema,
    describeInvalidInput: (input) => describeInvalidInput(schema, input),
    runtimeOutputSchema: outputSchema,
    handler,
    maxModelChars: MAX_MODEL_CHARS,
    permission: {
      permission: name,
      reason: description,
      riskLevel: "low",
      sideEffectScope,
      needsApproval: false,
      patternSources: ["toolName"],
      alwaysAllowPatternSources: ["toolName"],
      denyPriority: "beforeAsk",
    },
    resultBudget: {
      maxInlineBytes: MAX_OUTPUT_BYTES,
      maxModelBytes: MAX_OUTPUT_BYTES,
      strategy: "truncate",
      preview: { maxBytes: MAX_OUTPUT_BYTES, direction: "head" },
      artifact: { enabled: false },
    },
    timeout: { kind: "timed", defaultMs: TIMEOUT_MS, maxMs: TIMEOUT_MS, allowCallOverride: false },
    cancellation: {
      supported: true,
      cleanup: "none",
      userVisibleMessage: "Business modeling tool call cancelled.",
    },
    trace: {
      required: true,
      propagateToAdapters: true,
      recordInput: "summary",
      recordOutput: "summary",
    },
  };
}

export function createBusinessModelingTools(port: ModelingToolPorts): readonly ToolEntry[] {
  return [
    tool(
      BUSINESS_MODELING_READ_TOOL_NAMES[0],
      `Read recorded business models from this workspace. ${BUSINESS_MODEL_READ_GUIDE}`,
      true,
      readSchema,
      async (input) => readModel(input, port),
    ),
    tool(
      BUSINESS_MODELING_WRITE_TOOL_NAMES[0],
      "Submit OpenAPI 3.x and business entities for the active modeling run. For each batch send only its paths, components, entities, info or servers. Entities merge by name. Use observed responses. Prefix a source-derived operation description with 来自源码. Omit secrets.",
      false,
      apiSchema,
      async (input, context) =>
        submitResult(await port.submitApi(apiSchema.parse(input), context.abortSignal)),
    ),
    tool(
      BUSINESS_MODELING_WRITE_TOOL_NAMES[1],
      "Submit API source mappings and business logic for the active run. Every claim needs a workspace-relative file and a line; do not invent locations. Keep the target and scope fixed.",
      false,
      sourceSchema,
      async (input, context) =>
        submitResult(await port.submitSource(sourceSchema.parse(input), context.abortSignal)),
    ),
    tool(
      BUSINESS_MODELING_WRITE_TOOL_NAMES[2],
      "Archive the active business model and leave modeling mode.",
      false,
      doneSchema,
      async (input) => {
        const { status = "done", note } = doneSchema.parse(input);
        const result = await port.finish({ status, note });
        return result.record
          ? body({ record: businessModelSummary(result.record) })
          : failure(result.error ?? "请先提交业务建模内容。");
      },
    ),
  ];
}
