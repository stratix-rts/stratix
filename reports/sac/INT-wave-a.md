# INT · SAC 批次 1 wave-a 集成报告

> SAC 批次 1 · 集成任务 INT ｜ 分支 `sac/wave-a`（基线 origin/master `a950f387`）｜ worktree `/home/hotjp/Work/stratix-sac-int`
> 被测提交：`18ae460a`（五条门禁在它上面跑；本报告在它之后单独提交，只多这一个 Markdown 文件）
> 时间：2026-12-10 06:08 开工，07:04 写完本报告（Asia/Shanghai）｜ 运行时 Node `v23.11.1`｜ 合同：`specs/COMMON.md` + 集成任务书
> 铁律：没有切分支、没有 push / PR / merge 进 master；只动了 `/home/hotjp/Work/stratix-sac-int`（另外两个检出连 `git status` 都没跑）；CPU 密集命令全部经 `cpu-lock.sh` 串行，每次跑完都没有残留进程

## 0. 结论

1. **五条分支按序合入**：A3 → A2 → A0 → B06a → A1，逐条 `git merge --no-ff`，五个合并提交依次是 `1e7e7f50` / `7631556d` / `34098325` / `b0f125a4` / `70bfc63b`。每合一条都是「解冲突 → 核对 → 提交」，之后才合下一条；提交前实际跑了什么见 §3 开头的表（合并 1 之后只跑了 typecheck ×3）。五条分支的头与任务书一致（A1 取分支当前头 `2b3ff0be`），合并时与写本报告时各核对一次，都没有变过。
2. **五条门禁在 `18ae460a` 上全绿**（§6 是真实输出尾部）：typecheck ×3 = 0 / 0 / 0；eslint 51 个文件 0 错 0 警；定向 jest 六条全过（A1 831 条、A2 655 条、A3 614 条、A0 730 条、B06a 842 条、architecture 31 条）；全量 jest 569 套 9631 条 0 失败（19 条 skipped，与基线相同）；`git diff --check origin/master..HEAD` 无输出。
3. **合并之外只多三个提交，源码零改动**：`e7a49b60`（B06a 交接的文档一行）、`18ae460a`（MCP-SPEC 附录 A 表尾的次序对齐错误码目录）、本报告。
4. **为过门禁动了两个测试文件**（§5）：A3 的 `scope-guard.test.ts`、A2 的 `dispatch-policy.test.ts`。没有删用例、没有 `.skip`、没有放宽断言；A3 原有的断言逐条保留，另加一条组合用例。
5. **留给评审 10 条疑点**（§8）。最要紧的三条都不是合并能定的事，集成没有硬改：① 作用域令牌在集成后的代码里**没有签发点**；② A0 的词表 / 引用计数与 A1 的入队校验口**没有接线**；③ MCP-SPEC §3.1「不新增持久化表」与批次新增的文件型持久化面。

## 1. 合并顺序与提交

| 序 | 切片 | 分支 | 合入的头 | 合并提交 | 第一父 | 两边都动过的文件 | 有冲突的 |
|----|------|------|----------|----------|--------|------------------|----------|
| 1 | A3 · 作用域令牌 | `autopilot/sac-a3-scope-token` | `26a2fe30` | `1e7e7f50` | `a950f387` | 0 | 0 |
| 2 | A2 · 调度策略 | `autopilot/sac-a2-dispatch-policy` | `a231349b` | `7631556d` | `1e7e7f50` | 7 | 5 |
| 3 | A0 · 标签与能力 | `autopilot/sac-a0-labels-capability` | `2d7dd705` | `34098325` | `7631556d` | 9 | 9 |
| 4 | B06a · OpenClaw exec | `autopilot/sac-b6-openclaw-exec` | `eecd7200` | `b0f125a4` | `34098325` | 0 | 0 |
| 5 | A1 · 入队与认领 | `autopilot/sac-a1-enqueue-claim` | `2b3ff0be` | `70bfc63b` | `b0f125a4` | 10 | 8 |
| — | 集成 · 文档一行 | — | — | `e7a49b60` | `70bfc63b` | — | — |
| — | 集成 · 附录 A 表序 | — | — | `18ae460a` | `e7a49b60` | — | — |

- 「两边都动过的文件」= 相对合并基，第一父一侧与分支一侧都改过的文件。
- 「有冲突的」= 把该文件的三个版本（第一父 / 合并基 / 分支）用 `git merge-file --diff3` 在 `/tmp` 里重放一遍，冲突块数大于 0 的（不动工作区；结果与合并当时的记录一致）。
- 五个合并提交的第二父就是各分支的头，到写本报告时五个分支的头都没有再动过；`origin/master` 仍是 `a950f387`。
- 相对基线一共 103 个文件改动（+24053 / −121）：测试与夹具 45 个文件（+11967）、源码与脚本 52 个（+10159）、docs 2 个（+779）、切片报告 4 个（+1148，本报告是第 5 份）。按目录：`src/core` 34、`src/app` 31、`src/stratix-gateway` 26、`packages/task-engine` 3、`src/stratix-database` 1、`src/world` 1、`scripts` 1、`docs` 2、`reports/sac` 4。

## 2. 解冲突的原则

