# referenceFiles · S1 实现报告 · 入参 + core 契约 + 零副作用校验（mission_1796617749404_46 · task_1797010370308_16）

## 0. 元信息

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797010370308_16/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797010370308_16
```

- **模型标识（自报）**：`MiniMax-M3.1-Flash`
  —— 依据：本次会话环境变量 `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`（会话启动时由 harness 注入）。
  **未**从上游响应体回读到模型 id，也**未**二次调 provider 的 status 接口；派单文本里的族别描述不算数。
- **Node 版本**：

  ```
  $ node -v
  v23.11.1
  ```

  （每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；宿主默认 PATH 上的 node 是 v24.22.1，本单一律用仓库钉的 23.11.1。）

- **基线提交**：`5faf01d3`（本分支起点 = `origin/master`）。
- **唯一事实依据**：`reports/weak-model/mission_46_reference_files_s0_evidence.md`（S0 取证，589 行，在 `77268e39`）。
  ⚠️ **该报告在本 worktree 里不存在**（S0 落在另一条分支上）—— 本单开工时用 `git show 77268e39:reports/weak-model/mission_46_reference_files_s0_evidence.md` 取出通读，未改动它。
- **本单纪律**：未 push、未开 PR、未 merge、未 rebase、未 amend；未派单、未调用任何运行中实例的 MCP、未打开任何运行中实例的数据目录；未联网。

---

## 1. 交付内容与锚点（提交后的行号）

| 项 | 文件 | 行号 | 事实 |
| --- | --- | --- | --- |
| core 契约 | `src/core/types.ts` | `2028` | `HudCommand.task.assign` 变体加可选 `referenceFiles?: readonly string[]`（带契约注释：派单前校验、零副作用拒收、只接受允许目录内的现存图片） |
| 任务快照类型 | `packages/task-engine/src/types.ts` | `106` | `CharacterTask.referenceFiles?: readonly string[]`（与 `workspace?` 同型） |
| 快照构造 | `packages/task-engine/src/task-machine.ts` | `99` / `131` | `createQueuedTask` 入参一处、返回一处（`...(input.referenceFiles !== undefined ? { referenceFiles } : {})`） |
| core manager | `src/core/task/manager.ts` | `195` / `342` / `434` / `531` | `assignTask` 接口声明 + 实现入参各一处；两处 `createQueuedTask` 调用透传各一处（派单式 / 拉取式） |
| MCP 工具面 · 常量 | `src/stratix-gateway/mcp/tools/task.ts` | `111` / `112` / `113` | `MAX_REFERENCE_FILES = 8` / `MAX_REFERENCE_FILE_BYTES = 10MB` / `MAX_REFERENCE_FILES_TOTAL_BYTES = 50MB`（单一来源，导出） |
| MCP 工具面 · schema | `src/stratix-gateway/mcp/tools/task.ts` | `296` | `inputSchema.properties.referenceFiles`（`type: 'array'`、`items: { type: 'string', minLength: 1 }`，与 `title` 平级；`required` 不变） |
| MCP 工具面 · 校验块 | `src/stratix-gateway/mcp/tools/task.ts` | `475` | `// ── referenceFiles（参考图）：读取 + 形状校验 + 宿主端口校验（**零副作用**）──`（在 `dispatchCommand` 之前） |
| 端口声明 | `src/stratix-gateway/mcp/types.ts` | `362` / `379` / `500` | `TaskReferenceFileProbeResult` / `TaskReferenceFileProbe` / `McpHost.taskReferenceFiles?` |
| 端口挂载 | `src/stratix-gateway/mcp/context.ts` | `105` / `264` / `298` | `CoreMcpHostOptions.taskReferenceFiles?` / 取值 / 条件挂载（没给就不挂这个键） |
| node 实现 | `src/app/services/task-reference-files-node.ts` | `69` | `createNodeTaskReferenceFileProbe(options)` 工厂；校验七件齐 |
| 组合根接线 | `src/stratix-gateway/index.ts` | `511` / `551` / `587` | 造 probe（dataDir 用现成的）并注入公共端点与副驾端点两个 host |

