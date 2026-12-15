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

## 2. 设计决策

（随实现补全）

## 3. 三级规则表摘录

（随实现补全）

## 4. 测试证据

（随实现补全）

## 5. 验收门禁结果

（随实现补全）

## 6. 边界与遗留

（随实现补全）