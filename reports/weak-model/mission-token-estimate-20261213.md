# mission_1797128603786_5 R2：扇出前 token 预估、确认闸与重试上限

执行角色：绘岚。任务工作区：`task_1797141594101_4`。

## 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797141594101_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797141594101_4
```

开工时 `git status --short` 无输出，工作区干净。

## 结论

- `stratix_mission_decompose` 的每个子任务现在都有 `tokenEstimate`：`tier / kind / sampleCount / medianTokens / sourceMissionIds / reason`。读口缺席、读取失败或无同类样本均为 `unknown`，不编造数值。
- 编组阈值缺省 200,000 token，可由 `token_budget_threshold` 覆盖；传 `null` 关闭确认闸。超阈值第一次 confirm 停在既有 `confirmed` 相位，返回 `illegal_transition` 与 `details.code=token_budget_confirmation_required`、预估总量、阈值和确认入口；父会话再次显式 confirm 后进入 `running`。
- 自动重派缺省上限 3，可由 `maxAutomaticReassignments` 配置。第 4 次自动重派不执行，编组保持 `awaiting_review` 并显式写入 `manualReviewReason=automatic-reassign-limit`；状态读口返回计数、上限与 `manual_review_required=true`。手动 reopen 不计数、不受限，可显式放行回 `running`。
- 全部实现只使用 token 计数与档位，不涉及费用或金额。

## token 真值源与生产读口

真值不是 WorkerRecord：它的样本只有质量、耗时和分类字段（`src/app/services/worker-record.ts:18`），没有 token。

实际真值链路：

1. `UsageEvent` 在 `src/core/usage/usage-extract.ts:42` 定义，`inputTokens / cachedTokens / outputTokens` 位于 `src/core/usage/usage-extract.ts:49`、`src/core/usage/usage-extract.ts:51`、`src/core/usage/usage-extract.ts:52`。
2. Node 账本读口是 `src/app/services/usage-ledger-node.ts:53`；`readAll()` 契约在 `src/app/services/usage-ledger-node.ts:59`，实现从 `src/app/services/usage-ledger-node.ts:112` 开始。
3. 新增的宿主关联读口位于 `src/stratix-gateway/mcp/context.ts:313`：复用既有 `taskResults.list` 分页，按 `taskId` 回查持久任务/世界态任务取得 `missionId`，连接 usage 事件；任务缺 usage 或缺编组关联时跳过，不补零。生产宿主有 `taskResults` 时自动装配（`src/stratix-gateway/mcp/context.ts:375`），数据目录与 gateway 一样缺省走 `resolveRuntimePaths()`；也保留显式 `missionTokenHistory` 注入用于隔离测试。
4. `associateMissionTokenHistory`（`src/app/services/worker-record.ts:272`）按编组聚合其全部角色任务、全部 round；单任务 token 口径为 `inputTokens + cachedTokens + outputTokens`。缺编组标题的历史不猜分类，因而不进入样本。

## 预估档算法

实现：`src/app/services/worker-record.ts:216`、`src/app/services/worker-record.ts:243`。

- 分类复用 WorkerRecord 的 `classifyTaskKind`，不另造关键词表。
- 每个编组是一个样本；按同类 `endedAt` 倒序取最近 20 个编组，与 WorkerRecord 的窗口常量一致。
- 中位数：奇数样本取中间值，偶数样本取中间两项平均。
- 档位：`unknown`；`small <= 50k`；`medium <= 100k`；`large <= 200k`；`xlarge > 200k`。
- `sourceMissionIds` 列出实际参与中位数的编组 id，`sampleCount` 是编组样本数而非角色任务数。
- 编组预估值是各子任务中位数之和。存在 `unknown` 时只累计已知中位数，同时显式报告 `unknown_estimates`；只有已知总量已经超阈值才触发确认闸，不把未知当成零风险证明。

## 相位机与迁移表 diff

没有新增相位字面量。首轮新增字面量会迫使修改 G1 禁止的 HUD 映射；因此复用上轮侦察点名的既有 `confirmed`，以及既有 `awaiting_review` 加显式人工评审原因。终态仍只有 `done / cancelled`。

| 动作 | 迁移 | 说明 |
|---|---|---|
| `decide(accept)` | `pending → confirmed` | 既有动作不变；超阈值时管理器只执行这个动作，不合并 `start` |
| `start` | `confirmed → running` | 既有动作不变；父会话第二次显式 confirm 走这里 |
| `retry-automatic` | `awaiting_review → running` | 新增；`automaticReassignCount + 1`，写入上限 |
| `retry-limit` | `awaiting_review → awaiting_review` | 新增；写入 `manualReviewReason=automatic-reassign-limit`，拒绝继续自动重派 |
| `release-manual-review` | `awaiting_review → running` | 新增；只认上述人工评审原因，清除等待标记，保留累计计数 |
| `complete` | `awaiting_review → done` | 既有不变 |
| `cancel` | 任一非终态 `→ cancelled` | 既有不变 |

状态机落点：`packages/task-engine/src/mission-machine.ts:212`、`packages/task-engine/src/mission-machine.ts:218`、`packages/task-engine/src/mission-machine.ts:222`、`packages/task-engine/src/mission-machine.ts:229`、`packages/task-engine/src/mission-machine.ts:236`。管理器的合并/拆分决策位于 `src/core/mission/manager.ts:419`。

依赖守门没有绕过：超阈值动作串仍含 `decide(accept)`，所以未满足依赖时照旧停在 `pending`，不会借 token 闸进入 `confirmed`。

## 自动重派路径侦察结论

现行生产代码没有自动重派入口。唯一生产 reopen 调用是 `src/core/runtime.ts:923`，普通派单后调用 `mission.reopenMission(missionId, assigned.id)`，没有 automatic 标记，属于父会话返修。

因此本单没有把现有派单路径改成自动重试，而是在同一 reopen 管理口增加独立 `options.automatic` 能力：缺省调用保持旧行为；自动调用才计数并受上限约束。实现位于 `src/core/mission/manager.ts:585`，状态机动作位于 `packages/task-engine/src/mission-machine.ts:222`。计数使用新字段，不依赖最多 64 条、会裁旧的 checkpoints。

## MCP 形状

- 拆单阈值参数：`src/stratix-gateway/mcp/tools/mission.ts:620`。
- 每单预估与编组汇总计算：`src/stratix-gateway/mcp/tools/mission.ts:708`。
- 子任务回执 `tokenEstimate`：`src/stratix-gateway/mcp/tools/mission.ts:846`；同回执 `token_budget` 带 `tier / estimated_total_tokens / threshold_tokens / unknown_estimates`。
- 超阈值结构化拒绝：`src/stratix-gateway/mcp/tools/mission.ts:1330` 附近；顶层码复用目录既有 `illegal_transition`，机器专用码在 `details.code`，没有越界修改错误目录。
- 自动重派计数和人工评审读口：`src/stratix-gateway/mcp/tools/mission.ts:989`。

## 用例证据

新增：

- `packages/task-engine/tests/mission-machine.test.ts:92`：三次自动重派、第四次人工评审、显式放行。
- `src/app/services/__tests__/worker-record-token-estimate.test.ts:9`：usage 按 task/round/编组关联、缺失数据不补零；同类中位数、偶数样本、档界与 unknown。
- `src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts:111`：无读口形状钉子与 unknown 不造闸。
- `src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts:138`：240k > 200k，首次拒绝落 `confirmed`，第二次到 `running`；并覆盖 `null` 与 250k 自定义阈值、读口失败降级。
- `src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts:218`：真实 core/store 上第 4 次自动重派被拒、状态读回、手动 reopen 放行。

定向原始结果：

```text
Test Suites: 3 passed, 3 total
Tests:       26 passed, 26 total
Snapshots:   0 total
```

关联逻辑与生产读口接线后复跑：

```text
PASS src/app/services/__tests__/worker-record-token-estimate.test.ts
PASS src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts
```

既有回归原始结果：

```text
PASS src/core/__tests__/mission.test.ts
PASS src/stratix-gateway/service/__tests__/mission-report.test.ts
PASS packages/task-engine/tests/decomposition.test.ts
PASS src/stratix-gateway/mcp/__tests__/mission.test.ts

