# 「需要你」收件箱 S2：copilot_status 多出 needs_you 段 + 需求门按实例过滤 · 执行报告

- 任务号：`task_1796775910188_9`（编组任务 `mission_1796770596007_7` P0 的 S2 切片；任务号取自派单信封【任务工作区】段，与 worktree 目录名一致 —— 合同禁止打开专用实例的数据目录，未对照 `world-snapshot.json`）
- 自报模型标识：`newapi/glm-5.4`（运行时上下文的 Current model identity）　角色：筑衡
- 运行时：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）
- 开工现场（在本任务目录里执行）：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796775910188_9/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/needs-you-inbox-s2-copilot-status
```

- 基线核对：开工时 `HEAD == origin/master == 9980cedb`（S1 的合并提交），工作区干净，无 master 漂移。
- 耗时：以 Stratix 的任务时间戳为准（本报告不自行推算总耗时）。终轮验收这一轮 `date -u` 实测 `START 2026-12-09T00:37:30Z` → `END 2026-12-09T00:39:20Z`（五条验收命令顺序跑完）。
- 轮数：第 1 轮（非返修）。一次通过率：待父会话复核。

## 1. 做了什么（一句话）

纯读投影：`stratix_copilot_status` 的 data 末尾多出 `needs_you` 段（接 WorldState / 需求门账本 / 自循环读口三路，Atlas 一路如实报 not_available）；`requirement_gates` 段改为按实例过滤；新增可选只读端口 `McpHost.evalLoops` 并在组合根两处接线；文档同步到 Spec v1.24。`src/core` 一个字没动，没加状态词、没新开 MCP 工具。

## 2. 改动文件表（file:line 均取自 `grep -n`）

| 文件 | 位置 | 改了什么 |
|------|------|----------|
| `src/stratix-gateway/mcp/tools/governance.ts` | `:1`、`:3`、`:21`、`:22` | 新 import：`deriveGoalTitle`（`@stratix-rts/task-engine`）、`EvalOptimizeLoopState`、`core/needs-you` 的 `buildNeedsYouSummary`、`inInstanceScope` |
| 同上 | `:207` | 共用的原因句常量 `REQUIREMENT_GATES_NOT_AVAILABLE_REASON`（需求门段与 needs_you 同一句） |
| 同上 | `:210`–`:237` | `ScopedRequirementGate` / `ScopedRequirementGates` + **共用过滤函数** `filterRequirementGates`（归属：门记的副本 → 任务的副本 → 默认沙盒；先副本后终态） |
| 同上 | `:261`、`:274`、`:282` | `scopedRequirementGates`（没账本 ⇒ null）；`requirementGatesSection` 改吃过滤结果，available 时多出 `omitted_other_instance` |
| 同上 | `:296`、`:302`、`:311`、`:312` | `NeedsYouSourceStatus` / `NeedsYouSection` 类型；自循环、Atlas 两句 not_available 原因 |
| 同上 | `:324`、`:341` | `evalLoopSource`（`list()` 抛错不吞 ⇒ unavailable）；`evalLoopInput`（since / detail / 认领目标 = 请求的副本 id） |
| 同上 | `:374` | `needsYouSection`：把真实实体翻成 S1 入参并拼 `sources` |
| 同上 | `:454`–`:457` | 工具描述补四行（needs_you 是什么、时间口径、sources 口径与告警类不进、needs_driver 的确认走 HTTP 口） |
| 同上 | `:485`、`:526`、`:527` | `const now = Date.now()` 只取一次；data 末尾 `requirement_gates` → `needs_you` |
| `src/stratix-gateway/mcp/types.ts` | `:27`、`:357` | `McpHost.evalLoops?: Pick<EvalOptimizeLoopReader, 'list'>`（JSDoc：为什么是端口、缺省 ⇒ not_available） |
| `src/stratix-gateway/mcp/context.ts` | `:14`、`:79`、`:178`、`:206` | `CoreMcpHostOptions.evalLoops?` 透传；没给就不挂这个键 |
| `src/stratix-gateway/index.ts` | `:390`、`:398`、`:411` | 两处 `createCoreMcpHost({...})` 加 `evalLoops: booted.evalLoops` |
| `src/stratix-gateway/mcp/__tests__/requirement-gate-tools.test.ts` | `:9`、`:509`、`:549`、`:565` | 文件头补 ⑥；既有两条 `toEqual` 各加一行 `omitted_other_instance: 0`（其余断言未动）；新增 describe「按实例过滤」 |
| `src/stratix-gateway/mcp/__tests__/governance.test.ts` | `:340` | 新增 describe「stratix_copilot_status · needs_you 段」 |
| `src/stratix-gateway/mcp/__tests__/tool-contract.test.ts` | `:91` | 新增一条契约自洽用例 |
| `docs/MCP-SPEC.md` | `:3`、`:1510`、`:1728` | 抬头 Spec v1.24；§3.2 表新增「需要你收件箱是只读投影」一行；§5.5 表最上面新增 v1.24 一行（旧行未动：`git diff --stat` 为 3 增 1 删，删的那 1 行就是抬头的版本号） |
| `docs/REQUIREMENT-GATE.md` | `:172` | 文件职责表末尾新增「副驾摘要按实例过滤（mission_1796770596007_7 S2）」一行 |
| `reports/weak-model/needs_you_inbox_s2_copilot_status.md` | 全文 | 本报告 |

## 3. 新增用例清单（共 10 条；带范围 jest 基线 78 → 88，增量 10 对得上）

`governance.test.ts`（describe 起 `:340`）：

1. `:405` WorldState 两路：三条 pending 编组（普通 / 已拆解的父任务 / 被依赖挡住的子任务）+ 待批准任务 + running 任务 ⇒ 顺序 `mission_confirm:<子任务>` → `mission_confirm:<普通>` → `task_approval:<任务>`；被挡的 detail 含「被依赖挡住：前置任务」；待批准的 `blockedKind: 'approval'` / `ageUnknown: true` / `action: task.approve { task_id }` / 标题 `实现需求门（task-approval）`；`counts` 五键；`needs_you` 是 data 最后一个键、紧跟 `requirement_gates`；没接端口的宿主三路 `not_available`；零派发、世界态未动。
2. `:483` 按实例隔离：`project-b` 的 pending 编组与待批准任务都不入列。
3. `:503` 接了需求门与自循环端口：since 500 → 800 → 950 ⇒ 门 → 副驾 → 人工；门的 action `stratix_mission_status { mission_id }`；`needs_driver` 的 `blockedKind: 'decision'`、`stratix_driver_claim { instance_id: 'project-a' }`；`needs_human` 的 `blockedKind: 'question'`、`stratix_copilot_status {}`、detail 含 `humanAction.summary`；别的副本的自循环与 `running` 的不入列；两路 `available`；同一次调用里 `requirement_gates` 段与 needs_you 的门是同一个过滤结果；末尾核对 needs_you 里的 `stratix_*` 都在 `buildToolRegistry(DEFAULT_MCP_TOOLS)` 里。
4. `:610` `evalLoops.list()` 抛错 ⇒ `sources.eval_loops.status === 'unavailable'` 且带 `reason`，工具调用 `ok: true`。
5. `:662` 25 条 pending 编组 ⇒ `items.length === 20`、`counts.mission_confirm === 25`。
6. `:638`（合同清单之外，我加的）老审计没记副本的 `needs_driver` 自循环（默认沙盒口径）⇒ `action` 的 `instance_id` 是请求的副本 id，不是 `loop.instanceId`。
7. `:678`（合同清单之外，我加的）`createCoreMcpHost`：给了 `evalLoops` 才挂这个键，没给不挂 ⇒ needs_you 如实报 not_available。

`requirement-gate-tools.test.ts`（describe 起 `:565`，合同写成一个 describe，我拆成两条 `it`）：

8. `:599` 门登记了别的副本 ⇒ 不列出、`omitted_other_instance: 1`（门记的副本优先于任务的）；反向请求列出另一条；谁都不认的门全计入 `omitted_other_instance`。
9. `:644` 门没记副本（老账本）⇒ 取所属任务的副本；先副本、后终态：别的副本里已收尾的门计入 `omitted_other_instance` 而不是 `omitted_terminal`；不变量 `count + omitted_terminal + omitted_other_instance = listOpen().length`。

`tool-contract.test.ts`：

10. `:91` `stratix_copilot_status` 的描述含 `needs_you`；action 词表的四个名字都在注册表里。

先落断言后写实现：实现前跑三份测试文件的真实结果 `Tests: 5 failed, 29 passed, 34 total` + governance 套件因 `evalLoops` 还不在 `McpHost` 上而 `Test suite failed to run`（`/tmp/ny2_red_1.log`）。

## 4. 变异抽检（写报告之前做；脚本 `/tmp/ny2_mut.mjs`，每轮：改坏 → 确认恰好命中一处 → 跑用例 → 还原 → 与备份逐字节比对）

| 变异 | 预期红 | 实际 | 结论 |
|------|--------|------|------|
| M1 去掉需求门的副本过滤（归属与自身比较） | requirement-gate-tools 新 describe | `exit=1`，`Tests: 2 failed, 24 passed`，红的正是 `:599` 与 `:644` 两条 | 杀死 |
| M2 `needs_driver` 的 since 一律取 `updatedAt` | governance `:503` | `exit=1`，`Tests: 2 failed, 11 passed`，红的是 `:503` 与 `:638` | 杀死 |
| M3 自循环认领目标改成 `loop.instanceId` | governance `:638` | `exit=1`，`Tests: 1 failed, 12 passed`，红的只有 `:638` | 杀死 |
| M4 过滤顺序对调（先终态、后副本） | requirement-gate-tools `:644` | 第一轮 `NOT_APPLIED: 命中 0 处`（脚本匹配串少 4 个空格 —— 不算杀死也不算存活）；修正匹配串后重跑 `exit=1`，`Tests: 1 failed, 25 passed`，红的只有 `:644` | 杀死 |

四处全部杀死，没有存活。每轮之后 `cmp` 源文件与备份一致（`CMP_OK`）。两份测试文件在基线上是全绿，所以上面的红都归因于变异。

## 5. 验收命令（最后一次代码改动之后，按派单顺序各跑一遍）

| # | 命令 | 退出码 | 关键行 |
|---|------|--------|--------|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 三段都过（基线也是 0） |
| 2 | `npx jest …governance / tool-contract / requirement-gate-tools / gap-ledger-wiring / src/architecture --runInBand` | 0 | `Test Suites: 9 passed, 9 total`　`Tests: 88 passed, 88 total`（基线 `Tests: 78 passed, 78 total`，+10 = 新增用例数） |
| 3 | `npx eslint` 四份源码 `--max-warnings 0` | 0 | 输出 0 字节（基线也是 0 问题） |
| 4 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 540 passed, 540 of 541 total`　`Tests: 19 skipped, 8838 passed, 8857 total`　`Time: 64.93 s`（跑前 `nproc` = 20，load 1.84 / 2.28 / 2.07，没和别的重命令并行） |
| 5 | `git diff --check`（提交前、未暂存时跑，不是空跑） | 0 | 无输出 |

