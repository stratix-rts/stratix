# 交付报告 · task_238 · 发布 stale-dist 门禁与可验证构建指纹

- **执行者**：执矩（Claude Code worker · 弱模型 glm-5.3-flash 工程托底）
- **分支 / worktree**：`autopilot/task-238-stale-dist-gate`（独立 worktree）
- **基线 commit**：`4c093207` `Merge pull request #61 from stratix-rts/autopilot/task-201-07-verification-counts`
- **报告时间**：2026-12-05 22:08:51 CST（系统 `date` 读取，非编造）
- **禁止动作复核**：未 push、未开 PR、未 merge/rebase/amend、未写 `.long-run-agent/` 与主检出、未动 owner dev 实例（7724 服务全程在线，本报告末尾有复核证据）

## 1. 根因（事故事实 → 机制缺口）

`4c093207` 真机发布：`health.commit` 正确、post-release 审计 `ok=true`，但真实角色任务 `task_1796477703891_7` 顶层 `verification.passed=86`（5 suites + 81 tests）——PR #61 的 task-engine src 修复未生效；重建后同一验证恢复 81。

缺口链：自动驾驶 checkout 切新 commit 后**直接 tsx 启动** → `@stratix-rts/task-engine` 的 package exports 指向 `dist` → Node 按 `node_modules` 软链 realpath 加载磁盘上的 dist → **dist 还是旧构建** → 「health 新 commit + 运行包旧代码」。`health.commit` 只证明 checkout 位置，`verification.passed` 只描述 Jest 输出，全链路没有一处把「运行中的 dist」和「当前源码」对过账；post-release 门自然 `ok=true`。

本机复核了同一拓扑：本 worktree 的 `node_modules` 软链指向主检出的 `node_modules`，运行期 `require.resolve('@stratix-rts/task-engine')` 实际加载主检出的包 —— dist 与 src 跨检出错位就是事故的加载现实。

## 2. 方案：内容指纹，三处对账

`@stratix-rts/task-engine` 的**确定性内容指纹**：遍历 `src/` 全部常规文件，按 posix 相对路径排序，逐文件 sha256(content)，再对 `path\0hash\1` 序列整体 sha256。**不 mtime、不只看 git HEAD、不靠 worker 自述**；同一源码重复构建得到字节级相同清单（测试断言）。

1. **构建期写清单**：`packages/task-engine/scripts/write-dist-manifest.mjs`（零依赖，node: 内置）在包构建链末尾写 `dist/build-manifest.json`（packageName/algorithm/fingerprint/fileCount/files）。算法 id `task-engine-src-sha256-v1`。
2. **运行期对账**：`src/stratix-gateway/service/task-engine-build-evidence.ts` 启动时经 `require.resolve`（realpath）定位**本进程真实加载**的包目录（env `STRATIX_TASK_ENGINE_DIR` 显式指定 → `require.resolve('@stratix-rts/task-engine/package.json')` → 入口 `.` 上溯两级，兼容旧 exports，末级校验 package.json name），重算 src 指纹与 dist 清单对比。证据 = 进程启动时的磁盘状态，与 `captureRuntimeIdentity` 同语义。
3. **门禁裁决**：post-release 核实从 `/health` 读证据，`fresh===true` 才过。旧 dist + 新 src 会被识别的直接证明：指纹来自 src 内容 vs dist 清单，src 一变指纹即变。

## 3. 改动清单（写范围与 SPEC 逐条对应）

