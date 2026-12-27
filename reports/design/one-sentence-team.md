# 一句话建队（M2）· 护栏合同落世界态 —— 设计说明（task_1797684978433_28 · R4 · 2026-12-19）

> 权威口径：`docs/AGENT-LOOPS.md` §2（产品形态）/§3（护栏清单）与 §5 M2；
> 术语：`docs/UBIQUITOUS-LANGUAGE.md` §7b。
> 本文件只讲**这一刀切在哪、为什么这么切**，实现细节看代码，证据看 `reports/live/` 与 `reports/ui-ab/`。

---

## 0. 开工时的位置与分支

```
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797684978433_28/worktree
stratix/one-sentence-team-r4
```

---

## 1. 开工时的现状（先读代码，再动手）

M2 的**后端最小闭环**（mission_1797440650507_23）与**向导 UI**（mission_1797444818877_8）都已落地：

| 已有能力 | 位置 |
|---|---|
| 意图匹配器（§2 四模板 + 结构化兜底） | `src/app/services/team-intent-matcher.ts` |
| 团队预览服务（零写预览 → 显式确认才逐字执行 plannedCommands） | `src/app/services/team-preview-service.ts` |
| 三条端点（预览 / 确认 / 读回） | `src/stratix-gateway/api/routes/team-previews.ts` |
| 向导屏 `<strat-team-wizard>` + HUD 侧端口契约 | `src/hud/components/team-wizard/` |

**R4 的真实缺口不是「没有向导」**，而是这一条：

> §3 护栏（在制品上限 / 验收命令 / 写范围）**只活在预览回执里**。
> 预览是**进程内存里的一次性草稿**——进程一重启就没了；世界上没有任何一处能**再读回**「这条编组当初
> 是按哪份护栏建的」。于是「护栏随队生成」这句话在数据面**没有落点**：建完队之后，护栏只剩屏上那一瞬。

本刀要补的就是这个落点：**护栏合同（team guardrail contract）**。

---

## 2. 设计：一份合同，两个投影，一个落点

```
                      ┌─────────────────────────────────────────────┐
                      │ team-guardrail-contract.ts（单一事实源）      │
                      │  · 在制品上限 ← DEFAULT_MISSION_WIP_LIMIT      │
                      │  · 验收命令   ← core 的 CODE_LIGHT_GATES      │
                      │  · 禁改红线   ← core 的 DEFAULT_PROTECTED_PATHS│
                      │  · 允许白名单 ← 空（不虚构）                   │
                      └───────────────┬─────────────────────────────┘
                                      │ defaultTeamGuardrailContract()
             ┌────────────────────────┴─────────────────────────┐
             │                                                  │
   投影①：预览回执（屏上看得见）                      投影②：编组任务 brief（世界里存着）
   TeamPreview.guardrails                        mission.brief.constraints +=
     .verificationCommands                        「护栏合同：…」人话一行
     .writeScope                                   + [team-guardrails-v1] {json}
             │                                                  │
   HUD 护栏卡三行                                 落进 world_state ⇒ 落进 world-snapshot.json
   验收命令 / 允许写范围 / 禁改路径                            │
                                                             ▼
                                            GET /api/team-guardrails/:missionId
                                            （从世界态读回结构化合同）
```

### 2.1 三个关键取舍

| 取舍 | 选择 | 为什么 |
|---|---|---|
| 合同放哪 | **编组任务的 brief（constraints 字段）** | brief 已经在落盘路径上（world-snapshot.json），不新增存储面、不动 `src/core/**`；且编组任务本身就是「这支队伍的容器」 |
| 结构化数据怎么进自由文本 brief | **人话一行 + 标记 + 单行 JSON**（`[team-guardrails-v1] {…}`） | `MissionBrief` 是四个自由文本字段；塞裸 JSON 会把屏上的「需求/验收/交付/约束」读成乱码。标记 + 单行 JSON 既人能读、又能被程序解析 |
| 允许写范围 | **空数组**（不是「几条默认路径」） | 仓内铁律（`src/app/services/persistence/atlas-copilot-session-node.ts:110`）：allowedPaths / verificationCommands **不得虚构默认白名单**。所以白名单空着，屏上如实写「未预设（按任务真实目标与项目实际结构给定）」 |

### 2.2 数值只引用既有事实源

合同里的每一个数/每一条命令都**不是本模块编的**：

| 合同字段 | 事实源 | 文件 |
|---|---|---|
| 在制品上限 | `DEFAULT_MISSION_WIP_LIMIT` | `@stratix-rts/task-engine` |
| 验收命令 | `CODE_LIGHT_GATES`（本部署缺省门禁表） | `src/core/pipeline/gate-table.ts`（只读引用） |
| 禁改红线 | `DEFAULT_PROTECTED_PATHS` | `src/core/pipeline/gate-table.ts`（只读引用） |
| 允许白名单 | —— | **刻意为空**（不虚构） |

