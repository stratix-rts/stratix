# 派单信封带「任务工作区」段：任务号 + 绝对路径 + 分支名，各通道同一份（worker 执行报告）

## 执行事实

- 任务号：`task_1796751133278_9`（编组任务 `mission_1796739446230_10`，P1；承接角色 砌墨 / openclaw）。
  真源：`/home/hotjp/Work/stratix-autopilot-data/dispatch-specs/mission-openclaw-workspace-envelope-assign.json` 的
  `task_id`，与 worktree 目录名一致。轮数 = 首轮（未收到返修）。**一次通过率：待父会话复核**。
- 自报模型标识：`newapi/glm-5.4`（运行时上下文的 Current model identity）。
- 运行时：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`
  （本机 exec 默认 node 是 `v24.22.1`，没有用它跑任何一条验收）。
- **开工时 `pwd` 的输出：`/home/hotjp/.openclaw/workspace` —— 不是信封里的路径。**
  本单的派单信封里没有【任务工作区】段（这正是本单要补的东西），路径是从
  `git -C /home/hotjp/Work/stratix-autopilot worktree list` 按分支名找到的。这条实测就是本单要修的那个洞。
- 任务工作区（取到路径后每条命令先 `cd` 进去）：
  - `pwd` → `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796751133278_9/worktree`
  - `git rev-parse --abbrev-ref HEAD` → `autopilot/mission-openclaw-workspace-envelope`
- 基线核对：分支 HEAD `1196bb9c` = `origin/master`，`git log HEAD..origin/master` 为空（**无漂移**）；
  开工时 `git status --short` 为空。派单写的行号与源码有 4–8 行出入（`buildTaskPrompt` 调用 `:2622`、
  `prepare` `:2643`、`const cwd` `:2654`、`spawn` `:2673`、`buildResumedTaskPrompt` `:1115`），以源码为准。
- 写范围外改动文件数 = **0**。只动了合同允许的三个文件；未改依赖 / lockfile / `MAX_TASK_PROMPT_LEN` /
  任务状态机 / `src/app/services/cli-transport/` / OpenClaw 网关配置。
- 纪律：未 push、未开 PR、未 merge、未 rebase、未 amend、未写主检出；分支上没有 Stratix 的 WIP 提交
  （收尾时 HEAD 仍是 `1196bb9c`）。
- 报告落笔时间来源：真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` → `2026-12-08T17:43:47Z`。
  **耗时以 Stratix 时间戳为准**（派单记录 `queued_at = 1796751133278`，结束时间见 Stratix 任务记录），本报告不自报起止时间。

## 改动清单（3 个文件）

`src/app/services/task-service.ts`

| 位置 | 改动 |
| --- | --- |
| `:48` | 文件头新增「任务工作区块」一节（为什么写进信封、谁渲染、何时拼） |
| `:964` | `export interface TaskWorkspaceBlockInput { taskId; cwd: string \| null; branch: string \| null }` |
| `:985` | `export function buildTaskWorkspaceBlock(input)`：纯函数、零 IO，两种形态 + 「有路径无分支则省略分支行」 |
| `:1029` | `TaskPromptOptions.workspaceBlock?: string` |
| `:1066` `:1072` `:1084` | `buildTaskPrompt`：`hasWorkspace`；早返回多一项条件；块插在项目契约块之后、引用会话之前 |
| `:1187` `:1193` | `buildResumedTaskPrompt` 增可选第六参 `options?: { readonly workspaceBlock?: string }`，透传给 `buildTaskPrompt` |
| `:2713` → `:2722` `:2730` | `runTaskInner`：`buildTaskPrompt(...)` 整步挪到 `const cwd = workspaceLease?.cwd ?? sourceCwd;` 之后，多传 `workspaceBlock`（路径与分支取自 `workspaceLease`）；两个租约失败分支照旧 `failTask` 后 `return 'settled'`，不拼 prompt |
| `:2893` `:2895` `:2910` | `runContinuationInner`：session 还在仍只发 `TASK_APPROVAL_RESUME_PROMPT`；session 丢失的重讲带 `workspaceBlock`（取自 `lease`，可为 null） |

