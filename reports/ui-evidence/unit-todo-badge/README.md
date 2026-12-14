# 单位待办徽标 —— 真机样本（R2 续 WIP 出图）

任务：`task_1797246923398_16`（SPEC：单位待办徽标真机样本补采 R2 · mission_1797246902929_13）
执行角色：织云（claude-code 通道）
开工工作目录 / 分支：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797246923398_16/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797246923398_16
```

---

## 1. 样本清单

| 文件 | 说明 |
|------|------|
| `hud-before-select-2026-12-14T11-25-01-225Z.png` | **主样本**：1440×900 原始分辨率整屏截图，含单位「试锋」的待办徽标 `+1` |
| `_crop-agent-panel.png` | 主样本左栏「Agent 面板」原分辨率裁切（330×290） |
| `_crop-queue-row.png` | 「队列」读数行原分辨率裁切（330×140），徽标 `+1` 在此 |
| `_crop-queue-row-3x.png` | 上一条的 3 倍最近邻放大（**仅供肉眼判读**，非原始分辨率样本） |
| `_debug-shot.png` | 上一轮调试留下的整屏截图（无徽标对照用） |
| `capture-meta-2026-12-14T11-25-01-225Z.json` | 采样瞬间的现场快照（单位 / 任务 / 徽标） |

徽标读数：**`+1`**（HUD 里 `data-role="queue-badge"` 的橙色 `+1`，位于「队列」行任务摘要末尾）。

## 2. 截图时刻与现场

- **截图时刻**：2026-12-14 19:25:01 CST（UTC 11:25:01Z；`capture-meta` 写出的 `capturedAt` 为 11:25:18Z，为收尾时间）
- **HUD 入口**：`http://127.0.0.1:7723/`（vite dev server，标题「Stratix · 指挥台」）；同一实例 MCP 口在 `127.0.0.1:7724`
- **实例**：本机 `stratix-autopilot.service`（HUD 7723 / MCP 7724 / 7725 world-sync）
- **浏览器**：系统 Chromium 158.0.8127.107，`HeadlessChrome/158.0.0.0`（裸 CDP 驱动，无 playwright）
- **窗口来源单位**：`试锋`（unit id `unit_character_1796624114448_2`，characterId `character_1796624114448_2`，状态 `busy`）
- **窗口来源任务 id**（`capture-meta` 实测，同一角色名下三条）：

| 任务 id | 状态 | 标题 |
|---------|------|------|
| `task_1797244944220_6` | `running`（面板徽标「执行中」） | hello-loop首批单位落位与开局机位对齐 |
| `task_1797245012670_8` | `queued`（面板徽标「排队中」） | 会话引用近期内容接core压缩路由 |
| `task_1797244256407_1` | `completed`（面板徽标「已完成」） | 用量台账token-only R2续WIP修到全绿 |

采样瞬间全局：单位 18 个、任务 8 条。

## 3. 徽标计数与 queued 数不一致 —— 如实记录

**SPEC 预期「徽标计数 ≥2」（running 1 + queued 1），实测徽标读数为 `+1`。** 差异不是缺陷，是徽标语义不同：

- 徽标取自 `src/hud/panels/agent-catalog.ts:466` 的 `resolveCharacterTaskQueue()`：`waiting = 在办任务数 − 1`
- 「在办」= `queued` + `running` + `awaiting_approval`（`isActiveTask` 口径）。此刻在办 2 条 → `waiting = 2 − 1 = 1` → 徽标 `+1`
- 也就是说：`+N` 表达的是**排在队头之后等待开工的条数**，不是「在办总数」。`running` 那一条占用队首，不计入徽标
- 第三条 `task_1797244256407_1` 已 `completed`，不属在办，不参与计算

因此本样本覆盖的是「真实排队态下徽标为 +1」这一读数。若要拿到 `+2`，需要同一角色同时挂 3 条在办任务（1 running + 2 queued）。

## 4. 采样手段与踩坑（真机事实）

