# 引擎用例纳入常规验收门禁：roots 收编 + CI + 合同模板（task_1797095573995_23）

- 任务：task_1797095573995_23
- SPEC：mission_1796773674205_2（P1）
- 角色：砚青（claude-code 通道）
- **实际使用模型：MiniMax-M3.1-Flash**（会话实配为准，不按派单族别写法）

## 0. 开工环境（原始输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797095573995_23/worktree

$ git rev-parse --abbrev-ref HEAD
stratix/task_1797095573995_23

$ git rev-parse --short HEAD
12412b6e
```

基线 = `12412b6e`（`master` 侧同期有 `4710ecdd` 等新提交；本单全程只在上面这个 worktree 里动手）。

## 1. 问题（SPEC 背景的本地复测，2026-12-13）

SPEC 背景写的是「根 jest 540 个文件、引擎 7 套 89 例」。**开工时复测，基线读数已经漂移**（SPEC 要求「合并前请先复测一遍读数是否仍成立」）：

| 读数 | SPEC 写的 | 实测（基线 `12412b6e`） |
|---|---|---|
| 根 `npx jest --listTests` 总文件数 | 540 | **673** |
| 其中 `packages/task-engine/tests` 下的文件数 | 0 | **0**（确认：改前确实一条不收） |
| 引擎自有 runner 的用例数 | 7 套 89 例 | **8 套 113 例** |

结论不因读数漂移而变：根 jest 的 `roots` 只有 `['<rootDir>/tests', '<rootDir>/src']`，
`packages/task-engine/tests` **完全在常规门禁之外** —— 改引擎时，五条交付验收命令与全量 jest
一条都不会执行引擎自己的用例；引擎用例此前**不构成任何门禁**。

## 2. 改动清单（6 个文件：5 改 1 增，全在允许清单内）

| 文件 | 改动 | 性质 |
|---|---|---|
| `jest.config.js:4` | `roots` 追加 `'<rootDir>/packages/task-engine/tests'` | 收编（任务 1） |
| `.github/workflows/ci.yml:30-37` | 新增两条引擎步骤 | 收编（任务 2） |
| `packages/task-engine/tests/gate-consolidation.test.ts` | 新增钉子用例（4 断言） | 钉子（验收） |
| `docs/MCP-SPEC.md:1997` | 「引擎用例已入门禁」段落 | 文档同步（任务 4） |
| `docs/SAC-GATES.md:59-72` | 同名小节（门禁表侧口径） | 文档同步（任务 4） |
| `docs/EVAL-OPTIMIZE-LOOP.md:75-88` | 同名小节（弱模型评估侧口径） | 文档同步（任务 4） |

**引擎源码零改动**（`packages/task-engine/src` 未动）；**既有用例断言零改动**；**门禁表零改动**（见 §5）。

## 3. 任务 1：全量 jest 收编引擎用例

### 3.1 方案：`roots` 追加（不是 `projects` 分层）

**取舍**：改 `roots` 是**最小变更**——根配置下引擎用例与根用例共用同一套 transform（根 `tsconfig.test.json`：
`types: ["jest","node"]` + `allowJs: true`）、同一 `testEnvironment: 'node'`、同一 `setupFiles`。
用 jest `projects` 分层需要给引擎单独一套 project 配置（另一份 transform / 另一份 tsconfig / 另一套
`moduleNameMapper`），改动面大一个量级，且会让 `npx jest <path>` 这条**门禁里已在用的调用形态**
（`jest-arch` 门禁就是 `npx jest src/architecture --runInBand`）在多 project 下语义变复杂。
分层的另一风险是 transform/environment 交叉污染（同一进程里两套 ts-jest 实例各带一份类型环境）——
`roots` 追加没有这个问题。

**根配置的编译器选项对引擎用例是超集**（根有 node 类型 + DOM lib，引擎那份 `tsconfig.test.json` 只有
`types: ["jest"]`、base `lib: ["ES2020"]`）⇒ 引擎用例在根 runner 下**只多不少**能力（`console` / `process` /
`__dirname` 都可用），不会因为换 runner 而丢东西；引擎更严的那份配置仍由引擎自有 runner 继续把守。

**源码位映射**：根 `jest.config.js` 的 `moduleNameMapper` 本来就有
`'^@stratix-rts/task-engine$': '<rootDir>/packages/task-engine/src/index.ts'` ⇒ 根配置下引擎用例编译的是**真源码**，
不是 `dist`（这一点被钉子用例第 2 条钉住）。顺带绕开了本 worktree 的已知坑：
`node_modules/@stratix-rts/task-engine` 是指向**别的** task worktree 的软链（`task_1797096446632_29`），
`npm ls` 报 `invalid: "file:packages/task-engine" -> ./../../task_1797096446632_29/worktree/packages/task-engine`；
根 jest 的 mapper 直接指源码，不吃这个软链。

### 3.2 改前改后读数（实测）

```
改前（基线 jest.config.js）：
$ npx jest --listTests | wc -l        → 673
$ ... | grep -c packages/task-engine/tests → 0

