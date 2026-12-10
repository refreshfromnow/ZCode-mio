import {
  analyzeExecutionCoverage,
  displayCoverageUrl,
  goalCoverageTargets,
  recordedBashOutput,
  type CoverageToolCall,
} from "@zcode/shared/execution-coverage";
import type {
  ConversationRow,
  GoalState,
  PlanState,
  ToolCallRow,
} from "@zcode/shared/zcode-protocol-v4";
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
  goal?: Pick<GoalState, "objective"> | null,
): MindmapProjection {
  const messages: { role: "user" | "assistant"; text: string }[] = [];
  const toolCalls: CoverageToolCall[] = [];
  const goalUrls = goal ? goalCoverageTargets(goal.objective) : [];
  for (const row of rows) {
    if (row.kind === "userInput" && row.origin === "realUser") {
      const text = row.text.slice(0, row.epilogueStart);
      messages.push({ role: "user", text });
    } else if (row.kind === "assistantText") {
      messages.push({ role: "assistant", text: row.text });
    } else if (row.kind === "toolCall") {
      // V4 的 Bash 输出既可随结果到达，也可先出现在工具行的 display 中。
      const display =
        row.output?.display?.kind === "bash_output" ? row.output.display : row.display;
      const text = row.output?.text ?? row.error?.message ?? row.outputPreview?.fullText;
      toolCalls.push({
        toolCallId: row.toolCallId,
        toolName: row.toolName,
        input: recordedInput(row),
        output:
          row.toolName === "Bash"
            ? recordedBashOutput(text ?? "", {
                execution: row.output?.bashExecution,
                display: display?.kind === "bash_output" ? display : undefined,
                truncated: row.output?.truncated !== undefined,
              })
            : text,
        status: row.toolName === "Bash" && row.backgrounded ? "running" : statuses[row.status],
      });
    }
  }
  const report = analyzeExecutionCoverage(
    {
      request: "",
      goalObjective: goal?.objective,
      messages,
      toolCalls,
      todos: plan?.items.map(({ content, status }) => ({
        content,
        status: status === "inProgress" ? "in_progress" : status,
      })),
      includeLocalDetails: true,
    },
    "transcript",
  );
  const domains = report.businessLines.flatMap((line) => line.domains);
  const hosts = new Set(report.targetHostnames);
  const addresses = [
    ...goalUrls,
    ...messages.flatMap(({ role, text }) => (role === "user" ? goalCoverageTargets(text) : [])),
  ];
  const targets = hosts.size
    ? addresses
        .filter((url) => hosts.has(url.hostname))
        .map((url) => displayCoverageUrl(url, domains))
    : report.businessLines.map((line) => line.rootDomain);
  return { report, targets: [...new Set(targets)] };
}
