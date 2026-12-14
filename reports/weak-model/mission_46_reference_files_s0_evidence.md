# 设计前取证 · stratix_task_assign 增 referenceFiles（mission_1796617749404_46 · S0）

## 0. 取证元信息

- **工作位置 / 分支**（报告开头必须贴这两条，命令原样输出）：

  ```
  $ pwd
  /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797004074831_3/worktree
  $ git rev-parse --abbrev-ref HEAD
  stratix/task_1797004074831_3
  ```

- **本单任务号**：`task_1797004074831_3`（commit message 里的 `<本单任务号>` 用它）。
- **模型标识（自报）**：`MiniMax-M3.1-Flash`
  —— 依据：本次会话环境变量 `ANTHROPIC_MODEL=MiniMax-M3.1-Flash`（会话启动时由 harness 注入）。
  **未**从上游响应体回读到模型 id，也**未**调用任何 provider 的 status 接口二次确认；
  派单文本里的族别描述不算数。此处如实标为「以会话环境变量为准、未二次回读」。
- **Node 版本**（报告里必须贴）：

  ```
  $ node -v
  v24.22.1
  ```

- **基线提交**：`0a567e2e`（= 本分支 HEAD，同时 = `origin/master`）。
- **本单纪律**：只读源码、只写本报告一份文件；未改任何 `src/` / `packages/` / `docs/` / 其它 `reports/` 文件；
  未 push、未开 PR、未 merge、未 rebase、未 amend；未派单、未调用任何运行中实例的 MCP、未打开任何运行中实例的数据目录。
- **耗时口径**：以 Stratix 派单 / 收单时间戳为准（派单文本明确要求不编造起止时间，本报告不自造时间）。
- **写范围自证**：本单唯一新增/修改文件 = 本文件（`reports/weak-model/mission_46_reference_files_s0_evidence.md`）。

---

## 1. 八项取证

### 1.1 入参面：`taskAssignTool` 的 schema / handler，以及 `title` 先例的完整 diff 路径

**工具本体**

| 位置 | 事实 |
| --- | --- |
| `src/stratix-gateway/mcp/tools/task.ts:209` | `export const taskAssignTool: ToolSpec = {`；`:210` `name: 'stratix_task_assign'` |
| `src/stratix-gateway/mcp/tools/task.ts:239` | `inputSchema: {` 起；`:241` `properties: {`；`:242` `character`；`:246` `prompt`；`:252` `title`（可选字符串，形状在 handler 里裁，schema 不带 min/maxLength） |
| `src/stratix-gateway/mcp/tools/task.ts:296-311` | `allowedPaths` / `forbiddenPaths` / `verificationCommands` 三件数组（`items: { type: 'string', minLength: 1 }`） |
| `src/stratix-gateway/mcp/tools/task.ts:323` | `required: ['character', 'prompt', 'workspace', 'allowedPaths', 'verificationCommands']` |
| `src/stratix-gateway/mcp/tools/task.ts:324` | `additionalProperties: false` —— **顶层未知字段一律拒收**（`additionalProperties:false` 的拒收点由注册表统一 schema 门 `src/stratix-gateway/mcp/validation.ts` 在 handler 之前执行，见 `task.ts:341-343` 的注释） |
| `src/stratix-gateway/mcp/tools/task.ts:326-337` | `errors: [...]` 十枚码清单（`invalid_arguments` / `unknown_character` / `character_not_in_active_instance` / `character_unbound` / `agent_not_installed` / `character_offline` / `task_capacity_exceeded` / `driver_not_active` / `mission_not_found` / `internal_error`） |
| `src/stratix-gateway/mcp/tools/task.ts:339` | `handler: async (args, host) => {` |
| `src/stratix-gateway/mcp/tools/task.ts:115-150` | `assignmentReceipt(...)` —— 回执投影；`:129` `title` 字段；`:138-145` workspace 段 |
| `src/stratix-gateway/mcp/tools/task.ts:751-760` | `stratix_task_status` 的 workspace 投影（同一份形状的第二处） |

**「零副作用拒收」的现成骨架（`referenceFiles` 校验该挂哪）**

- `src/stratix-gateway/mcp/tools/task.ts:163-171` `optionalTitle(args)` —— 只读不改的取值助手（返回 `undefined` 表示「没给」；非字符串含显式 `null` → 抛 `invalid_arguments`）。
- `src/stratix-gateway/mcp/tools/task.ts:186-207` `requiredDelivery(args)` —— 数组型入参的取值 + 形状校验 + 归一（`:201` `normalizeTaskDeliveryContract`，`:203-205` 把归一异常包成 `invalid_arguments`）。
- `src/stratix-gateway/mcp/tools/task.ts:401-428` `title` 的三段校验（空 / 含换行 / 超 80 码点）—— **位置在 `host.getWorldState()` 与 `host.dispatchCommand()` 之前**，即建单前拒。
- `src/stratix-gateway/mcp/tools/task.ts:542-553` `host.dispatchCommand({ type: 'task.assign', ... })` —— 唯一的派单出口。
- `src/stratix-gateway/mcp/tools/task.ts:555-583` 回读核对（fire-and-forget 通道只能靠状态差分确认落地）。

**`title` 先例（`stratix_task_assign` 增**可选**参数的完整先例路径）**

- 提交：`dfb08202`（`feat(task_267_02): stratix_task_assign 增可选 title —— 目标标题作为需求全文首行标题随 prompt 落库，回执带出；非法 title 零副作用拒收`）。
  `git show --stat dfb08202` ⇒ **只碰三个文件**：
  `reports/weak-model/task_267_02.md`（+234）、`src/stratix-gateway/mcp/__tests__/task.test.ts`（+393/-1）、`src/stratix-gateway/mcp/tools/task.ts`（+106/-1）。
  ⇒ **加可选参数的写范围范式 = 1 个实现文件 + 1 个测试文件 + 1 份报告**，`src/` 之外零改动。
- `dfb08202` 在 `task.ts` 上的五处改动（逐字 diff 位置）：
  1. 文件头注释的输入清单加 `title`；
  2. `assignmentReceipt` 加 `title: string | null` 形参与返回字段；
  3. `description` 数组加一行说明 + 改 `invalid_arguments` 那一行的文案；
  4. `inputSchema.properties` 加 `title`；
  5. handler 加「读取 + 校验 + 拼接」三段（`# ${title}\n\n${body}` 拼 prompt，长度按拼接后判）。
- 收尾补正提交：`c2ee4419`（task_271）把标题上限收成单一来源 `GOAL_TITLE_MAX`（`packages/task-engine/src/goal-title.ts:12`，值 80），并连带改 `docs/MCP-SPEC.md` §2.2、`task-session-recorder.ts`、`marquee-catalog.ts` 与两条测试。⇒ **若 referenceFiles 的上限也走「单一来源常量」，要预期第二次收口提交**。
- 测试先例：`src/stratix-gateway/mcp/__tests__/task.test.ts` 里 title 的 14 条用例（`:965` / `:987` / `:1011` / `:1040` / `:1067` / `:1108` / `:1177` / `:1202` / `:1232` / `:1252` / `:1274` / `:1315` / `:1347`），
  覆盖：给了 / 不给 / 非法三档 / 经真实 MCP 分发路径 / 与 prompt 上限的交互 / schema 形状 / 上限单一来源 / 类型错 / 码点计数 / 幂等重放回显 / 统一门不拦。

**结论（入参面）**：`referenceFiles` 若作为**可选顶层数组**加入，schema 落点是 `task.ts:252` 附近（与 `title` 平级），
`required` 不变（`:323`），`additionalProperties: false` 不变（`:324`），
校验落点是 handler 里 `title` 校验块（`:401-428`）之前或之后均可，**但必须在 `:542` 的 `dispatchCommand` 之前**。

---

### 1.2 透传链：core → task-service → transport → adapter（含 task_254 角色级 `model` 的逐跳先例）

**core 契约**

| 位置 | 事实 |
| --- | --- |
| `src/core/types.ts:2000` | `type: 'task.assign';` 变体起点 |
| `src/core/types.ts:2015-2016` | `/** 可选隔离工作区声明；不填保持原 cwd 行为。 */` + `workspace?: TaskWorkspaceSpec;` —— **「per-task 可选字段」在 core 命令上的现成落法** |
| `src/core/types.ts:1901` | 同变体里 `model?: string`（pull 式任务字段簇里也有 `model` 线索） |
| `src/core/types.ts:959` | `CharacterView.model?: string \| null` —— 角色档案上的模型绑定 |
| `src/core/types.ts:911` | `AgentProfile.model?: string \| null` |
| `src/core/types.ts:733` | `MAX_CHARACTER_MODEL_LEN = 120` |
| `src/core/types.ts:122` | `MAX_TASKS = 100` |
| `src/core/types.ts:134` | `MAX_TASK_PROMPT_LEN = 20_000` |

**core manager**

- `src/core/task/manager.ts:188`（接口声明）/ `:328`（`assignTask` 入参）/` :419` 与 `:515`（`createQueuedTask({ ..., workspace: input.workspace })` 两处）。
- `packages/task-engine/src/task-machine.ts:78-102` `createQueuedTask` —— 入参形状 `:90` `workspace?: TaskWorkspaceSpec`。
- `packages/task-engine/src/types.ts:68-72` `TaskDeliveryContract`、`:74-79` `TaskWorkspaceSpec`、`:98` `CharacterTask.workspace?`。

**app 层 task-service**

