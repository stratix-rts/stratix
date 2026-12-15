# 收尾证据收集：pathspec 空匹配 fatal 守卫（delivery-evidence-pathspec-guard）

- 任务：task_1797354499900_61（编组 mission_1797354453262_91，units: 执矩）
- 分支：`autopilot/evidence-collect-guard-r1`，base = `f2d2d169`
- 事故任务：task_1797352807368_57（2026-12-16 01:05）

## 0. 开工位置（贴实测输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797354499900_61/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/evidence-collect-guard-r1
```

## 1. 事故时间线

| 时刻 | 事件 |
|------|------|
| 2026-12-16 01:0x | task_1797352807368_57 派单；worker 按 15 分钟增量纪律把含删除的改动全部提交（`src/core/task/__tests__/queue-reason.test.ts`、`src/core/task/__tests__/worker-result.test.ts` 改移到 packages 后原路径已提交删除），收尾时**树净**、head=10224638 |
| 2026-12-16 01:05:43 | 收尾快照炸掉：`journalctl` —— `[task-workspace] 收尾失败（task_1797352807368_57）：Command failed: git add -u -- …` |
| 01:05 后 | 收尾 catch ⇒ 工作区转**保留** ⇒ 任务判 `failed(delivery_evidence_incomplete)` ⇒ 编组任务被连带 **cancelled** |

活干完被基础设施判死，返修还要再烧一轮。

## 2. 根因（读源码 + 实测 git 语义）

收尾快照段（`src/app/services/task-workspace-lifecycle-node.ts`，WIP snapshot）：

```
trackedChanges = git diff --name-only --no-renames -z <baseCommit> -- <scope>   # 对 base 求差
trackedUpdates = nullSeparatedPaths(trackedChanges)
git add -u -- <trackedUpdates>
```

三点事实：

1. `git diff <base>` 比较的是 **base 树 vs 工作树**，所以「**已提交的删除**」（base 有、HEAD 无、工作树无）照样列在里面 —— 它对 git 是「相对 base 的删除」，不是「未暂存的删除」。
2. `git add -u -- <path>` 的 pathspec 必须是 **git 认得的文件**。盘上没有、索引里也没有的路径直接 fatal：

```
$ git add -u -- src/core/task/__tests__/queue-reason.test.ts
致命错误：路径规格 'src/core/task/__tests__/queue-reason.test.ts' 未匹配任何文件
exit=128
```

3. 绕不过去：`git add -u --ignore-errors` **不救**（同一条 fatal，exit 128）；`git add -u --pathspec-from-file=… --pathspec-file-nul` **也不救**（同一条 fatal）。⇒ 只能在上游**逐路径过滤**。

### 2.1 最小复现（真 git 仓，实测输出）

```bash
T=$(mktemp -d); cd $T
git init -q . && git config user.email a@b.c && git config user.name t
mkdir -p src/core/task/__tests__
echo base > src/core/task/__tests__/queue-reason.test.ts
git add -A && git commit -qm base
BASE=$(git rev-parse HEAD)
git rm -q src/core/task/__tests__/queue-reason.test.ts
git commit -qm "worker committed deletion"

