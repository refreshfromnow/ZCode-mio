# ZCode 开发规则详解与安全功能扩展指南

> 生成日期：2026-12-04
> 依据：`AGENTS.md` 开发规则 + 当前仓库源码（commit `a4b44451`）
> 用途：把每条开发规则映射到真实代码，标注安全相关切面与可扩展点，方便你增加/修改安全相关功能。

本目录包含两类产物：

| 文件 | 说明 |
| --- | --- |
| `README.md`（本文） | 每条开发规则的代码级详解：功能点、关键文件/符号、安全切面、可扩展点 |
| `mindmap.html` | 可交互思维导图（浏览器打开，可缩放/展开/悬停看详情） |
| `mindmap.mmd` | Mermaid 版思维导图（可被支持 Mermaid 的工具渲染） |

---

## 阅读方式

- 每条规则按「**规则原文 → 功能点 → 关键代码 → 安全切面 → 可扩展点**」组织。
- 所有文件路径都相对仓库根目录；符号给出 `文件:行号`，可在编辑器中点击跳转。
- 「安全切面」是该规则当前的安全防护现状；「可扩展点」是你可以安全地增加/修改安全功能的位置（不破坏既有边界）。
- ⚠️ 标记表示该处是**已知风险或待加固项**（来自 `docs/security/security-audit-2026-06-09.md`）。

---

# 第一部分：核心原则

## 1.1 先更新 spec 再实现

- **规则原文**：新增或修改行为前，先更新对应 spec；先明确产品规则、状态所有者、接口和验收场景，再实现代码。
- **功能点**：spec 是单一事实来源，承载「产品规则 / 状态所有者 / 接口 / 验收场景」。
- **关键代码/目录**：
  - 主 spec 库：`docs/specs/`（如 `workspace-hook-trust.md`）、`docs/` 根主题 spec、根级 `specs/zcode-unified-distribution.md`
  - 关联治理：`docs/testing/unit-test-quality.md:39-41`（spec-first 规则的测试侧表述）
- **安全切面**：安全敏感行为（如 hook trust、deep link）的 spec 会先写「信任边界」「验证要点」，再实现。例如 `docs/security/deep-link-project-trust-boundary.md` 先定义「确认打开目录 ≠ 确认执行目录中的代码」。
- **可扩展点**：新增安全功能时，**必须先新建/更新 spec**，写明信任边界与验收场景，再写代码。这是本仓库安全改动的强制入口。

## 1.2 以源码与架构策略为准

- **规则原文**：以当前检出的源码、`package.json` 和架构策略为准。
- **关键代码**：`architecture-policy.yaml`（2618 行，`global` 在 2032-2043 行）、`package.json`
- **可扩展点**：修改安全行为时，同步更新 `architecture-policy.yaml` 的模块边界与 `AGENTS.md`，删除功能时清理指令与技能中的引用。

## 1.3 定位问题先调查原因

- **规则原文**：未明确要求修改代码就先调查原因，区分已确认原因与待验证假设。
- **安全切面**：安全排查需结合源码、日志、运行时证据；PR 描述中未确认的根因要如实标注，不按模块/时间接近推断归因。

## 1.4 保留无关本地改动

- **规则原文**：保留与任务无关的本地改动，不自行恢复已移除的模块或内部依赖。
- **安全切面**：避免在安全改动中意外回滚他人的安全修复。

---

# 第二部分：实现与验证

## 2.1 架构治理先行

- **规则原文**：代码改动使用 architecture-governance skill，先运行架构检查，再读取目标模块受控上下文。
- **功能点**：架构检查是结构层门禁，保证模块边界不被破坏。
- **关键代码/符号**：
  - 命令：`pnpm architecture:check --changed`、`pnpm architecture:context <module-id>`
  - 入口脚本：`scripts/architecture/architecture-check.mjs`（check / context / report / adopt）
  - 检查器核心：`scripts/architecture/index.mjs`、`violations.mjs`（`cycleViolations`）
  - 策略：`architecture-policy.yaml`（`managedOnly`/`forbidCycles`/`forbidDeepImports`/`maxFileLines:800`/`maxPublicMethods:12`）
- **安全切面**：
  - 规则编号 `module-dependency` / `deep-import` / `ui-implementation-import`：跨模块访问只能经 `publicEntrypoints` 白名单；UI 不得导入 Domain/Repo 实现。
  - `domain-io`：IO 限制在 adapters 层，domain 层纯净。
  - `unmanaged-new-file`（生效日期 `2026-09-10`）：新源码必须落在 managed 模块，防止无治理代码逃逸。
  - `forbidCycles`：始终全图检查循环依赖（`--changed` 不豁免环）。
- **可扩展点**：新增安全模块时，在 `architecture-policy.yaml` 声明 `id/roots/requires/publicEntrypoints/layers/owner`，并跑 `architecture:check` 验证边界。

## 2.2 单一所有者，避免重复状态与多写入路径

- **规则原文**：避免重复状态和多条写入路径；明确唯一所有者、接口、依赖方向、事件顺序与幂等边界，不能用超时掩盖同步问题。
- **安全切面**：状态唯一所有者是防越权与防数据串扰的基础。典型体现见「Workspace Identity」与「CommandInbox 串行 admission」（第四、六部分）。
- ⚠️ **不能用超时掩盖同步问题**：这是反模式红线，安全功能（如配对、授权）不能依赖超时下结论。

## 2.3 测试规格（单测退役、E2E/工程测试保留）

- **规则原文**：App 业务单测已退役；保留 CLI、CUA、E2E、浏览器验收和工程门禁测试。
- **功能点**：
  - 工程 Vitest：`pnpm test:engineering <文件>`（显式清单 `scripts/engineering-test-files.json`）
  - pre-push 自动：`pnpm test:engineering:affected --scope push`
  - 安全定向测试：`test:auto-update-source-security`、`test:project-token-retry-after`、`test:agent-crash-diagnostic`（stderr 凭据遮盖）
