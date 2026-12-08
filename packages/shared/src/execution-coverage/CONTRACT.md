# API 与站点执行记录

`executionCoverageTargets(text)` 返回评估请求中明确指定的目标 URL。`goalCoverageTargets(objective)` 提取会话目标中的地址。`isExecutionCoverageGoal(objective)` 也能识别省略地址的站点或接口评估。三者共用代码任务排除规则。

`analyzeExecutionCoverage(input)` 接受当前评估请求、可选的 `goalObjective`、按时间排列的会话文本、带最终状态的工具调用、当前原生待办和已有记忆文本。评估目标省略地址时，从会话记录中提取观察到的可注册根域名。它同步返回按可注册域名分组的记录、开放问题、事实和 `hasGaps`。CLI 和 UI 可通过 `@zcode/shared/execution-coverage` 使用同一入口。

`targetHostnames` 在有显式目标时给出主机名，供报告排序。省略地址的会话评估会同时保留真实用户消息指定的目标与其他历史域名。相对路由优先归属工具结果的实际来源，也可使用片段中唯一匹配的目标来源或唯一的默认目标来源。`domain.covered` 表示三项域名检查和所有已发现接口均有请求记录。`hasGaps` 还包括未关闭的 Intent 和脚本中尚未在同一业务线的接口请求里出现的参数名。

`isExecutionCoverageRequest(text)` 识别直接评估、目标命令或明确继续评估的请求。普通续评沿用最近一次由用户指定的评估目标。尚未观察到域名的会话评估仍可展示已有的待办与事实。域名、脚本和接口分别去重，每次调用独立计算。分析器仅处理传入的数据，无 I/O 或持久状态。完整判定规则见[评估记录](../../../../apps/zcode-cli/docs/design/v2/memory/execution-coverage.md)。

`recordedBashOutput(text, options)` 合并工具执行器的终态字段与已记录的输出正文。旧记录中序列化的 Bash 结果可通过独立的 `bash_output` 正文核对。退出码缺失或输出被截断的批次只登记发现的接口。