git diff --name-only --no-renames -z $BASE -- src/core/task | tr '\0' '\n'
# → src/core/task/__tests__/queue-reason.test.ts      ← 已提交的删除仍被列出
git add -u -- src/core/task/__tests__/queue-reason.test.ts ; echo "exit=$?"
# → 致命错误：路径规格 'src/core/task/__tests__/queue-reason.test.ts' 未匹配任何文件
# → exit=128
```

## 3. 定案修复（`src/app/services/task-workspace-lifecycle-node.ts`）

`trackedUpdates` 进 `add -u` 前**逐路径过滤**，判据与既有的 scope 剪枝同尺（**git 认得这个路径规格**）：

- **索引仍登记 ⇒ 保留**：未提交的修改照常入册；**未提交的删除**也只有 `add -u` 能把它 stage 进 WIP（工作树已无此路径，只有索引还认它）—— 这条腿是「删除必须进 WIP」的唯一途径，不能剪。
- **索引不登记 ⇒ 剪掉**：已提交的删除（工作树与索引都无此路径）—— 事故形状。

实现形态（一次 `ls-files` 拿到 scope 下的索引登记集合，集合判定，避免逐路径 spawn）：

```ts
const [trackedChanges, untrackedOthers, indexedPaths] = await Promise.all([
  runGit(directory, ['diff', '--name-only', '--no-renames', '-z', baseCommit, '--', ...scope], gitOptions),
  runGit(directory, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...scope], gitOptions),
  runGit(directory, ['ls-files', '-z', '--', ...scope], gitOptions),
]);
const indexed = new Set(nullSeparatedPaths(indexedPaths));
const stageableUpdates = trackedUpdates.filter((p) => indexed.has(p));
if (stageableUpdates.length > 0) {
  await runGit(directory, ['add', '-u', '--', ...stageableUpdates], gitOptions);
}
```

### 3.1 与 SPEC 口径的逐条对照

| SPEC 口径 | 本实现 | 说明 |
|-----------|--------|------|
| 盘上存在 ⇒ 保留 | 索引登记 ⇒ 保留 | 正常的未提交修改**同时**满足两条腿（盘上有、索引有），结果一致 |
| 盘上没有但索引仍登记 ⇒ 保留 | 索引登记 ⇒ 保留 | 完全一致：**未提交的删除**照常 stage 进 WIP |
| 两条都不满足 ⇒ 剪掉 | 索引不登记 ⇒ 剪掉 | 完全一致：**已提交的删除**剪掉 |

**唯一差集**：*盘上存在、但索引不登记*（`git rm --cached` 未提交；或已提交删除后又在盘上重建）。SPEC 的这一腿在 `add -u` 上**不可实现** —— `add -u` 只认索引里的文件，对这类路径同样 fatal（实测：`致命错误：路径规格 'f.txt' 未匹配任何 Git 已知文件`，exit 128）。这类路径本质是**未跟踪**内容：它由 `newFiles`（`ls-files --others --exclude-standard`）这条腿用 `git add --` 入册（**显式清单、不 -f**，被 ignore 覆盖的照旧不进册），成果与 SPEC 说的「照常入册」一致。因此本实现把它判给 `add --` 腿，而不是硬塞进 `add -u` —— 顺带堵掉同一根因的第二个变体（否则「已提交删除 + 盘上重建」会重新炸一次收尾）。

实测（已提交删除 + 盘上重建）：

```
$ git diff --name-only -z $BASE -- src        # 对 base 求差：重建路径照样被列进来
src/f.txt
$ git ls-files --others --exclude-standard -z -- src   # 未跟踪 ⇒ 归 newFiles 腿
src/f.txt
$ git ls-files -z -- src                      # 索引不登记 ⇒ 不进 add -u（否则 fatal）
(end)
$ git add -- src/f.txt && git diff --cached --name-status
A	src/f.txt                                 # 照常入册（add -- 腿）
```

### 3.2 未动的部分（SPEC 第 2 条）

`newFiles`（`ls-files --others`）口径不动；scope 剪枝（盘上存在或索引登记）不动；显式清单不 `-f`、index.lock 有界重试、staged 判定与 WIP 提交全部不动。

### 3.3 SPEC 第 3 条：同段通读结论

- `settle` 函数内，**对 base 求差后被直接当 pathspec 用的只有这一处**（已修）。
- 另一处 base 求差（同函数，写范围审计清单 `git diff --name-only … baseCommit --`，无 scope）**只用于审计比对**，不作 pathspec，无 fatal 面。
- G2 交付审计侧（`src/app/services/task-delivery-node.ts`）只读 `diff` / `ls-files`，**不调 `add`**，无同源 fatal。
- `add -A` 分支（无 allowedPaths 时）不带 pathspec，无 fatal 面。

## 4. 四象限测试（新增，落在既有 lifecycle 测试文件内）

文件：`src/app/__tests__/task-workspace-lifecycle.test.ts`（该模块的既有测试文件；搭法沿用文件里既有用例 —— 真 git 仓 + 真 worktree + `createNodeTaskWorkspaceLifecycle` + `lease.settle`）。

| 象限 | 场景 | 断言要点 |
|------|------|----------|
| ① | **改动已提交且含删除路径**（复现事故形状：base 有 `src/core/task/__tests__/queue-reason.test.ts`，worker 提交删除 + 提交修改，树净） | 收尾成功（`settlement.error` undefined）、证据齐（artifactDirectory + commit.txt 含 head）、G2 复核 `passed`、登记 `outcome: 'completed'`（不再误判 failed）、无多余 WIP（headCommit = worker commit） |
| ② | **删除未提交**（盘上没有、索引还在） | WIP 提交里确实 stage 了删除：`diff-tree --name-status -r HEAD` = `D\ttracked.txt` |
| ③ | **修改已提交、路径仍在** | 收尾成功、**无多余 WIP**（headCommit = worker commit，`rev-list --count HEAD` = 2） |
| ④ | **未跟踪新文件**（回归钉子） | 照常 `add` 入册：`diff-tree --name-only -r HEAD` = `notes/new.md` |

### 4.1 实测输出（修复前 = 回归钉子命中）

把源码改动临时回退（`git checkout -- src/app/services/task-workspace-lifecycle-node.ts`）后只跑四象限：

```
● 象限①：改动已提交且含删除路径（复现事故形状）⇒ 收尾成功、证据齐、任务不再误判

  expect(received).toBeUndefined()

  Received: "Error: Command failed: git add -u -- src/core/task/__tests__/queue-reason.test.ts src/core/task/keep.ts
  致命错误：路径规格 'src/core/task/__tests__/queue-reason.test.ts' 未匹配任何文件
  "

