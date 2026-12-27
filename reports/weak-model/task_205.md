# task_205 R1 — master ESLint 基线清零：执行报告

> **R2 续做已把最后 1 条收掉：`--max-warnings 0` 退出 0、`lint-clean` 已达成 —— 结论以文末「R2 续做」一节为准。** 下方是 R1 当时的原始记录，正文保持原样未改。

> 结论先说：**18 条问题处置了 17 条，剩 1 条（`markdown.ts:29` dompurify）按指令不改**，所以 `--max-warnings 0` 仍退出 1、`lint-clean` 未达成。任务书原基线命令（`--max-warnings 200`）已退出 0。是否算通过由父会话裁决，本报告不预写。

## 执行事实

- 任务：`task_205 · 技术债：master ESLint 基线清零`（R1）。
- 角色：砌墨（Stratix worker，openclaw 通道）。
- 真实模型标识：`newapi/glm-5.4`（运行时上下文报告的当前模型标识；new-api 背后的上游模型我无法独立核实）。
- worktree 绝对路径：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796589288209_16/worktree`
- 分支：`autopilot/task-205-eslint-baseline`
- 任务起始基线：`98636d88`（`98636d88259f556bafd684a1787002075228da4c`，worktree 建立时的 HEAD）。
- 返修轮数：0。
- 一次通过率：不预写，由父会话复核后定。
- 越界文件数：0（改动 10 个源码文件，全部在任务书允许的 11 个之内；另新增本报告）。
- 人工介入：0。
- 时间（均为 `date -u +"%Y-%m-%dT%H:%M:%SZ"` 真实输出）：
  - `2026-12-06T20:35:05Z`–`20:35:28Z` 基线 lint 复测。
  - `2026-12-06T20:59:05Z` Stratix 在本分支自动打了 WIP commit（见下）。
  - `2026-12-06T21:07:57Z`–`21:09:00Z` 在当前 HEAD 上复跑整条验证链。
  - `2026-12-06T21:09:22Z` 取证截止（本报告随后落盘）。

### 必须说明的两件事

**① 分支上多了一个不是我打的 commit。** `1ba1f02b chore(stratix): WIP task_1796589288209_16`（作者 `Stratix <stratix@localhost>`，`2026-12-06T20:59:05+08:00`，即 `20:59:05Z`）。我开工约 24 分钟后任务时限到，Stratix 的超时保存现场机制把当时的工作区整体提交了进去。已核对：该 commit 内容 = 我定稿的 10 个源码文件（24 insertions / 21 deletions），与我手上的 diff 逐项一致。我没有 amend / rebase / reset，所以本单的源码改动落在这个 WIP commit 里，我自己的 commit（仅本报告）叠在它上面——**分支上是 2 个 commit，不是任务书要求的 1 个**。

**② origin/master 在我干活期间前进了**：`98636d88` → `8eab4a34`（PR #105 合入）。我没有 rebase。另观察到父会话已为 task_205 开了集成 worktree `/home/hotjp/Work/stratix-integration-205`（分支 `autopilot/task-205-eslint-baseline-final`），我没有碰它。

## 基线复测（我自己跑的，与任务书表格一致）

`NODE_OPTIONS='--max-old-space-size=4096' npx eslint --max-warnings 200 -f unix src` ⇒ `18 problems`（1 error + 17 warnings），退出码 1，全部落在任务书列出的 11 个文件、行号一致，没有多出别的文件。

## 逐条问题 → 处置

| # | 文件:行（基线） | 规则 | 处置 | 依据 / 备注 |
| --- | --- | --- | --- | --- |
| 1 | `src/hud/screens/character-growth-data.ts:7` | `import/order`（error） | **改**：第 7、8 行之间补一个空行 | parent 组（`../…`）与 sibling 组（`./…`）之间缺空行。导入语句的顺序与写法没动。 |
| 2 | `src/hud/components/demo-mode/battle-report.ts:9` | `no-unused-vars` | **改**：从同一条 import 里只删 `verificationSummary` | `demoTaskDurationMs`、`demoTaskTitle`、`type DemoTaskReplayData` 保留。文件内除导入外零引用；全仓只有 `demo-task-replay.ts` 里定义并自用。无副作用导入。 |
| 3 | `src/hud/screens/character-screen.ts:94` | `no-unused-vars` | **改**：只删 `EMPTY_STATE_TAG` | `defineEmptyState` 保留（第 472 行调用）。 |
| 4 | `src/hud/screens/character-screen.ts:99` | `no-unused-vars` | **改**：删 `escapeHtml` | 文件内除第 18 行注释外零引用；转义实际发生在模板模块里，本屏本来就没调它。 |
| 5 | `src/hud/screens/character-screen.ts:99` | `no-unused-vars` | **改**：删 `STRAT_BUTTON_TAG` | `defineStratButton` 保留（第 321 行调用）。 |
| 6 | `src/hud/screens/character-screen.ts:111` | `no-unused-vars` | **改**：删 `type CharacterCardModel` | 同条 import 其余名字保留。 |
| 7 | `src/hud/screens/character-screen.ts:114` | `no-unused-vars` | **改**：删 `type ExpGainedDetail` | 第 147 行 `export type { ExpGainedDetail } from './character-experience'` 是独立的再导出语句，原样保留，对外类型面不变。 |
| 8 | `src/stratix-gateway/api/client.ts:86` | `no-unused-vars`（`success`） | **改**：保留解构，新增 `void success;`，改写注释 | 这是「属性省略惯用法」，删掉绑定 `success` 就会落进 `rest`，**不能删**。`_success` 改名我实测过：**仍告警**（规则只配了 `argsIgnorePattern: '^_'`，不管解构变量）。于是按仓库既有写法用 `void` 标记有意不用（先例：`src/app/services/persistence/session-dao.ts:77-78` 的 `void _KIND_ALIGNMENT`、`src/world/scenes/BattlefieldScene.ts:1547` 的 `void pointer`）。没有 eslint-disable，没有调用它。 |
| 9 | `src/stratix-orchestration/background/BackgroundAgentService.ts:58` | `no-unused-vars`（`options`） | **改**：形参改名 `_options` | 位置参数、默认值 `{}`、类型原样保留；`startAgent.length` 仍为 2。依据规则 `argsIgnorePattern: '^_'` 与先例 `BattlefieldScene.onWheel` 的 `_gameObjects` / `_deltaX`。原 TODO（autoRestart 未接线）保留。 |
| 10 | `src/hud/lib/markdown.ts:29` | `import/no-named-as-default`（`DOMPurify`） | **不改** | 见下节。 |
| 11 | `src/stratix-openclaw-adapter/WebSocketOpenClawAdapter.ts:15` | `import/no-named-as-default` | **改**：`import { WebSocket } from 'ws'` | `@types/ws` 8.18.1：`export = WebSocket`（class + namespace，namespace 内 `const WebSocket: typeof WebSocketAlias`）。运行时 `require('ws').WebSocket === require('ws')` 为 true；`wrapper.mjs` 的 named 与 default 来自同一个导入。同一绑定。 |
| 12 | `src/stratix-core/utils/StratixConfigValidator.ts:17` | `import/no-named-as-default` | **改**：命名导入 | `StratixIdGenerator.ts:8` `export class StratixIdGenerator` + `:131 export default StratixIdGenerator`，同一绑定。 |
| 13 | `src/stratix-core/utils/StratixEventBuilder.ts:16` | 同上 | **改**：命名导入 | 同上。 |
| 14 | `src/stratix-core/utils/StratixRequestHelper.ts:9` | 同上 | **改**：命名导入 | 同上。 |
| 15 | `src/stratix-orchestration/background/BackgroundAgentService.ts:1` | `import/no-named-as-default` | **改**：命名导入 | `AgentCheckpoint.ts:9` `export class AgentCheckpointManager` + `:149 export default`，同一绑定。 |
| 16–18 | `src/stratix-database/sqlite-adapter.ts:156/159/160` | `import/no-named-as-default-member` | **改**：默认导入换成按名导入 `ensureDir, pathExists, readFile, renameSync, writeFileSync`，7 处调用点同步去掉 `fs.` 前缀 | 该文件实际用到 **5 个**成员，一个没漏（基线只报了 3 条；另外两个成员插件的 `import/namespace` 检查是看不到的，实测报 not found）。运行时身份核对：改前 `__importDefault(require("fs-extra")).default.X` 与改后 `require("fs-extra").X` 是同一个函数；`writeFileSync` / `renameSync` 在 fs-extra 与 Node `fs` 里是同一引用。**命名空间导入方案我试过，弃用**：会触发 3 条 `import/namespace` error（`'writeFileSync' not found in imported namespace 'fs'`）。 |

### 为什么 `markdown.ts` 不改

任务书的前提是「命名导出与默认导出是同一个绑定」。dompurify 3.4.17 不满足：

- 类型声明 `node_modules/dompurify/dist/purify.es.d.mts:442-443`：`export { _default as default };` + `export type { Config, DOMPurify, … };`。命名导出 `DOMPurify` 是 `interface DOMPurify`（`:212`），**纯类型**；默认导出才是值（`:441 declare const _default: DOMPurify`）。`purify.cjs.d.ts` 同理（`export type {…}` + `export = _default`）。
- 实测：`import { DOMPurify } from 'dompurify'` 在 node10 与 bundler 两种解析模式下都报 **`TS2693: 'DOMPurify' only refers to a type, but is being used as a value here`**。
- 运行时：ESM 构建只导出 `['default']`；CJS 构建没有 `default` 键、也没设 `__esModule`。

改成命名导入会直接编译失败、运行时也拿不到值。这是规则对 dompurify 官方用法（`import DOMPurify from 'dompurify'`）的假阳性。

**留给父会话裁决的选项**（都不在本单授权的处置方式内，我没有做）：
1. 接受 1 条 warning 作为新基线（`npm run lint` 用的是 `--max-warnings 200`，现在已经通过）。
2. 把默认导入改成本地别名（例如 `import purify from 'dompurify'`）——规则不再命中，行为不变，但名字偏离官方文档写法，且属于任务书未列的第四种处置。
3. 改规则配置——任务书明令禁止。

## 验证命令与真实输出

以下全部在 worktree 内由我本人运行。`21:07:57Z` 那一轮跑在 `HEAD=1ba1f02b`、工作区干净的状态上，证据对应的就是已提交的内容。

### ① lint

```
NODE_OPTIONS='--max-old-space-size=4096' npx eslint --max-warnings 0 -f unix src && echo lint-clean
```

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796589288209_16/worktree/src/hud/lib/markdown.ts:29:8: Using exported name 'DOMPurify' as identifier for default import. [Warning/import/no-named-as-default]

1 problem
ESLint found too many warnings (maximum: 0).
exit=1
```

