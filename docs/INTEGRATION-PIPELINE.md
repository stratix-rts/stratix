# 串行受控集成管线（task_167）

任务 agent 在各自 worktree 产出 WIP commit 后，**不自行合入主分支**。统一入口只创建一条新的集成分支，在独立集成 worktree 中按声明顺序合并任务分支，全部合并成功后才运行集成测试。

## CLI

```bash
npm run integrate -- \
  --source /path/to/repo \
  --data-dir /path/outside/repo/stratix-integration \
  --base-ref main \
  --branch agent/task-one \
  --branch agent/task-two \
  --test "npm run typecheck" \
  --test "npm test -- --runInBand"
```

- `--source` 缺省为当前目录；`--base-ref` 缺省为 `HEAD`。
- `--data-dir` 缺省为 Stratix 用户数据目录下的 `integration-pipeline`，且必须位于源检出之外。锁、worktree 和报告写在这里，不会把主检出弄脏。
- `--id` 缺省为 `run-<时间>-<pid>`；新集成分支缺省为 `stratix/integration/<id>`，也可用 `--integration-branch` 指定。为避免覆盖历史，已存在的同名分支/目录不会复用。
- 至少一个 `--branch` 和一个 `--test`；分支与测试都严格按参数顺序串行执行。任务分支必须是本地分支。
- 退出码：`0` 成功，`1` 其他执行失败，`2` 参数错误，`3` 冲突阻断，`4` 集成测试失败。

## 冲突处理

缺省遇到冲突就停止：记录冲突文件、merge 输出与 status，执行 `git merge --abort`，再复核 HEAD/status 已恢复且 `MERGE_HEAD`、unmerged entries 均不存在。后续分支和测试不会执行。

如操作者明确选择每个冲突文件的解决侧，可重复传：

```bash
--resolve path/to/file.ts=theirs --resolve other/file.ts=ours
```

只有当前所有冲突文件都有显式选择时才继续；管线会 stage 解决结果、创建完整 merge commit，再继续下一分支。delete/modify 冲突中选择不存在的一侧表示选择删除。没有隐式 union、自动冲突标记猜测或“失败后强行推进”。

## 不变量

1. **base 只前进集成 worktree**：`base_ref` 在入口解析成固定 commit，集成 worktree 从该 commit 创建；不 fetch、不 pull、不 rebase 任务分支，也不移动源检出的 base 分支。
2. **合并段串行且跨进程互斥**：同一 `dataDir` 下用原子 `integration-pipeline.lock` 阻止两个进程同时集成。进程崩溃留下的 stale lock 不会自动删除，必须先确认对应进程已结束。
3. **失败不推进**：冲突、merge 错误或测试非零退出都不是成功；测试失败后不运行后续测试。已完成的 merge commit 留在集成分支用于审计，但该分支不会被合入目标分支。
4. **主检出不变**：源检出只用于只读 git 查询和 `git worktree add` 元数据操作；所有 merge、冲突 stage/commit、测试都在独立 worktree。报告记录前后 HEAD 与完整 `status --porcelain=v1 --untracked-files=all`，不一致会判失败。
5. **依赖准备与任务 worktree 一致**：复用 `node_modules` 软链和 `.worktreeinclude` 小文件复制，不执行依赖安装。

## 报告

每轮写入：

- `<dataDir>/integration-reports/<id>/report.json`：机器可读状态、每个分支的 source/head commit、冲突点、解决方式、测试 exit code/stdout/stderr、主检出前后快照、剩余风险。
- `<dataDir>/integration-reports/<id>/report.md`：同一信息的人读版本。
- `<dataDir>/integration-worktrees/<id>/worktree`：为审计保留；后续需要显式回收。

`succeeded` 也只代表指定 base、任务分支与测试组合通过，**不表示已合入 master/main**。目标分支的人工评审和落地是后续独立步骤。
