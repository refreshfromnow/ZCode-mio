# 当前目标的会话复核

`readExecutionCoverage` 将当前活动分支的历史、真实用户消息、原生待办和成功写入记忆目录的最新正文交给共享分析器。稳定存储和内存历史都使用 `transcript` 视图。

普通回合结束时直接返回，不做打断或复核。活跃评估目标可通过 `coverageReminder` 在同轮保留正常工具集并经由原生 `PermissionService` 对从 JS、chunks、API 文档或反编译产物中提取出的高价值漏网线索进行查漏补缺；对低价值静态或无关项，助手可用 `[Fact: skipped <item>: <reason>]` 或 `[Fact: 跳过 <item>：<reason>]`（支持逗号多项）记录跳过理由。

`coverageGapText(report, "targets")` 列出目标下未处理的路由及其来源、未引用参数和开放问题。报告视图另列实际收集到的同业务线旁路产物供反哺主目标。目标缺项正文不变、缺项清空或本轮续跑满五次时结束。目标完成验证以用户真实 `/goal` 交付物为核心，仅对遗漏的高价值目标相关线索返回未通过，已跳过的静态项和旁路资产不阻塞完成。[复核规则](../../../../../docs/design/v2/memory/execution-coverage.md)
