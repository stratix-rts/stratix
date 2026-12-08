# 会话面板：点行展开历史抽屉后把抽屉送进可视区

- 任务：编组任务 `mission_1796734849055_11`（P1；任务号取自派单文本，未另查快照真源）；worktree `task_1796749156554_3`，分支 `autopilot/mission-session-drawer-visibility`。
- 自报模型标识：`newapi/glm-5.4`（openclaw 通道）。
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）。
- 基线：HEAD = origin/master = `1196bb9c`，无漂移。它比派单表的发版验收点 `47658ab8` 新；`git diff --stat 47658ab8..HEAD -- <写范围各文件>` 为空（写范围内文件未变）。
- 耗时以 Stratix 时间戳为准（本报告不自报起止）。

## 1. 选了哪种做法及理由

**选方案 1「展开即滚入」，没有动方案 2（压缩行列表）与槽位样式。**

- 滚入只挂在**展开动作的处理路径**上：`expandSession` → `loadHistoryPage(…, 'first', reveal = true)`，这次读取的每次重画之后对 `[data-role="drawer"]` 调 `scrollIntoView({ block: 'nearest' })`（`src/hud/panels/session-panel.ts:233`、`:314-318`、`:323`、`:391-393`）。
- 通用 `refresh()` 一行没动：收起 / 切筛选 / 状态广播不经过滚入；翻页「加载更早」与「重试」走 `reveal` 缺省 false，也不滚。
- 不传 `behavior`：缺省瞬时滚动，任何动效档下都不平滑滚动，reduced-motion 口径自然成立（面板样式里的 `MOTION_REDUCED_CSS` 另有 `scroll-behavior: auto !important` 兜底）。B 侧在 `prefers-reduced-motion: reduce` 下重跑一轮，读数与默认档逐项一致。
- 不做方案 2 的理由：1440 下槽位 305px ≥ 抽屉 275px，`nearest` 滚完抽屉上沿不被裁；压缩行列表不改变抽屉高度，对「槽位比抽屉矮」的视口也帮不上（见已知限制）。
- 未新增会话状态、未改 `SessionHistoryPort`、未改 `.hud-session-slot`、未改 `main-screen-style.ts`、无新依赖。

**这次读取送两次，不是一次**（见「偏差」①）：抽屉先以「读取中」画出（实测高 75px），读取完成后整块 `body-main` 重画、抽屉长到 275px。只送第一帧的话，装满内容的抽屉在 1440 下仍被裁。

## 2. 改动文件清单

| 文件 | 改动 |
|---|---|
| `src/hud/panels/session-panel.ts` | `loadHistoryPage` 加 `reveal` 参数与 `repaint` 闭包（4 处 `this.refresh()` 改 `repaint()`，`:336` `:350` `:362` `:378`）；新增 `revealDrawer()`（`:391-393`）；`expandSession` 传 `reveal = true`（`:233`）；文件头职责说明补一行（`:12`） |
| `src/hud/__tests__/session-panel.test.ts` | 只追加一个 describe（`:739` 起，6 条用例）；既有 36 条断言未动 |
| `reports/ui-ab/session-panel-drawer/` | 新增：夹具 `ab-fixture.mjs`、启动器 `ab-dev.mjs`、取证 `ab-capture.mjs`、一键脚本 `ab-run.sh`、拼图 2 张、右栏裁图 8 张、读数 JSON 3 份 |
| `reports/weak-model/mission_session_drawer_visibility.md` | 本报告 |

## 3. 新增用例（`src/hud/__tests__/session-panel.test.ts:739` 起，共 6 条）

1. `:764` 点行展开 → 抽屉被送进可视区：读取中一帧、读取完成后抽屉长高再送一帧（入参用 `toEqual({ block: 'nearest' })` 钉死，没有 `behavior`）；再点一次收起后调用数不增。
2. `:799` 收场的三种形态（未附着 / 读取失败 / 读到空）→ 收场那一帧同样送一次。
3. `:833` 因状态广播触发的 `refresh()` 不滚（断言抽屉确实重画成了新节点，不是没刷新造成的假绿）。
4. `:856` 切筛选不滚（被筛的会话还可见 → 抽屉留着不滚；被筛掉 → 收起也不滚）。
5. `:884` 抽屉里的「重试」「加载更早」不是展开动作 → 不滚。
6. `:913` 读取还在路上时收起 → 迟到的读取结果不会把页面拽回抽屉。