| 位置 | 事实 |
| --- | --- |
| `src/app/services/task-service.ts:340` | `export interface TaskTransportPort {` —— app 层与传输层之间的端口 |
| `src/app/services/task-service.ts:2437-2448` | `executionOptionsFor(task)` —— **per-task 标量 → SpawnOptions 的取法**（`timeoutMs` / `idleTimeoutMs` / `maxOutputEvents` 三件都走这一份） |
| `src/app/services/task-service.ts:4747-4753` | 「模型绑定未生效」埋点：`if (character.model && !MODEL_FLAG_KINDS.includes(kind))` → 记一条 step「模型绑定未生效」 |
| `src/app/services/task-service.ts:4766` | 首次执行 spawn：`model: character.model ?? null` |
| `src/app/services/task-service.ts:4678` | steer 续轮 spawn：同样 `model: character.model ?? null` |
| `src/app/services/task-service.ts:4944` | 审批后续段 spawn：同样 `model: character.model ?? null` |
| `src/app/services/task-service.ts:3629-3633` | pull 回合 spawn（**当前不带 `model`**，是 pull 路径的另一处口径） |
| `src/app/services/task-service.ts:4616-4626` | 隔离工作区租约 `prepare`（`:4622`），`cwd = workspaceLease?.cwd ?? sourceCwd` |

**传输层（cli-transport）**

| 位置 | 事实 |
| --- | --- |
| `src/app/services/cli-transport/transport.ts:347-354` | `MODEL_FLAG_KINDS` 白名单 = `claude-code / kimi / codex / minimax / opencode / openclaw`（**白名单而非黑名单**：不在表里 = 不支持，且要「说出来」而不是静默吞掉） |
| `src/app/services/cli-transport/transport.ts:391-402` | `SpawnOptions.model` 的口径注释：**每次派单 vs 进程级**的边界（前者随任务走，后者随通道走，两者不许混） |
| `src/app/services/cli-transport/transport.ts:403` | `readonly model?: string \| null;` —— 传输层**不解释、不校验**，原样交给 adapter |
| `src/app/services/cli-transport/transport.ts:586-738` | `CliAdapter` 接口。**成员清单里没有任何 capability 字段**（`kind` / `binary` / `outputMode` / `buildArgs` / `parseLine` / `parseStderrLine?` / `diagnoseFailure?` / `parseExitCode?` / `isRetryNotice?` / `diagnoseRetry?` / `prepare?` / `buildStopArgs?` / `parseStopOutput?`） |
| `src/app/services/cli-transport/transport.ts:744-759` | `CliTransport` 接口（`spawn` / `stop` 等） |
| `src/app/services/cli-transport/runtime.ts:239-243` | argv 交接口：`deps.factory(adapter.binary, adapter.buildArgs(prompt, buildOptions), { cwd, env, ... })` —— **`buildArgs` 是唯一 argv 出口** |

**task_254 角色级 `model` 的逐跳链（`referenceFiles` 应贴着它走）**

```
① 角色档案        CharacterView.model           src/core/types.ts:959
                  AgentProfile.model            src/core/types.ts:911
                  形状裁决                     src/core/character/profile.ts:179-189
                                                  （resolveCharacterModelBinding：trim / 非空 / 无换行 / ≤120 码点）
② core 命令       HudCommand.task.assign        src/core/types.ts:2000-2016
③ app 执行器      transport.spawn(..., { model: character.model ?? null })
                                                  task-service.ts:4766（首次）/ :4678（steer）/ :4944（审批续段）
④ 传输层契约      SpawnOptions.model             transport.ts:403
                  白名单 MODEL_FLAG_KINDS        transport.ts:347-354
                  不在白名单 ⇒ 说出来            task-service.ts:4747-4753
⑤ adapter 映射    minimax.ts:362-363           const model = spawnOptions.model ?? options.model; if (model) args.push('--model', model);
                  claude.ts:642 / codex.ts:164 / kimi.ts:430 / opencode.ts:169 同款
                  dsh / openclaw / custom 不映射（只加注释说明，不静默吞掉）
⑥ 真 argv         runtime.ts:239-243           adapter.buildArgs(prompt, buildOptions) → factory
```

**关键差异（`referenceFiles` 与 `model` 的本质差别，决定了切片形状）**

- `model` 住在**角色档案**上 ⇒ 派单时从「角色」读，不需要进 core 命令、不需要落库（任务快照里没有它）。
- `referenceFiles` 是**每次派单的输入** ⇒ 必须走「入参 → core 命令 → 任务快照 → 持久化 → 回读」这条路，
  与 `workspace`（`src/core/types.ts:2016`）同型，**不是**与 `model` 同型。
- 但**末端**（传输层 → adapter → argv）与 `model` 完全同型：新增一个 `SpawnOptions` 字段 + 一枚白名单 + 各 adapter 的 `buildArgs` 映射 + 一条「不支持就说出来」的埋点。

**结论（透传链）**：`referenceFiles` 的链是
`MCP schema/handler` → `HudCommand.task.assign`（core 加可选字段）→ `core/task/manager` → `createQueuedTask` → `CharacterTask` → `task-service` spawn → `SpawnOptions` → adapter `buildArgs` → argv。
其中 **core 契约那一段必须改 `src/core/types.ts`**（这是本功能与 `title` 先例最大的差别 —— `title` 走 prompt 文本，压根没碰 core）。

---

### 1.3 adapter 能力矩阵：哪些支持图片输入，CLI 旗标的精确形态（以源码 / 本地 `--help` 为证，未联网）

**A. 仓内已有的能力声明位（落点）**

| 位置 | 事实 |
| --- | --- |
| `src/app/services/cli-transport/manifest.ts:74-87` | `AdapterCapabilities` 六键同形：`drivability` / `machineEvents` / `finalStructuredOutput` / `session` / **`vision`（`:84`）** / `model` |
| `src/app/services/cli-transport/manifest.ts:84` 注释 | 「视觉（图片输入等）：当前全部未探测 —— unknown，不冒充其它状态」 |
| `src/app/services/cli-transport/manifest.ts:429-433` | **只有 minimax 的 `vision` 不是 unknown**：`{ status: 'documented', note: 'help 实读存在 \`exec --file <path>\`（附件，可重复）⇒ documented；本轮无成功样例，不升 verified。' }` |
| `src/app/services/cli-transport/manifest.ts:196 / :245 / :277 / :305 / :337 / :379` | claude-code / kimi / codex / opencode / openclaw / dsh 的 `vision` 全是 `unknown` |
| `src/app/services/cli-transport/adapters/index.ts:44-54` | `CLI_ADAPTER_FACTORIES` 七家内置；`:62-66` `createAdapter`；`:69-72` `verifyAdapterRoster` |
| `src/core/capability/types.ts:40-49` | `MODALITIES` 六项含 `'vision'` —— 能力词表层已有 vision 概念（`stratix_task_enqueue` 的 `needs` 数组收这个形状，见 `src/stratix-gateway/mcp/tools/pull.ts:439-443`） |

**B. 各 adapter 现有 `buildArgs`（源码级；**七家今天都没有任何图片/附件旗标映射**）**

| kind | 文件:行 | 现有 argv 映射 | 有无文件/图片旗标 |
| --- | --- | --- | --- |
| minimax | `src/app/services/cli-transport/adapters/minimax.ts:352-375` | `:355` `['exec', prompt, '--output-format','stream-json']`；`:358` `--session`；`:363` `--model`；`:364` `--permission`；`:365` `--output-schema`；`:366-368` `--timeout`；`:369-371` `--max-steps` | ❌ **无**（今天没有 `--file` 映射） |
| claude-code | `adapters/claude.ts:635-656` | `:642` `--model`；`-p` prompt；`--output-format stream-json`；`--verbose`；`--permission-mode`；`:654` `--resume` | ❌ 无 |
| codex | `adapters/codex.ts:157-169` | `:164` `--model`；`resume`；prompt | ❌ 无 |
| kimi | `adapters/kimi.ts:424-437` | `:430` `--model`；`:434` `--agent-file`（**是 agent 定义 markdown，不是附件**）；`--session`；`--prompt` | ❌ 无 |
| opencode | `adapters/opencode.ts:163-176` | `:169` `--model`；`:172` `--attach`（**是 serve 端口 URL，不是文件**）；`--session`；prompt | ❌ 无 |
| openclaw | `adapters/openclaw.ts:373-384`（exec 路径）/ `:660-682`（网关路径） | exec：`agent exec` / `--cwd` / `--model` / `--config-override` / `--json` / `--` prompt | ❌ 无 |
| dsh | `adapters/dsh.ts:380-402` | `--profile` / `-y pkg` / `--patch` / `--json` / `--session-id` / prompt | ❌ 无 |
| custom | `adapters/custom.ts:150-156` | 模板渲染 | ❌ 无 |

**C. 本机 `--help` 实读（离线；**未联网**）—— 谁能吃本地图片**

