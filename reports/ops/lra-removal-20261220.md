# LRA 遗留链下线 —— 运行时可达性追踪表（mission_90）

> **状态**：已完成（代码拆除 + 验证全绿，2026-12-20）
> **任务**：mission_90 / 工作区 `task_1797723473637_3`（分支 `stratix/task_1797723473637_3`，基线 `c29e7313`）
> **对象**：`src/stratix-lra-bridge/` 三文件 + `src/stratix-gateway/lra/` + agent 面的 LRA 引用 + `src/stratix-gateway/index.ts` 的挂载点
> **下线纪律**：[docs/deprecated/lra-bridge-removal.md](../../docs/deprecated/lra-bridge-removal.md)
> **术语**：按 [docs/UBIQUITOUS-LANGUAGE.md](../../docs/UBIQUITOUS-LANGUAGE.md)（编组任务 = mission；派单泵 = cli-transport；编排面 = `AgentOrchestrationService`）。

---

## 0. 一句话结论

LRA 遗留链是**死而未葬**的：http 客户端在 Node 侧恒抛「Invalid URL」，CLI 服务层在 npm 用户机器上没有 `lra` 可执行文件，
REST 面没有任何前端调用方 —— 三段各自独立地不可用，且**没有任何一段被现役链路依赖**（现役派单泵 cli-transport 零 LRA 依赖）。
故整链拆除；`AgentOrchestrationService` / `LLMAgent` / `OpenClawAgent` 的**非 LRA 职责逐字保留**。

---

## 1. 引用清单（拆除前的全量 grep）

命令：`git grep -nE "stratix-lra-bridge|LRAClient|LRAService|LRAWatcher" -- src`（基线 `c29e7313`）

| # | 引用位置（基线行号） | 引用形态 |
|---|---|---|
| R1 | `src/stratix-lra-bridge/LRAClient.ts:1` | `import axios from 'axios'` —— 拆除集中**唯一**的 axios 消费者 |
| R2 | `src/stratix-lra-bridge/LRAClient.ts:15,18` | `export class LRAClient`；构造默认 `baseURL = '/api/lra'`（相对 URL） |
| R3 | `src/stratix-lra-bridge/LRAWatcher.ts:1,7,20` | 引用 R2；`LRAWatcher` 类 —— **零 import 方**（仓内无人 import 它） |
| R4 | `src/stratix-lra-bridge/types.ts:1-52` | `LraTask` / `LraTaskDetail` / `LraTaskList` / `LraClaimResult` 四个类型 |
| R5 | `src/stratix-gateway/lra/LRAService.ts:8` | 引用 R4 的类型 |
| R6 | `src/stratix-gateway/lra/LRAService.ts:28,39,56,102,119,137,159,171,194` | `export class LRAService`；9 处 `execAsync('lra …')`（调 **lra CLI**）+ 1 处 `chokidar.watch` |
| R7 | `src/stratix-gateway/api/routes/lra.ts:3,6` | 引用 R5；`new LRAService()` 单例 + 8 个端点（init / tasks CRUD / claim / heartbeat / publish / status） |
| R8 | `src/stratix-gateway/index.ts:121` | `import lraRoutes from './api/routes/lra'` |
| R9 | `src/stratix-gateway/index.ts:1262` | `app.use('/api/lra', lraRoutes)` —— **REST 挂载点** |
| R10 | `src/stratix-gateway/agent/AgentOrchestrationService.ts:20,54,61,162,169` | 引用 R2（构造 `new LRAClient()` 并注入两个 agent 类） |
| R11 | `src/stratix-gateway/agent/agents/LLMAgent.ts:5,6,15,31,119,130,131,137,140,159,227,246` | 引用 R2 + R4；**任务源②（LRA）** 的全部调用点 |
| R12 | `src/stratix-gateway/agent/agents/OpenClawAgent.ts:5,6,15,30,85,97,99,105,109,127,168,190` | 引用 R2 + R4；**唯一**任务源（LRA）的全部调用点 |
| R13 | `src/stratix-gateway/index.ts:488` | `AgentOrchestrationService.getInstance().setInstancePathResolver(…)` —— 编排面**活接线**（实例维度），与 LRA 无关 ⇒ **保留** |
| R14 | `tests/contract/rest-face.test.ts:39` | `'/api/lra'` 钉在 REST 面契约的「关键端点清单」 |
| R15 | `tests/stratix-gateway/AgentOrchestrationService.test.ts:29-40` | `jest.mock('@/stratix-lra-bridge/LRAClient', …)` —— 打桩已删模块 |
| R16 | `scripts/dead-code-scan.ts:84-89` | 「已确认保留的零引用文件」账本条目（LRAWatcher） |
| R17 | `scripts/repo-split/manifest.json:8845,10374,10380,10386` | 拆仓清单快照（**生成物**，未改，见 §5 遗留项） |

