# AGENT-COMPAT §8 P0 六条逐项对照审计（差距报告 · 零代码改动）

- 任务：task_1797893639033_3（P0 Agent 兼容基线盘点）
- 日期：2026-12-22
- 角色：执矩（发布门禁与治理工程）
- 性质：**纯盘点**。本单未改任何 `src/**`、`docs/**`、`packages/**`、`scripts/**`；唯一新增文件是本报告 + `reports/weak-model/task_1797893639033_3.md`。

---

## 0. 现场确认（开工时原样输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797893639033_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797893639033_3
$ node -v
v23.11.1
$ git rev-parse HEAD
879bf4a5f7a9a958ff58cec8162e3ced95e21e4a
$ git log --oneline -1
879bf4a5 merge(N1-R2): 发版漂移可观测只读查询面收口……
```

基线核对：`git rev-list --left-right --count origin/master...HEAD` ⇒ `0	0`（本 worktree 与 `origin/master` 逐字同点，
满足「独立 worktree 从 origin/master 起分支」）。

### 0.1 取证边界（必读）

1. **只读盘点**：全部结论来自 `git grep` / `Read` / `sed` 静态取证 + 既有测试与夹具的**实读**，
   **未跑 jest、未跑真机 CLI、未改任何代码**。本单**零 jest 改动**，本单门禁只做 `git diff --check` + 落点核对。
   **唯一实跑的外部命令**是 `node scripts/design/compat-matrix-check.mjs`（一个纯 node 秒级脚本、不吃 CPU）——
   它是条目 5 的被审计对象本身，跑它是为了核实「§8 说它钉住了公布面」这句是否属实（结论：**红**，见 §2.5.2）。
2. **不信任既有进度标注**：`docs/AGENT-COMPAT.md` §8 P0 六条已全部标 `- [x]` 并带「进展（task_xxx 核验）」小节。
   本报告**不复述**这些小节，而是**逐条回到 HEAD 的代码里重新取证**；凡与文档标注不一致处一律**以代码为准**并记为差距。
3. **术语**：按 `docs/UBIQUITOUS-LANGUAGE.md`（**service** = gateway 常驻 daemon；**worker** = 在跑的执行体；
   **CLI agent** = 被拉起的外部 CLI 进程；**收割器（reaper）** = `proc-reaper.ts`）。
4. **本机是 Linux**；凡涉及 macOS / 图形会话 / Cmd+Q 的结论不在本单范围（另见
   `reports/design/quit-orphan-cli-forensics-20261222.md`）。
5. **禁止项已遵守**：未 push / PR / merge；未写主检出；未执行 `npm ci` / `npm install`（本工作区 `node_modules` 是指向共享检出的软链）。

---

## 1. 差距汇总表（置顶）

> 判定口径：**已达成** = 代码事实完整 + 生产可达 + 有守卫测试；**部分达成** = 契约/实现齐备但生产不可达或守卫不覆盖；
> **未达成** = 缺实现。

| # | §8 P0 条目 | 三态 | 核心差距（一句话） | 关键证据 | 建议单 |
|---|------------|------|-------------------|---------|--------|
| 1 | 探测记录 launch path / 来源 / 版本 / auth / 诊断 | **部分达成** | 四样事实**在探测器内部算出来了**，但 `detectAgentReadback` 只带 3 字段、生产只订阅 `onReadback` ⇒ **auth 与 stages 生产永不可见，落盘器零生产调用** | `agent-detector.ts:491-502,538-547`（算）→ `:711-722`（丢）→ `gateway/service/agent-detection.ts:97`（只订阅 readback）；`agent-detector-record.ts:119,135` 仅测试调用 | **S1**（见 §4.1） |
| 2 | 每家 manifest/capability + 固定版本 fixture 契约测试 | **部分达成** | 7 家内置齐备且有守卫；**但**①`aider`/`custom` 两家无 manifest/capability 登记；②registry↔manifest 守卫**只比 key 集合 + streaming 等级**，其余 7 个能力维度零守卫；③8 份新 fixture 里 6 份是**合成样例** | `manifest.ts:274-582`（7 键）、`capability-registry.ts:71-81`（7 键）；`cli-transport-compat-contract-p0.test.ts:198-218`（守卫只两项）；`__fixtures__/task-1797444860067_17/README.md:7-13`（6 份合成） | **S2**（见 §4.2） |
| 3 | Kimi stream-json；Claude/Codex 接 schema；reviewer 严格 JSON | **部分达成** | Kimi 升级 ✅、Claude/Codex 装配 ✅、能力门禁 ✅、reviewer 严格 JSON ✅；**但零生产调用方传 `SpawnOptions.responseSchema`**，且**无真实运行样例** | `kimi.ts:424-425,441`；`claude.ts:685-686,698`；`codex.ts:177-178,186`；`runtime.ts:1098-1115`（门禁）；`cli-transport-response-schema-p0.test.ts:308-317`（reviewer 严格性） | **S3**（见 §4.3） |
| 4 | transport 上层 runId/seq/accepted/phase + 保留三类限制 | **部分达成** | 契约、实现、零回退、seq 单点、accepted 只在拉起后 —— **全部已达成且守卫完整**；**但 `SpawnOptions.runId` 零生产注入** ⇒ 生产中从不产 runId/seq/accepted | `transport.ts:350,360-370,399-403,410-506`；`runtime.ts:1085-1086,3255-3256,1259-1268`；`cli-transport-run-context-p0.test.ts:60-72` | **S4**（见 §4.4） |
| 5 | 公布 MCP 实际版本与传输矩阵；task_result/list/wait 统一结果面 | **部分达成** | 版本表与三视图**已公布**；但**钉住它的门禁在 origin/master 上是红的**（`npm run check:compat-matrix` exit 1：文档 78 / 代码 79）、**副驾面（60 件）既不公布件数也不被任何守卫钉住**、**公布面与代码还有 4 处未被守卫抓到的版本漂移** | `docs/agent-compat-matrix.md:8-14`；`docs/MCP-SPEC.md:383-387`；`scripts/design/compat-matrix-check.mjs:467-471,483`（**实跑 exit 1**）；`docs/MCP-SPEC.md:445,5221`（78）vs `src/stratix-gateway/mcp/__tests__/registry.test.ts:67`（79）；副驾件数 `copilot.ts:96` + `atlas.ts:292` + `memo.ts:306` = 56+4 = **60** | **S5**（见 §4.5） |
| 6 | Omarchy 只接公开探测与安装/登录入口；执行走受控 Adapter | **部分达成** | 公开探测 ✅（`omarchy` 只是 installSource 分类词）、执行零旁路 ✅（全仓零 spawn 引用）；但**「安装/登录入口」这一半在本仓零实现** —— 安装/登录完全交给原 CLI / OS 层 | `agent-detector.ts:295-301,338,358-359`；`agent-detector-auth.ts:93-136`；`grep -rni omarchy scripts/ packages/ tools/` ⇒ **零命中** | **S6**（见 §4.6） |

---

## 2. 逐条三态结论

### 2.1 条目 1 —— 探测记录（launch path / 安装来源 / 版本 / auth / 诊断）

**判定：部分达成。**

四样事实**确实在探测器内部被计算出来**：

- `AgentProbeRecord` 定义：`src/app/services/agent-detector.ts:491-502`
  （`launchPath` / `auth` / `stages` / `durationMs` / `probedAt`，`extends AgentProbeReadback`）。
- 装配点：`src/app/services/agent-detector.ts:538-547`（`finish()`）——
  `launchPath: detection.path`（:542）、`installSource: classifyInstallSource(detection.path)`（:540）、
  `version` 由 `parseVersion(stdout) ?? parseVersion(stderr)` 得到（:676）、`auth` 由 `observeAuthStatus(...)` 得到（:686；未装分支 `:550`）。
- 安装来源分类：`src/app/services/agent-detector.ts:349-375` `classifyInstallSource` —— 六类
  `npx-runner` / `omarchy` / `mise` / `npm-global` / `system-path` / `other`；Omarchy 走**路径文本**判据
  （`:338` `OMARCHY_PATH_MARKERS = ['/usr/share/omarchy/', '/.local/share/omarchy/']`），**不 readlink**（:342-345）。
  ⇒ §8 的「Omarchy/mise 只是 source」这句**成立**：它们是分类值，不是特判执行路径。
- 诊断有界 + 脱敏：`src/app/services/agent-detector.ts:382-419`
  （`MAX_PROBE_DIAGNOSTIC_LEN=160` / `MAX_PROBE_DIAGNOSTICS=4` / `SECRET_PATTERNS` / `redactSecretShapedText` / `sanitizeDiagnosticLine`）。
- 逐阶段记账：`locate` → `version` → `auth` 三阶段，固定顺序，各带耗时 / 结论 / 失败原因 / 降级路径（`:440-475`）。

**差距在「消费侧」，不在「生产侧」：**

| 事实 | 探测器里算了吗 | 生产上谁看得见 |
|------|--------------|--------------|
| launchPath | ✅ `agent-detector.ts:542` | ✅ `manifest.ts:646-659`（`withProbeFacts` ⇒ `launchPath.status` = 'verified'） |
| installSource | ✅ `:540` | ✅ `manifest.ts:661-670` |
| version | ✅ `:676` | ✅ `manifest.ts:672-677` |
| probe diagnostics | ✅ `:529,531-532` | ✅ `manifest.ts:685`（`probeDiagnostics: readback.diagnostics`） |
| **auth** | ✅ `:686` `observeAuthStatus(...)`（未装分支 `:550`） | ❌ **无消费方** |
| **stages（逐阶段耗时/降级路径）** | ✅ `:535-537,461-475` | ❌ **无消费方** |

两条断链的**精确位置**：

1. **读回边界丢字段**：`src/app/services/agent-detector.ts:711-722` `detectAgentReadback` 只返回
   `{ detection, installSource, diagnostics }` 三字段（注释 `:709` 明说「读回形状**零变更**（仍是三字段）」）。
   `auth` / `stages` 只存在于 `AgentProbeRecord` 上。
2. **投影层原样保留 auth**：`src/app/services/cli-transport/manifest.ts:637`
   注释「auth 与六项能力声明**原样保留**（探测器不探认证，读回也不改能力证据）」，`withProbeFacts` 的返回对象
   （`:680-687`，其中 `launchPath`/`installSource`/`version`/`probeDiagnostics` 逐项覆盖，**`auth` 不覆盖**） ⇒ manifest 里的 `auth` 永远是静态证据值（7 家全部 `status:'unknown'`，
   `manifest.ts:276,327,375,405,439,473,531`；只有 minimax 是 `blocked` `:531-536`）。
3. **生产只订阅读回**：`src/stratix-gateway/service/agent-detection.ts:89-110` 只传 `onReadback`（:97）与 `onResult`（:106），
   **没传 `onRecord`**（`DetectAllAgentsOptions.onRecord` 定义在 `agent-detector.ts:846`）。
4. **落盘器零生产调用**：`persistProbeRecord` / `persistProbeRecords`
   （`src/app/services/agent-detector-record.ts:119,135`）的**全部调用点都在测试里**
   （`src/app/__tests__/cli-transport-compat-contract-p0.test.ts:363`、
   `src/app/services/__tests__/agent-detector-probe-record.test.ts:268,295`）。

**顺带发现的一处文档漂移**（写范围外，只记录）：
`src/app/services/cli-transport/manifest.ts:13-14` 文件头注释与 `:250` 的 `AUTH_UNPROBED_NOTE`
都写着「**现有探测器不执行认证探测** ⇒ auth 恒 unknown；读回里也没有 auth 结论」——
这句**与代码事实矛盾**：探测器确实执行认证观测（`agent-detector.ts:686` `observeAuthStatus(...)`，未装分支 `:550`）。
真正的原因是**投影层丢字段**（第 2 点），不是探测器不探。
⇒ 建议单 S1 里一并更正这句注释（避免下一棒继续按错前提做决策）。

**守卫测试**：`src/app/__tests__/cli-transport-compat-contract-p0.test.ts:299-386`
（四样事实逐项落位 + 密钥值不进 record / serialize / persist 输出）、
`src/app/services/__tests__/agent-detector-probe-record.test.ts`（全文件）。
**守卫只证明探测器本身正确，不证明生产消费面存在** —— 这正是本条判「部分达成」而不是「已达成」的原因。

---

### 2.2 条目 2 —— 每家 manifest/capability + 固定版本 fixture 契约测试

**判定：部分达成。**

#### 2.2.1 已达成的部分

- `CliAdapter` 保留：`src/app/services/cli-transport/transport.ts:1455`（`spawn` 在 `:1620`），未被自研 ADP 平行实现取代。
- **manifest 静态证据表**：`src/app/services/cli-transport/manifest.ts:274-582`
  `ADAPTER_MANIFEST_EVIDENCE`，**7 键**：`claude-code`(:275) / `kimi`(:326) / `codex`(:374) / `opencode`(:404) /
  `openclaw`(:438) / `dsh`(:472) / `minimax`(:530)。
  证据等级词表**五值**（不是三值）：`verified` / `documented` / `unknown` / `unsupported` / `blocked`
  （`manifest.ts:45-51`，守卫 `isCapabilityEvidenceStatus` `:56-58`）。
- **能力声明表**：`src/app/services/cli-transport/adapters/capability-registry.ts:71-81`
  `ADAPTER_CAPABILITY_DECLARATIONS`，**同 7 键**（`:74-80`）；各家常量在自己的 adapter 文件里
  （`claude.ts:732` / `codex.ts:208` / `opencode.ts:273` / `kimi.ts:472` / `openclaw.ts:766` / `dsh.ts:561` / `minimax.ts:659`）。
- **固定版本 fixture 契约测试**：`src/app/__tests__/cli-transport-compat-contract-p0.test.ts:87-196`
  `describe('fixture 驱动的契约测试（七家逐家重放）')`，逐家一行：claude(:88,:96) / codex(:109,:119) /
  opencode(:128) / kimi(:139,:147) / openclaw(:155) / minimax(:163,:171) / dsh(:182)；另有 transport 全链抽查(:221,:237,:250)。
- **每家 ≥1 真实版本样例**：`src/app/services/cli-transport/__tests__/adapter-capability-contract.test.ts:132-171`
  —— ①每家至少一份 `--version` 样例且内容含声明的 `cliVersion`（:133-142）；②7 家逐条解析版本号与文件名/声明一致
  （:144-170，含 opencode 换用 `task-1797632946535_6` 真机样例的分支 :147-149）。
  样例出处声明在 `src/app/services/cli-transport/adapters/capability.ts:43-49`
  （「本机实测的产物（`--version` / `--help` 的真实输出，2026-12-16 采集），一律原样入仓、不改一个字」）。

#### 2.2.2 差距

**差距 2-A：「每家」在代码里是 9 家，表里只有 7 家。**

仓内 adapter 工厂共 **9 个 kind**：

| kind | 工厂 | file:line | 在 manifest？ | 在 capability registry？ |
|------|------|-----------|--------------|------------------------|
| `claude-code` | `createClaudeAdapter` | `adapters/claude.ts:649` | ✅ | ✅ |
| `codex` | `createCodexAdapter` | `adapters/codex.ts:156` | ✅ | ✅ |
| `opencode` | `createOpencodeAdapter` | `adapters/opencode.ts:213` | ✅ | ✅ |
| `kimi` | `createKimiAdapter` | `adapters/kimi.ts:423` | ✅ | ✅ |
| `openclaw` | `createOpenclawAdapter` | `adapters/openclaw.ts:680` | ✅ | ✅ |
| `dsh` | `createDshAdapter` | `adapters/dsh.ts:458` | ✅ | ✅ |
| `minimax` | `createMinimaxAdapter` | `adapters/minimax.ts:555` | ✅ | ✅ |
| **`aider`** | `createAiderAdapter` | `adapters/aider.ts:162` | ❌ | ❌（只有独立常量 `AIDER_ADAPTER_CAPABILITY` `aider.ts:206`） |
| **`custom:<id>`** | `createCustomAdapter` | `adapters/custom.ts:477` | ❌ | ❌（运行时推导 `describeCustomAdapterCapability` `custom.ts:574`） |

佐证：`grep -n "aider" manifest.ts capability-registry.ts` ⇒ **零命中**；
`projectAdapterManifest` 对这两家直接抛错（`manifest.ts:600-604`）；
守卫测试把「七家」**硬编码**（`cli-transport-compat-contract-p0.test.ts:216`）。
**口径澄清**：`aider` / `custom` 在 §8 路线里被排到 P1-3 / P1-4（`docs/AGENT-COMPAT.md:643`、`:644`），
所以**这不是漏做**，而是**§8 P0-2 的「每家」措辞与实际范围不一致**——P0-2 文本未写明「内置七家」限定，
读者会以为「每家 = 仓内所有 adapter」。
⇒ 建议单 S2 里把措辞钉死（文档侧）+ 把 `aider` 纳入 capability registry 的存在性校验。

**差距 2-B：registry ↔ manifest 守卫只覆盖 2 / 9 个维度。**

守卫本体：`src/app/__tests__/cli-transport-compat-contract-p0.test.ts:197-218`
`describe('registry ↔ manifest 一致性守卫')` —— 只做两件事：

- `:198-213`：`ADAPTER_CAPABILITY_DECLARATIONS[kind].streaming` 必须等于
  `streamingLevelOf(manifestForKind(kind).outputMode)`；
- `:214-218`：两个表的 **key 集合**必须相等，且等于硬编码的七家数组。

**没有**任何守卫比对：manifest 的 `finalStructuredOutput` / `session` / `installSource` / `auth` 证据等级
↔ capability 表的 `schema` / `resume` / `installSource` 等级。
能力表的维度词表见 `adapters/capability.ts:133-172`
（`kind, binary, streaming, schema, resume, resumeFlag, cancel, steer, cliVersion, evidence, notes, docAnchor`）。
⇒ **「能力表与代码一致」这条验收句目前只由 `streaming` 一维背书**。

**差距 2-C：fixture 出处分层，文档口径未标。**

`__fixtures__/task-1797444860067_17/README.md` 逐行标注出处（`:7-14`）：**8 份里 6 份是「合成样例」**
（claude-code-2.1.348 / codex-0.178.0-exec-turn / codex-0.178.0-legacy-msg / opencode-2.5.1 / kimi-2.10.1 /
minimax-mcode-0.8.3-exec-turn），只有 `openclaw-2026.12.1-agent-result.json`(:14) 是「gateway 真机信封 lift」。
真机原始输出目录是 `__fixtures__/task-1797632946535_6/`（README:5-6「本目录里的每一份文件都是本机真机命令的原始输出，一字未改」，
但**该目录没有成功模型回合样例** —— 401/401/429，见其 README `:36-41`）。

按「真实版本样例」口径（§9 待验证清单 `:683` 仍把各家真实端到端运行列为**未验证**）：
- **版本/help 真实样例**：7 家齐（`__fixtures__/task-1797400632662_18/` 14 份 txt + opencode 2.6.4 那份）；
- **JSONL/stderr 真实样例**：**只有 4 家有** —— claude(`task-217-01/claude-stream-json-2.1.337-*.jsonl`)、
  kimi(`task-217-01/kimi-stream-json-2.9.0.jsonl` + stderr)、dsh(`task-219/*.jsonl` + stderr)、
  opencode(`task-1797632946535_6/*.jsonl`)；
  codex **无 stderr fixture**、minimax 的 JSONL 是合成、openclaw 是**整篇 JSON**（与其 `streaming:'whole-document'`
  `openclaw.ts:768-769` 自洽）、aider 只有 `.txt` stdout/exitcode、custom 只有 `.js` 探针桩。

**差距 2-D：一处注释与实现矛盾（文档漂移）。**
`src/app/services/cli-transport/manifest.ts:192` 写「kimi 缺省 text，streamJson 是显式选项」，
与 `src/app/services/cli-transport/adapters/kimi.ts:424-425`（`const useStreamJson = options.streamJson !== false;` ⇒ **缺省即 stream-json**）
及 `:441`（缺省 push `--output-format stream-json`）矛盾；
`src/app/__tests__/cli-transport-manifest.test.ts:104` 也断言缺省是 `'jsonl'`。⇒ 该注释是**陈旧的**。

---

### 2.3 条目 3 —— Kimi stream-json / Claude·Codex response schema / reviewer 严格 JSON

**判定：部分达成。**

#### 2.3.1 已达成

- **Kimi stream-json 升级**：`src/app/services/cli-transport/adapters/kimi.ts:424-425`
  `const useStreamJson = options.streamJson !== false;`（缺省即 stream-json）→ `:441` `args.push('--output-format', 'stream-json')`；
  旧 text 兼容面保留（`:485` `legacyFixture('kimi-stream-json-2.9.0.jsonl')` 仍在）。
  能力声明 `streaming:'line-events'`（`kimi.ts:472`）。
- **Claude 接 response schema**：`src/app/services/cli-transport/adapters/claude.ts:685-686`
  `if (schema) args.push('--json-schema', JSON.stringify(schema));`；
  声明 `claude.ts:698` `responseSchemaSupport: { flag: '--json-schema', form: 'inline-schema' }`。
- **Codex 接 response schema**：`src/app/services/cli-transport/adapters/codex.ts:177-178`
  `if (schemaPath) args.push('--output-schema', schemaPath);`；
  声明 `codex.ts:186` `responseSchemaSupport: { flag: '--output-schema', form: 'file-path' }`。
- **能力门禁（防止伪造 structured 结果）**：`src/app/services/cli-transport/runtime.ts:1098-1115`
  —— adapter 未接线 `responseSchemaSupport`，或传的形态与声明不匹配（inline vs file），
  ⇒ `error{code:'cli_error', adapterCapability:'capability_unsupported', phase:'prepare'}`，
  **无 accepted、工厂不调用**（prepare 失败先 `return`，`:1116`；工厂失败先 `return`，`:1250-1257`）。
  词表常量：`transport.ts:271` `ADAPTER_CAPABILITY_UNSUPPORTED_CODE = 'capability_unsupported'`，
  错误事件上的可选字段 `transport.ts:503` `adapterCapability?`。
- **不支持 schema 的 reviewer 严格 JSON 校验**：`parseEvalOptimizeReviewOutput`
  （`src/app/services/eval-optimize-agent.ts`）坏 JSON / 缺字段 / 差异项形状不符**一律抛错**，
  钉在 `src/app/__tests__/cli-transport-response-schema-p0.test.ts:308-317`
  （非纯 JSON → 抛 `/纯 JSON/`；缺 decision/summary/differences → 抛；decision 值域错 → 抛；差异项形状不符 → 抛）。

#### 2.3.2 差距

- **零生产调用方传 `SpawnOptions.responseSchema` / `responseSchemaPath`**。
  全仓 `grep -rn "responseSchema\b|responseSchemaPath" src/ packages/ --include=*.ts | grep -v __tests__` 的命中
  只有：类型定义（`transport.ts:727,736`）、两个 adapter 的装配、runtime 的门禁（`runtime.ts:1098-1105`）、
  以及**自定义注册行自己的** `responseSchema`（`src/app/services/persistence/custom-agent-dao.ts:63,175,193`、
  `src/core/custom-agent.ts:158,179`）—— 后者是 custom adapter 的**本地校验**声明（`adapters/custom.ts:224-228,487-500`），
  **不是** `SpawnOptions.responseSchema` 那条 CLI 旗标能力，两者在 `manifest.ts:140-145` 有显式分叉说明。
  ⇒ **claude/codex 的 `--json-schema` / `--output-schema` 旗标在生产中永不出现**。
- **无真实运行样例**：`manifest.ts:303`（claude）与 `manifest.ts:392`（codex）的 note 都明写
  「装配有单测证实，真实运行样例仍缺，不升档 / 维持 documented」。⇒ 能力等级**如实停在 documented**，这一点做得对。

---

### 2.4 条目 4 —— transport 上层 runId / seq / accepted receipt / 错误 phase + 保留三类限制

**判定：部分达成（契约与守卫全绿，生产未开）。**

#### 2.4.1 已达成（逐条核对，全部在代码里坐实）

| 事实 | file:line |
|------|-----------|
| `TransportPhase` = `'prepare' \| 'launch' \| 'running' \| 'settling' \| 'cleanup'` | `transport.ts:350` |
| `TransportRunReceipt.status` 恒 `'accepted'`（受理 ≠ 完成） | `transport.ts:360-370`（`:362`） |
| `TransportAcceptedEvent` | `transport.ts:399-403` |
| `TransportRunContext`（`runId?` / `seq?`） | `transport.ts:383-388` |
| 六类事件全带 run 上下文 | `transport.ts:410`（message）/ `:412`（tool_use）/ `:414`（tool_result）/ `:416`（session）/ `:418-451`（done）/ `:469-506`（error） |
| error 上的 `phase?` | `transport.ts:501` |
| `SpawnOptions.runId?` | `transport.ts:565`（文档块 `:553-564`） |

- **零回退（键缺席，不是 `undefined`）**：两道机制 —
  ① `runtime.ts:3255` `if (!runId) return { done: false, value };`（**原对象引用直接出流**，
  连 `{...value}` 都不做）→ `:3256` `const stamped = { ...value, runId, seq: ++seq }`；
  ② `runtime.ts:1085-1086` `phaseField = (phase) => runContext === '' ? {} : { phase }`
  ⇒ 未启用时 error 对象**根本不带 `phase` 键**。
  守卫用 `in` 运算符断言键缺席：`src/app/__tests__/cli-transport-run-context-p0.test.ts:60-72`
  （`'runId' in event === false` / `'seq' in event === false` / `'phase' in event === false`）。
- **seq 单点编号、严格从 1**：计数器 `runtime.ts:3222` `let seq = 0;`，唯一自增点 `runtime.ts:3256` `seq: ++seq`；
  `transport.ts` 内**无第二处编号点**；`independentEventPump` 是唯一出口（`runtime.ts:3155` 是唯一调用点）。
  守卫：`cli-transport-run-context-p0.test.ts:94-106`（断言 `[1,2,3,4]`）。
- **accepted 只在进程拉起成功后发**：`runtime.ts:1259-1268`；工厂调用在 `runtime.ts:1233-1249`，
  工厂抛错在 `:1250-1257` 先 `return` ⇒ 无 accepted；prepare 阶段失败（`:1116`/`:1132`/`:1189`）同样先 `return`。
  守卫：`cli-transport-run-context-p0.test.ts:108-146`（prepare 错误无 `receipt` 键；工厂抛错 `phase:'launch'`）。
- **三类限制全部保留**：
  - 总 deadline：`runtime.ts:1883-1911`（`callerDeadlineAt` / `adapterDeadlineAt` / `wallClockDeadlineAt = min(...)`，
    `:1908-1911` 定时器到期 ⇒ `terminate('timeout')`）；续期 `:1927-1943`。
  - 空闲超时：`runtime.ts:2090` `onIdleDeadline`，`:2521-2531` 装表，`:2533-2546` 有输出即喂狗。
  - 输出预算：`runtime.ts:2548-2571` `admitOutputEvent()` —— 超预算 ⇒ `terminate('output_budget_exceeded')`；
    优雅收尾变体 `:2573-2620` + `budgetGracefulComplete` 回执字段 `transport.ts:440-448`。
  - 杀树：`runtime.ts:1757-1781` `killTree` —— **先装收割器再发信号**（`:1764` `armReap()` → `:1766` `SIGTERM`
    → `:1771-1778` 有限 grace 后 `SIGKILL`，`KILL_ESCALATION_DELAY_MS = 2000` `:732`）；
    POSIX 进程组实现 `node-process.ts:279-311`（`process.kill(-pid, signal)`）。
  - 守卫：`src/app/__tests__/cli-transport.test.ts:366`（总超时）/ `:377,:501`（空闲）/ `:419`（预算）/ `:612`（杀树）。

#### 2.4.2 差距

- **`SpawnOptions.runId` 零生产注入。**
  全仓 `grep -rn "runId" src/ packages/ --include=*.ts` 排除 `transport.ts`/`runtime.ts`/测试后，
  **没有任何生产调用点**把它传给 `spawn`。已核到的生产 spawn 点全部省略它：
  `src/app/services/task-service.ts:4948,5046,6445,8466,8755,9061`、`chat-service.ts:735`、
  `agent-chat-service.ts:697`、`atlas-copilot-session.ts:236`、`src/stratix-gateway/service/cc-transport.ts:65`、
  `cli-transport/cgroup-limit.ts:759-809`、`cli-transport/lane-warmup.ts:272`。
  （`chat-transport-bridge.ts:92` 的 `runId` 是 **IPC 信封路由 id**，走 `CliChatRunRequest.runId`（`:30`），
  **不是** `SpawnOptions.runId` —— 这两个同名字段**不联通**，是一条容易被误读的同名。）
  ⇒ **生产中每一条 transport 事件仍不带 `runId`/`seq`，也从不产 `accepted` 回执。**
- **无端到端（transport 之上）断言**：`cli-transport-run-context-p0.test.ts` 全程用假进程工厂，
  task-service / MCP 回执层**没有**任何用例断言 runId 透传或 accepted 回执上送。
- **`seq` 是每迭代器而非每次 spawn**：`runtime.ts:3216-3222` 计数器在迭代器内部，
  同一 `AsyncIterable` 二次迭代会从 1 重来。今天每次 `spawn()` 返新迭代器（`runtime.ts:3155`）所以无害，
  但这是个**无测试的隐含不变式**。
- **runId 与 idempotency key 未联通**：§7.6 / §8 前言要求「受理结果未知时**查原 request/run**」——
  仓内**没有任何 `idempotencyKey → runId` 映射**，持久层也不存 `runId`
  （`grep -rn "runId" src/app/services/persistence/` 零命中）。⇒ 「查原 run」这半句**未实现**。

---

### 2.5 条目 5 —— 公布 MCP 实际版本与传输矩阵；`task_result/list/wait` 统一外部结果面

**判定：部分达成（公布到位，钉子钉在红的）。**

#### 2.5.1 已达成

- **版本公布面**：`docs/agent-compat-matrix.md:8-14` 五行表格，逐项给代码出处 ——
  MCP server 名 `stratix`（`src/stratix-gateway/mcp/server.ts:67` `MCP_SERVER_NAME`）、
  server 版本 `0.1.0`（`server.ts:68` `MCP_SERVER_VERSION`）、
  **MCP 协议版本 `2024-11-05`**（`server.ts:66` `MCP_PROTOCOL_VERSION`；`initialize` 回执**逐字同值**，`server.ts:393`）、
  构建指纹 `buildId`（`src/stratix-gateway/mcp/server-version.ts` `resolveBuildId`）、包版本 `package.json`。
- **传输矩阵三视图**：`docs/MCP-SPEC.md:383-387` §2.0.3 双视图表 ——
  worker 面 = stdio（`src/stratix-gateway/mcp/bin/stratix-mcp.ts`）/ **十件** `WORKER_MCP_TOOL_NAMES`；
  副驾面 = HTTP `/mcp/copilot` / `ATLAS_COPILOT_MCP_TOOL_NAMES`；主面 = HTTP `/mcp` / 全量 `DEFAULT_MCP_TOOLS`。
- **`server` 段版本发现**：`src/stratix-gateway/mcp/types.ts:1604` `host.serverIdentity?()`（可选端口）→
  `src/stratix-gateway/mcp/tools/world.ts:315-325` 投影 `build` / `started_at` / `tool_count` 三键（**纯投影**，不进 `totals`）；
  组合根取值器 `src/stratix-gateway/index.ts:1174` `mcpServerIdentity`，**公共端点 `:1282` 与副驾端点 `:1376` 挂同一个实例**。
- ⚠️ **协议版本的暴露面只有一个**：MCP 协议版本 `2024-11-05`（`src/stratix-gateway/mcp/server.ts:66`）
  **只在 `initialize` 回执里出现**（`server.ts:393`）；**world_snapshot 的 `server` 段不带它**
  （只带 build / started_at / tool_count），**`/api/health` 也不带它**。
  ⇒ 「公布 MCP 实际版本」在**协议版本**这一维上**只有一个出口**；而 §8 P0-5 的措辞
  「公布 Stratix MCP **实际版本**与传输矩阵」把它与传输矩阵并列 —— 三处发现口径（server 段 / initialize / health）
  各自暴露的**版本不是同一个东西**（build 指纹 / 协议版本 / 包版本），**没有一处同时给全**。
- **外部结果面三件在册**：`src/stratix-gateway/mcp/tools/task.ts:3544` `stratix_task_result`（`verb:'result'`）、
  `:3587` `stratix_task_list`（`verb:'list'`）、`:3766` `stratix_task_wait`（`verb:'wait'`）。
- **结果动词唯一**：`grep -rn "verb: 'result'" src/stratix-gateway/mcp/` ⇒ **唯一命中 `task.ts:3544`**
  ⇒ MCP 面**没有第二个 `verb:'result'` 的工具**。守卫：`src/stratix-gateway/mcp/__tests__/server-version.test.ts:109-120`
  （断言 `verb:'result'` ×1、无 `stratix_task_read`、只有一个名字以 `stratix_task_result` 开头、件数 79）。
  ⚠️ **口径注记（动词层唯一 ≠ 载荷层唯一）**：
  ① `stratix_task_list` 返回的**信封形状与 `stratix_task_result` 同形**（契约见
  `src/app/services/task-result-node.ts:414,432`「批量视图与单条读口同形」，投影 `:544-550` ——
  只有 `goalPrompt` 一项单条有、批量为 null）⇒ **信封载荷有两个读口**；
  ② `stratix_task_status(include_output=true)` 会回**完整输出正文**（`task.ts:3898-3903`）⇒
  **结果内容（agent 输出文本）有第二条读路径**。
  ⇒ 「统一外部结果面」在**信封投影**这一层成立；在**动词**这一层也成立；在**载荷可达性**这一层不是单一口。
  （HTTP 面另有 `GET /api/tasks/:id/result` 与 `/wait`（`src/stratix-gateway/api/routes/tasks.ts:186,208`）——
  **同一服务的 HTTP 孪生**，跨协议面，§8 说的是 MCP 面。）

#### 2.5.2 差距 —— **本单最硬的一条发现**

**差距 5-A：钉住公布面的门禁，在 `origin/master` 上是红的（实跑实证）。**

§8 P0-5 的进展小节明说：「当前口径以 `docs/MCP-SPEC.md` §5.6 与 `docs/agent-compat-matrix.md` §1 为准
（**`npm run check:compat-matrix` 钉住**）」。本单实跑该门禁：

```
$ node scripts/design/compat-matrix-check.mjs
PROBLEM: MCP-SPEC §5.6 tool_count：文档=「78」，代码=「79」
PROBLEM: MCP-SPEC §2.1 server 段示例 tool_count：文档=「78」，代码=「79」

compat-matrix-check：2 处不一致（文档与代码必须逐字一致）。
EXIT=1
```

- 代码侧事实 = **79**：`src/stratix-gateway/mcp/__tests__/registry.test.ts:67`
  `it('工具面按清单位次返回（七十九件，顺序固定）')`；
  脚本自己从 `DEFAULT_MCP_TOOLS` 数组字面量解析（`compat-matrix-check.mjs` `registryToolCount()`）也算出 79。
- 文档侧事实 = **78**：`docs/MCP-SPEC.md:445`（§2.1 server 段示例 `"tool_count": 78`）、
  `docs/MCP-SPEC.md:5221`（§5.6「当前 78」）。
  同一文件另两处**已经是 79**（`:387` §2.0.3、`:5247` §5.6 验收面）⇒ 是**漏改两处**，不是口径分歧。
- **确认是 master 上的既有红，不是本单引入**：本单工作树 `git status` 干净（只有两个未跟踪的报告文件）；
  `git show origin/master:docs/MCP-SPEC.md` 在 `:445` 与 `:5221` 同样是 78；
  且本分支与 `origin/master` 逐字同点（`git rev-list --left-right --count origin/master...HEAD` ⇒ `0	0`）。
- **成因可追（但只是最后一根稻草）**：HEAD 的合并提交 `879bf4a5` 的标题就是「…修七套件注册表计数契约 **78→79**」——
  **代码与七处测试断言都升到了 79，公布面（MCP-SPEC）漏升两处** ⇒ 门禁红在合并那一刻就存在。
  ⚠️ **但这不是新病**：更早的同主题审计 `reports/agent-compat/p0-gap-audit.md`（基线 `05ad9e73`）
  当时就已经记下「校对脚本当前红（exit 1）且未接入任何自动化」—— **公布面漂移是慢性的**，
  `879bf4a5` 只是把同一处红里的数字从 76/77 换成了 78。
- **严重度如实标注**：`check:compat-matrix` 是**独立 npm 脚本**（`package.json:44`），
  **不在**标准五条门禁（typecheck / eslint src / jest…）链里，**也不在 `.github/workflows/ci.yml` 里**
  ⇒ 它**不会阻断交付**，红着也不会自动被发现，会**静默漂移**。

**差距 5-B：三个传输视图里，**副驾面的件数既不公布也不被钉住**；且 §8 自己写的那个数（56）也是错的。**

- 代码事实：副驾面 = `src/stratix-gateway/mcp/copilot.ts` 的 `ATLAS_COPILOT_MCP_TOOL_NAMES`，
  它是 **56 个字面量名 + 一个 `...MEMO_MCP_TOOL_NAMES` 展开**（`copilot.ts:96`）；
  而 `MEMO_MCP_TOOL_NAMES`（`src/stratix-gateway/mcp/tools/memo.ts:306`）= `MEMO_MCP_TOOLS` 的 4 个名字
  （`memo.ts:298`），且 `MEMO_MCP_TOOLS` 被 `ATLAS_MCP_TOOLS` 展开（`src/stratix-gateway/mcp/tools/atlas.ts:292`）
  ⇒ 副驾面**有效件数 = 56 + 4 = 60**。
  装配式：`copilot.ts:105` `[...DEFAULT_MCP_TOOLS, ...ATLAS_MCP_TOOLS].filter(tool => allowed.has(tool.name))`
  ⇒ 60 个名字全部落在可服务集合内 ⇒ **有效 60 件**。
- 公布面：`docs/MCP-SPEC.md:386` 与 `:5239` **只列白名单名、不列件数**（worker 写了「十件」、主面写了「79 件」，
  副驾**没有数字**）。
- 守卫面：`grep -n -i "copilot\|副驾\|ATLAS_COPILOT" scripts/design/compat-matrix-check.mjs` ⇒ **零命中**
  ⇒ 脚本钉了协议版本（`:502-504`）、主面件数**五处**（`:467-471`）、worker 件数（`:483`），
  **唯独没钉副驾**。⇒ **三个视图里有一个视图的件数既没公布、也没有守卫**。
- **旁证本身是错的**：`docs/AGENT-COMPAT.md:619` 的进展小节写着「副驾白名单另按
  `src/stratix-gateway/mcp/copilot.ts` 独立维护，**现 56 件**」—— 这个 **56 只数了字面量、漏了 memo 展开那 4 件**，
  真实有效值是 **60**。⇒ 公布面没有、守卫没有、**连文档叙述里的那个数本身也不准**。

**差距 5-B'：公布面与代码还有 4 处版本漂移，**全都不在守卫覆盖面内**（脚本压根不读它们）。**

| 漂移项 | 代码事实 | 公布面写的 | 守卫覆盖？ |
|--------|---------|-----------|-----------|
| 包版本 | `package.json:3` = **`0.1.2`** | `docs/agent-compat-matrix.md:14` = `0.1.0`（且**这一行的「代码位置」栏就写着 `package.json`（`version`）** ⇒ 公布面引用自己的出处就打自己的脸） | ❌ 脚本不读 `package.json` 的 version |
| MCP server 版本 vs 包版本 | `server.ts:68` `MCP_SERVER_VERSION` = `0.1.0`；`package.json` = `0.1.2` | 两处分别公布（`agent-compat-matrix.md:11` 与 `:14`）⇒ **两个版本号并存且互不相同** | ❌ |
| 代码注释里的件数 | 注册表 **79** | `src/stratix-gateway/mcp/server.ts:82`、`:100`、`:532` 三处注释仍写「**七十八件**工具」 | ❌（注释不是发布面，但会误导下一棒） |
| AGENT-COMPAT §8 P0-5 的行号与件数 | `mcp/types.ts:1604` / `stratix-gateway/index.ts:1174` / `:1282` / `:1376` / `mcp/tools/task.ts:3543` / `:3586` / `:3765`；件数 79 | `docs/AGENT-COMPAT.md:600-606` 引的是 **`:1179` / `:932` / `:1011` / `:1080` / `:2228` / `:2271` / `:2450`**，并称「真机 `tools/list` 实测 **76** 件」 | ❌ |

⇒ **结论**：条目 5 的「公布」面**存在但不可信** —— 唯一有守卫的两批数字（协议版本 3 处、主面件数 5 处、
worker 件数 1 处）是对的；**没被守卫抓到的那批（包版本、server 版本、副驾件数、AGENT-COMPAT 的行号与件数）
全部是漂移的**。

**差距 5-B''：钉住公布面的那个脚本，**没有接进任何自动化** ⇒ 它红着不会有人知道。**

- `.github/workflows/` 下有 `ci.yml` / `publish.yml` / `release.yml`，但 `grep -rn "compat-matrix" .github/` ⇒ **零命中**。
- jest 侧同样零引用（全仓只有 `src/app/services/cli-transport/adapters/aider.ts:221` 的一句注释提到它）。
- ⇒ **`check:compat-matrix` 是一条「靠人记得手动跑」的检查**。这解释了为什么 §8 P0-5 自称「钉住」的检查能连续红着存活。

**差距 5-B'''（慢性证据，不是本轮新引入）：本仓已有一份更早的同主题审计，且它当时就已经看到脚本红。**

`reports/agent-compat/p0-gap-audit.md`（任务 `task_1797814755817_14`，角色「拾薪」，基线 `05ad9e73`），
结论速览与本报告**高度一致**（6 条：1 部分 / 2 部分 / 3 已落地(接线层) / 4 部分 / 5 部分 / 6 部分），
且它当时就记下「**文档↔代码校对脚本当前红（exit 1）且未接入任何自动化**」。
⇒ **公布面漂移是慢性病，不是 `879bf4a5` 一次性引入的**；`879bf4a5` 只是把 78 变成了 79、让同一处红的两个数字换了值。

**差距 5-C：AGENT-COMPAT 自身的口径已陈旧。**
`docs/AGENT-COMPAT.md:616` 与 `:619` 写「`tool_count` 已改「**77 件**」」「工具面此后按 §5.5 只加不删增到 **77 件**」——
实际注册表件数是 **79**。⇒ §8 P0-5 的「进展」小节引用的数字**落后两轮工具新增**。

**差距 5-D：名义上的「传输矩阵公布」文档不含 MCP 传输矩阵。**
`docs/agent-compat-matrix.md` 的标题是「Stratix 传输矩阵与内置 Adapter 能力公布」，但它的三节是
§1 版本公布（:8-14）、§2 口径说明、§3 内置 Adapter 能力表（:37-45）、§4 传输层**公共维度**表（:66-77）——
**没有 MCP 三视图的传输矩阵**（那一面在 `docs/MCP-SPEC.md` §2.0.3）。
⇒ 「公布」这件事**分裂在两个文档里**，而 §8 P0-5 的进展小节把口径指向
「`docs/MCP-SPEC.md` §5.6 与 `docs/agent-compat-matrix.md` §1」——**§1 是版本表，不是矩阵表**。

---

### 2.6 条目 6 —— Omarchy 只接公开探测与安装/登录入口；执行走受控 Adapter

**判定：部分达成（探测与执行边界都干净，「安装/登录入口」这一半在本仓零实现）。**

#### 2.6.1 已达成

- **公开探测面 ✅**：omarchy 在探测器里**只是一个安装来源分类值**，不是特判路径。
  - 类型成员：`src/app/services/agent-detector.ts:295-301`（`InstallSourceKind` 增补 `'omarchy'`，
    注释 `:295` 明写「omarchy 自带的 CLI 落 `/usr/share/omarchy/bin/`」）；
  - 路径标记：`:338` `OMARCHY_PATH_MARKERS = ['/usr/share/omarchy/', '/.local/share/omarchy/']`；
  - 判据：`:358-359` 命中即返回 `{ kind: 'omarchy', note: 'omarchy 发行目录自带的 CLI …' }`；
  - **判定只看路径文本、坚决不 readlink**（`:342-345`：跟随符号链接会把 wrapper 一路解析到分发器，
    反而把来源搞错 ⇒ 「启动入口 = 用户实际会跑的那个路径」）；
  - **omarchy 排在 mise 之前**（`:335-336`：omarchy 的 bin 目录里也可能出现 mise 装的 wrapper，
    但「omarchy 发行目录」是更具体的来源事实，先判它）。
  ⇒ §8 的「Omarchy/mise 只是 source」这句**成立**：两者都只是 `classifyInstallSource` 的返回值。
- **认证观测面 ✅**：探测器对认证**只查存在性、绝不读内容**
  （`src/app/services/agent-detector-auth.ts:139` `ExistsFn` / `:159` `resolveHomeRelative`；
  `AUTH_INDICATORS`（`:93-136`）只登记**7 家内置 kind**，**没有 omarchy 专属条目**
  ⇒ omarchy 装的 CLI 走**各家自己**的指示文件，omarchy 不被当成一个认证主体）。
- **执行走受控 Adapter ✅（零旁路，三重证明）**：
  1. **负向 grep**：`grep -rni "omarchy" src/ --include=*.ts | grep -v __tests__` ⇒ **只有 5 处**，
     全在探测器/认证模块：`agent-detector.ts`（探测与分类）、`agent-detector-auth.ts:12`
     （**一句注释**：「Claude / Codex / Omarchy 等的私有存储只做存在性检查」）；
     `grep -rni "omarchy" scripts/ packages/ tools/` ⇒ **零命中**。
  2. **没有 omarchy adapter、也没有 omarchy 探测目标**：
     `CLI_ADAPTER_FACTORIES`（`src/app/services/cli-transport/adapters/index.ts:55-65`）只有**七家**，
     无 omarchy；`AGENT_DETECTION_TARGETS`（`agent-detector.ts:101-140`）13 个目标里也**没有 omarchy 条目**
     ⇒ 探测器只跑通用 `which <binary>` + `--version`，**从不调用任何 omarchy 子命令**。
  3. **执行的唯一来源是 adapter 契约**：`src/app/services/cli-transport/runtime.ts:1155`
     `nativeCommand = { binary: adapter.binary, args: adapter.buildArgs(prompt, effective) }` 与 `:1240`
     `deps.factory(adapter.binary, adapter.buildArgs(...), ...)` ⇒ **spawn 的 argv 只可能来自
     `adapter.binary` / `adapter.buildArgs`**，没有第二条路径能把 omarchy 提供的二进制拉起来。
  ⇒ **不存在「绕过受控 Adapter 直接执行 omarchy 提供的二进制」的旁路**。
  - 与 §6.3「借力，而不是再管一份」（`docs/AGENT-COMPAT.md:355`）一致。

#### 2.6.2 差距

- **「安装/登录入口」这一半在本仓零实现。**
  §8 P0-6 的措辞是「Omarchy **只接公开探测与安装/登录入口**；执行仍走受控 Adapter」——
  读起来像要求本仓提供**两个**入口（探测 + 安装/登录）。
  实际：探测 ✅、安装/登录 ❌ **本仓零实现**（上面的负向 grep 已证明）。
  这**不是实现缺失**，而是**范围归属在 OS / 原 CLI 一侧**（登录由各 CLI 自己管、安装由 omarchy 自己管），
  与 §6.3 的设计意图一致；但按 §8 **字面**，「安装/登录入口」这一半**未达成**。
- **口径与验证状态**：`docs/AGENT-COMPAT.md:698` 的 §9 待验证清单至今写着
  「Omarchy 登录、账号切换、用量采集、自动切换、跨机复制：未执行，**未验证**」，
  `:699`「Omarchy hidden `account exec` 的长期兼容性与并发语义：未验证，且不应作为公共依赖」。
  ⇒ **本仓连「探测 omarchy 装的 CLI 并读到它的 auth 观测」这条链都还没端到端跑过**
  （探测器会探到 `/usr/share/omarchy/bin/` 一族的 CLI，但那条 `installSource='omarchy'` 分支**没有真实样例**）。

---

## 3. §8 P0 验收句六项判定

> §8 P0 验收原文（`docs/AGENT-COMPAT.md:626`）：
> 「六家内置 Adapter 的能力表与代码一致；每家至少一个真实版本样例；取消无孤儿进程；重复 idempotency key 不重复派单；accepted 不被 UI 显示为完成。」

| # | 验收项 | 判定 | 依据（file:line） |
|---|--------|------|------------------|
| A1 | **能力表与代码一致** | **部分达成** | ✅ 一致性守卫存在：`verifyAdapterCapabilityConsistency`（`capability-registry.ts:252-289`，声明 ↔ 代码反推）、`verifyCustomCapabilityConsistency`（`:192-234`）、registry↔manifest key 集合 + streaming 等级守卫（`cli-transport-compat-contract-p0.test.ts:198-218`）、文档侧 `npm run check:compat-matrix`（`scripts/design/compat-matrix-check.mjs`，逐字段比对 `docs/agent-compat-matrix.md` §3）。❌ 但守卫只覆盖 **streaming 一维 + key 集合**：manifest 的 `finalStructuredOutput`/`session`/`installSource`/`auth` 证据等级 ↔ capability 的 `schema`/`resume` 等级**零守卫**；`aider`/`custom` 不在表内 ⇒ 存在性校验也覆盖不到 |
| A2 | **每家至少一个真实版本样例** | **已达成（限「内置七家」口径）** | 七家逐条断言：`src/app/services/cli-transport/__tests__/adapter-capability-contract.test.ts:133-142`（每家 ≥1 份 `--version` 样例且内容含声明 `cliVersion`）+ `:144-170`（7 家版本号与文件名/声明三方一致）；样例出处声明 `adapters/capability.ts:43-49`（2026-12-16 本机实测原样入仓）。⚠️ 口径注记：「真实」在此指**版本/帮助文本**；**真实端到端模型回合**七家仍全部未验证（`docs/AGENT-COMPAT.md:683` 至今列「未验证」，opencode 亦仅有失败回合样例 `__fixtures__/task-1797632946535_6/README.md:36-41`） |
| A3 | **取消无孤儿进程** | **已达成（限「被拉起子树」域）** | 杀树：`runtime.ts:1757-1781`（先装收割器 → TERM → grace → KILL）；收割器 `proc-reaper.ts:265` `reapProcessTree`（按 `/proc` ppid 图逐个点名，不碰自己/祖先，`proc-reaper.ts:19-20`）；**失败回执等清理完成才发**：`runtime.ts:2889` `await settleReap()` → 错误在 `:2927`/`:2950` 才 yield；收割器接线 `node-process.ts:260-266` → `runtime.ts:1744-1754` `armReap()` → `:1790-1808` `settleReap()`。真实进程守卫：`src/app/services/cli-transport/__tests__/tree-death-confirm-real.test.ts:132-186`（真 CLI 抗 TERM 2s + detached 孙进程 ⇒ `zeroResidue === true`、root/孙进程均死）、`src/app/__tests__/cli-transport.test.ts:612-641`（真孙进程被杀）。⚠️ 边界：**只覆盖被 spawn 的那棵子树**，任务**舰队**域（多 worker 跨任务）无任何守卫 |
| A4 | **重复 idempotency key 不重复派单** | **已达成** | 三层独立防线：① MCP 派单工具（**派单入口**）：`src/stratix-gateway/mcp/tools/task.ts:2688-2723` —— 重复键**先于角色/容量守门**，内存命中即回放原回执（`:2690`），未命中回查 SQLite（`:2702` `host.findTaskByIdempotencyKey`），**查重出错 ⇒ fail-closed 不派单**（`:2703-2708`）；② core 建单引擎：`src/core/task/manager.ts:417-422` 幂等**先于其它守门**，命中即 `return existing` 且**不发 `task.queued`**（⇒ 执行环不重复启动），查重函数 `packages/task-engine/src/task-guard.ts:33-38`；③ 跨重启 DB 唯一索引：`src/app/services/persistence/task-record-dao.ts:567-568` `CREATE UNIQUE INDEX ... ON ...(idempotency_key) WHERE idempotency_key IS NOT NULL`（列 `:541-543`，upsert 保留 `:657`）。守卫：`src/stratix-gateway/mcp/__tests__/task.test.ts:640-652`（`toHaveLength(1)` + `idempotent_replay === true`）、`src/core/task/__tests__/manager-claim.test.ts:186-196`（`toHaveLength(1)` + 事件只有一条 `task.enqueued`）、`src/app/__tests__/task-result-envelope.test.ts:586-594`（UNIQUE 约束 + 可反查首次 task id）。⚠️ 边界：幂等在**派单层**（MCP 工具 + core manager），**不在 transport 层**（`grep -rn "idempotency" src/app/services/cli-transport/` 零命中）——§7.6「受理结果未知时查原 run」那半句未实现（见 §2.4.2） |
| A5 | **accepted 不被 UI 显示为完成** | **未达成** | 传输层语义已钉死（`transport.ts:355-362` 受理 ≠ 完成、`runtime.ts:1259-1268` accepted 与 done 在同一条成功流并存），守卫 `cli-transport-run-context-p0.test.ts:74-92`。但**全仓无任何生产消费方**消费 `TransportAcceptedEvent`（`grep -rn "'accepted'" src/ packages/ --include=*.ts` 只命中 `transport.ts`、`runtime.ts` 与 `src/stratix-gateway/api/routes/command.ts:108` —— 后者是 **HTTP 受理应答**，不消费传输事件）。且因 §2.4.2 的 `SpawnOptions.runId` 零注入，**accepted 事件在生产中根本不会产生**，所以「不被显示为完成」目前是**空真**（没有事件可显示），**不是**一条已被正面钉住的性质。另注：**HUD 展示面已不在本仓**（commit `2af89f9f` 从主仓物理移出，现由兄弟仓 `stratix-world` 以 dev fallback 物化），本仓无法给出 UI 侧正面证据 |
| A6 | **传输矩阵公布** | **部分达成** | ✅ 版本公布面存在：`docs/agent-compat-matrix.md:8-14`（server 名 / 版本 / 协议版本 `2024-11-05` / buildId / 包版本，逐项带代码出处）；✅ 三视图在 `docs/MCP-SPEC.md:383-387` §2.0.3（worker 十件 / 副驾白名单 / 主面 79 件）；✅ `server` 段版本发现已接线（`mcp/types.ts:1604` → `mcp/tools/world.ts:315-325`，两个 HTTP 端点挂**同一个**取值器 `src/stratix-gateway/index.ts:1174,1282,1376`）。❌ **但钉住它的门禁在 master 上是红的**：`node scripts/design/compat-matrix-check.mjs` ⇒ **exit 1**（`docs/MCP-SPEC.md:445,5221` 写 78 / 代码 79），且**该脚本不在 CI、不在 jest**（`.github/` 与 `tests/` 零引用）；❌ **副驾面（60 件）既不公布件数也不被守卫钉住**（`compat-matrix-check.mjs` 零 copilot 引用；`docs/MCP-SPEC.md:386` 只列名不列数；`docs/AGENT-COMPAT.md:619` 那个「56 件」本身也漏了 memo 展开的 4 件）；❌ **另有 4 处版本漂移不在守卫覆盖面内**（包版本 `0.1.0` vs `0.1.2`、`MCP_SERVER_VERSION` vs 包版本、`server.ts:82,100,532` 的「七十八件」注释、AGENT-COMPAT §8 的行号与 76/77 件数） |

---

## 4. 建议单拆分清单（一条差距一个单）

> 拆分原则：**一条差距一个单**；每单写域互不重叠、能独立验收；不跨层改词表（既有跨层镜像词表禁扩）。

（§4.1-§4.4 见下；§4.5-§4.6 见条目 5/6 的结论。）

### 4.1 S1 —— 探测记录补齐生产消费面（auth + stages + 落盘）

- **差距来源**：条目 1（部分达成）
- **写域**：
  - `src/app/services/agent-detector.ts`（`detectAgentReadback` 增补或新增读回面）
  - `src/app/services/cli-transport/manifest.ts`（`withProbeFacts` 投影 auth）
  - `src/stratix-gateway/service/agent-detection.ts`（订阅 `onRecord` + 落盘）
  - `src/app/services/agent-detector-record.ts`（生产落盘接线）
  - `src/app/__tests__/cli-transport-compat-contract-p0.test.ts`（守卫补强）
  - `docs/AGENT-COMPAT.md`（更正 `manifest.ts` 那句陈旧注释的口径说明）
- **验收草案**：
  1. 真机跑一轮 `detectAllAgents` ⇒ 生产落盘文件里能读到**每家的 auth 观测**（只存在性，**无凭据值**）
     与**逐阶段耗时/降级路径**；
  2. `manifestForKind(kind).auth.status` 由静态 `unknown` **变为**探测器观测值（已装未观测 ⇒ `unknown`，
     不许被"猜"成 `verified`）；
  3. 守卫测试断言：落盘 JSON 里 `auth` 段**不含任何 token/key 值**（沿用现脱敏器 `redactSecretShapedText`）；
  4. **零回退**：`onReadback` 既有三字段消费面（`manifest.ts` 的 `withProbeFacts` 既有调用方）逐字节不变。
- **风险**：manifest 的 `auth` 从静态证据变为运行期观测 ⇒ `check:compat-matrix` 与 manifest 快照类断言可能需要同步（**先查再改**）。

### 4.2 S2 —— manifest/capability 覆盖面与守卫加宽

- **差距来源**：条目 2（部分达成）
- **写域**：
  - `src/app/services/cli-transport/adapters/capability-registry.ts`（`aider` 入表 或 显式排除名单）
  - `src/app/services/cli-transport/manifest.ts`（陈旧注释 `:192` 更正；必要时补 `aider` 投影）
  - `src/app/__tests__/cli-transport-compat-contract-p0.test.ts`（守卫加宽）
  - `docs/AGENT-COMPAT.md` + `docs/agent-compat-matrix.md`（把「每家」钉成「内置七家 + aider/custom 附录」）
- **验收草案**：
  1. registry↔manifest 守卫从 **2 项（key 集合 + streaming）** 加宽到**逐能力维度**：
     manifest 的 `finalStructuredOutput` ↔ capability 的 `schema`、`session` ↔ `resume`、
     `installSource` ↔ capability 的来源事实、`drivability`/`machineEvents` ↔ `streaming`；
  2. `aider` 要么入表、要么在**一个**具名排除名单里被**显式断言**（不许沉默缺席）；
  3. 每份 fixture 在**文件名或旁注**里标 `real-machine | synthesized`（合成样例必须可一眼区分）；
  4. `npm run check:compat-matrix` 仍 exit 0。
- **风险**：守卫加宽会暴露现存不一致 ⇒ 可能需要**同时**改声明与 manifest（但**必须同单完成**，不许只改一边制造新红）。

### 4.3 S3 —— response schema 接生产调用方 + 采真实样例

- **差距来源**：条目 3（部分达成）
- **写域**：
  - `src/app/services/eval-optimize-agent.ts`（reviewer 侧：要么传 schema、要么显式声明"走严格 JSON 面"）
  - `src/app/services/cli-transport/adapters/claude.ts` / `codex.ts`（若需调整旗标形态）
  - `src/app/services/cli-transport/adapters/__fixtures__/**`（新增真实样例目录）
  - `src/app/__tests__/cli-transport-response-schema-p0.test.ts`（补真实样例驱动用例）
- **验收草案**：
  1. **至少一个** adapter（建议 claude）在生产路径上真的传了 `SpawnOptions.responseSchema`，
     且真机跑出**一条成功回合**的 fixture 入仓（版本号写在文件名/旁注里）；
  2. reviewer 的口径在代码里**二选一写死**并有守卫：要么走 schema（能力声明与传参一致），
     要么显式走「不支持 schema ⇒ 严格 JSON 校验」面（现状）——**不许留两可**；
  3. 能力等级升级只在拿到真实样例后才动（`manifest.ts` 的 `finalStructuredOutput` 从 `documented` 升 `verified`）。
- **风险**：真机跑通 claude/codex 需要真实凭据与外网；本单只做**代码与夹具**推进，凭据不可得时**降级为「装配已证 + 真实样例缺」**并如实标注，**不许拿合成样例冒充实测**。

### 4.4 S4 —— run 上下文生产接线（runId 注入 + accepted 回执上送）

- **差距来源**：条目 4（部分达成）+ 验收 A5（未达成）
- **写域**：
  - `src/app/services/task-service.ts`（派单侧生成 runId 并注入 `SpawnOptions.runId`）
  - `src/app/services/cli-transport/transport.ts` / `runtime.ts`（如需 runId ↔ idempotencyKey 映射落点）
  - `src/app/services/persistence/task-record-dao.ts`（如需持久化 runId）
  - `src/app/__tests__/cli-transport-run-context-p0.test.ts`（端到端补强）
- **验收草案**：
  1. 一轮真实任务跑完后，**任务面回执**里能看到该轮的 `runId`，且该轮所有 transport 事件的 `seq` **从 1 连续递增、无重复**；
  2. 任务面能区分「已受理（accepted）」与「已完成（done）」两个状态，**accepted 不被渲染为完成**——
     本仓 HUD 已出树 ⇒ 验收落到**任务面/回执面**（`src/app/services/task-*.ts` 与 gateway 回执），
     并在 `docs/agent-compat-matrix.md` §5 留一句「UI 侧口径由兄弟仓 `stratix-world` 承接」的**指向**；
  3. `idempotencyKey → runId` 有**可回查**的落点（内存或 SQLite），使 §7.6「受理结果未知时查原 run」可执行；
  4. **零回退**：不注入 runId 的调用方事件形状逐字节不变（沿用 `cli-transport-run-context-p0.test.ts:60-72` 的 `in` 断言）。
- **风险**：给任务面**加字段**会影响跨层形状断言（core 事件面 / 回执面 / UI 镜像词表）——
  按本仓纪律**只加可选字段**，既有词表逐字不动。

### 4.5 S5 —— 传输矩阵公布面与它的门禁一起收口（**master 上的既有红**）

- **差距来源**：条目 5（部分达成）+ 验收 A6（部分达成）
- **写域**：
  - `docs/MCP-SPEC.md`（把 `:445` 的 `"tool_count": 78` 与 `:5221` 的「当前 78」升到代码事实 **79**；
    并在 §2.0.3 `:386` 与 §5.6 `:5239` 的副驾行补上件数 **60**）
  - `scripts/design/compat-matrix-check.mjs`（**新增**四道守卫：① 副驾面件数（解析
    `copilot.ts` 的 `ATLAS_COPILOT_MCP_TOOL_NAMES`，**含 `...MEMO_MCP_TOOL_NAMES` 展开** ⇒ 60）；
    ② `package.json` 的 `version` ↔ `docs/agent-compat-matrix.md:14`；
    ③ `MCP_SERVER_VERSION` ↔ 包版本（或明写「两者故意不同」并说明理由）；④ `MCP_PROTOCOL_VERSION`
    暴露面的口径）
  - `docs/agent-compat-matrix.md`（`:14` 包版本 `0.1.0` → `0.1.2`；补 MCP 三视图矩阵表，
    或把「传输矩阵公布」的指向写清到 MCP-SPEC §2.0.3）
  - `docs/AGENT-COMPAT.md`（把 §8 P0-5 进展小节里的陈旧数字与**陈旧行号**对齐到当前事实：
    `types.ts:1179`→`:1604`、`index.ts:932`→`:1174`、`:1011`→`:1282`、`:1080`→`:1376`、
    `task.ts:2228/2271/2450`→`:3543/3586/3765`、「76 件」→79、「77 件」→79、「56 件」→**60**）
  - `src/stratix-gateway/mcp/server.ts`（`:82` / `:100` / `:532` 三处「七十八件」注释 → 79；
    ⚠️ 若走「注释数由脚本生成」的路子，则落点会扩到脚本与本文档）
  - `package.json` / `.github/workflows/ci.yml`（**建议**：把 `check:compat-matrix` 挂进 CI，
    防止再静默漂移 —— 它现在**只靠人记得手动跑**）
- **验收草案**：
  1. `node scripts/design/compat-matrix-check.mjs` **exit 0**（当前 exit 1）；
  2. 副驾面件数**公布且被守卫**：脚本从 `copilot.ts` 解析出的**有效件数（含 memo 展开）**
     == `docs/MCP-SPEC.md` 公布的数字；
  3. 三视图（主面 / 副驾 / worker）**三行都有数字**，且**三行都被脚本钉住**；
  4. **新增一道「副驾件数」的守卫回归**：故意删掉 memo 展开 ⇒ 脚本必须跑出红（证明守卫真的看的是展开后的数，
     不是 56 这个字面量数）；
  5. 包版本 / `MCP_SERVER_VERSION` 两行的漂移**要么被守卫钉住、要么被显式说明「故意不同」**；
  6. `docs/AGENT-COMPAT.md` §8 P0-5 的数字与行号与代码**逐字一致**；
  7. `check:compat-matrix` 进了 CI（至少进一条 workflow）⇒ 门禁不再靠人记得跑。
- **风险**：**低到中**（纯文档 + 一个校验脚本 + 三行注释，不碰运行时）。
  ⚠️ 两个坑：
  ① `docs/MCP-SPEC.md` 里有**多处**件数表述（`:387` / `:445` / `:5221` / `:5247` / `:5270` / 矩阵块行数），
  改一处不够 ⇒ 用脚本的 `expectNumber` 覆盖面**反查**后逐处对齐，避免只补被脚本抓到的那两处；
  ② 副驾件数若按 56 公布就**直接错**（漏 memo 展开的 4 件）⇒ 公布与守卫必须都按**展开后**的 60 算。

### 4.6 S6 —— Omarchy 探测链端到端实证 + 「安装/登录入口」口径归位

- **差距来源**：条目 6（部分达成）
- **写域**：
  - `src/app/services/agent-detector.ts`（**仅在需要补探测证据时**动；`classifyInstallSource` 的 omarchy 判据本身不动）
  - `src/app/services/cli-transport/adapters/__fixtures__/**`（omarchy 来源判定的真实路径样例）
  - `docs/AGENT-COMPAT.md`（把 §8 P0-6 的措辞与实现对齐：**说明「安装/登录入口」归属 OS / 原 CLI 一侧、本仓只做公开探测**）
- **验收草案**：
  1. 夹具里有一份**真实路径**样例（`/usr/share/omarchy/bin/…`）⇒ `classifyInstallSource` 判 `'omarchy'`，
     且**同路径形态下的 mise / npm-global / system-path 判据不回退**（判据优先级有守卫）；
  2. 「只探不执行」有一条**正面守卫**：夹具里放一条 omarchy 路径，
     断言**没有任何 spawn 被发起**（或断言该路径只出现在 `installSource` 分类结果里，不出现在 argv 里）；
  3. `docs/AGENT-COMPAT.md` §8 P0-6 措辞改成与实现**逐字对齐**（不再暗示本仓提供安装/登录入口）；
  4. §9 待验证清单里「Omarchy 登录 / 账号切换 … 未验证」**保持未验证**（不许因为改了措辞就升档）。
- **风险**：**低**。⚠️ 边界：本单**不接** Omarchy 的任何私有/隐藏命令（`:699` 明写「不应作为公共依赖」）；
  本单也**不做** Omarchy 登录态实测（需真实账号，超出本单授权与凭据范围）。

---

## 5. 证据方法与本单未做的事

- **取证手段**：`git grep` / `Read` / `sed` 静态取证 + 既有测试与夹具的**实读**；本单**未执行 jest**，
  故报告里所有「守卫测试存在」的表述指的是**用例文件与断言确实存在**（file:line 可查），
  **不是**「本单实跑通过」。
- **本单未做**：未改任何 `src/**` / `docs/**` / `packages/**` / `scripts/**`；未跑 jest / tsc / eslint；
  未装任何 CLI；未跑真机 CLI；未 push / PR / merge；未写主检出；未执行 `npm ci` / `npm install`。
- **与文档的处置原则**：`docs/AGENT-COMPAT.md` §8 P0 六条虽已标 `- [x]`，本报告**以代码为准**重新判定；
  文档小节与代码不一致处**已在 §2 逐条标注**，但**本单不改文档**（写范围外）——
  更正动作已并入 S1/S2/S5/S6 的写域。

## 6. 与已有同主题审计的交叉核对（重要：本报告不是孤例）

仓内已存在一份**更早**的同主题审计：`reports/agent-compat/p0-gap-audit.md`
（任务 `task_1797814755817_14`，角色「拾薪」，基线 `05ad9e73`）。交叉核对结果：

| 条目 | 拾薪（基线 `05ad9e73`） | 本报告（基线 `879bf4a5`） | 差异说明 |
|------|------------------------|------------------------|---------|
| 1 探测记录 | 部分落地 | 部分达成 | **一致**。两侧都指出「落盘层无生产调用方」「auth 在公布面被留 unknown」。<br>拾薪另加一条「`agent-detector.ts` 内并无 auth 实现（它在 `agent-detector-auth.ts`）」——<br>**本报告的取证更细**：`agent-detector.ts` **确实调** `observeAuthStatus`（`:686`），<br>auth 实现也**就在**同目录的 `agent-detector-auth.ts`（探测器 import 它，`:37`）⇒<br>**丢字段的那一环是「读回只带 3 字段 + 投影不改 auth」**，不是「探测器不探」。 |
| 2 manifest/fixtures | 部分落地 | 部分达成 | **一致**（aider 有 capability 无 manifest；codex 无真机回合 fixture；校对脚本红）。 |
| 3 schema | **已落地（接线层）** | **部分达成** | **本报告更严**。拾薪把「schema 生产零调用」列为「遗留建议第 7 条」而**不计入缺口**；<br>本报告把它**计入缺口**，理由：§8 条目 3 的措辞是「**接** response schema」——<br>「接」若不落到某个生产调用方，就只是「装配能力存在」。<br>⇒ 两说并存，取舍请评审裁决（**不因本报告更严就自动采信**）。 |
| 4 run 上下文 | 部分落地 | 部分达成 | **一致**（零生产调用方传 `SpawnOptions.runId` ⇒「上层未接、特性在生产休眠」）。 |
| 5 版本与矩阵 | 部分落地 | 部分达成 | **一致**（公布表不自洽 / 脚本红）。<br>本报告**多出**两处拾薪未记的漂移：包版本 `0.1.0` vs `package.json` `0.1.2`、<br>**副驾有效件数是 60 不是 56**（漏了 `...MEMO_MCP_TOOL_NAMES` 展开的 4 件）。<br>且本报告给出**两处 stale 78 的确切行号**（`docs/MCP-SPEC.md:445` / `:5221`）。 |
| 6 Omarchy | 部分落地 | 部分达成 | **一致**（「安装/登录入口面」仓内零实现 / 执行零旁路）。 |

⇒ **两份审计在 5/6 条上结论一致**，在**条目 3 的三态**上分歧（已如实列出两说与取舍理由）。
⇒ **「公布面漂移 + 校对脚本红且未接自动化」是慢性问题**（两份审计隔若干轮都各自看到脚本红），
不是某一轮的偶发 ⇒ S5 应当**同时**把「接进 CI」写进验收，而不是只把两个数字改对。
