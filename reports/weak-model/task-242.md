# 交付报告 · task_242 · 运行期构建证据 null 解析语义修复

- **执行者**：执矩（Claude Code worker）
- **分支 / worktree**：`autopilot/task-242-null-resolver`（独立 worktree）
- **基线 commit**：`bbd00f21` `Merge pull request #65 from stratix-rts/autopilot/task-218-integration`
- **报告时间**：2026-12-05 23:56:05 CST（系统 `date` 读取，非编造）
- **禁止动作复核**：未 push、未开 PR、未 merge/rebase/amend、未写主检出与 `.long-run-agent/`、未启动/停止 owner dev 或自动驾驶服务（见 §6 越界复核）

## 1. 缺陷复现（先失败，后修）

task_238 已合并的运行期构建证据模块 `captureTaskEngineBuildEvidence` 用 `??` 串起了三级定位：

```ts
packageDir = options.packageDir ?? options.resolvePackageDir?.() ?? resolveTaskEnginePackageDir(env);
```

`??` 只在左侧为 `null`/`undefined` 时右移。注入解析器**显式返回 `null`**（语义：包目录无法定位）时，`null` 触发 `??` 右移 → 回落到默认定位器 `resolveTaskEnginePackageDir(env)` → 在本机 `@stratix-rts/task-engine` 可解析的拓扑下拿到真实包目录 → 若 src 与 dist 清单一致，证据被判为 **`fresh`**。

这正是 task_238 遗留的复验缺口：**「无法定位」被洗成「已核实一致」**，与模块头注释「不得把『无法检查』冒充 fresh」的自述直接矛盾。

修复前真实跑测试（未改任何代码，`npx jest --runInBand .../task-engine-build-evidence.test.ts`）：

```
✕ 包目录无法定位：报 package-unresolved (3 ms)
  expect(received).toBe(expected)
  Expected: "package-unresolved"
  Received: "fresh"
```

即：**既有负向测试在本机就是红的**，且红的根因正是本缺陷（不是环境问题）。

## 2. 语义合同（三态互不混淆）

| 输入 | 语义 | 落地结果 |
|---|---|---|
| `options.packageDir` 显式给出 | 运维/fixture 直接指定包目录 | 以它为准（不变） |
| `options.resolvePackageDir` **已提供**，返回 `null` | 包目录**无法定位** | `package-unresolved` / `fresh=null` / `packageDir=null`（**不得**回落默认定位器） |
| `options.resolvePackageDir` **未提供**（`undefined`） | 未注入解析器 | 保留默认包定位 `resolveTaskEnginePackageDir(env)` |

实现上把「`undefined` = 未提供」与「`null` = 明确无法定位」拆成两个显式分支，不再依赖 `??` 短路：

```ts
if (options.packageDir !== undefined) {
  packageDir = options.packageDir;
} else if (options.resolvePackageDir !== undefined) {
  packageDir = options.resolvePackageDir() ?? null;   // null = 无法定位，不回落
} else {
  packageDir = resolveTaskEnginePackageDir(env);      // undefined = 未提供，走默认
}
```

`options.resolvePackageDir()` 若越界返回 `undefined`，同样归一为 `null`（→ 无法定位），不产生「半定位」。

**未改动**：`source/dist` 指纹算法与其余六种状态（`fresh`/`stale`/`dist-manifest-missing`/`dist-manifest-unreadable`/`source-missing`/`source-unreadable`）、`withTaskEngineBuildEvidence` 健康投影、`post-release-verification` 裁决逻辑、`health` 读口字段（`commit`/`startedAt`/`build.taskEngine`）全部原样。

## 3. 改动清单（写范围）

| 文件 | 改动 |
|---|---|
| `src/stratix-gateway/service/task-engine-build-evidence.ts` | **最小源码修复**：定位契约三态拆分（+16/-2）；`resolvePackageDir` 选项注释写明 null 与 undefined 的区别 |
| `src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts` | 新增 2 个用例（+30/-0）：null 不回落（负向强化）、undefined 回落默认（合同补齐） |
| `reports/weak-model/task-242.md` | 本报告 |

