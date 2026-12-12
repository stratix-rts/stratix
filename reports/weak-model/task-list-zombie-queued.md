# 僵尸 queued 单三口径修复 R2：残单按需收编

## 开工环境与续做关系

开工时在本任务工作区实际执行：

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797090042421_1/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797090042421_1
```

- 基线：`eb22e4d3`。
- R2 第零步执行 `git cherry-pick 2a4c1fe7`，无冲突，落地提交为 `763ec787`。R1 的 8 个实现/测试文件完整接入。
- R2 自查了三口径语义，补跑类型检查、MCP 805 条测试、新增两层测试与全量 Jest，并补取 7724 真机修前证据及隔离 Gateway 的修后 HTTP 实跑证据。R2 没有再改 R1 的实现代码；本报告是 R2 新增交付物。

## 结论与修复选择

采用 SPEC 的**方案 2：让 `stratix_task_status` / `stratix_task_cancel` 按需收编持久残单**，不过滤、不隐藏 `stratix_task_list` 中的任务。

残单不是被删掉或藏起来：账本里本副本、仍在办（queued / running / awaiting_approval）但世界态缺失的任务，在 status 或 cancel 查询时被装入当前 `WorldState.tasks`。收编本身只改内存、不改账本；随后 world_snapshot 能看见它。queued 残单取消后，经既有 core 命令与 task-service 事件回环落为 `cancelled`，离开 active 列表并进入 failed 视图（该视图含 cancelled）。因此残单有明确、可操作的归宿，不会永远既占列表又不可操作。

终态历史不水合，其他副本任务不跨副本收编；无账本通路的宿主保持原行为。选择按需收编而非开机全量水合，是为了守住 service 开机为大厅态、任务不主动进内存态且不自动交还任务泵的既有约束。

## 修前复现证据（7724，基线 eb22e4d3）

健康检查实际返回的 `commit` 为 `eb22e4d385a0894439d1f2e82793bfe137a8b18d`，说明取证时 7724 尚未加载 R1/R2。

复用以下请求模板，分别替换工具名和参数：

```bash
curl -sS --max-time 15 -X POST http://127.0.0.1:7724/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"stratix_task_list","arguments":{"view":"active","limit":100}}}'
```

status / cancel 参数均为 `{"task_id":"task_1796958702164_4"}`；world_snapshot 参数为 `{"filters":{"domains":["tasks"],"limit":100}}`。

2026-12-12 23:41 左右的原始 JSON-RPC `structuredContent` 对照如下。list 只摘录目标任务的原始字段，未改值；同次响应还有当前任务 `task_1797090042421_1`。

```json
// stratix_task_list view=active：目标残单可见
{
  "ok": true,
  "data": {
    "tasks": [{
      "taskId": "task_1796958702164_4",
      "characterId": "pool:unclaimed",
      "instanceId": "wsp_sandbox",
      "driver": "external:xunji",
      "status": "queued",
      "createdAt": 1796958702164,
      "startedAt": null,
      "endedAt": null
    }],
    "next_cursor": null
  }
}

// stratix_task_status：不可见
{
  "ok": false,
  "error": {
    "code": "task_not_found",
    "message": "任务「task_1796958702164_4」不存在",
    "retryable": false,
    "hint": "用 stratix_world_snapshot 确认任务 id"
  }
}

// stratix_task_cancel：不可操作
{
  "ok": false,
  "error": {
    "code": "task_not_found",
    "message": "任务「task_1796958702164_4」不存在",
    "retryable": false,
    "hint": "用 stratix_world_snapshot 确认任务 id"
  }
}

