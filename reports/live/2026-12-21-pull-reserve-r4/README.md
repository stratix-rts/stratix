# R4 拉取式自主接单补全 —— 真机链证据（task_1797792209647_9）

> 本目录是 **R4「池容量门 C−N 口径 + 保留槽缺省 1 + 池单真机链」** 在**本单自己的工区**里跑出来的真机证据。
> 链跑在**本单交付的代码**上（`health.json` 的 `commit` = `aa4219e0e5bccc3c25408475b6553efc5b024522` = 本单 HEAD）。
> 证据全部是**原件拷贝**（MCP 回执 / 运行态文件 / 交付门禁产物 / 数据库行 / 网关日志），**零伪造、零 demo 数据**。

---

## 0. 跑在哪、跑的是谁（不碰 owner 实例）

| 项 | 值 |
|---|---|
| 工区 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797792209647_9/worktree` |
| 分支 | `stratix/task_1797792209647_9`（HEAD = `aa4219e0`） |
| 数据目录 | `STRATIX_DATA_DIR=<工区>/.stratix-live/data`（**本单独占**） |
| 日志目录 | `STRATIX_LOG_DIR=<工区>/.stratix-live/logs`（**本单独占**） |
| 端口 | HTTP `7641` / WS `7642`（**避开 7523 / 7524 / 7525 / 7634**，那四个是共享开发端口） |
| 被跑的构建 | `runtime/health.json`：`commit=aa4219e0…`、`taskEngine.status=fresh`（源码指纹 = dist 指纹 ⇒ 跑的就是交付件本身，非陈旧 dist） |
| owner 实例 | **未触碰**：不连、不写、不读 owner 的 dev 检出与数据目录；全程只用本工区 + 本单独占的数据目录 |
| 唤醒口 | `STRATIX_DISPATCH_WAKE=0` ⇒ **日志型唤醒实现**（只落日志、不真的起 CLI 进程）；见 §4「没做的事」 |

启动命令（一条，后台常驻到取证结束）：

```
PORT=7641 WS_PORT=7642 BIND_ADDRESS=127.0.0.1 STRATIX_DISPATCH_WAKE=0 \
STRATIX_DATA_DIR=<工区>/.stratix-live/data STRATIX_LOG_DIR=<工区>/.stratix-live/logs \
node node_modules/tsx/dist/cli.mjs src/stratix-gateway/index.ts
```

---

## 1. 逐条对照验收

| 验收项 | 证据文件 | 实测结果 |
|---|---|---|
| **运行态策略里带得上「拉取保留槽」** | `runtime/dispatch-policy.json` | 落盘 JSON 里 `"pullReserveSlots": 1`；同文件 `"pools.sandbox.concurrency": 2`（**池容量没被保留槽改成 3**） |
| **策略写入有审计行** | `runtime/dispatch-policy-audit.jsonl` | 一行：`pullReserveSlots added:1`、`pools.sandbox added {concurrency:2}`、`actor=r4-live-worker` |
| **车道登记册（能力表）有 lane 记录** | `runtime/capability-registry.json` | `key=openclaw+sandbox`、`pool=sandbox`、`competence={code,docs,ui,analysis: medium}`、`concurrency=3`（探针要 3 个并发位来撞池容量） |
| **池单被空闲 worker 自主领走 → 心跳 → 交付 → 门禁 → 日志** | `mcp/05..11` + `artifacts/` + `db/session-journal.json` + `logs/` | 全链走通，见 §2 |
| **池容量门在真机上按策略原值判（保留槽不再扩容）** | `logs/gateway.log`（§3） | 策略并发 2 + 保留槽 1 ⇒ 池里同时只放 **2** 条拉取单，第 3 条被 **`pool_full`** 挡下 |

---

## 2. 本次的动作序列（原件回执，零伪造）

| # | 调用 | 回执要点 | 回执文件 |
|---|---|---|---|
| 1 | `stratix_driver_claim` | `instance_id=wsp_sandbox`、`driver=r4-live-worker`（`previous_driver=ui-copilot`） | `mcp/01-driver-claim.json` |
| 2 | `stratix_dispatch_policy_set`（**预览**，零写） | `status=policy_preview`，diff 三项：`pools.sandbox added {modelFamilies:[sandbox],concurrency:2}`、`priority.default → [sandbox]`、**`pullReserveSlots added 1`** | `mcp/02-policy-preview.json` |
| 3 | `stratix_dispatch_policy_set`（确认） | `status=policy_applied`、`actor=r4-live-worker`、`audit_file=dispatch-policy-audit.jsonl` | `mcp/03-policy-applied.json` |
| 4 | `stratix_worker_profile_set` | 建 lane `openclaw+sandbox`：`pool=sandbox`、`competence` 四项 medium、`concurrency=1`（后改 3，见 #8） | `mcp/04-worker-profile.json` |
| 5 | `stratix_task_enqueue` | `task_id=task_1797793062273_1`、`status=queued`、**`source=pull`**、`instance_id=wsp_sandbox`、`pool_hint=[sandbox]`、`allowed_paths` 首项 `r4-live-proof.txt`、`verification_commands=[node -v]` | `mcp/05-task-enqueue.json` |
| 6 | **泵自动点名**（不是本会话点的） | 网关日志：`[dispatch-pump] 唤醒 worker=openclaw+sandbox#0 任务=task_1797793062273_1（备选 无）` | `logs/gateway.log` 第 48 行 |
| 7 | `stratix_task_claim` | `identity=driver-fallback`、`worker_id=openclaw+sandbox#0`、`claim_epoch=1`、`lease_until=1797793995714`、**隔离工作区** `…/task-workspaces/task_1797793062273_1/worktree`（分支 `stratix/task_1797793062273_1`、`baseCommit=081a8298`）、作用域令牌 `st_cf-_4-…` | `mcp/06-task-claim.json` |
| 8 | `stratix_worker_profile_set`（改并发位） | `concurrency=3`（探针要 3 个并发位才能撞池容量门） | `mcp/12-worker-profile-concurrency3.json` |
| 9 | `stratix_task_heartbeat` | `status=running`、`claim_epoch=1`、租约续到 `1797794002297`（`lease_ms=900000`） | `mcp/07-task-heartbeat.json` |
| 10 | 工作区落文件并提交 | `r4-live-proof.txt`（内容 `r4-live-ok`），提交 `7f07dff48bb72e8116e921fe41379e87bf42d945` | `artifacts/task_1797793062273_1/commit.txt`、`workspace.diff` |
| 11 | `stratix_task_complete` | `status=completed`、`stage=delivered`、`commit=7f07dff4`、`claim_epoch=1` | `mcp/08-task-complete.json` |
| 12 | `stratix_task_result` | `status=completed`、`changedFileCount=1`、`changes.files=[r4-live-proof.txt]`、`headCommit=7f07dff4…`、`durationMs=17112`、`timing{queuedAt,startedAt,completedAt}` | `mcp/09-task-result.json` |
| 13 | **交付门禁** | `passed=true`、`score=1`、`gates=[verification:1 → node -v → exit 0 → logTail "v23.11.1"]`、`changedFiles=[r4-live-proof.txt]`、`protectedPathHits=[]` | `artifacts/task_1797793062273_1/gates.json`、`gates/r1-1.log`、`gates/changed-files-r1-1.txt` |
| 14 | `stratix_task_status` | `status=completed`、`character.id=pool:unclaimed`、`output`=交付摘要、`workspace.base_ref=origin/master` | `mcp/11-task-status.json` |
| 15 | `stratix_task_events` | 一条事件：`status=completed`、`duration_ms=17112`、`workspace{branch, baseCommit, headCommit}`、`read_scope{instance:wsp_sandbox, reachable:true}` | `mcp/10-task-events.json` |
| 16 | **会话日志（交付轨迹）** | `sessions` 一行（`kind=task_run`、`ref_id=task_1797793062273_1`、`status=closed`）+ `session_events` **5 条**：`created → task_started → step(task_complete) → completed → closed` | `db/session-journal.json` |

