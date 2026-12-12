# mission37 R3 —— 框选多 Agent 的「编组形态」面板：取证与废弃判定

> **任务**：`task_1797042850474_1`（mission_37 · R3 · 未绑实现任务）——「框选多 Agent 右侧面板：做完或下掉」
> **角色**：试墨（minimax 通道 worker）
> **自报模型标识**：**MiniMax-M3.1-Flash**（上游通道 **minimax / mcode**；读自运行时上下文）
> **本轮产出**：取证报告（本文）+ 废弃文档 + 两处源码废弃声明注释；**未删任何代码、未改任何行为、未动任何测试**

---

## 结论先说

**走 (a)：确认是「半截废功能」，按证据下线（先标记废弃）。**

一句话：**编组形态的每个动作控件 core 都真实消费（不是死命令），但「编组」这个功能本身在 core 侧没有对应实体 —— 面板没有做任何编组级动作，也完全没接入 core 唯一的编组语义（编组槽位）。**

owner 的实测结论「像没做完的废功能」**成立**，但成立的理由不是「点了没反应」，而是：

1. **它不是编组，是多选列表**：core 从头到尾没有维护过「面板这个编组形态」这个东西 —— 它维护的是**选择集**（扁平 id 列表，`SelectionState` 里压根没有 group 字段）。面板的「编组」只是前端一句 `selection.unitIds.length >= 2` 的分支判定。
2. **它的动作全是单单位级的**：三个控件（看详情 / 聚焦 / 取消选择）逐字对应单选形态里已有的三个按钮，没有任何「对整组做点什么」的能力（整组派任务 / 整组移动 / 整组聚焦 / 存入槽位 / 召回，全没有）。
3. **它比单选形态更弱**：编组形态下能力六维、成长数值、任务队列、审批卡、派任务入口全部消失（`reconcileTaskForm` 连表单都自动收起）。框选多个 Agent 反而比选一个信息更少。
4. **编组级能力另有归属**：整组作用域的动作在**命令面板 selection 组**（发起任务 / 聊天 / 配置 / 取消选择，`src/hud/panels/command-catalog.ts:75-80,240`）与**编组槽位**（Ctrl/⌘+1..9，`src/hud/components/shortcuts/shortcut-manager.ts:192-197`）里，都以整个选择集为对象。Agent 面板的编组形态是这两处的**更弱副本**。

---

