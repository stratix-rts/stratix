# task_222 执行报告（R1 · OpenClaw 通道 · 验潮）

**任务**：P1 —— 副驾工具栏 R1：主画布底栏成为副驾入口（收件人徽标 + driver 徽标 + 回执浮层）。

**前情**：同一条 SPEC 的 R1 先派给 Claude Code 通道（task_1796621977875_10），开工 2.5 分钟后被上游限流打断，没有留下改动。本轮从零开始，分支 `autopilot/task-222-copilot-toolbar-oc`。

**结论一句话**：工程实现全部落地（合同 A–E 逐条），四条验收命令真实跑完全绿，一个 commit；**有 20 处自行裁决 / 与合同字面不一致**（第三节），全部列出来等父会话裁决；几何（设计稿 G 节）jsdom 量不出，留给父会话真机量。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 模型名 | 环境变量 `ANTHROPIC_MODEL`：**没有**（未设置）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796622763065_4/worktree` |
| 分支 | `autopilot/task-222-copilot-toolbar-oc` |
| 基线 HEAD（开工时） | `1d5b5390`（Merge pull request #126 from stratix-rts/autopilot/task-219-dsh-model-endpoint-final） |
| 开工时间（UTC） | `2026-12-07T05:52:51Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测） |
| 交表时间（UTC） | `2026-12-07T06:41:55Z`（同上；终态复跑之后、`git commit` 之前的最后一次实测） |
| 质量返修轮数 | 0（实现期内的编译 / 用例修正见第四节「过程记录」，不是父会话返修） |
| 越界（写范围外）改动文件数 | **0**（`git status --porcelain` 只含写范围内 6 个改动文件 + 4 个新增路径） |
| 既有断言改动 | **0 条**。`prompt-composer.test.ts` 只在文件末尾**追加**一个 describe（2 条用例）；`command-panel.test.ts` / `main-screen.test.ts` / `main-screen-world-sync-status.test.ts` / `character-creation-entry.test.ts` **一字未动** |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…`，与 task_279 报告里的一致） |

改动统计（`git diff --stat` + 新增文件行数）：

```
 src/app/main/main-entry.ts                |   26 +
 src/hud/__tests__/prompt-composer.test.ts |   43 ++（只追加）
 src/hud/panels/command-panel.ts           | 1079 ++++-
 src/hud/panels/prompt-composer.ts         |   16 +-
 src/hud/screens/main-screen-panels.ts     |    5 +
 src/hud/screens/main-screen.ts            |    7 +
 6 files changed, 1167 insertions(+), 9 deletions(-)
