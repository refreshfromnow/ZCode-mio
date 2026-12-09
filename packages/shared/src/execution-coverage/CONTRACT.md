# API 与站点执行记录

`executionCoverageTargets(text)` 返回评估请求中明确指定的目标 URL。`goalCoverageTargets(objective)` 提取会话目标中的地址。`isExecutionCoverageGoal(objective)` 也能识别省略地址的站点或接口评估。三者共用代码任务排除规则。

`analyzeExecutionCoverage(input)` 接受当前评估请求、可选的 `goalObjective`、按时间排列的会话文本、工具调用、原生待办和活动分支写入的记忆正文。它同步返回按可注册域名分组的记录、开放问题、事实和 `hasGaps`。工具资产来源限于 WebFetch、Bash 和浏览器。显式目标始终保留，其他主机需要已完成的 HTTP 请求、非根路径接口或脚本资源。只有主机名的 DNS、证书和文本引用不产生缺项。

默认的 `transcript` 模式统一用于历史报告、导图、纯文本复核、活跃 `/goal` 覆盖续跑以及目标完成检查，从已结束的工具记录中读取可归属的响应（含 curl 管道、带标签或带路径状态行的 Bash `for` 循环，以及带常见探测选项或字面量路径 `for` 循环的 Python/Node 调用），按方法、主机、路径和状态码或传输错误类型自动生成负面事实。保留可选的 `review` 视图仅用于需要严格排除终端脚本解析的场景。未完成、来源不明或截断的批次不能确认请求。多个请求共享的输出不能确认单个参数的边界。`redactCoverageNote` 处理待办、事实和提醒中的请求头、正文与参数赋值。`displayCoverageUrl` 生成用于展示的地址，省略凭据、查询串与片段，有路由模板时使用路径参数名。

`targetHostnames` 保存用户明确指定的主机。分析器为每个域名写入 `role`，显式目标为 `target`，同一可注册域名下的其他主机为 `intel`。用户未指定地址时，当前会话发现的主机为 `target`。消费者将缺少 `role` 的旧记录按目标处理。相对路由优先归属工具响应的实际来源，也可使用片段中唯一匹配的目标来源或唯一的默认目标来源。

`domain.covered` 表示三项域名检查和全部已发现接口均有请求记录。`hasGaps` 统计未关闭的 Intent、未覆盖的目标域名和含未引用参数的目标脚本。用于比对参数的已完成接口请求可来自同业务线的任一目标主机。情报域名保留只读资源清单，每个脚本的 `path`、`parameters` 和可选的 `intelClues` 分别为展示路径、参数名和配置键名。来自查询串、请求头、配置项和正文的值不属于展示数据。

`isExecutionCoverageRequest(text)` 识别直接评估、目标命令或明确继续评估的请求。普通续评沿用最近一次由用户指定的评估目标。尚未观察到域名的会话评估仍可展示已有的待办与事实。域名、脚本和接口分别去重，每次调用独立计算。分析器仅处理传入的数据，无 I/O 或持久状态。完整判定规则见[评估记录](../../../../apps/zcode-cli/docs/design/v2/memory/execution-coverage.md)。

`recordedBashOutput(text, options)` 合并工具执行器的终态字段与已记录的输出正文。旧记录中序列化的 Bash 结果可通过独立的 `bash_output` 正文核对。退出码缺失或输出被截断的批次只登记发现的接口。
