# 分支清扫 gate0 · 真机干跑清单（task_1797616329967_24）

- 任务号：`task_1797616329967_24`（mission_1797616325474_24 / P2 · 分支清扫 gate0 落地 · R2 续作）
- 受派 worker：验潮（openclaw 通道 · 发版后真机验收角色）
- 干跑时刻：**2026-12-18T17:58:52Z**（本地 2026-12-19 01:58:52 CST）
- 基线：`origin/master = 4fc746daa972a51ece107313e83fa349c552c0c7`
  （**本地 ref 与远端一致**：`git ls-remote origin refs/heads/master` 同为 `4fc746da`，**未 fetch**，只用现成 ref）
- 闸形态：**dryRun=true + deleteBranches=false + gate2Enabled=false ⇒ 只出清单，一个分支都没删**
- 设计稿：`docs/design/branch-lifecycle.md`（§1 判据 / §3 登记册 / §4 挂载与熔断）

---

## 0. 开工现场（原样贴出）

```console
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797616329967_24/worktree
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797616329967_24/worktree
stratix/task_1797616329967_24
```

承接首轮：先 `git merge stratix/task_1797614876281_11`（head `62304b26`，4 文件），再逐节审计设计稿
§1/§3/§4 对照实现（审计结论见 §4）。开工时本分支 HEAD = `4fc746da`，合并后 `3f7eceff`，本轮改动提交 `8282adf8`。

---

## 1. 一句话结论

**候选 356 条**：gate1（tip 已是 `origin/master` 祖先）**143 条** + gate2（同链更晚轮次取代）**13 条**
+ 进登记册待 triage **200 条**（A 桶 67 / B 桶 133 / C 桶 0 / error 桶 0）。
**删支闸缺省全关 ⇒ 实删 0 条、登记册零改写、审计零追加、熔断未触发。**
另有 774 条被 gate0 挡在候选外（488 条 `retainExplicit` 显式保留、277 条分支已不存在、5 条形态不合白名单、4 条静默期未过）。

---

## 2. 干跑口径（数据来源与只读纪律）

