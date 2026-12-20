# DEPRECATION —— LRA 遗留链（lra-bridge + gateway/lra + agent 面 LRA 引用）已下线

> **状态：已下线（代码已删、REST 面已摘、依赖已清）** —— 2026-12-20，mission_90（工作区 `task_1797723473637_3`）。
> **废弃对象**：
>   ① `src/stratix-lra-bridge/`（http 客户端 + 轮询器 + 类型，三文件）；
>   ② `src/stratix-gateway/lra/`（CLI 服务层，一文件）与 `src/stratix-gateway/api/routes/lra.ts`（8 端点 REST 面）；
>   ③ agent 编排面（`AgentOrchestrationService` / `LLMAgent` / `OpenClawAgent`）里的 **LRA 任务源**及其注入；
>   ④ `src/stratix-gateway/index.ts` 上的 `/api/lra` 挂载点。
> **不在废弃范围**：`AgentOrchestrationService` / `LLMAgent` / `OpenClawAgent` 的**非 LRA 职责**（编排、实例维度、Zone 编组任务源、adapter 生命周期、channel @提及应答、预算守门）—— 逐字保留。
> **取证报告（逐条引用与可达性）**：[reports/ops/lra-removal-20261220.md](../../reports/ops/lra-removal-20261220.md)
> **术语**：按 [docs/UBIQUITOUS-LANGUAGE.md](../UBIQUITOUS-LANGUAGE.md)。

---

## 给谁看

1. **要改 agent 编排面的人（下一棒）** —— 编排服务不再是「起 LRA 客户端」的容器了；
   它的活职责是**实例维度**（`instanceId` ⇒ 实例注册表查到的副本根）+ **状态机** + **路由执行口**。
   要加新的任务源，别再从「LRA Server」那套 HTTP + CLI 的形状抄 —— 见 §3「形状教训」。
2. **要做 npm 分发的人** —— 旧链的三段（http 客户端 / CLI 服务层 / REST 面）会随 `dist/` 一起进 npm 包，
   但 npm 用户机器上**没有** `lra` 可执行文件、也没有 LRA Server ⇒ 白白占体积 + 每次起编排面就报错。
3. **要查历史资料的人** —— 旧模块的真名与行号在 §2 逐条列出（本文不写新代码里的旧类名，避免旧名在代码面复活）。

---

## 为什么下线（取证）

一句话：**task-engine 原生化之后，LRA 变成了「死而未葬的遗留」—— 每一段都独立地不可用，且没有任何一段被现役链路依赖。**

### 1. http 客户端那一段：在 Node 进程里恒抛「Invalid URL」

旧客户端把服务地址写死成**相对 URL** `'/api/lra'`（浏览器写法）。axios 在 Node 侧要绝对 URL：

```
$ node -e "require('axios').get('/api/lra/tasks').catch(e=>console.log('ERR:',e.message))"
ERR: Invalid URL
```

⇒ gateway 后端进程里，编排面每 5s 轮询一次、每次抛一次异常、永远跑不出一个任务（**热错误循环**）。

### 2. CLI 服务层那一段：npm 用户机器上没有 `lra`

旧服务层的全部动作都是 `execAsync('lra init|create|claim|heartbeat|publish|set|show …')` ——
`lra` 是 owner 侧 long-run-agent 的可执行文件，**不随 npm 分发** ⇒ npm 用户上每个端点都 ENOENT ⇒ 500。

### 3. REST 面那一段：没有任何调用方

`/api/lra` 挂在 gateway 组合根上，但全仓（`src/app` 前端 + 现役链路）对 `api/lra` 的引用数 = **0** ⇒ 孤儿面。

### 4. 现役链路零依赖（拆它不会动现役行为）

派单泵（cli-transport）与 task-engine 原生化后，**没有一处**运行时依赖 LRA；
`src/app/services/task-claim-lock-service.ts:4` 里那行「语义移植自 LRA」是**只读参考**的注释，不是运行时依赖。

---

## 下线逐条清单（文件 / 引用 / 依赖 / 测试 + 状态）

### A. 文件

| 对象 | 处置 | 状态 |
|---|---|---|
| `src/stratix-lra-bridge/LRAClient.ts`（http 客户端） | 删除 | ✅ 已删 |
| `src/stratix-lra-bridge/LRAWatcher.ts`（轮询器，**零 import 方**） | 删除 | ✅ 已删 |
| `src/stratix-lra-bridge/types.ts`（四个 LRA 任务类型） | 删除（随消费者退役） | ✅ 已删 |
| `src/stratix-gateway/lra/LRAService.ts`（CLI 服务层） | 删除 | ✅ 已删 |
| `src/stratix-gateway/api/routes/lra.ts`（8 端点 REST 面） | 删除 | ✅ 已删 |

