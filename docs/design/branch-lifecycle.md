# 分支生命周期托管设计：任务终态分支三态处置（设计稿）

- 任务号：task_1797608427876_4（mission_1797605240693_4 / P0 / **只出设计稿，不写实现代码**）
- 受派 worker：试锋（dsh）· 2026-12-18
- 状态：**设计稿 —— 未经 owner 确认前不拆实现单**
- 背景：任务终态只回收工作区、分支无退役出口（owner 2026-12-18 22:46 提出）；362 条未合并分支实证机制缺口
- 输入：`reports/ops/unmerged-branch-triage.md`（mission_1797604994863_1，基线 `origin/master = 2aa8e266`，2026-12-18T15:20Z）
- 复核实测：本单开工日对同一批 362 条分支逐条重跑三判据（只读，基线推进后 `origin/master = d5a01c49`），数字见 §6
- 本文约束：禁改 src；禁删任何分支；本设计的任何自动删动作在 owner 放闸前只以 dryRun 清单形态存在

---

## 1. 三态判据（git 命令级）

### 1.0 候选集（gate0，进入三态判定的前置闸）

候选 = 登记册（`<dataDir>/task-workspaces/registry.json`）中满足**全部**条件的条目：

1. `state ∈ {retained, reclaimed}`（reclaimed = 目录已回收但分支仍在的存量主体，实测 636 条）；
2. 任务终态：`getTaskFacts(taskId).status ∈ {completed, failed, cancelled}`（运行期世界态 + 任务账本两侧并集，同一把尺照抄 `retained-workspace-reclaim.ts` 的既有口径，两侧任一说在办就不算终态）；
3. 编组收口同款：`missionPhase` 查得到且非终相 ⇒ 跳过；查不到不拦（现状口径）；
4. 静默期同款：`endedAt + graceMs`（缺省 30 分钟）未过 ⇒ 跳过；
5. `retainExplicit === true` ⇒ 永不进候选（人的明确意图盖过一切，与工作区回收同一条契约）；
6. 分支存在且未被 checkout：

```bash
git show-ref --verify -q "refs/heads/<branch>"          # rc=0 才继续
git worktree list --porcelain | grep -B1 "branch <branch>"  # 有命中 ⇒ 跳过（有人在用）
```

> 实测坑（2026-12-18，本单探针踩到）：本仓 git 下 `git rev-parse -q --verify -- <branch>`
> 对**确实存在**的分支返回 rc=1（`--` 分隔符形态误判）。判据统一用 `show-ref --verify`，
> 不用 `rev-parse -q --verify`。设计稿钉死这条，防实现单复踩。

### 1.1 态一 · 自动删 —— tip 已并入 master（gate1）

```bash
git merge-base --is-ancestor <branch> origin/master    # rc=0 ⇒ 自动删
```

祖先性是数学事实：分支 tip 的全部提交 master 都可达，删除零信息损失。**这是唯一允许无人工参与直接执行的删支判据**。边界补丁：tip 为空对象名（分支指向已失效）⇒ 不删，进登记册标 error（fail-closed）。

### 1.2 态二 · 自动删 —— 被同 mission 更晚轮次取代（gate2，`git cherry` + base_ref 链尾判定）

返修链事实源（两个，都在盘上）：

- 登记册：返修轮次重开时 `delivery-gate-service.ts` / `review-service.ts` 会写**新条目**，`branch = <原分支>-r<N>`、`baseRef = 上一轮 HEAD（roundOneHead）`、`createdAt` 更晚 —— 同一 `taskId` 在登记册里按时间排成链（实测现存 181 条 `-rN` 形态分支条目）；
- 归档账本：`<dataDir>/workspaces/state.json` 的 `archived` 记账（branch 仍记**原分支名**）。

**取代判定算法**（对候选分支 `b`，其登记条目 `e(b)`）：

