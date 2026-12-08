# DEPRECATION —— Atlas 全局地图页（下线中）

> **状态：下线中**（2026-12-08 起第 0 步「标记废弃」生效；页面代码尚未删除）。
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
| S6-1 | 项目抽屉组件 `<strat-project-drawer>`（模型 + 组件 + 单测） | ✅ 已合并（2026-12-08） | `src/hud/panels/project-drawer.ts`、`project-drawer-catalog.ts` |
| S6-2a | 顶栏「项目」按钮 + 开关端口 `ProjectDrawerTogglePort`（顶栏可见元素位 5 → 6） | ✅ 已合并（2026-12-08） | `main-screen-layout.ts`、`main-screen-controls.ts`、`main-screen-view.ts`、`src/hud/widgets/strat-button.ts` |
| S6-2b | 抽屉挂载 + 位置随顶栏实测高度 + 空态自动展开 + 外部点击豁免 | 🔄 在制 | `src/app/main/main-entry.ts`、`src/hud/panels/project-drawer.ts`、`src/hud/theme/layer-tokens.ts` |
| S7 | 删除 Atlas 页与死引用（`atlas-screen.ts` 及其测试、`main-entry.ts` 的挂载、`scripts/demo-mode-m0-acceptance.ts` 的进项目探针）；端口类型与 `atlas-catalog.ts` 迁到新家 | ⬜ 未开始 | 同左 |
| S9 | 窄屏与可达性收口（焦点顺序、行内读屏文案、不被小地图遮挡） | ⬜ 未开始 | 抽屉与顶栏样式 |
| S10 | A/B 截图与裁决（镜头清单见设计规格 §4.2） | ⬜ 未开始 | `reports/ui-ab/<日期>/task-226/` |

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

## 在页面代码删除之前的规则

- `src/hud/screens/atlas-screen.ts` 与 `src/hud/screens/atlas-catalog.ts` 头部的废弃注释**必须一直在**；每一片合并时都在。
- 不往 `atlas-screen.ts` 加功能、加字段、改样式。发现的缺陷只做最小止血，并在 worker 报告里写明。
- `atlas-catalog.ts` 的视图模型（`resolveAtlasViewModel` 等）由项目抽屉复用：在它迁走之前，不要为 Atlas 页新增排序规则或展示字段。