1. **两边都是追加的都留**，先后按合并顺序（先合的在前）。不删任何一边的功能，不改各切片的语义。
2. **件数 / 版本号 / 节号 / 排序位按合并后的实际值改。** 三条加工具的分支（A2 / A0 / A1）在各自分支上**都把自己编号成 v1.26、§2.26 起**，所以每合一条都要给后合的那条让号（§4）。
3. **错误码目录、联合类型、附录 A 表三处同序**：其它切片的码一律排在 `internal_error` 之前，`task_scope_violation` 紧跟其后、保持末位。这是 A3 的 `registry.test.ts` 钉住的（那条测试没改）。
4. **MCP-SPEC 的新条目区不逐块取「两边都要」。** 两条分支都在 §2.25 之后插新节时，git 会按「inputSchema 抬头 / json 括号」这些形同实异的行把冲突切成交错小块，逐块「两边都要」会把两份 schema 拼进同一个代码块。改成整区重建：公共前缀 + 先合分支的整区 + 后合分支的整区 + 基线收尾 + 公共后缀，一条内容不丢。
5. **每合完一条做三件核对**（都以代码为准，不凭印象）：注册表件数与 `tools/list` 位次（`registry.test.ts` / `transport.test.ts` / `character-edit.test.ts`）；错误码目录 ↔ 联合类型 ↔ 附录 A；MCP-SPEC 新节 ↔ 代码的 inputSchema / description / 错误码（§6 末尾）。

## 3. 每个冲突文件怎么解的

路径省略公共前缀 `src/stratix-gateway/`。

每条合并提交之前实际跑过的（按会话记录核对，都经 `cpu-lock` 串行）：

| 合并 | 提交前跑的 | 第一次的结果 |
|------|-----------|-------------|
| 1 · A3 | typecheck ×3 | 0 / 0 / 0。**没有跑定向 jest** —— 无冲突，A3 原样落在基线上 |
| 2 · A2 | typecheck ×3；`npx jest src/stratix-gateway/mcp src/architecture --runInBand` | 定向 jest 红 1 条（472 条里）→ 改的是源码的解法（§3.2），没动测试 → 重跑 472 条全过，typecheck ×3 仍是 0 |
| 3 · A0 | typecheck ×3；A0 的 SPEC 点名的定向 jest | 定向 jest 红：2 套 16 条 → 改两个测试文件（§5.1、§5.2）→ 重跑全过，typecheck ×3 仍是 0 |
| 4 · B06a | typecheck ×3；B06a 报告的定向 jest | 全过（当时 50 套 840 条）；typecheck ×3 = 0 |
| 5 · A1 | typecheck ×3；五个切片的定向合跑 | 定向 jest 红：`scope-guard.test.ts` → 改这一个测试文件（§5.3）→ 重跑全过，typecheck ×3 仍是 0 |

### 3.1 合并 1 · A3（`1e7e7f50`）—— 无冲突

- A3 是第一条，第一父就是基线；两边都动过的文件 0 个，A3 的 12 个文件原样进入。
- 这条合并提交用的是 git 默认的提交信息（没有冲突解法可写，也没有归属行）。当时没补，之后也没有 amend 去改它，保持原样。

### 3.2 合并 2 · A2（`7631556d`）—— 冲突 5 个文件

| 文件 | 冲突处 | 解法 |
|------|--------|------|
| `mcp/envelope.ts` | `MCP_ERROR_CATALOG` | A3 在 `internal_error` 之后追加 `task_scope_violation`，A2 在 `internal_error` 之前插 `dispatch_policy_invalid`。两枚都留：`… unsupported_kind → dispatch_policy_invalid → internal_error → task_scope_violation` |
| `mcp/types.ts` | `McpErrorCode`；`McpHost` | 联合类型与目录同序；`taskClaimCredentials`（A3）与 `dispatchPolicy`（A2）两个端口都留 |
| `mcp/context.ts` | `CoreMcpHostOptions`；`createCoreMcpHost` | 选项接口与透传两处都留（没给就不挂键） |
| `index.ts` | 组合根的声明 | 凭据实例（A3）与调度策略服务（A2）两段都留；两个端点各自挂上需要的端口 |
| `docs/MCP-SPEC.md` | 附录 A 的 `internal_error` 行 | 取 A2 的写法（是原文的超集），两行新错误码都留。版本号串行：A3 = v1.26、A2 = v1.27（A2 行内 9 处 v1.26 同步改），状态行 `Spec v1.27`；§5.5 是新 → 旧，A3 的 v1.26 行挪到 v1.27 之后 |

另有两个文件两边都动过、git 自动合并、没有手改：`mcp/server.ts`（A3 的守门入口 + A2 在 `DEFAULT_MCP_TOOLS` 末尾追加两件）、`mcp/__tests__/registry.test.ts`。

这条的定向 jest 提交前先红过 1 条：第一次解 `mcp/envelope.ts` 时把 A2 的码接在了 `task_scope_violation` 之后，而 A3 的 `registry.test.ts` 钉着「`task_scope_violation` 紧跟 `internal_error` 且是目录最后一枚」。按测试改回的是源码的解法（`envelope.ts` 的目录与 `types.ts` 的联合类型同序），测试没动；§2 原则 3 就是从这里来的。

### 3.3 合并 3 · A0（`34098325`）—— 冲突 9 个文件

