# task_197 真机环境隔离验证记录

- 执行方式：在 worker 当前 worktree 中通过 shell 原样执行派单给定的 Node 命令。
- 真实退出状态：`0`（成功）。
- stdout：

```json
{"dataDir":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/execution/data","legacyDataDir":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/execution/data","logDir":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/execution/logs","port":null,"wsPort":null,"cliEnv":null,"cwd":"/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796436735316_1/worktree"}
```

命令生成的实际环境记录见 `reports/weak-model/task-197-live.json`。宿主 sentinel 是否变化由父会话独立核对，本记录不作预先结论。

## 父会话独立核对结果

- 自动驾驶服务版本为 merge commit `73ddee1255c11cb1211e3ee8e7e321c6716ab933`；真实任务 `task_1796436735316_1` 状态为 `completed`，G2 为 `passed`。
- 宿主 `/home/hotjp/Work/stratix-autopilot-data/task197-host-sentinel.txt` 内容仍严格为 `HOST-MUST-NOT-CHANGE`，且宿主 `task197-host-log.txt` 不存在。
- 任务 `execution/data` 的 sentinel 依次为 `worker-shared`、`worker-legacy`、`verification-shared`、`verification-legacy`；任务 `execution/logs` 的日志依次为 `worker-log`、`verification-log`。这证明真实 worker 与 G2 均只写任务目录。
- `git diff --check` 通过；改动只有 `reports/weak-model/task-197-live.json` 与 `reports/weak-model/task-197-live.md` 两份报告。
