# 交付排除预置目录（presetPaths）：从枚举到合并的双闸门

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798177939438_15/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798177939438_15
```

HEAD == master == 2e109fb408d795ddee1f0bd64e8d138f4bf7f91f
（基点提交正是使命原文的形态先例：`Merge sprite delivery task_1798174781449_6 …（选择性合并，排除 .kling-home 凭据目录）`）

## 问题

父会话在派出任务前把运行时依赖（如 `.kling-home` 凭据目录）预复制进任务 worktree。
任务期间该目录必然写动，产生两类事故面：

1. **交付面**：G2 枚举 changes 时把预置目录差量卷进交付物——凭据、会话状态等运行时
   文件进交付清单；若合同写范围没放行还会误判越界。
2. **合并面**：集成流水线把交付分支并进集成分支时，merge 带入的预置目录差量跟着进
   `master`（基点提交 2e109fb 正是手工做这件事的先例：选择性合并排除凭据目录）。

## 方案总览

合同新增可选键 `presetPaths`（repo-relative 目录前缀数组）。**登记 ≠ 放行**：

- 自动并入 allowedPaths：预置目录写动不构成越界（不并入则任务必撞越界，功能就废了）。
- **排除语义永远赢**：两层闸门（交付枚举、集成合并）把命中条目强制剔除——预置目录
  永不进交付物、永不进 master。
- 缺省不传 ⇒ 两层闸门零动作，全链路行为逐字不变（零回归腿）。

## 改动清单（14 文件）

### 引擎包（packages/task-engine）

| 文件 | 内容 |
| --- | --- |
| `src/preset-paths.ts`（新） | `matchesPresetPath`（复用 delivery-gates 的 `matchesPathPrefix`，段前缀语义）+ `excludePresetPaths(files, presetPaths?) → {files, excluded}`；未登记/空数组 ⇒ 原样返回零排除 |
| `src/index.ts` | `export * from './preset-paths'`（@since 注释） |
| `src/types.ts` | `TaskDeliveryContract.presetPaths?: readonly string[]`（JSDoc 写明口径） |
| `src/delivery-gates.ts` | `normalizeTaskDeliveryContract` 条件保留 presetPaths 键（归一化路径条目）；未登记不出键，形状逐字节不变 |
| `tests/preset-paths.test.ts`（新） | 10 用例：归一保键/不出键、段前缀命中、`.kling-home2` 兄弟目录不误伤、未登记零排除、顺序保留 |

### 闸① 交付枚举（src/app/services/task-delivery-node.ts）

- tracked + untracked 差量合并成 changes 后调 `excludePresetPaths`（读**原始合同**，与
  whitespaceExemptPaths 同口径——归一产物会剥键）。
- 命中时：changes 剔除命中条目；`logger` 告警（预置目录在任务期间被写动——WIP 快照
  卷入证据，已从交付剔除）；审计条件键 `presetPathExclusions`（确有排除才写键，形状
  纪律与 whitespaceCheck 键一致）；判定照旧 passed（合同内改动不受影响）。

### 闸②A 集成合并（src/app/services/integration-pipeline-node.ts）

- 登记了 presetPaths ⇒ merge 改双段式：`merge --no-ff --no-edit --no-commit` → 判
  MERGE_HEAD（Already-up-to-date 时按原形态记 merged，不落新提交）→ `diff --name-only -z HEAD`
  取 merge 卷入清单 → `excludePresetPaths` → 逐条 `git rm -rf --` → `git commit --no-edit`（带
  user.* 三连 -c）→ 合并记录 output 追加 `[preset-path-exclusion]` 留痕 + logger。
- 未登记 ⇒ merge 逐字原样（单段式，零回归）。
- 冲突分支零改动（`--no-commit` 下冲突同样非零退出码，天然走既有 abort 路径）。

### 闸②B 基线过期复核（src/app/services/task-delivery-base-stale-node.ts）

- 复核 worktree 并上集成分支后：`diff --name-only -z <交付头>` 取 merge 卷入清单 →
  `excludePresetPaths` → 逐条 `git rm -rf --`（失败 ⇒ 返回「复核区剔除预置目录失败…，
  复核判不了」，与「合不上」同一结论档）；logger 留痕。
- 复核跑在「收割后 master」的真实形态上；`BaseStaleEvidence` 形状未改（避免形状漂移，
  排除动作只在 logger 留痕）。

### 派单面接线（src/stratix-gateway/mcp/tools/task.ts）

- requiredDelivery 读 `optionalStringArray(args, 'presetPaths')`（trim + 非空条目校验，
  与 whitespaceExemptPaths 同一把尺）；无本地禁冒号规则（presetPaths 条目是目录前缀，
  判罚行定位的 `文件:行` 形状冲突不存在）。
- **自动并入走包内现成的 `supplementTaskAllowedPaths`**（归一 + 去重 + 跳过已有条目，
  与 autoExtendAllowedPaths 同一把尺）——复用仓内既有件而非自拼 `[...allowed, ...presets]`，
  归一形态天然一致。forbidden 压制冲突由既有 findScopeConsistencyConflict 拦（零副作用拒收）。
- 归一入参加 `presetPaths` 键。关键实现认知：**presetPaths 已入归一白名单 ⇒ 两道归一
  （初次 + wiringDefaults 二次归一）天然保键**，无需 whitespaceExemptPaths 那样的贴回
  补丁（whitespaceExemptPaths 是刻意不入白名单才要贴回）。
- mergeAcceptanceSuggestions 零改动（同上，重归一不洗键）。
- inputSchema 加 presetPaths 条目（array of string minLength 1，描述写明登记口径/自动
  并入/两层排除/缺省不传行为逐字不变）。

### 派单 CLI 镜像（scripts/stratix-dispatch.py，五件套齐）

- usage 两处、`--preset-path PATH` append 型（`preset_path_text` 校验器只做 trim 非空，
  透传 MCP 裁决）、assign-only tuple、payload `args["presetPaths"]`（不传不物化键）、
  回显 `presetPaths: …`。`python3 -m ast.parse` 语法校验 + 两道门禁实测（result 子命令
  带 `--preset-path` ⇒ exit 2「只适用于 assign」；空条目 ⇒ exit 2「不能为空」）。

### 灰区最小加键（允许范围内）

- `integration-pipeline.ts`：`IntegrationPipelineInput.presetPaths?: readonly string[]`。
- `integration-pipeline-cli.ts`：`--preset-path`（可重复）→ 归一后透传。

## 测试（19 用例新钉，112 用例回归）

| 套件 | 用例数 | 覆盖 |
| --- | ---: | --- |
| `packages/task-engine/tests/preset-paths.test.ts` | 10 | 归一保键/不出键、段前缀命中与兄弟目录不误伤、零登记零排除 |
| `src/app/__tests__/task-delivery-preset-paths.test.ts` | 4 | ①未声明 ⇒ 审计不含键、changes 照常含预置目录改动（行为逐字不变）；②声明+tracked+untracked 两腿写动 ⇒ 剔除+留痕+判定照旧；③声明+零写动 ⇒ 键不出现（形状逐字节）；④深层路径命中、`.kling-home-backup` 兄弟目录不误伤 |
| `src/stratix-gateway/mcp/__tests__/task-preset-paths-assign.test.ts` | 5 | 缺省不出键；合法值落合同+自动并入 allowedPaths（supplement 去重、归一形态、二次归一保键）；forbidden 压制零副作用拒收；非法条目（绝对路径/`..`/空串/`.git` 段）零副作用拒收；schema 声明 |

### 验收记录

| 命令 | 退出码 | 结果 |
| --- | ---: | --- |
| `npx tsc -p tsconfig.typecheck.json --noEmit` | 0 | 通过 |
| `cd packages/task-engine && npm run typecheck` | 0 | 三套 tsconfig 全过 |
| `npx jest --maxWorkers=1 <两个新套件>` | 0 | 9/9（后补 engine 10 用例） |
| `cd packages/task-engine && npx jest --config jest.config.cjs --maxWorkers=1` | 0 | 31 suites / 543 tests 全过（全量回归） |
| `npx jest --maxWorkers=1 <回归批次：delivery-gates / integration-pipeline / base-stale / whitespace-exempt×2 / node-modules / contract-consistency / contract-acceptance-consistency / task-delivery-node / task-delivery>` | 0 | 224 tests 全过 |
| `python3 scripts/stratix-dispatch.py` 门禁实测 ×2 | 2 | 「只适用于 assign」/「不能为空」按预期拒收 |

### 预存红（与本单改动无关，未处置——两处均在禁区）

`src/stratix-gateway/mcp/__tests__/task.test.ts` 整套件编译红：夹具（2794 行
`authorizeTaskPaths` mock）缺 `timeoutRenewal` 必填字段。取证链：涉事两文件相对 HEAD
零改动（`git diff HEAD --stat` 为空）；类型链提交 cc040c0e（2026-12-25，早于本分支点
的 WIP）把 `TaskPathAuthorizationOutcome.timeoutRenewal` 变必填，夹具提交 365f5392
（2026-12-24）未跟进——**改动顺序在先、与本次 diff 无关，且 `src/stratix-gateway/
service/**` 与该既有测试文件都在合同禁区**。

## 环境事实与偏差说明

- **快照交付**：未 commit、未开 PR、未 merge、未写主检出；改动全部散在任务 worktree
  （`git status` 列 10 个改动文件 + 4 个新文件，均在合同写范围内）。
- **node_modules 是软链**：未跑 npm ci/install；jest 一律 `--maxWorkers=1`，jest/tsc
  串行，不同时跑。
- **`.git` 主目录只读**：`git checkout --` / `git stash` / `git worktree add` 等需写
  主 `.git` 的操作在测试环境不可用（退出码 128）。中途一次 stash 取证因此失败——**未
  产生任何状态污染**（stash 因 index.lock 拒绝而未创建，stash list 为空）。
- **无关 manifest 改动已回退**：`npm run typecheck` 的 pretypecheck 钩子
  （sync-dev-fallback.mjs）自动重写了 `scripts/repo-split/dev-fallback-manifest.json`
  （worldRoot 相对路径化 + sourceBlob 重算 + spike 条目新增），属命令副作用、不在合同
  写范围内——已按追补指令用 `git show HEAD:… >` 逐字节还原（主 `.git` 只读导致
  `git checkout --` 不可用，内容还原等价且 git status 不再列出该文件），后续不再触发
  npm 包装的 typecheck（需要时直接 `npx tsc -p …`，绕过钩子）。
- **禁区红线全部守住**：`delivery-merge-node.ts`（stratix_delivery_merge 台账面）未改，
  receipt 形状因此不动、排除留痕落 IntegrationMergeRecord.output + logger；
  `mcp/types.ts` / `mcp/registry.ts` / task-service.ts / `src/core/**` / `docs/**` /
  既有测试文件零改动。
- **BaseStaleEvidence 形状未改**：复核排除只在 logger 留痕（定案：避免形状漂移）。
- 真机复验（真实 CLI 通道派单 + 真实集成收割）由父会话执行。