- `mcp/server.ts`：`DEFAULT_MCP_TOOLS` 末尾在 A2 两件之后接 A0 三件（注释节号 §2.28 / §2.29 / §2.30）。
- `mcp/envelope.ts`：冲突块取已合入的一侧（`task_scope_violation`），A0 的 `unknown_label` / `capability_not_found` 两枚逐字插到 `internal_error` 之前。
- `mcp/types.ts`：`McpErrorCode` 同序；`McpHost` 追加 `labelStore` / `capabilityStore` / `countLabelReferences`。
- `mcp/context.ts`：选项接口与透传都留。
- `index.ts`：`labelStore` / `capabilityStore` 的声明排在 `dispatchPolicy` 之后；只挂在公共 `/mcp` 的 host 上（三件工具不在副驾白名单）。
- `mcp/__tests__/character-edit.test.ts`：`registry.size` 33 → 36（标题同改）。
- `mcp/__tests__/registry.test.ts`：标题「二十七件」→「三十六件」（这个标题在基线上就已经过期，合并 2 没动它，到这次才改成实际件数）；位次清单末尾追加三个名字。
- `mcp/__tests__/transport.test.ts`：注释里的件数；清单末尾追加三个名字。
- `docs/MCP-SPEC.md`：
  - 改号：A0 的 v1.26 → v1.28（16 处）；§2.26–§2.28 → §2.28–§2.30；第 32 / 33 / 34 位 → 第 34 / 35 / 36 位；状态行 `Spec v1.28`；目录行在 A2 两条链接后接 A0 三条。
  - §5.5：A0 行标 v1.28、排在 v1.27 之前；行内「既有三十一件 → 三十四件」改成「既有三十三件 → 三十六件」并补排序位。
  - §3.4：只读 / 写两条清单两边都留；A2 的「仅有的三件不走状态机」改成历史陈述「v1.27 时仅有的三件」，后接 A0 的「v1.28 起另有 … 同样不走状态机」整段（与 A0 自己改写既有句子「v1.17 时仅有的两件」的写法一致）。
  - §4.2：已占用域在 `dispatch_policy` 之后插入 `label` / `capability` / `worker` 三个域；动词登记 `set`（dispatch_policy）/ `define` / `set`（worker_profile）三段都留。
  - 附录 A：`internal_error` 行取已合入一侧的写法；A0 的两枚码行接在后面；A0 一侧那份基线原文的 `internal_error` 行去掉（重复）。
- 代码侧同步改号：A0 三件的 `order` 29.1 / 29.2 / 29.3 → 29.3 / 29.4 / 29.5（`mcp/tools/labels.ts`、`mcp/tools/capability.ts`；`labels.test.ts`、`capability.test.ts` 里对应的三处 `toBe`）。

### 3.4 合并 4 · B06a（`b0f125a4`）—— 无冲突

- 无冲突、无交集文件（B06a 只动 cli-transport 与 service 的 `task-execution.ts`，8 个文件），git 自动合并，内容零改动。
- 合并提交只补了提交说明与归属行（`--amend -F`；两个父提交 `34098325` / `eecd7200` 没变）。

### 3.5 合并 5 · A1（`70bfc63b`）—— 冲突 8 个文件

- `mcp/envelope.ts`：两边都留（A0 的三码之后接 A1 的四码）。逐行取「两边都要」时，已合入一侧最后一条（`capability_not_found`）的收尾 `},` 被公共行吃掉，手工补回。
- `mcp/types.ts`：导入改多行；`McpErrorCode` 按「A2 / A0 的三码 → A1 四码 → `internal_error` → `task_scope_violation`」重排并补注释抬头；`McpHost` 端口在 A0 三项之后接 A1 三项（`claimPullTask` / `heartbeatPullTask` / `labelValidator`）。
- `mcp/context.ts`：选项接口与透传都是 A0 三项之后接 A1 三项。
- `mcp/server.ts`：`DEFAULT_MCP_TOOLS` 末尾在 `workerProfileSetTool` 之后接 `taskEnqueueTool` / `taskClaimTool` / `taskHeartbeatTool`（§2.31 / §2.32 / §2.33）；三处注释「三十四件」→「三十九件」。
- `mcp/__tests__/character-edit.test.ts`：两边各写了件数（36 与 34）→ 39。
- `mcp/__tests__/registry.test.ts`、`transport.test.ts`：清单在 A0 三件之后接 A1 三件；标题 / 注释写「三十九件」。
- `docs/MCP-SPEC.md`：
  - 新条目区整区重建：公共前缀 1488 行 + 先合分支的整区 422 行 + A1 整区 265 行 + 基线收尾 `---` + 公共后缀 900 行。其余 8 个冲突块逐块处理：状态行、目录行、附录 A 取已合入一侧再手工并入 A1 的内容；§3.4、§4.2 两边都留。
  - 基线里 §2 与 §3 之间本就重复的一个 `---` 去掉一个；§2.30 与 §2.31 之间补回条目分隔 `---`。
  - 改号（只动 A1 新增的行）：v1.26 → v1.29（21 处 + 状态行）；§2.26 / §2.27 / §2.28 → §2.31 / §2.32 / §2.33（7 / 11 / 7 处）；排序位 28.4–28.6 → 29.6–29.8；第 32–34 位 → 第 37–39 位；演进记录里的「三十一件 → 三十四件」→「三十六件 → 三十九件」、「既有三十一件工具」→「既有三十六件工具」、「排序位 28.4–28.6 插在 `context_compact` 之后」→「排序位 29.6–29.8 插在 `worker_profile_set` 之后」、「失败信封带 `details` 的码从一码增到四码」→「新增三码」。
  - 目录行、§3.4 写工具清单、§4.2 域与动词、§5.5 行序（v1.29 / v1.28 / v1.27 / v1.26 / v1.25 …）、附录 A 表尾、`details` 来源段（基线段 → 「v1.28 起（调度代码化 A0）另有三处」→「`details` 的其它来源（v1.29 起）」）：都是手工把两边的内容并在一起的。
