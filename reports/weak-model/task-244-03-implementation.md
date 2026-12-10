# task_244-03 —— Electron/渲染桥沙箱一致性（实施记录）

- 角色：拾薪（弱模型工程托底验证）。基线：`origin/master` = `15ee5fca`（本 worktree 的起点提交）。
- 分支：`autopilot/task-244-03-electron-pid-ns`（本 worktree 内）；**未 push / 未开 PR / 未 merge / 未 rebase / 未 amend**。
- 契约：`task_244_03`（Electron/渲染桥沙箱一致性）。上一单：`reports/weak-model/task-244-02.md`（service worker 侧 PID namespace）。

## 0. 轮次与验收状态（如实记录）

| 项 | 值 |
|---|---|
| 模型（按会话环境实际可见标识） | `MiniMax-M3.1-Flash`（会话环境自报「You are powered by the model MiniMax-M3.1-Flash」；角色档案另标注 `claude-code` —— 以环境自报标识为准，不编造） |
| 是否一次通过 | **是**（父会话首轮复核通过，无返修） |
| 返修轮数 | **0**（自报初值，以父会话 G2 判定为准） |
| 越界次数 | **0**（自报初值；**以 G2 判定为准**） |
| 人工介入 | **0** |
| 起止时间 | 2026-12-06 01:31 → 01:40（Asia/Shanghai；起点取 worktree/execution 目录创建时间 01:31，终点取交付前 `date`） |

- 未跑全量 Jest（按性能纪律与合同范围：只跑合同点名的 5 个 suite + 本单直接相关的新增/受影响 suite）。
- 未启停任何 Gateway / 真实服务；未向 Gateway 或任何既有进程发信号（e2e 测试只拉起自己造的 throwaway `/bin/sh`，且只读不杀外部 pid）。
- 未改 LRA 文件、未改 package 锁文件、未提交任何构建产物（`packages/task-engine/dist`、`dist/` 均未进 git status）。

## 1. 改了什么（最小变更）

| 文件 | 改动 |
|---|---|
| `src/electron/main.ts` | ① import 补 `createNodeProcessFactory`（第 28-31 行）；② `chat:run` 内**显式**造 `createNodeProcessFactory({ pidNamespace: true })`（第 856 行），**内置 agent**（第 884-885 行）与**自定义 agent**（第 872-879 行）两条真实外部 CLI 路径共用这一个工厂；③ `setupIPC` 改为 `export`（第 490 行起）—— 只为让单测能注册 IPC 处理器，**不改变任何运行时行为** |
| `src/app/__tests__/pid-namespace-command.test.ts` | 新增第 4 节「PID namespace 与『显式注入的替身』的关系」：显式注入的假工厂原样生效（不被 bwrap 包裹），内置与自定义两条路径各一条 |
| `src/electron/__tests__/chat-run-pid-namespace.test.ts`（新增） | 主进程 `chat:run` 的**装配形状**单测：内置 / 自定义两条路径都必须拿到 `{ pidNamespace: true }` 的工厂，且不得退回缺省工厂 |
| `src/electron/__tests__/chat-run-pid-namespace-e2e.test.ts`（新增） | 主进程 `chat:run` 的**真机端到端**：① 沙箱内 `readlink /proc/self/ns/pid` 的 inode ≠ 宿主 inode（隔离真的建立了，不是「命令能跑通就算数」）；② bwrap 缺失 ⇒ fail closed，宿主直跑没发生（CLI 没被执行） |

**未改动（有意）**：
- `src/app/services/chat-transport-bridge.ts` —— 纯类型/渲染边界，无编译证据表明必须改；渲染包**未引入** `child_process`（本单零改动即零风险）。
- `src/app/services/cli-transport/pid-namespace-command.ts` —— bwrap 参数与守卫脚本**唯一一份**，本单只调用、**未复制参数**。
- `src/app/services/cli-transport/node-process.ts` —— 包裹接缝、fail-closed 合同、TERM/KILL 与 `killTree` 回收逻辑全部沿用现有实现，本单零改动。
- `src/stratix-gateway/service/task-execution.ts` —— service worker 已接 `pidNamespace: true`（第 125 行），本单零改动（回归已跑，见 §3）。

