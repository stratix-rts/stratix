# DEPRECATION —— Atlas 全局地图页（已下线）

> **状态：已下线**（2026-12-08：第 0 步标记废弃 → S1–S7 逐片合并，页面代码随 S7 删除；本文件作为迁移说明保留）。
> **决策**：owner 2026-12-07 21:53 拍板 —— Atlas 页整个下掉、不留入口；owner 2026-12-08 07:46 规定下线流程「先标记废弃，再动代码」。
> **任务**：Stratix 编组任务 `mission_1796687228840_16`（原 LRA task_226）。
> **设计规格**：`stratix-autopilot-data/design-review/2026-12-07-atlas-to-canvas/design-m4-atlas-to-canvas.md`（切片 S1–S10）。

## 给谁看

只有两种人需要读这份文档：

1. **做 RTS 画布 / 项目抽屉改造的人** —— 你要用到的数据与能力现在在哪、哪些还要迁。
2. **负责把 Atlas 页删除的人** —— 下线清单做到哪一步、还剩什么。

其他人不需要读：日常入口在 RTS 画布 —— 顶栏品牌位「返回全局」进总览态、点项目标记进项目；添加项目 / 归档 / 待分配 Agent 等管理动作在项目抽屉（顶栏「项目」按钮，S6-2 起）。

## 为什么废弃

1. **它已经是第二份展示状态**：Atlas 卡片与 RTS 总览态的项目标记消费的是同一份 `AtlasProjection`（`src/app/services/atlas-projection-service.ts` → `buildAtlasProjection`）。留两套渲染违反 UI-LENSES 的反模式「为了好看新增第二份展示状态」，两套口径迟早漂移。
2. **差异化能力只剩管理动作**：副驾已并入底栏（task_222）、进项目在画布项目标记上已可点（task_223 / task_224）、Agent 移动在底栏已有 `/move`。Atlas 独有的只有：添加项目、归档 / 取消归档、显示已归档、设置入口、待分配区。
3. **task_224 要求首屏即画布**：Atlas 作为与首屏并列的二级页，保留入口的收益为零，成本是双份维护加深链 / 引导的额外分支。

## 下线过程（逐条清单与状态）

| 切片 | 内容 | 状态 | 落点 |
|---|---|---|---|
| S1 | 首屏落 RTS 画布 + 深链优先 + 引导不误触 | ✅ 已合并（PR #131） | 冷启动回落到默认沙盒 |
| S2 | 品牌位双态 + 退出总览（`camera.overview` / `camera.exit-overview`）+ 读屏播报 | ✅ 已合并（PR #132、#133） | `src/hud/screens/main-screen-controls.ts` |
| S3 | 投影扩字段（待办数 / 单位五型计数） | ✅ 已合并（PR #131） | `src/core/project/atlas-projection.ts` |
| S4 | 项目标记 2.0（指标语法 + 屏幕空间排版） | ✅ 已合并（PR #132、#134） | `src/world/objects/project-overview-layer.ts` |
| S5 | 单位身旁待办徽标 | ✅ 已合并（PR #133、#134） | `src/world/objects/task-fx.ts` |
| S8a | 顶栏胶囊只留「N 会话」 | ✅ 已合并（PR #134） | `src/hud/screens/main-screen-layout.ts` |
| **第 0 步** | **标记废弃 + 本文档** | ✅ 已合并（2026-12-08，第 0 步 PR） | `src/hud/screens/atlas-screen.ts`、`atlas-catalog.ts` 头部注释 |
| S6-1 | 项目抽屉组件 `<strat-project-drawer>`（模型 + 组件 + 单测） | ✅ 随 PR #144 合并（2026-12-08） | `src/hud/panels/project-drawer.ts`、`project-drawer-catalog.ts` |
| S6-2a | 顶栏「项目」按钮 + 开关端口 `ProjectDrawerTogglePort`（顶栏可见元素位 5 → 6） | ✅ 随 PR #144 合并（2026-12-08） | `main-screen-layout.ts`、`main-screen-controls.ts`、`main-screen-view.ts`、`src/hud/widgets/strat-button.ts` |
| S6-2b | 抽屉挂载 + 位置随顶栏实测高度 + 空态自动展开 + 外部点击豁免 | ✅ 随 PR #144 合并（2026-12-08） | `src/app/main/main-entry.ts`、`src/hud/panels/project-drawer.ts`、`src/hud/theme/layer-tokens.ts` |
| S7 | 删除 Atlas 页与死引用：`atlas-screen.ts` 及其测试、`main-entry.ts` 的挂载、`scripts/demo-mode-m0-acceptance.ts` 的进项目探针改走项目抽屉；端口类型迁到 `src/app/services/atlas-gateway-port.ts`（`AtlasGatewayPort`），`atlas-catalog.ts` 迁到 `src/hud/panels/`，镜头推进事件迁到 `src/hud/lib/atlas-focus-event.ts` | ✅ 已合并（2026-12-08） | `src/app/__tests__/atlas-screen-removed.test.ts` 守着不留死引用 |
| S9-1 | 键盘与焦点：Esc 在抽屉外也能关、打开即把焦点移进抽屉、焦点还给顶栏按钮内层（真浏览器抓到的缺陷） | ✅ 随 PR #144 合并（2026-12-08） | `src/hud/panels/project-drawer.ts`、`src/app/main/main-entry.ts` |
| S10 返修 | 强模型看图（MiniMax-M4）点出的两条应修：禁用态「添加项目」退回面板底 + 弱描边 + 禁用字色；`strat-button` 展开态可见（`aria-expanded="true"` ⇒ 强调色描边 + 抬升面板底 + 图标变色） | ✅ 随 PR #144 合并（2026-12-08） | `src/hud/panels/project-drawer.ts`、`src/hud/widgets/strat-button.ts` |
| S9 | 窄屏与可达性余项（焦点顺序、行内读屏文案、不被小地图遮挡） | ✅ 真机量测 + 强模型看图通过（2026-12-08）；当时未闭合的两项（「项目」按钮位置 / 焦点顺序与规格 §1.4 / §3.2 不一致，行 `aria-label` 缺「待办 N」）已于 2026-12-14 的打磨单闭合（见下行） | 抽屉与顶栏样式 |
| S10 | A/B 截图与裁决（镜头清单见设计规格 §4.2） | ✅ MiniMax-M4 四次看图、修后通过（2026-12-08） | `reports/ui-ab/2026-12-08/task-226/verdict.md` |
| 打磨单（2026-12-14） | 强模型看图（MiniMax-M4，2026-12-08 裁决）转来的可选项 + 一处与设计规格的偏差：①「项目」按钮从右端动作区归位到**品牌位右侧**（§1.4），并把 `aria-controls` 补上（§3.2）；② 抽屉打开时的**遮罩**（顶栏之下、抽屉之下，点遮罩 = 关闭抽屉）⇒ 顺带修掉左栏被面板切断后从缝隙与面板右缘露出的**残字**，并给面板换上可辨**投影**（`--srf-shadow-lg`）；③ 抽屉行 `aria-label` 补上「待办 N」（§3.2 指标读屏） | ✅ 已实现并真机取证（2026-12-14，Stratix 任务 `task_1797214550031_62` · mission_1797213817812_65）；语义 verdict 留给父会话看图评审 | `src/hud/screens/main-screen-controls.ts`（按钮归位 + `aria-controls`）、`src/hud/screens/main-screen.ts`（顶栏位次表）、`src/hud/panels/project-drawer.ts`（遮罩 + 投影 + 宿主 id）、`src/hud/panels/project-drawer-catalog.ts`（行模型待办数 + 读屏文案）、`src/hud/__tests__/project-drawer-polish.test.ts`（三组断言）、`reports/ui-ab/2026-12-14/task-226-polish/`（A/B 拼图 + 机器事实） |

