# 熔断时 assign 前置拒绝（task_1797090875678_1，警觉单 mission_1797073703117_12）

> worker：验枢（CC 通道）。父会话复核后补写本报告（worker 漏交报告文件；实现、测试与验收证据以 delivery 审计为准）。

## 事故与目标

2026-12-12 19:20 三次复现：claude-code/minimax 通道熔断中（429 quota_exhausted，冷却约 3008s），`stratix_task_assign` 仍受理 task_1797073616076_7 / task_1797073619433_10；两任务零改动即 failed（step→failed 间隔 1ms），父编组任务 mission_1796679285548_11、mission_1796651148231_7 被连带自动取消。

目标：通道冷却中派单在**受理前**拒收（retryable 错误信封 + `details.retryAfterMs`），零副作用——不建单、不起 CLI、不动编组任务相位。

## 方案（镜像既有熔断器，不另立判据）

熔断的权威裁决仍在 app 层出队时（transport spawn 前的 `admit`）。本改动只把「这条通道正在冷却」这件事在受理前说出来：

- `src/stratix-gateway/index.ts:524` —— 组合根接执行环：`rateLimitSnapshot = taskService ? () => taskService.rateLimitSnapshot() : undefined`（同一份真相，不另造）；`:618`（公共端点）与 `:662`（副驾端点）挂进 host 选项，缺省不挂 ⇒ 派单行为逐字不变。
- `src/stratix-gateway/mcp/types.ts:449` —— `McpHost.rateLimitSnapshot?: () => TaskRateLimitSnapshot` 端口声明；`src/stratix-gateway/mcp/context.ts:77` 选项声明、`:321` 组装（同款缺省不挂口径）。
- `src/stratix-gateway/mcp/tools/breaker-gate.ts`（新文件，75 行）—— 判据 `breakerGateBlock()`（`:56`）：按 `kinds` 找通道（配额分组同组共享一份配额，任一成员熔断全组拒收）；`open` 且冷却未过 ⇒ 拒（`retryAfterMs = cooldownUntil - snapshot.now`）；`closed` / `half_open` / 冷却已过的「陈旧 open」⇒ 放行（后两者熔断器自己会放一次探活，受理前再拦等于堵死探活）；快照缺席或通道未建过 ⇒ 放行。零状态、不缓存、不另算冷却。
- `src/stratix-gateway/mcp/tools/task.ts:632` —— assign handler 在 driver 守门之后、容量守门之前插入前置拒绝：错误码复用附录 A 既有 `character_offline`（retryable=true），message 与 details（`reason: rate_limit_breaker_open`、channel/kinds/agentKind/retryAfterMs/cooldownUntil/rateLimitKind）写明真实原因；`:289` 同步更新工具合同描述。

错误码复用理由：`character_offline` 语义就是「这个角色现在跑不了，等会儿再来」，真实原因（熔断/冷却剩余）进 message 与 details，不新造错误码、不动附录 A。

## 测试（src/stratix-gateway/mcp/__tests__/breaker-assign-precheck.test.ts，366 行）

- 判据矩阵：冷却中的 open ⇒ 拒且 retryAfterMs=冷却剩余；closed / 未建通道 / 未挂快照口 / 无 kind ⇒ 放行；half_open 与陈旧 open ⇒ 放行；配额分组同组任一成员熔断 ⇒ 全组拒（按 kinds 命中）。
- 受理路径（真 core 运行时 + 总线 + sql.js 隔离库）：通道冷却中 ⇒ 拒收且**零副作用**（不建单、不动编组相位）；未熔断 ⇒ 照旧受理；未挂快照口（stdio 等宿主）⇒ 行为逐字不变；真执行环撞配额耗尽 ⇒ 熔断开闸 ⇒ 派单被前置拒绝（真熔断器开闸后的快照，非手工冒充）。

## 验收证据

- `npx jest src/stratix-gateway --silent`：89 suites / 1273 tests 全绿（worker 11817ms；父复核复跑 18693ms 同绿）。
- `npx tsc --noEmit` 0 错（父复核）。
- 全量 jest：父复核进行中（结果随复核记录）；delivery-gate-service 偶发用例按惯例单跑复核。
- G2 写范围审计 passed：allowed=src/stratix-gateway、reports、__tests__；violations=[]（auditPath: task-artifacts/task_1797090875678_1/delivery.json）。
- 真机注入证据：主用例以真执行环 + 打桩 transport 撞 `rate_limit quota_exhausted`（`rateLimitKind: 'quota_exhausted'`）触发真熔断器开闸，随后断言 assign 被前置拒绝。

## 复核记录（父会话）

- 剔除 worker 遗留的临时取证文件 `src/stratix-gateway/mcp/__tests__/tmp-evidence.test.ts`（117 行，单用例「breaker open ⇒ assign rejected」已被主测试的「真执行环撞配额耗尽」用例完全覆盖）。
- worker 漏交本报告文件，父复核后由父会话补写（上方 file:line 均取自最终提交 c8db3e71）。
- 指标（docs/WEAK-MODEL-EVAL.md 口径）：一次通过（代码零返修）；交付件缺 1（报告漏交，父补）；越界 0；G2 写范围 0 违例。