- **关键代码**：
  - 工程测试入口：`vitest.config.ts`（`name:"engineering"`）、`scripts/run-affected-engineering-tests.mjs`
  - pre-push 链：`package.json` 的 `verify:pre-push` = worktree → lint → stale-phrases → db:schema → test:architecture → architecture:check → test:engineering:affected
  - Hook 本体：`.husky/pre-push`
  - 安全运行时测试：`packages/desktop/test/security/main-window-navigation-guard.runtime.test.mjs`、`app-control-navigation-blocked-navigation.runtime.test.mjs`
- **安全切面**：守安全边界的定向测试可按路径触发 MR CI job 执行，是单测退役后的安全例外。
- **可扩展点**：新增安全功能时，优先补 **E2E / 浏览器验收 / 可重复运行时场景**（`packages/desktop/test/e2e/...`），安全边界可加定向工程测试。

## 2.4 必须执行 typecheck 与 lint，如实报告

- **规则原文**：必须执行 `pnpm typecheck` 和 `pnpm lint`，报告真实结果，不把已有失败写成通过。
- **安全切面**：如实报告是安全改动可信度的前提。

## 2.5 React Hooks lint（修改组件/hooks 后）

- **规则原文**：修改 React 组件或 hooks 后必须跑 `pnpm lint`（Oxlint），复核 `react/exhaustive-deps` 与 `react/rules-of-hooks`；被根配置忽略的文件按 `docs/testing/react-hooks-lint.md` 补做专项扫描。
- **关键代码**：`.oxlintrc.json`（`react/exhaustive-deps`=warn、`react/rules-of-hooks`=error）、`docs/testing/react-hooks-lint.md`
- **安全切面**：hooks 依赖错误可能导致安全判断（如权限、token）使用过期闭包值——这是常见安全 bug 来源。渲染问题仍需运行时验证。

## 2.6 异步 IO 与跨包导入规则

- **规则原文**：使用异步文件/网络 IO；跨包导入使用公开入口，遵守现有路径别名。
- **关键代码**：
  - UI 包别名：`packages/ui/tsconfig.json`（`@/*`）
  - Desktop/Web 消费端别名：`packages/desktop/vite.config.ts:207-221`、`packages/web/vite.config.ts:50-73`（`@ → ../ui/src`）
  - 包内子路径：各包 `package.json` 的 `imports: { "#src/*": "./src/*" }`
- **安全切面**：统一经公开入口导入，配合架构检查防止绕过契约面直接触碰敏感实现。

## 2.7 禁止越界依赖

- **规则原文**：禁止 UI 直接调用 Repo、Service 引用 Runtime 具体实现、跨域导入实现细节及循环依赖。
- **安全切面**：这是结构层越权防护，由 `module-dependency`/`ui-implementation-import`/`cycle` 规则强制执行（见 2.1）。

---

# 第三部分：UI 与平台边界

## 3.1 组件经 hooks 访问服务，平台操作经 IPlatformService

- **规则原文**：组件通过 `packages/ui/src/hooks/` 访问服务；平台操作通过 `IPlatformService`，不直接调用 `window.zcode`。
- **功能点**：UI 与平台/服务之间有两层注入点（DI），也是权限收敛点。
- **关键代码/符号**：
  - 服务访问：`packages/ui/src/hooks/useServices.tsx`（`ServiceProvider`/`useServices(): IServiceAccessor`/`useOptionalServices`）
  - 平台访问：`packages/ui/src/hooks/usePlatform.tsx`（`PlatformProvider`/`usePlatform(): IPlatformService`）
  - 平台抽象：`packages/shared/src/platform.ts:819`（`interface IPlatformService`）
  - Desktop 实现：`packages/desktop/src/renderer/src/desktopPlatform.ts`（`createDesktopPlatform`，薄转发到 `window.zcode.*`）
  - Web 实现：`packages/web/src/platform/index.ts`（`createWebPlatform`，能力位显式关闭如 `canSelectFilePath:false`）
  - `window.zcode` 唯一封装：`packages/desktop/src/preload/index.ts`（`contextBridge.exposeInMainWorld("zcode", ...)`）
- **安全切面**：
  - preload 桥是**权限白名单收敛点**：`preload/index.ts` 集中暴露桌面 IPC，保持单文件便于审计。
  - 渲染进程硬隔离：`packages/desktop/src/main/index.ts` 的 `webPreferences`：`contextIsolation:true, nodeIntegration:false, webviewTag:false`。
  - **协议运行时校验**：preload 在 IPC 边界用 `safeParse` 校验入参，例如 `preload/index.ts:301` 的 `preinstalledToolsStateSchema.safeParse(value)`，校验失败直接丢弃，非法数据不进入主进程。
  - 能力位声明式：Web 端能力位缺席 → UI 无入口即无调用面（最小权限）。
  - 高风险操作仅 Desktop 且由 main 校验：`importChromeBrowserData`（`allowElevatedChromeDecryption` 不持久化为全局授权）、`browserViewLoadUrl`（main 负责本地 HTML 目录授权）、`captureBrowserGuestPage`（必须 main 取帧）。
  - 凭据不进 IPC：`platform.ts` 的 `createOpenInEditorRemoteTarget`（428 行）显式剔除 `password/privateKeyPassphrase`。
- **可扩展点**：新增需特权的安全操作时——
  1. 在 `IPlatformService` 加方法（`platform.ts`）；
  2. 在 `preload/index.ts` 加白名单通道 + zod 校验；
  3. 在 main 进程做最终鉴权（renderer 不可信）；
  4. Web 端能力位默认关闭。

## 3.2 依赖注入处理多平台差异

- **规则原文**：通过依赖注入处理 Desktop、Web、本地和远程环境的差异，兼顾 Windows、macOS 和 Linux。
- **功能点**：手机远控差异经 `platformProxy.requestPlatformMethod(...)` 转发到已连接桌面宿主。
- **关键代码**：`packages/web/src/platform/contract.ts`（`WebRemoteControlPlatformProxy`）
- **安全切面**：远程转发让手机端复用桌面既有 Host attachment，不为手机另起 Agent/Host/远程会话（减少攻击面）。

## 3.3 Zustand 状态：广播防回环 + UI 局部≠服务端事实