| 文件 | 改动 |
|---|---|
| `packages/task-engine/scripts/write-dist-manifest.mjs` | **新增**：指纹计算/清单写入/`--check` 校验 CLI |
| `packages/task-engine/package.json` | build 链末尾追加清单写入；exports 增加 `"./package.json"`（运行期定位用） |
| `src/stratix-gateway/service/task-engine-build-evidence.ts` | **新增**：运行期证据（定位/重算/对比/七态裁决 + health 投影） |
| `src/stratix-gateway/service/post-release-verification.ts` | 新增检查 `health.build.taskEngine`（证据在位）与 `health.build.taskEngine.fresh`（严格 `===true`）；审计新增结构化 `observedTaskEngineBuild` 快照。**未动** Jest 计数、任务状态机、既有 health/tools/result 检查 |
| `src/stratix-gateway/index.ts` | 启动时一次性 capture 并打日志；`/health` 增量加 `build.taskEngine`，`commit/startedAt` 原样保留 |
| `scripts/start-gateway-verified.mjs` | **新增**（零依赖）：① build:task-engine → ② `--check` stale 检查 → ③ 起 tsx；任一步失败非零退出不起服务，信号透传 |
| `package.json`（根） | 新增 `start:verified`、`verify:task-engine-dist` 两条命令 |
| `docs/POST-RELEASE-VERIFICATION.md` | 启动顺序改为 `npm run start:verified`；补 health 字段表、七种 status 的失败处置表、手动核对命令 |
| `src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts` | **新增**：11 个用例（见 §5） |
| `src/stratix-gateway/service/__tests__/post-release-verification.test.ts` | 基线证据补 fresh 构建证据；新增 4 个失败用例；正向用例断言审计快照 |
| `reports/weak-model/task-238.md` | 本报告 |

未提交 dist 构建产物（`packages/task-engine/dist/` 仍被 .gitignore 忽略，`git status` 干净可证）；零新增依赖（package.json 依赖区零改动）；任务状态机与 `verification.passed` 计算零改动。

## 4. 真实命令结果

全部为本机真实执行（顺序跑，无并行 jest/tsc/eslint）：

| 命令 | 结果 |
|---|---|
| `npx jest`（3 个相关测试文件一次调用） | **45 passed**（build-evidence 11 + post-release 25 + runtime-identity 9），0 failed |
| `npm run typecheck` | 通过（任务包构建链末尾打印清单写入：`fingerprint=968c7dd2… files=8`） |
| `npm run typecheck:app` | 通过 |
| `npm run typecheck:tests` | 通过 |
| `npx eslint <5 个改动 src 文件>` | 0 error 0 warning（两个 `*.test.ts` 命中仓库级 ignore 规则，属配置既有行为，非 lint 发现） |
| `git diff --check` | 通过 |
| 三次构建对比 | 清单指纹恒为 `968c7dd2af96…8d83ab16`，字节级相同（确定性验证） |

**真实临时 gateway 验证**（独立端口 7799 / 独立 `STRATIX_DATA_DIR`，共 4 个相位，结束后全部清理）：

1. **默认定位（不设覆盖）**：health 显示 `status=dist-manifest-missing, fresh=null`，`packageDir=/home/hotjp/Work/stratix-autopilot/packages/task-engine`（require.resolve 穿过共享 node_modules 软链如实落到主检出）——主检出 dist 尚无清单被**如实暴露**，门禁语义 = 「无法核实 ≠ fresh」。`commit=4c093207…` 与 `startedAt` 原样保留。
2. **fresh**（`STRATIX_TASK_ENGINE_DIR` 指向本 worktree 已构建包）：`status=fresh, fresh=true`，source/dist 指纹一致 `968c7dd2…`。
3. **真实门禁 CLI 打 stale 网关**：`npx tsx scripts/verify-post-release.ts` 退出 **1**，失败清单含
   `[health.build.taskEngine.fresh] task-engine 构建不可通过（status=stale，fresh=false）：dist 指纹 5515a7e5… 与源码指纹 196ac636… 不一致：旧 dist + 新 src，必须重新构建`；审计文件 `ok=false` 且 `observedTaskEngineBuild` 落了结构化快照。
4. **真实门禁 CLI 打 fresh 网关**：`health.request / health.commit / health.startedAt / health.build.taskEngine / health.build.taskEngine.fresh` **全部 ok=true**（仅缺 demo 任务的 task.* 检查失败，符合预期 —— 未派额外角色任务，遵守 SPEC）。

进程纪律：只对 7799 上**本 worktree cwd** 的进程发 TERM；owner 实例（pid 964666，cwd 主检出，PORT=7724）与邻座 worktree 的 7764 实例全程未动，结束时复核 7724 仍在监听。

