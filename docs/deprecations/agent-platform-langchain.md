# DEPRECATION —— agent-platform 编排域（LangChain 六包）已标记废弃

> **状态：已标记废弃（代码未删、行为未改）** —— 2026-12-20：第 0 步标记废弃 → 本文档 + 35 个源文件的废弃声明注释。
> **决策**：owner 已定调「兼容市面上主流 agent 是产品目标，`src/adapters/` 适配层不删，方向是协议通用化」。
> 本文档管的是**另一件事**：早期 Electron 内置编排域 `src/agent-platform/`——它自带一套自研
> LangChain 编排栈，与 `src/adapters/` 无关、也不是适配层。
> **任务**：`task_1797781201079_33`（R2 返修；承接 `task_1797779070084_27` 现场交付 `cfa4a910`），编组任务 `mission_1797777777862_21` 大扫除深水区 · 波 1，角色：试墨（minimax 通道）。
> **取证报告**：`reports/design/langchain-retirement-audit.md`（逐条 file:line 证据）
> **上游定性**：`reports/design/whitebox-readiness-20261220.md` §1/§2（该域已被列为退役域）
> **术语口径**：`docs/UBIQUITOUS-LANGUAGE.md`
> **废弃对象**：`src/agent-platform/` 全域（35 个文件 / 插入声明前 3067 行、提交态 3102 行）——早期 Electron 内置的
> LangChain + LangGraph 编排域（Provider 适配层 / 工作流定义 / 图编排 / 工作流执行）。

## 给谁看

1. **下一轮要真正删这个域的人** —— 拆哪些面、哪些文件在域外会一起红、哪个依赖带不走，
   全部在下面「下线过程」表里，照着做即可。
2. **要拍板「审查发现治理模块（`workflow/review/**`）留不留」的人（owner）** ——
   这 11 个文件**不是 LangChain 的东西**（纯函数、零 langchain import、有独立文档 `docs/REVIEW-TRIAGE.md`），
   不能被「langchain 退役」顺带带走。裁决项见步骤 3。
3. **任何想在 `src/agent-platform/` 里加代码的人** —— 文件头已有一条 `@deprecated` 声明，
   本域**禁止新增引用**。

---

## 为什么废弃

### 1. 整域语义已死：裁决在 core service，本域是「第二套裁决」

产品已改「**裁决在 core service**」（编组任务 / 任务派发 / 状态机全部由 core 持有）。
本域是早期 Electron 内置的**平行情编域**，自带一套完整编排语义：

- Provider 适配层（9 个 LLM 适配器 + 注册表 + 类型面）
- 工作流定义 / 预设 / 存储（4 个 preset + JSON 工作流落盘）
- LangGraph 图编排（图构建器 + 状态注解）
- 执行器（`execution:*` channel + 内存态执行表）

这些语义与 core service 的裁决**无任何对接**（无 HudCommand、无 WorldState 投影、无 core 写入），
⇒ **两套编排语义并存，本域那套已无人使用**。

### 2. 唯一消费者 = electron IPC 注册；且该注册面**渲染层零调用**

- **生产代码唯一导入方**：`src/electron/main.ts:1457`（`require('@/agent-platform/ipc')`）。
- 15 个 channel 在 `ipcMain.handle` 注册（`src/electron/main.ts:1463-1473`）、
  在 preload 暴露到 `window.electronAPI`（`src/electron/preload.ts:345-370`）——
  **渲染层零调用方**（唯一命中是 `tests/agent-platform/workflow/WorkflowStore.test.ts:5-11` 的 jest mock）。
- 另有 **12 个文件连注册面都到不了**（`workflow/review/**` 11 个 + `workflow/store.ts` 1 个）⇒ **零引用**。

⇒ 整域在**运行时不可达**，删除不改变任何可观察行为。
（逐条证据见 `reports/design/langchain-retirement-audit.md` §2。）

### 3. 装完体积主卡点：@langchain/* 六包全在 `dependencies`

`package.json:122-127` 六个包全在 **dependencies**（不是 devDependencies）⇒ 装本仓 npm 包的人**必装**：

