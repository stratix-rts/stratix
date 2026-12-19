# npm 公开包 `stratix --public` 模式（R3）· 设计交付

- **任务号**：`task_1797678922719_3`（mission `mission_1797671458137_8` R3）
- **执行体**：试锋（DSH 通道，glm-5.3-flash）
- **分支**：`stratix/npm-public-r3`
- **交付形态**：快照交付（工作树留痕，未 commit / 未 push / 未开 PR / 未合并）
- **任务边界**：为公开 npm 包 `stratix` 打包与发布做工程收尾。`src/**` / `package.json` / `vendor/**` 只读禁改；
  允许写 `scripts/repo-split/**`、`scripts/npm-publish-verify.mjs`、`.github/workflows/**`、
  `reports/design/split-m2/**`、`reports/weak-model/**`。

---

## 0. 开工输出

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797678922719_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/npm-public-r3
```

## 1. 双包边界（本设计的事实核心）

| | 内部包（缺省模式） | 公开包（`--public` 模式） |
|---|---|---|
| 包名 | `@stratix/service` | `stratix` |
| bin | `bin/stratix-service.js` → `stratix-service` | `bin/stratix.js` → `stratix` |
| private | `true`（永不发布） | 删除（可 publish） |
| license | 保留模板 | `MIT`（取根 manifest） |
| author / keywords / description | 保留模板 | 取根 manifest / 改为 Workbench 服务端描述 |
| repository | 无 | 从 `git remote get-url origin` 派生 `git+https://github.com/stratix-rts/stratix.git` |
| engines | 保留模板 | 保留模板（node >=23.11.0 <24 / npm >=10.9.0 <11） |
| files 白名单 | 打包闭包 + `pack-manifest.json` | 打包闭包 + CLI 支撑面（7 个文件），**不带 `pack-manifest.json`** |
| 打包清单 | pack-manifest.json（server / stratix-world 归属对账台账，内部信息） | 不带（公开面不进内部台账）；公开包内容自证由 `npm-publish-verify.mjs` 承担 |
| 烟测 | `--tarball`：隔离装 → require → `/api/health` → kill | `--public`：`npm i -g` 隔离 prefix → `stratix doctor` → `stratix start` → `/health` 200 → SIGINT 干净退出 |
| `mode` 字段 | **不注入**（与 R2 产物一字不差） | `mode: 'public'` |

根 manifest 事实源：根包 `name` 已是 `stratix`、`LICENSE` 已是 MIT（Copyright 2026 Stratix contributors）、
git remote = `https://github.com/stratix-rts/stratix.git`（`deriveRepository()` 失败即 exit 2）。

## 2. 改动面（全部落白名单，`git status --short` 实测）

```text
M .github/workflows/publish.yml            (+36/-9 附近)
M scripts/npm-publish-verify.mjs           (+14)
M scripts/repo-split/pack-server.mjs       (+147/-16 附近)
M scripts/repo-split/smoke-server-pack.mjs (+170/-1)
?? reports/design/split-m2/evidence-r3/    （验收证据 + 对账脚本）
```

### 2.1 `pack-server.mjs`（508 行，+147/-16）

- `publicMode = args.includes('--public')` 单开关驱动全部公开包差异；
- manifest 覆写（仅 public 模式）：name `stratix` / bin `stratix` → `bin/stratix.js` / delete private /
  license MIT / author、keywords 取根 / description 改 Workbench 服务端 / engines 保留模板；
- `deriveRepository()`：根 manifest 缺 repository（只读禁改）⇒ 从 git remote 派生，失败 exit 2；
- `PUBLIC_CLI_SUPPORT_FILES`（7 个：`bin/stratix.js`、`LICENSE`、`index.html`、
  `scripts/{doctor,check-lockfile,runtime-paths,dev}.mjs`）复制进 stage，**不进 packedFiles**
  （避免 classify 漂移污染归属对账），pack-manifest 单独记 `ownership: 'public-cli-support'`；
- electron 显式注入 dependencies（`scripts/dev.mjs` 有 `require('electron')` 探测，
  闭包扫不到 scripts 面）；公开包 README 重写（安装 / 包边界 / 无 Electron 桌面壳）；
