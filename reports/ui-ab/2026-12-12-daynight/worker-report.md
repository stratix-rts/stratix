# 昼夜随系统 token 切换 · worker 报告

> 角色：试墨（MiniMax 官方 CLI / mcode 通道真实验收角色）
> 任务：SPEC mission_1796651148230_5（P1 task_214 线）
> 日期：2026-12-12

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797048528608_12/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-daynight-tokens
```

基线：`origin/master` = `3c7864aa`。全部改动只落在这个 worktree 里，**未 push / 未开 PR / 未 merge**。

## 1. 交付清单

| 交付物 | 路径 |
|---|---|
| A/B 拼图（主战场一屏，左=昼，右=夜） | `reports/ui-ab/2026-12-12-daynight/day-night.png` |
| A/B 拼图（窗光细节） | `reports/ui-ab/2026-12-12-daynight/day-night-detail.png` |
| 单屏原图 | `day.png` / `night.png` / `day-detail.png` / `night-detail.png`（同目录） |
| token 级读数 | `reports/ui-ab/2026-12-12-daynight/readings.json` |
| 屏幕级读数（实测像素） | `reports/ui-ab/2026-12-12-daynight/screen-readings.json` |
| 捕获现场（角色 / 任务 / 模式标记） | `reports/ui-ab/2026-12-12-daynight/capture-state.json` |
| 捕获脚本 / 拼图脚本 / 读数脚本 | `ab-capture-daynight.mjs` / `ab-stitch-daynight.mjs` / `readings.ts` / `measure-screen.ts` |

## 2. 实现（唯一色值事实源 = `src/core/theme/visual-spec.ts`）

- **core**：`DAY_NIGHT_TOKENS`（昼/夜各一组：天空 / 地面 / 格网 / 墙面 / 屋顶 / 窗光）、
  `DAY_NIGHT_METRICS`（时段边界 / 过渡时长 / 巡检间隔 / 偏好键名）、
  `WINDOW_LIGHT_COLORS`（窗光四态）、`NEUTRAL_GRAY`、`numberToHex`。
  **七个语义色一字未改**（`VISUAL_PALETTE` 原样）。
- **world 门面**（`src/world/visual-spec.ts`）：`WORLD_TIME_TOKENS` + `toWorldTimeTokens`（只换算，不抄色值）。
- **判定层**（`src/world/time-mode.ts` 新）：`isDayHour` / `resolveTimeMode` / `readTimeMode` /
  `planTimeModeSwitch` / `interpolateTimeTokens`（走 core 的 `blendOver`，混色公式只此一份）。
- **渲染层**：`ground-layer.ts`（换格网色 + 坐标字色）、`building-layer.ts`（墙 / 顶 / 窗换 token，
  逐栋重画）、`task-building.ts`（`windowLightStateFor` 四态映射 + `MapBuilding.windowLight`）、
  `BattlefieldScene.ts`（相机天空色 / 底板矩形 / 地面层 / 建筑层一次落四处）。
- **HUD 门面**（`src/hud/theme/visual-tokens.ts`）：出 `--srf-visual-time-*` CSS 变量 +
  `:root[data-srf-time-mode]` 选生效那套（hud 只出变量，不碰战场色值）。
- **app 层**（`src/app/main/day-night-preference.ts` 新 + `main-entry.ts` 接线）：
  只递偏好，不另抄判定。

## 3. 切换规则

1. **缺省驱动**：系统本地时间。**昼 = 6:00 ≤ h < 19:00**，其余为夜（`DAY_NIGHT_METRICS.dayStartHour/dayEndHour`）。
2. **入夜边界收编**：19 点这条线与既有 `AMBIENCE_METRICS.warmHours.start` 对齐 —— 老「19–24 点格网微暖」彩蛋原样保留，
   且明确成为夜里模式的子现象（`AMBIENCE_METRICS` 未动）。
3. **用户偏好覆盖**：**URL `?stratix-day-night=day|night|auto` > localStorage `stratix.day-night-mode` > auto（跟随本地时间）**。
   URL 是显式的当次意图（测试口），压过长期偏好。
4. **偏好通道**：走前端既有 localStorage **展示偏好**通道（键名冻结在 core，与 `DEMO_MODE.storageKey` 同族），
   **不新建存储、不动后端偏好契约**（`core/preferences.ts` 自己写着「纯展示偏好仍归各前端」）。
   递进战场用 Phaser registry 键 `stratix:day-night-mode`（与 `REDUCED_MOTION_KEY` 同型，world 零 DOM）。
5. **判定单一来源**：模式判定只在 `src/world/time-mode.ts`（时段边界在 core）；app 与 world 共用同一纯函数 ⇒ 不会各说各话。
6. **过渡**：仅在**未 reduced-motion** 时启用（读 `src/world/motion.ts`）—— 900ms、**量化 12 档**重绘
   （不逐帧全量重画格网 + 全部建筑）。**reduced-motion ⇒ 直切（durationMs = 0），不播过渡**；首帧装配同理直切。
7. **巡检**：60s 一次（`DAY_NIGHT_METRICS.pollIntervalMs`），世界层巡检时间 / HUD 侧打 `data-srf-time-mode` 标记。
8. **窗光四态**（读 `task-building.ts` 现状，不另发明）：queued / running / awaiting_approval → **progress（琥珀）**；
   completed → **success（翠绿）**；failed → **danger（绯红）**；cancelled → **cancelled（灰）**。
   白天点亮窗压一档（白天的窗是反光），夜里 alpha 拉满（灯是亮的）。

## 4. 对比度读数

### 4.1 token 级（与钉住测试同口径：core 的 `contrastRatio`）

阈值取 WCAG 1.4.11 非文本 **3:1**；检查对象是**实际画在那个面上的前景色**
（语义色画在地面 / 建筑上；窗光四态画在塔身或地基上）。

| 读数 | 昼 | 夜 |
|---|---|---|
| unit / progress / success / danger / accent **对地面** | 6.33 / 5.89 / 6.03 / 4.08 / **3.40** | 9.01 / 8.39 / 8.59 / 5.81 / 4.84 |
| **窗光** success（塔身上） | 3.18 | 4.81 |
| **窗光** progress / danger / cancelled（地基上） | 5.89 / 4.08 / 4.94 | 8.39 / 5.81 / 7.04 |
| 表面关系 wall/ground · roof/wall · grid/ground · sky/ground | 1.90 · 2.16 · 3.39 · 3.94 | 1.79 · 1.66 · 1.15 · 1.03 |

⇒ 七个语义色在两套模式的**各自背景**上都 ≥ 3:1（最紧的一项是白天的 accent 3.40 与墙上的翠绿窗 3.18）。

### 4.2 屏幕级（从 A/B 截图里**量**出来的像素）

战场有既有的一层整体压暗合成（**本单未改动**那一层），渲染值只有 token 的约 **0.45×（地面）/ 0.33–0.38×（墙面）**，
于是屏幕上的对比度被压得比 token 级低。实测量（`screen-readings.json`）：

| 读数 | 昼 | 夜 |
|---|---|---|
| 渲染地面 / 渲染墙面 | `#131522` / `#1f222a` | `#0a0b16` / `#151721` |
| 翠绿窗 vs 塔墙 | 1.63 | 1.83 |
| 琥珀 / 绯红 / 灰 vs 战场底面 | 1.83 / 1.49 / 2.27 | 1.97 / 1.63 / 2.46 |
| 墙 vs 地面（轮廓分离度） | 1.14 | 1.10 |
| 窗光四态两两（屏幕级，最小一对） | progress-vs-success 1.01 | progress-vs-success 1.01 |

