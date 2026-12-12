# DEPRECATION —— Agent 面板「编组形态」（多选列表）已标记废弃

> **状态：已标记废弃（代码未删、行为未改）** —— 2026-12-12：第 0 步标记废弃 → 本文档 + 两处源码废弃声明注释（`chore(deprecate)`）。
> **决策**：owner 实测结论「像没做完的废功能」经取证**成立**；按「先标记废弃，再动代码」的口径，本轮只标记，**不删代码、不改行为**。
> **任务**：Stratix 编组任务 `mission_37` R3（工作区任务号 `task_1797042850474_1`，角色：试墨 / minimax 通道）。
> **取证报告（逐控件证据表）**：[reports/weak-model/mission37-group-panel-r3.md](../../../reports/weak-model/mission37-group-panel-r3.md)
> **废弃对象**：`<strat-agent-panel>` 在**多选（≥2 个单位）**时进入的 `mode: 'group'` 形态 —— 即「框选多个 Agent 后 Agent 侧栏里那份多选列表」。
> **不在废弃范围**：core 的选择集（`WorldState.selection`）、core 的编组槽位（`WorldState.selectionGroups` + `unit.group.assign/recall`）、命令面板的 selection 组命令、键盘 Ctrl/⌘+1..9 槽位快捷键。

## 给谁看

1. **下一轮要真正删这个形态的人** —— 拆哪些调用点、界面入口在哪、哪些测试会红，全在下面「下线过程」表里。
2. **要决定「框选多选后 Agent 面板显示什么」的人（owner）** —— 第 1 步是口径裁决，不是实现：编组级能力已另有归属（命令面板 selection 组 + 编组槽位），Agent 面板要不要保留一个只读的多选摘要条，是产品决策。
3. **看 agent-panel.ts / agent-catalog.ts 的人** —— 源码里「编组形态」相关段落头部已加废弃声明注释，指向本文。

## 为什么废弃（取证表为证）

一句话：**它的每个动作控件 core 都真实消费（不是死命令），但「编组」这个功能本身在 core 侧没有对应实体 —— 面板没做任何编组级动作，也完全没接入 core 唯一的编组语义（编组槽位）。**

### 1. core 从未维护过「这个编组形态」

- `SelectionState`（`src/core/types.ts:566-574`）只有 `unitIds` / `previewUnitIds` / `revision` —— **没有 group 字段**。注释直白：「**编组 = 当前多选集合**（D5：v3 不做持久化编队）」。
- 面板的「编组」只是前端一句 `selection.unitIds.length >= 2` 的分支判定（`src/hud/panels/agent-catalog.ts:472,490`）。
- core 里真正的「编组」另有其人：①派生编组 `toGroup()`（`src/core/unit/group.ts:31`，文件头自述「极薄」）；②编组槽位表 `WorldState.selectionGroups`（`src/core/types.ts:1572`）+ `unit.group.assign` / `unit.group.recall`（`types.ts:1754,1762`）→ `src/core/runtime.ts:704-706` → `applyControlGroupCommand()`（`runtime.ts:319`），**这条是真闭环的编组功能**。
- ⇒ **本面板与 ①②都接不上**：`agent-panel.ts` / `agent-catalog.ts` 里 `unit.group.assign` / `unit.group.recall` / `selectionGroups` 出现次数为 **0**；全 `src/hud` 只有键盘快捷键在用（`src/hud/components/shortcuts/shortcut-manager.ts:192-197`）。

### 2. 它的动作全是单单位级的

| 控件 | HudCommand | core 消费点 | 闭环性 |
|---|---|---|---|
| 行主按钮「查看详情」 | `unit.select` (`mode:'set'`) | `runtime.ts:688` → `applySelection()`（`runtime.ts:268`）→ `src/core/unit/selection.ts:100` | 闭环，但只是「设为唯一选中」 |
| 行内「聚焦」 | `unit.focus` | `runtime.ts:759` → `src/world/bridge/bus-adapter.ts:635` → `src/world/scenes/BattlefieldScene.ts:1183`（镜头对过去） | 闭环，但落点在**相机** |
| 行内「取消选择」 | `unit.select` (`mode:'toggle'`) | 同第一行 | 闭环，单单位级 |