### 与 S0 报告的锚点漂移

S0 的基线是 `0a567e2e`，本单开工时已是 `5faf01d3`（多了一次 D15 记忆层笔记的 merge）。**S0 列的锚点行号全部有漂移**，逐项对比如下（漂移方向均为「行号变大」，无内容删改）：

| S0 锚点 | S0 行号 | 本单实际行号 | 漂移 |
| --- | --- | --- | --- |
| `src/core/types.ts` task.assign 变体起点 | `2000` | `2000`（变体起点未动）→ 新字段落在 `2028` | 变体起点不变，新增字段把 `createMission` 往后挤 |
| `packages/task-engine/src/types.ts` `CharacterTask.workspace?` | `:98` | `105`（`referenceFiles` 落在此处） | +7 |
| `packages/task-engine/src/task-machine.ts` `createQueuedTask` 入参 | `:90` | `99` | +9 |
| `src/core/task/manager.ts` `assignTask` 入参 | `:328` | `342` | +14 |
| `src/core/task/manager.ts` 两处 `createQueuedTask` 调用 | `:419` / `:515` | `434` / `531` | +15 / +16 |
| `src/stratix-gateway/mcp/tools/task.ts` `title` schema | `:252` | `252`（未动） | 0 |
| `src/stratix-gateway/mcp/tools/task.ts` `title` 校验块 | `:401-428` | `446-471` | +45 |
| `src/stratix-gateway/mcp/tools/task.ts` `dispatchCommand` | `:542` | `588` | +46 |
| `src/stratix-gateway/mcp/types.ts` `contextFile` 端口 | `:442` | `475` 附近 | +33 |
| `src/stratix-gateway/mcp/context.ts` 条件挂载 | `:253` / `:283` | `264` / `298` | +11 / +15 |
| `src/stratix-gateway/index.ts` 组合根注入 | `:253` | `551` / `587` | 组合根比 S0 记的长（多出 boot 段），行号整体后移 |

S0 的**事实结论**（零 fs import 的硬约束、realpath+二次包含先例、`invalid_arguments` 复用口径、port 纪律）全部成立，本单按其执行。

---

## 2. 实现要点（口径与理由）

### 2.1 入参面

- `referenceFiles` 是**可选**顶层数组，位置与 `title` 平级；`required` 不变（`['character','prompt','workspace','allowedPaths','verificationCommands']`）；`additionalProperties: false` 不变。
- 缺省时**派单命令连键都不带**（`...(referenceFiles !== undefined ? { referenceFiles } : {})`）—— 命令形状与旧版逐字不变（用例钉住）。
- 校验块位置：`title` 校验块之后、`dispatchCommand` 之前 ⇒ 任何不合法都在建单前拒（零副作用）。

### 2.2 校验七件（node 实现，`src/app/services/task-reference-files-node.ts`）

按派单口径逐条：绝对路径 → `lstat`（不跟随软链，判链接）→ `fs.realpathSync` → 与两个允许目录判**包含**（允许目录也 realpath 之后比）→ `stat` 判 `isFile` → 扩展名白名单（png/jpg/jpeg/webp）→ 单文件 ≤ 10 MB → 合计 ≤ 50 MB。

- 允许目录只有 `<dataDir>/task-artifacts/` 与 `<dataDir>/textures/` 两处（父会话拍板的口径），realpath 之后判包含（照 `atlas-project-contract-node.ts:43-46` 的先例）。
- 允许目录用 **dataDir** 口径（`resolveRuntimePaths` 的 dataDir），**没有**照抄 `api/routes/texture.ts:12` 的 `process.cwd()` 版本（S0 §1.5 指出的两处不一致）。
- 任一条不合法 ⇒ **整批拒**（部分通过 = 调用方以为图都带上了）。

