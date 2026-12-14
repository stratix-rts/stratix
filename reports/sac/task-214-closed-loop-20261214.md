# task-214 六项定案、契约⑦⑧与假数据闭环证据（2026-12-14，R3 终稿）

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797255319629_41/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797255319629_41
```

角色：衡镜（kimi-code / k3.1-pro，按派单自报；不伪造模型身份）。未切分支、未 push、未开 PR、未 merge。

## 1. WIP 导回与权威口径

- R3 在 `stratix/task_1797255319629_41` 执行 `git cherry-pick a017e585`。`docs/MCP-SPEC.md` 出现内容冲突，按派单「保留 WIP 全量」取 theirs 后手合继续，形成提交 `05c6b260`；提交统计为 42 文件、1068 行新增、244 行删除。
- task_38 的原始导回链为：从 task_1797251350173_34 生成并应用 `/tmp/wip-34.patch`，再复制 4 个未跟踪文件；task_38 继续补缺后形成上述 42 文件遗产。
- R3 逐文件对照 owner 亲阅的 `OWNER-REVIEW-2026-12-14.md` §一.3、§六、§九～§十一审计。契约⑦为 rejected 状态机；契约⑧为真实 `dependsOn` 的自下而上投影；位置为状态的确定函数；当前状态视图不堆历史；世界观统一为「中世纪小镇」。既有 TaskStatus 六值未增加。
- R3 源码审计未发现契约⑦⑧、最小闭环、只展示当前、位置可预见性或改名扫尾的代码缺口，因此未扩大代码改动面。首轮全量 Jest 发现 cherry-pick 整取 WIP 文档时覆盖了基线 `stratix_eval_confirm` 文档面；已把基线全文与 WIP 契约⑦⑧增量重新手合，注册表定向测试复绿。其余补缺为本报告与新增本任务 weak-model 报告。

## 2. 假数据闭环探针

测试：`src/app/__tests__/task-214-closed-loop.test.ts`。使用真实 sql.js SQLite 与 `task_timeline` DAO，不是内存假 DAO。

事件链：queued ×2 → started ×2 → awaiting_approval → rejected → resubmitted → approved → completed，共 9 条。读回持久事件后转换为回放节拍，再调用生产 `worldAt(t)`；同一事件集、同一时刻两次序列化结果逐字节一致。

```json
{
  "timelineEvents": 9,
  "rejectedAt": 1700000000400,
  "resubmissionCount": 1,
  "approvedBefore": 0,
  "approvedAfter": 1,
  "before": {
    "research": { "phase": "awaiting_approval", "windowLight": "progress", "stationLit": true, "facilityType": "library" },
    "build": { "phase": "running", "windowLight": "progress", "stationLit": false, "dependsOn": ["research"], "facilityType": "workshop" },
    "researchUnit": { "x": 1548.8571428571427, "y": 1200, "phase": "awaiting_approval", "posture": "awaiting" }
  },
  "after": {
    "research": { "phase": "completed", "windowLight": "success", "stationLit": true, "facilityType": "library" },
    "build": { "phase": "running", "windowLight": "progress", "stationLit": true, "dependsOn": ["research"], "facilityType": "workshop" },
    "researchUnit": { "x": 1516, "y": 2224, "phase": "completed", "posture": "idle" }
  },
  "replayBytes": 634,
  "replayByteIdentical": true
}
```

- rejected / resubmitted 后仍在图书馆并保持待批姿态；完成后回固定待命位、idle。
- 窗色 `progress → success`；下游工位 `stationLit: false → true`；批准计数 `0 → 1`。
- `src/app/__tests__/battlefield-play-layer.e2e.test.ts` 另以真实审批卡按钮验证战场批准数字变化：`{ "before": 0, "after": 1, "status": "running" }`。
- `src/world/objects/__tests__/building-layer.test.ts` 直接断言当前任务只有一个显示节点、无历史进度元素，并验证阻塞解除后实际窗光重画。

## 3. R3 门禁（cpu-lock 串行）

所有 Jest/tsc 均经 `/home/hotjp/.openclaw/workspace/tmp/sac/cpu-lock.sh` 串行执行。

```text
$ npm run typecheck
[cpu-lock] 结束 exit=0：npm run typecheck

$ npx jest src/stratix-gateway/mcp/__tests__/registry.test.ts src/app/__tests__/task-214-closed-loop.test.ts src/core/__tests__/task-contract-seven-eight.test.ts --silent --maxWorkers=1
Test Suites: 3 passed, 3 total
Tests:       27 passed, 27 total
Time:        3.079 s
exit=0

$ npx jest --silent --maxWorkers=1
Test Suites: 1 skipped, 778 passed, 778 of 779 total
Tests:       19 skipped, 12223 passed, 12242 total
Snapshots:   1 passed, 1 total
Time:        236.979 s, estimated 378 s
[cpu-lock] 结束 exit=0：npx jest --silent --maxWorkers=1