**`lint-clean` 没有打印。** 对照任务书的原基线命令 `NODE_OPTIONS='--max-old-space-size=4096' npx eslint --max-warnings 200 src`：

```
✖ 1 problem (0 errors, 1 warning)

exit=0
```

即 18 → 1，0 error。

### ② typecheck

| 命令 | 结果 |
| --- | --- |
| `npm run typecheck` | exit 0，日志里 `error TS` 0 行 |
| `npm run typecheck:app` | exit 0，`error TS` 0 行 |
| `npm run typecheck:tests` | exit 0，`error TS` 0 行 |

（`build:task-engine` 的产物只落在 worktree 自己的 `packages/task-engine/dist/`，已被 gitignore。）

### ③ 定向测试

实际执行形式是 `npx jest $(cat /tmp/task205-jest-files.txt) --runInBand`，展开后等价于：

```
npx jest \
  src/app/__tests__/persistence/agent-health-schema-v10.test.ts src/app/__tests__/persistence/atlas-projection-source-node.test.ts src/app/__tests__/persistence/atlas-xproject-message-dao.test.ts src/app/__tests__/persistence/capacity-limits.test.ts src/app/__tests__/persistence/character-id-rewrite-n4b.test.ts src/app/__tests__/persistence/character-role-id-and-id-map.test.ts src/app/__tests__/persistence/character-schema-v9.test.ts src/app/__tests__/persistence/character-view-role-id.test.ts src/app/__tests__/persistence/chat-history-dao.test.ts src/app/__tests__/persistence/custom-agent-dao.test.ts src/app/__tests__/persistence/default-sandbox.test.ts src/app/__tests__/persistence/exp-event-dao.test.ts src/app/__tests__/persistence/exp-schema-v12.test.ts src/app/__tests__/persistence/game-save-dao.test.ts src/app/__tests__/persistence/instance-attribution-migration.test.ts src/app/__tests__/persistence/instance-id-column.test.ts src/app/__tests__/persistence/instance-loader.test.ts src/app/__tests__/persistence/pipeline-record-dao.test.ts src/app/__tests__/persistence/roster-materialize.test.ts src/app/__tests__/persistence/session-dao.test.ts src/app/__tests__/persistence/session-external-refs.test.ts src/app/__tests__/persistence/session-persister.test.ts src/app/__tests__/persistence/session-schema-v13.test.ts src/app/__tests__/persistence/task-instance-id.test.ts src/app/__tests__/persistence/task-orphan-queued-reconcile.test.ts src/app/__tests__/persistence/task-orphan-reconcile.test.ts src/app/__tests__/persistence/task-record-dao.test.ts src/app/__tests__/persistence/task-schema-v6.test.ts src/app/__tests__/persistence/task-schema-v7.test.ts src/app/__tests__/persistence/task-schema-v8.test.ts src/app/__tests__/persistence/tasks-schema-v17.test.ts src/app/__tests__/persistence/task-timeout.test.ts src/app/__tests__/persistence/unit-position-instance-id.test.ts src/app/__tests__/task-result-envelope.test.ts src/hud/__tests__/task-board-real-data.test.ts src/stratix-gateway/mcp/__tests__/session-fork.test.ts src/stratix-gateway/mcp/__tests__/session-interrupt.test.ts src/stratix-gateway/mcp/__tests__/session-resume.test.ts src/stratix-gateway/mcp/__tests__/session.test.ts src/stratix-gateway/service/__tests__/atlas-agent-move.test.ts src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts src/hud/__tests__/character-screen.test.ts src/hud/__tests__/battle-report.test.ts src/hud/__tests__/markdown.test.ts tests/stratix-orchestration/OrchestrationSync.test.ts tests/stratix-openclaw-adapter/adapters.test.ts tests/stratix-openclaw-adapter/ConnectionPool.test.ts \
  --runInBand
```

