# task_198 新版服务真机验证

## 执行信息

- 真实任务 id：`task_1796439310506_1`。
- worker：`kimi` CLI；模型：`glm-5.3-flash`。
- 本任务是否由新版 Stratix 实际执行：是。本任务通过新版 Stratix 派单，由上述 worker 在独立 worktree 中实际执行。
- 分支：`autopilot/task-198-live-validation`；基线：`origin/master`。
- 运行服务：`http://127.0.0.1:7724`；部署 merge commit：`85b07cd70a22b20b2ff221e3667afac9efea89b6`。执行前当前 worktree 的 `HEAD` 与 `origin/master` 均为该提交。
- 独立 dataDir：`/home/hotjp/Work/stratix-autopilot-data`；owner dev 实例未动。
- 返修轮数：0；越界次数：0；人工介入：0。

## 真机验收

在 worker 当前 worktree 中原样执行：

```bash
node /home/hotjp/Work/stratix-autopilot-data/validation/task-198-live.mjs
```

真实退出码：`0`。

完整 stdout：

```json
{
  "ok": true,
  "service": "http://127.0.0.1:7724",
  "characterId": "char_task_198_live",
  "filteredA": [
    "task_198_live_a"
  ],
  "filteredB": [
    "task_198_live_b"
  ],
  "unfiltered": [
    "task_198_live_a",
    "task_198_live_b"
  ],
  "emptyQuery": [
    "task_198_live_a",
    "task_198_live_b"
  ],
  "otherInstance": []
}
```

脚本通过当前真实服务 HTTP 写 API，在专用 dataDir 为同一角色写入 A/B 两个副本任务，并通过真实 GET API 验证：A/B 各自过滤只返回本副本；缺省与空串返回两条；不存在副本返回空。未使用 mock，未修改脚本或放宽断言。

## 边界与复核说明

- 本任务只新增 `reports/weak-model/task-198-live.md`，未修改其他 repo 文件，未写任务外路径。
- 未 push、未开 PR、未 merge、未 rebase；本报告不声称已经 merge。
- 服务版本及同一命令的独立重跑由父会话核对，本报告不代替父会话结论。