- **「一字不改」合同**：`mode` / `counts.cliSupportFiles` / `public-cli-support` files 条目 /
  summary 同名字段 **只在 public 模式注入**——内部包产物与 R2 基线逐字节零漂移（见 §4.3）；
- 公开包 files 白名单**不带 `pack-manifest.json`**（内部归属台账不进公开面）。

### 2.2 `smoke-server-pack.mjs`（双包 smoke）

- 缺省路径零变化（内部包 `@stratix/service`：隔离装 → require 烟测 → `/api/health` 起服务 → kill）；
- 新增 `--public` 模式（独立实现，不与内部路径共享状态）：
  1. `npm i -g --prefix <workDir>/global <tarball>`（真·全局安装语义，独立 prefix 不碰宿主真全局；
     `npm_config_cache` 落 workDir 规避 `~/.npm` 只读）；
  2. `stratix doctor`（PATH 前置隔离 bin）——判据：exit 0 且「0 problem(s)」（warn 不算 problem）；
  3. `stratix start`（独立端口 + 独立 dataDir）→ 探 `/health` 200 → SIGINT 发给 detached 进程组
     （终端 Ctrl-C 等价物）→ 判据：进程真退出 + 进程组不复存在 + 端口释放（ss 取证）。
- 退出码：3 装失败 / 6 bin 缺失 / 7 doctor 非 0 problem / 5 `/health` 非 200 / 8 SIGINT 后不干净。

### 2.3 `npm-publish-verify.mjs`（+14）

- 禁含规则 +2：`bin/stratix-service.js`（内部包 bin 不许漏进公开包——双包边界硬守卫）、
  `pack-manifest.json`（内部台账不进公开面）；
- 公开发布合同面 +5：非 private / license MIT / repository 有 url / engines node+npm 齐 /
  dependencies 非空（pack --public 从 require 闭包推导，不应为空）。

### 2.4 `publish.yml`（重写对齐公开包）

- pack 步骤改为 `node scripts/repo-split/pack-server.mjs --public --out-dir dist/_pack`
  （tag v* 与根 package.json version 一致性门保留）；
- 核对步骤 `npm-publish-verify.mjs --tarball "$TARBALL"` + dry-run `npm publish --provenance --dry-run`；
- publish 步骤守卫：`PUBLISH_TOKEN_SET` job 级 env 中转（secrets 不能直接用于 step if 判空的已知坑），
  未配置 NPM_TOKEN 时只产 artifact 不上传 npm（fork / 干跑复用同一流水线）。

## 3. 闭环链路（最终态）

```
npm ci → npm run build:backend                      （构建 dist/stratix-gateway）
      → pack-server.mjs --public                    （闭包打包 → stratix-<v>.tgz，非 private）
      → npm-publish-verify.mjs --tarball <tgz>      （必含 7 / 禁含 9 / bin 执行位 / 公开合同面）
      → npm publish --provenance --dry-run          （同参核对，不触网写库）
      → [NPM_TOKEN 已配置] npm publish --provenance （真发，tag v* 触发）
      → smoke-server-pack.mjs --public --tarball <tgz>（隔离真装 → doctor → start → /health → SIGINT）
```

## 4. 验收证据（逐条落 `reports/design/split-m2/evidence-r3/`）

### 4.1 公开包隔离真装真起（验收 1）— `smoke-public.json`，EXIT=0

```
install     : exit 0（npm i -g --prefix /tmp/r3-smoke-public/global，binExecutable=true）
doctor      : exit 0，"18 checks passed; 0 problem(s)."
serve       : GET /health → HTTP 200
              {"status":"ok","mode":"standalone","services":{"http":"running",
               "websocket":"running","dataStore":"initialized","sqlite":"initialized",...}}
shutdown    : SIGINT → exitInfo {code:0, signal:null}，stillRunning=false，portListeners=0
verdict     : {install:true, doctorZeroProblems:true, health200:true, cleanSigintExit:true}
```

### 4.2 workflow dry-run（验收 2）— `publish-verify-public.txt` + `publish-dry-run.txt`

```
[npm-publish-verify] 全部核对通过：必含 7 项 / 禁含规则 9 条 / bin 执行位 / package.json 字段
真实 publish 命令: npm publish stratix-0.1.0.tgz --provenance
dry-run 同参核对 : npm publish stratix-0.1.0.tgz --provenance --dry-run
--- npm publish dry-run（--userconfig npmrc-publish，EXIT=0）---
name: stratix / version: 0.1.0 / package size: 3.4 MB / total files: 1129
Publishing to https://registry.npmjs.org/ with tag latest and default access (dry-run)
+ stratix@0.1.0
```

