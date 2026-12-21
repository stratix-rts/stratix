# 试锋报告：assign 终态编组任务挂载闸（task_1797877176498_81）

- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797877176498_81/worktree`
- 分支：`stratix/task_1797877176498_81`
- 开工时 `pwd` → `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797877176498_81/worktree`；`git rev-parse --abbrev-ref HEAD` → `stratix/task_1797877176498_81`
- 开工时 `node -v` → `v26.14.0`（step0 按合同原样打印；后续验证命令均按合同前置 `mise where node@23.11.1`，实际以 node 23.11.1 跑，见 §6）

## 0. 结论一句话

按方案①落地：`stratix_task_assign` 对**终态（done / cancelled）编组任务**的 mission_id 挂载，
受理前零副作用拒收（`mission_terminal`，details.reason 分档 `mission_terminal_done` /
`mission_terminal_cancelled`）；pending 闸（口径 B）零回归；双 typecheck 0 错、受影响套件 0 红。

## 1. 先读源码的结论（任务「修什么」第 1 步）

- **挂载（mission_id 透传）语义**：`src/stratix-gateway/mcp/tools/task.ts` assign handler
  在派单命令之前对 mission_id 做存在性先验（不存在 → `mission_not_found`），随后过
  pending 挂载闸（`missionBlocksTaskMount`，pending → `illegal_transition` /
  `details.reason=mission_pending_not_confirmed`，2026-12-09 事故口径 B 的既有接线）。
- **completed 自动收尾语义**：任务 completed 回报 → core `settleMission`
  （`src/core/mission/manager.ts:1228`）→ 相位机 `settle` 动作**只认 running**
  （`packages/task-engine/src/mission-machine.ts` 的 `case 'settle'`）；
  `appendMissionCheckpoint` 对终态拒写。⇒ 终态编组被挂载后：任务跑完 completed 回报无处可落
  （相位机无终态 ← 回报 的迁移边，检查点也留不下），交付或成孤儿、收割要手工补账 ——
  与 t48 实证一致。
- **既有终态口径**：`stratix_mission_reopen` 只认 awaiting_review、对 done / cancelled 回
  `mission_terminal`（「终态历史不改写；要继续就新建一条编组任务」）；`applyMissionAction`
  首行 `if (isTerminalPhase(current.phase)) return reject(current)` —— 相位机没有任何
  终态 → 非终态的迁移边。

## 2. 语义选择：方案①（拒收），依据

1. **方案②在源码语义上不成立**：`stratix_mission_reopen` 自己就只认 awaiting_review、
   对终态回 `mission_terminal`。方案②要求「显式 reopen 后才受理挂载」，对终态编组等于
   要求走一条**不存在的边** —— 要么发明第三种出路（任务红线：不发明第三种出路），
   要么先给相位机加终态回退边（违反「终态历史不改写」铁律，改动面更大）。
   任务书把 reopen 列为方案②形态是按 awaiting_review 返修回路的直觉给的选项；
   以编排源码语义为准，自洽者只有①。
2. **与既有终态拒绝口径同码**：reopen / halt / cancel / complete 对终态都是
   `mission_terminal` —— assign 终态挂载守卫用同一拒绝码（零新增错误码词），
   调用方心智一致；done / cancelled 再分档 details.reason（一眼看出「这单是怎么终的」）。
3. **与口径 B 同形状**：校验前移、受理前零副作用拒收、判据单源进 task-engine 纯函数、
   工具侧不另写相位判定 —— pending 闸（mission_1796755167290_8）的既有纪律原样延伸。

## 3. 改动落点

| 位置 | 作用 |
|------|------|
| `packages/task-engine/src/mission-machine.ts` | ① `missionTerminalPhaseLabel(phase)`：终态展示名（「已收尾（done）」/「已中止（cancelled）」），词表紧挨 `isTerminalPhase`（真相源不分家）；② `MissionTerminalMountRejection` 接口 + `missionTerminalMountRejection(phase)` 纯函数裁决：非终态回 null；终态回 `{code, label, hint}`，done / cancelled 各一档细分 reason。经 `export * from './mission-machine'` 自动进包索引，零索引改动 |
| `src/stratix-gateway/mcp/tools/task.ts` | **拒收点**：pending 闸之后、派单命令之前 ⇒ 零副作用（不建单、不建工作区、不占角色、不起 CLI）。文案带终态相位 + 最近检查点线索（见 §3.1）；契约面同步（§3.2） |
| `packages/task-engine/tests/mission-machine.test.ts` | 引擎契约测试 5 例（§4.1） |
| `src/stratix-gateway/mcp/__tests__/pending-mission-mount.test.ts` | gateway 契约测试 5 例（§4.2） |

## 3.1 终态时间怎么报（任务原文点名要「含终态时间」）

MissionView **没有**终态时间戳字段（相位机不记终态时间）——不发明新字段（加字段会改
core 契约且是「第二种真相源」）。如实做法：取**最近一条检查点**的时间与原文当线索
——检查点对终态拒写（appendMissionCheckpoint 终态 reject），最后一条必落在终态**之前**，
它是「这个编组任务最后一次留下痕迹是什么时候」的可查事实；文案与
`details.missionPhaseLastCheckpoint`（`{at, note}`）都**明说「非终态时刻」**，不冒充终态时间。
无检查点的编组（如测试里的裸 done 单）如实不带该段，不编造时间。

## 3.2 契约面同步（逐字）

- description 新增一行：终态拒收行为 + `details.reason` 分档 + 指路新建编组任务。
- description 错误清单行：`illegal_transition（…mission_pending_not_confirmed）/ mission_terminal（…）`。
- `mission_id` schema 描述：pending 拒收句后追加终态拒收句。
- errors 数组：补 `mission_terminal`（envelope.ts:126 既有定义与文案，零新增码）。

## 4. 契约测试（验收②）

### 4.1 引擎侧（packages/task-engine/tests/mission-machine.test.ts）

新增 describe「terminal mission blocks mission_id task mount」，5 例：

1. cancelled 拒（m68 事故形状，code=`mission_terminal_cancelled`）；
2. done 拒（code=`mission_terminal_done`）；
3. 非终态全放行（draft / pending / confirmed / running / awaiting_review → null）；
4. 与 `isTerminalPhase` 逐相位同真值（判据与相位机共用一份终态词表，两处不漂）；
5. 相位机零改动：终态上 `settle` 仍非法迁移（无新增边、无删除边，口径 B 底线同款）。

### 4.2 gateway 侧（pending-mission-mount.test.ts 追加 describe「终态编组任务的挂载闸」）

1. **事故复现**：cancelled 终态编组（带 task-failed 取消审计检查点）挂 mission_id ⇒
   `mission_terminal` / `mission_terminal_cancelled`，details 带终态相位与最近检查点
   （at + note），message 含「非终态时刻」的如实说明；零副作用断言（不建单、相位不动、单位不占）。
2. done 终态：`mission_terminal` / `mission_terminal_done`。
3. 非终态形态零回归：running / awaiting_review（返修回路）照旧受理建单。
4. 不带 mission_id 的普通派发在终态编组在场时照旧受理（行为不变，逐字口径）。
5. 纯函数判据：终态闸只拦终态；pending 仍归 pending 闸（口径 B 不回归）。

### 4.3 既有守卫零回归钉子（验收②「pending/running 形态零回归」）

`pending-mission-mount.test.ts` 原有 5 例全数保留且全绿：pending 拒收（零副作用）、
confirm 后受理、running 受理、不带 mission_id 受理、纯函数判据（pending 拦、其余放行）。
reopen 后受理的钉子不适用（方案①不含 reopen 路径，见 §2）。

## 5. 风险与边界自查

- **判据单源**：相位判定只进 task-engine 纯函数（`missionTerminalMountRejection`），
  工具侧零相位 if 分支（只消费裁决对象）。
- **不发明第三种出路**：无新相位、无新迁移边、无新字段；错误码 `mission_terminal` 复用既有词。
- **性能**：纯函数 + 一次 `Array.prototype.at` 级别的检查点取尾（O(1)），零新分配路径。
- **写范围**：`packages/task-engine/**`、`src/stratix-gateway/**`、`reports/weak-model/**`
  —— 全部在合同写域内；package.json 未改；无 npm ci / install；无 push / PR / merge。
- **引擎构建滞后告知**：已按告知用合同自带的 `npm run typecheck`（内置
  build:task-engine 前置）重建 dist（fingerprint c7114cec…，files=30）；
  jest 走源码映射（jest.config.js moduleNameMapper），不受 dist 滞后影响。

## 6. 验证记录（验收③④）

- step0：`node -v` → `v26.14.0`（合同要求原样打印；以下验证均前置
  `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，`node -e process.version` 复核 = `v23.11.1`）。
- `npm run typecheck` → **0 错**（含 build:task-engine 前置，dist fingerprint `c7114cec…` files=30）。
- `npm run typecheck:tests` → **0 错**（含 build:task-engine 前置）。
- 引擎全目录：`npx jest packages/task-engine/tests --silent` → **29 套件 507 例全绿**。
- gateway mission 面 7 套件（pending-mission-mount / mission / mission-reopen /
  mission-cancel-audit / mission-halt / mission-withdraw / mission-release-port）
  → **134 例全绿**。
- gateway task/assign 面 10 套件（task / breaker-assign-precheck / task-contract-consistency /
  task-contract-acceptance-consistency / task-node-modules-dependency /
  task-precheck-shell-gitignore / task-deliverable-gitignore-preflight /
  workspace-branch-precheck / mission-release-port-race / multi-instance-driving）
  → **209 例全绿**。

### 全量面复核（合同验证命令第 4 条）

`npx jest src/stratix-gateway --silent` → **186 套件 2450 例全绿，exit 0**（约 91 s）。

### 收尾自查

- `git status --porcelain` 收敛为：4 个代码/测试文件 + 1 份本报告，全部在合同写域内；
  package.json 未改；无 npm ci / install；无 push / PR / merge；未执行 git commit。

## 7. 环境漂移记录（非本单改动，已复原）

- 现象：跑 `npm run typecheck` 时，`pretypecheck` 钩子（`sync:dev-fallback`）把
  `scripts/repo-split/dev-fallback-manifest.json` 物化成**本机形态**
  （worldRoot 改相对路径、worldCommit 换本机值、追加物化摘要段）—— 这是钩子的既定行为，
  与本单改动无关。
- 例外 diff 的成因：该脚本物化后应给自己打 `git update-index --skip-worktree` 把纯物化改写
  对 git 隐形，但本工作区 `.git` 是指向主检出的 worktree gitdir
  （`.git` 文件 → `/home/hotjp/Work/stratix/.git/worktrees/worktree4`，**只读文件系统**），
  索引锁创建失败 ⇒ 打标静默失败（脚本吞了错），清单就以普通跟踪形态暴露成了改动。
  补打标记的尝试也被只读 FS 拒（exit 128，`index.lock` 只读）—— **不硬闯**：写主检出索引
  属于合同红线（禁写主检出）。
- 处置：按脚本自己「纯物化改写 ⇒ 与合同无关」的口径，把清单**内容**还原为
  `git show HEAD:` 的版本（纯工作区文件写，不碰索引）⇒ 该路径回到干净态，
  不会进本单交付改动清单。后续若再被钩子弄脏，处置同款（内容还原 / 由 Stratix 收尾按
  「范围外交接产物清单」记账）。
