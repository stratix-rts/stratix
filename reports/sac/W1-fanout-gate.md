# W1 · SAC 扇出闸切片报告

> SAC 批次 · 切片 W1（worker）｜ 分支 `sac/w1-fanout-gate`（基线 `881a3509`）｜ worktree `/home/hotjp/Work/stratix-sac-w1`
> 被测提交：`bba86a90`（五条门禁在它上面跑；工作树与提交零差异，`git status --porcelain` 0 行；本报告在其之后单独提交，只多这一个 Markdown 文件）
> 时间：2026-12-11 开工，20:53 写完本报告（Asia/Shanghai）｜ 运行时 Node `v23.11.1`（`mise where node@23.11.1`）
> 合同：`/home/hotjp/.openclaw/workspace/research/designs-2026-12-09/sac/specs/W1-fanout-gate.md`（先 cat 读完整合同后开工）
> 铁律：没有切分支、没有 push / PR / merge；CPU 密集命令（tsc / eslint / jest）全部经 `cpu-lock.sh` 串行，一次只有一条，跑完无残留；测试没删没 skip

## 0. 结论

1. **合同三交付齐**：判定器纯模块（`src/core/dispatch/fanout-gate.ts`，零依赖，判定算法全仓只此一份）→ 入队路径接线（MCP 先拒 + core 复审，错误码 `fanout_blocked` + D11 事件包）→ 策略覆盖（dispatch-policy 加 `fanout` 可选段，`byPool` 逐池生效）。测试 11 个套件全绿，全量 jest 10614 条 0 失败。
2. **五条门禁在 `bba86a90` 上全绿**（§6 是真实输出尾部）：typecheck ×3 = 0 / 0 / 0；eslint 16 个改动源文件 0 错 0 警（JSON 取证）；定向 jest 190/190 + 目录钉子四套件 106/106；全量 jest `--maxWorkers=4` 10614 过 / 0 失败（19 条 skipped，与批次基线相同）；`git diff --check` 无输出。
3. **三道闸、缺省即生效**：MCP 工具层零副作用先拒（`stratix_task_enqueue`）→ core 入队复审（`enqueuePullTask`，经注入端口，缺省不注 = 不设闸）→ 先拒与复审之间状态有变时按落地后状态重算映射回 `fanout_blocked`。判定结论只有一份（fanout-gate.ts），MCP 与 core 是同一套算法的两个调用点。
4. **为接新错误码更新了一颗既有位置钉子**（§5.2）：`pull-result.test.ts` 的目录段序用例按 `fanout_blocked` 插位后的新相对位移更新——原断言全保留，另钉新码三条；没有删用例、没有 `.skip`、没有放宽断言。
5. **留给评审三条已知尾巴**（§8）：gap-ledger 账本对 `fanout-blocked` 未映射（兜底 `invalid_arguments`，W2 域）；`stratix_task_assign` 派单路径不设闸（合同字面是入队路径）；映射兜底分支回 `internal_error` 的口径哨兵。

## 1. 交付一 · 判定器纯模块

`src/core/dispatch/fanout-gate.ts`（新增，零 import，LAW-2 core 零 IO / LAW-5 契约单一事实源）：

| API | 语义 |
|-----|------|
| `DEFAULT_FANOUT_LIMITS` | `{ maxDepth: 3, maxFanoutPerLevel: 8 }`，缺省值全仓唯一出处（core 不另抄，谁组合谁给值） |
| `FanoutLimits` / `FanoutDecision` | 上限对（无 byPool，逐池解析在 `resolveFanoutLimits`）；判定结论 `allow` 或 `block { reason: 'depth' \| 'fanout', limit }` |
| `checkFanout(facts, limits)` | **深度先于并发判**：`depthOfParent + 1 > maxDepth` ⇒ block('depth')；再 `activeSiblings >= maxFanoutPerLevel` ⇒ block('fanout')；两者都超报 depth（先撞先报）。放行语义 = 父在 `maxDepth - 1` 层时新节点恰落第 `maxDepth` 层、活跃兄弟 `= limit - 1` 时放行后恰不超 |
| `missionTreeDepth(missions, rootId)` | 沿 `parentId` 链向上，**走 `missions.length` 步封顶防环**；断链 / 成环 / 根不在名册 ⇒ `null`（判不了就不放行，由调用方决定拒收） |
| `activeFanoutSiblings(tasks, parentId)` | 同 `missionId` 的非终态任务数；终态（completed / failed / cancelled）不占并发额度但算深度 |
| `fanoutTreeFacts(missions, tasks, parentId)` | 一次取齐 `{ depthOfParent, activeSiblings }`；父不在 / 成环 ⇒ `null` |
| `resolveFanoutLimits(policy, poolHints?)` | `policy.fanout` 基线 → `byPool` 按**池提示序**第一个 `hasOwn` 命中（不认原型链 constructor）→ 都没有 ⇒ `DEFAULT_FANOUT_LIMITS` |
| `FanoutPolicyFanout` / `FanoutPolicySource` | 策略段类型（dispatch-policy 经 `import type` 引用，不另定义） |

