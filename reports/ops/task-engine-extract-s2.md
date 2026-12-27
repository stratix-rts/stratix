# task-engine 抽离 S2：任务状态机 / 队列 / pipeline 模块迁移（P2）

任务：task_1797683196328_22（task-engine 抽离 S2） · 分支 `stratix/task-engine-s2` · 日期 2026-12-19

> **R2 返修补记见 §11**（任务 task_1797688368822_36 · 分支 `stratix/task-engine-s2-r2`）：
> R1 实改完整、语义正确，但被 write_scope_violation 误杀 ⇒ R2 从 `origin/master` 起新分支
> **cherry-pick `8fa50561`** 后复验，四个原判越界文件（contracts/types / delivery-contract /
> gate-table / entity-scope）本次在合同内。

## 0. 开工证据（实际工作目录与分支）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797683196328_22/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task-engine-s2
```

开工时 HEAD = `9f3e3e89f26624ebc375c97e2b378c8aad257cc2`
（= `Merge stratix/spike-ts-split-r2: spike @ts-expect-error 两面分裂治理 A 案`）。
全部改动只落在这个 worktree 里；**未 push、未开 PR、未 merge**，主检出未碰。

---

## 1. 做了什么（一句话）

把 `src/core/task/` 下**六件**任务域纯逻辑（pipeline 形状与判据、拉取式认领裁决、run 工具面
推导、唤醒票台、实例归属口径、幂等/码点守门）**原样搬进** `@stratix-rts/task-engine`，
core 侧只留薄再导出（对外导出面逐名不变），消费方 import 路径一行未改，运行时行为逐字不变；
`src/core/task/driver.ts` **不迁**（原因见 §3.1，实测证据齐）。

---

## 2. 迁移对照表（原文件 → 包内位置 → core 侧形态）

### 2.1 派单点名的七件模块

| 原模块（`src/core/task/`） | 迁移结果 | 包内位置 | core 侧形态 | 随迁测试 |
|---|---|---|---|---|
| `machine.ts` | **S1 已迁，本单零改动** | `packages/task-engine/src/task-machine.ts` | 薄再导出（本来就有） | `packages/task-engine/tests/task-machine.test.ts`（S1） |
| `pipeline.ts` | 已迁 | `packages/task-engine/src/pipeline.ts`（166 行） | 薄再导出 + 两个同名转发函数（保住契约类型签名） | `packages/task-engine/tests/pipeline.test.ts`（原 `src/core/__tests__/task-pipeline.test.ts`） |
| `claim.ts` | 已迁 | `packages/task-engine/src/pull-claim.ts`（247 行） | 薄再导出（9 个值/类型） | `packages/task-engine/tests/pull-claim.test.ts`（原 `src/core/task/__tests__/claim.test.ts`） |
| `run-policy.ts` | 已迁 | `packages/task-engine/src/run-policy.ts`（279 行） | 薄再导出（7 个值 + 5 个类型） | `packages/task-engine/tests/run-policy.test.ts`（原 `src/core/task/__tests__/run-policy.test.ts`） |
| `wake-ticket.ts` | 已迁 | `packages/task-engine/src/wake-ticket.ts`（247 行） | 薄再导出（6 个值 + 5 个类型） | `packages/task-engine/tests/wake-ticket.test.ts`（原 `src/core/task/__tests__/wake-ticket.test.ts`） |
| `driver.ts` | **未迁**（§3.1） | — | 保持 HEAD 原样，一行未改 | `src/core/task/__tests__/driver.test.ts`（留主仓） |
| `manager.ts` | **部分迁**（§3.2） | `packages/task-engine/src/task-guard.ts`（38 行：`codePointLength` / `findTaskByIdempotencyKey`） | 装配面（store / 总线 / Notice / id 生成）整类留主仓 | `src/core/task/__tests__/manager-claim.test.ts`（留主仓） |

### 2.2 同域顺带下沉的三块纯逻辑（非七件清单，但同属任务域纯逻辑）

| 原位置 | 包内位置 | 说明 |
|---|---|---|
| `src/core/project/entity-scope.ts`（实例归属口径） | `packages/task-engine/src/entity-scope.ts`（98 行） | `scopeOf` / `inInstanceScope` / `filterInstanceScope` / `mergeScopedTrim` / `InstanceScopedEntity`；29 个消费方 import 路径不变 |
| `src/core/dispatch/delivery-contract.ts` 的 `DEFAULT_WIRING_SCOPE_PATHS` | `packages/task-engine/src/wiring-scope.ts`（22 行） | 只搬常量表；派生函数留在 core（依赖 contracts 类型） |
| `src/core/pipeline/gate-table.ts` 的 `matchesPathPrefix` | `packages/task-engine/src/delivery-gates.ts`（原为文件内私有函数，改为 `export`） | 纯路径前缀判据；core 侧改为再导出 |

### 2.3 契约常量下沉（方向合法：contracts → task-engine）

`packages/contracts/src/core/types.ts` 里 6 个**值**改为从包内再导出（类型 `PipelineSpec` /
`PipelineStepSpec` / `CharacterView` / `UnitView` / `AgentKind` 仍留 contracts）：

| 常量 | 新出处 |
|---|---|
| `MAX_TASK_PROMPT_LEN` | `packages/task-engine/src/types.ts` |
| `PREV_OUTPUT_MAX` / `MAX_PIPELINE_STEPS` / `MAX_PIPELINE_NAME_LEN` / `MAX_PIPELINE_TEMPLATE_LEN` / `MAX_PIPELINE_ISSUE_LEN` | `packages/task-engine/src/types.ts` |

why 合法：`@stratix/contracts` 的 package.json 本就依赖 `@stratix-rts/task-engine`（方向 contracts → task-engine）；
反向（task-engine → contracts）会成环，故包内用**结构形状**（`PipelineSpecLike` / `PipelineCharacterLike`）
承接，core 侧再用两个同名转发函数把**精确的契约类型签名**保住（见 §4.1）。

---

## 3. 未迁项与原因（不硬迁）

### 3.1 `src/core/task/driver.ts` —— 未迁（三条实测证据）

**理由**：该文件被 **Node ESM** 的自检脚本静态 import；一旦把它改成「静态再导出 @stratix-rts/task-engine」，
Node 的 ESM 解析会走包的 `"import"` 条件 ⇒ 指向 **`dist/esm/index.js`（构建产物，`dist/` 不入库）**，
而该 ESM 产物有两个既有问题：

1. **产物在 Node ESM 下本就不可加载**：`tsconfig.esm.json` 用 `module: ES2020` 输出，产物里是
   **无扩展名的相对 import**（`export * from './types'`），Node 的 ESM 解析器要求显式扩展名 ⇒
   `ERR_MODULE_NOT_FOUND: .../packages/task-engine/dist/esm/types`。
   （这是 master 既有存量：主检出同款 `dist/esm/index.js` 同样加载失败，**不是本单引入**。）
2. **干净检出里 `dist/` 根本不存在**（`.gitignore` 第 9 行 `dist/`）：只跑 `npx jest` 而没先
   `npm run typecheck`（后者会先 `build:task-engine`）时，sac-doctor 自检套件会整体挂掉
   ⇒ **把 jest 门禁变成依赖构建产物的门禁**。

三步实测（全部实跑，输出见下）：

```
# 步骤 1：迁移版 driver.ts + dist 在位（dist/esm 存在但不可加载）
FAIL src/app/__tests__/minimax… 之外的 sac-doctor 套件
  code: 'ERR_MODULE_NOT_FOUND',
  url: 'file:///…/worktree/packages/task-engine/dist/esm/types'

