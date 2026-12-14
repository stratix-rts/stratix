# 单位待办徽标 —— 真机样本（R3）

任务：`task_1797271684415_113`（SPEC：单位待办徽标真机样本补采 R3 · mission_27）
执行角色：织云（claude-code 通道 / MiniMax-M3.1-Flash）
开工工作目录 / 分支：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797271684415_113/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797271684415_113
```

R3 是 `task_1797246927565_18` 的返修（前两轮因通道限流 / 连坐失败，非内容问题）。

---

## 0. 一句话结论

**徽标的渲染条件是「同一角色同时挂 ≥2 条在办任务」**（`waiting = 在办数 − 1`，`waiting > 0` 才出 `+N`）。
本轮把采集链路彻底打通并修好了上一版卡死的顺序问题，**但采样窗口在本轮 45 分钟内始终没有出现**——
真机上 18 个角色、每角色恰好 1 条在办，`waiting` 恒为 0，徽标**在 DOM 里根本不存在**
（不是样式问题、不是时序问题、不是截图问题）。下文如实记录：拿到了什么、没拿到什么、为什么。

**本轮新产出的徽标 PNG 读数 = 无（miss，如实记录，不摆拍）。**
仓库里已有的 R2 样本 `hud-before-select-2026-12-14T11-25-01-225Z.png` 仍是当前唯一一份
「徽标真实渲染」的 PNG 证据（`+1`，见 §2）；本轮不重复计入 R3 产出。

---

## 1. 本轮产出清单

| 文件 | 说明 |
|------|------|
| `capture5.mjs` | **本轮主力采集脚本**（修好了上一版的顺序 bug，见 §4.1）；HUD 一起来就问徽标，2.5s 出图 |
| `watch-and-capture.mjs` | 守株待兔：只读轮询「同一角色 ≥2 在办」，窗口一开就自动起 capture5 |
| `_poll-queue-window.mjs` | 纯轮询探针（不打图，只报窗口命中与否 + 现场快照） |
| `_restore-selection.mjs` | 把全局选择集归位（调试跑把它挪走了，见 §5） |
| `capture2.mjs` / `capture3.mjs` / `capture4.mjs` | 承前轮 `task_1797246927565_18` 的 WIP（capture4 仍未跑通，见 §4.2） |
| `capture-meta-r3-2026-12-14T18-22-48-822Z.json` | **本轮现场元数据**（徽标 DOM 查询结果 + 截图策略 + 目标角色在办任务） |
| `hud-r3-2026-12-14T18-22-48-822Z.png` | 本轮整屏截图（1440×900 原始分辨率，**画面里无徽标**，理由见 §3） |
| `capture-meta-r3-2026-12-14T18-17-54-161Z.json` / `hud-r3-2026-12-14T18-17-54-161Z.png` | 本轮第一跑（走 screencast 兜底才出图，见 §4.2 的失败证据） |
| `capture-meta-r3-2026-12-14T18-31-23-077Z.json` / `hud-r3-2026-12-14T18-31-23-077Z.png` | 本轮第三跑（`captureSurface` 直出图 2.5s），同样 `no-badge` |

---

## 2. 徽标渲染条件（读代码得到，本轮实测复核）

两个事实合起来解释了为什么「一个角色跑着一条任务」时永远拍不到徽标：

1. `src/hud/panels/agent-panel.ts:1236-1237` —— 徽标的渲染条件：

   ```ts
   detail.taskQueue.waiting > 0
     ? `<span class="queue-badge" data-role="queue-badge">+${detail.taskQueue.waiting}</span>`
     : ''
   ```

2. `src/hud/panels/agent-catalog.ts:471-474` —— `waiting` 怎么来：

   ```ts
   const active = own.filter(isActiveTask);       // 在办 = queued | running | awaiting_approval
   const current = active.find((t) => t.status === 'running') ?? active[0];
   waiting: current ? active.length - 1 : 0,        // ← 在办数减一
   ```

⇒ **徽标的充要条件是同一角色同时挂 ≥2 条在办任务**（典型形态：1 条 running + 1 条 queued）。
只有 1 条在办时 `waiting = 0`，徽标元素压根不生成 —— DOM 里查不到，是**语义正确**而非渲染失败。

本轮实测复核（`capture-meta-r3-2026-12-14T18-22-48-822Z.json` 的 `badge` 字段）：
定点查询走到 `[data-role="detail"]` 并读出了完整的「队列」行文本，
但 `.queue-badge` 不存在（`{"error": "no-badge", ...}`）—— 与上面两条代码完全吻合。
第三跑（`capture-meta-r3-2026-12-14T18-31-23-077Z.json`）结论一致：`eligibleChars: []`、
`badge: {"error":"no-badge", ...}`、`badgeDomReadable: false`。

**仓库里已有的 R2 样本（当前唯一一份徽标真图）**：
`hud-before-select-2026-12-14T11-25-01-225Z.png`，1440×900 原始分辨率，
橙色 `+1` 徽标位于左栏「队列」行任务摘要末尾（`_crop-queue-row-3x.png` 是它的 3 倍最近邻放大，仅供肉眼判读）。
R2 的元数据 `capture-meta-2026-12-14T11-25-01-225Z.json` 记的是 `badge: null` ——
即当时徽标读数**不是从 DOM 读的**，而是从 PNG 上肉眼判读的（与 R2 README §4.4 一致，本轮复核无误）。

**本轮用活库独立复核了 R2 的 `+1` 读数（计数与来源自洽）**：
`stratix_task_result(task_1797245012670_8)` 回的活库时间戳给出
`queuedAt = 1797245012670`、`startedAt = 1797247938737`；
而 R2 截图时刻是 `1797247518677`（2026-12-14T11:25:18.677Z），**正落在 [queuedAt, startedAt) 之间**
⇒ 截图那一刻该任务确实处于 `queued`；同期 `task_1797244944220_6` 在 `running`。
即那一刻 试锋 = 1 running + 1 queued ⇒ `waiting = 2 − 1 = 1` ⇒ 徽标 `+1` —— **与图上读数逐字吻合**。

---

## 3. 本轮采样现场与「拿不到窗口」的如实记录

### 3.1 HUD 入口 / 截图时刻

| 项 | 值 |
|----|----|
| HUD 入口 | `http://127.0.0.1:7723/`（vite dev server，标题「Stratix · 指挥台」）；MCP 口在 `127.0.0.1:7724`，world-sync 在 `7725` |
| 浏览器 | 系统 Chromium 158.0.8127.107，`HeadlessChrome/158.0.0.0`（裸 CDP 驱动，无 playwright） |
| 视口 | 1440×900（`Emulation.setDeviceMetricsOverride`，deviceScaleFactor=1，**不做缩放**） |
| 本轮截图时刻 | 2026-12-14 18:22:52 UTC（= 2026-12-15 02:22:52 CST），`capture-meta-r3-2026-12-14T18-22-48-822Z.json` 的 `capturedAt` |
| 目标角色 | 验枢（`unit_character_1796573681816_2` / `character_1796573681816_2`，状态 busy） |
| **窗口来源任务 id** | `task_1797271373430_111`（`running`，「轻引导e2e跟上后端真相源R2(mission_181)」） |
| 目标角色在办任务数 | **1 条**（仅上条 running）⇒ `waiting = 1 − 1 = 0` ⇒ **无徽标** |
| 徽标计数读数 | **无**（DOM 中不存在该元素；画面里也没有 `+N`）—— 与来源一致，如实记为 miss |

