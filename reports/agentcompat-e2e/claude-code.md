# agentcompat-e2e 通道证据：claude-code

> 生成：2026-12-18T22:36:40.844Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：claude
- adapter 落点：src/app/services/cli-transport/adapters 下 claude-code adapter
- 事件形态：stream-json（NDJSON）：system/init → thinking_tokens 心跳 → assistant → result 信封
- Manifest 能力位：drivability/machineEvents/finalStructuredOutput/session = verified（ADAPTER_MANIFEST_EVIDENCE）
- 版本证据锚点：
  - reports/agent-compat/task-217-01/probe.json（claude CLI 2.1.337 真机探测，glm-5.3-flash 后端）
  - reports/agent-compat/task-217-01/evidence/claude-01-result-json.json

## 底账样本总览

- 底账任务总数（该通道）：395
- 本报告取样：6 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）
- 样本状态分布：failed=4 / completed=1 / cancelled=1
- 每任务工件 session.log 覆盖：260/395

## 样本清单（可回放核对）

| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |
|---|---|---|---|---|
| task_1797586366805_34 | failed | 2026-12-18T09:32:46.805Z | 无 | 有 |
| task_1797586321171_32 | failed | 2026-12-18T09:32:01.171Z | 无 | 有 |
| task_1797631882137_3 | completed | 2026-12-18T22:11:22.137Z | 有 | 有 |
| task_1797563805599_24 | cancelled | 2026-12-18T03:16:45.599Z | 无 | 无 |
| task_1797585252307_27 | failed | 2026-12-18T09:14:12.307Z | 无 | 有 |
| task_1797584415990_20 | failed | 2026-12-18T09:00:15.990Z | 无 | 有 |

回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。

## 流式事件形状样例

> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。

样例来源：task_1797631882137_3（completed），session.log 前 7 行：

