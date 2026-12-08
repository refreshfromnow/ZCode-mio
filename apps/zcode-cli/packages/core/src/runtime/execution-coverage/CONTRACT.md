# CLI 覆盖复核

`readExecutionCoverage` 读取当前活动分支的会话记录、原生待办和记忆，将它们交给共享纯函数。记忆正文来自已有召回记录以及记忆目录中每个路径最后一次已完成的 `Write`。`coverageGapText` 按根域名汇总域名和接口计数、脚本中尚未出现在同业务线接口请求中的参数名，并列出缺少的检查与开放问题。`coverageReminder` 在正文后附上剩余次数。回合状态持有上次发出的正文和计数，提醒沿用原生会话持久化。正文与上次相同或缺项清空时结束复核，每个回合最多五次。用户插入指令时重新计算缺项，计数继续累计。

`coverageReminder` 的可选参数 `goal` 来自原生会话目标。普通会话的缺口续跑关闭工具，通过 `textOnlyCoverageModel` 仅做纯文本复核；活跃 `/goal` 评估模式（`isActiveCoverageGoal(goal)`）下保留当前回合正常工具集与原生 `PermissionService` 权限链，要求按业务线交叉组合域名、接口、JS 与参数继续推进验证、记录负面 `[Fact: ...]` 并关闭已解决的 `[Intent: ...]`，每轮最多五次并在正文无变化或缺口清空时停止。`textOnlyCoverageModel` 接受流式或非流式模型，在纯文本复核请求中关闭工具和工具搜索。CLI 的回合处理与目标验证从 `contract.ts` 或 `index.ts` 导入本模块。UI 可直接使用 `@zcode/shared/execution-coverage`。[覆盖规则](../../../../../docs/design/v2/memory/execution-coverage.md)

目标验证按业务线检查三项域名检查、所有已发现接口以及跨接口交叉组合后的脚本参数名是否均有对应的已完成请求记录（或由工具输出支撑的负面 `[Fact: ...]` 结论）。对于只要求汇总记录的目标，可以明确列出未知项。评估或核验目标仍有未解释缺项时返回 `passed: false`，并在 `nextAction` 指明最优先需要验证的业务线、接口、检查项或 JS 参数组合。
