# agentcompat-e2e 通道证据：minimax

> 生成：2026-12-18T22:36:40.860Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：mcode（经 mise exec node@26 + npx）
- adapter 落点：minimax adapter（mcode exec 归一）
- 事件形态：`mcode exec --output-format stream-json`（旗标面 help 实读；真实事件样例缺）
- Manifest 能力位：auth = blocked（无登录态）；machineEvents = documented；版本/help 面 verified
- 版本证据锚点：
  - reports/agent-compat/task-217-01/probe.json（mcode 0.8.3 版本/help 实测）
  - src/app/services/cli-transport/adapters/__fixtures__/task-217-01/mcode-exec-nocredentials-0.8.3.txt

## 底账样本总览

- 底账任务总数（该通道）：65
- 本报告取样：6 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）
- 样本状态分布：failed=4 / completed=1 / cancelled=1
- 每任务工件 session.log 覆盖：17/65

## 样本清单（可回放核对）

| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |
|---|---|---|---|---|
| task_1797628050695_5 | failed | 2026-12-18T21:07:30.695Z | 有 | 有 |
| task_1797596315167_3 | failed | 2026-12-18T12:18:35.167Z | 无 | 有 |
| task_1797324633657_23 | completed | 2026-12-15T08:50:33.657Z | 有 | 有 |
| task_1797042226768_5 | cancelled | 2026-12-12T02:23:46.768Z | 无 | 无 |
| task_1797514271846_72 | failed | 2026-12-17T13:31:11.846Z | 无 | 有 |
| task_1797058327114_1 | failed | 2026-12-12T06:52:07.114Z | 有 | 有 |

回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。

## 流式事件形状样例

> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。

样例来源：task_1797628050695_5（failed），session.log 前 5 行：

```
{"type":"task_started","payload":{"taskId":"task_1797628050695_5","summary":"# reports/weak-model 指标周汇总生成器（试墨/minimax 试探）\n\n# reports/weak-model 指标周汇总生成器（试墨/minimax，scripts 零业务代码）\n\n## 目标\ndocs/WEAK-MODEL-EVAL.md 要求逐任务记录一次通过率/返修轮数/越界次数等指标，现散落在\nreports/weak-model/*.md。写一个只读扫描脚本生成…"},"createdAt":17…
{"type":"step","payload":{"label":"工作区已创建","detail":"stratix/task_1797628050695_5 @ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797628050695_5/worktree"},"createdAt":1797628053495,"sessionId":"session_task_run_1797628050698_5","seq":3}
{"type":"step","payload":{"label":"执行开始","detail":"agent=minimax"},"createdAt":1797628053514,"sessionId":"session_task_run_1797628050698_5","seq":4}
{"type":"step","payload":{"label":"死亡来源链","detail":"{\"exit\":4,\"cat\":\"crash_exit\",\"at\":1797628056643,\"paths\":{\"driver\":\"miss\",\"cgroup\":\"na\",\"audit\":\"na\",\"journal\":\"na\",\"dmesg\":\"na\"},\"timers\":\"idle=a;wall=a;reason=none\"}"},"createdAt":1797628056644,"sessionId":"sessio…
{"type":"failed","payload":{"reason":"CLI 异常退出：启动失败留证 ts=2026-12-18T21:07:36.643Z exit=4\n上游原文：mise WARN  tracking config: failed to ln -sf /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797628050695_5/worktree/.mise.toml /home/hotjp/.local/state/mise/tracked-configs/c124e0aac3acdea4:…
```

## 错误帧 / 死因样例

### task_1797628050695_5（failed）

- 终局原因（failed.reason 原文）：

```
CLI 异常退出：启动失败留证 ts=2026-12-18T21:07:36.643Z exit=4
上游原文：mise WARN  tracking config: failed to ln -sf /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797628050695_5/worktree/.mise.toml /home/hotjp/.local/state/mise/tracked-configs/c124e0aac3acdea4: Read-only file system (os error 30)
mcode exec failed: The run failed: current_local_runtime_v2_migration_failed:sqlite:runtime-state:open:The module '/home/hotjp/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3/build/Release/better_sqlite3.node'
was compiled against a different Node.js version using
NODE_MODULE_VERSION 147. This …
```
- 死亡来源链：`{"exit":4,"cat":"crash_exit","at":1797628056643,"paths":{"driver":"miss","cgroup":"na","audit":"na","journal":"na","dmesg":"na"},"timers":"idle=a;wall=a;reason=none"}`

### task_1797596315167_3（failed）

- 终局原因（failed.reason 原文）：

```
执行超时：调用超时，已终止进程
```
- 死亡来源链：`{"exit":143,"cat":"timeout","at":1797596915292,"sig":15,"paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=a;wall=f;reason=timeout"}`

### task_1797514271846_72（failed）

- 终局原因（failed.reason 原文）：

```
执行超时：调用超时，已终止进程
```
- 死亡来源链：`{"exit":143,"cat":"idle_timeout","at":1797514873741,"sig":15,"paths":{"driver":"hit","cgroup":"miss","audit":"miss","journal":"na","dmesg":"na"},"timers":"idle=0;wall=f;reason=timeout"}`


## 取消 / 超时样例

- 任务 task_1797628050695_5；status=failed；死因 cat=crash_exit（exit=4，timers=idle=a;wall=a;reason=none）；timeout_ms=1800000 / idle_timeout_ms=180000
- 任务 task_1797596315167_3；status=failed；死因 cat=timeout（exit=143，timers=idle=a;wall=f;reason=timeout）；timeout_ms=未单独设定 / idle_timeout_ms=300000
- 任务 task_1797514271846_72；status=failed；死因 cat=idle_timeout（exit=143，timers=idle=0;wall=f;reason=timeout）

> 取消/超时的裁决链在「死亡来源链」事件的 cat 字段：timeout / idle_timeout / cancelled / crash_exit。

## 会话恢复证据

- 底账为该通道 52/65 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。
  - task_1797596315167_3 → session_id `mvs_996e6c9c3bde4b02a5f2f909dbd09284`
  - task_1797324633657_23 → session_id `mvs_2b425df2075e47ae8ad45f5284a7870b`
  - task_1797514271846_72 → session_id `mvs_99d42fdd2c584875aca5a6cc804542d7`
- 该通道底账里没有 mode=resume 的续发 step —— 只有锚落账，无续发留证。
- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。

## 与 §4.2 能力表的缺口（如实）

- （本刀取样范围内未见结构性缺口；上游原始流样例仍以探测 fixture 为准。）
