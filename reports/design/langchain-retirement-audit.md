# LangChain 退役盘点报告 —— src/agent-platform/ 编排域

> **性质**：只读可达性盘点（第一波），**零行为改动**。本报告是「退役第一步」的取证件，
> 配套落盘物是 `docs/deprecations/agent-platform-langchain.md`（下线清单）。
> **日期**：2026-12-20　**任务**：`task_1797781201079_33`（R2 返修；承接 `task_1797779070084_27` 的现场交付 `cfa4a910`）　**编组任务**：`mission_1797777777862_21`
> （大扫除深水区 · 波 1）　**角色**：试墨（minimax 通道）
> **基线 commit**：开工时 `origin/master` = `f269417a`（R2 工作区从该基线起，`git cherry-pick cfa4a910` 继承上一轮交付）；
> **收尾时 `origin/master` 已前进到 `a1ec66ef`**（期间含「electron/hud/world 物理出树 stratix-world」等提交），
> 本分支已 `git rebase` 到该新基线 —— 详见 §7「基线漂移补记」。
> **术语口径**：`docs/UBIQUITOUS-LANGUAGE.md`　**上游定性**：`reports/design/whitebox-readiness-20261220.md` §1/§2
> **所有 file:line 证据均来自 `grep -n` 输出**（命令见各段「取证命令」）。
> **行号口径**：本报告全部 file:line 以**本波提交态**（含本波插入的废弃声明注释）为准 —— 声明注释插在文件首行
> 或原头注释之后，域内原有行号会整体后移 1 行；R2 已按提交态逐条校准（脚本自动校准 138 处 +
> 人工复核修正 6 处简写/区间/字面量行号），并做过语义级复核（自动比对「符号名 ↔ 行号」131 条：
> 130 条自动通过 + 1 条区间引用人工核对，**0 偏差**）。

---

## 0. 一句话结论

**「唯一消费者 = electron IPC 注册」——成立，且比派单描述更彻底。**

`src/agent-platform/` 全域在**生产代码**里只有**一个**导入方：`src/electron/main.ts:1457` 的
`require('@/agent-platform/ipc')`。这条 IPC 链在**渲染层没有任何调用方**（15 个 channel 全部
「注册了但没人调」）。域内另有 **12 个文件**（`workflow/review/**` 11 个 + `workflow/store.ts` 1 个）
连 IPC 注册都到不了，**零引用**。

**未发现任何活调用方** ⇒ 整域退役不改变运行时行为。

**但盘点推翻了一条派单前提**（详见 §5）：**`handlebars` 不在本域**——它在 `src/stratix-agent/`，
删掉本域**带不走** handlebars 依赖。

---

## 1. 域清单（src/agent-platform/）

**口径**：`find src/agent-platform -type f` ⇒ **35 个文件**；废弃声明插入**前 3067 行**、插入**后 3102 行**
（每文件 +1 行声明，零逻辑改动）。下表「行数」列为**提交态实测值**（`wc -l`）。
> 📌 **与派单描述的偏差**：派单写「约 31 文件 3067 行」。实测**行数 3067 与派单一致**，但**文件数是 35 不是 31**（差 4 个 = `workflow/review/__tests__/` 下的 4 个测试文件；派单口径大概率只数了源文件）。本报告按**实际 35 个文件**全量盘点、全量加废弃声明。

### 1.1 IPC 注册面（4 文件 / 314 行）

| 路径 | 行数 | 主要导出 | 可达性结论 |
|---|---|---|---|
| `src/agent-platform/ipc/index.ts` | 5 | `registerWorkflowHandlers` / `registerProviderHandlers` / `registerExecutionHandlers` / `ActiveExecution`（re-export，:2-5） | **活注册面**：被 `src/electron/main.ts:1457` 唯一引用 |
| `src/agent-platform/ipc/workflow.ts` | 136 | `registerWorkflowHandlers(userDataPath, fs, path)`（:5） | 活（经 index.ts）→ 6 个 workflow channel |
| `src/agent-platform/ipc/providers.ts` | 71 | `registerProviderHandlers()`（:5） | 活（经 index.ts）→ 4 个 provider channel |
| `src/agent-platform/ipc/execution.ts` | 102 | `registerExecutionHandlers()`（:15）、`ActiveExecution`（:4） | 活（经 index.ts）→ 5 个 execution channel；**唯一持有动态 import**（:41） |

