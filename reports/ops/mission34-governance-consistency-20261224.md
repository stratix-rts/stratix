# mission_34 跨仓交付外部归宿关单道 —— 实现 ↔ 文档一致性复查报告

- **角色**：验潮（发版后真机验收角色，纯报告单）
- **日期**：2026-12-24
- **复查对象**：merge `6477b8aa`（10 文件 +813/-8）——「跨仓 worktree 交付外部归宿关单道」
- **复查范围**：`docs/MISSION-GOVERNANCE.md` §「跨仓交付外部归宿关单道（mission_1798093192502_34 · R4）」
  ↔ 实现（`src/core/mission/*`、`src/stratix-gateway/*`、`src/app/services/task-service.ts` 血统块）
- **本单性质**：只写报告，零代码零文档改动；不 push / 不 PR / 不 merge；不碰主检出

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798120775329_77/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1798120775329_77

$ git log --oneline -3
a2041445 chore(lineage): 血统补谱 mission_97——同因，原 settle commit 657b3259 补入血统（缺口单另立）
4a7e69bc chore(lineage): 血统补谱 mission_34 R4——父会话 rebase 后 delivery_merge 并入的是重写链…
93b2f7ab Merge branch 'stratix/task_1798117036118_55'
```

合并提交 `6477b8aa`（Merge: c5187527 1cfcb930）在 HEAD 祖先链上，已随 master 进本工作区。

## 1. 结论摘要

**门禁实现与文档口径基本一致，但审计留痕有一处自相矛盾（硬伤 1 项）。**

- 文档正文声称的判据、双证口径、三条「不放宽既有门」的反例、core 零 IO 纪律、
  三步序（discard → checkpoint → complete）与顺序不可换的理由 —— **逐条在代码里找到落点**，
  26 条核对项里 24 条 ✅、1 条 ⚠️（用例条数）、1 条 ❌（留痕口径冲突）。
- **硬伤 1 项**：gateway 豁免道（`mission-exempt-settle.ts`）在**外部归宿放行**的那次关单留痕里，
  写出了假断言「交付已在基线血统上（探针证实）」——探针明明判的是「未并回」。
  这与文档明写的「不把外部归宿当成『并回 master』（两者语义互斥，审计要能一眼分清）」直接冲突。
  **放行裁决本身没错，错的是写进审计的那句话。**
- 文档「判据与落点（file:line 为准）」的 8 个落点，**8 个里有 7 个行号逐字命中**，1 个差 1 行。
- 测试：受影响范围 **221 套全绿 / 2800 用例全绿**；唯一 1 个失败套件是**与本单无关的既有缺陷**
  （master 上同样坏），已取证。

## 2. 文档条目 ↔ 代码位置对照表

行号 = 本工作区 HEAD（`a2041445`）实测。

### 2.1 判据与落点（core 零 IO 一侧）

| # | 文档声称 | 代码位置（实测） | 判定 |
|---|---|---|---|
| 1 | 血统门 `evaluateMissionDeliveryLineage` 多一个外部归宿读口入参，**缺省问模块级登记处** | `src/core/mission/lineage.ts:172`（函数签名）、`:175`（`externalHome: MissionExternalHomeReader \| null = getMissionExternalHomeReader()`） | ✅ |
| 2 | 读口给出落点 ⇒ 这条交付**不算越线**，落点进 verdict 的 `onExternalHome` | `lineage.ts:220-225`（`readExternalHomeSafe` → `onExternalHome.push(home)` → `continue`）、`:229`（返回含 `onExternalHome`）、`:120`（类型字段 `onExternalHome?`） | ✅ |
| 3 | 没有落点 ⇒ **照旧判越线** | `lineage.ts:226-227`（`violations.push`），未走任何放行分支 | ✅ |
| 4 | `MissionExternalHomeEvidence` 类型 | `settlement.ts:113` | ✅ 行号逐字命中 |
| 5 | `setMissionExternalHomeReader` / `getMissionExternalHomeReader` 模块级登记处 | `settlement.ts:143` / `:148` | ✅ 行号逐字命中 |
| 6 | `readExternalHomeSafe`：读口抛错按「没有外部归宿」处理（fail closed） | `settlement.ts:160`（try/catch → `null`） | ✅ |
| 7 | `isCommitLike`：7..40 位十六进制 | `settlement.ts:177`（`/^[0-9a-f]{7,40}$/i`） | ✅ 行号逐字命中 |
| 8 | `MISSION_EXTERNAL_HOME_CHECKPOINT_PREFIX` | `settlement.ts:189`（值 = `外部归宿：`） | ✅ 行号逐字命中 |
| 9 | `parseMissionExternalHomeCheckpoint`：严格格式解析，认不出就不认 | `settlement.ts:213`（正则 `^外部归宿：\s*task=([^\s]+)\s+repo=([^\s]+)\s+commit=([0-9a-f]{7,40})\s*$`） | ✅ 行号逐字命中 |
| 10 | `createMissionExternalHomeReader`：**纯装配**（废弃台账任务号集合 + world 态编组任务） | `settlement.ts:231` | ✅ 行号逐字命中 |
| 11 | 「core 零 IO 不变 —— 本文件只定义类型 + 登记处 + 纯装配」 | `settlement.ts:52` 唯一 import = `import type { MissionView } from '../types'`（无 fs / 无网络 / 无异步） | ✅ |
| 12 | 血统重评 `decideLineageProbeOutcome` 带 `externalHomes` | `reevaluation.ts:177`（函数）、`:169`（类型字段）、`:187`（`verdict.onExternalHome ?? []`） | ✅ 行号逐字命中 |
| 13 | `describeExternalHomeEvidence` 出审计串（任务 id ↔ 外部仓 ↔ 外部提交） | `reevaluation.ts:242` | ✅ 行号逐字命中 |
| 14 | 关单留痕：关单那一刻把外部归宿落点写进检查点 | `manager.ts:1177`（调用点）、`:1193`（`noteExternalHomeOnClose`） | ✅ 行号逐字命中 |
| 15 | 「终态拒追加检查点 ⇒ 写在关单之前」 | 留痕调用 `manager.ts:1174-1178` 落在 `this.commit(missionId,[{type:'complete'}])` **之前**；`checkpointMission`（`manager.ts:2215+`）走 `appendMissionCheckpoint`，终态 ⇒ `step.error` ⇒ 静默拒绝 | ✅ |
| 16 | 豁免道同源：纯报告豁免的并回重 settle 也认这条出口 | `mission-exempt-settle.ts:136`（取登记处）、`:151`（`readExternalHomeSafe`）、`:153`（入 `externalHomes`）、`:181`/`:188`（进留痕） | ✅ 文档标注「外部归宿读口:136 / 151」逐字命中 |
| 17 | 服务侧装配接 `createMissionExternalHomeReader({ readDiscardedTaskIds, listMissions })` | `task-execution.ts:644`（`setMissionExternalHomeReader(`）、`:645`（`createMissionExternalHomeReader({`）、`:646`（`readDiscardedTaskIds: () => new Set(readDeliveryDiscardsSync(dataDir).records.keys())`）、`:647`（`listMissions: () => deps.store.getState().missions ?? []`） | ⚠️ 文档写 **643**，实测 **644**（差 1 行，见 W2） |
| 18 | 废弃台账读口是 `readDeliveryDiscardsSync`；与异步版**同一份解析器** `parseDeliveryDiscardsLedger` ⇒ 两面不会漂 | `governance.ts:2206`（同步版）、`:2176`（异步版）、`:2129`（解析器，两版共用） | ✅ 文档标注 `readDeliveryDiscardsSync`:2206 逐字命中 |
| 19 | 血统门是**同步**命令，读口不能 await ⇒ 要同步版 | `governance.ts:2206` 返回 `DeliveryDiscardsView`（非 Promise）；`task-execution.ts:646` 同步消费 | ✅ |

### 2.2 「三步序」与「不放宽既有门」的反例

| # | 文档声称 | 代码位置（实测） | 判定 |
|---|---|---|---|
| 20 | ① 宣告作废：`stratix_task_discard_delivery`（task_id + reason；行使身份须是本项目活跃 driver） | 工具定义 `governance.ts:2433`；`inputSchema.required = ['task_id','reason']`；错误码含 `driver_not_active` | ✅ |
| 21 | ① 判据：交付**尚未并回**基线（已并回的没有可废弃的东西，工具会拒） | 同上，工具描述原文「已并回的没有可废弃的东西（本工具拒收）」，`errors` 含 `illegal_transition` | ✅ |
| 22 | ② 写外部归宿检查点：`stratix_mission_checkpoint`（mission_id + note），note 逐字为 `外部归宿：task=… repo=… commit=…` | 工具定义 `src/stratix-gateway/mcp/tools/mission.ts:2614`；写侧格式常量 `settlement.ts:189` 与读侧 `settlement.ts:213` 共用一份 | ✅（写侧＝父会话手写 note，代码侧只提供「读侧共用的一份常量」——文档「写侧与读侧共用同一份格式」在**读侧代码**层面成立，写侧靠人工遵守） |
| 23 | ② 终态（done / cancelled）拒追加 ⇒ 必须在关单**之前**写 | `manager.ts:2215+` `checkpointMission` → `appendMissionCheckpoint` 终态 ⇒ `step.error` ⇒ 静默拒绝 + `illegal-transition` 记账 | ✅ |
| 24 | ③ 关单：`stratix_mission_complete` —— 血统门在关单那一刻读双证 ⇒ 放行 | `manager.ts:1127` `completeMission` → `:1160-1170` 血统门判定 → `:1180` `commit(complete)`；门在 `src/app/services/task-service.ts:4617-4619` 登记（`evaluateMissionDeliveryLineage(evidence, probe)` 不传第三参 ⇒ 走模块级登记处 ⇒ 读口生效） | ✅ |
| 25 | **需求门不绕过**：这条道**只开血统门** | `manager.ts:1140-1158`（`completionGuard` 先判）→ `:1160` 血统门后判 ⇒ 需求门不过 ⇒ 直接 `requirement-gate-not-passed` 拒绝，压根走不到血统门 | ✅（结构性保证 + 用例 ③ 覆盖） |
| 26 | **无证据照拒** / **格式不对照拒** / **读口炸了不放行** / **既有豁免与既有血统逐字不变** | `lineage.ts:213-216`（纯报告豁免先于外部归宿判断，顺序未动）、`settlement.ts:213-222`（格式不符 ⇒ null）、`settlement.ts:171-173`（catch ⇒ null）、`lineage.ts:226`（普通越线照旧 push violations） | ✅ 四条反例逐条落在代码上 |

### 2.3 文档「用例」条数

| # | 文档声称 | 实测 | 判定 |
|---|---|---|---|
| 27 | 用例文件 `src/core/mission/__tests__/mission-external-home.test.ts`（**六条**：合法放行 / 无证据照拒 / 需求门不绕过 / 重评自动关单 / 既有血统回归 / 读口判据） | 文件内 **7 条**用例：① 合法放行 / ② 无证据照拒 / **②b 检查点格式不对 ⇒ 不认** / ③ 需求门不绕过 / ④ 重评自动关单 / ⑤ 既有血统回归 / ⑥ 读口判据 | ⚠️ W1 |

## 3. 测试作证

### 3.1 命令与数字（防静默纪律：nohup 后台化 + 45s 轮询）

```
$ nohup npx jest src/core/mission src/stratix-gateway \
    src/app/__tests__/task-service-delivery-lineage --silent >/tmp/mission34-jest.log 2>&1 &

Test Suites: 1 failed, 1 skipped, 221 passed, 222 of 223 total
Tests:       1 skipped, 2800 passed, 2801 total
Snapshots:   0 total
Time:        71.683 s
```

阶段 1 完成：文档章节通读完毕，26 条文档声称已逐条定位到代码。
阶段 2 完成：受影响测试跑完 —— 221 套全绿 / 2800 用例全绿（1 套失败为既有缺陷，见 3.2）。

### 3.2 本单相关用例全绿

```
PASS src/core/mission/__tests__/mission-external-home.test.ts
  外部归宿（跨仓收割型交付）· 关单出口（@since task_1798116805342_53）
    ✓ ① 合法外部归宿（废弃标记 + 外部归宿检查点）⇒ 关单放行，留痕带外部仓 commit
    ✓ ② 无外部归宿证据的 discard 照样拒（真未收割不许过门）
    ✓ ③ 需求门不被外部归宿绕过（只开血统道）
    ✓ ④ 血统重评：越线留痕在案 + 后来补齐外部归宿证据 ⇒ 受控自动关单（检查点带落点）
    ✓ ⑤ 既有血统回归零删零弱化：纯报告豁免照旧豁免、普通越线照旧拒
    ✓ ⑥ 读口判据：双证才给出口（缺废弃标记 ⇒ 没有外部归宿）
PASS src/app/__tests__/task-service-delivery-lineage.test.ts
```

（②b 用例名与 ⑤ 的子断言在 `--silent` 下未逐条打印，用例数为 7 条，见 2.3。）

### 3.3 唯一失败套件 = 既有缺陷，与本单无关

```
FAIL src/stratix-gateway/api/websocket/world-sync/__tests__/ix-02-downlink-e2e.test.ts
  ● Test suite failed to run
    src/app/services/remote-store/remote-store.ts:65:38 - error TS2307:
    Cannot find module '../../../hud/screens/main-screen-view'
```

取证三条：

1. **合并提交没碰它**：`git show --stat 6477b8aa` 的 10 文件清单里没有 `remote-store.ts`，也没有任何 `hud/` 文件。
2. **模块在本仓已被移出**：`src/hud/` 目录在当前工作区**不存在**；
   `git log --diff-filter=D` 显示它由 `2af89f9f refactor(split): 物理出树 World 面源码——主仓不再跟踪 src/{electron,hud,world}`
   从主仓移出（`git merge-base --is-ancestor 2af89f9f HEAD` = 是祖先）。
   `remote-store.ts` 里留着一条 `import type { WorldSyncStatus } from '../../../hud/screens/main-screen-view'`（type-only，编译期才报）。
3. **master 上同样坏**：`git ls-tree origin/master --name-only src/ | grep -c hud` = **0**，
   而 `origin/master` 上 `ix-02-downlink-e2e.test.ts` 同样存在 ⇒ 这是 master 上的既有断口，不是本单引入的回归。

⇒ 判：**非本单回归**，本单 8 个源文件零牵连。

## 4. 不一致项分级

### 4.1 硬伤（1 项）

#### H1 · 豁免道留痕对「外部归宿放行」写出假断言，与文档「审计要能一眼分清」冲突

- **文档口径**（`docs/MISSION-GOVERNANCE.md` §本节「不做什么」）：
  > 「不把外部归宿当成『并回 master』（**两者语义互斥，审计要能一眼分清**）」
- **代码位置**：`src/stratix-gateway/mcp/tools/mission-exempt-settle.ts`
  - `:132` `const exemptIds: string[] = [];`
  - `:151-155` 外部归宿分支：`home` 命中 ⇒ `externalHomes.push(home)` + `evidence.push({...})` + `continue`
    ⇒ **外部归宿交付进 `externalHomes` / `evidence`，不进 `exemptIds`**（`:166` 只有 `verdict.exempt` 才 push）
  - `:178-180`
    ```ts
    const exemptText = exemptIds.length > 0
      ? `纯报告豁免交付按「已并回」判（…）`
      : '交付已在基线血统上（探针证实）';   // ← 外部归宿走的就是这一支
    ```
  - `:182-190` 拼检查点：`交付血统复核通过（${exemptText}；${evidenceText}${externalHomeText ? '；外部归宿：' + … : ''}），推进 awaiting_review → done`
- **自相矛盾的成句**（外部归宿交付在豁免道放行时）：
  > `纯报告豁免交付并回重评自动关单（触发时机：…）：交付血统复核通过（**交付已在基线血统上（探针证实）**；任务 X 的交付 commit abc123；**外部归宿：任务 X 的交付落在外部仓 stratix-sprites 仓 ea37572**），推进 awaiting_review → done`

  同一句里，探针明明判的是「**未并回**基线血统」（`:151` 那条分支的前提就是 `!verdict.merged`），
  留痕却断言「已在基线血统上（探针证实）」。审计读者按前半句去 origin/master 复算那个 commit 会扑空。
- **影响面**：**仅审计留痕文案**。放行裁决本身正确（这条路径确实按双证放行了外部归宿交付），
  门禁没有被放宽；core 侧两条留痕措辞也正确 ——
  `manager.ts:1203-1207`「外部归宿留痕：…（跨仓收割型交付：**不在本仓 master 血统上**，已收割进外部仓…）」、
  `reevaluation` 路径 `manager.ts:1470-1475`「外部归宿：…」/「已并回 master 血统」二选一。
  缺陷**只在 gateway 豁免道这一条留痕**。
- **建议改法**（本单只报不改）：`exemptText` 在 `externalHomes.length > 0` 时应走第三支
  （如「交付未并回基线，按外部归宿放行」），**不得**出现「在基线血统上」「探针证实」字样。
- **为何算硬伤而不是措辞**：文档把「两者语义互斥、审计要能一眼分清」写成**本节的验收口径**，
  实现把两个互斥语义塞进同一句并给其中一个贴了假证词 —— 这是审计链上的失真，不是排版瑕疵。

### 4.2 措辞（3 项）

#### W1 · 文档用例条数写「六条」，实际 7 条

- 文档：§判据与落点 →「用例：`src/core/mission/__tests__/mission-external-home.test.ts`（**六条**：合法放行 / 无证据照拒 / 需求门不绕过 / 重评自动关单 / 既有血统回归 / 读口判据）」
- 实测：文件内 **7 条**（多出「**②b 检查点格式不对 ⇒ 不认**」，`:164`）。
- 讽刺处：②b 恰好是文档正文「**格式不对照拒**」那条反例的实现，用例存在但清单没列 ⇒
  按文档清单数用例会漏看这条。建议文档改成七条并补上「格式不对」。

#### W2 · 文档行号 `task-execution.ts` 差 1 行

- 文档：「`src/stratix-gateway/service/task-execution.ts` —— 登记处装配:**643**」
- 实测：`setMissionExternalHomeReader(` 在 **644**，`createMissionExternalHomeReader({` 在 **645**。
  （其余 7 个落点的行号逐字命中，见 2.1。）

#### W3 · 审计串文案「外部仓 … 仓 …」重复「仓」字

- `reevaluation.ts:242` `describeExternalHomeEvidence` 产出：
  `任务 ${taskId} 的交付落在外部仓 ${externalRepo} 仓 ${externalCommit}`
  ⇒ 例：`任务 task_x 的交付落在外部仓 stratix-sprites 仓 ea37572`（「外部仓」与「仓」叠字）。
- 文档只说「带外部仓 + 外部提交」，与实现不冲突 ⇒ 属实现侧文案瑕疵，文档口径无误。
  与 H1 同源，建议一并改。

### 4.3 建议（3 项）

#### S1 · 文档只写了读口的 fail closed，漏了另外三道自检

`settlement.ts:160` `readExternalHomeSafe` 实际做四件事：吞异常（fail closed）**＋**
① `evidence.taskId.trim() !== taskId.trim()` ⇒ 不认（防张冠李戴）；
② `externalRepo.trim().length === 0` ⇒ 不认；
③ `!isCommitLike(evidence.externalCommit)` ⇒ 不认。
文档 §判据与落点只写了「读口抛错按『没有外部归宿』处理（fail closed）」。
建议补一句「读口还自检任务号逐字一致 / 仓名非空 / 提交号形状」——审计复核读口时该知道这三条。

#### S2 · 文档没说清「外部归宿检查点写在**哪条**编组任务上都认」

- 文档步骤 ②：`stratix_mission_checkpoint`（mission_id + note），note 逐字为 `外部归宿：task=… repo=… commit=…`，
  写在那条**待关单的编组任务**上。
- 实现 `settlement.ts:231` `createMissionExternalHomeReader`：`deps.listMissions()` 返回**全部**编组任务，
  逐条扫 `mission.checkpoints`，按 `parsed.taskId === wanted` 匹配 ⇒
  **只要任意一条编组任务上有这条格式的检查点点名了该 taskId，就给出口**（比文档的窄读法更宽）。
- 不构成硬伤（更宽但仍是双证：检查点 + 废弃标记缺一不可），但文档建议写明这个范围，
  否则父会话会误以为「必须写在关单那条上」。

#### S3 · 派单文本的源文件清单与实际 merge 不符（事实校正）

- 派单文本列「`src/core/mission/`（lineage / manager / reevaluation / settlement / **failed-delivery-disposition** 等本单改动的 8 个源文件）」。
- 实际 `6477b8aa` 改的 8 个源文件是：
  `core/mission/lineage.ts`、`core/mission/manager.ts`、`core/mission/reevaluation.ts`、`core/mission/settlement.ts`、
  `core/mission/__tests__/mission-external-home.test.ts`、
  `stratix-gateway/mcp/tools/governance.ts`、`stratix-gateway/mcp/tools/mission-exempt-settle.ts`、
  `stratix-gateway/service/task-execution.ts`（外加文档 1 + 报告 1 = 10 文件）。
- `src/core/mission/failed-delivery-disposition.ts` **本单未改动**，全仓 0 处引用外部归宿
  （`grep -c ExternalHome` = 0）⇒ 该文件与本单无关，复查未纳入。

## 5. 结论

- **实现 ↔ 文档一致性**：文档 §「跨仓交付外部归宿关单道」的核心口径 —— 双证才给出口、
  血统门上的一个出口而非新门、只开血统门不绕需求门、core 零 IO、终态拒追加 ⇒ 三步序不可换、
  废弃台账两面共用同一份解析器 —— **在代码里逐条落地，没有发现口径被放宽**。
  26 条核对项：24 ✅ / 1 ⚠️（用例条数）/ 1 ❌（留痕口径冲突）。
- **硬伤 1 项（H1）**：gateway 豁免道留痕把外部归宿放行写成「交付已在基线血统上（探针证实）」，
  与文档「两者语义互斥、审计要能一眼分清」正面冲突。**放行裁决正确，审计文案失真** ——
  建议按 H1 的改法修正 `mission-exempt-settle.ts:178-180` 的 `exemptText` 分支，
  并连带修 W3 的「外部仓 … 仓 …」叠字。
- **测试**：受影响范围 221 套 / 2800 用例全绿；本单 7 条外部归宿用例全绿；
  唯一 1 套失败（`ix-02-downlink-e2e.test.ts`）是 master 上既有的 `src/hud` 出树后 type-only import 断口，
  与本单 8 个源文件零牵连（取证见 3.3）。
- **处置建议**：H1 单独立一张返修单（改 1 处文案，不改门禁）；
  W1/W2 建议随文档小改一起订正；S1/S2/S3 属文档口径补充，可并入同一张治理文档修订单。

> 验收通过 —— 但 H1 建议在真机复跑一次豁免道外部归宿关单后再签收（本次为**静态复查 + 既有单测**，
> 未做真机 MCP 调用的端到端复跑）。

**本单产物**：`reports/ops/mission34-governance-consistency-20261224.md`（唯一写落点）。
零代码零文档改动；未 push / 未 PR / 未 merge；未碰主检出。
