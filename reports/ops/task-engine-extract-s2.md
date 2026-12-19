# task-engine 抽离 S2：任务状态机 / 队列 / pipeline 模块迁移（P2）

任务：task_1797683196328_22（task-engine 抽离 S2） · 分支 `stratix/task-engine-s2` · 日期 2026-12-19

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
推导、唤醒票台、实例归属口径、幂等/码点守门）**原样搬进** `@stratix/task-engine`，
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

why 合法：`@stratix/contracts` 的 package.json 本就依赖 `@stratix/task-engine`（方向 contracts → task-engine）；
反向（task-engine → contracts）会成环，故包内用**结构形状**（`PipelineSpecLike` / `PipelineCharacterLike`）
承接，core 侧再用两个同名转发函数把**精确的契约类型签名**保住（见 §4.1）。

---

## 3. 未迁项与原因（不硬迁）

### 3.1 `src/core/task/driver.ts` —— 未迁（三条实测证据）

**理由**：该文件被 **Node ESM** 的自检脚本静态 import；一旦把它改成「静态再导出 @stratix/task-engine」，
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
  '…/worktree/src/node_modules/@stratix/task-engine/dist/esm/index.js'
  imported from …/worktree/src/core/task/driver.ts
  Test Suites: 1 failed, 1 total

# 步骤 3：HEAD 原版 driver.ts + 整个 dist 移走（基线对照）
Test Suites: 1 passed, 1 total
Tests:       31 passed, 31 total
```

⇒ 结论：`driver.ts` 的 5 个导出（`DEFAULT_TASK_DRIVER` / `DEFAULT_EXTERNAL_TASK_DRIVER` /
`MAX_TASK_DRIVER_LENGTH` / `hasTaskDriverControlCharacter` / `normalizeTaskDriver` / 类型 `ProjectDriverState`）
**留在 core 原样**。**后续动作（不在本单写范围）**：先修 `@stratix/task-engine` 的 ESM 产物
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

`@stratix/task-engine` 是**纯域逻辑**包：它不启动 LRA 进程、不调 LRA CLI、不读 LRA 的文件。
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

1. **worktree 的 `node_modules` 是主检出的软链** ⇒ `node_modules/@stratix/task-engine` 解析到
   **主检出的那份包**（陈旧 dist）。本单为此在 worktree 内补了指向本 worktree 包的软链：
   `src/node_modules/@stratix/{task-engine,contracts}` 与 `packages/contracts/node_modules/@stratix/{task-engine,contracts}`。
   这些是**环境修复**（`node_modules` 不入库），不是交付物；新工作区复验时 `npm ci` 会自动建出等价链接。
2. **包的 ESM 产物在 Node ESM 下不可加载**（无扩展名相对 import）—— master 既有存量，
   本单因此**不迁** `driver.ts`（§3.1）。修法与后续动作见 §3.1 末段。
3. 全量 jest 用仓内自带门禁脚本 `node scripts/jest-full-logged.mjs`（默认给 worker 加
   `--max-old-space-size=4096`）：否则 worker 堆打满会报成「suite failed to run / SIGTERM」，
   **红在哪个套件是随机的**（机器负载问题，不是回归）。
