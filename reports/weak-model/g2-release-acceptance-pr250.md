# G2 / PR #250 发版验收

```console
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1798778340650_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1798778340650_1
```

- 任务号：`task_1798778340650_1`
- 验收日期：2027-01-01（Asia/Shanghai）
- 验收结论：**通过**
- 执行角色：垒青
- 目标 commit：`cb8dc12c9d823cad2bfe2467302e9270dba96ac3`
- 生产改动：**无**；本报告是唯一新增交付物
- 未执行 push、PR、merge，未修改世界仓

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

## 服务健康证据

命令：`curl -s http://127.0.0.1:7724/health`

退出码：`0`。本轮实际响应：

```json
{"status":"ok","timestamp":1798778365575,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"cb8dc12c9d823cad2bfe2467302e9270dba96ac3","startedAt":1798778323842,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"134bee54117ad0decfbdab8b836d478ee5db5ff4d707b6a8dcfdb31fbc600d6e","distFingerprint":"134bee54117ad0decfbdab8b836d478ee5db5ff4d707b6a8dcfdb31fbc600d6e","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：134bee54117ad0decfbdab8b836d478ee5db5ff4d707b6a8dcfdb31fbc600d6e"}}}
```

核对结果：

- `commit` 逐字等于目标 `cb8dc12c9d823cad2bfe2467302e9270dba96ac3`。
- `build.taskEngine.fresh` 为布尔值 `true`，source/dist 指纹一致。
- HTTP、WebSocket 均为 `running`，dataStore、SQLite 均为 `initialized`。

## MCP 工具数

对 `http://127.0.0.1:7724/mcp` 实际发起 JSON-RPC `tools/list`，解析返回的 `result.tools` 数组：

```json
{
  "toolCount": 109,
  "hasUnmergedDeliveries": true
}
```

工具数为 **109**，清单包含 `stratix_unmerged_deliveries`。

## 指定 Jest 验收

实际环境：Node `v23.11.1`，Node 路径为 `/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node`，`STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world`。

```bash
PATH=/home/hotjp/.local/share/mise/installs/node/23.11.1/bin:$PATH \
STRATIX_WORLD_PATH=/home/hotjp/Work/stratix-world \
npx jest \
  src/app/services/__tests__/task-delivery-untracked-shell.test.ts \
  src/stratix-gateway/mcp/tools/__tests__/unmerged-stranded-implementation.test.ts \
  --runInBand
```

退出码：`0`。真实汇总：

```text
PASS src/app/services/__tests__/task-delivery-untracked-shell.test.ts
PASS src/stratix-gateway/mcp/tools/__tests__/unmerged-stranded-implementation.test.ts

Test Suites: 2 passed, 2 total
Tests:       13 passed, 13 total
Snapshots:   0 total
Time:        8.151 s
```

失败数为 **0**，满足验收门禁。

## 未并回交付只读核验

通过 MCP `tools/call` 精确调用 `stratix_unmerged_deliveries`，参数为 `{"instanceId":"wsp_sandbox"}`。调用成功，`instance_id` 为 `wsp_sandbox`，`returned=3`、`unmerged_count=3`。

两条历史未并回项的 `stranded_untracked` 均为字符串数组，实际形状与内容如下：

1. `task_1798256940754_24`（`verdict="unmerged"`）：5 个 PNG 路径。

   ```json
   [
     "sprites/doubao/v1/views/back.png",
     "sprites/doubao/v1/views/front.png",
     "sprites/doubao/v1/views/side.png",
     "sprites/doubao/v1/views/three-quarter.png",
     "sprites/doubao/v1/views/top.png"
   ]
   ```

2. `task_1798263609839_56`（`verdict="unmerged"`）：2 个 TXT 路径。

   ```json
   [
     "tc-shared.txt",
     "tc-worktree.txt"
   ]
   ```

本轮实际响应还包含第三条历史未并回项，未将其忽略或改写成“只有两条”：`task_1798581425576_11`（`verdict="unmerged"`）的 `stranded_untracked` 为单元素字符串数组：

```json
[
  "reports/weak-model/task_task_1798581425576_11.md"
]
```

本步骤只读；未合并上述交付，未修改世界仓。

## Git 与生产零改动核对

报告写入后、提交前执行：

```console
$ git diff --check
```

退出码：`0`，无输出。

```console
$ git status --short
?? reports/weak-model/g2-release-acceptance-pr250.md
```

除本报告外无工作区改动；无生产代码、测试或配置改动。最终只提交这一件报告，单 commit，不 push、不创建 PR、不 merge。