```
Test Suites: 47 passed, 47 total
Tests:       452 passed, 452 total
Snapshots:   0 total
exit(jest)=0
```

选文件依据（任务书要求覆盖的 6 项）：

| 改动文件 | 对应测试 | 说明 |
| --- | --- | --- |
| `character-screen.ts`、`character-growth-data.ts` | `src/hud/__tests__/character-screen.test.ts` | 真实覆盖（后者无直接测试，经角色屏间接加载）。 |
| `sqlite-adapter.ts` | 上表前 41 个文件 | 全仓直接 import `stratix-database/sqlite-adapter` 的测试，全部纳入。 |
| `battle-report.ts` | `src/hud/__tests__/battle-report.test.ts` | 真实覆盖。 |
| `markdown.ts`（未改） | `src/hud/__tests__/markdown.test.ts` | 按任务书清单一并跑。 |
| `BackgroundAgentService.ts` | `tests/stratix-orchestration/OrchestrationSync.test.ts` | **只是 `jest.mock` 替身**，真实模块没被执行。 |
| `stratix-gateway/api/client.ts` | **无测试** | 按文件名、`ApiClient`、`api/client`、相对路径四种方式检索均为零命中。 |
| `WebSocketOpenClawAdapter.ts` | **无直接测试** | 只跑了同目录的 `adapters.test.ts`、`ConnectionPool.test.ts`（不触达本文件）。 |
| `StratixConfigValidator.ts` / `StratixEventBuilder.ts` / `StratixRequestHelper.ts` | **无测试** | `gateway-contract.test.ts`、`protocol.test.ts` 只在注释里提到 `StratixRequestHelper`，不算覆盖。 |