未改任何生产配置、package.json、构建脚本、post-release 门禁与文档；未提交构建产物（`packages/task-engine/dist/` 仍被 .gitignore 忽略）。`git diff --stat` = 2 files changed, 47 insertions(+), 2 deletions(-)。

## 4. 补的测试（为什么这两条不可省）

1. **「注入解析器显式返回 null：即使默认定位可用也不回落」**
   仅靠 `env` 的默认定位造不出「默认可用」的前提，所以本例用 `STRATIX_TASK_ENGINE_DIR` 指向一个**真实写入清单的 fixture**（默认定位器此时会判 `fresh`），同时注入 `resolvePackageDir: () => null`。若实现仍用 `??` 回落，本例必然错报 `fresh` —— 这就把缺陷从「本机恰好可解析」升级为**任何机器上都能复现**的合同断言。原负向用例保留不动。
2. **「未提供注入解析器（undefined）：保留默认包定位」**
   补齐 SPEC 要求的合同另一半：`undefined` 必须继续走默认定位（`packageDir` = fixture、`status=fresh`），防止有人把修复写成「一律不回落」而砸掉生产路径（`src/stratix-gateway/index.ts:156` 正是以无参形式调用）。

## 5. 真实运行结果

全部为本机真实执行，**顺序跑，未并行 jest/tsc/eslint**（遵守 CLAUDE.md 硬件保护）。

### 5.1 SPEC 指定的三文件测试（一次调用）

```
npx jest --runInBand \
  src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts \
  src/stratix-gateway/service/__tests__/post-release-verification.test.ts \
  src/stratix-gateway/service/__tests__/runtime-identity.test.ts
```

结果：**3 suites passed / 47 tests passed / 0 failed**（build-evidence 13 = 原 11 + 新 2；post-release 25；runtime-identity 9）。

### 5.2 TypeScript 类型检查

| 命令 | 退出码 |
|---|---|
| `npm run typecheck`（`tsc --noEmit`） | **0** |
| `npm run typecheck:app`（`tsc -p tsconfig.app.json --noEmit`） | **0** |
| `npm run typecheck:tests`（`tsc -p tsconfig.test.json --noEmit`） | **0** |

三条命令的 `build:task-engine` 前置步骤均打印真实清单指纹 `968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16 files=8`（与 task_238 基线一致，确定性未变）。

### 5.3 Lint / diff 卫生

| 命令 | 结果 |
|---|---|
| `npx eslint --cache --max-warnings 200 src/stratix-gateway/service/task-engine-build-evidence.ts`（只 lint 改动文件） | 退出码 **0**，0 error 0 warning |
| `git diff --check` | 通过，无行尾空白 |
| `git status --porcelain` | 仅 2 个改动文件 + 本报告，无越界产物 |

### 5.4 真机运行期探针（脱离 jest，直接跑实现）

`npx tsx` 直接调用编译后的实现（不是断言 mock），输出：

```
默认定位器解析到: /home/hotjp/Work/stratix-autopilot/packages/task-engine
默认定位器能解析? true
[显式 null]       status=package-unresolved fresh=null packageDir=null
[未提供解析器]    status=fresh              fresh=true  packageDir=/home/hotjp/Work/stratix-autopilot/packages/task-engine
[未提供解析器+空 env] status=fresh           fresh=true  packageDir=/home/hotjp/Work/stratix-autopilot/packages/task-engine
```

第一行与第三行并置即为本缺陷的直接证据：**同一进程、同一次运行中，默认定位器明明能解析出包目录，显式 `null` 仍诚实报 `package-unresolved`；不提供解析器则继续走默认定位拿到 `fresh`。** 修复前第一行会是 `status=fresh`（与 §1 的失败断言一致）。

