# API 与站点执行记录

`executionCoverageTargets(text)` 返回该请求中明确评估的目标 URL，供界面展示初始目标，与分析器使用相同的范围判定。

`analyzeExecutionCoverage(input)` 接受当前评估请求、按时间排列的会话文本、带最终状态的工具调用、当前原生待办和已有记忆文本。它同步返回按可注册域名分组的记录、开放问题、事实和 `hasGaps`。CLI 和 UI 可通过 `@zcode/shared/execution-coverage` 使用同一入口。

`domain.covered` 表示三项域名检查和所有已发现接口均有请求记录。`hasGaps` 还包括未关闭的 Intent 和脚本中尚未在同一业务线的接口请求里出现的参数名。

`isExecutionCoverageRequest(text)` 识别带目标的评估请求或明确继续既有评估的请求，供调用方在读取历史前使用。续评沿用最近一次由用户指定的评估目标。找不到目标时报告为空。域名、脚本和接口分别去重，每次调用独立计算。分析器仅处理传入的数据，无 I/O 或持久状态。完整判定规则见[评估记录](../../../../apps/zcode-cli/docs/design/v2/memory/execution-coverage.md)。
