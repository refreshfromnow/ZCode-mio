import type { ExecutionCoverage } from "@zcode/shared/execution-coverage";
import { coverageGapText, coverageReminder } from "./contract.js";

export function reviewReminderExample(report: ExecutionCoverage, remaining: number) {
  if (report.hasGaps) return coverageReminder(coverageGapText(report), remaining);
}