> **作用域守门的旁证**（不是本单要验收的项，但顺手记下）：带 `scope_token` 调 `stratix_task_events` 会被
> `task_scope_violation` 拒（事件不在作用域令牌白名单内）—— 同一份数据去掉令牌才读得到。
> 这条拒答记录在会话过程里，没有单独留档。

---

## 3. 池容量门（C−N / 保留槽不扩容）的真机读数

**要验的事实**：策略里 `pools.sandbox.concurrency = 2`、`pullReserveSlots = 1` 时，池里同时只能有 **2** 条拉取单在办；
第 3 条要被 **`pool_full`** 挡下。⇒ 池容量读数就是策略原值 C=2：**既不是旧实现那种「C+N=3」（保留槽把池容量撑大），
也不是「C−N=1」（那是派单式那一侧的尺）** —— 拉取式满 C。

### 3.1 第一轮（**带临时埋点**，用来读出被挡的原因）

这一轮我在 `dispatch-pump-service.ts` 里临时加了一行 `[dispatch-pump] DEBUG …` 埋点，把 `decide()` 的
`summary.plans / summary.blocked / poolViews` 落进日志。**该埋点在取证后已 `git checkout` 撤销，不在交付件里**
（`git diff origin/master..HEAD` 里没有它）；日志里那几行是**埋点构建**产出的，如实标注。

| 观测量 | 实测值 |
|---|---|
| 池视图 | `pool=sandbox, capacity=2, inFlight=1 → 2, status=closed` |
| 一拍的计划数 | `plans=1`（3 条排队里只放 1 条进这一拍，另两条由池级唤醒节流分到后面的拍） |
| 第 3 条的判据 | **`blocked={"pool_full":1}`**、`ticketed=2` |
| 唤醒日志 | `[dispatch-pump] 唤醒 worker=openclaw+sandbox#1 任务=task_1797793702441_3（备选 task_1797793702456_5）` |

### 3.2 第二轮（**交付件干净构建** `aa4219e0`，无任何埋点）

同样 3 条拉取式单（`r4-probe-g/h/i.txt`，写范围互不重叠 —— 重叠会被 `mutual_exclusion` 挡掉，那是另一条尺）：

