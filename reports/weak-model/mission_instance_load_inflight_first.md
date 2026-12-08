# 副本装载：在办优先 + 历史窗口按角色公平分配 · 执行报告（task_1796769725970_1）

- 角色：筑衡（openclaw 通道）· 首轮，无返修 · 一次通过率：待父会话复核
- 自报模型标识：`newapi/glm-5.4`（取自运行时上下文 Current model identity）
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）
- 任务号：取自派单信封与 worktree 目录名 `task_1796769725970_1`；**未经 Stratix MCP / 数据目录核实**（合同禁止打开专用实例的数据目录、不调它的 MCP）。
- 时间：派单信封时间戳 2026-12-09 06:42 (GMT+8)；结束时间以 Stratix 收到交付的时间戳为准，本报告不自记耗时。（本机 `date` 读数仅供参考、不作依据：首条命令 06:42:32，末轮验收跑完 07:01:15。）

## 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796769725970_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-instance-load-inflight-first
$ git rev-parse HEAD ; git rev-parse origin/master
d19c3a44a7df7038d1f638769f089f74d449be83
d19c3a44a7df7038d1f638769f089f74d449be83
```

`git log --oneline d19c3a44..origin/master` 为空 ⇒ 基线无漂移；开工时 `git status --short` 为空。

---

## 最前面单列：合同条款之间的冲突与处理（请父会话先裁决这三条）

### C1 既有断言与合同 B1/B3 的字面口径冲突（既有用例**没有改**）

- **用例名**：`character_tasks 孤儿 running 启动对账 › running 行在恢复时被置 failed，output 写明服务重启中断且不自动重跑`
  （`src/app/__tests__/persistence/task-orphan-reconcile.test.ts:63`，断言在 `:70`：`expect(snapshot.tasks).toEqual([])`，注释「没有角色档案时任务不会进入内存历史窗口」）。
- **冲突条款**：合同 §2.A（`loadRecentTerminalTasks` 不带角色过滤）+ §2.B-3「按『全局最近』补终态任务」。按字面实现（补齐不限名册）时该用例变红：
  `Expected: []  Received: [{ id: "task-running", status: "failed", characterId: "ch-1", … }]`（日志 `/tmp/ldr_5.log`， scoped 跑 1 failed / 617 passed）。
- **为什么没走「改钉」**：该文件不在写范围内；合同的可改钉清单里也没有它；而且它钉的不是「前几个角色占满名额」，是另一条不变量——**世界里没有的角色，它的任务不进世界态**。
- **处理**：实现侧让步——①在办 与 ③余量补齐 都**限定在名册内角色**（名册为空直接返回空）。
  - 无名册限制：上述既有用例红（已观测）；有名册限制：绿。
  - 追加用例钉住这条不变量：`名册外角色（如已删除的角色）的任务不进世界态…`（`src/app/__tests__/persistence/instance-load-inflight-first.test.ts:289`）。
- **对合同的影响**：B3 的「全局最近」实际口径 = **名册内跨角色最近**；B1 的「全部在办任务」= **名册内角色的全部在办任务**。名册外角色的在办/历史照旧不进世界态（与旧行为一致）。

### C2 合同 §3.2 的断言「没有任何角色的条数超过公平窗口」与 §2.B-3 余量补齐互斥

- 在 §3.2 的夹具下（18 角色 × 20 条终态 + 2 条在办）：公平窗口 = 5，公平轮共装 90 条终态，但要装满 100 个名额还差 8 条 ⇒ 必有角色超过 5 条（抽屉原理：98 > 18 × 5 = 90）。
- **处理**：改钉为「精确分布 + 下界 + 上界」——每角色 ≥ 公平窗口 5、≤ 公平窗口 + 余量 8，并钉死逐角色条数（手算见下）。

### C3 合同 §3.5 的变异 M1「去掉在办优先 ⇒ 第 2 条红」在原始夹具下不成立

- 第一版夹具里两条在办都是各自角色**最新**的任务。去掉在办优先后它们仍落在逐角色窗口内，再经余量补齐，**成员收敛到同一份** ⇒ 第 2 条不红（实测：M1 下真机形状那条绿，只有「跌出窗口」「下限 1」两条红）。
- **处理**：§3.2 夹具里的 `awaiting_approval` 改成「等了很久、已跌出该角色最近 5 条之外」（后来派的单被守门直判 failed / 取消，都能在它之后收尾）；`queued` 保持真机形状（B 是负暄最新的任务）。改后第 2 条自己能杀死 M1。

---

## 1. 改动文件清单（全部在写范围内）

| 文件 | 性质 | 内容 |
|---|---|---|
| `src/app/services/persistence/task-record-dao.ts` | 改 | 新增纯读口 `loadInFlightTasks`（`:762`）、`loadRecentTerminalTasks`（`:796`）；选项类型 `TaskWindowReadOptions`（`:726`）、`RecentTerminalTaskReadOptions`（`:740`）；名册过滤片段 `rosterFilterOf`（`:716`）。文件头补一行 `@since`。 |
| `src/app/services/persistence/instance-loader-node.ts` | 改 | 选段函数 `loadInstanceTasks`（`:474`）；`read` 的任务段改为调用它（`:628`）；`taskWindow` 选项注释更新（`:427`）；文件头补一节。去掉已不用的 `loadRecentTasks` 导入。 |
| `src/app/__tests__/persistence/task-record-dao.test.ts` | 改（追加） | 新增 describe（`:363`）5 条用例。既有用例未动。 |
| `src/app/__tests__/persistence/instance-load-inflight-first.test.ts` | 新 | 7 条用例。 |
| `src/stratix-gateway/service/__tests__/instance-load-inflight-first.test.ts` | 新 | 1 条用例。 |
| `reports/weak-model/mission_instance_load_inflight_first.md` | 新 | 本报告。 |

未动（已核对 blob 哈希与 HEAD 一致）：`loadRecentTasks`、`TASK_HISTORY_LOAD_LIMIT`、`MAX_TASKS`、`requeueOnBoot`、状态机、`atlas-projection-source-node.ts`、`instance-loader.ts`、`task-service.ts`、`task-orphan-reconcile.test.ts`。合同列出的三个「可改钉」文件（`default-sandbox.test.ts` / `restart-recovery-enter.test.ts` / `default-sandbox-boot.test.ts`）与 `instance-loader.test.ts`、`boot-requeue-on-boot.test.ts` 都没有钉旧行为，**一行未改**。零新增依赖、零新增状态、读口零写入（用例 `:541` 钉住调用前后表内行逐条不变）。

## 2. 实现

- **DAO**（副本过滤沿用 `instanceScopeWhere`，默认沙盒按既有口径命中 `instance_id IS NULL` 的旧行）：
  - `loadInFlightTasks(db, { instanceId?, limit?, characterIds? })`：`status IN ('queued','running','awaiting_approval')`，`ORDER BY created_at, id`，`LIMIT`。
  - `loadRecentTerminalTasks(db, { instanceId?, limit?, characterIds?, excludeIds? })`：`status IN ('completed','failed','cancelled')`，`ORDER BY created_at DESC, id DESC`；SQL 多取 `excludeIds.length` 条再在 JS 里剔除 ⇒ 范围内够数时恒回 `limit` 条（前 `limit + excludeIds` 条里至多 `excludeIds` 条被剔）。
  - `limit` 缺省 20，`0` = 不读，非有限值按缺省。`characterIds` 缺省 = 不过滤，空数组 = 不读。
- **装载**（`loadInstanceTasks`，`instance-loader-node.ts:474`）：
  1. 在办优先（`:501`）：名册内全部在办，上限 `MAX_TASKS`；
  2. 历史公平（`:510`）：`fairWindow = min(taskWindow, max(1, floor((MAX_TASKS − 在办数) ÷ 角色数)))`，按名册顺序各取这么多条最近终态；
  3. 余量补齐（`:528`）：名册内全局最近的终态，剔除已装的；
  4. `created_at` 升序、同刻按 id 字典序（`:540`）。

## 3. 用例清单

新增 13 条（scoped 套件 606 → 619，套件 76 → 78，增量恰为 13）：

- **DAO**（`task-record-dao.test.ts`，真 sql.js 适配器）：`:378` 在办只回三态 / 升序 / 同刻 id 升序 / limit 与名册过滤；`:413` 终态只回三态 / 降序 / 同刻 id 降序 / limit；`:431` 副本过滤（别的副本不串、默认沙盒命中 NULL 旧行与显式沙盒行、不给副本 = 不过滤）；`:483` `excludeIds` 剔除后条数确定 + `characterIds`；`:541` 读口零写入。
- **装载**（`instance-load-inflight-first.test.ts`）：`:170` 真机形状（合同 §3.2）；`:239` 在办跌出最近窗口也照装；`:262` 公平窗口下限 1；`:289` 名册外角色不进世界态 + 名册为空一条不装；`:319` 回归对照 2 角色 × 3 条（合同 §3.3）；`:339` 回归对照 5 角色 × 25 条；`:351` 交错时间戳（成员同旧、顺序按 B4）。
- **service**（`instance-load-inflight-first.test.ts:188`，合同 §3.4）：名册 12 角色 × 20 条终态，第 12 位一条在档 queued ⇒ `project.enter` 后执行一次、库行 `queued → completed`、logger 恰好一行 `[task-service] 开机重新入队 1 条排队任务：task-tail-queued`；另断言 12 个角色每个都有任务进了世界态。

**先落断言、后改实现**（新用例跑在基线实现上）：

- 基线工作区（实现未动）：`instance-load-inflight-first.test.ts` 真机形状 / 跌出窗口 / 下限 1 三条红，回归对照两条绿（期望值 = 基线实跑输出），交错那条红（基线顺序是按名册分组）；service 用例红（名册靠后的角色没有任务进世界态）。`/tmp/ldr_1.log`
- 定稿后的夹具再对基线导出树（`git archive HEAD` + 链接 node_modules）跑一遍：5 failed / 3 passed，红绿分布同上，另加「名册外角色」在基线上绿（旧装载本就不装）。`/tmp/ldr_10.log`
- DAO 用例在新读口落地前因缺导出而编译失败（`TS2305`，不算杀死），它的咬合力由变异 M5 / M6 证明。

## 4. 合同 §3.2 的手算过程

夹具（时间戳交错，照真实派发）：角色 n 的第 k 条终态任务 `t-nn-kk`，`created_at = BASE + k×1000 + n`，n = 1..18，k = 0..19；`q-17`（queued）是角色 17 最新的一条（第 20 轮）；`a-03`（awaiting_approval）比角色 3 最旧的终态还旧（第 −1 轮）。

1. 在办 = 2 条（`a-03`、`q-17`）⇒ 剩余名额 = 100 − 2 = 98。
2. 公平窗口 = `min(20, max(1, floor(98 ÷ 18)))` = `min(20, max(1, 5))` = **5**（98 ÷ 18 = 5.44）。
3. 公平轮：18 个角色 × 5 条最近终态（k = 15..19）= 90 条，累计 92。
4. 余量 = 100 − 92 = **8**。未装的终态里最新的一轮是 k = 14，该轮按时间倒序 = 角色 18、17、…、11 ⇒ 这 8 个角色各补 1 条。
5. 逐角色条数：

| 角色 | 公平轮 | 在办 | 补齐 | 合计 |
|---|---|---|---|---|
| 17 | 5 | 1 | 1 | 7 |
| 3 | 5 | 1 | 0 | 6 |
| 11–16、18（7 个） | 5 | 0 | 1 | 6 |
| 1、2、4–10（9 个） | 5 | 0 | 0 | 5 |

合计 7 + 6 + 7×6 + 9×5 = 100 ✓。每个角色 ≥ 1（且 ≥ 公平窗口 5）；上界 = 5 + 8 = 13，本夹具实得最大 7。整份清单的顺序 = `created_at` 升序：`a-03` →（第 14 轮的 `t-11-14`…`t-18-14`）→ 第 15..19 轮各 18 条 → `q-17`。

施工中的一次手算错误（如实记）：第一版夹具用「角色 n 的时间带整体早于 n+1」的排法，我误算余量 8 条会分给 8 个角色；实际全局最近的全是角色 18 的（它的时间带整体最新），实得角色 18 = 13 条。实现没错、是我算错，夹具因此改成上面的交错排法。

## 5. 变异抽检（写报告之前做；每处先 `diff` 确认改上，杀完 `cp` 还原 + `cmp` 逐字节一致）

| 变异 | 改坏的地方 | 结果 | 被哪些用例杀死 |
|---|---|---|---|
| M2（合同 §3.5） | 公平窗口改回 `taskWindow` | **杀死** 4 红 | 真机形状、跌出窗口、下限 1、service 用例 |
| M1（合同 §3.5） | 去掉在办优先（在办一轮 `limit: 0`，逐角色窗口改走任意状态的 `loadRecentTasks`） | **杀死** 3 红 | 真机形状（`a-03` 被丢）、跌出窗口、下限 1 |
| M3 | 去掉余量补齐 | 杀死 2 红 | 真机形状（92 ≠ 100）、跌出窗口 |
| M4 | 余量补齐不带名册 | 杀死 1 红 | 名册外角色（C1 的守门） |
| M5 | DAO `excludeIds` 不生效 | 杀死 3 红 | DAO `:483`、真机形状、跌出窗口 |
| M6 | DAO 在办词表漏 `awaiting_approval` | 杀死 4 红 | DAO `:378`、`:431`、真机形状、跌出窗口 |

M2 先跑，兼作批处理脚本「确实能读出失败数」的校准（已知必死）。6 处全杀、0 存活，还原后 `cmp` 均 `RESTORED_CMP_OK`，`git status --short` 无残留。日志 `/tmp/ldr_mut_M*.log`。

**存活说明**：service 用例在 M1 下存活——它的 queued 是该角色最新的任务（照真机），去掉在办优先后仍落在逐角色窗口内。这是 C3 的同一个现象，由装载级两条用例兜住；没有为了凑红改 service 用例的夹具。

## 6. 验收命令（最后一次代码改动之后重跑的这一轮）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 / 0 / 0 | `error TS` 计数 0 / 0 / 0 |
| 2 | `npx jest src/app/__tests__/persistence src/stratix-gateway/service/__tests__ --runInBand` | 0 | `Test Suites: 78 passed, 78 total` · `Tests: 619 passed, 619 total` · 19.5 s |
| 3 | `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total` · `Tests: 31 passed, 31 total` |
| 4 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 539 passed, 539 of 540 total` · `Tests: 19 skipped, 8758 passed, 8777 total` · 61.5 s（开跑前 `nproc` = 20，load 1.31，未与别的重命令并行） |
| 5 | `git diff --check`（提交前） | 0 | 无输出 |
| 5′ | `git diff --cached --check`（暂存后）/ `git diff --check origin/master..HEAD`（提交后） | 见提交链输出 | 无输出 |