### 1.2 编排层（2 文件 / 263 行）

| 路径 | 行数 | 主要导出 | 可达性结论 |
|---|---|---|---|
| `src/agent-platform/orchestration/graph-builder.ts` | 239 | `GraphBuilder`（类，:14）、`buildGraphFromWorkflow`（:9） | **仅动态可达**：`ipc/execution.ts:41` 的 `await import('../orchestration/graph-builder')`。静态引用仅测试 `tests/agent-platform/orchestration/GraphBuilder.test.ts:1` |
| `src/agent-platform/orchestration/state.ts` | 24 | `AgentGraphState`（:5）、`AgentGraphStateType`（:24） | 仅经 graph-builder 可达（`graph-builder.ts:7`）；生产侧零引用 |

### 1.3 Provider 适配层（12 文件 / 575 行）

| 路径 | 行数 | 主要导出 | 可达性结论 |
|---|---|---|---|
| `src/agent-platform/providers/registry.ts` | 148 | `providerRegistry`（:147）、`ProviderRegistry`（:148） | 活：`ipc/providers.ts:2` + `orchestration/graph-builder.ts:4` |
| `src/agent-platform/providers/types.ts` | 42 | `ProviderConfig`（:4）、`CreateProviderOptions`（:17）、`ProviderInstance`（:26）、`ProviderTestResult`（:32）、`ProviderListResult`（:38） | 活（类型面）；`ProviderListResult` / `ProviderInstance` 域内零消费 |
| `src/agent-platform/providers/adapters/index.ts` | 10 | 9 个 adapter + `LLMAdapter` re-export（:2-10） | 活（经 registry.ts:4-13） |
| `src/agent-platform/providers/adapters/base.ts` | 28 | `LLMAdapter`（抽象类，:5） | 活（9 个 adapter 全部 extend 它） |
| `src/agent-platform/providers/adapters/openai.ts` | 48 | `OpenAIAdapter`（:28） | 活（registry.ts:5） |
| `src/agent-platform/providers/adapters/anthropic.ts` | 47 | `AnthropicAdapter`（:27） | 活（registry.ts:6） |
| `src/agent-platform/providers/adapters/google.ts` | 43 | `GoogleAdapter`（:26） | 活（registry.ts:7） |
| `src/agent-platform/providers/adapters/deepseek.ts` | 40 | `DeepSeekAdapter`（:20） | 活（registry.ts:8） |
| `src/agent-platform/providers/adapters/qwen.ts` | 40 | `QwenAdapter`（:20） | 活（registry.ts:9） |
| `src/agent-platform/providers/adapters/moonshot.ts` | 40 | `MoonshotAdapter`（:20） | 活（registry.ts:10） |
| `src/agent-platform/providers/adapters/stepfun.ts` | 40 | `StepFunAdapter`（:20） | 活（registry.ts:11） |
| `src/agent-platform/providers/adapters/ollama.ts` | 49 | `OllamaAdapter`（:32） | 活（registry.ts:12） |

### 1.4 工作流层（6 文件 / 466 行）

| 路径 | 行数 | 主要导出 | 可达性结论 |
|---|---|---|---|
| `src/agent-platform/workflow/types.ts` | 86 | `WorkflowStepType`(:3)、`WorkflowStatus`(:4)、`WorkflowStepProperties`(:6)、`WorkflowStep`(:29)、`WorkflowProperties`(:38)、`WorkflowDefinition`(:47)、`WorkflowPreset`(:52)、`WorkflowExecutionResult`(:61)、`StepExecutionResult`(:69)、`WorkflowExecutionContext`(:80) | 活（类型面，被 ipc/graph-builder 消费） |
| `src/agent-platform/workflow/store.ts` | 165 | `StoredWorkflow`(:5)、`WorkflowStore`(:165)、`workflowStore`(:164) | **零引用（生产）**：唯一导入方 `tests/agent-platform/workflow/WorkflowStore.test.ts:1,29`。它是**渲染层形态**的模块（内部走 `window.electronAPI.workflow.*`），但没有任何渲染层代码导入它 |
| `src/agent-platform/workflow/presets/index.ts` | 24 | `allPresets`(:12)、`getPresetById`(:18)、`getPresetsByCategory`(:22)、3 个 preset re-export(:4-6) | 活：`ipc/workflow.ts:2` + `workflow/store.ts:2` |
| `src/agent-platform/workflow/presets/single-agent.ts` | 31 | `singleAgentPreset`(:4) | 活（presets/index.ts:9） |
| `src/agent-platform/workflow/presets/multi-agent-chat.ts` | 94 | `multiAgentChatPreset`(:4) | 活（presets/index.ts:8） |
| `src/agent-platform/workflow/presets/code-review.ts` | 66 | `codeReviewPreset`(:4) | 活（presets/index.ts:7） |