`src/app/__tests__/task-service.test.ts`：import `:41`；两条既有断言；新增一个 describe（`:2278` 起，16 条）。

`reports/weak-model/mission_openclaw_workspace_envelope.md`：本报告。

## 新增用例（16 条，`task-service.test.ts` 102 → 118）

describe `任务工作区块（task_1796751133278_9）：派单信封带任务号 + 绝对路径 + 分支名`（`:2278`）：

| 行 | 用例 | 对应合同 |
| --- | --- | --- |
| `:2287` | 有工作区 → 标题 + 任务号 + 绝对路径 + 分支 +「先 cd」+ `git rev-parse --abbrev-ref HEAD`（整段逐字 `toBe`） | §3-1 |
| `:2307` | 没有独立工作区（`cwd: null`）→ 写明「无独立工作区」、只要 pwd；不出路径行 / 分支行 / git 指令 | §3-1 |
| `:2326` | `cwd` 非空而 `branch` 为 null → 分支行省略，其余照旧（不抛错） | §3-1 |
| `:2336` | 「非空」才算有：空串 / undefined 的 cwd 按无独立工作区，空串的分支按无分支 | §3-1（补齐真值三形态） |
| `:2358` | 块在【角色设定】之后、【任务指令】之前；具体在项目契约块之后、引用会话之前 | §3-2 |
| `:2373` | plan-first 人设：【工作方式】仍在最后 | §3-2 |
| `:2381` | 不传 `workspaceBlock` → 与既有输出逐字相同（含逐字钉住的改动前首发拼装） | §3-2 |
| `:2396` | 早返回只多一项条件：全空且无标题要求、无工作区块 → 原样返回；只有工作区块 → 保留拼装结构 | §2-B |
| `:2418` | 任务声明了 `workspace` → 首发信封带租约的绝对路径、分支与任务号（= 同一份拼装） | §3-3 |
| `:2446` | 租约给的路径 / 分支与任务单声明的不同 → 信封写租约那份 | §2-C |
| `:2470` | 任务没有 `workspace` → 信封写明「无独立工作区」与任务号 | §3-4 |
| `:2483` | 有项目根但任务没声明 `workspace` → 仍是「无独立工作区」 | §2-C |
| `:2495` | 声明了 `workspace`：战场现状 / 项目契约快照各只取一次 | §2-C |
| `:2519` | 租约准备失败 → 照旧 failTask、不进 transport、不拼信封（快照也不取） | §2-C |
| `:2553` | 无租约的重讲 → 续段信封带【任务工作区】（无独立工作区 + 任务号） | §3-5 |
| `:2573` | 有租约的重讲 → 写的是续段实际要用的那份租约的路径与分支（= 同一份拼装） | §2-D |

## 改了哪两条既有断言（只这两条）

动手前 `git grep -n "\.prompt)\.toBe(" -- src` 核过清单：`task-service.test.ts` 里钉整条首发 / 重讲 prompt 的只有这两条，
其余命中都是 `TASK_APPROVAL_RESUME_PROMPT` 短续段（本单不动）或别的 prompt 构建器（chat / pipeline / mcp，不经 `buildTaskPrompt`）。

1. 原 `:528`（用例「queued → running → completed；spawn 带 persona…」）：`assign` 的返回值接成 `task`（`:525`），
   断言改为 `toBe(buildTaskPrompt(character, '侦察北门', undefined, undefined, { workspaceBlock: buildTaskWorkspaceBlock({ taskId: task.id, cwd: null, branch: null }) }))`（实参在 `:532`）。
2. 原 `:1524`（用例「session 丢失 → 续发退回首发拼装」）：改为 `buildResumedTaskPrompt(planFirstCharacter, stored, '计划A', undefined, undefined, { workspaceBlock: … })`（`:1531` `:1532`）。

跑完没有别的既有断言因本合同变红（全量 jest 0 失败）。

## 验收（最后一次改动之后、按派单顺序的一轮）