日志：`/tmp/ldr_11.log`…`/tmp/ldr_17.log`。另单跑过 `npx eslint` 两个源文件：exit 0。

**基线**（动手前，同一运行时）：第 1 条 0 / 0 / 0；第 2 条 `76 passed / 606 passed`，exit 0；`npx jest --listTests …` 命中 76 个文件（49 个 persistence + 27 个 service），落盘后 78 个（多出两个新文件）。第 3、4 条**没跑基线**（合同只要求至少第 1、2 条）；全量现在是 0 失败，但「基线上有没有既存红」无从对照。

## 7. 偏差与已知限制

1. **C1**：①③ 限定名册内角色（合同字面是副本内全局）。理由与证据见最前面。
2. **DAO 读口多了 `characterIds`**（合同 §2.A 只写了 `limit` / `excludeIds`）：公平轮要「某角色最近的终态」，余量补齐要带名册，两处都要它。没有另写一套过滤口径。
3. **C2**：§3.2 的「不超过公平窗口」改钉为精确分布 + 上界。
4. **C3**：§3.2 夹具里 `awaiting_approval` 的时间位置是本单选的（合同没规定）；M1 靠它才红。
5. **「角色数很少（≤ 5）时结果与今天逐条相同」有前提**（合同 §2.B 末句）：
   - *成员*相同的前提是每个角色的任务数都在窗口内；若某角色历史多于窗口、别的角色用不满，余量补齐会装进比旧口径更多的历史（例：2 角色，A 有 100 条终态、B 有 1 条 ⇒ 旧 21 条，新 100 条）。这是 B3 的字面结果，未单写用例。
   - *顺序*相同的前提是角色之间的时间带不交错。不交错时逐条相同（回归对照两条已钉）；交错时旧 = 按名册分组，新 = 全局 `created_at` 升序（B4 点名的改动），成员不变——已单独钉住（`:351`）。同一角色内部的相对顺序不变。