- **规则原文**：Zustand 状态位于 `packages/ui/src/store/`；广播同步字段需防回环；UI 局部状态不应被误当作服务端事实。
- **功能点**：跨窗口只广播少量本机 UI 偏好；服务端事实走服务层而非广播。
- **关键代码/符号**：
  - 主 store：`packages/ui/src/store/index.ts`（`createZCodeStore`）
  - 广播白名单：`BROADCAST_FIELDS`（`index.ts:254`，仅 `theme/locale/uiFontSizePx/fontSmoothingEnabled/interfaceMode/notificationEnabled/hideProjectDeviceNames`）
  - 回环防护：模块级 `let applyingBroadcast=false`（`index.ts:294`）；`subscribe` 在该标志下 return（525-528），`onMessage` 内置位后 setter、`finally` 复位（543-582）——广播触发的 set 不再二次广播。
- **安全切面**：
  - 广播字段全部是本机 UI 偏好，**不含凭据/会话/任务**等敏感事实，从机制上避免敏感数据经广播泄露到其他窗口。
  - 服务端事实（用户/会话/任务/MCP）经 `zcodeSessionService` RPC 或 `mcpStore` 拉取，不进广播。
- **可扩展点**：若新增需跨窗口同步的字段，**先确认它是否含敏感信息**；含则禁止加入 `BROADCAST_FIELDS`，改走服务层。

---

# 第四部分：进程、协议与远程控制（安全核心）

## 4.1 Desktop 经 stdio 与 Agent 通信，协议严格校验

- **规则原文**：Desktop app 通过 stdio 与 Agent 通信；协议改动同步更新 `packages/shared/src/zcode-protocol/index.ts`，提供严格类型与运行时校验。
- **功能点**：单一协议契约文件，App 与 Agent 共享，zod 提供运行时校验。
- **关键代码/符号**：
  - 契约：`packages/shared/src/zcode-protocol/index.ts`（4717 行，75 个 zod schema，~257 个导出）；协议身份 `ZCODE_PROTOCOL_NAME/VERSION/V4_WIRE_VERSION`（139-142）
  - JSON-RPC 信封：`zcodeProtocolRequestSchema/NotificationSchema/ResponseSchema/ErrorSchema`（460-507）——全部 `.strict()`
  - 命令信封校验：`packages/shared/src/zcode-protocol-v4/command.ts` 的 `parseCommandEnvelope`（457）、`COMMANDS_REQUIRING_BASE_REVISION`（406）、`ROW_TARGETING_COMMANDS`（425）
  - stdio 传输（CLI 侧）：`apps/zcode-cli/packages/bootstrap/src/zcode-protocol/transport.ts`；V4 物理帧：`zcode-protocol-v4/wire.ts` + `wire-codec/wire-assembler/wire-reassembly.ts`（分帧/校验和/重组）
- **安全切面**：
  - **全量 zod `.strict()`**：未声明字段直接拒绝而非静默丢弃（历史 bugfix：漏声明字段会导致整条事件被丢）。
  - **display 载荷限长**：base64 图片 ≤200KB、≤2 张（200-220 行），防止 continuous/replayable 消息被扩成无界载荷。
  - **遥测字符集 regex 收紧**：`instanceToken: /^[A-Za-z0-9_-]{8,64}$/`（733-736）作为「隐私红线的机械保障」，路径/凭据无法通过校验。
  - **凭据类命令隔离**：`command.ts:168` 注释「仅 idle startNow 接受，防止 Secret/Ticket 进入普通 CommandInbox」——凭据类命令不进普通收件箱。
  - `ROW_TARGETING_COMMANDS` 强制 `baseLogEpoch`（CAS 防 stale）；长度上限 `workspaceIdentity ≤ 4096`、`remoteSessionId ≤ 256`。
- **可扩展点**：改动协议时同步更新 schema + 运行时校验，并同时验证 `desktop-continuous` 与 `web-remote-replayable` 两种链路语义（见 4.4）。

## 4.2 Main 职责边界（不承载业务状态）

- **规则原文**：Main 负责窗口、原生操作、进程调度和消息转发，不承载 task/session 业务状态。
- **关键代码/符号**：
  - Main 入口：`packages/desktop/src/main/index.ts`（`app.whenReady()` 2324、`createWindowInstance` 2091、首 Host fork 前的裁决 latch 844-847）
  - Main↔Host 调度：`packages/desktop/src/main/desktopHostProcess.ts`（`electronUtilityProcess` fork Host、`MessageChannelMain` 转发、`hostResponseMessageSchema.safeParse` 校验 Host 回包）
  - Main 路由中枢：`packages/desktop/src/main/taskRealtimeBus.ts`（`class TaskRealtimeBus`，只存 leases/streamBatches/sessionRoutes 等**路由元数据**，业务状态在 CLI/Host）
  - Host 进程入口：`packages/desktop/src/host/index.ts`（承载 zcode-agent 服务、cron/off-peak 调度、remote mirror）
- **安全切面**：Main 是可信边界（导航守卫、openExternal 校验、窗口隔离都在 Main）；业务状态下沉到 Host/Service，使 Main 被攻破时不直接泄露业务数据。Main↔Host 回包也经 `safeParse` 校验（不信任子进程）。外部 relay 与 Main 只做鉴权/配对/心跳/转发/attachment 调度，不保存任务队列/快照（见 4.5）。

## 4.3 window-scoped Local Host 与连接注册表

- **规则原文**：每个窗口一个 window-scoped Local Host；本地 workspace 共享该 Host；远程 workspace 由窗口内连接注册表管理，不另建 Desktop Remote Host。
- **关键代码**：`packages/desktop/src/host/windowRemoteConnectionRegistry.ts`（session 记录 `remoteSessionId`+`workspaceIdentity`，316 行登记 workspaceKeys；310 行 legacy 迁移）
- **安全切面**：连接注册表按窗口隔离远程连接，避免跨窗口串扰。

## 4.4 desktop-continuous 与 web-remote-replayable 双链路