| CLI | 命令 | 实读到的旗标 | 判定 |
| --- | --- | --- | --- |
| **minimax (mcode)** | `mcode exec --help` | `--file <path>   attach a file (repeatable) (default: [])` | ✅ **可重复**；另 `--cwd <path>` / `--model <provider/model>` / `--permission` / `--session <id>` / `--timeout` / `--max-steps` / `--output-format` / `--output-schema` |
| **codex** | `codex exec --help` | `-i, --image <FILE>...   Optional image(s) to attach to the initial prompt` | ✅ **可重复**（`...` 形式），但仓内 adapter 今天没映射 |
| **opencode** | `opencode run --help` | `--file, -f string   File to attach to the message` | 🟡 help 写的是**单值 string**，但**实测可重复**（见下）—— 旗标形态与 minimax 不同（`-f` 短旗标） |
| claude-code | `claude --help` | `--file <specs...>   Files to download at startup. Format: file_id:relative_path (e.g., --file file_abc:doc.txt file_def:img.png)` | ❌ **下载语义**（file_id:relative_path），**不是**本地附件 ⇒ 必须拒收 |
| kimi | `kimi --help` | 只有 `--agent-file <path>`（agent 定义 markdown） | ❌ 无图片入口 |
| openclaw | `openclaw agent exec --help` | 只有 `--message-file <path>`（UTF-8 **prompt 文本**） | ❌ 无图片入口 |
| dsh | `dsh headless --help` | 无文件/图片旗标 | ❌ 无 |

**D. minimax `--file` 的能力上限（从**仓库 pin 的那个包**里读出来，不是猜的）**

- 仓库 pin：`src/app/services/cli-transport/adapters/minimax.ts:66` `MINIMAX_PACKAGE_VERSION = '0.8.3'`；`:76` `MINIMAX_NODE_VERSION = '26.14.0'`；`:97-106` 启动链 `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode …`。
- 本机 npx 缓存里确实有两份 `@minimax-ai/code@0.8.3`（`~/.npm/_npx/96a4c4767ab25d09/…` 与 `~/.npm/_npx/8b417379897a03ba/…`），版本已核对为 **0.8.3**。
- 从 0.8.3 的 `chunks/main-YZO4EAB4.js` 读到的选项定义原文：
  `addOption(new i("--file <path>","attach a file (repeatable)").argParser(ye).default([]))`，
  其中 `ye = (e,n) => [...n,e]` ⇒ **纯累加器，无数量上限**。
- 从 0.8.3 的 `chunks/run-exec-command-6WC2IZM5.js` 读到的运行时上限与文案原文：
  - `if(a==="count") throw d(\`You can attach up to ${20} files.\`)` ⇒ **上限 20 个文件**；
  - `if(a==="total-bytes") throw d("Attachments can total up to the 100 MB limit.")` ⇒ **合计 100 MB**；
  - 路径解析：`--file` 的相对路径**相对 `--cwd`**（`se(e,t)` 里 `fr(n)?ne(n):ne(t,n)`，`t` = 解析后的 cwd）；`~` 会展开；
  - 必须是存在的**普通文件**（`!s.isFile()` ⇒ `Cannot attach ${e}: path is not a file.`）；
  - mime 由**扩展名查表** `pr`（`.png/.jpg/.jpeg/.webp/.gif/.svg/.pdf/.txt/.md/.json/.csv/.tsv/.xml/.yaml/.yml/.html/.log`），查不到则 `application/octet-stream`；
    `type = c.startsWith("image/") ? "image" : "file"` ⇒ **png/jpg/jpeg/webp/gif/svg 被标成 image**，其它按 file 走；
  - ACP 路径另有一份等价上限：`A prompt can include at most ${20} images.` / `Prompt images exceed the ${104857600/(1024*1024)} MB total limit.`（104857600 = 100 MB）。
- **仓内归档的 help 快照**：`reports/agent-compat/task-217-01/evidence/mcode-04-node26-exec-help.txt:14` ⇒ `--file <path>   attach a file (repeatable) (default: [])`（与今天 0.8.3 包一致）。
  `reports/agent-compat/task-217-01/report.md:72` 已把 `--file`（附件）登记为 `documented`。
- 本机 `mcode --version` = **0.8.8**（比仓库 pin 的 0.8.3 新）；本轮 `mcode exec --help` 实读到的 `--file` 文案与 0.8.3 **逐字相同** ⇒ 旗标存在性跨这两个版本稳定。
- **本机跑 `mcode exec --file <png>` 的一次真调用在本轮失败**（better-sqlite3 ABI 不匹配：宿主 Node 24 的 `NODE_MODULE_VERSION 137` vs 该包要求的 147）⇒
  **「mcode 能不能真的把图读进去」在本轮未验证**，见 §3。

**E. opencode `--file` 的可重复性（实测）**

- 用两张**有效** PNG（python zlib/struct 生成，非截断文件；截断的 8 字节 PNG 会被 opencode 报 `Image could not be decoded`）实跑：
  - 两张同色 ⇒ 模型答 `Both images are red`；
  - 一红一蓝 ⇒ 模型答 `2 images, Red, white`（**颜色判读不精确**，但「两张图都被挂上了」这件事成立）。
- ⇒ 结论：`opencode run --file` **实际可重复**，尽管 `opencode run --help` 把 `--file` 写成单值 `string`。这是 help 与运行时不一致的一例，**入库时不能照抄 help**。

**F. 能力矩阵结论（供切片 ② 用）**

| kind | 支持本地图片输入 | 精确旗标形态 | 可重复 | 上限 |
| --- | --- | --- | --- | --- |
| **minimax** | ✅（help documented；成功样例未在本轮取得） | `mcode exec … --file <path>` | ✅ | **20 个 / 合计 100 MB**（0.8.3 运行时硬上限） |
| codex | ✅（help documented） | `codex exec -i/--image <FILE>…` | ✅ | 未探测 |
| opencode | ✅（实测两图可挂） | `opencode run --file/-f <path>` | ✅（实测；help 写单值） | 未探测 |
| claude-code | ❌（`--file` 是**下载** file_id:relative_path，语义不同 ⇒ 误用会造成「以为什么都传了其实在拉远端文件」） | — | — | — |
| kimi / openclaw / dsh / custom | ❌ | — | — | — |

**G. 能力声明怎么写（照仓内既有纪律）**

- `manifest.ts:429-433` 的 minimax `vision` 已经是 `documented`，**本轮若拿到成功样例**可升 `verified`；没拿到就**保持 `documented`**（不许升）。
- 其它六家今天全是 `unknown` ⇒ 若本功能只支持 minimax，就**不要动其它六家的 `vision` 声明**（"unknown 不冒充其它状态"这条纪律在 `manifest.ts:84` 的注释里写着）。
- 「白名单而非黑名单」的形状已由 `transport.ts:347-354` 的 `MODEL_FLAG_KINDS` 给出 ⇒ referenceFiles 若只支持 minimax，应另起一枚**同型**白名单（`MODEL_FLAG_KINDS` 的注释明确说这张表「不在 manifest.ts 里」，是「派单侧的绑定落地口径」）。

---

### 1.4 落盘与回读：`PersistedTaskRecord` / `TaskResultEnvelope` 的 workspace 投影

**持久化（DB 层）**

| 位置 | 事实 |
| --- | --- |
| `src/app/services/persistence/task-record-dao.ts:112-213` | `PersistedTaskRecord` 全字段；`:188` `readonly workspace?: TaskWorkspaceSpec;` —— **不是独立列，是 `task_meta` JSON 里的一个键** |
| `src/app/services/persistence/task-record-dao.ts:241-268` | `CHARACTER_TASKS_DDL`；`:264` `task_meta TEXT` |
| `src/app/services/persistence/task-record-dao.ts:643-655` | `TASK_META_KEYS`（含 `'workspace'` 在 `:645`）+ `spec`/`labels`/`family`/`difficulty`/`needs`/`risk`/`poolHint`/`claim`/`pipeline` |
| `src/app/services/persistence/task-record-dao.ts:661-673` | `serializeTaskMeta`（只带**有值**的键；一个都没有 ⇒ NULL） |
| `src/app/services/persistence/task-record-dao.ts:675` | `TASK_META_OBJECT_KEYS = ['workspace','spec','labels','claim','pipeline']`；`:676` 数组键 `['needs','poolHint']`；`:677` 词表键 |
| `src/app/services/persistence/task-record-dao.ts:684-714` | `parseTaskMeta` —— **读口不抛**：NULL / 坏 JSON / 非对象 ⇒ 空对象；只认键集里的键；坏形状的键丢弃 |
| `src/app/services/persistence/task-record-dao.ts:959-1017` | 行映射 `toPersistedTaskRecord`；`:1009` `...parseTaskMeta(row.task_meta)` |
| `src/app/services/persistence/task-record-dao.ts:816 / :832 / :888 / :948 / :1030 / :1054 / :1157 / :1192` | **八条读口的 SELECT 都显式列了列名**（含 `task_meta`）⇒ 加新键若走 `task_meta`，这八处**不用改**；加**新列**则八处都要改 |
| `src/app/services/persistence/task-record-dao.ts:584-641` | `upsertTask`；`:587` INSERT 列清单；`:610` `task_meta = COALESCE(excluded.task_meta, …)`（**旧写方不带这个键时不清账**） |
| `src/app/services/persistence/task-record-dao.ts:531-560` | `ensureCharacterTasksTable` 编排；`:297` / `:353` / `:394` / `:406` / `:415` / `:428` / `:450` / `:464` / `:478` / `:488` / `:500` / `:567` 是各次 `ensureXxxColumn` 加列助手 |
| `src/stratix-database/schema-version.ts:16` | `TARGET_SCHEMA_VERSION = 22`（**唯一事实源**）；`src/stratix-database/StratixDatabase.ts:302-321` `migrateIfNeeded`；`:462-497` 镜像 DDL |
| `src/app/services/task-service.ts:1527-1560` | `taskEventToRecord(task)` —— 落库口径；`:1549` `...pullTaskPersistFields(task)` |
| `src/app/services/task-service.ts:1567-1597` | `pullTaskPersistFields(task)` —— **`:1582` `if (task.source !== 'pull') return {};`** ⇒ **派单式（push）任务的 `workspace` 不落 `task_meta`**；只有 pull 任务带 |
| `src/app/services/task-service.ts:356-403` | `TaskPersistRecord`；`:403` `workspace?: TaskWorkspaceSpec`（注释明说「workspace 只对拉取式任务携带」） |

