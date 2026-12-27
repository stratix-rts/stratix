# SAC FIX6 · R5 评审收修（major 清单 + 评审 minor）

- 分支 `sac/fix6-r5-majors`，基线 `fcc631c5`；合同 = `reports/sac/REVIEW5-wave-a.md`（评审人 worktree 逐字拷贝入库，见第 6 条）。
- 裁决遵守：E14-M1（开关零效果）父会话已裁决「接受为机制落地」—— 本单未触碰 E14 的 wake-adapter 开关逻辑，只按 N1 改退出上报路径；未触碰 core/goal。
- 纪律：测试不删、不 skip、断言未放宽；每条 major 配修前红 / 修后绿的反例；门禁五条经 cpu-lock 串行真实跑。

## 0. 清单核销

| # | 项 | 状态 | 提交 |
|---|---|---|---|
| 1 | N1 major：备选认领路径退出上报绑定票实际换来的任务 | ☑ | `d293ba94` |
| 2 | L1-M1 major：instance-loader 三处 upsertTask 写路径漏投影同步 | ☑ | `c53c97ee` |
| 3 | L1-M2 major：rebuild 哨兵陈旧残留不自愈 ⇒ 全部投影同步静默停更 | ☑ | `4d619d49` |
| 4 | L1-M3 major：救场 CLI 把滞后非原子落盘的磁盘库当活真相 | ☑ | `6274020c` |
| 5 | L1-M4 major：`## notes` 标记未行首锚定，正文含字面量即往返不变式破 | ☑ | `ee656c7b` |
| 6 | 评审 minor：MCP-SPEC §3.2 版本残留 + §4.5 名单句 + E15 报告同步 | ☑ | `c3644038` |

## 1. N1 —— 备选认领路径退出上报（`d293ba94`）

**修法**
- `src/app/services/dispatch-pump-service.ts:170`：`recallConsumedWakeTicket` 端口类型放宽为可回 `{ consumedEpoch?; consumedForTaskId? }`（wake-ticket 召回在 `src/core/task/wake-ticket.ts` 本就带 `consumedForTaskId`，泵侧此前只取了半份）。
- `src/app/services/dispatch-pump-service.ts:515,530`：`onProcessExit` 召回票据后取 `endedTaskId = recalled?.consumedForTaskId ?? info.taskId`，`endPullTaskRound` 与日志行都上报这个 id —— 绑定票被合法换成备选时，退出收尾的是**备选**，不是计划点名的首选（与 task-service 的 `resolvePullResultHolder` 口径一致）。日志附注写明换票事实。
- wake-adapter 未动（评审口径：它只递 secret）；`stratix-service.ts:733` 递整份 WakeTicketRecord，类型已兼容。

**反例**（`src/app/__tests__/dispatch-pump-service.test.ts`，「SAC FIX6 · N1」）：`recallConsumedWakeTicket: () => ({ consumedEpoch: 1, consumedForTaskId: 't-alt' })`，断言 `ends == [{ taskId: 't-alt', outputTail: '', claimEpoch: 1 }]` 且日志含 `任务=t-alt` / `epoch=1` / 合法换票注记。修前（基线回放）红：`ends` 收到 `taskId: 't1'`（首选）；修后绿：36/36。

## 2. L1-M1 —— 开机旁路写接上账本投影（`c53c97ee`）

**修法**（评审点名的三处 upsertTask + boot 调用链全接；fire-and-forget：投影失败只告警，绝不碰对账主路径）
- `src/app/services/persistence/instance-loader-node.ts:221,268,300`：running 对账的同步段与 rescue 追加段各加 `syncLedger?` 注入口并同拍跟写；
- `src/app/services/persistence/instance-loader-node.ts:350,435`：queued 对账同款（作废段跟写）；
- `src/app/services/persistence/instance-loader-node.ts:513,662`：`SqliteInstanceDataSourceOptions.syncLedger?` 透传进 `read()` 内部的 enter 侧对账；
- `src/stratix-gateway/service/storage.ts:163,864`：`ServiceStorage.syncTaskProjection?` 暴露（旁路写点的投影补口，与 persistTask 内部跟写同一闭包，未起投影时空转）；
- `src/stratix-gateway/service/boot.ts:509,865,907`：三处接线 —— 实例数据源（project.enter 路径）、开机 queued 对账、开机 running 对账。

**反例**
- e2e（`src/stratix-gateway/service/__tests__/boot-requeue-on-boot.test.ts`，真库真开机真 storage）：种一条 running 行 → boot → 断言 `<dataDir>/ledger/tasks/<id>.md` 落位且 `- phase: failed` + `- outcome failed at=`。修前红：md 10s 等不到（`waitFor` 超时，1 failed / 5 passed）；修后绿。
- 单测（`task-orphan-reconcile.test.ts` / `task-orphan-queued-reconcile.test.ts` 各 2–3 条）：同调内容 = 落库的那一行、终态行不碰、投影口抛错不伤主路径（库行照落 failed + 日志点名）、数据源透传到位。
- 汇总绿：5 suites 43/43（含 storage / instance-loader 回归）。