- **规则原文**：Desktop 的 `desktop-continuous` 实时链路与手机的 `web-remote-replayable` 恢复链路必须明确区分；修改 stream/snapshot/queue/重连时同时验证两种语义。
- **关键代码**：`packages/server/src/http.ts:93`（`clientMode: "desktop-continuous" | "web-remote-replayable"`）、`zcodeAgentConnectionScope.ts`
- **安全切面**：本地 TTFT 遥测 emitter 仅当 `terminal-client + desktop-continuous` 且无远程身份时才挂载（`zcodeAgentConnectionScope.ts:928-932`），**远程不冒充本地可信通道**。
- **可扩展点**：改 stream/snapshot/queue 时必须两条链路都验证，防止恢复链路重放或越权。

## 4.5 外部 relay 与 Main：鉴权/配对/心跳/转发（不存业务状态）

- **规则原文**：外部 relay 与 Main 只做鉴权、配对、心跳、转发及 attachment 调度，不保存任务队列、快照等业务状态。
- **关键代码/符号**：
  - 鉴权契约（两侧共享）：`packages/shared/src/web-remote-relay/contract.ts`（`authInit`/`authAck`/`pairStatusQuery`，`errorCode = AUTH_FAILED|WRONG_PARAM|KICKED|INTERNAL|DEVICE_OFFLINE`，WS 路径 `/api/v1/remote/ws2`）
  - 设备身份（非敏感）：`packages/shared/src/protocol.ts:443-452`（`webRemoteControlRelayV2Device.deviceSid/userId/endpointOrigin`；**注释明确 `passHash` 必须存 credentialService，JWT 与一次性 token 不持久化于 AppSettings**）
  - Desktop Main 装配：`packages/desktop/src/main/web-remote-relay/`（`webRemoteControlTransport.ts` 一次性 token 放 WS URL query、generation 防竞态、AUTH_FAILED 重注册、KICKED 限速；`webRemoteControlV2Http.ts` JWT→一次性 token；`webRemoteControlDeviceStorage.ts` 只存非敏感身份）
  - 心跳：`packages/shared/src/web-remote-relay/adapters/heartbeat.ts`（watchdog）+ `domain/heartbeatTiming.ts`（INTERVAL 5s/JITTER 1s/ACK_TIMEOUT 15s，不补发休眠期间历史心跳）
  - 凭据剥离：`packages/shared/src/remoteTarget.ts:48-65`（`stripRemoteTargetSecrets` 在跨进程/长期内存前剥离 password/passphrase/token）
- **安全切面**：业务状态不下沉到 relay/Main，缩小被盗用后的爆炸半径；**一次性 token 只放 WS URL query，日志和对外错误只暴露固定原因**（`webRemoteControlTransport.ts:156`）；WS 错误可能含 token URL，不记日志；敏感凭据只进 credentialService（密文）。
- **当前状态**：✅ **审计 P2（二维码携带 passHash）已修复**——`web-remote-control.ts:178-179` 主动 `searchParams.delete("hash")`/`delete("t")`，`:196` 拒绝带 `hash`/`t` 的旧链接；V2 改短期一次性 token（16 随机字节、60s TTL、升级前原子消费）。
- **可扩展点**：可加设备级 PIN 二次确认；relay 契约可加端到端加密 payload；`webRemoteControlV2Http` 可加 mTLS。

## 4.6 CommandInbox 串行 admission + owner/lease 防护

- **规则原文**：已接受的 busy/running 输入由 CLI/runtime `CommandInbox` 串行 admission；Renderer 只保留未提交草稿与 pending optimistic overlay；保留 owner/lease、跨 Host 路由和 stale run 防护。
- **功能点**：命令 admission 统一入口，三类事实（in-flight/live input/settled）严格分离。
- **关键代码/符号**：
  - CLI 侧 CommandInbox：`apps/zcode-cli/packages/bootstrap/src/zcode-protocol-v4/command-inbox.ts`（`class CommandInbox` 164、`CommandInboxHost` 27、`GuardDecision` 19-23 = allow|stale|reject|noop）
  - 串行 admission：`AsyncGateRegistry`（142，per-session FIFO 尾链 promise，跨 gateway execute 直到 settle 才释放）；`admissionSeq` per-session 权威顺序
  - 幂等/去重：`requestIdentity`（92-130）= sha256(clientId+type+规范化 payload)，**排除 Host 派生字段与轮换凭据**（`requestAuth` 不参与请求身份）
  - **Main 侧 owner/lease 路由**：`packages/desktop/src/main/taskRealtimeBus.ts`（`acquireLease` 321，key=`workspaceKey\0taskId`；`handleOwnerCommandRequest` 850）
- **安全切面**：
  - **stale run 防护核心**：`handleOwnerCommandRequest` 中 `lease.runId !== command.runId` → **`STALE_TASK_OWNER_COMMAND`**（864-871）；`handleStreamOpPublish` lease owner/runId 不符直接丢弃；`releaseLease` owner+runId 双重匹配才释放。
  - **跨 Host 路由防护**：workspaceKey 可见性过滤（`shouldDeliver`/`target.workspaceKeys.has` 840-841）；`pending.ownerHostId !== owner.hostId` 丢包（912，防伪造 owner 结果）；`sessionRoutes` 定向投递不广播；`WindowRemoteConnectionTransitionStaleError`（`windowRemoteConnectionRegistry.ts:122`，远程连接换代）。
  - **CLI 侧 epoch+revision CAS**：`getLogEpoch`/`getRevision`（command-inbox.ts 32-34）先校验 epoch 再校验 revision。
  - **串行 admission**：`prepareDecision` 持有 session admission 时准备冷会话，不另设接受队列——避免并发准入竞争。
  - 三类事实严格分离：in-flight/live input 永远 pinned，只有 settled 进 512/session LRU。
- **可扩展点**：新增命令类型时，按是否需 CAS 决定加入 `COMMANDS_REQUIRING_BASE_REVISION` / `ROW_TARGETING_COMMANDS`，并在 `guard` 注入业务裁决。

---

# 第五部分：Workspace Identity（身份隔离安全边界）

