# 跨重启对账判死通道 R1+R2：两轮硬超时 aborted，代验合并（2026-12-16）

```text
R1: task_1797404420493_35（mission_1797404304223_46，dsh 试锋）
R2: task_1797413847832_41（mission_1797413772802_59，dsh 试锋，base=R1 快照 5d098967）
合并: a0697719（含 R1 实现 + R2 守卫/SPEC，父会话代验落地）
```

## 结果一览

- R1：1h 硬超时 aborted（idle_timeout 触发兜底 SIGTERM），死在守卫/SPEC/报告段之前；快照含实现主体 5 文件 +558 行（reconcile-death-channel.ts 450 行判死回执通道、index.ts 组合根接线、mcp task.ts/types.ts/context.ts 只读读口 reconcile_death）。无 worker 自报。
- R2：续作 R1 快照，1h 硬超时再次 aborted，死在报告段之前；快照含守卫 reconcile-death-channel.test.ts 892 行 7 例 + docs/MCP-SPEC.md reconcile_death 契约 32 行。无 worker 自报。
- 两轮 worker 均未交付 reports/weak-model 自报报告，本记录由父会话按实测数据如实补记，不含 worker 自报口径。

## 指标（父会话实测）

- 一次通过率：0/2（两轮均未在 1h 内完成自验闭环）。
- 返修轮数：1（R1 failed → R2 从快照续作；R2 failed 后未再派 R3，由父验代验收口）。
- 越界次数：0（两轮快照改动全部落在写范围内；R2 守卫/SPEC/报告路径均合规）。
- 有效产出留存率：R1 快照 558 行全部存活于合并；R2 快照 924 行（守卫+SPEC）全部存活于合并。两轮唯一缺失交付物为 worker 自报报告。
- 时间成本：R1 60 分钟 + R2 60 分钟 + 父验代验约 40 分钟（typecheck×2 + 定向 63 套 1090 例 + 全量 jest 13244 例）。

## 代验门禁（父会话真跑）

- worktree（2d7fccb3）：`npm run typecheck` 0；`npm run typecheck:tests` 0；`npx jest src/stratix-gateway/mcp/__tests__ --maxWorkers=1` 63 套 1090 例全绿（62 旧套 1083 + 新守卫 7）；全量 jest 13244 过/0 挂/19 skip（206s）。
- 主检出合并 a0697719 后 push，`git ls-remote` 核对 origin/master 同步。

## 教训与调度建议

- dsh 在「读大量既有源码 + 写长文件」类任务上吞吐慢：R1 前置阅读+450 行实现耗尽 1h；R2 写 892 行守卫耗尽 1h。同类大任务应拆小（≤400 行增量/单）或明确「先交付再补报告」的两段式。
- 两轮失败均非质量问题（快照父验全绿），是收尾时间预算不足；续作单从上一轮快照 base 起 worktree 的做法有效，避免重做。
- 硬超时 aborted 的任务 mission 自动 cancelled 且不可复活（G2 产品语义），代验落地依赖合并信息留痕——本记录与合并 message 即留痕本体。