提交之后的带范围空白检查 `git diff --check origin/master..HEAD` 在提交链里跑；本报告先于提交落盘，结果以父会话复核为准。

施工中红过的（都已修）：eslint `import/order` 两次（`@stratix-rts/task-engine` 后缺分组空行；`core/mission` 应排在 `core/needs-you` 之前）；我自己夹具的两处错（`gatesOf` 传了数组而不是展开；老账本那条用例多放了一条 pending 编组）。

## 6. 真实输出（governance 第 3 条用例、`instance_id: 'project-a'` 的 `needs_you`）

临时探针打印后即还原测试文件（`cmp` 一致）；`waitingMs` / `generatedAt` 是当时 `Date.now()` 的真值：

```json
{
  "items": [
    {
      "id": "requirement_gate:gated:requirement-clarify",
      "kind": "requirement_gate",
      "blockedKind": "question",
      "title": "挂门的编组",
      "missionId": "gated",
      "since": 500,
      "waitingMs": 1796776639870,
      "ageUnknown": false,
      "action": { "tool": "stratix_mission_status", "args": { "mission_id": "gated" } },
      "detail": "需求澄清门等回答：1 个问题待答：要不要落库？"
    },
    {
      "id": "eval_loop:loop-driver",
      "kind": "eval_loop",
      "blockedKind": "decision",
      "title": "评估-优化自循环（任务 task-driver）",
      "since": 800,
      "waitingMs": 1796776639570,
      "ageUnknown": false,
      "action": { "tool": "stratix_driver_claim", "args": { "instance_id": "project-a" } },
      "detail": "自循环等活跃副驾确认（needs_driver）：等副驾确认合并"
    },
    {
      "id": "eval_loop:loop-human",
      "kind": "eval_loop",
      "blockedKind": "question",
      "title": "评估-优化自循环（任务 task-human）",
      "since": 950,
      "waitingMs": 1796776639420,
      "ageUnknown": false,
      "action": { "tool": "stratix_copilot_status", "args": {} },
      "detail": "自循环等人工处理（needs_human，merge_confirmation）：需要人工确认合并"
    }
  ],
  "counts": { "task_approval": 0, "mission_confirm": 0, "requirement_gate": 1, "eval_loop": 2, "atlas_block": 0 },
  "oldestWaitingMs": 1796776639870,
  "generatedAt": 1796776640370,
  "sources": {
    "world_state": { "status": "available" },
    "requirement_gates": { "status": "available" },
    "eval_loops": { "status": "available" },
    "atlas_segments": {
      "status": "not_available",
      "reason": "Atlas 段没有列出端口（AtlasMcpHost 只有按 requestId 的 dispatchStatus），本路恒为空，不表示没有被挡的段"
    }
  }
}
```