## 5.1 workspaceIdentity 用于身份隔离，workspacePath 用于文件操作

- **规则原文**：`workspaceIdentity` 用于身份隔离；`workspacePath` 用于文件操作、命令 cwd、Git 和路径展示；身份 key 统一为 `workspaceIdentity?.trim() || workspacePath`。
- **功能点**：身份与路径分离——同一路径在不同远程主机是不同身份。
- **关键代码/符号**：
  - key 定义：`packages/ui/src/lib/workspaceKey.ts`（`getWorkspaceKey`，注释「不含 remoteSessionId：它描述连接实例，不改变 workspace 身份」）
  - 远程 identity 构造/解析：`packages/shared/src/remote-workspace-identity.ts`（`buildRemoteWorkspaceIdentity`/`parseRemoteWorkspaceIdentity`/`normalizeWorkspacePathForIdentity`）
  - 持久化 hash：`packages/services/src/paths.ts:220-235`（`getWorkspaceHash` = SHA-256(workspaceKey) 前 12 位）
- **安全切面（身份隔离核心）**：
  - **CR-01 修复**：`remoteWorkspaceTrustIdentity`（`remote-workspace-identity.ts:160-177`）保证远程授权键**永不落本地命名空间**——防止远程请求命中本地已有授权、不同服务器落同一键（跨服务器授权串号）。
  - **serverId 归一化**：`normalizeServerIdForIdentity`（小写、非法字符→`-`）+ SSH 用户名含冒号的解析收口，防止 identity 拼接歧义导致身份混淆。
  - 协议强制配对：`remoteSessionId` 存在时必须有 `workspaceIdentity`，且 row 地址与 meta 的 identity 必须相等（`zcode-protocol-v4/controller.ts:114`）；缺 identity 的远程描述符直接抛错（`desktopRemoteSessions.ts:324-326`）。
- **可扩展点**：新接口必须保留本地路径 fallback，远程 identity 复用统一构造/解析工具，**禁止业务代码手写 identity 格式**。

## 5.2 身份 key 应用于去重/绑定/缓存/队列/持久化/请求关联

- **规则原文**：身份 key 适用于去重、绑定、缓存、队列、持久化和请求关联；远程链路贯穿传递 `workspaceIdentity` 与 `remoteSessionId`，不得仅按路径匹配。
- **关键代码**（部分应用点）：
  - 连接作用域去重路由：`packages/services/src/zcode-agent/zcodeAgentConnectionScope.ts`（`workspaceKey(target)`）
  - UI 缓存键：`pluginManagementStoreLoading.ts:19`（`authorityKey\0workspaceKey`）、`skillStore.ts:51` 等
  - 桌面绑定键：`desktopRemoteSessions.ts:432`（`${workspaceIdentity}\0${workspacePurpose}`）
  - 草稿持久化：`chatComposerDraftStorage.ts:38`、终端隔离 `sidePaneTerminalSessionRegistry.ts:87`
- **安全切面**：所有隔离/缓存/绑定都以 identity（非路径）为键，从机制上防止「同路径不同主机」的串扰与越权。

---

# 第六部分：日志（脱敏与分级）

## 6.1 分层 logger 与脱敏

- **规则原文**：UI 用 `packages/ui/src/logger.ts`；Agent/session/runtime 服务用 `createServiceLogger(scope)`；不在日志写凭据、真实用户数据和内部服务地址。
- **关键代码/符号**：
  - Renderer logger：`packages/ui/src/logger.ts`（`logger.{debug,info,warn,error}`、`logger.lifecycle.*`；**生产构建下 renderer 日志整体 no-op**，`lifecycle.*` 仍经桥落盘；debug 不转发桌面桥）
  - Service logger：`packages/services/src/logger/serviceLogger.ts`（`createServiceLogger(scope,{pid,sink,isDebugEnabled})`，首参 `TraceId`，debug 默认门控到 development 环境，生产不落盘）
  - 共享前缀：`packages/shared/src/log-format.ts`（`formatLogPrefix(source,pid)`）
  - **日志导出脱敏**：`packages/desktop/src/main/exportLogs.ts`（`SENSITIVE_KEY_NAME_REGEX` 敏感族 + `NON_SENSITIVE_KEY_NAME_ALLOWLIST_REGEX` 白名单 + `redactValue`/`redactHeaderValue`/`redactConnectionStringCredentials`/`redactJsonStyleValues`，占位符 `REDACTED_PLACEHOLDER`，深度超限 `JSON_DEPTH_EXCEEDED` 防深递归）
  - 埋点脱敏：`packages/desktop/src/main/armsEventRedaction.ts`（`redactArmsEventBatch`）
  - 更新源脱敏：`packages/desktop/src/main/autoUpdater.ts`（`redactUpdateFeedUrlForLog`）
- **安全切面**：
  - 等级约定：`debug` 高频诊断生产不落盘；`info` 生命周期/权限结果；`warn` 可恢复异常；`error` 崩溃/握手失败/鉴权丢失。
  - 凭据本体加密落盘（`credentialService` 经 `cipherProvider.encrypt`），日志不接触明文。
  - 审计「已确认的正向控制」：日志导出存在敏感字段脱敏（token/authorization/password/api key/URL query），含 UTF-16 相关 bugfix 与测试。
- **可扩展点**：新增日志字段前，判断是否为敏感键；若是，加入 `SENSITIVE_KEY_NAME_REGEX` 或避免记录。新增埋点经 `armsEventRedaction` 脱敏。

---

# 第七部分：专项安全机制（重点扩展区）

## 7.1 凭据加密

- **功能点**：AES-256-GCM（随机 IV）加密凭据落盘。
- **关键代码**：
  - 当前实现：`packages/shared/src/credential-security/systemCredentialCipher.ts`（`createSystemCredentialCipher:321`；**OS keyring 优先 `systemKeyStore:250` → 0600 私有文件回退 `enablePrivateFileKeyFallback:59` → `ZCODE_CREDENTIAL_SECRET`/`_FILE` 环境变量**）
  - 默认存储路径：`~/.zcode/v2/credentials.json`（`credentialFile.ts`）
  - 来源钉扎：`enc:v2:os:` / `enc:v2:env:`；代次检查防跨进程覆盖
  - 旧格式兼容：`credentialCipherProvider.ts` 的 `createLegacyCredentialCipher`（**仅兼容旧容器，注释 193 行明确「默认运行时必须使用 createSystemCredentialCipher」**）