### ④ 空白检查

```
git diff --check                      → exit 0
git diff --check 98636d88 HEAD        → exit 0
```

## 补充证据：改前 / 改后差分冒烟（我额外做的，不在任务书验证清单里）

无测试的 5 个文件光靠 typecheck 不够说明「行为不变」，所以补了一轮：把基线 `98636d88` 和改后的源码分别用项目 `tsconfig.json` 的编译选项（CommonJS / ES2020 / esModuleInterop）转译，各跑同一组探针，比对输出。脚本是仓库外的一次性文件，放在 `/tmp/task205-smoke/`（`harness.cjs`、`observe.cjs`、`stub.js`、`before.json`、`after.json`），不属于交付物，/tmp 不持久。

**结果：连跑两遍，改前与改后的观测 JSON 逐字节一致（`OBSERVATION_IDENTICAL=true`）。**

覆盖内容：
- `StratixConfigValidator` / `StratixEventBuilder` / `StratixRequestHelper` / `StratixIdGenerator`：导出键、静态与原型方法名及形参数、单例身份、`instanceof`，以及对全部 11 / 11 / 14 个原型方法的通用调用（数据库、重试引擎等未转译的依赖一律为替身，下同）。
- `BackgroundAgentService`：`startAgent` 形参数 2、显式调用结果（首次 true、重复 false、stop true、stop 不存在的 false）、22 个方法的通用调用、`shutdown`；`checkpoint` 是 `AgentCheckpointManager` 单例。
- `ApiClient.buildSuccessResult`：9 组载荷（单键解包、多键保留对象、只有 success、键顺序、false 的三种 error、无 success 字段、success 非布尔）输出全部一致；`parseResponse` 的 HTTP 500 抛错一致。
- `WebSocketOpenClawAdapter`：起真实 `ws` 服务器，适配器真的 `new WebSocket` 连上（`connections=1`、`wsConnected=true`、实例是 `ws.WebSocket`），并经 `WebSocket.OPEN` 分支发出了 47 字节的 JSON 帧。

