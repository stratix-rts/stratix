# 保留工作区生命周期回收（终态 + 证据齐可回收）· 战报

- 任务：task_1797351233862_52（SPEC：mission_1797351213308_80 · 保留工作区生命周期回收）
- 角色：执矩（发布门禁与治理工程）
- 分支：`autopilot/workspace-gc-r2`（基线 origin/master `318f91f5`）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797351233862_52/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/workspace-gc-r2
```

---

## 0. 一句话结论

落了一条**产品路径**上的回收机制：任务**终态**且**证据已落盘**（`task-artifacts/<task_id>/` 非空）⇒ 回收其保留工作区目录；
**分支、任务账本行、任务产物、登记记录一律保留**（登记条目只把 `state` 迁成 `reclaimed`）；在制 / 证据缺失 / 显式保留 / 编组未收口一律跳过；
每笔回收写一行审计（目录、分支、依据的相位、证据目录）到 `<dataDir>/workspace-reclaim-audit.jsonl`，并给工作区生命周期账本补 `destroyed` 记账。
机制挂在 **service 开机 + 30 分钟周期清扫**上（形态 b），dry-run 对现网跑出：**654 条保留工作区里 628 条可回收（≈111.5 GB）**，
缺省口径（认「显式 retain ⇒ 永不动」既有契约）下 **431 条可回收**。

---

## 1. 形态取舍：为什么选 b（周期清扫）而不是 a（终态触发）

SPEC 给的两种形态，我选 **b**，并在 b 里加了一条 a 拿不到的东西：**证据落盘优先**。

| | 形态 a：终态落账时触发 | 形态 b：开机 + 周期清扫（本单采用） |
|---|---|---|
| 与证据落盘的先后 | **要抢跑**：证据是收尾时写的（`settle` → `rescueTaskArtifacts` → 才写登记态），终态那一刻证据可能还没落盘 ⇒ 必须在回收点额外等一拍 | **天然在后**：清扫发生在收尾之后，「先留证后清理」由**时间差**保证，不由调用顺序保证 |
| 漏网兜底 | 事件没赶上（进程重启 / 事件丢失）就永久滞留 | 下一轮清扫补刀（幂等，可反复跑） |
| 抢在别人前面删的窗口 | 收尾门禁（C07）/ 评审 / 返修归档都发生在终态之后，它们**要动这个工作区** | 同样会撞，但可以用「静默期」把窗口躲开（见 §3） |
| 成本 | 每条终态一次 IO（分散在关键路径上） | 一轮一次读登记处 + 批量删（IO 不随条目数线性放大） |

代价：a 是「终态即刻回收」，b 最早也要等一个静默期（缺省 30 分钟）。这个代价换的是**不会抢在证据落盘前面删目录**，以及**一条统一入口**——
判据（`decideRetainedWorkspaceReclaim`，纯函数）同时服务开机清扫与周期清扫，两者不可能漂移。

> **与既有机制的关系**（不重复造第二把尺）：
> - app 层 `gcTaskWorkspaces`（`reports/weak-model/workspace-gc-20261213.md`）是**阈值口径**（保留期 7 天 / 容量 50G），
>   它的报告里就写着「最合适的位置是 Node service 组合根中，由父会话决定接周期调度」—— 本单接的正是这个位置。
> - 但阈值口径**不等价**于本单口径：它按「超期 / 超容」删，**不看证据是否落盘**，也不留审计行，也没有默认跑起来的调用点。
>   本单是**第三条路径**：终态 + 证据齐 ⇒ 立刻可回收（不必等 7 天），并补上审计。
> - 删盘 / 目录形状校验 / 生命周期账本，本单**复用 app 层既有原语**（`removeWorkspace` / `managedWorkspaceDirectory` / `ledgerWorkspaceDestroyed`），
>   不另写一份 git 删除逻辑。

---

## 2. 判据（硬约束 → 落点）

判据是纯函数 `decideRetainedWorkspaceReclaim`（`src/stratix-gateway/service/retained-workspace-reclaim.ts`），
顺序按「便宜的否定判据在前」，任何一条不满足就跳过并给出**机器可读原因码**：

| # | 判据 | 原因码 | 对应 SPEC 硬约束 |
|---|---|---|---|
| 1 | 登记态必须是 `retained` | `workspace_not_retained` | 只处理保留工作区（`active` / `recycled` / `reclaimed` 不在范围） |
| 2 | 任务相位必须查得到 | `task_not_found` | 不凭登记处的 `outcome` 猜终态 |
| 3 | 任务相位必须**终态**（completed / failed / cancelled） | `task_not_terminal` | **不碰在制任务工作区**（宁可漏删不可误删） |
| 4 | 显式 retain ⇒ 不动（口径可关，见 §6） | `retain_explicit` | 与既有契约（task_1797157995728_13）一致 |
| 5 | 关联编组已收尾（`done` / `cancelled`） | `mission_not_wrapped_up` | 编组还在复核 / 返修窗口 ⇒ 不动 |
| 6 | 收尾后已过静默期（缺省 30 分钟） | `not_settled_yet` | 给收尾门禁 / 评审 / 返修留窗口 |
| 7 | 目录形状合规（在托管根 `<dataDir>/task-workspaces/<task_id>/worktree*` 之内） | `unsafe_directory` | 登记损坏也不删根外任何东西 |
| 8 | 目录在盘上 | `workspace_missing` | 已回收过的幂等跳过 |
| 9 | **证据已落盘**（`task-artifacts/<task_id>/` 里有文件） | `evidence_missing` | **证据落盘优先于回收**（缺失 / 为空 ⇒ 不回收） |
| ✔ | 以上都过 | `terminal_and_evidence_on_disk` | 回收：只删目录 |

**回收动作**（`reclaim_workspace`）：

1. `git worktree remove --force <目录>`（失败退到 `rm -rf` + `git worktree prune`）—— **只删目录，不删分支**；
2. 登记条目 `state` 迁成 `reclaimed` + `reclaimedAt`（**记录保留**，只如实标出「目录已回收」；一次读一次写，不逐条 read-modify-write）；
3. 工作区生命周期账本补 `destroyed`（复用 `ledgerWorkspaceDestroyed`）；
4. 审计行落 `<dataDir>/workspace-reclaim-audit.jsonl`（`taskId` / `directory` / `branch` / `taskStatus` / `missionPhase` / `evidenceDirectory` / `registryStateBefore→After` / `branchDeleted:false`）。

**不碰的东西**（本单全程只读、从不写）：任务账本行（`character_tasks`）、missions 世界态、git 分支、任务产物（`task-artifacts/`）、交付结果信封。
任务账本 / 分支的保留由「机制没有任何写入口」保证，而不是靠调用方自觉。

---

## 3. 「证据落盘」的口径与竞态

- **证据是什么**：`task-artifacts/<task_id>/` 下**有文件**（深度 ≤ 3）。空的 `gates/` 子目录不算证据（门禁开了口没跑完 ≠ 证据）。
- **谁写证据**：收尾时 `rescueTaskArtifacts`（`task-workspace-lifecycle-node.ts` 的 `settle`）写 `workspace.diff` / `status.txt` / `session.log` /
  `envelope.json`；门禁 / 验尸再写 `gates/` / `post-mortem.json`。
- **顺序保证**：本单是清扫 ⇒ 一定发生在收尾之后；再加上「证据目录为空就不删」，顺序不会倒。
- **仍存在的竞态（如实交代）**：任务终态之后、**收尾门禁（C07）/ 评审 / 返修归档**仍可能要动这个工作区
  （`archiveReworkWorkspace` 要 `git worktree move` 走它）。本单的挡法是**静默期**（缺省 30 分钟）+ **编组未收口不删**；
  更长的门禁（验证命令跑很久）理论上仍可能撞上 —— 那种情况下门禁侧会如实降级为 `workspace_missing`（既有代码路径：写一份诚实降级证据、放行），
  返修归档失败也会如实报「返修归档未成功」，**不会假装成功**。

---

## 4. 现网读数（2026-12-15/16，只读干跑，未删任何东西）

干跑脚本（临时脚本，不入库）用 `sql.js` 快照读 `character_tasks` 的相位，对现网数据目录跑 `sweepRetainedWorkspaces({ dryRun: true })`：

| 读数 | 值 |
|---|---|
| `task-workspaces/` 下的目录 | 869（SPEC 记录 827 @ 12-15 15:07） |
| 登记处条目 | 865（`retained` 654 / `reclaimed` 191 / `recycled` 7 / `active` 13） |
| 登记处文件大小 | **43.7 MB**（一条 read-modify-write 就是 43 MB ⇒ 逐条更新是 O(n²) 的 IO，本单改成一轮一次批量写） |
| `retained` 条目里证据目录非空 | 653 / 654（1 条缺失） |
| `retained` 条目在任务账本里的相位 | 全部终态（completed 395 / failed 259） |
| **干跑：缺省口径（认显式 retain 契约）** | **431 条可回收**；跳过 223（`retain_explicit` 209 / `workspace_missing` 13 / `evidence_missing` 1） |
| **干跑：关掉显式 retain 契约** | **628 条可回收**；跳过 26（`workspace_missing` 22 / `evidence_missing` 1 / `not_settled_yet` 3） |
| 可回收集合的磁盘量 | **≈111.5 GB**（`du -s` 求和，628 个目录） |

> **本单不执行存量清理**（SPEC：「对现网 827 个存量目录的清理由父会话在机制合并后另行执行」）。
> 上表是给父会话的**可执行清单读数**，不是已执行的动作。

---

## 5. 改动清单

| 文件 | 改动 | 行数 |
|---|---|---|
| `src/stratix-gateway/service/retained-workspace-reclaim.ts` | **新增**：判据（纯函数）+ 一轮清扫（事实/动作/审计）+ 回收器（开机 + 周期，定时器 unref、stop 可清） | 636 |
| `src/stratix-gateway/service/boot.ts` | 接线：开机那一轮 + 周期清扫 + `retainedWorkspaceReclaim` 参数 + `stop()` 清定时器 + 交出 `workspaceReclaim` 句柄 | +93 / −1 |
| `src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts` | **新增**：18 条用例（真 git 仓库 + 真 worktree，不 mock git / 不 mock 登记处） | 436 |
| `reports/weak-model/workspace-gc-r2-20261215.md` | 本报告 | — |

写范围：`src/stratix-gateway` + `reports`（与本任务的 `allowedPaths` 一致；**未改 app 层任何文件** —— app 层原语只读复用）。

---

## 6. 需要父会话拍板的一个口径

**「显式 retain」到底算不算「人说了别删」**：

- 既有契约（task_1797157995728_13，`task-workspace-lifecycle-node.ts` 的 `retainExplicit` 注释）说：
  「`retainRequested` 是『收尾时保不保留』（缺省 true），而 `retainExplicit` 是『人有没有明确说别删』—— 回收策略只认后者：**显式保留的永不被回收**。」
- 本单 SPEC 说：「对 **retain:true** 的工作区延后一拍回收」。

现网读数：654 条保留条目里 **209 条是显式 retain**（`retainExplicit: true`）。两条口径的差别正好落在这 209 条上：

- 缺省（认既有契约）：**431 条可回收**，209 条显式保留的**不动**；
- 关掉（`honorExplicitRetain: false`）：**628 条可回收**。

本单**缺省认既有契约**（保守、且不与既有合同打架），并留了一个显式开关（boot 参数 `retainedWorkspaceReclaim.honorExplicitRetain`，
缺省 `true`）—— 存量清理要按哪条口径跑，是父会话的一句话决定，不必改代码。

---

## 7. 测试证据

新增 `src/stratix-gateway/service/__tests__/retained-workspace-reclaim.test.ts`，**18 条全过**（`npx jest … --maxWorkers=1`）：

**判据（纯函数，8 条）**：终态+证据齐 ⇒ 回收；`running` / `queued` / `awaiting_approval` ⇒ 跳过；任务查不到 ⇒ 跳过；
证据未落盘 ⇒ 跳过；显式保留 ⇒ 跳过（关掉口径开关 ⇒ 回收）；编组未收口 ⇒ 跳过；静默期内 ⇒ 跳过；目录形状不合规 ⇒ 拒绝删除；登记态非保留 ⇒ 不在范围。

**一轮清扫（9 条）**：
1. **终态 + 证据齐 ⇒ 回收目录；分支、登记记录、任务产物仍在；审计留痕** —— 目录 `ENOENT`；`git rev-parse refs/heads/<branch>` 仍在；
   登记条目仍在且 `state='reclaimed'`；`task-artifacts/<id>/workspace.diff` 仍在；生命周期账本 `state='destroyed'`；审计行含目录与 `"taskStatus":"completed"`；
2. **在制 ⇒ 跳过**：目录 / 登记 / 分支全不动，且**没有审计行**；
3. **证据目录缺失 ⇒ 跳过**；
4. **证据目录为空（只有空子目录）⇒ 跳过**；
5. 显式保留 / 编组未收口 / 静默期内 ⇒ 跳过；
6. `honorExplicitRetain=false` ⇒ 显式保留的也回收；
7. **幂等**：第二轮 `scanned=0`，不重复删；
8. **dry-run**：只列清单，一个字节都不删，登记仍是 `retained`；
9. 单轮上限：超出的留给下一轮（`limit_reached`）。

**开机接线（1 条）**：`bootStratixService` 那一轮回收**真的把终态保留工作区收掉**（证明产品路径不是死代码），
分支仍在；`booted.stop()` 停得干净。

合同验证命令（本机亲跑）：

| 命令 | 结果 |
|---|---|
| `npm run typecheck` | **0 错**（含 `build:task-engine`） |
| `npx jest src/stratix-gateway --silent --maxWorkers=2` | **125 套 / 1644 条全过 / 0 挂**（44.7s） |
| `npx eslint src/stratix-gateway/service/retained-workspace-reclaim.ts src/stratix-gateway/service/boot.ts` | **0 错 0 警**（首跑 1 条 `import/order`，已 `--fix`） |
| `npm run lint`（全 src） | 34 个**既有**错误，全在 `src/world/objects/*` 等**未改动**文件（与本单无关）；本单两个文件干净 |

---

## 8. 风险与边界（如实交代）

1. **主检出的 git 元数据**：回收会从 `sourceRoot`（主检出）跑 `git worktree remove` / `prune` —— 只动 `.git/worktrees` 的**管理元数据**
   （worktree 注销），**不动主检出的任何源文件，也不删任何分支**。这是删 worktree 的固有动作（否则分支仍被死 worktree 占着，
   后续 `worktree add` 必败 —— 正是 2026-12-13 02:1x 那起事故的形状）。
2. **登记处并发写**：登记处是单写者约定（引擎进程）。本单一轮只写一次，且**写前重读**并以最新条目为底（只改 `state`/`reclaimedAt`，不回退别处的改动）；
   仍有极小窗口与执行环收尾并发 —— 窗口内收尾的改动可能被覆盖（记为已知风险，未做跨进程锁）。
3. **陈旧条目不自动改状态**：目录已不在盘上的条目（现网 22 条）只跳过、**不**改登记态 ——
   改了就可能让分支探针误判「可接回」，而返修归档目录（`worktree-r1`）可能还占着分支（那会让下一次 `worktree add` 秒败）。
4. **单轮上限**（缺省 200）与**周期**（缺省 30 分钟）：存量 628 条要跑几轮才清完；每轮都是幂等的，可反复跑。
5. **不碰在制**：相位取「运行期世界态 ∪ 任务账本」两侧并集，任一侧说在办就跳过；两侧都说终态才算终态。
6. **不动 `retain` 缺省语义**：缺省仍是 true（收尾保留）；本单只决定「保留之后何时回收」，不改「收尾时保不保留」。
7. **未做**：跨进程锁（登记处并发写）、按字节计量释放量（`du` 级 IO 太重，审计里落的是目录与依据，不是字节数）。

---

## 9. 父会话后续（机制合并后）

1. **存量清理**：机制合并后，父会话用同一套判据跑存量（`honorExplicitRetain` 按 §6 拍板）——
   干跑读数：431 / 628 条可回收，≈111.5 GB。本单**未执行**。
   ⚠️ **机制缺省开机即跑** ⇒ 父会话下次重启 gateway service 时会自动开第一轮（单轮上限 200 条）；
   要压住就先给 `retainedWorkspaceReclaim.enabled=false`，或把 `limit` 调小 / 置 `dryRun: true` 先看清单。
2. 若要人工触发一轮而不等开机：调 `sweepRetainedWorkspaces`（`dryRun: true` 先出清单，`dryRun: false` 才删）；
   或在 boot 参数里给 `retainedWorkspaceReclaim.intervalMs` 调密。
3. 审计文件：`<dataDir>/workspace-reclaim-audit.jsonl`（每笔一行）；工作区生命周期账本：`<dataDir>/workspaces/state.json`。