- **当前状态**：✅ **审计 P1 已大幅缓解**——新版默认走 OS keyring / 0600 私有文件，可推导的 `platform+homedir+username` fallback（`systemCredentialCipher.ts:184`）仅作**旧记录读取与迁移**用，不作默认运行时密钥。
- ⚠️ **残留风险**：legacy fallback 路径仍存在（兼容旧容器）；`ZCODE_CREDENTIAL_SECRET` 若弱口令仍弱化保护。
- **可扩展点**：可加 HSM/TPM；`credentialFile.ts` 可加 ACL 校验；推动旧 `enc:v1` 容器全部迁移后移除 legacy fallback；强制 `ZCODE_CREDENTIAL_SECRET` 最小熵校验。

## 7.2 主窗口导航边界

- **功能点**：挂载 `window.zcode` preload 的窗口，顶层导航只能停留在应用自身渲染入口。
- **关键代码**：`packages/desktop/src/main/desktopWindowChrome.ts:300`（`guardWindowNavigation`）、`313`（`isAppOriginMainWindowUrl`）；主窗口与更新状态窗口共用同一守卫。
- **安全切面**：Mermaid SVG `<a xlink:href>` 经 `dangerouslySetInnerHTML` 注入可触发顶层导航到任意页，preload 不随 origin 变化——守卫在 Main 统一拦截，非应用入口一律 `preventDefault` + warn 日志（不含 URL）。生产包忽略继承的 `ELECTRON_RENDERER_URL`，避免开发地址被当作可信来源。
- **运行时验收**：`packages/desktop/test/security/main-window-navigation-guard.runtime.test.mjs`（真实 Electron 加载生产守卫逻辑断言）。
- **可扩展点**：远程链接被拦后当前「静默拦截」；外开策略由 UI 层 `platform.openExternal` 决定（见 7.3）。

## 7.3 openExternal 协议校验

- **当前状态**：✅ **审计 P2 已修复**——`packages/desktop/src/main/desktopMainIpcRemote.ts:90` 的 `isAllowedExternalOpenUrl` 已实现协议白名单（`http:`/`https:`/`file:`），`shell.openExternal` 前在 358 行校验。
- **关键代码**：`isAllowedExternalOpenUrl`（90-97）、调用点校验（358）、`shell.openExternal`（385）。
- ⚠️ **残留风险**：白名单含 `file:` 协议（本地文件打开），需确认是否符合威胁模型；域名层面无白名单（任意 http/https 域名均可）。
- **可扩展点**：按需收紧——对 `file:` 增加路径前缀约束；对高风险操作叠加域名白名单；拒绝项统一记 warn 且不记录完整敏感 URL query。

## 7.4 Web HTTP server 鉴权

- **当前状态**：⚠️ **部分缓解**——`packages/server/src/entry-http.ts` 已支持 `ZCODE_SERVER_AUTH_TOKEN`（鉴权 token 可配置）与 `HOST`（绑定主机可配置）；`http.ts:362` 有 401 返回。但**默认仍未强制绑 `127.0.0.1`、token 非默认必填**。
- **关键代码**：`packages/server/src/http.ts:80-92`（`/ws`）、`95-114`（`/api/connect-remote`）、`159-188`（`/ws/remote/:id`）、`362`（401）、`entry-http.ts`（默认端口 3030）。
- ⚠️ **残留风险（P1）**：若用户把 server 绑到非 loopback / 容器端口映射 / 内网反代而未设 token，`/ws` 与 `/api/connect-remote` 会暴露本地/远程 workspace 服务能力（file/system/terminal/git），`/api/connect-remote` 可被滥用发起 SSH/WSL/Docker 连接探测。
- **可扩展点（高价值）**：默认显式绑 `127.0.0.1`；未设 token 时仅 loopback 可连、非 loopback 强制要求 token；三个端点统一鉴权中间件；生产构建禁用未鉴权入口并打印「不得公网暴露」警告。

## 7.5 Deep Link 与项目配置信任边界

- **功能点**：外部 `zcode://` URL、repository 文件、远端 workspace 都不属于用户级可信配置。
- **关键代码/规格**：`docs/security/deep-link-project-trust-boundary.md`、`docs/specs/workspace-hook-trust.md`
- **安全切面**：
  - Windows 协议命令把外部 URL 放 `--` 之后（`registerDeepLinkProtocol` 是注册 owner）；打包产物签名前关闭 `enableNodeCliInspectArguments`，使旧注册的 `--inspect` 也不能起调试器。
  - deep link path 在 filesystem probe 前拒绝 UNC/网络路径；打开前需用户确认，取消不缓存。
  - 项目配置只接受白名单扩展字段（`mcp`/`hooks`/`plugins.enabledPlugins`/`plugins.dirs`/`skill`/`command`），`network`/`storage`/`permission` 等运行参数**不生效**（schema 校验前排除）。
  - 项目 `plugins.options` 全部剥离；插件 `userConfig` 可进 MCP 命令/参数/环境变量/URL，不能因插件已安装就信任仓库提供的值。
- **可扩展点**：新增项目配置字段默认**不向项目开放**（默认拒绝）。

## 7.6 Workspace Hook Trust

