# native-preflight 探测面一致性：探测 node 与 exec node 同源化（设计取舍）

- 任务：task_1797770011520_7（mission_1797749809583_5 · P1）
- 代码落点：`src/app/services/cli-transport/native-preflight.ts`（+ 导出面 `index.ts`、`spawn-env.ts`、`runtime.ts`、测试与 stub helper）
- 结论一句话：**探针判 ABI 的那颗 node，改成「CLI 进程实际会用的那颗」（与生产链同一套解析函数、同一份 PATH）**；
  真实 exec 腿与链路上其它腿**不是同一颗 node** ⇒ **拦**（fail-loud，文案给全双方路径/版本、差在哪、怎么对齐）。

---

## 一、探测链梳理结论：两处 node 各来自哪里

### 1.1 探测侧（探针自己解析出来的腿）

| 位置 | 口径 |
| --- | --- |
| `native-preflight.ts` 旧 `resolveRunnerNodeRuntimes(argv, env)` | 两条腿：① **mise 钉版腿**（exec 层解析：`mise exec node@X -- node`）；② **spawn env PATH 腿**（`resolveExecutableInPath('node', env)`） |
| 旧 `probeFiles(全部腿)` | **任一腿**确证 ABI 失配 ⇒ blocked；rebuild 指引逐腿各给各的口径 |

⇒ 探测侧的「PATH 腿」读的是 **spawn env 的 PATH**。

### 1.2 实跑侧（生产链真正加载原生模块的那颗 node）

mcode 车道命令：`mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec …`

- mise 会**改写**子进程 PATH（把自己管的 node 目录摘掉、再按自己的次序插回去 —— `mise exec --help` 的
  `activate_aggressive` 说明原文）；
- `npx` 与 `mcode` bin 都是 `#!/usr/bin/env node` 的 shebang 脚本 ⇒ 它们的解释器 =
  **CLI 进程看到的 PATH** 里第一个 `node`；
- ⇒ **CLI 进程看到的 PATH ≠ spawn env 的 PATH** ⇒ 实跑腿 = **内层 PATH** 的第一个 node。

### 1.3 两处的差 = 残留的「探测绿、实跑崩」面

- 证据：`reports/ops/preflight-probe-vs-exec-node.md` §2.1 / §三（形态 A/B/C/D：exec 层解析落钉版 147，
  shebang 腿沿 PATH 扫描落 137）；`reports/ops/minimax-node-legs-unified.md` §三 / §五
  （真机 hook 留证：钉版后 npx 腿与 mcode bin 腿**都**落 `installs/node/26.14.0/bin/node` / ABI 147）。
- ⇒ mission_84 已把两腿**钉成同一颗**（adapter `prepare`：PATH 首位垫钉版 bin + `MISE_ACTIVATE_AGGRESSIVE=1`），
  但**探针仍按自己的口径解析腿** ⇒ 它与实跑腿之间的一致性**没有任何闸** ⇒ 复发风险在（本单要补的正是这道闸）。

### 1.4 真机复核（本轮自测，2026-12-20）

`mise exec node@26.14.0 -- node -e …` 实测：

| 项 | 实测值 |
| --- | --- |
| 内层 PATH 前三位 | `~/.local/share/mise/command-wrappers/bin` │ `~/.local/share/mise/installs/node/26.14.0/bin` │ `…/gemini-cli/latest/node_modules/.bin` |
| 内层 PATH 里**第一个 `node`** | `/home/hotjp/.local/share/mise/installs/node/26.14.0/bin/node`（v26.14.0 / ABI 147） |
| 同一结论（带 / 不带 `MISE_ACTIVATE_AGGRESSIVE=1`） | **一致**（两种模式首个 node 都是钉版那颗） |

⇒ 内层 PATH 首位是 command-wrappers（**里面没有 node**）⇒ 首个 node 在第二位 = 钉版那颗 ⇒
**真实 exec 腿 = 钉版腿** ⇒ 与 spawn env PATH 腿（adapter 钉在首位）同源 ⇒ 闸门在本机不会误拦。

---

## 二、同源化方案：同源 vs 映射（取舍与理由）

### 2.1 选定：**同源**（同一解析函数 + 同一份 PATH）

| 环节 | 本单做法 | 代码位置 |
| --- | --- | --- |
| 真实 exec 腿 | 用**生产链同一套解析函数** `resolveExecutableInPath('node', …)`（= `#!/usr/bin/env node` 的扫描口径）扫 **CLI 进程看到的 PATH** | `native-preflight.ts:425`（解析函数）、`native-preflight.ts:826`（观测） |
| CLI 进程看到的 PATH | mise 调用 ⇒ **观测**得到（跑一次同款 mise 腿，读它的 `process.env.PATH` = 内层 PATH）；非 mise 调用 ⇒ 就是 spawn env 的 PATH | `native-preflight.ts:829` `observeEffectivePath` |
| ABI 判定 | **只用真实 exec 腿那颗**（探针用它的绝对路径去 `require()` 原生模块） | `native-preflight.ts:623`（探测器主体 ⑥） |