任务树 = mission 树（`parentId` 链，根深度 0）；兄弟 = 同 `missionId` 的**非终态**任务。

## 2. 交付二 · 入队路径接线

### 2.1 core 复审（`src/core/task/manager.ts`）

- `TaskManagerOptions.fanoutLimitsFor?: TaskFanoutLimitsProvider`——组合根注入（生产 = 读调度策略）；**缺省不注 = 不设闸**，缺省行为与 W1 之前逐字一致（有测试钉住）。
- 闸在 `enqueuePullTask`（`source === 'pull'` 的入队路径），带 `missionId` 才判：`fanoutTreeFacts` 取当下状态 → `checkFanout` 按 `fanoutLimitsFor(input.poolHint)` 给的上限判。block ⇒ `reportRejection('task.assign', 'fanout-blocked')` + warn Notice（「扇出闸拦截：…」逐字文案，是 MCP 映射分支的锚）+ 返回 `null`，零建单零事件。

### 2.2 MCP 工具层先拒（`src/stratix-gateway/mcp/tools/pull.ts`，stratix_task_enqueue）

- mission 存在性先验之后、任何副作用之前：`fanoutBlockOf` 先拒——`fanout_blocked`（**不可重试**）+ details 五键（`mission_id` / `reason` / `limit` / `depth_of_parent` / `active_siblings`）+ hint（按 `details.reason` 砍枝或 `stratix_dispatch_policy_set` 提额，`details.limit` 是撞上的那条）。
- **core 复审拦下的映射分支**：先拒放行与 core 落地之间策略被调紧（或状态有变）时，core 拒收文本以「扇出闸拦截」开头 ⇒ 用**落地后**状态重算，映射回 `fanout_blocked`；重算不出 ⇒ `internal_error` + hint（口径漂移自检哨兵，不是用户错误）。
- inputSchema 零改动（铁律：不改既有工具参数语义），只加 description 两行 + 错误行一码。

### 2.3 D11 事件包（`src/core/needs-you/event-packet.ts` + `mcp/context.ts` + 组合根）

- `CopilotEventKind` 加 `fanout_blocked`；context 加三个可选键 `fanoutReason` / `fanoutLimit` / `fanoutParentId`；缺省 reason「任务树扇出超上限，入队被拦」，键不冒充（没事实就不落键）。jsonl 往返无损有测试钉住。
- `CoreMcpHostOptions.copilotEvents?: { append(packet): Promise<void> }` 可选挂载（缺省不挂 = 只少留痕，不报错）；发事件 `void append().catch()` 静默——留痕失败不挡入队主流程。
- 组合根 `src/stratix-gateway/index.ts`：两个 `createCoreMcpHost`（HTTP mcpHost 与 copilotMcpHost）都挂 `copilotEventsArchive`。

### 2.4 组合根装配

`boot.ts` / `stratix-service.ts` 透传 `fanoutLimitsFor` 选项；`index.ts`：

```ts
fanoutLimitsFor: (poolHint) => resolveFanoutLimits(dispatchPolicy.get().policy, poolHint),
```

策略面读口每拍现读——`stratix_dispatch_policy_set` 落盘后的下一拍即生效（有测试用「读口被问时翻紧」的夹具钉住这条时序）。

## 3. 交付三 · 策略覆盖（`src/core/dispatch-policy/`）