⇒ **对 `referenceFiles` 的直接含义**：若照 `workspace` 的落法（放 `task_meta` 键），**push 任务（`stratix_task_assign` 就是 push）不会落库**（除非改 `pullTaskPersistFields` 的口径或另设一条 persist 通道）。
若要落库给回读用，可能需要：新列 + `ensureXxxColumn` + `TARGET_SCHEMA_VERSION` 22→23 + 八条 SELECT + 镜像 DDL（**改动面显著大于 `task_meta` 键**）。

**回读（信封 / 看板）**

| 位置 | 事实 |
| --- | --- |
| `packages/task-engine/src/result.ts:7-13` | `TaskResultWorkspace { path, branch, baseCommit, headCommit, wipCommit }` |
| `packages/task-engine/src/result.ts:78-113` | `TaskResultEnvelope`；`:85` `readonly workspace: TaskResultWorkspace \| null;`；`:96` `goalTitle?`；`:112` `goalPrompt?` |
| `src/app/services/task-result.ts:26-29` | app 侧 `TaskResultEnvelope = EngineTaskResultEnvelope<TaskResultEvaluation> & { postMortem? }` |
| `src/app/services/task-result-node.ts:283-380` | 信封投影；`:354-366` `workspace: entry ? {...} : evaluationState ? {...} : null` —— **投影源是「工作区登记项」（`TaskWorkspaceRegistryEntry`），不是 `TaskWorkspaceSpec`** |
| `src/app/services/task-result-node.ts:369-375` | `writeScope`；`:379` `postMortem` |
| `src/app/services/task-workspace-lifecycle-node.ts:48-65` | `TaskWorkspaceRegistryEntry`（`:63` `delivery?: TaskDeliveryContract`、`:64` `deliveryAudit?`） |
| `src/app/services/task-workspace-lifecycle-node.ts:178 / :185` | 登记处路径 `<dataDir>/task-workspaces/registry.json` |
| `src/app/services/task-workspace-lifecycle-node.ts:244-257` | 登记项写入（`:247` 带上 `input.workspace.delivery`） |
| `src/app/services/task-workspace-lifecycle-node.ts:305 / :335` | 审计落盘 `<dataDir>/task-artifacts/<taskId>/delivery.json` / `post-mortem.json` |
| `src/app/services/task-workspace-lifecycle-node.ts:110-113` | `safeTaskId` |
| `src/app/services/delivery-gate-service.ts:460` | 门禁目录 `<dataDir>/task-artifacts/<taskId>/gates` |
| `src/app/services/delivery-gate-service.ts:554` | 证据 `gates.json` 里的 `workspace: { directory, branch, baseCommit }`；`:474` 降级时 `workspace: null` |

**结论（落盘与回读）**：`TaskResultEnvelope.workspace` **不是** `TaskWorkspaceSpec` 的投影（形状完全不同：path/branch/commits vs baseRef/branch/retain/delivery）。
⇒ `referenceFiles` 若要进结果信封，**必须新增一个字段**（如 `referenceFiles?: readonly string[] | null`），不能塞进现有 `workspace`。
落盘侧两条路：① 走 `task_meta` 新键（改 `TASK_META_KEYS` + `TASK_META_ARRAY_KEYS` + `parseTaskMeta` 形状筛 + **push 任务的 persist 口径**）—— 改动小但要解决「push 不落库」；② 加新列（`ensureXxxColumn` + `TARGET_SCHEMA_VERSION` + 八条 SELECT + 镜像 DDL）—— 改动大但语义干净。

---

### 1.5 路径与安全：路径校验先例、realpath、delivery-gates、审计

**仓内已有的路径校验先例（可直接抄形状的）**

| 位置 | 先例 | 能抄什么 |
| --- | --- | --- |
| `packages/task-engine/src/delivery-gates.ts:51-71` | `normalizeRepoRelativePath` —— 拒绝对路径 / 反斜杠 / `.` / `..` / `.git`；`:73-85` `normalizeTaskDeliveryContract`；`:87-89` `matchesPathPrefix`；`:91-109` `auditTaskWriteScope` | **repo-relative 写路径**的口径。⚠️ 它管的是「worker 往哪写」，**不是**「参考图从哪读」 |
| `src/app/services/persistence/atlas-project-contract-node.ts:28-32` + `:43-46` | `inside(parent, candidate)` 用 `path.relative` 判包含；`:43` `fs.realpathSync` 解析后**再判一次包含** | ⭐ **仓内唯一「realpath + 二次包含」的成对先例** —— 防符号链接逃逸的标准写法 |
| `src/app/services/integration-pipeline-node.ts:138-141` | `isInside`（`path.relative`） | 轻量包含判 |
| `src/stratix-gateway/api/routes/texture.ts:22-26` | `isPathSafe`：`path.resolve` 后 `startsWith(resolvedDir + path.sep) \|\| === resolvedDir` | 「白名单目录 + 前缀」判定的简版 |
| `src/stratix-gateway/api/routes/texture.ts:42` | 图片 data URL 正则：`^data:image\/(png\|jpeg\|webp);base64,(.+)$` | **仓内现成的「图片格式白名单」口径**（png/jpeg/webp 三种） |
| `src/stratix-gateway/api/routes/texture.ts:13` | `MAX_TEXTURE_SIZE = 10 * 1024 * 1024`（10 MB） | 单图体积上限的现成量级 |
| `src/stratix-gateway/api/routes/texture.ts:12` / `src/stratix-gateway/index.ts:233` | 纹理目录：route 里是 `path.join(process.cwd(),'stratix-data','textures')`，gateway 里是 `path.join(dataDir,'textures')`（**两处不一致** —— 别照抄 route 那处） | 素材落盘目录的既成事实 |
| `src/app/services/runtime-paths.ts:16-52` | `resolveRuntimePaths`；`:38-41` `STRATIX_DATA_DIR` 必须绝对路径 | 数据目录的解析口径 |
| `src/app/services/delivery-gate-service.ts:87-88` | `SAFE_TASK_ID` | taskId 进路径前的清洗 |
| `src/stratix-gateway/service/credential-import.ts:111-112` | `lstat`（**不跟随符号链接**；`:55` 注释「普通文件」判定同理） | 只看「是不是链接」不动内容的先例 |

**符号链接：`src/` 与 `packages/` 全仓 grep `isSymbolicLink()` ⇒ 只有两处命中，且都不是「路径安全」用途**：
`src/app/services/task-delivery-node.ts:72`（判 `node_modules` 是不是软链）与
`src/app/__tests__/task-workspace-lifecycle.test.ts:166`（同一件事的断言）。
⇒ **仓内没有现成的「拒绝符号链接」工具**；若 referenceFiles 要防软链逃逸，要么用 `atlas-project-contract-node.ts:43-46` 的 realpath 二次包含，要么新建。

**审计落点**

- `src/app/services/task-workspace-lifecycle-node.ts:305` ⇒ `<dataDir>/task-artifacts/<taskId>/delivery.json`（G2 交付审计）
- `src/app/services/task-workspace-lifecycle-node.ts:335` ⇒ `<dataDir>/task-artifacts/<taskId>/post-mortem.json`（失败验尸）
- `src/app/services/delivery-gate-service.ts:460` ⇒ `<dataDir>/task-artifacts/<taskId>/gates/r<attempt>-<n>.log`；`:554` `gates.json` 记 `workspace: { directory, branch, baseCommit }`
- `packages/task-engine/src/delivery-gates.ts:27-42` `TaskDeliveryAudit` 字段；`:111-123` `taskDeliveryFailureText`

**MCP 层的 IO 边界（关键约束）**

- `src/stratix-gateway/mcp/tools/` 下**零个 `fs` import**（grep 计数 = 0；`src/stratix-gateway/mcp/` 里的 `fs` 命中全在 `__tests__/`）。
  ⇒ **MCP 工具层今天不做任何文件系统 IO**。
- 现有「工具层要读盘怎么办」答案一律是**宿主端口**：
  `src/stratix-gateway/mcp/types.ts:442` `contextFile?: ContextFileStore`（`:435-441` 注释解释为什么是端口：「落盘只在 service 进程（dataDir 归它管），stdio 等宿主没有 dataDir」）；
  同类还有 `:450` `gapLedger`、`:460` `requirementGates`、`:492` `dispatchPolicy`、`:500` `labelStore`、`:505` `capabilityStore`、`:568` `goalService`、`:576` `programService`。
  ⇒ **`referenceFiles` 的「文件存在 / 是图片 / 在允许目录内」校验必须走宿主端口**（或放到 app 层），不能直接在工具层 `fs.stat`。
- 端口实现样板：`src/app/services/context-file.ts:74-81` `ContextFileStore` 接口 + `src/app/services/context-file.ts` 的 node 实现；接线在 `src/stratix-gateway/mcp/context.ts:246-262` `createCoreMcpHost`（`:253` `contextFile = options.contextFile`；`:283` 条件挂载 —— 「没给就不挂这个键」）。

