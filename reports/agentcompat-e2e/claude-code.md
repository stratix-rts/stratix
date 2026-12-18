# agentcompat-e2e 通道证据：claude-code

> 生成：2026-12-18T21:29:30.034Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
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

- 底账任务总数（该通道）：354
- 本报告取样：6 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）
- 样本状态分布：failed=4 / completed=1 / cancelled=1
- 每任务工件 session.log 覆盖：223/354

## 样本清单（可回放核对）

| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |
|---|---|---|---|---|
| task_1797586366805_34 | failed | 2026-12-18T09:32:46.805Z | 无 | 有 |
| task_1797586321171_32 | failed | 2026-12-18T09:32:01.171Z | 无 | 有 |
| task_1797569279091_54 | completed | 2026-12-18T04:47:59.091Z | 有 | 有 |
| task_1797563805599_24 | cancelled | 2026-12-18T03:16:45.599Z | 无 | 无 |
| task_1797585252307_27 | failed | 2026-12-18T09:14:12.307Z | 无 | 有 |
| task_1797584415990_20 | failed | 2026-12-18T09:00:15.990Z | 无 | 有 |

回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。

## 流式事件形状样例

> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。

样例来源：task_1797569279091_54（completed），session.log 前 10 行：

```
{"type":"task_started","payload":{"taskId":"task_1797569279091_54","summary":"# （R2 返修）unmerged_deliveries 过滤（承接 ffe34d88）\n\n# SPEC：unmerged_deliveries 视图加处置过滤 excluded_task_ids\n\n## 0. 缺口（先读）\n父会话 2026-12-18 复查：stratix_unmerged_deliveries 返回 10 条，但全部已在父侧 delivery-discards.json 有…"},"createdAt":17…
{"type":"step","payload":{"label":"工作区已创建","detail":"stratix/task_1797569279091_54 @ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797569279091_54/worktree"},"createdAt":1797569280980,"sessionId":"session_task_run_1797569279095_99","seq":3}
{"type":"step","payload":{"label":"执行开始","detail":"agent=claude-code"},"createdAt":1797569280991,"sessionId":"session_task_run_1797569279095_99","seq":4}
{"type":"step","payload":{"label":"已追加指令","detail":"mode=resume"},"createdAt":1797569323421,"sessionId":"session_task_run_1797569279095_99","seq":5}
{"type":"step","payload":{"label":"追加指令后续一轮","detail":"mode=resume"},"createdAt":1797569323457,"sessionId":"session_task_run_1797569279095_99","seq":6}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 424 字"},"createdAt":1797569445018,"sessionId":"session_task_run_1797569279095_99","seq":7}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 686 字"},"createdAt":1797569526358,"sessionId":"session_task_run_1797569279095_99","seq":8}
{"type":"step","payload":{"label":"输出活动","detail":"累计输出 2219 字"},"createdAt":1797569832817,"sessionId":"session_task_run_1797569279095_99","seq":9}
{"type":"output_tail","payload":{"text":"/src/index.ts` 的 barrel 导出行在原 SPEC 写范围（`rest-dto/**`）之外 —— 契约类型不经 barrel 就没法被 gateway `import from '@stratix/contracts'` 取到，该行随上游分支合入、父会话追加指令明确要求合并该分支，按授权保留。\n2. `docs/MCP-SPEC.md` §2.55 的入参表**未**加 `excluded_task_ids` —— 文档不在写范围（上游提交同样没动），MCP 矩阵门未破。要同步需单独立单并把…
{"type":"completed","payload":{"summary":"Worktree is clean (no leftover half-work). Merging the branch now.Merge clean. Now verifying the merged code.Now running the acceptance gates sequentially (one CPU-heavy job at a time per hardware po…"},"createdAt":1797569888611,"sessionId":"session_task_run…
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

- 底账为该通道 182/354 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。
  - task_1797586366805_34 → session_id `1ffa9f78-9077-4a29-86e9-814a84d51f80`
  - task_1797586321171_32 → session_id `e96d7438-3c1c-4414-bf9d-ddc6eb05e8e3`
  - task_1797569279091_54 → session_id `3e157963-1047-47fd-8cc4-7311b29b7b3c`
- 真实续发样本（steer 投递 mode=resume，追加指令在同一上游会话内续发）：2 条。
  - task_1797569279091_54（step「已追加指令」）→ 上游会话锚 `3e157963-1047-47fd-8cc4-7311b29b7b3c`
  - task_1797629268807_11（step「已追加指令」）→ 上游会话锚 `a019789f-02b4-498b-b6f2-23043e5bf6bf`
- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。

## 与 §4.2 能力表的缺口（如实）

- （本刀取样范围内未见结构性缺口；上游原始流样例仍以探测 fixture 为准。）
