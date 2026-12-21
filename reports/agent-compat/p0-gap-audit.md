# AGENT-COMPAT §8 P0 剩项盘点（逐条对照代码出缺口表）

> 任务：`task_1797814755817_14`（mission_1797814747800_12）· 角色：拾薪（弱模型工程核验）· **纯报告、零代码改动**
> 审计对象：`/home/hotjp/Work/stratix-docs/docs/AGENT-COMPAT.md` §8「P0：把现状做成可验证的兼容基线」6 条 + §8 验收行 5 条。

## 0. 工作区与前置事实（报告开头 · 实测输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797814755817_14/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797814755817_14
$ git rev-parse --short HEAD
05ad9e73
$ env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v
v23.11.1
```

- 基线：`origin/master` 派生出的独立 worktree，分支 `stratix/task_1797814755817_14`，HEAD `05ad9e73`，审计开始时 `git status --short` 为空。
- 工具链：Node v23.11.1（仓库固定版本），`node_modules` 已是指向共享检出的软链；**本单未执行 `npm ci` / `npm install`**（遵守依赖软链告知）。
- 写范围：只写 `reports/**`。本单**未改 `src/**`、未改 `docs/**`、未 push / PR / merge**（收尾以 diff 抽查取证，见 §7）。
- 权威口径：§8 原文取自 `/home/hotjp/Work/stratix-docs/docs/AGENT-COMPAT.md`（:545-624）；仓内 `docs/AGENT-COMPAT.md` 是**更新版**（含各条进展注记，:545-624），6 条条文与 stratix-docs **逐字一致**（本单 diff 过，只多进展注记），故两条引用皆给出。

### 判定词表（本单固定口径，不含糊）

| 判定 | 含义 |
|---|---|
| **已落地** | 条文要求的每一分句都有代码落点 **且** 有可复跑的守卫测试钉住；无缺口残留 |
| **部分落地** | 主体已落且有守卫，但**至少一条分句缺实现、或实现未被任何生产链路使用、或文档侧与代码侧不一致**（缺口逐条列明，不写「还需完善」） |
| **未落地** | 条文要求的主张在仓内找不到对应实现 |

「每条结论可验证」的落实方式：每个判定都附 `文件:行号` + `测试用例名`；本单实跑的测试命令与退出码见 §6。

---

## 1. 结论速览：6 条 P0 项

| # | §8 P0 条文（原文） | 判定 | 一句话缺口（细节见 §2） |
|---|---|---|---|
| 1 | 在 `agent-detector.ts` 记录实际 launch path、安装来源、版本、auth status 和 probe diagnostics；Omarchy/mise 只是 source | **部分落地** | 四样事实的记录层齐了且有守卫，但**落盘层无生产调用方**、`auth` 在公布面被刻意留 `unknown`、`agent-detector.ts` 内并无 auth 实现（它在 `agent-detector-auth.ts`） |
| 2 | 保留 `CliAdapter`，为每家补 manifest/capability；用固定版本 JSONL/stderr fixtures 做契约测试 | **部分落地** | `CliAdapter` 保留、七家 manifest+capability 齐、fixture 回放断言真实存在；但 **codex 无真机回合 fixture**、**aider 有 capability 无 manifest**、**custom 无静态 capability 声明**、**文档↔代码校对脚本当前红（exit 1）且未接入任何自动化** |
| 3 | 升级 Kimi stream-json；Claude/Codex 接 response schema；不支持 schema 的 reviewer 继续严格 JSON 校验 | **已落地**（接线层） | 三个分句逐字有实现 + 逐字 argv 断言 + 能力门禁 + reviewer 严格校验钉子；**限定**：schema 在生产链路零调用（见 §2.3 的「限定」段，列为遗留建议第 7 条） |
| 4 | 将 runId、seq、accepted receipt、错误 phase 加入 transport 上层；保留现有总/空闲超时、输出预算和杀树 | **部分落地** | transport 层实现 + 7 例守卫齐全；但**没有任何生产调用方传 `SpawnOptions.runId`** ⇒ 「加入上层」的上层未接，特性在生产休眠 |
| 5 | 公布 Stratix MCP 实际版本与传输矩阵；保留 `task_result/list/wait` 为统一外部结果面 | **部分落地** | 结果面三件在册且有守卫、版本/矩阵有公布面；但公布表**缺 MCP 协议版本行**、**同一文档内工具件数自相矛盾（76 vs 77）**、**worker 白名单件数错（11 vs 10）**、**幂等证据指错到存储写**、**引已移出的 `src/hud/` 路径**、**校对脚本红** |
| 6 | Omarchy 只接公开探测与安装/登录入口；执行仍走受控 Adapter | **部分落地** | 「不接 hidden 命令 + 执行走受控 Adapter」这半条**完全满足**（全仓 omarchy 只做路径分类器、零命令执行）；「**安装/登录入口面**」这半条**仓内零实现**（P0 阶段无任何 omarchy 安装/登录入口） |

**6 条里：已落地 1 条，部分落地 5 条，未落地 0 条。**

## 2. 逐条盘点（正文）

### 2.1 P0-1 — agent-detector 记录四样事实

**条文要求**：`agent-detector.ts` 记录实际 launch path、安装来源、版本、auth status、probe diagnostics；Omarchy/mise 只是 source。

**已落地的部分（可验证）**

| 要求 | 落点 | 守卫测试 |
|---|---|---|
| launch path | `src/app/services/agent-detector.ts:493`（`AgentProbeRecord.launchPath`），读回面 `AgentProbeReadback.detection` :432 | `src/app/__tests__/cli-transport-compat-contract-p0.test.ts:300`「已装：launchPath / installSource / version / auth 逐项落位，阶段顺序固定」；`src/app/services/__tests__/agent-detector-probe-record.test.ts:76`「已装：launchPath / installSource / version 三样落位」 |
| 安装来源（Omarchy/mise 只是 source） | `agent-detector.ts:349-375` `classifyInstallSource`；`InstallSourceKind` 词表 :299-311（`omarchy` / `mise` / `system-path` / `npm-global` / `npx-runner` / `other`）；omarchy 路径特征 `OMARCHY_PATH_MARKERS` :338 | `cli-transport-compat-contract-p0.test.ts:327`「安装来源按路径事实分类：omarchy / mise / 系统包 / PATH 兜底 / npx 运行器」；`agent-detector-probe-record.test.ts:93` |
| 版本 | `agent-detector.ts` 版本阶段（`version` stage，:442-444 词表 / :588 降级分支） | 同上 `:300` / `:76` |
| probe diagnostics（有界、脱敏） | `agent-detector.ts:382` `MAX_PROBE_DIAGNOSTIC_LEN=160`、`:385` `MAX_PROBE_DIAGNOSTICS=4`、`:402-408` `redactSecretShapedText`；`AgentProbeReadback.diagnostics` :436 | `cli-transport-compat-contract-p0.test.ts:336`「密钥不泄密：凭据文件与 env 都注入密钥值后，record / serialize / persist 输出都搜不到值」；`agent-detector-probe-record.test.ts:166` |
| auth status | `src/app/services/agent-detector-auth.ts`（4 态：indicator-present / indicator-absent / no-indicator / not-installed，只记名不记值） | `agent-detector-probe-record.test.ts:122` / `:135` / `:147` / `:101` |

**缺口（判「部分落地」的三条硬依据）**

1. **记录层未接进服务**：`persistProbeRecord`（`src/app/services/agent-detector-record.ts:119`）与 `persistProbeRecords`（:135）**全仓无生产调用方**——`grep -rn "persistProbeRecord" src/ packages/ | grep -v "__tests__"` 只命中自身定义。即「记录下来」这件事在生产路径上**没有发生**；目前只有 `src/app/services/__tests__/agent-detector-probe-record.test.ts:257`「写档 → 读回：字段一致、临时文件不残留」在跑落盘段。
2. **`auth` 在公布面被刻意留空**：`src/app/services/cli-transport/manifest.ts` 的 `withProbeFacts`（:639-687）只填 launchPath / installSource / version / probeDiagnostics，**不覆盖 auth**；静态注记 `AUTH_UNPROBED_NOTE`（:250）写明「现有探测器不执行认证探测 ⇒ **auth 恒 unknown**；线索只进 note，不存凭据值」⇒ 条文要的 auth status 在「manifest 公布面」这一层读不到。
3. **auth 不在 `agent-detector.ts` 内**：条文逐字写「在 `agent-detector.ts` 记录 … auth status」，实现把 auth 拆到 `agent-detector-auth.ts`（设计上是好的：探测不碰凭据值），但两文件不构成同一读回面——`AgentProbeReadback`（:430-437）只有 3 个字段（detection / installSource / diagnostics），外部调用方拿不到 auth 结论，除非另外调 auth 模块。

**附带不一致（如实记录）**：`agent-detector-auth.ts` 文件头注释称认证状态「五态固定」，代码实际只有 **4** 个成员（indicator-present / indicator-absent / no-indicator / not-installed）⇒ 注释与实现不符。

### 2.2 P0-2 — CliAdapter + 每家 manifest/capability + fixture 契约测试

**已落地的部分**

| 要求 | 落点 | 守卫测试 |
|---|---|---|
| 保留 `CliAdapter` | `src/app/services/cli-transport/transport.ts:1320`（`export interface CliAdapter`），成员 `buildArgs` :1372 / `parseLine` :1374 / `outputMode` :1307 / `responseSchemaSupport` :1341 / `buildStopArgs` :1502；工厂表 `src/app/services/cli-transport/adapters/index.ts:55-65` `CLI_ADAPTER_FACTORIES`（7 家） | `src/app/services/cli-transport/__tests__/adapter-capability-contract.test.ts:63`「roster 完整：AGENT_KINDS 七家一家不少，声明表逐家齐全」 |
| 每家 manifest | `src/app/services/cli-transport/manifest.ts` `ADAPTER_MANIFEST_EVIDENCE`（7 家） | `cli-transport-compat-contract-p0.test.ts:213`「声明表与静态证据表同 key 集、可穷举内置七家（少一家即红）」；`adapter-capability-contract.test.ts:253`「全部声明的证据引用逐条存在（死链 ⇒ 红）」 |
| 每家 capability | `src/app/services/cli-transport/adapters/capability-registry.ts:71-81` `ADAPTER_CAPABILITY_DECLARATIONS`（`Record<BuiltinAgentKind,…>`，类型层穷举） | `adapter-capability-contract.test.ts:68`「一致性自检通过：声明与代码反推的等级逐项相等」（实现 `capability-registry.ts:252-289` `verifyAdapterCapabilityConsistency`） |
| 固定版本 fixture 契约测试 | `src/app/__tests__/cli-transport-compat-contract-p0.test.ts` 的 `describe('fixture 驱动的契约测试（七家逐家重放）')`，回放机制逐行喂 `parseLine` 并 `toEqual` 断言整段事件数组 | 逐家用例名见下 |

逐家契约用例（文件名与用例名逐字）：

- `cli-transport-compat-contract-p0.test.ts:88`「claude：2.1.348 样例（按 2.1.337 真机合同合成）→ session + message，result 不重复上送」
- `:96`「claude：既有真机归档（2.1.337）重放同合同仍成立（会话 id 一致、正文一次、result 不重复上送）」
- `:109`「codex：0.178.0 新式 rollout v2 → session + 工具事件 + message（turn.completed 无事件）」
- `:119`「codex：旧 msg.* 信封（legacy 代）→ session_configured→session + agent_message→message」
- `:128`「opencode：2.5.1 两家族（扁平 sessionID + SDK properties.part）→ session + message + error{cli_error}」
- `:139`「kimi：2.10.1 stream-json → system.version 跳过、assistant 正文、resume_hint 落会话」
- `:147`「kimi：既有真机归档（2.9.0）重放同合同仍成立」
- `:155`「openclaw：gateway 整篇 JSON（task_055 真机信封 lift）→ session 先、message 后」
- `:163`「minimax：0.8.3 exec 事件流 → session + message（turn.completed 的重复正文不上送）」
- `:171`「minimax：stderr 配额文案（task_260 真机事故形状）→ error{rate_limited, quota_exhausted}，原文进 evidence」
- `:182`「dsh：task_219 桩上游真机夹具 → session 起、text 正文（status/final 防重复口径与 runtime 收尾合同分离）」
- `:198`「声明表的 streaming 等级与 manifest 的 outputMode 推出的等级逐家相等（两张表不许漂移）」

**缺口（判「部分落地」的四条硬依据）**

1. **codex 无真机回合 fixture**：`adapters/__fixtures__/task-1797444860067_17/codex-0.178.0-exec-turn.jsonl` 与 `codex-0.178.0-legacy-msg.jsonl` 两个都是**合成样例**（该目录 README 自认）；`manifest.ts:387` 自己写着「仓内无真实 fixture」，`cli-transport-manifest.test.ts:475` 据此把 codex 的 drivability/session 降为 `documented`、model/vision 降为 `unknown`。codex 是七家里**唯一**连真机 stderr 回合都没有的（`reports/agentcompat-e2e/codex.md` 两条任务全是 failed）。
2. **aider 有 capability、无 manifest**：`adapters/aider.ts:206-238` 有 `AIDER_ADAPTER_CAPABILITY`，但 `manifest.ts` 全文 `aider` 出现 **0** 次，且 `projectAdapterManifest`（`manifest.ts:596-604`，抛错文案：「静态证据表只盖内置七家；自定义段不属于本合同」）对非七家 kind 直接抛错 ⇒ aider 不在 manifest 词表内。
3. **custom 无静态 capability 声明**：custom 段只有推导函数 `describeCustomAdapterCapability`（`adapters/custom.ts:574`），`capability-registry.ts:156-160` 明确说明 custom 故意不进声明表；manifest 侧另有独立投影 `projectCustomManifestCapabilities`（`manifest.ts:103`）。⇒ 「为每家补 manifest/capability」对动态段是**半套**。
4. **文档↔代码的一致性守卫当前为红且无自动化**：
   ```
   $ env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/design/compat-matrix-check.mjs
   PROBLEM: 文档 §3：opencode.cliVersion 文档=「2.5.1」，代码声明=「2.6.4」
   PROBLEM: 文档 §3：opencode 证据列表与声明不一致
   PROBLEM: 文档引用的仓内路径不存在：src/hud/
   PROBLEM: 文档引用的仓内路径不存在：src/hud/components/demo-mode/demo-task-replay.ts
   compat-matrix-check：4 处不一致（文档与代码必须逐字一致）。
   EXIT=1
   ```
   根因（git 核实）：`docs/agent-compat-matrix.md` 写于 `973a0eeb`（2026-12-18），而 opencode 能力被 `2bcc62d8`（2026-12-19）升到 2.6.4 未同步文档；`src/hud/**` 被 `2af89f9f`（2026-12-20）从主仓物理移除。**该脚本不在 `package.json` scripts、不在 `.github/workflows/ci.yml`**（两处 grep 均无命中；jest roots 只含 `tests/` 与 `src/`，`scripts/` 不入 jest）⇒ 漂移不会被任何自动化拦下。

**fixture 真伪对照表（决定「每家至少一个真实版本样例」怎么判）**

| kind | `--version`/`--help` 实测文本 | 回合（JSONL/stderr）样例 | 真机性 |
|---|---|---|---|
| claude-code | `__fixtures__/task-1797400632662_18/claude-code-2.1.348-version.txt` | `__fixtures__/task-217-01/claude-stream-json-2.1.337-glm-5.3-flash.jsonl` | ✅ 真机 |
| codex | `__fixtures__/task-1797400632662_18/codex-0.178.0-version.txt` | 仓内两份均**合成** | ❌ 无真机回合 |
| opencode | `__fixtures__/task-1797632946535_6/opencode-2.6.4-version.txt` | 同目录 `-run-exec-turn.jsonl` 等，**真机但全是 401/429 错误帧，无成功回合** | ⚠️ 有真机、无成功 |
| kimi | `__fixtures__/task-1797400632662_18/kimi-2.10.1-version.txt` | `__fixtures__/task-217-01/kimi-stream-json-2.9.0.jsonl` | ✅ 真机 |
| openclaw | `__fixtures__/task-1797400632662_18/openclaw-2026.12.1-version.txt` | `task-1797444860067_17/openclaw-2026.12.1-agent-result.json`（真机信封 lift，但内容是 openclaw 2026.4.2 形状） | ⚠️ 版本形状错位 |
| dsh | `__fixtures__/task-1797400632662_18/dsh-0.3.0-rc.2-version.txt` | `__fixtures__/task-219/dsh-0.2.2-rc.5-openai-gateway.jsonl` | ✅ 真机（桩上游） |
| minimax | `__fixtures__/task-1797400632662_18/mcode-0.8.3-version.txt` | `__fixtures__/task-217-01/mcode-exec-nocredentials-0.8.3.txt`（真机逐字） | ✅ 真机 stderr |

### 2.3 P0-3 — Kimi stream-json / Claude·Codex response schema / reviewer 严格 JSON

**判定：已落地（接线层）。三个分句逐字有实现、有守卫。**

| 分句 | 落点 | 守卫测试（用例名逐字） |
|---|---|---|
| 升级 Kimi stream-json | `adapters/kimi.ts:425` `const useStreamJson = options.streamJson !== false;`（**缺省即开**）→ `:429` `outputMode: useStreamJson ? 'jsonl' : 'text'` → `:441` `args.push('--output-format','stream-json')` | `src/app/__tests__/cli-transport-adapters.test.ts:138`「kimi：新会话走真实 2.9.0 stream-json，忽略旧 yolo/workDir 配置」（逐字断言 argv）；`cli-transport-response-schema-p0.test.ts:266`「⑦ kimi 2.10.1 stream-json 全链（假工厂）→ message → session → done（结构化事件面，非纯文本）」 |
| Claude 接 response schema | `adapters/claude.ts:685-686`（`args.push('--json-schema', JSON.stringify(schema))`）→ `:698` `responseSchemaSupport: { flag:'--json-schema', form:'inline-schema' }` → `:736` `schema:'wired'` | `cli-transport-response-schema-p0.test.ts:100`「① claude：给了 responseSchema ⇒ argv 逐字含 --json-schema <JSON串>」 |
| Codex 接 response schema | `adapters/codex.ts:177-178`（`args.push('--output-schema', schemaPath)`）→ `:186` `responseSchemaSupport:{flag:'--output-schema',form:'file-path'}` → `:212` `schema:'wired'` | `cli-transport-response-schema-p0.test.ts:117`「② codex：给了 responseSchemaPath ⇒ argv 逐字含 --output-schema <路径>」 |
| 能力错配快速失败（接线护栏） | `transport.ts:271` `ADAPTER_CAPABILITY_UNSUPPORTED_CODE = 'capability_unsupported'`；`runtime.ts:1069-1101` prepare 之前门禁（`phase:'prepare'`、无 accepted、工厂零调用、不伪造 structured） | `cli-transport-response-schema-p0.test.ts:144`「④ kimi + responseSchema ⇒ error{cli_error, adapterCapability:capability_unsupported, phase:prepare}；无 accepted、工厂零调用」；`:166`「⑤ 未声明 responseSchemaSupport 的 stub + schema ⇒ 同一门禁；工厂零调用」；`:181`「⑧ 两项同传 / form 不匹配 ⇒ 同一快速失败（不许猜调用方想要哪个）」 |
| 不支持 schema 的 reviewer 继续严格 JSON 校验 | `src/app/services/eval-optimize-agent.ts:232` `parseEvalOptimizeReviewOutput` → `:238-264` `parseReview`（坏 JSON 抛 :250、缺字段抛 :257、差异项形状不符抛 `:221-228`）；reviewer 主路径 `:332-363`（`:342` 调 parseReview，`:347` 抛 `EvalOptimizeRepairableOutputError`）；reviewer 不传 schema（`transport.spawn` 在 `:295`，`spawnOptions` 无 schema 字段） | `cli-transport-response-schema-p0.test.ts:307`「⑩ reviewer 无 schema ⇒ 严格 JSON 校验仍不放水（坏 JSON / 缺字段 / 差异项形状不符一律抛错）」；另 `src/app/__tests__/eval-optimize-agent.test.ts:138`「reviewer 自由文本或非法差异不会被误认为结构化 pass」直接钉 `parseEvalOptimizeReviewOutput` |

**「已落地」的限定语（不是含糊，是口径边界）**：本条判定为**接线层已落地**。同时如实记下三条遗留，它们不改变条文判定、但进入 §5 建议清单：

- `SpawnOptions.responseSchema / responseSchemaPath` **生产零调用方**（全仓 grep 只命中测试；`custom-agent-dao.ts:63` 是同名不同义的注册行字段）⇒ 接线路径在生产中从未被走过。**若把本条读作「生产链路已能用 schema 拿结构化终局结果」，则应降为「部分落地」。**
- claude / codex 的 schema **无真实运行样例**（`adapters/claude.ts:750`「无真实运行样例，不冒充 verified」；`manifest.ts:303` / `:392` 同口径）。
- minimax 是唯一「CLI 有旗标、Stratix 没接」的一家（`adapters/minimax.ts:663` `schema:'cli-supported-not-wired'`；CLI 侧 `--output-schema` 见 `__fixtures__/task-1797400632662_18/mcode-0.8.3-exec-help.txt`）—— 不违反本条文（只要求 Claude/Codex），但是能力表里唯一的 not-wired。
- 测试缺口（代码有、测试无）：reviewer 的**主路径**（`async review(input)` 拿到坏 JSON 时走修复轮而非静默放行）没有端到端断言，现有钉子打的是纯函数。

### 2.4 P0-4 — runId / seq / accepted receipt / 错误 phase 上移

**已落地的部分（transport 层）**

| 要求 | 落点 | 守卫测试（用例名逐字） |
|---|---|---|
| runId | `transport.ts:543` `SpawnOptions.runId`（opt-in）；`:385` `TransportRunContext.runId?`；`runtime.ts:1064` `const runContext = options.runId ?? ''` | `cli-transport-run-context-p0.test.ts:94`「③ runId 贯穿：全事件同 runId；seq 严格 1..N 递增（accepted 是第 1 条，无重复无乱序）」 |
| seq | `runtime.ts:3084` `const stamped: TransportEvent = { ...value, runId, seq: ++seq }`（事件泵唯一出口单点编号） | 同上 `:94` |
| accepted receipt | `transport.ts:360-364` `TransportRunReceipt`（`status` 恒 `'accepted'`）；`:399-401` `TransportAcceptedEvent`；`runtime.ts:1238-1242`（**进程拉起成功后**才发，含 `{status,runId,kind,binary,startedAt}`） | `cli-transport-run-context-p0.test.ts:74`「② 注入 runId ⇒ 流首 accepted，receipt={status,runId,kind,binary,startedAt}；受理≠完成（done 同流并存）」 |
| 错误 phase | `transport.ts:350` `TransportPhase = 'prepare'｜'launch'｜'running'｜'settling'｜'cleanup'`；`runtime.ts:1066-1068` `phaseField`；落点 `:1097/:1113/:1170`（prepare）、`:1230`（launch）、`:2596/:2680/:2761/:2788`（running）、`:2818/:2843/:2888/:2940`（settling） | `cli-transport-run-context-p0.test.ts:108`「④ adapter.prepare 抛错 ⇒ phase=prepare；进程没拉起 ⇒ 无 accepted（受理无从谈起）」；`:131`「⑤ 进程工厂抛错 ⇒ phase=launch，同样无 accepted」；`:148`「⑥ 非 0 退出 ⇒ phase=settling（结算判死）；终局 error 也带 runId/seq」；`:166`「⑦ abort 杀树 ⇒ phase=running（运行途中判死）；accepted 已出（进程拉起过）」 |
| 缺席零影响 | `runtime.ts:1066-1068`（`runContext === '' ⇒ {}`） | `cli-transport-run-context-p0.test.ts:60`「① 未注入 runId ⇒ 流形状与旧合同一致：无 accepted、无 runId/seq/phase 键（增强缺席=零行为变更）」 |
| 保留总/空闲超时、输出预算、杀树 | `transport.ts` `SpawnOptions.idleTimeoutMs` / `maxOutputEvents`（`TransportErrorCode` 含 `idle_timeout` / `output_budget_exceeded`）；`transport.ts:869` `killTree` 合同；`runtime.ts` TERM ⇒ 有限 grace ⇒ KILL 升级 + 收割 | `src/app/services/cli-transport/__tests__/idle-cold-start-grace.test.ts`、`wall-clock-three-channel-guard.test.ts`、`runtime-exit-settle.test.ts`、`src/app/__tests__/task-process-cleanup.test.ts` |

**缺口（判「部分落地」的硬依据）**

- **「加入 transport 上层」的上层未接**：条文要求把 runId/seq/accepted/phase **加入上层**，但**全仓无任何生产调用方传 `SpawnOptions.runId`**。逐文件核实（`grep -n "runId"` 在下列文件中只命中注释，无一处出现在 spawn 选项里）：
  - `src/app/services/task-service.ts:6264` / `:8121` / `:8408` / `:8699`（四处 `transport.spawn`）、`:4900`
  - `src/app/services/chat-service.ts:735`
  - `src/app/services/eval-optimize-agent.ts:295`
  - `src/app/services/atlas-copilot-session.ts:236`
  - `src/app/services/agent-chat-service.ts:697`
  - `src/stratix-gateway/service/cc-transport.ts:65`
  ⇒ 该特性在生产中**休眠**：线上流的形状与引入前逐字节相同（这正是 `:60` 用例钉的「缺席=零行为变更」），accepted/seq/phase 从未出现在真实运行里。
- **accepted 事件无生产消费方**：`grep -rn "TransportAcceptedEvent\|'accepted'" src/ packages/ | grep -v __tests__ | grep -v cli-transport/` 只命中 `src/stratix-gateway/api/routes/command.ts:108` 的 `{ commandId, status:'accepted' }`——那是 HTTP 受理应答，与传输层 accepted 事件无关。⇒ 与验收行 A5「accepted 不被 UI 显示为完成」直接相关（见 §3）。

### 2.5 P0-5 — 公布 MCP 实际版本与传输矩阵 + 保留统一外部结果面

**已落地的部分**

| 要求 | 落点 | 守卫 |
|---|---|---|
| 公布版本 | `docs/agent-compat-matrix.md` §1 版本公布表（server 名 `stratix`、server 版本 `0.1.0`、buildId 机制、包版本）；`docs/MCP-SPEC.md` §5.6「版本发现」（@since task_1797448002857_5）三口径：world_snapshot `server` 段 / initialize 的 `serverInfo` / `GET /api/health`；实现 `src/stratix-gateway/mcp/server.ts:387-392`（initialize 回 `protocolVersion` + `serverInfo`）、`mcp/server-version.ts` `resolveBuildId` | `src/stratix-gateway/mcp/__tests__/server-version.test.ts` **9 例全绿**（含「toolCount 的取值来源恒等注册表件数（七十七件）」、「结果面唯一：result 动词只有 stratix_task_result 一件；list / wait 各就各位」） |
| 公布传输矩阵 | `docs/agent-compat-matrix.md` §1/§4（传输层公共维度八行）；`docs/MCP-SPEC.md:5120-5122` 三视图表（主面 HTTP POST JSON / 副驾 HTTP POST JSON / worker stdio）；实现 `src/stratix-gateway/mcp/transport/http.ts:265-270`（GET 回 405、无 SSE） | 同上 9 例 + `docs/MCP-SPEC.md` §4.4 |
| 保留 task_result/list/wait 统一外部结果面 | `src/stratix-gateway/mcp/tools/task.ts:3096` `stratix_task_result`、`:3139` `stratix_task_list`、`:3318` `stratix_task_wait`；`server.ts:486-492` 未知方法提示里点名这三个动词 | `server-version.test.ts`「结果面唯一：result 动词只有 stratix_task_result 一件；list / wait 各就各位」 |

**缺口（判「部分落地」的六条硬依据）**

1. **公布表缺 MCP 协议版本**：`docs/agent-compat-matrix.md` §1 版本公布表**没有 protocolVersion 行**（`grep -c "2024-11-05" docs/agent-compat-matrix.md` = **0**）；`docs/MCP-SPEC.md` 全文同样 **0**（只有 `docs/rubric/agent_task_118_mcp_error_envelope.md:95` 与 `docs/AGENT-COMPAT.md:62`/`:264` 提到）。AGENT-COMPAT §5.2 明确建议公开一张表，含「**协议版本**、stdio/HTTP、是否支持旧 SSE、tools/resources/prompts、通知、取消和认证」——公布面缺协议版本这一行，而它恰恰是外部 agent 判断兼容性的第一号事实（实现值 `server.ts:64` `MCP_PROTOCOL_VERSION = '2024-11-05'`）。
2. **同一文档内工具件数自相矛盾**：`docs/MCP-SPEC.md:5108`「tool_count —— 注册表件数（= `tools/list` 会列出的件数，当前 **76**）」，而同一节的矩阵行 `:5120` 写「全套 **77** 件」。实测注册表是 **77**（`server-version.test.ts` 用例名逐字：「toolCount 的取值来源恒等注册表件数（七十七件）」，本单实跑通过）。⇒ `:5108` 是陈旧数字。
3. **worker 白名单件数错**：`:5122` 写「worker 白名单 **11** 件」，实现是 **10** 件（`src/stratix-gateway/mcp/worker.ts:38-53` `WORKER_MCP_TOOL_NAMES` 逐项计数 = 10；`docs/MCP-SPEC.md:383` 自己写的是「十件」）。`docs/AGENT-COMPAT.md:613` 已把它记为「遗留 · 纯文档笔误」，至今未改。
4. **§5 幂等行的证据指错**：`docs/agent-compat-matrix.md` §5「重复 idempotency key 不重复派单」指向 `src/stratix-gateway/service/storage-write-routes.ts`（**存储写**去重），而**派单级**幂等实际在 `src/core/task/manager.ts:418-422`（幂等先于其它守门、返回既有 task、不发 `task.queued`）与 `src/stratix-gateway/mcp/tools/task.ts:2384-2416`（内存 + SQLite 回查 + 在途挂载占位），底层 `packages/task-engine/src/task-guard.ts:33` `findTaskByIdempotencyKey`。⇒ 读者按公布表找会以为派单幂等没实现（功能在，但证据指错）。
5. **§5「accepted 不被 UI 显示为完成」行引用了已移出的路径**：该行引 `src/hud/components/demo-mode/demo-task-replay.ts` 与 `src/hud/`；`src/hud/**` 已由 `2af89f9f` 从主仓物理移除（现由兄弟仓 `stratix-world` 以 dev fallback 形式提供）⇒ 死链，正是 `compat-matrix-check.mjs` 报的两条 PROBLEM。
6. **「取消/通知」维度未公布**：实现侧 `server.ts:393-394` 把 `notifications/initialized` 与 `notifications/cancelled` **都当 no-op**（`return null`），即**收到 cancelled 通知不会取消在途工具调用**；公布矩阵与 MCP-SPEC 都没有「取消」这一行的口径说明（§5.2 建议里明确列了「通知、取消」）。外部调用方据此会以为 cancelled 能中止调用。

### 2.6 P0-6 — Omarchy 只接公开探测与安装/登录入口；执行走受控 Adapter

**已落地的部分（「禁止项」半条，完全满足）**

- **omarchy 不被当作执行体**：全仓 `grep -rn "omarchy" src/ --include=*.ts` 的非测试命中**只在** `src/app/services/agent-detector.ts`（:295-374 的 installSource 分类器 + :482 注释），其余命中在两个测试文件里。
- **从不执行 omarchy 命令**：`AGENT_DETECTION_TARGETS`（`agent-detector.ts:101-140`）**没有 omarchy 条目**——探测走的是通用 `which <binary>` + `--version`，不调任何 omarchy 子命令；`OMARCHY_PATH_MARKERS`（:338）只做**路径字符串**匹配。
- **执行链无 omarchy 旁路**：没有任何 adapter 以 omarchy 为后端；执行一律走 `cli-transport` 的受控 Adapter（`adapters/index.ts:55-65` 七家工厂 + `transport.ts:1320` `CliAdapter` 契约 + 权限/超时/杀树/审计）。
- 这与 AGENT-COMPAT §8 P2 第 4 条「若 Omarchy 上游提供公开、版本化的 per-account headless 接口，再增加对应账号后端；**不依赖 hidden 命令**」口径一致。

**缺口（「肯定项」半条未落）**

- **「安装/登录入口面」在 P0 零实现**：仓内没有任何 omarchy 安装入口、没有登录/账号切换入口、没有账号用量面。`docs/AGENT-COMPAT.md:616-619` 的自述也只说「公开探测面已落 … 执行链未为 omarchy 开任何旁路」——**没有宣称安装/登录入口面已落**。
- AGENT-COMPAT §9「待验证清单」自认：「Omarchy 登录、账号切换、用量采集、自动切换、跨机复制：未执行，**未验证**」；「Omarchy hidden `account exec` 的长期兼容性与并发语义：未验证，且不应作为公共依赖」。
- ⇒ 本条落地的是「只接公开探测」+「执行走受控 Adapter」；「安装/登录入口」这半条要么未实现、要么被 P2 的条件句（「若上游提供公开、版本化接口」）实质推迟。**判定：部分落地。**

---

## 3. 验收行五条逐条对照

验收行原文（`/home/hotjp/Work/stratix-docs/docs/AGENT-COMPAT.md:622`）：
「**六家内置 Adapter 的能力表与代码一致；每家至少一个真实版本样例；取消无孤儿进程；重复 idempotency key 不重复派单；accepted 不被 UI 显示为完成。**」

| # | 验收分句 | 判定 | 依据 |
|---|---|---|---|
| A1 | 六家内置 Adapter 的能力表与代码一致 | **部分落地** | ①「六家」与仓库实情不符：内置词表是**七家**（`packages/contracts/src/core/types.ts:730` `BuiltinAgentKind`、`:755` `AGENT_KINDS`；`adapters/index.ts:55-65` `CLI_ADAPTER_FACTORIES`）。`docs/agent-compat-matrix.md` §2 已如实标注「验收行说六家、仓库实为七家，本表按实际七家公布」——**口径分歧已披露，不是隐瞒**。② **代码↔声明一致**：真守卫且绿 —— `capability-registry.ts:252-289` `verifyAdapterCapabilityConsistency` + `adapter-capability-contract.test.ts:68`「一致性自检通过：声明与代码反推的等级逐项相等」、`:63`「roster 完整：AGENT_KINDS 七家一家不少，声明表逐家齐全」、`cli-transport-compat-contract-p0.test.ts:198`/`:213`。③ **文档↔代码不一致**：`compat-matrix-check.mjs` EXIT=1（4 处，见 §2.2），且该脚本不在 package.json scripts、不在 CI ⇒ 这条验收分句的「代码一致」只覆盖代码层，**公布面与代码面已漂移**。 |
| A2 | 每家至少一个真实版本样例 | **部分落地** | 按「`--version`/`--help` 实测文本」读：七家全有（`__fixtures__/task-1797400632662_18/` 一家一份；opencode 用 `task-1797632946535_6/opencode-2.6.4-version.txt`），并由 `adapter-capability-contract.test.ts:133`「每家内置 adapter 至少一份版本样例在仓内，且版本号与声明相符」+ `:144`「本单采集的版本样例：解析出的版本号与文件名/声明一致」钉住（本单实跑 17/17 绿）。按「真机 JSONL/stderr **回合**」严读：**codex 缺**（两份 fixture 都是合成，`manifest.ts:387` 自认）、opencode 无成功回合（真机但全是 401/429）、openclaw 版本形状错位（文件名 2026.12.1 / 内容 2026.4.2）。另 `reports/agentcompat-e2e/` 逐通道台账显示 codex 两条任务均 failed、无一次 completed 样本。 |
| A3 | 取消无孤儿进程 | **已落地** | 传输层：`transport.ts:869` `killTree` 合同（只 kill 直接子进程会留孤儿，必须杀整棵树）+ `runtime.ts` TERM ⇒ 有限 grace ⇒ KILL 升级 + 收割；远端执行体 openclaw 另发 `chat.abort`（`adapters/openclaw.ts` `buildStopArgs`）。**实测**：`src/app/__tests__/task-stop-real-process.test.ts`（真进程、两个用例均 PASS）：`:226`「停止 ⇒ AbortSignal ⇒ killTree：真实 CLI 子进程真的退出（pid 不再存在）」、`:248`「停止 ⇒ ns 内的真子进程也被收掉（监听端口连不上了）」；另有 `src/app/__tests__/task-process-cleanup.test.ts`（detached 后代收割 + KILL 兜底）、`src/app/services/cli-transport/adapters/__tests__/openclaw-*.test.ts`（远端 stop 成对生效）。 |
| A4 | 重复 idempotency key 不重复派单 | **已落地** | 派单级：① `src/core/task/manager.ts:418-422`——「幂等先于其它守门：重复提交是在取首次回执」，`findTaskByIdempotencyKey` 命中即 `return existing`，**不发 `task.queued`**（执行环因此不重复启动）；底层 `packages/task-engine/src/task-guard.ts:33` `findTaskByIdempotencyKey`。② MCP 工具层 `src/stratix-gateway/mcp/tools/task.ts:2384-2416`——先查内存、再 `host.findTaskByIdempotencyKey` 回查 SQLite，await 期间用 `beginInFlightPlacement`/`endInFlightPlacement` 占位防并发误判，命中即回放既有回执（`assignmentReceipt(..., true, ...)`）。**测试**：`src/core/task/__tests__/manager-claim.test.ts:186`「幂等键：重复提交返回首次那条，不再建单、不再发事件」；`src/stratix-gateway/mcp/__tests__/task.test.ts:640`「同一 idempotencyKey 重复派单返回原 task id，core 只建单一次」（本单实跑 `-t 幂等` ⇒ 4 passed / 98 skipped）。 |
| A5 | accepted 不被 UI 显示为完成 | **部分落地** | 传输层语义**已钉死**：`transport.ts:360-364` `TransportRunReceipt.status` 恒 `'accepted'`；`cli-transport-run-context-p0.test.ts:74`「② 注入 runId ⇒ 流首 accepted …；受理≠完成（done 同流并存）」。**UI 侧**：本仓 `src/hud/**` 已于 `2af89f9f` 移出（现存于兄弟仓 `stratix-world`），该仓有源码级守卫 `src/hud/__tests__/hud-accepted-receipt-guard.test.ts`（HUD 源码零引用 `accepted`/`runId`；`taskBoardColumn('accepted') === 'failed'` 而非 `'completed'`；卡片 statusLabel 不含「完成/完工」；accepted 在同流中不携带终局文案）。**本仓不可执行该守卫**（`src/hud` 不存在；兄弟仓 jest 缺 ts-jest ⇒ 「Module ts-jest in the transform option was not found」），故只能**读源码**取证。**关键事实**：全仓无 accepted 事件的生产消费方（§2.4），`docs/agent-compat-matrix.md` §5 自己写明「现状成立是因为尚无传输事件消费方」⇒ 这条验收目前是「**空真**」（没有消费方，自然不会误显示），而不是「UI 被验证正确处理 accepted」。⇒ 判部分落地。 |

**验收行小结：5 条里 已落地 2 条（A3、A4）、部分落地 3 条（A1、A2、A5）、未落地 0 条。**

---

## 4. 文档自身的陈旧点（不是代码缺陷，但会让读者判错）

| 位置 | 现状 | 影响 |
|---|---|---|
| `docs/MCP-SPEC.md:5108` | 「tool_count … 当前 76」 | 与 :5120 的「全套 77 件」和实现（77）矛盾 |
| `docs/MCP-SPEC.md:5122` | 「worker 白名单 11 件」 | 实现 10 件（`mcp/worker.ts:38-53`）；`docs/MCP-SPEC.md:383` 自己写「十件」 |
| `docs/agent-compat-matrix.md` §1 | 无 protocolVersion 行 | 外部 agent 拿不到 MCP 协议版本（实现 `server.ts:64` = `2024-11-05`） |
| `docs/agent-compat-matrix.md` §3 | opencode 版本写 2.5.1、证据列写 `opencode-2.5.1-*` | 代码已 2.6.4（`adapters/opencode.ts:282`） |
| `docs/agent-compat-matrix.md` §5 | 幂等证据指向 `storage-write-routes.ts` | 派单级幂等的真实落点是 `core/task/manager.ts:418-422` + `mcp/tools/task.ts:2384-2416` |
| `docs/agent-compat-matrix.md` §5 | 引 `src/hud/`、`src/hud/components/demo-mode/demo-task-replay.ts` | 死链（`2af89f9f` 已移出主仓） |
| `src/app/services/agent-detector-auth.ts` 文件头 | 注释称「五态固定」 | 实现是 4 态 |
| `src/app/services/cli-transport/__tests__/adapter-capability-contract.test.ts:118` | 用例名「…（当前七家都不可能 wired）」 | claude/codex 现已 `wired`，断言体是条件式；标题陈旧会误导读者 |
| `src/app/__tests__/agent-detector.test.ts` | 2 个用例红 | `ENOENT src/electron/main.ts` / `preload.ts`——`src/electron` 被 `2af89f9f` 移出主仓，属**存量红**，与 P0 各项无关（本单如实记录，未修改） |

---

## 5. 建议后续任务清单（标题 + 一句话范围）

**建议条数：10 条**（对应 5 条「部分落地」的 P0 项 + 3 条验收行缺口 + 2 条存量红）。全部为**建议**，本单未创建任何任务。

| # | 对应缺口 | 建议标题 | 一句话范围 |
|---|---|---|---|
| 1 | P0-2 缺口④ / A1 | 修 `docs/agent-compat-matrix.md` 漂移并把 compat-matrix-check 接进 CI | 把 opencode 版本/证据改到 2.6.4、删掉已移出的 `src/hud/` 路径引用，并让 `node scripts/design/compat-matrix-check.mjs` 成为 CI 必过项（当前不在 package.json scripts、不在 CI，漂移静默）。 |
| 2 | P0-2 缺口① / A2 | 采集 codex 真机回合 fixture | 在装好 codex 0.178.x 且凭据可用的机器上跑一轮 `codex exec`，把 rollout v2 与 legacy `msg.*` 两种信封原样入仓，替换 `task-1797444860067_17` 下的合成样例。 |
| 3 | P0-4 缺口① | 给 runId/seq/accepted/phase 接生产上层 | 在 `task-service.ts:6264/8121/8408/8699`、`chat-service.ts:735`、`eval-optimize-agent.ts:295` 等 `transport.spawn` 处注入 `SpawnOptions.runId`，并把 accepted 事件接到任务状态面（当前特性在生产休眠）。 |
| 4 | P0-5 缺口① | 公布矩阵补 MCP 协议版本与「取消/通知」维度 | `docs/agent-compat-matrix.md` §1 加 `protocolVersion = 2024-11-05` 一行，§4 加「取消（`notifications/cancelled` 为 no-op，不取消在途工具调用）」与「通知（initialized/cancelled 均不回包）」两行。 |
| 5 | P0-5 缺口②③ | 修正 MCP-SPEC §5.6 的两处件数 | 把 `:5108` 的「当前 76」改成 77、`:5122` 的「worker 白名单 11 件」改成 10 件。 |
| 6 | P0-5 缺口④ | 修正 agent-compat-matrix §5 的幂等证据指向 | 把指向 `storage-write-routes.ts` 的证据改成 `src/core/task/manager.ts:418-422` 与 `src/stratix-gateway/mcp/tools/task.ts:2384-2416`，并补 `packages/task-engine/src/task-guard.ts:33`。 |
| 7 | P0-3 遗留 | 让 response schema 在生产链路上真被用一次 | 选一条真实链路（reviewer 或评估链）真传 `SpawnOptions.responseSchema`/`responseSchemaPath`，并留一份 claude/codex 带 schema 的真实运行输出替换「无真实运行样例」的自述。 |
| 8 | P0-6 缺口 | 核 omarchy 上游是否提供公开、版本化的安装/登录入口 | 先核上游公开命令面：有则把公开探测/登录入口接到探测器（不碰 hidden `account exec`），没有则在本单把「P0 不接安装/登录面」写进 AGENT-COMPAT 的进展注记。 |
| 9 | P0-1 缺口① | 给 `persistProbeRecord` 找生产调用方或如实标注未接线 | 把 agent-detector 的探测记录接到实际服务路径（或在 manifest 里标注该层未接线），避免「记录下来了」只存在于单测里。 |
| 10 | 存量红 | 清理 `agent-detector.test.ts` 的两个 electron 失引用用例 | `src/electron/**` 已被 `2af89f9f` 移出主仓 ⇒ 把这两个依赖 electron main/preload 的用例迁到兄弟仓或改写为无 electron 依赖的等价断言。 |

---

## 6. 本单实跑的验证命令与结论（可复现）

| # | 命令 | 结果 | 结论 |
|---|---|---|---|
| C1 | `env PATH="$(mise where node@23.11.1)/bin:$PATH" node -v` | `v23.11.1` | 工具链符合仓库固定版本 |
| C2 | `env PATH="$(mise where node@23.11.1)/bin:$PATH" node scripts/design/compat-matrix-check.mjs` | **EXIT=1**，4 条 PROBLEM（opencode 版本、opencode 证据列、`src/hud/`、`src/hud/components/demo-mode/demo-task-replay.ts`） | 文档↔代码漂移**当前为红**；该脚本不在 package.json scripts、不在 CI（两处 grep 无命中） |
| C3 | `npx jest src/app/__tests__/cli-transport-run-context-p0.test.ts` | PASS **7/7** | P0-4 的 runId/seq/accepted/phase 四相位守卫全绿 |
| C4 | `npx jest src/app/__tests__/cli-transport-response-schema-p0.test.ts` | PASS **11/11** | P0-3 的 schema 接线 + 能力门禁 + reviewer 严格校验全绿 |
| C5 | `npx jest src/app/__tests__/cli-transport-compat-contract-p0.test.ts` | PASS | 七家 fixture 回放 + registry↔manifest 守卫 + 探测记录四事实全绿 |
| C6 | `npx jest src/app/services/cli-transport/__tests__/adapter-capability-contract.test.ts` | PASS **17/17** | 能力表↔代码一致性、版本样例存在性、证据死链全绿（**注**：文件在 `cli-transport/__tests__/`，不在 `adapters/__tests__/`；后者路径下 jest 报 "No tests found"） |
| C7 | `npx jest src/stratix-gateway/mcp/__tests__/server-version.test.ts` | PASS **9/9** | P0-5 版本发现三口径 + tool_count=77 + 结果面唯一性全绿 |
| C8 | `npx jest src/stratix-gateway/mcp/__tests__/task.test.ts -t 幂等` | **4 passed / 98 skipped** | A4 幂等派单全绿 |
| C9 | `npx jest src/app/__tests__/task-stop-real-process.test.ts` | PASS **2/2**（真进程） | A3 取消无孤儿全绿（真拉子进程、验 pid 消失 / ns 内端口不通） |
| C10 | `npx jest src/app/services/__tests__/agent-detector-probe-record.test.ts` | PASS（16 例） | P0-1 探测记录层全绿 |
| C11 | `npx jest src/app/__tests__/agent-detector.test.ts` | **2 FAILED** / 25 passed | 失败用例为 `ENOENT src/electron/main.ts`、`preload.ts`——`src/electron` 已于 `2af89f9f` 移出主仓，属**存量红**，与 P0-1/P0-6 无关，本单如实记录未修 |
| C12 | `cd /home/hotjp/Work/stratix-world && npx jest src/hud/__tests__/hud-accepted-receipt-guard.test.ts` | **未跑通**：「Module ts-jest in the transform option was not found」 | A5 的 UI 侧守卫只能**读源码**取证（兄弟仓 jest 工具链不完整），本仓 `src/hud/**` 不存在 |

> 硬件纪律：以上 jest 全部**单条串行**执行（未并行、未开多 worker），符合仓内 `maxWorkers` 约束与 CLAUDE.md 的「CPU 密集型同一时间只跑一个」纪律。

---

## 7. 本单自身的边界（自审）

- **零代码改动**：本单只写 `reports/agent-compat/p0-gap-audit.md` 与 `reports/weak-model/task_1797814755817_14.md` 两个文件；未改 `src/**`、未改 `docs/**`、未改 `packages/**`、未改 `scripts/**`。收尾以 `git status --short` + `git diff --stat` 取证（见弱模型报告）。
- **未 push / 未开 PR / 未 merge / 未写主检出**：全程只在 `task_1797814755817_14` worktree 内读写。
- **未使用 `stratix_task_question`**：本单不需要扩写范围（交付物全在 `reports/**`），故未走合同修订回路，也未写 `.stratix-scratch/contract-question.json`。
- **未安装依赖**：遵守依赖软链告知，本工作区**未执行** `npm ci` / `npm install`。
- **本单未验证的**（如实声明，避免读者误读「全绿」）：① 任何真实 CLI 的模型端到端运行（本单只做代码/文档/测试核对，未拉真实 CLI 跑业务）；② 兄弟仓 `stratix-world` 的 HUD 守卫（工具链不可跑）；③ `reports/agentcompat-e2e/` 台账里各通道的失败原因只做引用、未逐条复现；④ 本仓 `src/hud` / `src/electron` 已移出，相关「存在性」结论均来自 git 历史核实而非本仓运行。
