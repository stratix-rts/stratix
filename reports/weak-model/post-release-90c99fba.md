# 发布后真实验收报告 · 90c99fba

- 执行者：执矩（Claude Code worker · 发布门禁与治理）
- 角色范围：**只做验证**。未实现新功能、未修改产品源码、未 push / PR / merge / rebase / amend、未写主检出与 `.long-run-agent/`。
- 唯一写范围：`reports/weak-model/post-release-90c99fba.md`（本文件）。
- 报告时间：2026-12-05 23:20:55 CST（系统 `date` 读取）。

## 0. 结论速览

| 项 | 结果 |
| --- | --- |
| worktree 基点 = 目标发布提交 | ✅ `90c99fba9bacf374dceef3b66750364493da735c` |
| 运行中 gateway `health.commit` | ✅ `90c99fba9bacf374dceef3b66750364493da735c`（与基点一致） |
| `health.build.taskEngine.status` | ✅ `fresh`（`fresh=true`） |
| sourceFingerprint == distFingerprint | ✅ `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16` |
| `git diff --check` | ✅ 通过（无输出） |
| 指定 Jest | ⚠️ **3 组共 15 suites / 264 tests；其中 1 个用例真实失败**（stale-dist 门禁组），详见 §4 |
| 额外 UI / 截图 / 角色实机核对 | **未记录**（本次未执行，不作任何声明） |

**发布核实整体结论：不可宣告「全部通过」** —— 指定 Jest 中有 1 个真实失败用例（`package-unresolved` 语义）。其余全部通过。

## 1. 基点与提交证据

```
$ git rev-parse HEAD
90c99fba9bacf374dceef3b66750364493da735c
$ git log --oneline -1
90c99fba Merge pull request #64 from stratix-rts/autopilot/task-210-06-restart-recovery-r8
```

- worktree 基点就是任务书指定的 master 发布提交 `90c99fba9bacf374dceef3b66750364493da735c`。✅
- 主检出同提交（只读核对，未写入）：`git -C /home/hotjp/Work/stratix-autopilot rev-parse HEAD` → `90c99fba9bacf374dceef3b66750364493da735c`。

### 拓扑说明（影响 §4 失败用例的可复现性）

本 worktree 的 `node_modules` 是指向主检出 `node_modules` 的**软链**（`node_modules -> /home/hotjp/Work/stratix-autopilot/node_modules`），
其中 `node_modules/@stratix-rts/task-engine -> ../../packages/task-engine` 落在**主检出**。
因此运行期 `require.resolve('@stratix-rts/task-engine/package.json')` 定位到
`/home/hotjp/Work/stratix-autopilot/packages/task-engine`（主检出，**已构建 dist**，含 `dist/build-manifest.json`）。
这正是 task_238 报告里已记载的「软链穿透到主检出」拓扑，本报告的失败用例根因分析建立在该事实之上。

## 2. `/health` 读取证据（未重启服务、未重复启动）

服务为**已在运行**的专用 gateway（pid 1054110，`node scripts/start-gateway-verified.mjs` 启动，cwd = 主检出，监听 `127.0.0.1:7724`）。
本单**没有**重复启动服务，只读 `/health`：

```
$ curl -sS --max-time 15 http://127.0.0.1:7724/health
```

原始响应（逐字段）：

| 字段 | 值 |
| --- | --- |
| `status` | `ok` |
| `timestamp` | `1796483932550` |
| `mode` | `standalone` |
| `services.http` / `websocket` / `dataStore` / `sqlite` | `running` / `running` / `initialized` / `initialized` |
| `commit` | `90c99fba9bacf374dceef3b66750364493da735c` |
| `startedAt` | `1796483820605` |
| `build.taskEngine.packageName` | `@stratix-rts/task-engine` |
| `build.taskEngine.status` | `fresh` |
| `build.taskEngine.fresh` | `true` |
| `build.taskEngine.sourceFingerprint` | `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16` |
| `build.taskEngine.distFingerprint` | `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16` |
| `build.taskEngine.packageDir` | `/home/hotjp/Work/stratix-autopilot/packages/task-engine` |
| `build.taskEngine.detail` | `dist 指纹与源码指纹一致：968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16` |