全量 jest 之前：`nproc` → `20`；`uptime` → `01:41:01 up 6 days, 3:55, 1 user, load average: 2.52, 3.41, 3.35`；没有和别的重命令并行。

| # | 命令 | 退出码 | 关键行 |
| --- | --- | --- | --- |
| 1 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | **0** | 三段各打印 `[task-engine dist] 清单已写入 …`，无 TS 报错 |
| 2 | `npx jest src/app/__tests__/task-service.test.ts --runInBand` | **0** | `Test Suites: 1 passed, 1 total` / `Tests: 118 passed, 118 total` |
| 3 | `npx jest src/architecture --runInBand` | **0** | `Test Suites: 5 passed, 5 total` / `Tests: 31 passed, 31 total` |
| 4 | `npx jest --maxWorkers=4` | **0** | `Test Suites: 1 skipped, 529 passed, 529 of 530 total` / `Tests: 19 skipped, 8619 passed, 8638 total` / `Snapshots: 0 total` / `Time: 63.284 s` |
| 5 | `git diff --check` | **0** | 无输出 |

基线对照（动手前实跑）：

- 命令 2：`Tests: 102 passed, 102 total` → 交付 `118`，**+16 = 新增条数**。
- 命令 3：`Tests: 31 passed, 31 total` → 不变。
- 命令 4：把两个改动文件按备份还原到基线后实跑 → `Test Suites: 1 skipped, 529 passed, 529 of 530 total` /
  `Tests: 19 skipped, 8603 passed, 8622 total`（`Time: 39.479 s`）→ 交付 `8638`，**+16 = 新增条数**；套件数不变。
  还原与拷回都用 `sha256sum` 比过：改动前后两个文件的合并哈希同为 `aa25a0c2a3cc…710edfc`。

补充：`npx eslint src/app/services/task-service.ts` → 退出码 0（不在验收清单内，顺手跑的）。
施工中没有任何一条验收命令红过。两处操作失误如实记：一次 `edit` 因 oldText 抄错一个字被整批拒绝（未落盘，重发成功）；
一次验收命令少了左括号报 bash 语法错（什么都没跑，修正后重跑）。

## 变异抽检（写报告之前做；每处改坏 → 跑单文件 → 还原）

| 变异 | 结果 |
| --- | --- |
| M1 无工作区判定放宽为只认 null（空串当路径） | 被杀：1 failed / 117 passed |
| M2 工作区块挪到引用会话之后 | 被杀：1 failed / 117 passed |
| M3 首发信封路径写项目根而不是租约 | 被杀：3 failed / 115 passed |
| M4 重讲信封路径写 null（丢了租约） | 被杀：1 failed / 117 passed |
| M5 分支为空也写分支行 | 被杀：2 failed / 116 passed |
| M6 早返回条件去掉 `hasWorkspace` | 被杀：1 failed / 117 passed |
| M7 战场现状快照取两遍 | 被杀：1 failed / 117 passed |
| M8 首发不接工作区块（= 改动前行为） | 被杀：6 failed / 112 passed |
| M9 重讲不接工作区块（= 改动前行为） | 被杀：3 failed / 115 passed |

**9 / 9 全部被杀**，0 存活；跑完源码逐字节还原（`restored_equal = True`）。M8 / M9 是校准项：
把实现退回改动前，新用例必须红 —— 证明新用例咬住的是本单的接线，不是别的。

## 真实输出（夹具：`makeFakeWorkspaceLifecycle` 的租约值 + 本任务号）

取法：临时用例直接调 `buildTaskWorkspaceBlock` / `buildTaskPrompt` 后写文件（跑完即删，`git status` 不留痕）。

有工作区（`cwd: '/tmp/fake-worktree'`, `branch: 'stratix/fake-task'`）：

```
【任务工作区】
任务号：task_1796751133278_9
工作区绝对路径：/tmp/fake-worktree
分支：stratix/fake-task
本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。
报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。
```

没有独立工作区（`cwd: null`, `branch: null`）：

