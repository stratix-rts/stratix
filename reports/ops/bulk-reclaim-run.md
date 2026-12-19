# 真机批量回收 · 跑一轮（retain 边界修复①之后）

- 任务号：task_1797610162708_9 · mission_1797604994863_1（收尾 exec · 改道验潮）
- 执行人：验潮（Lv.7 · openclaw 通道）
- 日期：2026-12-19（本地时区；真跑窗口 00:21–00:24 CST = 2026-12-18T16:21–16:24Z）
- 数据目录：`/home/hotjp/Work/stratix-autopilot-data`（生产）

---

## 0. 开工现场（原样贴出）

```console
$ cd /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797610162708_9/worktree
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797610162708_9/worktree
stratix/task_1797610162708_9

$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

---

## 1. 一句话结论

**「缺省保留」被物化成「显式保留」那道误伤拆掉之后，真机上 451 条工作区 / 97.24 GiB 全部回收到位，
三轮零失败、零跳过（候选耗尽），保留集归零；分支一个没删，证据一条没丢。**

---

## 2. 干跑先对齐（口径与探针逐项同形）

先跑探针（只读口径），再跑本单新脚本的干跑，两个数**逐项一致**：

| 项 | 探针 `scripts/workspace-reclaim-probe.ts`（honor=false） | 本单 `scripts/bulk-reclaim-run.ts --dry-run` | 是否一致 |
|---|---|---|---|
| 考察（retained 集） | 488 | 488 | ✅ |
| 可回收 | 451 | 451 | ✅ |
| 跳过 | 37 | 37 | ✅ |
| 跳过原因分布 | `workspace_missing: 37` | `workspace_missing: 37` | ✅ |
| 候选占用 | 97.25 GB | （脚本只量总量 99.28 GB，见 §3） | — |

```console
$ npx tsx --tsconfig tsconfig.test.json scripts/workspace-reclaim-probe.ts --honor-explicit-retain false
[probe] dry-run：考察 488；可回收 451；跳过 37；候选占用 97.25 GB
[probe]   terminal_and_evidence_on_disk: 451
[probe]   workspace_missing: 37