```text
1. 找后继轮次 succ：
   succ = min{ e' | e'.taskId == e.taskId, e'.createdAt > e.createdAt,
               e'.branch 命中 ^<e.branch>-r[0-9]+$ 或双方同为该任务链的 -rN 形态且 N' > N }
   按 createdAt 升序取最早的一个（直接下一轮）。
2. 找链尾 tail：从 succ 沿同一规则继续向后，直到没有更晚的 -rN 条目，最后一个即 tail。
3. 链尾已并（二选一满足即算，命令级）：
   a. git merge-base --is-ancestor <tail> origin/master        # rc=0
   b. git cherry origin/master <tail> | grep -q '^+' && FAIL   # 无 + 行 = 补丁级全被 master 覆盖
      （cherry 按 patch-id 比，squash/重放过的合并也算「已并」—— 这是它比 is-ancestor 宽的地方）
4. b 判「被取代」⇔ succ 存在 ∧ 链尾已并。两者缺一 ⇒ 不删（fail-closed 进登记册）。
```

原理：返修重开时上一轮工作区整体归档、内容被链尾继承；链尾已进 master ⇒ 非尾轮次的独有内容为空，删支无损。`git cherry` 用 patch-id 而非 SHA 比对，恰好吃得住「链尾被 cherry-pick/重放后并进 master」这类 SHA 不同的并轨。

实测：本单 362 条中 gate2 命中 **0** 条（§6）—— 判据先立住，放闸节奏见 §6.3。

### 1.3 态三 · 进登记册待 triage（gate3）——标签 vs 登记册字段，二选一

**结论：选登记册字段，不用 git 标签。** 理由：

1. **引用空间卫生**：git 标签是真引用，进 `for-each-ref` / `clone` / `pack`。存量 362 条起步、按当前增速每天几十条，标签污染会永久化（标签删起来比分支还容易漏）；登记册已是 sweep 的既定事实源（1145 条），零新增存储机制。
2. **写语义**：triage 桶会变（B 桶人工读完判弃 → C），git 标签的删/改是独立写操作、跨进程竞态；登记册走 `markRegistryReclaimed` 同款的「写前重读 + 原子替换」，单写者安全。
3. **消费方成本**：审计行、weak-model 报告、owner 台账都要读桶；读 JSON 字段比起遍历 git refs 便宜且可分页。

字段见 §3。gate3 的失败语义：任何 git 子进程非零/超时 ⇒ `triageBucket: 'error'`，**绝不自动删**（与 triage 报告的 error 桶同一纪律，本次实测 error=0）。

### 1.4 三态总图

```text
gate0 候选（终态 + 静默期过 + 分支存在 + 未 checkout + 非显式保留）
  ├─ gate1 tip 是 origin/master 祖先 ──────────────► 自动删（态一）
  ├─ gate2 同任务链有后继 ∧ 链尾已并 ──────────────► 自动删（态二）
  └─ 其余 ─────────────────────────────────────────► triageBucket 打标进登记册（态三）
       其中 git 失败 ⇒ triageBucket:'error'（fail-closed，不删）
```

---

## 2. 与返修链及父会话改写的交互边界

### 2.1 父会话手工**合并**链尾分支

场景：链尾 `X-r3` 没走集成管线，父会话手工 `git merge` 进 master。

- 判定路径：`is-ancestor(X-r3, master)` 多半仍为假（merge commit 在 master 上，X-r3 本身不是祖先）；gate2 第 3b 步 `git cherry origin/master X-r3` 无 `+` 行 ⇒ 判「链尾已并」⇒ 前面各轮 `-r1/-r2` 自动删，**正确**。
- 保险丝：手工 merge 只会把链尾内容搬上 master，不会让任何存活轮次的独有内容变多；删非尾轮次永远无损。

### 2.2 父会话在链尾上**续写**（改写活货）—— 反例一（误删反例）