```
{"type":"task_started","payload":{"taskId":"task_1797631882137_3","summary":"# 发版验收 ed303063：autopilot 新版真机（织云/CC，纯报告）\n\n# 发版验收 ed303063：autopilot 新版真机（织云/CC，纯报告）\n\n## 目标\n发版即验证（owner 2026-12-04 18:37 要求）：自动驾驶服务已重启到最新 master ed303063\n（含 LPC环境③ 植被/地面场景生成器）。本任务在新版服务上真机执行并留证。\n\n## 要…"},"createdAt":…
{"type":"step","payload":{"label":"工作区已创建","detail":"stratix/task_1797631882137_3 @ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797631882137_3/worktree"},"createdAt":1797631884242,"sessionId":"session_task_run_1797631882144_3","seq":3}
{"type":"step","payload":{"label":"执行开始","detail":"agent=claude-code"},"createdAt":1797631884260,"sessionId":"session_task_run_1797631882144_3","seq":4}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 860 字"},"createdAt":1797631948464,"sessionId":"session_task_run_1797631882144_3","seq":5}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 1183 字"},"createdAt":1797632023811,"sessionId":"session_task_run_1797631882144_3","seq":6}
{"type":"output_tail","payload":{"text":"git diff --stat` 为空（树内容零变化），且本次发版内容在 `src/world/appearance/`（world/前端侧），后端 bundle 不含该路径，故不构成回归。\n\n## 交付\n\n- 报告：`reports/release-acceptance/ed303063.md`（365 行），已提交到 `stratix/task_1797631882137_3`（commit `75ed1819`），**仅此 1 个文件**，worktree 零其他产物。\n- 取证脚本与渲染产物全落…
{"type":"completed","payload":{"summary":"I'll start by confirming my working directory and branch.Working dir and branch confirmed, HEAD is already at `ed303063`. Now let me find the version read ports.Live service is up on `ed303063`. Now …"},"createdAt":1797632040421,"sessionId":"session_task_run…
```

## 错误帧 / 死因样例

### task_1797586366805_34（failed）

- 终局原因（failed.reason 原文）：

```
CLI 触发上游限流：429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)
上游原文：{"message":"429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",\"message\":\"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)\"},\"request_id\":\"077433c7e1069456004dcd57db573e06\"}","status":429,"formatted":"429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)","connection":null,"isNetworkDown":false,"rateLimits":null,"noResponse":null}
```
- 死亡来源链：`{"exit":null,"cat":"quota_death","at":1797587144634,"via":"driver","paths":{"driver":"hit","cgroup":"na","audit":"na","journal":"na","dmesg":"na"},"timers":"idle=a;wall=a;reason=rate_limited"}`
- 上游限流帧：kind=quota_exhausted，message=429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)

### task_1797586321171_32（failed）

- 终局原因（failed.reason 原文）：

```
CLI 触发上游限流：429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)
上游原文：{"message":"429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",\"message\":\"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)\"},\"request_id\":\"077433c7cf00fda40032039fdb9ac7b9\"}","status":429,"formatted":"429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)","connection":null,"isNetworkDown":false,"rateLimits":null,"noResponse":null}
```
- 死亡来源链：`{"exit":null,"cat":"quota_death","at":1797587145156,"via":"driver","paths":{"driver":"hit","cgroup":"na","audit":"na","journal":"na","dmesg":"na"},"timers":"idle=a;wall=a;reason=rate_limited"}`
- 上游限流帧：kind=quota_exhausted，message=429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)

### task_1797585252307_27（failed）

- 终局原因（failed.reason 原文）：

```
CLI 触发上游限流：429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)
上游原文：{"message":"429 {\"type\":\"error\",\"error\":{\"type\":\"rate_limit_error\",\"message\":\"已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)\"},\"request_id\":\"077433d5be67a77fba11e8985bfbbc69\"}","status":429,"formatted":"429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)","connection":null,"isNetworkDown":false,"rateLimits":null,"noResponse":null}
```
- 死亡来源链：`{"exit":null,"cat":"quota_death","at":1797587158432,"via":"driver","paths":{"driver":"hit","cgroup":"na","audit":"na","journal":"na","dmesg":"na"},"timers":"idle=a;wall=a;reason=rate_limited"}`
- 上游限流帧：kind=quota_exhausted，message=429 已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)


## 取消 / 超时样例

- 任务 task_1797586366805_34；status=failed；死因 cat=quota_death（exit=?，timers=idle=a;wall=a;reason=rate_limited）；timeout_ms=3600000 / idle_timeout_ms=300000
- 任务 task_1797586321171_32；status=failed；死因 cat=quota_death（exit=?，timers=idle=a;wall=a;reason=rate_limited）；timeout_ms=3600000 / idle_timeout_ms=300000
- 任务 task_1797585252307_27；status=failed；死因 cat=quota_death（exit=?，timers=idle=a;wall=a;reason=rate_limited）；timeout_ms=3600000 / idle_timeout_ms=300000

> 取消/超时的裁决链在「死亡来源链」事件的 cat 字段：timeout / idle_timeout / cancelled / crash_exit。

## 会话恢复证据

- 底账为该通道 186/395 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。
  - task_1797586366805_34 → session_id `1ffa9f78-9077-4a29-86e9-814a84d51f80`
  - task_1797586321171_32 → session_id `e96d7438-3c1c-4414-bf9d-ddc6eb05e8e3`
  - task_1797631882137_3 → session_id `93cb41a8-c2c0-45c6-922d-67b44172b4e9`
- 真实续发样本（steer 投递 mode=resume，追加指令在同一上游会话内续发）：2 条。
  - task_1797569279091_54（step「已追加指令」）→ 上游会话锚 `3e157963-1047-47fd-8cc4-7311b29b7b3c`
  - task_1797629268807_11（step「已追加指令」）→ 上游会话锚 `a019789f-02b4-498b-b6f2-23043e5bf6bf`
- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。

## 与 §4.2 能力表的缺口（如实）

- （本刀取样范围内未见结构性缺口；上游原始流样例仍以探测 fixture 为准。）
