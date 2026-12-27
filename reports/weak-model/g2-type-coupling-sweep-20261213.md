# G2 类型耦合扫（task_1797114243802_63）交付报告

## 0. 现场头

- `pwd`：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797114243802_63/worktree`
- `git rev-parse --abbrev-ref HEAD`：`stratix/task_1797114243802_63`
- 基线 HEAD：`d4e1e9c1`（工作未提交，工作区即交付物）

## 1. 设计取舍

**Q1：引用判定用什么？** 字符串级说明符匹配，不做完整模块解析图。取舍：把「拿不准是否引用」一律算引用（偏多选），宁可聚合命令多跑几个套件，也不漏掉一个陈旧夹具。false positive 的代价是多跑测试（上限 30 套件 + 现有 timeout）；false negative 的代价是带病过闸。两害相权取前者。

**Q2：扫描预算 10s 超了怎么办？** 放弃追加，审计里如实记 `typeCouplingSweep.status='skipped'` + `skipReason`（含预算毫秒数），**不算失败**。理由：耦合扫是 G2 的增强项，扫描本身失败不能否决一次合同全绿的交付；但也不能静默跳过（否则审计不可信）。跳过路径是显式、可审计的。

**Q3：追加集要不要复用各套件独立命令？** 不拆。全部命中套件合成**一条**聚合命令 `npx jest <suites...> --silent`（路径升序，最多 30 条，超出如实标 `truncated`），沿用合同命令现有的 timeout/maxBuffer。理由：jest 进程启动开销摊薄；审计里仍是一条 `TaskDeliveryVerificationRecord`，schema 不动。

**Q4：记录怎么区分两类来源？** `packages/task-engine/` 不在本任务可改清单内，所以在 `task-delivery-node.ts` 本地用交集类型 `TaskDeliveryVerificationRecordWithKind = TaskDeliveryVerificationRecord & { readonly kind?: 'contract' | 'type-coupling-sweep' }` 扩展。合同记录**不带** kind 字段（缺省即合同，向后兼容——旧消费者读旧 schema 完全一致）；追加记录显式 `kind: 'type-coupling-sweep'`。

**Q5：空选择会不会改变审计形状？** 不会。`planTypeCouplingSweep` 返回空表时直接短路，不追加命令、不写 `typeCouplingSweep` 字段，审计 JSON 键集合与增补前逐字节一致（证据见 §4 空选择用例）。

**Q6：别名表依据？** 与仓库现行两处口径一致：`tsconfig.json` paths `@/* → src/*`、`@stratix-core/* → src/stratix-core/*`；`tsconfig.test.json` paths + 根 `jest.config.js` moduleNameMapper `^@stratix-rts/task-engine$ → packages/task-engine/src/index.ts`（子路径映射为 null：task-engine 内部文件不在 src 树下，扫不到即不选，如实保守）。依据以注释形式写在 `task-delivery-coupling.ts` 对应分支旁。

## 2. 改动映射（file:line）

| 文件 | 位置 | 内容 |
|---|---|---|
| `src/app/services/task-delivery-coupling.ts`（新增） | :32 | `COUPLING_SWEEP_SCAN_BUDGET_MS = 10_000` |
| 同上 | :34 | `COUPLING_SWEEP_MAX_SUITES = 30` |
| 同上 | :56 | `isTypeCouplingSweepSkipped` 类型守卫 |
| 同上 | :63 | `resolveImportSpecifierToRepoPath`（`@/`、`@stratix-core/`、`@stratix-rts/task-engine` 精确/子路径、相对透传、裸说明符 null） |
| 同上 | :85 | `extractImportSpecifiers`（`from 'x'` / `import('x')` / `require('x')` / 副作用 `import 'x'` 四式样） |
| 同上 | :102 | `collectTestSuites`（走 `src/`，只认 `__tests__` 子树内 `*.test.ts`，跳 node_modules/dist，readdir ENOENT 容忍为空） |
| 同上 | :134 | `candidateMatchesChangedFile`（六形状：原名 / .ts / .tsx / 去 /index 后 .ts / .tsx /index.ts /index.tsx） |
| 同上 | :157 | `planTypeCouplingSweep` 主入口（空改动短路、deadline `>=` 判定、异常一律转 skipped） |
| `src/app/services/task-delivery-node.ts`（修改） | :14-18 | 引入 `planTypeCouplingSweep` / `isTypeCouplingSweepSkipped` |
| 同上 | :26-37 | 本地交集类型 `TaskDeliveryVerificationRecordWithKind`、`TaskDeliveryAuditWithTypeCouplingSweep`（含注释：引擎包不可改、缺 kind 即合同） |
| 同上 | :94-101 | 抽出 `runVerificationCommand` 助手（合同循环与追加命令共用同一 exec 语义） |
| 同上 | :184 | 合同循环改走助手 |
| 同上 | :224-261 | 耦合扫块：`failureCode === null` 才扫；skipped 如实记录；suites>0 合成聚合命令，记录标 kind，非零/超时 ⇒ `verification_failed` |
| 同上 | :277 | 审计展开 `...(typeCouplingSweep ? { typeCouplingSweep } : {})` |
| `src/app/__tests__/task-delivery-coupling.test.ts`（新增） | 全文 | 纯函数单测 11 例 |
| `src/app/__tests__/task-delivery-node.test.ts`（新增） | 全文 | 节点级复演 5 例（真实 git 夹具 + ts-jest 聚合命令） |

未触碰禁区：`task-service.ts`、`task-result*.ts`、`task-workspace-lifecycle*.ts`、`cli-transport/`、`src/core/`、`packages/task-engine/`、`docs/`、`src/hud/`、`src/world/`、`src/stratix-gateway/`、`persistence/`。

## 3. 验收命令实测

| # | 要求 | 实际执行 | 结果 |
|---|---|---|---|
| 1 | `npm run typecheck` | 原样执行 | **exit 0**（顺带产出 `packages/task-engine/dist`，gitignored，状态不脏） |
| 2 | task-delivery* 全套件 | `npx jest --testPathPattern "task-delivery" --silent`（本仓库 jest **29.7.0** 无 `--testPathPatterns`，单数形式为等价命令，如实记录） | **3 套件 / 29 用例全绿**，9.6s |
| 3 | `npx jest src/app/__tests__/task-delivery-node.test.ts --silent` | 原样执行（该确切路径已存在） | **5 用例全绿**，9.6s |
| 4 | `git diff --check` | 原样执行 | **exit 0**（无空白错误） |

`git status --porcelain`：仅 1 修改 + 3 新增，全部在允许清单内。

## 4. 复演证据（节点级，审计 JSON 落盘于 gitignored 的 `tmp/task-artifacts/<taskId>/gates/delivery.json`）

夹具：真实 git 仓库（`tmp/` 下 mkdtemp，symlink 主仓 node_modules），共享类型 `src/app/services/delivery-ping.ts` + 两个按旧形状构造的陈旧夹具套件（一相对路径、一 `@/` 别名）+ 独立 jest/tsconfig。

| 用例 | 场景 | 实测 |
|---|---|---|
| 复演主用例（2179ms） | 字段必填化提交，夹具未更新；合同命令 `node -e "process.exit(0)"` 绿 | 扫描 **2ms** 选中两套件（`status='appended'`, `truncated=false`）；聚合命令 `npx jest src/app/__tests__/stale-alpha.test.ts src/app/__tests__/stale-beta.test.ts --silent` **exit 1**（ts-jest 编译红）⇒ G2 `failed` / `verification_failed`；审计恰好 2 条记录：第 1 条**无 kind**（合同）、第 2 条 `kind='type-coupling-sweep'` |
| 合同失败（154ms） | 合同命令 `exit 3` | 恰好 1 条记录且无 kind，审计**无** `typeCouplingSweep` 键 —— 合同失败绝不追加 |
| 空选择（148ms） | 改动文件无任何套件引用 | `passed`，1 条记录，审计键集合与增补前一致（无 `typeCouplingSweep`） |
| 仅测试文件改动（166ms） | 改动全在 `__tests__` 内 | `passed`，1 条记录，无 `typeCouplingSweep` 键 —— 测试文件改动不触发追加 |
| 追加集全绿（2362ms） | 纯增量改动被三个套件引用且全部通过 | `passed`，2 条记录：合同（无 kind, exit 0）+ 耦合扫（`kind='type-coupling-sweep'`, exit 0）；三套件路径升序如实记录 |

单测层补充：`scanBudgetMs: 0` ⇒ `skipped` 且 `skipReason` 含预算毫秒数（`类型耦合扫超出扫描预算 0ms，放弃追加`），非失败路径。扫描预算分支在纯函数层覆盖（节点层无注入点，保持实现最小）。

## 5. 写范围自检

- 修改 1：`src/app/services/task-delivery-node.ts`（允许）
- 新增 3：`src/app/services/task-delivery-coupling.ts`、`src/app/__tests__/task-delivery-coupling.test.ts`、`src/app/__tests__/task-delivery-node.test.ts`（均在允许清单：服务新模块 + `src/app/__tests__/` 新文件）
- 本报告：`reports/weak-model/g2-type-coupling-sweep-20261213.md`（允许）
- 运行期临时产物：夹具仓库与审计 JSON 全部位于 gitignored `tmp/` 下（`.gitignore:83`），复演后夹具仓库已删、仅留审计证据；未提交任何 commit，未 push，未写主 checkout 或其他 worktree
- 禁区文件零触碰（`git status` 可证）
