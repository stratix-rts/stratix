# 发版验收报告 · 拆解子任务继承父任务 units 并落 pending（master `083683b6`）

- 任务号：`task_1796773985041_1`（编组任务 `mission_1796651361123_12`「收尾：发版验收」）。任务号真源：`stratix_mission_status {mission_id: mission_1796651361123_12}` 的 `tasks` 里列着 `task_1796773985041_1`（running），与 worktree 目录名一致。
- 角色：砌墨 · 模型：`newapi/glm-5.4` · 第 1 轮（返修 0 轮）· 一次通过率：待父会话复核。
- 本单只写这一份报告；源码、测试、文档没动。写类 MCP、world-sync、重启、PR、push 一概没碰。

## 0. 开工现场与总判

开工时在任务 worktree 里执行（同一条 `&&` 链，每条都前置钉住的运行时），各命令输出原样：

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796773985041_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-083683b6-verify-decompose-inherit
$ git rev-parse HEAD
083683b68df5ba742c377bf147f634f76f3a7f09
$ date -u +"%Y-%m-%dT%H:%M:%SZ"
2026-12-08T23:53:11Z
$ node -v
v23.11.1
$ npm -v
10.9.2
```

- 基线漂移：`git rev-parse --short origin/master` = `083683b6`，`git log --oneline 083683b6..origin/master` 为空 → 无漂移。`git worktree list` 的路径与派单一致；开工时 `git status --short` 为空。
- **总判：PASS（严格口径下没有 FAIL）**。第 1、2、3、5 条逐项实读相符；父会话实测 ①④⑤ PASS；②③ 在父会话证据文件里没有对应记录，按「仅凭父会话证据」记「真机未验证」，由本单的只读核对与实跑补证为 PASS —— 依据和来源在第 4 节分两列写，父会话可以改判。第 6 节没有需要判 FAIL 的偏差。

## 1. 服务版本 —— PASS

```
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796774034816,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"083683b68df5ba742c377bf147f634f76f3a7f09","startedAt":1796773887396,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044","distFingerprint":"ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044"}}}
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor 083683b68df5 HEAD && echo contains-fix
contains-fix
```

- `commit` 以 `083683b6` 开头 ✓；`build.taskEngine.fresh` = true ✓；`sourceFingerprint` 以 `ae8a857d` 开头 ✓（dist 指纹与它相同）。
- 运行实例的检出是 `/home/hotjp/Work/stratix-autopilot`（health 的 `packageDir` 在这里），HEAD = `083683b68df5…`（游离 HEAD），`contains-fix` ✓。只读核对：`GIT_OPTIONAL_LOCKS=0 git status --short -uno` 没有已跟踪改动；它的 `packages/task-engine/src` 与本 worktree 逐文件一致（`diff -rq` 无输出）。

## 2. 修复在运行实例的源码里 —— PASS

```
$ grep -n "const inherits" /home/hotjp/Work/stratix-autopilot/src/core/mission/manager.ts
522:        const inherits = spec?.unitIds === undefined;
$ grep -n "confirmableReady" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/tools/governance.ts | head -4
54:function confirmableReady(queue: MissionQueue): readonly MissionView[] {
59:  const items = confirmableReady(queue);
275:        ready: { count: confirmableReady(queue).length, items: confirmableReady(queue).map(missionItem) },
$ grep -n "readonly unitIds?: readonly string\[\]" /home/hotjp/Work/stratix-autopilot/packages/task-engine/src/decomposition.ts
76:  readonly unitIds?: readonly string[];
$ grep -c "没传 units" /home/hotjp/Work/stratix-autopilot/src/stratix-gateway/mcp/tools/mission.ts
4
```

四处都在。本 worktree（基线 `083683b6`）里同样四处行号与计数一致，四个文件 `cmp` 相同。

## 3. 只读接口读数 —— PASS

`stratix-mcp.py` 缺省连 `http://127.0.0.1:7724/mcp`（脚本第 18 行），环境变量 `STRATIX_MCP_URL` 没设置，读的是自动驾驶专用实例。

### 3.1 子任务 A（父会话第一轮探针，留在板上的 done）

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_mission_status '{"mission_id":"mission_1796773905246_4"}'
（节选自 data.mission，行原样）
   "id": "mission_1796773905246_4",
   "title": "验收探针·子任务 A（继承 units）",
   "phase": "done",
   "priority": "P3",
   "unit_count": 1,
   "units": [
     "id": "unit_character_1796484736671_1",
     "name": "观澜"
   "parent_id": "mission_1796773905243_1",
```

`phase` = done ✓；`units` = `unit_character_1796484736671_1` ✓（就是父任务的单位，继承来的）。

### 3.2 就绪队列

```
$ python3 ~/.openclaw/workspace/scripts/stratix-mcp.py stratix_mission_ready '{"wip_limit":10}'
data（除 items 外）= {'instance_id': 'wsp_sandbox', 'in_progress': 2, 'wip_limit': 10, 'capacity_available': 8, 'returned': 71}
items 71 条，id 无重复
标题以「验收探针」起头的条目：0 条；整份返回里「验收探针」子串：0 次
探针 id 在 items 里：mission_1796773905246_4 否 | mission_1796773905243_1 否 | mission_1796773905246_5 否 | mission_1796773920349_14 否
```

`items` 里没有标题以「验收探针」起头的任务 ✓。本单自身（`mission_1796651361123_12`）是 running，不在就绪队列里。

## 4. 父会话实测

原文出自 `/home/hotjp/Work/stratix-autopilot-data/release-verification/decompose-inherit-units-083683b6-evidence.md`（只读 `cat`，59 行 / 5923 字节，sha256 `3bc3da1137189ffbbc1560d0ff55a9777c67b381bcd4527b6d1cd5993df0cc1b`；整段原样，没改数值、没删行）：

````markdown
# 父会话真机取证 · 拆解子任务继承父任务 units（mission_1796651361123_12）· 专用实例 master 083683b6（2026-12-09 07:51 发版）

- 取证人：父会话（寻迹，cron 4dd8cc5b）；时间一律 UTC。取证脚本：`workspace/tmp/m12-live.py`（第一轮：建父任务 → 拆解 → ready → confirm → 清理）与 `workspace/tmp/m12-live-2.out` 里的内联脚本（第二轮：读回执里的 unit_ids 与 ready 队列，wip_limit 放宽到 10 以便队列非空）。
- 发版：`stratix-autopilot-restart.sh 083683b6` 07:51:23 CST 起；发版前备份 `backups/stratix-pre-m12-*.sqlite` 与对应 world-snapshot。本轮改了 `@stratix-rts/task-engine` 的类型，`start:verified` 启动前重建了引擎：health 的 taskEngine fingerprint 从 `96c09f5c…` 变为 `ae8a857d…`、fresh=true。

## ① 服务版本
```
health.commit = 083683b68df5ba742c377bf147f634f76f3a7f09
taskEngine = fresh True | fingerprint ae8a857d2b1ca6fe
083683b6 Merge pull request #182 from stratix-rts/autopilot/mission-decompose-inherit-units-final
contains-merge-083683b6
```

## ② 修复在运行实例的源码里
```
522:        const inherits = spec?.unitIds === undefined;
54:function confirmableReady(queue: MissionQueue): readonly MissionView[] {
76:  readonly unitIds?: readonly string[];
4
```

## ③ 真机（经 MCP，两轮探针；探针编组任务已清理）
```
2026-12-08T23:51:45Z create parent
  parent: mission_1796773905243_1 pending ['unit_character_1796484736671_1'] None
2026-12-08T23:51:45Z decompose (children without units; b depends on a)
  decompose ok: True None
  child: mission_1796773905246_4 phase pending units None depends_on [] dropped_units None
  child: mission_1796773905246_5 phase pending units None depends_on ['mission_1796773905246_4'] dropped_units None
  parent status: pending units ['unit_character_1796484736671_1'] children [('mission_1796773905246_4', 'pending'), ('mission_1796773905246_5', 'pending')]
  ready returned: 0 in_progress: 2 | parent listed: False | A listed: False | B listed: False
2026-12-08T23:51:45Z confirm child A
  confirm A: True running True None
2026-12-08T23:51:45Z cleanup
  complete A: {"mission_id": "mission_1796773905246_4", "title": "验收探针·子任务 A（继承 units）", "previous_phase": "running", "phase": "done", "closed": true, "note": "这条编组任务已关单（runn
  cancel parent: {"ok": true, "data": {"mission_id": "mission_1796773905243_1", "title": "验收探针·拆解继承 units（父）", "previous_phase": "pending", "removed": true, "units_released": 1, "note": "这条编组任务已从战场移除（world_snapshot 里不
  cancel B: {"ok": true, "data": {"mission_id": "mission_1796773905246_5", "title": "验收探针·子任务 B（依赖 A，继承 units）", "previous_phase": "pending", "removed": true, "units_released": 1, "note": "这条编组任务已从战场移除（world_snap
  final parent mission_1796773905243_1 None
  final A mission_1796773905246_4 done
  final B mission_1796773905246_5 None
2026-12-08T23:51:45Z done
--- 第二轮（读回执 unit_ids 与 ready 队列）
2026-12-08T23:52:00Z A(上一轮，已 done) status: {"phase": "done", "units": [{"id": "unit_character_1796484736671_1", "name": "观澜"}], "unitIds": null, "parentId": null}
2026-12-08T23:52:00Z decompose receipt children: [{"key": "a", "mission_id": "mission_1796773920349_14", "title": "验收探针②·子任务 A", "phase": "pending", "depends_on": [], "unit_ids": ["unit_character_1796484736671_1"], "instance_id": "wsp_sandbox"}, {"key": "b", "mission_id": "mission_1796773920349_15", "title": "验收探针②·子任务 B", "phase": "pending", "depends_on": ["mission_1796773920349_14"], "unit_ids": ["unit_character_1796484736671_1"], "instance_id": "wsp_sandbox"}]
2026-12-08T23:52:00Z ready(wip_limit=10): returned 72 in_progress 2 | parent listed: False | A listed: True | B listed: False | first 3: [('mission_1796770596007_7', 'P0'), ('mission_1796617749377_37', 'P1'), ('mission_1796617749404_46', 'P1')]
2026-12-08T23:52:00Z cancel parent: True | cancel A: True | cancel B: True
```

## ④ 读数怎么读
- 第一轮：拆解回执里两个子任务 `phase` 都是 `pending`（改之前是 `draft`）；父任务仍是 `pending`、单位还在父任务上；`stratix_mission_confirm` 对没带依赖的子任务 A 返回 `confirmed=true`、`phase=running`。第一轮的 ready 读数不作数（在制 2 = wip_limit，队列按设计回空）。
- 第二轮：拆解回执里子任务的 `unit_ids` = `["unit_character_1796484736671_1"]`（= 父任务的单位，子任务没传 units）；`stratix_mission_ready {wip_limit:10}`：父任务不在队列里、A 在、依赖 A 的 B 不在。
- 清理：A（running）用 `stratix_mission_complete` 关成 done；两个父任务与 B 用 `stratix_mission_cancel` 移除（`removed:true`、`units_released:1`）。板上留下 1 条 done 的探针子任务（mission_1796773905246_4）。

## ⑤ 父会话复核数字（集成分支 = 任务提交 dee57fad + origin/master cc7e1a44，无冲突；worktree 内建 src/node_modules/@stratix-rts/task-engine 软链，tsc / jest 读本分支的引擎）
- typecheck ×3 = 0；定向 23 套 / 451 条；引擎包自己的用例 `npm --prefix packages/task-engine run test` 7 套 / 89 条；architecture 5 套 / 31 条；全量 jest 539 passed / 1 skipped 套、8768 passed / 19 skipped / 0 failed 条；`git diff --check origin/master HEAD` 干净。

## ⑥ 没做的（如实）
- 「显式 units: [] 仍是 draft」「父任务也没有单位 ⇒ 子任务 draft 并播 info 通知」「父 units 里有已不存在的单位 ⇒ 剔掉并报数」「unit.missionId 仍指向父任务」只有单测，真机没造这些形态。
- 就绪队列只验了「父任务不在、无依赖子任务在、有依赖子任务不在」；副驾摘要 ready 段同口径只有单测。
````

### 逐条判定

「仅凭父会话证据」一列只看上面这份文件；「并入本单复核」一列写明依据的来源。

| 条目 | 仅凭父会话证据 | 并入本单复核 | 依据 |
| --- | --- | --- | --- |
| ① 未传 units 的子任务继承父任务 units 并落 pending | PASS | PASS | 证据 ③：第一轮两个子任务 `phase pending`，父任务仍是 `pending` 且单位还在父任务上；第二轮拆解回执 `unit_ids: ["unit_character_1796484736671_1"]`。本单实读子任务 A：`phase done`、`units` 就是这个单位（第 3.1 节）。单测：`src/core/__tests__/mission.test.ts:968`、`src/stratix-gateway/mcp/__tests__/mission.test.ts:1583`。 |
| ② 文档与实现一致地说明 draft 的用途（或给 draft 指派单位的 MCP 工具） | 真机未验证（文件里没有文档一致的取证） | PASS（依据本单只读核对，不是父会话证据） | `docs/MCP-SPEC.md:1184`、`:1186`、`:1203`、`:1727`（v1.23 变更记录）与工具说明 `src/stratix-gateway/mcp/tools/mission.ts:467` 同口径：不传 = 继承父任务 units 并落 pending，显式 `[]` = 待指派草稿（draft）。实现一侧由单测 `src/core/__tests__/mission.test.ts:995` 钉住。MCP 没有给 draft 指派单位的工具（第 7 节），这一条走的是「文档一致」口径。 |
| ③ 单测覆盖「父任务有单位 + 子任务未传 units」 | 真机未验证（文件只给套数 / 条数，没点名用例） | PASS（依据本单实跑） | `src/core/__tests__/mission.test.ts:968`「父任务带 1 个单位、6 个子任务都没传 units ⇒ 全部 pending，unitIds 等于父任务的」；`src/stratix-gateway/mcp/__tests__/mission.test.ts:1583`「children 不带 units ⇒ 继承父任务 units 并落 pending；载荷里没有 unitIds 键；没带依赖的子任务 confirm 可开工」。两条在本单 verbose 复跑里都是 ✓。 |
| ④ 已被拆解的父任务不出现在就绪队列 | PASS | PASS | 证据 ③ 第二轮：`ready(wip_limit=10)` 父任务 listed: False，无依赖的 A listed: True，依赖 A 的 B listed: False；证据 ④ 写明第一轮的 ready 读数不作数（在制 = wip_limit）。本单实读 ready 里探针 0 条（第 3.2 节）。单测：`src/stratix-gateway/mcp/__tests__/governance.test.ts:285`。 |
| ⑤ 相关 jest、三向 typecheck 通过，父会话全量 jest 0 失败 | PASS | PASS（定向 jest 与引擎包本单复跑一致；其余沿用父会话数字） | 证据 ⑤：typecheck ×3 = 0；全量 jest 539 passed / 1 skipped 套、8768 passed / 19 skipped / 0 failed 条；引擎包 7 套 / 89 条。本单只复跑了派单点名的三份 jest（3 套 / 151 条）与引擎包（7 套 / 89 条，与证据数字相同，见第 5 节）；三向 typecheck 与全量 jest 不在本单复跑范围。 |

## 5. 在本 worktree 复跑（基线 `083683b6`）—— PASS

运行时：每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`（仓库 `.mise.toml` 钉 node 23.11.1；`engines` 要 node >=23.11.0 <24、npm >=10.9.0 <11），开跑前 `node -v` = v23.11.1、`npm -v` = 10.9.2。另用 `NODE_OPTIONS="-r <探针>"` 让每个 node 进程把自报版本追加到文件。

```
$ npx jest src/core/__tests__/mission.test.ts src/stratix-gateway/mcp/__tests__/mission.test.ts src/stratix-gateway/mcp/__tests__/governance.test.ts --runInBand
Test Suites: 3 passed, 3 total
Tests:       151 passed, 151 total
Snapshots:   0 total
Time:        4.945 s
2026-12-08T23:54:34Z → 2026-12-08T23:54:40Z，EXIT=0；node 进程自报 2 个，都是 v23.11.1。

$ npm --prefix packages/task-engine run test
Test Suites: 7 passed, 7 total
Tests:       89 passed, 89 total
Snapshots:   0 total
Time:        1.505 s
2026-12-08T23:54:34Z → 2026-12-08T23:54:36Z，EXIT=0；node 进程自报 40 个，都是 v23.11.1。
```

- 完整输出在 `/tmp/reldi_6.log`、`/tmp/reldi_7.log`。取用例名用的 verbose 复跑在 `/tmp/reldi_8.log`，同样 3 套 / 151 条，✕ 0 个。
- 引擎解析说明：本 worktree 的 `node_modules` 是指向自动驾驶检出 `node_modules` 的软链，根 jest 里 `@stratix-rts/task-engine` 解析到该检出的 `packages/task-engine` dist（本 worktree 没有 dist）。那份 dist 正是 health 报 fresh 的那一份（指纹 `ae8a857d…`），它的源码树与本 worktree 逐文件一致，所以读到的是同一份 `083683b6`。引擎包自己的用例经 `jest.config.cjs` 的 `moduleNameMapper` 直接读本 worktree 的 `packages/task-engine/src/index.ts`。就绪队列里已有同主题待办 `mission_1796773682729_5`（任务 worktree 里 @stratix-rts/task-engine 解析到自动驾驶检出的旧 dist），本单不另立单。

## 6. 偏差

派单点名要判 FAIL 的四类（health.commit 不对、引擎指纹没变、源码里找不到那几处、探针子任务 A 不是 done 或没继承到单位）都没有出现。本单没改任何源码 / 测试 / 文档，没有「本单引入」的项。

如实说明（都不构成 FAIL）：

1. 程序偏差：读技能（`skills_read stratix-worker-dispatch`）和第一条 `pwd` / `git rev-parse` 命令是同一批并行发出的，第一条命令也不是只跑 `worktree list`。那条命令已经先 `cd` 进派单给的路径，输出和随后的 `git worktree list` 相符，没有在错误目录里跑过东西。
2. 派单一边说「不要打开 `/home/hotjp/Work/stratix-autopilot-data/` 下的任何文件」，一边要求读该目录下的证据原文、在其中的 worktree 干活。按「除本 worktree 与证据文件（只读）外不碰」执行；证据文件只做了 `cat` / `wc` / `sha256sum`。
3. 三件只读动作之外，本单多做了一次 `stratix_mission_status`（读编组任务 `mission_1796651361123_12` 自身，用来核对任务号，仍是只读）；另有本 worktree 内的只读 grep 与 verbose jest，以及对自动驾驶检出的一次 `GIT_OPTIONAL_LOCKS=0 git status --short -uno`（不拿锁、不写索引）。
4. 证据 ③ 里的 `units None`、`unitIds: null`、`parentId: null` 应是读口字段名没对上的空读（回执字段是 `unit_ids`，status 字段是 `units` / `parent_id`）。本单实读 status：`units` 有值，`parent_id` = `mission_1796773905243_1`。不影响判定。
5. 就绪队列条数：父会话 23:52:00Z 读到 72，本单读到 71（`in_progress` 2、`wip_limit` 10）。差的那 1 条与父会话第二轮探针 A 对得上（当时 listed: True，随后 cancel）—— 这是推断，没有逐条比对前后两次队列。

## 7. 只到单测层的

下面这些形态，父会话证据 ⑥ 写明「只有单测，真机没造」；本单也没造（不许调写类 MCP）。本单复跑里它们都是 ✓，行号取自 `grep -n`：

| 形态 | 用例（本 worktree） |
| --- | --- |
| 显式 `units: []` 仍是 draft | `src/core/__tests__/mission.test.ts:995` |
| 父任务也没单位 ⇒ 子任务 draft 并播 info 通知 | `src/core/__tests__/mission.test.ts:1010` |
| 父 units 里有已不存在的单位 ⇒ 剔掉并报数 | `src/core/__tests__/mission.test.ts:1044`；`src/stratix-gateway/mcp/__tests__/mission.test.ts:1647` |
| `unit.missionId` 仍指向父任务 | `src/core/__tests__/mission.test.ts:1027` |
| 副驾摘要 ready 段 | `src/stratix-gateway/mcp/__tests__/governance.test.ts:307` |

**MCP 仍然没有给 draft 指派单位的工具。** 依据：非测试源码里的 `stratix_mission_*` 只有 cancel / checkpoint / complete / confirm / create / decompose / ready / status 八个；`stratix_mission_assign` 在非测试源码里零出现，仅有的两处落在 `src/stratix-gateway/mcp/__tests__/gap-ledger-wiring.test.ts:130`，是拿它当「未知工具」的例子（断言记 `unknown_tool`）。`mission.assign` 命令在 core 与 world-sync 协议里都有（`src/core/mission/manager.ts:379`、`src/stratix-gateway/api/websocket/world-sync/protocol.ts:471`），MCP 面只在 `stratix_mission_create` 里对刚建的任务发一次（`src/stratix-gateway/mcp/tools/mission.ts:350`），对等账本也把它记在 `stratix_mission_create` 名下（`src/architecture/command-parity-ledger.ts:30`）。所以显式空 units 的草稿要靠 world-sync 命令面的 `mission.assign` 才能转 pending。

## 8. 提交自检

- `git add` 只加本报告。暂存后 `git diff --cached --check` 退出码 = 0（无输出）。
- `git diff --check origin/master`（工作区对 origin/master，含已暂存的报告）退出码 = 0。
- 派单点名的 `git diff --check origin/master..HEAD` 在提交前是空跑（HEAD 就是 origin/master），退出码 = 0；提交后的同一条命令与 `git status --short` 的结果在交付消息里给出（报告在提交里，写不进提交后的读数）。
- 报告里嵌的证据块已抽回，与原文件比 sha256 一致。
