# PR #246 / #247 / #248 发版验收

```console
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798772672082_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798772672082_1
```

- 任务号：`task_1798772672082_1`
- 验收日期：2027-01-01（Asia/Shanghai）
- 验收结论：**通过**
- 执行角色：垒青
- 实际模型：Kimi（运行环境未披露更具体的模型版本标识）
- Harness：Kimi Code CLI
- 生产改动：**无**；本报告是唯一交付物

## Worker 自检

```console
$ node /home/hotjp/Work/stratix-autopilot/bin/stratix.js version --json
{
  "cliVersion": "0.1.5",
  "face": "ops",
  "offline": true
}
```

退出码：`0`。

## 服务证据

命令：`curl -s http://127.0.0.1:7724/health`

退出码：`0`。本轮实际响应：

```json
{"status":"ok","timestamp":1798773120415,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"aff9e097d162f19e52d9aa3c98fbe6b663dc74f3","startedAt":1798772635291,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"b298128562b0ae1317ef5ea1b4b347afe43098b5da5b708db728a32ee63b8b1f","distFingerprint":"b298128562b0ae1317ef5ea1b4b347afe43098b5da5b708db728a32ee63b8b1f","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：b298128562b0ae1317ef5ea1b4b347afe43098b5da5b708db728a32ee63b8b1f"}}}
```

核对结果：

- `commit` 逐字等于 `aff9e097d162f19e52d9aa3c98fbe6b663dc74f3`。
- `build.taskEngine.fresh` 为布尔值 `true`，且 source/dist 指纹一致。
- HTTP、WebSocket 均为 `running`，dataStore、SQLite 均为 `initialized`。

## 工具数与活跃实例

直接调用 `stratix-dispatch.py` 时 PATH 中未找到该命令（退出码 `127`）；随后使用工作区内同一脚本执行：

```console
$ ./scripts/stratix-dispatch.py status --instance wsp_sandbox
```

退出码：`0`。MCP 端点为 `http://127.0.0.1:7724/mcp`。对返回的“可用工具”列表逐项计数，共 **109 个工具**；活跃实例共 **3 个**：

| instance_id | driver | external |
| --- | --- | --- |
| `wsp_demo` | `external:xunji` | `true` |
| `wsp_sandbox` | `external:xunji` | `true` |
| `wsp_world` | `external:xunji` | `true` |

请求的 `wsp_sandbox` 在活跃实例列表中。

## 指定 Jest 验收

环境：Node `v23.11.1`，`STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world`。

```bash
env PATH="$(mise where node@23.11.1)/bin:$PATH" \
  STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world \
  npx jest \
  src/app/services/cli-transport/__tests__/minimax-terminal-rate-limit.test.ts \
  src/app/__tests__/cli-transport-output-events-p0.test.ts \
  src/app/__tests__/cli-transport-rate-limit.test.ts \
  src/app/services/__tests__/task-timeout-renewal.test.ts \
  src/app/services/__tests__/task-timeout-extension.test.ts \
  --runInBand
```

退出码：`0`。真实汇总：

```text
Test Suites: 5 passed, 5 total
Tests:       107 passed, 107 total
Snapshots:   0 total
Time:        8.824 s
```

通过套件：

1. `src/app/services/cli-transport/__tests__/minimax-terminal-rate-limit.test.ts`
2. `src/app/__tests__/cli-transport-output-events-p0.test.ts`
3. `src/app/__tests__/cli-transport-rate-limit.test.ts`
4. `src/app/services/__tests__/task-timeout-renewal.test.ts`
5. `src/app/services/__tests__/task-timeout-extension.test.ts`

`mise` 输出了两次 tracking config 的只读文件系统警告，但 Node 实际版本为 `v23.11.1`，Jest 正常执行并以 `0` 退出。按任务要求未补跑全量 Jest。

## Git 与生产改动核对

报告写入后、提交前执行：

```console
$ git diff --check
```

退出码：`0`，无输出。

```console
$ git status --short
?? reports/weak-model/release-acceptance-pr246-pr248.md
```

退出码：`0`。除本报告外无工作区改动，无生产代码、测试或配置改动；未执行 push、PR 或 merge。