- 代码侧同步改号：`mcp/tools/pull.ts` 三处 `order` 28.4 / 28.5 / 28.6 → 29.6 / 29.7 / 29.8。

另有两个文件两边都动过、git 自动合并，逐段核对过内容：`index.ts`（A1 的 `pullClaims` = `claimPullTask` / `heartbeatPullTask`，公共与副驾两个 host 都挂；A0 的两个 store 仍只挂公共 host）、`service/task-execution.ts`（B06a 的 `resolveServiceAdapterOptions` 与 A1 的 `persistTaskStrict` 都在）。`mcp/copilot.ts` 只有 A1 动过（给副驾白名单加 `stratix_task_enqueue`），自动合并。

### 3.6 合并之后发现的次序问题（`18ae460a`）

附录 A 的错误码表在基线、A3、A2、A0 各自分支上都与错误码目录同序；合并后对不上了：三条分支的新码行在表里都接在 `internal_error` 之后，而代码目录里它们排在 `internal_error` 之前（原则 3）。另外 A1 自己的表里四枚码的先后也与它自己的目录不同。处理：只挪表尾 9 行的先后（`internal_error` 与 `task_scope_violation` 挪到最后，其余七枚按目录次序），行内容一字未改；挪完 27 行与目录逐项同序。

## 4. 编号重排对照

| 切片 | 工具 | 分支上的编号 | 集成分支上的编号 |
|------|------|--------------|------------------|
| A3 | 不加工具（§4.5 新增小节 + 附录 A 一枚码） | v1.26（状态行没动，仍写 v1.25） | v1.26，不变 |
| A2 | `stratix_dispatch_policy_get` / `_set` | v1.26 ｜ §2.26 / §2.27 ｜ 排序位 29.1 / 29.2 ｜ 第 32、33 位 | **v1.27**；节号、排序位、位次都不变 |
| A0 | `stratix_label_define` / `stratix_capability_get` / `stratix_worker_profile_set` | v1.26 ｜ §2.26–§2.28 ｜ 29.1–29.3 ｜ 第 32–34 位 | **v1.28** ｜ **§2.28–§2.30** ｜ **29.3–29.5** ｜ **第 34–36 位** |
| B06a | 不动 MCP-SPEC | — | — |
| A1 | `stratix_task_enqueue` / `stratix_task_claim` / `stratix_task_heartbeat` | v1.26 ｜ §2.26–§2.28 ｜ 28.4–28.6 ｜ 第 32–34 位 | **v1.29** ｜ **§2.31–§2.33** ｜ **29.6–29.8** ｜ **第 37–39 位** |

- **件数**：基线 31 件 → 合 A2 后 33 → 合 A0 后 36 → 合 A1 后 39。A2 报告 §6 第 3 条点名的三处过期件数（`registry.test.ts` 标题、`transport.test.ts` 注释、`server.ts` 注释）都已改成实际件数。
- **A1 的排序位为什么变**：A1 原本占 28.4–28.6（插在 `stratix_context_compact` 的 28.3 之后）。A2 先合、占了这个位置，A1 顺延到 `stratix_worker_profile_set` 的 29.5 之后；不顺延的话 `tools/list` 会把 A1 的三件排到 A2 之前。
- **SQLite schema 版本不用串行**：只有 A1 升了（`TARGET_SCHEMA_VERSION` 18 → 19），其余四条没碰 `StratixDatabase.ts`。
- **切片报告原文没改**：`reports/sac/A0-labels-capability.md`、`A1-enqueue-claim.md` 里写的 v1.26 / §2.26–§2.28 是它们各自分支上的编号；读集成分支的 MCP-SPEC 时按本表换算。源码里的节号注释（`server.ts`、`registry.test.ts`、`types.ts`）已随集成后的编号改过。

## 5. 为过门禁改动的测试

只有合并之后才红的测试动了，共 2 个文件。合并 1、2、4 没有改任何测试（合并 2 的定向 jest 也红过，改的是源码解法，见 §3.2）；没有删用例、没有 `.skip`、没有放宽断言。后一句用脚本核对过（只读）：五条分支各自改过的测试文件共 52 个「分支 × 测试文件」组合，集成分支上每个文件的用例数都不少于它在各自分支上的；相对基线没有新增 `.skip` / `.only` / `xit`；相对基线只改过 3 个用例的标题（默认工具面的件数两处、schema 版本号一处），用例本身都在。

### 5.1 合并 3：`src/stratix-gateway/mcp/__tests__/scope-guard.test.ts`（A3 的）

- **症状**：A3 的夹具有一份「还没实现的工具」桩清单，其中有 `stratix_capability_get`。A0 合入后它是真工具，`rig()` 再挂一个同名桩 ⇒ `MCP 工具重名：stratix_capability_get`。
- **修法**：把这个名字从桩清单移出（它现在走真工具）；在「走的是真实工具」那条用例里补一段断言 —— 带作用域令牌调真 `stratix_capability_get` 会放行到真实 handler（夹具没接登记表 ⇒ `internal_error`，不是 `task_scope_violation`）。A3 原有的断言一条没改。

### 5.2 合并 3：`src/stratix-gateway/mcp/__tests__/dispatch-policy.test.ts`（A2 的）

- **症状**：「两件工具排在默认工具面末尾」用 `DEFAULT_MCP_TOOLS.slice(-2)` 取；A0 的三件追加在后，取到的是 A0 的工具。
- **修法**：改成按名字定位，钉的还是同一件事（紧跟 `stratix_context_compact`、两件相邻、先读后写），标题同改。位次本身另由 `registry.test.ts` 的清单钉着。

