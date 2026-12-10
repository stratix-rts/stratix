# 交付报告（补交）· task_1796775756423_7 · 「需要你」收件箱 S1：core 纯模块 buildNeedsYouSummary

编组任务 `mission_1796770596007_7`（P0「需要你」统一收件箱）· S1 · 角色：砌墨 · 轮次：第 1 轮（非返修）

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796775756423_7/worktree
autopilot/needs-you-inbox-s1-report
```

（开工时在任务工作区执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的输出：上是实际工作目录，下是分支。）

> **这是补交的报告。** 实现、用例、变异抽检都不是本单做的，它们出自上一轮 `task_1796774501137_4`（角色筑衡；代码在 Stratix 自动提交的 `de5149ac` 里）。本单 `task_1796775756423_7` 只写这份报告，代码一个字没动。
>
> **开工一查，现场和派单信封对不上。先把状态画清楚：**
>
> 1. 派单说报告「没写」。实际上上一轮的会话在被判交付之后没停，08:20:54 把报告提交成了 `0b3cefb0`，提交里只有这一个报告文件（255 行）。
> 2. 本单 worktree 正是从 `0b3cefb0` 拉出来的，所以报告在基线上**已经存在**。派单写的「新建」做不成，本单是**改写**。改写前的原文还在 git 里：`git show 0b3cefb0:reports/weak-model/needs_you_inbox_s1_core.md`。
> 3. `0b3cefb0` 没进 PR #184。PR #184 在本单施工期间已经合进 master（`9980cedb`），所以 master 现在有 S1 的代码、没有 S1 的报告。

## 1. 身份与现场

- `git rev-parse HEAD`（开工时）→ `0b3cefb0537760cd95903b2e0b3124709e92a56d`
- 本单自报模型标识：`newapi/glm-5.4`（取自本会话运行时上下文的 Current model identity，没有从上游响应回读）。
- 上一轮实现者的模型标识：派单信封写「没有记录」。但 `0b3cefb0` 里上一轮自己写的报告自报为 `newapi/glm-5.4`（同样取自它的运行时上下文）。本单照实转述，没法独立核实；没照信封写「未记录」。
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2。钉子三处一致：`.mise.toml` 里 `node = "23.11.1"`、`.nvmrc` 是 23.11.1、`package.json` 的 engines 是 `"node": ">=23.11.0 <24"`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`。
- 基线：`autopilot/needs-you-inbox-s1-core` = `0b3cefb0537760cd95903b2e0b3124709e92a56d` = `de5149ac`（WIP，代码三份文件 1143 行）+ 一个只含报告的提交。
- 任务号：`task_1796775756423_7`（取自派单信封，与 worktree 目录名一致；没从数据目录核实，合同不许开专用实例的数据目录）。
- 时间（只引用 Stratix 与 git 记下的，本单不自填起止耗时）：
  - 上一轮 `task_1796774501137_4`：创建 / 开工 12-09 08:01:41（1796774501137 / 1796774501138），结束 08:15:38（1796775338854），取自派单信封。`de5149ac` 的 committer date 是 `Wed Dec 9 08:15:38 2026 +0800`，本单 `git show` 核对过，对得上。
  - `0b3cefb0`（上一轮补的报告）：committer date `Wed Dec 9 08:20:54 2026 +0800`。
  - 本单：任务号里的时间戳 1796775756423 换算是 12-09 08:22:36（毫秒纪元；换算是本单自己做的，算法与上面两组 Stratix 时间一致）；第一条命令末尾的 `date` 是 `2026-12-09 08:23:15 +0800`；验收那一轮起止 `2026-12-09T00:27:04Z` 到 `00:27:45Z`。结束时间以 Stratix 回执为准。
- master 漂移：开工时 `origin/master` = `67095f5a`，验收跑完再看是 `9980cedb`，`git rev-list --count HEAD..origin/master` = 4。其中 `9980cedb` 是 PR #184 的合并。PR #184 是父会话在 `de5149ac` 上合 master 做的，不含 `0b3cefb0`：`git merge-base --is-ancestor 0b3cefb0 origin/master` 退出码 1，`origin/master` 上也没有这份报告文件。
  - 只读试合并（`git merge-tree --write-tree --name-only origin/master HEAD`，提交前跑的）：退出码 0，无冲突。合并树对 `origin/master` 只多一个文件 `reports/weak-model/needs_you_inbox_s1_core.md`。
  - S1 三份文件在 `HEAD` 与 `origin/master` 上相同（`git diff --stat HEAD origin/master -- <三份文件>` 无输出）。
  - 本单没 rebase、没合 master（合同不许）。验收跑在本分支上。master 没碰报告路径，合同也没要求在合并树上重跑，所以没重跑。
