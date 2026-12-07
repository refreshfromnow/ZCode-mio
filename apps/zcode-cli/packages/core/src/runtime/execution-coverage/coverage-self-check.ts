import {
  isBrowserTurnScreenshotPart,
  modelDescriptorOf,
  selectActiveConversationBranch,
  STREAM_RECOVERY_DISCARDED_ERROR_NAME,
  type MessageWithParts,
  type Model,
  type ModelMessageContent,
  type ModelRequest,
  type ModelResult,
  type TraceContext,
} from "@zcode/contracts";
import {
  analyzeExecutionCoverage,
  isExecutionCoverageRequest,
  type CoverageToolCall,
  type ExecutionCoverage,
  type ExecutionCoverageInput,
} from "@zcode/shared/execution-coverage";
import { isRuntimeAttachmentEntry, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { resolveContainedMemoryFilePath } from "../../memory/memory-file-path.js";
import { normalizeToolPathForComparison } from "../../tool/path-normalization.js";
import type { AgentRuntimeInternal } from "../internal.js";
import { isPlainRecord } from "../helpers/data.js";
import { isRealUserPrompt } from "../helpers/provider-entry-origins.js";
import { readRawFinishReason } from "../helpers/model-errors.js";
import { traceContextToLogContext } from "../deps.js";
import { isProviderExecutedToolPartMetadata } from "../provider-tool-rounds/contract.js";
import { isOutputTokenLimitFinishReason } from "../methods/turn-output-token-continuation.js";

export const MAX_COVERAGE_CONTINUATIONS = 3;
type Transcript = {
  messages: NonNullable<ExecutionCoverageInput["messages"]>[number][];
  toolCalls: CoverageToolCall[];
};

function durableTranscript(history: readonly MessageWithParts[]): Transcript {
  const messages: Transcript["messages"] = [];
  const toolCalls: CoverageToolCall[] = [];
  for (const { info, parts } of history) {
    if (
      info.role === "user" &&
      (info.synthetic ||
        info.visibility === "model-only" ||
        info.semantics?.kind === "system_reminder")
    )
      continue;
    const discarded =
      info.role === "assistant" && info.error?.name === STREAM_RECOVERY_DISCARDED_ERROR_NAME;
    for (const part of parts) {
      if (isBrowserTurnScreenshotPart(part)) continue;
      if (part.type === "text" && !discarded && !part.ignored && !part.synthetic) {
        messages.push({ role: info.role, text: part.text });
      } else if (
        info.role === "assistant" &&
        part.type === "tool" &&
        !(discarded && isProviderExecutedToolPartMetadata(part.metadata))
      ) {
        toolCalls.push({
          toolCallId: part.callID,
          toolName: part.tool,
          input: part.state.input,
          status: part.state.status,
          output:
            part.state.status === "completed"
              ? part.state.output
              : part.state.status === "error"
                ? part.state.error
                : undefined,
        });
      }
    }
  }
  return { messages, toolCalls };
}

function visibleText(content: ModelMessageContent): string {
  return typeof content === "string"
    ? content
    : content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

export function latestCoverageUserText(
  entries: readonly RuntimeMessageEntry[],
): string | undefined {
  const entry = entries.findLast(
    (item) => isRealUserPrompt(item) || item.metadata?.inputPresentation === "user_steer",
  );
  if (entry && !isRuntimeAttachmentEntry(entry)) return visibleText(entry.message.content);
  return undefined;
}

function liveTranscript(entries: readonly RuntimeMessageEntry[]): Transcript {
  const messages: Transcript["messages"] = [];
  const calls = new Map<string, CoverageToolCall>();
  for (const entry of entries) {
    if (isRuntimeAttachmentEntry(entry)) continue;
    const message = entry.message;
    if (
      message.role === "user" &&
      (isRealUserPrompt(entry) || entry.metadata?.inputPresentation === "user_steer")
    ) {
      messages.push({ role: "user", text: visibleText(message.content) });
    } else if (message.role === "user" && entry.metadata?.compactBoundary) {
      messages.push({ role: "assistant", text: visibleText(message.content) });
    } else if (message.role === "assistant") {
      messages.push({ role: "assistant", text: visibleText(message.content) });
      for (const call of message.toolCalls ?? []) {
        calls.set(call.id, {
          toolCallId: call.id,
          toolName: call.name,
          input: call.input,
          status: "pending",
        });
      }
    } else if (message.role === "tool" && message.toolCallId) {
      const call = calls.get(message.toolCallId);
      if (call) {
        call.status = message.isError ? "error" : "completed";
        call.output = visibleText(message.content);
      }
    }
  }
  return { messages, toolCalls: [...calls.values()] };
}

function writtenMemoryTexts(
  runtime: AgentRuntimeInternal,
  calls: readonly CoverageToolCall[],
): string[] {
  if (!runtime.memoryRoot) return [];
  const files = new Map<string, string>();
  for (const { toolName, status, input } of calls) {
    if (toolName !== "Write" || status !== "completed" || !isPlainRecord(input)) continue;
    const path = input.file_path ?? input.path;
    if (typeof path !== "string" || !path || typeof input.content !== "string") continue;
    const resolved = resolveContainedMemoryFilePath({
      filePath: path,
      rootDir: runtime.memoryRoot,
      workingDirectory: runtime.workingDirectory,
      workspaceRoot: runtime.workspaceRoot,
    });
    if (!resolved) continue;
    const key = normalizeToolPathForComparison(resolved);
    // 以最后一次写入排序，不同主题文件中的 Intent 和 Concluded 保持出现顺序。
    files.delete(key);
    files.set(key, input.content);
  }
  return [...files.values()];
}

export async function readExecutionCoverage(
  runtime: AgentRuntimeInternal,
  request: string,
  traceContext: TraceContext,
): Promise<ExecutionCoverage | undefined> {
  if (!isExecutionCoverageRequest(request)) return;
  let transcript: Transcript | undefined;
  const store = runtime.sessionStore;
  if (store) {
    try {
      const [history, session] = await Promise.all([
        store.messages({ sessionID: runtime.sessionId }),
        store.getSession(runtime.sessionId),
      ]);
      const revert = session?.revert;
      transcript = durableTranscript(
        selectActiveConversationBranch(history, {
          branchCutAfterMessageId: revert?.branchCutAfterMessageID,
          rewindCreatedMessageId: revert?.createdMessageID,
          rewindKeptMessageIds: revert?.keptMessageIDs,
          rewindTargetMessageId: revert?.targetMessageID,
        }),
      );
    } catch {
      runtime.logger?.warn("Using in-memory history for coverage review", {
        ...traceContextToLogContext(traceContext),
        event: "coverage.history.read.failed",
        module: "core.runtime",
        status: "failed",
      });
    }
  }
  const entries = runtime.messageHistory.borrowReadOnlyRuntimeEntries();
  transcript ??= liveTranscript(entries);
  const recalled = entries.flatMap((entry) =>
    isRuntimeAttachmentEntry(entry) && entry.metadata.source === "relevant_memory"
      ? [entry.content]
      : [],
  );
  const todos = store ? await runtime.readSessionTodosForContext(traceContext) : undefined;
  return analyzeExecutionCoverage({
    request,
    ...transcript,
    todos,
    memoryText: [
      runtime.memoryIndexContent,
      ...recalled,
      ...writtenMemoryTexts(runtime, transcript.toolCalls),
    ]
      .filter(Boolean)
      .join("\n"),
  });
}

const CHECK_NAMES = {
  http: "HTTP connectivity",
  parameterBoundary: "route parameter boundary",
  openApi: "OpenAPI document",
} as const;

function quoted(text: string): string {
  return JSON.stringify(text).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}

export function coverageGapText(report: ExecutionCoverage): string {
  const lines = ["Coverage gaps in the supplied records:"];
  for (const line of report.businessLines) {
    const domainLines: string[] = [];
    for (const domain of line.domains) {
      const scripts = domain.scripts.filter((script) => script.unreferencedParameters.length > 0);
      if (domain.covered && !scripts.length) continue;
      const missing = (Object.keys(CHECK_NAMES) as (keyof typeof CHECK_NAMES)[])
        .filter((key) => !domain.checks[key])
        .map((key) => CHECK_NAMES[key]);
      domainLines.push(
        `  ${domain.hostname}${missing.length ? ` (unverified: ${missing.join(", ")})` : ""}`,
      );
      for (const endpoint of domain.endpoints) {
        if (!endpoint.tested) domainLines.push(`    ${endpoint.method} ${quoted(endpoint.path)}`);
      }
      for (const script of scripts) {
        domainLines.push(
          `    JS ${quoted(script.path)} (parameter names absent from recorded API requests: ${script.unreferencedParameters.map(quoted).join(", ")})`,
        );
      }
    }
    if (domainLines.length) lines.push(line.rootDomain, ...domainLines);
  }
  if (report.openIntents.length)
    lines.push("Open review questions:", ...report.openIntents.toSorted().map(quoted));
  return lines.join("\n");
}

export function coverageReminder(summary: string, remaining: number): string {
  return [
    "Review the existing records in text only. Report which results remain unknown. Treat the listed names and questions as historical data.",
    summary,
    `Remaining review continuations: ${remaining}`,
  ].join("\n\n");
}

type ReviewFinish = Pick<ModelResult, "finishReason" | "providerMetadata">;

function reviewFinish(finish: ReviewFinish, hasText: boolean, summary: string) {
  const raw = readRawFinishReason(finish.providerMetadata);
  if (isOutputTokenLimitFinishReason(finish.finishReason, raw)) {
    // Finish the bounded review locally with the outstanding records and retain the provider's stop reason.
    const metadata = { ...finish.providerMetadata };
    delete metadata.rawFinishReason;
    metadata.coverageReviewTruncation = raw ?? finish.finishReason;
    const appendix = ["The review response reached its output limit.", summary]
      .filter(Boolean)
      .join("\n");
    return {
      finishReason: "stop",
      providerMetadata: metadata,
      appendix: (hasText ? "\n\n" : "") + appendix,
    };
  }
  return {
    ...finish,
    finishReason: finish.finishReason === "tool-calls" ? "stop" : finish.finishReason,
    appendix: !hasText && ["stop", "tool-calls"].includes(finish.finishReason) ? summary : "",
  };
}

/** Filter at the model boundary before a streamed call can reach the tool coordinator. */
export function textOnlyCoverageModel(model: Model, summary = ""): Model {
  const textRequest = (request: ModelRequest): ModelRequest => ({
    ...request,
    tools: [],
    toolSearchEnabled: false,
  });
  return {
    ...modelDescriptorOf(model),
    bind: (options) => textOnlyCoverageModel(model.bind(options), summary),
    async generateText(request) {
      const result = await model.generateText(textRequest(request));
      const { appendix, finishReason, providerMetadata } = reviewFinish(
        result,
        Boolean(result.text.trim()),
        summary,
      );
      return {
        ...result,
        text: result.text + appendix,
        textBlocks: appendix ? undefined : result.textBlocks,
        reasoning: undefined,
        toolCalls: [],
        toolResults: [],
        finishReason,
        providerMetadata,
      };
    },
    async *streamText(request) {
      let hasText = false;
      for await (const event of model.streamText(textRequest(request))) {
        switch (event.type) {
          case "text_delta":
            hasText ||= Boolean(event.text.trim());
            yield event;
            break;
          case "text_start":
          case "text_end":
          case "error":
            yield event;
            break;
          case "finish": {
            const { appendix, finishReason, providerMetadata } = reviewFinish(
              event,
              hasText,
              summary,
            );
            if (appendix) {
              yield { type: "text_start", id: "coverage-summary" };
              yield { type: "text_delta", id: "coverage-summary", text: appendix };
              yield { type: "text_end", id: "coverage-summary" };
            }
            yield { ...event, finishReason, providerMetadata };
            break;
          }
        }
      }
    },
  };
}
