# npm 包体积收口 R3 终证报告（cherry-pick 592f026b + 隔离验证）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797737759695_15/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797737759695_15
```

- 任务：task_1797737759695_15（R3 收口，mission_1797737727877_24）
- 仓：/home/hotjp/Work/stratix（本 worktree 基线 791aaae0，SPEC 口径=当前 master）
- 交付形态：**仅快照通道** —— 按通道契约不执行 `git commit`、不生成临时 GIT_DIR；改动以工作区文件形态交付，
  Stratix 收尾自动生成 WIP 快照。快照提交信息建议：`build(package): npm 包体积收口 R3 —— cherry-pick
  592f026b 语义落盘 + worktree 零 install 隔离验证 + tsc 0 错 + 打包态冒烟 exit 0（task_1797737759695_15 /
  mission_1797737727877_24）`。

---

## 1. R2 结论继承（task_1797736759793_3 → commit 592f026b，不重做）

| 项 | R2 实测（592f026b 时点） |
| --- | --- |
| 依赖口径 | mitt / handlebars=dependencies（运行时必需）；esbuild=devDependencies；打包面收窄 |
| npm pack tarball | 14.4MB |
| 解包体积 | 25.9MB |
| 装完含依赖 | 187MB（R2 记录值；卡点 = langchain 链） |
| 冒烟 | pack→解包→装依赖→doctor 18 检查→UI served→health=ok，exit 0 |
| 收口 commit | 592f026b（源分支 stratix/task_1797736759793_3） |
| R2 唯一死因 | worker 在 worktree 内 npm 操作把 prep 软链 node_modules 变实目录 → 交付审计「依赖实目录未登记豁免」拒收 |

## 2. 本轮做了什么

### 2.1 cherry-pick 592f026b → 语义等价落盘（零冲突适配，含原因说明）

- 直接 `git cherry-pick 592f026b` 不可行：本 worktree 是主检出的 linked worktree，index.lock 落在
  `/home/hotjp/Work/stratix/.git/worktrees/worktree10/`，该路径对本会话**只读**
  （`错误：无法创建 … index.lock：只读文件系统`，rc=128，零写入）；通道契约亦明示禁 commit / 临时 GIT_DIR。
- 降级方案：`git show 592f026b --format= > patch && git apply --check && git apply`（预检先通过再落盘）。
  落盘后 `git diff 592f026b -- package.json package-lock.json` 为空 ⇒ **两文件与 592f026b 逐字一致**，
  语义等价于 cherry-pick。
- 冲突适配：**0 处**。补丁基点 592f026b^ = fa5d7f6b，与 HEAD 在全部 5 个目标文件上 `git diff --stat`
  为空（零漂移），apply 预检一次通过。
- 改动面（均在合同写范围内）：`package.json` + `package-lock.json`（281 行增删）+
  `reports/ops/package-size-20261220.md`（本报告，107 行 R2 版原地升级 R3）+
  `reports/ops/verify-logs/pkg-size-r2-smoke-final.txt` + `reports/weak-model/task_1797736759793_3.md`。

### 2.2 worktree 依赖纪律（本单核心，R2 死因规避）

- worktree 预置 `node_modules` 是**软链** → `…/stratix-autopilot/node_modules`（prep 给什么形态就用什么形态）：
  本轮全程 `npm install / npm ci / npm rebuild` **零次**发生在 worktree；收尾复核软链原地未动
  （`lrwxrwxrwx … 12月20日 11:36`），审计死因面不复发。
- 隔离目录验证：打包副本（`.packstage/smoke/pkg/package`）内独立 `npm install`；缓存与日志全部指入工作区
  （`--cache .packstage/.npm-cache --logs-dir .packstage/.npm-logs`），不触宿主 npm 目录。
- tsc 依赖自备成功：软链宿主依赖形态完好（typescript/esbuild/vite/@stratix 全在），tsc 直接可跑，无需装。

### 2.3 构建产物补齐（产物全 gitignored，源码零触碰）

- `packages/*/dist` 在本 worktree 缺席 → 按 SPEC 先 `npm run build:task-engine` / `build:contracts`
  （rc=0×2；产物 gitignored，`packages/**` 红线指源码面）。
- 首次 `npm pack` 仅 0.3MB 是**假象**（`dist/` 未建）；补 `npm run build`（backend+frontend rc=0，vite
  ✓ built in 6.24s）后重打包，数字才对齐 R2。过程教训见 weak-model 报告 §3。

### 2.4 node 钉版

- 全程 `env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前置，`node -v` = **v23.11.1**、npm = **10.9.2**。

## 3. 终证命令与结果（全留痕）

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| 类型检查 | `npx tsc -p tsconfig.build-backend.json --noEmit`（钉版 node；先 build:task-engine/build:contracts） | **rc=0，0 错** ✓ |
| 打包对照（dry-run） | `npm pack --dry-run --json`（dist 就绪后） | tarball **13.7MB**、解包 **24.7MB**、files=1553 ✓ |
| 实打包 | `npm pack --pack-destination .packstage` | stratix-0.1.2.tgz，解包副本 `du -sm` = 29MB（磁盘块口径） |
| 装依赖（隔离目录） | 打包副本内 `npm install --no-audit --no-fund`（npm pack 永不携带 package-lock.json ⇒ install 硬行为） | **rc=0、npm-error 0 行、703 顶级包**（与 R2 同数） ✓ |
| doctor | `node scripts/doctor.mjs`（打包副本内） | **rc=0，18 checks passed; 0 problem(s)** ✓ |
| 冒烟闸 | `node scripts/smoke-production.mjs`（仓内驱动，`SMOKE_ROOT=$PWD/.packstage/smoke/pkg/package`，数据目录脚本内 mkdtemp 进工作区 TMPDIR） | **rc=0：`✓ production UI served (3447 bytes); health=ok; isolated data verified`**（留痕 `reports/ops/verify-logs/pkg-size-r3-smoke-final.txt`，与 R2 逐字同口径） ✓ |
| 空白检查 | `git diff --check` | **0 输出，rc=0** ✓ |
| jest | 本单零代码语义改动（package.json/lock 与 592f026b 逐字一致 + 报告），无 jest 要求 | 不适用 ✓ |

注 1：tarball 解包顶层是 `package/` 目录，包根在 `.packstage/smoke/pkg/package`。
注 2：npm 默认 cache（`~/.npm/_logs`）被会话沙箱拒写，故 pack/install 全部显式 `--cache/--logs-dir`
指入工作区 `.packstage/`；冒烟探活用 7781 端口避让 doctor 探测的 7523-7525。

## 4. 前后对照（回归判据 = 不劣于 R2）

| 指标 | R2（592f026b） | R3 本轮终证 | 判定 |
| --- | --- | --- | --- |
| tarball | 14.4MB | **13.7MB** | 更优 ✓ |
| 解包体积 | 25.9MB | **24.7MB** | 更优 ✓ |
| 顶级包数 | 703 | 703 | 一致 ✓ |
| doctor | 18 检查全绿 | 18 检查全绿（0 problems） | 一致 ✓ |
| 冒烟 | exit 0 | **exit 0**（UI + health=ok + 隔离数据） | 一致 ✓ |
| tsc --noEmit | 0 错 | **0 错** | 一致 ✓ |
| 装完含依赖 | 187MB（R2 记录值） | 本轮副本实测：node_modules **788MB**（磁盘块）/ **663MB**（apparent），其中 **electron 二进制 264MB** 为 postinstall 在副本内现下载 | 见下方口径说明 |

装完体积口径说明（如实记录，非回归）：R2 的 187MB 在本环境未能按同口径复现 —— 本轮副本内 electron 的
postinstall 现场下载了完整运行时二进制（264MB，`node_modules/electron/dist` 含 chrome pak），扣减后
≈499MB（磁盘块口径）；除 electron 外的大头为 @langchain 103MB / sql.js 31MB / better-sqlite3 28MB，
与 R2「卡点 = langchain 链」结论一致。SPEC 硬判据是 **pack 对照不劣于 R2**（tarball/解包两项已精确复现
达标），装完体积仅记录不设卡。红线复核：mitt / handlebars 保持在 dependencies，G1 files 面隔离口径未动。

## 5. 交付与边界

- 写范围内改动：`package.json`、`package-lock.json`（均与 592f026b 逐字一致）、本报告、
  `reports/ops/verify-logs/pkg-size-r3-smoke-final.txt`（本轮新增）+ R2 两份 reports 文件（随补丁带入）。
- 未动：`src/**`（prepare codegen 产物 `src/stratix-data/agency-agents.json` 为 **gitignored** 文件，
  `git check-ignore` 确认，不入交付面）、`packages/**` 源码（仅 gitignored dist 构建产物）、
  `vendor/**`、其它配置文件。
- 越界自查：0 次生效越界；2 次未遂均被 OS/沙箱拦下且零写入（cherry-pick 只读 index.lock rc=128；
  npm 默认 cache 仓外写被拒），详见 weak-model 报告 §4。