---

## 2. 运行时可达性追踪表（逐条：触达路径 → npm 用户是否可达 → 拆除方式）

### 2.1 R1–R4：`src/stratix-lra-bridge/`（HTTP 客户端 + 轮询器 + 类型）

| 引用 | 谁 import 谁 | 启动是否挂载 | npm 用户是否可达 | 判定 |
|---|---|---|---|---|
| R1 R2 | `AgentOrchestrationService.ts:20` → `LLMAgent.ts:5` / `OpenClawAgent.ts:5` → `LRAWatcher.ts:1` | 是（路由 import 即建单例，组合根 `index.ts:488` 接线） | **可达但必败**：`LRAClient` 的 `baseURL` 是相对 URL `'/api/lra'`；axios 在 Node 侧要绝对 URL ⇒ 实测 `axios.get('/api/lra/tasks')` → **`Invalid URL`**（探针见 §4.1） | **删文件**（整目录） |
| R3 | **零 import 方**（仓内无人 import `LRAWatcher`） | 否 | 否 | **删文件**（死代码；`dead-code-scan` 账本条目同步删，见 R16） |
| R4 | `LRAService.ts:8`、`LLMAgent.ts:6`、`OpenClawAgent.ts:6` | 随各自消费者 | — | **删文件**（类型随消费者一起退役） |

### 2.2 R5–R7：`src/stratix-gateway/lra/` + REST 面

| 引用 | 谁 import 谁 | 启动是否挂载 | npm 用户是否可达 | 判定 |
|---|---|---|---|---|
| R5 R6 | `api/routes/lra.ts:3` → `LRAService` | 是（`index.ts:1262` 挂 `/api/lra`） | **HTTP 可达但必败**：`LRAService` 全部动作是 `execAsync('lra init/create/claim/heartbeat/publish/set/show …')` ⇒ npm 用户机器上**没有 `lra` 可执行文件**（它是 owner 侧 long-run-agent 工具，不随 npm 分发）⇒ ENOENT ⇒ 500 | **删文件**（整目录） |
| R7 | `index.ts:121` → `routes/lra.ts` | 是 | **无调用方**：`git grep -n "api/lra" -- src/app` 零命中 ⇒ 没有任何前端 / 现役链路调它 ⇒ 孤儿 REST 面 | **删文件 + 摘挂载点**（`index.ts:121` import、`index.ts:1262` `app.use`） |
| R7b | `LRAService.ts:5,29,194` 的 `chokidar.watch` | 否（`setupWatcher` 全仓无人调用） | — | 随 R6 删除 ⇒ **`chokidar` 成为失主依赖**（见 §3） |

### 2.3 R10–R12：agent 编排面

| 引用 | 谁 import 谁 | 启动是否挂载 | npm 用户是否可达 | 判定 |
|---|---|---|---|---|
| R10 | `AgentOrchestrationService` 构造里 `new LRAClient()`（:61），再注入两个 agent 类（:162/:169） | 是 | 可达但必败（同 2.1） | **解耦**：删字段 / 删构造 / 删注入参数；**编排职责（单例、`setInstancePathResolver` 注入口、状态机、`stopAll`/`stopProjectAgents`、路由执行口）逐字保留** |
| R11 | `LLMAgent` 的**任务源②（LRA）**：list → claim → setStatus(in_progress) → 30s 心跳 → process → publish → setStatus(completed/failed)；`stop()` 里的 `setStatus(pending)` 复位 | 是（`startAgent` → `router.dispatch` → `agent.start()`） | 可达但必败 ⇒ **每 5s 一次 `Invalid URL` 异常 + 一条 error 日志，永远跑不出一个任务** | **解耦**：删任务源②及其心跳/状态回写；**任务源①（Zone 编组任务 / `TaskQueueService`）逐字保留** |
| R12 | `OpenClawAgent` 的**唯一**任务源（LRA），同上 | 是 | 同上 | **解耦**：删任务源；**活职责（adapter 连接/断开、状态上报、channel @提及应答、预算守门）逐字保留** |

> **心跳（30s）为何一起走**：心跳的唯一用途是续 LRA 的任务锁（`lraClient.heartbeat`）。锁没了 ⇒ 心跳没有对象；
> 留着就是每 30s 抛一次异常的定时器（`setInterval` 不清理 ⇒ 进程退出前一直跑）。

### 2.4 R13–R17：测试 / 脚本 / 生成物