场景：`X-r3` 尚未并入 master，父会话（或人）直接在 `X-r3` 上追加了新提交继续干活。
此时若 gate2 只看「存在更晚轮次」就判取代 ⇒ `X-r1/-r2` 看似可删 —— `X-r1/-r2` 确实可删（内容在 r3 里活着）；
**真正危险的是把算法退化成「链尾存在即可删全链」：链尾自身若被同样逻辑处理，唯一活货就没了。**

防误删闸门（钉进判据）：gate2 的自动删对象**只有非尾轮次**；链尾自身的去留只认 gate1 / 人工 triage，且 gate2 必须「链尾已并」成立才动手。链尾未并 ⇒ 链上任何分支都不走 gate2 自动删，全体进登记册。

### 2.3 父会话 rebase / 强推 base_ref 指向的父任务分支 —— 反例二（旧尺误判反例）

场景：分层派单里子任务 `baseRef` 指向父任务分支；父分支被手工 rebase 后强推，`baseCommit` 失锚。

- 本设计免疫的原因：三判据全部锚 **origin/master**（gate1 的 is-ancestor、gate2 的 cherry、gate3 的 triage diff 都对 master 打），不锚 `baseRef` / `baseCommit`；父分支改写不影响任何一步。
- 反例：既有的 merged 判据 `git rev-list --count <baseCommit>..<branchTip> == 0`（探针旧尺）在 baseCommit 失锚后要么报错、要么把「共享历史已断」算成 0 ⇒ **误判已并 ⇒ 误删**。本设计不使用该尺；实现单落地时必须移除对它的任何残留调用。

### 2.4 链尾分支被手工删掉

后继轮次分支不存在 ⇒ gate2 第 1/2 步找不到 succ/tail ⇒ 该分支**不判取代**，进登记册（fail-closed）。宁可漏删（挂一条待 triage），不可在证据缺失时删支。

### 2.5 归档工作区与分支的关系

返修归档只 `worktree move` 目录、登记条目改 `directory`，**分支字段不动**（`archiveReworkWorkspace` 现状）；链上每个 `-rN` 分支都仍被它那轮的归档工作区 checkout 着。gate0 的「未 checkout」闸天然把这些分支拦在候选外，直到对应归档工作区本身被回收。**含义：分支清扫的候选量跟着工作区回收走，不会抢在归档目录存活期内删支。**

---

## 3. 登记册 schema 与审计行格式

### 3.1 存储位置结论：复用现有登记册，不建新表

`<dataDir>/task-workspaces/registry.json`（`RegistryFile version 1`）直接扩字段。理由：

- 单一事实源：sweep / 门禁 / 评审都在读写它，新表意味着第三个真相源和对账成本；
- 原子写先例：`markRegistryReclaimed` 的「写前重读 + 临时文件 + rename」直接复用；
- 版本兼容：现有条目字段全 optional（`retainExplicit` 先例），新字段全 optional ⇒ 不 bump version，老条目视为「未 triage」。

### 3.2 新增字段（全部 optional，挂在 `TaskWorkspaceRegistryEntry`）

| 字段 | 类型 | 写入方 | 语义 |
|---|---|---|---|
| `triageBucket` | `'A' \| 'B' \| 'C' \| 'error'` | sweep（gate3 自动）或人工 triage | A 可删 / B 有货 / C 废弃；error = git 失败 fail-closed |
| `triageAt` | ISO8601 | 同上 | 打标时刻 |
| `triageBy` | `'sweep-auto' \| 'manual'` | 同上 | 来源 |
| `triageReason` | string | 同上 | 一句话依据（cherry ± 摘要 / diff stat 摘要） |
| `triageEvidencePath` | string? | sweep | B/C 桶 diff 摘要文件（`task-artifacts/<taskId>/branch-triage.txt`） |
| `branchDeletedAt` | ISO8601? | sweep | 分支实际删除时刻（态一/态二执行后写） |
| `branchDeleteReason` | `'merged_to_master' \| 'superseded_by_chain_tail'`? | sweep | 对应 gate1 / gate2 |