Test Suites: 4 passed, 4 total
Tests:       195 passed, 195 total
Snapshots:   0 total
```

## 合同验证

### `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit

> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 packages/task-engine/dist/build-manifest.json
退出码 0
```

### `npx jest --silent`

```text
PASS src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts
PASS packages/task-engine/tests/mission-machine.test.ts
PASS src/app/services/__tests__/worker-record-token-estimate.test.ts
PASS src/stratix-gateway/service/__tests__/mission-report.test.ts
PASS packages/task-engine/tests/decomposition.test.ts
PASS src/app/__tests__/browser-node-build-gate.test.ts (7.753 s)

Test Suites: 1 skipped, 710 passed, 710 of 711 total
Tests:       19 skipped, 11629 passed, 11648 total
Snapshots:   1 passed, 1 total
Time:        171.233 s
```

全量命令退出码 0；未只跑定向代替全量。

### `git diff --check`

```text
命令执行成功，无输出，退出码 0。
```

## 写范围自查

改动文件：

- `packages/task-engine/src/types.ts`
- `packages/task-engine/src/decomposition.ts`
- `packages/task-engine/src/mission-machine.ts`
- `packages/task-engine/tests/mission-machine.test.ts`
- `src/core/mission/manager.ts`
- `src/app/services/worker-record.ts`
- `src/app/services/__tests__/worker-record-token-estimate.test.ts`
- `src/stratix-gateway/mcp/context.ts`（SPEC 明确允许的宿主最小读口接线）
- `src/stratix-gateway/mcp/tools/mission.ts`
- `src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts`
- `reports/weak-model/mission-token-estimate-20261213.md`

未修改禁止文件；未调用 MCP、未碰运行实例、未 push/开 PR/merge、未写其他 worktree。

## R3 收口记录

执行角色：绘岚。任务工作区：`task_1797142911208_11`。

R2 已在 worktree 全绿，仅因派单合同把 SPEC 明确允许的 `packages/task-engine/tests` 漏写成 `packages/task-engine/__tests__` 而被判越界，本轮合同补列后收口。

### 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797142911208_11/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797142911208_11
```