转译产物 diff 也印证了改动的性质——除 `client.ts`（注释 + `void success;`）和 `BackgroundAgentService`（注释 + 形参名）外，**所有变化都只是 `X_1.default.X` → `X_1.X` 这条访问路径**；`battle-report`、`character-growth-data`、`character-screen` 三个文件的转译产物完全没变。

**这轮冒烟的局限，照实写**：
- 未被测的依赖（数据库、重试引擎等）是替身，证明的是「改动行与模块接线的行为不变」，不是这些类的完整业务行为。
- 冒烟环境里服务端 `ws` 对那帧探针报了 `Invalid WebSocket frame: invalid UTF-8 sequence`。**改前改后完全一致**，同样的服务器写法在最小复现里收帧正常，原因我没有追查——它不影响「改前 = 改后」这个结论，但确实是个没解释的现象。
- 脚本本身我调了五轮才跑通（模块钩子误劫持、握手参数漏传等），前几轮的「一致」是两边同样报错，不算数；只有最后两轮成立。

## 未验证项

- **lint 未清零**：`--max-warnings 0` 不通过，见上。全绿才算交付这条没有达成。
- 未跑全量 Jest（任务书说由父会话负责）。
- 未在真实 Electron 构建（vite / ESM bundler）里跑过：`import { WebSocket } from 'ws'` 在 bundler 解析模式下的**类型**检查已过（`typecheck:app`），**运行时**没有在打包产物里验证。
- `sqlite-adapter.ts` 改动在 ESM 目标下的运行时未验证，只有 CommonJS 转译产物的证据 + 41 个测试套件（Node 环境）。
- 没有开 PR、没有 push、没有 merge / rebase / amend；没有改 ESLint 配置、依赖、lockfile；没有写主检出与任何 `.long-run-agent`。

## 提交说明

- `1ba1f02b` — Stratix 超时自动打的 WIP commit（非我所打），内含本单全部 10 个源码文件的改动。
- 本报告单独一个 commit，message 含 `task_205`，叠在上面。

先把状态画清楚：17 条已清、1 条有据不改、lint-clean 未达成。

---

## R2 续做 — 收掉最后 1 条（`markdown.ts` 默认导入换本地别名）

> 结论先说：**ESLint 基线 18 → 0。** `NODE_OPTIONS='--max-old-space-size=4096' npx eslint --max-warnings 0 src && echo lint-clean` 打印 `lint-clean`、退出 0；三连 typecheck、覆盖 `markdown.ts` 的单测（20/20）、`git diff --check` 全部通过。本轮只动了 `src/hud/lib/markdown.ts` 的导入别名与本报告，没有改任何逻辑，没有 `eslint-disable`，没有动 ESLint 配置。

### 执行事实（R2）

