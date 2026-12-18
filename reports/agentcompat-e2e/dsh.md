# agentcompat-e2e 通道证据：dsh

> 生成：2026-12-18T21:29:30.042Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：npx -y @deepseek-ai/dsh
- adapter 落点：dsh adapter（DSH_ENDPOINT 自声明模型路由）
- 事件形态：NDJSON 运行事件：session/status/text/thinking/tool_call/tool_result/final
- Manifest 能力位：drivability/machineEvents/finalStructuredOutput/session = verified；canCommit = blocked（snapshot-only 交付）
- 版本证据锚点：
  - src/app/services/cli-transport/manifest.ts dsh 段（headless@0.2.x；task_088 真机跑通）
  - src/app/services/cli-transport/adapters/__fixtures__/task-219/（0.2.2-rc.5 桩上游抓包）

## 底账样本总览

- 底账任务总数（该通道）：225
- 本报告取样：6 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）
- 样本状态分布：failed=4 / completed=1 / cancelled=1
- 每任务工件 session.log 覆盖：59/225

## 样本清单（可回放核对）

| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |
|---|---|---|---|---|
| task_1797619109793_1 | failed | 2026-12-18T18:38:29.793Z | 有 | 有 |
| task_1797618561065_7 | failed | 2026-12-18T18:29:21.065Z | 有 | 有 |
| task_1797609965342_7 | completed | 2026-12-18T16:06:05.342Z | 有 | 有 |
| task_1797615687484_18 | cancelled | 2026-12-18T17:41:27.484Z | 无 | 无 |
| task_1797551897906_20 | failed | 2026-12-17T23:58:17.906Z | 无 | 有 |
| task_1797510708358_52 | failed | 2026-12-17T12:31:48.358Z | 无 | 有 |

回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。

## 流式事件形状样例

> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。

样例来源：task_1797619109793_1（failed），session.log 前 20 行：

```
{"type":"task_started","payload":{"taskId":"task_1797619109793_1","summary":"# workspace-reconcile-guard 时序断言硬化（R3 返修）\n\n# workspace-reconcile-guard 时序断言硬化（mission_1797618530377_4 R2 返修 / P3）\n\n你是受派 worker（R2）。R1=task_1797617562843_3（验潮/minimax）15 分钟零输出被 idle 看门狗判死，零改动无可抢救；本单同题…"},"createdAt":1797…
{"type":"step","payload":{"label":"工作区已创建","detail":"stratix/task_1797619109793_1 @ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797619109793_1/worktree"},"createdAt":1797619111812,"sessionId":"session_task_run_1797619109809_1","seq":3}
{"type":"step","payload":{"label":"执行开始","detail":"agent=dsh"},"createdAt":1797619111833,"sessionId":"session_task_run_1797619109809_1","seq":4}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 92 字"},"createdAt":1797619172108,"sessionId":"session_task_run_1797619109809_1","seq":5}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 420 字"},"createdAt":1797619243581,"sessionId":"session_task_run_1797619109809_1","seq":6}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 513 字"},"createdAt":1797619370654,"sessionId":"session_task_run_1797619109809_1","seq":7}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 629 字"},"createdAt":1797619501551,"sessionId":"session_task_run_1797619109809_1","seq":8}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 777 字"},"createdAt":1797619586212,"sessionId":"session_task_run_1797619109809_1","seq":9}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 851 字"},"createdAt":1797619712937,"sessionId":"session_task_run_1797619109809_1","seq":10}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 1075 字"},"createdAt":1797619782920,"sessionId":"session_task_run_1797619109809_1","seq":11}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 1402 字"},"createdAt":1797619873760,"sessionId":"session_task_run_1797619109809_1","seq":12}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 1491 字"},"createdAt":1797619965379,"sessionId":"session_task_run_1797619109809_1","seq":13}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 1767 字"},"createdAt":1797620143085,"sessionId":"session_task_run_1797619109809_1","seq":14}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 1826 字"},"createdAt":1797620253282,"sessionId":"session_task_run_1797619109809_1","seq":15}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 1883 字"},"createdAt":1797620370762,"sessionId":"session_task_run_1797619109809_1","seq":16}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 2009 字"},"createdAt":1797620438245,"sessionId":"session_task_run_1797619109809_1","seq":17}
{"type":"step","payload":{"label":"空闲看门狗检查","detail":"静默 300023ms；主进程仍活；活跃子进程 1；裁决 豁免顺延"},"createdAt":1797620740629,"sessionId":"session_task_run_1797619109809_1","seq":18}
{"type":"step","payload":{"label":"死亡来源链","detail":"{\"exit\":143,\"cat\":\"timeout\",\"at\":1797620909921,\"sig\":15,\"paths\":{\"driver\":\"hit\",\"cgroup\":\"miss\",\"audit\":\"miss\",\"journal\":\"na\",\"dmesg\":\"na\"},\"timers\":\"idle=f;wall=f;reason=timeout\"}"},"createdAt":1797620909922,"se…
{"type":"output_tail","payload":{"text":"害。继续真实修改：两处心跳接上取消令牌。...上一步误插了占位坏行，立即修复 waitForSettledEvents 的心跳块。还要在 race 收尾后置位取消。改 waitForSettledEvents 的收尾行。......墙钟回到基线（6.5s、无退出延迟警告）。过一遍完整 diff 再进入验收。Diff 完整、断言零改动。进入验收第一关：套件 20 连跑（含负载交替）。20 连跑零红（含基线绿）。负载复跑硬化后版本（3 并发 + CPU 压力，压力进程用 timeout 自灭，不再用 pkill）。负…
{"type":"failed","payload":{"reason":"执行超时：调用超时，已终止进程"},"createdAt":1797620909949,"sessionId":"session_task_run_1797619109809_1","seq":21}
```

