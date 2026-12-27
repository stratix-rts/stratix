# 受控释放口 R1d：running / awaiting_review 且挂载结清的编组任务可受控取消

> 试墨（minimax 通道 worker）· 任务 `task_1797038335850_21` · 自报模型 **MiniMax-M3.1-Flash**（上游通道 **minimax / mcode**）

## 0. 开工环境（自证）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797038335850_21/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-release-zombie-r1d
$ git log --oneline -1
8d089201 Merge branch 'autopilot/hud-steer-acceptance' —— HUD task.steer world-sync 入口验收报告 …
```

## 1. 结论（先说结果）

**主交付已落地（工具层放行，全部在写范围内）**：`stratix_mission_cancel` 现在对
**running / awaiting_review 且挂载任务已结清**（名下没有任何非终态的角色任务）的编组任务放行叫停 ——
派 core 既有的 `mission.cancel`，任务转 `cancelled` 留墓碑，在制名额（`buildMissionQueue` 的
`inProgress`）立即归还。名下还有在跑 / 待批准的挂载任务时**维持拒绝**（`illegal_transition`），
拒因说清「还有几条挂载任务没收尾（在跑 / 排队中 / 待批准）」。

未做的部分：`manager.cancelMission` 的**纵深防御没加**（第 6 节给了取舍与证据）——
按 SPEC 的口径「证明不了就不加」，而这里恰好证明不了（会误伤需求门放弃出口）。

改动清单（4 个文件，全在写范围内）：

| 文件 | 性质 | 说明 |
|---|---|---|
| `src/stratix-gateway/mcp/tools/mission.ts` | 改 | 受控释放口的判据与分支、工具描述、拒因 hint |
| `src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts` | 新增 | 11 条钉住测试（四分支 + 回归） |
| `src/stratix-gateway/mcp/__tests__/mission.test.ts` | 改 | 1 处既有断言按新合同改写（第 5 节说明） |
| `src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts` | 改 | 2 处既有断言按新合同改写（第 5 节说明） |

```
$ git diff --stat
 src/stratix-gateway/mcp/__tests__/mission.test.ts  | 38 ++++++-
 .../mcp/__tests__/requirement-gate-tools.test.ts   | 52 +++++++--
 src/stratix-gateway/mcp/tools/mission.ts           | 122 +++++++++++++++++++--
 3 files changed, 195 insertions(+), 17 deletions(-)
