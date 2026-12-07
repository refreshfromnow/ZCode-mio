# CLI 覆盖复核

`readExecutionCoverage` 读取当前活动分支的会话记录、原生待办和记忆，将它们交给共享纯函数。记忆正文来自已有召回记录以及记忆目录中每个路径最后一次已完成的 `Write`。`coverageGapText` 生成可直接比较的缺项正文，`coverageReminder` 再附上剩余次数。回合状态持有上次发出的正文和计数，提醒沿用原生会话持久化。

`textOnlyCoverageModel` 接受流式或非流式模型，在复核请求中关闭工具和工具搜索。CLI 的回合处理与目标验证从 `contract.ts` 或 `index.ts` 导入本模块。UI 可直接使用 `@zcode/shared/execution-coverage`。[覆盖规则](../../../../../docs/design/v2/memory/execution-coverage.md)