# 步骤 2：迁移版 driver.ts + 整个 dist 移走
Error [ERR_MODULE_NOT_FOUND]: Cannot find module
  '…/worktree/src/node_modules/@stratix-rts/task-engine/dist/esm/index.js'
  imported from …/worktree/src/core/task/driver.ts
  Test Suites: 1 failed, 1 total

# 步骤 3：HEAD 原版 driver.ts + 整个 dist 移走（基线对照）
Test Suites: 1 passed, 1 total
Tests:       31 passed, 31 total
```

⇒ 结论：`driver.ts` 的 5 个导出（`DEFAULT_TASK_DRIVER` / `DEFAULT_EXTERNAL_TASK_DRIVER` /
`MAX_TASK_DRIVER_LENGTH` / `hasTaskDriverControlCharacter` / `normalizeTaskDriver` / 类型 `ProjectDriverState`）
**留在 core 原样**。**后续动作（不在本单写范围）**：先修 `@stratix-rts/task-engine` 的 ESM 产物
（构建后把相对说明符补成带扩展名），再迁 `driver.ts`；否则任何被 `.mjs` 脚本静态 import 的
core 文件都不能静态依赖本包。

**ESM 可达面盘点（本单实测，非推测）**：写了脚本从 `scripts/**` 与 `tests/**` 的全部 `.mjs`
入口出发，求相对 import 的**传递闭包**，再与本单改动文件求交：

```
--- changed files inside ESM-reachable closure ---
  IN-CLOSURE: src/core/task/driver.ts
--- files in closure that import @stratix/* (bare) ---
  （空）
```

⇒ 闭包里**只有** `driver.ts` 一个文件，且改回 HEAD 后闭包内**再无任何裸包 import** ⇒
本单其余改动（core 侧薄再导出）对 Node ESM 链路零影响。

### 3.2 `src/core/task/manager.ts` 的类主体 —— 未迁（组合根，不是纯逻辑）

`TaskManager` 绑 `core/store`、`core/bus`、Notice 投影与 id 生成 ⇒ 是**写入面 / 组合根**，
按派单「直接依赖运行期 IO 的部分留在主仓」的口径整类留在 core。
只有其中**不碰 store / 总线**的两件纯判定件下沉到包内：

| 原位置 | 包内位置 | 逻辑 |
|---|---|---|
| `manager.ts` 内的 `codePointLength()` | `task-guard.ts` | 码点长度口径（逐字） |
| `manager.ts` 内联在幂等守门里的「按 idempotencyKey 找已有任务」 | `task-guard.ts` → `findTaskByIdempotencyKey()` | 判据逐字，抽成纯函数 |

`syncUnitWorkingStatus()` 也留在 core：它的目标类型 `UnitView` 声明在上层契约包
`@stratix/contracts` ⇒ 包内反向依赖即成环。

### 3.3 其余留主仓的部分（口径说明，不是遗漏）

- `src/core/task/index.ts`：**零改动**（组合根 / 转出面）。
- `src/core/task/claim.ts` / `run-policy.ts` / `wake-ticket.ts` / `pipeline.ts`：core 侧只留**薄再导出**
  （外加 §4.1 的两个同名转发函数），不含任何业务逻辑。
- `src/core/dispatch/delivery-contract.ts` / `src/core/pipeline/gate-table.ts`：只搬走纯常量与纯判据，
  其余派生逻辑依赖 contracts 类型 ⇒ 留在 core。

---

## 4. 为保住导出面而做的两处写法调整（非语义变更）

### 4.1 `pipeline.ts` 的两个同名转发函数

包内用结构形状（`PipelineSpecLike` / `PipelineCharacterLike`）承接，避免 task-engine → contracts 的环；
但对外导出的**精确类型签名**必须不变 ⇒ core 侧保留两个**同名转发函数**（无逻辑，只调包内那一份）：

```ts
export function validatePipelineSpec(spec: PipelineSpec): { ok: true } | { ok: false; reason: string } {
  return validatePipelineSpecInEngine(spec);
}
export function resolvePipelineStepCharacter(step: PipelineStepSpec, characters: readonly CharacterView[]): CharacterView | null {
  return resolvePipelineStepCharacterInEngine(step, characters);
}
```

（`PipelineSpec` / `PipelineStepSpec` / `CharacterView` 仍来自 `@stratix/contracts`；
包内函数的入参是**更宽的结构形状** ⇒ 传契约类型进去逐字成立。）

### 4.2 `pull-claim.ts` 里 `isPullTask` 的单一事实源

`isPullTask` 的判据在 S1 已落在包内 `pull-task.ts`（`task.source === 'pull'`）；
本单把 `claim.ts` 迁进包时**删掉本地那份重复定义**、改为从 `./pull-task` 引入
（避免「同名两处来源」）。core 侧 `src/core/task/claim.ts` 仍再导出 `isPullTask`
（导出面逐名不变）。

---

## 5. 测试迁移（用例随包走）

| 原测试文件 | 新位置 | 用例数 |
|---|---|---|
| `src/core/task/__tests__/claim.test.ts` | `packages/task-engine/tests/pull-claim.test.ts` | 373 行 |
| `src/core/task/__tests__/run-policy.test.ts` | `packages/task-engine/tests/run-policy.test.ts` | 233 行 |
| `src/core/task/__tests__/wake-ticket.test.ts` | `packages/task-engine/tests/wake-ticket.test.ts` | 354 行 |
| `src/core/__tests__/task-pipeline.test.ts` | `packages/task-engine/tests/pipeline.test.ts` | 150 行 |

- 四个文件用 `git mv` 迁移（保留历史），import 改包内相对路径（`../src/pull-claim` 等）。
- `src/core/task/__tests__/manager-claim.test.ts` **留在主仓**（manager 留在主仓）。
- 包内用例随包走 ⇒ 根 jest 的 `roots` 已含 `packages/task-engine/tests`（根配置一条 + 包自带
  runner 一条，CI 里有专门的一条 job 跑它）。

---

## 6. 门禁实测输出（全部实跑，原文摘录）

### 6.1 `npm run -s typecheck` → 0 错误

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck
[task-engine dist] 清单已写入 …/worktree/packages/task-engine/dist/build-manifest.json fingerprint=68d11abd2f513b8087f344f4fc2a63d964c035a2987d71b20bf99a27f24eae39 files=28
TYPECHECK_EXIT=0
```

（`tsc --noEmit` 无任何输出即 0 错误；包内自检 `npm --prefix packages/task-engine run typecheck`
三套 tsconfig 全过；`npm --prefix packages/contracts run typecheck` 全过。）

### 6.2 `npm run -s typecheck:tests` → 0 错误

```
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" npm run -s typecheck:tests
[task-engine dist] 清单已写入 … fingerprint=68d11abd… files=28
TYPECHECK_TESTS_EXIT=0
```

**关于派单点名的已知红线**：派单说 master 在 spike 场景测试文件上有一条 `typecheck:tests` 红线（TS2578）。
**在本单基线上该红线不复现** —— 开工 HEAD `9f3e3e89` 就是
`Merge stratix/spike-ts-split-r2: spike @ts-expect-error 两面分裂治理 A 案`，
即那条红线已被并入基线。因此本单 `typecheck:tests` 的**全部类型错误数为 0**，
没有需要「记录原文后继续」的残留项。

### 6.3 全量 jest（标准门禁口径，cpu-lock 串行）

```
$ node scripts/jest-full-logged.mjs --json /tmp/s2exp/jest-full-s2.json
[jest-full-logged] jest 参数：--testPathIgnorePatterns /node_modules/ /dist/ /tests/texture-management/ mcp/__tests__/character-edit sandbox-whitelist
[jest-full-logged] worker 堆上限：4096MB
=== jest 全量跑摘要 ===
退出码：1
耗时：433.1 s

Test Suites: 1 failed, 1 skipped, 972 passed, 973 of 974 total
Tests:       1 failed, 19 skipped, 14746 passed, 14766 total
Snapshots:   1 passed, 1 total

--- FAIL 套件：1 ---
FAIL src/app/__tests__/minimax-sandbox-writable.test.ts
  ● minimax 通道沙箱可写面：任务 spawn 的首次写路径 › minimax 任务 spawn 拿到的白名单含 ~/.minimax
```

**唯一那条红是既有环境红，不是本单回归**（三重证据）：

1. **纯净 HEAD 快照上同样红**：把 HEAD 的 `jest.config.js / package.json / tsconfig*.json / src /
   packages / scripts / tests` 抽到 `/tmp/s2base2`（`git archive HEAD`），软链本仓 `node_modules` 后
   跑同一条用例 ⇒ `Tests: 1 failed, 5 passed, 6 total`，**报错行号与断言逐字相同**。
2. **根因是环境**：本机 npx 缓存里的 minimax CLI 依赖的 `better-sqlite3` 原生模块
   `NODE_MODULE_VERSION 137`，而本机 node 是 147（ABI 失配）⇒ cli-transport 的
   「native 依赖预检」在**拉起前 fail-closed** ⇒ 假工厂**从未被调用** ⇒
   `capture.options[0]` 为 `undefined` ⇒ `expect(writableDirs).toBeDefined()` 失败。
   实测（用同样的 transport 复现，事件原文）：

   ```
   EVENTS: [{ "type": "error",
     "message": "worker native 依赖 ABI 失配：better-sqlite3 的原生模块不能被本次运行用的 node 加载 ⇒ 已在拉起前拦截（不建工作区、不落产物、不静默重试）。\n上游原文：… NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 147 …",
     "code": "spawn_failed" }]
   FACTORY_CALLS: 0
   ```

   本单**一行未碰** `src/app/services/cli-transport/**`（见 §8 写范围核对）。
3. 该套件**不匹配**标准门禁的 `sandbox-whitelist` 忽略串（文件名是 `minimax-sandbox-writable`），
   所以它会进门禁 ⇒ 这是仓内既有的一类「本机假红」。

### 6.4 分片 jest（本单相关）

```
$ npx jest packages/task-engine --silent
Test Suites: 26 passed, 26 total
Tests:       443 passed, 443 total

$ npx jest src/core/task src/core/project src/core/pipeline src/core/__tests__ --silent
Test Suites: 57 passed, 57 total
Tests:       1199 passed, 1199 total
```

### 6.5 eslint（本单改动文件；按仓内口径只 lint 改动文件）

```
$ npx eslint --max-warnings 200 src/core/task/wake-ticket.ts src/core/task/run-policy.ts \
    src/core/task/claim.ts src/core/task/pipeline.ts src/core/task/manager.ts \
    src/core/project/entity-scope.ts src/core/dispatch/delivery-contract.ts src/core/pipeline/gate-table.ts
ESLINT_SRC_EXIT=0        （无输出 = 0 问题）
$ npx eslint packages/task-engine/src packages/contracts/src/core/types.ts
ESLINT_PKG_EXIT=0        （无输出 = 0 问题）
```

（`packages/task-engine/tests/*.test.ts` 命中仓内 `ignorePatterns` ⇒ eslint 报
「File ignored because of a matching ignore pattern」，与仓内其它测试文件同口径，不是本单引入。）

---

## 7. 导出面比对（`src/core/task/index.ts` 逐名不变）

用 TypeScript 编译器 API 读 `src/core/task/index.ts` 的**导出符号表**（名字 + 类型串），
基线取 `git archive HEAD` 的纯净快照，现态取本 worktree：

```
基线（HEAD 快照）：TOTAL 114
现态（本单）：      TOTAL 114

$ diff <(基线名字集) <(现态名字集)
（名字集合完全一致）
```

逐条类型串差异共 14 条，**全部**是下面三类**渲染层面**的差别，**没有一条是签名语义变化**：

| 差异类型 | 例 |
|---|---|
| 声明处路径搬进包内（迁移的必然结果） | `import("…/src/core/task/claim").PullCandidateContext` → `import("…/task-engine/dist/cjs/pull-claim").PullCandidateContext` |
| 可选参数渲染（`?:` ⇒ `\| undefined`） | `(options?: RunPolicyRegistryOptions)` → `(options?: RunPolicyRegistryOptions \| undefined)` |
| `Pick<…>` 键序（集合相同） | `Pick<CharacterTask, "source" \| "status" \| "id" \| "claim">` → `Pick<CharacterTask, "status" \| "source" \| "id" \| "claim">` |

（比对脚本与两份输出留档：`/tmp/s2exp/exp-surface3.cjs` /
`/tmp/s2exp/surface-base.txt` / `/tmp/s2exp/surface-now.txt`。）

---

## 8. 写范围核对

本单改动（`git diff --stat HEAD` + 新增文件）全部落在允许范围内：

```
packages/contracts/src/core/types.ts               |  38 +-
packages/task-engine/src/delivery-gates.ts         |   9 +-
packages/task-engine/src/index.ts                  |  17 +
packages/task-engine/src/mission-machine.ts        |  17 +-
packages/task-engine/src/types.ts                  |  53 +++
packages/task-engine/src/entity-scope.ts           |  98 ++      (新增)
packages/task-engine/src/pipeline.ts               | 166 ++      (新增)
packages/task-engine/src/pull-claim.ts             | 247 ++      (新增)
packages/task-engine/src/run-policy.ts             | 279 ++      (新增)
packages/task-engine/src/task-guard.ts             |  38 ++      (新增)
packages/task-engine/src/wake-ticket.ts            | 247 ++      (新增)
packages/task-engine/src/wiring-scope.ts           |  22 ++      (新增)
packages/task-engine/tests/pipeline.test.ts        |  14 +-      (git mv 迁入)
packages/task-engine/tests/pull-claim.test.ts      |  16 +-      (git mv 迁入)
packages/task-engine/tests/run-policy.test.ts      |   6 +-      (git mv 迁入)
packages/task-engine/tests/wake-ticket.test.ts     |   2 +-      (git mv 迁入)
src/core/dispatch/delivery-contract.ts             |  18 +-
src/core/pipeline/gate-table.ts                    |   9 +-
src/core/project/entity-scope.ts                   | 106 +---
src/core/task/claim.ts                             | 263 +-----
src/core/task/manager.ts                           |  21 +-
src/core/task/pipeline.ts                          | 143 +-----
src/core/task/run-policy.ts                        | 294 +-----
src/core/task/wake-ticket.ts                       | 261 +-----
```

- **未动**：根 `package.json`、`vendor/**`、`.long-run-agent/**`（只读）、
  `src/app/**`、`src/stratix-gateway/**`、`src/hud/**`、`src/world/**`、`docs/**`、
  `src/core/task/driver.ts`（未迁项，见 §3.1）、`src/core/task/index.ts`（零改动）、
  `src/core/task/machine.ts`（S1 已迁，本单零改动）。
- **未 push、未开 PR、未 merge**；单提交、不 amend。

---

## 9. grep 自证：运行时**不依赖** LRA 进程 / CLI

`@stratix-rts/task-engine` 是**纯域逻辑**包：它不启动 LRA 进程、不调 LRA CLI、不读 LRA 的文件。
实测 grep（命令与输出原文）：

```bash
$ cd packages/task-engine
$ grep -rnE "\blra\b|LRA|child_process|spawnSync|execFile|execSync" src/ tests/ \
    | grep -vE "^[^:]+:[0-9]+: *(\*|//|/\*)"
tests/claim-lock.test.ts:39:describe('认领锁判据（LRA 语义移植）', () => {
tests/mission-machine.test.ts:168:  it('centralizes LRA completion aliases and cancelled dependency settlement', () => {
```

⇒ 去掉注释行后，剩下的两处命中都是**用例标题字符串**（描述「这段语义是从 LRA 移植来的」），
**没有任何一处是运行时依赖**。

包内对文件系统 / 进程 / 环境变量的依赖：

```bash
$ grep -rnE "from 'node:fs'|from 'fs'|from 'node:child_process'|readFileSync|writeFileSync|existsSync|mkdirSync|process\.env" packages/task-engine/src/
（无命中）
```

包内对主仓的引用：

```bash
$ grep -rnE "from '(\.\./){2,}|src/core|/src/" packages/task-engine/src/ | grep -v "\.js'"
（命中全部是注释里的路径说明，无 import）
```

唯一一处「按需取」的系统库是 `run-policy.ts` 里的**凭据随机源**：
`require('node:crypto').randomBytes(32)`（懒加载，函数体内，不在模块加载期发生 IO；
沿用 core 原注释口径：「core 零 IO 指的是业务 IO，凭据随机源是标准库内存操作」）。

架构守卫侧也已钉住这条边界：`src/architecture/__tests__/task-engine-boundary.test.ts`
断言包内 `src/` 不得 import `electron|phaser|fs|node:fs|path|node:path|http(s)`、不得引用主仓路径、
源码文本不得出现浏览器词（`document|window|localStorage|navigator`）。本单新增的包内模块全部通过该守卫
（它属于全量 jest 的一部分，本轮全量跑里 `src/architecture` 套件全绿）。

---

## 10. 环境备注（复验须知）

1. **worktree 的 `node_modules` 是主检出的软链** ⇒ `node_modules/@stratix-rts/task-engine` 解析到
   **主检出的那份包**（陈旧 dist）。本单为此在 worktree 内补了指向本 worktree 包的软链：
   `src/node_modules/@stratix/{task-engine,contracts}` 与 `packages/contracts/node_modules/@stratix/{task-engine,contracts}`。
   这些是**环境修复**（`node_modules` 不入库），不是交付物；新工作区复验时 `npm ci` 会自动建出等价链接。
2. **包的 ESM 产物在 Node ESM 下不可加载**（无扩展名相对 import）—— master 既有存量，
   本单因此**不迁** `driver.ts`（§3.1）。修法与后续动作见 §3.1 末段。
3. 全量 jest 用仓内自带门禁脚本 `node scripts/jest-full-logged.mjs`（默认给 worker 加
   `--max-old-space-size=4096`）：否则 worker 堆打满会报成「suite failed to run / SIGTERM」，
   **红在哪个套件是随机的**（机器负载问题，不是回归）。

---

## 11. R2 返修（cherry-pick 复验）· task_1797688368822_36

> 任务：task_1797688368822_36 · 分支 `stratix/task-engine-s2-r2` · 日期 2026-12-19
> 背景：R1（task_1797683196328_22）实改完整、语义正确，但被 `write_scope_violation` 误杀 ——
> SPEC 要求的「契约值下沉 → 原样再导出 shim + 消费方改 import」所涉文件不在当时的 allowed-path。
> 实改全部保留在 R1 分支 `stratix/task-engine-s2`（tip `8fa50561`），未上 master。
> R2 口径：**从 `origin/master` 起新分支 + cherry-pick + 双门禁补验**，cherry-pick 内容之外零改动；
> 四个原判越界文件（`packages/contracts/src/core/types.ts`、`src/core/dispatch/delivery-contract.ts`、
> `src/core/pipeline/gate-table.ts`、`src/core/project/entity-scope.ts`）**本次在合同内**，
> 仅允许再导出 shim / import 改写这类抽离伴随改动。

### 11.0 开工证据（实际工作目录与分支）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797688368822_36/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task-engine-s2-r2
```

开工时 HEAD = `96474baed58eb7426ed6605b5267422b023818a1`（= `origin/master`，
`docs(stratix): R4 weak-model 台账父验收割补记`）。`git fetch origin` 后复核：
`origin/master` 与本机 `master` 同为 `96474bae`（无落后）。全部改动只落在这个 worktree 里；
**未 push、未开 PR、未 merge**，主检出未碰。

### 11.1 落地方式：cherry-pick 与「逐字一致」自证

```
$ git cherry-pick 8fa50561
[stratix/task-engine-s2-r2 3c73c97b] feat(stratix): task-engine 抽离 S2 —— 任务域纯逻辑入包（…）
 26 files changed, 1967 insertions(+), 1013 deletions(-)
```

**无冲突**（master 相对 R1 基点 `9f3e3e89` 的新增内容是 R4 team-wizard 一族，与本提交文件集不重叠）。
补丁逐字一致自证（`git patch-id --stable`）：

```
$ git show 8fa50561 | git patch-id --stable
f600613b55a404024586b66184014ac3eaf6c8b5 8fa50561f0634674a41fe7bd90db660e94d13e40
$ git show 3c73c97b | git patch-id --stable
f600613b55a404024586b66184014ac3eaf6c8b5 3c73c97b96305e19d8d13679763469c987a75371
```

⇒ 两条提交的补丁指纹**逐字相同**：R2 相对 R1 **零语义改动**，只有基点与父提交不同。
`git diff --stat 96474bae..HEAD` = `26 files changed, 1967 insertions(+), 1013 deletions(-)`，
与 R1 统计逐字一致。

提交序列：`96474bae`（origin/master 基点）→ `3c73c97b`（cherry-pick 落地，**单提交、禁 amend**）；
其后若再有提交，只会是本报告与 `reports/weak-model/task_1797688368822_36.md` **自身的补记**，
以 `git log` 为准。

### 11.2 双门禁补验（node 23.11.1，`env PATH="$(mise where node@23.11.1)/bin:$PATH"`）

| 门禁 | 结果 | 关键输出 |
|---|---|---|
| `npm run -s typecheck` | ✅ 0 错 | exit=0，无 tsc 输出；**清缓存后**重跑 `WALL=12s`；`tsc --extendedDiagnostics`：`Files: 2372`、`Lines of TypeScript: 309260`（程序规模自证是全量，不是缓存命中） |
| `npm run -s typecheck:tests` | ✅ 0 错 | exit=0，无 tsc 输出，`WALL=28s` |
| `npx jest packages/task-engine --silent` | ✅ 全绿 | `Test Suites: 26 passed, 26 total` / `Tests: 443 passed, 443 total`，`Time: 8.653 s` |
| eslint（改动文件，非测试文件） | ✅ 0 问题 | exit=0（列了 `__tests__/`/`tests/` 会被仓内 `ignorePatterns` 判死，故按验收口径剔除测试文件） |
| 全量 jest | ⚠️ 974 过 / 1 既有红 | `Test Suites: 1 failed, 1 skipped, 974 passed, 975 of 976 total`；`Tests: 1 failed, 19 skipped, 14757 passed, 14777 total`；耗时 482.4 s（`node scripts/jest-full-logged.mjs`，cpu-lock 串行） |

包内构建前置（typecheck 脚本自带 `build:task-engine`）：`packages/task-engine/dist` 清单
`fingerprint=68d11abd…` / `files=28`，构建 exit=0。

### 11.3 对外 API diff 为空（shim 导出逐字兼容）

用 TypeScript 编译器 API 读导出符号表（名字 + 类型串），基线 = `git archive origin/master` 纯净快照，
现态 = 本 worktree。脚本落仓外（`/tmp/s2r2-api/surface.cjs`，不入库）。

**主转出面 `src/core/task/index.ts`**：

```
基线（origin/master 快照）：TOTAL 114
现态（本单）：              TOTAL 114
$ diff <(cut -f1 base) <(cut -f1 now)
（名字集合完全一致）
```

类型串差异 12 行（6 对），**全部**是渲染层面，无一条是签名语义变化：

| 差异类型 | 例 |
|---|---|
| `Pick<…>` 键序（集合相同） | `Pick<CharacterTask, "source" \| "status" \| …>` → `Pick<CharacterTask, "status" \| "source" \| …>` |
| 可选参数渲染 | `(options?: RunPolicyRegistryOptions)` → `(options?: RunPolicyRegistryOptions \| undefined)` |

**四个原判越界文件 + `manager.ts` 的导出面逐字零差异**（名字数与类型串均相同）：

| 文件 | base | 现态 | 类型串差异行数 |
|---|---|---|---|
| `packages/contracts/src/core/types.ts` | TOTAL 175 | TOTAL 175 | 0 |
| `src/core/dispatch/delivery-contract.ts` | TOTAL 5 | TOTAL 5 | 0 |
| `src/core/pipeline/gate-table.ts` | TOTAL 26 | TOTAL 26 | 0 |
| `src/core/project/entity-scope.ts` | TOTAL 5 | TOTAL 5 | 0 |
| `src/core/task/manager.ts` | TOTAL 9 | TOTAL 9 | 0 |

### 11.4 grep 自证：运行时**不依赖** LRA 进程 / CLI

复跑 §9 的三组 grep（命令与输出原文）：

```bash
$ cd packages/task-engine
$ grep -rnE "\blra\b|LRA|child_process|spawnSync|execFile|execSync" src/ tests/ \
    | grep -vE "^[^:]+:[0-9]+: *(\*|//|/\*)"
tests/claim-lock.test.ts:39:describe('认领锁判据（LRA 语义移植）', () => {
tests/mission-machine.test.ts:168:  it('centralizes LRA completion aliases and cancelled dependency settlement', () => {

$ grep -rnE "from 'node:fs'|from 'fs'|from 'node:child_process'|readFileSync|writeFileSync|existsSync|mkdirSync|process\.env" src/
（无命中）

$ grep -rnE "from '(\.\./){2,}|src/core|/src/" src/ | grep -v "\.js'"
src/task-failure-text.ts:9: *   2. 改文案 —— 前缀与失败码是**契约**：`taskFailureCode`（packages/task-engine/src/result.ts）
src/task-failure-text.ts:53: * why 是**前缀**而不是整句：`taskFailureCode`（packages/task-engine/src/result.ts）靠
src/types.ts:24: * @since task-engine-extract-s2：原定义在 @stratix/contracts（packages/contracts/src/core/types.ts）——
src/persona-plan-first.ts:14: * @since v3.25（task_049）原在 src/core/character/persona.ts。
src/mission-machine.ts:168: * why 常量落在本文件而不是 result.ts：`packages/task-engine/src/result.ts` 是禁改区
src/mission-machine.ts:622: * why 就地写死而不从 core 引：core 的 `CHARACTER_UNIT_ID_PREFIX`（src/core/character/unit-projection.ts）
```

⇒ LRA 命中只有**用例标题字符串**；fs / process.env 无命中；主仓路径命中**全是注释**。
架构守卫 `src/architecture/__tests__/task-engine-boundary.test.ts` 在本轮全量跑里全绿。

### 11.5 全量 jest 唯一那条红的定性（R2 复核：**同路径**对照，比 R1 的快照对照更强）

`FAIL src/app/__tests__/minimax-sandbox-writable.test.ts`
—— 「minimax 任务 spawn 拿到的白名单含 ~/.minimax」。

**R1 用的是 `/tmp` 纯净快照对照；R2 发现那条对照会假绿**，必须同路径才可比：

1. **`/tmp` 快照上该套件是绿的**（实测 `Tests: 6 passed, 6 total`）—— 但这不是"基线更绿"，
   而是 **mise 在 `/tmp` 里直接失败**导致预检判不准后 fail-open 放行：

   ```bash
   $ cd /tmp/s2r2-base && mise exec node@26.14.0 -- node -e "require('<npx 缓存里的 better_sqlite3.node>')"
   mise ERROR Read-only file system (os error 30)      ← 探测跑不起来 ⇒ unknown ⇒ 放行 ⇒ 假绿
   $ cd <本 worktree> && mise exec node@26.14.0 -- node -e "require('<同一文件>')"
   Error: The module '…/better_sqlite3.node' was compiled against a different Node.js version using
   NODE_MODULE_VERSION 137. This version of Node.js requires NODE_MODULE_VERSION 147.
   ```

   同一条命令、同一个文件，**差别只在 cwd**（本 worktree 路径下 mise 只 WARN 并继续，探测真跑 ⇒ 撞上真失配）。

2. **同路径对照（决定性证据）**：在本 worktree 原地 `git checkout 96474bae`（cherry-pick 之前），
   跑同一条用例 ⇒ **同样红**，断言与行号逐字相同：

   ```
   Test Suites: 1 failed, 1 total
   Tests:       1 failed, 5 passed, 6 total
   ● … › minimax 任务 spawn 拿到的白名单含 ~/.minimax
     expect(received).toBeDefined()  Received: undefined
       190 | expect(writableDirs).toBeDefined();
   ```

   随后 `git checkout stratix/task-engine-s2-r2` 复原（HEAD 回到 `3c73c97b`，工作区干净）。

3. **根因（仓外探针实测，事件原文）**：`cli-transport` 的「native 依赖预检」在**拉起前 fail-closed**：

   ```
   "message": "worker native 依赖 ABI 失配：better-sqlite3 的原生模块不能被本次运行用的 node 加载
    ⇒ 已在拉起前拦截（不建工作区、不落产物、不静默重试）。…修复：cd /home/hotjp/.npm/_npx/8b417379897a03ba
    && mise exec node@26.14.0 -- npm rebuild better-sqlite3"
   "code": "spawn_failed"
   ```

   ⇒ 假工厂从未被调用（`capture.options` 为空数组）⇒ `capture.options[0]?.sandbox?.writableDirs` 为 `undefined`。
   本机事实：npx 缓存里的 `better_sqlite3.node` 编于 `NODE_MODULE_VERSION 137`，minimax 通道的 runner node
   是 `node@26.14.0`（`NODE_MODULE_VERSION 147`）⇒ 真 ABI 失配（与本单无关；本单未碰 `src/app/services/cli-transport/**`）。

⇒ 记为**既有环境红**：不伪报全绿，也不甩锅「请自行排查」—— 根因、复现命令、同路径基线对照均已落档。

### 11.6 写范围核对

cherry-pick 内容之外**零改动**：`git status --porcelain` 干净（唯一例外是**不入库**的环境修复软链，见下）。
改动文件集 = R1 的 26 个文件，四个原判越界文件本次在合同内。根 `package.json` / `package-lock.json` /
`packages/*/package.json` / `vendor/**` **一字未改**；未新增依赖；未放宽断言、未 skip 用例。

**与台账 allowed-path 的交叉核对**（`task-workspaces/registry.json` 里本任务的 `delivery.allowedPaths`）：
本单的改动文件全部落在允许集内 —— `packages/task-engine`、`src/core/task`、
`packages/contracts/src/core/types.ts`、`src/core/dispatch/delivery-contract.ts`、
`src/core/pipeline/gate-table.ts`、`src/core/project/entity-scope.ts`、`reports/ops`、`reports/weak-model`；
`forbiddenPaths`（`vendor`、`package.json`）**未碰**。

**环境修复（不入库，`node_modules` 被 `.gitignore` 排除）**：本 worktree 的 `node_modules` 是**主检出的软链**
⇒ `node_modules/@stratix-rts/task-engine` 会解析到主检出的那份陈旧包（`packages/task-engine/src/` 无本单新增文件）。
本轮在 worktree 内补齐指向**本 worktree 包**的软链：
`src/node_modules/@stratix/{task-engine,contracts}`（工作区建立时已在）与
`packages/contracts/node_modules/@stratix/{task-engine,contracts}`（本轮补建 —— contracts 源码反向 import
本包，缺这组链会吃到主检出的陈旧包）。这些是环境修复，不是交付物；新工作区 `npm ci` 会自动建出等价链接。

### 11.7 纪律声明

- **未 push、未开 PR、未 merge、未写主检出**：全部改动只在本任务 worktree 的 `stratix/task-engine-s2-r2`
  分支上；cherry-pick 落地为**单提交** `3c73c97b`，该提交**自始至终未被 amend**。
- **如实披露一次 amend**：本节与 `reports/weak-model/task_1797688368822_36.md` 所在的「报告补记提交」
  落地时，标题里被我写上了一个**并不存在的 mission 号**（派单只给了任务号；台账
  `task-workspaces/registry.json` 里查无此 mission）。该提交**未 push**，故就地 amend 一次把标题
  改正为只留任务号 —— 这是本单**唯一一次 amend**，且只发生在报告提交上（`3c73c97b` 未动）。
- **cherry-pick 之外零改动**；未查看其他实验组答案。
- **CPU 纪律**：typecheck / typecheck:tests / eslint / jest **串行**执行（未并行起 CPU 密集任务）。
- **重命令前后打了心跳**（`[heartbeat] <时间戳> …`），全量 jest 单轮 482.4 s。
- **术语**按 `docs/UBIQUITOUS-LANGUAGE.md`；**报告口径**：门禁数字均为实跑输出原文摘录，
  未跑的不写成跑了，未绿的写成「红 + 根因 + 基线对照」。

### 11.8 交表前补记（基线漂移与最终复核）

**基线漂移**：交表时 `origin/master` 已被**别的会话**推进到 `947022d0`
（`docs(stratix): 父验收割补记（…npm R2 合并与 OTP 阻塞）`），而本单的基点仍是派单指定的
`96474bae`（`git merge-base origin/master HEAD` = `96474bae`）⇒ **基线漂移**。

- 漂移**不影响**本单结论：cherry-pick 的补丁指纹与 `8fa50561` 逐字相同（§11.1），门禁是在本分支上实跑的。
- 与新 master 的**合并面干净**：`git diff --name-only 96474bae..947022d0`（49 个文件）与本单改动集
  （27 个文件）**交集为空** ⇒ 父验合并时预期无冲突。
- ⚠️ **核对写范围必须用三点 diff**：`git diff origin/master..HEAD`（两点）会把新 master 新增的文件
  显示成「本单删除」⇒ 实测两点 diff 报出 76 文件 / 44 个"越界"，全是**假删除**；
  三点 diff `git diff origin/master...HEAD` 实测 **27 文件 / 越界 0**（与台账 allowed-path 交叉核对通过）。

**最终 HEAD 复跑**（`64e1b7a0` 之后的报告补记提交只动 `reports/**`，代码树与门禁跑的 `3c73c97b` 逐字相同）：

| 门禁 | 结果 |
|---|---|
| `npm run -s typecheck` | exit=0（WALL=5s，增量缓存命中） |
| `npm run -s typecheck:tests` | exit=0（WALL=6s，增量缓存命中） |
| `npx jest packages/task-engine --silent` | `Test Suites: 26 passed` / `Tests: 443 passed`（7.489 s） |

全量 jest（482.4 s）跑在 `3c73c97b` 的代码树上；此后只新增/修改 `reports/**` 两份文件
（jest 的 `roots` 不含 `reports/`）⇒ 该结果对最终 HEAD 依然成立。