改后（追加 roots 之后）：
$ npx jest --listTests | wc -l        → 682
$ ... | grep -c packages/task-engine/tests → 9
```

引擎侧文件清单（9 个，其中第 3 个是本单新增的钉子用例）：

```
packages/task-engine/tests/decomposition.test.ts
packages/task-engine/tests/delivery-gates.test.ts
packages/task-engine/tests/gate-consolidation.test.ts      ← 本单新增
packages/task-engine/tests/goal-title.test.ts
packages/task-engine/tests/mission-gate-dependency.test.ts
packages/task-engine/tests/mission-machine.test.ts
packages/task-engine/tests/mission-queue.test.ts
packages/task-engine/tests/result.test.ts
packages/task-engine/tests/task-machine.test.ts
```

### 3.3 根 runner 下引擎用例真跑绿

```
$ npx jest packages/task-engine --runInBand
Test Suites: 9 passed, 9 total
Tests:       117 passed, 117 total
Time:        2.487 s
```

（基线 8 套 113 例 → 现 9 套 117 例，多的 4 例就是钉子用例。）

## 4. 任务 2：CI 收编

### 4.1 方案：分层（不是全量 `npx jest`）

`ci.yml` 现在有**三条** jest 步骤（原有一条不动）：

```yaml
      - run: npx jest tests/agent-platform/ProviderRegistry.test.ts tests/runtime --runInBand
      # 引擎用例入门禁（task_1797095573995_23）：根 jest 的 roots 已收编 packages/task-engine/tests，
      # 这里用**根配置**跑引擎用例 —— 与本地/交付门禁的 `npx jest` 同一条路径，
      # 保证「引擎用例能被根 jest 收编」这件事在 CI 里被真跑一次（不是只钉配置）。
      - run: npx jest packages/task-engine --runInBand
      # 引擎自带 runner 也跑一遍：派单合同追加的验收命令就是
      # `npm --prefix packages/task-engine run test`，CI 里先验一次，
      # 免得门禁命令在 CI 环境本身就跑不起来（引擎包无自有 node_modules，靠根 node_modules/.bin 兜底）。
      - run: npm --prefix packages/task-engine run test