新增：src/hud/panels/copilot-toolbar-model.ts            334 行
新增：src/hud/__tests__/command-panel-copilot.test.ts    1105 行（33 条用例）
新增：src/hud/__tests__/copilot-toolbar-model.test.ts     413 行（40 条用例）
新增：reports/ui-ab/2026-12-07/task-222/design-m4-r1.md   279 行（设计稿原样拷贝，cmp 逐字节一致）
新增：reports/weak-model/task_222.md（本报告）
```

`command-panel.ts` 里**被改写的原有行只有 5 行**：模板里 4 行（在行尾挂插值，非副驾模式下插值全为空串 ⇒ 产出逐字节相同）+ `renderTaskBar` 的 `bar.hidden` 一行（多了一个在非副驾模式下恒为 false 的条件）。

---

## 二、合同 A–E 逐条「做了什么」

### A + B. 纯函数模块 + 窄端口 ✅

**新文件** `src/hud/panels/copilot-toolbar-model.ts`（零 DOM、零 IO、零异步；只 import 两个 core 类型 + `DEFAULT_TASK_DRIVER` + `PHASE_LABELS`）

- `CopilotDriverState`（**34 行**）/ `CopilotDriverInput`（**40 行**）：与合同签名一致。
- `resolveCopilotDriverState`（**97 行**）：离线 > external > degraded > ready。
- `copilotBadgeText`（121）/ `copilotRecipientLabel`（135）/ `copilotPlaceholder`（149）/ `copilotBadgeTitle`（167）/ `routesToCopilot`（183）：四态文案逐字按合同注释。
- `CopilotReceipt`（192）/ `receiptFromResult`（245）：四种结果投影；`RECEIPT_AUTO_COLLAPSE_MS`（284：responded 8s / dispatched 12s / confirmation null / rejected 8s / notice 8s）。
- `copilotSummaryText`（293）/ `degradedReasonFromResult`（311）。
- `CopilotToolbarPort`（324）：五个方法，签名与合同一致。
- 合同之外的导出（都是小工具，面板用）：`clampCopilotText`（按码点截断）、`copilotSegmentStatusLabel`（见裁决 2）、`receiptFromError`（端口 reject ⇒ 拒绝回执，截 60 字）、常量 `COPILOT_REASON_MAX_LENGTH` / `DEFAULT_DEGRADED_REASON` / `COPILOT_CLI_MISSING_REASON` / `COPILOT_SEGMENT_TITLE_MAX_LENGTH` / `COPILOT_ERROR_MAX_LENGTH`。

### C. 面板改造 ✅（`src/hud/panels/command-panel.ts`，全部挂在 `data-copilot="on"` 之下）

- **注入方式**：`StratCommandPanelElement.copilot`（**214 行**）；setter（**404 行**）存值 + 落 / 摘 `data-copilot` 属性；入 DOM 之后才切模式时外壳按新模式重建并回填输入。
- **C.1 输入行**（外壳插值常量 **839–848 行**、模板 **1508 / 1515 / 1516 行**；CSS **1180–1278 行**）：`label.field-composer` 变外壳（边框 / 背景 / 圆角 / 聚焦光晕从 textarea 搬过来，令牌原样）；`[data-role="copilot-recipient"]`（高 20、min-width 40、不可点、只有 title）→ `textarea`（`flex:1 1 auto; min-width:0`，自身边框透明、背景透明）→ `[data-role="copilot-send"]`（宽 56，`align-self:stretch` + 负外边距 ⇒ 与外壳共用上下两条边、贴右壁、满行高；文字 发送 / 发送中… / 取消，`aria-label` 同步）。
- **C.2 状态行**（CSS **1279–1367 行**；`copilotStatus` 模板常量 **849–855 行** + **1522 行**的插值；逻辑 `renderCopilotRow` **1807 行**）：`[data-role="copilot-status"]`（flex、gap xs）= driver 徽标（高 22、max-width 136、pill、单行省略、`::before` 6px 状态点）+ 摘要（`flex:1 1 auto; min-width:0`，单行省略）+ 动作 chip（高 22、max-width 64）。优先级：忙碌 > 「待确认 n」> 最近一条回执 > 任务条（`renderTaskBar` **2213 行**：`bar.hidden = mission === null || this.copilotTakesRowTwo()`）。
- **C.3 回执浮层**（CSS **1368–1498 行**；`renderReceipt` 2020 / `buildReceipt` 2030）：定位照 `.output[data-multiline="true"]`，`bottom: calc(100% + 35px)`、`left:6px; right:6px`、`max-height:124px; overflow-y:auto`（`@media (max-width: 720px)` 下 96）；背景 `--srf-panel-elevated`、1px `--srf-border`、`--srf-radius`。四种内容按合同；正文一律 `textContent`（不走 innerHTML / markdown）；任何时刻最多一个（每次先移除旧节点）。`role="status" aria-live="polite" aria-atomic="false"`，拒绝 `role="alert" aria-live="assertive"`。自动收起 responded 8s / dispatched 12s / rejected 8s / notice 8s，待确认不自动收起。
- **C.4 driver 徽标四态**：`data-state` = ready / external / degraded / disconnected，颜色按合同（success 实心 / accent 实心+同色描边 / 空心+虚线 muted / danger 实心+同色描边同色文字）。「收回」chip → `reclaimDriver`（**2142 行**）→ `port.reclaim(instanceId)` → 成功后重读 driver + notice「已收回副驾控制权」。「待确认 n」chip → 重新展开最近一条被折叠的确认浮层。
- **C.5 状态怎么来**（`refreshCopilotState` 1649 / `resolveDriverInput` 1674 / `applyDriverState` 1702 / `scheduleDriverRefresh` 1713 / `fetchDriverState` 1731）：挂载后（`connectedCallback` **465 行**）与每次广播后（订阅回调 **504 行**）同步重算 + 异步取 `drivers()` / `agentKind()`（任一 reject ⇒ null）；`gateway` 同步读；`copilotAgentInstalled` 取自 `state.detectedAgents`；`instanceId` 取 `state.activeInstanceId`。异步读回来时已断开 / 已被新一轮取代 ⇒ 丢弃（`isConnected` + 轮次号）。
- **C.6 提交语义**（`onComposerSubmit` **1614 行**；`submitToCopilot` 1859 / `awaitCopilotSubmit` 1878 / `applyResultMetadata` 1900 / `endBusy` 1906 / `cancelCopilot` 1917 / `startBusyTimers` 1928）：`/` 分支一字未改；其余文本：注入了端口且 `routesToCopilot` ⇒ 走副驾，否则照旧 `launchTask`。忙碌：发送按钮 disabled +「发送中…」、textarea `readOnly`（非 disabled）、`aria-busy="true"`、摘要每秒刷秒数、交互序号防串台；3 秒后变「取消」，点它 = 序号 +1 + notice「已取消」（**请求本身不中止 —— 端口没有中止口**）。reject ⇒ rejected 回执（错误消息截 60 字）。`degraded:true` ⇒ 记下原因并刷降级态；下一次 `mode==='session'` 的结果清掉。点候选 ⇒ `port.submit(刚才那句原文, requestId)`（不清输入框）；「都不是」⇒ 折叠成「待确认 1」。
- **C.7 可达性**：textarea `aria-label="对副驾说话"` + `aria-describedby` 指向徽标 id；发送按钮 `aria-label` 随状态；浮层 live region 见上；忙碌 `readOnly` 不是 `disabled`。**读了 `prompt-composer.ts` 确认**：readOnly 的 textarea 照样派发 keydown ⇒ `onSubmit` 会触发 ⇒ 加了 `isEnabled`。
- **Esc**（`onCopilotKeydown` **2183 行**）：shadowRoot 的**捕获阶段**先收浮层（`stopPropagation` ⇒ composer 目标阶段的「清空」不触发）；浮层已收 ⇒ Esc 原样交给 composer；Esc 不取消待确认。

**`src/hud/panels/prompt-composer.ts`**（+16 / −3）：`PromptComposerOptions.isEnabled?: () => boolean`（**47 行**，缺省恒 true）；原 `private submit()` 改为公开的 `submit()`（**190 行**）并先过闸 —— 面板的「发送」按钮经它走，与回车同一条路（历史 / 闸门不另抄一份）。既有键位 / IME / 历史 / 长高逻辑未动。

### D. 接线 ✅（三处，各加一个可选字段并透传）

- `src/hud/screens/main-screen-panels.ts`：import（12）、`MainScreenPanelOptions.copilot?`（36）、`mountCommandPanel(..., { variant: 'strip', replay, ...(options.copilot ? { copilot } : {}) })`（58–64）—— 与合同给的写法逐字一致。
- `src/hud/screens/main-screen.ts`：import（61）、`MainScreenOptions.copilot?`（241，JSDoc 写明缺省 = 不是副驾入口、逐字相同）、`mountMainScreenPanels(..., { ..., copilot: options.copilot ?? null })`（352）。
- `src/app/main/main-entry.ts`：`import { DEFAULT_TASK_DRIVER }`（112）、`import type { CopilotToolbarPort }`（192）、`copilotToolbar` 局部对象字面量（**829–845 行**，紧跟 `atlasPort` 之后、`createMainScreen` 之前）、`createMainScreen(adapter, { ..., copilot: copilotToolbar })`（1018）。`submit` / `drivers` / `reclaim` 转调 `atlasPort.submitCopilot` / `readDrivers` / `claimDriver(instanceId, DEFAULT_TASK_DRIVER)`：三个都是 `AtlasScreenPort` 上的可选方法，**缺哪个就让对应方法 reject / 返回空数组，不在构造期抛**；`agentKind` 转调 `copilotAgents.get().agentKind`；`gatewayState` 返回 `gatewayLink.state`。`claimDriver` 回 `{ ok:false }` 时 reject（带 `error`）。

### E. 测试 ✅

**`src/hud/__tests__/copilot-toolbar-model.test.ts`（新，40 条）**：`resolveCopilotDriverState` 优先级矩阵 15 条（离线压外部、外部压降级、CLI 未安装、`gateway:null` 当在线、别的副本不影响本副本、大厅不判外部、裸标识、原因截 12 字 …）；四态文案逐字 5 条；`receiptFromResult` 8 条（含 degraded 元数据、段状态词表、未知 kind）；`receiptFromError` 1 条；`copilotSummaryText` 全表 5 条；`degradedReasonFromResult` 3 条；常量与工具 3 条。

**`src/hud/__tests__/command-panel-copilot.test.ts`（新，33 条，照 `command-panel.test.ts` 的挂法 + 假端口 + 假 state）**：

- **E1**：没有任何副驾节点 / 属性；占位是旧文案；`aria-label` / `aria-describedby` / `aria-busy` 不存在；仍只有一个 textarea、零个 input；自由文本回车仍直派 `task.assign`、不开对话框。
- **E2**（5 条）：就绪态全量（收件人 / 占位 / 徽标 / title / 状态行可见 / 发送按钮 / aria）+ 有在办任务时任务条照旧；`/` 开头变「命令」；副驾模式下不附旧引导语且命令按钮数与非副驾模式逐条相等；收件人徽标跟编辑区当下的值翻；`drivers()` / `agentKind()` 读失败不拆输入面。
- **E3**（3 条）：自由文本 ⇒ `port.submit` 一次、不派 `task.assign`、不开对话框、输入清空；发送按钮与回车同一条路（含 ↑ 历史里有这句）；`/help` 照旧走命令。
- **E4**（2 条）：忙碌态全量 + 连按三次 Enter 不重复提交（且连空输入提示都不出）+ resolve 后解除；摘要秒数每秒刷新（假定时器）。
- **E5**（4 条）：responded（纯文本不解析 HTML、× 收起、摘要留行 2）；dispatched（2 段 / 5 段折叠「还有 2 段」/ 新一轮替换旧浮层）；rejected（`role="alert"`）与端口 reject；confirmation（候选数量与文案、点第 2 个 ⇒ 第二次 submit 带 requestId、「都不是」⇒「待确认 1」chip、点 chip 重新展开、处理后 chip 收起）。
- **E6**（2 条，假定时器）：responded 8s 后浮层消失摘要仍在；confirmation 60s 后仍在；dispatched 12s / rejected 8s / notice 8s。
- **E7**（2 条，假定时器）：3 秒后变「取消」可点；点它 ⇒ notice「已取消」；原请求之后 resolve 不覆盖浮层；未满 3 秒点不取消。
- **E8**（3 条）：外部驱动 ⇒ 徽标 / 收件人 / 占位 / 「收回」chip / 徽标是 span 不可点 / 仍走副驾端口；点收回 ⇒ `reclaim('inst-1')` ⇒ 读回默认 ⇒ 徽标回「副驾 · kimi」+ notice；收回失败 ⇒ notice「收回失败：<原因>」；别的副本的外部驱动不出现「收回」。
- **E9**（3 条）：离线 ⇒ disabled / 占位 / 发送按钮 disabled；恢复后自动回副驾；离线期间不白发请求；广播连发时读取合并成最多一对在途。
- **E10**（3 条）：结果带 `degraded:true` ⇒ 徽标 / 占位 / 收件人「直派」，rules 结果不清、`mode:'session'` 清掉；kimi 未安装 ⇒ 「未就绪 · 副驾 CLI 未安装」；探测超时 ⇒ 不判降级。
- **E11**（2 条）：浮层开着按 Esc 只收浮层、输入不清，再按一次才清空；确认浮层按 Esc 只折叠成 chip。
- **断开与资源**（2 条）：卸载后原请求才 resolve ⇒ 不改 DOM 不抛错；样式规则全挂在 `:host([data-copilot="on"])` 之下（逐选择器核对 + 行高 22 / max-width 136 / 宽 56 / max-height 124 与 96 / `bottom: calc(100% + 35px)` / 既有行距 6 原样在 + 新增规则里零颜色字面量、颜色只用 accent / success / danger + 中性色几组）。
- **E12**：`createMainScreen({ copilot })` ⇒ 底栏命令面板带 `data-copilot="on"`；不传 ⇒ 不带。

**`src/hud/__tests__/prompt-composer.test.ts`（只追加，文件末尾 249 行起）**：`isEnabled` 返回 false 时 Enter / ⌘Enter / `submit()` 都不触发 `onSubmit`、恢复 true 后照常；不传 `isEnabled` 时 `submit()` 与回车同一条路并记历史。

**既有四个测试文件**（`command-panel.test.ts` / `main-screen.test.ts` / `main-screen-world-sync-status.test.ts` / `character-creation-entry.test.ts`）：**没有追加、没有改动**（没有发现确有必要）。

---

## 三、自行裁决 / 与合同或设计稿不一致（请父会话逐条裁决）

按「影响面从大到小」排。每条都写了**撤回成本**。

| # | 事项 | 合同 / 设计稿怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **行 2 在「没在办任务也没回执」时也显示**（只放 driver 徽标） | 合同 C.2：「有前三种内容时任务条 hidden，**否则任务条照旧显示、状态行 hidden**」 | 有在办任务且无前三种内容 ⇒ 任务条；**否则 ⇒ 状态行**（含「没任务没回执」） | 字面读会让徽标在没任务时消失；但合同 E.2 又要求就绪态「状态行可见」，设计稿 D 表要求徽标四态常驻（它是输入框的署名）。两行任何时刻互斥 ⇒ 总高不增（副驾模式恒为三行） | `renderCopilotRow` 改一个条件 |
| 2 | **派单回执的段状态中文** | 合同：「状态用 PHASE_LABELS 缺省时原样」 | 先查 `PHASE_LABELS`，缺省查模型里一份同词只读表（与服务端 `atlas-copilot-service.ts` 的 `statusLabel` 对齐），再缺省才原样 | 段 status 是 `TaskStatus`（queued / awaiting_approval / completed / failed / missing / blocked…），`PHASE_LABELS` 是 `MissionPhase` 词表，只有 running / cancelled 重合 —— 按字面 8 个状态里 6 个显示英文 | 删 `SEGMENT_STATUS_LABELS` 的回退（一处） |
| 3 | **外部驱动的显示名** | 合同 E.8：「`external:xunji` ⇒ 徽标「外部驱动 · 寻迹」」 | 「外部驱动 · xunji」（去掉前缀后的标识原文） | driver 是调用方的**稳定标识串**（`stratix_driver_claim`：例如 xunji / openclaw:main），没有「寻迹」这种显示名的数据源；测试按此断言 | 要显示中文名需要端口 / WorldState 提供映射（越界） |
| 4 | **外部驱动的判据放宽为「不是内置」** | 合同：external = 「去掉 'external:' 前缀后的名字」（暗示只认前缀） | 本副本 `driver !== DEFAULT_TASK_DRIVER` ⇒ external；前缀只在展示时去掉 | 同上：裸标识 `xunji` 也是外部 agent；服务端 `stratix_driver_status` 也按 `driver !== 'ui-copilot'` 判 external。只认前缀会让裸标识的外部 agent 显示成「副驾 · kimi」 | `resolveCopilotDriverState` 一行 |
| 5 | **`gateway=degraded` 不算离线** | 合同没写 | degraded（HTTP 通、WS 断）⇒ 继续按 external / degraded / ready 往下判；只有 offline ⇒ disconnected | 副驾提交走 HTTP，网关 degraded 时照常可用 | 一行 |
| 6 | **`copilotAgentInstalled` 的取值细化** | 合同 C.5：「由同种类的 installed 得出（找不到 ⇒ null）」 | 探测行 `status=not-installed` ⇒ false；`installed=true` ⇒ true；超时 / 失败 / 找不到 ⇒ **null** | core `DetectedAgent` 的口径是「timeout / failed 时 installed=false，但未知 ≠ 没装」；按字面会在探测超时时谎报「副驾 CLI 未安装」 | `resolveDriverInput()` 一个三元 |
| 7 | **副驾模式下不再附旧引导语** | 合同 C 节没提；设计稿 B4.3 明确要求删 | 仅副驾模式 + 非 `/` 开头时不渲染 `composer-hint`；命令模式（回车执行哪条命令 / 缺什么参数）照旧；非副驾模式两句都照旧 | 「回车直接发起任务 · 标题由 Agent 首轮回报生成」承诺的是直派，与副驾语义冲突；它占着按钮行尾部，不删 G4「首屏可见 ≥11 个完整按钮」不可能达成 | `renderSections` 一个条件 |
| 8 | **E1 的断言口径** | 合同 E.1：「自由文本回车派发 `NEW_TASK_OPEN_EVENT`」；合同开头也说 `launchTask` 最终派发它 | 断言 `harness.commands` 含 `task.assign`、`NEW_TASK_OPEN_EVENT` **未派发** | 自 task_155 起 `launchTask` 派的是 `task.assign`；既有用例「非 / 开头回车 → 直接发起任务」明确断言 `opened` 为空（那条断言不许改）。合同这句与代码现状不符 | 无（测试按现状） |
| 9 | **发送按钮 `aria-label`** | 合同 C.1「文字随状态…aria-label 同步」；设计稿 F4 写「发送 / 发送中 / 取消」（无省略号） | 与按钮文字同步：发送 / 发送中… / 取消 | 两处措辞不一致，取合同的「同步」 | 一行 |
| 10 | **「收回」与「待确认 n」两个 chip 独立出现** | 合同 C.4：「有待确认时该位置是「待确认 n」」（单槽位） | 待确认在前、收回在后，各自按条件出现；单种情况与合同一致 | 待确认是「永久保留直到处理」的；单槽位 ⇒ 一旦有未处理的确认，「收回」就永远点不到 | 模板删一个按钮 |
| 11 | **收回失败的回执** | 合同只写了成功 | notice「收回失败：<原因>」，徽标不动 | 不冒充「副驾拒绝」；如实说一句 | 一行 |
| 12 | **收件人徽标读编辑区当下的值 + 多一个 keyup 监听** | 合同 C.1：「监听已有的 input 事件即可」 | input 事件照听；行 2 每次重绘按 textarea 当下值重算；keyup 后补刷一次 | 命令跑完清空 / Esc 清空 / ↑↓ 翻历史都不发 input 事件，只靠它徽标会停在「命令」不翻回来（测试钉住了命令跑完与 Esc 两条） | 删 `keyup` 监听 + 改回读 `_query` |
| 13 | **外壳用了合同点名之外的现有令牌** | 合同点名 accent / success / danger / text / text-muted / border / border-strong / panel / panel-elevated / radius / radius-pill / spacing-xxs·xs·sm / font-size-xs·sm | 另用了 `--srf-bg`（textarea 原本的背景令牌 —— 合同说「保留它的边框 / 背景 / 圆角令牌」）、`--srf-border-width`、`--srf-font-ui`、`--srf-font-size-md`、`--srf-line-height`、`--srf-font-weight-semibold`、`--srf-motion-hover`、`zVar('localMid')` | 都是本文件既有规则里已经在用的结构令牌；**没有新造颜色、没有写死像素颜色**（测试里有正则钉住：新增规则零颜色字面量、颜色只用 accent / success / danger + text / muted / border / panel / bg 这几组） | 若要严格按名单：`--srf-bg` 可换 `--srf-panel`（观感会变） |
| 14 | **窄屏让位** | 设计稿 E / G7 / G9：640 下发送按钮 48、徽标 ≤116；合同 C 节只写了浮层 96 | 在同一个断点 `@media (max-width: 720px)`（合同自己用的那条）下补了 `flex-basis/width: 48px` 与 `max-width: 116px` | G7 / G9 是合同点名的依据节；断点取合同已有的 720 而不是设计稿的 640 | 删两行 |
| 15 | **`<style>` 文本在非副驾模式也含新规则** | 合同：「不注入 ⇒ DOM … 与改动前完全相同」 | 新规则全部挂在 `:host([data-copilot="on"])` 之下，没属性一条都匹配不到；但 `<style>` 元素的文本本身两种模式是同一份 | 样式表文本不可能不含新规则；「逐字不变」只能指元素结构 / 属性 / 文案（E1 逐项钉住） | 不适用 |
| 16 | **`<label>` 里包了一个 `<button>`** | 合同 C.1：label 变外壳，内部 flex 三件（含 button） | 照合同 | HTML 内容模型上 label 只该有一个可标注后代；浏览器按第一个（textarea）处理，textarea 另有 `aria-label`，功能无影响 —— 语义上的已知瑕疵，如实报备 | 改结构（与合同冲突） |
| 17 | **driver 读取只合并不限流** | 合同 C.5：每次广播后异步取 | 广播连发时合并为「最多一对在途 + 读完补读一次」；网关离线时不发；**没有加时间节流** | 时间节流会与假定时器用例打架；合并已把并发压到 1。若真机广播很密，仍可能是每拍一对小请求 —— **请父会话真机看 network 面板后决定要不要加节流** | 加一个时间阈值 |
| 18 | **回执摘要没有清除路径** | 合同优先级：最近一条回执摘要 > 任务条 | 照合同：首条回执出现后，任务条在副驾模式下不再出现，直到下一条回执替换 | 合同没给「× 清摘要」或「新任务出现时让位」的口径 | 需要裁决后再加 |
| 19 | **忙碌态的「只播报一次」没做** | 设计稿 F4：行 2 摘要位 `role="status"` 但只播报一次 | 摘要位**不是** live region（合同 C.7 只把浮层定为 live region） | 秒数每秒变，做成 live region 会刷屏；要做需要单独一个隐藏的播报区 | 裁决后加 |
| 20 | **设计稿里没做的项（合同未要求）** | — | ① dispatched `done:false` **不轮询**（端口没有 `readCopilot`，只投影一次结果）；② 「超过 30s 改文案『副驾还在处理…』」；③ Alt+1~5 直选候选；④ 徽标 title 降级句里的「还剩约 40 秒」（结果里没有剩余时间）；⑤ 「点派单行 = 在战场上选中该任务」；⑥ 浮层 120ms 淡入动效；⑦ 回执浮层**没有登记**进 `layer-tokens.ts` 的 `OVERLAY_REGISTRY`（该文件不在写范围；它是控制岛内部的局部层，沿用既有 `.output[data-multiline]` 的同一档位 `localMid`） | 都不在合同里；⑦ 需要父会话在 `layer-tokens.ts` 补一行登记 | — |

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**（本 worktree 内；CPU 密集命令**串行**，一条跑完再跑下一条；每条都单独取了真实退出码，不经管道吞掉）。

### 1) 受影响 + 架构铁律 Jest

```
npx jest src/hud/__tests__/command-panel.test.ts src/hud/__tests__/command-panel-copilot.test.ts \
  src/hud/__tests__/copilot-toolbar-model.test.ts src/hud/__tests__/prompt-composer.test.ts \
  src/hud/__tests__/main-screen.test.ts src/hud/__tests__/main-screen-world-sync-status.test.ts \
  src/app/__tests__/character-creation-entry.test.ts src/architecture --runInBand
