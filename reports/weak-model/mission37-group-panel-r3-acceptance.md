# mission37 R3 关单 —— 发版验收探针：编组形态废弃标记落地验证

> **任务**：`task_1797043487757_1`（mission_37 线 · R3 关单）——「发版验收探针：编组形态废弃标记落地验证」
> **角色**：试墨（minimax 通道 worker · MiniMax 官方 CLI / mcode）
> **自报模型标识**：**MiniMax-M3.1-Flash**（上游通道 **minimax / mcode**；读自运行时上下文）
> **本轮产出**：验收报告（本文）—— **全程只读**，未改任何源码与文档，未 push / 开 PR / merge

---

## 结论先说

**判定：通过。** 废弃声明「三件套」在 master（`origin/master` = `81452cfe`）上齐全且自洽：

| 三件套 | 落点 | 判定 |
|---|---|---|
| ① 废弃声明文档（三段齐全） | `docs/deprecations/agent-panel-group-mode.md` | ✅ 在位 |
| ② 源码废弃声明注释 | `src/hud/panels/agent-panel.ts`（4 处）+ `src/hud/panels/agent-catalog.ts`（8 处） | ✅ 在位 |
| ③ 声明式提交（`chore(deprecate)`，行为零改动） | `b1a6d0a0`（已合入 master） | ✅ 在位，其后无行为改动 |

**废弃范围不含 empty / single 形态** —— 该边界已在源码注释、废弃文档与实际分支代码三处一致标注并复核通过。

---

## 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797043487757_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/probe-mission37-accept
```

- 实际工作目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797043487757_1/worktree`
- 当前分支：`autopilot/probe-mission37-accept`
- `git status --short` 开工时为空（工作区干净），本轮唯一新增文件为本报告（见文末「交付边界」）。
- 工作位置：独立 worktree；**未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出**。

---

## 步骤 1 · 基线核对（无漂移）

```
$ git fetch origin master 2>/dev/null; git rev-parse --short origin/master
81452cfe
$ git rev-parse origin/master
81452cfefcaf15b71442f3cc9a76da16dbf8ae01
$ git merge-base --is-ancestor 81452cfe origin/master && echo YES
YES
```

**判定**：`origin/master` = `81452cfe`，与 R3 合入点**完全一致**（非仅后代），**基线未漂移**，可以继续判定。

master 顶部三条提交：

```
81452cfe Merge branch 'autopilot/mission37-group-panel-r3' —— 框选多 Agent「编组形态」面板取证判定半截（core 编组语义 selectionGroups 零接入，面板仅前端 length>=2 分支）：废弃文档 + 源码声明注释，行为零改动（试墨/minimax，task_1797042850474_1 · R3，mission_37 线）
b1a6d0a0 chore(deprecate): 标记 Agent 面板「编组形态」废弃 —— 逐控件取证判定「半截」+ 废弃文档 + 源码声明注释（mission_37 R3 · task_1797042850474_1 · 试墨/minimax）
fb0972d6 Merge branch 'autopilot/probe-release-port-live' —— 受控释放口发版验收探针报告：真机三场景全过（running+0 放行 / 未结清拒 / 结清放行）（mission_1797009350807_24 关单）
```

另外核对文件在 master 上的存在性（不依赖工作区检出内容）：

```
$ git cat-file -e origin/master:docs/deprecations/agent-panel-group-mode.md && echo MASTER_FILE_EXISTS
MASTER_FILE_EXISTS
$ git ls-tree --name-only origin/master docs/deprecations/
docs/deprecations/agent-panel-group-mode.md
$ git rev-parse --short HEAD
81452cfe          # HEAD 与 origin/master 同点，工作区内容即 master 内容
```

---

## 步骤 2 · 废弃声明文档：三段是否齐全

```
$ test -f docs/deprecations/agent-panel-group-mode.md   # → 文件存在
```

三段结构逐段核对（行号为文档内实际行号）：

| 要求段落 | 实际位置 | 判定 |
|---|---|---|
| 「为什么废弃」 | `## 为什么废弃（取证表为证）` @ L16，含 5 条子证据（core 无 group 字段 / 动作全是单单位级 / 是单选形态减法版 / 编组级能力另有归属 / 位置更正） | ✅ |
| 「下线过程逐条清单（带状态）」 | `## 下线过程（逐条清单与状态）` @ L52 → 清单表格 @ L63–70，**含「状态」列** | ✅ |
| 「给谁看」 | `## 给谁看` @ L10，列 3 类读者（下一轮要删的人 / 决定口径的 owner / 看源码的人） | ✅ |