| 项 | 口径 | 说明 |
|---|---|---|
| 登记册 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/registry.json` 的**逐字节副本**（58,788,750 字节） | 拷到临时 dataDir `/tmp/task_1797616329967_24/dryrun-data` ⇒ **生产 dataDir 零写入**（登记册 / 审计文件 / 熔断状态文件都不碰） |
| git 事实 | 真实源检出 `/home/hotjp/Work/stratix-autopilot` | 只读 git 命令（`for-each-ref` / `branch --merged` / `cherry` / `diff` / `merge-base`） |
| 任务相位 | 活着的 `127.0.0.1:7724` service 的 **只读 MCP 面**（`stratix_task_list` 逐副本 × 逐视图翻页） | 1183 条：completed 692 / failed 468 / cancelled 21 / running 2；与只读 SQLite 账本 `character_tasks` 的 status 分布**逐项一致** |
| 编组相位 | `stratix_world_snapshot`（只读面）+ 只读 SQLite 补 `mission_id` | 100 条编组：done 42 / cancelled 47 / draft 5 / pending 4 / running 2（名册每副本 100 条上限 ⇒ 更老的编组查不到 ⇒ 按设计稿 §1.0-3「查不到不拦」不当作拦路虎） |
| 运行中的 service | `stratix-autopilot.service`（PID 192429，commit `1928d2b4`，00:53 起） | **未重启、未改配置、未停启**；只经只读 MCP 面取事实 |

**为什么不用 `stratix_mission_status` 取编组相位**：该工具带「血统惰性重评」副作用（读一次可能把待复核编组受控关单），
与「不碰运行实例」冲突 ⇒ 改用明确标注「只读，不改变任何状态」的 `stratix_world_snapshot`。

### 只读纪律自检（逐条核过）

- 删支清单里的分支**抽查 8 条，全部仍在**（`git rev-parse --verify` 全过）⇒ 未删任何分支；
- 生产 dataDir 下**没有** `branch-sweep-state.json`（熔断状态文件只可能落在临时 dataDir）⇒ 生产目录零写入；
- 临时 dataDir 下**只有登记册副本**，无审计文件、无产物目录 ⇒ dry-run 路径确实不落盘（`registryUpdated=false`）；
- 未 fetch、未改任何 ref、未 `git push`、未开 PR、未 merge、未写主检出工作树。

---

## 3. 干跑结果

### 3.1 计数

| 项 | 缺省单轮（上限 200） | 全量（上限放大，看完整库存） |
|---|---:|---:|
| gate0 候选（scanned） | **200** | **356** |
| gate1（tip 已是 master 祖先） | 37 | **143** |
| gate2（同链更晚轮次取代） | 11 | **13** |
| gate3 打标合计 | 152 | **200** |
| └ A 桶（cherry 无 `+` 行，tip 非祖先） | 52 | **67** |
| └ B 桶（cherry 有 `+` 行 ⇒ 有货） | 100 | **133** |
| └ C 桶（终态 failed/cancelled ∧ 空 diff） | 0 | **0** |
| └ error 桶（git 失败 fail-closed） | 0 | **0** |
| 实删分支 | **0** | **0** |
| 登记册改写 | **false** | **false** |
| 触单轮上限 | true（156 条留给下一轮） | false |
| 熔断 | false | false |

> 单轮上限 200（设计稿 §4.3-2）是**分批机制**，不改变候选口径 ⇒ 两栏相加自洽：
> 缺省轮 200 + 留给下一轮 156 = 356 ✓。

### 3.2 跳过原因分布（gate0 把谁挡在候选外）

| 原因 | 条数 | 口径 |
|---|---:|---|
| `retain_explicit` | **488** | `retainExplicit === true` ⇒ 永不进候选（设计稿 §1.0-5） |
| `branch_missing` | **277** | 分支已不存在（含 2026-12-19 批量删支单删掉的 268 条） |
| `branch_form_not_allowed` | 5 | 形态不在白名单（`^stratix/task_[0-9_]+(-r[0-9]+)?$` / `^autopilot/`） |
| `not_settled_yet` | 4 | 静默期 30 分钟未过 |
| 合计 | **774** | 1130 在口径内 − 774 = 356 候选 ✓ |

> **提请 owner 注意**：`retain_explicit` 挡掉 488 条（占在口径内条目的 43%）。这批条目的工作区在
> 2026-12-19 批量回收单里是被 `honorExplicitRetain=false` 口径**强制回收**的（该单为运维放行）；
> 分支清扫按设计稿 §1.0-5 仍然尊重显式保留 ⇒ 两者口径**不一致**。要不要让分支侧与工作区侧对齐，
> 是 owner 的口径决策，本单**照设计稿执行、不擅自放闸**。

### 3.3 逐条一行证据抽样（20 条，覆盖四个处置）

判据命令级（设计稿 §1.1 / §1.2 / §1.3）：
`git rev-parse --verify refs/heads/<b>`（tip）· `git merge-base --is-ancestor <b> origin/master`（祖先性）·
`git cherry origin/master <b>`（补丁级）· `git diff origin/master...<b> --stat`（三点 diff）。

**gate1（tip 已是 master 祖先 ⇒ 自动删清单；闸关 ⇒ 未删）**

| taskId | 分支 | 处置 | tip | cherry | 祖先 | diff | 任务终态 |
|---|---|---|---|---|---|---|---|
| task_1796437099025_1 | `autopilot/final-master-smoke-e88185c6` | gate1 | e88185c6e | 0+/0- | 是 | 0 文件 +0/-0 | completed |
| task_1796439698945_1 | `autopilot/final-master-smoke-5fe46572` | gate1 | 5fe46572e | 0+/0- | 是 | 0 文件 +0/-0 | completed |
| task_1796562178525_4 | `autopilot/task-214-04-second-wing` | gate1 | eb6890d73 | 0+/0- | 是 | 0 文件 +0/-0 | failed |
| task_1796562385633_7 | `autopilot/task-210-03-01-personality-logic` | gate1 | 7f0722e98 | 0+/0- | 是 | 0 文件 +0/-0 | failed |
| task_1796563690172_12 | `autopilot/task-210-03-01-personality-logic-r2` | gate1 | b4458d764 | 0+/0- | 是 | 0 文件 +0/-0 | completed |
| task_1796562406690_9 | `autopilot/task-214-04-openclaw-wing` | gate1 | f3fbc4a1b | 0+/0- | 是 | 0 文件 +0/-0 | completed |

**gate2（同链更晚轮次取代 ⇒ 自动删清单；闸恒关 ⇒ 未删）**

| taskId | 分支 | 处置 | tip | cherry | 祖先 | diff | 任务终态 |
|---|---|---|---|---|---|---|---|
| task_1796484795122_8 | `autopilot/task-218-cc-kimi` | gate2 | b0a30745d | 0+/1- | 否 | 5 文件 +140/-0 | completed |
| task_1796484795142_10 | `autopilot/task-218-cc-minimax` | gate2 | d46e344da | 0+/1- | 否 | 5 文件 +157/-0 | completed |
| task_1796583349056_6 | `autopilot/task-231-board-progressive-disclosure` | gate2 | 725037f50 | 0+/1- | 否 | 5 文件 +456/-43 | failed |
| task_1796584654243_1 | `autopilot/task-231-board-progressive-disclosure-r2` | gate2 | d14d211c2 | 0+/2- | 否 | 5 文件 +628/-47 | completed |
| task_1796593351704_18 | `autopilot/task-254-01-character-model` | gate2 | ad48c95e4 | 0+/1- | 否 | 10 文件 +1554/-13 | failed |
| task_1796595161563_27 | `autopilot/task-254-01-character-model-r2` | gate2 | b20314363 | 0+/2- | 否 | 14 文件 +1811/-13 | completed |

**gate3 · A 桶（cherry 无 `+` 行但 tip 非祖先 ⇒ 进登记册待 triage）**

| taskId | 分支 | 处置 | tip | cherry | 祖先 | diff | 任务终态 |
|---|---|---|---|---|---|---|---|
| task_1796484795075_4 | `autopilot/task-218-official-kimi` | A | 8a90ad853 | 0+/1- | 否 | 5 文件 +113/-0 | completed |
| task_1796484795112_6 | `autopilot/task-218-official-glm` | A | 8ff444dd4 | 0+/1- | 否 | 5 文件 +96/-0 | completed |
| task_1796484795148_12 | `autopilot/task-218-official-minimax` | A | 286cdd09d | 0+/1- | 否 | 5 文件 +114/-0 | completed |
| task_1796484795154_14 | `autopilot/task-218-cc-glm` | A | 85d990dc7 | 0+/1- | 否 | 5 文件 +171/-0 | completed |

**gate3 · B 桶（cherry 有 `+` 行 ⇒ 有货 ⇒ 进登记册待 triage）**

| taskId | 分支 | 处置 | tip | cherry | 祖先 | diff | 任务终态 |
|---|---|---|---|---|---|---|---|
| task_1796384134107_4 | `autopilot/task-189-dispatch-schema` | B | 67062f308 | 1+/0- | 否 | 1 文件 +106/-0 | failed |
| task_1796384396268_7 | `autopilot/task-189-dispatch-schema-r2` | B | 40a6c6e59 | 2+/0- | 否 | 2 文件 +449/-0 | completed |
| task_1796386133801_1 | `autopilot/task-189-postmerge-validation` | B | 33efe338e | 1+/0- | 否 | 2 文件 +0/-0 | completed |
| task_1796393238448_4 | `autopilot/task-191-governance-m2` | B | a7b6a6ec2 | 1+/0- | 否 | 15 文件 +879/-22 | failed |

> C 桶 **0 条** ⇒ 不是判据失效，是**C 判据已退役**（设计稿 §6.3-5）：「C 桶已全部被 gate1 覆盖」。
> 本次实测：按 triage 口径能判出 C 的 **42 条，100% 落在 gate1**（详见 §4.3 交叉表）⇒ gate1 先命中，
> C 分支永远轮不到 ⇒ 桶计数 0。

---

## 4. 与既有口径对照

### 4.1 对 `reports/ops/branch-deletion-run.md` §3

那份报告的 §3 表（基线 `origin/master = 1928d2b4`）：

| 项 | §3 口径（triage 工具 · 总体 362） | 本单干跑（总体 356 候选） |
|---|---|---|
| A（cherry 无 `+` 行） | 222 | 181 |
| B（cherry 有 `+` 行） | 68 | 133 |
| C（终态 ∧ 空 diff） | 46 | 42 |
| error | 0 | 0 |
| 合计 | 362 | 356 |

**三处差异，逐条说清**：

1. **总体不同（362 vs 356）**：§3 的 362 是 triage 报告在审计时点抓的**未合并分支快照总体**（且 §3 自己写了
   「删除范围仍限定在审计的 362 条授权总体，不外扩到登记册全量」）；本单的总体是**登记册在清扫口径内的
   1130 条经 gate0 过滤后的候选**。两者不是同一个总体，**不可逐条对账**。
2. **A/B/C 口径不同**：§3 用的是 **triage 工具口径**（A = cherry 无 `+` 行；C = 终态 failed/cancelled ∧ 空 diff）；
   本单的主口径是**设计稿三桶**（gate1 = tip 已是 `origin/master` 祖先）。把同一批 356 条候选**换回 triage 口径**
   重算，得 A 181 / B 133 / C 42 ⇒ **error 桶 0、翻桶可核**（§4.2 交叉表）。
3. **基线不同**：§3 的 `1928d2b4` vs 本单的 `4fc746da`（master 已前进）。按设计稿 §6.2 的实测结论，
   **master 前进会把空 diff 支从 triage 桶升格成 gate1** ⇒ 桶分布本就会随基线漂移，静态报告只当先验。

### 4.2 交叉表：同一批 356 条候选，两套口径并排

| 本单处置 | 条数 | triage 口径下的归类 | 说明 |
|---|---:|---|---|
| gate1（is-ancestor） | **143** | 其中 cherry 无 `+` 行的 **143** 条 ⇒ A/C 桶内 | 本次实测 is-ancestor 与 cherry-A 的差集 = **0**（cherry 有 `+` 但 tip 已是祖先的 0 条） |
| gate2（链尾取代） | **13** | 全部落在 cherry 无 `+` 行那 181 条里（0+/1-、0+/2- …） | 链尾已并 ⇒ 非尾轮次内容已被覆盖 |
| gate3 · A 桶 | **67** | cherry 无 `+` 行但 tip 非祖先（80 = 13 gate2 + 67） | 设计稿 §6.2 同款：「cherry 曾全 `-` 但 tip 非祖先」 |
| gate3 · B 桶 | **133** | cherry 有 `+` 行 | 与 triage 口径 B **逐条相等**（133 = 133） |
| gate3 · C 桶 | **0** | triage 口径能判出 C 的 **42 条 100% 落在 gate1** | C 判据退役（§6.3-5） |
| error | **0** | 0 | 无 git 失败 ⇒ 未触发熔断（失败率 0/356 ≤ 20%） |

**对账自洽**：143 + 13 + 67 + 133 + 0 + 0 = **356** ✓；triage 口径 A 181 = 143 + 13 + 67 − 42(C)，
B 133 一致，C 42 全部被 gate1 吸收 ⇒ **两套口径的数字能互相还原，没有对不上的地方**。

### 4.3 与设计稿 §6.2 的对照

设计稿 §6.2 在基线 `d5a01c49` 上实测 362 条：gate1 262（A 212 + C 50）/ gate2 **0** / 进 triage 100（A 26 + B 74）。
本单在基线 `4fc746da` 上实测 356 条候选：gate1 **143** / gate2 **13** / triage **200**（A 67 + B 133 + C 0）。

- gate1 占比从 262/362（72.4%）降到 143/356（40.2%）：总体不同（登记册全量 vs 未合并快照）+ 基线不同 + 本单候选里
  含大量「已并但 cherry 口径有差异」的分支，两套口径不可直接比百分比；
- gate2 从 **0** 变成 **13**：**这不是判据变宽了，是判据从「恒 0」修成了「能判」**（见 §4.4 的认链口径修正）。
  设计稿 §6.3-2 要求的「累积 ≥30 条正样本」现在有了进展（13 条），闸**仍然关着**。

### 4.4 承接审计发现的真机口径修正（gate2 认链）

设计稿 §1.2 的 succ 规则写的是「`e'.taskId == e.taskId`」，但**真机登记册里每个返修轮次各持自己的 taskId**：

