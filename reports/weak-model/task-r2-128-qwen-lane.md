# task-r2-128-qwen-lane · 千问车道恢复 R2：WIP 5f524725 收编校验补完（worker 报告）

- worker：试锋（dsh）
- 任务：task_1797485592603_16（SPEC：千问车道恢复——WIP 收编校验补完）
- 工作区：`pwd` → `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797485592603_16/worktree`
- 分支：`git rev-parse --abbrev-ref HEAD` → `stratix/task_1797485592603_16`
- 基线：origin/master fb726b74（本分支 HEAD 同为 fb726b74）；WIP 基 c9c43967（现行三级探活）

## 0. 收编方式（逐字，不重写）

上轮 task_1797483518554_3 因 CC 上游 429 中断，遗留 WIP commit `5f524725`（基 c9c43967，7 文件 +1311/−8）。
收编前先核对：`git diff --stat c9c43967..fb726b74` 里与本单写域 7 文件**零重叠**
（基线演进只碰 task-engine、stratix-gateway、其它 __tests__，不碰 task-service.ts 与 cli-transport 域）⇒
WIP 增量可无损重放。

- `git cherry-pick -n` 需写主检出的 worktree index（只读文件系统，denied）⇒ 改用**逐文件落盘**：
  `git show 5f524725:<path> > <path>`（不碰 index、不 commit）。
- 落盘后核验：3 个改动文件的 `git diff fb726b74 -- <file>` 正文与 WIP 自身 diff **逐字节一致**；
  4 个新文件 `git hash-object` 与 `git rev-parse 5f524725:<path>` blob 哈希 **7/7 全对上**。
  即工作区状态 = fb726b74 + 纯 WIP 增量，零手写改动。

## 1. WIP 与现行三级探活兼容性（先读现行 runtime.ts 再动手）

现行 c9c43967 三级探活链（runtime.ts `onIdleDeadline`）顺序：
**冷启动宽限段（WIP 新增，置顶）→ git 提交活性 → 探活判死双条件（①进程树 ②会话事件流 ③CLI 状态）→ 判死**。

兼容性逐点核过：
- `sawFirstOutput` / `coldStartGraceMs` 判据只读观测（读 `effective.coldStartGraceMs` + `startedAt`，
  `startedAt` 锚 spawn 时刻，宽限窗**绝对有界**）；
- 宽限段只顺延不杀，但**记账照旧**（`idleExemptStreak += 1`、`idleDeferralStartedAt` 落账复用现行变量）⇒
  窗一过，豁免上限（`IDLE_EXEMPTION_MAX_CONSECUTIVE` / `MAX_DEFERRAL_FACTOR`）立即生效，上限防永久悬死语义不变；
- `warming` 只落 `IdleCheckInfo` 可选字段（老消费方字段形状不动）+ 日志行，**未新增任务相位取值**；
- adapter `prepare` 均 `...spawnOptions` 展开透传（抽查 openclaw.ts:518）⇒ `coldStartGraceMs` 不被 prepare 丢字段；
- 基线演进（c9c43967→fb726b74）与本域零重叠 ⇒ 无语义冲突面。

**结论：WIP 与现行探活兼容，不回退既有语义。**

## 2. 收编校验清单（D1–D4 三选一结论）