（为了版面，把每个 `action` 对象并成了一行、去掉了几处空行；键、值、次序与探针输出一致，原始全文在 `/tmp/ny2_probe_json.txt`。）

## 7. 偏差与已知限制

**合同点名的两处取舍**

1. Atlas 段不新开列出端口：`AtlasMcpHost` 只有按 requestId 的 `dispatchStatus`，所以 `sources.atlas_segments` 恒 `not_available`、本路恒为空 —— 不表示没有被挡的段。
2. `needs_driver` 的确认在 MCP 面没有工具：`action` 只能指向 `stratix_driver_claim`（先认领），确认本身是 service 的 HTTP 口 `POST /api/tasks/<taskId>/evaluation/confirmation`。

**合同要求写明的**

3. 待批准任务一律 `ageUnknown`：`CharacterTask` 只有 `createdAt` / `startedAt` / `endedAt`，没有「进入 awaiting_approval 的时刻」，所以这一路不传 `since`，不拿 `startedAt` 冒充。

**与派单原文对不上的地方（请父会话裁决）**

4. 派单 §3.2 写「`missionCreateTool` 认 `instance_id`」，与代码不符：它的 inputSchema 没有这个入参，`HudCommand.mission.create` 不带副本，归属取建单时的活跃副本（`src/core/mission/manager.ts:888`）。夹具改成：照旧用 `createMission` 建单，再用 `store.setState` 直接改世界态里的归属（与同文件既有「先人工改相位」同一写法，见 `requirement-gate-tools.test.ts:592` 的 `moveToInstance`）。
5. `now` 的共用范围比合同宽一点：合同写「与既有的超时风险计算共用同一个值」，我把 handler 里的 `Date.now()` 收成一次，超时风险、缺口账本摘要、needs_you 三处共用（原来 gap_ledger 段自己取一次）。输出只有毫秒级差别，没有用例依赖它。
6. 用例数：合同点名 governance 5 条，我另加了 2 条（认领目标、`createCoreMcpHost` 挂键）；「按实例过滤」写成 2 条 `it`。合计新增 10 条。

**没验到的**

7. `blockedBy` 里的 `title ?? id` 没有用例：读源码确认它在实际队列里到不了 null —— `resolveMissionDependencies` 把不在名册的依赖判成 `satisfied: true`，不会进 `blocked[]`，所以这是类型层面的防御。
8. 组合根 `index.ts` 两处接线没有单测，只有 typecheck 与读源码，没在真机上打过 MCP。
9. 全量 jest 的基线没跑（合同只要求至少第 1、2、3 条留基线），所以第 4 条只有改后数字；增量对账用的是带范围 jest。
10. S1 模块原样使用，没发现缺陷，`src/core` 未动。
