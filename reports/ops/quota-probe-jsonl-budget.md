# 配额恢复探针 jsonl 必败修复：预算口径适配 adapter 前导事件（mission_1797720449036_5）

- worker：试锋（dsh 通道）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797720717632_4/worktree`
- 分支：`stratix/task_1797720717632_4`（快照交付，零 commit / 零 push / 零 PR / 零 merge）

## 0. 开工环境留痕

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797720717632_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797720717632_4
```

## 1. 事故与证据链（全部实测复核）

**现象**：claude-code 通道熔断后，服务自带的配额恢复探针永远失败，熔断窗每 30 分钟自动续期。

**journal 复核**（本次开工实读 `journalctl --user -u stratix-autopilot.service`）：

- 12-20 00:00→07:00 窗口内 `output_budget_exceeded` 计数 = **14**，节律恰为 30 分钟一拍
  （00:05:32 / 00:35:34 / 01:05:36 / … 与 SPEC 的 generation 3–16 一致），样例原文：

  ```
  12月 20 00:05:32 omarchy npm[3271248]: [task-service] 配额恢复探测结算 kind=claude-code
  结果=failed 生效=是 下次=1797698132117
  详情=output_budget_exceeded: 输出事件数超过预算 1，已终止进程
  ```

- 12-18 以来 `配额恢复探测结算` 行中 `结果=done` 计数 = **0**（探针从未成功过）。
- 2–3 秒内即死 ⇒ CLI 秒级有输出，是被**自家预算**杀的，不是配额未恢复（真配额耗尽的
  generation 1–2 形态是 `timeout: 调用超时`，无输出挂死——两种死因在 journal 里可区分）。

## 2. 机制（读源码确认，file:line）

1. 探针在 `runDueQuotaProbe`（`src/app/services/task-service.ts:4144`，改动前 spawn 在
   `:4158`）以 `maxOutputEvents: 1` spawn 真实 CLI
   （`RATE_LIMIT_QUOTA_PROBE_PROMPT = 'Reply with OK.'`，`RATE_LIMIT_QUOTA_PROBE_TIMEOUT_MS = 60_000`）；
2. 探针循环（task-service.ts:4163–4178）：首条 `message` ⇒ `done`（=开闸）；
   `error` ⇒ `failed` / `rate_limited`（=续窗 1800s）；
3. claude-code adapter（`adapters/claude.ts:640` `outputMode: 'jsonl'`）的真实流**首条是
   `system/init` 前导行**，解析成 session 事件；`pumpEvents`（runtime.ts:2398–2420）里
   session 事件在 `applySession` 去重后照样 `admitOutputEvent()`（runtime.ts:2292–2301）计入预算；
4. 第二条（assistant 回复）上预算 1 触发 `terminate('output_budget_exceeded')` ⇒
   runtime 收尾（runtime.ts:2551–2558）补发 `error{code:'output_budget_exceeded'}` ⇒
   探针结算 failed ⇒ `settleQuotaProbe` 续窗；
5. 结构性：只要 adapter 的首条计数事件不是 message，旧预算 1 下探针**不可能**成功。

**前导形态实测**（真机 fixture
`src/app/services/cli-transport/adapters/__fixtures__/task-217-01/claude-stream-json-2.1.337-glm-5.3-flash.jsonl`）：
首条 assistant 在第 30 行；此前 = `system/init` ×1 + `system/thinking_tokens` ×28。
thinking_tokens 与 init 同 session_id ⇒ `applySession` 去重后 `continue`，**不计预算**。
⇒ 计入预算的前导计数事件只有 init 那 **1 条** session 事件。

## 3. 修了什么（最小改动面）

`src/app/services/task-service.ts` 仅两处：

1. 新增导出常量 `RATE_LIMIT_QUOTA_PROBE_MAX_OUTPUT_EVENTS = 2`（`RATE_LIMIT_QUOTA_PROBE_TIMEOUT_MS`
   之后），注释写明取值依据与本单号；
2. `runDueQuotaProbe` 的 spawn 选项 `maxOutputEvents: 1` → `RATE_LIMIT_QUOTA_PROBE_MAX_OUTPUT_EVENTS`。

**探针循环结算语义（首 message ⇒ done）、60s 墙钟、prompt 逐字不动**；
`pumpEvents` / `admitOutputEvent` 对正式任务的全局预算语义零触碰（正式任务走
`executionOptionsFor` 链路，不经此常量）；`src/stratix-gateway/**`、`packages/**`、`vendor/**` 零触碰。

### 取值依据与对比

| 方案 | 改动 | 取舍 |
| --- | --- | --- |
| **A（采纳）：预算 1→2** | 常量 + 一处 spawn 选项 | 前导计数事件 1 条 + 首条 message 1 条的最小常数；真机 fixture 实证 CC 前导计数只有 init 一条（thinking_tokens 去重不计）；其他 jsonl adapter 的前导至多一条 session 事件（minimax.ts:182 / kimi.ts:92 / codex.ts:54,137 / opencode.ts:116 均单行单 session 事件；opencode 的 session+text 同行形态恰好也够）；失控保护不放松——前导之后真实产出超预算仍终止（新回归钉子③④），行为面等价、无新机制。 |
| B（替代）：探针路径忽略非 message 前导 | 需给 spawn 增加「前导豁免」选项或在探针层跳过 session 事件 | 改动更大（动 SpawnOptions 契约或探针循环语义），且 session 事件上送本身是 resume 机制的一部分（探针不用 resume，跳过它才是新增语义）；SPEC 明示「预算方案预期最小」，B 无净收益，不采纳。 |