```

**时长取舍**：CI 里跑全量 `npx jest`（本地实测 **97.9 s**，首轮冷跑 162.7 s）会给一个已经有
build + electron build + 两个 smoke 的 20 分钟 job 增加数分钟；而引擎切片只有 **~3 s**。
所以取分层方案：**不删**原有的定向切片（它守的是 gateway/runtime 那条线），**加**两条引擎步骤。
额外收益：`code-full` 门禁的 `jest-full`（`npx jest --maxWorkers=4`）在 roots 收编后**自动**覆盖引擎用例，
交付门禁侧不需要再改命令。

**为什么两条而不是一条**：
- `npx jest packages/task-engine --runInBand`（根配置）⇒ 证明「roots 收编」在 CI 环境里**真被跑过一次**，
  不是只在配置文件里写着；
- `npm --prefix packages/task-engine run test`（引擎自带 runner）⇒ 这正是**派单合同要追加的那条命令**，
  先在 CI 里验它能跑（引擎包没有自有 `node_modules`，靠 npm run-script 的祖先目录 PATH 走法兜到根
  `node_modules/.bin`；若哪天这条命令在 CI 跑不起来，CI 会先红，而不是等派单时才发现）。

### 4.2 本地等价复验（act 不可用 ⇒ 逐条用与 CI 相同的命令跑）

工作目录：本 worktree。CPU 纪律：一条一条跑，不并行。

| CI 步骤 | 本地结果 | 耗时 | 备注 |
|---|---|---|---|
| `npm ci` | **跳过（附理由）** | — | 本 worktree 的 `node_modules` 是指向主检出安装目录的**软链**；`npm ci` 会删 `node_modules` 再重装 ⇒ 会写到主检出（越界）。等价性另行核对：锁包里 `packages/task-engine` 只有 devDependencies 声明、**没有** `node_modules/packages/task-engine` 条目 ⇒ `npm ci` 不给引擎包装自有 `node_modules`（本机亦然：`packages/task-engine/node_modules` 不存在）；引擎的工具链由**根** devDeps 提供（根 `package.json` 里 jest `^29.7.0` / ts-jest `^29.4.6` / typescript `^5.3.3` / @types/jest `^29.5.14` 四件齐备，`npm ls` 全部解析自根安装）⇒ 引擎那两条命令在 CI 的依赖形态与本机一致 |
| `npm audit --audit-level=critical` | ✅ exit=0 | 54.3 s | 45 vulnerabilities（1 low / 33 moderate / 11 high），**0 critical** |
| `npm run doctor` | ✅ 21 通过 / 2 问题 | 0.2 s | 那 2 项是**本机** Node `v24.22.1` / npm `11.19.1` 与仓库钉的 23.11.1 / npm 10.9+ 不符；CI 用 `actions/setup-node` 的 `node-version: 23.11.1` ⇒ CI 上不报。与本改动无关 |
| `npm run check:lockfile` | ✅ | 0.1 s | `package-lock.json uses public npm registry URLs` |
| `npx jest tests/agent-platform/ProviderRegistry.test.ts tests/runtime --runInBand` | ✅ 3 套 30 例 | 3.4 s | |
| `npx jest packages/task-engine --runInBand`（**新增**） | ✅ 9 套 117 例 | 3.0 s | |
| `npm --prefix packages/task-engine run test`（**新增**） | ✅ 9 套 117 例 | 0.9 s | |
| `npm run build` | ⚠️ **后端绿 / 前端红（既有问题，非本改动）** | 31.2 s | 见 §4.3 |
| `npm run smoke:production` | ⚠️ **红（被前端构建缺产物连累）** | 16.5 s | `dist/frontend/index.html` 不存在 ⇒ 上一条前端构建失败的下游后果；`/health` 本身通 |
| `npm run build:electron` | ✅ | 5.8 s | |
| `npm run smoke:startup` | ✅ | ~15 s | `✓ startup smoke test passed`（7523/7524/7525 端口就绪后优雅收尾） |

### 4.3 一处必须如实记录的既有失败（与本改动无关）

`npm run build` 的**前端**段失败：

```
src/app/services/cli-transport/pid-namespace-command.ts (38:37):
"statSync" is not exported by "__vite-browser-external"
```

`pid-namespace-command.ts:38` 是 `import { readFileSync, readlinkSync, statSync } from 'fs';`，
该文件被 `src/app/services/delivery-gate-service.ts:71` 引入，而 `delivery-gate-service` 被
`src/app/services/task-service.ts:3509` 的**动态 import** 带进前端 bundle ⇒ vite 的浏览器外置
（`__vite-browser-external` 只有 default 导出）拿不到具名 `statSync` ⇒ rollup 报错。

**证明与本改动无关**（两步实证）：

1. 把 `jest.config.js` 还原成基线、挪走本单新增的钉子用例后**重跑** `npm run build:frontend`，
   失败点与报错逐字相同（`Build failed in 18.14s` / 同一个 `statSync` 报错）⇒ 基线本身即红。
2. 该文件在 `master` 与本分支 HEAD 上**内容逐字相同**（`git show master:src/app/services/cli-transport/pid-namespace-command.ts`
   第 38 行一致），`master:src/app/services/task-service.ts:3538` 同样有那句动态 import
   ⇒ **master 也是红的**，不是本分支引入。

另：SPEC 的并行提示写明「另一个任务在改 `src/app/services/cli-transport`（沙箱 R2）」——这处失败正落在
那个任务的地盘上，**本单不碰**（越界），也不在本单门禁范围内（`packages/task-engine/src` 之外的源码零改动）。
`smoke:production` 的红是它的下游后果（前端产物缺失），同样记为既有问题。

## 5. 任务 3：交付合同模板 —— 落点在仓外派单脚本，本单只改文档 + 给建议

### 5.1 链路测绘（验收命令实际从哪来）

```
scripts/stratix-dispatch.py（= 仓外真源 /home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py，逐字节相同）
  :446  ap.add_argument("--verification-command", action="append", default=[], …)
  :488-489  if a.cmd == "assign" and not a.verification_command: ap.error("assign 至少需要一个显式 --verification-command；脚本不会伪造默认测试命令")
  :554  "verificationCommands": a.verification_command,
        ↓ MCP assign/pull 的 delivery.verificationCommands
  src/stratix-gateway/mcp/tools/pull.ts:203 / task.ts:239  requiredDelivery（verificationCommands 非空校验）  ← 禁改目录
        ↓ 引擎侧 normalizeTaskDeliveryContract（packages/task-engine/src）  ← 禁改目录
  src/app/services/delivery-gate-service.ts:452-457
        fromTable = gatesForKind(config, kind)        → src/core/pipeline/gate-table.ts（不在允许清单，且门禁表条数被既有用例钉住）
        gates = fromTable ?? (contract ? gatesFromDeliveryContract(contract) : null)
        gates === null → { action: 'skipped', reason: 'no_gates' }
