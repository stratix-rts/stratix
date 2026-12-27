# 编组任务的血统重评 R4：续用 R3 分支收口

- 任务：task_1797356576012_7（minimax 试墨）
- SPEC / mission：mission_1797353986582_88（编组），R4 单 = mission_1797356576012_7
- 续用的实现：R3 = task_1797351169290_48，提交 **9ab91204**（分支 `autopilot/mission-lineage-reeval-r3`）
- 变基点：master tip **d8bc1dab**（任务域抽离 S1 R3 合并提交）
- 日期：2026-12-16

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797356576012_7/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-lineage-reeval-r4
```

## 0. 一句话

R3 的实现**续用**（不重做）：把 9ab91204 变基到 master tip d8bc1dab（**零冲突**），
再对照本单口径补 R3 的三处缺口 —— **结算门**（名下任务没干完不许自动关单）、
**血统记录落审计**（missionId ↔ commit）、**读路径如实报中间态**（回执报重评结局码），
顺手修一处标记表与写侧对不上的静默失效。三门禁实测全绿。

## 1. 变基：续用 9ab91204 → d8bc1dab

### 1.1 为什么不是 `git rebase`

`autopilot/mission-lineage-reeval-r3` 正被**另一个 worktree** 占用
（`task-workspaces/task_1797351169290_48/worktree`，见 `git worktree list`）——
git 不允许在别处 checkout 同一分支，强行 `git rebase --onto` 会踩坏那位同事的工作区。
R3 在 merge-base 之上**只有 1 个提交** ⇒ 改用**等价**方式：

```
git cherry-pick 9ab91204     # 在 R4 分支（HEAD = d8bc1dab）上重放 R3 的那一个提交
```

这与 `git rebase --onto d8bc1dab 318f91f5 autopilot/mission-lineage-reeval-r3` 的产物等价
（同一父、同一 diff、同一提交内容）。**R3 分支 ref 本身未被移动**（仍在 9ab91204），
避免影响占用它的 worktree。

### 1.2 变基结果：零冲突，且逐字无损

- cherry-pick **零冲突**（只有 `src/stratix-gateway/mcp/tools/mission.ts` 与 `mcp/types.ts`
  走自动合并，其余直接落位）。
- 派单点名担心的交集 `src/stratix-gateway/index.ts`：**master 的四个新提交
  （b848fc1b / f2d2d169 / 56abcbe9 / d8bc1dab）实际都没碰它** ⇒ 无需重放意图，
  R3 的两处接线（公共端点 + 副驾端点同一个 `missionLineageReevaluator` 实例）原样保留。
- 无损复核：`git diff --stat 9ab91204 HEAD -- src/core/mission src/stratix-gateway` 的结果与
  `git diff --stat 318f91f5 d8bc1dab -- src/core/mission src/stratix-gateway`（master 自身增量）
  **逐字一致** ⇒ R3 的 hunk 一条没丢，master 的改动一条没少。

### 1.3 变基后的分支形状

```
eeaad534  feat(stratix): 血统重评 R4 —— 续用 R3 变基到 master tip + 补三处口径   ← R4 增量
5daa10a3  feat(stratix): 编组任务的血统重评 —— 合并 push 后在读路径自动关单        ← R3 原提交（重放）
d8bc1dab  Merge autopilot/task-engine-extract-s1-r3 …                                ← master tip
```

## 2. 通读变基后的 R3 diff：R3 覆盖了什么，缺什么

R3 已覆盖（**只做验证，不重做**）：

| 口径 | R3 的落点 | R4 复核 |
|---|---|---|
| 触发点 = 合并 push 后的**读路径** | `src/stratix-gateway/mcp/tools/mission.ts:1626` `reevaluateLineageOnStatusRead`（在 `stratix_mission_status` 返回前） | ✅ 沿用，未改时机 |
| 受控推进 = 同一条相位机 | `src/core/mission/manager.ts` `reevaluateDeliveryLineage` → `completeMission` | ✅ 门禁不被绕过 |
| 不新造相位 | 只用既有的 `awaiting_review` / `done` | ✅ R4 同样只加**结局码**，不加相位 |
| 四道门（相位 / 血统检查点 / 其它未过检查点 / 需求门）+ 探针 | `manager.ts` + `lineage.ts` | ✅ 沿用，判定口径抽成纯函数 |

R3 的**缺口**（本单补）：

1. **判据缺「编组任务名下全部任务终态」** — R3 的第一道门只认相位 `awaiting_review`，
   而 `settle` 迁移**不看名下任务**：`src/app/services/task-service.ts`（`settleMissionFromTaskReport`）
   与 `src/app/main/main-entry.ts:2508` 都是**每有一个角色任务 completed 就落一次** `awaiting_review`。
   ⇒ 名下有 3 条角色任务、第 1 条刚完成时，相位已是 `awaiting_review`，R3 会在这一刻
   **把还在跑的兄弟任务一起关掉**。SPEC 口径第一条就是「编组任务名下全部任务终态」。
2. **血统记录没落审计** — R3 的自动关单留痕只有一句「血统重评自动关单（触发时机：…）：交付血统复核通过」，
   **没有 commit** ⇒ 「哪笔合并关掉了哪条编组」查不到。
3. **读路径不报中间态** — 证据不足时 R3 只把相位留在 `awaiting_review`，
   重评结局码（`still-off-master` / `probe-unknown` …）在 core 内部算完就丢，
   读面看不到「还差一次合并」还是「这条单没人管」。
4. （顺手修）**一处静默失效** — `lineage.ts` 的血统检查点标记表原写 `交付血统重评`，
   而写侧留痕原文是 `血统重评自动关单…` / `血统重评未能自动关单…` ⇒ **两边对不上**，
   读侧认不出自己写的检查点 —— 正是该文件头警告的那一类（"改了写侧忘了改读侧 ⇒ 静默失效"）。

## 3. 本次增量（R4）

### 3.1 结算门：名下任务没干完不许自动关单

- **判据表（新增模块，纯函数、零 IO）**：`src/core/mission/reevaluation.ts:105`
  `findUnsettledMissionTasks(tasks, missionId)` —— 判据**单源** `isTerminalTaskStatus`
  （`@stratix-rts/task-engine`，与「已结算 / 结清」口径同源，见 docs/UBIQUITOUS-LANGUAGE.md）。
- **接线**：`src/core/mission/manager.ts:894`，作为**第三道门**（排在相位门、血统检查点门之后）。
  命中 ⇒ 结局码 `tasks-not-settled`（新增结局码，**不是新相位**），
  相位原样不动，detail 点名未结算的任务 id。
- **为什么「名下零任务」按空集放行**：真实链路上有血统检查点 ⇒ 必然有过一次带 commit 的完成交付
  ⇒ 名下必有任务记录；零任务只可能出现在注��了假守门的测试夹具里，且判据链上更前面的门已拦住。
- **边界**（明说）：结算门读的是 core store 的 `tasks` 投影，
  与 `stratix_mission_status` 读面上用的 `state.tasks` 是同一份；
  `stratix_mission_cancel` 那条受控释放口另有 `mergeWithInFlightPlacements` 处理
  「派单在途尚未物化」的竞态窗口，本门**不做**这层补偿 —— 误判方向是「不关单」（偏保守），不会误关。

### 3.2 血统记录落审计：missionId ↔ merge commit

- **证据源**：`src/core/mission/lineage.ts:80` 新增 `MissionLineageOnMaster`（`taskId` + `commit`），
  `MissionLineageVerdict` 增 `onMaster`（`lineage.ts:102`）——
  探针判 `ancestor` 时收进清单（`evaluateMissionDeliveryLineage`）。
  与 `violations`（**还没**并回的那批）互补，不是重复。
- **落审计**：`src/core/mission/manager.ts:958` —— 自动关单那次的检查点写明
  「任务 id ↔ commit」，由 `reevaluation.ts:209` `describeMergedLineageCommits` 生成。
- **记什么 commit（明说口径）**：记交付自己的**末端提交**（探针判它是 `origin/master` 的祖先），
  **不是** master 上的合并提交号 —— squash / rebase / 直推 master 都没有独立的合并提交可指。
  末端提交是唯一稳定可复算的锚点：事后跑
  `git merge-base --is-ancestor <commit> origin/master` 仍成立 ⇒ 这笔变更确实落在 master 血统上。
  该记录挂在编组任务的检查点里 ⇒ **MCP 可查**（`stratix_mission_status` 回执带 checkpoints 全量）。

### 3.3 读路径如实报中间态

- `src/stratix-gateway/mcp/tools/mission.ts:1823` —— `stratix_mission_status` **单条模式**回执新增
  `lineage_reevaluation`（`code` / `closed` / `evaluated` / `detail`），
  取值沿用 core **既有结局码**（`still-off-master` / `probe-unknown` / `tasks-not-settled` /
  `auto-closed` …），**不新造相位**：证据不足时相位仍是既有的 `awaiting_review`。
- 本轮没跑重评（宿主没挂重评口 / 相位不是待复核）⇒ **不出现这个键**（缺省即无键）。
- 列模式不加这个字段（列表是摘要面）；compact 投影是通用投影（只丢 null 与若干具名键）⇒
  该字段能直达默认视图，无需改投影层。

### 3.4 顺手修：血统检查点标记表与写侧对齐

`src/core/mission/lineage.ts:235`：`MISSION_LINEAGE_CHECKPOINT_MARKERS` 的第三条
由 `交付血统重评` 改为写侧原文 `血统重评自动关单` / `血统重评未能自动关单`。
判定口径不变（命中的还是同一批血统留痕）；改的是「读侧认不认得出自己写的检查点」。

### 3.5 判据表从动作里抽出来（可单测）

R4 把「哪一道门挡、给哪个结局码、审计串怎么写」抽成 **`src/core/mission/reevaluation.ts` 的纯函数**，
manager 只做三件事：取事实、跑动作、留痕。结局码与结果类型从 `manager.ts` 移到该模块
（`src/core/mission/index.ts` 加 `export * from './reevaluation'`；对外导出面不变）。

## 4. 测试：逐分支钉住

### 4.1 `src/core/mission/__tests__/mission-lineage-reeval.test.ts`（新增，22 例）

- **判据表纯函数**：结算门（4 例：全终态 / 在跑+排队+待批准被点名 / 别条编组不算 / 零任务）、
  冷却（1 例四分支）、探针结论（4 例：无守门 / 越线 / 判不了 / 全过）、
  审计串（1 例）、血统检查点标记（1 例）、未过检查点判据表（1 例，六种各钉一次）。
- **manager 接线逐分支**（11 例）：① 相位门 ② 血统检查点门 ③ 结算门（挡 + 不误挡各一）
  ④ 其它未过检查点门 / 需求门 ⑤ 冷却（第二轮节流且 `evaluated=false`）
  ⑥ 探针越线 ⑦ 探针判不了 ⑧ 本进程没有守门 ⑨ 全过自动关单 + **审计留痕含 task id ↔ commit**。

### 4.2 `src/stratix-gateway/mcp/__tests__/mission-lineage-reeval.test.ts`（R3 文件上追加 3 例）

R4① 回执如实报中间态（`lineage_reevaluation.code === 'still-off-master'`，相位仍 `awaiting_review`）、
R4② 结算门在读面生效（`code === 'tasks-not-settled'`，不自动关单、无自动关单留痕）、
R4③ 自动关单（`code === 'auto-closed'` + 检查点含「任务 task-1 的交付 commit abc1234」）。
R3 原有的 7 例一字未改。

## 5. 门禁实测（分支 tip，2026-12-16）

| 门禁 | 命令 | 结果 |
|---|---|---|
| 类型 | `npm run typecheck` | **0 错**（task-engine 包构建 17 文件，fingerprint e5fa10a3…；tsc --noEmit 无输出） |
| core mission | `npx jest src/core/mission --silent` | **4 套件 / 48 例全过 / 0 挂**（变基后基线是 3 套件 26 例 ⇒ R4 净增 1 套件 22 例） |
| gateway | `npx jest src/stratix-gateway --silent` | **129 套件 / 1674 例全过 / 0 挂**（变基后基线 129 套件 1671 例 ⇒ R4 净增 3 例） |
| lint（改动文件） | `npx eslint --cache --max-warnings 200 <7 个改动文件>` | **0 错**（首轮 2 处 import/order，已 `--fix`） |

三门禁在**变基后基线**也各跑过一遍（typecheck 0 / 3 套件 26 例 / 129 套件 1671 例），
用来区分「变基引入的问题」与「R4 增量引入的问题」—— 两者都是 0 挂。

## 6. 边界自检

- **allowed**：改动只落在 `src/core/mission`（lineage / revaluation / manager / index / __tests__）、
  `src/stratix-gateway`（mcp/tools/mission / mcp/__tests__）、`docs/MISSION-GOVERNANCE.md`、
  `reports/`。R3 自带的 `src/stratix-gateway/index.ts`、`mcp/context.ts`、`mcp/types.ts`
  属变基重放内容，非本单新改。
- **禁改**：`src/hud`、`src/world`、`packages`、`src/app`（services 以外）**零改动**。
  `packages/task-engine` 只被**读取**（`isTerminalTaskStatus` 是它的既有导出），未改一行。
- **不 push / 不开 PR / 不 merge / 不写主检出**：只在本 worktree 的 `autopilot/mission-lineage-reeval-r4`
  上提交（2 个 commit），未推送、未合并、主检出 `/home/hotjp/Work/stratix` 未被写。
- **不新增任务相位取值**：只新增**结局码** `tasks-not-settled`；相位仍只用
  `awaiting_review` / `done`。术语按 docs/UBIQUITOUS-LANGUAGE.md（「已结算」「结清」「血统」）。
- **性能**：读路径的重评代价与 R3 同口径（30 秒冷却 + 一次看板最多 8 条）；
  R4 新增的结算门是**纯内存**判断（扫一遍 `state.tasks`，无 IO、无新缓存、无新定时器）。

## 7. 未验证 / 留待父验

1. **未跑全量 jest**：本单只跑了派单指定的三道门禁。全量（master tip 当时 828 套件 / 12917 例）
   未跑 —— 改动只碰 mission 与 gateway 两个面，但**全量结论留给父验**。
2. **未做真机（真 git 仓库）端到端**：`origin/master` 的真实并回判定没在真机上跑过 ——
   单测用注入的假守门当假探针（与 R3 同款纪律）。真机验证需要一条真交付 + 真 push。
3. **`mergeWithInFlightPlacements` 那层竞态未在结算门里补偿**（§3.1 边界）：派单在途尚未物化的窗口，
   结算门会看到「名下无未结算任务」而放行 —— 误判方向是「可能早关」，但该窗口要求
   「上一条角色任务刚 completed、下一条刚派发、探针恰好已并回」三者同时发生。本单未做补偿，
   如父验认为需要，可在 `reevaluation.ts` 侧引入同一份在途占位合并（需动 gateway 层，代价更大）。
4. **R3 分支 ref 未移动**（仍在 9ab91204，被另一 worktree 占用）：若父验要「R3 分支本身指向变基后的提交」，
   需先释放那个 worktree 再 `git rebase --onto d8bc1dab 318f91f5 autopilot/mission-lineage-reeval-r3`；
   本分支的内容与之等价。