复用既有字段：`branchDeleted?: boolean`（`task_1797157995728_13` 已存在）继续作布尔标记，新字段只补时刻与原因，不重复造语义。桶会变（B → C）：人工复判直接覆盖 `triageBucket/At/Reason`，旧值只在审计行里留痕。

### 3.3 审计行格式

**落现有 `workspace-reclaim-audit.jsonl`**（不另开文件）：分支清扫是回收 sweep 的同轮产物，运维一次 `tail` 全见；文件已按「一行一动作 JSON」运转，追加新 `action` 即可。样例（三行分别是态一、态二、态三）：

```json
{"version":1,"at":"2026-12-19T02:30:11.000Z","taskId":"task_1797160510730_1","action":"delete_branch","reason":"merged_to_master","branch":"stratix/task_1797158869514_18","tip":"a1b2c3d4","originMaster":"d5a01c49","bucket":"A","branchDeleted":true}
{"version":1,"at":"2026-12-19T02:30:12.000Z","taskId":"task_1796384396268_7","action":"delete_branch","reason":"superseded_by_chain_tail","branch":"autopilot/task-189-dispatch-schema-r2","tailBranch":"autopilot/task-189-dispatch-schema-r4","tailProof":"cherry_no_plus","bucket":"A","branchDeleted":true}
{"version":1,"at":"2026-12-19T02:30:13.000Z","taskId":"task_1797162392558_1","action":"tag_branch_triage","reason":"cherry_3_plus","branch":"stratix/task_1797162392558_1","bucket":"B","triageBy":"sweep-auto","detail":"3 files changed, 10348 insertions(+), 192 deletions(-)"}
```

纪律：`branchDeleted` 如实写 true/false；gate2 行必须带 `tailBranch` + `tailProof`（证据可查）；审计追加失败不阻断删支主流程但记 failed（与回收侧 no-throw 纪律一致）。

---

## 4. 回收 sweep 接入点（含熔断/护栏）

### 4.1 挂载位置：`sweepRetainedWorkspaces` 内部的独立第三段

文件 `src/stratix-gateway/service/retained-workspace-reclaim.ts`。现状三段：① 主循环（判据 → capture → 删盘 → 审计）→ ② `converged` 登记收敛 → ③ 汇总日志。分支清扫作为**第三段**插在 ② 与 ③ 之间：

```text
sweepRetainedWorkspaces()
  ├─ ① 工作区回收主循环（现状不动）
  ├─ ② workspace_missing 登记收敛（现状不动）
  ├─ ②-b 分支清扫 sweepTerminalBranches()        ← 新增挂载点
  └─ ③ 汇总日志 + 返回 report（扩展 branchSwept 段）
```

**为什么不是「每回收一条就顺手判它的分支」**：分支三态的候选不止本轮删盘的那批 —— retained 但静默期未过 / `evidence_missing` 的工作区，其分支同样可能 tip 已并入 master（gate1 与工作区回收判据无关）；挂在每条之后会把清扫范围窄化成「本轮删盘的」，362 条存量永远清不到。独立成段、对全登记册跑一遍，才能一次修存量。

**为什么共享同一轮而不另起定时器**：开机 + 30 分钟周期、`running` 不重叠闸、dryRun 开关、日志口、审计文件全部复用现状机制；`createRetainedWorkspaceReclaimer` 与 `boot.ts` ②-b-2 的挂载**零改动**（实现单只动 `retained-workspace-reclaim.ts` + 测试）。

### 4.2 报告与计数

`RetainedWorkspaceReclaimReport` 扩展：

```ts
readonly branchSwept: {
  readonly scanned: number;          // gate0 通过的候选数
  readonly deleted: number;          // 态一 + 态二 实删
  readonly tagged: number;           // 态三打标
  readonly skippedByReason: Readonly<Record<string, number>>;
  readonly limitReached: boolean;
  readonly trippedCircuitBreaker: boolean;
};
```

