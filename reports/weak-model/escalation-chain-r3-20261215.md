# escalation-chain-r3 · 二级升级链分级投递 service 层（task_1797343942365_15）

- 日期：2026-12-15
- 角色：砌墨（openclaw）
- 编组任务：mission_1797332780639_117
- base：master @ 6d2c7935（含编排原语集 R2）
- 本分支：autopilot/escalation-chain-r3
- 状态：**进行中**（骨架先落盘，细节随做随补）

## 0. 现场快照（开工时）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797343942365_15/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/escalation-chain-r3
$ git log --oneline -1
6d2c7935 Merge autopilot/orchestration-primitives-r2: 编排原语集（...）
```

工作区干净（git status 无未跟踪 / 未提交改动），全新实现，不用旧 wip。

## 1. 入口取证结论（先读再动手）

- `src/stratix-gateway/mcp/tools/orchestration.ts`（只读）：`stratix_escalate_report` **不委托任何
  runtime service** —— 它经 `host.dataDir` 直写 `<dataDir>/escalations.jsonl`（台账，整档重写保尾
  ≤500 行）+ `escalations-audit.jsonl`（审计）+ `escalations/human/<ts>-<event>.jsonl`（人类落点，
  「待领文件」）。level 词表是 `copilot | human` 两级。账本先写、审计记不上 ⇒ 账本回退。
- `src/stratix-gateway/index.ts`：R2 的 mergeDelivery / releaseDeploy 挂法 = service 目录建 node
  （`createXxxNode(deps)`）→ 组合根实例化 → 箭头函数包成端口窄口挂上两个 mcpHost。本单不加 MCP
  工具面（mcp/ 禁改、SPEC 明令），故挂法 = 实例化 service + HTTP 读口路由（参照
  `/api/copilot-events` 的既有姿势）。
- `src/app/services/task-service.ts`：question 通道既有实现 = `askPullTaskQuestion`（SAC B04）——
  worker 协议口，记 `task.question_asked`、相位进 needs_copilot；**它不是无主事件的投递口**
  （要认领凭据 / epoch，服务的是在办任务）。无主事件的「叫副驾」既有通道 = 副驾事件档案
  `copilotEventsArchive.append`（五路出口收敛口，`<dataDir>/copilot-events.jsonl`，
  `GET /api/copilot-events` 同源读）。
- **飞书投递的既有通道适配（关键事实）**：仓内没有任何飞书 HTTP/SMTP 实现（grep feishu/lark/
  open.feishu 全仓零命中）；`stratix_chat_send` 的 service 实现 = 委托 `host.sendChatRound` 端口 +
  端口缺席时诚实 not_available（本部署该端口未接）。真实到达飞书私聊的扇出住在仓外的 autopilot
  侧，它消费的就是这两个既有面：**副驾事件档案**（二级 = question 通道包 → 飞书私聊扇出是档案口
  的既有下游语义）与**人类通道落点**（三级 = `escalations/human/` 待领文件）。本单复用这两个面，
  不自开 SMTP/HTTP（SPEC 明令 + stratix_chat_send 的委托纪律同款）。
- `OWNER-REVIEW-2026-12-14.md` §二十一：仓内版本止于 §十五，无该小节（R2 报告 §5 同款备注）——
  按任务指令原文执行；若评审原文另有细则，以补录后的原文为准。
- 术语：docs/UBIQUITOUS-LANGUAGE.md 未收录升级链术语；以任务 SPEC 的三级口径为准
  （一级·规则自愈 / 二级·升级副驾 / 三级·直报人类）。

- 状态：**交付就绪**（实现 + 测试 + 报告全部落盘，验收门禁已过；全量 jest 留父会话合并前跑）

## 2. 设计决策

### 2.1 落点与形态

| 件 | 路径 | 形态 |
|---|---|---|
| 分级投递服务 | `src/stratix-gateway/service/escalation-chain.ts` | `createEscalationChainService(deps)` → `{ classify, deliver, listDeliveries }`；进程内 promise 链串行化（R2 serializedEscalate 同款） |
| 台账只读读口 | `src/stratix-gateway/api/routes/escalation-chain.ts` | `GET /api/escalation-chain/deliveries?limit=`（copilot-events 读口同款姿势：文件是真相、坏行如实计数、未附着 503） |
| 组合根挂载 | `src/stratix-gateway/index.ts` | 参照 R2 mergeDelivery/releaseDeploy 挂法：boot 前实例化（**同一个** copilotEventsArchive 实例，不另起档案）+ 路由注册 |
| 测试 | `service/__tests__/escalation-chain.test.ts` + `api/routes/__tests__/escalation-chain.test.ts` | 真 fs（tmpdir）+ 假档案口；31 条 |

### 2.2 三级投递口（复用既有通道，不自开 SMTP/HTTP）

- **一级·规则自愈** = 自愈动作记录：无外部通道，投递台账本身即记录面（outcome=recorded，
  self_heal 动作 / 结局 / 细节逐字落账）。自愈失败不在这级硬吞：登记 `self_heal_failed`
  ⇒ 二级（规则路径用尽，接下来要判断）——闭环在规则表里，不散落 if。
- **二级·需判断升级副驾** = question 通道 + 飞书私聊：向副驾事件档案（`copilotEventsArchive.append`，
  五路「叫副驾」出口的收敛口）追加一份 `task_question` 事件包。飞书私聊扇出是档案口的既有
  下游语义（仓外 autopilot 侧消费）。**事件包 kind 复用 task_question**：core 的 CopilotEventKind
  是封闭词表，新增 kind 要动 src/core（禁改）；question 通道语义 = 需判断升级的出口，与二级
  定义吻合（SPEC 明言「走 question 通道」）。reason = context ?? 归级依据（不编造死因）。
  端口缺席 ⇒ `channel_unavailable` 如实报（stratix_chat_send 的委托纪律同款：绝不假装投出去）。
- **三级·产品级严重直报人类** = 飞书私聊：写既有**人类通道落点**
  `<dataDir>/escalations/human/<ts>-<event>.jsonl`，行形状与 escalate_report 的台账行一致
  （kind/at/level:'human'/event/task_id/context/by/delivered_to）+ 可选 `options` 键（三级的
  「附可选项」面；缺省不出现键，不编造选项）。「待领文件」面不变，autopilot 侧从同一目录领。
- **不写 escalations.jsonl**：那本台账归 escalate_report 工具（整档重写纪律），第二个写方会造
  last-writer-wins 竞态；本服务投递记录只进自己的台账（唯一写方 + 串行化，无竞态）。
- **投递台账** `<dataDir>/escalation-chain-deliveries.jsonl`：append-only、≤500 行滚动保尾
  （R2 appendAuditLine 同款纪律）。每行 = 谁（by）/ 何时（at）/ 哪级（level + rule_id +
  rationale）/ 投到哪（channels + delivered_to）/ 结果（outcome + detail）。台账记不上 ⇒
  回执降为 failed（「没落账就不算投出去」；投递面结局写进死因，现场保留不清洗）。

### 2.3 边界决策（照约束办 + 一处如实说明）

- 未加 MCP 工具面、未改任何工具签名（mcp/ 零改动，SPEC 明令）；**也未新开 HTTP 写面** ——
  投递口是 service 层 API（进程内调用方 / 后续单接外部触发面），本单只开台账只读读口。
  写面不开是保守解读：SPEC 交付清单没要 HTTP 写口，且「本单不加 MCP 工具面」的克制同理。
- 任务相位枚举零改动（本服务不碰任务 / WorldState / SQLite —— 台账只记投递动作，
  不造第二份任务状态）；既有警觉单机制不归本服务管、不废除不改语义。
- 输入校验在端口边缘一次做完：event 非空且 ≤120 码点、by 非空、context ≤500 码点
  （与 escalate_report 同口径，逐字落账不截断）、selfHeal.action 非空；taskId 空白归一为无。

## 3. 三级规则表摘录（ESCALATION_CLASSIFICATION_RULES）

归级 = 查表（trim + 小写后精确匹配，不模糊）；未登记事件 ⇒ 显式缺省档升二级
（`default-escalate-copilot`：不猜自愈、不打扰人，人工确认后登记进表）。

| 规则号 | 级 | 命中事件 | 归级依据（逐字落台账） |
|---|---|---|---|
| `abi-mismatch` | 一级 | `abi_mismatch` | ABI 失配属流程内可规则自愈（显式 --base-ref 重立工作区 / 熔断换道重试），归级无需人 / 副驾介入 |
| `whitelist-gap` | 二级 | `whitelist_missing` / `allowlist_gap` | 白名单漏项需判断：补项还是拒绝是策略决定，规则不该自己猜 —— 升级副驾（question 通道 + 飞书私聊） |
| `release-failure` | 二级 | `release_failed` / `release_verify_mismatch` | 发版失败需判断重试还是人工介入（现场保留、不自动回滚）—— 升级副驾（question 通道 + 飞书私聊） |
| `data-loss` | 三级 | `data_loss` / `ledger_unrecoverable` | 数据丢失属产品级严重事件：规则自愈不了、副驾裁决不了恢复 —— 直报人类（飞书私聊，附最小事实与可选项） |
| `self-heal-failed` | 二级 | `self_heal_failed` | 自愈动作失败 = 规则路径用尽，接下来怎么办需要判断 —— 升级副驾 |
| （缺省档） | 二级 | 未登记事件 | 事件未登记在归级规则表 —— 缺省升级副驾判断（不猜自愈、不打扰人） |

验收四样例的归级依据：ABI 失配→一级（可规则自愈，无需介入）；白名单漏项→二级（补项是
策略判断）；发版失败→二级（重试/人工要判断，现场保留）；数据丢失→三级（规则与副驾都
裁决不了恢复，直报人类附最小事实与可选项）。四条全部有测试钉住（见 §4）。

## 4. 测试证据

聚焦测试（真 fs + 假档案口）：`npx jest src/stratix-gateway/service/__tests__/escalation-chain.test.ts src/stratix-gateway/api/routes/__tests__/escalation-chain.test.ts` → **2 套件 31/31 过**。

- 归级样例 4 条 + 缺省档 + 归一化 + 规则表形状不变量（级合法 / 依据非空 / 事件号唯一）：8 条
- 一级投递（recorded + 台账行落全 + 无外部通道 + 不带明细也如实记录）：2 条
- 二级投递（task_question 包字段逐条钉住 / 无 context 用归级依据 / 端口缺席 channel_unavailable /
  追加失败 failed）：4 条
- 三级投递（落点文件形状与 R2 一致 + options 面 / 无 options 不出现键 / 落点写不进 failed）：3 条
- 台账读写（最新在前 + limit / 缺文件空页 / 坏行计数 / 滚动保尾 / 并发串行不踩尾 / 台账记不上⇒failed）：6 条
- 输入校验（event 空/超长、by 空、context 超长、selfHeal.action 空）：4 条
- 路由（未附着 503 / 200 形状 / limit 解析与 500 上限 / 读口炸 500）：4 条

## 5. 验收门禁结果

- `npm run typecheck` → **0 错误**（exit 0，含 task-engine 构建 + tsc --noEmit，覆盖全部新文件与测试）
- `npx jest src/stratix-gateway/service src/app/services --silent` → **58 套件 467/467 过，0 失败**（含本单新增两套件 31 条；既有测试零删改）
- 聚焦测试 2 套件 31/31（见 §4）
- task phase 枚举零改动（git diff 可证：本单未触任何枚举文件）
- 全量 jest：父会话合并前另跑（按 SPEC 口径）；本单改动面限于新增文件 + index.ts 惰性挂载，
  不碰任何既有套件的被测面。

## 6. 边界与遗留

- 禁改目录零触碰：src/core / src/hud / src/world / src/app/services/persistence / packages /
  src/stratix-gateway/mcp/ 全部未动（git diff 可证：只增 service/escalation-chain.ts、
  api/routes/escalation-chain.ts、两份测试，改 index.ts 挂载，加本报告）。
- 不 push、不开 PR、不 merge、不写主检出；task phase 枚举零改动；既有测试零删改。
- 遗留（如实报，不假装已覆盖）：
  1. **外部触发面未开**：deliver() 目前是进程内 service API（本单不加 MCP 工具面、也不开
     HTTP 写面 —— SPEC 交付清单没要）。autopilot 侧要远程触发投递时，由后续单接写面（或
     MCP 工具委托本 service）；读口（GET /api/escalation-chain/deliveries）已可用。
  2. **飞书私聊的最后一跳在仓外**：仓内没有任何飞书 HTTP 实现（全仓 grep 零命中）；二级/
     三级的飞书投递复用既有通道面（副驾事件档案 / 人类通道落点），真实 DM 由 autopilot 侧
     消费这两个面后发出 —— 本服务保证「投出去有记录、落点可查」，不保证仓外消费方的时效。
  3. OWNER-REVIEW §二十一-3 在库内无原文（止于 §十五，R2 报告 §5 同款备注）：按任务指令
     原文执行；若评审原文另有细则，以补录后的原文为准。