# 会话执行记录

`analyzeExecutionCoverage(input, "transcript")` 是无 I/O 的纯函数。输入限于当前会话的真实用户请求、可选原生目标、助手文本、工具终态、当前待办及活动分支写入的记忆。每次独立计算按可注册域名分组的主机、未绑定或已归属的本地产物、开放问题和事实。

`goalCoverageTargets`、`executionCoverageTargets` 和 `isExecutionCoverageGoal` 识别目标与范围。显式主机记作 `target`，同一业务线的其他主机记作 `intel`。缺少角色字段的历史报告按目标处理。当前会话的网络活动可为省略地址的评估提供范围。代码开发任务跳过资产提取。

`ArtifactSourceKind` 包括 `js`、`chunk`、`api-doc` 和 `decompiled`。接口以方法和路径标识，`sources` 记录来源，`tested` 表示已有可归属的请求，`skipped` 表示已记录排除理由。域名的 `scripts` 记录产物的路径、类型、参数名、未引用参数及配置线索。本地产物通过 `localArtifacts` 提供路径、来源、可选归属主机及提取的路由、参数和配置线索。默认（`includeLocalDetails: false`，用于 CLI 提醒与验证）严格脱敏；开启 `includeLocalDetails: true`（用于本地执行思维导图）时，额外保留每条接口的明文实测记录 `attempts`（工具、完整 URL、命令、请求正文、状态/错误、响应摘要）、配置 `KEY = VALUE` 明文值及原始 `[Fact]`/`[Intent]` 文本。分析器只读取已记录的工具输入输出。

`covered` 表示目标已发现的路由和参数均已处理。`hasGaps` 汇总目标和未绑定本地产物的待查线索以及开放问题。旁路主机仅提供情报。开放问题来自助手的 Intent 与原生待办。助手用 Concluded 关闭同名问题，用带理由的 skipped Fact 排除具体线索。

`recordedBashOutput` 合并原生工具终态和可见输出，支持历史序列化记录。transcript 模式按请求归属结果，自动保留脱敏的负面 HTTP 与传输事实。`displayCoverageUrl` 与 `redactCoverageNote` 用于展示路径和记录文本。[分析规则](../../../../apps/zcode-cli/docs/design/v2/memory/execution-coverage.md)