## 3. L1-M2 —— 陈旧重建哨兵自愈（`4d619d49`）

**修法**
- `src/app/services/ledger-projection-service.ts:91,184-197`：哨兵写 `pid`（`:226` 写入口）；`sentinelIsStale`（无 pid 旧格式 = 残留；外部 pid 死 = 残留；超 TTL 1h = 按 pid 复用兜底；**自己的 pid 不判陈旧** —— 本进程 rebuildAll 失败留下的中断痕迹按合同保留）；`healStaleSentinel` 清理 + 告警。
- `:226,290,353`：syncTask 入口、rebuildAll 起点、服务创建（引擎启动）三处自愈 —— 一次失败的 rebuild 不再静默停掉全部投影同步。
- `scripts/stratix-ledger.mjs:174-214`（CLI 入口同尺）：陈旧顺手清 + 活哨兵如实报告；`:409-426` rebuild 的 SIGINT/SIGTERM 守卫先撤哨兵再退（少留第一道）；哨兵在**首条查询成功之后**才落（坏库中断不残留）。

**反例**（修前红 / 修后绿，本轮补跑留档 `/tmp/sac-fix6/l1m2-red.txt`）
- 服务侧 6 条（`ledger-projection-service.test.ts`「陈旧哨兵自愈」组）：死 pid 自愈后同步恢复（修前永久跳过）、无 pid 旧格式同款、启动清残留、活外部 pid 超 TTL 判陈旧、**自己的 pid 即使 mtime 很老也不自愈**（合同保留）、活哨兵照旧跳过。基线回放：4 failed / 15 passed（两条「不自愈」合同用例在基线同样通过，符合预期）；修后全绿。
- CLI 侧 3 条（`tests/stratix-ledger-cli.test.ts`）：陈旧清理 / 活哨兵只报告、哨兵在首条查询后落（坏库 exit 1 且无残留）、带 pid 成功撤除 + list 入口清同类残留。

## 4. L1-M3 —— 救场 CLI 不把滞后快照当活真相（`6274020c`）

**修法**
- `src/stratix-database/sqlite-adapter.ts:190-192`：`save()` 收敛为 `saveAtomically()` 同一原子手势（export → 临时文件 → rename）—— 消灭 writeFileSync 直写的半截写窗口：并发读口（救场 CLI / 运维复制库文件）不再读到 0 字节或截断库。
- `scripts/stratix-ledger.mjs`：快照 mtime 记录（`:252,291-300`）；**比快照新的投影不覆盖**（`:448-470`，跳过逐条明示 + 计数进 stdout）；**孤儿改隔离不清除**（`:432,486-494`，移进 `ledger/orphaned/` 可随时挪回 —— 任务行不在快照里 ≠ 真孤儿，活引擎 ≤100ms 防抖未落盘）；rebuild / verify 输出快照 mtime，verify 两种结论（ok / 漂移）都带「比对基准 = 磁盘快照」说明（`:540-570`）。

**对评审建议的取舍**：评审列的三案中「请求引擎 flush 后再读」不可行 —— CLI 与引擎无 IPC 通道，sql.js 也没有 WAL 只读口；落地为评审同列的「明示滞后 + 孤儿 mtime 处理」＋ skip-if-newer（防回退）与落盘原子化（消灭撕裂窗源头）。孤儿处理在评审的「mtime 守卫 / 隔离」两案中选了**隔离**：mtime 守卫会破坏既有『孤儿投影清除』用例与幂等语义，且删错不可恢复。

**反例**（修前红 / 修后绿，`/tmp/sac-fix6/l1m3-red.txt`：3 failed / 12 passed；修后 3 suites 34/34）
- 适配器（`src/stratix-database/__tests__/sqlite-adapter-save.test.ts`）：**写一半崩进程**（writeFileSync 只落前 16 字节即抛）⇒ 目标库仍是上一次的完整整库（修前目标被截断报废）；成功路径无 tmp 残留 + 新连接读回整库（save / scheduleSave 同手势）。
- CLI ×2（`tests/stratix-ledger-cli.test.ts`）：引擎已推进 completed 的投影不被滞后 rebuild 回退到 queued（修前被回写），verify 如实报漂移并明示基准（修前同样的比对伪装成绝对真相、甚至假 ok）；孤儿隔离进 `ledger/orphaned/`（修前 unlink 删错不可恢复）。

## 5. L1-M4 —— `## notes` 标记行首锚定（`ee656c7b`）

