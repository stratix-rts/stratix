# Stratix 主屏渐进式披露改造方案

基线：`feat/main-screen-pd` @ `c2ae86bd`。目标不是删除功能，而是让低频信息默认退出常驻版面；所有能力保留明确入口。现代风与像素风继续只消费既有 `--srf-*` token，不改设计系统公共组件。

## 改前 / 改后对照

| 项目 | 改前默认状态 | 改后默认状态 | 保留入口 | 异常时如何出现 |
| --- | --- | --- | --- | --- |
| 皮肤切换 | 控制岛 strip 命令条常驻「切换到现代风 / 切换到像素风」两枚按钮 | 两枚按钮不再出现在控制岛；命令目录本身和 `/theme` 命令保留 | 顶栏 `⋯ → 像素风 · 当前皮肤`；`⌘K` 搜索皮肤；命令输入 `/theme [default|pixel]` | 不适用 |
| 信息层级 | 左下角 L1 / L2 / L3 开关带固定悬浮，并为它预留布局带高 | 开关带不显示、不占屏幕；三档控制收进顶栏 `⋯` 的「信息层级」菜单组 | `⋯ → 信息层级 → L1 常驻 / L2 事件 / L3 沉浸`，仍只发 `hud.layer.set` | 演出占用 L3 的既有 core 状态机不变 |
| 日志 | 右下日志抽屉默认展开，日志行固定占版面 | 复用 `StratLogDrawerElement.collapsed` / `toggleCollapsed()`，默认折叠，仅留标题栏与「展开」 | 右下日志标题栏「展开」；`⌘K → 打开日志抽屉` | 不主动弹出，避免低频日志打扰 |
| 系统状态 | 态势总览里的「服务连接 / 状态更新 / 运行时长」始终显示 | 正常时整个系统状态区不渲染占位；手动展开态势总览也不显示正常读数 | 服务异常时随态势总览自动展开；用户展开态势总览后，如有异常也可读 | `gateway=degraded/offline` 时显示，使用既有 warn/error tone；恢复在线后，仅自动收起由异常自动打开的总览，不抢用户手动打开的面板 |
| 态势总览 | 右侧四张指标卡、系统状态、最近事件整面板常驻 | 默认只留右侧「态势」小按钮；面板本体隐藏但继续订阅，入口徽标显示「活跃任务 + 存活通知」合计数 | 右侧「态势」按钮开合；`⌘K → 打开态势屏` 会真正展开 | 网关降级 / 离线时自动展开，按钮进入 danger 态；恢复在线后按上述自动展开归属规则收起 |

## 默认保留的主屏内容

- 战场画布及现存的顶栏当前任务、Agent / 任务确认区。
- 底部命令输入控制岛（不再含两枚皮肤按钮）。
- 少量折叠入口：右侧态势按钮、已折叠的会话标题栏、已折叠的日志标题栏，以及顶栏 `⋯`。

## 实现取舍

1. **皮肤按钮按 strip 形态过滤，而不是删命令目录**：`command-catalog` 仍是功能真相源；默认形态、命令面板测试、`⌘K` 与 CLI 都不受影响。只有主屏控制岛的 `variant="strip"` 过滤 `theme.default/theme.pixel`。
2. **信息层级不新增 core 命令或应用动作**：主屏菜单直接复用既有 `hud.layer.set`。旧 `layer-switch` 组件保留其控制器、测试与直接挂载 API，但挂载根默认 `hidden`，避免生产 / dev 页再出现第二套常驻开关。它是兼容入口，不是另一份状态。
3. **日志用挂载参数首帧折叠，而不是首帧后补 toggle**：`mountLogDrawer(..., { collapsed: true })` 在入 DOM 前复用既有 `toggleCollapsed()`，避免视觉跳动；`connectedCallback` 同步 `collapsed` attribute，折叠期间仍保留原有流缓冲。独立挂载日志组件的既有默认行为不变。
4. **态势只切宿主 hidden，不反复 mount/unmount**：保留现有订阅、指标计算和 gateway 真相源；`focus-status-screen` 从「滚动到常驻面板」改成「展开并滚动」，避免命令名义打开却仍隐藏。
5. **系统状态的异常口径采用现有 `ConnectionStatus.tone`**：`warn/error`（即 degraded/offline）才显示；未探测、在线及正常心跳都不打扰，不编造新的健康状态。
6. **不改公共视觉规格**：`TOPBAR_METRICS.overflowItemCount=8` 保持不变，信息层级作为 `⋯` 中「演示模式」后的复合控制组，不新增一级 `data-menu-item` 位。样式只改主屏、日志、态势及信息层级开关自己的样式。

## 验收计划

- 新增 / 更新结构测试，逐项证明：strip 无皮肤按钮且菜单可切皮肤；旧层级带 hidden、菜单三档可派发；日志默认 collapsed 且可展开、折叠期间不丢条目；态势默认 hidden、徽标计数、按钮与 app action 可展开；degraded/offline 自动展开系统状态，online 恢复。
- `mise exec -- npm run typecheck`
- `mise exec -- npm run typecheck:tests`
- 主屏相关 Jest：main-screen、control-island、log-drawer、status-screen、layer-switch、command-panel、command-line、click-health（受 strip 行为变化影响的用例同步改走保留入口）。
- 基线已复跑：main-screen 的 2 条 CSS `getComputedStyle` 断言和 control-island 的 1 条同类断言失败，合计 `3 failed, 53 passed, 56 total`；这些属于 jsdom 未解析主屏样式表的既有失败，最终复跑核对不新增其他失败。
