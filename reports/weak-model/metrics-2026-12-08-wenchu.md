# 弱模型指标 · 2026-12-08 09:12–10:02 · 需求门 R1 / R2（mission_1796617749310_16）

| 项 | R1 | R2 |
|---|---|---|
| 任务 id | task_1796692354289_1 | task_1796693611136_4 |
| 角色 / 通道 | 验潮 / openclaw | 验潮 / openclaw |
| 自报模型 | newapi/glm-5.4 | newapi/glm-5.4 |
| 提交 | 39073414（基线 6d081188） | 60d5693c（基线 = R1 分支） |
| 用时 | 约 21 分钟 | 约 27 分钟 |
| 一次通过 | 是 | 是 |
| 返修轮数 | 0 | 0 |
| 越界文件数 | 0（scope passed） | 0（scope passed） |
| G2 交付门 | passed（四条命令） | passed（四条命令） |

## 父会话复核

- 集成树 `autopilot/mission-wenchu-final`（R1 + R2 叠在 6d081188 上）：typecheck / typecheck:app / typecheck:tests、eslint（11 个改动源文件）、`git diff --check` 全绿；**全量 jest 519 套（519 过 / 1 跳过）8471 条（8471 过 / 19 跳过）0 失败**。
- 合同用例在 R1 worktree 里由父会话重跑：11 套 226 条全绿。
- 冒烟（tsx 直调 `decideRequirementGate`）：答非所问却写 `conclusion: pass` 的对照单 ⇒ `rejected`，差距三条（含「结论写 pass，但有条目判 fail，按打回处理」）；有歧义的澄清单 ⇒ `awaiting_answers`；无歧义 ⇒ `passed`；没有裁定块 ⇒ `malformed`。
- core 改动只加了 `completionGuard` 端口（缺省不设 = 行为不变）与一枚拒绝码；守门自己抛异常按拒绝处理（fail closed）。

## 偏差裁决

- R2 的两枚专用错误码（`requirement_gate_unavailable` / `requirement_gate_not_passed`）没落：它们要同时改 `src/stratix-gateway/mcp/envelope.ts` 的错误码目录，而该文件不在 R2 写范围内。worker 暂借既有码（`internal_error` / `illegal_transition`），门与状态进 message、待答问题与差距进 hint，并写了最小改法。父会话接受，专用码由本单 R3 补齐（envelope.ts 进写范围）。
