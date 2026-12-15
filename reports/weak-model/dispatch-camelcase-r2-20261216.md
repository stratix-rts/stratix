# 派单脚本 --mission-id 键名修复（R2，task_1797370184848_1）

执行者：试锋（dsh 通道）
模型自报：`glm-5.3-flash`，provider `stratix-newapi`（new-api 端点，baseURL `http://127.0.0.1:3000/v1`，displayName `newapi-glm`），通道 DSH（取自本次执行环境 `STRATIX_DSH_MODEL_ENDPOINT` 原文）。

## 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797370184848_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797370184848_1
```

基线：`05006198a275fd2e954aef8fc32bc61253365ea5`（即 R1 已合并的 05006198，开工时 HEAD == base，工作树干净）。独立 worktree，未 push / 未开 PR / 未 merge / 未 commit。

## 改动（仅两处键名，scripts/stratix-dispatch.py）

```diff
@@ 1272 行（--mission-id 预检，stratix_mission_status） @@
-                "mission_id": a.mission_id,
+                "missionId": a.mission_id,
@@ 1365 行（assign 请求体，stratix_task_assign） @@
-        args["mission_id"] = a.mission_id
+        args["missionId"] = a.mission_id
```

`git diff --stat`：`scripts/stratix-dispatch.py | 4 ++--`，无其它文件改动。

## 门禁一：py_compile

```
$ python3 -m py_compile scripts/stratix-dispatch.py && echo COMPILE_OK
COMPILE_OK
```
零错（编译缓存已清理，工作树只余上述 1 个改动文件）。

## 门禁二：真跑验证（MCP 端口 7724，discovery 实测 `http://127.0.0.1:7724/mcp`）

### 1) 预检同款请求：missionId 键过门（用脚本自带 call()/discover() 直调）

```
MCP base: http://127.0.0.1:7724/mcp
== missionId（修复后） ==
{
  "mission": {
    "id": "mission_1797368886086_1",
    "title": "警觉（P2）：调度入口 stratix-dispatch.py 的 wait/result 键名未跟上 MCP 驼峰方言",
    "phase": "done",
    "priority": "P2",
    ...
    "brief": { "requirements": "...", "acceptance": "...", "deliverables": "..." }
```
→ 修复后的 `missionId` 键通过方言层键名门，返回完整 mission 数据（上电 mission_1797368886086_1 真实存在，phase=done）。

### 2) 旧键名对照（复现 SPEC 描述的拦截）

```
== mission_id（旧键名对照） ==
ERROR: stratix_mission_status 失败: {"ok": false, "error": {"code": "invalid_arguments",
  "message": "参数 mission_id 不是已知字段", "retryable": false,
  "hint": "本工具这一层只接受这些参数：missionId / limit / debug；键名逐字按 tools/list 广播的 schema 写（拼写变体不做静默兼容）"}}
```
→ 与父会话实测完全一致，证明修复正是打在这处拦截上。

### 3) 只读 CLI 全链路佐证：`result` 子命令真跑

```
$ python3 scripts/stratix-dispatch.py result --task-id task_1797370184848_1
# MCP: http://127.0.0.1:7724/mcp
goal_title: 派单脚本--mission-id键名修复（R2续单，试锋dsh）
{
  "taskId": "task_1797370184848_1",
  ...
  "status": "running",
  "workspace": { "branch": "stratix/task_1797370184848_1", "baseCommit": "05006198a275..." },
  "changes": { "files": [ { "path": "scripts/stratix-dispatch.py", "added": 2, "removed": 2 } ] }
```
→ 脚本经修复后可对运行中的 MCP 正常完成 discovery → tools/list → 只读调用并读回真实任务信封。

注：SPEC 佐证示例 `--task-id task_1797369519833_2` 在本实例不存在（MCP 业务层原话：`task_not_found 任务「task_1797369519833_2」不存在`），故改用 world_snapshot 查得的当前真实任务 `task_1797370184848_1`（即本单）做读回验证；键名门已由第 1/2 条原始输出直接证明。

## 其它键名漂移（如实上报，未扩面修复）

对照本次 `tools/list` 广播的真实 schema（原始输出摘要）：

```
stratix_task_assign 实收字段: ['allowEmptyDelivery', 'allowForeign', 'allowedPaths', 'baselinePreflight',
  'character', 'debug', 'driver', 'forbiddenPaths', 'idempotencyKey', 'idleTimeoutMs', 'instance',
  'maxOutputEvents', 'missionId', 'origin', 'prompt', 'referenceFiles', 'timeoutMs', 'title',
  'verificationCommands', 'workspace']
stratix_mission_status 实收字段: ['debug', 'limit', 'missionId']
```

发现 assign 请求体另有三处 snake_case 键与本方言不符，**本次未改（超出本单铁条范围）**：

| 脚本行 | 现发键 | MCP 实收键 |
|---|---|---|
| 1350 | `args["timeout_ms"]` | `timeoutMs` |
| 1355 | `args["idle_timeout_ms"]` | `idleTimeoutMs` |
| 1357 | `args["max_output_events"]` | `maxOutputEvents` |

这三处仅在调用方显式传对应旗标时才会进请求体，缺省路径不受影响；`--wait` 全路径按 SPEC 由父会在合并后下一单真跑验证。建议下一单处理（R1 修过的 taskId 五处 + 本单两处 missionId 均已 camelCase，1029 行 wait 的 `taskId` 复核无误）。

## 边界遵守

只改了 `scripts/stratix-dispatch.py` 的 1272 / 1365 两行键名；未碰服务端，未改 assign 其它行为，未 push / PR / merge。

## steer 指令

整个执行过程中未收到过任何 steer 指令。