```

要点：

- 脚本**拒绝伪造默认测试命令**（:488-489），所以「默认验收命令」不可能由脚本隐式产生；
- 真实 `~/.local/share/stratix/pipeline-config.json` 不存在 ⇒ 走 `defaultGateTableConfig()`；
  而门禁表的 kind 键是 `code-light` / `code-full` / `docs-only`，实际任务的 kind（`bugfix` / `tests` / `docs` …）
  **不在表里** ⇒ `gatesForKind` 返回 null ⇒ **真正跑起来的门禁命令就是交付合同的 `verificationCommands`**
  （`docs/SAC-GATES.md` §二 选表顺序一致）。
- ⇒ **验收命令的真正装配点是仓外的派单脚本**（`scripts/stratix-dispatch-wrapper.py:35`
  `DEFAULT_SOURCE_PATH = "/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py"` 指向它）。
  按 SPEC 第 3 条（*若最终模板实际落在仓外 stratix-autopilot 派单脚本，则只改文档并在报告里写建议，
  由父会话落脚本*），**本单不改该脚本**（既在允许清单外，也在 worktree 外）。

### 5.2 给父会话的建议（精确到 file:line）

**目标**：派单合同的 `verificationCommands` **固定追加**一条引擎用例命令。

1. **改哪**：`/home/hotjp/Work/stratix-autopilot/scripts/stratix-dispatch.py:554`

   ```python
   "verificationCommands": a.verification_command,
   ```
   改为固定追加（去重且保序）：

   ```python
   ENGINE_TEST_COMMAND = "npm --prefix packages/task-engine run test"   # 建议加在模块常量区
   ...
   "verificationCommands": list(dict.fromkeys([*a.verification_command, ENGINE_TEST_COMMAND])),
   ```

2. **不要动的那两处**：
   - `:488-489` 的「至少一个显式 `--verification-command`」守卫**保持原样** —— 追加的是固定的引擎用例命令，
     不是「伪造默认测试命令」；守卫管的是「调用方必须显式给验收命令」。
   - `:446` 的 argparse 形态（`action="append"`）保持原样。
3. **仓内副本**：`scripts/stratix-dispatch.py` 与仓外那份**逐字节相同**（`cmp` 通过），改仓外那份后
   仓内副本会与之分叉 —— 请父会话确认是否需要同步（仓内副本不在本单允许清单内，本单未动它）。
4. **脚本自带用例要一起改**：`/home/hotjp/Work/stratix-autopilot/scripts/tests/test_stratix_dispatch.py`
   现有断言 `"verificationCommands": ["npm test", "npm run typecheck"]` 会被上面的追加打破 ——
   期望应改成 `["npm test", "npm run typecheck", "npm --prefix packages/task-engine run test"]`（或按去重后的实际形状）。
5. **这条命令在任务 worktree 里能跑吗**（已核）：能。
   - 引擎包无自有 `node_modules`，`npm --prefix packages/task-engine run test` 的 `jest` 由 npm run-script
     的祖先目录 PATH 走法解析到 `<worktree>/node_modules/.bin/jest`；
   - 任务 worktree 的 `node_modules` 是指向源检出的**软链**：`src/app/services/task-workspace-lifecycle-node.ts:126-134`
     `prepareWorktreeIgnoredFiles`（`fs.symlink(await fs.realpath(sourceModules), targetModules, 'dir')`）；
   - 引擎用例只依赖 `packages/task-engine/tests` + `packages/task-engine/src`（都在 git 里 ⇒ worktree 里有）。

### 5.3 为什么不改仓内门禁表（`src/core/pipeline/gate-table.ts`）

门禁表的条数/name 被既有用例钉住：`src/core/pipeline/__tests__/gate-table.test.ts:21`
`expect(DEFAULT_GATE_TABLE['code-light']).toHaveLength(5)`、`:44`
`expect(DEFAULT_GATE_TABLE['code-full']).toHaveLength(CODE_LIGHT_GATES.length + 1)`，
以及 `src/app/__tests__/delivery-gate-service.test.ts` 的三处 `toHaveLength(5)`。
新增第 6 条门禁 ⇒ 必须改既有用例断言 ⇒ **违反「不改既有用例断言」**。
而 roots 收编后，`jest-full`（`npx jest --maxWorkers=4`）**已经**把引擎用例带上去了 —— 不需要新门禁条。

## 6. 任务 4：文档同步

| 文档 | 落点 | 段落 |
|---|---|---|
| `docs/MCP-SPEC.md:1997` | `stratix_task_enqueue` 的 delivery 说明块（`verificationCommands` 语义旁） | 「引擎用例已入门禁（task_1797095573995_23）」：交付合同固定追加 `npm --prefix packages/task-engine run test`；并说清「根 jest 覆盖 = 仓里有这些用例 / 显式命令覆盖 = 本次交付的这份 worktree 里真跑过」 |
| `docs/SAC-GATES.md:59-72` | §二 门禁表末尾，新增小节 | 门禁侧口径：roots 收编 ⇒ `jest-full` 自动覆盖；派单合同推荐口径；以及**不动门禁表**的理由（条数被既有用例钉住） |
| `docs/EVAL-OPTIMIZE-LOOP.md:75-88` | 新增小节（弱模型评估侧） | 同名段落 + 指向 `docs/SAC-GATES.md` |

**一处与 SPEC 的偏差（如实记录）**：SPEC 写的 `docs/WEAK-MODEL-EVAL.md` **在 master 与本分支都不存在**
（只在分支 `docs/product-atlas` 上有，`git ls-tree master --name-only docs/ | grep -i weak` 为空；
`docs/product-atlas:docs/WEAK-MODEL-EVAL.md` 共 77 行，是 owner 级的弱模型实验说明，
其提交 `70384c83` 不是 master 的祖先）。本仓 master 上的对应文档是 **`docs/EVAL-OPTIMIZE-LOOP.md`**
（131 行，含交付合同的 `verificationCommands` 示例），故段落写在那里。
若父会话日后把 `docs/product-atlas` 合进 master，请把本节这段原文补进 `docs/WEAK-MODEL-EVAL.md`：

> ## 引擎用例已入门禁（task_1797095573995_23）
>
> 引擎用例（`packages/task-engine/tests`）此前只在引擎包自己的 runner 里跑，根 `npx jest` 与 CI 都不覆盖它
> —— 改引擎时交付验收命令与全量 jest 一条都不会执行引擎自己的用例。现已收编：根 `jest.config.js` 的
> `roots` 追加 `packages/task-engine/tests`（根配置把 `@stratix-rts/task-engine` 映射到源码位，不是 dist），
> 故全量 `npx jest` 与 CI 的引擎切片都覆盖引擎用例；CI 另跑 `npx jest packages/task-engine --runInBand`
> 与 `npm --prefix packages/task-engine run test`（后者即派单合同要追加的那条显式命令）。

## 7. 验收读数（本单自验）

```
$ npm run typecheck
（build:task-engine + tsc --noEmit）→ exit 0，0 errors