判定：

- **提交证据一致**：`health.commit` == worktree `git rev-parse HEAD` == 任务书给定的 `90c99fba…`。✅
- **构建指纹为 fresh**：`status=fresh` 且 `fresh=true`（不是 `null`），源码指纹与 dist 清单指纹**逐字节相同**。✅
- 这正是 stale-dist 门禁的硬条件（`fresh!==true` 一律拒绝）在本发布提交上的**运行期实测为真**。

### 未记录的字段（本次无证据，不编造）

| 字段 | 状态 |
| --- | --- |
| post-release 审计 JSON（`reports/post-release/verification.json`） | **未记录** —— 本单未派角色任务、未运行 `npm run verify:post-release`（该门需要 `--task-id` 与真实任务终态证据） |
| 角色任务 id / `stratix_task_result` 终态 | **未记录** —— 本单未派单 |
| `workspace.baseCommit` / `g2.status` / `writeScope.status` | **未记录** —— 同上，核实门未运行 |
| UI 首屏 / 建筑实机截图核对 | **未记录** —— 本单只跑指定 Jest，未做 UI 检查 |
| `npm run verify:task-engine-dist`（CLI 侧 stale 复检） | **未记录** —— 本单未执行该命令 |

## 3. `git diff --check`

```
$ git diff --check
（无输出，退出码 0）
```

✅ 通过（无空白/冲突标记类问题）。执行时点：写报告之前（worktree 干净态）。

## 4. 指定 Jest 实跑结果

全部为本机真实执行，**恒 `--runInBand` 串行**（无并行 jest/tsc/eslint，遵守硬件保护纪律）。
以下 summary 为 Jest 终端输出**原值**；**suite 数不计入 tests 数**（分列，未做任何相加冒充）。

### 组 A · stale-dist 门禁（task_238 机制）

命令：

```bash
npx jest --runInBand \
  src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts \
  src/stratix-gateway/service/__tests__/post-release-verification.test.ts \
  src/stratix-gateway/service/__tests__/runtime-identity.test.ts
```

Jest summary（原值，退出码 **1**）：

```
Test Suites: 1 failed, 2 passed, 3 total
Tests:       1 failed, 44 passed, 45 total
Snapshots:   0 total
```

- skipped：**0**（summary 行内无 skipped 项，即 0；非「未记录」）。
- 分套件计数（按 verbose 输出逐条统计）：`task-engine-build-evidence` 10 passed / 1 failed；`post-release-verification` 25 passed；`runtime-identity` 9 passed。

**失败用例（真实失败，如实记录）**：

```
● task-engine build evidence（构建指纹运行期检测） › 包目录无法定位：报 package-unresolved
  expect(received).toBe(expected)
  Expected: "package-unresolved"
  Received: "fresh"
  at src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts:233:29
```

- 用例位置：`src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts:231`
- 根因（代码读证）：`src/stratix-gateway/service/task-engine-build-evidence.ts:195`

  ```ts
  packageDir = options.packageDir ?? options.resolvePackageDir?.() ?? resolveTaskEnginePackageDir(env);
  ```

  `resolvePackageDir` 的返回 `null` 被 `??` 当作「nullish」吞掉，继续回落到默认定位器 `resolveTaskEnginePackageDir(env)`；
  而该选项的文档契约（`CaptureTaskEngineBuildEvidenceOptions.resolvePackageDir` 注释：「返回 null 表示无法定位」）
  与用例期望都是「注入 null ⇒ status=package-unresolved, fresh=null」。
- 只读探针实证（未改任何源码，脚本置于 `/tmp/probe-238/`）：

  ```
  default resolver  -> /home/hotjp/Work/stratix-autopilot/packages/task-engine
  injected null    -> {"status":"fresh","fresh":true,
                       "sourceFingerprint":"968c7dd2af96…8d83ab16",
                       "distFingerprint":"968c7dd2af96…8d83ab16",
                       "packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine", …}
  packageDir fake  -> {"status":"source-missing","fresh":null,…}   # 显式 packageDir 分支行为正常
  ```

  即：`packageDir`（显式字符串）分支按契约工作；**只有「注入的解析器返回 null」这一条被回落覆盖**。