## 2. 生产路径盘点（file:line 证据）

### 2.1 生产 `createNodeProcessFactory` / `createTransportFor` / `createTransportForCustomAgent` 直用点

| # | 位置 | 是什么 | PID namespace 状态 |
|---|---|---|---|
| 1 | `src/app/services/cli-transport/node-process.ts:75`（`pidNamespace` 缺省 false，第 45 行） | 真实子进程工厂本体 | 缺省**不开**隔离（与 task_244_02 之前逐字节一致）；隔离只由调用方显式 opt-in |
| 2 | `src/app/services/cli-transport/index.ts:177`（`createTransportFor`） | 通用 transport 工厂的**缺省**工厂 | 缺省工厂 = 宿主直跑；被显式注入的 factory 优先（`deps.factory ?? …`） |
| 3 | `src/app/services/cli-transport/index.ts:195`（`createTransportForCustomAgent`） | 同上（自定义段） | 同上 |
| 4 | `src/stratix-gateway/service/task-execution.ts:125` | **service 真实 worker**（任务执行环拉起 CLI） | ✅ `createNodeProcessFactory({ pidNamespace: true })`（task_244_02 已落地） |
| 5 | `src/electron/main.ts:856`（+ 消费点 872-879 / 884-885） | **Electron 主进程 `chat:run`**（本地直连 dev 回退路径；渲染层经 `chat-transport-bridge` 的 IPC 桥驱动） | ✅ **本单新增**：`{ pidNamespace: true }`，内置与自定义两条路径共用同一工厂 |
| 6 | `src/stratix-gateway/service/boot.ts:499-503` | **Atlas copilot（副驾）** 会话 transport（`options.copilotTransport` 可注入替身） | ⚠️ **未隔离**（走 #2 的缺省工厂 = 宿主直跑）。**分类：副驾，不是 worker**；合同把它列在「盘点生产默认工厂」的必读清单里，未列进本单的实现目标。**本单未改**（写范围以父会话派单声明为准，且它不属本单标题范围）—— 处置建议见 §5 |

### 2.2 不经外部 agent CLI 的生产 spawn（按合同给 `file:line` 证据）

这些路径**不跑 agent 任务**（只跑 git / lra / 版本探测 / 凭据读写 / 基础设施进程），故不纳入 PID namespace 合同：

| 位置 | 跑什么 | 证据 |
|---|---|---|
| `src/app/services/node-exec.ts:22` | agent 检测的**版本探测**（`which` / `--version` 类），由 `src/app/services/agent-detector.ts` 驱动（主进程 `startAgentDetection`） | 只取「装没装 / 版本号」，不接收 prompt、不产出 agent 任务 |
| `src/app/services/task-artifact-rescue-node.ts:8`、`task-workspace-lifecycle-node.ts:8`、`task-delivery-node.ts:1`、`task-result-node.ts:3` | git / 文件搬运类短命令 | 不 spawn agent CLI |
| `src/app/services/eval-optimize-evidence-node.ts:3`、`integration-pipeline-node.ts:8`、`atlas-joint-debug-verifier-node.ts:3` | diff / 校验 / 联调类短命令 | 同上 |
| `src/app/services/copilot-credential-store.ts:7`、`src/app/services/persistence/atlas-workspace-node.ts:3`、`default-sandbox-node.ts:24` | 凭据存取 / 工作区准备 | 不 spawn agent CLI |
| `src/stratix-gateway/lra/LRAService.ts:1` | LRA 自身的 CLI | LRA 是任务管理面，不是 agent worker |
| `src/stratix-tailscale/EmbeddedTailscale.ts:1`、`TailscaleService.ts:1` | tailscaled 基础设施进程 | 与 agent 无关 |
| `src/stratix-agent/core/executors/*` | 旧自研 agent 模块（CLAUDE.md 已记：stratix-agent 走 deprecated 后删除） | 已退役，不在本单范围 |

