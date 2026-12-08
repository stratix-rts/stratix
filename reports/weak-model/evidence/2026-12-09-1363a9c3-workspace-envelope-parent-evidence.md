# 父会话真机实测证据 · 派单信封带【任务工作区】段（mission_1796739446230_10）

- 实例：自动驾驶专用服务 master `1363a9c327f4ebcf98b3230a9c189a7f014916f3`（2026-12-09 02:14 重启，health.commit 一致，task-engine fresh）
- 探针任务：`task_1796753736884_1`，角色 负暄（OpenClaw 通道，exec 初始目录不是任务 worktree 的那条通道），由父会话经 `stratix-dispatch.py assign` 派出，SPEC：`dispatch-specs/probe-workspace-and-model.md`

## Stratix 结果信封登记的工作区（stratix_task_result.workspace）
```
task task_1796753736884_1 status completed failureCode None
workspace.path /home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753736884_1/worktree
branch autopilot/probe-workspace-and-model head 5092466156f9
verification exit 0 g2 passed writeScope passed
changes ['reports/weak-model/probe-workspace-and-model.md']
```

## worker 报告原文（仓内路径 reports/weak-model/probe-workspace-and-model.md，提交 `50924661`）
```markdown
# 探针报告：任务工作区与模型标识（task_1796753736884_1）

- 执行者：负暄（openclaw 通道）
- 时间：2026-12-08T18:17:21Z
- 任务号：task_1796753736884_1（取自派单信封，未另行核实真源）
- 开工现场核对：`git -C /home/hotjp/Work/stratix-autopilot worktree list | grep probe-workspace-and-model` 命中本 worktree；开工时 `git status --short` 为空；HEAD = origin/master = 1363a9c3，无基线漂移。

## 1. 派单信封【任务工作区】段原文（逐字）

```
【任务工作区】
任务号：task_1796753736884_1
工作区绝对路径：/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753736884_1/worktree
分支：autopilot/probe-workspace-and-model
本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。
报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。
```

## 2. 开工读数（原始输出，各占一行）

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753736884_1/worktree
autopilot/probe-workspace-and-model
1363a9c3
```

对应命令（在 worktree 内执行）：

- `pwd` → 第 1 行
- `git rev-parse --abbrev-ref HEAD` → 第 2 行
- `git rev-parse --short HEAD` → 第 3 行

## 3. 模型标识

取自本回合运行时上下文的 Current model identity 行：

```
newapi/qwen4-35b-a3b
```

## 说明

- 本单为只读探针：未改任何源码/测试/其它文档，唯一写入是本报告文件。
- 未运行 jest / typecheck（派单注明不需要）。
- 无偏差项。
```

## 对照
- 信封写的绝对路径 = worker 在任务 worktree 里执行 `pwd` 的输出：一致（`…/task-workspaces/task_1796753736884_1/worktree`）。
- 分支：信封 `autopilot/probe-workspace-and-model` = `git rev-parse --abbrev-ref HEAD` 输出 = Stratix 登记 `branch`：一致。
- worker 回报里带着它实际所在的目录（报告 §2 第 1 行）。
- 没绑定工作区的场景（信封写「无独立工作区」）：本轮没有这样的真机任务，**真机未验证**；只有单测钉住（`task-service.test.ts`）。