1. **playwright 不可用**（上轮结论仍然成立）：本机 playwright 1.58 对系统 Chromium 158 的 CDP 不合，screenshot/evaluate 双双挂死。本轮全部走自写裸 CDP（`cdp.mjs`，上轮 WIP 已有）。
2. **HUD 渲染器主线程会在加载后约 3.5 秒起被真机事件流压死**：此后 `Runtime.evaluate`（连 `document.body.children` 这种廉价查询）与 `Page.captureScreenshot` **双双超时**（实测 6–25s 超时无回包）。
   - 定位路径：`_probe-timing.mjs` 逐条计时量出「元素总数 / querySelector / body 子节点」全部挂死；
   - `_probe-dom2.mjs` 的带预算全 DOM 递归同样挂死（排除「递归写错」这一猜测）。
3. **可用窗口 ≈ 加载后 0–3.5 秒**：`capture-fast.mjs` 抢在这个窗口内完成「导航 → 现场快照 → 整屏截图」。本样本正是在该窗口内拍到的，截图里 HUD 已自行恢复了「试锋」的选中态，侧栏与徽标均已渲染。
4. **徽标读数来自图像而非 DOM**：窗口期过后 DOM 求值已不可用，`queue-badge` 的 `+1` 是从 PNG 上肉眼判读（`_crop-queue-row-3x.png`）。JSON 元数据里 `badge: null` 即为此故，如实标注，未伪造 DOM 读数。
5. **`grim` 抓宿主屏不可行**：本回合在 bwrap 沙箱内，`/run/user/1000` 为只读挂载，Wayland socket 不可连（`grim` 挂死 20s 无输出）。
6. **无头窗口尺寸**：1440×900（`Emulation.setDeviceMetricsOverride`，deviceScaleFactor=1）——保持原始分辨率，不做缩放伪造。

## 5. 纪律自证（红线 2 / 3）

- 全程**只读**：只发过一条 HUD 自带的瞬态命令 `unit.select`（选中单位），**未立单 / 未取消 / 未确认任何任务，未改网关配置**，未对 7724 MCP 口发写操作
- 全部改动只落在 `reports/` 内：业务代码零改动
- 未 push / 未开 PR / 未 merge；未写主检出（改动只在本 worktree 分支 `stratix/task_1797246923398_16`）
- 窗口消失风险已规避：机会窗口（试锋 running + queued）在采样时仍成立，取证先于 README 补录

## 6. 脚本清单（均在本目录内）

| 脚本 | 作用 |
|------|------|
| `cdp.mjs` | 最小 CDP 客户端（拉 chromium / attach / 求值 / 截图），上轮 WIP 带入 |
| `capture.mjs` | 上轮 WIP 原版取样脚本（无分步打点，单步挂死会整轮空转 —— 本轮据此拆解） |
| `capture-run.mjs` | 本轮主脚本：分步打点 + 单步硬超时，先图后问，失败也先落盘 |
| `capture-fast.mjs` | 快拍版：抢 3.5s 窗口，`先拍后问` |
| `_debug-steps.mjs` | 分步打点定位挂死位置 |
| `_probe-timing.mjs` | DOM 查询成本计时探针（证伪「递归写错」） |
| `_probe-dom2.mjs` | 带预算的 shadow DOM 全量扫描 |
| `probe-state.mjs` | 现场快照探针（上轮 WIP 带入） |
| `capture-x11.mjs` / `_shot-variants.mjs` | 上轮 WIP 带入，本轮未使用（X11/宿主屏路径不可用，见 §4.5） |

## 7. 遗留与建议（交 owner 判读，未自行处置）

- 徽标语义（`waiting = 在办 − 1`）与「待办数」的直觉口径不一致，容易被误读为缺陷；若产品口径应为「在办总数」，需改 `resolveCharacterTaskQueue`，属业务代码改动，本轮越界未做。
- HUD 渲染器在真机事件流下约 3.5s 后失去响应（无头 Chromium + swiftshader 环境下），可能只在本环境复现；本轮未定位到根因（未改业务代码，无法进一步取证），如需可另开一轮做现场诊断。
