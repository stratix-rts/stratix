```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797145411355_28/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797145411355_28
```

# steer 补授权对 running 任务首收尾无效：修复报告

任务：`task_1797145411355_28` / SPEC `mission_1797144174222_26`  
执行：垒青  
结论：**走修复路线，未降级**。running 任务补授权后的首次交付审计现在使用登记处里的合并后合同；原冤杀形状已复验为 `passed`。已有 G2 审计的复验路径未改。

## 根因

1. MCP 的 `allowed_paths` 分路在 `src/stratix-gateway/mcp/tools/task.ts:2325-2337` 调用 `authorizeTaskPaths`，回执在 `src/stratix-gateway/mcp/tools/task.ts:2352-2364` 直接展示端口返回的 `addedPaths` / `allowedPaths`。
2. 权威补授权实现用合并后的合同更新任务记录，并写入同一个 worktree 登记处：`src/stratix-gateway/service/task-path-authorization.ts:162-178`。因此回执与任务记录显示“已合并”都有真实依据。
3. 但活租约在创建时把登记项捕获到闭包 `current`（修复前同位置，现见 `src/app/services/task-workspace-lifecycle-node.ts:890-900`）。running 任务尚无 `deliveryAudit` 时，补授权服务只更新合同、不立即复验（`src/stratix-gateway/service/task-path-authorization.ts:180-197`）。
4. 首次收尾由 `src/app/services/task-service.ts:4291-4305` 调 `lease.reviewDelivery()`；旧实现没有回读登记处，直接把创建时捕获的 `current.delivery` 交给 reviewer。于是 `delivery.json` 的 `writeScope.allowedPaths` 仍是旧清单，补授权路径被判 `write_scope_violation`。
5. 已有审计的复验不经过这个闭包：它在 `src/stratix-gateway/service/task-path-authorization.ts:180-197` 直接把刚合并的 `contract` 交给 reviewer，并写 `delivery-recheck.json`。这解释了“已有审计复验正常、running 首收尾仍用旧合同”的分叉。

另一并发 stale 输入在同一收尾链路：`src/app/services/task-service.ts:4276-4280` 把执行开始时的 `task.workspace.delivery.allowedPaths` 传给 `settle`。旧 `settle` 又优先采用该入参，因此即使只修审计，补授权文件仍可能不进 WIP 快照。

## 路线与理由

采用**活租约回读既有登记处**的最小修复，不新增第二份任务状态：

- `src/app/services/task-workspace-lifecycle-node.ts:898-901` 增加租约内部的 `refreshCurrent`，按 taskId 回读同一 `registry.json`。
- 首次 `reviewDelivery` 在既有串行 mutation 内先刷新，再把当前合同交给原 reviewer：`src/app/services/task-workspace-lifecycle-node.ts:918-935`。审计路径、命令执行、幂等 Promise、登记回写均复用原实现。
- `settle` 同样先刷新：`src/app/services/task-workspace-lifecycle-node.ts:940-945`；快照范围优先采用租约当前合同，旧入参仅作无登记合同时的兼容后备：`src/app/services/task-workspace-lifecycle-node.ts:1012-1015`。
- 未修改补授权服务、MCP 回执形状或工具文案。回执显示的合并合同与首收尾实际使用的合同现在一致，无需降级提示。

未采用“从 gateway 端口直接调用活租约”的接线：实际补授权组合根位于本任务禁止修改的 `src/stratix-gateway/index.ts:581-585`，且该服务已经更新登记处。回读登记处即可接通现有数据流，改动更小，也不引入跨进程内存租约依赖。

## Diff

```text
 src/app/__tests__/task-workspace-lifecycle.test.ts | 91 +++++++++++++++++++++-
 src/app/services/task-workspace-lifecycle-node.ts  | 12 ++-
 2 files changed, 100 insertions(+), 3 deletions(-)
```

此外新增本报告 `reports/weak-model/mission-steer-grant-lease-20261213.md`。实现 diff 仅包含：一个登记处刷新 helper、审计/收尾两个调用点、一个合同优先级调整；测试 diff 仅包含真实补授权服务 import 与一条集成回归用例。