本轮共跑了三次采样，逐次记录如下（**三次都是 miss**，窗口一次都没开）：

| # | 截图时刻（UTC / CST） | 目标角色 | 窗口来源任务 id | 目标角色在办数 | 徽标计数读数 | 截图策略 | 落盘 |
|---|----------------------|---------|----------------|--------------|------------|---------|------|
| 1 | 2026-12-14 18:17:54 / 12-15 02:17:54 | 验枢 | `task_1797271373430_111`（running） | 1 ⇒ waiting=0 | **无**（`no-badge`） | screencast（兜底） | `hud-r3-2026-12-14T18-17-54-161Z.png` |
| 2 | 2026-12-14 18:22:48 / 12-15 02:22:48 | 验枢 | `task_1797271373430_111`（running） | 1 ⇒ waiting=0 | **无**（`no-badge`） | captureSurface | `hud-r3-2026-12-14T18-22-48-822Z.png` |
| 3 | 2026-12-14 18:31:23 / 12-15 02:31:23 | 验枢 | `task_1797271373430_111`（running） | 1 ⇒ waiting=0 | **无**（`no-badge`） | captureSurface | `hud-r3-2026-12-14T18-31-23-077Z.png` |

三张都是 1440×900 原始分辨率 PNG；`badgeDomReadable: false` / `eligibleChars: []` 逐次一致。

