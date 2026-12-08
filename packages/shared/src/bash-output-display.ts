import { z } from "zod";

// 工具调用成功返回时，进程仍可能失败或已转入后台。只投影 Bash 执行器提供的进程字段。
export const bashExecutionSchema = z.object({
  status: z
    .enum(["completed", "failed", "timed_out", "cancelled", "spawn_error", "backgrounded"])
    .optional(),
  exitCode: z.number().int().optional(),
  interrupted: z.boolean(),
  timedOut: z.boolean().optional(),
  cancelled: z.boolean().optional(),
  backgroundTaskId: z.string().optional(),
  stdoutTruncated: z.boolean().optional(),
  stderrTruncated: z.boolean().optional(),
});
export type BashExecution = z.infer<typeof bashExecutionSchema>;

// Bash 原始文件不会进入协议；仅传递有界头部与真实截断/文件保留事实。
export const bashOutputDisplaySchema = z
  .object({
    kind: z.literal("bash_output"),
    output: z.string().max(150_000),
    truncated: z.boolean(),
    outputPath: z.string().min(1).max(32_768).optional(),
  })
  .strict();
