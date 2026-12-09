# task_1796774501137_4 执行报告 ——「需要你」收件箱 S1：core 纯模块出 NeedsYouSummary

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796774501137_4/worktree
autopilot/needs-you-inbox-s1-core
```

（开工时在工作区执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的输出，上：实际工作目录，下：分支。）

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 筑衡（OpenClaw 通道 worker） |
| 模型标识 | `newapi/glm-5.4`（取自本会话运行时上下文的 Current model identity；没有从上游响应体回读模型字段） |
| 运行时 | `node -v` = `v23.11.1`，`npm -v` = `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`） |
| 基线 | merge-base = origin/master = 开工时 HEAD = `083683b6`；`git rev-list --count 083683b6..origin/master` = 0（施工期间 master 没有前进，无漂移） |
| 返修轮数 | 0 |
| 一次通过率 | 待父会话复核 |
| 越界（写范围外）改动 | 0 |
| 时间 | Stratix 派单 2026-12-09 08:01（stratix-context「近期任务」行）；Stratix 落 WIP 提交的时间 `2026-12-09T08:15:38+08:00`（该提交的 committer date）；交付提交的时间以交付提交自己的 committer date 为准。耗时按 Stratix 的派单 / 交付记录算，本报告不自填 |

**提交形态（需要父会话知道）**：分支上是**两个**提交，不是一个。

1. `de5149ac chore(stratix): WIP task_1796774501137_4` —— Stratix 在我让出回合等前台命令时自动提交的（作者 Stratix），装的是本单的代码与用例：3 个文件、1143 行新增。`git show --stat HEAD` 核对过就是这三份文件；按派单规矩原样保留，没有 rebase / amend / reset。
2. 交付提交（本 worker）—— 只含本报告。四条验收命令跑在代码定稿之后（WIP 提交前后工作区内容一致：`git diff --quiet HEAD` 退出码 0）。

`src/architecture` 没有需要登记的地方：架构铁律测试在新增模块后直接全过，没有加豁免、没有改既有文件。

## 二、做了什么

- `src/core/needs-you/needs-you-summary.ts`（462 行）：类型 + 纯函数 `buildNeedsYouSummary`。**零 import**（`grep -cE "^import |^export .* from '"` = 0），所以不可能碰 app / gateway / hud / world / store / 文件系统；唯一的「现在」是入参 `now`（缺省 `Date.now()`）。
- `src/core/needs-you/index.ts`（14 行）：唯一出口，只做 `export * from './needs-you-summary'`（`src/core/needs-you/index.ts:14`）。
- `src/core/__tests__/needs-you-summary.test.ts`（667 行）：13 组 60 条用例，纯函数 + 注入时钟，只经出口 `../needs-you` 取 API；没有顶层导出（不进 LAW-5 的查重面）。

### 导出清单（都从 `src/core/needs-you/index.ts` 出）

| 导出 | 行 | 说明 |
|---|---|---|
| `NeedsYouKind` | `src/core/needs-you/needs-you-summary.ts:38` | 五类 |
| `NeedsYouBlockedKind` | `:41` | approval / question / decision |
| `NeedsYouAction` | `:44` | `{ tool, args }` |
| `NeedsYouItem` | `:50` | 字段名与设计文档逐字一致；可选字段缺省不出现键 |
| `NeedsYouSummary` | `:71` | items / counts / oldestWaitingMs / generatedAt |
| `NeedsYouTaskInput` | `:87` | 入参形状；`CharacterTask` 可原样传 |
| `NeedsYouMissionInput` | `:98` | 入参形状；`MissionView` 可原样传 |
| `NeedsYouRequirementGateInput` | `:111` | 入参形状 |
| `NeedsYouEvalLoopInput` | `:128` | 入参形状 |
| `NeedsYouAtlasSegmentInput` | `:141` | 入参形状 |
| `NeedsYouInput` | `:151` | 五个只读列表 + `now`，全部可选 |
| `buildNeedsYouSummary(input?)` | `:420` | 纯函数 |

模块内常量（`MAX_ITEMS = 20`、`MAX_DETAIL_EXAMPLES = 3` 等）不导出。

### 用例清单（`src/core/__tests__/needs-you-summary.test.ts`，60 条）

| 组 | 行 | 条数 | 钉住什么 |
|---|---|---|---|
| 1. 形状 | `:67` | 7 | 五类各一条，`toStrictEqual` 整条比对 kind / blockedKind / action / since / waitingMs / ageUnknown / detail |
| 2. 排序 | `:181` | 2 | 久、中、短、未知；未知组与等待时长相同的已知组都按 id 字典序 |
| 3. 去重 | `:220` | 4 | 重复 id 只留一条、since 取早的、detail 取先到的；未知 / 已知合并 |
| 4. 截断与计数 | `:279` | 3 | 25 条编组 ⇒ items 20 条、counts 25、oldestWaitingMs 最大；被截掉的未知条目仍计数 |
| 5. 过滤 | `:308` | 2 | running / completed / failed / cancelled / queued、running / done / cancelled / confirmed / draft / 已拆解的 pending、passed、其它自循环状态都不入列 |
| 6. blockedKind 映射表 | `:368` | 10 | 九格逐格 + action 指向 |
| 7. 空输入 / 全部缺省 | `:411` | 5 | 不传入参、undefined、空对象、五个空数组、undefined / null ⇒ 空 summary，不抛 |
| 8. 被依赖挡住的编组 | `:441` | 2 | 入列、detail =「被依赖挡住：架桥、侦察对岸」 |
| 9. 可选键缺省不出现 | `:473` | 3 | `Object.keys` 逐键钉；没有 instanceId 不占 `instance_id` 键；标题兜底 |
| 10. since 不编造 | `:527` | 6 | 缺省 / null / NaN / Infinity / 字符串 ⇒ ageUnknown；编组没有 createdAt 同样未知 |
| 11. 缺实体 id 不入列 | `:558` | 10 | 五路 × 空串 / 缺省 / null，不抛；邻居不受影响 |
| 12. 缺省时钟 | `:594` | 1 | 不传 `now` ⇒ `Date.now()` |
| 13. 需求门的 detail 与 id | `:611` | 5 | 哪种门、几个问题 / 几处差距、明细上限、标题、实体 id |

先落断言再写实现：实现不存在时跑用例，`TS2307: Cannot find module '../needs-you'`，退出码 1。

## 三、变异抽检

做法：备份源码 → 精确字符串替换改坏一处（原文恰好命中一处才算改上，打印改动行）→ 跑用例 → 还原。脚本合并了 Jest 的 stderr，并用 M01 校准过（确实报杀死）。结果：**19 处变异全部被杀死，存活 0，未改上 0**。还原后 `cmp` 一致，sha256 `e9e6a75db521cf1a6eeec8bd5dabf0ba1410081131b75b582e95b218aa645b33`（源码与备份相同）。

| 编号 | 改坏了什么 | 实得 |
|---|---|---|
| M01 | 排序比较器反过来（合同点名） | 3 failed / 57 passed；变红：三条已知 since…、五条都在按等待时长降序、items 截到 20 条… |
| M02 | 去重去掉，后来的整条盖掉先来的（合同点名） | 2 failed / 58 passed；变红：同一 task_approval 出现两次…、先到的 since 反而更晚… |
| M03 | counts / oldest 按截断后的 20 条算 | 1 failed / 59 passed |
| M04 | 截断去掉 | 1 failed / 59 passed |
| M05 | 已拆解父任务的过滤去掉 | 2 failed / 58 passed |
| M06 | 需求门 passed 的过滤去掉 | 2 failed / 58 passed |
| M07 | 任务只认 awaiting_approval 的过滤去掉 | 2 failed / 58 passed |
| M08 | 需求门 rejected 不再算 decision | 1 failed / 59 passed |
| M09 | 未知组排到最前 | 4 failed / 56 passed |
| M10 | id 字典序反过来 | 3 failed / 57 passed |
| M11 | ageUnknown 恒为 false | 10 failed / 50 passed |
| M12 | 去重时 since 取晚的 | 2 failed / 58 passed |
| M13 | 去重时未知盖掉已知 | 1 failed / 59 passed |
| M14 | oldestWaitingMs 取了最小 | 2 failed / 58 passed |
| M15 | 没有 instanceId 也占 instance_id 键 | 2 failed / 58 passed |
| M16 | 任务缺 id 的守卫去掉 | 4 failed / 56 passed |
| M17 | 坏 since 当成有效时间 | 2 failed / 58 passed |
| M18 | 自循环的过滤去掉 | 2 failed / 58 passed |
| M19 | needs_driver 永远不带 instance_id 键 | 2 failed / 58 passed |

## 四、验收（代码定稿后按派单顺序跑的一轮）

| # | 命令 | 退出码 | 关键行 |
|---|---|---|---|
| 1a | `npm run typecheck` | 0 | `error TS` 0 行 |
| 1b | `npm run typecheck:app` | 0 | `error TS` 0 行 |
| 1c | `npm run typecheck:tests` | 0 | `error TS` 0 行 |
| 2 | `npx jest src/core/__tests__/needs-you-summary.test.ts src/architecture --runInBand` | 0 | `Test Suites: 6 passed, 6 total`；`Tests: 91 passed, 91 total` |
| 3 | `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 540 passed, 540 of 541 total`；`Tests: 19 skipped, 8828 passed, 8847 total`；`Time: 68.844 s`；`^FAIL` 0 行 |
| 4 | `git diff --check` | 0 | 空跑（当时工作区干净，改动已在 WIP 提交里） |

- 基线（动手前）：1a / 1b / 1c 退出码 0；验收 2 为 `Test Suites: 5 passed, 5 total`、`Tests: 31 passed, 31 total`。落盘后增量 = 1 个套件 + 60 条，恰好等于新文件的用例数（既有用例没被吃掉）。验收 3 没有跑基线，只跑了落盘后的一轮。
- 验收 3 之前：`nproc` = 20，`uptime` 负载 5.31 / 2.05 / 1.21，单独跑、没有和别的重命令并行。
- 空白检查以范围查为准：`git diff --check 083683b6..HEAD`（代码，报告落盘前）退出码 0。报告是暂存后用 `git diff --cached --check` 查的，结果写在提交说明里——这一步按定义发生在报告定稿之后，报告里放不下它自己的检查结果。提交后的 `git diff --check origin/master..HEAD` 同理，见最终回复。
- 报告是纯 markdown，不在任何验收命令的输入里：tsconfig 的 include 只有 `src/**/*` 等，jest 的 roots 是 `tests/` 与 `src/`。`grep -rnE "reports/weak-model" src tests --include=*.ts` 命中 14 行，全部是 allowedPaths / 占位文案之类的字符串字面量或指向既有报告的注释；再用 `(readdirSync|readdir|glob|readFileSync|readFile|existsSync)` 与 `weak-model` 交叉搜 `src tests scripts`，零命中——没有代码枚举或读取这个目录，多一份报告不影响任何测试。
- 新源码文件单跑 ESLint：`npx eslint --max-warnings 200 src/core/needs-you/index.ts src/core/needs-you/needs-you-summary.ts` 退出码 0、无输出。

**施工中红过的命令**（四条验收命令本身没有红过）：

- 本用例首跑：编译失败 `TS2339`（用例里在闭包内赋值，被 TS 收窄成 `never`）——用例写法问题，改成数组收集。
- 本用例第二跑：1 条失败 —— 用例的辅助函数把需求门 id 写死成 clarify，实现对（id 跟着门的 kind 走），修用例。
- 一条我自己写的等待命令（`pgrep -f ny1_mutate.py` 匹配到了它自己的命令行）死循环，手动 kill；不是验收命令，已确认无残留会话。

## 五、真实输出（用例 1 的同一份输入，`npx tsx` 跑真实模块，`now = 1700000000000`）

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

## 六、偏差（合同只写了一半的路径，按标题目标补齐，请父会话裁决）

| # | 合同原文 | 实际做法 | 理由 |
|---|---|---|---|
| 1 | 需求门入参带 `missionId` / `kind` / `status` / `questions?` / `gaps?` / `since?` | 补了可选 `id?` 与 `title?` | 出参 `id` 必须是 `<kind>:<实体 id>`、`title` 必填，而入参没有这两样的来源。缺省：实体 id = `<missionId>:<kind>`，标题 =「门名（missionId）」。账本今天按 missionId 一键一门（`src/app/services/requirement-gate.ts:593` 的 `states.get(missionId)`），带上 kind 是为了将来同一任务两道门不会撞成一条 |
| 2 | 需求门「只取不是 `passed` 的」；`blockedKind`：`rejected` ⇒ `decision`，其余 ⇒ `question` | 照原文：`malformed` 也入列，归 `question` | 与 `listOpen()` 同口径（`src/app/services/requirement-gate.ts:598` 过滤的是 `state.status !== 'passed'`）。如果 `malformed` 不该进收件箱，改一处条件即可，用例 6 有一格会提醒 |
| 3 | `detail` 写清是哪种门、几个问题待答或被打回的差距 | 条数照实给，原文最多内联 3 条，超出写「等 N 条」 | 单条上限 400 码点、每道门最多 20 条，全内联会让收件箱的输出膨胀到几十 KB |
| 4 | 所有入参缺省 / 空数组都按「没有」处理，不抛 | 另：没有可用实体 id（空串 / 缺省 / null）的条目不入列 | `id` 与 `action` 的参数都无从指向；用例 11 钉住三种形态 |
| 5 | 传不了 `since` 就 `ageUnknown=true` | 另：`since` / `createdAt` / `now` 不是有限数（NaN / Infinity / 字符串）也按「传不了」处理 | 不让 NaN 进排序；用例 10 钉住 |
| 6 | 入参里 `title` / `createdAt` / `characterId` 写作必有 | 类型上做成可选、可空 | 「传不了就未知」对所有 `since` 来源一致，且 `CharacterTask` / `MissionView` 能原样传（用例文件顶部有类型级断言） |
| 7 | 「两组内部都按 id 字典序」 | 字典序 = 码点序（`<` / `>`），不用 `localeCompare` | `localeCompare` 随环境 locale 变，不稳定 |
| 8 | 没给标题时 | 兜底「任务 <id>」「自循环 <id>」「Atlas 段 <id>」 | 出参 `title` 必填，不留空串 |
| 9 | 用例 1–8 | 多写了 5 组守门用例（9–13） | 可选键不出现、since 不编造、缺 id、缺省时钟、需求门 detail / id 都是合同要求的 behavior，没有用例就没人守 |
| 10 | 一条提交 | 分支上是两个提交（见第一节） | 代码那一条是 Stratix 自动落的，不许 rebase / amend |

## 七、已知限制

**S2 要解决：各实体到底有没有可用时间戳**（逐实体一句；行号取自 `grep -n`）：

- **任务待批准（CharacterTask）**：没有「进入 awaiting_approval 的时刻」。实体只有 `createdAt` / `startedAt` / `endedAt`（`packages/task-engine/src/types.ts:86`、`:87`、`:88`）；`requestApproval` 动作带 `at`，但状态机只落 `plan`、不落时间（`packages/task-engine/src/task-machine.ts:108`）。S2 要么不传 `since`（收件箱里显示「未知」），要么另立任务给实体补字段。
- **编组待确认（MissionView）**：只有 `createdAt`（`packages/task-engine/src/types.ts:48`），没有「进入 pending 的时刻」。`since = createdAt` 是「创建以来」的口径：新建即 pending 时准确，先 draft 后 pending 时会高估等待时长。
- **需求门（RequirementGateState）**：有 `registeredAt`（必有，`src/app/services/requirement-gate.ts:110`）与 `updatedAt`（裁定过才有值，否则 null，`:111`）。`open` 取 `registeredAt` 没有歧义；`awaiting_answers` / `rejected` 更接近「开始等」的是 `updatedAt`，但它任何一次裁定都会刷新——取哪个要 S2 定并写进 tool-contract。
- **自循环（EvalOptimizeLoopState）**：有 `createdAt` / `updatedAt` / `endedAt`（`src/app/services/eval-optimize-loop.ts:264`、`:265`、`:266`），没有「进入 needs_* 的时刻」。`needs_driver` 可以取 `driverAction.requestedAt`（发出副驾确认请求的时刻，`:192`）；`needs_human` 没有对应的字段，`updatedAt` 每次状态变化都刷新。另外自循环不在 WorldState，S2 得经服务端口读。
- **Atlas 段（AtlasCopilotResultSegment）**：自身没有时间戳（`src/core/project/atlas-copilot.ts:54`，只有 segmentId / dependsOnTaskId / taskId / characterId / characterName / status / summary）。审计条目带时间（`:122`），能不能从审计回找「被挡住」的时刻要看 S2 读得到读不到。

其它：

- 本单没有接线：`stratix_copilot_status`（`src/stratix-gateway/mcp/tools/governance.ts:233`）里还没有 `needs_you` 段，界面上也没有收件箱——S2 / S3 的事。
- `action.tool` 里的 `task.approve` / `task.reject` 在 MCP 侧还不存在（`grep -rnE "name: 'task\.(approve|reject)'" src/stratix-gateway` 零命中），是已立项的缺口；现在按它调会调不到。
- 「已拆解的父任务不入列」的判据是 `decomposition` 真值，与就绪队列同口径（`src/stratix-gateway/mcp/tools/governance.ts:55`）。
- `needs_driver` 的 `args.instance_id` 取自调用方给的 `instanceId`；S2 不传就没有这个键。