**结论（路径与安全）**：
1. **「允许目录」这件事今天没有既成概念**（grep `allowedDir` / `authorizedDir` / `allowedRoots` / `rootDir` ⇒ 无命中）。要么新增，要么把「允许目录」定义成 dataDir 下的固定子目录（如 `<dataDir>/task-artifacts/`、`<dataDir>/textures/`）。
2. 建议的校验四件套（照仓内先例拼）：**绝对路径解析 + realpath + 目录包含判**（抄 `atlas-project-contract-node.ts:43-46`）+ **扩展名/魔数白名单**（抄 `texture.ts:42` 的 png/jpeg/webp）+ **体积上限**（抄 `texture.ts:13` 的 10 MB 量级，且必须 ≤ minimax 的 100 MB 总额）。
3. 校验必须**在 `dispatchCommand` 之前**（`task.ts:542` 之前），零副作用拒收。

---

### 1.6 错误码：`MCP_ERROR_CATALOG` / `McpErrorCode` —— 复用还是新码，同步点在哪

**目录与并集**

| 位置 | 事实 |
| --- | --- |
| `src/stratix-gateway/mcp/types.ts:188-323` | `export type McpErrorCode =` 全并集，35 枚 |
| `src/stratix-gateway/mcp/types.ts:315-323` | 排序契约注释：「新错误码一律排在 `internal_error` 之前，`task_scope_violation` 紧跟其后、排在末尾（registry.test.ts 钉住了这两点）」 |
| `src/stratix-gateway/mcp/envelope.ts:50-245` | `MCP_ERROR_CATALOG`（穷举目录，每码含 `message` / `retryable` / `hint`）；`:51` `invalid_arguments`；`:235` `internal_error`；`:240` `task_scope_violation`（最后一枚） |
| `src/stratix-gateway/mcp/envelope.ts:256-277` | `fail()`；`:283-306` `McpToolError`（`:299` 从目录读默认文案）；`details` 可选（没给就不出这个键） |
| `src/stratix-gateway/mcp/types.ts:168` | `ToolSpec.errors: readonly McpErrorCode[]` —— 工具自己声明会用哪些码 |

**排序的钉子（新增码必看）**

- `src/stratix-gateway/mcp/__tests__/registry.test.ts:247-250` ⇒ `character_not_in_active_instance` 必须**紧跟** `unknown_character`。
- `src/stratix-gateway/mcp/__tests__/registry.test.ts:302-307` ⇒ `task_scope_violation` 必须**紧跟** `internal_error` **且是最后一枚**（`codes.length - 1`）。
- ⇒ **新增一枚码的位置：在 `internal_error` 之前、`task_scope_violation` 之前**（`envelope.ts:230` 的 `fanout_blocked` 与 `:235` 的 `internal_error` 之间就是插入位），且 `types.ts` 的并集与 `envelope.ts` 的目录**两处同改**。

**复用 vs 新码（本功能的失败面拆解）**

| 失败场景 | 建议码 | 理由 |
| --- | --- | --- |
| `referenceFiles` 不是数组 / 元素不是字符串 / 条数超限 / 路径不是绝对 / 目录不允许 / 文件不存在 / 不是普通文件 / 扩展名或魔数不是图片 / 体积超限 | **复用 `invalid_arguments`** | 这全部是「入参不满足 schema 或工具层校验」——正是 `invalid_arguments` 的定义（`docs/MCP-SPEC.md:3644` 附录 A 该行的含义列：「入参不满足 schema 或工具层校验」）。**§5.3 变更分类表明确写「新增错误码 ✅（总表已有则复用）」** ⇒ 优先复用，不新增 |
| 承接角色的 CLI **不支持图片输入**（如绑了 claude-code / kimi / dsh） | **复用 `invalid_arguments`**（附 hint「该角色绑的 CLI 不支持图片输入，换一位角色」）**或**新增专用码 | ⚠️ 这是本功能**唯一可能需要新码**的地方。两种口径各有代价：复用 ⇒ 不动目录/并集/附录 A/排序钉子，但 agent 收到的码粒度粗；新码 ⇒ 语义清晰、可带 `details`（如 `kind`），但要同步 5 处（见下）。**本报告不替 owner 拍板**，列为待决项（§3） |
| 端口没接（宿主没给校验端口） | **复用 `internal_error`** | 既有口径：「缺省 = 本进程没有 X，工具如实报 internal_error」（`types.ts:431` 注释同款） |

**同步点清单（新增码时全部要改；复用码时只需改 1 处 + 文档）**

1. `src/stratix-gateway/mcp/types.ts:188-323` —— `McpErrorCode` 并集加成员；
2. `src/stratix-gateway/mcp/envelope.ts:50-245` —— `MCP_ERROR_CATALOG` 加条目（`message` / `retryable` / `hint`），**位置在 `internal_error` 之前**；
3. `src/stratix-gateway/mcp/__tests__/registry.test.ts:302-307` —— 排序钉子（若动了末尾邻位）；
4. `src/stratix-gateway/mcp/tools/task.ts:326-337` —— 该工具的 `errors` 声明；
5. `docs/MCP-SPEC.md` 附录 A 错误码总表（`:3640` 起，`:3644` 是 `invalid_arguments` 那行）+ §2.2 的「**错误**」行（`:309`）+ §5.5 演进记录新增一行。

---

### 1.7 用例地图：哪些测试文件 / 用例必须改

**必改（MCP 工具层）**

| 文件 | 现状 | referenceFiles 落地后要怎么动 |
| --- | --- | --- |
| `src/stratix-gateway/mcp/__tests__/task.test.ts` | `describe('stratix_task_assign / stratix_task_status')` 在 `:213`；title 的 14 条在 `:965-1347`；未知字段拒收在 `:638` / `:670`；容量守门 describe 在 `:1401` | 加一组 referenceFiles 用例（形状 / 零副作用拒收 / 落库 / 回执回显 / 与 prompt 上限无关）。**该文件用真 core 运行时（不 stub core）**，正合适。title 的 14 条是现成模板 |
| `src/stratix-gateway/mcp/__tests__/tool-contract.test.ts` | `:94-98` 断言 `task_assign` 的 `origin` enum；`:36-42` 断言「描述里提到的工具名都真实存在」（悬空引用会挂） | 若 referenceFiles 的 description 里提到任何 `stratix_*` 工具名，必须真实存在；否则加一条 shape 断言（仿 `:94-98`） |
| `src/stratix-gateway/mcp/__tests__/registry.test.ts` | `:247-250` / `:302-307` 排序钉子 | 只在新增错误码时改 |
| `src/stratix-gateway/mcp/__tests__/character-edit.test.ts:280` | `expect(registry.size).toBe(49)` —— **全局工具件数断言** | ⚠️ **加参数不改件数**（`referenceFiles` 是参数 ⇒ 这条不动）；**加工具才要改**。别误改 |

**必改（传输层 / adapter）**

| 文件 | 现状 | 要怎么动 |
| --- | --- | --- |
| `src/app/__tests__/cli-transport-adapters.test.ts` | minimax describe `:555`；task_254 的 model-flag describe `:671`；minimax model 优先级用例 `:730` | 加「referenceFiles ⇒ argv 里出现 `--file <path>`（逐个、重复次数对得上）」+「没给 ⇒ argv 逐字不变（零变化钉子）」 |
| `src/app/__tests__/cli-transport.test.ts` | `describe('runtime：角色级模型绑定 → 真 argv（task_254_02）')` 在 `:67` | 加同款「runtime ⇒ 真 argv」用例（真 argv 而非桩） |
| `src/app/__tests__/task-service.test.ts` | `describe('角色级模型绑定（task_254_02）：承接角色的 model 透传给 transport')` 在 `:3128`（spawn 断言 `:3138` / `:3150` / `:3153-3173` / `:3208` / `:3233`）；全文件 206 条 | 加「承接角色的 referenceFiles 透传到 spawn」+「首轮 / 续段 / 审批续段三处口径一致」 |
| `src/app/__tests__/cli-transport-manifest.test.ts` | vision 断言 `:141`（六个能力键）、`:323`（unknown）、`:370`（minimax = documented）、`:446/:466/:475/:485/:493` | 只在改 `vision` 声明时动（拿到成功样例 ⇒ minimax 升 `verified`；没拿到 ⇒ 不动） |

**可能需要动（app 层 / 持久化）**

- `src/app/__tests__/task-workspace-lifecycle.test.ts`（工作区登记 / 审计）
- `src/app/__tests__/task-result-envelope.test.ts`（信封投影）—— 若 referenceFiles 进 `TaskResultEnvelope`
- `src/app/__tests__/persistence/task-record-dao.test.ts`（及同目录 `task-pull-fields.test.ts` / `task-schema-v*.test.ts`）—— 若走 `task_meta` 新键或新列（**注意列清单断言**：新增列要把 persistence 里的 `slice(-N)` 列清单断言一起改，见 `task-record-dao.ts:816` 等八处 SELECT）
- `src/core/__tests__/character-model.test.ts`（`resolveCharacterModelBinding` 纯函数的测试样板；若 referenceFiles 也要一个纯函数裁决器，这是模板）

**门禁命令（照仓内既有写法，注意 eslint 的 ignorePatterns）**

