# gateway 异步收尾噪音治理 R2 报告（task_1797675907482_10 / mission_1797675893552_19）

- 日期：2026-12-19
- 执行角色：试锋（DSH worker）
- 分支：`stratix/task-async-log-noise-r2`（工作区 = 任务 worktree，快照交付，无 commit/push/merge）
- 范围内改动：`src/stratix-gateway` 5 文件（R1 补丁等价落位 + 第四道检查补验 + 回填账目修正）；`reports` 2 文件（本报告 + weak-model 台账）
- 范围外改动：无（`git status` 全程仅 5+2 文件；`package.json` / `vendor` / 其余 `src/**` 未触）

## 1. 根因链（代码勘察，R1 全量捕获日志对齐）

```
bootStratixService 的清扫定时器/启动清扫
  → sweepRetainedWorkspaces（retained-workspace-reclaim.ts:447 缺省 logger = no-op）
  → sweepTerminalBranches（branch-sweep.ts:799 缺省 logger = no-op）
  → 但 reclaimer 调用点（retained-workspace-reclaim.ts:873）**不传 logger**
       ⇒ 默认 logger = console.log（retained-workspace-reclaim.ts:848）
  ← boot.ts:719 缺省 logger = console.log（注释「日志口（缺省 = console.log）」+ 实现）
  → 受害四套件 bootStratixService({ … }) 不传 logger
     （boot.test.ts / dispatch-pump-wiring.test.ts:447、465 /
      default-sandbox-boot.test.ts:83、99、280、561、669 等多个 boot 点）
  → 用例跑完后清扫轮还在飞 ⇒ 「Cannot log after tests are done」⇒ jest 退出码 1（非质量失败）
```

原始噪音源行（R1 捕获日志对齐）：`branch-sweep.ts` 汇总行（R2 现为 1408 行）← `retained-workspace-reclaim.ts` `[workspace-reclaim] 分支清扫：…` 汇总行（R2 现为 756 行）。

## 2. 四道检查对照表（R1 布局 + R2 续作验证）

| # | 关停观测点（branch-sweep.ts） | 拦截内容 | 验证形态 | R2 状态 |
|---|---|---|---|---|
| 1 | 837（gate0 工作循环入口） | 新条目考察 / 新 git 子进程 | 「进函数前已中止」→ 837 命中 ⇒ 全静默 + 就地收报告 | ✅ R1 测试钉死 |
| 2 | 937（三桶判据 pooled 入口） | 三桶判据 git 子进程 | 同上早停形态；汇总口径照计（scanned=evaluated.length 如实） | ✅ R1 测试钉死 |
| 3 | 1132（判据后、熔断计数/处置前） | 熔断计数、处置、回填、审计、汇总 | 同上早停形态；收尾口径 `trippedCircuitBreaker:false`、处置计数归零、`registryUpdated:false`（fail-closed） | ✅ R1 测试钉死 |
| 4 | 1384（登记册回填后、汇总 logger 前） | 仅汇总 logger | 「处置期才置中止」确定性形态（R2 新增钉）：删支照做、回填照落、**汇总行被第四道掐掉** | ✅ R2 补验 |
| 4' | retained-workspace-reclaim.ts:741（reclaim 汇总前） | 仅 reclaim 汇总行 | 「中止落在分支清扫段内」确定性形态（R2 新增钉）：已跑段落行如实、汇总零外漏 | ✅ R2 补验 |

R2 两条新增用例都是**确定性**触发（不靠竞态）：

- branch-sweep 侧：构造「tip 已并入 origin/master、但 origin/master 领先 HEAD」的 gate1 候选 ⇒ 处置期 `git branch -d` 拒删（未并 HEAD）并回调 logger ⇒ 在回调里 `controller.abort()`，中止点确定性落在判据后、回填前。
- reclaim 侧：让 branch-sweep 段先打「任务事实读取失败」行 ⇒ logger 回调里置中止，中止点确定性落在回填之后、汇总前。

## 3. R2 代码改动（不止补测试，还修了一处 R1 遗留账目缺陷）

`retained-workspace-reclaim.ts` 关停收尾（第四道）返回里 `registryUpdated` 从硬编码 `false` 改为透出回填段的真实值：

- R1 布局缺陷：reclaim 的登记册回填段在分支清扫段**之前**执行；若中止落在分支清扫段，回填可能已落盘，R1 的关停收尾却谎报 `registryUpdated:false`。
- R2 修正：透出回填段真实值（写失败/未写时保持 false）。这是报告口径修正，不改变任何执行行为；正常期语义零变化。同文件第四道注释「其余落盘已随信号停住」一并订正为与事实一致。
- 验证：R2 新增 reclaim 用例断言 `registryUpdated` 如实透出（本次 fixtures 下为 false）；正常期对照用例（signal 挂着从不 abort）断言 `registryUpdated:true`、汇总行照打、登记态照迁。

## 3b. cherry-pick 落位方式（如实记录）

`git cherry-pick ce7fba87` 在本通道不可执行：worktree 的 git index 挂在只读文件系统上的主仓 `.git`（写不了 `index.lock`，exit 128），且本任务纪律「仅快照交付、禁 commit」。按 SPEC「冲突按内容取舍并记录」，改为**等价落位**：`git show ce7fba87 --format= --patch | git apply -`，对 `HEAD`（8f314f47 之上）零冲突，5 文件 +272/−3 逐字落位（`git status` 5 文件 M 状态自证）。R1 commit 元数据未带入（快照交付），后续由 Stratix 收尾生成 WIP 快照。