- 写范围：只有 `reports/weak-model/needs_you_inbox_s1_core.md`，越界改动 0。一次通过率：待父会话复核。

## 2. 导出清单

出口只有 `src/core/needs-you/index.ts:14` 的 `export * from './needs-you-summary';`。下面 12 个导出（11 个类型 / 接口 + 1 个函数）全在 `src/core/needs-you/needs-you-summary.ts`，行号取自 `grep -n "^export "`。该文件零 import（`grep -cE "^import |^export .* from '"` 得 0）。

| 导出 | 行 | 一句话 |
|---|---|---|
| `NeedsYouKind` | `:38` | 五类在等人的事项：`task_approval` / `mission_confirm` / `requirement_gate` / `eval_loop` / `atlas_block`。 |
| `NeedsYouBlockedKind` | `:41` | 阻塞只有三种：`approval`（等批准）、`question`（等回答）、`decision`（等裁决）。 |
| `NeedsYouAction` | `:44` | `{ tool, args }`：处理这一条该调哪个工具、带什么参数。只是提示，模块不执行。 |
| `NeedsYouItem` | `:50` | 收件箱的一条：`id`（`<kind>:<实体 id>`）、类别、标题、可选的 `characterId` / `missionId` / `taskId`、`since` / `waitingMs` / `ageUnknown`、`action`、`detail`。可选字段缺省时不出现键。 |
| `NeedsYouSummary` | `:71` | 一份快照：`items`（最多 20 条）、`counts`（按全量算，五个键恒在）、`oldestWaitingMs`（全量最大）、`generatedAt`。 |
| `NeedsYouTaskInput` | `:87` | 任务入参，只取 `status === 'awaiting_approval'` 的。 |
| `NeedsYouMissionInput` | `:98` | 编组入参，只取 `pending` 且没有 `decomposition` 的；`since` 取 `createdAt`；`blockedBy` 非空时照常入列，`detail` 写被谁挡住。 |
| `NeedsYouRequirementGateInput` | `:111` | 需求门入参，只取 `status !== 'passed'` 的；`id` / `title` 可选，缺省分别是 `<missionId>:<kind>` 和「门名（missionId）」。 |
| `NeedsYouEvalLoopInput` | `:128` | 自循环入参，只取 `needs_driver` / `needs_human`；给了 `instanceId` 才带 `instance_id`。 |
| `NeedsYouAtlasSegmentInput` | `:141` | Atlas 段入参。调用方只传被挡住的段，模块自己不判挡没挡。 |
| `NeedsYouInput` | `:151` | `buildNeedsYouSummary` 的入参：五个只读列表加可选时钟 `now`，全部可选。 |
| `buildNeedsYouSummary(input?)` | `:420` | 纯函数。五路合成一份快照：按 `id` 去重（`since` 取更早的）、`waitingMs` 降序、未知排最后、截到 20 条；`counts` 与 `oldestWaitingMs` 按全量算。 |

## 3. 用例清单

`src/core/__tests__/needs-you-summary.test.ts`：13 个 `describe`，跑出来共 **60 条**（本单单跑这个文件：`Tests: 60 passed, 60 total`；下表「条数」是从这一跑的输出按组数出来的，合计 60）。行号取自 `grep -n "describe("`。

| # | `describe` 标题 | 行 | 条数 |
|---|---|---|---|
| 1 | `形状：五类输入各一条` | `:67` | 7 |
| 2 | `排序` | `:181` | 2 |
| 3 | `去重：重复 id 只留一条` | `:220` | 4 |
| 4 | `截断与计数` | `:279` | 3 |
| 5 | `过滤：不在等人的不入列` | `:308` | 2 |
| 6 | `blockedKind 映射表（逐格）` | `:368` | 10 |
| 7 | `空输入 / 全部缺省` | `:411` | 5 |
| 8 | `被依赖挡住的 pending 编组` | `:441` | 2 |
| 9 | `可选键缺省就不出现` | `:473` | 3 |
| 10 | `since 不编造：传不了的时间一律未知` | `:527` | 6 |
| 11 | `没有可用实体 id 的不入列（id = <kind>:<实体 id>，动作参数无从指向），不抛` | `:558` | 10 |
| 12 | `缺省时钟` | `:594` | 1 |
| 13 | `需求门的 detail 写清哪种门、几个问题待答 / 几处差距` | `:611` | 5 |
| | 合计 | | 60 |