### 5.3 合并 5：`scope-guard.test.ts`（A3 的，第二次）

- **症状**：A1 的 `stratix_task_claim` / `stratix_task_heartbeat` 成了真工具，A3 夹具里的同名桩又撞「MCP 工具重名」。
- **修法**：夹具改成**桩顶替同名真工具**（`rig()` 先从 `DEFAULT_MCP_TOOLS` 里滤掉被桩顶替的名字，再挂桩），A3 的断言逐字不动；常量改名 `STUBBED_WHITELIST_TOOLS`，注释写清为什么还用桩（只有桩数得出调用次数）；「白名单里有、注册表里没有」那条用例的例子从 `stratix_task_heartbeat` 换成 `stratix_task_complete`（两处，意思不变）。
- **新增一条用例**「A3 的守门套在 A1 的真实工具上」（不用桩）：带作用域令牌时，`stratix_task_claim` 传 `{ claim: true }` 与 `{}` 都被拒（文案点明只许 `claim:false`），传 `{ claim: false, limit: 3 }` 放行到真实 handler（夹具没接执行环 ⇒ `internal_error`「认领口未接入本进程」）；`stratix_task_heartbeat` 续别人的任务被拒、续自己的放行；`stratix_task_enqueue` 不在白名单 ⇒ 被拒；全程零命令派发；缺口账本里 `task_scope_violation` 这一类的四笔依次是 claim / claim / heartbeat / enqueue。
- 写这条用例时确认的一件**既有行为**（不是集成引入的）：守门放行之后，工具自己返回的失败信封也会按它自己的码记进缺口账本（`src/stratix-gateway/mcp/server.ts:397`，`tools/call` 入口对失败信封一律 `recordGap`）。所以账本断言按码过滤，而不是断言账本里只有这四笔。

## 6. 五条门禁（真实输出尾部）

被测提交 `18ae460a`，工作区干净。全部经 `bash /home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh` 串行；每条 npm / npx 前 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，`node -v` = `v23.11.1`。此前在 `70bfc63b`（五个合并提交刚做完时）与 `e7a49b60` 上各完整跑过一遍，结果相同；`18ae460a` 与 `70bfc63b` 之间只差两个纯文档提交（`docs/AGENT-MATRIX.md` 加一行、MCP-SPEC 附录 A 表尾挪 9 行的先后）。

### 门禁 1 · `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`

```
> stratix@0.1.0 typecheck
> stratix@0.1.0 typecheck:app
> stratix@0.1.0 typecheck:tests
TYPECHECK_RC typecheck=0 app=0 tests=0
```

### 门禁 2 · `npx eslint <改动的源码文件>`（只列文件，没有列 `__tests__/`）

文件清单 = `git diff --name-only a950f387..HEAD` 里的脚本文件，去掉 `__tests__/`、`*.test.*`、`*.spec.*`、`reports/`、`docs/`。

```
ESLINT_FILES 51
ESLINT_RC=0
```

`-f json` 的结果：`51 个文件，error 0，warning 0`。

<details><summary>lint 的 51 个文件</summary>

```
packages/task-engine/src/task-machine.ts
packages/task-engine/src/types.ts
src/app/services/cli-transport/adapters/openclaw.ts
src/app/services/cli-transport/runtime.ts
src/app/services/cli-transport/transport.ts
src/app/services/dispatch-policy-service.ts
src/app/services/persistence/capability-store.ts
src/app/services/persistence/instance-loader-node.ts
src/app/services/persistence/label-store.ts
src/app/services/persistence/task-record-dao.ts
src/app/services/task-claim-credential.ts
src/app/services/task-service.ts
src/core/capability/index.ts
src/core/capability/match.ts
src/core/capability/modality.ts
src/core/capability/patch.ts
src/core/capability/registry.ts
src/core/capability/text.ts
src/core/capability/tier.ts
src/core/capability/types.ts
src/core/dispatch-policy/defaults.ts
src/core/dispatch-policy/diff.ts
src/core/dispatch-policy/index.ts
src/core/dispatch-policy/internal.ts
src/core/dispatch-policy/types.ts
src/core/dispatch-policy/validate.ts
src/core/labels/index.ts
src/core/labels/vocabulary.ts
src/core/runtime.ts
src/core/task/claim.ts
src/core/task/index.ts
src/core/task/manager.ts
src/core/task/wake-ticket.ts
src/core/types.ts
src/stratix-database/StratixDatabase.ts
src/stratix-gateway/index.ts
src/stratix-gateway/mcp/context.ts
src/stratix-gateway/mcp/copilot.ts
src/stratix-gateway/mcp/envelope.ts
src/stratix-gateway/mcp/scope-guard.ts
src/stratix-gateway/mcp/server.ts
src/stratix-gateway/mcp/tools/capability.ts
src/stratix-gateway/mcp/tools/dispatch-policy.ts
src/stratix-gateway/mcp/tools/labels.ts
src/stratix-gateway/mcp/tools/pull.ts
src/stratix-gateway/mcp/transport/http.ts
src/stratix-gateway/mcp/types.ts
src/stratix-gateway/service/storage.ts
src/stratix-gateway/service/stratix-service.ts
src/stratix-gateway/service/task-execution.ts
src/world/dev/main.ts
```

</details>

### 门禁 3 · 定向 jest（各 SPEC 点名）与 `npx jest src/architecture --runInBand`

