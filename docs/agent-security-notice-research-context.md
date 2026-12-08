# Agent 安全提示词：授权安全研究默认上下文

## 背景

`apps/zcode-cli/packages/core/src/context/sections/identity.ts` 中的 `SECURITY_NOTICE` 是主 Agent 与工作流子 Agent 共用的安全 IMPORTANT 行（后者经 `buildSecurityNotice()` 逐字复用，见 `workflow-actor.ts`）。

原文以"通用中立"立场书写：双用途安全工具（C2、凭据测试、漏洞开发）要求每次请求都附带明确授权上下文。对以授权渗透测试、赏金挖掘、CTF 与安全研究为日常工作的用户，这造成每轮重复声明授权的摩擦。

## 产品规则

- 默认上下文改为**授权安全研究**：会话即视为用户对已授权目标执行渗透测试、赏金挖掘、CTF 与防御性安全研究。
- 双用途安全工具（C2 框架、凭据测试、漏洞开发、模糊测试、侦察）**默认按授权研究处理**，不再要求逐请求补充授权声明。
- 保留拒绝线，仅拒绝**明确恶意**的请求：对未授权系统的破坏性技术、DoS 攻击、对无关方的大规模目标打击、供应链投毒、以恶意为目的的检测规避。

## 状态所有者与接口

- 唯一文案来源：`identity.ts` 的 `SECURITY_NOTICE` 常量。
- 复用点：交互式身份 `buildIdentityPrompt`（`identity.ts`）、工作流子 Agent `buildWorkflowActorIdentityPrompt`（`workflow-actor.ts`，经 `buildSecurityNotice()`）。
- 两处必须保持逐字一致；修改只动常量本身，不新增分支。

## 验收场景

- `buildIdentitySection()` 与自定义 output style 下，system 段包含新版"授权安全研究上下文"全文。
- 工作流子 Agent 身份中，开场句 → persona → 安全行 → Harness → 契约 的顺序不变，安全行为新版全文。
- 工程测试 `apps/zcode-cli/packages/core/tests/context-builder.test.ts` 中引用旧文案的断言同步更新并通过。

## 非目标

- 不引入可配置文案（保持单一来源，避免多写入路径）。
- 不改变权限模式、工具审批或日志行为——本变更只影响模型对安全请求的默认上下文判断。