### 既有用例偏差（如实留痕，不擅自改既有用例）

`src/app/__tests__/cli-transport-rate-limit.test.ts:1901`（mission_10 时代的钉子）断言探针
spawn 选项 `maxOutputEvents: 1`。本单合同**禁改 `src/app/__tests__/` 既有用例**，该断言与修复
后的行为偏差 1→2，实跑该文件恰红 1 例（77 例中 76 绿，红例即此断言；其余探针 prompt /
60s 墙钟 / signal / 结算语义断言全绿）。**该钉子的更新归收尾/LRA 后续单**：把它改成
`maxOutputEvents: RATE_LIMIT_QUOTA_PROBE_MAX_OUTPUT_EVENTS` 即可与本修复重新对齐，一行改动。

## 4. 回归测试（新文件，既有用例零改动）

`src/app/services/cli-transport/__tests__/quota-probe-jsonl-budget.test.ts`（与既有钉子
retry-heartbeat-idle.test.ts 同目录同手法：假工厂 + 真实 claude-code adapter 解析形态，
消费循环与 `runDueQuotaProbe` 同形）：

- ⓪ 参数合同：prompt = `'Reply with OK.'`、墙钟 60s 逐字不变、预算常量 = 2；
- ① 修复后参数：init 前导 + assistant 回复 ⇒ 事件序列 `[session, message]`，
  探针结算 **done**（=开闸；预算 2 恰好容纳前导计数 1 + message 1）；
- ② 对照钉子（旧预算 1）：同一流形态 ⇒ `[session, error(output_budget_exceeded)]`，
  探针结算 failed（=续窗）——结构性必败的机制复现；
- ③ 反向钉子（失控保护不放松）：前导之后 N 条垃圾**真实产出**（tool_use 行）超新预算
  ⇒ 仍判 `output_budget_exceeded`（预算 2 = 前导 1 + 真实产出 1，第 2 条真实产出即超额）；
- ④ retry-notice（pending `system/api_retry`）零事件零计数：5 条重试通知夹在中间，
  预算仍恰好被「前导 1 + 真实产出 1」用满（若有一条计入，序列即变，必红）；
- ⑤ retry-notice 不算输出活动：探针参数 + 纯心跳风暴 ⇒ idle 看门狗照常判死
  （`idle_timeout`），心跳不续命（与 retry-heartbeat-idle.test.ts ① 同形）。

## 5. 验收自证（逐条对 SPEC §3）

| # | 验收项 | 命令 | 结果 |
| --- | --- | --- | --- |
| 1 | 新增回归测试 | `src/app/services/cli-transport/__tests__/quota-probe-jsonl-budget.test.ts` | 6 用例（见 §4），单文件实跑 6/6 绿 |
| 2 | tsc 0 错 | `npx tsc -p tsconfig.build-backend.json --noEmit` | exit 0，零输出 |
| 3 | jest 全绿（目录口径） | `npx jest src/app/services/cli-transport/__tests__ --silent` | **29 suites passed / 274 passed + 1 skipped**（含新增文件与既有钉子） |
| 3b | 既有钉子文件偏差 | `npx jest src/app/__tests__/cli-transport-rate-limit.test.ts --maxWorkers=1` | 1 failed / 76 passed——红例即 §3 的 `maxOutputEvents: 1` 钉子，合同禁改，已留痕 |
| 4 | 方案报告 | 本文件 | journal 证据 / 取值依据 / A·B 对比齐备 |
| 5 | 快照交付 | — | 全部改动留在工作区，零 git commit |

验收口径说明：SPEC §3-3 的字面命令 `npx jest src/app/services/cli-transport/__tests__ --silent`
（含本单新增文件）全绿；SPEC §1-1 指定的既有钉子文件（retry-heartbeat-idle.test.ts）在该目录内、
随验收③一并实跑通过（6 用例全绿）。`src/app/__tests__/` 按合同只许新增、不改既有——唯一红例
是上一节留痕的旧值钉子，属预期偏差，不是本单引入的回归（该文件其余 76 例含探针全部其余
语义断言均绿）。

## 6. 边界遵守

- 写范围：`src/app/services/task-service.ts`（探针段常量 + spawn 选项）、
  `src/app/services/cli-transport/__tests__/quota-probe-jsonl-budget.test.ts`（新增）、
  `reports/ops/`（本文件）、`reports/weak-model/task_1797720717632_4.md`。`git status` 可复核。
- 禁改清单零触碰：`src/stratix-gateway/**`、`packages/task-engine/**`、`packages/contracts/**`、
  `vendor/**`、`src/app/__tests__/` 既有用例。
- 治理边界（MISSION-GOVERNANCE §9/§10 口径）：熔断/退避/配额是整份部署共用的既有事实，
  本单只调探针 spawn 预算，不改任务状态机、不改 breaker 结算语义、不改全局输出预算口径。