### 清单行进报告（摘录 L63–70 的「步骤 / 状态」两列）

| 步骤 | 状态 |
|---|---|
| **第 0 步** 标记废弃 + 本文档 + 源码废弃声明注释（只加注释，不改逻辑） | ✅ **已完成**（2026-12-12，`chore(deprecate)`） |
| 第 1 步 口径裁决（owner）：框选多选后 Agent 面板显示什么（① 不动 / ② 只读多选摘要 / ③ 别的） | ⬜ 未开始（**阻塞项**，需 owner 拍板） |
| 第 2 步 拆 `agent-catalog.ts` 编组派生（`AgentPanelMode.'group'` / `AgentPanelAction.'inspect'` / `MAX_VISIBLE_GROUP_ROWS` / `UnitRowModel` / `rows`+overflow / `resolveAgentPanel()` 分支 / `buildAgentCommand()` 的 inspect case） | ⬜ 未开始（等第 1 步） |
| 第 3 步 拆 `agent-panel.ts` 编组渲染（`visibleUnitIds` group 分支 / `renderBody()` case 'group' / `renderGroup()` / `renderRow()` / 配套样式） | ⬜ 未开始（等第 1 步） |
| 第 4 步 删/改测试（本轮**未动任何测试**）：`agent-catalog.test.ts` + `agent-panel.test.ts` | ⬜ 未开始（等第 2–3 步） |
| 第 5 步 若第 1 步选 ②：新增只读多选摘要条（**新增功能，另开任务**） | ⬜ 未开始（待定） |

文档另含「拆的时候要注意的坑」4 条（L72–77），其中第 4 条明确 **不碰 core**（选择集 / 编组槽位 / `unit.select` / `unit.focus` 三条命令全部保留）。

**判定**：文档存在 ✅ · 三段齐全 ✅ · 清单带状态列 ✅。

---

## 步骤 3 · 源码废弃声明注释行号

```
$ grep -n "@deprecated" src/hud/panels/agent-panel.ts src/hud/panels/agent-catalog.ts
```

**`src/hud/panels/agent-panel.ts`（4 处）**

| 行号 | 位置 | 声明内容 |
|---|---|---|
| **202** | `visibleUnitIds` getter 内（group 分支前） | 编组形态已标记废弃 —— 本轮只加注释，不改逻辑 |
| **1217** | `renderBody()` 的 `case 'group'` 注释块 | 编组形态（多选列表）已标记废弃 → 指向废弃文档 |
| **1367** | `renderGroup()` 方法头注释 | 【编组形态已标记废弃】+ 半截判定的取证要点 |
| **1383** | `renderRow()` 方法头注释 | 随编组形态废弃（`'inspect'` 为本形态专有动作） |

**`src/hud/panels/agent-catalog.ts`（8 处）**

| 行号 | 位置 | 声明内容 |
|---|---|---|
| **57** | `AgentPanelMode` 类型注释 | `'group'`（编组形态）已标记废弃；**「'empty' / 'single' 两个形态不在废弃范围」** |
| **69** | `AgentPanelAction` 类型注释 | `'inspect'` 只被编组形态使用，随之废弃；**「'focus' / 'remove' 在 single 形态同样在用，不在废弃范围」** |
| **79** | `MAX_VISIBLE_GROUP_ROWS` 常量注释 | 随编组形态废弃 |
| **274** | `UnitRowModel` 接口注释 | 随编组形态废弃（纯投影，无命令） |
| **295** | `AgentPanelModel.rows` 字段注释 | 随编组形态废弃 |
| **300** | `AgentPanelModel.overflow` 字段注释 | 随编组形态废弃 |
| **519** | `resolveAgentPanel()` 编组分支注释块 | 【编组形态已标记废弃】+ 取证要点 |
| **566** | `buildAgentCommand()` 的 `case 'inspect'` | `'inspect'` 只被编组形态使用，随之废弃 |

**判定**：编组形态相关声明注释在位，12 处全部指向 `docs/deprecations/agent-panel-group-mode.md`。✅

### 边界复核（对应派单要求的「废弃范围不含 empty / single 形态」）

三处一致，且代码层复核通过：