## 4. 正常期语义不变（对照自证）

关停治理只加了两类东西：`signal` 入参 + `aborted()` 观测点；`signal` 未挂或未中止时 `aborted()` 恒 false ⇒ 什么时候扫、扫什么、日志文案逐字不变。`git diff origin/master -- src/stratix-gateway | head -100` 输出见 §5.4。

## 5. 验收证据

### 5.1 全量两轮（cpu-lock 串行，`node scripts/jest-full-logged.mjs`）

**第一轮**（18:39:07 起，491.5 s）：

```
Test Suites: 1 failed, 1 skipped, 971 passed, 972 of 973 total
Tests:       6 failed, 20 skipped, 14716 passed, 14742 total
```

- 唯一红：`tests/asset-pipeline/vite-watch-ignores.test.ts`（task_213 域，6/6 用例）。**环境红定性**：单跑复现，报错 `EROFS: read-only file system, rmdir '…/worktree/node_modules/.vite/deps'` —— vite 探针要清 `node_modules/.vite`，而 node_modules 在 bwrap 沙箱里是只读侧；与本任务改动域（`src/stratix-gateway`）零交集，非回归。
- 受害四套件在本轮全绿（`boot.test.ts` / `task-deliverable-scope-preflight.test.ts` / `dispatch-pump-wiring.test.ts` / `default-sandbox-boot.test.ts`，对应 §5.2 的 63 用例全过）；本轮 jest 全量摘要里 `Cannot log after tests are done` 出现次数为 **0**（第一轮的日志文件因沙箱 /tmp 不跨调用留存无法事后 grep，以「四套件全绿 + 无 Cannot-log 相关 FAIL 行」为第一轮口径；第二轮起把 grep 嵌进同一条命令，直接见 §5.1 第二轮）。
- 附带观察：`A worker process has failed to exit gracefully` 警告 1 条，无 FAIL 归因，不影响绿红判定。

**第二轮**（18:48:14 起，485.7 s）：

```
Test Suites: 1 failed, 1 skipped, 971 passed, 972 of 973 total
Tests:       6 failed, 20 skipped, 14716 passed, 14742 total
```

- 与第一轮**逐项一致**：唯一红仍是同一个环境红（vite 探针 EROFS，见第一轮定性），零新增红 ⇒ 两轮结果稳定可复现。
- **`Cannot log after tests are done` 计数 = 0**：本轮把 grep 嵌进与全量同一条命令（`grep -c "Cannot log after tests are done" /tmp/20261219-184814_jest-full.log` → `0`），这是本任务靶点的直接验收证据。

### 5.2 受害四套件定向（R2 代码落位后）

```
npx jest src/stratix-gateway/service/__tests__/boot.test.ts \
         src/stratix-gateway/mcp/__tests__/task-deliverable-scope-preflight.test.ts \
         src/stratix-gateway/service/__tests__/dispatch-pump-wiring.test.ts \
         src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts \
         --maxWorkers=1 --silent
Test Suites: 4 passed, 4 total
Tests:       63 passed, 63 total
Time:        13.037 s
```

六套件终跑（受害四套件 + 本单改动的 branch-sweep / retained-workspace-reclaim）：

```
Test Suites: 6 passed, 6 total
Tests:       109 passed, 109 total
Time:        19.199 s
```

### 5.3 typecheck

```
npm run -s typecheck → exit 0
```

### 5.4 语义对照自证（`git diff origin/master -- src/stratix-gateway | head -100`）

前 100 行全部落在测试文件新增 describe（boot.test.ts 关停用例 + branch-sweep.test.ts 关停静默 describe）：**什么时候扫、扫什么、文案**在正常期（signal 未中止）逐字不变；产线差异只在两文件的 `signal` 入参 + `aborted()` 观测点插入（见 diff 后段 `branch-sweep.ts` / `retained-workspace-reclaim.ts` / `boot.ts`），未改任何判据、阈值、日志文案。

口径注：对 origin/master 的全量 diff 统计里出现的大额删除（reports 下 ~8000 行）是**分支基点落后 origin/master 的反向差异**（origin/master 新增的文件不在本分支基点里，diff 方向性呈现为删除），非本单所动；`git status` 全程只有 5 改 + 2 新共 7 个文件（§开头清单）。本单工作区改动面以 `git diff HEAD --stat -- src/stratix-gateway` 为准：5 文件 +405/−3。

### 5.5 回填占位清点

报告落笔时的占位位均已回填：第一轮摘要 ✅、第二轮摘要 + Cannot-log 计数 ✅、六套件终值 ✅、语义对照 ✅。/tmp 全量日志（`/tmp/20261219-183907_jest-full.log`、`/tmp/20261219-184814_jest-full.log`）因 bwrap 沙箱 /tmp 不跨调用留存而无法归档进仓库，数字均已在当轮命令内自证。

## 6. 遗留与交接

- vite-watch-ignores 套件在只读沙箱通道恒红（EROFS），有真实文件系统写权限的通道里才能验绿；不在本任务修复范围。
- R1 commit `ce7fba87` 的元数据（author/message）未带入快照，按交付纪律由 Stratix 收尾统一生成 WIP 快照。