| 包 | package.json | import 位置 |
|---|---|---|
| `@langchain/anthropic` | `package.json:122` | `src/agent-platform/providers/adapters/anthropic.ts:2` |
| `@langchain/core` | `package.json:123` | `orchestration/state.ts:2`、`providers/adapters/base.ts:2`、`providers/registry.ts:2`、`providers/types.ts:2` |
| `@langchain/google-genai` | `package.json:124` | `src/agent-platform/providers/adapters/google.ts:2` |
| `@langchain/langgraph` | `package.json:125` | `orchestration/graph-builder.ts:2`、`orchestration/state.ts:3` |
| `@langchain/ollama` | `package.json:126` | `src/agent-platform/providers/adapters/ollama.ts:2` |
| `@langchain/openai` | `package.json:127` | `adapters/{deepseek,moonshot,openai,qwen,stepfun}.ts:2` |

**六包 import 全部落在本域内（14 处 import 语句 / 13 个文件；`orchestration/state.ts` 同时命中
`@langchain/core` 与 `@langchain/langgraph` 两个包），全仓再无第二处 `@langchain/*` import**
⇒ 删本域 ⇒ 六包可整包移除。

### 4. ⚠️ 体积账要修正：**handlebars 不在本域**（派单前提修正）

派单描述「本域依赖 @langchain/* 六包**与 handlebars**」——**实测不成立**：

- `src/stratix-agent/core/HandlebarsPromptEngine.ts:23`、`src/stratix-agent/templates/helpers/index.ts:5`
  —— handlebars 在 **`src/stratix-agent/`**，是**另一个域**。
- 本域 35 个文件 handlebars 命中数 = **0**。

⇒ **删本域带不走 handlebars**（`package.json:136` 的 `"handlebars": "^4.7.8"` 仍在）。
handlebars 的体积收益记在 `src/stratix-agent/` 退役那一波（白盒审计 §2.4 P1 条已把它与
`stratix-agent` 一起列为「退役计划给截止线」）。**本波体积收益只算六包。**

### 5. 本域还占着构建面与拆仓面

- 后端构建面包含本域 ⇒ 产物进 `dist/` ⇒ 进 npm tarball（`package.json` `files` 含 `dist/`）。
- electron 构建面显式包含本域（`tsconfig.electron.json:55`）。
- 拆仓面清单登记本域 **39 条命中**（`scripts/repo-split/manifest.json:17-225`：35 条 `"path"` +
  4 条 `"subject"`）+ 1 条硬编码（`scripts/repo-split/gen-manifest.mjs:262`）。
- ⚠️ **本仓已把 `src/{electron,hud,world}` 物理出树到 `stratix-world` 仓**（master `a1ec66ef`）⇒ 本域的
  **唯一消费者（electron IPC 注册面）已在本仓之外**；本仓侧靠 `scripts/sync-dev-fallback.mjs`
  只读物化一份 dev 副本供构建。

---

## 下线过程（逐条清单与状态）

**总原则**：本单（波 1）只做「标记 + 盘点」，**零删码、零行为改动、零 package.json 改动**。
后续每一步都是独立任务，**单独提交、单独跑门禁**。

### 状态总览

| # | 步骤 | 状态 |
|---|---|---|
| **第 0 步** | **可达性盘点 + 废弃声明 + 下线文档** | ✅ **已完成**（2026-12-20，`task_1797781201079_33`；R2 已把两份文档的域内 file:line 校准到提交态） |
| 第 1 步 | **IPC 消费面终审**（删除前的最后一道人工闸） | ⬜ 未开始 |
| 第 2 步 | **整域删除**（含域外 7 个测试文件） | ⬜ 未开始 |
| 第 3 步 | **审查治理子模块（`workflow/review/**`）去留裁决** | ⬜ 未开始（**需 owner 拍板**，可与第 2 步解耦） |
| 第 4 步 | **`package.json` deps 清除**（六包；handlebars 不在内） | ⬜ 未开始 |
| 第 5 步 | **装完 / tarball 体积复测** | ⬜ 未开始 |

### 第 0 步 ✅ 已完成（2026-12-20，本单）

| 落点 | 内容 |
|---|---|
| `reports/design/langchain-retirement-audit.md` | 只读盘点：35 文件域清单 + 三分类可达性证据（逐条 file:line）+ 六包 import 清单 + 结论段 |
| `src/agent-platform/`（35 个文件） | 每个文件头部插入统一废弃声明注释（**+`1` / `-0` 行，零逻辑改动**） |
| `docs/deprecations/agent-platform-langchain.md` | 本文档 |

**验收留痕**（详见文末「验证记录」）：`npm run typecheck` exit 0；`npm run typecheck:app` exit 0；
`npx eslint src/agent-platform --max-warnings 200` exit 0（**0 错 0 警**）。
仓级 `npm run lint` 在**基线即红**（`310 problems / 265 errors / 45 warnings`，全部位于 `src/world/**`
等域外文件，本域命中 0 个）—— **不是本单门禁**，详见文末归因说明。

### 第 1 步：IPC 消费面终审（⬜ 未开始）

**执行者视角的动作**（人工终审，机器查不了的最后一层）：

1. 在**真实 Electron 应用**里跑一遍，搜日志 `[Electron] Agent Platform IPC handlers registered`
   （`src/electron/main.ts:1475`）确认注册确实发生。
2. 用 DevTools 在渲染层执行 `Object.keys(window.electronAPI)`，看 `workflow` / `provider` / `execution`
   三个面是否真在暴露面上，并逐一手动调用一次（如 `await window.electronAPI.workflow.list()`）
   —— 确认**没有任何 UI 路径会触发它们**（本波静态盘点结论：渲染层零调用）。
3. 查 `userData/workflows/` 目录（`src/agent-platform/ipc/workflow.ts:6`）里是否有用户数据：
   - 有历史工作流 JSON ⇒ 先备份并决定是丢弃还是导出（**别让用户静默丢数据**）。
   - 无 ⇒ 直接继续第 2 步。
4. 确认 `src/electron/preload.ts` 的 `workflow`/`provider`/`execution` **接口声明**（`:92-116`）与
   **运行面**（`:345-370`）可以整段删（它们是本域在 renderer 侧的唯一残留足迹）。
5. 出一页终审结论，附到本文件「验证记录」段。

### 第 2 步：整域删除（⬜ 未开始）

**执行者视角的动作**（**注意：删域会连带域外文件，别只删 `src/`**）：

1. **删本域源码**：`git rm -r src/agent-platform/`（35 文件）。
2. **删域外测试**（7 文件，否则 jest 立刻红 —— 它们 import `@/agent-platform/*`）：
   `tests/agent-platform/orchestration/GraphBuilder.test.ts`、
   `tests/agent-platform/ProviderRegistry.test.ts`、
   `tests/agent-platform/providers/LLMAdapter.test.ts`、
   `tests/agent-platform/providers/ProviderRegistry.test.ts`、
   `tests/agent-platform/Workflow.test.ts`、
   `tests/agent-platform/workflow/WorkflowPresets.test.ts`、
   `tests/agent-platform/workflow/WorkflowStore.test.ts`
   （整目录 `tests/agent-platform/` 可一次删）。
3. **拆主进程注册面**（`src/electron/**`，本单写范围外，需并行的改造单）：
   - `src/electron/main.ts:1452-1475` 整段（`// ==== Agent Platform IPC ====` 那块）删除。
   - `src/electron/preload.ts:92-116`（`ElectronAPI` 接口三段声明）与 `:345-370`（运行面三段）删除。
   - 检查 `ElectronAPI` 接口删掉这三段后是否还有其它引用（类型面收窄 ⇒ 跑 typecheck 兜底）。
   - ⚠️ **这条动作现在落在 `stratix-world` 仓**：`src/{electron,hud,world}` 已物理出树，本仓不再跟踪
     `src/electron/**` ⇒ 必须在**对端仓**改并按对端仓流程提单；本仓的 dev 物化副本由
     `scripts/sync-dev-fallback.mjs` 自动跟随（物化清单 `scripts/repo-split/dev-fallback-manifest.json`）。
4. **同步拆仓面清单**：`scripts/repo-split/manifest.json` 删掉本域 **39 条**命中（`:17-225`：
   35 条 `"path"` + 4 条 `"subject"`）；
   `scripts/repo-split/gen-manifest.mjs:262` 删掉 `src/agent-platform/providers/registry.ts` 那行硬编码。
   然后跑 `npm run build:backend:face-check` 验面无漂移。
5. **跑门禁**（全部前台实跑）：`npm run typecheck`、`npm run typecheck:app`、
   `npm run lint`、以及**至少跑一次 jest**（本波是行为不变改动所以免了，删码那波**不能免**——
   删域会影响 `tests/` 与 `src/` 两棵树的收集面）。
6. **同步文档**：`docs/REVIEW-TRIAGE.md`（若第 3 步裁决保留 review 模块则**不删**）、
   `docs/archive/` 里若要留历史快照，按仓内既有归档口径处理。

### 第 3 步：审查治理子模块去留裁决（⬜ 未开始，**需 owner 拍板**）

**为什么必须单独裁决**：`src/agent-platform/workflow/review/**`（11 文件 / 1484 行）**不是 LangChain 的东西**：

- **零** `@langchain/*` import（各文件头注释自述「本模块全部是**纯函数**」）；
- 零生产引用（仓内零导入方），但有 **42 条自测用例**（实测：4 个 `workflow/review/__tests__/*.test.ts`
  的 `it/test` 声明数 6 + 11 + 11 + 14 = 42）；
- 有独立设计文档 `docs/REVIEW-TRIAGE.md`（task_230 / mission_1796617749361_28）。

**三个选项**（owner 选一个）：

| 选项 | 动作 | 代价 |
|---|---|---|
| **A. 保留并迁出**（推荐给「还想用」的人） | 把 `workflow/review/` 整体挪到独立路径（如 `src/review-triage/`），去掉废弃声明，保留文档与测试 | 一次目录迁移 + import 改写（域内 11 文件 + barrel），无外部依赖 |
| **B. 一并删除** | 连同 42 条测试与 `docs/REVIEW-TRIAGE.md` 一起删 | 丢掉一个已实现且有测试的纯函数模块 |
| **C. 原地冻结** | 留在原路径，只留废弃声明，不再维护 | 后续新功能不得进这个目录，需在仓内说明白 |

> 本单**不替 owner 做这个决定**。若选 A/B，**必须在第 2 步之前定**——第 2 步会整目录删掉它。

### 第 4 步：`package.json` deps 清除（⬜ 未开始）

**执行者视角的动作**：

1. 从 `dependencies` 删六行：`package.json:122` `@langchain/anthropic`、`:123` `@langchain/core`、
   `:124` `@langchain/google-genai`、`:125` `@langchain/langgraph`、`:126` `@langchain/ollama`、
   `:127` `@langchain/openai`。
2. **不要删 `package.json:136` 的 `handlebars`** —— 它的消费方在 `src/stratix-agent/`
   （`HandlebarsPromptEngine.ts:23`、`templates/helpers/index.ts:5`），本域删完它还在用，
   删了会直接炸构建。handlebars 随 `src/stratix-agent/` 那一波走。
3. 跑 `npm install` 更新 `package-lock.json`（**注意**：任务 worktree 的 `node_modules` 是指向共享检出的软链，
   **禁止**在 worktree 里跑 `npm ci` / `npm install`；要么在隔离副本里做，要么由主检出的维护者执行）。
4. 跑 `npm run typecheck` 确认没有残留 import（域删干净的话这里必然绿）。

### 第 5 步：装完 / tarball 体积复测（⬜ 未开始）

**执行者视角的动作**：

1. **tarball 体积**：删依赖前后各跑一次 `npm pack --dry-run`（或 `npm pack` 后看 `.tgz` 大小），
   对比 `package.json` 六包移除带来的增量。
2. **装完体积**：在一个**干净空目录**里 `npm i <tgz>`（或 `npm i --dry-run`），
   对比 `node_modules` 总体积；再单独量六包各自占用。
3. **后端产物体积**：`npm run build:backend` 后对比 `dist/` 体积（本域产物随包发布，
   `package.json` `files` 含 `dist/`）。
4. 结论回写本文件「验证记录」段 + 回写 `reports/design/langchain-retirement-audit.md` 的结论段。

---

## 拆的时候要注意的坑

1. **别只删 `src/`** —— 域外还有 **7 个测试文件**（`tests/agent-platform/**`）和
   **2 处 preload 面**（`src/electron/preload.ts:92-116`、`:345-370`）+ **1 段 main.ts 注册**
   （`:1452-1475`）。只删 `src/` 会得到「编译红 + jest 红 + preload 暴露着空面」的半吊子状态。
2. **`:41` 那行动态 import 容易漏看** —— `src/agent-platform/ipc/execution.ts:41` 是
   `await import('../orchestration/graph-builder')`，**静态 grep 引用会漏掉它**，
   但它在运行期真的会把 `graph-builder.ts` / `state.ts` / `@langchain/langgraph` 拉进来。
   删域时按目录整体删即可，但**做可达性盘点时必须算上它**（本波已算进去）。
3. **`workflow/review/**` 别被顺带删掉** —— 见第 3 步。它是纯函数模块，有 42 条测试，
   与 LangChain 无关，删除需要单独裁决。
4. **`src/adapters/` 一律不许碰** —— owner 已定调「适配层不删，方向是协议通用化」。
   本域叫 `agent-platform`、**不是** `adapters`，两者无关；改本域时别手抖扫到 `src/adapters/`。
5. **`src/stratix-agent/` 也不许碰** —— handlebars 在那里，属于另一波。
6. **`package.json` 的 `handlebars` 不许在这一波删**（见第 4 步第 2 条）。
7. **拆仓面清单会漂移** —— 删文件后 `scripts/repo-split/manifest.json` 必须同步，
   否则 `npm run build:backend` 的 `--prune --verify` 阶段会报 `unknown-src` 口径不一致。

---

## 验证记录

- **本波改动**：35 个源文件各 **+`1` 行注释**（`git diff --numstat` 逐条核对 = 35 行全是 `1	0`，
  **删除行数 0**）＋ 2 份新文档（`reports/design/langchain-retirement-audit.md`、
  `docs/deprecations/agent-platform-langchain.md`）＋ 1 份评测报告。**未删代码、未改行为、
  未动 `package.json`、未动任何测试。**
- **R2 返修补记**（`task_1797781201079_33`）：上一轮提交（`cfa4a910`）的两份文档中，域内
  file:line 用的是**废弃声明插入前**的行号；而声明注释插在文件首行（或原头注释之后）会把域内
  原有行号**整体后移 1 行** ⇒ 按文档 grep 会定位不到，存在取证偏差。
  R2 已把两份文档的**全部域内 file:line 校准到提交态**（脚本自动校准 138 处 + 人工复核修正
  6 处简写/区间/字面量行号），并做语义级复核（自动比对「符号名 ↔ 行号」131 条：
  130 条自动通过 + 1 条区间引用人工核对，**0 偏差**）。
- 门禁（2026-12-20 提交前实跑，命令前缀 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，
  `node -v` = `v23.11.1`）：
  - ⚠️ **基线漂移与运行前提**：`origin/master` 在本单执行期间从 `f269417a` 前进到 `a1ec66ef`
    （含 electron/hud/world 物理出树）⇒ 分支已 rebase 到新基线；新基线的 `npm run typecheck`
    走 `pretypecheck` → `scripts/sync-dev-fallback.mjs`，**需要能定位 `stratix-world` 仓**，
    故门禁另加环境变量 `STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world`（只改环境，不改仓内文件）。
    该脚本会刷新已跟踪的 `scripts/repo-split/dev-fallback-manifest.json`（本单写范围外）⇒
    门禁跑完已 `git checkout --` 还原，保证提交里不含它。
  - `npm run typecheck` → ✅ **exit 0**（`error TS` 计数 0；task-engine 产物指纹 `c3d7b993…` 与基线同值）
  - `npm run typecheck:app` → ✅ **exit 0**
  - `npx eslint src/agent-platform --max-warnings 200` → ✅ **exit 0，0 错 0 警**
    （实跑 **31** 个文件；另 4 个 `workflow/review/__tests__/**` 被仓内 eslint 规则
    `.eslintrc.cjs:69-70`（`**/*.test.ts`、`**/__tests__/**`）排除 —— 仓规，非本单引入）
  - `git diff --check origin/master..HEAD` → ✅ **exit 0**（干净，无空白错误）
  - `git diff --name-only origin/master..HEAD` → **38** 个文件，改动只落
    `src/agent-platform/**`（35）、`reports/design/**`（1）、`docs/deprecations/**`（1）、
    `reports/weak-model/**`（1）四目录内。
  - **参考（非本单门禁）**：仓级 `npm run lint` → exit 1，`310 problems (265 errors, 45 warnings)`，
    分布在 **47 个域外文件**（`src/world/**`、`src/app/**`、`src/core/**`、`src/stratix-gateway/**`、
    `src/hud/**`、`src/electron/main.ts`），**`src/agent-platform/**` 命中 0 个**；
    这 47 个文件**全部不在**本单改动清单内 ⇒ 该红是**基线存量债**，非本单引入。
    （上一轮 `task_1797779070084_27` 误用仓级 `npm run lint` 作门禁，因基线红被判
    verification_failed —— 属**派单方坏门禁**，非 worker 缺陷；R2 已按派单改用本单改动域 eslint。）
- 详细逐条证据见 `reports/design/langchain-retirement-audit.md`；
  本波（R2）评测报告见 `reports/weak-model/task_1797781201079_33.md`，
  上一轮（R1）报告见 `reports/weak-model/task_1797779070084_27.md`。