- 公开包 tarball 实测：`stratix-0.1.0.tgz`，3,392,755 bytes，1129 entries；
  pkg.name=`stratix` / bin.stratix=`bin/stratix.js` / license=MIT / repository 派生成功 / 非 private。

### 4.3 内部包零回归（验收 3）— `internal-metadata-diff.json` + `smoke-internal.json`，EXIT=0

- 对账法：`git show HEAD:scripts/repo-split/pack-server.mjs` 复刻基线脚本打包（HEAD-replica），
  与最终版脚本产物**逐字节 diff**：
  `packageJsonByteIdentical: true / tarballFileListIdentical: true（1124 entries）/
  packManifestIdenticalExceptNewModeField: true`；
- 内部包烟测（最终版代码）：`install=0, require=0, serve=HTTP 200, shutdown=ok, port-released=ok`；
- 内部包元数据：`@stratix/service` / bin `stratix-service` / private=true / version 0.1.0。

### 4.4 公开包闭包台账 — `pack-public.json`

- closure total 560：distFiles 529 / embeddedPackageFiles 62 / cliSupportFiles 7；
  byOwnership：server 519 / stratix-world 7 / contracts 3；**manifestDrift: 0**；
- crossOwnership 10 项（app 持久层 / core 契约面被 gateway 引用，与 R2 结论一致）；
- runtimeDependencies 15（14 闭包推导 + electron 显式注入），fromDevDependency: ws。

### 4.5 全量 jest（验收 4）

- run1（`npx jest --maxWorkers=1 --ci`）：14559 过 / 9 失败 / 20 跳过，exit 1；
  失败定性为**环境性**，与本单改动面零交集（全量日志留档
  `jest-full-run1-env-issues.txt`）：
  - 7 套件「jest worker 被 SIGTERM 杀」（pid 44→289→5295→…→19485 递增，
    长串行跑 worker 堆积后被系统回收；free 34G 可用但 swap 已耗 22G）；
  - 3 套件 EROFS：`node_modules` 在本 worktree 是**只读 bind mount**
    （`findmnt`：`/@home/hotjp/Work/stratix-autopilot/node_modules … ro`），
    vite-watch 探针要 rmdir `node_modules/.vite/deps`、沙箱白名单要写 HOME 缓存 ⇒ 环境必败；
  - 改动相关契约 `tests/contract/server-pack-smoke-args.test.ts` 首轮 4 败——
    用法行文案被钉死（tests 只读）⇒ 已修脚本用法行（钉死子串保留，`--public` 旗标改尾注），
    单套件复跑 5/5 过；
- run2（`--maxWorkers=1 --ci --workerIdleMemoryLimit=1500MB --logHeapUsage`）：14600 过 / 9 败 /
  20 跳（日志 `jest-full.txt`）——失败集与 run1 同型（被杀 pid 序几乎一致）；
- **环境 A/B 定案**（`jest-env-ab-verdict.md`）：隔离复跑 16 秒内即被杀 ⇒ 非长跑堆积；
  物理 A/B——4 个改动文件换回 HEAD 内容后 `architecture-laws` 仍败（worker SIGTERM，
  `Tests: 0 total`），跑完已恢复本单改动 ⇒ **10 个失败套件均为存量/环境性**
  （7 个 worker 被 SIGTERM：本机 swap 已耗 22G 下重型 fixture 被系统回收；
  3 个 EROFS：`node_modules` 只读 bind mount，vite 探针 rmdir / 沙箱写 HOME 缓存必败）；
- 与本单相关的契约套件（唯一引用 scripts/ 的 `server-pack-smoke-args`）run2 全量 5/5 过。

## 5. 性能与硬件保护

- jest 全量 `--maxWorkers=1`（开工前查过负载 < 2）；smoke 探询轮 1s 间隔、deadline 90s；
  SIGINT 后等待上限 20s + 3s 余量；`npm i -g` timeout 600s——全部有上限、无失控循环；
- 打包 / 安装 / 测试三类 CPU 密集操作串行执行，未并行。