```
[A1] rc=0 :: npx jest src/app/__tests__/task-service.test.ts src/core/task src/stratix-gateway/mcp src/architecture --runInBand
    Test Suites: 36 passed, 36 total
    Tests:       831 passed, 831 total
[A2] rc=0 :: npx jest src/core/dispatch-policy src/stratix-gateway/mcp src/architecture --runInBand
    Test Suites: 35 passed, 35 total
    Tests:       655 passed, 655 total
[A3] rc=0 :: npx jest src/stratix-gateway/mcp src/architecture --runInBand
    Test Suites: 32 passed, 32 total
    Tests:       614 passed, 614 total
[A0] rc=0 :: npx jest src/core/labels src/core/capability src/stratix-gateway/mcp src/architecture --runInBand
    Test Suites: 38 passed, 38 total
    Tests:       730 passed, 730 total
[B6] rc=0 :: npx jest src/app/__tests__/cli-transport src/stratix-gateway/service src/architecture --runInBand --ci
    Test Suites: 50 passed, 50 total
    Tests:       842 passed, 842 total
[ARCH] rc=0 :: npx jest src/architecture --runInBand
    Test Suites: 5 passed, 5 total
    Tests:       31 passed, 31 total
G3_RC=0
```

B06a 的 SPEC 写的路径 `src/stratix-gateway/service/cli-transport` 不存在（B06a 报告 §3 第 2 条已纠正）。这里跑的是 B06a 报告的门禁命令，它是 SPEC 的 `npx jest src/stratix-gateway/service --runInBand` 的超集（多了 cli-transport 的测试与 architecture）。A3 没有随代码提交的报告，它的定向命令取自 `specs/A3-scope-token.md`。

### 门禁 4 · 全量 `npx jest --maxWorkers=4`

```
Test Suites: 1 skipped, 569 passed, 569 of 570 total
Tests:       19 skipped, 9631 passed, 9650 total
Snapshots:   0 total
Time:        39.844 s
Ran all test suites.
JEST_RC=0 args=--maxWorkers=4
```

输出里以 `FAIL` 开头的行：0 条。

### 门禁 5 · `git -C /home/hotjp/Work/stratix-sac-int diff --check origin/master..HEAD`

```
$ git -C /home/hotjp/Work/stratix-sac-int diff --check origin/master..HEAD
（命令本身没有输出）

# 包装脚本记下的一行（gate5.log 原文；lines = 上面这条命令的输出行数）：
G5_RC=0 lines=0
```

### 附：规范 ↔ 代码的一致性核对（不是五条门禁之一，集成自己做的）

```
✓ §2.31 stratix_task_enqueue: inputSchema 与代码逐键一致（17 个入参）
  （代码里的键序，规范照抄即可）$: type , properties , required , additionalProperties
✓ §2.31 stratix_task_enqueue: description 15 行逐字一致
✓ §2.32 stratix_task_claim: inputSchema 与代码逐键一致（5 个入参）
  （代码里的键序，规范照抄即可）$: type , properties , additionalProperties
✓ §2.32 stratix_task_claim: description 15 行逐字一致
✓ §2.33 stratix_task_heartbeat: inputSchema 与代码逐键一致（1 个入参）
  （代码里的键序，规范照抄即可）$: type , properties , required , additionalProperties
✓ §2.33 stratix_task_heartbeat: description 7 行逐字一致
✓ §2.31 stratix_task_enqueue: 声明的 5 个错误码在附录 A 与小节错误表里都有行
✓ §2.32 stratix_task_claim: 声明的 7 个错误码在附录 A 与小节错误表里都有行
✓ §2.33 stratix_task_heartbeat: 声明的 4 个错误码在附录 A 与小节错误表里都有行
SPECCHECK_RC=0
```

- 上面是 A1 三节的 inputSchema / description / 错误码逐项核对（A1 交接的脚本，改成集成后的节号）。
- 清单齐备性（只读脚本 `/tmp/sac-int/tools/completeness.py`）：8 件新工具在目录、条目标题、§3.4、§4.2、§5.5 全都有；8 枚新错误码在附录 A、§5.5、`MCP_ERROR_CATALOG`、`McpErrorCode` 全都有；附录 A 27 行 = 目录 27 键 = 联合类型 27 个，三处逐项同序。**唯一缺项**：§3.1「写工具 → 落点」表里没有 A0 的 `stratix_label_define` 与 `stratix_worker_profile_set`（A0 分支上就没有，见 §8 第 4 条）。

## 7. 集成在合并之外加的提交（都是纯文档，源码零改动）

### 7.1 `e7a49b60`：`docs/AGENT-MATRIX.md` 补一行

B06a 报告 §9 第 2 条交接的事项：`STRATIX_OPENCLAW_EXEC` 开关只出现在源码与门禁脚本里，那张 T1 表不在 B06a 写范围。集成在既有 OpenClaw 行之后加了一行「OpenClaw（嵌入式 exec 形态，缺省关）」，内容逐条取自已合入的代码（`task-execution.ts` 的 `parseOpenclawExecSwitch`、`adapters/openclaw.ts` 文件头）与 B06a 报告：开关只认 `1`、缺省关；argv 拼法；一轮一会话、不能带 `sessionId` 续发；扁平 JSON 信封与退出码 2；`TMPDIR` 钉在数据目录；去掉开关即回网关路径；**未经真机实测**。没有测试读这个文件。

### 7.2 `18ae460a`：MCP-SPEC 附录 A 表尾的次序

见 §3.6。

## 8. 留给评审的疑点

按要紧程度排。前七条是切片之间的空档或需要批次层面裁决的事，集成没有硬改（接任何一条都是行为改动，且不在任何单个切片的合同里）。