- 影响范围（据实判断，不外推）：默认运行期路径（gateway 真实使用的那条）不受影响 —— 门禁在真实运行中仍能报出
  `package-unresolved`（包确实不可解析时）；受影响的只是「注入解析器返回 null」这条**测试接缝**语义，
  后果是在包可解析的拓扑（如本机）里 `package-unresolved` 这一态经该接缝**不可达**。
- **未修复**：本单职责为「只做验证、不修改产品源码」，故只报告根因与证据，不动实现。修复应由承接单按
  「`resolvePackageDir` 返回 null ⇒ 不得回落」这一契约修正（形如区分 `undefined` 与 `null`），并重跑本组 3 suites。

### 组 B · Kimi / MiniMax 执行面（task_217_02_02）

命令：

```bash
npx jest --runInBand \
  src/app/__tests__/cli-transport-adapters.test.ts \
  src/app/__tests__/cli-transport-manifest.test.ts \
  src/app/__tests__/cli-transport.test.ts \
  src/app/__tests__/cli-transport-dsh.test.ts \
  src/app/__tests__/agent-detector.test.ts \
  src/app/__tests__/health-monitor.test.ts
```

Jest summary（原值，退出码 **0**）：

```
Test Suites: 6 passed, 6 total
Tests:       167 passed, 167 total
Snapshots:   0 total
```

- skipped：**0**；failed：**0**。
- 分套件计数：`cli-transport-manifest` 39、`agent-detector` 20、`cli-transport` 20、`health-monitor` 21、
  `cli-transport-adapters` 42、`cli-transport-dsh` 25（合计 167，与 summary 一致）。
- 覆盖实证：这 6 个套件确有 Kimi / MiniMax 用例（文本命中数：`cli-transport-adapters` 87、`cli-transport-manifest` 59、
  `cli-transport` 12、`health-monitor` 9、`agent-detector` 8；`cli-transport-dsh` 0 —— 该套件是 dsh 词表/注册表/名单/显示名）。
  `health-monitor.test.ts:61` 断言「监测面 = T1 名单派生」，`:65` 注明「task_217_02_02 起 minimax 是第七家 T1」，
  `:76`–`:80` 断言六家旧成员不丢、minimax 排在 dsh 之后。

### 组 C · 重启后真实实体与首屏建筑恢复（task_210_06）

命令：

```bash
npx jest --runInBand \
  src/stratix-gateway/service/__tests__/restart-recovery-enter.test.ts \
  src/stratix-gateway/service/__tests__/world-persist.test.ts \
  src/stratix-gateway/service/__tests__/default-sandbox-boot.test.ts \
  src/app/__tests__/persistence/instance-loader.test.ts \
  src/app/services/remote-store/__tests__/remote-seam-task-buildings.test.ts \
  src/world/__tests__/battlefield-initial-camera.test.ts
```

Jest summary（原值，退出码 **0**）：

```
Test Suites: 6 passed, 6 total
Tests:       52 passed, 52 total
Snapshots:   0 total
```

- skipped：**0**；failed：**0**。
- 分套件计数：`battlefield-initial-camera` 29、`instance-loader` 9、`world-persist` 8、
  `restart-recovery-enter` 2、`remote-seam-task-buildings` 2、`default-sandbox-boot` 2（合计 52，与 summary 一致）。
- 覆盖口径说明：首屏建筑可见性在本组由 `battlefield-initial-camera`（首屏相机初始位姿）与
  `remote-seam-task-buildings`（远端接缝下的任务建筑）两个套件承担；**这些是单元/接缝级证据**，
  不等于「真机首屏已人工核对」——后者本单**未记录**。

### 三组汇总（suite 与 test 分列，**未把 suite 加进 tests**）