- 任务：`task_205 · 技术债：master ESLint 基线清零`（R2 续做）。
- 角色：砌墨（Stratix worker，openclaw 通道）。
- 真实模型标识：`newapi/glm-5.4`（运行时上下文报告的当前模型标识；new-api 背后的上游模型我无法独立核实）。
- worktree 绝对路径：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796591604280_4/worktree`
- 分支：`autopilot/task-205-eslint-baseline-r2`
- 本轮起始 HEAD：`a26f993c`（`a26f993c4f7a3376a311c6821cd4c3b6ed746520`），工作区干净。
- 返修轮数：本轮 0，没有改 R1 的任何一处处置。**轮数口径（派单给定）：R1 提前收工 1 次 = 通道行为导致（回合结束即被判交付），不是质量返修。** 这条定性我转述自派单，无法独立核实；我自己核实了的是下面「R1 报告的去向」与「改动前基线」两项。
- 一次通过率：不预写，由父会话复核后定。
- 越界文件数：0（源码改动 1 个文件 `src/hud/lib/markdown.ts`，在写范围内；另在本报告追加本节）。
- 人工介入：0。
- 时间（均为 `date -u +"%Y-%m-%dT%H:%M:%SZ"` 真实输出）：
  - `2026-12-06T21:13:37Z` 进入 worktree。
  - `2026-12-06T21:14:10Z`–`21:14:32Z` 改动前基线 lint。
  - `2026-12-06T21:15:00Z` 改动落盘后核对 diff。
  - `2026-12-06T21:15:19Z`–`21:16:08Z` 按序跑完验证链 ①②③④。
  - `2026-12-06T21:17:03Z`–`21:17:10Z`、`21:18:26Z`–`21:18:29Z` 依赖方测试（额外，两次调用）。
  - `2026-12-06T21:18:29Z` 取证截止（本节随后落盘）。

### R1 报告的去向（与派单描述不一致，照实记）

派单写的是 R1「报告没落盘、没提交」。我在本 worktree 看到的不是这样：`git log --oneline -6` 的第一条是 `a26f993c docs(task_205): 弱模型验证报告 —— ESLint 基线 18→1，lint-clean 未达成，待父会话裁决`；`git show --stat a26f993c` 显示它只含 `reports/weak-model/task_205.md`（176 行新增），作者 `hotjp <hotjp@126.com>`，时间 `2026-12-07 05:11:18 +0800`。也就是 R1 的报告在本轮 worktree 建立之前就已经在分支上了。

所以我按「R1 留了报告」处理：**R1 正文一字未动**，只做了两处纯新增 —— 标题下一行指向本节的提示、文末本节（`git diff` 可核，无删除行）。

G2 为什么判失败我同样只能转述派单：验收命令因剩 1 条 warning 退出码 1。这与我在改动前复跑的结果一致（见「改动前基线」）。

### 本轮改了什么

| 文件:行（改后） | 规则 | 处置 | 依据 |
| --- | --- | --- | --- |
| `src/hud/lib/markdown.ts:35`（原 `:29`） | `import/no-named-as-default` | 默认导入换本地别名：`import DOMPurify from 'dompurify'` → `import domPurify from 'dompurify'`；导入上方 `:29-34` 新增一段 why 注释 | dompurify 3.4.17 的类型声明里 `DOMPurify` 另有一个**纯类型**命名导出，规则把「默认导入的本地名 = 某个命名导出名」视为可能混淆；本地名错开即不命中。 |
| `src/hud/lib/markdown.ts:84`（原 `:78`） | —— | 该标识符在文件里的**唯一**使用点 `DOMPurify as unknown as Purifier` 同步改名为 `domPurify` | 别无他用。文件里其余 `DOMPurify` 字样全在注释里（指库名 / 实例概念），不是标识符，原样保留。 |

除此之外零改动：没有动 `getPurifier()` 的判定逻辑、缓存与回退路径，也没有动 R1 其余 17 条的处置。

**为什么这样是行为不变**：默认导入绑定的始终是模块的 `default` 导出，本地叫什么名字不改变它指向谁；`import/no-named-as-default` 关心的也只是本地名是否与某个命名导出重名。本轮没有换导入方式（仍是默认导入），只是换了一个不重名的本地标识符。

证据：

- 类型侧：`node_modules/dompurify/dist/purify.es.d.mts:441-443` —— `declare const _default: DOMPurify; export { _default as default };` + `export type { Config, DOMPurify, … };`。默认导出是值 `_default`；命名导出 `DOMPurify` 是 `interface`（`:212`），纯类型。`purify.cjs.d.ts:442-444` 同理。
- 运行时侧（本轮探针，`node` 直接读 worktree 解析到的 dompurify）：CJS 构建 `require('dompurify')` 得到 function，自有键 `version / removed / isSupported`，命名 `DOMPurify` 为 `undefined`；ESM 构建 `purify.es.mjs` 的导出名只有 `default`。两条构建里运行时都**没有**名为 `DOMPurify` 的导出 —— 所以 R1 不改成命名导入是对的，换别名才是可行解。
- `package.json` 的 `exports["."]`：`import` 条件 → `purify.es.d.mts` / `purify.es.mjs`，默认 → `purify.cjs.d.ts` / `purify.cjs.js`；本仓依赖声明 `dompurify ^3.4.17`。
- 顺带核对了保留下来的那行注释（Node 无 DOM 下默认导出 `isSupported=false` 且没有 `sanitize`）：`purify.cjs.js:1068-1071` 无 window 时 `isSupported = false` 直接返回，早于 `:2404` 才挂上的 `sanitize`；探针输出与之一致。

**名字为什么选 `domPurify`**：读出来就是「一个 DOMPurify 实例」，与本文件的用法（只取 `sanitize` / `isSupported`）对得上。没有用派单举例的 `createDOMPurify` —— 默认导出本身确实可调用（`(root?: WindowLike) => DOMPurify`，见 `purify.es.d.mts:216`），那个名字读起来像工厂函数，本文件并不这样用。`domPurify` 只与类型名 `DOMPurify` 差大小写，但本文件没有导入那个类型（自己定义了 `Purifier` 接口），文件内不存在混用。

### 改动前基线（其余 17 条仍清零、只剩这 1 条）

`HEAD=a26f993c`、未改动时（`21:14:10Z`–`21:14:32Z`）：

```
NODE_OPTIONS='--max-old-space-size=4096' npx eslint --max-warnings 0 -f unix src
…/worktree/src/hud/lib/markdown.ts:29:8: Using exported name 'DOMPurify' as identifier for default import. [Warning/import/no-named-as-default]