日志一行：`[workspace-reclaim] 分支清扫：考察 N，自动删 X（已并 A / 链尾取代 B），打标 Y，跳过 Z（原因分布），失败 F`。

### 4.3 熔断 / 护栏语义（缺省全关闸，owner 放闸才开删）

1. **dryRun 贯穿**：分支清扫随顶层 `dryRun` 走，且**首上线必须先以 dryRun 跑满一轮**、delete 清单人工核过才允许 execute；设计稿期间永远 dryRun。
2. **单轮上限**：`DEFAULT_BRANCH_SWEEP_LIMIT = 200`，独立于工作区回收的 200 计数，超出的留下一轮（机制幂等）。
3. **熔断**：单轮 git 失败率 `failed / scanned > 20%` ⇒ 立即中止本轮分支清扫（已判未执的 delete 一并放弃），下一轮再试；**连续 3 轮熔断 ⇒ 自动降级 tag-only**（只打标不删）直至人工复位 —— 防 git 环境劣化时连环误删。
4. **形态白名单**：分支名必须命中 `^stratix/task_[0-9_]+(-r[0-9]+)?$` 或 `^autopilot/`，形态外（人建的 master / release / feature）**永不进候选**，哪怕 tip 是 master 祖先。
5. **checkout 闸**：`git worktree list --porcelain` 显示被任一工作区占用的分支跳过（含返修归档目录，见 §2.5）。
6. **显式保留豁免**：`retainExplicit === true` 的条目分支不自动删（同工作区契约）。
7. **fail-closed**：git 非零 / 超时（复用 `gitTimeoutMs`，缺省 10s）⇒ error 桶，不删。

---

## 5. 拆仓后两仓适配（服务端仓 / World 仓）

拆仓布局（`docs/repo-split/cross-repo-report.md` 实测）：server 仓留守原仓（切片 1250 文件），Stratix World 仓承接 UI / HUD / Electron / 画布（切片 607 文件），契约走 `@stratix/contracts` tarball 双消费。差异点：

1. **机制归属**：gateway / sweep / 登记册全在 server 仓侧 ⇒ 本设计主体（判据、sweep 接入、审计）只落 server 仓，World 仓**不自建第二套**。判据纯函数 + IO 薄适配抽成共享包 `@stratix/workspace-lifecycle`（与 contracts 同款 `file:` tarball 消费路径），两仓各自实例化自己的 sweep —— 判据一份，实例两份。
2. **登记册每仓一份**：拆仓后任务 worktree 从各自仓开出，`<dataDir>/task-workspaces/registry.json` 按 dataDir 天然分仓，无需合并视图；审计行同理各落各的 dataDir。
3. **基线 ref 本地化**：判据里的 `origin/master` 一律指**本仓** origin/master，禁止硬编码仓 URL 或跨仓取基线 —— 两仓 master 前进节奏不同，跨仓锚定必然误判。
4. **返修链不跨仓**：同一任务的 `-rN` 链在同一仓（worktree 同源）；gate2 的「同 taskId」作用域 = 本仓登记册，天然局部。同 mission 派 server 单 + world 单的情形，两支互不为对方链的 successor。
5. **分支命名空间共用**：两仓分支名同出 autopilot 派单（`stratix/task_*` / `autopilot/*`），形态白名单（§4.3-4）两仓同款复用。
6. **triage 带宽预算**：World 仓产物大头是取证文件（triage 报告里 `reports/ui-ab`、`reports/perf` 大分支全是 UI 线），B/C 桶占比预计显著高于 server 仓 ⇒ World 仓的人工 triage 带宽单独预算，不按仓均摊。
7. **contracts 包不收编**：本设计任何代码不进 `@stratix/contracts`（契约面不膨胀），判据放 workspace-lifecycle 共享包。

---

## 6. 占比回填与自动删阈值的安全余量

### 6.1 基线数字（静态报告，`origin/master = 2aa8e266`，2026-12-18T15:20Z）