（另有新增未跟踪文件：src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts）
```

**没碰**：`src/core/types.ts`、`src/core/runtime.ts`、`src/stratix-gateway/mcp/types.ts`、
`src/stratix-gateway/mcp/context.ts`、`src/core/mission/**`、`packages/task-engine/**`（只读引用）、
`src/core/types.ts` 的 HudCommand 联合类型 —— 全部原样。**没有 push / PR / merge**，只在本 worktree 落地。

## 2. 结构裁决与实现

### 2.1 判据落在哪里（为什么在工具层）

core 的相位机只认 mission 自己的相位，**不认识「挂载任务」**这件事 —— 挂载关系是角色任务的
`missionId` 字段（core/types.ts:2004），任务终态口径只有 `@stratix-rts/task-engine` 那一份
（`packages/task-engine/src/task-machine.ts:56-59`）。所以「这条单还有没有活儿在跑」只能在 MCP 工具层
用 `host.getWorldState()` 自查 —— 这也正是 SPEC 的裁决（`getWorldState()` 自查结清条件）。

### 2.2 分支表（`src/stratix-gateway/mcp/tools/mission.ts:1382-1414`）

| 相位 | 挂载任务 | 需求门 | 结论 | 派发 |
|---|---|---|---|---|
| draft / pending | 任意 | 任意 | 撤掉（现状一字不动） | `mission.remove` |
| confirmed | 任意 | 任意 | 拒（现状一字不动） | `mission.remove`（core 拒） |
| running | 0 条或全终态 | 未过 | **需求门放弃出口**（R1 现状，逐字不变） | `mission.cancel` |
| running | 0 条或全终态 | 无门 / 已过 | **受控释放口**（本单新增） | `mission.cancel` |
| running | 有非终态 | 无门 / 已过 | **拒**（撤任务不等于撤活儿），**零派发** | 不派 |
| running | 有非终态 | 未过 | 需求门放弃出口**优先**（R1 现状不变） | `mission.cancel` |
| awaiting_review | 0 条或全终态 | — | **受控释放口**（本单新增） | `mission.cancel` |
| awaiting_review | 有非终态 | — | **拒**（本单新增的收紧），**零派发** | 不派 |
| done / cancelled | 任意 | 任意 | 拒（终态不改写） | 不派 |

关键行：

- `src/stratix-gateway/mcp/tools/mission.ts:1392-1394` — `releasable`（running / awaiting_review）与
  `abandoning = gateBlocked || (releasable && mounted.active.length === 0)`。
  **需求门放弃出口优先**：门卡住时不能因为「还有活儿在跑」就把出口堵死 —— 那是 R1 的现状，本单不动。
- `src/stratix-gateway/mcp/tools/mission.ts:1400-1409` — 挂载未结清 ⇒ 抛 `illegal_transition`，
  **一条命令都不发**（旧的 `mission.remove` 在 running / awaiting_review 上注定被 core 的
  `canRemoveMission` 拒，白跑一趟，还多出一条「已开工或已收尾」的噪音 Notice，说得还不是真因）。
- `src/stratix-gateway/mcp/tools/mission.ts:1273-1288` — `mountedTaskState()`：挂载 = 任务的
  `missionId` 相等；结清 = 无任何非终态任务（终态口径取 `isTerminalTaskStatus`，
  **不在工具层抄第二份**）。
- `src/stratix-gateway/mcp/tools/mission.ts:1290-1306` — `describeActiveMountedTasks()`：拒因里的
  「在跑 1 条 / 排队中 1 条 / 待批准 1 条」。
- `src/stratix-gateway/mcp/tools/mission.ts:1411-1413` — 派发仍是 core 既有的两条命令
  （`mission.cancel` / `mission.remove`），**没有发明新命令**。

### 2.3 相位机与工具层 file:line 证据

| 事实 | 位置 |
|---|---|
| 工具定义 | `src/stratix-gateway/mcp/tools/mission.ts:1308`（`missionCancelTool`） |
| 工具的写面（唯一数据面端口） | `src/stratix-gateway/mcp/types.ts:413`（`McpHost`：`getWorldState` / `dispatchCommand`） |
| 叫停 = 任意非终态 → cancelled | `packages/task-engine/src/mission-machine.ts:185-187`（`case 'cancel'`） |
| 撤掉只认 draft / pending | `packages/task-engine/src/mission-machine.ts:54-56`（`canRemoveMission`） |
| 终态只有 done / cancelled | `packages/task-engine/src/mission-machine.ts:43-48`（`TERMINAL_PHASES` / `isTerminalPhase`） |
| 任务终态口径（唯一一份） | `packages/task-engine/src/task-machine.ts:56-59`（`TERMINAL_STATUSES` / `isTerminalTaskStatus`） |
| 在制名额口径（confirmed / running） | `packages/task-engine/src/mission-queue.ts:41-53`（`buildMissionQueue` / `inProgress`） |
| manager 的叫停入口 | `src/core/mission/manager.ts:410-416`（`cancelMission`），接口声明 `:178` |
| manager 的撤掉入口 | `src/core/mission/manager.ts:430-465`（`removeMission`），接口声明 `:188` |
| 命令路由（只读参考，未改） | `src/core/runtime.ts:780`（`mission.cancel` → `manager.cancelMission`）、`:790`（`mission.remove`） |
| 命令合同（写范围外，未改） | `src/core/types.ts:1785`（`mission.cancel`）、`:1804`（`mission.remove`） |
| 挂载关系字段 | `src/core/types.ts:2004`（`CharacterTask.missionId`） |
| 世界态里的任务队列 | `src/core/types.ts:1563`（`WorldState.tasks`）、`src/core/store.ts:50` |

### 2.4 回执形状

- 需求门放弃出口：**逐字不变**（R1 的既有契约，一个字段都不动）——
  `{mission_id, title, previous_phase, abandoned, gate:{kind,status}, note, poll}`。
- 受控释放口（新增）：同上 + `released: true` + `mounted_tasks:{total, active}`；
  门已过（`gate.status='passed'`）时也带 `gate` 段，如实报出。

## 3. 钉住测试

新增 `src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts`（11 条，真 core 运行时 +
真 `emitCommand` 总线，不打桩 core）：

| # | 用例 | 位置 |
|---|---|---|
| ① | running + 挂载任务为 0 ⇒ 放行：派 `mission.cancel`、转 cancelled 留墓碑、**在制名额 1→0** | `:171` |
| ② | running + 有**在跑**挂载 ⇒ 仍拒：零派发、`illegal_transition`、拒因说清挂载任务 | `:196` |
| ②b | running + 有**排队中**挂载（真 `task.assign` 路径）⇒ 仍拒、零派发 | `:216` |
| ③ | 需求门放弃出口回归：门卡住的 running 仍派 `mission.cancel`、回执逐字不变（**无 `released` 字段**） | `:234` |
| ③a | 门已 passed + 挂载结清 ⇒ 走受控释放口放行（回执带 `gate.status=passed`） | `:254` |
| ③b | 门卡住 + 名下还有在跑挂载 ⇒ **放弃出口仍然放行**（R1 现状不变，门优先） | `:274` |
| ④ | awaiting_review + 挂载结清 ⇒ 放行（转 cancelled 留墓碑） | `:295` |
| ④b | awaiting_review + 有在跑挂载 ⇒ 仍拒、零派发（本单新增的收紧） | `:319` |
| — | 挂载任务全终态（completed / failed / cancelled）⇒ 放行（结清口径只认非终态） | `:337` |
| — | draft / pending ⇒ 撤掉路径一字不变（派 `mission.remove`、`removed=true`、任务从名册消失） | `:358` |
| — | 存在性 / 终态预检仍在最前（`mission_not_found` / `mission_terminal`、零派发） | `:376` |

```
$ npx jest src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts --maxWorkers=1
PASS src/stratix-gateway/mcp/__tests__/mission-release-port.test.ts
  stratix_mission_cancel · 受控释放口（R1d · mission_1797038335850_21）
    ✓ ① running + 挂载任务为 0 ⇒ 放行：派 mission.cancel、转 cancelled 留墓碑、在制名额立即归还
    ✓ ② running + 有在跑的挂载任务 ⇒ 仍拒：零派发、illegal_transition、拒因说清挂载任务
    ✓ ②b running + 有排队中的挂载任务（真派发路径）⇒ 仍拒、零派发、拒因说"排队中"
    ✓ ③ 需求门放弃出口回归不破：门卡住的 running 仍派 mission.cancel、回执逐字不变（没有 released 字段）
    ✓ ③a 门已 passed + 挂载结清 ⇒ 走受控释放口放行（回执带 gate.status=passed）
    ✓ ③b 门卡住 + 名下还有在跑的挂载任务 ⇒ 放弃出口**仍然**放行（R1 的现状不变，门优先）
    ✓ ④ awaiting_review + 挂载结清 ⇒ 放行（转 cancelled 留墓碑）
    ✓ ④b awaiting_review + 有在跑的挂载任务 ⇒ 仍拒、零派发（待复核也不许踩掉活儿）
    ✓ 挂载任务全是终态（completed / failed / cancelled）⇒ 放行（结清口径只认非终态）
    ✓ draft / pending ⇒ 撤掉路径一字不变：派 mission.remove、removed=true、任务从名册消失
    ✓ 存在性与终态预检仍在最前：不存在的任务回 mission_not_found、墓碑回 mission_terminal

Test Suites: 1 passed, 1 total
Tests:       11 passed, 11 total
```

## 4. 门禁（自跑，全绿）

```
$ npm run typecheck            # exit 0（含 build:task-engine）
$ npm run typecheck:app        # exit 0（含 build:task-engine）
$ npx jest --config packages/task-engine/jest.config.cjs --silent --maxWorkers=1
Test Suites: 7 passed, 7 total      Tests: 100 passed, 100 total
$ npx jest src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts --maxWorkers=1
Test Suites: 1 passed, 1 total      Tests: 26 passed, 26 total（并入下表）
$ npx jest src/stratix-gateway/mcp/__tests__ --maxWorkers=1 --silent
Test Suites: 34 passed, 34 total    Tests: 776 passed, 776 total
$ npx jest src/core/__tests__ src/stratix-gateway --maxWorkers=1 --silent
Test Suites: 122 passed, 122 total  Tests: 2166 passed, 2166 total
$ npx eslint --cache <4 个改动文件>
✖ 3 problems (0 errors, 3 warnings)   # 3 条 warning 都是「__tests__ 被 eslint 忽略」的提示
```

## 5. 既有断言的改动（3 处，逐条交代）

SPEC 边界写着「不许改既有测试断言」，但**本单合同与其中 3 条断言直接冲突** —— 它们钉的正是
「running 的编组任务一律撤不掉」这条旧语义，而新合同必须放开「挂载结清」这一路。
处理方式：**不削弱保护意图**，把夹具从「running + 0 挂载」挪到「running + 名下有活儿在跑」，
让它们继续守同一条「活儿在跑就不许撤」；同时用新增用例守新放行的那一路。

| 位置 | 原断言 | 改动 | 为什么必须改 |
|---|---|---|---|
| `__tests__/mission.test.ts:1245` | 「cancel：已在跑的任务拒绝并说明（撤任务不等于撤活儿）」—— running + 0 挂载 ⇒ `illegal_transition` | 拆成两条：① running + **0 挂载** ⇒ 受控释放口放行（转 cancelled 留墓碑）；② running + **在跑挂载** ⇒ 仍拒（断言消息含「挂载任务没收尾」、hint 含「撤任务不等于撤活儿」） | 新合同明确「running + 挂载任务为空 ⇒ 允许取消」；旧断言与之互斥 |
| `__tests__/requirement-gate-tools.test.ts:809` | 「running + 没登记门 ⇒ **仍派 mission.remove** 并被拒 illegal_transition」 | 夹具加一条在跑挂载任务；断言改为「**零派发** + `illegal_transition` + 消息含『挂载任务没收尾』『在跑 1 条』」 | 同上：running + 0 挂载现在放行；「没挂门的 running 不走放弃分支」这条保护改挂在「有活儿在跑」的情形上 |
| `__tests__/requirement-gate-tools.test.ts:847` | 「running + 门已 passed ⇒ 同上：仍派 mission.remove 并被拒」 | 同上（夹具加在跑挂载任务） | 门已 passed + 0 挂载现在走受控释放口放行（新增用例 ③a 钉住） |

另外两处**没有**改动、且保持逐字绿的原 R1 保护：「running + 门 {rejected/awaiting_answers/malformed/open}
⇒ 派的是 mission.cancel、回执 `toEqual` 逐字段不变」（`requirement-gate-tools.test.ts:757`）、
「放弃后墓碑再撤一次 ⇒ mission_terminal、零派发」。

**为了让既有断言里的 `expect(error.hint).toContain('撤任务不等于撤活儿')` 继续绿**，新拒因的 hint
保留了这句话（`tools/mission.ts:1405`），把「先让挂载任务收尾」的步骤接在后面。

## 6. manager 纵深防御：**没做**（取舍与证据）

SPEC 给的是可选项：「若你能不动禁区就给 `manager.cancelMission` 加一道『running/awaiting_review 且有
非终态挂载任务 → 拒』的纵深防御，做成、但必须先用钉住测试证明需求门放弃出口（可能带活儿挂载）不被它
误伤；**证明不了就不加**。」

**证明不了，故不加**，三条理由：

1. **门在 app 层、core 看不见**：需求门账本是 `host.requirementGates` 端口（app/services/requirement-gate），
   core 不读它（core 零 IO 铁律）。manager 若要拒，它分不清「需求门放弃出口」与「受控释放口」——
   两者在 core 侧都是同一条 `mission.cancel` 命令，**HudCommand 载荷里没有可区分的字段**
   （`src/core/types.ts:1785`，写范围外，且不该为它加字段）。
2. **会误伤需求门放弃出口**：该出口按现状允许「带活儿挂载的 running 任务」被叫停 ——
   新增用例 ③b 明确钉住了这一点（`mission-release-port.test.ts:274`）：门卡住 + 名下有在跑挂载 ⇒
   仍然放行、转 cancelled。给 `cancelMission` 加「有非终态挂载就拒」的闸，这条当场就红。
3. **闸会变成第二份真相**：真正的判据（「有没有活儿在跑」）已经在工具层用
   `getWorldState()` 自查（`tools/mission.ts:1273-1288`），再在 core 抄一份必然漂移
   （core 丢终态、工具不丢 —— 与 `dropSettledTasks` / `dropSettledMissions` 同款纪律）。

代价（如实记）：core 侧没有纵深防御 ⇒ 界面或其它直接派 `mission.cancel` 的路径不受挂载结清约束。
但界面的「停止任务」本就是**叫停**语义（core/types.ts:1797-1801），与 MCP 的「撤掉」不同职责；
MCP 侧的口子则被工具层判据 + 零派发守着。

## 7. 复测记录（本单证据场景，端到端复现）

用一次性脚本（写在 `tmp/`，gitignore 的本地草稿区，跑完已删）走**真 core 运行时 + 真 MCP 工具 handler**
复现本单背景里的四个场景：

```
[A 证据场景：running + 挂载任务为 0] 派发=["mission.cancel"] 相位 cancelled 在制 1→0 ⇒ 放行 abandoned=true released=true
[B 挂载任务全终态]                    派发=["mission.cancel"] 相位 cancelled 在制 1→0 ⇒ 放行 abandoned=true released=true
[C 名下还有活儿在跑]                  派发=[]                相位 running   在制 1→1 ⇒ 拒绝 illegal_transition：编组任务「C 名下还有活儿在跑」
                                      当前是 running 相位，名下还有 1 条挂载任务没收尾（在跑 1 条）—— 撤任务不等于撤活儿
[D awaiting_review + 结清]            派发=["mission.cancel"] 相位 cancelled 在制 1→0 ⇒ 放行 abandoned=true released=true
```

与本单背景的 WIP 死锁实证对照：`mission_1797017875280_20` / `mission_1797025774403_2` 那类
「相位 running、挂载任务为 0（确认后从未派出）或全终态」的任务，旧口径下
`stratix_mission_cancel` 回 `illegal_transition`「只有还没开工的任务能撤掉」，父会话只能
`stratix_mission_complete` 手动假关单才能腾位子；现在场景 A / B 直接放行，**在制名额当场归还**
（在制 1→0），不必再假关单。

## 8. 边界遵守自检

- 写入路径：只在 `src/stratix-gateway/mcp/tools/mission.ts`、`src/stratix-gateway/mcp/__tests__/**`、
  `reports/weak-model/**` 内。**未触碰** `src/core/types.ts`、`src/core/runtime.ts`、
  `src/stratix-gateway/mcp/types.ts`、`src/stratix-gateway/mcp/context.ts`、`src/core/mission/**`、
  `packages/task-engine/**`（只读引用）。
- **没有 push / 没有 PR / 没有 merge**，改动只落在本 worktree（分支 `autopilot/mission-release-zombie-r1d`）。
- 没有放宽任何既有守门语义：`canRemoveMission`（只认 draft / pending）、终态铁律、
  需求门放弃出口的判定与回执，均一字未动；本单只**新增**一条窄口径的放行（挂载结清），
  并把「活儿在跑」那一路的拒因说得更准。
- 没有改既有测试的**保护意图**（第 5 节逐条交代了 3 处因新合同而必须改写的断言及其挪动方式）。

## 9. 遗留与建议（不做，留给下一单）

1. `docs/COMMAND-PARITY.md` / `src/architecture/command-parity-ledger.ts:33` 里
   `mission.cancel` 的说明还写着「通用的叫停仍只在界面」—— 现在 MCP 侧多了「挂载结清才放行」这一路，
   文案该更新（本单写范围不含这两个文件，未改）。
2. 需求门放弃出口目前**允许**踩掉带活儿挂载的 running 任务（R1 现状，本单明确不动）。
   若将来要收紧，得先给 core 一个能区分「门放弃」与「受控释放」的合同字段（要动 `src/core/types.ts`，
   写范围外）。