**如实的结论**：四态在屏幕上是靠**色相**分开的（琥珀 / 翠绿 / 绯红 / 灰，一眼可辨，见拼图），
不是靠亮度差（琥珀与翠绿的亮度本来就接近，token 级也只有 1.02）。
如果要「亮度分级」而非「色相分级」，那是另一件事（得另立一组窗光色阶），本单没做，也不该在这一单顺手做。

## 5. A/B 证据怎么拍的

- **两次加载，不是同页切换**：模式在**启动时**定档 ⇒ `?stratix-day-night=day` 与 `?stratix-day-night=night`
  各从**同一初态**出发，相机位姿与数据完全同源，**只有灯光不同**（这才是「同一套建模换灯光」的证据）。
- **数据是真链路造的**：`character.create` ×3（真命令）→ `task.assign` ×4 → core 状态机 → 真 spawn 子进程干活：
  - 完成（普通 prompt）、失败（prompt 含 `E2E_FAIL`）、取消（排队窗口里真 `task.cancel`）、
    推进中（prompt 含 `E2E_HOLD`，替身按住不放 ⇒ 任务停在 running ⇒ 琥珀窗光那态在截图时亮着）。
  - **四态在一屏里同时出现**（截图右侧四栋：翠绿塔 / 绯红叉 / 灰叉 / 琥珀脚手架）。