### 3.2 窗口始终没出现（轮询证据）

`watch-and-capture.mjs` / `_poll-queue-window.mjs` 从 02:24 起持续只读轮询
`stratix_task_list(view=active)`（该视图的词表 `('queued','running','awaiting_approval')`
与徽标的在办口径**逐字一致**，见 `src/app/services/persistence/task-record-dao.ts:936`），
命中条件是「同一 `characterId` 在办 ≥2 条」。本轮全程采样：

```
未命中（在办 2 条）｜running:task_1797271373430_111 running:task_1797271684415_113
未命中（在办 3 条）｜running:task_1797271373430_111 running:task_1797271684415_113 running:task_1797272497602_119
```

真机全局规模（`stratix_world_snapshot`）：18 个角色、4 条 running、**0 条 queued、0 条 awaiting_approval**。
HUD 自己的世界态快照同样是 40+ 条任务里 **running 3 / completed 19 / failed 19**，零 queued。
⇒ 每名角色恰好 1 条在办，`waiting` 恒为 0 ⇒ **徽标窗口在本轮 45 分钟内没有出现**。

**守候式采集器（`watch-and-capture.mjs`）全程累计统计**（日志 `/tmp/watch-cap.log`、`/tmp/watch-cap2.log`）：

```
轮询总次数：960 次（两轮守候：598s + 720s，1.2–1.5s 一次）
命中次数  ：0 次（无任何一次出现「同一 characterId 在办 ≥2 条」）
在办规模分布：在办 1 条 × 638 次 ｜ 在办 2 条 × 188 次 ｜ 在办 3 条 × 134 次
出现过的在办任务 id（全部 running，从未 queued / awaiting_approval）：
  task_1797271373430_111、task_1797271684415_113、task_1797272497602_119
第二轮（收尾前再守 720s）更冷：584 次轮询全部是「在办 1 条」，末尾
「守候超时：窗口未出现」。
```

即：三条任务**始终分属三个不同角色**，在办数涨到 3 也只是「三个角色各一条」，
`waiting` 对每个角色都还是 `1 − 1 = 0`。收尾时再补一次只读轮询同样未命中：

```
[+0.1s] 未命中（在办 1 条 / 1 个角色）｜running:task_1797271684415_113
[+8.2s] 轮询超时，未出现「同一角色 ≥2 在办」的窗口
__MISS__
```

**为什么窗口很难自然出现**：每角色并发 1（`task-service.ts:5589`），任务派发走角色 FIFO，
派到忙角色上才会排队。而本实例 18 个角色里只有 2–4 个在忙，
新任务基本都能派给空闲角色 ⇒ 排队是**低概率自然事件**，不主动制造就只能等。

### 3.3 没有摆拍（纪律自证）

- 全程**未立单 / 未取消 / 未确认任何任务**，未改网关配置，未碰 7724 MCP 口的任何写操作。
  唯一发过的写命令是 HUD 自带的瞬态 `unit.select`（选中单位，见 §5）。
- **没有**为了让徽标出现而去派一条任务制造排队 —— 那既是立单，也违反「零写入」红线。
- 窗口没出现就报 miss，不拿 CSS/canvas 拼图、不拿改 DOM 的方式伪造徽标。

---

## 4. 采集手段与踩坑（本轮实测）

### 4.1 capture5：把上一版卡死的顺序修对了（本轮关键进展）

前轮 `capture4.mjs`（承自 `task_1797246927565_18`）实测**完全跑不通**：