- **功能点**：项目级 Hook 声明视为未信任代码，默认不进可执行路径（软门禁 fail-closed）。
- **关键代码/符号**：
  - 评估：`apps/zcode-cli/packages/core/src/hooks/workspace-hook-trust-evaluation.ts`（`evaluateWorkspaceHookEntry`、`trustKey(workspaceIdentity, hookDeclarationDigest)`）
  - 运行时准入：`workspace-hook-runtime-admission.ts`（`WorkspaceHookRuntimeAdmission`）；协调器 `workspace-hook-trust-coordinator.ts`
  - 持久 store：`apps/zcode-cli/packages/adapters/src/storage/workspace-hook-trust-store.ts`（`workspace-hook-trust-v1.json`；原子写 temp+fsync+rename，Windows EPERM/EBUSY 重试，corrupt 改名恢复）
  - 软门禁：`hooks/runner.ts`（`HookRunBlocked`，reasonCode `workspace_hooks_pending_trust`）
  - CLI：`apps/zcode-cli/packages/bootstrap/src/workspace-hook-trust-cli.ts`（`zcode hooks trust status|grant|revoke`）
  - 服务侧模型：`packages/services/src/hooks/workspaceHookSettingsModel.ts`
- **安全切面**：
  - discovery 只生成 immutable `WorkspaceHookBundleSnapshot`；Runtime admission 必须在 Hook lifecycle 与进程启动前完成。
  - 持久 Trust 只按 `workspaceIdentity + hookDeclarationDigest` 命中（远程授权键不落本地命名空间，见 5.1 CR-01）；入口脚本内容变化 → digest 变化 → 旧 trust 自动失效。
  - Trust 只能由受信任 Host 的设置页或 `zcode hooks trust` 建立；repository/环境变量/普通 permission answer 都不能授权。
  - managed `deny` 高于用户 trust；rollout gate 关闭时 hard block 不读 store；stale task/run/generation/snapshot 在 store mutation 前拒绝。
  - 观测隐私：日志只含 reason code、generation、identity 的 SHA-256 摘要、digest 短摘要，**不记命令原文/脚本内容/Trust payload**。
- **可扩展点**：`trustKey` 可扩展含 user/principal；trust store 可接 OS keychain；`evaluateWorkspaceHookEntry` 可加 policy 类型（如 domain allowlist）。

## 7.7 权限模式与危险命令审批

- **功能点**：危险命令识别与审批（Guarded V1）；`permissionMode` 按来源收紧；项目级权限。
- **关键代码/符号**：
  - 判定核心：`apps/zcode-cli/packages/core/src/permission/service.ts`（`PermissionService:98`，`checkPermission` 完整判定链）
  - broker：`apps/zcode-cli/packages/core/src/permission/broker.ts`（`DenyPermissionBroker`/`ManualPermissionBroker`，用户单次批准）
  - 危险命令识别：`apps/zcode-cli/packages/core/src/tool/handlers/guarded/command.ts:51`（`matchDangerousCommand`）+ 9 类规则（rm 递归/dd/mkfs、`git reset --hard`/`git clean -f`/`push --force`/`stash clear`/`worktree remove -f`、`rsync --delete`、CMD `rd/del`、`find -delete`、`robocopy /MIR|/PURGE`）
  - 审批生命周期：`tool/executor/permission-flow.ts` 系列（prepare→decide→register→publish→response→close）
  - Plan 进出：`permission/plan-mode-policy.ts`（`resolvePlanModeTransitionPermission`）
  - 项目规则持久化：`tool/executor/permission-rules-persistence.ts`
- **安全切面**：
  - 严格程度从严到宽：`plan > build > edit > guarded > yolo`；`bypassPermissions`/`dontAsk` 对应 yolo，父 guarded 时先收紧。
  - 危险命令 matcher **只作用于 Bash**；项目 allow / Hook allow **不能代批危险命令**；迟到的批准无效；broker 批准修改后的输入不重新判权。
  - 子任务继承父模式（guarded→guarded，yolo→guarded 收紧）；插件 agent 只在更严格时生效——防委派后借宽松模式免审批。
  - Plan 闸门只收紧不放行。
- **可扩展点**：`matchDangerousCommand` 可新增命令规则；`permission-flow` 可接额外 `sideEffectScope`；Plan gate 可新增 `allowedInPlanMode` 声明。

## 7.8 OAuth / JWT 会话

- **功能点**：401 自动刷新 token，失败自动登出；JWT 失效重启提示。
- **关键代码/符号**：
  - Host 权威 owner：`packages/services/src/oauth/oauthService.ts`（`OAuthService:124`；**`sessionMutationQueue:144` 会话变更串行队列**；`restoreCachedSessionState:279`；`logoutIfCurrentCredentialRequest:1241`；`logoutActiveSession:1254`）
  - 凭据存储：`oauth/repo/oauthCredentialRepo.ts`（`oauth:{provider}:access_token`/`refresh_token`、`zcodejwttoken`）
  - 401 广播：`packages/shared/src/oauth.ts:195`（`ZCODE_JWT_INVALID_BROADCAST_CHANNEL`）→ `packages/ui/src/root/useRootOAuthEffects.ts`
  - 重启 marker：`packages/ui/src/root/zcodeJwtInvalidRestartMarker.ts`（localStorage 一次性 marker）
  - Renderer 刷新：`packages/ui/src/hooks/useTokenRefresh.ts`
- **安全切面**：
  - **会话串行化队列 + generation CAS**：登录/退出/刷新串行，防跨进程竞态与旧会话串用。
  - 业务 token 精确匹配；空 200/普通 403 经 customerInfo 只读核验；`authFailurePolicy:"caller-handled"` 防拦截器递归清理。
  - `poll_token` 只走 `Authorization: Bearer` 不落日志；本机时钟偏差用服务端 `server_time` 抵消。
  - JWT 与一次性 token 不持久化于 AppSettings（见 4.5）；`oauth_pending_logins` 一次性取出即删（防跨 Tab CSRF）。
- **可扩展点**：`sessionMutationQueue` 可加跨进程互斥；`oauthCredentialRepo` 可加凭据轮换；restart marker 可扩展为多原因（CSRF/异地登录）。
- **相关规格**：`docs/oauth/jwt-401-auto-logout.md`、`jwt-expiry-reauthentication.md`、`jwt-invalid-restart-prompt.md`

## 7.9 CUA 权限 Broker