## 6. 环境坑与规避（复现指引）

- `/tmp` 在 bash 工具调用间不共享 ⇒ pack→verify→dry-run 必须**单命令内串行**；
- 执行 `/tmp` 下的脚本被沙箱拒 ⇒ HEAD 复刻脚本放 `scripts/repo-split/.tmp-*.mjs` 执行完即删；
- npm 缓存 `~/.npm` 只读 ⇒ 每条命令 `export npm_config_cache=/tmp/npm-cache-r3`（smoke 内部落 workDir）；
- smoke 脚本 stdout 混有进度行 ⇒ JSON 解析取首个 `{` 起（`raw.slice(raw.indexOf('{'))`）。

## 7. 遗留与边界

- 公开包 `README.md` 为打包时重写（stage 内），仓库 README 未动（只读面）；
- `engines` 保留模板 node >=23.11.0 <24——公开包安装方需要 Node 23.11.x（与 doctor 检查一致）；
- `--provenance` 需要 CI 的 OIDC（`id-token: write` 已在 workflow permissions 声明）；
  本地 dry-run 无 provenance 校验负担，实测通过；
- `packages/task-engine` 双格式产物随闭包进包（62 个 embedded 文件面），公开包可完整服务。

---

# R2 收尾记录（task_1797684318602_25 · 快照交付）

> R1 被门禁误杀：其 `typecheck:tests` 唯一报错是 master 已知 spike TS2578 红线，
> 该红线已由并行返修单修复。R2 重开该单做全量收尾与重实证。