```
[1.4s] HUD 起来了：units= 18 tasks= 40
[9.1s]   第 1 次查找超时（渲染进程忙）
...
[131.5s] 未找到 queue-badge，尝试点开单位行
[139.5s] 点开失败: evaluate 超时 8000ms
Error: 页面里找不到 queue-badge
```

两处根因，本轮各自定点修正：

1. **徽标查找表达式太重**。capture4 用 `document.querySelectorAll('*')` 全量走查 + shadow 递归；
   HUD 里 Phaser canvas 与大量组件元素叠加，这个表达式在渲染进程被压死后**必然超时**。
   → capture5 改走**定点路径**：`strat-agent-panel`.shadowRoot → `[data-role="detail"]` → `.queue-badge`，不做全量走查。

2. **顺序错了（更要命）**。capture4 是「先查 DOM → 再截图」，而它的截图策略有
   `captureSurface` / `captureNoSurface` / `beginFrame` 三套各挂 20s；
   等轮到徽标查询时主线程早已被真机事件流压死 ⇒ **6 次查询全超时，连图都没拍到**。
   → capture5 改成**先问后图**：选中 → 0.6s → 立刻问徽标 → 再截图。

修正后实测**全绿**（同一轮跑完）：

```
[1.3s] HUD 起来了：units=18 tasks=41
[1.6s] unit.select → ok
[2.3s] 徽标查询返回：{"error":"no-badge","detailText":"验枢 忙碌 … 队列轻引导e2e跟上后端真相源R2(mission_181) …"}
[2.5s] 已落盘 hud-r3-2026-12-14T18-22-48-822Z.png 276938 bytes
[2.5s] 截图策略命中： captureSurface
[3.3s] meta → capture-meta-r3-2026-12-14T18-22-48-822Z.json
```

即：**徽标 DOM 查询（2.3s）与整屏截图（2.5s）现在都能稳定拿到**，
链路本身已经不再是瓶颈 —— 剩下的唯一前提就是 §2 那个「≥2 在办」的窗口。

### 4.1.1 给「窗口真来了」那一刻做的两处加固（本轮收尾）

窗口一旦打开，守候式采集器会在同一轮里自动起 `capture5.mjs`，而那时主线程存活期只有 ~3.5s，
不容试错。故收尾时又加了两处：

1. **`FIND_BADGE` 加 shadowRoot 内兜底**：`[data-role="detail"]` 里找不到时，
   再在**面板自己的 shadowRoot** 内早退式找一次 `.queue-badge` / `[data-role="queue-badge"]`。
   仍然**不扫全文档** —— v4 的 `document.querySelectorAll('*')` 全量走查正是超时根因。
2. **查询循环不再重试 `no-badge`**：`no-badge` 是**语义正确**（`waiting = 0` ⇒ 徽标元素根本不生成），
   不是查询失败，重试只会白白烧掉那 3.5s。现在只有真超时才重试。

```js
// no-badge 是**语义正确**（waiting=0 ⇒ 徽标不渲染），不是查询失败 ⇒ 不必重试。
log('徽标查询返回：', JSON.stringify(badge));
break;
```

### 4.2 仍有的坑（如实记）

- **HUD 渲染进程会被真机事件流压死**：加载后约 3.5s 起，`Runtime.evaluate`（连
  `document.body.children` 这种廉价查询）与 `Page.captureScreenshot` 双双超时。
  本轮用 **rAF 节流（140ms ≈ 7.1Hz）+ 先图后问** 把可用窗口从「3.5s」抢回来了。
- **`captureSurface` 之外的三套截图策略在无头 + swiftshader 下全挂**（各 20s 超时）；
  本轮首跑（`hud-r3-2026-12-14T18-17-54-161Z.png`）就是靠 `screencast` 兜底出的图。
  修好顺序后 `captureSurface` 已可用（2.5s 出图），不再依赖兜底。
- **`grim` 抓宿主屏不可行**：R2 已记录，本轮沿用该结论（bwrap 沙箱内 `/run/user/1000` 只读挂载，Wayland socket 连不上）。
- **playwright 不可用**：本机 playwright 1.58 对系统 Chromium 158 的 CDP 不合，screenshot/evaluate 双双挂死 —— 全程裸 CDP。

### 4.3 脚本清单