状态回填：每一片合并进 master 时，改本表对应行。

## Atlas 能力 → 新落点

| Atlas 页上的能力 | 新落点 |
|---|---|
| 添加项目 / 刷新 / 设置 | 项目抽屉头部的「添加项目」「刷新」与底部的「设置」 |
| 显示已归档 / 归档 / 取消归档 | 项目抽屉的「显示已归档」与每行的「归档」「取消归档」 |
| 进入项目 | 画布项目标记（总览态点击）；项目抽屉每行的「进入」 |
| 目录丢失 / 异常提示 | 项目标记红色异常胶囊；抽屉行徽标 |
| 待分配 Agent 区 | 项目抽屉「待分配」折叠区（「移入」下拉；移回待分配用项目行里的「移出」；跨项目移动用底栏 `/move`） |
| 外部驱动徽标 | 项目标记底部行、抽屉行徽标、底栏 driver 徽标（三处同源） |
| 卡片缩略战场 + 单位圈、summary 行 | 不迁移（画布上就是真单位；指标已入项目标记） |

## 删除之后的落点（做改造的人看这里）

- 页面源码 `src/hud/screens/atlas-screen.ts` 与它的测试已删除；`src/app/__tests__/atlas-screen-removed.test.ts` 扫描 `src`（非测试源码）与 `scripts`，出现 Atlas 页的死引用即红。
- 项目视图模型（排序 / 路径缩写 / 可进入判定）：`src/hud/panels/atlas-catalog.ts`（`resolveAtlasViewModel` / `compareAtlasCards` / `abbreviateAtlasPath`），唯一消费者是项目抽屉。
- 项目 / 驱动端口类型：`src/app/services/atlas-gateway-port.ts` 的 `AtlasGatewayPort`（生产实现与类型在同一文件）；项目抽屉只用其中的项目部分（`ProjectDrawerPort`，`src/hud/panels/project-drawer.ts`）。
- 进入项目后的镜头推进事件：`src/hud/lib/atlas-focus-event.ts`（事件名沿用 `stratix:atlas-focus`），发出点是项目抽屉的「进入」，接收点是组合根 `src/app/main/main-entry.ts`。
- 不要为「把 Atlas 页加回来」开新分支：多项目总览走 RTS 画布总览态（顶栏品牌位「返回全局」），管理动作走项目抽屉（顶栏「项目」按钮，**品牌位右侧**）。
- 抽屉的**遮罩**（打开时压暗顶栏以下的整屏、点它 = 关抽屉）在 `src/hud/panels/project-drawer.ts` 的 shadow DOM 里（`.scrim`，`--srf-backdrop` 底 + `zVar('localBase')` 层位）；顶边 = 顶栏下沿 ⇒ 不盖顶栏。
