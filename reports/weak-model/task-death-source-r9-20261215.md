# 战报 · 死亡链 R9 返修：三套件 deathChain 断言同步

- 任务号：task_1797349325457_36
- 分支：autopilot/task-death-source-r9（base 28116c60，R8 head）
- 日期：2026-12-15
- 执行：试锋（dsh 通道，工作区沙箱只写任务工作区）

## 一、结论

三套件（dsh-rate-limit / openclaw-exec / openclaw-stop）的 error 事件深等断言已按 R7 样板补上
`deathChain` 期望：**源码零改动**，只动测试。三套件 109/109 全绿；
全量 `npx jest src/app --silent` 3340 过 / 2 失败（均为本通道环境性失败，见 §五，与本次 diff 零交集）；
replay 钉子 8/8 过；`npm run typecheck` 0 错。

改动规模：3 个测试文件，19 处深等同步（+61 / -14 行）。

## 二、挂点清单与每处同步方式

样板出处：`src/app/__tests__/cli-transport-death-evidence.test.ts`（R7 diff 内，283-285 行：
`deathChain: expect.any(String)` + 一行注释）。R9 统一升级为
`expect.stringContaining('"cat":"…"')`：既补上字段，又把死因类别精确钉住——比样板收紧不放宽。
正文字段（message / code / evidence / rateLimitKind / usage / costUsd）逐字未动；
不删断言、不 skip、不放宽其余字段。

类别依据（runtime.ts `classifyDeathCategory`，四类首因胜出）：
终止路径（取消 / 硬超时 / idle / 输出预算）⇒ idle_timeout；
限流终局（结构化杀树 / stderr 采纳 / 诊断采纳）⇒ quota_death；
其余非 0 退出 ⇒ crash_exit；退出码翻译 mapped 原样上送不带链。

### 1. cli-transport-dsh-rate-limit.test.ts（1 处）

| 行 | 路径 | 钉法 | 钉住的类别 |
|---|---|---|---|
| 292 | runtime：stdout 限流行被采纳为终局 | `{ ...QUOTA_EVENT, deathChain: expect.stringContaining('"cat":"quota_death"') }` | quota_death（链 `exit:null, via:driver, paths.driver:hit`，与实测信封一致） |

说明：纯函数解析路径（parseDshLine / parseStderrLine，223 / 230 / 251-253 行）**不带** deathChain
—— deathChain 是 runtime 在采纳终局时附上的（transport.ts `deathChain?: string` 只出现在
runtime 产出的事件上），所以纯函数断言不动；305 行 `toMatchObject` 不查该字段，也不动。

### 2. cli-transport-openclaw-exec.test.ts（10 处）

| 行（改后） | 路径 | 钉住的类别 |
|---|---|---|
| 925 | 取消（aborted，内存替身，runtime 终止路径） | idle_timeout |
| 936 | 超时（timeout，内存替身，同上） | idle_timeout |
| 961 | 退出码 1 ⇒ nonzero_exit（runtime 兜底信封） | crash_exit |
| 1055 | 钩子交回 null ⇒ 回落 nonzero_exit | crash_exit |
| 1067 | 钩子交回 message ⇒ 回落 nonzero_exit | crash_exit |
| 1083 | 钩子抛错 ⇒ 回落 nonzero_exit | crash_exit |
| 1116 | 已超时 ⇒ 不调钩子（终止先胜出） | idle_timeout |
| 1127 | 已取消 ⇒ 不调钩子（同测试内，改前被前断言遮住） | idle_timeout |
| 1140 | 没有钩子 ⇒ nonzero_exit | crash_exit |
| 1317 | 真进程② 取消（sleep 模式被杀树） | idle_timeout |

### 3. cli-transport-openclaw-stop.test.ts（8 处）

| 行（改后） | 路径 | 钉住的类别 |
|---|---|---|
| 633 | ⑤ 无钩子：超时 | idle_timeout |
| 646 | ⑤ 无钩子：idle 超时 | idle_timeout |
| 664 | ⑤ 无钩子：输出预算 | idle_timeout |
| 680 | ⑤ 无钩子：取消 | idle_timeout |
| 707 | ⑤ 补 带钩子：超时（已终止本地 CLI 进程） | idle_timeout |
| 727 | ⑤ 补 带钩子：idle 超时 | idle_timeout |
| 748 | ⑤ 补 带钩子：输出预算 | idle_timeout |
| 769 | ⑤ 补 带钩子：取消 | idle_timeout |