先红后绿的两份日志（取自上一轮，本单没重跑红）：

- `/tmp/ny1_red.log`：实现还不存在时套件跑不起来，`TS2307: Cannot find module '../needs-you'`（连带 2 条 `TS7006`），`Test Suites: 1 failed, 1 total`、`Tests: 0 total`。这是**编译红**，不是断言红，没有一条用例真的跑起来；断言层面的咬合靠 §4 的变异抽检。
- `/tmp/ny1_green.log`：`PASS`，`Tests: 60 passed, 60 total`。

## 4. 变异抽检结果

**取自上一轮日志** `/tmp/ny1_mutation.log` 与脚本 `/tmp/ny1_mutate.py`，本单没重跑整套（只单独复核了 M11，见 §7）。做法：备份 → 精确字符串替换改坏一处（原文恰好命中一处才算改上）→ 单跑用例文件 → 还原；脚本合并了 Jest 的 stderr。「预期咬住」是脚本里登记的**用例组号**（对应 §3 的编号），不是单条用例名。「实得红」括号里是变红用例所在的组，读自日志的「变红」行；除 M11 外每处红得都不超过 6 条，日志列全了。

| 编号 | 改了什么 | 预期咬住（组） | 实得红 |
|---|---|---|---|
| M01 | 排序比较器反过来 | 2 | 3（组 1、2、4） |
| M02 | 去重去掉，后来的整条盖掉先来的 | 3 | 2（组 3） |
| M03 | counts / oldest 按截断后的 20 条算 | 4 | 1（组 4） |
| M04 | 截断去掉 | 4 | 1（组 4） |
| M05 | 已拆解父任务的过滤去掉 | 5 | 2（组 5） |
| M06 | 需求门 passed 的过滤去掉 | 5 | 2（组 5） |
| M07 | 任务只认 awaiting_approval 的过滤去掉 | 5 | 2（组 5） |
| M08 | 需求门 rejected 不再算 decision | 6 | 1（组 6） |
| M09 | 未知组排到最前 | 2 | 4（组 2 两条、4、5） |
| M10 | id 字典序反过来 | 2 | 3（组 2、5、13） |
| M11 | ageUnknown 恒为 false | 7 | 10（组 10 六条、2 两条、3、5；组 7 零条，见 §7） |
| M12 | 去重时 since 取晚的 | 3 | 2（组 3） |
| M13 | 去重时未知盖掉已知 | 3 | 1（组 3） |
| M14 | oldestWaitingMs 取了最小 | 4 | 2（组 1、4） |
| M15 | 没有 instance_id 也占键 | 9 | 2（组 6、9） |
| M16 | 任务缺 id 的守卫去掉 | 11 | 4（组 11） |
| M17 | 坏 since 当成有效时间 | 10 | 2（组 10） |
| M18 | 自循环过滤去掉（其它状态也入列） | 5 | 2（组 5） |
| M19 | 自循环 needs_driver 不带 instance_id 键 | 9 | 2（组 1、9） |

日志首行：`备份 sha256=e9e6a75db521cf1a 字节=20797`。日志末行（合计，原文照抄）：`合计：变异 19 处，杀死 19，存活/未杀 0，未改上 0`。

## 5. 验收命令

**本单自己跑的**（派单 §4 的三条；跑在报告改写之前，日志在 `/tmp/ny1r_*.log`）：

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | **0** | 三条分别 0 / 0 / 0；三份日志里 `error TS` 各 0 行 |
| 2 | `npx jest src/core/__tests__/needs-you-summary.test.ts src/architecture --runInBand` | **0** | `Test Suites: 6 passed, 6 total`；`Tests: 91 passed, 91 total`；`Snapshots: 0 total`；`Time: 6.829 s` |
| 3 | `git diff --check` | **0** | 无输出。在报告改完、还没暂存时跑的；暂存后又跑了一遍 `git diff --cached --check`，也是 0。提交链里这两条不是 0 就停在提交之前，所以这里写的两个 0 只在提交成功时成立 |