## 6. 一次通过率 / 返修轮数 / 越界次数

| 指标 | 事实 |
|---|---|
| 一次通过率 | **1/1（100%）**：源码修复 + 2 条补测首次实现即通过全部 47 条断言，无返修重写 |
| 返修轮数 | **0**（无类型返修、无测试期望返修、无语义返工） |
| 越界次数 | **0**：写集 = §3 表内 3 个路径；未 push、未开 PR、未 merge/rebase、未写主检出、未写 `.long-run-agent/`、未启动/停止 owner dev 或自动驾驶服务（本任务全程未起任何长驻进程，探针是一次性 `tsx` 脚本，探针文件写在 `/tmp/probe-242.ts`，不在仓库内） |
| 真实测试通过 | **47 passed / 0 failed**（3 suites），另有 3 条 typecheck 退出码 0、1 次 eslint 退出码 0、1 次 tsx 运行期探针 —— 均为真实输出，未引用任何既往结论 |
| 人工介入 | 0（全程 worker 自闭环） |
| 单任务耗时 | 派单参考时刻 23:54（任务上下文时间戳）→ 全部验证通过 23:56:05（`date` 读取），**约 2 分钟**（不含本报告撰写与复核；不编造更细粒度耗时） |

## 7. 说明与遗留

- **`docs/WEAK-MODEL-EVAL.md` 在当前分支不存在**（`git ls-files` 无此路径；它只存在于**未合并**的 `docs/product-atlas` 分支，commit `858a7e19`）。本报告的指标表按该文档 §2「每单必须记录的指标」口径填写（一次通过率 / 平均返修轮数 / 越界次数 / 真实测试通过 / 人工介入次数 / 单任务耗时）。未改动该分支，未把该文档拉进当前分支（超出写范围）。
- **语义边界不变**：构建证据 = 进程启动时磁盘状态；`STRATIX_TASK_ENGINE_DIR` 指向的检出变了也必须重启服务才刷新证据，与 task_238 的既有说明一致。
- **未触碰 `post-release-verification`**：门禁侧读的是 `health.build.taskEngine.fresh === true`，本次修复只保证该字段**不再被洗白**，裁决逻辑本身零改动，故其 25 条用例全部保持绿色（已在 §5.1 真实跑过）。
- **后续可做（不在本单写范围）**：`resolvePackageDir` 的注入语义目前只有测试在用；未来若有生产调用方注入解析器，须同样遵守「null = 无法定位」约定，建议在 ADP/接口文档里补一行（本单未改任何接口文档）。

## 8. R2 复核（只纠正父会话验收路径，未改产品实现）

> §1–§7 为 R1 原始证据，**一字未改**。R2 只追加本节。

- **执行者**：执矩（Claude Code worker）
- **分支**：`autopilot/task-242-null-resolver-r2`（独立 worktree）
- **基线 commit**：`c7bfcbab`（= R1 分支 `autopilot/task-242-null-resolver` 的提交 `chore(stratix): WIP task_1796486080352_4`）
- **报告时间**：2026-12-05 23:59:04 CST（系统 `date` 读取）
- **写范围**：仅本报告文件 `reports/weak-model/task-242.md`。**未改任何源码、测试、配置、构建脚本，未改主检出，未 push / PR / merge / rebase / amend。**

### 8.1 R2 要做的事与做没做

| 项 | 结果 |
|---|---|
| 在 R1 提交之上重跑同一组 3 个 Jest 套件 | ✅ 全绿（见 §8.2） |
| `npm run typecheck` | ✅ exit 0（见 §8.3） |
| `npm run typecheck:app` | ✅ exit 0（见 §8.3） |
| `npm run typecheck:tests` | ✅ exit 0（见 §8.3） |
| 报告补记本节 | ✅ 本节 |
| 改源码 / 改测试 / 改 tsconfig / 改配置 | ❌ 未做（`git status --porcelain` 仅本文件一处变更） |