| # | 交付 | 结论 | 依据 |
|---|------|------|------|
| D1 | 预热探针 | **WIP 已覆盖** | lane-warmup.ts `runLaneWarmup`：闲置 >1h 才发（`laneLastUsedAt` 台账，无记录按闲置）、1-token ping、双保险有界等待（`timeoutMs` 交传输层 + 本模块 AbortController，`WARMUP_SETTLE_GRACE_MS=1000` 收尾余量）；超时/失败 ⇒ 直接放行 + 如实一行日志/埋点（task-service.ts `warmupLaneIfIdle`，成功失败两分支都记）。绝不无限等。ping 不带 workspace/执行环境（用例⑤钉住） |
| D2 | 看门狗千问宽限 | **WIP 已覆盖** | runtime.ts 冷启动宽限段：`sawFirstOutput`（仅真实 stdout 非空行置真，初始化记账不算）+ `coldStartRemainingMs`（窗从 `startedAt` 起算绝对有界）；窗内只顺延不杀但记账照旧；「warming」只落日志 + `IdleCheckInfo` 可选字段，**未新增任务相位取值**；复用现行豁免记账与上限语义（上限恒生效） |
| D3 | capacity=1 池容量表 | **WIP 已覆盖** | task-service.ts `LANE_TABLE`（冻结，键=lane，成员判定 `laneOf` 纯函数：modelKeywords 主判据 + agentKinds 过滤器为「与」）；键缺省不设 = 行为不变（`laneOfCharacter` 返回 null ⇒ 全链路零接线）；容量闸只让任务**留在队列**（不判死不失败），与限流熔断「spawn 前快速失败」分属两闸不冲突；预热 ping 走 `rawTransportFor`（绕开熔断闸，不占 half-open 名额、不结算熔断器）；释放车位时唤醒同车道队列 |
| D4 | 守卫用例 | **WIP 已覆盖** | task-service-lane.test.ts 5 例（预热实测：①挂载完成才派正式活+正式活带冷启动宽限、②刚用过不预热、③容量=1 排队、④非千问逐字不变门禁钉、⑤1h 阈值）；idle-cold-start-grace.test.ts 3 例（①窗内不杀+warming 回执+窗后照杀、③首 token 即失效、④没配宽限逐字不变）；lane-warmup.test.ts 9 例（成员判定 5 + 有界/如实/不碰工作区 4） |

**四项全「WIP 已覆盖」，无缺口、无实现错误。**

## 3. 验收（逐条独立跑，输出尾部）

```
[进度 1/5] npm run typecheck
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit
[task-engine dist] 清单已写入 …/packages/task-engine/dist/build-manifest.json fingerprint=aec64f63… files=21
exit=0                                        # 0 错

[进度 2/5] npm run typecheck:app
> stratix@0.1.0 typecheck:app
> npm run build:task-engine && tsc -p tsconfig.app.json --noEmit
[task-engine dist] 清单已写入 … build-manifest.json fingerprint=aec64f63… files=21
exit=0                                        # 0 错

[进度 3/5] npx jest src/app/services/cli-transport --silent
Test Suites: 17 passed, 17 total
Tests:       132 passed, 132 total
Time:        12.009 s
exit=0

[进度 4/5] npx jest src/app/__tests__/task-service-boot-requeue.test.ts --silent
Test Suites: 1 passed, 1 total
Tests:       11 passed, 11 total
Time:        4.065 s
exit=0

[进度 5/5] npx jest src/app/__tests__/task-service-lane.test.ts
          src/app/services/cli-transport/__tests__/idle-cold-start-grace.test.ts
          src/app/services/cli-transport/__tests__/lane-warmup.test.ts --silent
Test Suites: 3 passed, 3 total
Tests:       17 passed, 17 total
Time:        4.505 s
exit=0
```

（jest 均加 `--maxWorkers=1`，遵守单 CPU 密集任务纪律；5 条逐条独立跑，无并行堆跑。）

## 4. 交付清单（7 文件，与 WIP 逐字一致 + 本报告）

- 新：src/app/services/cli-transport/lane-warmup.ts（281 行）
- 改：src/app/services/cli-transport/runtime.ts（+80 看门狗宽限段）、transport.ts（+30 SpawnOptions.coldStartGraceMs / IdleCheckInfo.warming 段）
- 改：src/app/services/task-service.ts（+287 派单侧预热接线 + LANE_TABLE 池容量表）
- 新测：src/app/__tests__/task-service-lane.test.ts（331）、cli-transport/__tests__/idle-cold-start-grace.test.ts（124）、cli-transport/__tests__/lane-warmup.test.ts（186）
- 报告：reports/weak-model/task-r2-128-qwen-lane.md（本文件）

## 5. 红线自检

- 未切分支 / 未 push / 未开 PR / 未 merge / 未 commit；改动全部落在本 worktree。
- 只动写域内文件（7 代码文件 + 1 报告）；未碰主检出与其它 worktree（cherry-pick 被只读拒后即换纯落盘，未 retry）。
- 未新增任务相位取值（warming 只是显示语义）；探活/预热只读观测，不干预会话内容。
- Stratix 运行时零依赖 LRA 进程/CLI（本单改动不触 stratix-gateway / LRA）。