- 第 1 条的三段本单是分开跑的（为了各留一个退出码），合起来等价于 `&&` 链全过。
- 起止 `2026-12-09T00:27:04Z` 到 `00:27:45Z`，`nproc` = 20，没有和别的重命令并行。
- 报告只是 markdown。上一轮报告核对过 tsconfig 的 include 与 jest 的 roots 都不含 `reports/`，本单没重查。
- 附：提交链里还断言了当前源码与上一轮变异前的备份逐字节一致（`cmp` `src/core/needs-you/needs-you-summary.ts` `/tmp/ny1_needs-you-summary.bak.ts`，sha256 前 16 位 `e9e6a75db521cf1a`），不一致同样停在提交之前。
- 提交之后还有两条按定义发生在报告定稿之后，不预填，结果在最终回复里：带范围的空白检查 `git diff --check autopilot/needs-you-inbox-s1-core..HEAD`、`git status --short`。

另跑了一条不在 §4 清单里的：`npx jest src/core/__tests__/needs-you-summary.test.ts --runInBand`，退出码 0，`Tests: 60 passed, 60 total`，`Time: 2.358 s`（§3 的分组条数就是从这一跑的输出数出来的）。

**上一轮的四条**（本单没重跑；来源分两处，逐行注明）：

| # | 命令 | 退出码 | 关键行 | 来源 |
|---|---|---|---|---|
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | 无 | 退出码取自 Stratix 交付门禁回执（派单信封转述）；`/tmp/ny1_v1a.log`、`ny1_v1b.log`、`ny1_v1c.log` 里 `error TS` 各 0 行，但日志没留退出码行 |
| 2 | 同上第 2 条 | 0 | `Test Suites: 6 passed, 6 total`；`Tests: 91 passed, 91 total` | `/tmp/ny1_v2.log`（第 125、126 行）与门禁回执 |
| 3 | `npx jest --maxWorkers=4`（全量） | 0 | `Test Suites: 1 skipped, 540 passed, 540 of 541 total`；`Tests: 19 skipped, 8828 passed, 8847 total`；`Time: 68.844 s` | `/tmp/ny1_v3.log`（第 95662 到 95665 行，文件末尾 `EXIT_JEST_FULL=0`）与门禁回执 |
| 4 | `git diff --check` | 0 | 无输出 | 只有 Stratix 交付门禁回执，没有对应的日志文件 |

上一轮的基线读数（`/tmp/ny1_base_*.log`，本单读过）：三条 typecheck 退出码 0；定向 jest 是 `Test Suites: 5 passed, 5 total`、`Tests: 31 passed, 31 total`。落盘后的增量是 1 个套件 + 60 条，等于新文件的用例数。

## 6. 一段真实输出

`/tmp/ny1_sample.json` 全文如下。它是用例 1 的那份输入（一条任务待批准、一条编组待确认、一道需求门、一个 `needs_driver` 自循环、一个 Atlas 段；`now = 1700000000000`）喂给真实模块 `buildNeedsYouSummary` 得到的 summary。上一轮用 `npx tsx` 跑出来的；本单在本 worktree 上拿同一份输入重跑了一遍，`cmp` 逐字节一致。

```json
{
  "items": [
    {
      "id": "atlas_block:seg-1",
      "kind": "atlas_block",
      "blockedKind": "decision",
      "title": "Atlas 第一段",
      "since": 1699999700000,
      "waitingMs": 300000,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_copilot_status",
        "args": {}
      },
      "detail": "前段没收尾"
    },
    {
      "id": "eval_loop:loop-1",
      "kind": "eval_loop",
      "blockedKind": "decision",
      "title": "自循环 A",
      "since": 1699999760000,
      "waitingMs": 240000,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_driver_claim",
        "args": {
          "instance_id": "inst_1"
        }
      },
      "detail": "自循环等副驾处理（needs_driver）：走 stratix_driver_claim"
    },
    {
      "id": "requirement_gate:m-3:requirement-clarify",
      "kind": "requirement_gate",
      "blockedKind": "question",
      "title": "需求澄清门（m-3）",
      "missionId": "m-3",
      "since": 1699999820000,
      "waitingMs": 180000,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_mission_status",
        "args": {
          "mission_id": "m-3"
        }
      },
      "detail": "需求澄清门等回答：2 个问题待答：登录用哪种方式？、要不要记住我？"
    },
    {
      "id": "mission_confirm:m-2",
      "kind": "mission_confirm",
      "blockedKind": "decision",
      "title": "侦察北门",
      "missionId": "m-2",
      "since": 1699999880000,
      "waitingMs": 120000,
      "ageUnknown": false,
      "action": {
        "tool": "stratix_mission_confirm",
        "args": {
          "mission_id": "m-2"
        }
      },
      "detail": "待确认开工：确认或拒绝走 stratix_mission_confirm"
    },
    {
      "id": "task_approval:t-1",
      "kind": "task_approval",
      "blockedKind": "approval",
      "title": "写登录页",
      "characterId": "char_a",
      "missionId": "m-9",
      "taskId": "t-1",
      "since": 1699999940000,
      "waitingMs": 60000,
      "ageUnknown": false,
      "action": {
        "tool": "task.approve",
        "args": {
          "task_id": "t-1"
        }
      },
      "detail": "计划待批准：批准走 task.approve，驳回走 task.reject"
    }
  ],
  "counts": {
    "task_approval": 1,
    "mission_confirm": 1,
    "requirement_gate": 1,
    "eval_loop": 1,
    "atlas_block": 1
  },
  "oldestWaitingMs": 300000,
  "generatedAt": 1700000000000
}
```