1. **源码注释层**：`agent-catalog.ts:62` 明写「`'empty'` / `'single'` 两个形态**不在废弃范围**」；`agent-catalog.ts:71` 明写「`'focus'` / `'remove'` 在 single 形态同样在用，**不在废弃范围**」。
2. **废弃文档层**：L8 列出「不在废弃范围」—— core 选择集、core 编组槽位（`selectionGroups` + `unit.group.assign/recall`）、命令面板 selection 组命令、Ctrl/⌘+1..9 槽位快捷键。
3. **代码实测层**：`renderBody()` 的 `case 'empty':`（L1209–1212）与 `case 'single':`（L1213–1215）**均无 `@deprecated` 标记**，仍走 `EMPTY_STATE_TAG` 空态组件与 `renderDetail()`；single 形态的「聚焦 / 取消选择」按钮仍在 `agent-panel.ts:1282,1285` 正常渲染。`resolveAgentPanel()` 的 `selectedIds.length === 1` → `mode:'single'` 分支（L509–513）未被废弃注释覆盖，被覆盖的只有其后的编组分支（L519 起）。

> **确认：废弃范围不含 empty / single 形态。**

---

## 步骤 4 · 最后触达提交与「其后无行为改动」

```
$ git log --oneline -3 origin/master -- src/hud/panels/
b1a6d0a0 chore(deprecate): 标记 Agent 面板「编组形态」废弃 —— 逐控件取证判定「半截」+ 废弃文档 + 源码声明注释（mission_37 R3 · task_1797042850474_1 · 试墨/minimax）
342378d5 chore(stratix): WIP task_1797009318241_10
a9a59285 feat(sac): B04 needs-you 新类别 task_question —— 阻塞提问挂起的在办 pull 任务进「需要你」
```

- 最后触达 `src/hud/panels/` 的提交 = **`b1a6d0a0` `chore(deprecate)`** ✅（再往前两条是更早的无关提交）
- 其后无行为改动：

```
$ git log --oneline 81452cfe..origin/master -- src/hud/panels/     # → 空
$ git log --oneline b1a6d0a0..origin/master -- src/hud/panels/     # → 空
```

- **该提交本身的行为零改动**（非注释改动行 = 0）：

```
$ git show --stat --oneline b1a6d0a0
 docs/deprecations/agent-panel-group-mode.md    |  94 +++++++++++++++++
 reports/weak-model/mission37-group-panel-r3.md | 140 +++++++++++++++++++++++++
 src/hud/panels/agent-catalog.ts                |  49 ++++++++-
 src/hud/panels/agent-panel.ts                  |  19 ++++
 4 files changed, 297 insertions(+), 5 deletions(-)

$ git show b1a6d0a0 -- src/hud/panels/ | grep -E '^[+-]' | grep -vE '^(\+\+\+|---)'     | grep -vE '^[+-][[:space:]]*(//|\*|/\*)' | grep -vE '^[+-][[:space:]]*$'
# → 输出为空 ⇒ 非注释改动行数 = 0
```

**判定**：最后触达是 `chore(deprecate)` ✅ · 提交后无任何后续提交触达该目录 ✅ · 该提交本身在 `src/hud/panels/` 的非注释改动行为 0 ✅。

---

## 判定汇总

| 步骤 | 验收项 | 判定 |
|---|---|---|
| 1 | 基线 = `81452cfe`（无漂移） | ✅ 通过 |
| 2 | 废弃文档存在 + 三段齐全（为什么废弃 / 下线过程逐条清单带状态 / 给谁看） | ✅ 通过 |
| 3 | 两份源码 `@deprecated` 声明注释在位（4 + 8 = 12 处，行号已摘录） | ✅ 通过 |
| 4 | 最后触达为 `chore(deprecate)`，其后无行为改动，提交本身逻辑零改动 | ✅ 通过 |
| — | 三件套齐全 ⇒ **整体判定：通过** | ✅ **通过** |

**废弃范围不含 empty / single 形态**（源码注释 L62/L71 + 废弃文档 L8 + 代码实测三层一致，详见步骤 3 边界复核）。

---

## 交付边界

- 本轮**只读 + 写一份报告**：新增文件 **1** 个 —— `reports/weak-model/mission37-group-panel-r3-acceptance.md`（本文）。
- **未改动任何源码或文档**（`docs/deprecations/agent-panel-group-mode.md`、`src/hud/panels/**` 均为只读引用）。
- **未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**；未写主检出。
- 报告落盘后以 `git status --short` 复核，写范围外改动文件数 = 0。

---

*mcode 收工。*