| 组 | 域 | Test Suites（原值） | Tests（原值） | skipped | failed | 退出码 |
| --- | --- | --- | --- | --- | --- | --- |
| A | stale-dist 门禁 | 1 failed, 2 passed, 3 total | 1 failed, 44 passed, 45 total | 0 | 1 | 1 |
| B | Kimi / MiniMax 执行面 | 6 passed, 6 total | 167 passed, 167 total | 0 | 0 | 0 |
| C | 重启后实体 + 首屏建筑 | 6 passed, 6 total | 52 passed, 52 total | 0 | 0 | 0 |

- 三组测试用例合计 **45 + 167 + 52 = 264**；三组测试套件合计 **3 + 6 + 6 = 15**（两者分列，未合并计数）。
- 合计失败用例 **1**（组 A 的 `package-unresolved`），失败明细见 §4。

## 5. 本次交付覆盖的三个面（与已跑证据一一对应）

本次发布提交 `90c99fba` 的交付**同时覆盖**以下三面，本单对每一面都跑了对应指定 Jest：

1. **stale-dist 门禁**（task_238 机制）：`health.build.taskEngine` 运行期构建指纹。
   证据：`/health` 实测 `status=fresh`、`fresh=true`、源码/ dist 指纹逐字节相同（§2）；
   `post-release-verification` 25 用例 + `runtime-identity` 9 用例全过（组 A）。
   **但**：`task-engine-build-evidence` 有 1 个用例真实失败（`package-unresolved` 语义，§4），故此面**尚不能宣告全绿**。
2. **Kimi / MiniMax 执行面**（task_217_02_02）：传输适配器 / 清单 / 检测 / 健康监测。
   证据：组 B 6 suites / 167 tests 全过、0 跳过、0 失败（§4 组 B）。
3. **重启后真实实体与首屏建筑恢复**（task_210_06）：重启水合 → DB 回写 → 首屏相机位姿 → 远端接缝任务建筑。
   证据：组 C 6 suites / 52 tests 全过、0 跳过、0 失败（§4 组 C）。

**声明边界**：以上**仅**是本次指定的验证（`git rev-parse HEAD`、`/health` 读取、`git diff --check`、上述 3 组 Jest）。
本单**没有**做、也**不宣称**做过：UI 首屏实机核对、截图取证、角色任务实机派单、post-release 核实门 CLI 全量跑、
`npm run verify:task-engine-dist` 复检。

## 6. 纪律复核

| 项 | 事实 |
| --- | --- |
| 修改产品源码 | **0**（`git status` 仅新增本报告文件） |
| push / PR / merge / rebase / amend | **0** |
| 写主检出 | **0**（仅 2 次只读命令：`git -C ... rev-parse HEAD`、以及 `/health` 由主检出 cwd 下已在跑的服务提供） |
| 写 `.long-run-agent/` | **0** |
| 重启 / 新起 gateway | **0**（只读 `/health`，复用既有 7724 实例） |
| 并行 CPU 密集任务 | **0**（3 组 Jest 恒 `--runInBand`，串行执行；无并发 jest/tsc/eslint） |
| 临时文件 | 仅 `/tmp/probe-238/`（探针脚本与 3 份 Jest 日志），不在仓库内 |
| 报告提交 | 普通 commit（仅本报告文件） |

## 7. 交接建议（不自行实施）

1. **必须先解决**：`task-engine-build-evidence.ts:195` 的 null 回落问题，使
   `captureTaskEngineBuildEvidence({ resolvePackageDir: () => null })` 产出 `package-unresolved / fresh=null`，
   并重跑组 A 三个套件确认 45/45 全过 —— 否则该发布提交带着 1 个真实失败用例，不能判「发布核实通过」。
2. **可选补强**：按 `docs/POST-RELEASE-VERIFICATION.md` 跑一次 `npm run verify:post-release`（需要真实角色任务终态 + `--task-id`），
   让 `observedTaskEngineBuild` 结构化快照落进审计文件，闭合「证据在位」这一段链条。
3. 本单的 UI / 实机维度仍是空白面，如需「首屏建筑人工可读」结论，须由有真机环境的承接单补证。