## 5. 负向 fixture 证据（真读临时文件、真改内容、真起子进程）

`task-engine-build-evidence.test.ts` 全部用 `os.tmpdir()` 真实文件 + 真实 spawn 构建期写入器：

| 用例 | 操作（真实文件变化） | 断言 |
|---|---|---|
| 跨实现一致 | spawn 真实 `.mjs` 写清单 → TS 侧复算 | TS 指纹 = 清单指纹 = 手工重算；files 排序正确 |
| 确定性 | 重复写入清单两次 | 两次文件字节相同，且不含 time/mtime/date |
| **事故形态** | 写清单 → fresh → **改写 `machine.ts` 内容**（`n+1`→`n+2`） | `status=stale, fresh=false`，新源码指纹 ≠ 旧 dist 指纹；**再跑写入器（重建）→ 恢复 fresh** 且指纹变为新值 |
| 缺清单 | 不写清单直接测 | `dist-manifest-missing, fresh=null` |
| 清单损坏/算法不符 | 写坏 JSON / 换 algorithm / 非 hex 指纹 | 三种都 `dist-manifest-unreadable, fresh=null` |
| 无源码目录 | 删 `src/`（dist 清单仍在） | `source-missing, fresh=null`，detail 含「不得视为 fresh」 |
| 源码不可读 | `src` 换成普通文件（ENOTDIR） | `source-unreadable, fresh=null` |
| env 覆盖定位 | 两个 fixture，env 指向改过源码的那个 | 证据如实报 stale，不被默认目录的 fresh 掩盖 |
| 包未定位 | 注入 resolve 返回 null | `package-unresolved, fresh=null` |
| check CLI 退出码 | fresh→`--check`；改 src 后再 `--check`；无清单 `--check` | 0 / 1（stdout `status=stale fresh=false`）/ 1（`status=dist-manifest-missing fresh=null`） |
| health 投影 | 纯函数 | 只增量加 `build.taskEngine`，旧字段全保留 |

post-release 侧新增 4 个失败用例（构建证据缺失 / stale / 缺 manifest / 不可读）逐一断言具体 check 名与原因，且都写失败审计。

## 6. 一次通过率 / 返修 / 越界

| 项 | 事实 |
|---|---|
| 一次通过率 | 核心实现一次通过；**3 处返修**（① 测试误写 `spawnSync.Returns<string>` 类型名 → `SpawnSyncReturns<string>`；② `packageName` 字面量类型在对象展开时被拓宽 → base 显式标注 `Omit<TaskEngineBuildEvidence,…>`；③ `withTaskEngineBuildEvidence` 泛型约束 `Record<string,unknown>` 拒收组合类型 → 放宽为 `object`）+ 1 处测试期望修正（source-missing 语义定为连 dist 清单也不作部分采信，改测试对齐实现） |
| 返修性质 | 全部为类型/测试层修正，零逻辑返工；每次返修后相关测试/类型检查均真实重跑 |
| 越界次数 | **0**：`git status` 只含上表 11 个路径；主检出、`.long-run-agent/`、owner 7724、邻座 worktree 7764 均未触碰 |
| 真机角色任务复验 | 按 SPEC 未派：父会话合并后统一做 |

## 7. 遗留与说明

- **语义边界**：构建证据 = 进程启动时磁盘状态；重建 dist 必须重启服务后证据才更新 —— 与「运行中的进程本来就只加载启动时代码」一致，是正确语义而非局限（已写入文档）。
- **首次落地**：已有旧 dist（无清单）的检出第一次启动会报 `dist-manifest-missing`，属预期拦截；`npm run build:task-engine` 一次即恢复。
- **无源码拓扑**（打包 Electron 等）：`source-missing → fresh=null → 门禁必失败`。发布核实必须在有源码的 checkout 拓扑进行；这正是「不得把无法检查冒充 fresh」的要求。
- `docs/UBIQUITOUS-LANGUAGE.md` 在仓库中不存在（SPEC 引用的术语散见各 DESIGN/EVAL 文档），本报告按既有文档口径使用「项目实例 / 编组任务 / 角色任务 / 结果信封 / 发布后核实门」。