- 实测：181 条 `-rN` 形态条目，**0 条**与另一轮共用 taskId（每轮的 taskId 都不同，例如
  `autopilot/task-191-governance-m2-r2` = `task_1796395054993_7`、`-r3` = `task_1796395463057_10`）；
- ⇒ 按「同 taskId」认链时 **gate2 永远命中 0 条**，判据形同虚设（首轮承接实现就是这个口径）。

本轮改按设计稿 §1.2 的**第二个分支**（「双方同为该任务链的 `-rN` 形态且 N' > N」）+ **血缘证据**认链：
后一轮必须**开在前一轮之上**（`baseRef` 指向上一轮分支 **或** `baseCommit` 等于上一轮 `headCommit`）才认作链上后继；
**没有血缘证据就不认**（fail-closed：宁可漏判，不误删）。同 taskId 那一臂**原样保留**（设计稿字面臂不动）。

真机证据（逐条血缘链，链尾**没有**被列进删支清单 ⇒ 符合设计稿 §2.2 反例一）：

| 链 | 血缘 | 处置 |
|---|---|---|
| `autopilot/task-231-board-progressive-disclosure` → `-r2` → `-r3` | r2.baseCommit == r1.headCommit；r3.baseCommit == r2.headCommit | r1 **gate2**、r2 **gate2**、r3（链尾）**gate3** |
| `autopilot/task-254-01-character-model` → `-r2` → `-r3` → `-r4` | 逐轮 baseCommit == 上一轮 headCommit | r1/r2/r3 **gate2**、r4（链尾）**gate3** |
| `autopilot/mission-223-s5-queued-badge` → `-r2` → `-r3` | r2.baseCommit == r1.headCommit | r1 **gate1**（tip 已是祖先）、r2 **gate2**、r3（链尾）**gate3** |