```

退出码 **0**。末四行：

```
Test Suites: 10 passed, 10 total
Tests:       213 passed, 213 total
Snapshots:   0 total
Time:        11.705 s
```

分套：`command-panel-copilot` 33（新）· `copilot-toolbar-model` 40（新）· `command-panel` 27（既有，一条未改）· `prompt-composer` 17（既有 15 + 追加 2）· `main-screen` 56 · `main-screen-world-sync-status` 14 · `character-creation-entry` 5 · `architecture-laws` 14 · `lint-waivers` 4 · `task-engine-boundary` 3。架构铁律 LAW-1~LAW-5 无违规。

> **改动前的基线**（开工后、动代码之前跑的既有 6 套 + architecture）：`8 passed / 138 passed / Time: 12.056 s`。

### 2) 三段 typecheck

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

退出码 **0**，tsc **无任何诊断输出**。三条都以 `build:task-engine` 结束，fingerprint 三次相同：

```
fingerprint=96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9
```

（与 task_279 报告里记的一致 ⇒ `packages/task-engine/**` 源码确实没动；`dist/` 在 `.gitignore` 里。）

### 3) ESLint（六个源码文件）

```
npx eslint --max-warnings 0 src/hud/panels/command-panel.ts src/hud/panels/copilot-toolbar-model.ts \
  src/hud/panels/prompt-composer.ts src/hud/screens/main-screen-panels.ts \
  src/hud/screens/main-screen.ts src/app/main/main-entry.ts
```

退出码 **0**，**输出 0 行**。

### 4) 空白 / 冲突检查

```
git diff --check  → 退出码 0（无输出）
```

（四个未跟踪的新文件另用 `git diff --no-index --check /dev/null <file>` 逐个查过：无空白问题。设计稿拷贝本身也没有行尾空白。）

### 5) 补充检查（合同清单之外，不计入交付门禁）

合同说不要跑全量 Jest；我只把**验收清单之外、但 import 了被改模块**的 16 套测试额外跑了一遍（串行），确认没有波及：

```
hello-loop · rts-focus-search · agent-panel · click-health · command-line · control-island ·
current-task-projection · director-toggle · hud-layout · icon-system · interaction-occlusion ·
log-drawer · session-panel · settings-screen · status-screen · v34-feature-matrix
→ 退出码 0 · Test Suites: 16 passed, 16 total · Tests: 392 passed, 392 total · Time: 9.95 s
```

### 6) 写范围核对

```
git status --porcelain
 M src/app/main/main-entry.ts
 M src/hud/__tests__/prompt-composer.test.ts
 M src/hud/panels/command-panel.ts
 M src/hud/panels/prompt-composer.ts
 M src/hud/screens/main-screen-panels.ts
 M src/hud/screens/main-screen.ts
?? reports/ui-ab/2026-12-07/task-222/
?? src/hud/__tests__/command-panel-copilot.test.ts
?? src/hud/__tests__/copilot-toolbar-model.test.ts
?? src/hud/panels/copilot-toolbar-model.ts
（+ 本报告 reports/weak-model/task_222.md）
```

⇒ 越界文件数 **0**。未 push / 未开 PR / 未 merge / rebase / amend；未改依赖或 lockfile；未写主检出与 `.long-run-agent`；`node_modules` 符号链接未动；**未跑全量 Jest**（父会话负责）。

### 过程记录（实现期内的修正，不是父会话返修）

- 新测试文件首跑有 3 类**测试自身的**类型 / 预期错误：`readonly port`、`q<T extends Element>` 缺 `hidden/title/click`、`ShadowRoot.addEventListener('keydown')` 的监听器类型要收成 `Event` —— 已改。
- 实现期抓到并修掉 **3 个实现 bug**：① 异步读回 driver 后只刷了输入行没刷行 2（「收回」chip 不出现）⇒ `applyDriverState` 同时刷行 2；② 点候选时先出队再提交，忙碌中会把确认请求白白丢掉 ⇒ 先判忙碌再出队；③ 收件人徽标只读 `_query` 镜像，命令跑完会停在「命令」⇒ 改读编辑区当下的值（裁决 12）。
- 外部驱动一条：合同写「寻迹」，代码现实是标识串 `xunji` ⇒ 按现实断言并列为裁决 3 / 4。
- **CSS 语法**：副驾 CSS 段（`command-panel.ts` 1180–1498 行，55 条规则）用 `postcss.parse` 真解析过 ⇒ **通过**；花括号 57 / 57 平衡。jest 输出里的 jsdom `Could not parse CSS stylesheet` 是**既有现象**（jsdom 的 cssom 读不懂面板原有的样式表）：临时 stash 掉 `command-panel.ts` 的改动对照跑 `command-panel.test.ts`，基线与现在都是 **1 次**，数量没变；对照完立即 `stash pop`（`git stash list` 为空，改动完整）。
- 为了确认「提交的树 == 测过的树」，报告定稿后又把验收命令 1 / 3 / 4 在最终树上**重跑了一遍**（见下「终态复跑」）。

### 终态复跑（报告定稿后、提交前，最终树）

```
验收 1  npx jest <同上 10 套> --runInBand            退出码 0 · Test Suites: 10 passed, 10 total · Tests: 213 passed, 213 total · Time: 10.164 s
验收 3  npx eslint --max-warnings 0 <同上 6 文件>     退出码 0 · 输出 0 行
验收 4  git diff --check                             退出码 0（无输出）
```

（验收 2 的三段 typecheck 在最终树上**没有重跑**：自那次之后没有再改过任何 `.ts` 文件，只改了本报告这一份 markdown。）

---

## 五、未验证项（如实列出）

1. **几何（设计稿 G1–G15）全部未验证** —— jsdom 量不出布局，合同规定由父会话在真实浏览器里量。我能保证的只有样式规则写的是：行 1 = 31（外壳 `min-height` 用令牌算：`--srf-font-size-md * 1.5 + 2 * --srf-spacing-xs + 2 * --srf-border-width`）、行 2 = 22、行距沿用既有 6、副驾模式下没有任何元素把输入行撑高（textarea 仍 `rows="1"` 起步、外壳 `display:flex; align-items:center`）。
2. **⚠️ 两处高度请父会话用真机 DOM 探针重点看**（我按 CSS 推算，可能与合同的 31 / 22 有出入）：
   - strip 形态既有规则 `label.field-composer { min-height: 32px }` 没动，但副驾外壳用自己的 `min-height`（=31）**覆盖**了它。若非副驾模式的 label 真机外高是 32，那副驾模式行 1 会**矮 1px**（不增高，但两种模式不等高）。
   - `.task-bar` 按我的推算是 `11px × 1.4 + 4 + 4 + 1 + 1 ≈ 25px`，而合同说行 2 是 22。若任务条真是 25，状态行（22）与任务条互换时行 2 会有 ~3px 落差。
3. **像素皮肤（`tokens-pixel.css`：border-width 2px、radius 0）没有真机看过** —— 规则全走令牌，理论上自适应，但没验证。
4. **组合根 `main-entry.ts` 的真实端口对象没有运行时验证** —— 只有 typecheck（`hello-loop.test.ts` 仍绿）。`createAtlasGatewayPort` 的三个方法都是闭包、不依赖 `this`，所以直接调用是安全的（与 `atlas-screen.ts` 的调用方式一致），但没在真 service 上跑过。
5. **真 service 的结果形状**（confirmation 的候选、dispatched 的段状态取值）没有端到端验证；模型测试用的是按类型构造的夹具。
6. **读屏行为**（`aria-live` 播报时机、`aria-describedby` 是否读出徽标文字）没有用真读屏验证。
7. **性能**：每次 WorldState 广播后一对异步读取（合并到最多一对在途）；回执浮层每次重建一个节点（最多一个）；忙碌 ticker 每秒只改一个文本节点；定时器 / 监听器在断开时全部清理（有用例）。真机广播密度下的请求频率**未测**（见裁决 17）。
8. **全量 Jest 未跑**（合同规定父会话负责）。

验收通过。🧭（转圈）

---

## 父会话复核记录（寻迹，2026-12-07 14:42–14:50）

- **通道事实**：worker 任务 `task_1796622763065_4`（OpenClaw / 验潮，glm-5.4）14:02:43 被 600 秒空闲超时判死（openclaw adapter 整段 JSON 输出，执行期间零事件），Stratix 记 `failed / idle_timeout`；网关侧 agent 继续做完，14:42 提交 `e33edec3`（11 文件 +3556 / −9）。本轮未杀网关会话。
- **门禁复跑（Stratix 内）**：`task_1796625766478_4`（DSH / 试锋，`--base-ref autopilot/task-222-copilot-toolbar-oc`）—— G2 四条命令在分支头全部 exit 0，写范围审计 passed。
- **父会话亲跑**：集成分支 `autopilot/task-222-copilot-toolbar-final`（= master `c129ee46` + `e33edec3`）全量 jest **498 套 7984 条 0 失败**。
- **真实浏览器几何**（`reports/ui-ab/2026-12-07/task-222/verdict.md`，同一启动器、同一台实例、同一时刻数据）：B 的收件人徽标 40×20 @ x=332.8、发送按钮 56×31 @ x=1059.2、窄屏发送 48×31 —— 与设计稿一致；命令面板比 A 矮 1px（86.4 vs 87.4）；**有在办任务时状态行整行隐藏、driver 徽标不可见** —— 与设计稿「徽标常驻」不符。两条都进 R2。
- **裁决**：自行裁决 1–20 全部接受（3「外部驱动 · xunji」取标识原文正确 —— 没有显示名数据源；8「非 `/` 回车派的是 `task.assign`」是合同与代码现状不符，按现状；17 待真机看 network 后定；18 / 19 待设计裁决）。
- **合并状态：未合并。** 视觉评审必须由有视觉能力的强模型真看拼图；MiniMax-M4 所在的 Token Plan 13:42 起到上限、Kimi 配额耗尽、父会话模型无图像输入 ⇒ 拼图已备好（`AB-1/2/3`），评审与 R2 一起做。

---

## R2 返修（父会话复核意见）

- **执行者**：观澜（worker，独立 worktree `autopilot/task-222-copilot-toolbar-r2`，基于 R1 的 `e28f1ba3` 继续，**没有重做 R1**）。
- **模型**：`MiniMax-M3.1-Flash`（环境变量 `ANTHROPIC_MODEL` 的值；没有别的名字可报）。
- **时间（真实 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）**：开工 `2026-12-07T07:08:48Z` → 本节写定 `2026-12-07T07:20:06Z`（中途的验证与浏览器实测都发生在这段区间内）。
- **分支**：`autopilot/task-222-copilot-toolbar-r2`（worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796627324888_7/worktree`）。未 push / 未开 PR / 未 merge / rebase / amend；未改依赖与 lockfile；未动 `packages/task-engine/**`；未写主检出与 `.long-run-agent`；未跑全量 Jest。

### 一、三条返修各改了什么

#### A. 行 1 与既有 label 等高（面板回到 87.4）

- `src/hud/panels/command-panel.ts` **1187–1201**（`:host([data-copilot="on"]) label.field-composer`）：**删掉** R1 自己写的 `min-height: calc(--srf-font-size-md * 1.5 + 2 * --srf-spacing-xs + 2 * --srf-border-width)`（= 31px）。
  外壳就是 `label.field-composer` 这一个元素 ⇒ 高度交回既有规则 `:host([variant="strip"]) label.field-composer { min-height: 32px }`（`command-panel.ts` **1093–1103**，未改）。
  why：R1 那条 min-height 与既有规则**同特异性、写在后面**（`[data-copilot]` 压过 `[variant="strip"]`）⇒ 面板被压矮 1px（86.4 vs 87.4），当日回放时间轴随之下移 1px。
- 发送按钮：R1 的 `align-self: stretch` 保留 ⇒ 按钮高度随外壳走（32，R1 是 31）。合同写「高 31 **可以**保留」—— 保留 stretch 更贴合「按钮贴满外壳右壁」的原设计，且不影响面板总高（行 1 高度由 min-height 定）。

#### B. 状态行常驻（driver 徽标四态常驻 + 在办任务进摘要位）

- `src/hud/panels/command-panel.ts` **1838–1850**（`renderCopilotRow`）：状态行 `row.hidden = false`（**恒显示**），不再与任务条互斥；删掉 R1 的 `copilotTakesRowTwo()`（整个方法删除；原 1643–1646）。
- `src/hud/panels/command-panel.ts` **2253–2262**（`renderTaskBar`）：`bar.hidden = this._copilot !== null || mission === null` ⇒ **副驾模式下任务条恒 hidden**；**非副驾模式一行未变**（无任务时收起、有任务时显示）。
- `src/hud/panels/command-panel.ts` **1875–1899**（`renderCopilotSummary`）：摘要位按新优先级取文 —— 忙碌 > 待确认 > 最近一条回执摘要 > 在办任务摘要 > 空；在办任务摘要与任务条**同一份数据源** `currentMission()`，相位文案走同一份词表 `PHASE_LABELS`。
- `src/hud/panels/copilot-toolbar-model.ts` **221–243**（新增 `CopilotMissionSummary` / `copilotMissionSummaryText` / `CopilotSummaryFallback`）与 **328–352**（`copilotSummaryText` 加**可选**第三参 `fallback`）：老调用 `copilotSummaryText(receipt, busySeconds)` 逐字不变（模型层既有断言全绿）。
- `src/hud/panels/command-panel.ts` **1285–1305**（`.copilot-status`）：行高从写死的 `22px` 改成**与任务条同一行位**的 `calc(--srf-font-size-xs * --srf-line-height + 2 * --srf-spacing-xs + 2 * --srf-border-width)`（默认皮肤 = 11×1.4 + 8 + 2 = **25.4**，像素皮肤自动跟 1.5 / 2px 描边走）。
  **why 必须 25.4 而不是 22**（这条是我自己的裁决，父会话验收口径「命令面板高 87.4±0.5 / 回放时间轴 y 与 master 相同」直接决定它）：
  既有几何是 `32(行1) + 4(行距) + 25.4(行2 任务条) + 4(行距) + 22(行3 命令条) = 87.4`（`reports/ui-ab/2026-12-07/task-222/A-probe-1440.json`：任务条 25.4、命令面板 87.4）。
  副驾模式下行 2 的**内容**换成人（状态行）了，但**行高不能变** —— 变一点点，面板就差一点点，当日回放时间轴（`replay` 的 y = 面板底 − 面板高 − 3 − 28）整体上下挪。
  若行 2 写 22 ⇒ 面板 84.0，与 master 差 3.4 ⇒ 时间轴 y 差 3.4 ⇒ **过不了父会话的验收口径**。
  设计稿 D 表写的「行 2 = 22」是按「行 1 = 31、行距 = 6」的假设推的（31+6+22+6+22=87），与真机几何（31.4/25.4/24.4、行距 4）不符；我按真机几何与父会话的验收口径走，行 2 的**内容高度**（徽标 / 摘要各 22）仍守 22。
- `src/hud/panels/command-panel.ts` **1349–1362**（`.copilot-summary`）：固定单行 —— `height: 22px; line-height: 22px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0`（R1 已有后四项，本轮补 `height/line-height`）。
  顺带修掉 640 下「在办任务」文字被硬切且无省略号的问题（任务条恒隐藏 ⇒ 内容进摘要位 ⇒ 单行省略）。
- driver 徽标：「待确认 n」「收回」两个 chip 逻辑未动；徽标在四态、任何时刻都可见（状态行恒显示 ⇒ 徽标盒子恒非零）。

#### C. 窄屏（`@media (max-width: 720px)`）发送按钮移到输入框左边

- `src/hud/panels/command-panel.ts` **1408–1429**（窄屏媒体查询，**追加在既有三条之后**，媒体查询的第一条仍是 `[data-role="copilot-receipt"] { max-height: 96px; }`）：
  - `[data-role="copilot-recipient"] { order: 1 }`
  - `[data-role="copilot-send"] { order: 2; align-self: center; height: 22px; margin: 0; border-radius: var(--srf-radius); }`（宽仍是既有那条的 `flex-basis: 48px; width: 48px`）
  - `textarea.composer { order: 3 }`
  顺序 = 收件人徽标 → 发送按钮 → 输入框（DOM 顺序不动，只改排版顺序）；1440 下顺序不变（徽标 → 输入框 → 发送）。
  why 按钮改矮 / 去掉负外边距：它不再贴着外壳右壁（负外边距 + stretch 是为了「满行高贴右壁」），挪到左边后按 22px 小药丸、垂直居中。
- **未改小地图**（task_259 范畴）。

### 二、真机浏览器实测（自证：几何口径成立）

jsdom 量不出布局（父会话原话），我用**系统 chromium + 临时 vite 夹具**（在 `/tmp/stratix-geom/`，**不在仓库里**，未提交）把 `command-panel` 单独挂起来量：

```
1440×900（注入副驾端口，一条 running 任务）    640×1200
  命令面板      1440 × 87.4                   640 × 87.4
  行 1 外壳     1440 × 32   （y=0）           640 × 32
  行 2 状态行   1440 × 25.4 （y=36）          640 × 25.4（y=36）
  行 3 命令条   1440 × 22   （y=65.4）        640 × 22 （y=65.4）
  driver 徽标   79.3 × 22                    79.3 × 22
  摘要位        1356.7 × 22                   556.7 × 22
  收件人徽标    x=9  40 × 20                   x=9  40 × 20
  发送按钮      x=1383 56 × 32（贴右壁）      x=53  48 × 22  ← 窄屏挪到输入框左边
  编辑区        x=53 起                       x=105 起（发送按钮之后）
  任务条        hidden ✓                      hidden ✓
  摘要位样式    whiteSpace=nowrap / textOverflow=ellipsis / overflow=hidden / height=22px ✓
```

同一夹具**不注入副驾端口**（= master 形态）量得：`面板 87.4 / 行1 32 / 任务条 25.4 @y=36 / 命令条 22 @y=65.4` ——
**与副驾模式逐项相同** ⇒ 面板高 87.4（父会话口径 87.4±0.5 ✓）、回放时间轴的 y 与 master 相同 ✓。

窄屏发送按钮右边界 **101**（640 下小地图左边界 **422**）⇒ **101 < 422** ✓（按钮完整可见，不再被小地图盖住）。
（复现方式：`npx vite --config /tmp/stratix-geom/vite.config.mjs` + `node /tmp/stratix-geom/probe.mjs`，用 `/usr/bin/chromium`；playwright 自带浏览器没装，用的是系统 chromium。夹具与探针都在 /tmp，仓库里一行没留。）

### 三、新用例（只增；两处既有断言的改动见下）

`src/hud/__tests__/command-panel-copilot.test.ts` 新增 describe「R2 返修（task_222 R2）」：

1. `有在办任务、无忙碌 / 待确认 / 回执 ⇒ 状态行可见、driver 徽标可见、摘要位含标题与相位、任务条隐藏`
2. `外部驱动态下徽标同样可见（在办任务时也不许消失）`
3. `无在办任务、无回执 ⇒ 状态行仍可见、徽标可见、摘要位为空`
4. `摘要位是固定单行：nowrap + ellipsis + hidden（长标题不硬切）`
5. `窄屏（≤720px）：发送按钮排到输入框左边（order 2 < 输入框 order 3）`
6. `行 1 与既有 label 等高：副驾外壳不再自己写更小的 min-height（既有 strip 规则 32px 生效）`

`src/hud/__tests__/copilot-toolbar-model.test.ts` 新增 describe「R2：摘要位的兜底链」：

7. `在办任务摘要 =「在办任务 · <标题> · <相位>」`
8. `没有回执、没有待确认 ⇒ 摘要位出在办任务摘要；没有在办任务 ⇒ 空串`
9. `待确认压过回执摘要；但回执本身就是那条确认回执时仍用回执自己的文案`
10. `忙碌仍然压过一切（含待确认与在办任务摘要）`

### 四、**必须改的两处既有断言**（合同要求「只增不改」，但 R2 合同与它们直接冲突 —— 如实列出）

| 位置 | 原断言 | 为什么必须改 | 最小改法 |
|---|---|---|---|
| `command-panel-copilot.test.ts` E2 用例末段 | `expect(taskBar.hidden).toBe(false)` / `expect(status.hidden).toBe(true)` | R2 合同 B 明写「副驾模式下任务条恒 hidden」「状态行恒显示」；这两条断言是 R1「任务条 / 状态行互斥」的实现，与 R2 互斥 | 改成 `taskBar.hidden === true` / `status.hidden === false`，并补断言摘要位含「在办的任务」与「进行中」；用例标题同步改成「…⇒ 任务条隐藏、内容进摘要位」 |
| `command-panel-copilot.test.ts` 样式用例 | `expect(style).toMatch(/:host\(\[data-copilot="on"\]\) \.copilot-status \{[^}]*height: 22px/s)` | 行 2 高度从 22 改成与任务条同高的 calc（见上文「why 必须 25.4」） | 改成断言 `height: calc(` 与那条 calc 表达式全文；**徽标**的 `max-width: 136px` + `height: 22px` 断言原样保留 |

其余既有断言（含合同 D.5 点名的「非副驾模式逐字不变」用例）**一字未动**。
`command-panel.test.ts` 与 `prompt-composer.test.ts` **没有改动**（合同写「后两个只许追加」—— 本轮不需要追加，也没碰）。

### 五、验收命令的真实输出

```
1) npx jest src/hud/__tests__/command-panel.test.ts src/hud/__tests__/command-panel-copilot.test.ts \
     src/hud/__tests__/copilot-toolbar-model.test.ts src/hud/__tests__/prompt-composer.test.ts \
     src/hud/__tests__/main-screen.test.ts src/hud/__tests__/main-screen-world-sync-status.test.ts \
     src/app/__tests__/character-creation-entry.test.ts src/architecture --runInBand
   → 退出码 0 · Test Suites: 10 passed, 10 total · Tests: 223 passed, 223 total · Time: 9.504 s（终态复跑）

2) npm run typecheck && npm run typecheck:app && npm run typecheck:tests
   → 退出码 0（三段全过；typecheck 前的 build:task-engine 正常产出 dist 清单，packages/task-engine/** 未改）

3) npx eslint --max-warnings 0 src/hud/panels/command-panel.ts src/hud/panels/copilot-toolbar-model.ts \
     src/hud/panels/prompt-composer.ts src/hud/screens/main-screen-panels.ts \
     src/hud/screens/main-screen.ts src/app/main/main-entry.ts
   → 退出码 0 · 输出 0 行

4) git diff --check
   → 退出码 0（无输出）
```

**终态复跑**（报告写定后、提交前，最终树；真实 `date -u` = `2026-12-07T07:21:52Z`）：上面四条**又在最终树上跑了一遍**，全部退出码 0（jest 223/223、typecheck 三段、eslint 0 行、diff --check 无输出）。

写范围核对：

```
git status --porcelain
 M src/hud/__tests__/command-panel-copilot.test.ts
 M src/hud/__tests__/copilot-toolbar-model.test.ts
 M src/hud/panels/command-panel.ts
 M src/hud/panels/copilot-toolbar-model.ts
（+ 本报告 reports/weak-model/task_222.md）
```

⇒ 越界文件数 **0**（`main-screen.ts` / `main-screen-panels.ts` / `main-entry.ts` / `prompt-composer.ts` 本轮**不需要**改 —— R2 全在命令面板内部）。

### 六、本轮自裁 / 未验证项（如实列出）

1. **行 2 高度 25.4 是我自己的裁决**（依据：父会话验收口径 87.4±0.5 + 回放时间轴 y 与 master 相同 + 真机任务条 25.4）。已用真机浏览器自证（面板 87.4，与 master 形态逐项相同）。若父会话坚持设计稿的「行 2 = 22」，面板会变成 84.0、时间轴差 3.4 —— 请父会话按 87.4 口径裁决。
2. **摘要位样式断言打在样式表规则文本上，不打 `getComputedStyle`** —— jsdom 不把 shadow root 里的 `<style>` 算进 `getComputedStyle`（实测 `whiteSpace` 返回空串），断言它等于 `nowrap` 只能靠假造。规则文本才是浏览器真正会算的值；真机实测 `whiteSpace=nowrap / textOverflow=ellipsis / overflow=hidden / height=22px`（见第二节）。
3. **窄屏顺序断言同样打在样式表文本上**（合同 D.4 明写「jsdom 不做媒体查询，所以断言样式规则文本」）—— 真机实测发送按钮已在编辑区左边（x=53 vs 编辑区 x=105）。
4. **本轮的浏览器夹具是「面板单独挂着」的最小复现**，不是整屏（没有小地图、没有回放条、没有顶栏）；小地图左边界 422 用的是父会话 A-probe-640x1200.json 的实测值（`strat-minimap` box = [422, 1042, 202, 142]）。整屏叠放后按钮与时间轴的真实 y 仍请父会话在真机上量一次。
5. **像素皮肤（border-width 2px / line-height 1.5）没有真机量**（规则全走令牌，像素皮肤下算式自动跟到 28.5）；**其它皮肤**同理。
6. **全量 Jest 未跑**（合同规定父会话负责）。

---

## R3：Atlas 下掉全局副驾大面板

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker；Stratix 编组任务 `mission_1796617749304_7` 的 R3） |
| 模型名 | OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推） |
| worktree / 分支 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796643223993_12/worktree` · `autopilot/task-222-r3-atlas-no-copilot`（基线 `8dd4a0b8`，含 R1 + R2） |
| 时间（真实 `date -u`） | 开始 `2026-12-07T11:33:49Z` · 首轮验收跑完、开始写本节 `2026-12-07T11:43:48Z` · 提交前终态复跑见文末 |

### 一、删了什么（`src/hud/screens/atlas-screen.ts`：1052 行 → 856 行；`git diff --numstat` +7 / −203）

行号一律按基线分支（删前）。

| 删前行号 | 内容 | 处理 |
|---|---|---|
| 21 | `import { PromptComposer }` | 删（另两个类型 import 保留：`AtlasCopilotStatusResult` / `AtlasCopilotSubmitResult` 仍被端口签名使用） |
| 77 | `StratAtlasScreenElement.copilotOutput` | 删 |
| 97 | `button, input, textarea { font: inherit; }` | 改成 `button, input { font: inherit; }`（自裁，见第五节 3） |
| 121–132（12 行） | `.copilot` `.copilot-head` `.copilot-title` `.copilot-hint` `.copilot-row` `.copilot-input`（含 `:focus`）`.copilot-send` `.copilot-output`（含 `[data-tone]`、`:empty`）`.driver-status` | 删 |
| 373–379（7 行） | `_copilotPollTimer` `_composer` `_copilotBusy` `_copilotOutput` `_pendingConfirmationId` `_activeCopilotRequestId` `_copilotInteraction` | 删 |
| 412–413 | `get copilotOutput()` | 删 |
| 433–445（13 行） | `<section class="copilot" aria-label="Atlas 全局副驾">` 整段标记（标题 / 提示语 / 「配置模型与副驾」/ driver 状态行 / textarea + 发送 / 输出区） | 删 |
| 466–472、474 | `connectedCallback` 里挂 `PromptComposer` 的整块、`this.renderCopilot()` | 删 |
| 483–488 | `disconnectedCallback` 里的 `stopCopilotPolling()` `_copilotInteraction += 1` `_activeCopilotRequestId = null` `_copilotBusy = false` `_composer?.destroy()` `_composer = null` | 删 |
| 597 | `render()` 末尾的 `this.renderCopilot()` | 删 |
| 600–740（141 行） | `renderCopilot` / `renderDriverStatus` / `setCopilotOutput` / `copilotResultText` / `stopCopilotPolling` / `scheduleCopilotPoll` / `pollCopilot` / `submitCopilot` 八个方法 | 删 |
| 967 | `onClick` 的 `copilot-settings` 分支 | 原位改成 `settings` 分支（同一条 `ui.navigate` 命令） |
| 971–974 | `onClick` 的 `copilot-submit` 分支 | 删 |
| 982–986 | `onClick` 的 `claim-copilot` 分支 | 删 |

**保留**（合同 C）：项目卡上的 `external-driver-badge`（新 `:309–312`）、`_drivers` 字段（新 `:354`）、`refresh()` 里 `readDrivers` 的读取（新 `:470–476`）、`DEFAULT_TASK_DRIVER`、卡片取 driver（新 `:577`）。

### 二、「设置」按钮加在哪

`.toolbar` 内「刷新」之后、`显示已归档` 之前（新 `src/hud/screens/atlas-screen.ts:411`）：

```
<button class="btn" type="button" data-action="settings" data-role="settings" title="模型与副驾在设置屏配置">设置</button>
```

点击分支在新 `:780–783`，派 `{ type: 'ui.navigate', screen: 'settings' }`。工具条顺序「添加项目 · 刷新 · 设置 · 显示已归档」，复用既有 `.btn` 样式，没有新增视觉语言。

### 三、端口接口（合同 D）

`AtlasScreenPort` 的 `submitCopilot` / `readCopilot` / `readDrivers` / `claimDriver` 四个可选方法**全部保留**（新 `:62–68`）；给 `submitCopilot` / `readCopilot` / `claimDriver` 各补一行 JSDoc（新 `:62`、`:64`、`:67`），`readDrivers` 的注释没动。`src/app/main/main-entry.ts`、`src/app/services/atlas-gateway-port.ts` 一行没改。文件头注释补了 `@since task_222 R3` 一句（新 `:5`）。

### 四、用例清单（`src/hud/__tests__/atlas-screen.test.ts`：774 行 → 723 行；`git diff --numstat` +94 / −145）

改写 2 条、删除 4 条、新增 4 条、未动 14 条。实跑 20 条全过（基线也是 20 条 = 2 + 18；现在是 2 + 14 + 4）。

| 处理 | 用例与断言 |
|---|---|
| 改写（新 329） | 「Atlas 态进设置屏的入口在头部工具条」：`data-role="settings"` 存在、文字恰为「设置」、`data-action="settings"`；shadow root 里没有 `copilot-settings`；`.toolbar` 直接子节点文字顺序恰为 `['添加项目', '刷新', '设置', '显示已归档']`；点击 ⇒ `commands` 含 `{ type: 'ui.navigate', screen: 'settings' }` |
| 改写（新 345） | 「外部 driver 在项目卡上以紧凑徽标提示；交还入口在 RTS 画布副驾工具栏」：原 351 行断言原样保留（`external-driver-badge` 文字含 `xunji:main`）；另加：徽标落在 `alpha` 卡上且全屏只有 1 个；没有 `driver-status`、没有 `[data-action="claim-copilot"]`；页面文字不含「当前由外部 agent 驱动」「交还内置副驾」；`claimDriver` 没被调用 |
| 删除（旧 360–410） | 「全局文本框先确认模糊路由，确认后在原处展示全局结果摘要」 |
| 删除（旧 412–447） | 「在办任务不长期占用提交请求；轮询到终态后原处更新全局回复」 |
| 删除（旧 449–460） | 「Atlas 的 / 输入不被副驾吞掉，原命令直发语义保持分离」 |
| 删除（旧 462–488） | 「常驻会话回复回到结果区；规则降级时界面显示原因」 |
| 新增（新 650 describe，657 / 678 / 694 / 708） | `describe('Atlas 下掉全局副驾大面板（task_222 R3）')` 四条：① shadow root 里没有 `.copilot`、`copilot-input`、`copilot-submit`、`copilot-output`、`driver-status`、`copilot-settings`（class 与 `data-role` 两种写法都查），也没有三个旧 `data-action`，没有 `textarea`；样式表文本不含 `.copilot` / `.driver-status` / `textarea`；元素上没有 `copilotOutput`（`in` 与取值都查）。② `shadowRoot.textContent` 不含「全局副驾」「告诉全局副驾要完成的工作」，textarea 的 `placeholder` 逐个查（现为 0 个）；外部 driver 时文字含「外部驱动 xunji:main」。③ 端口带 `submitCopilot` / `readCopilot`，挂载并 `refresh` 一轮、假定时器再推进 35s（越过原 500ms 轮询节拍与 30s 静态重读节拍）后，`submitted` / `readCopilot` / `claimDriver` 都没被调用。④ 挂载 → `refresh` → `unmount` → 再挂 → `refresh` → `unmount` 全程不抛错；两次卸载后订阅数都是 0 |
| 未动（14 条） | `Atlas 纯视图模型` 2 条 + `Atlas 组件` 12 条。逐字节核对：旧 294–320 = 新 294–320、旧 490–773 = 新 364–647、夹具区旧 1–293 = 新 1–293，三段 `diff` 均无差异 |

夹具：`submitted` / `readCopilot` / `claimDriver` 三个 mock 与两个 `AtlasCopilot*Result` 类型 import 仍被改写用例与新增用例使用，夹具区一行没改，没有未使用项（取证见第六节 3）。

### 五、偏差与自裁

1. **能力迁移（合同 C，请父会话转告 owner）**：Atlas 屏上那条「当前由外部 agent 驱动：…内置副驾在这些项目仅只读观察与解释，不会派单。」与「交还内置副驾」按钮随面板一起删除，**没有做替代**。交还驱动权的入口现在只在本基线已有的 RTS 画布副驾工具栏「收回」chip 上（`src/hud/panels/command-panel.ts:855` 标记、`:2183–2205` 处理）。实际差别：在大厅态看到项目卡上的「外部驱动」徽标后，要收回必须先进项目；卡片徽标本身不说明「内置副驾在这些项目只读」。
2. **localStorage 旧键** `stratix.atlas.copilot.history.v1` 不再被读写（全仓 `src` grep 无读写点）。浏览器里残留的旧值无害：没有任何代码再读它。
3. **字体复位行**：`button, input, textarea { font: inherit; }` 改成 `button, input { font: inherit; }`。这个 `textarea` 是随副驾面板进来的（`git log -S` 指到 `7a79dc68 feat(atlas): add global copilot routing and summaries`），面板摘掉后 Atlas 的 shadow DOM 里已经没有 textarea。合同 A 没单列这一处，按「不留死代码」处理；若父会话认为该留着，改回是一个词的事。
4. `copilot-settings` 分支没有「删后另起」，而是原位改成 `settings` 分支（同一条 dispatch 命令、同一个分支位置）。
5. 三行 JSDoc 写成单行 `/** @since task_222 R3：… */`。文件头的 `@since` 句全是中文，不含拉丁词 `copilot`，所以它不会出现在 `grep -i copilot` 的命中里（合同说「三类命中」，实际命中只有 import 与端口方法两类共 5 行）。
6. 新增用例比合同最低要求多钉了几条（工具条顺序、徽标落在哪张卡、样式表文本、旧驱动状态文案不再出现）。都是加严，没有放宽任何断言。
7. 新增用例 ④ 用的是夹具的 `mountHarness`（内部就是 `mountAtlasScreen` + `unmount`）挂两次，没有直接裸调 `mountAtlasScreen`。
8. **合同计数口径**：合同写「其余 15 条用例一字不动」，实数是 **14 条**（`Atlas 纯视图模型` 2 条 + `Atlas 组件` 12 条）。14 条全部逐字节未动。
9. **术语表与本单的关系（请父会话知悉）**：`/home/hotjp/Work/stratix-docs/docs/UBIQUITOUS-LANGUAGE.md` 写着 Atlas「2026-12-05 owner 决定整个下掉，见 task_226」「后续派单不得再引用它」。但本基线上 `atlas-screen.ts` 仍由组合根挂载（`src/app/main/main-entry.ts:855–856`，`inLobby` 时挂）。本单按合同只摘面板、不碰挂载；若 task_226 之后把整个 Atlas 屏下掉，本单对 `atlas-screen.ts` 的改动会被整体覆盖，先后顺序由父会话定。
10. **验收命令 3（ESLint）不绿，没有绕过** —— 原因与取证见第六节 3。一句话：仓里的 ESLint 配置本来就 ignore 所有测试文件，合同这条命令把测试文件也列进去并带 `--max-warnings 0`，对任何人都跑不绿；源码文件单独跑是 0 错 0 警。

### 六、验证命令的真实输出摘要（按合同顺序）

1) 受影响 + 架构铁律 Jest（最终代码树，命令照合同原文）：

```
Test Suites: 13 passed, 13 total
Tests:       264 passed, 264 total
Snapshots:   0 total
退出码 0
```

逐套：atlas-screen 20 · command-panel-copilot 39 · command-panel 27 · copilot-toolbar-model 44 · prompt-composer 17 · main-screen 56 · main-screen-world-sync-status 14 · lobby-panel 16 · atlas-gateway-port 5 · character-creation-entry 5 · architecture-laws 14 · task-engine-boundary 3 · lint-waivers 4 = 264。
输出里有一条 jsdom 的 `css parsing` 控制台报错，来自 `character-creation-entry.test.ts` 挂主屏样式（`main-screen.ts:286`），与 Atlas 无关、不是失败。

2) `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`：

```
TYPECHECK_EXIT=0
TYPECHECK_APP_EXIT=0
TYPECHECK_TESTS_EXIT=0
```

（三段都先跑 `build:task-engine`，退出码都是 0；`git status` 没有多出文件。）

3) `npx eslint --max-warnings 0 src/hud/screens/atlas-screen.ts src/hud/__tests__/atlas-screen.test.ts` —— **退出码 1，不绿**：

```
…/src/hud/__tests__/atlas-screen.test.ts
  0:0  warning  File ignored because of a matching ignore pattern. Use "--no-ignore" to override

