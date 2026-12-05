# task_197 真机环境隔离验证记录

- 执行方式：在 worker 当前 worktree 中通过 shell 原样执行派单给定的 Node 命令。
- 真实退出状态：`0`（成功）。
- stdout：

```json
{"dataDir":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/execution/data","legacyDataDir":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/execution/data","logDir":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/execution/logs","port":null,"wsPort":null,"cliEnv":null,"cwd":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/worktree"}
```

命令生成的实际环境记录见 `reports/weak-model/task-197-live.json`。宿主 sentinel 是否变化由父会话独立核对，本记录不作预先结论。
