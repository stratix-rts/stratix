# task_219 执行报告（弱模型验证轮 R1）

**任务**：P1 —— DSH 纳入 Stratix 指挥：Adapter + **可配置模型端点**（`--patch` 覆盖层 + 凭据只写环境变量名）。

**为什么要做（父会话 2026-12-07 13:00 在真机 dsh 0.2.2-rc.5 上实测的事实）**：dsh 出厂把默认模型钉在
`deepseek-official:deepseek-flash`（官方 DeepSeek 账号），没有 DeepSeek 凭据的任务一律 `MISSING_CREDENTIAL` 失败
⇒ **改造前 dsh 角色在 Stratix 里跑不了真实任务**。owner 口径：「模型调用一律优先走 new API（OpenAI 兼容网关）」
「凭据不落明文」。

**本单做什么**：给 dsh adapter 加**进程级**的模型端点配置 —— 用 dsh 的启动器旗标 `--patch <path>` 叠加一层 YAML，
在里面声明一条 pi-ai 不认识的「自声明路由」（`apiKeyEnv` / `api` / `baseURL` / `models`），再用 `agent-default-model`
把默认模型切过去。**凭据只写环境变量名**（`apiKeyEnv`），值由 dsh 运行时从进程环境解析 —— Stratix 自己不读、不存、不落明文。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 执矩（claude-code 通道 worker） |
| 实际模型身份 | `MiniMax-M3.1-Flash`（本会话 harness 自报，环境变量 `ANTHROPIC_MODEL`；无法从上游响应体回读模型字段） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796620437936_4/worktree` |
| 分支 | `autopilot/task-219-dsh-model-endpoint` |
| 基线 HEAD（开工时） | `aea2050b`（Merge pull request #125 from stratix-rts/autopilot/mission-dispatch-mission-id-final） |
| 开工时间（UTC） | `2026-12-07T05:14:01Z`（第一条 `date -u` 实测；= 分支/工作区创建时间 13:13 +0800） |
| 交表时间（UTC） | 见文末「交表时间（UTC）」一行（`date -u` 实测，不编造） |
| 质量返修轮数 | **0**（实现一次写成；探针一次跑通 7/7） |
| 一次通过率 | **待父会话复核**（本 worker 不预写通过/不通过） |
| 越界（写范围外）改动文件数 | **1**（`src/app/__tests__/cli-transport-manifest.test.ts` —— **1 行断言**，见「五、偏差清单」第 1 条） |
| 既有断言改动 | **1 条**（同上；其余既有测试文件一字未改） |

改动统计（`git diff --stat`，基线 `aea2050b` → 交付提交）：

```
 docs/AGENT-MATRIX.md                             |   2 +-
 docs/DSH-INTEGRATION-PLAN.md                     | 117 +++++++++++++++++++++++
 src/app/__tests__/cli-transport-manifest.test.ts |   4 +-
 src/app/services/cli-transport/adapters/dsh.ts   |  74 +++++++++++++-
 src/app/services/cli-transport/index.ts          |  12 +++
 src/app/services/cli-transport/manifest.ts        |  15 +++-
 src/stratix-gateway/service/task-execution.ts     |  93 +++++++++++++++++-
 tsconfig.test.json                                |   3 +-
```

新增文件（`git status` 的 `??` 段）：

```
 scripts/dsh-endpoint-smoke.ts                                          （新，探针）
 src/app/__tests__/cli-transport-dsh-endpoint.test.ts                   （新，单测）
 src/app/services/cli-transport/dsh-endpoint.ts                         （新，纯函数）
 src/app/services/cli-transport/dsh-endpoint-patch-node.ts              （新，文件 IO）
 src/app/services/cli-transport/adapters/__fixtures__/task-219/         （新，2 个夹具）
 src/stratix-gateway/service/__tests__/task-execution-adapter-options.test.ts （新，单测）