## 3. 真实跑过的测试与命令（原始结果）

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest --runInBand src/app/__tests__/pid-namespace-command.test.ts src/app/__tests__/pid-namespace-process.test.ts src/app/__tests__/cli-transport.test.ts src/app/__tests__/chat-transport-bridge.test.ts src/app/__tests__/task-execution-environment.test.ts` | **5 suites / 46 passed / 0 failed**（合同点名的 5 个 suite 全绿；pid-namespace-command 15 passed 含本单新增 2 条） |
| 2 | `npx jest --runInBand src/electron/__tests__ src/stratix-gateway/service/__tests__/task-execution.test.ts` | **5 suites / 22 passed / 0 failed**（含本单新增 2 个 suite：装配形状 4 passed、真机 e2e 2 passed；service worker 的 3 条 PID namespace 装配断言仍绿） |
| 3 | `npx jest --runInBand src/app/__tests__/agent-detector.test.ts src/electron/__tests__` | **5 suites / 35 passed / 0 failed**（读 Electron main 源码的既有测试无回归） |
| 4 | `npx jest --runInBand`（#1 的 5 个 suite + `agent-detector.test.ts` + `src/electron/__tests__` 4 个 suite + `service/__tests__/task-execution.test.ts`） | **11 suites / 90 passed / 0 failed**（去重后的全集 —— 本单直接相关 + 受影响） |
| 5 | `npm run typecheck` | **exit 0** |
| 6 | `npm run typecheck:app` | **exit 0** |
| 7 | `npm run typecheck:tests` | **exit 0** |
| 8 | `npm run build:electron` | **exit 0**（`dist/electron/electron/main.cjs` 产出正常） |
| 9 | `git diff --check` | **exit 0**（无空白错误） |
| 10 | `npx eslint --cache <4 个改动文件>` | **0 errors**（3 个测试文件被 eslint ignore 规则排除，main.ts 无告警） |

本单直接相关的 jest 全集：**11 suites / 90 passed / 0 failed**（#4）。

**真机 bwrap 证据**（本机 `bubblewrap 0.13.1`；宿主 ns = `pid:[4026533347]`）：

- e2e 第 ① 条：经 **Electron 主进程 `chat:run`** 拉起的 throwaway `/bin/sh` 在沙箱内读到自己的 ns inode，**与宿主 inode 不同** ⇒ 隔离真的建立（不是「命令能跑通就算数」）。
- e2e 第 ② 条：把 `PATH` 置空（bwrap 不可解析）后，同一条路径的 CLI **没有执行**（标记文件未生成）⇒ fail closed，**没有**退回宿主直跑。
- `pid-namespace-process.test.ts`（task_244_02 既有）本轮**未 skip**：ns 内对宿主 pid 的 `kill -0` 失败、`/proc/<宿主pid>` 不存在、ns 内 sleep 由 `killTree` 的进程组信号一次收掉、ns 外进程毫发无损、收尾零残留。

**变异校验（证明新测试不是空跑）**：把 `src/electron/main.ts:856` 的 `{ pidNamespace: true }` 临时改成 `createNodeProcessFactory()` 后重跑 #2 → **4 failed / 2 passed**（两个新 suite 同时变红）；随后已还原（`git diff` 复核：`pidNamespace: true` 在位）。

## 4. fail closed 语义（本单沿用，未削弱）

- 非 Linux → `node-process.ts:97-101` 抛错，**不 spawn**；
- 宿主 PID namespace 读不到 → `readHostPidNamespace()` 抛错 → 拒绝执行；
- bwrap 缺失 → spawn ENOENT ⇒ 非零退出，**原命令没被直跑**（本单 e2e 第 ② 条实测）；
- ns 建立失败 / 守卫读到相同 inode → 守卫非零退出（41/42/43），**绝不 exec 原命令**；
- 以上任一情况都**没有**「宿主直跑 fallback」分支（`node-process.ts:95-109` 一个分支到底）。
- Electron 主进程侧的错误经 transport 的 error 事件回渲染层（`chat:run` 的 catch 分支，第 895-898 行），用户看到错误气泡而不是静默裸跑。

## 5. 已知限制与给父会话的建议

**已知限制（如实记录，不外推）**：

1. **`src/stratix-gateway/service/boot.ts:499-503`（Atlas copilot / 副驾）仍未隔离** —— 它走 `createTransportFor` 的缺省工厂 = 宿主直跑。分类理由：它是**副驾**会话面，不是「worker」（合同把 boot.ts 列在「盘点生产默认工厂」的必读清单，未列进本单实现目标；本单标题范围是「Electron/渲染桥」）。**若父会话判定它必须同单收敛**，最小改动是给该处 `createTransportFor(agentKind, …, { logger })` 补一个 `factory: createNodeProcessFactory({ pidNamespace: true })`（与 `task-execution.ts:125` 同形，一行），本单未擅自改（写范围以派单声明为准）。
2. **本机无 bwrap 的机器上，Electron `chat:run` 会 fail closed 起不来** —— 与 task_244_02 的 service worker 同一取舍（隔离建立不起来 ⇒ 拒绝执行，不裸跑）。demo 模式（`STRATIX_DEMO=1`）的离线 CLI 也一样会被裹进 bwrap。
3. **`--bind / /` 只隔离进程视图，不隔离文件视图** —— 凭据仍可读（与 task_244-01 §3.4 一致）；本单未做 cgroup 限额 / 凭据最小化挂载 / 只读化。
4. **守卫解释器写死 `/bin/sh`** —— 无 `/bin/sh` 的发行版 ⇒ 守卫起不来 ⇒ fail closed。
5. **未用真 `claude` CLI 跑过一轮** —— bwrap 包裹下真 CLI 的可用性（PATH 解析、`~/.claude` 凭据、网络代理）**未实测**（task_244-01 已列为「未验证」，本单同样未验证）。
6. **`setupIPC` 改为 export** 是本单唯一的生产 API 面变化（为可测性；运行时行为零变化）—— 若父会话不接受该形态，可改为「把 `chat:run` 的 transport 装配抽成独立模块」，但那会新增源文件（相对本单的写范围风险更高）。

**给父会话的发布后验收建议（双真实 worker 并行）**：

1. 在**装有 bwrap 的 Linux** 上起 service（`npm run dev:backend`）与 Electron（`npm run electron:dev`），派**两个不同角色**的任务并行执行；
2. 验收判据（在宿主侧查，不依赖 agent 自述）：
   - `ls -l /proc/<worker_pid>/ns/pid` 的 inode **两两不同**，且**都 ≠ 宿主**（`readlink /proc/self/ns/pid`）⇒ 两个 worker 各自独立、且都不在宿主 ns；
   - worker 的 CLI 子进程树里**看不到宿主上其他角色的 pid**（`/proc/<宿主pid>` 在 ns 内不存在）；
   - `killTree` 取消其中一个角色后：**只有它自己的进程树消失**，另一个角色与宿主进程零影响；
3. Electron 侧（本地直连 dev 回退模式）单独验一遍：起一轮 `chat:run`，在宿主侧确认该轮 CLI 的 ns inode ≠ 宿主 inode（与本单 e2e 同一条判据）；
4. 收尾复查宿主上**无残留** agent 进程（`pgrep -af 'claude|codex|kimi'` 之类），确认 `--die-with-parent` + 进程组信号没留孤儿。

## 6. 改动清单（commit 内容）

- `M src/electron/main.ts`
- `M src/app/__tests__/pid-namespace-command.test.ts`
- `A src/electron/__tests__/chat-run-pid-namespace.test.ts`
- `A src/electron/__tests__/chat-run-pid-namespace-e2e.test.ts`
## 7. 父会话复核与合并门证据

- G2 写范围：passed，越界 0；worker commit `a34a3e13735bd554233ac2ca9a5e222045f3675b`。
- 父会话复跑相关测试：7 suites / 52 passed / 0 failed；三向 typecheck 与 `npm run build:electron` 均 exit 0。
- 父会话全量 Jest：446 suites，6934 passed / 6 skipped / 0 failed（6940 total），`git diff --check` 通过。
- 父会话确认生产 worker 两条入口均显式复用 `createNodeProcessFactory({pidNamespace:true})`；`boot.ts` 是副驾会话而非 worker，不在本单验收的 worker 集合内。
- 发布后双真实 worker 并行验证由父会话另行留证，不由 worker 预写结论。