| 引用 | 性质 | 判定 |
|---|---|---|
| R13 | `index.ts:488` 编排面单例接线（实例路径解析口） | **保留**（与 LRA 无关，是活职责） |
| R14 | REST 面契约把 `/api/lra` 列为「关键端点」 | **随契约收缩**：从 `REQUIRED_MOUNTS` 移除（契约面 = 现役端点清单；退役面不该继续钉） |
| R15 | 单测打桩已删模块（`jest.mock` 目标不存在 ⇒ 套件起不来） | **删桩**（桩的存在意义就是替掉真依赖） |
| R16 | 死代码扫描账本条目（其文案写着「LRAClient 在用」，文件已删 ⇒ 文案失真） | **删条目**（账本自身的棘轮纪律：「删掉一条就要在这里删一条」） |
| R17 | 拆仓清单快照（生成物） | **不改**（见 §5 遗留项：拆仓时按 `gen-manifest` 重生成） |

---

## 3. 依赖影响（先 grep 证明，再动手）

| 依赖 | 拆除前源码级 import 方 | 结论 | 动作 |
|---|---|---|---|
| `axios` | `stratix-openclaw-adapter/{Gateway,Local,Remote}OpenClawAdapter.ts` ×3、`stratix-tailscale/{EmbeddedTailscale,TailscaleService,test-tailscale}.ts` ×3、`tests/stratix-openclaw-adapter/adapters.test.ts` ×1 = **7 处** | **未失主** ⇒ 保留 | 不动 |
| `chokidar` | 拆除前唯一 import 方 = `src/stratix-gateway/lra/LRAService.ts:5`（本单删除）⇒ 拆除后 **0 处** | **失主** ⇒ 移出 production 依赖 | `package.json` 删 `chokidar`；`package-lock.json` 同步（根 deps 去掉该键；`node_modules/chokidar` 及其独占子树 `anymatch`/`binary-extensions`/`fsevents`/`is-binary-path`/`normalize-path`/`readdirp`/`chokidar/node_modules/glob-parent` 标记 `dev: true` —— 它们仍被 dev 依赖 `nodemon` / `tsc-alias` 引用） |
| `@types/chokidar`（dev） | 只服务于上面那条 import ⇒ **0 处** | **失主** | 一并移出 devDependencies（连带 `@types/events` 从 lock 移除） |
| `fs-extra` | 全仓多处使用 | 未失主 | 不动 |

> 锁文件同步方式：改 `package.json` 后跑 `npm install --package-lock-only --offline`（离线、只重算 lock、不动 `node_modules`），
> 再把与本单无关的根元数据漂移（根 `version` 0.1.0→0.1.2、根 `bin` 字段）回退 ⇒ 差异只含 chokidar 退役相关内容。

---

## 4. 证据

### 4.1 LRA http 客户端在 Node 侧必败（拆除前实测）

```
$ node -e "require('axios').get('/api/lra/tasks').then(...).catch(e=>console.log('ERR:',e.message))"
ERR: Invalid URL
```

⇒ `LRAClient` 的每次调用在 gateway 后端进程里都抛异常；agent 编排面的 LRA 任务源是**恒错**的。

### 4.2 拆除后零残留（验收命令）

```
$ git grep -nE "stratix-lra-bridge|LRAClient|LRAService" -- src
（零命中，退出码 1）
$ git grep -nE "LRAWatcher|LRAClient|LRAService" -- src
（零命中，退出码 1）
```

### 4.3 类型检查 / 构建 / 测试

见 [reports/weak-model/task_1797723473637_3.md](../weak-model/task_1797723473637_3.md)（门禁三连 + 3 shard 全量 jest 摘要）。

---

## 5. 遗留项（不在本单写范围，留给下一单）

1. `docs/MODULES.md:40`、`docs/modules/stratix-lra-bridge.md`、`docs/STRATIX_REFACTOR_MAP.md:27,199,205,413`、
   `docs/STRATIX_WORKBENCH_DESIGN.md:138,347`、`docs/DESIGN-project-map.md:441`、`docs/DESIGN-workspace.md:771`
   —— 仍把旧桥写成「✅ 保留」或仍描述 `LRAService` 语义 ⇒ **文档面待同步**（本单写范围只允许新建两份文档）。
2. `scripts/repo-split/manifest.json`（拆仓清单快照）仍列着已删的四个文件 ⇒ 拆仓时按 `npm run pack:server` / `gen-manifest` 重生成即可。
3. `docs/files/src_stratix-*.md`（源码快照文档）仍描述旧文件 ⇒ 随文档面同步批次处理。