- `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts --runInBand`
- `npx jest src/app/__tests__/cli-transport-adapters.test.ts src/app/__tests__/cli-transport.test.ts src/app/__tests__/task-service.test.ts src/app/__tests__/cli-transport-manifest.test.ts --runInBand`
- `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
- eslint：**只列改动文件、且不要列 `__tests__/` 目录**（`.eslintrc.cjs:55-63` 的 `ignorePatterns` 含 `scripts` / `features` 等；`__tests__` 目录若被列进命令行会被判死 —— 本仓已有踩坑记录）

---

### 1.8 文档：`MCP-SPEC.md` §2.2 与版本头

**版本头（派单说的 v1.25 与实际不符）**

```
$ sed -n '3p' docs/MCP-SPEC.md
> **状态**：第一期工具面冻结（Spec v1.45）＋ §6 v2 设计章（**未实现**，见 §6 抬头）　**性质**：规范文档（不含实现代码）
```

⇒ **实际是 v1.45，不是 v1.25**（派单文本里的 v1.25 是过期信息；`docs/MCP-SPEC.md:3136` 的最新演进行也是 v1.45，日期 2026-12-11）。
**新增可选参数按 §5.3 属「纯增量」⇒ 版本号应递增到 v1.46（主版本 +1 只在破坏性变更时；这里不动主版本号）。**

**必须改的段**

| 位置 | 内容 |
| --- | --- |
| `docs/MCP-SPEC.md:301` | `### 2.2 \`stratix_task_assign\`` —— 本次改动的正主 |
| `docs/MCP-SPEC.md:303-310` | description 段（`:303` 是 `**description**`，`:305-310` 是引用块）：加一句 referenceFiles 的「何时给 / 给了会怎样 / 不给会怎样」 |
| `docs/MCP-SPEC.md:312-345` | `**inputSchema**`（`:312`）+ 其下 JSON 块（`:314` ```` ```json ```` → `:344` `}` → `:345` ```` ``` ````）：加 `referenceFiles` 属性 |
| `docs/MCP-SPEC.md:347-369` | 返回（成功）示例（`:347` 标题 → `:349` ```` ```json ```` → `:369` ```` ``` ````）：若回执新增字段，示例要同步 |
| `docs/MCP-SPEC.md:373` | 映射行：`HudCommand.task.assign`（`src/core/types.ts` 第 1133 行）→ core/task/manager → app 层 task-service。⚠️ 这行引的行号（1133）与**实际**（`src/core/types.ts:2000`）已经对不上 —— 顺手核对 |
| `docs/MCP-SPEC.md:375` | 边界补充：写清「路径校验在派单前做、失败零副作用」+「哪些 CLI 支持 / 不支持」 |
| `docs/MCP-SPEC.md:309` | 「**错误**」行：`invalid_arguments` 的触发清单要补 referenceFiles 的几类拒收；**若新增错误码，这里也要列** |
| `docs/MCP-SPEC.md:3101` | §5.1 变更原则：「只加不删」「**加参数优于改语义**：给已有工具加**可选**参数（缺省行为不变）允许」 |
| `docs/MCP-SPEC.md:3109` | §5.3 变更分类表：「新增可选参数 ✅ ｜ 缺省行为必须与旧版一致；**schema 快照测试同步更新**」 |
| `docs/MCP-SPEC.md:3121` | §5.4：「实现与本规范**同一个 PR**」；CI 校验「改了 `src/stratix-gateway/mcp/tools/**` 必须同时改 `docs/MCP-SPEC.md`」 |
| `docs/MCP-SPEC.md:3130` | §5.5 版本演进记录：「本表**只追加**」⇒ **新增一行 v1.46**（版本 / 日期 / 变更 / 兼容性四列） |
| `docs/MCP-SPEC.md:3618` | 附录 A：返回信封与错误码总表；`:3640` 起是错误码总表 —— **新增错误码才要加行**（复用 `invalid_arguments` 则只在 `:3644` 那一行的「典型触发」列补一句） |
| `docs/MCP-SPEC.md:2770` | §3.1 投影而非新功能层 —— 若 referenceFiles 走了新的投影面，这里要同步（§5.5 里 v1.43/v1.44 都提过「§3.1 写面清单同步」） |

---

## 2. 实施契约切片计划

> **口径**：每个切片 = 一份可独立领、可独立验收的实施契约。目标一句话；写范围精确到文件；验收命令可直接跑；依赖与风险写明。
> **强弱模型标注**：
> ★★☆ = **适合弱模型**（形状明确、判据是布尔/逐字、既有先例密集、无需跨层推理）；
> ★☆☆ = 中等（需理解两条链的拼接，但判据仍可枚举）；
> ★★★ = **需强模型**（跨层设计取舍 / 真机链路 / 证据判读）。
>
> **建议顺序**：S1 → S2 → S3 → S4（S4 是终局验收，依赖前三片全部落地）。
> **强/弱分工建议**：S1、S3 的骨架与 S2 的 minimax 分支可给弱模型（★★☆）；
> S2 的「其余 adapter 拒收」策略、S4 的真机验证与失败诊断给强模型。

---

### S1 · 入参面 + 校验（core 契约 + schema + 零副作用拒收）

- **目标**：让 `stratix_task_assign` 接受一个**可选**的 `referenceFiles` 数组（绝对路径的图片文件），并在派单前把形状 / 路径 / 目录 / 体积全部校验掉，任何不合法都零副作用拒收（不建单、不派 CLI、不动 mission）。
- **写范围**（精确文件）：
  - `src/core/types.ts`（`HudCommand.task.assign` 变体 `:1999-2046` 加可选字段 `referenceFiles?: readonly string[]`，**core 契约注释同改**，因为 §5.3 规定「状态机约束变更要先改 core 契约注释」）；
  - `packages/task-engine/src/types.ts`（`CharacterTask` 加可选字段，`:98` 附近，与 `workspace?` 同型）；
  - `packages/task-engine/src/task-machine.ts`（`createQueuedTask` 入参与返回各加一处，`:78-102`）；
  - `src/core/task/manager.ts`（`assignTask` 入参 `:188` / `:328` 与两处 `createQueuedTask` 调用 `:419` / `:515`）；
  - `src/stratix-gateway/mcp/tools/task.ts`（`inputSchema.properties` 加 `referenceFiles`；handler 加取值 + 校验块，位置在 `title` 校验块 `:401-428` 之后、`dispatchCommand` `:542` 之前；`description` 与 `errors` 数组同步）；
  - `src/stratix-gateway/mcp/types.ts`（**仅当**新增宿主端口时：加 `referenceFiles`/`fileResolver` 端口声明）；
  - `src/app/services/`（**仅当**校验要走 app 层：新增一个「参考图校验」小服务，形状照 `src/app/services/context-file.ts:74-81`）；
  - `src/stratix-gateway/mcp/context.ts`（**仅当**新增端口：`createCoreMcpHost` 里条件挂载）；
  - `src/stratix-gateway/index.ts`（**仅当**新增端口：接线，形状照 `:253` / `:283` 那一带）；
  - 测试：`src/stratix-gateway/mcp/__tests__/task.test.ts`、`src/core/__tests__/` 下对应新用例文件。
- **验收命令**：
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
  - `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts --runInBand`
  - `npx jest src/core/__tests__ --runInBand`（新增 core 用例所在目录）
  - eslint：`npx eslint --cache src/core/types.ts packages/task-engine/src/types.ts packages/task-engine/src/task-machine.ts src/core/task/manager.ts src/stratix-gateway/mcp/tools/task.ts`（**不要列 `__tests__/`**）
- **依赖关系**：无（**本单起点**）。但它引出两个必须先定的口径：**(a)** 「允许目录」怎么定义（§3 待决项 1）；**(b)** 「支持图片输入的 CLI」白名单是否在 S1 就落地（建议 **不落地** —— S1 只管入参形状与路径安全，白名单留给 S2，否则 S1 要读 CLI 能力、跨了层）。
- **风险**：
  - ⚠️ **core 契约面被触碰**：`src/core/types.ts` 是全局契约文件，改动面比 `title` 先例大得多，且 §5.3 规定「状态机约束变更 ⇒ 先改 core 契约注释与状态机，再改 MCP 描述，两者同 PR」。
  - ⚠️ **「允许目录」若定义得太宽**（比如允许任意绝对路径），等于把宿主文件系统暴露给 MCP 调用方 —— 这是本功能最大的安全面。建议起步只允许 `<dataDir>/task-artifacts/` 与 `<dataDir>/textures/` 这类**已知素材目录**，不开放任意绝对路径。
  - ⚠️ **软链逃逸**：必须 realpath 后再判包含（抄 `atlas-project-contract-node.ts:43-46`），否则 `allowedDir` 里的软链能指向 `/etc/shadow`。
  - ⚠️ **层边界**：MCP 工具层零 `fs` import（§1.5 已证）。若在 `task.ts` 里直接 `fs.statSync`，会把 IO 拉进协议层 —— 违背 `types.ts:435-441` 的端口纪律，也破坏 stdio 宿主（无 dataDir）。**校验必须走宿主端口或 app 层。**
- **模型适配**：★★☆（弱模型可做）—— 判据全布尔（形状 / 存在 / 目录 / 魔数 / 体积），先例密集（`texture.ts` / `atlas-project-contract-node.ts` / `delivery-gates.ts`），照抄即可。**但「允许目录」的口径选择需要 owner 拍板，不是弱模型能自行定的。**

---

### S2 · 透传链 + minimax `--file` 映射（其余 adapter 拒收）