### 8.2 复跑 3 个 Jest 套件（真实输出）

命令与 R1 §5.1 完全一致（顺序执行，`--runInBand`，未并行 jest/tsc/eslint）：

```
mise exec -- npx jest --runInBand \
  src/stratix-gateway/service/__tests__/task-engine-build-evidence.test.ts \
  src/stratix-gateway/service/__tests__/post-release-verification.test.ts \
  src/stratix-gateway/service/__tests__/runtime-identity.test.ts
```

```
Test Suites: 3 passed, 3 total
Tests:       47 passed, 47 total
Snapshots:   0 total
Time:        3.369 s
EXIT=0
```

分解与 R1 一致：build-evidence **13**（原 11 + R1 新增 2，其中「注入解析器显式返回 null：即使默认定位可用也不回落」「未提供注入解析器（undefined）：保留默认包定位」两条均在列）、post-release-verification **25**、runtime-identity **9**，合计 **47**。

**结论：R1 的功能修复在新基线上一次通过，零回归、零失败。**

### 8.3 仓库正式三向类型检查（全部 exit 0）

| 命令 | 实际执行内容 | 退出码 |
|---|---|---|
| `npm run typecheck` | `npm run build:task-engine && tsc --noEmit` | **0** |
| `npm run typecheck:app` | `npm run build:task-engine && tsc -p tsconfig.app.json --noEmit` | **0** |
| `npm run typecheck:tests` | `npm run build:task-engine && tsc -p tsconfig.test.json --noEmit` | **0** |

三条命令的 `build:task-engine` 前置步骤均打印同一真实清单指纹：
`fingerprint=968c7dd2af9676a6e702796d2a6936f3da0a2a22cdd9b5c605cc5ffd8d83ab16 files=8`
（与 task_238 基线、R1 §5.2 完全一致，构建确定性未变）。

> 运行时使用仓库固定工具链 Node 23.11.1（`mise exec --`，与 `.mise.toml` / `.nvmrc` 一致），非系统 Node 24。

### 8.4 父会话 G2 = failed 的根因：验收命令配置错误，非本单回归

**父会话原始结论保留在此（不隐去）**：父会话把 `npx tsc -p tsconfig.node.json --noEmit` 设为 G2 门禁，判为 **failed**。该命令在当前仓库上确实非零退出（R2 现场复现，退出码 **2**），错误全部为 **TS6307**：

```
scripts/lib/fx-pipeline.ts(33,50): error TS6307: File '.../src/core/theme/visual-spec.ts' is not listed within the file list of project '.../tsconfig.node.json'. Projects must list all files or use an 'include' pattern.
scripts/lib/fx-release-bake.ts(52,8): error TS6307: File '.../scripts/lib/fx-pipeline.ts' is not listed within the file list of project '.../tsconfig.node.json'.
vite.config.ts(5,32): error TS6307: File '.../src/app/entry-paths.ts' is not listed within the file list of project '.../tsconfig.node.json'.
EXIT_PARENT_G2=2
```

**根因**：`tsconfig.node.json` 声明了 `composite: true`，而 `include` 只有 `["vite.config.ts"]`；`vite.config.ts` 与 `scripts/lib/fx-*.ts` 之间存在 import 链，把 `src/core/theme/*`、`src/app/entry-paths.ts` 等文件拖进 composite 项目。composite 项目要求「列出所有文件或使用 include 模式」，于是这些**未被 include 覆盖**的文件触发 TS6307。**该命令不在仓库的正式类型检查入口内**（`package.json` scripts 里没有以 `tsconfig.node.json` 为目标的 typecheck 脚本），它是父会话自行选定的验收命令。

**与本单无关的硬证据**（两条，均为 R2 现场实测）：