HEAD 为 R2 头 `1e95044d5e96d8d45f40f31b450269e7837c58b9`，开工时 `git status --short` 无输出。

### 完整性核对与唯一补漏

逐项 diff `origin/master...1e95044d` 后确认：拆单子任务回执 `tokenEstimate`、超阈值二次显式 confirm、自动重派上限及本报告均在场。快照实际只有 10 个文件；上文所列 `packages/task-engine/tests/mission-machine.test.ts:92` 用例仍留在原 R2 worktree，未进入 WIP commit。

本轮将该用例原样补回，新增 22 行，覆盖三次自动重派、第四次转人工评审、拒绝继续自动重派及手动放行。除此之外生产代码与测试代码均未改；没有顺手优化。

### 三道验证（R3 亲跑原始输出）

#### `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797142911208_11/worktree/packages/task-engine/dist/build-manifest.json fingerprint=1bbabc57ae41d4c30ba2dcad294963d8bc80c123f4cf3f240fff8d7ef5f9d7c8 files=9
```

退出码 0。

#### `npx jest --silent`（全量）

原始输出中的相关 PASS 与末尾汇总如下：

```text
PASS packages/task-engine/tests/mission-machine.test.ts
PASS src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts
PASS src/app/services/__tests__/worker-record-token-estimate.test.ts

Test Suites: 1 skipped, 710 passed, 710 of 711 total
Tests:       19 skipped, 11629 passed, 11648 total
Snapshots:   1 passed, 1 total
Time:        169.218 s
```

退出码 0；未以定向测试代替全量。

#### `git diff --check`

```text
命令执行成功，无输出，退出码 0。
```

### 相对 R2 头的 diff 状态

相对 `1e95044d` 只有两处改动：补回上述漏提交的 22 行状态机测试，以及追加本「R3 收口记录」。`packages/task-engine/src/**`、`src/core/mission/**`、`src/app/services/worker-record.ts`、`src/stratix-gateway/mcp/context.ts` 与 `src/stratix-gateway/mcp/tools/mission.ts` 相对 R2 头的 diff 均为空；未修改禁止文件，未 push、开 PR、merge、调用 MCP 或写其他 worktree。

### R4 复核确认

执行角色：绘岚。任务工作区：`task_1797143435923_14`。R2 的实现与验证本已全绿，仅因派单合同漏列 SPEC 明确允许的 `packages/task-engine/tests` 而被误判越界；R4 在补列后的纯前缀合同下复核收口。

开工现场原始输出：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797143435923_14/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797143435923_14
```

开工时 `git status --short` 无输出，HEAD 为 `db60197b24c5f4349a4d921b1f58fd46213b4b6c`，R2 头 `1e95044d` 是其直接父提交。

完整性核对：逐文件 diff `origin/master...HEAD` 后确认，拆单回执 token 预估在 `src/stratix-gateway/mcp/tools/mission.ts:838`，确认闸在 `src/core/mission/manager.ts:419` 与 `src/stratix-gateway/mcp/tools/mission.ts:1302`，自动重派上限在 `src/core/mission/manager.ts:585`；测试覆盖见 `src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts:87`、`src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts:207`、`packages/task-engine/tests/mission-machine.test.ts:92` 与 `src/app/services/__tests__/worker-record-token-estimate.test.ts:8`。三项功能与报告均在，无残缺，未改生产代码或测试代码。

三道验证（R4 在 worktree 内亲跑，验收命令未使用重定向）：

#### `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797143435923_14/worktree/packages/task-engine/dist/build-manifest.json fingerprint=1bbabc57ae41d4c30ba2dcad294963d8bc80c123f4cf3f240fff8d7ef5f9d7c8 files=9
```

退出码 0。

#### `npx jest --silent`（全量）

原始输出中的相关 PASS 与末尾汇总如下：

```text
PASS packages/task-engine/tests/mission-machine.test.ts
PASS src/stratix-gateway/mcp/tools/__tests__/mission-token-estimate.test.ts
PASS src/app/services/__tests__/worker-record-token-estimate.test.ts

Test Suites: 1 skipped, 710 passed, 710 of 711 total
Tests:       19 skipped, 11629 passed, 11648 total
Snapshots:   1 passed, 1 total
Time:        183.861 s
```

退出码 0；未以定向测试代替全量。

#### `git diff --check`

```text
命令执行成功，无输出，退出码 0。
```

相对 R2 头的 diff 状态：继承的 R3 快照仅补回 `packages/task-engine/tests/mission-machine.test.ts:92` 的 22 行状态机测试并追加报告；本次 R4 仅在本报告追加复核记录，生产代码与测试代码相对 R2 头均无新增改动。未修改禁止文件，未 push、开 PR、merge、调用 MCP 或写其他 worktree。