1 problem
ESLint found too many warnings (maximum: 0).
exit=1
```

全仓只有这 1 条 ⇒ R1 的其余 17 条在 R2 起点上是清零状态。

### 验证命令与真实输出（本轮，全部前台运行并等结果；`21:15:19Z`–`21:16:08Z`）

#### ① lint

```
NODE_OPTIONS='--max-old-space-size=4096' npx eslint --max-warnings 0 src && echo lint-clean
```

```
lint-clean
```

没有任何 problem 输出，链退出码 0。

#### ② typecheck

三条按派单顺序各跑一次、分别记录退出码（三者都是 0，等价于 `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` 退出 0）：

| 命令 | 退出码 | `error TS` 行数 |
| --- | --- | --- |
| `npm run typecheck` | 0 | 0 |
| `npm run typecheck:app` | 0 | 0 |
| `npm run typecheck:tests` | 0 | 0 |

#### ③ 定向测试

任务书给的 `npx jest src/hud/lib --runInBand` 如实跑了，结果是没有测试可跑：

```
No tests found, exiting with code 1
Pattern: src/hud/lib - 0 matches
exit=1
```

`src/hud/lib` 下只有 6 个源码文件、没有 `*.test.ts`。按任务书的办法找真正覆盖 `markdown.ts` 的测试：`grep -rl "lib/markdown" src --include=*.test.ts` → `src/hud/__tests__/markdown.test.ts`（唯一命中）。实际跑的是：

```
npx jest src/hud/__tests__/markdown.test.ts --runInBand
Test Suites: 1 passed, 1 total
Tests:       20 passed, 20 total
exit=0
```

这组测试对本次改动有判别力，不是陪跑：该文件声明 `@jest-environment jsdom`，GFM 渲染组（表格 / 列表 / h1 / `<a href>`）与 `javascript: 链接被剥掉 href`（断言 `<a>` 存在且 href 不含 `javascript:`）只有在 `getPurifier()` 经改名后的 `domPurify` 拿到**可用**的消毒器时才成立；拿不到时模块回退 `escapeHtml(text)`，不会产生任何标签。

额外（不在任务书清单内）：6 个 import 了 `lib/markdown` 的模块，各自的测试全部跑了一遍，确认依赖方没被带坏：

```
npx jest src/hud/__tests__/character-chat-drawer.test.ts src/hud/__tests__/command-panel.test.ts src/hud/__tests__/mission-confirm.test.ts src/hud/__tests__/session-panel.test.ts src/hud/__tests__/task-output-panel.test.ts --runInBand
Test Suites: 5 passed, 5 total
Tests:       179 passed, 179 total
exit=0