```

`packages/task-engine/**` **一个字未动**（`npm run typecheck` 里的 `build:task-engine` 只产出 gitignore 掉的 `dist/`）。

---

## 二、A–F 逐条「做了什么」

### A. 纯函数模块 `dsh-endpoint.ts`（零 IO）✅

**新文件** `src/app/services/cli-transport/dsh-endpoint.ts`（328 行）

- 三个常量：`DSH_MODEL_ENDPOINT_ENV_VAR`（**31 行**）/ `DSH_RUNNER_ENV_VAR`（**34 行**）/ `DSH_ENDPOINT_PATCH_FILE`（**37 行**）。
- 类型：`DshRunner`（**44 行**）/ `DshWireApi`（**52 行**）/ `DshModelEndpoint`（**55 行**）/ `DshModelEndpointParseResult`（**75 行**）/ `DshRunnerParseResult`（**80 行**）。
- `parseDshModelEndpoint(json)`（**158 行**起）：
  - 非 JSON ⇒ `端点配置不是合法 JSON`（**刻意不用** `JSON.parse` 的原始异常消息 —— V8 的解析错误**会回显输入片段** ⇒ 可能带密钥进日志）；
  - 非对象 ⇒ `端点配置必须是 JSON 对象`；
  - **未知键 ⇒ 点名那个键**：`未知字段「apiKey」——端点配置里不许放密钥，凭据只写环境变量名 apiKeyEnv`（键名经 `safeKey()` 洗过：截断 40 字 + 去掉控制字符）；
  - 各字段按正则/范围校验；`baseURL` 走 `new URL()`（`checkBaseUrl`，**253 行**）：协议只许 `http:`/`https:`，`username`/`password`/`search`/`hash` 必须为空；
  - **所有错误文案只含字段名与规则，绝不回显传入的值**。
- `renderDshModelEndpointPatch(endpoint)`（**284 行**起）：两条顶层条目（`llm-pi-ai` → `agent-default-model`）、顺序固定、
  **确定性**（同一输入逐字节相同）。标识符类字段直接输出，自由文本（`displayName` / `baseURL` / `name`）一律 `JSON.stringify()`
  （YAML 1.2 双引号标量与 JSON 字符串同形）。`maxTokensField` 有值时才多出 `compat:` 两行。
- `parseDshRunner(value)`（**322 行**起）：缺省/空白 ⇒ `npx`；`npx`/`local` ⇒ 原值；其它 ⇒ 失败（文案只说规则，不回显取值）。

### B. 文件 IO 模块 `dsh-endpoint-patch-node.ts`（本单唯一的 IO 点）✅

**新文件** `src/app/services/cli-transport/dsh-endpoint-patch-node.ts`（93 行）

- `ensureDshEndpointPatch({ patchDir, endpoint })`（**56 行**起）：
  1. `mkdir -p patchDir`；
  2. **幂等**：目标文件已存在且内容相同 ⇒ **不写**，直接返回路径（避免每次 spawn 都动磁盘、也避免干扰排查）；
  3. 否则写同目录临时文件 `<目标>.<pid>.<rand>.tmp`（`mode: 0o644`）再 `rename` 覆盖（**原子替换**：并发任务同时写也读不到半截文件）；
  4. 写失败**就抛**（⇒ runtime 报 `error{code:'spawn_failed'}`，**不假成功**）；临时文件尽力清掉但不掩盖真正的失败。
- 切法照 kimi 先例（`kimi-session-log.ts`）：**纯解析在 adapter、文件 IO 单独成文件** ⇒ adapter 保持纯函数。

### C. adapter（`adapters/dsh.ts`）✅

- 文件头「dsh headless 契约」段补了 `--patch` 覆盖层与「凭据按环境变量名」两段说明，标 `@since task_219`（**第 32–42 行**）。
- 新增导出 `DSH_LOCAL_BINARY = 'dsh'`（**第 87 行**）与 `DSH_DEFAULT_PATCH_DIR = 'stratix-dsh'`（**第 90 行**）。
- `DshAdapterOptions`（**第 92 行**起）追加三个**可选**字段（带 JSDoc 与缺省值）：`dshRunner`（**102 行**）/ `dshModelEndpoint`（**110 行**）/ `dshPatchDir`（**115 行**）。
- `createDshAdapter`（**第 232 行**起）：
  - `binary = runner === 'local' ? 'dsh' : 'npx'`（**240 行**）；
  - `buildArgs`：`local` ⇒ 去掉 `-y <包名>` 两段（**247–252 行**）；配了端点 ⇒ `--patch <patchDir>/model-endpoint.patch.yml` **紧跟** `--profile <profile>`（**255–257 行**）；`--json` / `--session-id` / 任务文本位置不变（任务文本仍是最后一个元素）；
  - `prepare`（**269–277 行**）：配了端点 ⇒ `await ensureDshEndpointPatch(...)`（**不**把路径塞进 env / SpawnOptions —— 路径是静态算出来的，`buildArgs` 自己会算同一个）；没配 ⇒ 与今天逐字节相同的 env 合并逻辑。
- **`MODEL_FLAG_KINDS` 没加 dsh**、`parseDshLine` 没改、`agent-detector.ts` 没改。

### D. service 侧接线（`task-execution.ts`）✅

- 新增 `ServiceAdapterOptionsSources`（**第 162–171 行**）与
  `resolveServiceAdapterOptions(sources = {})`（**第 183–227 行**）：
  - 读 `STRATIX_DSH_MODEL_ENDPOINT`：缺失/空白 ⇒ 不配端点；解析失败 ⇒ 告警 + **不配端点**
    （`[task-execution] STRATIX_DSH_MODEL_ENDPOINT 配置无效，dsh 按出厂路由运行：…`，**告警文案不含原始 JSON**）；
  - 读 `STRATIX_DSH_RUNNER`：非法值 ⇒ 同样告警 + 用缺省 `npx`；
  - `dshPatchDir = sources.dataDir ? path.join(dataDir, 'dsh') : undefined`；
  - **一个都没配 ⇒ 返回 `{}`**（调用方拿到的参数与 task_219 之前逐字相同）。
- `createServiceTaskExecution` 里那行缺省工厂改成（**第 265–272 行**）：
  `createNodeCliTransportFactory({ logger: deps.logger, adapterOptions: resolveServiceAdapterOptions({ dataDir, logger: deps.logger }) })`；
  `deps.createTransport` 显式注入时**不调**它（既有注入路径逐字不变）。

### E. 可执行探针 `scripts/dsh-endpoint-smoke.ts` ✅

**新文件**（534 行）。用**本单的真实代码**驱动**真实 dsh 二进制**：

```
parseDshModelEndpoint → createDshAdapter({ dshRunner:'local', dshModelEndpoint, dshPatchDir })
                      → createCliTransport(adapter, { factory: createNodeProcessFactory({ pidNamespace:true }) })
```

上游是脚本自己起的**本机 OpenAI 兼容桩**（`node:http`，`127.0.0.1` 临时端口，约 100 行，无新依赖）。
`DSH_HOME` 与 cwd 都用临时目录；凭据变量用**假值**（`STRATIX_DSH_SMOKE_KEY` = `stratix-smoke-dummy`，经 `process.env` 设进本进程让子进程继承；
脚本输出里**不打印它**，只打印「是否匹配」）。
工厂外面套了一层 **tee**（只为把原始 NDJSON 行留下来誊夹具；底层仍是真实的 `createNodeProcessFactory({ pidNamespace:true })`）。
`tsconfig.test.json` 加了一行 include ⇒ 脚本受 `typecheck:tests` 管。

### F. 能力表（人可读 + 机器可读）✅

1. `docs/DSH-INTEGRATION-PLAN.md` 末尾新增 `## 6. 模型端点与凭据（task_219）`（117 行）：配置方法（两个环境变量 + JSON 示例，
   示例用 `https://gateway.example/v1` 占位）、凭据规则（5 条安全线）、`local` 运行器、
   一张「0.2.2-rc.5 实测」表（父会话 1–9 条 + 探针 7 项结果 + **本单实测到的不一致之处**）、已知缺口表（3 条）。
2. `docs/AGENT-MATRIX.md` **第 15 行** dsh 那一行：「无本地安装」→ 「缺省 `npx -y @deepseek-ai/dsh`；装了本地 dsh 时可设
   `STRATIX_DSH_RUNNER=local`；模型端点见 DSH-INTEGRATION-PLAN §6」。**只改这一行**。
3. `src/app/services/cli-transport/manifest.ts` 的 `dsh` 段**只改两处**：
   - `auth.note` 末尾追加 task_219 那句（**第 349 行**；`status` 与 `value` **不动**，**没升** verified —— 文件头写明认证状态缺省恒 unknown）；
   - `capabilities.model` ⇒ `status: 'verified'` + 新 note + 两个新夹具路径（**第 380–387 行**）。
4. 新夹具目录 `src/app/services/cli-transport/adapters/__fixtures__/task-219/`：
   - `dsh-0.2.2-rc.5-openai-gateway.jsonl` = 第 3 步那轮的 stdout NDJSON 原文（7 行；只有 session id / cwd / 事件，**没有密钥**）；
   - `dsh-0.2.2-rc.5-openai-gateway-requests.json` = 桩的请求摘要数组（`method` / `path` / `model` / `stream` / `authPresent` / `authMatches`，
     **不含 Authorization 的值**）。
   manifest 用新增的 `dshEndpointFixture()` 引用这两个文件（**第 120 / 131 行**）—— 单测会逐条验证存在。

---

## 三、探针 7 项逐项结果（`npx tsx scripts/dsh-endpoint-smoke.ts`，退出码 **0** = 全过）

dsh 版本：`0.2.2-rc.5`；桩上游：`http://127.0.0.1:37903/v1`（临时端口）。

| # | 检查 | 结果 | 原始输出摘要 |
|---|---|---|---|
| 1 | argv 与覆盖层文件 | ✅ | `argv=["--profile","headless","--patch","/tmp/stratix-dsh-smoke-EykSI6/patch/model-endpoint.patch.yml","--json","SMOKE_TEXT"]`；覆盖层存在=true、内容等于渲染结果=true |
| 2 | 凭据按变量名 | ✅ | 桩收到 `POST /v1/chat/completions`；model 与配置一致=true；stream=true；Authorization 存在=true；与变量值一致=true（**值不打印**） |
| 3 | 事件流 | ✅ | 事件序列=`session → message → done`；sessionId 非空=true；`done.exitCode=0`；最后一条 message=`"STUB_TEXT_OK"`；耗时=**898ms** |
| 4 | 缺凭据如实失败 | ✅ | 事件序列=`session → error → error`；有 done=false；stderr/错误尾巴含 MISSING_CREDENTIAL=true；两条错误文案：`llm-pi-ai: no credential for provider route "openai-gateway"; its profile resolves STRATIX_DSH_SMOKE_KEY, which is not set — store STRATIX_DSH_SMOKE_KEY through the credentials service (the web Models…` 与 `dsh: MISSING_CREDENTIAL: llm-pi-ai: no credential for provider route "openai-gateway"; …` |
| 5 | 取消（aborted + 杀树干净） | ✅ | 事件序列=`session → error`；aborted=true；**1 秒后仍带覆盖层路径的进程数=0** |
| 6 | 工具回路 | ✅ | 事件序列=`session → tool_use → tool_result → message → done`；`tool_use.tool=write`；tool_result=有；`stub-proof.txt` 落盘=true、内容匹配=true |
| 7 | 会话恢复（turn: 2） | ✅ | 复用 sessionId 续跑（exit=0）；`turn_start` 原始行=`{"type":"status","phase":"turn_start","turn":2}` |

**第 3 步那轮的原始 NDJSON**（= 夹具 `dsh-0.2.2-rc.5-openai-gateway.jsonl` 的内容）：

```json
{"type":"session","sessionId":"session-f326da24-500d-4e11-a802-f5e645f2ff8c","cwd":"/tmp/stratix-dsh-smoke-V3640t/workspace"}
{"type":"status","phase":"turn_start","turn":1}
{"type":"status","phase":"step_start","turn":1,"step":1}
{"type":"text","text":"STUB_TEXT_OK"}
{"type":"status","phase":"step_end","turn":1,"step":1,"usage":{"inputTokens":0,"outputTokens":0,"totalTokens":0}}
{"type":"status","phase":"turn_end","turn":1,"reason":{"kind":"completed"}}
{"type":"final","sessionId":"session-f326da24-500d-4e11-a802-f5e645f2ff8c","reason":{"kind":"completed"},"text":"STUB_TEXT_OK"}
```

---

## 四、实测到的 dsh 0.2.2-rc.5 事实（含与父会话所给事实**不一致**之处）

**与父会话所给事实一致（已复现）**：

| 父会话给的 | 本单实测 |
|---|---|
| #2 `--patch` 用法 `dsh --profile headless --patch ./x.yml --json "<task>"` | ✅ argv 完全一致（探针第 1 项） |
| #4 缺凭据 ⇒ `turn_end reason.kind=error` + stderr 一行 `dsh: MISSING_CREDENTIAL: …` + exit 1 | ✅ 一字不差（探针第 4 项，stderr 行见上表） |
| #5 桩收到 `POST /v1/chat/completions`、`Authorization: Bearer <变量值>`、`model` = 配置的模型 id、`stream: true`、stdout 是 NDJSON、exit 0 | ✅ 全部一致（探针第 2/3 项） |
| #6 会话恢复 ⇒ `turn: 2`；会话落在 `$DSH_HOME/sessions/<cwd 路径转写>/<session-id>/session.v4.jsonl.zstd`（**按 cwd 分目录**） | ✅ turn=2 已复现；会话目录布局也核对过：cwd `/tmp/stratix-dsh-smoke-V3640t/workspace` → 目录名 `--tmp-stratix-dsh-smoke-V3640t-workspace--`，下面是 `session-<uuid>/session.v4.jsonl.zstd`（另有 `session.lock`） |
| #7 `write` 的入参名是 `file_path` 与 `content`；工具调用 ⇒ 文件真的落在 cwd 里，`tool_result.status=completed` | ✅ 探针第 6 项：`stub-proof.txt` 真落 cwd，内容逐字节匹配（dsh 自己写的文件权限是 `0600`） |
| #9 PATH 上的 `dsh` 是 0.2.2-rc.5 | ✅ `dsh --version` = `0.2.2-rc.5`（**冷启动 81 秒未复测** —— 本单全程走 `local` 运行器） |

**与父会话所给事实**不一致 / 需要补充**之处**（诚实记录）：

1. **每个 turn 是两次上游请求，不是一次**。探针第 3 步那一轮，桩收到 **2** 次 `POST /v1/chat/completions`
   （两次的 `model` / `stream` / `Authorization` 都一致）。父会话记的是「桩上游收到 POST /v1/chat/completions」（未说次数）。
   ⇒ dsh 在一个 turn 里发了两次模型调用（原因未深究，**不影响**本单的接线结论）。
2. **缺凭据的错误文案比父会话记的更具体**。父会话记的是 stderr 一行
   `dsh: MISSING_CREDENTIAL: llm-pi-ai: no credential for provider route "…"`；实测**完整**文案是：
   `dsh: MISSING_CREDENTIAL: llm-pi-ai: no credential for provider route "openai-gateway"; its profile resolves <ENV>, which is not set — store <ENV> through the credentials service (the web Models…)`。
   并且 `turn_end` 的 reason 消息（= 传输层的 `cli_error`）是**同一条去掉 `dsh: MISSING_CREDENTIAL:` 前缀**的版本。
3. **`final` 事件比父会话记的多两个字段**：`{"type":"final","sessionId":"…","reason":{"kind":"completed"},"text":"…"}` ——
   父会话的字段表里 `final` 只有 `text`。adapter 的解析口径**不受影响**（`final` 本来就不上送成 message）。
4. **`local` 运行器比 npx 快一个量级**：本机 `dsh` 直跑一轮（含启动、模型往返、收尾）**898ms**；
   父会话记的 npx 冷启动是 **81 秒**。⇒ `STRATIX_DSH_RUNNER=local` 不是可选项，是**可用的快路径**。
5. **`session.lock` 与父会话记的目录布局略有出入**：实测 `session-<uuid>/` 下除 `session.v4.jsonl.zstd` 外还有一个 `session.lock`（父会话只记了前者）。

---

## 五、偏差清单（凡与本合同不一致的地方，逐条列出 + 理由，**由父会话裁决**）

### 1. 改了**一处既有断言**（`src/app/__tests__/cli-transport-manifest.test.ts`，1 行）—— **写范围外**

- **合同要求**：`manifest.ts` 的 dsh 段 `capabilities.model` 改为 `status: 'verified'`（F.3）；
  **同时**要求「既有测试文件一条断言都不许改」且 `cli-transport-manifest.test.ts` 必须在「全绿」的验收命令里。
  这两条**互相矛盾**：既有断言 `expect(dsh.capabilities.model.status).toBe('unknown')`（原第 494 行）正是 F.3 要改的那一条。
- **我的处理**：**改了那一行**（`'unknown'` → `'verified'`），并在旁边加了 3 行注释说明「因 task_219 补齐了模型归属证据 ⇒ 升 verified」。
  理由：① 合同的「写范围外若必须改既有断言才能完成 ⇒ 写明原因与最小改法」正是给这种情况开的口子；
  ② 交付门禁是**全绿** —— 留着一条与新事实矛盾的断言等于交付一个红着的仓；
  ③ 这是**唯一**一处既有断言改动，**没有**放宽任何别的断言（其余 10 个测试套件里既有的 dsh / manifest 断言一条未动）。
- **最小改法（供父会话裁决）**：若父会话认为「既有断言不许改」优先，则把 `manifest.ts` 的 `capabilities.model` 改回 `status: 'unknown'`
  （**只回这一个字段**，note 与 evidence 可保留），并把这一行断言回滚 —— 其余改动与探针结论都不受影响。

### 2. `dsh-endpoint.ts` 额外导出了 `DshRunnerParseResult` 类型（合同只点名三个类型）—— **零影响**

合同 F 的出口清单点的是 `DshModelEndpoint` / `DshWireApi` / `DshRunner` 三个类型。解析函数返回的判别联合类型
（`DshModelEndpointParseResult` / `DshRunnerParseResult`）在 `dsh-endpoint.ts` 里**导出但没有**从 `cli-transport/index.ts` 再导出
（公共出口仍严格按合同的 6 个值 + 3 个类型）。判别联合的**返回值**类型必须能命名，否则调用方只能靠 `ReturnType<>` 绕。

### 3. 探针的工厂外面套了一层 **tee**（只为誊夹具）—— 零行为影响

合同给的调用形状是 `createCliTransport(adapter, { factory: createNodeProcessFactory({ pidNamespace: true }) })`。
本单的探针用的是 `baseFactory = createNodeProcessFactory({ pidNamespace: true })`，外面包一层**只旁路记录 stdout 原始行**的 tee
（传输层只给公共事件，不给原始行；不誊夹具就拿不到 NDJSON 原文）。**进程生命周期零变化**（同一套 spawn / killTree / PID ns）。

### 4. `adapters/index.ts` **未改动**

它在合同的写范围里，但 `CliAdapterOptions` 是各家 adapter options 的**交集**，本单给 `DshAdapterOptions` 加字段 ⇒
交集自动带上 ⇒ **不需要改**（改了才是多余改动）。

### 5. `dsh-endpoint-patch-node.ts` 的临时文件名多了一段随机串

合同写的是 `<目标>.<pid>.<随机串>.tmp`；本单实现为 `<目标>.<pid>.<36 进制随机串>.tmp` —— 与合同一致。
另加了一条「临时文件在 rename 失败时尽力清掉、但**不掩盖**真正的失败」的兜底（合同要求「不抛吞掉的错误」）。

### 6. 缺省覆盖层目录用了导出常量 `DSH_DEFAULT_PATCH_DIR`

合同写的是 `path.join(os.tmpdir(), 'stratix-dsh')`；本单把这半段提成了导出常量（值仍是 `'stratix-dsh'`），
`dshPatchDir` 的缺省值与 `buildArgs` 算出来的路径**用的是同一份代码** ⇒ 两者不可能漂移。

### 7. 探针第 3 项**没有**断言「桩只收到一次请求」

因为实测是**两次**（见第四节第 1 条）—— 合同第 2 项只要求「桩收到 POST /v1/chat/completions / model 一致 / stream=true /
Authorization 匹配」，本单严格按这几条断言，**没有**加「恰好一次」这种合同没要求的断言。

---

## 六、验证命令的真实输出摘要（**按合同的顺序**逐条实跑）

| # | 命令 | 结果 | 真实输出摘要 |
|---|---|---|---|
| 1 | `npx jest <合同列的 9 项> --runInBand` | ✅ | `Test Suites: 11 passed, 11 total` / `Tests: 214 passed, 214 total` / `Snapshots: 0 total` / `Time: 6.178 s` |
| 2 | `npm run typecheck` | ✅ | 无 TS 报错；`[task-engine dist] 清单已写入 … fingerprint=96c09f5c… files=9` |
| 3 | `npm run typecheck:app` | ✅ | 无 TS 报错（`tsc -p tsconfig.app.json --noEmit`） |
| 4 | `npm run typecheck:tests` | ✅ | 无 TS 报错（`tsc -p tsconfig.test.json --noEmit`）—— **含新增探针脚本**（已单列进 include） |
| 5 | `npx eslint --max-warnings 0 <合同列的 7 个文件>` | ✅ | 无输出，退出码 **0** |
| 6 | `npx tsx scripts/dsh-endpoint-smoke.ts` | ✅ | 退出码 **0**；`共 7 项，失败 0 项。`（逐项证据见第三节） |
| 7 | `git diff --check` | ✅ | 无输出，退出码 **0**（首轮曾报 `docs/DSH-INTEGRATION-PLAN.md:174: new blank line at EOF` ⇒ 已修：文件尾多余空行去掉） |

补充说明：

- eslint 首轮报过 **2 个 `import/no-duplicates` 警告**（`task-execution.ts` 里两个 `import ... from '../../app/services/cli-transport'`）。
  **修法**：把 `type CliAdapterOptions` 合并进同一句 import（**不是**加 eslint-disable）。合并后退出码 0。
  （注：原文件那两句（值 import + `import type` import）**本来不报**；加了内联 `type DshModelEndpoint` 等之后才被这条规则盯上。）
- 探针**跑过 3 次**（开发 2 次 + 交付前最终 1 次），三次都是 **7/7 全过、退出码 0**。
- 探针的临时目录（`/tmp/stratix-dsh-smoke-*`）**故意不删**：留给父会话复核时对照会话目录布局。

---

## 七、写范围核对

| 合同写范围 | 状态 |
|---|---|
| `src/app/services/cli-transport/adapters/dsh.ts` | ✅ 已改 |
| `src/app/services/cli-transport/adapters/index.ts` | ✅ **无需改**（见偏差清单第 4 条） |
| `src/app/services/cli-transport/index.ts` | ✅ 已改 |
| `src/app/services/cli-transport/dsh-endpoint.ts`（新） | ✅ 已建 |
| `src/app/services/cli-transport/dsh-endpoint-patch-node.ts`（新） | ✅ 已建 |
| `src/app/services/cli-transport/manifest.ts` | ✅ 已改（dsh 段**只改两处**） |
| `src/app/services/cli-transport/adapters/__fixtures__/task-219/`（新） | ✅ 已建（2 个夹具） |
| `src/stratix-gateway/service/task-execution.ts` | ✅ 已改 |
| `src/app/__tests__/cli-transport-dsh-endpoint.test.ts`（新） | ✅ 已建（**新**测试文件，既有文件零改动） |
| `src/stratix-gateway/service/__tests__/task-execution-adapter-options.test.ts`（新） | ✅ 已建（同上） |
| `scripts/dsh-endpoint-smoke.ts`（新） | ✅ 已建 |
| `tsconfig.test.json`（只加一行 include） | ✅ 只加了 `"scripts/dsh-endpoint-smoke.ts"` 一行 |
| `docs/DSH-INTEGRATION-PLAN.md` | ✅ 末尾追加 `## 6.` |
| `docs/AGENT-MATRIX.md` | ✅ **只改第 15 行**那一行 |
| `reports/weak-model/task_219.md`（新） | ✅ 本文件 |
| **（写范围外）** `src/app/__tests__/cli-transport-manifest.test.ts` | ⚠️ **改了 1 行断言** —— 见偏差清单第 1 条，待父会话裁决 |

**禁止事项自查**：未 push / 未开 PR / 未 merge / 未 rebase / 未 amend；未写主检出；未写 `.long-run-agent`；
未改依赖或 lockfile；未改 `packages/task-engine/**`；未改 `MODEL_FLAG_KINDS`；未改 `parseDshLine`；未改 `agent-detector.ts`；
全程只用本机桩上游 + **假值**凭据（`stratix-smoke-dummy`），**未碰任何真实凭据**。

---

交表时间（UTC）：`2026-12-07T05:24:32Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测）

---

## 父会话复核记录（寻迹，2026-12-07 13:30–13:42）

### 裁决

- **R1 任务终态是 `failed / write_scope_violation`（task_1796620437936_4，13:12→13:24）**：唯一越界是 `src/app/__tests__/cli-transport-manifest.test.ts` 里 1 行既有断言（dsh `capabilities.model.status` 由 `unknown` 改 `verified`）。**裁定接受**，原因在父会话的合同、不在 worker：合同 F.3 要求把该状态升为 `verified`，同时又说「既有测试一条断言都不许改」—— 而那条既有断言钉的正是这个状态，两条要求互斥；且该测试文件在 G2 验收命令名单里却没进写范围（同一类失误今天第四次）。worker 按合同「写范围外若必须改既有断言 ⇒ 写明原因与最小改法」如实上报，处理正确。证据：`adapters/__fixtures__/task-219/` 两份夹具（真机 NDJSON 与桩上游请求摘要）。
- 偏差 2–7 全部接受（零行为影响；`adapters/index.ts` 未改是对的）。
- **R1b 一次通过**（task_1796621068180_6，13:24→13:33，G2 四条命令全绿、写范围 0 越界）。

### 父会话亲跑（集成分支 `autopilot/task-219-dsh-model-endpoint-final` = master `aea2050b` + R1 `8bc93fe1` + R1b `d8166582`）

- 受影响 jest + 架构铁律：11 套 214 条全过（R1）、7 套 67 条全过（R1b）。
- `npm run typecheck` / `typecheck:app` / `typecheck:tests`：3 个 0。
- eslint `--max-warnings 0`（9 个源码文件）：0。
- `npx tsx scripts/dsh-endpoint-smoke.ts`：**7/7 全过**（真机 dsh 0.2.2-rc.5 + 本机桩上游，8 秒；取消后 1 秒带覆盖层路径的进程数 = 0；会话恢复 `turn_start.turn = 2`）。
- 全量 jest：**495 套 7889 条 0 失败**（第一遍 496 套里 1 条失败：`tests/stratix-agent/runtime/SessionRuntime.test.ts › duration is calculated correctly`，计时型断言 `>= 10ms` 在同机并行跑 chromium / mcode 的负载下收到 9ms；重跑全绿。与本单改动无关，记为既有 flaky）。

### 对 worker 报告「与父会话所给事实不一致」第 1 条的补充

每个 turn 桩上游收到两次 `POST /v1/chat/completions`：第二次请求体只有 2 条消息、不带 tools（父会话 13:04 的桩日志 `messageCount: 2, toolCount: undefined`），对应 headless profile 里的 `session-title-llm`（`@deepseek-ai/dsh-session-title-first-prompt-llm`）给会话起标题的那次调用；不是模型重试。

### 发版验证

合并与重启后的真机证据回填在 PR 评论。
