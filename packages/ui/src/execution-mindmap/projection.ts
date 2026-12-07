import {
  analyzeExecutionCoverage,
  executionCoverageTargets,
  type CoverageToolCall,
} from "@zcode/shared/execution-coverage";
import type { ConversationRow, PlanState, ToolCallRow } from "@zcode/shared/zcode-protocol-v4";
import type { MindmapProjection } from "./contract.js";

const statuses: Record<ToolCallRow["status"], CoverageToolCall["status"]> = {
  inputStreaming: "pending",
  pendingApproval: "pending",
  running: "running",
  success: "completed",
  error: "error",
  cancelled: "cancelled",
};

function recordedInput(row: ToolCallRow): unknown {
  if (row.input !== undefined) return row.input;
  try {
    return JSON.parse(row.inputText);
  } catch {
    return undefined;
  }
}

export function coverageFromProjection(
  rows: readonly ConversationRow[],
  plan: PlanState | null | undefined,
): MindmapProjection {
  const messages: { role: "user" | "assistant"; text: string }[] = [];
  const toolCalls: CoverageToolCall[] = [];
  const targets = new Set<string>();
  for (const row of rows) {
    if (row.kind === "userInput") {
      const text = row.text.slice(0, row.epilogueStart);
      messages.push({ role: "user", text });
      if (row.origin === "realUser") {
        for (const url of executionCoverageTargets(text)) targets.add(url.origin + url.pathname);
      }
    } else if (row.kind === "assistantText") {
      messages.push({ role: "assistant", text: row.text });
    } else if (row.kind === "toolCall") {
      const display = row.output?.display;
      toolCalls.push({
        toolCallId: row.toolCallId,
        toolName: row.toolName,
        input: recordedInput(row),
        output:
          display?.kind === "bash_output"
            ? display.output
            : (row.output?.text ?? row.error?.message ?? row.outputPreview?.fullText),
        status: statuses[row.status],
      });
    }
  }
  const urls = [...targets];
  const report = analyzeExecutionCoverage({
    request: urls.length ? "Review API coverage for " + urls.join(" ") : "",
    messages,
    toolCalls,
    todos: plan?.items.map(({ content, status }) => ({
      content,
      status: status === "inProgress" ? "in_progress" : status,
    })),
  });
  return { report, targets: urls };
}