## 用例证据

### 新增首收尾回归钉

`src/app/__tests__/task-workspace-lifecycle.test.ts:601-687` 走真实链路：

1. 以 `allowedPaths=['tracked.txt']` 准备 active 租约和 running 任务；
2. 写入原合同不允许的 `reports/weak-model/grant.md`；
3. 调真实 `createTaskPathAuthorizationService().authorize()` 增补 `reports/weak-model`，确认回执 `addedPaths` 含新路径且尚无 G2 结果；
4. 首次 `lease.reviewDelivery()` 必须为 `passed`，`changes` 含报告，`writeScope.allowedPaths` 必须含 `reports/weak-model` 且 `violations=[]`；
5. 重新读取持久化 `delivery.json` 钉住同一形状；
6. 故意把任务启动时的旧 `allowedPaths` 传给 `settle`，确认报告仍进入 WIP，且没有 `outOfScopeFiles`。

修复前该用例实际失败，原始关键差异：

```diff
- "status": "passed",
- "failureCode": null,
+ "status": "failed",
+ "failureCode": "write_scope_violation",
  "writeScope": {
    "allowedPaths": ["tracked.txt"],
-   "status": "passed",
-   "violations": [],
+   "status": "failed",
+   "violations": ["reports/weak-model/grant.md"],
  }
```

修复后定向执行：

```text
$ npx jest src/app/__tests__/task-workspace-lifecycle.test.ts --runInBand -t 'running 补授权后首次交付审计'
PASS src/app/__tests__/task-workspace-lifecycle.test.ts
  ✓ running 补授权后首次交付审计与收尾快照使用合并后合同 (306 ms)
Test Suites: 1 passed, 1 total
Tests:       19 skipped, 1 passed, 20 total
Snapshots:   0 total
```

### 既有复验回归钉

既有 `src/stratix-gateway/service/__tests__/task-path-authorization.test.ts:123-181` 已覆盖“原写范围失败 → 补授权 → 全量验证复跑 → passed”，`:183-219` 覆盖“清单外仍 failed、相位和 forbiddenPaths 不变”。本次未改其实现或测试，联合执行结果：

```text
$ npx jest src/app/__tests__/task-workspace-lifecycle.test.ts src/stratix-gateway/service/__tests__/task-path-authorization.test.ts --runInBand
PASS src/stratix-gateway/service/__tests__/task-path-authorization.test.ts
PASS src/app/__tests__/task-workspace-lifecycle.test.ts
Test Suites: 2 passed, 2 total
Tests:       23 passed, 23 total
Snapshots:   0 total
Time:        10.603 s
```

## 验证原始输出

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797145411355_28/worktree/packages/task-engine/dist/build-manifest.json fingerprint=b571814e73a78528507484b1a18eb85c451ca5bf26116b08e64aaf5486c53d8f files=9
```

退出码 0。

### 2. `npx jest --silent`（全量）

```text
Test Suites: 1 skipped, 711 passed, 711 of 712 total
Tests:       19 skipped, 11648 passed, 11667 total
Snapshots:   1 passed, 1 total
Time:        188.184 s
```

退出码 0。

### 3. `git diff --check`

```text
$ git diff --check
```

无输出，退出码 0。

## 写范围自查

实际源码改动：

- `src/app/services/task-workspace-lifecycle-node.ts` —— 允许；
- `src/app/__tests__/task-workspace-lifecycle.test.ts` —— 允许；
- `reports/weak-model/mission-steer-grant-lease-20261213.md` —— 允许。

未修改 `packages/task-engine/**`、`task-result*.ts`、persistence、cli-transport、`task-delivery-node.ts`、`src/stratix-gateway/service/**`、HUD、world、scripts 或 docs。typecheck 的既有构建步骤更新了被忽略的 task-engine dist 产物，但 `git status --short` 未出现任何越界文件。未 push、未开 PR、未 merge、未写主检出、未接触运行实例、未调用 MCP。
