# 编排原语集 R2 返修收尾报告（task_1797332795253_52）

- 日期：2026-12-15
- 角色：试锋（DSH worker）
- 基线：autopilot/orchestration-primitives-r1 @ 52c0af34（R1 已写实现、未接线）
- 本分支：autopilot/orchestration-primitives-r2
- 状态：**已完成（代码 + 文档 + 测试 + 全量验证；通道契约只快照交付，不 commit）**

## 0. 现场快照（开工时）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797332795253_52/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/orchestration-primitives-r2
$ git log --oneline -1
52c0af34 chore(stratix): WIP task_1797327504494_37
```

R1 遗产（52c0af34，均已读全文）：

| 文件 | 行数 | 内容 |
|---|---:|---|
| src/stratix-gateway/mcp/tools/orchestration.ts | 772 | 四类原语的 ToolSpec 与 handler |
| src/stratix-gateway/mcp/types.ts | +51 | mergeDelivery / releaseDeploy 端口类型 |
| src/stratix-gateway/service/delivery-merge-node.ts | 180 | git merge --no-ff 落盘侧 |
| src/stratix-gateway/service/release-deploy-node.ts | 385 | 重启通道 + health 核对落盘侧 |

## 1. R1 遗留缺陷清单（本次修正）

1. **编译级 bug**：orchestration.ts `collectTaskEvents` 内引用了不存在的变量 `live`
   （`live.push({ view, cursor: pulled.next })`，原意是收集「还活着」的视图数，但变量从未声明，
   且该 push 与上方 `liveViews` 计数语义重复）——typecheck 必炸。R2 处理：删除死行，
   保留 `liveViews` 计数（ exhaustion 判定用它）。
2. **未接线**：DEFAULT_MCP_TOOLS 没有四件新工具；registry.test.ts 的清单/矩阵断言未同步；
   docs/MCP-SPEC.md 工具矩阵未登记。
3. **组合根未接端口**：index.ts 两个 mcpHost 构造均未挂 `mergeDelivery` / `releaseDeploy`。
4. **零测试**：__tests__/ 下无 orchestration 聚焦测试。
5. **（R2 新发现）循环漏判**：collectTaskEvents 的 pull 辅助返回类型放宽后，循环里端口条目
   可为 null 却直接解构 —— 已补 `if (!envelope) continue;`。
6. **（R2 新发现）escalate 台账首写失败裸抛**：dataDir 不可写时 -32603 裸 Error ——
   已包成 `McpToolError('internal_error', …, { hint: '查 service 进程日志确认 dataDir 是否可读写' })`。

## 2. R2 做了什么（随做随补）

### 2.1 修正与接线

- [x] 修 `live` 未定义 bug（orchestration.ts §1）
- [x] 修循环里 `envelope` 可空的漏判（端口条目可为 null → `if (!envelope) continue;`）
- [x] 修 escalate 台账**首写**失败裸抛（-32603）→ 包成 `McpToolError('internal_error', …, { hint })`
- [x] 四件原语注册进 server.ts 的 DEFAULT_MCP_TOOLS（与现有工具同链路；注释「六十五件」→「六十九件」）
- [x] 副驾端点白名单（copilot.ts）四件全开（ATLAS_COPILOT_MCP_TOOL_NAMES 末尾追加）
- [x] 组合根（index.ts）挂 mergeDelivery / releaseDeploy 端口（公共 + 副驾端点，同实例；
      node 返回对象，用箭头函数包成端口窄口 `(input) => node.merge/deploy(input)`；
      mergeDeliveryNode 的 cwd 取 `booted.resolveDispatchRoot()`，releaseDeployNode 的 ownPid=process.pid）
- [x] context.ts：McpHostOptions 增 `mergeDelivery?` / `releaseDeploy?` 可选端口，host 展开在 steerTask 之后条件挂载
- [x] registry.test.ts 期望清单（65→69 件 + 插 4 名）与 bearer-auth.test.ts（两处 65→69）同步；
      transport.test.ts 期望清单插 4 名；character-edit.test.ts 件数 65→69；
      pull-result.test.ts / review-submit.test.ts 末位窗口 ±4 且补 4 名；
      docs/MCP-SPEC.md 矩阵整块按注册序重排（task_events 位次 10 / delivery_merge 位次 12 /
      release_deploy 位次 68 / escalate_report 位次 69）

### 2.2 审计同型核查（对照 discard 审计纪律）

- [x] 合并审计 delivery-merges-audit.jsonl：append-only、500 行滚动、失败也记（补记不拦动作，
      git 动作回退不了——审计缺记只 console.warn 不拦）
- [x] 发版审计 release-deploys-audit.jsonl：同上（warn-only）
- [x] 升级台账 escalations.jsonl + 审计 escalations-audit.jsonl：账本先写、审计记不上⇒账本回退
      （刚追加那行撤掉、历史行不受影响）+ 抛 internal_error；审计也记不上 ⇒ 只剩进程日志
- [x] task_events 只读：无审计（与 task_list / task_wait 同口径）

### 2.3 失败保留现场核查（§任务第 3 条）

- [x] 合并失败：回执 outcome=failed + detail（死因摘要）+ scene（现场目录）；工具层转 illegal_transition，
      不自动 reset / stash / checkout，不静默重试（delivery-merge-node.ts 已实现，R2 补测试钉住）
- [x] 发版失败：三态回执 + details 带 restarted / observed_commit / expected_commit；核对失败现场保留、不回滚，
      internal_error + retryable=false（release-deploy-node.ts 已实现，R2 补测试钉住）
- [x] escalate 投递失败：账本回退 + 记 outcome=ledger_failed 审计 + internal_error（不静默吞掉）

### 2.4 测试

- [x] src/stratix-gateway/mcp/__tests__/orchestration.test.ts（17 例）：
      task_events 3 例（归并降序 / task_ids 过滤 / 读口缺席）；delivery_merge 5 例（成功+审计 /
      G2 证据不足零动作 / 合并失败现场保留 / 作用域与相位拒收 / 端口缺席 hint）；
      release_deploy 4 例（deployed+审计 / verify_only 幂等 / failed details 现场 + 跨实例拒收 / 端口缺席）；
      escalate_report 5 例（human 三落+落点 / copilot 无落点 / 审计失败账本回退 / 首写失败结构化信封 / level 非法）。
      写法要点：fake taskResults 需带 wait 桩（TaskResultService 完整端口）；task_events 服务视图游标是
      模块内进程态 → jest.isolateModules 每例换新模块；副本 id 统一按
      `DEFAULT_INSTANCE_ID='wsp_sandbox'` 口径（缺省作用域归一比较）。

## 3. 验证记录（随跑随补）

- [x] `npm run typecheck`：exit 0
- [x] 新增聚焦测试（orchestration.test.ts）：17/17 过
- [x] 受影响既有测试：registry 22/22、tool-contract、bearer-auth、transport 5/5、
      character-edit、pull-result + review-submit 59/59、atlas-dispatch / goal / pool-semantics /
      program / pull / task / atlas-copilot-workspace 共 253 例全过
- [x] 全量 jest（--maxWorkers=2，串行单跑）：**12748 过 / 7 失败 / 20 skip**，失败全部为
      **环境性失败，与本单改动面零交集**：① `tests/asset-pipeline/vite-watch-ignores.test.ts`
      5 例 —— vite 探针在 DSH 沙箱内 `rmdir node_modules/.vite/deps` 报 **EROFS（只读文件系统）**；
      ② `src/app/__tests__/sandbox-whitelist.test.ts` 2 例 —— 真 bwrap 探针在本会话的
      workspace-write 沙箱内 HOME 只读（嵌套 mount namespace 受限）。两套件均不在本单触碰文件
      （src/app/** 与 tests/** 本单零改动），在无嵌套沙箱的常规环境应按原状通过。

## 4. 与现有原语约定的一致性核查（§第一步要求）

- 命名：`stratix_<域>_<动词>` snake_case，四件均为 `stratix_` 前缀，✅
- 信封：`ok(...)` / `McpToolError` + `toToolResult`，与全库一致，✅
- 错误码：只用附录 A 既有码（invalid_arguments / task_not_found / illegal_transition /
  driver_not_active / internal_error），未新增码，✅
- description 四要素（何时用 / 何时不用 / 边界 / 错误），✅
- driver 鉴权：复用 pull.ts 导出的 `authorizeDriver`（与 task_assign / dispatch_policy 同一把尺），✅
- 实例作用域：合并走 `inInstanceScope`（与 task-result 的 instance 过滤同口径），✅

## 5. 备注

- OWNER-REVIEW-2026-12-14.md §二十一：worktree 与主检出均无该小节（库内版本止于 §十五），
  本次按任务指令原文执行；若评审原文另有细则，以补录后的原文为准。
- **不 commit**：主检出只读、通道契约以快照交付（R2 口径，覆盖 R1 的 WIP 提交血训）。
- docs/MCP-SPEC.md：头部 Spec v1.64；版本表插 v1.64 行（含兼容性列）；§2.63–§2.66 四条目
  （description / inputSchema / 返回示例 / 门禁与落盘纪律 / 映射与落点）；§3 铁律「写工具」枚举行
  补 delivery_merge / release_deploy / escalate_report + 一条「不走状态机」注记（照 v1.62 discard 同款）；
  未新增错误码、附录 A 未动。