- **功能点**：macOS 电脑操作（CUA）helper 的权限代理、准入闸与生命周期隔离。
- **关键代码/符号**：
  - 准入闸：`packages/services/src/cua-permission-broker/cuaAgentAdmissionGate.ts`（`CuaAgentAdmissionGate`）
  - helper 安装：`cuaHelperInstaller.ts`（安装时验签 + 清除 quarantine xattr）
  - 传输：`stableCuaTransport.ts`、`cuaPipSession*.ts`；broker 实现 `packages/zcode-cua/broker-*.js`
  - env 隔离：`packages/shared/src/runtimeEnv.ts`（`ZCODE_CUA_PERMISSION_BROKER_TOKEN`/`_SOCKET` 在 `sanitizeZCodeRuntimeEnv` 黑名单）
- **安全切面**：
  - broker token 仅 scoped 到目标 `zcode-cua` MCP server，**不进 agent 全局 env、不传到其他 MCP/hook/Bash 子进程**（confused-deputy 防御）。
  - helper 启动前重验签（`SecCodeCheckValidity`，bundle id `dev.zcode.cua-helper`）；`--launcher-pid` 仅作 ancestry gate，还需 launcher 代码签名验证；`getpeereid`+`LOCAL_PEERPID` 验证 peer 在 launcher 进程树；`open` 前 `verifyInstalled` 重验签防 TOCTOU。
- **可扩展点**：`CuaAgentAdmissionGate` 可细化 capability；`stableCuaTransport` 可加端到端加密；token 绑定精确 pid 的 vouch/reverse-handshake 是已知跟进方向。
- **规格**：`docs/cua-permission-broker/zcode-cua-permission-broker.md`、`cua-agent-recovery-admission-gate.md`

## 7.10 MCP OAuth

- **关键规格**：`docs/mcp-oauth-client-auth.md`、`mcp-oauth-two-phase.md`
- **安全切面**：MCP 连接仍需通过既有连接信任；插件启动（含解释器探测）可能早于工具调用审批，故仓库提供的插件配置值不可信。

---

# 第八部分：安全功能扩展路线图

> 状态依据：审计报告 `docs/security/security-audit-2026-06-09.md` + 当前源码核对（2026-12-04）。
> ✅=审计发现已修复；⚠️=部分缓解/残留；🟢=可直接落地的扩展点。

## 8.1 审计发现的当前状态（已核实）

| 审计项 | 优先级 | 当前状态 | 位置 |
| --- | --- | --- | --- |
| 依赖漏洞（axios/protobufjs/basic-ftp/fast-uri/mermaid/dompurify/hono/electron） | P0 | ⚠️ 待办 | `pnpm update -r` 或 `pnpm.overrides` |
| Docker 发布脚本默认弱凭据 | P1 | ✅ 已清理（脚本已删除） | `scripts/` 已无 docker 前缀脚本 |
| Web server 未鉴权 `/ws`、`/api/connect-remote` | P1 | ⚠️ 部分缓解（token 可配但非默认必填） | 见 7.4 🟢 |
| 凭据 fallback secret 可推导 | P1 | ✅ 大幅缓解（默认 OS keyring/0600 文件，legacy 仅兼容） | 见 7.1 |
| `openExternal` 未校验协议 | P2 | ✅ 已修复（`isAllowedExternalOpenUrl` 白名单） | 见 7.3 |
| 二维码 URL 携带 `passHash` | P2 | ✅ 已修复（V2 短期 token，清理 hash/t） | 见 4.5 |
| 调试 Hono server 全局 CORS | P2 | ⚠️ 待办 | `apps/zcode-cli/packages/debug/server/index.ts:29` 🟢 |
| CI secret scanning | P3 | ⚠️ 待办 | pre-commit / CI 🟢 |

## 8.2 仍可落地的高价值安全扩展点

1. **Web server 默认绑 127.0.0.1 + 强制 token**（7.4）：非 loopback 未设 token 时拒绝启动。
2. **凭据 legacy fallback 退役**（7.1）：旧容器迁移完成后移除可推导 fallback；`ZCODE_CREDENTIAL_SECRET` 加最小熵校验。
3. **调试 server CORS 收紧 + 敏感端点 token**（`/api/network/ca.pem` 等）：默认仅本机 UI origin。
4. **`openExternal` 域名白名单**（7.3）：高风险操作叠加目标域名约束。
5. **CI secret scanning**：gitleaks/trufflehog 阻止 `.env*` 与高置信密钥入库。
6. **relay 端到端加密 payload / mTLS**（4.5）：进一步缩小 relay 被控后的影响。

## 8.3 新增安全功能的通用入口（务必遵守）

1. **先写 spec**：`docs/specs/` 或 `docs/security/`，定义信任边界 + 验收场景（见 1.1）。
2. **声明模块边界**：`architecture-policy.yaml` 声明 `requires`/`publicEntrypoints`（见 2.1）。
3. **特权操作走 4 步**：`platform.ts` 加方法 → `preload` 加通道+zod → main 最终鉴权 → Web 能力位默认关（见 3.1）。
4. **远程功能传 identity**：复用 `buildRemoteWorkspaceIdentity`，禁手写格式，授权键不落本地命名空间（见 5.1）。
5. **补 E2E/运行时验收**：`packages/desktop/test/e2e/` 或 `test/security/`，安全边界加定向工程测试（见 2.3）。
6. **日志脱敏**：敏感键入 `SENSITIVE_KEY_NAME_REGEX`，埋点经 `armsEventRedaction`（见 6.1）。
7. **跑门禁**：`pnpm typecheck && pnpm lint && pnpm architecture:check --changed && pnpm test:engineering:affected`（见 2.4/2.1）。

---

## 附：安全测试基础设施速查

- 运行时安全测试：`packages/desktop/test/security/`（`*.runtime.test.mjs`，真实 Electron）
- E2E 安全相关：`packages/desktop/test/e2e/auth-config/`、`conversation-session/permissions/`、`remote-control/authentication/`、`office-preview-security/`（fixture）
- 工程门禁：`pnpm test:engineering`、`pnpm test:architecture`、`pnpm verify:pre-push`
- 协议契约测试：CLI `apps/zcode-cli/packages/core/tests/guarded-mode.test.ts`、`subagent-plugin-permission-mode.test.ts` 等