| 脚本 | 作用 |
|------|------|
| `capture5.mjs` | 本轮主力：rAF 节流 + 定点徽标查询 + 4 套截图策略 + 选择集归位 |
| `watch-and-capture.mjs` | 守株待兔：窗口一开自动起 capture5（本轮全程未命中） |
| `_poll-queue-window.mjs` | 只读轮询探针（只报窗口命中与现场） |
| `_restore-selection.mjs` | 单独的选择集归位脚本（趁主线程还活着时发） |
| `cdp.mjs` | 最小 CDP 客户端（R2 WIP 带入） |
| `capture4.mjs` / `capture3.mjs` / `capture2.mjs` / `capture.mjs` / `capture-x11.mjs` / `_shot-variants.mjs` | 前轮 WIP 带入，本轮未使用（capture4 已被 capture5 取代并修好） |
| `probe-state.mjs` / `probe-dom.mjs` / `ws-probe.mjs` / `_probe-dom2.mjs` / `_probe-timing.mjs` / `_debug-steps.mjs` | 探针脚本（现场快照 / DOM / ws / 计时定位） |

---

## 5. 纪律自证（红线 2 / 3）

- **只读**：未立单 / 未取消 / 未确认任何任务，未改网关配置，未对 7724 MCP 口发写操作。
  唯一发过的写命令是 HUD 自带的瞬态 `unit.select`（选中单位）。
- **净状态零变化**：本轮调试跑把**全局选择集**从 R2 采样时的 试锋（`unit_character_1796624114448_2`）
  挪到了 验枢；已用 `_restore-selection.mjs` 归位回 试锋（选择集 revision 3 → 4，读回确认）。
  **收尾时再独立读了一次活库**（只读页面快照，不发任何命令）：
  `{"unitIds":["unit_character_1796624114448_2"],"previewUnitIds":[],"revision":4}` → 选中角色名 `试锋`，
  与 R2 采样时的选择集**逐字相同** ⇒ 本轮对运行中实例的净状态变化为零。
  注意 capture5 内置的还原步骤排在截图之后、必然超时，故单独拆脚本趁主线程还活着时发。
- **改动只落在 `reports/` 内**：业务代码零改动（`git diff --name-only 2c02677e..HEAD` 只出
  `reports/ui-evidence/unit-todo-badge/` 下文件）。
- **收尾清场**：守候式采集器（后台任务）已停（两轮共 960 次轮询 / 0 命中）；
  `pgrep -af 'chromium|watch-and-capture|capture5'` 无残留进程。
  收尾只读复核全局选择集：`{"unitIds":["unit_character_1796624114448_2"],"previewUnitIds":[],"revision":4}`
  → 选中角色 `试锋`，与 R2 采样时**逐字相同**（第二轮守候全程未触发 capture5，故未再产生选择集改动）。
- 未 push / 未开 PR / 未 merge；未写主检出；未切分支。

---

## 6. 遗留与建议（交 owner 判读，未自行处置）

- **徽标语义**：`waiting = 在办 − 1`，表达的是「排在队头之后等待开工的条数」，不是「在办总数」。
  与「待办数」的直觉口径不一致，容易被误读为缺陷。若产品口径应为「在办总数」，
  需改 `resolveCharacterTaskQueue` —— 属业务代码改动，本轮越界未做。
- **窗口 rarity**：每角色并发 1 + 角色多 ⇒ 排队是低概率事件。要稳定复现徽标，
  需要同一角色同时挂 2 条在办（例如 busy 角色再被派一条），而这必须由**派单方**制造，
  取证方不得自行立单。建议后续把「窗口出现」本身当作前置条件来编排取证，
  或在真机侧提供一条**只读的窗口订阅**（如 world-sync 上多推一个「某角色在办数」的派生量），
  取证脚本就能像本轮 `_poll-queue-window.mjs` 那样纯订阅等待，而不是靠轮询猜。
- **HUD 渲染进程在真机事件流下约 3.5s 后失去响应**（无头 Chromium + swiftshader 环境），
  可能只在本环境复现；本轮未定位根因（未改业务代码，无法进一步取证），如需可另开一轮做现场诊断。