// stratix_world_snapshot：只有当前任务，没有目标残单
{
  "ok": true,
  "data": {
    "taken_at": 1797090086034,
    "tasks": {
      "returned": 1,
      "total": 1,
      "truncated": false,
      "items": [{
        "id": "task_1797090042421_1",
        "character_id": "character_1796507649023_1",
        "status": "running",
        "created_at": 1797090042421
      }]
    },
    "totals": {"tasks": 1}
  }
}
```

## 根因：三个读数来源不同，开机大厅态没有任务水合

1. **list 是 SQLite 账本口径。** `stratix_task_list` 在 `src/stratix-gateway/mcp/tools/task.ts:711-747` 调 `taskResults(host).list()`；生产读口在 `src/app/services/task-result-node.ts:416-425` 直接调 `listTaskPage(options.db, ...)`；SQL 在 `src/app/services/persistence/task-record-dao.ts:914-950` 直读 `character_tasks`，active 明确包含 queued / running / awaiting_approval。因此只要持久行仍在办，list 就能返回它，不要求该行存在于内存 store。
2. **status / cancel 原先是世界态口径。** 修复前它们只在 `host.getWorldState().tasks` 中按 id 查找；找不到就抛 `task_not_found`。R1 的兼容查找收口于 `src/stratix-gateway/mcp/tools/task.ts:768-796`，调用点分别在 `src/stratix-gateway/mcp/tools/task.ts:829-838` 和 `src/stratix-gateway/mcp/tools/task.ts:1022-1033`。
3. **world_snapshot 也是世界态投影。** handler 在 `src/stratix-gateway/mcp/tools/world.ts:243-245` 读取 `host.getWorldState()`，任务段在 `src/stratix-gateway/mcp/tools/world.ts:287-302` 只投影 `state.tasks ?? []`，不会回查 SQLite。
4. **为什么重启后账本有、store 无。** service 在 `src/stratix-gateway/service/boot.ts:869-885` 显式进入大厅态；快照恢复在 `src/stratix-gateway/service/boot.ts:888-895` 只恢复 missions / characters / units，不恢复任务。合法 queued 行不会被开机孤儿对账一律判废，而任务泵又只扫世界态，所以该行会留在账本里，却不在 status / cancel / world_snapshot 所读的 store 中。这就是“list 独占可见”的直接原因。

## R1 实现自查

- `src/app/services/persistence/task-world-adoption.ts:94-132`：按 id 读账本，校验在办相位、本副本归属与 `MAX_TASKS`，在同一个同步 store updater 内判重并收编；不写账本。
- `src/stratix-gateway/service/boot.ts:465-475`：组合根把同一个 store、db 和当前 activeInstanceId 接到收编实现；不在 boot 主动收编。
- `src/stratix-gateway/mcp/tools/task.ts:788-795`：世界态未命中时才调用收编端口，随后重读权威世界态；status / cancel 共用该查找，不另写相位规则。
- `src/stratix-gateway/index.ts:577-607` 与 `src/stratix-gateway/index.ts:616-648`：公共 `/mcp` 和副驾 `/mcp/copilot` 两个 host 都接入 `booted.adoptResidualTask`。
- `src/stratix-gateway/mcp/context.ts:295-314` 与 `src/stratix-gateway/mcp/types.ts:439-456`：可选宿主端口及契约完整；未接端口的 stdio 等宿主不变。

## 修后实机 HTTP 对照（763ec787，隔离实例）

没有清 dataDir，也没有改 7724 数据。新建 `/tmp/stratix-task-list-zombie-r2-1797090042421`，用生产 SQLite 适配器预置同形状的 queued / `pool:unclaimed` / `source=pull` 行，然后启动：

```bash
STRATIX_DATA_DIR=/tmp/stratix-task-list-zombie-r2-1797090042421 \
PORT=7824 WS_PORT=7825 BIND_ADDRESS=127.0.0.1 STANDALONE_MODE=true \
npx tsx src/stratix-gateway/index.ts
```

`/health` 确认该实例 `commit=763ec7871ebc5562ee291405492c2a687f0819ce`。对 `http://127.0.0.1:7824/mcp` 使用与修前相同的 JSON-RPC 请求。

收编前，list 返回唯一 active 任务 `task_1796958702164_4`（queued），world 的原始结果为：

```json
{"ok":true,"data":{"taken_at":1797090147865,"tasks":{"returned":0,"total":0,"truncated":false,"items":[]},"totals":{"tasks":0}}}
```

调用 status 后，原始回执为：

```json
{
  "ok": true,
  "data": {
    "task_id": "task_1796958702164_4",
    "character": {"id": "pool:unclaimed", "name": null},
    "status": "queued",
    "mission_id": null,
    "driver": "external:xunji",
    "created_at": 1796958702164,
    "started_at": null,
    "ended_at": null,
    "output": "",
    "output_truncated": false,
    "plan": null,
    "workspace": null
  }
}
```

紧接着 world_snapshot 已包含同一任务：