## 错误帧 / 死因样例

### task_1797619109793_1（failed）

- 终局原因（failed.reason 原文）：

```
执行超时：调用超时，已终止进程
```
- 死亡来源链：`{"exit":143,"cat":"timeout","at":1797620909921,"sig":15,"paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=f;wall=f;reason=timeout"}`

### task_1797618561065_7（failed）

- 终局原因（failed.reason 原文）：

```
已中断：任务已被 driver「external:xunji」请求停止：派单入口真源（stratix-autopilot 检出）停在 5b4a1b40，缺省 1800000 未生效→timeout_ms 未发→wall 600s 必杀；腿①警示真机已验证；发版升级 c55ca63d 后 R3 重派（调用被取消，已终止进程）
```
- 死亡来源链：`{"exit":143,"cat":"cancelled","at":1797618619445,"sig":15,"paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=a;wall=a;reason=aborted"}`

### task_1797551897906_20（failed）

- 终局原因（failed.reason 原文）：

```
执行超时：调用超时，已终止进程
```
- 死亡来源链：`{"exit":143,"cat":"timeout","at":1797555497985,"sig":15,"paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=a;wall=f;reason=timeout"}`


## 取消 / 超时样例

- 任务 task_1797619109793_1；status=failed；死因 cat=timeout（exit=143，timers=idle=f;wall=f;reason=timeout）；timeout_ms=1800000 / idle_timeout_ms=300000
- 任务 task_1797618561065_7；status=failed；死因 cat=cancelled（exit=143，timers=idle=a;wall=a;reason=aborted）；timeout_ms=未单独设定 / idle_timeout_ms=300000
- 任务 task_1797551897906_20；status=failed；死因 cat=timeout（exit=143，timers=idle=a;wall=f;reason=timeout）；timeout_ms=3600000 / idle_timeout_ms=600000

> 取消/超时的裁决链在「死亡来源链」事件的 cat 字段：timeout / idle_timeout / cancelled / crash_exit。

## 会话恢复证据

- 底账为该通道 195/225 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。
  - task_1797619109793_1 → session_id `session-21823e63-0c71-462d-954b-ac1f73b180c1`
  - task_1797618561065_7 → session_id `session-1e024c2a-6474-4b06-8976-d65229a961fa`
  - task_1797609965342_7 → session_id `session-57eed053-3122-463b-863a-b030d112af3c`
- 真实续发样本（steer 投递 mode=resume，追加指令在同一上游会话内续发）：2 条。
  - task_1797487274042_3（step「已追加指令」）→ 上游会话锚 `session-f9797209-20e2-447e-b13d-e111b11ee864`
  - task_1797527722434_1（step「已追加指令」）→ 上游会话锚 `session-dfab9572-254e-4b30-84be-f414672410a8`
- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。

## 与 §4.2 能力表的缺口（如实）

- （本刀取样范围内未见结构性缺口；上游原始流样例仍以探测 fixture 为准。）