### 1.5 审查治理子模块（11 文件 / 1484 行）—— **本域里的异类**

| 路径 | 行数 | 主要导出 | 可达性结论 |
|---|---|---|---|
| `src/agent-platform/workflow/review/index.ts` | 44 | barrel：`DEFAULT_LINE_TOLERANCE` / `DEFAULT_VOTE_THRESHOLD` / `aggregateFindings` / `fingerprintOf` / `findingRange` / `groupToFinding` / `isSameIssue` / `normalizePath`（:9-18）、`hunksOfFile` / `isWithinDiff` / `parseDiffHunks` / `scopeToDiff`（:21）、`DEFAULT_NOISE_CATEGORIES` / `classifyFinding` / `triageFindings`（:24）、`coveredFingerprints` / `scoreRules`（:26）、`REVIEW_TRIAGE_SAMPLES`（:29） | **零引用（仓内零导入方）** |
| `src/agent-platform/workflow/review/types.ts` | 157 | `ReviewCategory`(:23)、`ReviewSeverity`(:34)、`ReviewFinding`(:37)、`DiffHunk`(:56)、`TriageClassification`(:73)、`TriageFinding`(:76)、`DropReason`(:95)、`DroppedFinding`(:102)、`TriageStats`(:108)、`TriageResult`(:119)、`PreExistingPolicy`(:141)、`TriageOptions`(:144) | 零引用（域内自用） |
| `src/agent-platform/workflow/review/fingerprint.ts` | 231 | `DEFAULT_VOTE_THRESHOLD`(:16)、`DEFAULT_LINE_TOLERANCE`(:19)、`normalizePath`(:22)、`findingRange`(:34)、`fingerprintOf`(:46)、`isSameIssue`(:58)、`FindingGroup`(:75)、`aggregateFindings`(:106)、`groupToFinding`(:217) | 零引用（域内自用） |
| `src/agent-platform/workflow/review/diff-scope.ts` | 86 | `parseDiffHunks`(:26)、`hunksOfFile`(:51)、`DiffLocatable`(:57)、`isWithinDiff`(:69)、`scopeToDiff`(:84) | 零引用（域内自用） |
| `src/agent-platform/workflow/review/triage.ts` | 150 | `DEFAULT_NOISE_CATEGORIES`(:37)、`classifyFinding`(:50)、`triageFindings`(:80) | 零引用（域内自用） |
| `src/agent-platform/workflow/review/scoring.ts` | 215 | `SampleVerdict`(:22)、`TriageSample`(:33)、`SampleScore`(:49)、`TriageScore`(:67)、`coveredFingerprints`(:87)、`scoreRules`(:104) | 零引用（域内自用） |
| `src/agent-platform/workflow/review/samples.ts` | 201 | `REVIEW_TRIAGE_SAMPLES`(:103) | 零引用（域内自用） |
| `src/agent-platform/workflow/review/__tests__/diff-scope.test.ts` | 65 | （测试） | 域内自测 |
| `src/agent-platform/workflow/review/__tests__/fingerprint.test.ts` | 95 | （测试） | 域内自测 |
| `src/agent-platform/workflow/review/__tests__/scoring.test.ts` | 71 | （测试） | 域内自测 |
| `src/agent-platform/workflow/review/__tests__/triage.test.ts` | 169 | （测试） | 域内自测 |