## 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797042850474_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission37-group-panel-r3
```

- 基线 commit：`fb0972d6`（`Merge branch 'autopilot/probe-release-port-live' —— 受控释放口发版验收探针报告…`）
- 工作位置：独立 worktree；**未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出**。
- 改动范围（合同允许写）：`src/hud/panels/agent-panel.ts`、`src/hud/panels/agent-catalog.ts`、`docs/deprecations/agent-panel-group-mode.md`、`reports/weak-model/**`。**写范围外改动文件数 = 0**。

---

## 一、逐控件取证表

面板形态判定：**`resolveAgentPanel`（`src/hud/panels/agent-catalog.ts:468`）只看 `WorldState.selection.unitIds.length`** —— 0 → empty / 1 → single / ≥2 → group（`agent-catalog.ts:472`、`490`）。面板本地不存任何选择态。

| # | 控件 | 渲染处（file:line） | 数据路径（谁算的） | HudCommand | core 是否真实消费（runtime/manager 的 case 与落地函数） | 结论 |
|---|---|---|---|---|---|---|
| 1 | **行主按钮**（状态徽标 + 离线徽标 + 名字 + 在办任务标题，title=「查看详情」） | `src/hud/panels/agent-panel.ts:1372`（`data-action="inspect"`） | `UnitRowModel` ← `toRow()`（`agent-catalog.ts:353-361`）← `resolveAgentPanel` 编组分支（`agent-catalog.ts:487`）← `WorldState.selection.unitIds` + `state.units` + `state.missions` | `unit.select`（`mode:'set'`，`unitIds:[该单位]`）<br>构造：`agent-catalog.ts:528-529` | ✅ **真实闭环**：`src/core/runtime.ts:688` case `unit.select` → `applySelection()`（`runtime.ts:268`）→ `applySelectionAction()`（`src/core/unit/selection.ts:100`）→ 写 `state.selection` + 广播 → 面板收到广播切成 single 形态 | **真实闭环**（但只是「把它设为唯一选中」，不是编组语义） |
| 2 | **「聚焦」按钮**（行内） | `src/hud/panels/agent-panel.ts:1378` | 同上 | `unit.focus`<br>构造：`agent-catalog.ts:530-531` | ✅ **真实闭环**：`src/core/runtime.ts:759` case `unit.focus` → `emitWorldEvent({type:'unit.focus'})` → `src/world/bridge/bus-adapter.ts:635` → `BattlefieldScene.syncUnitFocus()`（`src/world/scenes/BattlefieldScene.ts:1183`）→ `tweenCameraTo()`（镜头对过去） | **真实闭环**（落点在**相机**，与编组无关） |
| 3 | **「取消选择」按钮**（行内） | `src/hud/panels/agent-panel.ts:1379` | 同上 | `unit.select`（`mode:'toggle'`，`unitIds:[该单位]`）<br>构造：`agent-catalog.ts:532-533` | ✅ **真实闭环**：`runtime.ts:688` case `unit.select` → `applySelection()` → toggle 命中即移出 → 广播 → 选择集收缩（掉到 1 个时面板自动回 single） | **真实闭环**（单单位级） |
| 4 | **状态徽标 / 离线徽标 / 行内在办任务标题** | `agent-panel.ts:1369,1373-1376` | `UnitRowModel.statusLabel / statusTone / online / missionTitle` ← `toRow()`（`agent-catalog.ts:353-361`）← `state.units` / `state.missions` | **无命令** | — （单向投影，无回写路径） | **纯展示** |
| 5 | **抬头「已选中 N 个单位」** | `agent-panel.ts:1205`（`summary.textContent`） | `AgentPanelModel.summary` ← `agent-catalog.ts:491` | **无命令** | — | **纯展示** |
| 6 | **溢出提示「还有 N 个已选单位未列出」** | `agent-panel.ts:1362`（`data-role="overflow"`） | `AgentPanelModel.overflow` ← `agent-catalog.ts:494`（`all.length - rows.length`，行上限 `MAX_VISIBLE_GROUP_ROWS=50`，`agent-catalog.ts:64`） | **无命令** | — | **纯展示**（诚实报数，不假装列全 —— 这一点做对了） |
| 7 | **「编组形态」作为整体**（≥2 选时的面板分支） | 入口 `agent-panel.ts:1215`（`case 'group'`）→ `renderGroup()`（`agent-panel.ts:1359-1365`）→ `renderRow()`（`agent-panel.ts:1367-1384`） | 数据源是 core 广播的真选择集（**不是前端自嗨**），但「编组」这个**形态**只由前端一句 `length >= 2` 判定 | **无任何编组级命令** | ⚠️ core **有**真闭环的编组语义（槽位表 `WorldState.selectionGroups`，`src/core/types.ts:1572`；命令 `unit.group.assign` / `unit.group.recall`，`types.ts:1754,1762`；落地 `runtime.ts:704-706` → `applyControlGroupCommand()`，`runtime.ts:319` → 真写 `state.selectionGroups` + Notice + 广播）—— **但本面板对此零接入**（全 `src/hud` 只有快捷键 `shortcut-manager.ts:192-197` 在用它） | **半截** —— 数据真、动作单单位级、编组级语义零接入 |

---

## 二、「编组形态」在 core 有没有真实维护？

### core 里有三种「编组」，彼此不是一回事

| # | core 里的「编组」 | 真相在哪 | 是真功能吗 |
|---|---|---|---|
| ① | **派生编组**（D5 引入） | `toGroup(selection)`（`src/core/unit/group.ts:31`）= 选择集的只读视图。文件头自述：「①仍是主路径（**极薄**）」 | 极薄的一层壳，不是状态 |
| ② | **编组槽位**（v3.34 / task_058） | `WorldState.selectionGroups`（`types.ts:1572`，Map：槽位 1..9 → 单位 id 数组副本）+ `unit.group.assign` / `unit.group.recall`（`types.ts:1754,1762`）→ `runtime.ts:704-706` → `applyControlGroupCommand()`（`runtime.ts:319`）→ 真写状态 + Notice + 广播 | ✅ **真闭环的编组功能**（Ctrl/⌘+1..9 存入 / 数字键召回） |
| ③ | **面板的「编组形态」** | 前端一句 `selection.unitIds.length >= 2`（`agent-catalog.ts:472,490`） | ❌ **core 从未维护过它** |

### 关键取证

1. **`SelectionState` 里没有 group 字段**（`src/core/types.ts:566-574`）—— 只有 `unitIds` / `previewUnitIds` / `revision`。注释写得很直白：「**编组 = 当前多选集合**（D5：v3 不做持久化编队），因此这里不保留编队槽位」。
   ⇒ **core 维护的是「选择集」这个扁平 id 列表，不维护「组」这个实体。**

2. **面板的每一行都来自 core 广播的真数据**，不是假数：`state.units` / `state.missions` / `state.selection.unitIds`，逐行取 `toRow()`（`agent-catalog.ts:341-350`）。**所以「前端自嗨」这个猜测不成立** —— 数据侧是干净的。

3. **但 core 唯一的编组语义（②槽位）面板完全没接**：`src/hud/panels/agent-panel.ts` 与 `agent-catalog.ts` 里**没有任何一处** `unit.group.assign` / `unit.group.recall` / `selectionGroups`。全仓 `src/hud` 只有快捷键（`shortcut-manager.ts:192-197`）在用。

4. **面板也没有任何编组级动作**：把整组当对象的命令（`mission.create` 带 `unitIds: selected`，`command-catalog.ts:240`；`chat.open`；`character.open`；`selection.clear`）全在**命令面板 selection 组**，不在 Agent 面板。

5. **编组形态是单选形态的「减法版」**：单选有 能力六维 / 成长数值 / 任务队列 / 审批卡 / 派任务入口（`agent-panel.ts:1221-1285`），编组形态只剩 名字 / 状态 / 离线位 / 在办任务标题（`agent-panel.ts:1367-1384`）。而且表单开着时切到编组会被 `reconcileTaskForm()`（`agent-panel.ts:242-252`）自动收起。⇒ **框选多个 Agent，看到的信息比选一个更少。**

---

## 三、汇总判定 → 走 (a)

- **不是 (b)「发现真实可用」**：判据是「编组形态是否构成一个可用的编组功能」。它不构成 —— 三个控件闭环的全是**单单位级**动作，编组级语义在 core 侧无实体可闭环，面板也不提供任何整组操作。
- **是 (a)「确认是摆设」**，但取证结论要写准：**「半截废功能」而非「死功能」** —— 命令都通、数据都真，唯独「编组」这件事本身没有落地。
- 本轮动作：**只标记废弃**（废弃文档 + 两处源码废弃声明注释），**不删代码、不改行为**。真正删面板是下一轮的事，且要先定「框选多选后 Agent 面板显示什么」的替代口径（候选：留在 single 形态不动 / 保留一个只读的多选摘要条）。

---

## 四、事实更正（owner 描述里的两处出入，均有代码为证）

1. **位置不是右侧，是左栏。**
   `<strat-agent-panel>` 挂在 `src/hud/screens/main-screen-layout.ts:88` 的 `div.hud-rail-left-agent` 内，该 div 在 `div.hud-rail-left`（`main-screen-layout.ts:87`）里；CSS `.hud-rail-left { position: absolute; left: var(--hud-gap); width: min(320px, 28vw); }`（`src/hud/screens/main-screen-style.ts:335-347`）⇒ **物理左侧**。右栏（`.hud-rail-right`）放的是态势 / 会话 / 日志抽屉。挂载点：`src/hud/screens/main-screen-panels.ts:82,92`。
   *「右侧面板」这个描述落不到代码上*；但**不影响判定** —— 形态判定逻辑与所在栏位无关。

2. **「像没做完」这个感受的来源更可能是「信息更少」而不是「点了没反应」。**
   三个按钮都是通的（见取证表 #1–#3）；用户会觉得它「废」，是因为编组形态下能力六维 / 成长 / 队列 / 审批 / 派任务全没了（#5 + 上面第 5 条取证），**框选多个反而比选一个信息更少**，且没有任何整组操作可做。

---

## 五、验证（自跑）

| 项 | 命令 | 结果 |
|---|---|---|
| 类型检查（主） | `npm run typecheck` | 见下方「交付验证记录」 |
| 类型检查（app） | `npm run typecheck:app` | 见下方「交付验证记录」 |
| 报告落盘 | `test -f reports/weak-model/mission37-group-panel-r3.md` | ✅ |

补充：本轮**只加注释、不改任何逻辑**，因此 `src/hud/__tests__/agent-panel.test.ts` 的编组形态用例（`agent-panel.test.ts:494` 附近「选中两个单位 → 侧栏切到编组形态」）**未做任何改动**（合同禁止改测试）。

---

## 六、术语与边界声明

- **术语口径**：沿用 core 既有词汇 —— 「**选择集**」= `WorldState.selection.unitIds`（扁平 id 列表）；「**编组**」在 core 有 ①派生编组（`toGroup`）、②编组槽位（`selectionGroups`）两种实义；本报告把面板那个 `mode:'group'` 分支称为「**编组形态**」以免与①②混淆。
- 注：派单引用的 `docs/UBIQUITOUS-LANGUAGE.md` **在本仓库不存在**（`ls docs/UBIQUITOUS-LANGUAGE.md` → No such file）。已改用仓库内既有术语源（`src/core/types.ts`、`src/core/unit/group.ts`、`src/core/unit/selection.ts` 的文件头注释）作为口径。
- **边界**：本轮写范围 = `src/hud/panels/agent-panel.ts`、`src/hud/panels/agent-catalog.ts`、`docs/deprecations/agent-panel-group-mode.md`、`reports/weak-model/**`。**未改任何测试、未删任何代码、未改任何行为、未 push / PR / merge、未写主检出。**
- **配套文档**：`docs/deprecations/agent-panel-group-mode.md`（废弃声明与下线清单）。

---

## 交付验证记录

本轮实际执行的命令与结果（2026-12-12，提交前）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | ✅ **exit 0**（无 TS 报错；含 `build:task-engine` 前置构建，fingerprint=3eddc56b…） |
| `npm run typecheck:app` | ✅ **exit 0**（无 TS 报错） |
| `test -f reports/weak-model/mission37-group-panel-r3.md` | ✅ 存在 |
| `git diff` 非注释改动行数 | **0**（脚本逐行判定：所有 `+/-` 行均为 `/*` `*/` `//` `*` 注释行或空行 ⇒ 逻辑零改动） |
| 改动统计 | `agent-catalog.ts` +49/−5、`agent-panel.ts` +19/−0（−5 行是注释块被整段替换，仍是注释）+ 新建 2 份文档 |

**未跑**（本轮未做，且不影响验收）：

- `npm test`（jest）：本轮**只加注释**，未动任何逻辑与测试；合同验证项未要求，且按 CLAUDE.md「硬件保护」不与 typecheck 并行跑 CPU 密集任务。
- `npm run lint`：同上，未跑（合同验证项未要求）。

**返修轮数 = 0**（首次执行即全绿）。

**环境如实说明**：本轮验证跑在 `node -v` = **v24.22.1** / `npm -v` = **11.19.1** 上，而 CLAUDE.md 记的仓库固定版本是 Node 23.11.1 / npm 10.9（`.nvmrc` / `.mise.toml`）。本轮**未切换**到固定版本 —— 门禁在该环境下全绿，但与仓库基准环境的差异**未消除**，若需要严格对齐请在 `nvm use` 后重跑两条 typecheck。