```json
{
  "ok": true,
  "data": {
    "taken_at": 1797090151043,
    "tasks": {
      "returned": 1,
      "total": 1,
      "truncated": false,
      "items": [{
        "id": "task_1796958702164_4",
        "character_id": "pool:unclaimed",
        "status": "queued",
        "created_at": 1796958702164,
        "summary": "评审：对任务 task_1796958684059_1 的交付做跨模型评审"
      }]
    },
    "totals": {"tasks": 1}
  }
}
```

随后 cancel 及列表回读的原始结果：

```json
// cancel
{
  "ok": true,
  "data": {
    "task_id": "task_1796958702164_4",
    "status": "cancelled",
    "previous_status": "queued",
    "output": "任务在排队时被取消"
  }
}

// list view=active 的投影
{"activeTaskIds":[],"next_cursor":null}

// list view=failed 的投影（failed 视图按既有合同包含 cancelled）
{"failed":[{"taskId":"task_1796958702164_4","status":"cancelled"}]}
```

验证完成后已关闭 7824/7825 隔离 Gateway。

## 测试与门禁

| 命令 | 结果 |
|---|---|
| `npx tsc --noEmit` | 通过，0 error |
| `npx jest --silent --runInBand src/app/__tests__/persistence/task-world-adoption.test.ts src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts` | 2 suites / 13 tests 全通过 |
| `npx jest --silent --runInBand src/stratix-gateway/mcp` | 38 suites / 805 tests 全通过 |
| `npx jest --silent --runInBand` | 666 passed / 1 failed / 1 skipped suites；11115 passed / 1 failed / 19 skipped tests；唯一失败见下文 |
| `npx jest --silent` | 666 passed / 1 failed / 1 skipped suites；11115 passed / 1 failed / 19 skipped tests；97.771s；唯一失败同上，验收④未通过 |
| `npx jest --silent --runInBand src/app/__tests__/delivery-gate-service.test.ts -t '超时杀整棵树'` | 首次单跑复核仍失败（1 failed / 14 skipped），未伪记为偶发恢复 |

### 全量中的既存失败（与本修复无文件交集，验收④未全绿）

全量唯一失败是 `src/app/__tests__/delivery-gate-service.test.ts:527-564` 的“超时杀整棵树”：`process.kill(grandPid, 0)` 在 20 次、总计约 2 秒探测后仍认为 PID 存活，断言 `alive === false` 失败。单跑复核也失败，未伪记为环境偶发。

进一步用生产 `createGateCommandRunner` 独立复现：真实回执为 `timedOut=true / exit=null / GRANDPID:16`，但默认 bwrap PID namespace 中打出的 `16` 是**沙箱内 PID**；测试却在宿主侧对这个数字做 `process.kill(16, 0)`。连续五次探测均为 `alive=true`，同时 `ps -p 16 -o stat=,ppid=` 均找不到宿主进程，说明该测试把 namespace-local PID 当成宿主 PID 探测，可能命中无关 PID，不能据此判定 R1 的残单修复或杀树实现回归。非沙箱的对照探测（detached bash → 后台 sleep → 进程组 SIGKILL）五次均为 `alive=false / stat=missing`，复核后 `ps -C sleep` 无残留。

`git diff --exit-code eb22e4d3 -- src/app/__tests__/delivery-gate-service.test.ts src/app/services/delivery-gate-service.ts src/app/services/cli-transport/node-process.ts` 为 0，证明该测试及其执行/杀树实现从基线到本交付完全未改；本任务的 8 个 R1 文件和本报告均不在该链路。它是本任务范围外的既存测试缺陷，因此没有借本任务改测试或杀树代码；验收④保持如实标红。

新增测试钉子：

- `src/app/__tests__/persistence/task-world-adoption.test.ts`：临时 SQLite + 真 core store，覆盖账本有/store 无、pull 残单、不改账本、终态与跨副本拒绝、幂等及容量上限。
- `src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts:157-190`：真实工具链复现修前 list 可见而 status/cancel/world 不可见。
- `src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts:192-233`：status 收编后 list/status/world 一致。
- `src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts:235-276`：cancel 将残单落为 cancelled，active 消失、failed 保留，world 可见终态。
- `src/stratix-gateway/service/__tests__/boot-task-adoption.test.ts:278-301`：终态历史不被误收编。
