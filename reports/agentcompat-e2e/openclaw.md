# agentcompat-e2e 通道证据：openclaw

> 生成：2026-12-18T22:36:40.867Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：openclaw
- adapter 落点：openclaw adapter（agent --message --json 经本机 gateway）
- 事件形态：pretty-print JSON 单文档信封（runId/status/result.payloads/meta.agentMeta），非 jsonl
- Manifest 能力位：drivability/machineEvents/finalStructuredOutput/session/model = verified（task_055）
- 版本证据锚点：
  - src/app/services/cli-transport/manifest.ts openclaw 段（task_055 真机两轮，openclaw 2026.4.2）

## 底账样本总览

- 底账任务总数（该通道）：272
- 本报告取样：6 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）
- 样本状态分布：failed=4 / completed=1 / cancelled=1
- 每任务工件 session.log 覆盖：173/272

## 样本清单（可回放核对）

| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |
|---|---|---|---|---|
| task_1797617562843_3 | failed | 2026-12-18T18:12:42.843Z | 有 | 有 |
| task_1797614876281_11 | failed | 2026-12-18T17:27:56.281Z | 有 | 有 |
| task_1797613105450_7 | completed | 2026-12-18T16:58:25.450Z | 有 | 有 |
| task_1797017947750_24 | cancelled | 2026-12-11T19:39:07.750Z | 无 | 无 |
| task_1797574500202_1 | failed | 2026-12-18T06:15:00.202Z | 有 | 有 |
| task_1797583678528_17 | failed | 2026-12-18T08:47:58.528Z | 无 | 有 |

回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。

## 流式事件形状样例

> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。

样例来源：task_1797617562843_3（failed），session.log 前 8 行：

```
{"type":"task_started","payload":{"taskId":"task_1797617562843_3","summary":"# workspace-reconcile-guard 时序断言硬化（两轮 flaky 实证）\n\n# workspace-reconcile-guard 时序断言硬化（mission_1797616351241_31 / P3）\n\n你是受派 worker。单点活：把一个连续 flaky 的套件钉稳，断言语义零放宽。\n\n## 背景（两轮实证）\n- 全量 jest（950+ 套件/14500+ 测试…"},"createdAt":1…
{"type":"step","payload":{"label":"工作区已创建","detail":"stratix/task_1797617562843_3 @ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797617562843_3/worktree"},"createdAt":1797617564805,"sessionId":"session_task_run_1797617562847_3","seq":3}
{"type":"step","payload":{"label":"执行开始","detail":"agent=openclaw"},"createdAt":1797617564827,"sessionId":"session_task_run_1797617562847_3","seq":4}
{"type":"step","payload":{"label":"空闲看门狗检查","detail":"静默 300015ms；主进程仍活；活跃子进程 1；裁决 豁免顺延"},"createdAt":1797617864863,"sessionId":"session_task_run_1797617562847_3","seq":5}
{"type":"step","payload":{"label":"空闲看门狗检查","detail":"静默 600074ms；主进程仍活；活跃子进程 1；裁决 豁免顺延"},"createdAt":1797618164922,"sessionId":"session_task_run_1797617562847_3","seq":6}
{"type":"step","payload":{"label":"空闲看门狗检查","detail":"静默 900103ms；主进程仍活；活跃子进程 1；裁决 判死 idle_timeout"},"createdAt":1797618464951,"sessionId":"session_task_run_1797617562847_3","seq":7}
{"type":"step","payload":{"label":"死亡来源链","detail":"{\"exit\":143,\"cat\":\"idle_timeout\",\"at\":1797618465036,\"sig\":15,\"paths\":{\"driver\":\"hit\",\"cgroup\":\"miss\",\"audit\":\"miss\",\"journal\":\"na\",\"dmesg\":\"na\"},\"timers\":\"idle=f;wall=a;reason=idle_timeout\"}"},"createdAt":1797618…
{"type":"failed","payload":{"reason":"空闲超时：连续 300000ms 无输出，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）"},"createdAt":1797618466036,"sessionId":"session_task_run_1797617562847_3","seq":9}
```

## 错误帧 / 死因样例

### task_1797617562843_3（failed）

- 终局原因（failed.reason 原文）：

```
空闲超时：连续 300000ms 无输出，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）
```
- 死亡来源链：`{"exit":143,"cat":"idle_timeout","at":1797618465036,"sig":15,"paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=f;wall=a;reason=idle_timeout"}`

### task_1797614876281_11（failed）

- 终局原因（failed.reason 原文）：

```
执行超时：调用超时，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）
```
- 死亡来源链：`{"exit":143,"cat":"timeout","at":1797615476355,"sig":15,"name":"SIGTERM","paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=f;wall=f;reason=timeout"}`

### task_1797574500202_1（failed）

- 终局原因（failed.reason 原文）：

```
执行超时：调用超时，已终止本地 CLI 进程；网关侧执行体已确认中止（run 1 个）
```
- 死亡来源链：`{"exit":143,"cat":"timeout","at":1797576300282,"sig":15,"name":"SIGTERM","paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=f;wall=f;reason=timeout"}`


## 取消 / 超时样例

- 任务 task_1797617562843_3；status=failed；死因 cat=idle_timeout（exit=143，timers=idle=f;wall=a;reason=idle_timeout）；timeout_ms=3600000 / idle_timeout_ms=300000
- 任务 task_1797614876281_11；status=failed；死因 cat=timeout（exit=143，timers=idle=f;wall=f;reason=timeout）；timeout_ms=未单独设定 / idle_timeout_ms=300000
- 任务 task_1797574500202_1；status=failed；死因 cat=timeout（exit=143，timers=idle=f;wall=f;reason=timeout）；timeout_ms=1800000 / idle_timeout_ms=300000

> 取消/超时的裁决链在「死亡来源链」事件的 cat 字段：timeout / idle_timeout / cancelled / crash_exit。

## 会话恢复证据

- 底账为该通道 84/272 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。
  - task_1797613105450_7 → session_id `77e7caa9-573f-453f-8406-dbec80d495ef`
- 真实续发样本（steer 投递 mode=resume，追加指令在同一上游会话内续发）：1 条。
  - task_1797489904053_12（step「已追加指令」）→ 上游会话锚 `7b70152b-0c19-41d9-a125-3eea48a72cd1`
- 另有 3 条 steer 重发走 mode=restart（新会话重发，不属于同会话恢复，一并如实列出）：
  - task_1797536908124_21（step「已追加指令」）→ 会话锚 `1d72d95c-8510-428a-9db5-7dfa5223a950`
  - task_1797541359507_33（step「已追加指令」）→ 会话锚 `555ff17a-c4f3-42e3-873a-6bea8887879d`
- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。

## 与 §4.2 能力表的缺口（如实）

- （本刀取样范围内未见结构性缺口；上游原始流样例仍以探测 fixture 为准。）