**这 13 条 gate2 全部处于「闸关 ⇒ 只出清单、未删」状态**，一个分支都没动。

---

## 5. 遗留与建议（交父会话 / owner）

1. **设计稿 §1.2 的 `e'.taskId == e.taskId` 条件与真机登记册结构不符**（每轮各持不同 taskId）。
   本单按该条的第二个分支 + 血缘证据实现并在 §4.4 留痕；**设计稿本身未改**（owner 的 SPEC，本单不擅改）。
   ⇒ 建议 owner 抽空把 §1.2 的措辞改成「同一任务链（分支基名 + `-rN` 轮次）+ 血缘证据」，避免下一个实现单再踩。
2. **gate2 闸仍关**（设计稿 §6.3-2）：本单只把判据修到「能判」，**没有放闸**；要提级自动删仍需
   「≥30 条正样本 + 分层抽 20 条人工复核零误删」。现在有 13 条正样本可作抽样池（§3.3 的 6 条 + 报告附录）。
3. **488 条 `retainExplicit` 条目**：工作区侧已被运维口径强制回收，分支侧仍受显式保留豁免 ⇒
   两侧口径不一致，是否对齐请 owner 定（见 §3.2 的说明）。
4. **`branch_missing` 277 条**：分支已不存在（批量删支单删掉 268 条 + 手工删的）⇒ 这批条目在登记册里是纯垃圾，
   可考虑单开一条「登记册收敛」清理单（**本单未做**，属其它单范围）。