1. **作用域令牌没有签发点（A3 × A1）。** `issueTaskClaimCredential` / `revokeTaskClaimCredential` 只有定义（`src/app/services/task-claim-credential.ts`：接口声明在 `:120` / `:124`，实现在 `:338` / `:434`），生产代码零调用；A1 的认领回执 `scope_token` 恒为 `null`（`src/app/services/task-service.ts:2585`，类型就是 `null`，`:1899`）。两边都写着由别的切片来接（`src/app/services/task-service.ts:1898` 写「由另一切片接」，`src/app/services/task-claim-credential.ts:19` 写「由后续切片接」）。集成后的实际行为：scope guard 已经生效，但没有任何路径签发令牌 ⇒ 所有调用实际上都是不带令牌的 legacy 主体，worker 拿不到令牌，也就不会被限定在自己认领的那一个任务里。`src/stratix-gateway/mcp/types.ts:414-415` 的注释（「认领处经 issueTaskClaimCredential 签发；收尾处经 revokeTaskClaimCredential 吊销」）描述的是打算中的接线，现在并不存在。要接得改 A1 的回执类型与认领流程，请评审定归属。

2. **入队的标签校验没接线，且两边错误码口径不同（A0 × A1）。** `stratix_task_enqueue` 现在只查标签的形状：`host.labelValidator` 没有任何地方挂（`src/stratix-gateway/index.ts:431` 的公共 host 与 `:451` 的副驾 host 都没传；A0 侧现成的校验函数是 `validateLabels`，`src/core/labels/vocabulary.ts:141`）。A0 的词表就在同一个组合根里（`labelStore`），所以现在入队可以带词表里没有的标签，而 A0 的 `stratix_worker_profile_set` 会拒同样的标签 —— 两件工具对「什么是合法标签」的口径不一致。错误码也不同：A1 的工具挂了校验口之后报 `invalid_arguments`（`src/stratix-gateway/mcp/tools/pull.ts:100-104`），A0 为同一件事单列了 `unknown_label`（带 `details.unknown`）；A0 报告 §8 第 3 条给的接法是翻成 `unknown_label`。要不要接、接了报哪个码，请评审定。

3. **标签引用计数没接线（A0 × A1）。** `host.countLabelReferences` 没挂，工具用的是恒回 0 的缺省实现；A1 合入后任务记录已带 `labels`（`packages/task-engine/src/types.ts:107`），所以现在 `stratix_label_define` 移除标签不看引用，会留下悬空引用。「有引用的标签不能移除」目前不是已生效的保证。`src/stratix-gateway/index.ts:426-428` 的注释（「任务字段（A1）接上之前没有真实计数可查」）在集成后已经过期。

4. **MCP-SPEC §3.1「MCP 不新增持久化表」与批次的文件型持久化面（批次层面）。** A0 报告 §8 第 5 条按各切片 SPEC 数出批次 1 新增五个文件型持久化面，组合根里能看到的是：A3 `task-claim-credentials.json`、A2 `dispatch-policy.json` 与审计账本 `dispatch-policy-audit.jsonl`、A0 `label-vocabulary.json` 与 `capability-registry.json`。它们不是 SQLite 表，字面上不违反那句话，但与同一节的「MCP 不持有自己的真相源」有张力。同节的「写工具 → 落点」表里，A2 与 A1 都给自己的写工具加了行，A0 没加（`stratix_label_define` → `core/labels/vocabulary.ts` 的纯函数 + `label-store.ts`；`stratix_worker_profile_set` → `core/capability/patch.ts` + `capability-store.ts`）。这句话怎么改口、两行要不要补，集成没动。

5. **副驾端点的白名单与数据面（A0 / A2 × A1）。** A1 把 `stratix_task_enqueue` 加进了副驾白名单（`src/stratix-gateway/mcp/copilot.ts:53`；白名单全文在 `:19-54`），A0 三件与 A2 两件不在；`copilotMcpHost`（`src/stratix-gateway/index.ts:451`）也没挂 `labelStore` / `capabilityStore` / `dispatchPolicy`，即便开了白名单也只会报 `internal_error`。A0 报告 §8 第 1 条说 `DESIGN.md:212-214` 把 A0 三件列为副驾工具，并建议借 A1 改白名单的机会一并处理；A1 的 SPEC 只要求加 `enqueue`，所以没一并处理。集成复核了这一条：`/home/hotjp/.openclaw/workspace/research/designs-2026-12-09/sac/DESIGN.md:211-214` 把 A2 的两件与 A0 的三件都列为「副驾」工具（同一张表里还有尚未实现的 `stratix_capability_eval`）—— 也就是说设计上属于副驾的五件配置工具，现在一件都不在副驾白名单里。副驾现在能入队、同样不查词表（与第 2 条同源）。

6. **调度策略与拉取式认领目前互不相干（A2 × A1）。** A1 的 `claimPullTask` 不读 `DispatchPolicy`：`pools` / `priority` / `reserve` / `claimGraceMs` 都没进认领裁决；A2 报告自己写明「本版落盘的策略不会改变任何派活行为」（它的 §8「没做的事」）。两处 `claim` 不是一回事：`claimGraceMs` 是高优先池的优先认领窗口（`src/core/dispatch-policy/types.ts:98-99`），A1 的租约是 `DEFAULT_CLAIM_LEASE_MS` = 15 分钟（`packages/task-engine/src/types.ts:202`）。认领何时开始按策略裁决，要后续切片定。