### 未动点及依据（源码核实，非推测）

- **真进程③（1307 行，exit=2 ⇒ error{timeout}「Agent run timed out」）不加 deathChain**：
  该事件走 runtime 的退出码翻译采纳段（runtime.ts 1859-1864 行）——`const mapped = parseExitCode(...); if (mapped) { yield mapped; }`
  —— adapter 产的 error 事件**原样上送**，runtime 不重铸、不附字段。同文件 1028 行
  （钩子交回 error 原样上送）同样无 deathChain，先例一致。
- 终止路径四类（含带钩子的「已终止本地 CLI 进程」变体）在 runtime.ts 1706-1758 行
  统一附链（1706-1719 组装、1732 / 1756 两个 yield 点），故 stop 套件 8 处全部带
  `cat=idle_timeout` 的链——与改前实测信封逐字段吻合。

### 数字口径

父会话挂点清单的 12 处 = 实测失败断言数（jest 同测试内首个失败会遮住后续断言）；
R9 实际同步深等 19 处 = 失败断言 12 + 被遮住的后续深等 7（exec 1105 一处、stop 两测试各 3 处）。

## 三、自验输出摘要

| 命令 | 结果 |
|---|---|
| 三套件 jest（改前留底，--maxWorkers=1） | 12 failed / 97 passed（109 total） |
| 三套件 jest（改后） | **109 passed / 0 failed** |
| `npx jest src/app --silent`（第一遍） | 3340 passed / 2 failed：gateway-boot-health-sequence（boot 时序，单跑 3/3 绿）、sandbox-whitelist（见 §五） |
| `npx jest src/app --silent`（第二遍） | 3341 passed / 1 failed（boot 套件该遍全绿，只剩 sandbox-whitelist） |
| `npx jest --maxWorkers=1 …task-death-source-replay.test.ts` | **8/8 过**（R8 的 408 行钉子不回退） |
| `npm run typecheck` | **0 错** |

（jest 配置 maxWorkers：CI=50% / 本地 2，未全开；单套件复跑用 --maxWorkers=1，遵守 CPU 纪律。）

## 四、边界遵守

- 源码零改动：runtime.ts / task-service.ts / transport.ts / death-evidence.ts 未碰
  （`git diff --stat` 只含 3 个测试文件）。
- 既有测试不删、不 skip、不放宽：只新增 deathChain 期望，正文字段逐字保留；
  分类法（四类首因胜出）与链预算（≤200 码点）照 R7 设计未动。
- 不 push / 不 merge / 不写主检出；未执行 git commit；无 bundle / HANDOFF / 临时 GIT_DIR。
  （stash 式基线对照被只读主检出 git 目录拒绝——`无法创建 '.../index.lock'：只读文件系统`，
  已放弃该验证方式，工作区文件未受影响。）
- 术语照 UBIQUITOUS-LANGUAGE.md：死亡来源链（death source chain）、死因类别（DeathCategory）。

## 五、通道环境差异（非回归，如实报）

`src/app/__tests__/sandbox-whitelist.test.ts` 的 bwrap 真环境探测用例
（HOME 非白名单只读；白名单里的缓存可写）在本通道挂：

```
Expected substring: "cache_rc=0"
Received string:    "home_rc=1
cache_rc=1
"
```

- `home_rc=1` 符合预期（HOME 只读生效）；白名单内的 npm 缓存写也被拒（`cache_rc=1`）。
- 机制：本通道 DSH 文件沙箱只放行任务工作区，`~/.npm` 在工作区外——npm 缓存写被沙箱
  在 EROFS 层面拦下，与用例要验证的「bwrap 白名单内可写」前提相斥，属**通道环境差异**。
- 与本次 diff 零交集：改动只碰 3 个 cli-transport 测试文件，与 sandbox-whitelist 套件
  无共享代码路径。同批全量里 gateway-boot-health-sequence 的失败单跑即绿（3/3），
  也不在本题范围。
- 修复越权尝试（临时越出工作区沙箱复跑该用例）被审批通道拒绝，按现有环境如实记录。
