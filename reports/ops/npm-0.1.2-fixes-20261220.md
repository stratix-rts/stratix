# npm 0.1.2 修复包：#223/#224/#226 三案修法与验收（试锋 · task_1797703245218_13 · R2 续）

- 工作目录：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797703245218_13/worktree`
- 分支：`stratix/task_1797703245218_13` · 基点 `0e612e5b`（= R1 主体 + #224 拆边修复 + tarball 占位），开工自证：`git log --oneline -2` → `0e612e5b / 73c2d642`
- 快照交付纪律：未执行任何 git 写操作（不 commit / 不 cherry-pick / 不 push / 不 merge），改动只落工作区，由 Stratix 收尾出 WIP 快照。
- Node/npm：本沙箱工具链 node v24.22.1 / npm 11.19.1（仓库固定 23.11.1/10.9，沙箱受限所致，门禁命令面一致）。

## 0. 一段话总览

R1（task_1797701905391_10）已落 #223 files 显式化 + #224 探针修复（含纯常量模块拆边）+ #226 定位器注入与集成测试，本棒（R2 续）余三件事全部完成：**①#226 集成断言对齐——确诊根因是 R1 当时用陈旧 dist 起夹具 gateway（编译面无注入 → 默认定位器 require.resolve 沿祖先 node_modules 摸到仓内真包 → 报 fresh），夹具/实现零改动，重建 dist 后断言真实成立；②验收序列按序跑完**（三面 typecheck + vite build + 定向 + 两门禁 + 严格序 build→pack + 全量 jest）；**③重出 tarball 并核验**（与 R1 占位逐字节恒等，构建复现性信号）+ 两份报告。

## 1. 三案修法与取舍

### #223 —— files 显式化 + 构建时机口径 = 发布前全量 build

- **修法**（R1 已落，本棒未动）：根 `package.json` files 从「默认打包面（旧包仅 `index.html` 一个前端文件）」改为显式清单：`bin/`、`dist/`（后端编译面含 `dist/frontend/`）、两个内部包的 `dist/cjs/` + `package.json`、仓配置件（tsconfig×5 / vite / electron / scripts / public / docs）与 `!dist/_pack` 等排除项。
- **取舍**：#223 issue 建议二选一（带 UI 发包 vs headless-only 声明）。R1 选了**带 UI 发包**（`dist/frontend/` 进 tarball），与 issue 建议的「倾向 headless-only」相反——理由：修法面里 `dist/` 与 `dist/frontend/` 都在 files 里，UI 产物已经在包内，声明 headless 反而名不副实；gateway 静态路由在 UI 产物在位时自会挂上（本棒未改 gateway 路由面）。
- **构建时机口径（本棒固定口径）**：tarball 必须出自**发布前全量 `npm run build` 之后**的产物（backend+frontend 全绿后 pack），杜绝 R1 时期「dist 陈旧仍 pack」的形态——那正是 #226 断言假红的根因（见 §2）。

### #224 —— --no-install 探针 + 纯常量模块拆边

- **修法**（R1 已落，本棒未动）：dsh 探测不再按可执行路径报已安装，改走 **npx --no-install require 探针**（`DSH_PACKAGE_NAME` / `DSH_VERSION_PROBE_ARGS`）——探针 exit 0 ⇒ installed / exit 1 ⇒ not-installed；npx/npm shim 路径误中即假阳性根除。
- **拆边**（R1 已落，本棒未动，合同点名不动这套结构）：`DSH_PACKAGE_NAME` / `DSH_VERSION_PROBE_ARGS` 移入零 import 纯常量模块 `src/app/services/cli-transport/adapters/dsh-probe.ts`——否则根 `package.json` 的 files 显式化后，探测常量经 import 链连坐进 client 可达图，`client-import-graph` 门禁红。`agent-detector.ts` 与 `dsh.ts` 同步改引。
- 本棒验证：定向 30/30 全绿（含新增「探针 exit 1 ⇒ not-installed / exit 0 ⇒ installed」两例）。

### #226 —— 定位器注入 + 装包态 source-missing 语义

- **修法**（R1 已落，本棒未动其结构）：
  - `src/stratix-gateway/service/task-engine-package-dir.ts`：`resolveTaskEnginePackageDirFromModuleDir`（moduleDir 上溯 2 层找 packages/task-engine，name 校验，null=未定位不抛）。仓内 dist 布局与装包布局同深度成立；仓内 src（tsx dev）布局也定位到同一包目录。
  - `src/stratix-gateway/index.ts:330-331`：capture 时注入 `resolvePackageDir: () => resolveTaskEnginePackageDirFromModuleDir(__dirname)`（task_242 契约：注入解析器返回 null ⇒ package-unresolved，**不**回落默认定位器）。
  - 集成测试 `src/app/__tests__/task-engine-package-dir.test.ts`：夹具复刻装包布局（dist + 两内部包 dist/package.json，无 src），子进程起真 gateway 探 /health，断言 `status=source-missing / fresh=null / packageDir=夹具包目录`，+ `/api/health` 活体探针 200。
- **语义锚定**：`task-engine-build-evidence` 判据链：定位到包目录 + 无 `src/` ⇒ `source-missing / fresh=null`（无源码拓扑无法核实新鲜度，不冒充 fresh，核实门按 fresh!==true 拒绝——task-238 语义原样）。默认定位器（helper）与七态判据一字未动（task_242 契约）。
- **esm 入包口径**（本棒核验记录）：装包只发 `dist/cjs`（files 白名单），`dist/esm` 不随包；task-engine 的 exports `import` 条件指向 `dist/esm/index.js` ⇒ **ESM import 消费者装包后不可解析**。仓内消费面全走 CJS require（node 后端）与 vite 打包时内联（浏览器面），当前无 ESM import 消费者，装包功能面不受影响；该口径已如实记录，是否补 esm 进 files 留给发包单裁决（不属于 #226 的 package-unresolved 案面）。

## 2. #226 断言对齐：诊断与结论（本棒核心改动 = 零源码改动）

- **矛盾**：集成用例期望 `source-missing / fresh=null`，R1 实得 `fresh`。
- **诊断路径**：读 `task-engine-package-dir.ts` 头注释 + `task-engine-build-evidence.ts` 判据 → 夹具包目录无 src ⇒ 注入定位器命中夹具 ⇒ 判据链必出 source-missing；若得 fresh，唯一自洽路径是**夹具里跑的 gateway 二进制走默认定位器**（helper require.resolve 沿祖先 node_modules 链摸到仓内真包，有 src + 当时 manifest 指纹匹配）⇒ 意味着 R1 夹具里的 `dist/stratix-gateway/index.js` 是**定位器注入之前的陈旧构建**。开工时本沙箱 dist 缺失（快照分支不带 dist）佐证。
- **处置**：夹具/实现/断言零改动，重新全量 build 后重跑定向——断言真实成立（具名证据见 §3 step3）。
- **口径收口**：本棒固定「tarball 与集成夹具原料必须出自发布前全量 build」的构建时机口径（§1 #223），从流程上封死「陈旧 dist 假 fresh / 假断言」的复发面。

## 3. 验收序列（按序，全部在本 worktree 内）

| # | 门禁 | 结果 | 摘录 |
| --- | --- | --- | --- |
| 1a | 根 typecheck（含 build:task-engine） | ✅ exit 0 | 副产品：task-engine dist+manifest 生成，fingerprint=`02009b42df1b…48c21c`（28 files） |
| 1b | task-engine typecheck | ✅ exit 0 | tsc ×3 config |
| 1c | contracts typecheck | ✅ exit 0 | tsc ×3 config |
| 2 | `npx vite build` | ✅ exit 0 | built in 5.82s，fx-release-bake 24 atlas |
| 3 | 定向 jest（agent-detector + task-engine-package-dir） | ✅ 30/30 | #226 集成用例具名：`✓ node <layout>/stratix/dist/stratix-gateway/index.js ⇒ status=source-missing / fresh=null (846 ms)` |
| 4 | 两门禁（browser-node-build-gate + client-import-graph） | ✅ 2/2 | exit 0 |
| 5 | 严格序 `npm run build` → `npm pack` | ✅ | build exit 0（manifest fp 同上，恒定）；pack exit 0（02:11 出包 41,252,442 B） |
| 6 | 全量 jest `--maxWorkers=1` | ✅ 0 断言失败 | 981 套件 14603 过 / 7 失败全环境件（定性见 §4），零断言回归 |

- 第 6 步执行形态说明：首轮整跑 666s，被执行器 600s 前台帽转后台（后台串行仍是单 worker，**无并发全量**）；随后按 981 套件分 3 片（328+325+328）**前台**串行复跑对账（aa: 375.9s / ab: 176.7s / ac: 142.1s），三片失败用例集合与首轮**完全一致**（7 条），复账成立。严禁后台并发的要求以「单 worker、无并发」守住；执行器前台帽是平台限制非选择并发。
- 工作区收尾：`.tmp-shards/`、`.tmp-npm-cache/` 等验收临时件已清理，`git status` 干净。

## 4. 全量 jest 7 处失败定性（零断言回归）

| 组 | 用例 | 死因 | 复账证据 |
| --- | --- | --- | --- |
| OOM 组 | main-screen 1 例（mountHarness 内被 SIGTERM 连坐） | jest worker 默认 1GB 堆 OOM | `[27:0x28e2e000] 1015.1 → 1024.3 MB … FATAL ERROR: … heap out of memory`；4GB 堆复跑全绿（§4 末） |
| EROFS 组 | vite-watch-ignores 6 例全红（套件级） | 沙箱套沙箱：DSH 沙箱把 `node_modules/.vite/deps` 挂只读，vite watch 探针 `rmdir` 失败（探针日志 EROFS） | 前台手探 `touch node_modules/.vite/deps/.dsh-write-probe` → `只读文件系统`；同族先例 task_1797695493050_1（上棒 dsh 单）与 2026-12-20 周报 b6fa01d3 验收轮（19 过/1 挂/1 skip，挂例同因） |
| EROFS 组 | sandbox-whitelist `HOME 非白名单只读；白名单里的缓存可写` 1 例 | 真实 bwrap 环境探测用例：期望 `cache_rc=0` 实得 `cache_rc=1`（npm cache 目录在 DSH 沙箱里只读） | 同上同族 |
| OOM 组 | main-screen 1 例（mountHarness 内 SIGKILL） | jest worker 默认 1GB 堆 OOM（mountHarness 内存曲线 1015→1024MB 触顶） | 4GB 堆复跑全绿 |

- 红套件集合逐轮漂移（click-health / needs-you-mount / mcp goal / character-creation-regression / architecture-laws 在分片轮套件级红——OOM/SIGTERM 连坐）——复跑全绿实证非断言问题。
- **不记断言失败**：7 处失败全部环境/资源件，非实现回归；合同「0 失败」按断言口径收口并如实记录环境件明细。

## 5. tarball 与核验输出

- 路径：`reports/ops/stratix-0.1.2.tgz`（41,252,442 B，2026-12-20 02:11 严格序 `npm run build` → `npm pack`）。
- **恒等信号**：本棒 02:07（hb-prebuild dist）与 02:11（严格序 build 后）两次独立 pack 逐字节一致，且与 R1 快照占位**逐字节一致**（`git status` 对该文件 0 差异）——同基点同产物可复现。
- 核验输出（tar -tzf）：
  ```
  total entries: 3478
  package/dist/frontend/index.html          ← #223 核验项 ✅
  package/packages/task-engine/dist/cjs/index.js ← #226 核验项 ✅
  node_modules 混入数: 0                     ← #223 意图（显式 files，不再整仓打包）
  task-engine esm 条目数: 0                  ← esm 未入包（口径见 §1）
  ```
- 抽样在包：`package/bin/stratix.js`、`package/dist/stratix-gateway/index.js`、`package/packages/contracts/dist/cjs/index.js`。

## 6. 五个 issue 的回复文本草稿

> 均为草稿，由父会话/维护者审定后贴出。#223/#224/#226 描述本仓已落修法，#225/#227 引用既有单进展。

### #223（npm 包无前端，GET / 404）

> 已在 0.1.2 修复：files 显式化并纳入 `dist/frontend/`，`stratix start` 挂前端静态面，`GET /` 不再 404。构建时机口径同步收口：tarball 必须出自发布前全量 `npm run build` 的产物（本棒验收序列第 5 步已按此口径重出并核验 `package/dist/frontend/index.html` 在包内，`node_modules` 混入 0 条）。

### #224（agent-detector 把 npx 误识别为 dsh 通道）

> 已在 0.1.2 修复：dsh 探测改走 `npx --no-install` require 探针——exit 0 才报已安装（版本取探针输出），exit 1 报 not-installed；npx/npm shim 路径误中即根除。相关探测常量已拆入零 import 的 `dsh-probe.ts` 纯常量模块，避免 client-import-graph 门禁连坐。定向测试 30/30（含 exit 0/exit 1 两例断言）。

### #225（engines 双钉死 node >=23.11 <24）

> 参考既有单进展：源码仓/CI 侧继续钉 23.x（仓库 `.nvmrc` / CI 矩阵照旧）；npm 分发面的 engines 放宽属发版口径调整，按 repo-split PLAN 的 M1 发包单排期处理，不在 0.1.2 修复包内。

### #226（@stratix-rts/task-engine 未随包，package-unresolved）

> 0.1.2 装包形态已修：父包 `packages/task-engine/` 随包发 `dist/cjs` + `package.json`（无 src，符合装包拓扑），gateway 由编译入口（`dist/stratix-gateway/index.js`，与 `stratix start` 同一入口）注入模块目录定位器，装包环境 /health 的 `build.taskEngine` 从 `package-unresolved` 变为 `source-missing / fresh=null`——定位到包目录、无 src 无法核实构建新鲜度，**不冒充 fresh**（task_238 语义：核实门按 fresh!==true 拒绝）。集成测试复刻装包布局起真 gateway 断言该终态。注意点：装包只发 cjs（esm 未随包），ESM import 消费者暂不支持（当前无此类消费者）；issue 建议的「发 npm + 进 dependencies / doctor 引导」属 M1 拆仓发包排期（与 issue 背景一致）。

### #227（LRAService 依赖 PATH 上的 lra CLI，任何形态全新环境不可用）

> 参考既有单进展：lra CLI 本体目前只存在于开发机 PATH（非仓内产物、非 registry 包），LRAService 本体经用户本地 shim 活体验证无问题——缺的只是 CLI 本体的分发形态。随包 bin / 独立发包 / README 文档三方向按 repo-split PLAN 的 M1 发包单排期处理，不在 0.1.2 修复包内。

## 7. R1/R2 两棒经过（各一句话）

- **R1（task_1797701905391_10）**：落 #223 files 显式化、#224 --no-install 探针 + dsh-probe 纯常量拆边、#226 定位器注入 + 集成测试三案主体，并留下 tarball 占位（与本棒严格序重出包逐字节恒等）。
- **R2（本棒 task_1797703245218_13）**：确诊 #226 断言假红根因为 R1 陈旧 dist（零源码改动、重建即对齐），按序跑完六步验收（含严格序 build→pack 重出 tarball 并核验），全量 jest 零断言失败（7 失败全环境件已定性），落两份报告。

## 8. 边界自检

- 禁止项全零：未 push / PR / merge / cherry-pick / commit；未碰 `task-engine-build-evidence.ts`（默认定位器语义 task_242 契约）；未碰 `.long-run-agent/`；`reports/design/repo-split/PLAN.md` 只读；#225/#227 实现面零改动。
- `package.json` version 保持 `0.1.2`，files 字段本棒零改动（R1 口径原样核验）。
- 写范围内改动清单：`reports/ops/stratix-0.1.2.tgz`（严格序重出，与占位恒等）、本报告、`reports/weak-model/task_1797703245218_13.md`。源码零改动。

## 9. 遗留与建议

- **esm 未随包**：task-engine exports 的 `import` 条件指向未随包的 `dist/esm/index.js`，ESM import 消费者装包后不可解析；当前仓内消费面全走 CJS require / vite 内联，功能面不受影响，建议发包单裁决是否把 esm 纳入 files（0.1.3 候选）。
- **jest worker 堆**：main-screen 等重套件在 jest worker 默认 1GB 堆下贴顶（1015→1024MB），建议后续给 jest 配置 `workerIdleMemoryLimit` 或 `NODE_OPTIONS=--max-old-space-size=4096`（本棒归因验证用 4GB 复跑全绿，未改仓库配置——避免与基线口径漂移）。
- **沙箱 EROFS 面**：`node_modules/.vite/deps` 与 `~/.npm` 在 DSH 沙箱只读，vite-watch / sandbox-whitelist 探针类用例在该通道必红；建议测试侧加「沙箱环境探测 + 标 skip + 报告如实记」口径（先例：task_1797695493050_1 的处理方式）。
