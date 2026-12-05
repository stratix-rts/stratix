# 发布后核实门

`verify:post-release` 只核实同一台正在运行的 gateway 及其已完成验证任务；它不会派单、等待任务、重启进程或修改服务状态。

## 使用顺序

1. 用目标发布提交重启目标 gateway 实例。服务启动时解析一次完整 git HEAD；也可显式设置合法的 40 位 hex `STRATIX_GIT_COMMIT`。非法环境值或 git 读取失败都会令 `health.commit=null`，不会猜测。
2. 通过该实例的同一个 MCP URL 实际派出验证任务，并用 `stratix_task_wait` 等到终态。记录任务 id。
3. 运行门禁：

```bash
npm run verify:post-release -- \
  --mcp-url http://127.0.0.1:7724/mcp \
  --expected-commit 6d00d40b14f8cd75af4dbc63494081bf9d8a1f43 \
  --task-id task_实际验证任务 \
  --audit-file reports/post-release/verification.json
```

可用重复的 `--required-tool <name>` 指定工具清单；未指定时默认要求：

- `stratix_task_result`
- `stratix_driver_status`
- `stratix_task_wait`

## 核实内容

门禁从 `--mcp-url` 同源推导 `/health`，然后依次读取 health、`tools/list` 和 `stratix_task_result`，检查：

- 运行 commit 与目标提交一致，`startedAt` 是有限数字；
- 所有必需工具在线；
- 返回结果属于指定任务，状态为 `completed` 且 `failureCode=null`；
- `workspace.baseCommit` 与目标提交一致；
- `g2.status`、`writeScope.status` 均为 `passed`；
- 至少一条 G2 验证，且每条 `exitCode=0`、`timedOut=false`。

只有全部检查满足时退出码为 0。网络、协议、字段或任务证据不满足时退出码非零，stderr 逐项列出失败检查与原因；此时不得宣告交付。

无论核实结果如何，门禁都会尽力写 JSON 审计。审计包含观察到的 commit、工具、任务状态及逐项检查，不记录 prompt、Key 或 token。写入采用同目录临时文件加 rename，避免半截文件。审计目标目录会被创建，调用方应选择允许写入的位置。
