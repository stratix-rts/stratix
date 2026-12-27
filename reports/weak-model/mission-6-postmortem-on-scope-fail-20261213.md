# mission_1796622231360_6：写范围审计失败后的全量验收与验尸证据

## 开工定位

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797117297542_86/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1796622231360_6
```

## 事故回放

2026-12-07，`task_1796620437936_4`（实例 `aea2050b`）的 worker 自行提交 16 个文件，提交头为 `8bc93fe1`，工作区干净，因此没有现场保存提交。G2 写范围审计发现 1 个越界文件后，任务以 `failed / write_scope_violation` 结束；父会话在结果信封的顶层 `verification` 只看到 `git diff --check`，无法从该视图判断其余合同命令是否执行、交付质量如何。

本检出开工时已具备两条关键既有行为，本单不把它们伪报为新增实现：

- `src/app/services/task-delivery-node.ts:183-193` 已顺序执行全部合同命令，不因后续写范围审计失败而短路；`src/app/services/task-delivery-node.ts:215-222` 仍让写范围失败优先决定终态。
- task_279 已让 G2 与验尸门禁共用执行器；现场保存后的 HEAD 就是 WIP 提交，验尸结果进入结果信封 `postMortem`。

本次实际缺口是：越界审计里的逐条验证记录虽有退出码，却没有自己的日志路径。本单只在写范围审计失败时补 `logPath`，同时新增三条真实 worktree + SQLite 结果信封回归用例，钉住全量执行、WIP 回退及合规树形状不变。

## 改动映射

- `src/app/services/task-delivery-node.ts:26-29`：本地验证记录扩展可选 `logPath`，不改 `packages/**` 的公共类型。
- `src/app/services/task-delivery-node.ts:272-274`：仅 `writeScope.status === 'failed'` 时为每条记录补 `logPath: input.auditPath`；该文件同时保存完整 stdout/stderr，因此每条结果都能定位持久日志。
- `src/app/services/task-delivery-node.ts:183-193`、`src/app/services/task-delivery-node.ts:215-222`：既有全量命令循环与失败优先级保持不变，越界仍判死。
- `src/app/__tests__/task-delivery-scope-failure.test.ts:108-148`：worker 自行提交且越界，真实结果信封 `g2.verification` 覆盖三条命令。
- `src/app/__tests__/task-delivery-scope-failure.test.ts:150-184`：没有 G2 提交头时，settle 先落现场保存提交，`postMortem` 对该 WIP 全量验收。
- `src/app/__tests__/task-delivery-scope-failure.test.ts:186-217`：干净且合规的树逐键检查审计与 `g2` 形状，不含 `logPath`、`kind`、`typeCouplingSweep`。
- `src/app/services/task-delivery.ts`：无需改动；既有审计与结果信封投影已能原样携带记录扩展字段。

## 三用例证据

1. **worker 自行提交且越界**：allowed 与 outside 两个文件进入同一 worker 提交；G2 返回 `failed / write_scope_violation`，`changes=['allowed.txt','outside.txt']`，`headCommit=workerHead`，`wipCommit=null`。三条命令退出码为 `[0,7,0]`，证明中间失败后第三条仍执行；每条均带 `logPath=review.auditPath`，落盘 JSON 与信封 `g2.verification` 深相等。
2. **提交头为空走现场保存提交**：不跑 G2、不自行提交，settle 生成 `chore(stratix): WIP task_scope_wip`；`postMortem.audit.headCommit=settlement.headCommit`，信封 `g2=null`，`workspace.wipCommit=postMortem.headCommit=settlement.headCommit`，三条退出码仍为 `[0,7,0]`，每条带验尸审计日志路径。
3. **干净且合规**：任务 `completed / passed`，两条合同命令全绿；审计键、验证记录键及结果信封 `g2` 键均与既有形状一致，没有失败专用 `logPath`，没有耦合扫字段，`postMortem=null`。

## 与 task_279 / 类型耦合扫的交互

- task_279：验尸仍走同一 `createNodeTaskDeliveryReviewer`，只替换 `auditPath`；不冒充 G2，不改任务终态。本单第二用例直接验证 `g2=null`、`postMortem` 指向 WIP。
- 类型耦合扫的入口仍是 `failureCode === null`（`src/app/services/task-delivery-node.ts:224-261`）。写范围越界时不会扫描或追加聚合命令；预算护栏、`skipped` 语义与追加记录 `kind` 均未改。
- 既有断言零改动；既有 `task-delivery-node` 耦合扫 5 条、`task-delivery-coupling` 12 条、`task-delivery` 15 条全部通过。

## 验证原始输出

### 1. `npm run typecheck`

```text
> stratix@0.1.0 typecheck
> npm run build:task-engine && tsc --noEmit


> stratix@0.1.0 build:task-engine
> npm --prefix packages/task-engine run build


> @stratix-rts/task-engine@0.1.0 build
> tsc -p tsconfig.json && tsc -p tsconfig.esm.json && node -e "require('node:fs').writeFileSync('dist/esm/package.json', '{\"type\":\"module\"}\n')" && node scripts/write-dist-manifest.mjs

[task-engine dist] 清单已写入 /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797117297542_86/worktree/packages/task-engine/dist/build-manifest.json fingerprint=3850c0c0016c21c638f86a95d9764240cfb96a6357ef371b1fcafcf5ad494d5b files=9
```

退出码：0。

### 2. `npx jest --testPathPattern "task-delivery" --silent`

```text
PASS src/app/__tests__/task-delivery-coupling.test.ts
  resolveImportSpecifierToRepoPath（说明符 → 仓内路径映射，依据 tsconfig paths + jest moduleNameMapper）
    ✓ 展开 `@/*` → `src/*`（tsconfig.json paths 与 jest moduleNameMapper 同口径） (2 ms)
    ✓ 展开 `@stratix-core/*` → `src/stratix-core/*`；`@stratix-rts/task-engine` → packages/task-engine/src/index.ts（tsconfig.test.json paths） (1 ms)
    ✓ 相对说明符原样返回（由调用点拼上套件所在目录再归一化）；裸包名返回 null
  extractImportSpecifiers（静态/动态 import、require、export-from）
    ✓ 抽出五种式样的说明符 (1 ms)
  planTypeCouplingSweep
    ✓ 命中共享模块的套件被选中：相对路径与 `@/` 别名两式样；未引用改动文件的套件不选 (9 ms)
    ✓ 省略扩展名与省略 `/index` 的说明符都能命中（ts 磁盘解析约定） (5 ms)
    ✓ 空选择：没有套件引用改动文件时返回空表且非 skipped (3 ms)
    ✓ 夹具仓库没有 src/ 目录＝无候选套件，不是扫描失败 (1 ms)
    ✓ 命中超过 30 个套件时按路径排序截断并如实标注 truncated (19 ms)
    ✓ 扫描预算耗尽时放弃追加并返回 skipped（不判失败） (4 ms)
    ✓ 改动清单为空时直接空选择（不读目录）

PASS src/app/__tests__/task-delivery.test.ts
  G2 写范围纯规则
    ✓ 精确文件与目录前缀都通过，相似前缀不串目录，untracked 同样按路径集合审计 (1 ms)
    ✓ forbidden 永远优先，即使同一路径也在 allowed
    ✓ 拒绝非法合同路径  (5 ms)
    ✓ 拒绝非法合同路径 .
    ✓ 拒绝非法合同路径 .. (1 ms)
    ✓ 拒绝非法合同路径 ../escape
    ✓ 拒绝非法合同路径 src/../escape
    ✓ 拒绝非法合同路径 /absolute
    ✓ 拒绝非法合同路径 C:/absolute (1 ms)
    ✓ 拒绝非法合同路径 src\escape
    ✓ 拒绝非法合同路径 .git
    ✓ 拒绝非法合同路径 src/.git/config
    ✓ 允许目录尾斜杠但拒绝空 allowed 和空验证命令 (1 ms)

PASS src/app/__tests__/task-delivery-scope-failure.test.ts
  ✓ worker 自行提交且越界：任务仍 failed，全部合同命令逐条进入结果信封并带退出码与日志路径 (551 ms)
  ✓ G2 提交头为空时走现场保存提交：postMortem 对 WIP 全量执行并落结果信封 (551 ms)
  ✓ 干净且合规的树行为与信封形状不变：不补失败专用字段，不触发类型耦合扫 (651 ms)

PASS src/app/__tests__/task-delivery-node.test.ts (7.548 s)
  G2 类型耦合扫（task-delivery-node 接线）
    ✓ 共享类型必填化 + 两个陈旧夹具套件：耦合扫选中两个套件，聚合命令红 ⇒ G2 红，kind 可区分 (2347 ms)
    ✓ 合同命令失败 ⇒ 不追加：审计无 typeCouplingSweep 字段，记录不带 kind (215 ms)
    ✓ 空选择（改动文件不被任何套件引用）⇒ 审计形状与增补前一致，G2 照常 passed (197 ms)
    ✓ 改动仅落在测试文件 ⇒ 不追加：无扫描入口，审计形状与增补前一致 (171 ms)
    ✓ 追加集全绿 ⇒ G2 passed，追加记录带 kind: type-coupling-sweep 且 exitCode 0 (2069 ms)

Test Suites: 4 passed, 4 total
Tests:       32 passed, 32 total
Snapshots:   0 total
Time:        8.005 s
```

退出码：0。

新增文件单跑原始摘要：

```text
PASS src/app/__tests__/task-delivery-scope-failure.test.ts
  ✓ worker 自行提交且越界：任务仍 failed，全部合同命令逐条进入结果信封并带退出码与日志路径 (425 ms)
  ✓ G2 提交头为空时走现场保存提交：postMortem 对 WIP 全量执行并落结果信封 (377 ms)
  ✓ 干净且合规的树行为与信封形状不变：不补失败专用字段，不触发类型耦合扫 (373 ms)

Test Suites: 1 passed, 1 total
Tests:       3 passed, 3 total
Snapshots:   0 total
Time:        4.411 s
Ran all test suites matching /src\/app\/__tests__\/task-delivery-scope-failure.test.ts/i.
```

### 3. `git diff --check`

```text
（无标准输出）
```

退出码：0。

## 写范围自查

实际交付改动仅：

- `src/app/services/task-delivery-node.ts`
- `src/app/__tests__/task-delivery-scope-failure.test.ts`
- `reports/weak-model/mission-6-postmortem-on-scope-fail-20261213.md`

未改 `task-service.ts`、`task-result*.ts`、`src/core/**`、`packages/**`、`src/hud/**`、`src/stratix-gateway/**`、`docs/**` 或 `.long-run-agent/**`；未写主检出或其它 worktree，未 push、未开 PR、未 merge，未碰运行实例或 MCP。类型检查生成物没有形成 git diff。