| 桶 | 条数 | 占比 | 判据 |
|---|---:|---:|---|
| A 可删（cherry 全 `-`） | 238 | 65.7% | `git cherry origin/master <b>` 无 `+` |
| B 有货 | 74 | 20.4% | cherry 有 `+`（8 completed / 66 failed） |
| C 废弃 | 50 | 13.8% | 终态 failed/cancelled ∧ 空 diff |
| error | 0 | 0% | fail-closed |
| 合计 | 362 | 100% | 候选 424 = merged 62 + unmerged 362 |

### 6.2 本单开工复核实测（同 362 条，只读探针，`origin/master = d5a01c49`）

| 判定 | 条数 | 占比 | 明细 |
|---|---:|---:|---|
| gate1 已并 ⇒ 自动删 | **262** | 72.4% | A 212 + C 50（C 桶全军覆没式命中：空 diff 支 tip 已成 master 祖先） |
| gate2 链尾取代 ⇒ 自动删 | **0** | 0% | 无同任务后继轮次命中的正样本 |
| 进登记册待 triage | **100** | 27.6% | A 26 + B 74（B 桶原封全在；A 桶衰减 26 条） |
| 分支缺失 / 登记无条目 / error | 0 | 0% | 362 条全部可判 |

对账：212+26=238（A）、74（B）、50（C），与静态报告逐桶吻合。**衰减差**：基线后 master 前进（2aa8e266 → d5a01c49），50 条 C 与 162 条空 diff A 升格为 gate1 直接删；剩 26 条 A 是「cherry 曾全 `-` 但 tip 非祖先」——基线时点被 patch-id 覆盖、master 前进后需重 triage。结论：**triage 结论不是常量，占比必须随 sweep 实时重算，静态报告只当先验**。

### 6.3 自动删阈值的安全余量论证

1. **gate1 无需余量**：祖先性是数学事实，误删不存在；配的存在性 + checkout + 白名单三闸防的是「删错分支名」，不是「删错内容」。
2. **gate2 首版不放闸**：本单实测命中 0/362，**没有正样本就没有安全证据**。裁定：gate2 与 gate3 同批先走 dryRun 清单人工核；累积 ≥30 条正样本且分层抽 20 条人工复核零误删后，才提级自动删。安全余量 = 「自动删只信 gate1；gate2 用 dryRun 采样到 0 误删再放闸」，阈值不是拍出来的数字，是一条可验收的提级流程。
3. **人工带宽**：进登记册 100/362 = 27.6%（其中 B 74 条是稳定下界 —— 与 master 前进无关，cherry `+` 不会消失）。按 triage 报告的抽样速度，一人一轮可核完；建议登记册桶超过 300 条时触发专项 triage 单。
4. **结论有效期 ≤ 7 天**：实测 master 一天内吃掉 112 条（65.7% → 72.4% 的自动删占比漂移）；超期桶一律重跑三判据，不缓存、不信任旧桶。
5. **C 判据退役**：C 桶 50 条已全部被 gate1 覆盖（空 diff 支必然先变 master 祖先）——C 判据（终态 failed ∧ 空 diff）不再单列自动删通道，只作 gate3 打标的参考特征，防两把尺打架。

---

## 验收对照

| 任务验收项 | 本文章节 |
|---|---|
| 三态判据 git 命令级 + cherry/base_ref 链算法 + 标签二选一 | §1（含 1.3 结论：登记册字段） |
| 返修链/父会话改写交互边界 + 反例各一 | §2.2（链尾续写反例）、§2.3（baseRef 改写旧尺误判反例） |
| 登记册 schema + 存储位置结论 + 审计行样例 | §3 |
| sweep 接入点 + 熔断/护栏语义 | §4 |
| 拆仓后两仓适配差异点 | §5 |
| A/B/C 占比回填 + 安全余量论证 | §6 |

*设计稿完 · 未拆实现单 · 未删任何分支 · 未改 src。*