- **目标**：把 `referenceFiles` 从任务快照一路透传到 CLI 的 argv：minimax 走 `mcode exec … --file <path>`（逐个、可重复），**其余 adapter 一律拒收**（不静默忽略、不假装传了）。
- **写范围**（精确文件）：
  - `src/app/services/cli-transport/transport.ts`（`SpawnOptions` 加 `referenceFiles?: readonly string[] | null`，位置紧邻 `model?` `:403`；**新增一枚同型白名单**（如 `REFERENCE_FILE_FLAG_KINDS`，白名单而非黑名单 —— 照 `MODEL_FLAG_KINDS` `:347-354` 的形状与注释口径，白名单那张表「不在 manifest.ts 里」）；
  - `src/app/services/cli-transport/adapters/minimax.ts`（`buildArgs` `:352-375` 里把 referenceFiles 逐个 `args.push('--file', path)`；旗标位置按 mcode 的 flag 语义放在 prompt 之后那一层，与既有 `--model` / `--permission` 同层）；
  - `src/app/services/cli-transport/adapters/codex.ts` / `opencode.ts`（**二选一**：要么本切片也映射 `-i/--image` / `--file`，要么明确不映射并在 §1.3 的表里写清「本轮只支持 minimax」。建议 **本切片只做 minimax**，其余 adapter 在 S2 里做「显式拒收」）；
  - `src/app/services/task-service.ts`（spawn 处带 `referenceFiles`：首次执行 `:4766` 一带、steer 续段 `:4678` 一带、审批续段 `:4944` 一带、pull 回合 `:3629-3633` 一带；**「不支持就说出来」的埋点**：照 `:4747-4753` 的「模型绑定未生效」形状，记一条「参考图未生效」）；
  - `src/app/services/cli-transport/manifest.ts`（**只在拿到成功样例时**改：minimax `vision` `:429-433` 由 `documented` 升 `verified`；**没拿到就不动** —— 六家其余的 `unknown` 也不动）；
  - 测试：`src/app/__tests__/cli-transport-adapters.test.ts`、`src/app/__tests__/cli-transport.test.ts`、`src/app/__tests__/task-service.test.ts`、`src/app/__tests__/cli-transport-manifest.test.ts`。
- **验收命令**：
  - `npx jest src/app/__tests__/cli-transport-adapters.test.ts src/app/__tests__/cli-transport.test.ts src/app/__tests__/task-service.test.ts src/app/__tests__/cli-transport-manifest.test.ts --runInBand`
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
  - eslint：`npx eslint --cache src/app/services/cli-transport/transport.ts src/app/services/cli-transport/adapters/minimax.ts src/app/services/task-service.ts`
- **依赖关系**：**依赖 S1**（字段已经在 core / 快照里了）；**S1 不依赖 S2**（S1 只管入参形状）。
- **风险**：
  - ⚠️ **mcode 的旗标顺序**：`mcode exec <prompt> --output-format stream-json …` —— 现有 argv 把 prompt 放在**第二个位置**（`minimax.ts:355`），而 mcode 的 `--file` 是 commander option。实测旗标顺序对 commander 无影响，但**必须用真 argv 断言**（`cli-transport.test.ts:67` 那一套）而不是只看 `buildArgs` 返回值。
  - ⚠️ **相对路径的基准**：0.8.3 里 `--file` 的相对路径**相对 `--cwd`**（§1.3 D 段读出来的 `se(e,t)` 语义）。而 Stratix 派单时 `cwd = workspaceLease?.cwd ?? sourceCwd`（`task-service.ts:4622` 一带）⇒ **传绝对路径是唯一安全的口径**（相对路径在不同 agent 种类下基准不同，且 worktree 每次重建路径带 taskId）。
  - ⚠️ **上限要对齐**：mcode 硬上限 20 个 / 100 MB（§1.3 D 段，0.8.3 运行时原文）。S1 的入参上限**必须 ≤ 这两个数**，否则错误会从 CLI 侧以不可预期的方式冒出来（而不是从我们的守门以可读文案拒掉）。
  - ⚠️ **「其余 adapter 拒收」的两种口径**：(a) **派单前拒**（MCP 侧看角色绑的 kind，不支持就 `invalid_arguments` 拒收，零副作用）；(b) **派单后埋点**（照 `model` 的做法：照常执行 + 记一条「参考图未生效」）。**本报告建议 (a)**（省一次轮询、错误更明确），但这与 `model` 的先例不一致（`model` 走的是 b）—— **口径要 owner 拍板**（§3 待决项 2）。
  - ⚠️ **claude-code 的 `--file` 是下载语义**（`file_id:relative_path`）：如果照 minimax 的形状给它塞本地路径，**报错会非常难懂**（它会去拉远端文件）。这是「必须拒收 claude-code」的根本理由，**不要试图给它做映射**。
- **模型适配**：minimax 分支 ★★☆（弱模型可做，判据是 argv 逐字）；「其余 adapter 拒收 + opencode/codex 要不要一起做 + 派单前拒还是派单后埋点」★★★（需强模型 / owner 拍板）。

---

### S3 · 落盘 + 回执 / 信封 / 审计回读 + 文档同步

- **目标**：让 `referenceFiles` **落库可回读**（任务记录 / 回执 / 结果信封里能看到派单时给了哪几张图），并把 `docs/MCP-SPEC.md` 同步到 v1.46（§2.2 + 附录 A + §5.5 新行）。
- **写范围**（精确文件）：
  - 落盘路线**二选一**（§1.4 已分析）：
    - **路线 A（走 `task_meta` 新键，改动小）**：`src/app/services/persistence/task-record-dao.ts`（`TASK_META_KEYS` `:643-655` 加键；`TASK_META_ARRAY_KEYS` `:676` 加键；`parseTaskMeta` `:684-714` 的形状筛放行字符串数组）+ `src/app/services/task-service.ts`（`taskEventToRecord` `:1527-1560` / `pullTaskPersistFields` `:1567-1597` —— ⚠️ **push 任务当前不落 `workspace`**，referenceFiles 要落库就得在这里开一条 push 通道）。
    - **路线 B（加新列，改动大但语义干净）**：`src/app/services/persistence/task-record-dao.ts`（`ensureXxxColumn` 助手 + `CHARACTER_TASKS_DDL` `:241-268` + **八条 SELECT** `:816/:832/:888/:948/:1030/:1054/:1157/:1192` + 行映射 `:959-1017`）+ `src/stratix-database/schema-version.ts`（`TARGET_SCHEMA_VERSION` 22→23）+ `src/stratix-database/StratixDatabase.ts`（迁移链 `:302-321` + 镜像 DDL `:462-497`）。
  - 回执：`src/stratix-gateway/mcp/tools/task.ts`（`assignmentReceipt` `:115-150` 与 `stratix_task_status` 的 workspace 投影 `:751-760` —— 加 `reference_files` 段）；
  - 信封：`packages/task-engine/src/result.ts`（`TaskResultEnvelope` `:78-113` 加可选字段；⚠️ **不能塞进 `workspace`** —— 两者形状完全不同，见 §1.4）+ `src/app/services/task-result.ts:26-29` + `src/app/services/task-result-node.ts:283-380`（投影）；
  - 审计：`src/app/services/task-workspace-lifecycle-node.ts`（若要把「派单时给了几张参考图」写进工作区登记项 `:48-65` / 写入 `:244-257`，或写进 `<dataDir>/task-artifacts/<taskId>/delivery.json` `:305`）；
  - 文档：`docs/MCP-SPEC.md`（`:303-310` description、`:312-345` inputSchema JSON、`:347-369` 返回示例、`:373` 映射行、`:375` 边界补充、`:309` 错误行、`:3130` §5.5 新增 v1.46 一行、`:3644` 附录 A 该行的触发列；`:3618`/`:3640` 若新增错误码还要加行）；
  - 测试：`src/stratix-gateway/mcp/__tests__/task.test.ts`（回执 / 落库读回）、`src/app/__tests__/task-result-envelope.test.ts`（信封投影）、`src/app/__tests__/persistence/task-record-dao.test.ts`（若走路线 B，还要改列清单断言）。