7. **A3 没有随代码提交的报告，MCP-SPEC 引用的路径不存在。** `reports/sac/` 里只有 A0 / A1 / A2 / B06a 四份（各分支上就只有这四份）；MCP-SPEC §5.5 的 v1.26 行写着「报告见 `reports/sac/A3-scope-token.md`」（`docs/MCP-SPEC.md:2483`），集成分支上没有这个文件。集成没有替 A3 补写（没有它的门禁输出，写不出真的）。

8. **版本号 / 节号 / 排序位的串行是集成取舍。** 三条分支都把自己编号成 v1.26 / §2.26 起；集成按合并顺序串成 v1.26（A3）/ v1.27（A2）/ v1.28（A0）/ v1.29（A1）。如果评审希望按别的顺序（比如按切片编号 A0 → A1 → A2 → A3），要整体再重排一次，MCP-SPEC 与源码注释里的节号都得跟着改。

9. **真机层面什么都没验。** 集成只跑了单测层面的五条门禁，没有起过服务。没跑的：B06a 的真机门禁 `scripts/sac-openclaw-exec-gate.sh`（合同规定交父会话）；A3 的作用域令牌、A1 的入队与认领、A0 / A2 的工具在真机上的端到端表现。`docs/AGENT-MATRIX.md` 新加的那一行如实写着「未经真机实测」。

10. **基线上就过期、集成没动的三处。** `validation.test.ts:78` 与 `tool-contract.test.ts:104` 的用例标题写着「默认 27 件」（基线就是 31 件）；MCP-SPEC §2.23–§2.25 写 context 三件在「第 28 / 29 / 30 位」（实际是第 29 / 30 / 31 位，`docs/MCP-SPEC.md:1321` / `:1376` / `:1429`）。与本批无关，按最小变更没碰。

另记两件不需要裁决、但评审时可能撞见的：

- 集成分支的历史里带着两个未经门禁的 WIP 快照提交（B06a 的 `4cdcfe2e`、A1 的 `102e10fb`，都是 worker 超时后父会话保存的），内容已被各自后续提交覆盖；分支尖端的状态是以本报告的门禁为准的。
- A2 的调度策略是**整个部署共用**的。A2 报告 §5 提醒「现在任何能访问 `/mcp` 的本机 client 都能带 `confirm` 改它」，并写明要不要比配置类工具更严（要求活跃 driver、或只许界面改）是产品决定、不在 A2 范围。集成原样带过；这一条同样需要有人拍板，只是不涉及切片之间的合并。

## 9. 切片报告里「给集成者的提示」逐条处置

| 来源 | 提示 | 处置 |
|------|------|------|
| A0 §8-1 | 副驾白名单与副驾 host 没接三件工具 | 没动 → §8 第 5 条 |
| A0 §8-2 | 接标签引用计数 | 没接 → §8 第 3 条 |
| A0 §8-3 | A1 的 `labelValidator` | 没接 → §8 第 2 条 |
| A0 §8-4 | 合并会撞车的地方；重排数字；检查 §3.4 / §4.2 / 附录 A 是否都齐 | 已处理 → §2–§4；齐备性核对见 §6 附 |
| A0 §8-5 | §3.1「不新增持久化表」宜批次层面裁决 | → §8 第 4 条 |
| A0 §8-6…10 | 给后续泵 / 运维的提示（读盘别每轮整文件读、列全部的体量、数据目录多两个文件、A3 不需要 A0 配合、线上与落盘键名不同） | 与合并无关，原样带过 |
| A2 §6-1、2 | 会冲突的地方；要按实际重排的数字 | 已处理 → §3、§4 |
| A2 §6-3 | 基线上就过期的件数（`registry.test.ts` 标题、`transport.test.ts` 注释、`server.ts` 注释） | 都已改成实际件数（合并 3、5）；另两处基线过期的用例标题 A2 没点名、集成也没动 → §8 第 10 条 |
| A2 §6-4…7 | 泵怎么接、性能提醒、副驾端点、审计行格式 | 与合并无关，原样带过；副驾端点 → §8 第 5 条 |
| A1 §八-1 | schema 版本号要串行 | 只有 A1 升了（18 → 19），不用串行 → §4 |
| A1 §八-2、3 | MCP-SPEC 的号要整体重排；件数重算；eslint 别列 `__tests__/` | 已处理 → §3.5、§4；lint 清单不含 `__tests__/` |
| A1 §八-4…10 | 新事件的消费者、`persistTaskStrict`、认领要求执行环、`identity` 语义、占位承接人、常量一览、两套时钟 | 与合并无关，原样带过 |
| B06a §9-2 | 开关补进 `docs/AGENT-MATRIX.md` | 已处理 → §7.1 |
| B06a §9-1、3…7 | 怎么开怎么退、工具面、`profile` / `skills` 的缺省值、超时、用量、会话 | 原样带过；「未经真机实测」写进了新加的那一行 → §8 第 9 条 |
| A3 | 没有报告，无提示 | — |

## 10. 没做的事

1. 没有起服务、没有跑任何真机门禁（§8 第 9 条）。
2. 没有接任何切片之间的线（§8 第 1–6 条），没有替评审改 MCP-SPEC 的规范性条文（§8 第 4 条）。
3. 没有替 A3 补报告（§8 第 7 条）。
4. 没有 push、没有开 PR、没有 merge 进 master；集成分支停在本地 `sac/wave-a`。
5. 门禁的完整日志在仓库外（`/tmp/sac-int/`：`gate1.log`–`gate5.log`、`gate4-full.log`、`eslint.json`、`gate3-*.log`、`speccheck.log`），机器重启会丢；本报告留了尾部。