- `types.ts`：`FanoutPolicyFanout`（基线 `maxDepth` / `maxFanoutPerLevel` + 可选 `byPool`）；`DispatchPolicy` 加可选 `fanout` 段。
- `defaults.ts`：缺省段 `{ maxDepth: 3, maxFanoutPerLevel: 8, byPool: {} }`——值唯一出处是 `DEFAULT_FANOUT_LIMITS`（有测试断言不共享引用）；深冻结含 `byPool`。
- `validate.ts`：段可选；键序 / 正整数 / 非整数零负数字符串与未知字段的拒绝文案；`byPool` 键码点序、引用必须存在的池（文案带现有池清单）、条目半截覆盖缺失。
- `diff.ts`：段整体 added / removed、逐字段 changed、`byPool` 整条逐池（键码点序）。
- `internal.ts`：段登记进内部清单。

## 4. 错误码与 MCP-SPEC（v1.42 → v1.43）

- **三处同序**：`envelope.ts` `MCP_ERROR_CATALOG` / `types.ts` `McpErrorCode` / `docs/MCP-SPEC.md` 附录 A——`fanout_blocked` 插在 `goal_evidence_unreadable` 与 `internal_error` 之间；`task_scope_violation` 紧跟 `internal_error` 保持末位（registry.test.ts 的钉子没动，单独跑 20/20）。
- MCP-SPEC §5.5 表首新行：完整变更与兼容性描述，含「⚠️ 行为变更：带 mission_id 的入队超限时从正常入队变 fanout_blocked 拒绝（缺省上限即生效）」与本报告指针；§2.31 description 块与工具 description 同步。

## 5. 测试

### 5.1 全绿清单（全部真实跑过）

| 套件 | 用例 | 变化 |
|------|------|------|
| `core/dispatch/__tests__/fanout-gate.test.ts` | 26 | 新增：checkFanout 深度/并发边界（0/1/2 放行、3/9 拦、7 放行、8/12 拦）、depth 优先于 fanout、自定义上限；missionTreeDepth 根 0 / 链式 / 不在名册 / 断链 / 成环 ⇒ null；activeFanoutSiblings 终态三态排除、别家不计；fanoutTreeFacts 一次取齐；resolveFanoutLimits 基线 / byPool 提示序（['local','cloud'] vs ['cloud','local']）/ 未命中回基线 / 不认原型链 |
| `dispatch-policy/__tests__/defaults.test.ts` | 7 | +fanout 缺省段与 `DEFAULT_FANOUT_LIMITS` 不共享引用、深冻结含 byPool |
| `dispatch-policy/__tests__/validate.test.ts` | 35 | +4：可选段（没写不出键 / 键序 / 顶层段收尾 / 显式 undefined 不落键）、写全两值与缺失路径、正整数与非法值文案逐字、byPool 三态 |
| `dispatch-policy/__tests__/diff.test.ts` | 9 | +1：段整体 added/removed、逐字段 changed、byPool 逐池 |
| `core/task/__tests__/manager-claim.test.ts` | 30 | +6（core 复审）：超深拒（Notice[0] 文案逐字 + rejection `fanout-blocked` + 无建单无事件）、边界放行（父在 maxDepth−1 层）、超兄弟拒 + 终态腾位（cancelTask 后重试成功；Notice 最新在前）、逐池覆盖、不注入 = 不设闸、不带 missionId 不受闸 |
| `core/needs-you/__tests__/event-packet.test.ts` | 21 | +3（D11）：全事实 context、缺省 reason 与键不冒充、jsonl 往返无损 |
| `gateway/mcp/__tests__/pull.test.ts` | 62 | +7（MCP 闸）：超深拒（details 五键逐项 + 事件包 kind/context + 零副作用）、超兄弟拒与 =limit−1 放行（回执 data 无 ok 键的口径）、逐池覆盖（pool_hint ['cloud']）、宿主没挂策略面 = 缺省上限生效且无事件面不报错、缺省内放行、先拒与落地之间策略被调紧（可变策略 holder：pre-check 问到宽松、core 复审与映射重算问到紧的）、双闸都过 = 正常入队无事件 |
| `gateway/mcp/__tests__/pull-result.test.ts` | 47 | 位置钉子更新（§5.2） |
| `registry.test.ts` / `error-envelope.test.ts` / `character-edit.test.ts` | 20 / 26 / 13 | 零改动，目录钉子（`task_scope_violation` 末位、46 件 tools/list 等）确认未被破坏 |

定向合计：7 套件 190/190 + 目录钉子四套件 106/106 = 296 条全绿。

### 5.2 对既有测试的唯一修改：pull-result.test.ts 的段序钉子