6. **`taskWindow` 的语义变了**：不再是每角色的硬上限，而是公平轮的上限；在办与补齐可以让单个角色多于它（总量仍 ≤ `MAX_TASKS`）。选项注释已更新。生产没有调用方传它（恒为缺省 20）。
7. **在办把名额占到「每角色不足 1 条」时**，按名册顺序靠后的角色拿不到历史（`:262` 如实钉住：90 条在办 + 18 角色 ⇒ 只有前 10 个角色各 1 条）。
8. **Atlas 投影源同型问题未动**（合同点名不动）：`src/app/services/persistence/atlas-projection-source-node.ts:39` 起仍是「按名册顺序逐角色取窗口、总量截到 `MAX_TASKS`」（`:56-60`），名册靠后的角色在 Atlas 投影里照旧装不进任务。
9. **没有真机验证**：本单只到单测。发版后仍需按背景段的手动步骤复验（负暄的 B 那条 queued 应被执行、世界态里名册第 8 位之后的角色有任务）。
10. **平局顺序只在 DAO 层钉了**（在办同刻 id 升序、终态窗口同刻 id 降序）；装载层夹具的时间戳全局唯一，最终排序的「同刻按 id 字典序」没有单测。
11. 没有改钉任何既有断言；没有 push / PR / merge / rebase / amend。