$ npx jest --silent
Test Suites: 1 skipped, 681 passed, 681 of 682 total
Tests:       19 skipped, 11275 passed, 11294 total
Snapshots:   1 passed, 1 total
Time:        97.858 s
```

- **0 failures**；引擎 9 套 117 例包含在内（输出里可见 `PASS packages/task-engine/tests/*`）。
- 那 1 个 skipped 套件是既有的平台门控 `describe.skip`（bwrap 相关），与本改动无关。
- 钉子用例自身在**两个 runner** 下都绿：根 jest（`npx jest packages/task-engine/tests/gate-consolidation.test.ts`
  → 4/4 通过）与引擎自有 runner（`npm --prefix packages/task-engine run test` → 9 套 117 例通过）。

### 7.1 钉子用例非空洞（负向验证）

`packages/task-engine/tests/gate-consolidation.test.ts` 钉三件事实：① 根 jest 的 `roots` 收编了引擎用例目录；
② 根 jest 把 `@stratix-rts/task-engine` 映射到**源码位**；③ CI 真跑引擎用例（根配置一条 + 引擎 runner 一条）。

逐条做过负向验证（改坏 → 断言必须红 → 还原）：

| 负向操作 | 期望 | 实测 |
|---|---|---|
| 从 `roots` 删掉 `'<rootDir>/packages/task-engine/tests'` | roots 断言红 | ✅ 引擎 runner 下 1 failed / 3 passed（根 runner 下该文件根本不被收集 → 空跑，见下方说明） |
| 从 `ci.yml` 删掉 `npx jest packages/task-engine --runInBand` 一行 | CI 断言红 | ✅ 根 jest 下 1 failed / 3 passed |

两次负向验证后 `jest.config.js` / `.github/workflows/ci.yml` 均已还原（`git diff` 与改动前逐字一致）。

**负向验证的取巧之处（如实记录）**：第 1 条负向验证**在根 runner 下是空跑** —— roots 里删掉引擎目录后，
根 jest 压根不收集这个文件，`npx jest packages/task-engine/tests/gate-consolidation.test.ts` 匹配 0 个用例。
所以第 1 条是在**引擎自有 runner** 下验的（引擎 runner 照样收集该文件，于是断言真的红）——
这也正是该用例同时要在两个 runner 下都绿的原因。

## 8. 交付门禁自检（本单改动在各条门禁下的模拟）

改动清单（`git diff --name-only HEAD` + 本单新增的两个文件）喂进各条门禁的**原样命令**：

| 门禁 | 命令来源 | 模拟结果 |
|---|---|---|
| `typecheck` | `npm run typecheck` | ✅ exit 0 |
| `typecheck:app` | `npm run typecheck:app` | ✅ exit 0 |
| `typecheck:tests` | `npm run typecheck:tests` | ✅ exit 0（根 `tsconfig.test.json` 的 `include` **不含** `packages/task-engine/tests` ⇒ 引擎用例归引擎自己的 typecheck 管） |
| 引擎包 typecheck | `npm --prefix packages/task-engine run typecheck` | ✅ exit 0（新钉子用例在引擎那份更严的 `types: ["jest"]` 配置下也过） |
| `eslint-changed` | `gate-table.ts` 的 `tr \| grep -zE '\.(ts\|tsx\|js\|mjs\|cjs)$' \| [存在性过滤] \| xargs -0 -r npx eslint` | ✅ exit 0（`.md` / `.yml` 被扩展名白名单滤掉；`jest.config.js` 与引擎用例文件命中 `ignorePatterns` → 只出 warning，0 error） |
| `jest-arch` | `npx jest src/architecture --runInBand` | ✅ 不受本改动影响（未动 `src/`） |
| `diff-whitespace` | `git diff --check "$SAC_BASE_COMMIT"..HEAD` | ✅ exit 0（改动文件与新文件均无行尾空白） |
| `md-links` | `DEFAULT_MD_LINK_CHECK_COMMAND`（按文件所在目录解析相对链接） | ✅ exit 0（本次新增段落没有引入任何 `](…)` 相对链接） |
| `jest-full`（code-full） | `npx jest --maxWorkers=4` | ✅ 见 §7（roots 收编后自动含引擎用例） |

## 9. 边界遵守

- ✅ 引擎源码零改动：`packages/task-engine/src` 未动一个字节（`git status` 只列 6 个文件）。
- ✅ 既有用例断言零改动：没碰任何 `src/**/__tests__/**`（含 `gate-table.test.ts`、`delivery-gate-service.test.ts`）。
- ✅ 禁改目录零触碰：`src/app/services/persistence/`、`src/app/services/task-service.ts`、
  `src/app/services/cli-transport/`、`src/stratix-gateway/`、`src/world/`、`src/hud/` 一律未动。
- ✅ `src/app/services/delivery-gate-service.ts` 未动 —— 实测确认**默认门禁表不在该文件**（在
  `src/core/pipeline/gate-table.ts`，不在允许清单内），故连「只在必要时才改它」的前提都不成立。
- ✅ 只在本 worktree 内动手；未写主检出、未写其他 task worktree（`npm ci` 因此跳过，见 §4.2）。
- ✅ 未 push、未开 PR、未 merge。
- ✅ 未查看其他实验组的答案。
- ✅ 未改全局配置。

## 10. 待父会话

- **待父会话真机拦截**：合并后由父会话派一单「**故意改坏引擎**」的交付，验证门禁真红
  （本单 worker 不做这一步 —— SPEC 验收条目明写由父会话做）。
- 落 §5.2 的派单脚本改动（仓外 `stratix-dispatch.py:554` + 其自带用例的期望）。
- 处置 §4.3 的既有前端构建失败（在并行任务 `src/app/services/cli-transport` 的地盘上）。