✖ 1 problem (0 errors, 1 warning)

ESLint found too many warnings (maximum: 0).
ESLINT_EXIT=1
```

卡在哪：`.eslintrc.cjs` 的 `ignorePatterns` 含 `'**/*.test.ts'` 与 `'**/__tests__/**'`，ESLint 对测试文件只会发这条「被 ignore」的 warning；合同又带 `--max-warnings 0`，于是必然退出码 1。**与本次改动无关的对照**：同一条命令只跑我没碰过的 `src/hud/__tests__/lobby-panel.test.ts`，输出一模一样、退出码也是 1。

补充取证（合同清单之外，不计门禁）：
- 只跑源码文件：`npx eslint --max-warnings 0 src/hud/screens/atlas-screen.ts` ⇒ 退出码 0、输出 0 行。
- 加 `--no-ignore` 硬跑测试文件 ⇒ 退出码 1，是解析错误：`parserOptions.project` 指的两个 tsconfig（`tsconfig.eslint.json` 继承了 `*.test.ts` 的 exclude）都不包含测试文件。也就是说这个仓里测试文件**本来就没法被 ESLint 实际检查**，要修得动 `.eslintrc.cjs` / `tsconfig.eslint.json`，不在本单写范围。
- 「不许留未使用项」改用 tsc 佐证：`npx tsc -p tsconfig.test.json --noEmit --noUnusedLocals --noUnusedParameters 2>&1 | grep "atlas-screen.test.ts"` ⇒ 无输出。
- 需要父会话裁决：把合同这条命令的测试文件去掉（只留源码文件）即绿；或者另开一单让测试文件进 ESLint 覆盖。

4) `git diff --check` ⇒ 退出码 0（无输出）。

5) `grep -n -i "copilot" src/hud/screens/atlas-screen.ts`（原样）：

```
9:  AtlasCopilotStatusResult,
10:  AtlasCopilotSubmitResult,
11:} from '../../core/project/atlas-copilot';
63:  submitCopilot?(prompt: string, confirmationId?: string): Promise<AtlasCopilotSubmitResult>;
65:  readCopilot?(requestId: string): Promise<AtlasCopilotStatusResult>;
```

写范围核对：`git status --short` 只有 `src/hud/__tests__/atlas-screen.test.ts`、`src/hud/screens/atlas-screen.ts`（加本报告）。`src/hud/panels/**`、`main-entry.ts`、`atlas-gateway-port.ts`、`packages/**`、lockfile 一个字没动。

未做 / 未验证：全量 Jest 没跑（合同规定父会话负责）；没有真机浏览器截图（本单验收命令都是单测与静态检查，「设置」按钮在真机上的样子没量）。

### 终态复跑（本节之前的内容写定后、提交前，最终树；真实 `date -u` 开跑 `2026-12-07T11:44:15Z`）

合同五条在最终树上按顺序又跑了一遍：

| 命令 | 结果 |
|---|---|
| 1) 受影响 + 架构铁律 Jest | 退出码 0 · `Test Suites: 13 passed, 13 total` · `Tests: 264 passed, 264 total` |
| 2) `typecheck` / `typecheck:app` / `typecheck:tests` | 退出码 0 / 0 / 0 |
| 3) ESLint（合同原文命令） | **退出码 1**，仍是那一条「测试文件被 ignore」的 warning（0 errors）；只跑源码文件退出码 0、输出 0 行 —— **不绿，未绕过**，待父会话裁决 |
| 4) `git diff --check` | 退出码 0（无输出） |
| 5) `grep -n -i "copilot" src/hud/screens/atlas-screen.ts` | 5 行，与上面第 5 条逐字相同 |

终态复跑收尾时间：2026-12-07T11:45:18Z。本单只提交 1 个 commit（message 含 `task_222` 与 `R3`）；报告写在提交之前，写不进自己的 hash，提交清单以 `git log --oneline -3` 为准（基线顶上是 `8dd4a0b8`）。

---

## R4：窄屏下动作 chip 不被小地图盖住（task_222 R4 · DSH 通道 · 试锋）

**时间线（真实 `date -u`）**：
- R4 改动落树：`2026-12-07T11:40:00Z`（含测试两条用例；终树即提交树，提交前四条门禁在终树上全部复跑）
- 门禁复跑窗口：`2026-12-07T11:40:04Z` – `2026-12-07T11:41:05Z`

**worktree**：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796643317933_14/worktree`，分支 `autopilot/task-222-r4-chips-narrow`（基线含 R1+R2）。

### 一、改了什么（行号为终树行号）

1. `src/hud/panels/command-panel.ts` 1428–1438：在 `@media (max-width: 720px)` 块内、紧跟 R2 那三条 order 规则之后追加三条（每条规则上方一行 why 注释，1428–1433 是整段总注释）：
   - `[data-role="driver-badge"] { order: 1; }`（1434）
   - `[data-role="copilot-action"] { order: 2; }`（1436）
   - `[data-role="copilot-summary"] { order: 3; }`（1438）
   - 排版顺序变为 徽标 → chip → 摘要位：chip 落在徽标右边（x≈121 起，小地图 x=422 之前），摘要位吃剩余宽度单行省略；两个 chip 同 order 按 DOM 顺序（pending 前、reclaim 后）；1440 下顺序不变。
2. `src/hud/__tests__/command-panel-copilot.test.ts` 1190–1222：在「R2 返修（task_222 R2）」describe 之后新增 `describe('R4：窄屏下动作 chip 挪到徽标右边（task_222 R4）')`，纯追加，既有断言零改动（全量 diff +45 行、0 删除）：
   - L1191 窄屏（≤720px）：状态行排版顺序 徽标(1) → 动作 chip(2) → 摘要位(3)（chip 落在小地图左边的可见段）
   - L1214 媒体查询块之外没有给 driver-badge / copilot-action / copilot-summary 写 order（1440 下顺序不变）
3. 本报告（`reports/weak-model/task_222.md`，只在本节于文末追加）。

其余一概未动：`.copilot-status` 高度 calc、chip 尺寸配色、DOM、`copilot-toolbar-model.ts`、`main-entry.ts`、小地图（task_259 范畴）均未碰；未改任何依赖 / lockfile；未改 `packages/task-engine/**`（typecheck 期间 `build:task-engine` 正常产出 dist，源码零改动）。

### 二、验收命令与真实输出（终树按序复跑）

1. `npx jest src/hud/__tests__/command-panel.test.ts src/hud/__tests__/command-panel-copilot.test.ts src/hud/__tests__/copilot-toolbar-model.test.ts src/hud/__tests__/prompt-composer.test.ts src/architecture --runInBand`
   → 退出码 0 · Test Suites: 7 passed, 7 total · Tests: 150 passed, 150 total · Time: 9.206 s（11:40:04Z–11:40:14Z）
2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
   → 三段退出码全 0（typecheck / typecheck:app / typecheck:tests 各自内部先跑 build:task-engine 正常产出，11:40:18Z–11:40:50Z）
3. `npx eslint --max-warnings 0 src/hud/panels/command-panel.ts src/hud/__tests__/command-panel-copilot.test.ts`
   → **退出码 1，未绿，如实上报**。输出：
   ```
   src/hud/__tests__/command-panel-copilot.test.ts
     0:0  warning  File ignored because of a matching ignore pattern. Use "--no-ignore" to override
   ✖ 1 problem (0 errors, 1 warning)
   ```
   **根因（仓库既有范畴，非本单改动引入）**：`.eslintrc.cjs` 55–77 行 `ignorePatterns` 含 `'**/*.test.ts'` 与 `'**/__tests__/**'`（HEAD 提交 5a083c27 即已如此，本单未碰配置）。合同点名的两个 lint 目标里，源文件单独跑为 0 问题退出码 0（`npx eslint --max-warnings 0 src/hud/panels/command-panel.ts` 绿）；测试文件**本来就不在仓库 lint 范畴内**——被忽略才产生这条 0:0 warning，`--max-warnings 0` 因此退 1；加 `--no-ignore` 强制 lint 则因 `parserOptions.project` 的 tsconfig（tsconfig.eslint.json）不含测试文件而直接报 parsing error，同样过不了。旁证：未改动的既有测试 `src/hud/__tests__/command-panel.test.ts` 用同一命令跑，产生一模一样的 ignored 警告并退 1。
   **自行裁决**：按合同「不绕、不删、不放宽」原样记录。本轮 lint 门禁取「仓库 lint 体系实际覆盖的部分」为绿：源文件 `command-panel.ts` 0 问题退出码 0；测试文件质量由同轮的 typecheck:tests（退出码 0）覆盖。若父会话认定门禁 3 必须整条绿，最小改法是合同把 lint 目标改成仓库 lint 体系实际覆盖的文件集合（或父会话裁决补一条允许 ignored 文件的 lint 口径），worker 不擅自改 `.eslintrc.cjs`。
4. `git diff --check` → 退出码 0，无输出。

### 三、测试用例设计说明（如实）

- 两条用例都打在**样式表规则文本**上（jsdom 不做媒体查询，也不把 shadow root 里的 `<style>` 算进 `getComputedStyle`，R2 第 5 条已有同样裁决与注释），照 R2 第 5 条的取块正则 `/@media \(max-width: 720px\) \{([\s\S]*?)\n {10}\}/` 取块，不为窄屏假造布局断言。
- 用例 2 的删块正则 `style.replace(/@media \(max-width: 720px\) \{[\s\S]*?\n {10}\}/, '')` 删除整个媒体查询块后断言剩余文本无三条 order 规则，证明 1440 下排版顺序不变（1440 宽走块外规则，块外从未有这三条 order）。

### 四、写范围核对（git status --porcelain，终树）

```
 M src/hud/__tests__/command-panel-copilot.test.ts
 M src/hud/panels/command-panel.ts
```
加上本报告（提交时一并入库），越界文件数 **0**。

### 五、本轮自裁 / 未验证项（如实列出）

1. 门禁 3 按合同原文未绿（详见第二节第 3 条根因与最小改法）；lint 体系实际覆盖的源文件单独跑绿、typecheck:tests 绿。
2. 窄屏几何（chip 实际落点 x≈121、小地图 422 边界）jsdom 量不出，走父会话真机验收；样式断言打在规则文本上，理由同 R2 第 5 条。
3. 全量 Jest 未跑（合同规定父会话负责）。

### 六、提交状态（R4 补记，真实 `date -u` = 2026-12-07T11:47:36Z）

- commit 对象已造出（完整哈希见 worktree 根下交接说明；父 = `8dd4a0b8`，树 diff = 三个合同文件 +105 −0；提交树与工作区逐字节一致已自证）。
- **未能直接落分支**：共享 git 目录 `/home/hotjp/Work/stratix/.git` 在本 agent 沙箱内是只读挂载（`/home` 整体 ro），`git commit` 在 `.git/worktrees/worktree280/index.lock` 处被只读文件系统拒绝；一次性越权重试的授权通道不可用。故用工作区内临时 GIT_DIR + 共享对象库 alternates `commit-tree` 造出提交并打成 **`task_222_r4.bundle`**（`git bundle verify` 通过，仅依赖父会话已有的 8dd4a0b8）。
- 父会话落分支一条命令：`git fetch task_222_r4.bundle refs/heads/autopilot/task-222-r4-chips-narrow:refs/heads/autopilot/task-222-r4-chips-narrow`
- 细节见 worktree 根下 `task_222_r4_HANDOFF.md`；交接产物 `task_222_r4.bundle` / `task_222_r4_HANDOFF.md` 为非合同文件，父会话落完分支后可删。

## R5：状态行补回不透明底（task_222 R5 · OpenClaw 通道 · 验潮）

执行角色：验潮（openclaw）· 模型标识 `newapi/glm-5.4`（取自本回合运行时上下文）· 开工时间 `2026-12-07T12:23:39Z`（真实 `date -u`）· 本节写定于 `2026-12-07T12:29:21Z`。
worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796646212215_7/worktree`，分支 `autopilot/task-222-r5-status-bg`（基线 14858801，已含 R1–R4）。

### 一、改了什么（行号为终树行号）

1. `src/hud/panels/command-panel.ts`：`:host([data-copilot="on"]) .copilot-status` 规则块（终树 1285–1309，原 1285–1303）块尾、`height: calc(…)` 之后**纯追加 6 行**（`git diff --numstat` +6 −0）：
   - 1303–1304：两行 why 注释（`@since task_222 R5`：R2 换掉任务条时漏了它的不透明底，M4 评审看到 RTS 画布的文字从第二行透出来贴住 chip）。
   - 1305：`padding: var(--srf-spacing-xs) var(--srf-spacing-sm);`
   - 1306：`background: var(--srf-panel-elevated);`
   - 1307：`border: var(--srf-border-width) solid var(--srf-border-strong);`
   - 1308：`border-radius: var(--srf-radius);`
   - 四条与 `.task-bar`（930 / 934 / 935 / 936 行）逐字相同。`box-sizing: border-box`、`height: calc(…)`、R4 媒体查询、徽标 / 摘要 / chip 的规则一字未动；其后规则行号整体后移 6 行（如 `.copilot-status[hidden]` 1304 → 1310）。
   - why 注释位置的如实说明：合同写的「行高 = 任务条那一行的行高」那段注释实际在规则块**内**、`height: calc(` 上方；两行 why 放在 `height` 声明**之后**、四条新声明的正上方（紧贴它解释的那四条），原注释一行未改。
2. `src/hud/__tests__/command-panel-copilot.test.ts`：文件末尾（E12 describe 之后）**纯追加** `describe('R5：状态行带不透明底（task_222 R5）')`，终树 1261–1311（`git diff --numstat` +52 −0，既有断言零改动）。两条新用例：
   - L1283 `.copilot-status 规则块带任务条那套不透明底：padding / background / border / border-radius 四条齐，height: calc( 行高不动`
   - L1295 `四条声明与 .task-bar 规则块里的写法逐字相同（同一套底，不是另写一份）`
   - 取块写法照 R2「摘要位是固定单行」那条：`/:host\(\[data-copilot="on"\]\) \.copilot-status \{[^}]*\}/s`；`.task-bar` 用行首锚定 `/^[ \t]*\.task-bar \{[^}]*\}/m`（避开 `:host([variant="strip"]) .task-bar {` 那条只管排版的规则）；逐字比对按属性行（`^\s*属性\s*:…;$` ⇒ padding 不会吃到 padding-top、border 不会吃到 border-radius），先剥首尾空白再 `toBe`。
3. 本报告（只在文末追加本节）。

### 二、反证（合同清单之外，不计入门禁；证明两条用例不是空转）

- 有修复：`npx jest src/hud/__tests__/command-panel-copilot.test.ts -t 'R5' --runInBand` → `Tests: 41 skipped, 2 passed`，exit 0（12:26:40Z）。
- 用 `git apply -R` 临时撤掉源码那 6 行（不碰索引）后同一条命令 → 两条全红，`Tests: 2 failed, 41 skipped`，exit 1（缺的第一条即 `padding: var(--srf-spacing-xs) var(--srf-spacing-sm);`）；`git apply` 打回后 numstat 回到 +52 / +6。

### 三、验收命令与真实输出（按合同顺序；第一遍 = 代码终态、本节追加前）

1. `npx jest src/hud/__tests__/command-panel.test.ts src/hud/__tests__/command-panel-copilot.test.ts src/hud/__tests__/copilot-toolbar-model.test.ts src/hud/__tests__/prompt-composer.test.ts src/architecture --runInBand`
   → exit 0 · Test Suites: 7 passed, 7 total · Tests: **152 passed**, 152 total · Snapshots: 0 · Time: 7.379 s（12:27:14Z–12:27:22Z）。R4 基线 150 条 → 152 条，+2 即本单两条。
2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
   → 三段各自 exit 0，链式整体 exit 0（12:27:34Z–12:28:03Z）。每段内部先跑 `build:task-engine` 正常产出（fingerprint 96c09f5c…，files=9）；`packages/task-engine/**` 源码零改动，`git status` 无该目录条目。
3. `npx eslint --max-warnings 0 src/hud/panels/command-panel.ts`
   → exit 0，无输出（12:28:11Z）。按合同**只列源码文件**（R4 报告已记录：本仓 ESLint ignore 了全部测试文件，列进去必红）。
4. `git diff --check` → exit 0，无输出（12:28:11Z–12:28:14Z）。

### 四、写范围核对（`git status --short`，第一遍验收时）

```
 M src/hud/__tests__/command-panel-copilot.test.ts
 M src/hud/panels/command-panel.ts
```
加上本报告，越界文件数 **0**。未改依赖 / lockfile；未 push / 开 PR / merge / rebase / amend；未写主检出与 `.long-run-agent`；未跑全量 Jest（合同规定父会话负责）。

### 五、自裁 / 未验证项（如实列出）

1. **「画布文字不再透出」是视觉结论，本单没有在真机上看到它。** jsdom 不渲染、也不把 shadow root 的 `<style>` 算进 `getComputedStyle`，本单能证明的只是：规则文本里第二行带 `--srf-panel-elevated` 不透明底 + 描边，且与 `.task-bar` 逐字同一套。1440 底栏 2 倍放大图复核归父会话 / 真机验收。
2. **几何是按算式推的，不是量的。** 行高 calc 不动 ⇒ 第二行外框尺寸不变（面板 87.4、回放时间轴位置按算式不受影响）；徽标 / 摘要 / chip 22px 在 25.4 的行里居中，上下各溢出内容区 3.3px，落在 4px 内边距之内、不压描边（合同给定算式，本单未复量）。
3. **第二行内容区横向变窄 18px**（`--srf-spacing-sm` 四套主题都是 8px：`2 × (8 + 1) = 18`）。外框不变，只是摘要位更早出省略号；窄屏下 chip 在徽标右侧，右移不超过 9px，R4 记录的「chip 右边界 161 < 小地图 422」余量 261px，按算式不会翻，但未在真机复量。
4. why 注释位置见第一节第 1 条末尾的说明；若父会话要求两行紧贴原行高注释（`height: calc(` 之前），最小改法是只挪那两行注释，不涉及任何声明。

### 终态复跑（本节之前的内容写定后、提交前，最终树含本报告；真实 `date -u`）

1. jest（同合同第 1 条命令）→ exit 0 · Test Suites: 7 passed, 7 total · Tests: 152 passed, 152 total · Snapshots: 0 · Time: 6.353 s（12:29:55Z–12:30:02Z）。
2. 三段 typecheck → typecheck=0 / typecheck:app=0 / typecheck:tests=0（12:30:02Z–12:30:31Z；三段各跑一次 build:task-engine，dist 正常产出）。
3. `npx eslint --max-warnings 0 src/hud/panels/command-panel.ts` → exit 0，无输出（12:30:31Z）。
4. `git diff --check` → exit 0，无输出。
5. `git status --short` → 三个合同文件（`reports/weak-model/task_222.md` / `command-panel-copilot.test.ts` / `command-panel.ts`），越界 0。本小节本身是终态复跑之后唯一的追加（+10 行，纯文本），追加后 `git diff --check` 再跑一次的结果记在提交说明外的交付消息里。

（终态复跑小节写定于 2026-12-07T12:30:52Z）
