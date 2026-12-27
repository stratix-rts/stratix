# 需求门 cancelled 依赖不再放行（task_1797091811197_5）

> 编组任务：mission_1796697730788_21 · 开工：2026-12-13 00:10
> 范围：packages/task-engine、src/stratix-gateway、reports、各 __tests__（合同允许集内；src/core、src/hud、docs 未动）

## 0. 开工时的位置

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797091811197_5/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797091811197_5
```

## 1. 真机证据与根因

- **真机**（2026-12-08 10:41，master 5e8fe523）：G0 需求门编组任务 `mission_1796696214723_4`
  因问初任务交付验证失败被 core 打成 `cancelled` 后，依赖它的实施子任务 `mission_1796696214723_5`
  **立刻可确认**（`stratix_mission_confirm` 回 `confirmed=true` / `phase=running` / `blocked_by=None`）——
  门没过就放行，G0 形同虚设。
- **根因锚点**（本单读过的原样）：
  - `packages/task-engine/src/mission-machine.ts:50`（改前）：`isDependencyStatusSatisfied` =
    `COMPLETED_STATUSES ∋ phase || phase === 'cancelled'` —— **cancelled 被当满足**。
  - 消费点：`resolveMissionDependencies`（:239 改前）、`findMissingDependencies`（:265）、
    `isMissionUnlocked`（:212）、`collectNewlyUnlocked`（:284）。
  - `packages/task-engine/src/types.ts:30-36`：`MISSION_PHASES` **没有 'failed' 相位**
    （任务 failed ⇒ 编组任务 cancelled）⇒ 「失败来源」与「直接取消来源」在判定层都到达 `phase='cancelled'`，
    **两条路径必须都有用例**。
  - 需求门真相在**需求门账本**（`requirement-gates.jsonl`）：gateway 侧读口
    `src/stratix-gateway/mcp/tools/mission.ts` 的 `gateByKey`（:648 改前）、拒关单（:1755 改前）、
    `src/stratix-gateway/mcp/tools/governance.ts:303`。

## 2. 方案与取舍

### 2.1 task-engine：门判据做成**可选参数**（缺省 = 旧行为一字不变）

`packages/task-engine/src/mission-machine.ts`

| 位置 | 改动 |
|------|------|
| :233 | 新增 `MissionGateDependencyOptions { gateDependencyIds?: ReadonlySet<string>; gateKinds?: ReadonlyMap<string,string> }` |
| :241 | 新增 `GATE_DEPENDENCY_NOT_PASSED = 'gate-not-passed'`（机器可读原因） |
| :281 | 新增 `isGateDependencySatisfied(phase)`：**只有 `'done'` 才算门通过** |
| :288 | `resolveMissionDependencies(mission, allMissions, options?)`：门依赖走门判据，其余逐字照旧 |
| :324 | `findMissingDependencies(mission, allMissions, options?)` 透传 |
| :345 | `collectNewlyUnlocked(..., options?)` 透传（口径一致） |
| :251 | `MissionDependencyStatus` 增 `reason?` / `gateKind?`（**只在门依赖上出现**） |

`packages/task-engine/src/mission-queue.ts:49`：`buildMissionQueue(..., options?)` —— 就绪队列认门。

**关键取舍**

1. **判据放在引擎、门的信息由调用方喂进来**：引擎不认识需求门账本（引擎零 IO 的铁律），
   「哪些依赖是门」只有账本知道 ⇒ 引擎只判「这条门依赖满没满足」。
   **不给编组任务加第二份门状态字段**（合同明令）。
2. **门依赖只有 `'done'` 才算满足**：`cancelled` / `awaiting_review` / `running` / `confirmed` / `pending`
   一律不满足；**门那条不在名册里（被撤下 / 删了）也不满足** —— 门没了 ≠ 门过了。
3. **普通依赖判据一个字不动**：`cancelled` 依旧算满足（撤了就不挡路）。
   回归保护用例已钉死（引擎 1 组 + gateway 1 组）。
4. **普通依赖的形状逐字不变**：`reason` / `gateKind` 只在门依赖上出现，
   既有 `toEqual` 形状断言（`src/core/__tests__/mission-unlock.test.ts`、
   `src/core/__tests__/instance-scope-filter.test.ts`、`packages/task-engine/tests/mission-machine.test.ts`）逐字未变。
5. **门判据是相位驱动、不是门状态驱动**：契约要求「只有 phase='done' 才算满足」；
   账本里的门状态（open / awaiting_answers / rejected / malformed / passed）管的是「门裁定没过不许关单」，
   两件事各管各的，本单不动账本语义。

### 2.2 gateway：从账本读门依赖 → 喂进判定 → 派发前拦

`src/stratix-gateway/mcp/tools/mission.ts`

| 位置 | 改动 |
|------|------|
| :1897 | `gateDependencyOptions(host, missions)`：**从需求门账本**读出依赖边上的门（id + kind） |
| :1939 | `unsatisfiedGateDependencies(...)`：按引擎给的 `reason='gate-not-passed'` 挑出门依赖 |
| :1980 | `gateBlockError(...)`：**可操作**的失败信封（点名门 id / 门种类 / 当前相位 + 出路） |
| :1999 | `gateBlockHint(...)`：按门那条的当前相位说人话（出路 = 重派问初任务 / 新建门任务） |
| :1201 | `stratix_mission_confirm`：**派发前**拦（零副作用） |
| :383 | `stratix_mission_create`（auto_confirm=true）：门没过 ⇒ **不派 confirm**，停在 pending |
| :458 | create 回执多一个 `blocked_by_gates`（门 id / kind / phase / reason） |

`src/stratix-gateway/mcp/tools/governance.ts`（:152 / :532 / :616）：就绪队列（`stratix_mission_ready`、
副驾状态、`needs_you`）也认门 —— 门没过的任务**不进 ready**。

**关键取舍**

1. **拦在派发前、零副作用**：失败信封 `illegal_transition` + `retryable=false`，
   相位仍 `pending`、不建任务、门那条的相位一个字不动。
   （core 的 `mission.confirm` 守门只认普通依赖 —— `cancelled` 算满足 —— 不认识门；
   工具层不先拦一次，下游就会被 core 直接放进 `running`。）
2. **错误码复用 `illegal_transition`、不加新码**：`docs/MCP-SPEC.md` 在本单写范围外（不能加码），
   与本文件既有的两处门拒绝（关单被拦 :1807、放弃出口 :1499）同一口径。
   `message` 点名门 id / 门种类 / 当前相位，`hint` 给出路，`details.gates` 给结构化事实。
3. **`create` 走「ok:true + 停在 pending」而不是失败信封**：与既有口径一致
   （「依赖未满足不是失败：任务已建成，只是还不能开工」）；只有 `confirm` 按合同回可操作错误信封。
4. **就绪队列也认门**：否则 `stratix_mission_ready` 把门没过的下游报成 ready，agent 照着开工再被 confirm 拒 —— 两面说法。

### 2.3 明确**没做**的事（残留风险，如实记）

- **core 的 `mission.confirm` 守门仍不认门**：`src/core/mission/manager.ts:819` 的
  `findMissingDependencies(next, state.missions)` 是**普通依赖口径**。
  `src/core` 不在本单 allowed 集内（allowed = packages/task-engine / src/stratix-gateway / reports / __tests__），
  本单不动它 ⇒ **绕过 MCP 的路径（core 直调 / HUD 面板 `src/hud/panels/mission-confirm.ts`）仍可能放行**。
  建议下一单：把门依赖信息经组合根注入 core 的 manager（core 不读账本，注入即可），
  让 HUD 与 core 直调与 MCP 三处同口径。
- **没改 `docs/MCP-SPEC.md`**（forbidden）：工具描述里已写清门依赖的拒绝口径与出路。
- **没碰 `src/stratix-gateway/index.ts`**（在途单在改熔断受理路径）：本单只改 `mcp/tools/mission.ts`、
  `mcp/tools/governance.ts`。

## 3. 用例清单

### 3.1 task-engine（`packages/task-engine/tests/mission-gate-dependency.test.ts`，9 例全绿）

| 用例 | 断言要点 |
|------|----------|
| 门依赖 cancelled | `satisfied=false` + `reason='gate-not-passed'` + `gateKind='requirement-clarify'`；`findMissingDependencies` 返回门 id；`isMissionUnlocked=false` |
| 门依赖 awaiting_review / running / confirmed / pending | 一律不满足（带 reason 与 kind） |
| 门依赖 done | 满足；**不带**未满足原因；解锁 |
| 门那条不在名册里 | 仍不满足（门没了 ≠ 门过了） |
| **普通依赖 cancelled** | **依旧满足**（回归保护，防「为放行而改判定」）；无 reason / 无 gateKind |
| 普通依赖未满足 | **没有** reason 字段（门判据不外溢） |
| 不传门信息参数 | 与旧口径逐字一致（cancelled 的门依赖依旧算满足） |
| 普通依赖与门依赖混合 | 只卡门依赖那条 |
| 就绪队列 | 带门信息 ⇒ 门没过的落 blocked 不落 ready；不传 ⇒ 旧口径进 ready |

### 3.2 gateway（`src/stratix-gateway/mcp/__tests__/mission-gate-dependency.test.ts`，6 例全绿）

| 用例 | 断言要点 |
|------|----------|
| **门被取消（task-fail 派生路径：需求门放弃出口 `stratix_mission_cancel`）** | confirm 抛 `illegal_transition` / `retryable=false`；message 含门 id + `requirement-clarify` + `cancelled`；hint 含「重派」「新建门任务」；`details.gates[0]` 结构化事实；**零副作用**：没派 `mission.confirm`、下游相位仍 `pending`、门那条仍 `cancelled`、零任务 |
| **门被直接叫停（直接 cancel 路径：`stratix_mission_halt`）** | 同判（同样被拒、同样零副作用） |
| 门还在办 running / 待复核 awaiting_review | 同样不放行（message 含门 id 与当前相位） |
| 门过了（done） | 正常解锁：`confirmed=true` / `phase=running` |
| **普通依赖被取消** | **依旧解锁**（回归保护） |
| auto_confirm=true 且前置是没过门的门 | 不自动开工：`auto_confirm_applied=false` / `phase=pending` / `blocked_by_dependencies=[门 id]` / `blocked_by_gates=[门事实]` / next.hint 含「重派」 |

**用例有牙的证据**：把 `mission.ts:1206` 的拦门条件临时改成 `> 99`（等于关掉修复）后重跑，
6 例中 **3 例失败**（`应当抛错` —— 下游被直接放行，正是真机那条 bug）；
改回后 6 例全绿。

## 4. 验收证据

```
$ npm --prefix packages/task-engine test      → 8 suites / 112 tests 全绿（含新增 9 例）
$ npx jest src/stratix-gateway/mcp/__tests__/mission-gate-dependency.test.ts → 6/6 全绿
$ npx jest --silent                            → 668 suites passed, 0 failed（11122 tests passed, 19 skipped）
$ npm run typecheck                            → 0 错（build:task-engine + tsc --noEmit 无输出）
$ npx eslint <4 个改动的源文件>                 → 0 problem
```

- **软链环境**：本 worktree 的 `node_modules/@stratix-rts/task-engine` 原先指向**别的 worktree**
  （`task_1797090042421_1`）的包 —— 已按惯例 `ln -sfn` 指回本检出 `packages/task-engine`，
  并 `npm --prefix packages/task-engine run build` 重建（jest 另有 moduleNameMapper 直指源码，
  typecheck 走的是 dist，两条都要对）。

## 5. 术语（按 docs/UBIQUITOUS-LANGUAGE.md 的口径）

- **需求门**：挂在编组任务上的门（`requirement-clarify` 需求澄清 / `requirement-match` 需求对照），
  真相在需求门账本 `requirement-gates.jsonl`。
- **门那条 / 门编组任务**：挂着门的那条编组任务。
- **下游 / 依赖方**：把门那条列进 `depends_on` 的编组任务。
- **门没过**：门那条编组任务没走到 `done`（含 `cancelled` / `awaiting_review` / `running` / `pending`）。
- **相位**（编组任务）：`draft → pending → confirmed → running → awaiting_review → done`，
  `cancelled` 可从任一在办相位进入；**没有 `failed` 相位**（任务 failed ⇒ 编组任务 cancelled）。
