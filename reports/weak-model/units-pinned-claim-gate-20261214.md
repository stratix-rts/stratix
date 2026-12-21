# units 钉死约束落进认领资格判定面 · 交付报告

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797867063521_64/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797867063521_64
$ git status --porcelain（本任务改动面）
 M packages/task-engine/src/pull-claim.ts
 M packages/task-engine/tests/pull-claim.test.ts
```

只动合同写域内（`packages/task-engine/**`、`reports/weak-model/**`）的文件；**禁写文件（src/app / src/core / packages/contracts）零字节改动**。不 commit、不 push，快照交付。

## 判定位（file:line）

| 面 | 判定位 | 语义 |
|---|---|---|
| ① 候选面（闸通电） | `src/app/services/task-service.ts:5780-5781`：`selectPullCandidates(pullCandidateContextOf(state, { now, workerId, holds }), …)` | `state` 来自 `deps.getState()`（TaskServiceDeps 声明在 2632 行，类型面必带 `characters`/`units`）⇒ 名册随第一参数进 context，钉死候选在认领入口被剔除 |
| ② 复核面（提交前） | `src/app/services/task-service.ts:5918-5920`：`revalidate: (task, current) => pullCandidateExclusion(task, pullCandidateContextOf(current, { now, workerId, holds }))` | 名册同样经 `pullCandidateContextOf` 透传进复核；`revalidate` 返回类型是 `PullCandidateExclusion`（三值穷举联合，禁扩）⇒ 复核判三道过滤；钉死事实由①在同一同步认领路径内用同一份名单先行过滤，②无需也无法重复表达钉死 |

## 实现（纯加法，`packages/task-engine/src/pull-claim.ts`）

1. **名册入 context（可选字段）**：`PullCandidateContext` 增 `characters?: readonly PullClaimCharacterLike[]`（最小形状 `id`/`name`/`externalSessionId`/`instanceId`）、`units?: readonly PullClaimUnitLike[]`（`id`/`characterId`/`instanceId`）。结构化兼容：完整 CharacterView/UnitView 可直接传入。不给名册 ⇒ 闸不启用（不误伤任何既有认领）。
2. **闸本体 `unitsPinnedExclusion`（新导出纯函数）**：任务经 `missionId` 挂编组 ⇒ 取 `MissionView.unitIds`；没挂编组 / 编组不在名册 / `unitIds` 为空 ⇒ 没钉死，放行；`workerId` 缺省或认不上任何角色 ⇒ 不比；名单里的单位在名册对不上或没绑 `characterId`（老快照 / 名册不全）⇒ 投影不出完整名单 ⇒ 不拦。**每一档证据不足都不拦——资格闸只拦「确证不匹配」**。确证后：认领者角色（经三认法对上）在名单内 ⇒ 放行；不在 ⇒ 拦，detail 报「任务钉死给〈角色名列表〉（编组〈id〉的单位名单），认领者〈workerId〉（角色〈id〉）不在名单内」。
3. **认法口径**：worker id 对角色用**三认法**（id / name / externalSessionId，同序），与 app 层 `src/app/services/pull-affinity.ts:64-67`（`resolveWorkerAffinityProfile`）同口径——那边认得出人设的 worker，这边认得出资格；那边认不出的，这边也不拦。
4. **独立回执通道，不扩三值联合**：钉死候选**不进 `excluded`**（`PullCandidateExclusion` 是三值穷举联合：`match.ts:280` `EXCLUSION_DETAIL` 穷举 Record、`pump.ts:962` 窄 Map 按穷举消费，扩值 = 禁写文件类型面破环）。新导出类型 `PullCandidateUnitsPinnedExcluded`（`taskId` / `reason: 'units_pinned'` / `detail`）。`selectPullCandidates` 回执增**可选** `unitsPinnedOut?`，且**仅非空时出现**——无钉死路径的回执形状逐字不变（既有精确断言 `toEqual({ candidates: [], excluded: [] })` 未改一字仍全绿）。
5. **闸前置**：`selectPullCandidates` 里先走钉死闸、后走既有三道过滤；闸放行（名单内 worker）的任务照吃 dependency_unmet / scope_conflict / held_for_other（契约测试第 4 用例钉死此序）。
6. **`pullCandidateContextOf` 透传名册（副本口径）**：state 参数面加可选 `characters`/`units`，体内与 tasks/missions 走同一句 `filterInstanceScope`（COALESCE「缺省 ⇒ 默认沙盒」同一把尺子），透传进 context。
7. **泵 / 派单面免疫（零回归的结构性原因）**：`decide()`（pump.ts:863）传入的 PumpState 不带名册字段 ⇒ 结构化类型下闸不启用；派单面（pump:1040、match:635）直接调 `pullCandidateExclusion`（签名未动一字）⇒ 派单面看不到钉死闸。

## 契约测试（`packages/task-engine/tests/pull-claim.test.ts`，既有夹具风格）

- **三态**：① dsh 钉死任务被 kimi（名单外，workerId=`char_kimi`）认领 ⇒ 不进候选、不进 excluded、进 `unitsPinnedOut`（detail 含钉的角色名与来者 id）；② 钉死任务被名单内 worker 以三种认法（id `char_dsh` / 名字 `DSH` / 外部会话 `sess_dsh`）认领 ⇒ 各自放行进候选；③ 无钉死 / 证据不足各档（没挂编组、空名单、无名册、无 workerId、泵并发位形状 workerId、名单对不上名册）⇒ 按池序不变、通道缺省（零回归）。
- **透传名册**：`pullCandidateContextOf` 按 `activeInstanceId` 过滤 characters/units；不给名册 ⇒ 空数组（闸自动不启用）；泵面形状（state 不带名册）即便带 workerId 也不启用闸。
- **闸前置不改既有三道**：闸放行后 dependency_unmet / scope_conflict / held_for_other 照拦（各用独立上下文，互不串染）。

## 验证（全绿，均为 mise exec 钉版 Node v23.11.1）

| 验证 | 命令口径 | 结果 |
|---|---|---|
| 根 typecheck | `mise exec -- npm run typecheck` | 0 错（exit 0） |
| tests typecheck | `mise exec -- npm run typecheck:tests` | 0 错（exit 0） |
| 引擎包全套件 | `npx jest --config jest.config.cjs --maxWorkers=1`（包内） | **29 suites / 502 tests 全过** |
| 派单面 match | 根 jest `src/core/dispatch/__tests__/match.test.ts` | 30/30 |
| 派单泵 pump | 根 jest `src/core/dispatch/__tests__/pump.test.ts` | 47/47 |
| 派单预留 | 根 jest `src/core/dispatch/__tests__/match-pull-reserve.test.ts` | 10/10 |
| 认领主链 | 根 jest `src/app/__tests__/task-service.test.ts` | **240/240**（既有认领行为零回归） |
| 认领 shim 面 | `src/core/task/__tests__/manager-claim.test.ts` | 30/30 |

## gateway 回执面核对（如实记账）

`src/stratix-gateway/mcp/tools/pull.ts:780-794` 的 `excludedView`/`claimFailureDetails` 只透传 `outcome.excluded`（三值词表通道）。钉死拒绝走 `unitsPinnedOut` 独立通道，而把该通道并进认领失败回执需要改 `src/app/services/task-service.ts`（禁写）与 `pull.ts` 的 details 组装（本次合同未授予该行级改动需求——`pull.ts` 在写域内但 `excluded`/`unitsPinnedOut` 的并流点在禁写的服务层）。**结论：钉死闸在认领资格面已生效**（名单外 worker 领不到钉死任务，任务留池），但 MCP 回执的 details 暂不带 `units_pinned` 明细条目；接线属后续合同（改 task-service.ts:5823-5830 的 selection 重建处 + pull.ts `claimFailureDetails` 三行加法）。

## 语义边界（如实记账）

- 钉死闸**只**由 `selectPullCandidates` 执行：泵/派单面不启用（结构性免疫，见实现第 7 条）。这保证派单面零回归，同时意味着钉死约束目前只在**拉取式认领**路径生效——与任务原文「认领资格判定面」的口径一致。
- 名册证据不足时的「不拦」是**有意保守**（资格闸只拦确证不匹配，不误伤既有认领）；代价是老快照 / 名册不全时钉死约束暂不生效，回执无假阳性。