变异抽检（每处改坏 → 跑本文件 → `cmp` 恢复）：4 处全部被杀死。

| 变异 | 结果 |
|---|---|
| M1 删掉 `if (reveal) this.revealDrawer();` | 退出 1，6 failed |
| M2 `reveal = false` → `true`（翻页 / 重试也滚） | 退出 1，1 failed |
| M3 只送读取中那一帧（未附着 / 读取失败两处收场改回 `this.refresh()`） | 退出 1，2 failed |
| M4 `'nearest'` → `'start'` | 第一次 perl 命中的是注释里的同名字串、代码没改上（全绿，不计）；改对位置后退出 1，2 failed |

## 4. 验收命令（最后一次代码改动之后，按派单顺序；`nproc` = 20）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | — |
| `npm run typecheck:app` | 0 | — |
| `npm run typecheck:tests` | 0 | — |
| `npx jest src/hud/__tests__/session-panel.test.ts --runInBand` | 0 | `Tests: 42 passed, 42 total`（基线 36，增量 6 = 新增用例数） |
| `npx jest src/architecture --runInBand` | 0 | `Tests: 31 passed, 31 total` |
| `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 529 passed, 529 of 530 total`；`Tests: 19 skipped, 8609 passed, 8628 total`；`Time: 71.888 s` |
| `git diff --check` | 0 | 无输出 |

施工中红过的验收：无。改动前基线：typecheck×3 = 0、定向 36 过、architecture 31 过。

## 5. A/B 读数

条件：同一夹具（6 条会话 + 同一条 40 条事件的长会话）、同一版脚本、真 Chromium、**真鼠标坐标点第一行**（不用 `locator.click()`，它会先自动滚屏）、点完不滚动。缩放 1×。三点 = 抽屉 1/6、1/2、5/6 高处，在面板 ShadowRoot 上问 `elementsFromPoint`。

### 5.1 点第一行后不滚动

| | A 1440×900 | **B 1440×900** | A 640×1200 | **B 640×1200** |
|---|---|---|---|---|
| 抽屉 rect top–bottom / 高 | 659.9–934.9 / 275 | **390.9–665.9 / 275** | 981.2–1256.2 / 275 | **925.2–1200.2 / 275** |
| 完整在视口内（innerHeight） | 否（900） | **是**（900） | 否，底 56.2px 出窗（1200） | **三点全中；底边比 1200 多 0.2px** |
| 三点命中 上/中/下 | ✗✗✗（`strat-log-drawer` / `strat-minimap` / `canvas`） | **✓✓✓** | ✓✓✗（下点出窗） | **✓✓✓** |
| 槽位 `.hud-session-slot` scrollTop / scrollHeight / clientHeight | 0 / 587 / 305 | **269** / 587 / 305 | 0 / 587 / 587 | 0 / 587 / 587 |
| 外层 `.hud-root` scrollTop / scrollHeight / clientHeight | 0 / 900 / 900 | 0 / 900 / 900 | 439 / 1914 / 1200 | **495** / 1914 / 1200 |
| `scrollIntoView` 调用数 | 0 | **2** | 0 | **2** |

B 侧两次调用的现场（页内记录器）：第 1 次调时抽屉高 75（读取中），第 2 次调时高 275（读取完成）；入参均为 `{ block: 'nearest' }`。

- 判定：**1440 成立**。**640：三点全中、抽屉完整滚进首屏，但 rect 底边 1200.2 比 `innerHeight` 1200 多 0.2px** —— 按字面「rect 落在视口内」差这 0.2px，请父会话裁决。成因：布局坐标带小数（首行 top 750.2、抽屉未滚时 981.2），需要滚 56.2px，而 scrollTop 取整成 56。
- A 侧 640 与派单表几乎一致（派单 981.4–1256.4，底部出窗 56.4px）。A 侧 1440 与派单表数值不同（派单 389.8–664.8，只露 6px；这里 659.9–934.9，槽位可见区内同样只露约 6px）：夹具右栏上方比专用实例多几块面板，槽位落在 360.9–665.9。结论同向——抽屉被裁、要自己滚。
- `prefers-reduced-motion: reduce` 下 B 重跑一轮：两视口全部步骤的抽屉 rect / 命中 / scrollTop 与上表逐项一致。