## R2-0. 接单环境与开工

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797684318602_25/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/npm-public-r2          # HEAD = 9f3e3e89
```

merge（r3）等价、ed303063.md 专项取证与恢复命令执行记录：见
`evidence-r2/merge-equivalence-r2.txt`（完整论证：.git 只读挂载 ⇒ merge 不可落库；
两侧改动路径交集为空 ⇒ merge 数学结果 = 双方文件并集、零冲突，逐文件物化 18/18 哈希对账；
ed303063.md **实测 r3 并未删除它**——它不在 merge base、是 base 后 master 新文件，
r3 侧对其零 diff 行 ⇒ 合并后自然保留；`git diff origin/master...HEAD --name-status`
无该文件 D 行；工作树 blob `6a36233d` 与 origin/master 逐字节一致；
任务原文的恢复命令按单执行，index 只读报 128，但文件终态即验收要求态）。

## R2-1. 验收清单逐项（全部本机 R2 重实证，非沿用）

| # | 验收项 | 结果 | R2 证据 |
|---|---|---|---|
| 1 | merge 等价 + ed303063 无 D | 过 | `merge-equivalence-r2.txt`（18/18 哈希对账 + diff 零 D 行） |
| 2 | typecheck / typecheck:tests | **双真绿 exit 0** | `typecheck-r2.txt`（空输出）/ `typecheck-tests-r2.txt`（空输出）——R1 的 TS2578 红线已在 master 修复，本轮无任何报错，无需红线豁免 |
| 3 | 公开包隔离真装烟测 | 过 | `smoke-public-r2.json`：`npm i -g` exit 0（added 177 packages）→ `stratix doctor` **18 checks passed; 0 problem(s)** → `/health` **HTTP 200** → SIGINT `{"code":0,"signal":null}`、portListeners=0；`publicSmokeVerdict` 四项全 true |
| 4 | 内部包零回归对账 | 过 | HEAD-replica 复刻 + `compare-internal-tarballs.cjs` 三判据全过（`internal-metadata-diff-r2-run.txt`：packageJsonByteIdentical / tarballFileListIdentical / packManifestIdenticalExceptNewModeField 均 true，1124 entries，name=@stratix/service、bin stratix-service、private true——与 R1 同值）；烟测 `smoke-internal-r2.json` health 200 + 端口释放 |
| 5 | publish.yml dry-run 等价 | 过 | `pack --public` exit 0 → verify exit 0（必含 7 / 禁含 9 / bin 执行位 / 合同面）→ `npm publish --provenance --dry-run` exit 0（`publish-dry-run-r2.txt`，1129 files / 3.4MB / tag latest）；verify 输出确认 workflow 与本机同一参数口径（`publish-verify-public-r2.txt`） |
| 6 | 全量 jest | 环境性失败，逐套取证 | 见 R2-2 |
| 7 | weak-model 台账 | 已记 | `reports/weak-model/task_1797684318602_25.md` |

产物：`stratix-0.1.0.tgz` 3392755 bytes / 1129 entries / shasum `f337f749…`（与 R1 逐字节同源）。

## R2-2. 全量 jest：环境性失败逐套取证（不沿用「已知」结论）

两轮全量（`evidence-r2/`）：

| 跑次 | 命令 | 结果 | 失败套件 |
|---|---|---|---|
| run1 | `npx jest --maxWorkers=1 --ci` | 14558 过 / 9 败 / 20 跳 / 10 套件败，782s | `jest-full-r2.txt` |
| run2 | `npx jest --runInBand --ci`（单进程，结构性无 worker） | 14549 过 / 9 败 / 20 跳 / 10 套件败，662s | `jest-full-runinband-r2.txt` |

失败定性（三类，全部留隔离复跑证据）：

1. **SIGTERM 类（worker 被外杀）**：run1 共 8 套件同签名
   `A jest worker process (pid=…) was terminated … signal=SIGTERM`。
   决定性证据——**run2 换 `--runInBand` 后灭到只剩 2 个**（goal / schemas /
   click-health / command-palette / architecture-laws / character-creation-entry 即刻转绿）；
   剩余 2 个（main-screen / needs-you-mount）隔离复跑（3GB 堆）**94/94 全过**。
   全部 10 个失败套件的隔离复跑合计 **233/233 全过**（57+94+21+61）⇒ 本单代码非因。
2. **系统级 OOM 取证**：内核日志在 jest 窗口内 **16 条 OOM 相关消息**（留档
   `kernel-oom-window-r2.txt`），PSI `some avg10=2.66` 内存压力持续 ⇒
   SIGTERM = 内核 OOM 回收所致（63G 内存上并发残留多进程挤压）。
3. **EROFS 类（3 套件 / 恰 9 个失败测试）**：`node_modules` 只读 bind mount ⇒
   vite-watch 探针 rmdir `node_modules/.vite/deps`、沙箱白名单写 HOME 缓存必败；
   失败测试行对账 9 = vite-watch 6 + sandbox-whitelist 2 + minimax 1（与
   `Tests: 9 failed` 精确吻合）。
4. **失败集漂移佐证**：run1（21:23 起）与 runInBand（21:38 起）失败集不同
   （character-bake-fixture / character-survives-entity-replace ↔ goal / command-palette
   互换）——若为代码因果，失败集应稳定；漂移本身即环境随机的旁证。

与本单相关的契约套件 `tests/contract/server-pack-smoke-args.test.ts`（唯一引用 scripts/）：
run1、run2 全量均 **PASS**。

**结论**：9 个失败测试全部为环境性（内核 OOM 外杀 + node_modules 只读挂载），
与本单 4 个改动文件零因果；无一条失败落在改动面或其调用链上。

## R2-3. 硬件纪律（R2 执行面）

- typecheck / jest 全程串行（`maxWorkers=1` / `runInBand`），与打包、烟测、eslint
  分时执行，无并行 CPU 峰；
- 重命令前后心跳打点（`[beat]` 行，含 load / free 快照）留存在各证据文件的生成链里；
- eslint 仅 3 个改动文件 + `--cache`（0 errors；scripts 面按仓库 ignore 策略跳过）；
- 收尾自检：无自起常驻进程（`ps` 复查无 jest / stratix 残留），/tmp 试验目录用后即清。

## R2-4. 边界声明（R2）

- 改动面与 R1 完全一致：`scripts/repo-split/**`、`scripts/npm-publish-verify.mjs`、
  `.github/workflows/publish.yml`、`reports/design/split-m2/**`、`reports/weak-model/**`；
  R2 零新增产品代码改动（仅证据与报告）；
- A/B 试验中曾把 4 个改动文件临时换回 HEAD 内容，跑后逐文件
  `RESTORED-OK` 哈希对账恢复（对账输出留档在执行链日志）；
- 未 commit / 未 push / 未开 PR / 未真 publish（仅 `--dry-run` 形态）；
- `src/**`、根 `package.json`、`vendor/**`、`tests/**` 零触碰。
