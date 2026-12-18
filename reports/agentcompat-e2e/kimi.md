# agentcompat-e2e 通道证据：kimi

> 生成：2026-12-18T21:29:30.049Z · 生成器：scripts/agentcompat-e2e-evidence.mjs（只读聚合，未派单/未拉进程/未写库）
> 底账：stratix.db.sqlite（mode=ro）+ task-artifacts/*/session.log（只读文件）
> 字段口径对齐 docs/AGENT-COMPAT.md §4.2 能力矩阵与 src/app/services/cli-transport/manifest.ts 的 ADAPTER_MANIFEST_EVIDENCE。

## adapter 版本

- 二进制/运行链：kimi
- adapter 落点：kimi adapter（缺省 stream-json；text 兼容面保留）
- 事件形态：stream-json：{role:meta,type:system.version} / assistant / session.resume_hint
- Manifest 能力位：drivability/machineEvents/finalStructuredOutput/session = verified（K2/K3 实测）
- 版本证据锚点：
  - reports/agent-compat/task-217-01/probe.json（kimi-code 2.9.0 真机探测）
  - docs/AGENT-COMPAT.md §4.2（PATH 首选 2.8.1-1）

## 底账样本总览

- 底账任务总数（该通道）：162
- 本报告取样：6 条（取样规则：终端态优先、带真实证据（死亡链 / 工件日志）优先、新旧兼顾）
- 样本状态分布：failed=4 / completed=1 / cancelled=1
- 每任务工件 session.log 覆盖：107/162

## 样本清单（可回放核对）

| 任务号 | 状态 | 创建时间 (UTC) | 工件 session.log | 事件镜像 |
|---|---|---|---|---|
| task_1797152885647_12 | failed | 2026-12-13T09:08:05.647Z | 有 | 有 |
| task_1797149324284_24 | failed | 2026-12-13T08:08:44.284Z | 有 | 有 |
| task_1797566376136_44 | completed | 2026-12-18T03:59:36.136Z | 有 | 有 |
| task_1797126402851_8 | cancelled | 2026-12-13T01:46:42.851Z | 无 | 无 |
| task_1797148263427_15 | failed | 2026-12-13T07:51:03.427Z | 有 | 有 |
| task_1797148220315_13 | failed | 2026-12-13T07:50:20.315Z | 有 | 有 |

回放方式：`sqlite3 -readonly ~/Work/stratix-autopilot-data/stratix.db.sqlite` 按 `sessions.ref_id = <任务号>` 取事件；或直接读 `~/Work/stratix-autopilot-data/task-artifacts/<任务号>/session.log`。

## 流式事件形状样例

> 底账是 Stratix 侧归一后的事件镜像；上游 CLI 的原始流式事件形状以 task-217-01 探测 fixture 为准（见上「版本证据锚点」）。本节给出底账侧样例原文（≤20 行）。

样例来源：task_1797152885647_12（failed），session.log 前 5 行：

```
{"type":"task_started","payload":{"taskId":"task_1797152885647_12","summary":"# R2 续作：大厅态 status 库兜底（自 a675f837）\n\n# SPEC · mission_1797152838380_13（P2）R2 返修：大厅态 status 库兜底——续作读口一致\n\n## 上轮事故与本单性质（先读）\n\n上轮 task_1797152021015_3（mission_1796769774467_4，垒青）派单时未传超时参数，600s 默认执行超时把 work…"},"createdAt":1…
{"type":"step","payload":{"label":"工作区已创建","detail":"stratix/task_1797152885647_12 @ /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797152885647_12/worktree"},"createdAt":1797152886850,"sessionId":"session_task_run_1797152885649_21","seq":3}
{"type":"step","payload":{"label":"执行开始","detail":"agent=kimi"},"createdAt":1797152886859,"sessionId":"session_task_run_1797152885649_21","seq":4}
{"type":"output_tail","payload":{"text":"作收尾，保留 `a675f837` 的既有实现，未重做。\n\n- 补齐三条测试钉子：大厅态 failed 行回库并与 list/result 一致、完全不存在返回 `task_not_found`、GC 删行后返回 `task_not_found`，见 `src/stratix-gateway/mcp/tools/__tests__/task-list-status-same-source.test.ts:294`。\n- 明确库兜底只读、不额外装载；在办残单仍沿用既有收编，工具说明与 `docs/MCP-SP…
{"type":"failed","payload":{"reason":"交付验证失败：npx jest src/app/__tests__/task-driver.test.ts src/app/__tests__/task-reference-files-node.test.ts src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts src/stratix-gateway/mcp/__t…"},"createdAt":1797153252224,"sessionId":"session_task_run_179…
```

## 错误帧 / 死因样例

### task_1797152885647_12（failed）

- 终局原因（failed.reason 原文）：

```
交付验证失败：npx jest src/app/__tests__/task-driver.test.ts src/app/__tests__/task-reference-files-node.test.ts src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts src/stratix-gateway/mcp/__t…
```
- delivery.failureCode：verification_failed

### task_1797149324284_24（failed）

- 终局原因（failed.reason 原文）：

```
交付验证失败：npx jest src/app/__tests__/cli-transport-claude-retry-diagnosis.test.ts src/app/__tests__/cli-transport-kimi-quota.test.ts src/app/__tests__/cli-transport-minimax-quota.test.ts src/app/__tests…
```
- delivery.failureCode：verification_failed

### task_1797148263427_15（failed）

- 终局原因（failed.reason 原文）：

```
写范围越界：reports/weak-model/task_1797148263427_15.md；审计：/home/hotjp/Work/stratix-autopilot-data/task-artifacts/task_1797148263427_15/delivery.json
```
- delivery.failureCode：write_scope_violation


## 取消 / 超时样例

取样里没有带真实取消/超时证据的样本（账本 status=cancelled 的行以「样本清单」为准）。

## 会话恢复证据

- 底账为该通道 128/162 个任务落了外部会话锚（character_tasks.session_id，即 adapter 续接所用的上游 session id）。
  - task_1797152885647_12 → session_id `session_95fcf1c7-d104-4f2f-a332-a3b8d5739e84`
  - task_1797149324284_24 → session_id `session_569cb0d6-0634-4220-82fc-5b94295dcf00`
  - task_1797566376136_44 → session_id `session_3212e821-c219-437c-9211-a8c2691e22c3`
- 该通道底账里没有 mode=resume 的续发 step —— 只有锚落账，无续发留证。
- 口径说明：底账只证明「会话锚落账、续接面存在」；一次真实的跨轮续接命中（同 id 续发且记忆生效）需要在线复验，底账本身不构成该证据 —— 如实标注，不冒充。

## 与 §4.2 能力表的缺口（如实）

- （本刀取样范围内未见结构性缺口；上游原始流样例仍以探测 fixture 为准。）
