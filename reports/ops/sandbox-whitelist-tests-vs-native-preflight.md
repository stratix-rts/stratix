# 沙箱白名单两套测试与 native 预检层解耦（P1）

- 任务：`task_1797692444591_47` · SPEC `mission_1797692367157_70` · 执行：拾薪（Claude Code）
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797692444591_47/worktree`
- 分支：`stratix/sandbox-whitelist-tests-decouple`
- 基线漂移记录：开工时 `git rev-parse --short origin/master` = **`b8687a9d`**（本单改动全部落在工作区，未改产品代码）

---

## 一、结论（一句话）

产品**没坏**，坏的是**两套测试**：它们「经 `createTransportFor` 走任务 spawn 只为验沙箱白名单接线」，
却让**真探针**参与判定 ⇒ 本机 mcode 的 `better-sqlite3` ABI 失配（编于 `NODE_MODULE_VERSION 137`，
运行时 node 要 `147`）⇒ 探针判 `blocked` ⇒ **工厂不被调** ⇒ 白名单断言拿到 `undefined` ⇒ 假红。
本单把「验白名单接线」与「验预检拦不拦」**解耦**：两套测试统一注入**恒 ok 桩**，
「真实探针 blocked ⇒ 不调工厂」由 `native-preflight.test.ts` 专测负责（已覆盖，见 §七）。

---

## 二、根因（机制链，逐行可核）

| 位置 | 事实 |
|------|------|
| `src/app/services/cli-transport/runtime.ts:999` | `const nativeProbe = deps.nativePreflightProbe ?? createNativePreflightProbe();`（不注入 ⇒ 用**生产探针**） |
| `src/app/services/cli-transport/runtime.ts:1105` | 任务执行路径（`executionEnvironment !== undefined`）才把 `{ probe: nativeProbe, command: nativeCommand }` 交给 `resolveSpawnEnv` |
| `src/app/services/cli-transport/runtime.ts:1113` | `if (envAssembly.blocked) { … code: 'spawn_failed' … return; }` —— **在调工厂之前**就 return |
| `src/app/services/cli-transport/runtime.ts:1164` | `handle = deps.factory(…)` —— 工厂在预检**之后**才被调 |
| `src/app/services/cli-transport/index.ts:416` | `TransportDeps.nativePreflightProbe?`（装配口；**只读，本单禁改**） |
| `src/app/services/cli-transport/index.ts:453` | `...(deps.nativePreflightProbe ? { nativePreflightProbe: deps.nativePreflightProbe } : {})`（条件透传） |
| `src/app/services/cli-transport/native-preflight.ts:91-97` | 探针结论三态：`ok | blocked | unknown`（`unknown` 是 fail-open 放行 + 一行 warning） |

⇒ **两套测试的失败点都在「工厂没被调」这一侧**：

- `src/app/__tests__/minimax-sandbox-writable.test.ts`（改动前 :190）
  `expect(writableDirs).toBeDefined()` ⇒ `Received: undefined`（`capture.options` 为空 ⇒ 工厂没被调）。
- `src/app/__tests__/sandbox-whitelist.test.ts`（改动前 :291）
  `expect(capture.options).toHaveLength(1)` ⇒ `Received length: 0`。

**为什么只有 minimax 中招**：预检只对**能证明有包根**的命令行生效 —— minimax 的命令行是
`mise exec node@<ver> -- npx -y -p @minimax-ai/code@<ver> mcode exec …`（npx 缓存里能找到包根 ⇒ 探得到
`build/Release/better_sqlite3.node` ⇒ 判出 ABI 失配 ⇒ `blocked`）；其余五家不是 npx 调用 ⇒
「证明不了包根就不探」⇒ 放行。

---

## 三、二分证据（`5a7ac6dc` 绿 / `d64310f4` 首红）

- 回归提交：`d64310f4`（Merge `stratix/task_1797615747245_21`：native 依赖预检层回植当前 runtime）。
  该提交的文件级改动（`git show --stat d64310f4`）新增
  `src/app/services/cli-transport/native-preflight.ts`（897 行）、
  `__tests__/native-preflight.test.ts`（561 行），并改 `runtime.ts`（+37 行）/ `index.ts`（+40）/ `spawn-env.ts`（+87）。
- 反证（本地只读核对）：
  `git ls-tree 5a7ac6dc src/app/services/cli-transport/native-preflight.ts` ⇒ **空**
  ⇒ `5a7ac6dc` 上**没有预检层** ⇒ 没有「拦」这件事 ⇒ 两套必然绿；
  `git ls-tree d64310f4 src/app/services/cli-transport/native-preflight.ts` ⇒ `100644 blob e6308fe…`
  ⇒ 预检层自该提交起在位。
- 与「父会话已取证的结论」一致：`5a7ac6dc` 上两套 21 例全绿；此后 master 上恒 2 红。

---

## 四、六通道取证表（假工厂 + 走 `executionEnvironment` 任务路径 + **真探针**）

复现脚本：`tmp/six-channel-forensics.ts`（`tsx --tsconfig tsconfig.test.json tmp/six-channel-forensics.ts`；
`tmp/` 已 gitignore ⇒ 不入仓，**下方表格即完整留证**）。脚本对六通道各造一个**只记录 spawn 选项**的假工厂，
**不注入** `nativePreflightProbe`（⇒ 用生产探针），走任务 spawn 路径后打印每通道的判定。

本机实测（2026-12-19）：

| 通道 | 工厂被调次数 | 白名单可写目录数 | 含 `~/.minimax` | 首个错误码 |
|------|-------------|-----------------|----------------|-----------|
| claude-code | 1 | 12 | 是 | — |
| codex | 1 | 12 | 是 | — |
| dsh | 1 | 12 | 是 | — |
| kimi | 1 | 12 | 是 | — |
| **minimax** | **0** | — | — | **`spawn_failed`** |
| openclaw | 1 | 12 | 是 | — |

（可写目录**条数**随本机已存在的目录而变 —— 父会话那次记的是 9 项，本机 12 项；
关键事实一致：**五家被调 1 次且拿到含 `~/.minimax` 的白名单，只有 minimax 被真探针拦在工厂之前**。）

minimax 被拦的原始 reason（实测原文，含 ABI 两个数字）：

```
worker native 依赖 ABI 失配：better-sqlite3 的原生模块不能被本次运行用的 node 加载 ⇒
已在拉起前拦截（不建工作区、不落产物、不静默重试）。
上游原文：The module '/home/hotjp/.npm/_npx/8b417379897a03ba/node_modules/better-sqlite3/build/Release/better_sqlite3.node'
was compiled against a different Node.js version using
NODE_MODULE_VERSION 137. This version of Node.js requires
NODE_MODULE_VERSION 147. Please try re-compiling or re-installing
the module (for instance, using `npm rebuild` or `npm install`).
修复：cd /home/hotjp/.npm/_npx/8b417379897a03ba && mise exec node@26.14.0 -- npm rebuild better-sqlite3
口径：目标 node = v26.14.0（node@26.14.0，运行时要求 NODE_MODULE_VERSION 147）；该原生模块编于 NODE_MODULE_VERSION 137；重编后两者应一致。
本次 spawn 实际会用到 2 颗不同的 node（**每颗都要能加载它** …）
```

⇒ 与父会话已取证的六通道结论**逐条一致**（编于 137 / 运行时要 147）。


---

## 五、修法（只改测试与测试 helper）

新增 helper：`src/app/__tests__/helpers/native-preflight-stub.ts`

```ts
export const NATIVE_PREFLIGHT_STUB_REASON = 'stub: 本套只验沙箱白名单接线';