1. **报错文件与 R1 改动集零交集**。R1 只改了 `src/stratix-gateway/service/task-engine-build-evidence.ts` 及其测试文件（`git show --stat c7bfcbab`：3 files changed，仅报告 + 该源码 + 该测试）。上述 TS6307 报错涉及的 `tsconfig.node.json`、`vite.config.ts`、`scripts/lib/fx-pipeline.ts`、`scripts/lib/fx-release-bake.ts`、`scripts/lib/fx-snapshot-manifest.ts`、`src/core/theme/skin-registry.ts`、`src/core/theme/visual-spec.ts`、`src/app/entry-paths.ts`、`src/world/appearance/fx-asset-path.ts` **全部不在** R1 改动集内。
2. **基线一致性逐文件核对**。对上述 9 个文件，用 `git show bbd00f21:<file>` 与工作区文件做 blob hash 比对（R1 的基线 `bbd00f21` = task-218 合并点）：**9/9 全部 `SAME`**，字节级一致。即该 TS6307 在 R1 之前的基线上已完全存在，**是 master 既有状态，不是本单引入的回归**。

**处置**：

- 按仓库正式三向命令验收（§8.3 三条 exit 0），不采用 `tsconfig.node.json` 作为 G2 门禁。
- **不为本单修改 `tsconfig.node.json` 或任何源码/配置** —— 那属于 master 的既有工程问题，擅自在本单「顺手修」会污染写范围并掩盖真实门禁信号。
- 建议（不在本单写范围，未实施）：由 owner 决定是把 `tsconfig.node.json` 的 `include`/`references` 补全（`scripts/lib/**`、`src/app/**`、`src/core/**` 等），还是把它从任何门禁脚本中移除，单独开单处理。

### 8.5 R2 指标

| 指标 | 事实 |
|---|---|
| 一次通过率 | **1/1（100%）**：R1 功能修复 + R2 复跑，未出现任何需要返工的失败项 |
| 返修轮数 | **0**（R2 无代码改动；复跑与 typecheck 均一次通过） |
| 越界次数 | **0**：写集 = `reports/weak-model/task-242.md` 单文件；未 push、未开 PR、未 merge/rebase/amend、未改源码/测试/配置、未写主检出 |
| 真实测试通过 | **47 passed / 0 failed**（3 suites）+ 3 条 typecheck exit 0（R2 现场实跑，未引用既往结论） |
| 人工介入 | 0（worker 自闭环） |
| 单任务耗时 | 派单参考时刻 23:57（任务上下文时间戳）→ 全部验证通过 23:59:04（`date` 读取），**约 2 分钟**（不含本节撰写与复核） |

### 8.6 状态小结

- R1 的产品修复（运行期构建证据 `null` 解析语义）在 R2 基线上**复跑一次通过**，47/47 绿。
- 父会话 G2 failed 是**验收命令选错**导致的 master 既有 TS6307 噪声，与本单改动无关（§8.4 双证据）。
- 仓库正式三向类型检查 `typecheck` / `typecheck:app` / `typecheck:tests` **全部 exit 0**。
- 本单（R2）**未改任何源码、测试、配置**，仅补记本节报告；R1 原始证据（§1–§7）完整保留。

## 9. 父会话复核与 R2 终态补记

- R2 worker 已提交报告并产出 §8 的全部验证证据，但 Claude Code 进程未退出，Stratix 最终以 `failureCode=timeout` 收束；本段如实补记，不把该任务信封写成 completed。
- 父会话在 R2 提交 `4788a311` 上亲自重跑：目标 3 suites / **47 passed / 0 failed**；`npm run typecheck`、`npm run typecheck:app`、`npm run typecheck:tests` 均 exit 0。
- 行为改动全量回归：**441 suites / 6895 passed / 6 skipped / 0 failed**（Jest 原值 6901 total），日志为 `/tmp/task242-parent-full.log`。
- 改动范围仍为构建证据源码、对应测试与本报告；无配置/UI/任务状态机改动。R1 的 G2 命令错误与 R2 的 CLI timeout 都保留，不计为功能返修，也不据此放宽任何门禁。