### 5.2 不擅自滚动（B 侧；A 侧同流程调用数恒为 0）

| 步骤 | 1440 | 640 | `scrollIntoView` 调用数 |
|---|---|---|---|
| 状态广播 ×1 | 槽位 269 → 269，抽屉 rect 不变 | `.hud-root` 495 → 495，抽屉 rect 不变 | 2 → 2 |
| 用户滚走（脚本代用户拨回 0）后再广播 | 槽位 269 → 0，广播后仍 0 | `.hud-root` 495 → 0，广播后仍 0 | 2 → 2 |
| 再点行收起 | 抽屉消失 | 抽屉消失 | 2 → 2 |
| 切筛选「互聊」 | — | — | 2 → 2 |

广播确实触发了重画（夹具 `POST /__ab/broadcast` 把首条会话 eventCount 40 → 41、41 → 42）。

## 6. 截图与读数

- 拼图：`reports/ui-ab/session-panel-drawer/ab-wide-drawer.png`（736×726）、`ab-narrow-drawer.png`（1280×600）。
- 右栏裁图：`reports/ui-ab/session-panel-drawer/capture/{before,after}-{wide,narrow}-{expanded,collapsed}.png`。
- 读数：同目录 `ab-drawer-before.json`、`ab-drawer-after.json`、`ab-drawer-after-reduced.json`。
- 复现：`bash reports/ui-ab/session-panel-drawer/ab-run.sh`（前台一次跑完，trap 里按 PID 收服务；跑完 `ss -ltn` 无 784x 残留）。
- 体积：`reports/ui-ab/session-panel-drawer/` 合计 1,375,189 字节（≈1.31MB，≤ 5MB）。

**图没做过视觉判断**：本通道模型不支持看图（`read` PNG 返回「Current model does not support images」），只核了尺寸与读数 JSON。请父会话真看图。

## 7. 偏差（原条款 → 做法 → 理由，请裁决）

1. **用例「`scrollIntoView` 被调用一次」→ 实际两帧各一次，用例按阶段钉死。** 展开路径有两次重画（读取中 / 读取结束），抽屉在第二次才长到完整高度。真浏览器实测：只送第一帧后槽位 scrollTop 69，装满内容的抽屉底仍在槽位外 200px。只送第二帧则读取慢时「读取中」那一帧一直只露几像素。
2. **640 镜头多了一步「点行前对位」。** 夹具里首行整行在首屏折叠线下（top 1201.2 > 1200），不滚一下点不到。脚本先把首行顶对到首屏 62.5% 高处（`.hud-root` 0 → 439、`.rows` 0 → 12），直接设 scrollTop、不调 `scrollIntoView`，两侧同条件；之后的「点行 → 不滚动」才是测量段。专用实例 7723 首行本来就在这个位置附近。
3. **收起 / 切筛选两步只记到调用数。** 抽屉不在时读数链从抽屉往上走，只剩 document（0）。这两步不滚的证据是调用数 2 → 2；且它们排在「用户滚走」之后（滚动位已是 0），没有混入内容变矮后的浏览器夹紧。

## 8. 已知限制 / 未验证项

- 640 下 B 抽屉底边多 0.2px（见 5.1）。要消掉得在 `scrollIntoView` 之后手动补 1px，本单没做、没验。
- 槽位比抽屉矮的视口（抽屉最高约 275px）仍无法完整显示；`.hud-session-slot` 的 `max-height` 派单不许改，没动。
- 读取在途时用户滚走，读取完成后仍会再送一次（属于展开动作的处理路径）。是否该就此打住，请裁决。
- 源码推断、未实测：`body-main` 用 `innerHTML` 整块重画，`.rows` / `.drawer-body` 的内部滚动位置在广播重画后应会归零。既有行为，不在本单范围。
- 只做了夹具 A/B，没有回专用实例 7723 复测。
- 全量 jest：`1 skipped` 套件 / `19 skipped` 用例为基线既有，非本单引入。