## 7. 偏差与已知限制

### 本单的偏差（请父会话裁决）

1. **报告是补交的，而且是改写、不是新建。** 根因在上一轮：它两次让出回合去等后台命令，而在这个通道里回合一结束就算交付，第二次让出时被判交付，那时报告还没写。之后它的会话其实没停，08:20:54 把报告提交成了 `0b3cefb0`；但父会话的集成分支是从快照 `de5149ac` 拉的，所以 PR #184 里没有它。本单的提交落在 `autopilot/needs-you-inbox-s1-report` 上，报告要进 master 还得再合一次。`autopilot/needs-you-inbox-s1-core`（`0b3cefb0`）上的旧版报告与本提交是同一个文件的两版，合了一个就不必再合另一个。S2 的 worktree `task_1796775910188_9` 已经从 `9980cedb` 拉出去了（`git worktree list` 看到的）。
2. **派单信封里有三处与现场不符**（不影响交付，列出来免得下一轮照旧信封再踩）：
   - 「唯一缺的交付物是报告」：报告在基线上已存在（见上）。
   - 「上一轮实现者的模型标识没有记录」：`0b3cefb0` 的报告里有自报 `newapi/glm-5.4`，本单照实转述。
   - 「基线 = `autopilot/needs-you-inbox-s1-core`，已有三份文件」：该分支头上是三份代码文件**加一份报告**，提交号 `0b3cefb0`。
3. **派单给的行尾空白检查命令有缺陷。** `l.rstrip('\n') != l.rstrip(' \t')` 的右边没去掉换行，干净的文件也每行都报。本单拿两行探针试过：只有第 2 行带行尾空格，它把 1、2 两行都报了。本单改用 `l.rstrip('\r\n') != l.rstrip(' \t\r\n')`，并以 `git diff --check` 为准。
4. **M11 登记的「预期咬住用例 7」是错的。** 上一轮日志只记每处前 6 条变红用例，M11 有 10 条红，第 7 组在不在里面从日志看不出来。本单在 `/tmp` 的导出树上单独重跑了 M11（`git archive 0b3cefb0` 解到 `/tmp/ny1r_tree`，worktree 没动）：10 条红 = 第 10 组 6 条、第 2 组 2 条、第 3 组 1 条、第 5 组 1 条，**第 7 组零条**。第 7 组断言的是「空输入 ⇒ 空 summary」，本来就跟 `ageUnknown` 无关。「被杀死」的结论不变；其余 18 处本单没重跑。

### S2 接线要面对的：各实体到底有没有可用时间戳

行号是本单在 `0b3cefb0` 上用 `grep -n` / `sed -n` 核对过的。S1 的规矩是 `since` 只能是调用方传进来的、实体上已有的时间戳，传不了就 `ageUnknown = true`；所以 S2 得逐个实体决定传什么。