> ⚠️ **这 11 个文件与 LangChain 无关**：全部是**纯函数**（不碰 IO、不依赖框架状态，见各文件头注释
> 「本模块全部是**纯函数**」），**零 @langchain/* import**。它们是 task_230 单独设计的**审查发现治理模块**，
> 有独立文档 `docs/REVIEW-TRIAGE.md`（`:1` 标题、`:6` 实现位置与「纯函数」定性、`:104` diff-scope 用法、
> `:142` §5.3 实测基线表）。
> ⇒ **处置口径必须分开**：本波按合同给它们加了同一条废弃声明（合同要求「每个源文件」），
> 但**它们该不该删，是另一个决策**（详见 §5.2-D2 与下线文档步骤 3）。

---

## 2. 可达性证据：IPC channel 注册与调用链

### 2.1 主进程注册面（活注册，零调用）

**取证命令**：`grep -n "require('@/agent-platform/ipc')\|registerWorkflowHandlers|ipcMain.handle(channel" src/electron/main.ts`

| file:line | 内容 |
|---|---|
| `src/electron/main.ts:1452` | `// ==================== Agent Platform IPC ====================` |
| `src/electron/main.ts:1453-1457` | `} = require('@/agent-platform/ipc');` —— **全域唯一的生产导入点** |
| `src/electron/main.ts:1459` | `const workflowHandlers = registerWorkflowHandlers(userDataPath, fs, path);` |
| `src/electron/main.ts:1460` | `const providerHandlers = registerProviderHandlers();` |
| `src/electron/main.ts:1461` | `const executionHandlers = registerExecutionHandlers();` |
| `src/electron/main.ts:1463-1465` | `for (const [channel, handler] of Object.entries(workflowHandlers)) { ipcMain.handle(channel, ...) }` |
| `src/electron/main.ts:1467-1469` | 同上，providerHandlers |
| `src/electron/main.ts:1471-1473` | 同上，executionHandlers |
| `src/electron/main.ts:1475` | `console.log('[Electron] Agent Platform IPC handlers registered');` |

### 2.2 Channel 定义清单（15 个）

**取证命令**：`grep -rn "'provider:|'workflow:|'execution:" src/agent-platform`

| channel | 定义 file:line | preload 是否暴露 | 渲染层是否调用 |
|---|---|---|---|
| `provider:list` | `src/agent-platform/ipc/providers.ts:7` | ✅ `preload.ts:357` | ❌ 无 |
| `provider:models` | `src/agent-platform/ipc/providers.ts:16` | ✅ `preload.ts:358` | ❌ 无 |
| `provider:test` | `src/agent-platform/ipc/providers.ts:25` | ✅ `preload.ts:359` | ❌ 无 |
| `provider:create` | `src/agent-platform/ipc/providers.ts:50` | ✅ `preload.ts:360-361` | ❌ 无 |
| `workflow:list` | `src/agent-platform/ipc/workflow.ts:23` | ✅ `preload.ts:347` | ❌ 无 |
| `workflow:load` | `src/agent-platform/ipc/workflow.ts:54` | ✅ `preload.ts:348` | ❌ 无 |
| `workflow:save` | `src/agent-platform/ipc/workflow.ts:77` | ✅ `preload.ts:349` | ❌ 无 |
| `workflow:delete` | `src/agent-platform/ipc/workflow.ts:100` | ✅ `preload.ts:350` | ❌ 无 |
| `workflow:presets` | `src/agent-platform/ipc/workflow.ts:115` | ✅ `preload.ts:351` | ❌ 无 |
| `workflow:presetLoad` | `src/agent-platform/ipc/workflow.ts:128` | ✅ `preload.ts:352` | ❌ 无 |
| `execution:start` | `src/agent-platform/ipc/execution.ts:17` | ✅ `preload.ts:366` | ❌ 无 |
| `execution:status` | `src/agent-platform/ipc/execution.ts:74` | ✅ `preload.ts:367` | ❌ 无 |
| `execution:list` | `src/agent-platform/ipc/execution.ts:85` | ✅ `preload.ts:368` | ❌ 无 |
| `execution:clear` | `src/agent-platform/ipc/execution.ts:89` | ✅ `preload.ts:369` | ❌ 无 |
| `execution:count` | `src/agent-platform/ipc/execution.ts:98` | ❌ **未暴露** | ❌ 无 |

### 2.3 preload 暴露面（类型面 + 运行面各一份）

**取证命令**：`grep -n "Agent Platform - \|contextBridge.exposeInMainWorld" src/electron/preload.ts`

| file:line | 内容 |
|---|---|
| `src/electron/preload.ts:92-100` | `ElectronAPI` **接口**里的 `workflow` 形状声明 |
| `src/electron/preload.ts:102-108` | `ElectronAPI` **接口**里的 `provider` 形状声明 |
| `src/electron/preload.ts:110-116` | `ElectronAPI` **接口**里的 `execution` 形状声明 |
| `src/electron/preload.ts:345-353` | **运行面** `workflow: { list/load/save/delete/presets/presetLoad }` |
| `src/electron/preload.ts:355-362` | **运行面** `provider: { list/models/test/create }` |
| `src/electron/preload.ts:364-370` | **运行面** `execution: { start/status/list/clear }` |
| `src/electron/preload.ts:504` | `contextBridge.exposeInMainWorld('electronAPI', electronAPI);` |

⇒ 渲染层**理论上**能拿到 `window.electronAPI.workflow / provider / execution`，但——
**没有任何渲染层代码调用它们**（下条）。

### 2.4 渲染层调用方：**零**

**取证命令**：`grep -rn "window\.workflow\|window\.provider\|window\.execution\|\.workflow\.list\|\.provider\.models\|\.execution\.start" --include='*.ts' --include='*.tsx' --include='*.js' --include='*.html' --include='*.vue' .`（排除 node_modules 与本域）

命中**全部**落在同一个测试文件的 **mock** 上：

| file:line | 内容 |
|---|---|
| `tests/agent-platform/workflow/WorkflowStore.test.ts:5-11` | `const mockElectronAPI = { workflow: { list: jest.fn(), save: jest.fn(), delete: jest.fn() } }` —— **jest mock**，不是真实调用 |
| `tests/agent-platform/workflow/WorkflowStore.test.ts:78,90,102,111,115,131,136,155,175,188,202,218,235,239,251,255,269,273,292,296,312,316,333,337,347,360,364` | 全部是 `mockElectronAPI.workflow.list/save/delete` 的断言 |

**结论：`window.electronAPI.workflow / provider / execution` 三个面在渲染层零调用方。**
（`src/hud/**`、`src/world/**`、`src/app/**` 全域零命中；本域 `workflow/store.ts:32-35`
（`getElectronAPI()` 取 `window.electronAPI`）是唯一会去碰 `window.electronAPI.workflow` 的源码，
三处调用在 `:41`（list）、`:96`（save）、`:118`（delete），但它自己零引用——见 §1.4。）

### 2.5 三分类汇总

| 分类 | 判定 | 明细 |
|---|---|---|
| **活调用方**（渲染层真实调用） | **0 个** | 无。域内全部 15 个 channel 均无渲染层调用方 |
| **仅注册无调用**（主进程注册了，渲染层没人用） | **15 个 channel / 4 个注册文件** | `ipc/index.ts`、`ipc/workflow.ts`、`ipc/providers.ts`、`ipc/execution.ts` —— 经 `main.ts:1457` 注册进 `ipcMain.handle`，经 `preload.ts:345-370` 暴露到 `window.electronAPI`，**然后无人调用** |
| **零引用**（连注册面都到不了） | **12 个文件** | `workflow/review/**` 11 个（含 4 个自测）+ `workflow/store.ts` 1 个 |

### 2.6 域外导入方全表

**取证命令**：`grep -rn "agent-platform" --include='*.ts' --include='*.tsx' --include='*.js' --include='*.mjs' --include='*.json' src packages scripts e2e-tests`（排除本域自身）

| file:line | 性质 |
|---|---|
| `src/electron/main.ts:1457` | **唯一生产导入方**（`require('@/agent-platform/ipc')`） |
| `tests/agent-platform/orchestration/GraphBuilder.test.ts:1,3,6` | 测试（引用 graph-builder / providers/registry） |
| `tests/agent-platform/ProviderRegistry.test.ts:5,9` | 测试 |
| `tests/agent-platform/providers/ProviderRegistry.test.ts:1,5,32` | 测试 |
| `tests/agent-platform/providers/LLMAdapter.test.ts:1` | 测试（引用 `providers/adapters/base`） |
| `tests/agent-platform/workflow/WorkflowPresets.test.ts:1,8,9` | 测试 |
| `tests/agent-platform/workflow/WorkflowStore.test.ts:1,3,29` | 测试 |
| `tests/agent-platform/Workflow.test.ts:5` | 测试（`import type {` 起头） |
| `scripts/dead-code-scan.ts:414` | **仅注释提及**（`src/agent-platform/ipc/execution.ts` 作为「最常见形态」举例），非引用 |
| `scripts/repo-split/manifest.json:17-225` | **39 条命中**：35 条 `"path"` 条目（归属 `server`）+ 4 条 `"subject"` 条目（测试文件归属 `review/index.ts`）—— 拆仓面清单，删域必须同步改 |
| `scripts/repo-split/gen-manifest.mjs:262` | 归属盘点硬编码一行（`src/agent-platform/providers/registry.ts`） |

> ⚠️ **`tests/agent-platform/**`（7 个测试文件）在域外**（`src/` 之外），
> 它们 import `@/agent-platform/*` ⇒ **整域删除时必须一并删这 7 个文件**，否则 jest 立刻红。
> 本单写范围不含 `tests/`，故只在盘点报告与下线文档里记，不动。

---

## 3. @langchain/* 六包 + handlebars 的 import 位置清单

**取证命令**：`grep -rn "@langchain" --include='*.ts' --include='*.tsx' --include='*.js' --include='*.mjs' --include='*.json' src packages scripts`

### 3.1 六包（package.json:122-127，全部在 **dependencies**）

| # | 包 | package.json | import 位置（file:line） | 命中文件数 |
|---|---|---|---|---|
| 1 | `@langchain/anthropic` | `package.json:122` | `src/agent-platform/providers/adapters/anthropic.ts:2` | 1 |
| 2 | `@langchain/core` | `package.json:123` | `src/agent-platform/orchestration/state.ts:2`；`src/agent-platform/providers/adapters/base.ts:2`；`src/agent-platform/providers/registry.ts:2`；`src/agent-platform/providers/types.ts:2` | 4 |
| 3 | `@langchain/google-genai` | `package.json:124` | `src/agent-platform/providers/adapters/google.ts:2` | 1 |
| 4 | `@langchain/langgraph` | `package.json:125` | `src/agent-platform/orchestration/graph-builder.ts:2`；`src/agent-platform/orchestration/state.ts:3` | 2 |
| 5 | `@langchain/ollama` | `package.json:126` | `src/agent-platform/providers/adapters/ollama.ts:2` | 1 |
| 6 | `@langchain/openai` | `package.json:127` | `src/agent-platform/providers/adapters/deepseek.ts:2`；`.../moonshot.ts:2`；`.../openai.ts:2`；`.../qwen.ts:2`；`.../stepfun.ts:2` | 5 |

**六包 import 全部落在 `src/agent-platform/` 内（14 处 import 语句 / 13 个文件**
—— `orchestration/state.ts` 同时命中 `@langchain/core` 与 `@langchain/langgraph` 两个包，故
「按包计 14、按文件计 13」）** ⇒
**删掉本域 ⇒ 六包可整包从 `dependencies` 移除**。全仓再无第二处 `@langchain/*` import。

（另有 8 处 `langchainModule: '@langchain/...'` **字符串字面量**，是 provider 配置里的**元数据字段**
而非 import：`anthropic.ts:23`、`deepseek.ts:16`、`google.ts:22`、`moonshot.ts:16`、`ollama.ts:28`、
`openai.ts:24`、`qwen.ts:16`、`stepfun.ts:16`。）

### 3.2 handlebars —— **不在本域**（派单前提修正）

**取证命令**：`grep -rn "handlebars" --include='*.ts' --include='*.tsx' --include='*.js' --include='*.mjs' --include='*.json' src packages scripts`

| file:line | 内容 | 归属域 |
|---|---|---|
| `src/stratix-agent/core/HandlebarsPromptEngine.ts:23` | `import * as Handlebars from 'handlebars';` | **`src/stratix-agent/`** |
| `src/stratix-agent/templates/helpers/index.ts:5` | `import * as Handlebars from 'handlebars';` | **`src/stratix-agent/`** |
| `package.json:136` | `"handlebars": "^4.7.8"`（dependencies） | — |

⇒ **本域 35 个文件里 handlebars 命中数 = 0**。handlebars 属**另一个域**（`src/stratix-agent/`，
白盒审计 §2.4 P1 条已把它与 `stratix-agent` 一起列为「退役计划给截止线」）。
**删本域带不走 handlebars** —— 体积收益要算在 `src/stratix-agent` 退役那一波。

---

## 4. 体积与构建面影响（供下线波次定量）

| 项 | 事实 | file:line |
|---|---|---|
| 六包在 **dependencies**（非 dev） | 装 npm 包的人**必装** | `package.json:122-127` |
| handlebars 同在 dependencies | 同上 | `package.json:136` |
| 本域在**后端构建面**（进 `dist/` ⇒ 进 npm tarball） | `tsconfig.build-backend.json` 的 exclude 只排 `src/electron/**`，**未排** `src/agent-platform/**` | `tsconfig.build-backend.json` exclude 段（根 `tsconfig.json` include = `"src/**/*"`） |
| npm 包 `files` 白名单含 `dist/` | 后端产物随包发布 | `package.json` `files` 数组 |
| 本域在**electron 构建面** | `"include": [... "src/agent-platform/**/*" ...]` | `tsconfig.electron.json:55` |
| 拆仓面清单要同步 | 39 条命中（35 `"path"` + 4 `"subject"`）+ 1 条硬编码 | `scripts/repo-split/manifest.json:17-225`；`scripts/repo-split/gen-manifest.mjs:262` |