5. **删支闸放开后的执行语义提醒**：`deleteBranch`（复用工作区回收侧的同一把尺）先 `git branch -d`、
   失败再 `-D`；`-d` 判的是「已并入 HEAD」而不是「已并入 origin/master」。gate1 已证明 tip 是
   `origin/master` 的祖先 ⇒ 内容侧无信息损失，但 owner 放闸前值得知道这条兜底路径。

---

## 6. 交付物与验收

| 项 | 状态 |
|---|---|
| 实现（`src/stratix-gateway/service/branch-sweep.ts` + `retained-workspace-reclaim.ts` 接线 + `task-workspace-lifecycle-node.ts` 字段） | 已承接 + 本轮修正（提交 `8282adf8`） |
| 测试钉子 | `src/stratix-gateway/service/__tests__/branch-sweep.test.ts` **18 例全绿**（继承 15 + 新增 3） |
| 既有回收套件 | `src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts` **22/22 绿（一个字未放宽）**；与本单新套件合跑 **40/40 绿** |
| service 面全量 | `src/stratix-gateway/service/__tests__` **53 套件 / 462 测试全绿** |
| typecheck | `npm run -s typecheck:app` **0 红** |
| 干跑清单 | 本文件 |
| 弱模型指标 | `reports/weak-model/task_1797616329967_24.md` |

**纪律**：未 push、未开 PR、未 merge、未 amend；未写主检出；未删任何分支；未改生产登记册；
未停启运行中的 service；临时文件一律在 `/tmp/task_1797616329967_24/`。
