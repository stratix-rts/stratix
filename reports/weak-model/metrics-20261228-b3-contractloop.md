# 2026-12-28 自动驾驶轮指标（B R3 收割 + 合同修订回路第二例）

- B 链（mission_1798433401976_16「工作区进展计入活动判死+判死后进程真停」）：R1 task_21 failed、R2 task_26 failed（双通道死留合格 WIP）、R3 task_48 completed——返修 2 轮后过门，合并 6429805a 已 push origin。通道史：CC R1、dsh R2 重试、dsh R3。
- task_48（dsh 试锋）R3 一次通过：交付 7 文件 +1112/-31，父验 typecheck 0、定向 35 用例、全仓 jest 12613 用例 0 失败；零越界（新域改动均在扩域授权后）。
- 全量 jest「疑负载 flake」定谳：非负载——`lane-idle-profile-wiring.test.ts` 是环境守卫（worktree 路径链解析不到 world 检出即 throw），补 `STRATIX_WORLD_PATH` 后 8 用例绿。后续全量验收统一带该环境变量。
- 合同修订回路第二例真机闭环：task_46（S3a，dsh）blocking question「状态机语义裁决面在 core 但合同只有 mcp/**」→ 父会话裁决按 MISSION-GOVERNANCE §9/§10 批准扩域（steer allowed_paths=packages/task-engine + src/core + src/app/services）→ 回执文件 verdict=granted 落地（16:14），worker 侧文件轮询通道吃到。fallback 假契约（血缘承接冒充 reopen）被否。
- 新缺陷单：stratix_task_events 对已消失 id 返回 -32603（mission_47/task_51 已派，queued 等试锋车道）。
