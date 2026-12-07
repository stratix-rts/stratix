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