| 观测量 | 实测值 |
|---|---|
| 入队 | `mcp/17-probe-{g,h,i}-enqueue.json`：`task_1797793782210_1` / `_3` / `_5`，全部 `status=queued`、`source=pull` |
| 唤醒计划 | **只有 2 条**：`唤醒 worker=openclaw+sandbox#0 任务=task_1797793782210_1（备选 task_1797793782229_3、task_1797793782246_5）` + `唤醒 worker=openclaw+sandbox#1 任务=task_1797793782229_3（备选 task_1797793782246_5）` |
| 第 3 条 | **没有自己的唤醒计划**（只作为前两张票的「备选」出现 ⇒ 不额外占并发位）；数据库里三条都仍是 `queued`（`db/db-dump.json`） |

⇒ **池同时只放 2 条（= 策略并发 C），保留槽 1 没有把池容量撑成 3。**

---

## 4. 没做的事（如实记账）

1. **派单式（push）的 C−N 口径没有真机入口**。池容量门（`core/dispatch/match.ts` 的 `poolGate`）只在**拉取式派单路径**上被调用；
   派单式任务是直接入队派下去的，不经过这道门。所以「派单式只能用 C−N」这条语义**只有 core 单测覆盖**
   （`src/core/dispatch/__tests__/match-pull-reserve.test.ts`），**没有真机读数**。真机侧只能验「拉取式满 C + 保留槽不扩容」。
2. **唤醒口是日志型**（`STRATIX_DISPATCH_WAKE=0`）：泵真的排了计划、真的把车道号写进日志，但**没有真的起 openclaw CLI 进程**去领活。
   认领动作是本会话用 MCP（`identity=driver-fallback`、`worker_id=openclaw+sandbox#0`）代领的，
   **不是**某个真的 openclaw agent 自主领的 —— 「自主」这一环的证据是**泵自动点名 + 自动选车道 + 自动建隔离工作区**，
   领取动作本身是本会话以该车道身份发起的。
3. **`artifacts/…/session.log` 是 0 字节**：交付门禁把验收命令的输出写到了 `gates/r1-1.log`，`session.log` 这条口没有内容。
   真正的交付轨迹在数据库的 `sessions` / `session_events`（§2 第 16 行）。
4. **泵的世界态只在「当前进程里入队的任务」上可见**（取证过程中顺带发现，**未修**）：
   网关重启后，库里已排队的旧单不再出现在泵的视野里（`decide()` 的 `queued` 计数为 0），新进程里新入队的单立刻可见。
   这条与 R4 的改动无关（是既有行为），但影响取证节奏，如实记在这里。
5. **真机没有跑真实 CLI 交付链**：交付是本会话在工作区里手写一个文件并提交后走 MCP 交付的；
   验收命令 `node -v` 由**交付门禁**真实执行（exit 0，`v23.11.1`）。

---

## 5. 目录清单（逐文件）

| 文件 | 是什么 |
|---|---|
| `runtime/dispatch-policy.json` | 真机运行态策略原件（`pullReserveSlots:1`、`pools.sandbox.concurrency:2`） |
| `runtime/dispatch-policy-audit.jsonl` | 策略写入审计行原件（谁、什么时候、改了什么） |
| `runtime/capability-registry.json` | 车道登记册原件（`openclaw+sandbox` 的能力 / 池 / 并发位） |
| `runtime/health.json` | `/health` 回执原件（`commit=aa4219e0…` ⇒ 跑的就是交付件） |
| `mcp/01..17-*.json` | 每一次 MCP 调用的**完整 JSON-RPC 回执原件**（含 `structuredContent`） |
| `artifacts/task_1797793062273_1/gates.json` | 交付门禁结果原件（`passed=true`、`score=1`、逐条 gate） |
| `artifacts/task_1797793062273_1/r1-1.log` | 门禁验收命令的原始输出（`node -v` → `v23.11.1`，exit 0） |
| `artifacts/task_1797793062273_1/changed-files-r1-1.txt` | 门禁认定的改动清单（`r4-live-proof.txt`） |
| `artifacts/task_1797793062273_1/commit.txt` | 工作区提交号与提交信息原件 |
| `artifacts/task_1797793062273_1/workspace.diff` | 工作区改动 diff 原件 |
| `artifacts/task_1797793062273_1/{session.log,status.txt,untracked.txt,uncommitted.diff,envelope-read.json}` | 交付收尾台账原件（`session.log`/`status.txt`/`untracked.txt`/`uncommitted.diff` 这四个是 0 字节，见 §4.3） |
| `db/session-journal.json` | 会话日志原件（`sessions` 一行 + `session_events` 5 条） |
| `db/db-dump.json` | 本次真机里全部 `character_tasks` 行（含 14 条任务行：1 条完成 + 13 条排队探针） |
| `logs/gateway.log` | 网关日志全本原件（204 行） |
| `logs/pump-log-excerpt.txt` | 从全本里抽出的关键行（唤醒 / 泵 / 工作区 / 评审 / MCP 请求，带行号） |