### 2.3 错误码

全部复用 `invalid_arguments`（**不新增错误码**）：形状 / 条数 / 路径 / 目录 / 存在 / 类型 / 体积 / 端口缺失一律 `invalid_arguments`，hint 写清原因。
其中「宿主没接校验端口」也按父会话口径收紧为 `invalid_arguments`（文案「当前宿主不支持 referenceFiles」）—— 与「缺省 = internal_error」的旧口径不同是**有意收紧**：校验不了就不能安全派单（fail-closed），绝不「不校验就放行」。

### 2.4 层边界

- MCP 工具层仍**零 fs import**：文件校验全部走宿主端口 `host.taskReferenceFiles`（`src/stratix-gateway/mcp/types.ts` 声明，照 `contextFile` 的注释风格）。
- node 实现对 `mcp/types.ts` 的引用是**纯类型 import**（编译期擦除）⇒ app 层不产生对 gateway 的运行期依赖。

---

## 3. 验收（退出码与 jest `Tests:` 行）

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm run typecheck` | `0` | — |
| `npm run typecheck:app` | `0` | — |
| `npm run typecheck:tests` | `0` | — |
| `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts --runInBand` | `0` | `Tests: 76 passed, 76 total`（本单新增 9 条，既有 67 条逐字照旧通过） |
| `npx jest src/core/__tests__ --runInBand` | `0` | `Test Suites: 44 passed, 44 total` / `Tests: 958 passed, 958 total`（本单新增 6 条） |
| `npx jest src/app/__tests__/task-reference-files-node.test.ts --runInBand` | `0` | `Tests: 16 passed, 16 total` |
| `npx jest src/stratix-gateway/mcp/__tests__ --runInBand`（回归） | `0` | `Test Suites: 34 passed, 34 total` / `Tests: 766 passed, 766 total` |
| `npx jest src/architecture --runInBand`（回归） | `0` | `Test Suites: 5 passed, 5 total` / `Tests: 31 passed, 31 total` |
| `npx jest --config packages/task-engine/jest.config.cjs`（回归） | `0` | `Test Suites: 7 passed, 7 total` / `Tests: 97 passed, 97 total` |
| `npx eslint --cache <9 个改动实现文件>` | `0` | 无输出（**未**把 `__tests__/` 列进命令） |
| `git diff --check` | `0` | 无输出 |

三件套的联合跑（`task.test.ts` + core 新用例 + node 新用例）：`Test Suites: 3 passed, 3 total` / `Tests: 98 passed, 98 total`。

---

## 4. 用例清单

**`src/stratix-gateway/mcp/__tests__/task.test.ts`（新增 describe，9 条）**
1. 缺省零变化钉子：派单命令**没有** `referenceFiles` 键，落库快照上也没有；
2. 合法路径：派单命令带上**归一后**（realpath）的 `referenceFiles`；
3. 形状不合法（非数组 / 显式 null / 空数组 / 元素非字符串 / 元素空串）→ `invalid_arguments`，零派单、零建单；
4. 超条数上限 → `invalid_arguments`，零副作用；
5. 路径不合法五档（相对路径 / 不存在 / 目录外 / 非图片扩展名 / 软链逃逸）→ `invalid_arguments`，零副作用；
6. 端口缺失 → `invalid_arguments`「当前宿主不支持 referenceFiles」（fail-closed）；
7. 端口返回失败 → `invalid_arguments` 并透出原因；
8. 经真实 MCP 分发路径（统一 schema 门 → handler）同样拒收；
9. `inputSchema` 形状断言（可选数组、`required` 里没有它）。

同文件既有 67 条用例逐字照旧通过（回归零漂移）。

**`src/core/__tests__/task-reference-files.test.ts`（新建，6 条）**
`createQueuedTask` 给了 / 不给（键不存在）；`manager.assignTask` 给了 / 不给（键不存在）；空数组原样带过；拉取式（`source:'pull'`）分支同样带过。

**`src/app/__tests__/task-reference-files-node.test.ts`（新建，16 条）**
放行四档（两处允许目录、四种扩展名）；拒收九档（相对路径 / 不存在 / 目录外 / 软链逃逸 / 非图片扩展名 / 子目录 / 单文件超体积 / 合计超体积 / 空数组 / 一条不合法整批拒）；上限值单一来源断言。

---

## 5. 偏差 / 拿不准的

### 5.1 【本单未做，按 S1 口径留给 S2】派单命令 → 任务快照的**运行时**那一跳没接

`src/core/runtime.ts` 的 `case 'task.assign'`（当前 `:843` 一带）把 `HudCommand` 的字段逐个映射进 `task.assignTask({...})` ——
**本单没有把 `referenceFiles` 加进那张映射表**。

- **为什么不加**：`src/core/runtime.ts` **不在本单的写范围**（G1 白名单里没有它），而派单信封明确写「本单不做：透传链 / adapter `--file` / SpawnOptions（那是 S2）」。这一跳正是**透传链**上的第一跳（命令 → 快照），故归 S2。
- **S1 已经落地的部分**：`HudCommand.task.assign` 的契约字段（`src/core/types.ts:2028`）、`CharacterTask` 的快照字段（`packages/task-engine/src/types.ts:106`）、`createQueuedTask` 的入参与返回（`task-machine.ts:99` / `:131`）、`manager.assignTask` 的入参与两处 `createQueuedTask` 透传（`manager.ts:195` / `:342` / `:434` / `:531`）—— 派单信封 §1.2 点名的四项都在。
- **现状的效果**：MCP 派单命令**带得上**归一后的 `referenceFiles`（用例钉住），但它**落不进任务快照**（runtime 那张映射表不转发它）。
- **给 S2 的一句话**：在 `src/core/runtime.ts` 的 `case 'task.assign'` 映射里加一行 `referenceFiles: command.referenceFiles,` 即可接上（core 用例 `src/core/__tests__/task-reference-files.test.ts` 已把 manager 那一段钉住，只差这一跳）。

### 5.2 【措辞澄清，非行为偏差】上限常量的单一来源在 `src/stratix-gateway/mcp/tools/task.ts`，但体积上限由 node 实现执行

派单口径写「常量单一来源放 `src/stratix-gateway/mcp/tools/task.ts`（照 `GOAL_TITLE_MAX` 先例：值放实现处，测试钉住）」。本单照办：

- 三个常量**都**定义并导出在 `src/stratix-gateway/mcp/tools/task.ts:111-113`（`MAX_REFERENCE_FILES` / `MAX_REFERENCE_FILE_BYTES` / `MAX_REFERENCE_FILES_TOTAL_BYTES`），全仓**只有这一处**定义（`grep -n "MAX_REFERENCE_FILE" src/ packages/` 只命中定义处与消费处）。
- 体积上限的**执行点**在 node 实现（它要读 `stat.size`）。为避免 app 层反向 import gateway 的**运行期**依赖（layering 反转），node 实现的工厂把两条体积上限作为**必填入参**收（`NodeTaskReferenceFileProbeOptions`），由组合根 `src/stratix-gateway/index.ts:511` 从 `mcp/tools/task.ts` 取值注入 —— 数值仍是同一份常量，且 app → gateway 无运行期 import。
- 为什么不把常量放进 app 再让 gateway 反向 import：MCP 工具层零 fs import 的纪律会被破坏（`tools/task.ts` 一 import node 实现就把 `fs` 拉进协议层的依赖图）。这一条取的是「值放实现处 + 不复制数值 + 不反转层」三条都成立的解法。
- **拿不准的**：若父会话要求「常量物理上住在 `tools/task.ts` 且 node 实现直接 import 它」，那会引入 app → gateway 的运行期依赖（`app/services/task-reference-files-node.ts` → `stratix-gateway/mcp/tools/task`）。本单选了不这么做，理由如上；改动面是 1 行 import + 去掉工厂入参。

### 5.3 【小偏差】允许目录由组合根按 `dataDir` 派生，而非 node 实现自己解析 dataDir

派单口径说「允许目录的解析照 `runtime-paths.ts` 的 dataDir 口径」。本单实现为：组合根把现成的 `dataDir` 传进工厂，node 实现从它派生 `task-artifacts/` 与 `textures/`。
`resolveRuntimePaths()` 本身在组合根（`src/stratix-gateway/index.ts:225`）已经调过一次，本单**没有**第二次调 —— 同一份 dataDir，不会出现两处口径。

### 5.4 【环境事实，非代码偏差】worktree 的 `node_modules` 原是软链到主检出，`@stratix-rts/task-engine` 解析到别家陈旧 dist

开工时 `node_modules` 是指向主检出 `node_modules` 的软链，其中的 `@stratix-rts/task-engine` 又指向**主检出**的 `packages/task-engine` ⇒ `tsc` 读到的是别家的陈旧 `dist`，新增字段报 `TS2353`（本次踩到了，已修）。
**处置**：把本 worktree 的 `node_modules` 改成本地目录（顶层条目逐个软链到主检出同一份），并把 `@stratix-rts/task-engine` 指向**本 worktree** 的 `packages/task-engine`；随后 `npm run build:task-engine` 重建。改动只落在未跟踪的 `node_modules`（`.gitignore:5` 已忽略），**未触碰主检出的任何文件**，`git status` 干净。
**给验收方**：在本 worktree 跑 typecheck 前请确认 `readlink -f node_modules/@stratix-rts/task-engine` 指向本 worktree 的 `packages/task-engine`，否则会读到别家的陈旧 dist。

### 5.5 其它

- **回执 / 登记项 / 信封 / MCP-SPEC 文档**：按派单口径归 S3，本单**未动**（回执里没有 `reference_files` 段）。
- **adapter `--file` / SpawnOptions**：归 S2，本单**未动**。
- **错误码目录**：未新增错误码 ⇒ `MCP_ERROR_CATALOG`（`envelope.ts`）与 `McpErrorCode` 并集（`types.ts:188-323`）**一字未改**，`registry.test.ts` 的排序钉子不受影响。
- **工具件数**：`registry.size` 的全局断言（`character-edit.test.ts:280`）未受影响 —— 本单只加**参数**，不加工具。

---

## 6. 提交

```
feat(task): stratix_task_assign 增 referenceFiles 入参 —— core 契约 + 宿主端口校验，派单前零副作用拒收（mission_1796617749404_46 · S1）
```

改动文件（9 改 3 增 1 报告，`git diff --cached --stat`）：

```
 packages/task-engine/src/task-machine.ts                        |  10 +
 packages/task-engine/src/types.ts                               |   8 +
 reports/weak-model/mission_46_reference_files_s1.md             | 201 +++++++++++++++++
 src/app/__tests__/task-reference-files-node.test.ts             | 196 +++++++++++++++++
 src/app/services/task-reference-files-node.ts                   | 146 +++++++++++++
 src/core/__tests__/task-reference-files.test.ts                 |  95 ++++++++
 src/core/task/manager.ts                                        |  16 ++
 src/core/types.ts                                               |  12 ++
 src/stratix-gateway/index.ts                                    |  17 ++
 src/stratix-gateway/mcp/__tests__/task.test.ts                  | 240 ++++++++++++++++++-
 src/stratix-gateway/mcp/context.ts                              |  13 +-
 src/stratix-gateway/mcp/tools/task.ts                           |  87 ++++++++-
 src/stratix-gateway/mcp/types.ts                                |  40 +++++
 13 files changed, 1076 insertions(+), 5 deletions(-)
```