export const okNativePreflightProbe: NativePreflightProbe = () => ({
  kind: 'ok',
  reason: NATIVE_PREFLIGHT_STUB_REASON,
});
```

接入点（**桩写成一个 helper，不散落字面量**）：

| 文件 | 位置 | 改动 |
|------|------|------|
| `src/app/__tests__/minimax-sandbox-writable.test.ts` | `createTransportFor('minimax', …)` | `deps` 增 `nativePreflightProbe: okNativePreflightProbe` |
| `src/app/__tests__/sandbox-whitelist.test.ts` | 六通道逐字相同那条（`createTransportFor(kind, …)`） | 同上 |
| `src/app/__tests__/sandbox-whitelist.test.ts` | 「普通聊天（没有执行环境）不收紧」 | 同上 |
| `src/app/__tests__/sandbox-whitelist.test.ts` | 「沙箱开关关掉（`STRATIX_SANDBOX_RO=0`）⇒ 不收紧」 | 同上 |

**断言语义一字未动**：`expect(writableDirs).toBeDefined()`、`expect(capture.options).toHaveLength(1)`、
`expect(writableDirs).toContain(MINIMAX_HOME)`、`expect(sandbox?.writableDirs).toEqual(expected)` 等
**逐字保留**；没有删用例、没有 `skip`、没有放宽断言（改前/改后断言行逐字对照见 `git diff`）。

**为什么「普通聊天」那条也注入**：它没有 `executionEnvironment` ⇒ 预检压根不启用（`runtime.ts:1105` 的条件），
注入是**零语义**的；但统一注入让这两套**整体**不再依赖本机任何 CLI 的安装状态（避免将来某台机器上
`claude` 恰好是 npm 装 ⇒ 探到包根 ⇒ 又一次假红）。

---

## 六、变异抽检（提交前完成，已还原）

变异：`src/app/services/cli-transport/runtime.ts:1168` 的
`...(sandbox ? { sandbox } : {}),` ⇒ 临时改成 `...(false ? { sandbox } : {}),`（沙箱挂载失效）。

变异态实测（`npx jest src/app/__tests__/minimax-sandbox-writable.test.ts src/app/__tests__/sandbox-whitelist.test.ts`）：

- `Test Suites: 2 failed, 2 total` / `Tests: 2 failed, 19 passed, 21 total`
- `minimax-sandbox-writable.test.ts`：`✕ minimax 任务 spawn 拿到的白名单含 ~/.minimax`
  ⇒ `expect(received).toBeDefined()` / `Received: undefined`（改动后行号 :198）
- `sandbox-whitelist.test.ts`：`✕ 六个通道的任务 spawn 拿到**逐字相同**的白名单（同一处构造函数）`
  ⇒ `expect(received).toBeDefined()` / `Received: undefined`（改动后行号 :301）
- 两套的其余 19 例仍绿（变异只打掉「工厂拿到的 sandbox 选项」这一条 ⇒ **白名单断言确实咬住了**，
  不是「恒真」的假断言）。

还原：`git checkout -- src/app/services/cli-transport/runtime.ts`；
`git diff --stat -- src/app/services/` ⇒ **空（零残留）**；
`git status --short` ⇒ 只有三个测试侧条目（两个 `M` + 一个 `??`），**不含 `src/app/services/**`**。

---

## 七、「真实探针 blocked ⇒ 不调工厂」的覆盖核对（已覆盖，不在本单补产品侧测试）

`src/app/services/cli-transport/__tests__/native-preflight.test.ts`（`grep -n` 行号）：

- `:778` `test('③ blocked ⇒ 拉起前快速失败：不 spawn 子进程，失败码沿用 spawn_failed', async () => {`
- `:798` `test('③ blocked ⇒ 零副作用：工作区里不落任何产物', async () => {`
- `:648` `test('③ blocked ⇒ 组装结果带 blocked（调用方 spawn 前快速失败）', () => {`
- `:291` `test('确证 ABI 失配 ⇒ blocked，reason 含可行动指引（rebuild 命令 + 目标 node + 两个 ABI 数字）', () => {`
- `:661` `test('⑤ unknown ⇒ 放行（不 blocked）+ 恰好一行 warning', () => {`
- `:695` `test('① 预检缺省不启用 ⇒ 探针一次都不被调（普通聊天路径零影响）', () => {`
- `:742` `test('① 普通聊天（无 executionEnvironment）⇒ 探针不被调', async () => {`

⇒ **偏差：无。**「blocked ⇒ 不调工厂 / 不 spawn 子进程 / 零副作用」已被上述用例覆盖，
本单的恒 ok 桩**不削弱**任何预检语义（stub 只在这两套「验白名单接线」的测试里生效）。

---

## 八、为何**不是**「环境红」，与 known-red 基线的关系

1. **不是环境红**：所谓「master 存量环境红」的说法**站不住** ——
   - 机制可解释且逐行可核（§二）：预检 `blocked` ⇒ 工厂不被调 ⇒ 白名单断言拿到 `undefined`；
   - 判据可复现：`5a7ac6dc`（无预检层）绿 / `d64310f4`（有预检层）首红（§三）；
   - 修法可证：注入恒 ok 桩 ⇒ 两套 21 例全绿（§九），而**产品行为一字未改**。
   ⇒ 「环境红」的说法把**真回归**（测试与产品耦合）误记成了「环境问题」。
2. **与 known-red 基线（编组任务 `mission_1797682462766_42`）的关系**：
   - 该基线任务当时**还在队列里**（`reports/weak-model/parent-harvest-20261219-evening.md:30`
     「待 _38 落地后开 mission_1797682462766_42（known-red 基线，同域）」）；
   - **这两套不得进 known-red 基线**：它们是**真回归**（`d64310f4` 引入的耦合），本单已就地修好；
     把它们登记成「已知红」= 把一条真回归永久豁免掉。
   - 本单**不修改**任何 known-red 基线登记（那属于编组任务的写范围）。

---

## 九、验收（逐条实测；node = `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）

### ① 双面 typecheck

```
$ npm run -s typecheck        # exit=0（无输出即 0 错）
$ npm run -s typecheck:tests  # exit=0
```

> **环境注记（worktree 陷阱，非本单改动）**：本工作区 `node_modules` 是指向主检出的**软链**
> ⇒ `node_modules/@stratix-rts/task-engine` 原本指向**主检出的旧包**（其 `src/` 里没有 `wake-ticket.ts` / `run-policy.ts`）
> ⇒ 首跑 `npm run -s typecheck` 报 `src/core/task/wake-ticket.ts` 等 **18 处**
> `TS2305: Module '"@stratix-rts/task-engine"' has no exported member …`（与本单改动无关：本单只碰测试文件）。
> 按既有解法把该软链**重指**到本工作区的 `packages/task-engine` 并重建后 ⇒ 双面 **0 错**。
> （`jest` 不受影响：`jest.config.js:64` 把 `@stratix-rts/task-engine` 映射到 `<rootDir>/packages/task-engine/src/index.ts` 源码口径。）

### ② 两套单测（`npx jest …`）

```
Test Suites: 2 passed, 2 total
Tests:       21 passed, 21 total
```

（其中「真 bwrap 行为（环境探测）」那组**真跑**了 —— `✓ 沙箱内写 ~/.minimax 成功 (34 ms)`、
`✓ 写自己工作区成功；写别的任务工作区与主检出被拒（EROFS）`、`✓ git commit 成功`、
`✓ HOME 非白名单只读；白名单里的缓存可写` ⇒ 本机能跑真 bwrap 行为类用例，**没有**因环境而 skip。）

### ③ 全量 jest（`npx jest --maxWorkers=3`，堆 5124MB）

汇总行原文：

```
Test Suites: 1 failed, 1 skipped, 977 passed, 978 of 979 total
Tests:       1 failed, 20 skipped, 14803 passed, 14824 total
Snapshots:   1 passed, 1 total
Time:        401.614 s, estimated 1107 s
```

**唯一那条红不是本单的**：`src/app/__tests__/gateway-boot-health-sequence.test.ts`
⇒ `boot 到首个 listening 探针落在 5s 预算内` ⇒ `Expected: < 5000 / Received: 7058`
（**计时预算**类用例，满载 3 worker 时超标）。单独复跑即绿：

```
$ npx jest --maxWorkers=1 src/app/__tests__/gateway-boot-health-sequence.test.ts
PASS src/app/__tests__/gateway-boot-health-sequence.test.ts (14.446 s)
  ✓ boot 到首个 listening 探针落在 5s 预算内（预热 + 多轮采样口径），且监听即 200、零时序缺口 (10772 ms)
Test Suites: 1 passed, 1 total
Tests:       3 passed, 3 total
```

⇒ **本单要看的两套**（`minimax-sandbox-writable` / `sandbox-whitelist`）在全量里**都绿**，
master 上那「恒 2 红」已消失。

**另注（资源型假红，不是断言红）**：首次全量（`--maxWorkers=4`、默认堆）时另有 5 个套件
以「`A jest worker process was terminated by another process: signal=SIGTERM/SIGKILL`」形态失败
（`src/hud/__tests__/main-screen`、`click-health`、`interaction-occlusion`、
`src/app/__tests__/gateway-boot-health-sequence`、`src/app/__tests__/character-creation-regression-entry`）
—— 这是**堆打满被杀的伪装形态**（与 `scripts/jest-full-logged.mjs` 默认给 worker 抬堆上限同源）。
加大堆后单独复跑：`main-screen` 与 `src/architecture/__tests__/architecture-laws.test.ts`
（`NODE_OPTIONS=--max-old-space-size=8192`）**全绿**（95/95）⇒ 与本单无关。

### ④ 变异抽检（提交前完成，已还原，零残留）—— 见 §六。

### ⑤ 本单**额外**动了一个测试文件（`tests/jest-changed-since.test.ts`）—— 如实说明

本单**必须**改 `src/app/__tests__/sandbox-whitelist.test.ts`（任务要求的那套）⇒ 快门 CLI 的
「改动文件清单」行里出现该路径 ⇒ `tests/jest-changed-since.test.ts` 里那条
`expect(without.stderr).not.toContain('sandbox-whitelist')`（**整段 stderr** 的子串断言）**假红**：
红在「改动文件清单」上，与它要验的「`--no-default-ignores` 时不带这条 ignorePattern」无关。

**修法**（1 处断言取行，语义等价且更准）：加局部 helper `jestArgsLine(stderr)` 取
`[jest-changed-since] jest 参数：` 那一行，两条断言改钉那一行。两种模式下该行原文（实测）：

- 默认：`… --testPathIgnorePatterns /node_modules/ /dist/ /tests/texture-management/ mcp/__tests__/character-edit sandbox-whitelist`
- `--no-default-ignores`：`… --changedSince origin/master --passWithNoTests --roots …`（无该 pattern）

⇒ 断言语义（默认带 / 不带该 ignorePattern）**逐字保持**，只是不再被「改动文件清单」误伤。
复跑：`npx jest tests/jest-changed-since.test.ts` ⇒ **1 suite passed / 24 tests passed**。

**给父会话的选择**：若合同写范围（allowedPaths）不含 `tests/`，可单独摘掉这个 hunk
（独立文件、独立断言、不与本单主改动耦合）；摘掉后 master 会留下那一条假红（成因与修法已写明）。


---

## 十、纪律自查

- 只改测试与测试 helper：`src/app/__tests__/minimax-sandbox-writable.test.ts`、
  `src/app/__tests__/sandbox-whitelist.test.ts`、`src/app/__tests__/helpers/native-preflight-stub.ts`（新增）。
- **额外动了 1 个测试文件**：`tests/jest-changed-since.test.ts`（§九⑤ 如实说明：否则本单**必改**的
  `sandbox-whitelist.test.ts` 会把那条「整段 stderr 子串断言」打成假红；改动 = 1 处断言取行，语义不变）。
- **未改** `src/app/services/**`（含 `runtime.ts` / `native-preflight.ts` / `index.ts`）与任何产品代码；
  变异抽检用的那一行已还原，`git diff --stat -- src/app/services/` 为空。
- 未 push / 未开 PR / 未 merge；单 commit、未 amend。
- 未碰 `vendor`、根 `package.json` / `package-lock.json`。
