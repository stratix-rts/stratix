# 发版验收（补）：GitHub Pages 悬空 gitlink 已移除 —— git 侧复核记录

- 日期：2026-12-07
- 角色：Claude Code worker（弱模型工程托底验证）
- worktree：`task-workspaces/task_1796650755738_1/worktree`（分支 `autopilot/pages-gitlinks-verify-2`）
- 范围：仅 git 侧复核（`git fetch` / `rev-parse` / `ls-tree` / `submodule update`）。**未使用 `gh`、未联网抓取网页。**

## 背景

PR #130 已合并进 master（合并提交 `b8097a88`），移除了 `vendor/OpenViking`、`vendor/agency-agents`、
`vendor/nocodb` 三条悬空 gitlink（gitlink mode `160000`），修复 GitHub Pages 构建时的子模块检出失败。
上一条验收任务因在服务进程里调用 `gh`（无钥匙串会话）失败，本单改为纯 git 侧复核。

## 三条命令的真实输出

### 1. `git fetch origin master`

```
$ git fetch origin master
来自 https://github.com/stratix-rts/stratix
 * branch              master     -> FETCH_HEAD
fetch exit=0
```

### 2. `git rev-parse --short=8 origin/master`

```
$ git rev-parse --short=8 origin/master
b7f85275
```

`b7f85275` 即 `Merge pull request #131 from stratix-rts/autopilot/m4-s3-s1-final`，
**是 `b8097a88` 的后代**（已用 `git merge-base --is-ancestor b8097a88 origin/master` 验证为真，exit=0），
即符合合同「应以 `b8097a88` 开头，或更新」。

### 3. `git ls-tree -r origin/master | grep -c "^160000"`

```
$ git ls-tree -r origin/master | grep -c "^160000"
0
grep exit=1
```

输出为 `0` —— `origin/master` 整棵树中**已不存在任何 gitlink（mode 160000）条目**。
（`grep -c` 在计数为 0 时退出码为 1，属正常行为，非命令失败。）

补充佐证：`git ls-tree origin/master .gitmodules` 无输出，工作树中 `cat .gitmodules` 报
「没有那个文件或目录」—— 仓库当前已不再声明任何子模块，gitlink 与 `.gitmodules` 一并清除。

### 4. `git submodule update --init --force --depth=1 --recursive; echo exit=$?`

```
$ git submodule update --init --force --depth=1 --recursive; echo exit=$?
exit=0
```

命令无 stderr/stdout 输出且 **exit=0**：子模块初始化/更新流程干净通过，未触发任何悬空 gitlink
检出失败。附带 `git submodule status` 输出为空，与「已无子模块声明」一致。

## 结论

| 检查项 | 期望 | 实际 | 判定 |
| --- | --- | --- | --- |
| `git fetch origin master` | 成功 | exit=0 | ✅ |
| `origin/master` 提交 | `b8097a88` 或更新 | `b7f85275`（为 `b8097a88` 后代） | ✅ |
| gitlink 条目数 (`mode 160000`) | 0 | 0 | ✅ |
| `git submodule update --init --force --depth=1 --recursive` | exit=0 | exit=0 | ✅ |
| `.gitmodules` 残留 | 无 | 无 | ✅ |

**git 侧复核通过**：master 上三条悬空 gitlink 确已移除，仓库不再声明任何子模块，
子模块初始化流程无失败。

## 边界声明

- Pages 构建状态 built、站点 https://stratix-rts.github.io/stratix/ 返回 200 —— **由父会话经 GitHub API 确认，本单未复核**（本单按合同不做联网复核、不调用 `gh`）。
- 本单改动仅新增本文件，未改动其它任何文件；未 push、未开 PR、未 merge。