Tests: 1 failed, 24 skipped, 3 passed, 28 total
```

⇒ 修复前复现的是**事故原文同款 fatal**（象限②③④ 是回归钉子，本来就该绿）。

### 4.2 实测输出（修复后）

```
$ npx jest src/app/__tests__/task-workspace-lifecycle.test.ts --maxWorkers=2
PASS src/app/__tests__/task-workspace-lifecycle.test.ts (9.829 s)
  ✓ 象限①：改动已提交且含删除路径（复现事故形状）⇒ 收尾成功、证据齐、任务不再误判 (294 ms)
  ✓ 象限②：删除未提交（盘上没有、索引还在）⇒ WIP 提交里确实 stage 了删除 (220 ms)
  ✓ 象限③：修改已提交、路径仍在 ⇒ 收尾成功、无多余 WIP (206 ms)
  ✓ 象限④：未跟踪新文件 ⇒ 照常 add 入册（回归钉子） (218 ms)

Test Suites: 1 passed, 1 total
Tests:       28 passed, 28 total
```

## 5. 门禁实测

| 门禁 | 命令 | 结果 |
|------|------|------|
| typecheck | `npm run typecheck`（含 `build:task-engine`） | **0**（`npx tsc --noEmit` 退出码 0） |
| eslint（改动文件） | `npx eslint src/app/services/task-workspace-lifecycle-node.ts` | 0 error 0 warning（测试文件被 eslint ignorePatterns 覆盖，属仓内既有口径） |
| eslint（全 src，标准门禁） | `npx eslint src --max-warnings 200` | 30 error / 4 warning **全在 `src/world/**`、`src/stratix-gateway/**` 的既有文件**（base 上已存在，非本单引入；本单两个文件不在其列） |
| 父验收命令 | `npx jest src/app/services --silent --maxWorkers=4` | **23 套件 / 185 用例全过** |
| 本单四象限 | `npx jest src/app/__tests__/task-workspace-lifecycle.test.ts --maxWorkers=2` | **1 套件 / 28 用例全过**（含新增四例） |
| 全量 jest | `npx jest --silent --maxWorkers=4 --testPathIgnorePatterns "/node_modules/" "/dist/" "/tests/texture-management/" "mcp/__tests__/character-edit" "sandbox-whitelist"` | **826 套件通过 / 1 skipped；12871 用例通过 / 19 skipped / 0 失败**（137s） |

> 口径说明：`npx jest <pattern>` 用**路径正则**匹配测试文件，四象限落在 `src/app/__tests__/` 下，**不被 `src/app/services` 这个 pattern 覆盖**（父验收命令跑不到它们）。为守住写范围（不新开可能被判越界、整单拒收的文件），四例写进该模块**既有**测试文件；跑它们的命令是上面「本单四象限」那条，全量 jest 也覆盖。

## 6. 边界核对

只改了三个文件，全部在允许面内：

- `src/app/services/task-workspace-lifecycle-node.ts`（修复）
- `src/app/__tests__/task-workspace-lifecycle.test.ts`（该模块的既有测试文件 —— 四象限）
- `reports/weak-model/delivery-evidence-pathspec-guard-20261216.md`（本报告）

未碰 `src/core/**`、`src/stratix-gateway/**`、其余 `src/app/**`、`src/hud/**`、`src/world/**`、`packages/**`、`docs/**`；未 push、未开 PR、未 merge、未写主检出。

提交：`bdbb7307 fix(task-workspace): 收尾快照对「已提交删除路径」不再 pathspec fatal`

## 7. 遗留观察（不在本单范围内，仅记录）

1. 收尾快照的 `trackedUpdates` 现在靠「索引登记集合」判定；若将来允许 `add -u` 之外的其它 pathspec 消费方（目前没有），需要把这条口径抽成单一函数复用，别再复制一份过滤逻辑。
2. G2 交付审计（`task-delivery-node.ts`）的 `changes` 清单里也会出现「已提交的删除」路径 —— 它只用于写范围比对（删除路径若在 allowedPaths 内即不判越界），当前语义可接受；若将来把「删除」也算作越界证据，这里需要单独裁决。