**没有任何「对整组做点什么」的动作**：整组派任务 / 整组移动 / 整组聚焦 / 存入槽位 / 召回 —— 全都没有。

### 3. 它是单选形态的减法版（用户觉得「废」的真因）

单选形态有：能力六维 / 成长数值 / 任务队列 / 审批卡 / 派任务入口（`src/hud/panels/agent-panel.ts:1221-1285`）。
编组形态只剩：名字 / 状态 / 离线位 / 在办任务标题（`agent-panel.ts:1367-1384`）。表单开着时切到编组还会被 `reconcileTaskForm()`（`agent-panel.ts:242-252`）自动收起。
⇒ **框选多个 Agent，看到的信息比选一个更少** —— 这正是 owner 直觉「像没做完」的来源（不是「点了没反应」）。

### 4. 编组级能力另有归属（重复且更弱的副本）

- 命令面板 selection 组：发起任务 / 聊天 / 配置 / 取消选择（`src/hud/panels/command-catalog.ts:75-80`），派单时以**整个选择集**为对象（`command-catalog.ts:240`）。
- 键盘编组槽位：Ctrl/⌘+1..9 存入、数字键召回（`shortcut-manager.ts:192-197`）。

### 5. 位置更正（不影响判定）

派单描述的「右侧面板」与代码不符：`<strat-agent-panel>` 挂在 `src/hud/screens/main-screen-layout.ts:88` 的 `.hud-rail-left-agent` 内，属 `.hud-rail-left`（CSS `position: absolute; left: var(--hud-gap)`，`src/hud/screens/main-screen-style.ts:335-347`）⇒ **物理左侧**。右栏是态势 / 会话 / 日志抽屉。

## 下线过程（逐条清单与状态）

### 界面入口在哪（要拆的人先看这段）

- 挂载点：`src/hud/screens/main-screen-panels.ts:82`（取 `[data-role="agent-panel"]`）→ `:92` `mountAgentPanel(agentDeps, agentHost)`。
- 容器：`src/hud/screens/main-screen-layout.ts:87-88`（`.hud-rail-left` > `.hud-rail-left-agent`）。
- **没有菜单项、没有按钮专门进这个形态** —— 唯一入口是隐式的：用户在战场上框选 ≥2 个单位 ⇒ `WorldState.selection.unitIds.length >= 2` ⇒ `resolveAgentPanel()` 返回 `mode:'group'` ⇒ `renderBody()` 的 `case 'group'`（`agent-panel.ts:1215`）⇒ `renderGroup()`（`agent-panel.ts:1359`）。
  ⇒ **删这个形态不需要动任何导航/菜单**（这是好消息：入口即状态，没有「入口入口」要清）。

### 清单

