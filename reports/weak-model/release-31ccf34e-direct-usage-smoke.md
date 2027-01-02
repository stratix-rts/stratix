# release-31ccf34e 直接派单实耗真机验收（smoke）

- 任务号：`task_1798857980308_1`（真源：`<dataDir>/task-workspaces/registry.json` 的 `tasks[]`，已核实；非按 worktree 目录名推断）
- 角色：砌墨（Stratix worker，openclaw 通道）
- 报告生成时刻（UTC）：2027-01-02T02:50:34Z（`date -u` 实测）
- 耗时：以 Stratix 时间戳为准（不自报起止）

## 1. 现场与版本事实

| 项 | 值 | 取证方式 |
|---|---|---|
| 实际工作目录 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798857980308_1/worktree` | `pwd` |
| 分支 | `stratix/task_1798857980308_1` | `git rev-parse --abbrev-ref HEAD` |
| HEAD | `31ccf34ee6479c6d7836e28848e1ea25cd72e0e0`（`merge: record direct task terminal usage`） | `git rev-parse HEAD` / `git log --oneline -3` |
| origin/master | `31ccf34ee6479c6d7836e28848e1ea25cd72e0e0` | `git rev-parse origin/master` |
| 部署点核对 | origin/master == 派单预期 `31ccf34e` ✅ | 上两行比对 |
| 基线漂移 | `git log --oneline HEAD..origin/master` 为空，无漂移 | 同左 |
| 合同基点 | `baseRef=origin/master`，`baseCommit=31ccf34ee6479c6d7836e28848e1ea25cd72e0e0`，与 HEAD 一致 | registry.json 任务登记 |
| 工作区状态 | `git status --short` 为空（开工时干净） | 同左 |
| 仓钉运行时 | node `23.11.1`（`.mise.toml` `[tools] node` 与 `.nvmrc` 一致）；`mise where node@23.11.1` = `/home/hotjp/.local/share/mise/installs/node/23.11.1`，钉住 PATH 下 `node -v` = `v23.11.1` | 实测 |
| shell 默认 node | `v24.22.1` | `node -v` |
| 执行通道 | Stratix worker（openclaw 通道；bootstrap 自检 `stratix.js version --json` → `cliVersion 0.1.5, face=ops, offline=true`，EXIT=0） | 实测 |
| 当前模型 | `newapi/qwen4-35b-a3b`（运行时上下文 Current model identity） | 运行时上下文 |
| 底层 provider/端点 id | unknown（读不到底层 id） | — |

本任务验收命令（`test -s`、`git diff --check`）不依赖 node 运行时；上表运行时版本仅为记录。

## 2. 只读动作清单（全部在本 worktree / 只读路径执行）

1. `node /home/hotjp/Work/stratix-autopilot/bin/stratix.js version --json`（bootstrap 自检，EXIT=0）
2. `pwd`、`git rev-parse --abbrev-ref HEAD`、`git status --short`（空）、`git log --oneline -3`、`git show --stat --oneline HEAD`
3. `git rev-parse origin/master`、`git log --oneline HEAD..origin/master`（空）
4. `cat .mise.toml .nvmrc`、`mise where node@23.11.1`、钉住/默认 PATH 下 `node -v`
5. 读取 `<dataDir>/task-workspaces/registry.json` 中本任务合同（taskId / branch / baseRef / baseCommit / delivery.allowedPaths / verificationCommands）——只读
6. `date -u +"%Y-%m-%dT%H:%M:%SZ"`

约束遵守：未联网；未跑全量测试；未读取或修改任何 SQLite / JSONL。

## 3. 实耗入账声明

本报告**不声称 token 已入账**。直接派单实耗的入账核对留待父会话核 JSONL 与 usage_list。

## 4. 验收命令与结果（合同 verificationCommands，报告落盘后重跑）

1. `test -s reports/weak-model/release-31ccf34e-direct-usage-smoke.md`
2. `git diff --check origin/master...HEAD`

结果：见下方「验收输出」（本轮实测，提交后复跑仍绿的事实记录在交付回复）。

### 验收输出

```
$ test -s reports/weak-model/release-31ccf34e-direct-usage-smoke.md
EXIT=0
$ git diff --check origin/master...HEAD
EXIT=0
```

（`git diff --check` 无空白错误输出；开工时 HEAD == origin/master，此命令在提交前检查的是空 diff，提交后由交付门禁 G2 在 worktree 内按合同复跑。）

## 5. 偏差

- 无。唯一写落点 `reports/weak-model/release-31ccf34e-direct-usage-smoke.md` 在合同 `allowedPaths`（`reports/weak-model`）内；未触发 contract-question 回路。

## 6. 纪律与交付方式

- 单 commit、禁 amend；未 push / 未开 PR / 未 merge / 未 rebase；未改生产代码与生产数据；未使用 STRATIX_OPENCLAW_EXEC 旁路。
- 本任务为推式任务：交付 = 本回合可见回复 + 退出码 0；`stratix_task_complete` 未调用（推式任务无该面，派单亦明确推式交付口径）。