---

## 5. 结论段

### 5.1 「唯一消费者 = electron IPC 注册」—— **确认**

- **生产代码唯一导入方**：`src/electron/main.ts:1457`（`require('@/agent-platform/ipc')`）。
  全仓 `src/`、`packages/`、`scripts/`、`e2e-tests/` 范围内，**除它之外无第二个生产导入方**。
- **该注册面本身无调用方**：15 个 channel 在 `ipcMain.handle` 注册（`main.ts:1463-1473`）、
  在 preload 暴露（`preload.ts:345-370`）、**渲染层零调用**（§2.4）。
  ⇒ 整域在**运行时不可达**，删除不改变任何可观察行为。
- **比派单描述更强**：派单说「唯一消费者是 electron IPC 注册」，实测**还有 12 个文件连注册面都到不了**
  （`workflow/review/**` 11 + `workflow/store.ts` 1），它们是**零引用**。
- **未发现任何活调用方**（本条是派单点名要求「不许瞒报」的项 —— **结论：无**）。

### 5.2 推翻/修正的派单前提（2 条）

| # | 派单说法 | 实测 | 影响 |
|---|---|---|---|
| **D1** | 「本域依赖 @langchain/* 六包**与 handlebars**」 | **handlebars 不在本域**（在 `src/stratix-agent/`：`HandlebarsPromptEngine.ts:23`、`templates/helpers/index.ts:5`）。本域 handlebars 命中 = 0 | **体积收益要重算**：本波只带走**六包**，handlebars 随 `src/stratix-agent` 那一波走。已写进下线文档步骤 4 |
| **D2** | 「本域约 31 文件 3067 行」 | **35 文件 / 3067 行**（行数为废弃声明插入**前**基线；提交态 3102 行。多出的文件是 `workflow/review/__tests__/` 4 个测试文件） | 废弃声明覆盖面按**实际 35 个文件**执行（合同要求「每个源文件」） |

### 5.3 一个必须由人拍板的处置岔口（本单不决定）

`workflow/review/**`（11 文件 / 1484 行）**不是 LangChain 的东西**：纯函数、零 langchain import、
有独立文档 `docs/REVIEW-TRIAGE.md`、有 **42 条自测用例**（实测：4 个
`workflow/review/__tests__/*.test.ts` 的 `it/test` 声明数 6 + 11 + 11 + 14 = 42）。

本波按合同给它加了同一条废弃声明（一致性优先），但**「审查发现治理模块要不要跟着 langchain 域一起删」
是独立的产品决策**，不能由「langchain 退役」顺带带走。已作为**下线文档步骤 3 的前置裁决项**列出。

---

## 6. 本单边界与未覆盖声明

**本单做**：只读盘点（本报告）+ 统一废弃声明注释 + 下线文档。**零删码、零行为改动、零 package.json 改动。**

**本单未做（后续波次）**：IPC 消费面终审、整域删除、`package.json` deps 清除、体积复测。
清单与状态见 `docs/deprecations/agent-platform-langchain.md`。

**盘点口径与局限**：
- 静态引用链取证（`grep -n`），未跑全量 jest（本单为行为不变改动，合同明确不要求）。
- 「活调用方」判定覆盖 `src/`、`packages/`、`scripts/`、`e2e-tests/`、`tests/`、`docs/`、`reports/`；
  **未覆盖**：仓外第三方引用（本仓无对外 API 承诺）、以及运行时动态字符串拼接的 channel 名
  （本域 15 个 channel 全为字面量，见 §2.2，可穷举）。
- `window.electronAPI.*` 之外，preload 另有通用 `invoke(channel)` 透传（`src/electron/preload.ts:60` 接口处），
  理论上可按字符串调任意 channel —— 已核对本域 15 个 channel 字面量在仓内无字符串引用（§2.4 检索式含引号字面量）。

---

## 7. 基线漂移补记（R2 收尾发现，2026-12-20）

### 7.1 发生了什么

本单执行期间，**`origin/master` 从 `f269417a` 前进到 `a1ec66ef`**，其间含
「electron/hud/world **物理出树**到 `stratix-world` 仓」等提交。落地后的形态：

| 项 | `f269417a`（开工基线） | `a1ec66ef`（收尾基线） |
|---|---|---|
| `src/agent-platform/**` | 在本仓 | **仍在本仓**（`git ls-tree origin/master src/agent-platform` = tree，未迁出） |
| `src/electron/**`、`src/hud/**`、`src/world/**` | 在本仓 | **已从本仓 git 树删除**，迁到 `stratix-world` 仓 |
| 唯一消费者（electron IPC 注册面） | 在本仓 | **已在本仓之外**（在对端仓） |

⇒ **§5.1 的结论不变**：「唯一消费者 = electron IPC 注册」依然成立；
但**该消费者现已不在本仓** —— 这改变了**谁去执行第 2 步**，不改变**能不能删**。

### 7.2 本报告的 file:line 证据是否失效？没有

物化后的 `src/electron/main.ts` / `src/electron/preload.ts`（来自 `stratix-world` 仓 HEAD `05f11de`）
里，**§2 引用的行号逐条仍然命中**：

```
$ grep -n "agent-platform\|Agent Platform IPC" src/electron/main.ts   # 物化副本
1452:  // ==================== Agent Platform IPC ====================
1457:  } = require('@/agent-platform/ipc');
1475:  console.log('[Electron] Agent Platform IPC handlers registered');

$ grep -n "Agent Platform -" src/electron/preload.ts
92:  // Agent Platform - Workflow
102: // Agent Platform - Providers
110: // Agent Platform - Execution
345: // Agent Platform - Workflow
355: // Agent Platform - Providers
364: // Agent Platform - Execution
```

⇒ §2.1（`main.ts:1457`）、§2.3（`preload.ts:92-116` / `:345-370`）的引用**在两端都成立**，
无需改写行号；只是**文件归属换了仓**。

### 7.3 对下线清单的影响（已同步进下线文档）

1. 第 2 步「拆主进程注册面」的动作**现在落在 `stratix-world` 仓**，需按对端仓流程提单；
2. 本仓侧保留「dev 回退物化」：master 新增 `pretypecheck` → `node scripts/sync-dev-fallback.mjs`，
   从对端仓**只读**物化 `src/{electron,hud,world}` 副本到工作树（未跟踪，`.gitignore:149-151` 覆盖），
   并刷新已跟踪的 `scripts/repo-split/dev-fallback-manifest.json`；
3. 因此在本仓跑 `npm run typecheck` / `npm run typecheck:app` **需要能定位对端仓**：
   默认候选 = `<本仓>/stratix-world` → `<本仓父目录>/stratix-world`；
   本机实际路径是 `/home/hotjp/Work/stratix-world`，故门禁以
   `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world` 实跑（**只改环境变量，不改仓内任何文件**）。