- **同视角**：两次加载后按同一坐标滚轮放大 ⇒ 逐像素同框。
- 断言 5/5 通过：场上有角色、战场上有任务、两屏任务 id **与状态逐条相同**、HUD 模式标记 = night、页面无未捕获异常。
- **verdict 由父会话看图裁决，worker 不自评胜出。**

## 6. 钉住测试

| 文件 | 覆盖 |
|---|---|
| `src/core/theme/__tests__/day-night-tokens.test.ts`（9） | 两套 token 齐全；七个语义色未改；对比度读数钉死；world/hud 源码无字面色值 |
| `src/world/__tests__/time-mode.test.ts`（14） | 时间→模式；偏好覆盖；registry 读口（值 / 探针）；reduced-motion 直切；插值 |
| `src/world/objects/__tests__/window-light.test.ts`（8） | 窗光四态映射；MapBuilding 带出；四态颜色复用语义色 |

另修了两处既有夹具（`building-layer.test.ts` 补 `windowLight` 字段、`camera-overview.test.ts` 补 MapBuilding 字段）——
它们是因为本单给 `MapBuilding` 加了 `windowLight` 才需要补，不是行为回归。

## 7. 门禁（全绿）

```
npx tsc --noEmit                                    ✅ 通过
npx eslint src/core/theme src/world src/hud/theme src/app/main   ✅ 通过
npx jest --maxWorkers=2                             ✅ 638 suites passed / 1 skipped，10914 tests passed / 19 skipped，0 失败
```

## 8. 如实记录（含本单没做的事与基线缺陷）

1. **基线缺陷（超出本单写范围，未修）**：渲染层模块图**静态 import node 内置**
   （如 `src/app/services/cli-transport/pid-namespace-command.ts`，task_244_02 引入）。vite externalize 之后，
   浏览器在**模块求值阶段**就抛 `Module "fs" has been externalized for browser compatibility` ——
   **纯浏览器下整个 app 起不来**（Electron 亦然，nodeIntegration=false）。本单没碰它（`src/app/services` 不可写）。
   捕获侧用 `capture-vite-server.ts` + `node-builtin-stub.mjs` 给**捕获环境**做浏览器桩绕开，**产品码零改动**。
2. **捕获环境的多条 404**（资源类）与「读取任务批量视图失败（HTTP 404，响应不是 JSON）」告警：
   不影响画面与结论，报告如实记下。
3. **天空 token 在当前相机钳制下基本看不见**：相机永远在 3200×2400 战场边界内，相机背景色只在边界外露出。
   token 照样下发（`setBackgroundColor`），但默认取景拍不到 —— 截图里的昼夜差别主要来自地面 / 格网 / 墙 / 顶 / 窗光。
4. **HUD chrome 没随昼夜换肤**：只出了 CSS 变量与 `data-srf-time-mode` 标记，HUD 面板没有消费这些变量
   （SPEC 只要求「hud 只出 CSS 变量」）。要面板也跟昼夜走，是另一步。
5. **过渡动画没进截图**：A/B 用两次加载定档（直切），过渡（900ms / 12 档）只在同一页内改偏好时才演，未拍进 A/B。
6. **窗光四态里 queued / running / awaiting_approval 三态合并成 progress（琥珀）**：沿用合成稿 §1 的既有语义，
   本单没细分。
7. **屏幕级对比度低于 token 级**（见 §4.2）：根因是战场既有的整体压暗合成，不在本单的改动面内。
   本单只保证 **token 级**达标（钉在单测里），并在报告里给出屏幕级实测量，不拿 token 数字冒充屏幕数字。

## 9. 实际使用模型

**MiniMax-M3.1-Flash**（minimax / MiniMax-M3.1-Flash）。

---

转圈 —— 昼夜这套灯打通了：昼 6 点到夜里 19 点，夜里窗子按任务状态亮琥珀 / 翠绿 / 绯红 / 灰四盏灯，
动效敏感的朋友直接切、不演过渡。拼图在 `reports/ui-ab/2026-12-12-daynight/day-night.png`，左昼右夜，**好不好看父会话看图裁决**。

**mcode 收工。**
