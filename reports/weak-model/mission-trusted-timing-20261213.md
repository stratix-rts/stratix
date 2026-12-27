# 可信 timing：结果投影生成起止与耗时

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797130235146_4/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797130235146_4
```

## 结果

结果信封新增 `timing = { queuedAt, startedAt, completedAt, durationMs }`。四个字段均由 Stratix 任务记录投影；worker 的 `output` 不是计算输入。缺失、非法或未来时间戳显式投影为 `null`；只有起止均有效且 `completedAt >= startedAt` 时才计算耗时，负耗时返回 `null`，不钳成 0。起止相同的真实零耗时仍保留为 0。

## 数据来源与报告消费约定

- `timing.queuedAt` ← 任务登记 `createdAt`。SQLite `created_at` 到 `PersistedTaskRecord.createdAt` 的映射见 `src/app/services/persistence/task-record-dao.ts:1016`；core 当前记录映射见 `src/app/services/task-result-node.ts:69`。
- `timing.startedAt` ← 任务/session 开工记录 `startedAt`。SQLite `started_at` 映射见 `src/app/services/persistence/task-record-dao.ts:1017`；core 当前记录映射见 `src/app/services/task-result-node.ts:70`。
- `timing.completedAt` ← 任务终态 `endedAt`。SQLite `ended_at` 映射见 `src/app/services/persistence/task-record-dao.ts:1018`；core 当前记录映射见 `src/app/services/task-result-node.ts:71`。
- 字段校验与 `durationMs = completedAt - startedAt` 的唯一计算口见 `packages/task-engine/src/result.ts:35-66`；函数输入只有上述三个任务时间字段（`packages/task-engine/src/result.ts:49-53`），没有 worker 输出参数。
- Node 信封装配在 `src/app/services/task-result-node.ts:371`，单条与批量共用同一 `project`，因此两种读口同形。契约字段与 app 类型导出分别见 `packages/task-engine/src/result.ts:120-121`、`src/app/services/task-result.ts:9-23`。

**弱模型报告模板约定：`reports/weak-model/` 报告里的任务「耗时」一律引用结果信封 `timing`，并注明「来源：信封 timing」；worker 不再自报起止，worker 自述时间不得进入报告数据链。** 本报告未引用本任务执行耗时；下文 Jest 的 `Time` 仅是测试命令自身输出，不是任务 timing。

## 用例证据

- `packages/task-engine/tests/result.test.ts:27-40`：三时间戳齐全，`durationMs=350-200=150`；记录里混入 worker 自述 `16:10–16:30` 和伪造 `durationMs=999999`，投影不受影响。
- `packages/task-engine/tests/result.test.ts:42-49`：缺 `startedAt` 时 `durationMs=null`，`queuedAt/completedAt` 照常保留。
- `packages/task-engine/tests/result.test.ts:51-64`：未来 queued/started/completed 分别拒绝为 `null`；started 或 completed 未来时 `durationMs=null`，不伪装成 0。
- `packages/task-engine/tests/result.test.ts:66-73`：负耗时显式为 `null`，合法零耗时仍为 0。
- `packages/task-engine/tests/result.test.ts:75-82`：负数、NaN、非整数时间戳均不编造值。
- `packages/task-engine/tests/result.test.ts:12-23`：既有完整信封形状钉子同步加入 timing。
- `src/app/__tests__/task-result-envelope.test.ts:588-636`：真实 SQLite + HTTP 单条/批量读口都投影 `{ queuedAt: 100, startedAt: 200, completedAt: 300, durationMs: 100 }`，且 worker 自述不改变结果；批量仍不带 `goalPrompt`，既有形状不回退。

定向测试原始汇总：

```text
Test Suites: 2 passed, 2 total
Tests:       37 passed, 37 total
Snapshots:   0 total
Time:        7.032 s
```

## 验证输出

### 1. `npm run typecheck`

退出码 0，原始输出：

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797130235146_4/worktree/packages/task-engine/dist/build-manifest.json fingerprint=02cd8cf05d775171bc3adb27f194b60cf055ff92dfa247c84a5758a47b92ded5 files=9
```

### 2. `npx jest --silent`（全量）

退出码 0，原始末尾汇总：

```text
Test Suites: 1 skipped, 706 passed, 706 of 707 total
Tests:       19 skipped, 11599 passed, 11618 total
Snapshots:   1 passed, 1 total
Time:        169.684 s
```

### 3. `git diff --check`

退出码 0，无输出：

```text
$ git diff --check
```

## 写范围自查

改动仅涉及：

- `packages/task-engine/src/result.ts`
- `packages/task-engine/tests/result.test.ts`
- `src/app/services/task-result-node.ts`
- `src/app/services/task-result.ts`
- `src/app/__tests__/task-result-envelope.test.ts`
- `reports/weak-model/mission-trusted-timing-20261213.md`

未改禁止路径；未 push、未开 PR、未 merge、未写主检出；未碰运行实例，未调用 MCP。按合同，**专用实例实跑验证信封 timing 待父会话换版后补做**。