**修法**
- `src/core/ledger/ledger-projection.ts:310`：新导出 `findLedgerNotesHeading(content)`，正则 `/^[ \t]*## notes[ \t]*$/gm`，回**首个**行首锚定命中；`extractLedgerNotes`（`:324`）与 `appendLedgerNote`（`:349`）改用同一判定 —— 标题 / err 正文里含 `## notes` 字面量（非行首）不再被误认段标。

**对评审建议的偏差（一处，已在代码注释说明）**：评审写「取最后一次出现」；实现取**首个**行首锚定命中 —— notes 正文里合法存在的嵌套 `## notes` 标题会被「取最后」截断，往返不变式（extract ∘ append = id）反而保不住；首锚定下整段完整保留。已有边界用例钉住该语义（嵌套标题不截断）。

**反例**：行为探针（`/tmp/sac-fix6/growth-probe.mjs`，动态 import 基线/修复模块）—— 标题含 `## notes` 字面量的任务四次 persist：基线 363→532→701→870 字节逐次膨胀且 `verify-stable:false`（段标误判致 notes 反复重建）；修复版 194×4 稳定 `verify-stable:true`。用例侧：标题字面量往返 4 次渲染稳定 + verify 稳定；err 字面量同款；边界（非行首 = -1、真标题命中、嵌套不截断）。

## 6. 评审 minor —— MCP-SPEC 版本残留 + 名单句（`c3644038`）

- `docs/MCP-SPEC.md`：§2.38–§2.40 三节标题与导语、§3.4 只读/写面清单、§4.2 增量段共 **9 处** goal 版本标注 v1.37 → v1.41（grep 验证残留只剩 `:240,:2116,:2129,:2953,:3481` 五处 FIX5「回执唯一绑定」锚点，按评审要求原样保留）；§5 演进表 v1.41 行挪到表顶（本表按版本倒序）；抬头 `Spec v1.34` → `v1.41`；§4.5 入参载体名单句按 §2.1 十件白名单补齐（worker 五件 + `stratix_review_submit` + 四件只读），修前停在五件口径。
- `reports/sac/E15-goal-hillclimb.md:97`：SPEC 版本 v1.37 → v1.41 同步。
- `reports/sac/REVIEW5-wave-a.md`：评审合同 315 行逐字入库（`cmp` 通过）。

## 7. 门禁五条（真实输出，cpu-lock 串行）

| # | 门禁 | 结果 | 证据 |
|---|---|---|---|
| 1 | `npm run typecheck` | ✅ exit=0 | task-engine dist fingerprint=3ac02fdb… files=9；tsc --noEmit 无输出。首跑红：`cp -al` 带来的 workspace 软链 `node_modules/@stratix-rts/task-engine` 指向 fix5 检出的陈旧 dist（缺 goal 导出）—— 重指本检出 + 重建 dist 后绿（非代码问题） |
| 2 | `npx eslint --cache`（本单 7 个改动源文件） | ✅ 0 error / 0 warning | pump / ledger-projection(core) / ledger-projection-service / sqlite-adapter / instance-loader-node / storage / boot；JSON 留档 `/tmp/sac-fix6/eslint.json`（测试路径不列 —— 仓内 ignorePatterns 覆盖 tests/ 与 `__tests__/`，列了判死） |
| 3 | 定向 jest（10 套） | ✅ 130 passed / 0 failed | pump + core ledger-projection + projection-service + CLI + adapter + 两份对账 + boot-requeue + storage + instance-loader，`--maxWorkers=1` |
| 4 | 全量 jest `--maxWorkers=4` | ✅ 604 suites passed / 1 skipped；**10342 passed / 19 skipped / 0 failed**；76.4s | 含本单全部新用例；含 test:arch（src/architecture） |
| 5 | `git diff HEAD --check` | ✅ exit=0 | 无空白错误 |

每条反例的修前红均为真实回放（基线文件用 `git show <commit>:<path>` 覆盖后跑，修后恢复）：
N1 红 `ends` 收到首选 `t1`；L1-M1 红 e2e `等待条件超时：账本投影 md 落位`（10s）；L1-M2 红 4 failed / 15 passed；L1-M3 红 3 failed / 12 passed（含「跳过比快照新的投影」缺字、orphaned/ 文件缺失、目标库截断）；L1-M4 红探针 363→870 膨胀 + verify 不稳。

## 8. 未闭环项 / 移交

- **无未闭环 major**。E14-M1 按裁决不动；通路（openclaw exec 不支持续接旗标）另立项，非本单范围。
- L1-M3 的「CLI↔引擎协调取真相」（评审 E15-M1 提及的同款）依赖 IPC 通道，属独立立项；当前以「明示滞后 + 不回退 + 可恢复隔离」把误信号面压到零。
- 遗留观察：全量 jest 76s（上轮 45.6s），体量自然增长，未超 cpu-lock 预算；`node_modules` 硬链接克隆的 workspace 软链陷阱见门禁 #1 记录，后续新检出照此处理。