- **任务待批准（`CharacterTask`）**：没有「开始等批准」的时刻。实体上只有 `createdAt` / `startedAt` / `endedAt`（`packages/task-engine/src/types.ts:86` 到 `:88`）。`requestApproval` 这个动作带 `at`，但状态机转过去时只落 `plan`，不记时间（`packages/task-engine/src/task-machine.ts:108`）。S2 要么不传 `since`、收件箱里显示未知，要么另立任务给实体补字段。
- **编组待确认（`MissionView`）**：只有 `createdAt`（`packages/task-engine/src/types.ts:48`）。拿它当 `since` 的意思是「创建至今」：新建即 pending 时准；先 draft 后 pending 的，等待时长会被算长。
- **需求门（`RequirementGateState`）**：有 `registeredAt`（必有）和 `updatedAt`（裁定过才有值，否则 null），都在 `src/app/services/requirement-gate.ts:110`、`:111`。`open` 取 `registeredAt` 没有歧义；`awaiting_answers` / `rejected` 更接近「开始等」的是 `updatedAt`，可它每裁定一次就刷新一次。取哪个要 S2 定，并写进 tool-contract。账本今天按 `missionId` 一键一门（`src/app/services/requirement-gate.ts:593`）。
- **自循环（`EvalOptimizeLoopState`）**：有 `createdAt` / `updatedAt` / `endedAt`（`src/app/services/eval-optimize-loop.ts:264` 到 `:266`），没有「进入 needs_*」的时刻。`needs_driver` 可以取 `driverAction.requestedAt`（`src/app/services/eval-optimize-loop.ts:192`，发出副驾确认请求的时刻）；`needs_human` 没有对应的字段，`updatedAt` 每次状态变化都会刷新。上一轮报告还提到自循环不在 WorldState 里、S2 得经服务端口读，这一句本单没核实，原话转述。
- **Atlas 段（`AtlasCopilotResultSegment`）**：自身没有时间戳（`src/core/project/atlas-copilot.ts:54`；它继承的 `AtlasCopilotPlannedSegment` 也没有，同文件 `:28`）。审计条目带时间 `at`（`AtlasCopilotAuditEntry` 在 `:122`，`at` 在 `:125`），能不能从审计回找到「被挡住」的时刻，取决于 S2 读不读得到审计。

### 其它已知限制

- **`task.approve` / `task.reject` 在 MCP 侧还没有工具，`action.tool` 里的这两个只是名字。** `grep -rnE "name: 'task\.(approve|reject)'" src/stratix-gateway` 零命中（本单跑过）。现在照着 `action` 去调会调不到。这两个名字只在 world-sync 协议的命令登记表里出现（`src/stratix-gateway/api/websocket/world-sync/protocol.ts:501`、`:502`），那是总线命令类型，不是 MCP 工具。「板上已立的缺口」取自派单信封和源码文件头注释（`src/core/needs-you/needs-you-summary.ts:15`）；本单没查板，合同不许碰专用实例。
- **`malformed` 的需求门也入列。** 它没过、也等人，归 `question`，detail 写「裁定不了：交付里没有可解析的裁定块（malformed），等人工处理」。口径与 `listOpen()` 一致：那里过滤的是 `status !== 'passed'`（`src/app/services/requirement-gate.ts:598`）。如果不该进收件箱，改 `src/core/needs-you/needs-you-summary.ts:315` 一处条件即可，第 6 组用例有一格会提醒。
- **本单（连同上一轮）都没有接线。** `buildNeedsYouSummary` 目前只在它自己和它的测试里出现；`stratix_copilot_status`（`src/stratix-gateway/mcp/tools/governance.ts:233`）里还没有 `needs_you` 段，界面上也没有收件箱。这是 S2 / S3 的事。
- 「已拆解的父任务不入列」的判据是 `decomposition` 为真值，与就绪队列同口径（`src/stratix-gateway/mcp/tools/governance.ts:55`）。
- `needs_driver` 的 `args.instance_id` 取自调用方给的 `instanceId`；S2 不传就没有这个键。
- `MAX_ITEMS = 20`（`src/core/needs-you/needs-you-summary.ts:166`）与 `MAX_DETAIL_EXAMPLES = 3`（`:169`）是模块内常量，不导出；明细内联超过 3 条只写「等 N 条」。
- 上一轮报告里登记的 10 条合同偏差（需求门入参补 `id` / `title`、`malformed` 入列、明细内联上限、缺 id 不入列、坏时间戳按未知处理、入参类型做成可选可空、字典序用码点序、标题兜底、多写 5 组守门用例、分支上是两个提交）留在 `0b3cefb0` 里，本单没有逐条搬过来。

## 8. 父会话复核

数字由父会话（复核人）提供，本单没复跑这一组。父会话在集成分支 `autopilot/needs-you-inbox-s1-core-final`（= `de5149ac` + merge `origin/master` `67095f5a`）上跑的，对应 PR #184：

- typecheck / typecheck:app / typecheck:tests：三条 0 错误
- 定向 jest：6 套 / 91 条全过
- 全量 jest：540 套通过 / 8828 条通过 / 0 失败
- `npx eslint src/core/needs-you --max-warnings 0`：0 问题
- `git diff --check origin/master HEAD`：干净

本单自己在 `0b3cefb0` 上跑的 §5 前两条与这组对得上（typecheck 三条 0；6 套 / 91 条）。eslint 和全量 jest 本单没跑。