```
【任务工作区】
任务号：task_1796751133278_9
无独立工作区（本次任务不建独立 worktree）。
报告开头贴出你开工时执行 pwd 的输出（实际工作目录）。
```

`cwd` 非空而 `branch` 为 null：

```
【任务工作区】
任务号：task_1796751133278_9
工作区绝对路径：/tmp/fake-worktree
本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。
报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。
```

整条信封（夹具角色「阿尔法」+ 上面第一段，没有项目契约 / 引用 / 战场现状块）：

```
你将扮演「阿尔法」这个角色执行任务，请全程保持角色设定一致。

【角色设定】
冷静的战术分析师。

【任务工作区】
任务号：task_1796751133278_9
工作区绝对路径：/tmp/fake-worktree
分支：stratix/fake-task
本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。
报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。

【任务指令】
侦察北门
```

## 偏差（合同只写了一半的地方，按标题目标补齐，留父会话裁决）

1. **「没有独立工作区」的判定**：合同只写了 `cwd` 为 null。实现按「非空才算有」：`''` / `undefined` 同样出「无独立工作区」，
   分支为 `''` / `undefined` 同样省略分支行，并对 `cwd` / `branch` 做 `trim()`。
   理由：合同对「有工作区」的措辞是「`cwd` 与 `branch` 都**非空**」；写出「工作区绝对路径：」后跟空的残行比不写更误导。用例 `:2336` 钉住。
2. **租约失败分支不再取快照**：合同要求两个失败分支「不拼 prompt」。拼装挪到租约之后，这两个分支现在连
   `resolveStratixContextBlock` / `resolveProjectContextBlock` 也不调（改动前会先取快照再丢弃）。用例 `:2519` 钉住现状。
3. **新增 16 条而不是合同点名的 5 组**：多出来的 11 条分别钉真值三形态、块相对项目契约 / 引用会话的位置、
   「路径取自租约而不是项目根或任务单分支」「快照只取一次」「有租约的重讲」。都是合同条款的直接推论，没有另起行为。
4. **全量 jest 基线**合同没要求，本报告多量了一次（见「验收」）；做法是把两个改动文件按备份还原、跑完拷回并比哈希，worktree 不留痕。

## 已知限制

- **只是信封兜底，没有机器强制。** OpenClaw 通道 worker 的 exec 初始目录仍是 OpenClaw 工作区；本单把路径写进每条派单提示词，
  靠 worker 读了照做。worker 不照做时没有任何一层拦它 —— 本报告自己就是例子（开工 `pwd` 不是任务工作区）。
- **没有真机验证。** 编组任务的验收里有一条「OpenClaw 通道任务的 worker 首条命令 `pwd` 输出 = 任务 worktree（专用实例实派探针任务）」，
  需要本提交合并后重启专用实例才能做；本单不 push、不合并，这一条留给父会话。用例证明的是「信封文本 = 租约事实」与
  「信封路径 = spawn 的 cwd」，不是「worker 真的 cd 过去了」。
- **同 session 的短续段不带这一段**（合同规定不动）：批准后走 `TASK_APPROVAL_RESUME_PROMPT` 的续段靠会话历史里首发那一段。
  会话历史被压缩或截断时 worker 可能看不到路径；这种情况下重讲路径（session 丢失）有兜底，压缩没有。
- **每条派单提示词变长**：有工作区 207 字符、无工作区 91 字符（按夹具路径实测，含块前后各一个换行）。`MAX_TASK_PROMPT_LEN`（20000）守的是派单方原文、
  在信封之前计，所以不受影响；但发给 CLI 的总长度确实增加了。
- **租约给了空路径时信封与事实不一致**：`workspaceLifecycle.prepare` 若返回 `cwd: ''`，信封会写「无独立工作区」，
  而 spawn 的 `cwd` 是空串。这是托管器违约，本单没有在这里拦（不在写范围）。
- **`git rev-parse --abbrev-ref HEAD` 的措辞**按合同原文，没有针对 detached HEAD 或非 git 目录做分支说明。
- **变异抽检只覆盖 9 处**，不是穷举；A/B 界面评审不适用（本单无界面改动）。