$ npm --prefix packages/task-engine test -- --runInBand task-machine.test.ts
Test Suites: 1 passed, 1 total
Tests:       17 passed, 17 total
Time:        0.718 s
exit=0
```

首轮全量曾实际跑出 `1 failed / 12222 passed`：唯一失败为 `docs/MCP-SPEC.md` 注册工具矩阵缺基线 `stratix_eval_confirm` 行。恢复基线全文并叠加 WIP 契约⑦⑧后，先以 registry + 闭环 + 契约⑦⑧定向 27 测试验证，再完成上述全量 0 失败复跑。未删除、skip 或放宽任何既有测试；汇总中的 1 个套件 / 19 个测试 skipped 为仓库原状。

## 4. R3 逐文件符合性 / 差异 / 补缺动作

下表覆盖 cherry-pick 提交的全部 42 文件。「无需补缺」表示 R3 已读该文件的变更面与相关调用/断言，未再改代码；不是只凭 task_38 旧报告背书。

| 文件 | 对照定案的符合性 | R3 差异与补缺动作 |
|---|---|---|
| `docs/COMMAND-PARITY.md` | 符合⑦；批准/驳回命令口径为待批可重提，不改命令名。 | 无差异；无需补缺。 |
| `docs/MCP-SPEC.md` | 符合⑦⑧；v1.61 记录 rejectedAt、重提计数、dependsOn、兼容性与回执变化。 | 差异：整取 WIP 时覆盖基线 eval_confirm 文档面；补缺：恢复基线全文并叠加契约⑦⑧增量，registry 测试复绿。 |
| `docs/UBIQUITOUS-LANGUAGE.md` | 符合§七～§十一；中世纪小镇、RPG 交互、依赖投影、当前态与位置即状态已入术语表。 | 无差异；旧名仅以“弃用”说明保留，无需补缺。 |
| `packages/task-engine/src/task-machine.ts` | 符合⑦⑧；reject 保持待批，resubmit 递增计数，createQueuedTask 归一 dependsOn。 | 无差异；无需补缺。 |
| `packages/task-engine/src/types.ts` | 符合⑦⑧；契约字段与 rejected/resubmitted 时间线词齐全，TaskStatus 仍六值。 | 无差异；无需补缺。 |
| `packages/task-engine/tests/task-machine.test.ts` | 符合⑦；覆盖驳回、重提、终态拒绝，未放宽原断言。 | 无差异；无需补缺。 |
| `reports/design/task-214/concepts/03-remetaphor/CONCEPT.md` | 符合§八；只改世界观文档措辞，不改代码标识符。 | 无差异；改名扫描无残留，无需补缺。 |
| `reports/design/task-214/concepts/COMPARISON.md` | 符合§八；旧港口称谓改为中世纪小镇，其余比较结论不动。 | 无差异；改名扫描无残留，无需补缺。 |
| `reports/design/task-214/concepts/PLAY-LAYER.md` | 符合⑦；无“驳回直达 failed”的过期描述。 | 无差异；无需补缺。 |
| `reports/design/task-214/concepts/SYNTHESIS.md` | 符合§六～§十一；六项定案、品类、当前态与位置原则集中落档。 | 无差异；无需补缺。 |
| `src/app/__tests__/battlefield-play-layer.e2e.test.ts` | 符合⑦及§十一；真实点击批准/驳回，批准计数 0→1，驳回保持待批。 | 无差异；无需补缺。 |
| `src/app/__tests__/persistence/task-contract-columns.test.ts` | 符合⑦⑧；rejected_at、重提计数、dependsOn 往返与老行缺省均有断言。 | 无差异；无需补缺。 |
| `src/app/__tests__/persistence/task-pull-fields.test.ts` | 符合⑦；两条建表路径的 rejected_at 列序一致。 | 无差异；无需补缺。 |
| `src/app/__tests__/task-service.test.ts` | 符合⑦；驳回不结算、不续泵、不释放续段记录，外部 fail 语义不动。 | 无差异；无需补缺。 |
| `src/app/__tests__/task-timeline-service.test.ts` | 符合⑦；rejected/resubmitted 各一拍，计数进 payload，快照保持待批。 | 无差异；无需补缺。 |
| `src/app/services/persistence/instance-loader-node.ts` | 符合⑦⑧；持久记录恢复 rejectedAt、resubmissionCount、dependsOn。 | 无差异；无需补缺。 |
| `src/app/services/persistence/task-record-dao.ts` | 符合⑦⑧；纯加 rejected_at 列，计数与依赖进 task_meta，显式 SELECT 已补列。 | 无差异；无需补缺。 |
| `src/app/services/persistence/task-timeline-dao.ts` | 符合⑦；事件词表注释同步，append-only 行为不改。 | 无差异；无需补缺。 |
| `src/app/services/task-service.ts` | 符合⑦⑧；新事件落快照/timeline，字段进持久记录，驳回不触发失败结算。 | 无差异；无需补缺。 |
| `src/core/__tests__/task.test.ts` | 符合⑦；状态机、manager、真 runtime 全链采用可重提口径。 | 无差异；无需补缺。 |
| `src/core/runtime.ts` | 符合①⑧；task.assign 实际透传 kind/dependsOn。 | 无差异；无需补缺。 |
| `src/core/task/manager.ts` | 符合⑦⑧；派发接依赖，reject/resubmit 发独立事件且不发 task.failed。 | 无差异；无需补缺。 |
| `src/core/types.ts` | 符合⑦⑧及§十一；命令、事件、ReplayBeat、UnitPose 契约同步，未新增任务相位。 | 无差异；无需补缺。 |
| `src/hud/__tests__/agent-panel.test.ts` | 符合⑦；批准卡消失、驳回后仍可处理待批计划。 | 无差异；无需补缺。 |
| `src/hud/components/battlefield-task-dialog/battlefield-task-dialog.ts` | 符合⑦；驳回后关闭当前弹窗，任务本体仍待批可重提。 | 无差异；无需补缺。 |
| `src/hud/panels/agent-panel.ts` | 符合⑦；驳回动作注释与命令通路一致。 | 无差异；无需补缺。 |
| `src/stratix-database/StratixDatabase.ts` | 符合⑦；新库/老库均补 rejected_at，可空且无 DEFAULT。 | 无差异；无需补缺。 |
| `src/stratix-gateway/mcp/__tests__/task-approval.test.ts` | 符合⑦；MCP 回执与 core rejectedAt 一致。 | 无差异；无需补缺。 |
| `src/stratix-gateway/mcp/tools/task.ts` | 符合⑦；reject 成功判据为 rejectedAt 新增/更新，返回只增 rejected_at。 | 无差异；其余工具入参按 v1.61 明确不变，无需补缺。 |
| `src/world/__tests__/task-fx.test.ts` | 符合⑦；红色失败浮标只由外部 failed 触发，不归因驳回。 | 无差异；无需补缺。 |
| `src/world/bridge/bus-adapter.ts` | 符合⑦⑩；rejected/resubmitted 投影当前待批表现，不渲染历史。 | 无差异；无需补缺。 |
| `src/world/dev/main.ts` | 符合⑦；开发事件描述覆盖两种新事件。 | 无差异；无需补缺。 |
| `src/world/objects/__tests__/building-layer.test.ts` | 符合⑧⑩；有当前态无历史元素与真实窗光阻塞→点亮断言。 | 无差异；无需补缺。 |
| `src/world/objects/__tests__/pose-projection.test.ts` | 符合§十一；终态固定待命、idle，同输入位置/整图结果确定一致。 | 无差异；无需补缺。 |
| `src/world/objects/building-layer.ts` | 符合⑧⑩；stationLit=false 时实际窗光熄灭，依赖解除后按当前快照重画。 | 无差异；无需补缺。 |
| `src/world/objects/pose-projection.ts` | 符合⑦⑧⑪；复用精确任务相位，worldAt 投影窗色/工位，位置纯函数且禁随机漫游。 | 无差异；无需补缺。 |
| `src/world/objects/task-building.ts` | 符合⑧⑪；固定 kind→facility 多对一注册表，真实依赖决定 stationLit。 | 无差异；无需补缺。 |
| `src/world/objects/task-fx.ts` | 符合⑦；注释与驳回/重提保持 awaiting 问号的行为一致。 | 无差异；无需补缺。 |
| `src/app/__tests__/task-214-closed-loop.test.ts` | 符合⑥⑧⑩⑪；完整持久化回放、批准计数、窗色/工位/位置与双回放一致性断言真实存在。 | 无差异；R3 以全量 Jest 实跑复核，无需补缺。 |
| `src/core/__tests__/task-contract-seven-eight.test.ts` | 符合⑦⑧；真 runtime 依赖透传、完整驳回重提链与 MapBoard 依赖门。 | 无差异；无需补缺。 |
| `src/world/objects/timeline-replay.ts` | 符合⑦⑩；timeline 转 ReplayBeat 保留精确六态与 kind，历史只供回放。 | 无差异；无需补缺。 |
| `reports/sac/task-214-closed-loop-20261214.md` | 本报告；记录 R3 工作区实证、42 文件结论与范围差异。 | 旧报告仍是 task_38 路径且未跑全量 Jest；R3 更新路径、cherry-pick 事实、逐文件差异/动作与本轮门禁。 |

## 5. 范围差异（不伪称额外实现）

- 容量、集火冷却、经验计数、街道回流/分叉/合并、第 0/1 步边界已写入设计/术语文档；本单没有新增玩法数值、任务相位或独立街道系统。
- 包/配方版本随 timeline payload 持久化由假数据闭环验证；本单未新增包/配方注册表。artifacts 项目内目录与迁移完整性是设计定案，本单未改文件系统布局。
- R3 已实跑全量根 Jest：778 套件通过、1 套件按仓库原状跳过，12223 测试通过、19 测试按仓库原状跳过，0 失败；闭环定向与 task-machine 补跑也均全绿。