- **验收命令**：
  - `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts src/app/__tests__/task-result-envelope.test.ts src/app/__tests__/persistence/task-record-dao.test.ts --runInBand`
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`
  - eslint：只列改动的实现文件
  - `git diff --check`（空白）
- **依赖关系**：**依赖 S1**（字段存在）；若走路线 B 还额外依赖 `schema-version` 的一次性升版（**升版不可与其它切片并行** —— 仓内既有的并行切片坑：编号/错误码次序/新条目区整区重建）。
- **风险**：
  - ⚠️ **`TaskResultEnvelope.workspace` 的形状不是 `TaskWorkspaceSpec`**（§1.4 已证）—— 新字段必须是**新字段**，不能想当然塞进去。
  - ⚠️ **push 不落库**：`pullTaskPersistFields` `:1582` 的 `if (task.source !== 'pull') return {};` 是硬闸。走路线 A 时若忘了在这里开口子，**功能看起来能跑、重启后读回是空** —— 这类「只在重启后暴露」的缺陷最贵。
  - ⚠️ **路线 B 的升版是全局动作**：`TARGET_SCHEMA_VERSION` 22→23 + 八条 SELECT + 镜像 DDL，改动面大；**若同一时间还有别的切片在改 schema，会撞车**（仓内记忆里已有「schema 版本清扫」与「列序断言」的坑记录）。
  - ⚠️ **文档与实现必须同 PR**（`docs/MCP-SPEC.md:3121` 的 §5.4 + CI 校验）。
  - ⚠️ **派单说 v1.25、实际 v1.45** —— 新增行必须是 **v1.46**，且 §5.5 表「只追加」，不能改旧行。
- **模型适配**：落库路线选择 + 信封字段形状 ★★★（需强模型 / owner 拍板）；纯机械的「加一个 `task_meta` 键 + 加一个回执字段 + 改文档 JSON」★★☆。

---

### S4 · 真机验证（真派单 + worker 真读到像素）

- **目标**：在**真机**上证明「有视觉能力的模型在任务内以图像形式读到了参考图」—— 不是「旗标进了 argv」，而是「模型输出的内容证明它看见了图里的像素」。
- **写范围**（精确文件 / 位置）：
  - **测试代码**（可入仓）：`src/app/__tests__/` 下新增一个 e2e-ish 用例（形状照 `src/app/__tests__/cli-transport.test.ts:67` 的真 argv 那一套，但**真 spawn**）；
  - **证据产物**（入 `reports/weak-model/` 下本功能的报告目录；**注意：不在本 S0 单的写范围内** —— S0 只写本文件）：真机跑一次留档（派单回执 + worker 输出 + argv 记录）；
  - **不得做**：不碰任何**运行中的专用实例**（不派单、不调它的 MCP、不打开它的数据目录）；真机验证必须在**本任务的隔离环境**里做。
- **验收命令**：
  - 真机跑法（**离线可复现**，不用联网查资料）：造两张**有效** PNG（截断的 8 字节 PNG 会被 opencode 报 `Image could not be decoded` —— 这是本轮踩过的坑），
    走 `mcode exec <prompt> --file a.png --file b.png --output-format stream-json`，让模型回答能区分两图的像素特征（例如「左图主色是什么」）；
  - 判定：**模型输出里出现只有「看过图」才可能说出的内容**（颜色 / 形状 / 文字），而不是「已收到 2 个附件」这种复述；
  - 自动化断言：`npx jest <新增用例> --runInBand`；
  - 证据落档：`git diff --check` + 报告入库。
- **依赖关系**：**依赖 S1 + S2 全部落地**（真派单才带得上 `--file`）。
- **风险**：
  - ⚠️ **本机 `mcode` 跑不起来**（better-sqlite3 ABI 不匹配：宿主 Node 24 的 `NODE_MODULE_VERSION 137` vs 该包要的 147）⇒ 真机验证**不能靠宿主 node 直接跑 mcode**；仓内 minimax adapter 走的是 `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode`（`minimax.ts:97-106`），**必须走这条链**才能拿到匹配的 ABI。
  - ⚠️ **模型侧不可控**：mcode 需要登录态 / API key（`reports/agent-compat/task-217-01/report.md:110` 记过：headless exec 路径需要 env 注入 API key）。**凭据不可得 ⇒ S4 降级为「argv 落位 + 人工看图」**，此时**不要**把 manifest 的 `vision` 升 `verified`。
  - ⚠️ **「模型看见了」与「模型猜对了」要分开**：本轮 opencode 实测出现「两图 → 答 2 images, Red, white」（蓝图被说成 white）⇒ **颜色判读不精确**。真机断言应挑**大色块、区分度极高**的图，别用需要精细视觉的图。
  - ⚠️ **别把 S4 的证据当 S2 的验收**：S2 的验收是 argv 逐字；S4 是端到端像素证据。两者分开写。
- **模型适配**：★★★（需强模型 —— 要判读「模型输出是否真的构成像素证据」，以及在凭据 / ABI 受阻时决定降级路径并如实标注）。

---

### 切片之间的边界速查

| 切片 | 强/弱 | 触动 core 契约 | 触动 DB schema | 触动 MCP-SPEC | 需真机 |
| --- | --- | --- | --- | --- | --- |
| S1 入参 + 校验 | ★★☆（+ owner 拍板口径） | ✅（`src/core/types.ts`） | ❌ | ✅（§2.2） | ❌ |
| S2 透传 + `--file` | ★★☆/★★★ | ❌ | ❌ | ❌ | ❌（argv 层） |
| S3 落盘 + 回读 + 文档 | ★★★/★★☆ | ❌ | ⚠️（路线 B 要升版） | ✅（§2.2 + §5.5 + 附录 A） | ❌ |
| S4 真机验证 | ★★★ | ❌ | ❌ | ❌ | ✅ |

---

## 3. 未核实 / 拿不准的

1. **「允许目录」的定义没有既定口径** —— 全仓 grep `allowedDir` / `authorizedDir` / `allowedRoots` / `rootDir` ⇒ 无命中；`delivery-gates.ts:51-71` 的 `normalizeRepoRelativePath` 管的是 **repo-relative 写路径**，不是「参考图从哪读」。本报告建议起步只允许 `<dataDir>/task-artifacts/` 与 `<dataDir>/textures/>` 这类已知素材目录，但**这是建议不是结论**，需 owner 拍板。（另注：`texture.ts:12` 的 `TEXTURES_DIR` 用 `process.cwd()`，而 `src/stratix-gateway/index.ts:233` 用 `dataDir` —— **两处不一致**，别照抄前者。）
2. **「不支持图片输入的 CLI」该在派单前拒还是派单后埋点** —— `model` 的先例是**派单后埋点**（`task-service.ts:4747-4753`，理由是「绑了模型却用默认模型跑」不能静默），而「文件不存在 / 目录不允许」这类**入参问题**按 `title` 的先例是**派单前拒**。两者可以并存，但**「CLI 不支持」这一类归哪边**没有先例，需要 owner 拍板（切片 S2 的风险条目）。同理，「要不要新增专用错误码」也未定（§1.6）。
3. **codex / opencode 要不要在本轮一起支持** —— help 与实测都能证实它们能吃图（codex `-i/--image <FILE>...`；opencode `--file` 实测可挂两图），但仓内 adapter 今天一个都没映射。**「只做 minimax」是保守选择，不是唯一正确选择**；owner 需要决定本轮的能力范围。
4. **opencode `--file` 的「可重复」只有实测证据，没有 help 证据** —— `opencode run --help` 把它写成单值 `--file, -f string`，而本轮实跑两张图都被挂上（模型答「2 images」）。**help 与运行时不一致**这件事本身值得记一笔：adapter 映射不能照抄 help。
5. **mcode 能不能真的把图读进去，本轮未验证** —— 本机 `mcode exec --file` 的真调用因 better-sqlite3 ABI 不匹配（宿主 Node 24 = `NODE_MODULE_VERSION 137`，该包要 147）而失败。已取得的是：0.8.3 包的**运行时源码**（旗标定义 + 20 个 / 100 MB 上限 + mime 查表 + 相对路径基准）与**归档 help 快照**；未取得的是「模型看见像素」的端到端证据 ⇒ manifest 里 minimax 的 `vision` 仍应保持 `documented`（`manifest.ts:429-433`），**不升 `verified`**。
6. **本机 mcode 是 0.8.8、仓库 pin 的是 0.8.3** —— 两个版本的 `exec --help` 里 `--file` 文案逐字相同 ⇒ 旗标存在性稳定；但**上限数字（20 / 100 MB）是只从 0.8.3 的包里读出来的**，0.8.8 是否同值**未核**。
7. **「落库路线 A 还是 B」未定** —— 路线 A（`task_meta` 新键）改动小，但必须额外解决 `pullTaskPersistFields` `:1582` 的 push 不落库闸；路线 B（加列）语义干净但要 `TARGET_SCHEMA_VERSION` 22→23 + 八条 SELECT + 镜像 DDL，且**与其它切片的 schema 改动互斥**。
8. **`docs/MCP-SPEC.md:373` 的映射行引的行号已过期** —— 它写「`src/core/types.ts` 第 1133 行」，实际 `HudCommand.task.assign` 在 `src/core/types.ts:2000`。本单只读、不改；但实现切片若动到那一段，顺手核对（**这属于「与本单无关的既有缺陷」，只是记录**）。
9. **`MCP-SPEC.md` 的实际版本是 v1.45（派单说 v1.25）** —— 本报告按仓库实际写；新增可选参数按 §5.3 属纯增量 ⇒ 演进记录新增 **v1.46** 一行。
10. **`referenceFiles` 的入参上限值**（条数 / 单文件体积 / 总体积）本报告只给了**必须对齐 mcode 硬上限（20 / 100 MB）**这个约束方向，**没有给具体数** —— 具体值需与「允许目录」口径一起拍板，且应**小于** mcode 的上限（留余量），否则错误从 CLI 侧冒出而不是从守门冒出。
11. **`TaskResultEnvelope` 加字段会影响哪些消费方** —— 本轮只查了 `packages/task-engine/src/result.ts:78-113` 与 `src/app/services/task-result-node.ts:283-380` 两处；**没有全仓枚举所有读 `TaskResultEnvelope` 的消费方**（UI / CLI / 报告）。加可选字段理论上向后兼容，但**未核实有没有「按全量键读信封」的消费方**（仓内 v1.30/v1.43 的演进记录里出现过这类警告）。
12. **本单的验收结果（基线，不是对功能的验证）** —— 本单**未改任何源码**，所以下面四项只是「基线绿」的证据，**不构成对 referenceFiles 功能的任何验证**：
    - `npm run typecheck` ⇒ exit 0
    - `npm run typecheck:app` ⇒ exit 0
    - `npm run typecheck:tests` ⇒ exit 0
    - `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts --runInBand` ⇒ **1 suite / 67 tests 全过**，4.9 s
    - `git diff --check` ⇒ 无输出、exit 0（提交后另跑 `git diff --check origin/master..HEAD`，同样无输出、exit 0）
    ⇒ 功能本身的验证在 §2 的 S4（真机像素证据）里，**本单没有做、也不该做**。
