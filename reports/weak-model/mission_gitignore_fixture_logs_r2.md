# .gitignore 夹具例外 R2：验收实跑记录与模型标识

- 编组任务：mission_1796618059913_144（P3，原 LRA task_287）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796738229513_7/worktree`
- 分支：`autopilot/mission-gitignore-fixture-logs-r2`，基线 HEAD `e8e279b7`（上一轮实现提交，本轮未动）
- 时间：2026-12-08T14:03:15Z（`date -u`）
- worker：负暄（openclaw 通道）

## 1. 验收实跑（每条真跑，退出码如实记）

所有命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，在 worktree 内执行。

| # | 命令 | 退出码 | 期望 | 结果 |
|---|------|--------|------|------|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 0 | PASS |
| 2 | `npx jest src/architecture --runInBand` | 0 | 0 | PASS：`Test Suites: 5 passed, 5 total`、`Tests: 31 passed, 31 total` |
| 3 | `git check-ignore -q --no-index src/app/services/cli-transport/adapters/__fixtures__/sample/x.log` | 1 | 1（不被忽略） | PASS |
| 4 | `git check-ignore -q --no-index logs/x.log` | 0 | 0（仍被忽略） | PASS |
| 5 | `npx jest --maxWorkers=4`（跑前 `nproc`=20、load average 1.03/0.96/1.16） | 1 | 0 失败 | **FAIL（1 个用例，见下）** |
| 6 | `git diff --check` | 0，无输出 | 无输出 | PASS |

第 5 条汇总行（原文）：

```
Test Suites: 1 failed, 1 skipped, 528 passed, 529 of 530 total
Tests:       1 failed, 19 skipped, 8584 passed, 8604 total
Snapshots:   0 total
Time:        61.625 s
```

唯一失败：`tests/stratix-agent/runtime/SessionRuntime.test.ts` › `SessionRuntime › metadata in results › duration is calculated correctly`（`tests/stratix-agent/runtime/SessionRuntime.test.ts:872`），`expect(received).toBeGreaterThanOrEqual(expected)`，期望 `>= 10`、实得 `9`——是计时抖动类用例，与本任务改动的 `.gitignore` 例外无关。按合同不改代码去凑，如实记 FAIL。为归因，单独重跑该文件一次：`npx jest tests/stratix-agent/runtime/SessionRuntime.test.ts --runInBand` exit 0，`Tests: 72 passed, 72 total`，说明该用例在单跑时通过、全量并发下偶发超时敏感，非本轮实现引入。

## 2. 模型标识探针

- Current model identity（运行时上下文原文）：`Current model identity: newapi/qwen4-35b-a3b`
- pwd：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796738229513_7/worktree`
- node -v：`v23.11.1`
- npm -v：`10.9.2`

## 3. 基线漂移核对

`origin/master` 为 `0913e5b9`，较基线前进 1 个提交：`5b90fdbd docs(reports): 发版验收 · 建单容量守门…（mission_1796734848942_9）`，只新增 `reports/release/…` 下 1 个文件，不在本任务写范围（`reports/weak-model/mission_gitignore_fixture_logs_r2.md`）内；`git merge-tree --write-tree --name-only origin/master HEAD` 试合并无冲突。不 rebase、不改基线，漂移如实记录。

## 4. 声明

本轮未改实现：只新增本报告一个文件，`.gitignore`、`src/architecture/__tests__/repo-ignore-rules.test.ts`、`DEV.md` 均未动。未 push、未开 PR、未 merge、未 rebase、未 amend。