`fanout_blocked` 按合同插在 `internal_error` 之前，B04 两码与 `internal_error` 的相对位移整体 −1，该用例的位置算术（`internalAt - 6/-5/-4` 与 `slice(internalAt-3, internalAt)`）随之失配。处理：**原断言逐条保留**，位移更新为 −7/−6/−5/−4，`goal` 三码段改为 `slice(internalAt-4, internalAt-1)`，另钉 `fanout_blocked` 三条断言（`internalAt - 1`、`retryable: false`、hint 含 `details.limit`）；用例标题补「扇出闸码」。没有删用例、没有 `.skip`、没有放宽断言。这条用例就是当初四套件合跑 105/106 里那 1 个失败的归属，更新后合跑 106/106。

## 6. 门禁五条证据（真实输出尾部）

全部经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh` 串行，`PATH` 前置 `$(mise where node@23.11.1)/bin`：

1. **typecheck ×3**：`npx tsc --noEmit` / `npx tsc -p tsconfig.app.json --noEmit` / `npx tsc -p tsconfig.test.json --noEmit` —— 三条 `[cpu-lock] 结束 exit=0`，零输出。
2. **eslint**：`npx eslint --cache <16 个改动源文件>`（**不含测试文件**——ignorePatterns 会判死列出的测试路径）exit=0；JSON 取证 `files=16 error=0 warn=0`。16 文件 = fanout-gate.ts、dispatch/index.ts、dispatch-policy 五件、task/manager.ts、needs-you/event-packet.ts、mcp 三件（types/envelope/context）+ tools/pull.ts、service 两件、gateway/index.ts。
3. **定向 jest**：§5.1 的 7 套件合跑 `--maxWorkers=1` → `7 passed, 190 passed`；目录钉子四套件合跑 → `4 passed, 106 passed`。
4. **全量 jest**：`npx jest --maxWorkers=4` → `Test Suites: 1 skipped, 617 passed`；`Tests: 19 skipped, 10614 passed, 0 failed`；Time 77.6s。19 条 skipped 与批次基线相同（仓内既有标记，非本切片所为）。
5. **`git diff --check`**：无输出（尾随空白 / 冲突标记干净）。

## 7. 铁律核对

- **不改既有 MCP 工具参数语义**：`stratix_task_enqueue` inputSchema 零改动（逐字核对 diff：只有 description 与错误行）；新增错误码是合同明文允许的变更。
- **不碰 goal / link / usage / ledger / workspace-lifecycle 域**：25 个改动文件的清单里没有这些域的文件（改动集中在 dispatch / dispatch-policy / task / needs-you / stratix-gateway/mcp / service / docs/MCP-SPEC / reports）。
- **测试不删不 skip**：唯一测试改动见 §5.2；全量跑 19 条 skipped 与基线相同。
- 环境准备（非仓库改动）：worktree `node_modules` 经 `cp -al` 主检出硬链接复制，`@stratix-rts/task-engine` 软链重指本 worktree 后 `npm run build:task-engine` 重建 dist——只为门禁可跑，不进提交。

## 8. 已知尾巴（留给评审 / W2）

1. **gap-ledger 账本映射未加**：core 拒收码 `fanout-blocked` 在账本兜底为 `invalid_arguments`。账本是 W2 worker 并行域（铁律明文不碰），合同也未列；W2 接手时建议随账本错误码映射一起补。
2. **`stratix_task_assign` 派单路径不设闸**：core 闸设在 `enqueuePullTask`（`source === 'pull'`）；`assignTask` 主体（`source` 非 pull 的派单路径，task.ts 的 stratix_task_assign 走这条）不经过闸，MCP 层也没接先拒。合同字面是「入队路径」；派单路径要不要设闸是合同外决策，留给评审。
3. **映射兜底回 `internal_error`**：先拒放行与 core 复审拦截之间若状态有变、且落地后重算不出 block（`fanoutTreeFacts ⇒ null` 等），映射分支回 `internal_error` + hint（指向查服务端日志，别改参数重试）。这是口径漂移的自检哨兵而非用户错误；理论可达窗口 = 同一拍内策略被调紧且树事实同时变得判不了。
4. **缺省即生效是行为变更**：宿主不注入策略面时缺省上限照样拦（manager 缺省不注 = 不设闸；MCP 工具层判定走缺省值）——已在 MCP-SPEC §5.5 标 ⚠️；挂了 `copilotEvents` 才有 D11 留痕，没挂只少留痕不报错（有测试钉住）。