**why 同源**：「同一颗 node」这件事只有一个判定口径 ⇒ 探测面与实跑面**不可能再各说各话**。

**代价（如实写明）**：mise 调用下多一次**观测跑**（不加载任何原生模块，只报身份 + 它看到的 PATH）。
- **不缓存**这次观测：内层 PATH 由 **mise 的配置**（全局配置 + 项目级 `.mise.toml`）与**工作目录**共同决定
  ⇒ 探针手里没有 cwd、也读不全配置 ⇒ 缓存键覆盖不了 ⇒ 命中缓存就是**过期的内层 PATH**
  ⇒ 探针会用错的 exec 腿 ⇒ 又回到「探测绿、实跑崩」⇒ 宁可每次派单多跑一次（5s 超时兜底），不吃过期口径；
- 进程数：旧 = mise 腿 + PATH 腿 2 次（稳态命中文件缓存时 0 次）；新 = 观测 1 次 + 判定（文件指纹未变时 0 次）
  ⇒ 稳态多 1 次 node 进程（每次派单一次），换「口径永远新鲜」。

### 2.2 拒绝：**映射表**（显式声明「探测腿 → 实跑腿」的对应）

- 映射表本身会变成**第二套真相** ⇒ 两处口径重新漂移 ⇒ 正是本单要消的那类债；
- 真机证据表明「映射」随 mise 的 PATH 改写策略变（`activate_aggressive`、mise 版本、工具目录去重口径）⇒ 表会过期；
- ⇒ 选同源；映射只在**报告**里作为「双方各是什么」呈现（文案层），不作判定依据。

### 2.3 「同一颗」的判据（不是「同一条路径」）

`native-preflight.ts:176` `hasNodeLegDrift`：**实测版本一致**（且两边都实测到 ABI 时 ABI 也一致）才算同一颗。

- **不用路径当判据**：mise 的 shim 与它背后的真二进制是**两条路径**但**同一颗 node** ⇒ 只比路径会把「同一颗」误判成「两颗」⇒ 误拦可用通道；
- **有一边测不到版本 ⇒ 不据此拦**（「探不了 ≠ 坏了」，与三态口径同源）。

---

## 三、fail-loud：两腿不一致 ⇒ 拦（不许绿）

### 3.1 触发条件

真实 exec 腿与链路上其它腿**不是同一颗 node**（实测版本或 ABI 不同）⇒ blocked：

| 比对对 | 拦住的形态 |
| --- | --- |
| 真实 exec 腿 ⇄ **mise 钉版腿** | 钉版腿与实跑腿 ABI 不同 ⇒ rebuild 指引会编出**另一条腿**的 ABI ⇒「重编了还崩」复发根因 |
| 真实 exec 腿 ⇄ **spawn env PATH 腿** | 环境对外声明的那颗 ≠ 实跑那颗 ⇒ **探针 v1 探的就是这一条** ⇒ 这正是「探测绿、实跑崩」的老病灶 |

### 3.2 文案三件套（缺任一样，用户都只能猜）

`native-preflight.ts:957` `buildNodeMismatchReason`：

1. **两边各是什么**：`exec 侧 = <绝对路径>（实测 vX / NODE_MODULE_VERSION Y）` ＋ `<另一条腿> = <路径>（实测 …）`
2. **差在哪**：版本不同（vX ⇄ vY）／ABI 不同（NODE_MODULE_VERSION Y ⇄ Z）
3. **怎么对齐**：把真实 exec 腿的 node 顶到 spawn env 的 PATH 首位（mise 调用还要设 `MISE_ACTIVATE_AGGRESSIVE=1`
   ⇒ mise 内层 PATH 首位也是它）⇒ 两条腿合一；并给出**对齐之后**的重编命令（产物 ABI = 实跑那颗 node 的 ABI）

留证行带 `上游原文：` 标记 ⇒ core 侧按留证类给 2000 码点上限（否则长文案会被拦腰截成 200 码点）。

---

## 四、ABI 校验口径：只认真实 exec 路径

| 口径 | 本单 | 代码位置 |
| --- | --- | --- |
| 判据来源 | **只由真实 exec 腿那颗 node 的加载结果给出**；探测侧（mise exec 层解析那颗）与 spawn env PATH 腿**不参与 ABI 判定** | `native-preflight.ts:623`（⑥） |
| rebuild 指引 | 真实 exec 腿 == 钉版腿 ⇒ `mise exec node@X -- npm rebuild <pkg>`；否则 ⇒ `env PATH="<真实 exec 腿所在 bin>:$PATH" npm rebuild <pkg>`（**产物 ABI = 实跑那颗 node 的 ABI**） | `native-preflight.ts:983`、`native-preflight.ts:1294` |
| 三态 | 确证失配/漂移 ⇒ blocked；判不准 ⇒ unknown（放行 + 一行 warning）；ok ⇒ **零注入、零告警** | `native-preflight.ts:91` |

