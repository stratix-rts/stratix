# 空交付警示 R2：allowEmptyDelivery + zero_change

## 开工工作区与分支

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797128874372_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797128874372_4
```

开工时 `git status --short` 无输出，工作区干净。

## 结果

- `TaskDeliveryContract` 新增可选 `allowEmptyDelivery`，缺省按 `false` 裁决；只读调研/验收任务可显式声明 `true`。
- 有交付审计且相对基线无非空合并 diff 时，不再要求 `missionId`：未显式放行一律走既有 `failed(zero_change)`；显式 `true` 则照常 `completed`。
- 结果信封新增 `changedFileCount` 与 `allowEmptyDelivery` 投影；零改动失败为 `failureCode=zero_change, changedFileCount=0`，显式空交付完成为 `allowEmptyDelivery=true`。
- 复用既有 `零改动交付：` 输出前缀、`zero_change` 映射和 mission `hold` 名单；摘要/任务卡继续沿既有失败文本路径呈现，不新增 HUD 分支，不新增 `empty_delivery` 失败码。
- 有非空合并 diff 的收尾路径未改。

## 口径映射

| 口径 | 实现位置 |
| --- | --- |
| 合同字段 | `packages/task-engine/src/types.ts:91-96` |
| 合同归一化：显式值保留，缺省不新增键、消费端按 false | `packages/task-engine/src/delivery-gates.ts:73-91` |
| gateway 入参读取与归一化 | `src/stratix-gateway/mcp/tools/task.ts:339-361` |
| gateway schema：`boolean / default:false`，说明只读任务显式 true | `src/stratix-gateway/mcp/tools/task.ts:889-893` |
| 所有带交付审计任务的统一零改动守卫 | `src/app/services/task-service.ts:4271-4280` |
| 既有 zero_change 人话前缀与失败码映射（复用，未改） | `packages/task-engine/src/result.ts:124-126`、`packages/task-engine/src/result.ts:137-146` |
| 既有 mission hold 名单（复用，未改） | `packages/task-engine/src/mission-machine.ts:112-116` |
| 信封字段类型 | `packages/task-engine/src/result.ts:78-88` |
| core 任务合同进入结果记录 | `src/app/services/task-result-node.ts:62-82` |
| 改动文件数、开关及持久登记处回退投影 | `src/app/services/task-result-node.ts:360-370` |

缺省不物化 `allowEmptyDelivery:false` 是有意的兼容处理：首轮全量 Jest 发现旧派单合同有精确形状钉；缺省不添键即可保持旧合同与命令逐字不变，守卫和信封仍分别以 `!== true`、`?? false` 兑现缺省失败口径。显式 `false` / `true` 均会归一化并落库。

## 用例证据

- `packages/task-engine/tests/delivery-gates.test.ts:19-28`：缺省 false、显式 false/true 归一化。
- `src/stratix-gateway/mcp/tools/__tests__/task-empty-delivery-contract.test.ts:69-92`：schema 缺省、旧合同形状不变、显式 true 落库。
- `src/app/__tests__/zero-change-close.test.ts:174-198`：挂单零改动失败，mission 保持 running 且进入既有 hold。
- `src/app/__tests__/zero-change-close.test.ts:202-215`：挂单有非空 diff 仍 completed / awaiting_review。
- `src/app/__tests__/zero-change-close.test.ts:218-253`：不挂单零改动默认 failed(zero_change)；显式 true 的挂单只读任务零改动 completed。
- `src/app/__tests__/zero-change-close.test.ts:255-269`：空提交与非空提交混合仍按非空合并 diff 放行。
- `src/app/__tests__/task-result-envelope.test.ts:284-335`：真实 SQLite + git worktree 下，zero_change 失败与显式空交付完成均投影 `changedFileCount=0`；持久合同不依赖任务行携带 workspace。
- `packages/task-engine/tests/result.test.ts:11-23`：信封字段形状钉子。

定向回归最终输出：

```text
PASS src/app/__tests__/task-result-envelope.test.ts
Test Suites: 1 passed, 1 total
Tests:       13 passed, 13 total
Snapshots:   0 total
Time:        5.077 s
```

旧精确形状钉修正后复跑：

```text
PASS src/stratix-gateway/mcp/__tests__/task.test.ts
PASS src/stratix-gateway/mcp/tools/__tests__/task-credential-preflight.test.ts
PASS src/stratix-gateway/mcp/tools/__tests__/task-empty-delivery-contract.test.ts
Test Suites: 3 passed, 3 total
Tests:       99 passed, 99 total
Snapshots:   0 total
Time:        3.744 s, estimated 5 s
```

## 验证原始输出

### 1. npm run typecheck

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797128874372_4/worktree/packages/task-engine/dist/build-manifest.json fingerprint=b1aaa17bd6d69b950be5b9bc5734ce59b088894acb1cf6e4f2bee8169683f897 files=9
```

退出码 0。

### 2. npx jest --silent（全量，最终复跑）

```text
Test Suites: 1 skipped, 706 passed, 706 of 707 total
Tests:       19 skipped, 11592 passed, 11611 total
Snapshots:   1 passed, 1 total
Time:        107.542 s
```

退出码 0。以上为 Jest 原始末尾汇总；完整输出含 706 个 PASS 套件，无 FAIL。

### 3. git diff --check

```text
$ git diff --check
```

无输出，退出码 0。

## 写范围自查

最终改动仅涉及：

- `packages/task-engine/src/types.ts`
- `packages/task-engine/src/delivery-gates.ts`
- `packages/task-engine/src/result.ts`
- `packages/task-engine/tests/delivery-gates.test.ts`
- `packages/task-engine/tests/result.test.ts`
- `src/app/services/task-service.ts`
- `src/app/services/task-result-node.ts`
- `src/app/__tests__/zero-change-close.test.ts`
- `src/app/__tests__/task-result-envelope.test.ts`
- `src/stratix-gateway/mcp/tools/task.ts`
- `src/stratix-gateway/mcp/tools/__tests__/task-empty-delivery-contract.test.ts`
- `reports/weak-model/mission-empty-delivery-warning-r2-20261213.md`

全部在 G1 允许范围内。未修改 `result.ts` 的 zero_change 映射或 `mission-machine.ts` 的 hold 名单，仅复用；未触碰禁写目录，未 push、未开 PR、未 merge，未调用 MCP 或操作运行实例。