守卫 ①（`src/app/__tests__/team-guardrail-contract.test.ts`）就是钉这件事的：合同里的每条验收命令必须
**逐字出现在** core 的门禁表里，每条禁改路径必须逐字出现在 core 的保护路径表里。

### 2.3 读回口（为什么需要它）

`GET /api/team-guardrails/:missionId` —— 从**世界态**（core store 的 missions）里把 brief 中那份合同
解回结构化形状。三个边界：

1. **只认真实落地的合同**：brief 里没有标记 ⇒ 404 + 稳定错误码 `team_guardrails_not_found`，
   **绝不用默认合同冒充**（守卫 ③）。
2. **进程重启后照样读得到**：合同在 world-snapshot.json 里，不在内存里 ⇒ 重启网关后仍可读回。
3. **不引 electron/hud 运行时**：网关侧只 import core / app 层的纯模块。

### 2.4 HUD 侧：三个可选字段 + 缺字段 ≠ 空集合

`TeamWizardGuardrails` 新增的 `verificationCommands?` / `writeScope?` 是**可选**的 —— HUD 可能对着**旧网关**跑。
前端渲染口径：

| 后端给的 | 屏上显示 |
|---|---|
| 有验收命令 | `typecheck / typecheck:app / …`（逐条名字） |
| 没这个字段 / 空数组 | `未带（后端没给）` |
| 允许白名单为空数组 | `未预设（按任务真实目标与项目实际结构给定）` |
| 禁改路径非空 | `、.github、package-lock.json、…` |

**缺字段 ≠ 空集合**是这三条的关键：空集合是「后端说了没有」，缺字段是「后端还没这版」—— 两者文案不同。

---

## 3. 这一刀**不做**什么（边界）

- **不改 `src/core/**`**（只读引用 core 的门禁表与保护路径表）。
- **不改 `package.json`、不改 `vendor/**`**。
- **不复活 Atlas 页**：队伍可见性走**看板 / 项目抽屉 / registry** 三条既有面。
- **不新增存储面**：合同落在既有的 mission brief 上，不另起一张表。
- **不伪造演示数据**：`reports/live/` 下的每一条都是真机（真网关 7744）跑出来的回执与快照。
- **不把写面塞进 HUD**：HUD 只读合同并显示；写入仍在后端（建队确认、派工）。

---

## 4. 真机走通的样子（本单证据）

一句话 → 模板 → 三名角色 → 护栏合同落世界态 → 队伍接活 → 看板/抽屉/registry 都看得见：

| 环节 | 证据 |
|---|---|
| 一句话生成队伍 | `reports/live/2026-12-19-team-wizard-r4/`（预览 → 确认 → 3 个角色 id + 1 个编组 id） |
| 护栏合同落世界态 | 同目录 `team-guardrails-readback.json`（读回的合同逐字 = 合同模块的默认值） |
| 队伍接活 | 同目录 `task-status.json` / `task-result.json`（真实任务跑完、真实 `cat hello.txt` 输出） |
| 队伍可见 | `registry-after.json`（registry）+ `board-and-drawer.png`（看板卡 + 项目抽屉单位列表） |
| 界面 A/B | `reports/ui-ab/2026-12-19-team-wizard-r4/`（护栏卡前后拼图 + verdict.md） |

---

## 5. 已知缺口（诚实清单）

1. **编组任务在 `running` / `awaiting_review` 相位时，看板的「编组推进」段不显示它** ——
   看板按既有口径只常显 `pending` 相位的编组推进卡（`task-board-catalog.ts` 的 `missionProgressRows`）。
   本单**没有改这个口径**（改它属于扩看板范围，且会影响既有 UI）。队伍的可见性因此落在
   **任务卡**（队伍干完的活挂在看板上，角色名来自名册）与**项目抽屉的单位列表**上。
2. **允许写范围始终为空**：白名单按任务真实目标给定这件事，本单**没有**实现「由人填」的界面 ——
   合同的这一段留白是刻意的（不虚构），要真正用起来需要后续一刀（建队时让用户点选范围）。
3. **合同是单向的**：本单只做「生成 → 落盘 → 读回」。**改**合同（重设验收命令）不在范围内。
4. **读回口按 mission id 查**：`GET /api/team-guardrails/:id` 查的是**本进程世界态**里的编组任务；
   多副本部署下只覆盖本进程持有的真相（与 world-sync 的口径一致）。