**拦的强度不降**：同一颗 node ⇒ 同一 ABI ⇒ 同一加载结论 ⇒ 「任一腿失配即拦」在新口径下被
「真实 exec 腿失配即拦 ＋ 两腿漂移即拦」完全覆盖（漂移 ⇒ 版本/ABI 不同 ⇒ 旧口径下至少一条腿也失配）。

**非 mise 通道（dsh / claude-code）行为逐字不变**：无 mise 腿 ⇒ 有效 PATH = spawn env 的 PATH ⇒
真实 exec 腿 = 旧 PATH 腿 ⇒ 判定与指引同旧。

---

## 五、fixture 证据（一致 = 过 / 不一致 = 拦，各一）

测试落点：`src/app/services/cli-transport/__tests__/native-preflight.test.ts:407`
（`describe('native preflight：探测面一致性（探测面 ⇄ 真实 exec 面）')`），
桩脚手架：`src/app/__tests__/helpers/native-preflight-stub.ts:106` `createStubNodeRunner`
（**逐腿**给身份：版本 / ABI / execPath / 它看到的 PATH ＋ 加载结论）。

| 用例 | 形态 | 断言 |
| --- | --- | --- |
| `…test.ts:574` | **两腿一致 = 过** | `kind === 'ok'`、`reason === ''`（零注入零告警）、报告含**双方**路径与版本（`v26.14.0` / `NODE_MODULE_VERSION 147`）、观测跑真的发生过 |
| `…test.ts:531` | **钉版腿 ≠ 真实 exec 腿 = 拦** | `kind === 'blocked'`、双方路径与实测版本/ABI 都在、`差在哪` / `怎么对齐` / `MISE_ACTIVATE_AGGRESSIVE` 都在 |
| `…test.ts:555` | **spawn env PATH 腿 ≠ 真实 exec 腿 = 拦**（老病灶） | `kind === 'blocked'`、两条腿的路径都在、`差在哪` / `怎么对齐` 都在 |
| `…test.ts:511` | ABI 判定只认真实 exec 面 | blocked；目标 node = 真实 exec 腿的**路径**；两个 ABI 数字都在；rebuild 指引按真实 exec 腿给 |

---

## 六、套件摘要（本机实跑，未跑全量）

| 命令 | 结果 |
| --- | --- |
| `npx tsc -p tsconfig.build-backend.json --noEmit` | exit 0（后端构建面） |
| `npx tsc -p tsconfig.typecheck.json --noEmit` | exit 0（全仓 + 测试面） |
| `npx jest src/app/services/cli-transport/__tests__/native-preflight.test.ts --maxWorkers=1` | **37/37 绿** |
| `npx jest src/app/services/cli-transport --maxWorkers=1` | **35 suites / 368 passed / 1 skipped** |
| `npx jest src/app/__tests__/sandbox-whitelist.test.ts src/app/__tests__/minimax-sandbox-writable.test.ts src/app/main/__tests__/client-import-graph.test.ts --maxWorkers=1` | **3 suites / 22 tests 绿**（桩 helper 被这三套件消费） |
| `npx eslint --cache --max-warnings 200 <6 个改动文件>` | 改动面 **0 新问题**；两个文件上另有 **HEAD 既存** 的 `import/order` / `no-useless-escape` 错（已用 HEAD 版本对照复现，**非本单引入**，按最小变更未动） |

---

## 七、已知取舍与未做（如实）

1. **多一次观测跑**：mise 调用下每次派单多跑一次（只报身份与它看到的 PATH）⇒ **刻意不缓存**（内层 PATH 取决于
   mise 的配置与工作目录 ⇒ 缓存键覆盖不了 ⇒ 过期口径 = 假绿）⇒ 稳态比旧口径多 1 次 node 进程（每次派单 1 次）。
2. **判不准即放行**：mise 腿观测不出内层 PATH ⇒ `unknown`（放行 + 一行 warning）⇒ 比旧口径在「mise 跑不起来」时更保守
   （旧口径会退回 spawn env PATH 腿给结论）—— 取「不猜不拦」。
3. **未做真机 spawn 复跑**：本轮只做了**只读**真机观测（§1.4）；未拉起真 mcode（需凭据 + npx 缓存状态），
   也未改动 `adapters/minimax.ts`（两腿统一归 mission_84，本单只补探测面那道闸）。
4. **未动写范围外的任何文件**：改动仅限 `src/app/services/cli-transport/**` 与 `src/app/__tests__/**`。
