# WIP 占用计数可观测：占用者可列出、僵尸可撤、计数与列表一致

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797121255183_7/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797121255183_7
```

任务：mission_1797008090482_13 · task_1797121255183_7 · 执行员 砚青（claude-code）

---

## 一、计数口径（file:line）

### 1.1 计数发生在哪

| 事实 | file:line |
|------|-----------|
| **在制计数本体**：`inProgress = scoped.filter(m => m.phase === 'confirmed' \|\| m.phase === 'running').length` | `packages/task-engine/src/mission-queue.ts:57-58` |
| 计数的作用域：`scoped = missions.filter(m => scopeOf(m.instanceId) === scope)`（COALESCE：缺省 ⇒ 默认沙盒） | `packages/task-engine/src/mission-queue.ts:51-52` |
| WIP 达到上限时**只清空就绪队列**（`ready: inProgress >= limit ? [] : ready`），**不是**确认守门 | `packages/task-engine/src/mission-queue.ts:74` |
| 工具层取用：`buildMissionQueue(...)` → `queue.inProgress` | `src/stratix-gateway/mcp/tools/governance.ts:259-263`（mission_ready）、`:739-743`（copilot_status） |
| 容量回执：`capacity_available = Math.max(0, queue.limit - queue.inProgress)` | `src/stratix-gateway/mcp/tools/governance.ts:198`（`readyData` 内） |
| 确认守门**不看**在制名额（`mission.confirm` 前后无 WIP 判定） | `src/stratix-gateway/mcp/tools/mission.ts:1133`（工具）、`:1212`（派命令） |

### 1.2 一句话口径

> **在制名额数的是「编组任务（mission）」：本副本里 `confirmed` / `running` 的编组任务各占一个名额；
> `draft` / `pending`（还没确认开工）、`awaiting_review`（活儿干完等复核）、`done` / `cancelled`（终态）都不占。
> 角色任务排队不单独占名额 —— 名额是它挂着的编组任务占的。**

这句话现在也写进了回执（`data.in_progress_basis.note`，`governance.ts:207-215`），调用方不必翻代码就能解释这个数字。

### 1.3 何时会与 `task_list` 不一致（红线要求写清）

`in_progress` 与 `stratix_task_list` 的条数**不是同一个集合**，两者同时成立才相等：

| 维度 | `in_progress`（mission_ready） | `stratix_task_list` |
|------|------------------------------|--------------------|
| 数的实体 | 编组任务 | 角色任务 |
| 相位 | confirmed / running | 在办行（queued / running / awaiting_approval） |
| 副本口径 | 入参 `instance_id`（缺省 = 活跃副本 ⇒ 默认沙盒） | 本端点服务的那本副本（eea1814f 之后对齐） |
| 数据源 | 世界态 `WorldState.missions` | 账本 `character_tasks` 表 |

⇒ **不一致的四种典型情形**（都是既有口径，不是回归）：

1. 一条编组任务占了名额但**没派活**（`confirmed` 或 `running` + 名下无挂载任务）⇒ 计数 +1、列表 +0。
2. 一条编组任务名下挂载任务**全在排队**（排队僵尸）⇒ 计数 +1、列表 +N（且这些排队单可能只在账本里、不在世界态）。
3. 一条编组任务的挂载任务**全部终态**但编组没收尾（僵尸占用）⇒ 计数 +1、列表 +0。
4. 角色任务**没有挂编组**（`mission_id` 为空）⇒ 列表 +N、计数 +0。

回执里把这件事显式写了出来（`wip_occupants.read_scope`，`governance.ts:161-180`）：占用明细取自世界态，
账本里还没进世界态的排队单**不在这段里**（用 `stratix_task_list` 读、用 `stratix_task_cancel` 撤）—— 不静默。

---

## 二、事故链五步复测（当前 master）

夹具：**真 SQLite + 真 bootStratixService + 真 storage + 真 MCP host + 真工具 handler**（不 mock 工具层），
用例文件 `src/stratix-gateway/mcp/tools/__tests__/mission-wip-observability.test.ts`。

| 步 | 原始现象（2026-12-12 00:35–00:50） | 当前 master 复测 | 判定 |
|----|----------------------------------|------------------|------|
| ① | `stratix_mission_ready` 报 `in_progress:2 / capacity_available:0 / wip_limit:2` | **仍复现**（计数口径未变，且它本来就对） | 口径成立，不是错 |
| ② | `task_list view=active` 只有 1 条排队 `task_1796958702164_4` | **已修（证伪）**：该 id 在列表里，且 `read_scope.instance` = 本端点副本（eea1814f 副本口径对齐） | eea1814f 已修 |
| ③ | 对它 `cancel` 报 `task_not_found` | **已修（证伪）**：撤单成功（`status: cancelled`），账本那一行也落 `cancelled`（按需收编 `adoptResidualTask`） | eea1814f 已修 |
| ④ | `world snapshot tasks` 只有 2 条且均终态 | **结构性成立、不是回归**：开机是**大厅态**，在办行不进内存态；终态历史本来就不在世界态 | 既有口径 |
| ⑤ | 随后 `confirm+assign` 直接成功 ⇒ 「计数与实际占用不一致」 | **口径解释，不是计数错**：在制上限**从来不是确认守门** —— `buildMissionQueue` 只用它清空就绪队列（`mission-queue.ts:74`），`stratix_mission_confirm` 全程不看名额（`mission.ts:1133-1212`）。在制已满（2/2）时确认一条 pending 编组任务**照样成功**（用例钉住） | 既有口径，本单只解释、不改 |

**结论**：事故链里「计数算错」的成分**没有**；真正残留的是**可观测性**——在制名额被谁占着、为什么占、能不能收，
在事故发生时**无处可查、无从收尾**（第⑤步之所以看着像「不一致」，是因为名额只是展示口径，而人把它当成了守门）。
本单修的就是这一条：**把被计数的那个集合摊开，并保证列出来的每一条都能被收掉。**

---

## 三、修复（diff 映射）

| 文件 | 改了什么 | 落在哪 |
|------|----------|--------|
| `src/core/mission/wip.ts`（新增） | **在制占用明细的唯一口径**：投影「被计数的那个集合」——id / 相位 / 占用理由 / 挂载任务 / 收尾通道。**不重新定义计数**（计数真相源仍是 `packages/task-engine` 的 `buildMissionQueue`） | 全文件；口径常量 `:61`、相位判定 `:64`、理由判定 `:150`、主函数 `:174` |
| `src/core/mission/index.ts` | 统一出口再导出新模块（core/mission 铁律：上层只认出口） | `:13-16` |
| `src/stratix-gateway/mcp/tools/governance.ts` | `stratix_mission_ready` 新增 `in_progress_basis`（口径说明）+ `wip_occupants`（占用明细 + read_scope）；`stratix_copilot_status` 同步新增同源两段 | 投影 `:119`、`:161`、口径说明 `:182`、`readyData` `:187`、mission_ready 接线 `:268`、copilot_status 接线 `:761` |

### 3.1 占用理由（机器码 + 一句话人话）

| reason | 含义 | 典型形态 |
|--------|------|----------|
| `active_work` | 名下有**在跑**的挂载任务 | 真在制，占得对 |
| `awaiting_approval` | 挂载任务都在**待批准** | 等人裁决，仍占名额 |
| `queued_only` | 挂载任务都**在排队** | **排队僵尸**：没人开跑，名额却占着 |
| `not_dispatched` | 名下**一条挂载任务都没有** | 确认即占位，从未派出 |
| `settled_not_closed` | 挂载任务**全部终态**，编组没收尾 | **僵尸占用**：活儿干完了，名额还占着 |

### 3.2 收尾通道（每条占用者都给了「现在就能收掉它」的路径）

| 通道 | 何时可用 | 依据 |
|------|----------|------|
| `stratix_task_cancel` | 名下**非终态**的挂载任务（排队 = 撤单；在跑 / 待批准 = 受控停止，要该副本活跃 driver） | `src/stratix-gateway/mcp/tools/task.ts:1627` |
| `stratix_mission_cancel` | ① 从没开工（`draft` / `pending`）；② `running` / `awaiting_review` 且**挂载已结清**（受控释放口） | `src/stratix-gateway/mcp/tools/mission.ts:1424`（撤=core `canRemoveMission`）、`:1501`（受控释放口 R1d） |
| `stratix_mission_halt` | 任意非终态相位都能叫停（留墓碑）—— 兜底通道，`confirmed` 相位只能走它 | `src/stratix-gateway/mcp/tools/mission.ts:1624` |

回执里 `settle.mission_cancel` 是一个**真值**（不是恒 true）：`confirmed` 相位它为 `false`（撤只认从未开工），
用例专门钉住这一点（否则调用方会照着 `true` 去撤然后吃 `illegal_transition`）。

### 3.3 一致性保证（为什么不会「计数说满了、列表说没满」）

- 明细**不重新数**：它投影的是 `buildMissionQueue` 数的**同一批**相位（`confirmed` / `running`，
  `src/core/mission/wip.ts:61`），并由用例把「明细条数 === `queue.inProgress`」钉死（相位矩阵全扫 7 个相位）。
- 漂了会红：把 `WIP_COUNTED_PHASES` 改成含 `awaiting_review` ⇒ **4 条用例立刻转红**（已实测，见第五节「钉子有效性」）。

---

## 四、用例证据

文件：`src/stratix-gateway/mcp/tools/__tests__/mission-wip-observability.test.ts`（新增，9 条，全绿）

| 用例 | 钉住什么 |
|------|----------|
| 相位矩阵全扫 | 明细条数 === `buildMissionQueue` 的 `in_progress`（7 个相位逐个扫）；只有 confirmed / running 占名额 |
| 混合相位 + 别的副本 | 别副本的 running 不占本副本名额；awaiting_review / done / pending 不占 |
| ① 计数 | `in_progress:2 / capacity_available:0 / wip_limit:2` + `in_progress_basis`（entity=mission、counted_phases、source） |
| ②③ 事故链复测 | 僵尸排队单在列表里（副本口径对齐）且**撤得掉**（按需收编）⇒ 旧事故证伪 |
| ④ 事故链复测 | 世界态里看不到它（大厅态口径，不是回归） |
| ⑤ 事故链复测 | 在制已满时 `mission_confirm` 仍成功 ⇒ WIP 是展示口径不是守门（口径解释） |
| 一致性钉子 | 排队 + 终态混合：`in_progress` === 明细条数 === 2；理由分别是 `queued_only` / `settled_not_closed`；`read_scope` 口径声明；副驾看板同口径 |
| 收尾归还 | 按明细给的通道收掉占用者 ⇒ 同会话复测 `capacity_available` 0 → 1 → 2，`in_progress` 2 → 1 → 0 |
| 列出的每个占用者都能被收掉 | `confirmed` 相位：`mission_cancel` 为 `false` 且真被拒（`illegal_transition`），`mission_halt` 叫停后名额归还 |

### 钉子有效性（先红后绿，已实测）

把 `src/core/mission/wip.ts:61` 的 `WIP_COUNTED_PHASES` 改成 `['confirmed','running','awaiting_review']`
（只动投影、不动计数）⇒

```text
✕ 相位矩阵全扫：明细条数 === buildMissionQueue 的 in_progress (4 ms)
✕ 混合相位 + 别的副本：两边数的是同一批 (1 ms)
✕ ① 计数：mission_ready 如实报 in_progress / capacity_available / wip_limit (16 ms)
✕ 一致性钉子：排队 + 终态混合 ⇒ in_progress === 可列出的占用成员数 (5 ms)
Tests: 4 failed, 5 passed, 9 total
```

改回原值后 `Tests: 9 passed, 9 total`（已复跑）。

---

## 五、验证输出（原始）

### 5.1 `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "..." && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 .../packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
typecheck exit=0
```

### 5.2 `npx jest src/stratix-gateway src/core --silent`

```text
Test Suites: 186 passed, 186 total
Tests:       3195 passed, 3195 total
Snapshots:   0 total
Time:        13.318 s, estimated 18 s
jest exit=0
```

（其中新增文件 `src/stratix-gateway/mcp/tools/__tests__/mission-wip-observability.test.ts`：9 passed / 9 total）

### 5.3 `git diff --check`

```text
diff-check exit=0
```

### 5.4 附加：改动文件的 eslint（`--no-cache`，只 lint 改动文件）

```text
$ npx eslint src/core/mission/wip.ts src/core/mission/index.ts src/stratix-gateway/mcp/tools/governance.ts --no-cache
（无输出 = 干净）
```

---

## 六、写范围自查（G1）

| 允许路径 | 本单是否动 | 说明 |
|----------|-----------|------|
| `src/stratix-gateway/mcp/tools/governance.ts` | ✅ 动 | 占用明细 + 口径说明 |
| `src/stratix-gateway/mcp/tools/task.ts` | ❌ 未动 | 不需要改（task 侧收编与撤单口径 eea1814f 已就位） |
| `src/stratix-gateway/mcp/tools/__tests__/` | ✅ 新增 1 个文件 | `mission-wip-observability.test.ts` |
| `src/stratix-gateway/service/` | ❌ 未动 | 不需要改 |
| `src/core/mission/` | ✅ 动 | 新增 `wip.ts` + `index.ts` 再导出 |
| `reports/weak-model/` | ✅ 新增 1 个文件 | 本报告 |

禁止路径（`src/app/**`、`src/core/**`（mission 目录除外）、`packages/**`、`src/hud/**`、`src/world/**`、
`scripts/**`、`docs/**`、`.long-run-agent/**`）：**均未改动**。

```text
$ git status --porcelain
 M src/core/mission/index.ts
 M src/stratix-gateway/mcp/tools/governance.ts
?? reports/weak-model/mission-wip-observability-20261213.md
?? src/core/mission/wip.ts
?? src/stratix-gateway/mcp/tools/__tests__/mission-wip-observability.test.ts
```

（`packages/task-engine/dist/` 是 `npm run typecheck` 生成的**烘焙产物**，`dist/` 已被 `.gitignore` 忽略，
不入库、不构成对 `packages/**` 的改动。另外把 `node_modules/@stratix-rts/task-engine` 的软链**指回本 worktree 的
`packages/task-engine`** 并就地重建了 dist —— 原软链指向别的 worktree（task_1797096446632_29）的旧 dist，
typecheck 会读到别家的陈旧产物；这一改动只落在本 worktree 的 `node_modules` 里，不影响其它检出。）

未 push、未开 PR、未 merge；未碰运行实例、未调用 MCP；未写主检出与其它 worktree。

---

## 七、留父会话 / 后续

- **本单未改任何守门语义**：在制上限仍只是展示口径（`mission-queue.ts:74`）。若产品上要「在制满了就不许确认」，
  那是一条**独立的收紧**单（会改 `stratix_mission_confirm` 的行为），不在本单范围内 —— 本单只让这件事**可解释**。
- **占用明细的任务侧读口是世界态**：账本里还没进世界态的排队单不出现（回执已显式声明）。要把它并进来，
  需要账本口径能按 `mission_id` 归集（当前 `TaskResultEnvelope` 不带 `mission_id`）—— 那是 `packages/` 与
  `app/services/task-result*` 的改动，超出本单写范围，故按「显式声明」处理而非并表。
- **真机复验**未在本单执行（边界：不碰运行实例、不调 MCP）。真机上可按「读 `wip_occupants` → 按 `settle` 通道收 →
  复测 `capacity_available`」这条链验一遍。
- **`docs/MCP-SPEC.md` 未同步**：`stratix_mission_ready` / `stratix_copilot_status` 的回执新增了
  `in_progress_basis` 与 `wip_occupants` 两段，但 `docs/**` 在本单的**禁止写范围**里（红线）——
  契约文档的同步留给能写 docs 的那一单（工具描述里已把这两段讲清，见 `governance.ts:233-241`）。