npx jest src/hud/components/reading-column/__tests__/reading-column.test.ts --runInBand
Test Suites: 1 passed, 1 total
Tests:       15 passed, 15 total
exit=0
```

对应关系：`chat-drawer.ts` ← `character-chat-drawer.test.ts`；`command-panel.ts` ← `command-panel.test.ts`；`mission-confirm.ts` ← `mission-confirm.test.ts`；`session-panel.ts`（只 import `MARKDOWN_CSS`）← `session-panel.test.ts`；`task-output-panel.ts` ← `task-output-panel.test.ts`；`reading-column.ts` ← `src/hud/components/reading-column/__tests__/reading-column.test.ts`。

#### ④ 空白检查

```
git diff --check                      → 无输出，exit 0
```

验证链跑完后 `git status --short` 只有 ` M src/hud/lib/markdown.ts`。

### 未验证项

- 未跑全量 Jest（任务书说由父会话负责）。
- 未在真实 Electron / vite 构建里跑过；改动的运行时证据 = jsdom 单测（20 条）+ Node 下的 dompurify 导出探针，不是打包产物。
- 一次通过率不预写。
- 没有开 PR、没有 push、没有 merge / rebase / amend；没有改 ESLint 配置、依赖、lockfile；没有 `eslint-disable`；没有写主检出与任何 `.long-run-agent`。

### 提交说明

- 本轮 1 个 commit：`src/hud/lib/markdown.ts` + 本报告的两处新增，message 含 `task_205`。
- 分支上共 3 个 commit：`1ba1f02b`（R1 WIP，Stratix 自动提交）→ `a26f993c`（R1 报告）→ 本轮。

先把状态画清楚：18 条全清、`lint-clean` 已打印；全量 Jest 与真实构建留给父会话。

## 父会话复核（寻迹，2026-12-07）

- 结论：**R1 未过、R2 一次通过**；质量返修 1 轮；越界 0；人工介入 0。通道是 OpenClaw（newapi/glm-5.4 · 砌墨），**不计入 Claude Code 弱模型基线**。
- R1 为什么没过（两半成因，如实记）：
  - **父会话 SPEC 自相矛盾**：允许「确认不了就不改」，却把门禁设成 `--max-warnings 0`。worker 查明 dompurify 的命名导出 `DOMPurify` 只是类型（TS2693），按 SPEC 不改，于是验收命令必然退出码 1。正解（默认导入换本地别名）不在 SPEC 的处置清单里 —— R2 SPEC 补上后一次改对。教训：**门禁必须与允许的处置一致；清单里要写全「改 / 不改 / 换写法」三条路**。
  - **OpenClaw 通道「回合结束即判交付」**：worker 把差分冒烟放到后台、结束回合等结果，adapter 视为 CLI 正常结束 ⇒ 进入交付：没有 worker 提交（`1ba1f02b` 是 Stratix 自动 WIP）、没有报告 ⇒ G2 `verification_failed`（04:59:44）；而网关侧会话继续跑，05:11 才补交报告提交 `a26f993c`。worker 报告里把它理解成「任务时限到的超时保存现场」—— 不对，是提前判交付。已立 task_273；之后 OpenClaw worker 的 SPEC 一律写明「回合结束 = 任务结束，命令前台跑完再收尾」。
- 逐文件看 diff（集成分支 `autopilot/task-205-eslint-baseline-final` = `origin/master 5be08f41` + `2af22bbe`，三个提交挤压成一个）：11 个源码文件 + 本报告，全部在授权写范围内。逐条处置核对：
  - 只删真正零引用的导入 / 类型（`verificationSummary`、`EMPTY_STATE_TAG`、`escapeHtml`、`STRAT_BUTTON_TAG`、`CharacterCardModel`、`ExpGainedDetail`；`ExpGainedDetail` 的再导出语句原样保留）；
  - `client.ts` 的 `success` 是属性省略惯用法的绑定，删不得 ⇒ 按仓库先例 `void success;`；`BackgroundAgentService` 的形参改名 `_options`（规则只对参数认 `_` 前缀，位置 / 默认值 / 类型不变）；
  - 四处 `import X from` → `import { X }`：`StratixIdGenerator.ts`、`AgentCheckpoint.ts` 的命名导出与默认导出是同一个绑定；`ws` 的 `require('ws').WebSocket === require('ws')`；
  - `sqlite-adapter.ts`：`fs-extra` 默认导入换成按名导入该文件实际用到的 **5 个**成员（基线只报了 3 条，另 2 个成员是 `import/namespace` 看不到的），运行时身份一致；
  - `markdown.ts`：默认导入换本地别名 `domPurify`（同一默认导出，1 处用法同步）；`character-growth-data.ts`：分组间补 1 个空行。
- 父会话实跑（集成分支，干净检出）：
  - `NODE_OPTIONS='--max-old-space-size=4096' npx eslint --max-warnings 0 src`：**rc=0、0 problems**（基线 `98636d88` 实测 1 error + 17 warnings，不是单子上写的 13 / 21）；
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`：三条 rc=0、0 条 TS 报错；
  - `git diff --check` rc=0；全量 Jest（并行）：**484 suites passed / 1 skipped（485），7513 tests passed / 19 skipped / 0 failed**，102.4s。
- **环境坑（本轮新踩）**：在 worktree 里挂 `src/node_modules/@stratix-rts/task-engine` 兼容符号链接时，`tsc` 正常，但 eslint 的 import 解析器会报 **16 条 `import/no-unresolved`（`@stratix-rts/task-engine`）假红**。自动驾驶检出的共享 `node_modules` 已跟着 master 重建包产物（`58a00815` 起），之后**不要再挂这个链接**，除非某分支又改了包的公共 API。
- worker 的补充证据（父会话抽查结论）：对没有测试的 5 个文件做了改前 / 改后差分冒烟 —— 两遍观测 JSON 逐字节一致（16251 字节，同一 sha256）；`WebSocketOpenClawAdapter` 起真实 `ws` 服务器连通并发帧。冒烟脚本是一次性文件（`/tmp`），不入库。
- 未验证项与兜底：`import { WebSocket } from 'ws'` 在 Electron / vite 打包产物里的运行时没在本机跑 —— 由 PR 的 CI（`npm run build` + `npm run build:electron`）与专用实例重启（tsx 运行时加载该适配器）兜底，结果回填在 PR。
