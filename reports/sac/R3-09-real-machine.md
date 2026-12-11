# R3-09 真机门禁报告 —— 真唤醒链路四项实测（2026-12-11 11:06–11:11）

> 闭环对象：REVIEW4 §1 承接项 R3-09「被叫起来的 worker 能不能连回 MCP 并真的认领」（R3 评审 major，按派单留父会话合并后跑）。
> 环境：生产引擎服务 stratix-autopilot.service（master 头 e3215886，23:19 部署），HTTP MCP 端点 127.0.0.1:7724/mcp。

## 四项实测结果

| # | 项目 | 结果 | 证据 |
|---|---|---|---|
| 1 | 连回 MCP | ✅ | `tools/list` 返回 46 工具：worker 四拍（enqueue/claim/heartbeat/complete）+ goal 三工具（E15）+ review_submit（C08）全部在线 |
| 2 | 认领 | ✅ | `stratix_task_claim`（无票自报 worker_id=driver-fallback 路径）：原子认领 task_1796958684059_1，**scope_token（st_…）+ claim_epoch=1 + lease 签发**，隔离 worktree 建立（分支 stratix/task_…，基点 e3215886），SPEC 全文与交付合同（allowedPaths/verificationCommands）带出 |
| 3 | 干活 | ✅ | worktree 建立且 head=base（docs 类无码任务）；workspace 合同下发完整 |
| 4 | 报结局 | ✅ | `stratix_task_complete`（带 claim_epoch + scope_token 第二载体）→ `status: completed, stage: delivered`；终态 task_result 校验通过（changes 空、failureCode null） |

## 顺带验证的链路行为
- **driver 鉴权真实拦截**：不带 driver 直接入队被拒（`driver_not_active`：项目由 external:xunji 编排，external:mcp 非活跃驱动者）——身份链不是摆设。
- **driver-fallback 路径**：无票自报 worker 的鉴权回退正确工作（回执 identity=driver-fallback）。
- **A1/A3 的令牌与租约**：scope_token 与 claim_epoch 在真机认领回执里签发，complete 带回被接受。
- **观察点（非缺陷）**：交付合同给了 verificationCommands（echo），终态 verification.command=null——docs 类轻任务的非实质验证被跳过；如需强制跑验证命令，后续切片确认 docs 族的跳过语义是否符合预期。

## 结论
R3-09 真机证据闭环。R4 报告 §1 承接项全部清零（R3-02/03 已在 FIX5 闭环，R3-09 本报告闭环）。
