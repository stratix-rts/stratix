# agentcompat-e2e 通道证据：codex

> 生成：2026-12-18T22:36:40.845Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：codex
- adapter 落点：codex adapter（exec --json 双代事件兼容）
- 事件形态：`codex exec --json` JSONL（rollout v2 `type/item.*` 与 legacy `msg.*` 两代信封）
- Manifest 能力位：drivability/machineEvents = documented（本机真实调用样例缺）
- 版本证据锚点：
  - docs/AGENT-COMPAT.md §4.2（codex 0.174.0 已装；MCP Server 未确认）

## 底账样本总览

- 底账任务总数（该通道）：2
- 本报告取样：2 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）
- 样本状态分布：failed=2
- 每任务工件 session.log 覆盖：2/2

## 样本清单（可回放核对）

| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |
|---|---|---|---|---|
| task_1797121678812_9 | failed | 2026-12-13T00:27:58.812Z | 有 | 有 |
| task_1796529419256_4 | failed | 2026-12-06T03:56:59.256Z | 有 | 有 |

回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。

## 流式事件形状样例

> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。

样例来源：task_1797121678812_9（failed），session.log 前 4 行：

```
{"type":"task_started","payload":{"taskId":"task_1797121678812_9","summary":"# R2 返修：Adapter Manifest 投影形状钉子补 canCommit/deliveryMode（R1 全量 1 红差异修复）\n\n# SPEC · mission_1797121653049_3 · R2 返修：Adapter Manifest 投影形状钉子补 canCommit/deliveryMode\n\n## 背景\nR1（task_1797120228943_1，分支 stra…"},"createdAt":179…
{"type":"step","payload":{"label":"工作区已创建","detail":"stratix/task_1797121678812_9 @ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797121678812_9/worktree"},"createdAt":1797121680104,"sessionId":"session_task_run_1797121678816_15","seq":3}
{"type":"step","payload":{"label":"执行开始","detail":"agent=codex"},"createdAt":1797121680116,"sessionId":"session_task_run_1797121678816_15","seq":4}
{"type":"failed","payload":{"reason":"CLI 报错：Missing environment variable: `NEWAPI_API_KEY`."},"createdAt":1797121680392,"sessionId":"session_task_run_1797121678816_15","seq":5}
```

## 错误帧 / 死因样例

### task_1797121678812_9（failed）

- 终局原因（failed.reason 原文）：

```
CLI 报错：Missing environment variable: `NEWAPI_API_KEY`.
```

### task_1796529419256_4（failed）

- 终局原因（failed.reason 原文）：

```
CLI 报错：Reconnecting... 2/5 (unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: wss://api.openai.com/v1/responses, cf-ray: a6585d368e8c8a87-NRT)
```


## 取消 / 超时样例

取样里没有带真实取消/超时证据的样本（账本 status=cancelled 的行以「样本清单」为准）。

## 会话恢复证据

- 底账为该通道 1/2 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。
  - task_1797121678812_9 → session_id `01a26ccc-a3b9-7b83-82cb-3bff0502c753`
- 该通道底账里没有 mode=resume 的续发 step —— 只有锚落账，无续发留证。
- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。

## 与 §4.2 能力表的缺口（如实）

- 取样里无 completed 样本，成功路径的事件序列未覆盖。