$ npx tsx --tsconfig tsconfig.test.json scripts/bulk-reclaim-run.ts --dry-run --honor-explicit-retain false
[bulk] dry-run：考察 488；判为可回收 451；跳过 37；已回收 0；登记态收敛 0；失败 0
[bulk]   跳过 workspace_missing: 37
```

> **口径差一句**：派单文本写的是「约 424 条 / 91 GiB 量级」，实测是 **451 条 / 97.25 GB**。
> 派单同一句里写明「数字以当场实跑为准」，且差额方向与量级都对得上（登记册 12-18 17:2x 的 478 条长到
> 12-19 00:1x 的 488 条；其中 13 条 `workspace_missing` 已被线上「登记态收敛」机制收走 ⇒ 跳过从 50 降到 37），
> **不是口径错位** ⇒ 按派单口径不停手，继续真跑。

干跑清单自查：**本单自己的工作区 `task_1797610162708_9` 不在候选里**（登记态是 `active`，
判据只考察 `retained` 集）；451 条候选全部是终态任务（completed 238 / failed 213），
关联编组相位全是终态（无编组 393 / cancelled 32 / done 26）—— 没有一条在途。

---

## 3. 真跑三轮（前后对照）

真跑用的旋钮只有两个：`dryRun: false` 与 `honorExplicitRetain: false`；
其余（单轮上限 200、静默期 30 分钟、终态要求、编组未收口跳过、目录形状校验、回收前现场落盘）
**全部走判据缺省，一个都没绕**。

| 轮次 | 时刻（CST） | 考察 | 回收 | 登记态收敛 | 跳过（分布） | 失败 | 登记册 retained | task-workspaces | 审计行数 |
|---|---|---|---|---|---|---|---|---|---|
| 跑前 | 00:20 | — | — | — | — | — | **488** | **99.28 GB** | **445** |
| 第 1 轮 | 00:21 | 488 | 200 | 37 | 288（`limit_reached` 251 / `workspace_missing` 37） | 0 | 251 | 59.3 GB | 682 |
| 第 2 轮 | 00:22 | 251 | 200 | 0 | 51（`limit_reached` 51） | 0 | 51 | 13.63 GB | 882 |
| 第 3 轮 | 00:23 | 51 | 51 | 0 | 0 | 0 | **0** | **2.04 GB** | **933** |
| 跑后复查（干跑） | 00:24 | **0** | 0 | 0 | 0 | 0 | 0 | 2.04 GB | 933 |

登记册全量状态（跑前 → 跑后，两轮快照都在 `/tmp/bulk-round*-20261219.json` 里）：

```
跑前：{reclaimed: 636, active: 12, recycled: 11, retained: 488}  合计 1147
跑后：{reclaimed: 1124, active: 12, recycled: 11}              合计 1147
```

- **retained 488 → 0**（回收 451 + 登记态收敛 37）；
- **active 12 条一条没动**（在途任务，含本单自己的 `task_1797610162708_9`）；
- 审计 **445 → 933 行**（新增 488 行 = 451 `reclaim_workspace` + 37 `converge_registry`）；
- 磁盘 **99.28 GB → 2.04 GB**（腾出 97.24 GB）。

### 3.1 为什么跑了三轮（不是一轮）

判据自带的单轮上限是 200（`DEFAULT_RECLAIM_LIMIT`，性能护栏），451 条候选一轮装不下；
判据自己的注释写明「超出的留到下一轮 —— **机制幂等，可反复跑**」。
所以这里**没有把上限调大**（没有传 `limit`），而是照机制的设计一轮一轮跑，
每轮都是一次完整的判据调用、每轮都尊重 200 这道护栏。跑到候选耗尽为止（`limit_reached` 清零）。

### 3.2 审计行逐条核对（新增 488 行）

```console
$ tail -n +446 workspace-reclaim-audit.jsonl | python3 -c "…统计…"
行数 488
action      {'reclaim_workspace': 451, 'converge_registry': 37}
branchDeleted {False: 488}
reason      {'terminal_and_evidence_on_disk': 451, 'workspace_missing': 37}
```

`branchDeleted` 全为 `false` ⇒ **一个分支都没删**（分支处置归 mission_1797604994863_1）。
回收后 `git worktree list` 剩 **138** 条、`git branch --list` 仍 **976** 条（成果仍在分支上）。

---

## 4. 护栏逐条核对（哪些开着、哪些没绕）

| 护栏 | 本次状态 | 证据 |
|---|---|---|
| 终态要求 | 开着 | 451 条候选全是终态任务（completed 238 / failed 213）；非终态一条没被碰 |
| 静默期（30 分钟） | 开着 | 判据缺省 graceMs 未改；跑前分布里没有 `not_settled_yet` ⇒ 无在途被误判 |
| 编组未收口跳过 | 开着 | 候选里编组相位全是终态；`mission_not_wrapped_up` 计数 0 |
| 目录形状校验（`unsafe_directory`） | 开着 | 跳过分布里 `unsafe_directory` 为 0 |
| 回收前现场落盘（fail-closed） | 开着 | 451/451 条回收后证据目录齐全（0 缺失），见 §5 |
| 单轮上限 200 | 开着 | 三轮分别停在线 200 / 200 / 51；没有把上限调大 |
| **「显式保留 ⇒ 永不动」** | **本轮刻意关掉**（`honorExplicitRetain=false`） | 见 §6 |

---

## 5. 证据留存核对（删盘前落盘的现场）

451 条被回收的工作区，证据目录（`task-artifacts/<taskId>/`）**一条不缺**；
其中真正兜住了「未提交的那部分」的有：

| 现场 | 条数 | 说明 |
|---|---|---|
| `uncommitted.diff` **非空** | **22** | 回收前工作区里有**已跟踪但未提交**的改动 —— 删盘前已落盘，没丢 |
| `untracked.txt` **非空** | **25** | 回收前工作区里有**未跟踪**文件 —— 删盘前已落盘，没丢 |

（与 12-18 排查报告里的「21 个工作区 / 90 个已跟踪改动 / 78 个未跟踪文件」同一量级，
数字随时间差几 条属正常。）

真跑前另做了一次**逐条抽样预演**（12 条候选，逐条跑 `captureTaskWorkspaceArtifacts`）：
12/12 条都写出了 `workspace.diff` / `uncommitted.diff` / `untracked.txt` / `status.txt` 四件套。

证据总体量：`task-artifacts` 1148 个目录 / **177 MB**（回收前后都在，回收只删工作区目录）。

---

## 6. 口径说明：`honorExplicitRetain=false` 是怎么读的

派单原文：**「对齐后真跑（honorExplicitRetain=false，dryRun:false）。判据自带护栏（现场落盘 fail-closed、
静默期、显式保留不动）全默认开启，不得绕。」**

这句里 `honorExplicitRetain=false` 与「显式保留不动」两项**字面互斥**（判据那一道就是
`if (honorExplicitRetain && retainExplicit) → skip`）。本单这样读并这样执行：

- **`honorExplicitRetain=false` 照做** —— 它是同一句里**显式写出的参数**，也是本单存在的理由：
  465 条工作区之所以被整批挡下，正是因为派单边界把**缺省**物化成了 `retain: true`，
  登记处因此记成「人明确说了别删」。关掉这一道 = 只把**被物化出来的假「显式保留」**放回候选，
  **真的显式保留**（今后显式传 `retain: true` 的单子）在修法①落地后仍是 `retainExplicit: true`，
  那一道照旧挡着。
- **其余护栏一道没关**：§4 的表逐条列了，判据缺省参数一个没改。

授权依据：owner 2026-12-18 22:41 checkpoint（mission_1797604994863_1）已放行「真机批量回收跑一轮」。
干跑与探针口径一致（§2），没有触发派单里「对不上就停手提问」的停手条件。

---

## 7. 遗留（如实记录，不在本单范围内）

1. **未合并分支 362 条**（12-18 排查报告口径）仍在分支上 —— 本单只回收工作区目录，
   分支处置归 mission_1797604994863_1，**本单没有执行任何 `git branch -d/-D`**。
2. **线上服务仍是旧版**：本单改的派单边界要等下次正常发布才生效；
   线上那台服务每 30 分钟一轮的清扫仍是 `honorExplicitRetain=true`（缺省），
   ⇒ **今后新派的单**在修法①生效后，其工作区会被线上那轮正常回收（缺省保留 ⇒ 终态 + 证据齐 + 静默期过 ⇒ 回收），
   这是机制本来的口径（`docs/MCP-SPEC.md` §3.5：非显式 retain 的工作区照样会被回收）。
3. **本单的工作区自己**：跑完后仍是 `active`（本单在办），收尾后进入保留态 ——
   届时线上那轮会按缺省口径回收它，与其它单一视同仁。
4. `scripts/bulk-reclaim-run.ts` 默认是**干跑**，真跑必须显式 `--execute`（误伤成本高的动作不做成缺省）。

---

## 8. 本单命令清单（原样可复跑）

```console
# 干跑（口径对照）
npx tsx --tsconfig tsconfig.test.json scripts/workspace-reclaim-probe.ts --honor-explicit-retain false
npx tsx --tsconfig tsconfig.test.json scripts/bulk-reclaim-run.ts --dry-run --honor-explicit-retain false

# 真跑（honorExplicitRetain=false；单轮上限用判据缺省 200，未调大）
npx tsx --tsconfig tsconfig.test.json scripts/bulk-reclaim-run.ts --execute --honor-explicit-retain false
#   ↑ 连跑三轮，直到 limit_reached 清零（每轮保留数 488 → 251 → 51 → 0）

# 跑后复查
npx tsx --tsconfig tsconfig.test.json scripts/bulk-reclaim-run.ts --dry-run --honor-explicit-retain false
```

环境：`env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前缀每条 node/npm/npx（node -v = v23.11.1）。