### B. 引用

| 引用 | 处置 | 状态 |
|---|---|---|
| `src/stratix-gateway/index.ts:121`（路由 import） | 删除 | ✅ 已删 |
| `src/stratix-gateway/index.ts:1262`（`app.use('/api/lra', …)` 挂载点） | 删除 | ✅ 已删 |
| `AgentOrchestrationService`：旧 http 客户端字段 + 构造 + 注入 | 删除（编排职责逐字保留） | ✅ 已删 |
| `LLMAgent`：**任务源②（LRA）** + 心跳 + 状态回写 + publish | 删除（**任务源①（Zone 编组任务 / `TaskQueueService`）逐字保留**） | ✅ 已删 |
| `OpenClawAgent`：**唯一任务源（LRA）** + 心跳 + 状态回写 + publish | 删除（活职责逐字保留） | ✅ 已删 |
| `src/stratix-gateway/index.ts:488`（编排面单例接线） | **保留**（与 LRA 无关，是活接线） | ✅ 保留 |

### C. 依赖

| 依赖 | 判定依据 | 处置 | 状态 |
|---|---|---|---|
| `axios` | 全仓仍有 **7** 处源码级 import（openclaw-adapter ×3、tailscale ×3、测试 ×1） | **不动**（未失主） | ✅ 保留 |
| `chokidar` | 拆除前唯一 import 方 = 被删的 CLI 服务层 ⇒ 拆除后 **0** 处 | 移出 production 依赖 | ✅ 已移除 |
| `@types/chokidar`（dev） | 只服务于上面那条 import ⇒ **0** 处 | 移出 devDependencies | ✅ 已移除 |
| `fs-extra` | 全仓多处使用 | 不动 | ✅ 保留 |

### D. 测试

| 用例 | 处置 | 状态 |
|---|---|---|
| `tests/contract/rest-face.test.ts`（REST 面契约把旧路径列为「关键端点」） | 从关键端点清单移除（契约面 = 现役端点） | ✅ 已改 |
| `tests/stratix-gateway/AgentOrchestrationService.test.ts`（打桩已删模块） | 删桩 | ✅ 已改 |
| `src/stratix-gateway/agent/__tests__/instance-dimension.test.ts`、`src/stratix-gateway/api/routes/__tests__/agent-orchestration.test.ts` | agent 类构造签名少一个参数 ⇒ 打桩实现本就只接前两个 ⇒ **无需改** | ✅ 绿 |
| `scripts/dead-code-scan.ts`（「已确认保留的零引用文件」账本条目，文件已删 ⇒ 文案失真） | 删条目（账本自身的棘轮纪律：「删掉一条就要在这里删一条」） | ✅ 已删 |

---

## 形状教训（给下一个加任务源的人）

1. **相对 URL 是浏览器写法** —— 后端进程里要么给绝对地址，要么走进程内端口（`fetch` + 端口常量），
   要么走**进程内端口/适配器**（本仓现在的做法）。
2. **「调外部 CLI」不是跨机器契约** —— npm 用户机器上没有 owner 侧的可执行文件 ⇒ 这类链路只能是
   owner 侧内部工具，不能进分发面。
3. **删除一条链要连着删四样**：文件、引用、**依赖**（失主的）、**契约面**（REST 面清单 / 文档矩阵）。
   只删文件会留下「失主依赖」和「陈旧契约钉子」——本单两个都处理了（chokidar + REST 面清单）。

---

## 后续（不在本单写范围）

1. **文档面待同步**（本单写范围只允许新建本文与取证报告）：`docs/MODULES.md`、`docs/modules/stratix-lra-bridge.md`、
   `docs/STRATIX_REFACTOR_MAP.md`、`docs/STRATIX_WORKBENCH_DESIGN.md`、`docs/DESIGN-project-map.md`、`docs/DESIGN-workspace.md`
   仍把旧桥写成「✅ 保留」或仍描述旧服务层语义。
2. **拆仓清单快照**（`scripts/repo-split/manifest.json`）仍列着已删文件 ⇒ 拆仓时按 `gen-manifest` 重生成。
3. **源码快照文档**（`docs/files/src_stratix-*.md`）随第 1 项同批处理。
