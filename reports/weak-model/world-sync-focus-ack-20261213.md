```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797112561756_49/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797112561756_49
```

# world-sync 纯视图命令落点探针修复（mission_1796741176592_20）

## 根因

`src/stratix-gateway/api/websocket/world-sync/endpoint.ts` 的 `LandingProbe` 原先只观察 `WorldState` 顶层字段引用。`unit.focus`、`focus.unit`、`camera.center`、`camera.overview`、`camera.exit-overview`、`camera.shake` 经 core 裁决后只转发同名 `WorldEvent`，不写 `WorldState`，因此原探针始终看不到落点，直到 `WORLD_SYNC_ACK_TIMEOUT_MS` 超时后回 `internal_error`。

修复不是无条件成功：仅映射表内的命令收到 core 转发的同名 `WorldEvent` 才立即回 `ok:true`。状态变更仍走原状态探针；warn/error Notice 仍回 `rejected`；异名事件不算落点；没有状态或对应事件落点仍超时回 `internal_error`。

## 命令 → WorldEvent 映射

单一来源：`src/stratix-gateway/api/websocket/world-sync/endpoint.ts:76-88` 的 `COMMAND_FORWARDED_WORLD_EVENT_TYPES`。映射键与值分别受 `HudCommand['type']`、`WorldEvent['type']` 约束。

core 没有另设独立的事件名运行时常量；下表“事件名出处”指向 `WorldEvent` 判别联合中的 `type` 字面量，事件词表起点为 `src/core/types.ts:2364`。

| HudCommand | WorldEvent | 事件名出处 | core 同名转发实现 |
| --- | --- | --- | --- |
| `unit.focus` | `unit.focus` | `src/core/types.ts:2624` | `src/core/runtime.ts:787-789` |
| `focus.unit` | `focus.unit` | `src/core/types.ts:2614` | `src/core/runtime.ts:776-778` |
| `camera.center` | `camera.center` | `src/core/types.ts:2409` | `src/core/runtime.ts:739-742` |
| `camera.overview` | `camera.overview` | `src/core/types.ts:2411` | `src/core/runtime.ts:744-746` |
| `camera.exit-overview` | `camera.exit-overview` | `src/core/types.ts:2416` | `src/core/runtime.ts:750-752` |
| `camera.shake` | `camera.shake` | `src/core/types.ts:2432` | `src/core/runtime.ts:757-760` |

`camera.director` 虽也转发同名事件，但会写 `WorldState.directorEnabled`，未加入纯视图映射，继续由原状态探针确认。

## diff 映射

- `src/stratix-gateway/api/websocket/world-sync/endpoint.ts:76-88`：新增命令到同名 WorldEvent 的单一映射表。
- `src/stratix-gateway/api/websocket/world-sync/endpoint.ts:148-201`：`LandingProbe` 保存期望事件名，新增 `observeWorldEvent`，只有同名事件才结算 `landed`；原 `observe` 状态与 Notice 判定不变。
- `src/stratix-gateway/api/websocket/world-sync/endpoint.ts:370-374`：core 事件订阅先通知在飞探针，再执行既有 `pushWorldEvent` 下行广播。
- `src/stratix-gateway/api/websocket/world-sync/endpoint.ts:449-452`：投递命令时按映射表构造探针；未登记命令的期望事件为 `null`。
- `src/stratix-gateway/api/websocket/world-sync/__tests__/endpoint.test.ts:78-251`：新增六条纯视图命令参数化用例及状态、拒绝、异名事件、无落点超时四类反例/回归用例。
- `src/stratix-gateway/api/websocket/world-sync/__tests__/ix-02-downlink-e2e.test.ts:304-314`：修正 S3 钉住旧缺陷的 `unit.focus` 回执断言，并注明本单语义修正及反例所在。

## 测试清单与数字

新增/修正覆盖：

1. `unit.focus`：收到 core 同名事件后立即 `ok:true`，store 引用不变。
2. `focus.unit`：收到 core 同名事件后立即 `ok:true`，store 引用不变。
3. `camera.center`：收到 core 同名事件后立即 `ok:true`，store 引用不变。
4. `camera.overview`：收到 core 同名事件后立即 `ok:true`，store 引用不变。
5. `camera.exit-overview`：收到 core 同名事件后立即 `ok:true`，store 引用不变。
6. `camera.shake`：收到 core 同名事件后立即 `ok:true`，store 引用不变。
7. `ui.navigate`：仍由 WorldState 状态探针回 `ok:true`，无事件冒充落点。
8. `unit.group.assign` 的非法 `group: 0`：core 拒绝，仍回 `rejected`。
9. `unit.focus` 只收到异名 `camera.overview`：不结算成功，仍超时 `internal_error`。
10. `theme.set`：core 不拒绝但无状态与事件落点，仍超时 `internal_error`，store 引用不变。
11. S3 端到端 `unit.focus`：`ok:false + internal_error` 改为 `ok:true + error undefined`；下行事件、本地总线、world 桥接与防回环断言保持。

实际执行结果：

- `npm run typecheck`：通过，0 TypeScript 错误。
- `npx jest src/stratix-gateway/api/websocket/world-sync --silent`：6/6 suites 通过，126/126 tests 通过，0 snapshots。
- 定向复核 `endpoint.test.ts` 与 `ix-02-downlink-e2e.test.ts`：2/2 suites 通过，38/38 tests 通过。
- `git diff --check`：通过，无 whitespace 错误。

既有断言修改清单只有一项：`src/stratix-gateway/api/websocket/world-sync/__tests__/ix-02-downlink-e2e.test.ts` 中 `focusAck` 的成功语义修正。其它既有 world-sync 断言未改。

## 写范围自查

- 改动仅落在 `src/stratix-gateway/api/websocket/world-sync/`（含 `__tests__/`）与本报告 `reports/weak-model/world-sync-focus-ack-20261213.md`。
- `src/core/types.ts`、`src/core/runtime.ts` 仅只读核对，未修改；未修改 `src/hud/`、`src/world/`、`packages/task-engine/`、`docs/`、`src/app/services/`、`src/stratix-gateway/mcp/`。
- 未 push、未开 PR、未 merge，未写主检出或其它 worktree，未触碰运行中的服务，未调用 MCP。
- 真机验收（专用实例点“聚焦”1 秒内收到 ok ack、界面无错误提示）未由 worker 执行，按合同留待父会话合并换版后验收；本报告不以内存端到端测试冒充真机结果。
