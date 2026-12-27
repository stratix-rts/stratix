# 收尾证据完整性对耦合扫追加记录免疫：回归钉子报告

- 任务：task_1797119306872_1 / mission_1797119051890_3
- 执行角色：衡镜（kimi-code / k3.1-pro）
- 日期：2026-12-13
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797119306872_1/worktree`
- 分支：`stratix/task_1797119306872_1`

开工确认原始输出：

```text
$ pwd && git rev-parse --abbrev-ref HEAD
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797119306872_1/worktree
stratix/task_1797119306872_1
```

## 事故与钉子的对应关系

事故 task_1797118332506_1 中，G2 已通过且三条合同命令全绿，但类型耦合扫追加第四条 `kind='type-coupling-sweep'` 记录；裸长度比较把 `4 !== 3` 误判为 `delivery_evidence_incomplete`。master 热修已在 `src/app/services/task-service.ts:4265-4273` 先滤除 sweep 记录再比较数量。本单只补回归测试，没有重复实现热修。

1. **免疫钉**：`src/app/__tests__/task-service.test.ts:5934`
   - 审计含三条无 `kind`、全绿的合同命令记录，以及一条 `kind='type-coupling-sweep'`、`exitCode=0` 的追加记录。
   - `settle` 返回完整 settlement，`artifactDirectory`、`auditPath`、`baseCommit`、`headCommit` 均齐全。
   - 断言任务为 `completed`、`output` 不含「交付证据不完整」，且成功收尾一次。
   - 直接钉住 `src/app/services/task-service.ts:4265-4273` 的过滤后等长判定；若退回裸长度比较，此用例会复现事故并失败。

2. **不放宽钉：失败仍走既有失败救援**：`src/app/__tests__/task-service.test.ts:5942`
   - 同一形状下把 sweep 记录改为 `exitCode=1`，同时令 `review.status='failed'`、`failureCode='verification_failed'`。
   - 断言任务为 `failed`、输出保留「交付验证失败」及 `exit=1`，并以 `outcome='failed'` 保存现场。
   - 钉住 `src/app/services/task-service.ts:4250-4252` 到 `failTaskWithRescue`（`src/app/services/task-service.ts:4179-4214`）的既有路径，不把失败追加记录滤成成功。
   - G2 层原有钉子位于 `src/app/__tests__/task-delivery-node.test.ts:112`；追加记录形状及失败置红逻辑位于 `src/app/services/task-delivery-node.ts:252-259`。

3. **不放宽钉：漏跑不能被追加记录补足**：`src/app/__tests__/task-service.test.ts:5951`
   - 三条合同命令只返回两条非 sweep 全绿记录，再追加一条全绿 sweep 记录，总记录数仍为三条。
   - 断言任务为 `failed` 且输出含「交付证据不完整」。
   - 此形状在旧裸长度比较下会错误放行，在当前过滤逻辑下为 `2 !== 3`，证明过滤只免疫追加记录，不豁免合同命令漏跑。

审计夹具位于 `src/app/__tests__/task-service.test.ts:5850-5906`，按 `delivery.json` version 1 形状构造：`status`、`writeScope`、`verification`、`verificationCommands`、`auditPath`、`baseCommit`、`headCommit`、`changes` 均保留；合同记录无 `kind`，只有追加记录带 `kind`。

## 验证原始输出

以下均在工作区内执行。Jest 输出仅摘取与本单直接相关的用例段及完整汇总，未改写所列行。

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797119306872_1/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```

退出码 0。

### 2. `npx jest src/app/__tests__/task-service.test.ts --silent`

```text
PASS src/app/__tests__/task-service.test.ts
  托管工作区收尾：交付证据完整性对耦合扫追加记录的判定
    ✓ 三条合同命令全绿 + 一条全绿耦合扫追加记录 ⇒ completed，不误判交付证据不完整 (1 ms)
    ✓ 耦合扫追加记录失败且 review 已 failed ⇒ 沿原失败救援路径收尾
    ✓ 三条合同命令只回两条非 sweep 记录 ⇒ 追加记录不能补足漏跑，仍判交付证据不完整 (1 ms)

Test Suites: 1 passed, 1 total
Tests:       219 passed, 219 total
Snapshots:   0 total
Time:        4.414 s
```

退出码 0。

### 3. `npx jest src/app/__tests__/task-delivery-node.test.ts --silent`

```text
PASS src/app/__tests__/task-delivery-node.test.ts (6.783 s)
  G2 类型耦合扫（task-delivery-node 接线）
    ✓ 共享类型必填化 + 两个陈旧夹具套件：耦合扫选中两个套件，聚合命令红 ⇒ G2 红，kind 可区分 (1982 ms)
    ✓ 合同命令失败 ⇒ 不追加：审计无 typeCouplingSweep 字段，记录不带 kind (139 ms)
    ✓ 空选择（改动文件不被任何套件引用）⇒ 审计形状与增补前一致，G2 照常 passed (137 ms)
    ✓ 改动仅落在测试文件 ⇒ 不追加：无扫描入口，审计形状与增补前一致 (130 ms)
    ✓ 追加集全绿 ⇒ G2 passed，追加记录带 kind: type-coupling-sweep 且 exitCode 0 (2045 ms)

Test Suites: 1 passed, 1 total
Tests:       5 passed, 5 total
Snapshots:   0 total
Time:        6.933 s
```

退出码 0。

### 4. `git diff --check`

```text
（无输出）
```

退出码 0。

## 写范围自查

门禁执行后、报告写入前，`git status --short` 只有：

```text
 M src/app/__tests__/task-service.test.ts
```

本单最终改动仅为：

- `src/app/__tests__/task-service.test.ts`：新增三条回归钉子及其 lifecycle/审计夹具。
- `reports/weak-model/mission-gate-unlock-regression-20261213.md`：本报告。

未修改 `src/app/services/**`、`src/stratix-gateway/**`、`scripts/**`、`src/core/**`、`packages/**`、`docs/**`、`.long-run-agent/**`；未 push、未开 PR、未 merge，未触碰运行实例或调用 MCP。