| 步骤 | 内容 | 状态 | 落点 |
|---|---|---|---|
| **第 0 步** | **标记废弃 + 本文档 + 源码废弃声明注释**（只加注释，不改逻辑） | ✅ **已完成**（2026-12-12，`chore(deprecate)`） | `docs/deprecations/agent-panel-group-mode.md`；`src/hud/panels/agent-panel.ts`、`src/hud/panels/agent-catalog.ts` 各编组形态段落头部注释 |
| 第 1 步 | **口径裁决（owner）**：框选多选后 Agent 面板显示什么 —— ① 留在 single 形态不动；② 保留一条只读多选摘要（只显示「已选中 N 个」，不列行）；③ 别的 | ⬜ 未开始（**阻塞项**，需 owner 拍板） | — |
| 第 2 步 | 拆 `agent-catalog.ts` 的编组派生：`AgentPanelMode` 的 `'group'` 取值（:55）、`AgentPanelAction` 的 `'inspect'`（:58，**唯一渲染点** `agent-panel.ts:1372`）、`MAX_VISIBLE_GROUP_ROWS`（:64）、`UnitRowModel`（:255-263）、`AgentPanelModel.rows` / `.overflow`（:270,272）、`resolveAgentPanel()` 的编组分支（:487-495）、`buildAgentCommand()` 的 `'inspect'` case（:528-529） | ⬜ 未开始（等第 1 步） | `src/hud/panels/agent-catalog.ts` |
| 第 3 步 | 拆 `agent-panel.ts` 的编组渲染：`visibleUnitIds` 的 group 分支（:202）、`renderBody()` 的 `case 'group'`（:1215-1217）、`renderGroup()`（:1359-1365）、`renderRow()`（:1367-1384）、配套样式（:331 `.detail, .group`、:343 `.row[data-online="false"]`、:357-387 `.row` / `.row-main` / `.row-meta`） | ⬜ 未开始（等第 1 步） | `src/hud/panels/agent-panel.ts` |
| 第 4 步 | 删/改测试（本轮**未动任何测试**）：`src/hud/__tests__/agent-catalog.test.ts`（三形态/编组上限/`buildAgentCommand('inspect')` 等用例）与 `src/hud/__tests__/agent-panel.test.ts`（编组列表渲染、行「查看详情」/「聚焦」/「取消选择」派发、编组降为单选等用例） | ⬜ 未开始（等第 2-3 步） | 两个 `__tests__` 文件 |
| 第 5 步 | 若第 1 步选 ②：新增只读多选摘要条（**新增功能，另开任务**，不在本废弃单内） | ⬜ 未开始 | 待定 |

### 拆的时候要注意的坑

1. **`'inspect'` 动作只有编组行在用**（唯一渲染点 `agent-panel.ts:1372`）—— 单选形态没有「查看详情」按钮（详情已经是详情了）。删编组形态 ⇒ `'inspect'` 这个 action 与 `buildAgentCommand()` 的对应 case 可一并删。
2. **`AgentPanelMode` 是公共类型**：`'group'` 取值还被 `src/hud/panels/agent-catalog.ts:55` 之外的测试与 `src/hud/screens/character-catalog.ts:53`（`CharacterScreenMode`，注释里点名「与 agent-panel 的 AgentPanelMode 同名同义」）引用 —— **后者不在本废弃范围**（角色屏的编组关联行是另一回事），删的时候别误伤。
3. **`visibleUnitIds` 的 group 分支**（`agent-panel.ts:202`）对外暴露「当前渲染出的行 id 集合」—— 删形态时这个 getter 的契约（单选 1 个 / 空 0 个）要保持，测试在用。
4. **不碰 core**：选择集、编组槽位、`unit.select` / `unit.focus` 三条命令**全部保留** —— 它们在单选形态与命令面板里还在用，删的是**面板的编组形态**，不是命令。

## 术语

- **选择集** = `WorldState.selection.unitIds`（扁平 id 列表，core 真相）。
- **编组**在 core 有两个实义：①派生编组（`toGroup()`）、②编组槽位（`selectionGroups`）。本文档说的「编组形态」专指面板的 `mode:'group'` 分支，与 ①②不是一回事。
- 注：派单引用的 `docs/UBIQUITOUS-LANGUAGE.md` **在本仓库不存在**；本文档术语口径取自 `src/core/types.ts` / `src/core/unit/group.ts` / `src/core/unit/selection.ts` 的文件头注释。
- 仓库既有废弃文档写法是 `docs/DEPRECATION-<topic>.md`（见 `docs/DEPRECATION-atlas.md`、`docs/DEPRECATION-demo-session.md`）；本单合同指定写在 `docs/deprecations/agent-panel-group-mode.md`，**目录口径与既有两条不一致**，建议 owner 择一统一（下一轮整理时一并处理，本轮按合同路径落盘）。

## 验证记录

- 本轮改动：**只加注释**（两份源码）+ 两份新文档；**未删代码、未改行为、未动任何测试**。
- 门禁（2026-12-12 提交前实跑）：
  - `npm run typecheck` → ✅ exit 0
  - `npm run typecheck:app` → ✅ exit 0
  - `test -f reports/weak-model/mission37-group-panel-r3.md` → ✅
  - `git diff` 非注释改动行数 = **0**（逐行脚本判定 ⇒ 逻辑零改动）
- 详细证据见取证报告「交付验证记录」段。
