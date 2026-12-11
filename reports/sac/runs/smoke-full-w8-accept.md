# SAC 真机四项冒烟报告（smoke-full）
> 端点：`http://127.0.0.1:7724/mcp`｜driver：`external:xunji`（stratix_driver_status 检测（实例 wsp_sandbox)）｜worker：`sac-smoke-full`
> 开始：2026-12-11 14:20:07｜结束：2026-12-11 14:20:08｜退出码：1
## 0. 结论
- 冒烟红了：真机四项：3/4 绿｜清理：不干净｜判定：FAIL（明细见 §1/§2）。
## 1. 四项明细
| # | 项目 | 结果 | 明细 |
|---|---|---|---|
| a | tools/list 计数 ≥ 40 且含四拍 + goal 三工具 | ✅ | tools/list 49 件 ≥ 40；worker 四拍与 goal 三工具全部在线 |
| b | 入队测试任务（轻量 docs + echo 验收） | ✅ | task_id=task_1796998807560_1 status=queued |
| c | claim（driver-fallback）签发断言 | ✅ | identity:✓ task_id:✓ scope_token:✓ claim_epoch:✓ worktree:✓ lease:✓（token st_JQd…985w，worktree 已建） |
| d | complete 带令牌 → completed/delivered | ❌ | 交付被拒：stratix_task_complete：driver_not_active 项目「wsp_sandbox」当前由 driver「external:xunji」编排；driver「external:mcp」不是活跃驱动者，请先显式接管后再派单 |
## 2. 清理
- 测试任务 task_1796998807560_1 终态回读：running ❌（不是终态（status=running）—— 有未收尾的冒烟工件）
- 评审任务：30s 窗口内未出现（交付派生的入队是 fire-and-forget，可能被容量/幂等扫描拒了）—— 没有可清的遗留，不算红；不放心可查服务日志 [review] 行
## 3. 步骤时间线
| 步骤 | 工具 | 耗时 | 结果 |
|---|---|---|---|
| a 工具面 | `tools/list` | 27 ms | ✅ tools/list 49 件 ≥ 40；worker 四拍与 goal 三工具全部在线 |
| b 入队 | `stratix_task_enqueue` | 7 ms | ✅ task_id=task_1796998807560_1 status=queued |
| c 看池 | `stratix_task_claim(claim:false)` | 2 ms | ✅ 池首=task_1796998807560_1，候选 1 条 |
| c 认领 | `stratix_task_claim` | 966 ms | ✅ identity:✓ task_id:✓ scope_token:✓ claim_epoch:✓ worktree:✓ lease:✓（token st_JQd…985w，worktree 已建） |
| d 交付 | `stratix_task_complete` | 5 ms | ❌ stratix_task_complete：driver_not_active 项目「wsp_sandbox」当前由 driver「external:xunji」编排；driver「external:mcp」不是活跃驱动者，请先显式接管后再派单 |
| 清场 受控停止 | `stratix_task_cancel` | 304 ms | ❌ stratix_task_cancel：task_not_cancellable 任务「task_1796998807560_1」在本进程没有执行现场，无法受控停止（不能只改状态而让进程继续跑） |
## 4. 口径与说明
- 四项合同来自 reports/sac/R3-09-real-machine.md（真机四项实测）与 W8 切片 SPEC；门槛值（≥40 / 四拍 / goal 三工具）与 scripts/sac-doctor.mjs 第 5 项同源。
- 认领安全阀：认领前 claim:false 看池首，池首不是冒烟任务就拒绝认领（绝不消费真实任务），取消自己的测试任务并报红。
- complete 会触发引擎给交付派生一条 kind=review 的跨模型评审任务（fire-and-forget）；本脚本轮询到它即取消（跑完即清），窗口内没出现不算红、如实注明。
- 测试任务的写范围是独占 scratch 前缀（docs/sac-smoke-full-scratch）：入队校验拒绝空 allowedPaths，用唯一 scratch 前缀等价实现合同「allowedPaths 空、不占真实写面」的意图。
- 认领建出的隔离 worktree 归引擎的交付门禁管（交付后按既有 retain/归档语义收尾），本脚本不删引擎托管的工作区。
- 本脚本不握手直接 tools/call（与 sac-doctor 同款）；不 push、不动部署检出、不碰任何真实任务。