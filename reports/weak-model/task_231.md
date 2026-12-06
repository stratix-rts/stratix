# task_231 弱模型执行记录（任务看板渐进披露）

## 执行事实

| 项 | 值 |
|---|---|
| 实际模型标识 | `MiniMax-M3.1-Flash`（会话 harness 横幅自报；未做 API 侧反查，故不写 unknown 也不写别的模型名） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796583349056_6/worktree` |
| 分支 | `autopilot/task-231-board-progressive-disclosure`（Stratix 已建好，未执行 `git checkout -b`） |
| 基点 | `19caefab91225d309be649c33ffe2d3a437fedc0` |
| 返修轮数 | **0**（本轮即首轮施工，无返修） |
| 一次通过率 | **待父会话复核后才能定** —— 本报告不预写通过 |
| 越界文件数 | **0**（`git status --porcelain` 只有 4 个写范围内的源码/测试文件 + 本报告） |
| push / PR / merge / rebase / amend | 全部未做 |
| 依赖 / lockfile 改动 | 无 |

## 改动范围

写范围内 5 个文件（`reports/weak-model/task_231.md` 为本文件）：

- `src/hud/panels/task-board-catalog.ts` — 纯投影：`TaskBoardCardModel` 增 `title` / `ownerLabel` / `timeLabel`（`goal` 一字未改，仍是需求全文）；新增导出常量 `TASK_BOARD_TITLE_MAX = 80`、导出纯函数 `taskBoardTitle(goal)`、`taskBoardTimeLabel(epochMs)`；`toCard` 填这三个字段。
- `src/hud/panels/task-board.ts` — 组件：全字段卡片正面改短标题 + 单行省略 + 只显示名；「已完成」列改紧凑行 `card--row`；详情补 `detail-facts` / `detail-identity` / `prompt-full`；`runAction` 增 `copy-id` 分支。
- `src/hud/__tests__/task-board.test.ts` — 纯投影 + 组件断言。
- `src/hud/__tests__/task-board-real-data.test.ts` — 真实数据验收按新口径迁移。
- `reports/weak-model/task_231.md` — 本报告。

未触碰 `.eslintrc.cjs` / `tsconfig.eslint.json` / 服务端 / 信封 / 其它面板 / `src/hud/__tests__/current-task-projection.test.ts`（只读，未改）。

## 口径迁移说明（既有断言没有删掉来换绿）

- 既有断言「已完成卡片正面含承接 ID / 项目 ID / 分支 / commit」按新口径**迁到展开后的详情**：
  - `task-board.test.ts`：正面四事实位断言写在「「已完成」列默认紧凑行」新用例里；`detail-facts` 的改动量与 `branch-link` / `commit-link` 断言写在「展开已完成卡片：详情补齐事实段、标识段与需求全文」新用例里。
  - `task-board-real-data.test.ts`：改动量、`branch-link`、`commit-link`、`site-link` 断言迁到 `[data-role="detail-facts"]` 内；正面改为断言 `status` / `verification` / `time`（`time` 匹配 `/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/`）与「正面只有四个 role」。
- 纯投影既有断言（`goal` 是需求全文、`agentLabel` / `projectLabel` 带 ID、`changesLabel` / `verificationLabel`）全部保留；新增 `ownerLabel`（`Neo · Alpha 工作区`）、`title`、`timeLabel` 断言。

## 验收命令真实输出

| # | 命令 | 真实结果 | 退出码 |
|---|---|---|---|
| 1 | `npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/current-task-projection.test.ts src/hud/__tests__/main-screen.test.ts --runInBand` | `Test Suites: 4 passed, 4 total`；`Tests: 96 passed, 96 total`；`Time: 6.923 s` | 0 |
| 2 | `npm run typecheck` | `tsc --noEmit` 无输出（通过） | 0 |
| 3 | `npm run typecheck:app` | `tsc -p tsconfig.app.json --noEmit` 无输出（通过） | 0 |
| 4 | `npm run typecheck:tests` | `tsc -p tsconfig.test.json --noEmit` 无输出（通过） | 0 |
| 5 | `npx eslint --max-warnings 0 src/hud/panels/task-board.ts src/hud/panels/task-board-catalog.ts src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts` | **退出码 1**：`✖ 2 problems (0 errors, 2 warnings)`，两条 warning 都是 `File ignored because of a matching ignore pattern`（两个 `__tests__` 文件） | **1** |
| 5b | `npx eslint --max-warnings 0 src/hud/panels/task-board.ts src/hud/panels/task-board-catalog.ts`（只 lint 两个源文件） | 无输出 | 0 |
| 6 | `git diff --check` | 无输出 | 0 |

### 第 5 条为什么是红的（如实记录，不掩饰）

不是本次改动引入的。仓内 `.eslintrc.cjs` 的 `ignorePatterns` 明确含 `'**/*.test.ts'` 与 `'**/__tests__/**'`，`tsconfig.eslint.json` 又继承 `tsconfig.json` 的 `exclude`（排除 `*.test.ts`）。所以**任何** `__tests__` 文件进 ESLint 都会被判 ignore warning，而 `--max-warnings 0` 会把 warning 变成退出码 1。

两条佐证（都是真实运行）：

- `npx eslint --max-warnings 0 src/hud/__tests__/current-task-projection.test.ts` → 同一条 `File ignored because of a matching ignore pattern`，退出码 1。该文件本次**未改动**，说明是仓内既有策略。
- `npx eslint --no-ignore --max-warnings 0 src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts` → 两个 `Parsing error: ESLint was configured to run on ... However, none of those TSConfigs include this file`（`tsconfig.eslint.json` / `plugins/dsh-bridge/tsconfig.json` 都不含测试文件）。

修这条需要改 `.eslintrc.cjs` 或 `tsconfig.eslint.json`（放宽 ignore / include），两者都在本单写范围之外，**未越界修改**。请父会话决定：要么把本单验收口径里的 ESLint 命令改成只列两个源文件，要么另开一单调整仓内 lint 策略。

## 实现要点（便于父会话复核）

- `taskBoardTitle(goal)`：取第一条非空行 → 循环剥掉行首记号（`/^(?:#+|>+|-+|\*+|\d+[.、])\s*/`）→ 在第一个句末标号（`。！？!?`）之前截断 → 按码位（`Array.from`）截到 80 字并追加 `…` → 结果为空回退到需求全文前 80 字，需求全文也为空则返回空串。
- `taskBoardTimeLabel(epochMs)`：`null` → `未记录`；否则本地时间 `YYYY-MM-DD HH:mm`（补零）。取 `endedAt ?? startedAt ?? createdAt`，WorldState 里找不到这条任务即 `未记录`。
- `ownerLabel` = `角色显示名 ?? characterId` + ` · ` + `副本标题 ?? instanceId ?? 未归属项目`；既有 `agentLabel` / `projectLabel`（带 ID）原样保留，只在详情里用。
- 组件：全字段卡片正面保留既有六个 `data-role`（`goal` / `owner` / `status` / `changes` / `verification` / `delivery`），`goal` 元素 `textContent` 是短标题、`title` 属性是需求全文，CSS 改 `white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0;`；`owner` 显示 `ownerLabel`。
- 「已完成」列（含 history）走 `card--row` 紧凑行：`<summary class="row" data-role="card-front">` 内只有 `status` / `goal` / `verification` / `time` 四个 role；CSS 用 flex 单行不换行，`goal` 为 `flex: 1 1 0; min-width: 0`，其余三个 `flex: none; white-space: nowrap`；颜色字体间距只用既有 `--srf-*` token，未新增色值、未写死像素字号。
- 详情：`<section data-role="detail-facts">`（承接 / 项目 / 改动 / 验证 / 交付）与全字段卡片正面事实**共用同一个 `renderFacts(card, scope)` 渲染函数**（只换 data-role 命名与承接取值），没有复制第二份；新增 `<section data-role="detail-identity">`（Task ID + `<code data-role="task-id">` + 复制按钮 + `<span data-role="copy-result">`，下两行是角色 ID / 副本 ID，副本为 `null` 写「未记录」）；新增 `<details data-role="prompt-full">` + `<pre data-role="prompt-text">`；WorldState 里没有这条任务的 prompt 时只显示一行「需求原文不在当前快照，未记录」，不拿段摘要冒充需求全文。
- 复制：`runAction` 增 `copy-id` 分支 → `navigator.clipboard?.writeText(taskId)`；成功写「已复制」；`navigator.clipboard` 不存在写「复制失败：当前环境没有剪贴板接口」；Promise reject 写「复制失败：<原因>」。结果写在触发按钮所在那张卡片的 `[data-role="copy-result"]`。
- 既有 `data-role` 只增不删（新增 `detail-facts` / `detail-identity` / `task-id` / `character-id` / `instance-id` / `copy-result` / `prompt-full` / `prompt-text` / `prompt-missing` / `fact-agent` / `fact-project` / `fact-changes` / `fact-verification` / `fact-delivery` / `time`）；列折叠展开、取消 / 重派 / 去审批 / 查看现场、Halt 自循环、刷新、游标翻页、退订行为未改，未新增任何状态副本。

## 未验证项（如实写明）

- **A/B 拼图与视觉评审**：未做，由父会话负责。本单只做了 DOM 断言与 CSS 规则层面的实现，没有截图、没有真机视觉核对。
- **全量 Jest**：按任务要求未跑（父会话负责）。只跑了合同指定的 4 个测试文件。
- **真实浏览器里的剪贴板**：只验了 jsdom 注入的 `navigator.clipboard`（成功 / 缺失 / reject 三条路径）；真实浏览器权限拒绝路径未验。
- **「已完成」列一屏能读几条**：属视觉结论，本单未做像素级核对，只保证正面为单行紧凑行。
- **父会话复核**：一次通过率待父会话复核后由父会话填写，本报告不预写。

## 时间

- 报告生成时间（真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）：`2026-12-06T19:02:33Z`

---

## R2 返修记录（父会话带差异返修，返修轮数 = 1）

> 基线：父会话给的 R1 提交 `725037f5`（**不是**一次通过；R1 经父会话在真实浏览器里复核出三条几何缺陷，本节记录第 1 轮返修）。
> 本轮 worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796584654243_1/worktree`，分支 `autopilot/task-231-board-progressive-disclosure-r2`（Stratix 建好）。
> R1 的实现整体保留，只改本节列出的范围；未重做、未回退 R1。

### 一、父会话量到的三条缺陷与根因

| # | 缺陷（真实浏览器 1440×900，面板宽 320px，内容盒右边界 x=319） | 根因 |
|---|---|---|
| 1 | 「已完成」紧凑行 `summary.row` 实测宽 **983px**：`status` x 39–82、`goal` x 86–729、`verification` x 733–916、`time` x 920–1006 —— 验证与时间整段落在面板之外被 `.column { overflow: hidden }` 裁掉，标题在 x=319 被硬切、无省略号 | `.goal` 改成 `white-space: nowrap` 之后，**收缩链每一层都没开**：`.cards` 这层 grid 轨道是 `auto`（按 max-content 撑开）；`<details class="card">` 作为 grid item 的 `min-width` 缺省 `auto`（不许收缩）；`<summary>` 自己的 grid 轨道也是 `auto`。三层都不许收缩，nowrap 的长标题就把整张卡撑到 983px |
| 2 | 「异常阻断」列的全字段卡片同样溢出：卡片宽 **813px**，列 `scrollWidth` 819 / `clientWidth` 292 | 同一条收缩链：`.card` 与 `.card > summary` 都没有可收缩的轨道与 `min-width: 0`，卡片宽度跟着 nowrap 的 `.goal` 走 |
| 3 | 连带后果：点开这种卡片时详情按 983px 排版后被面板右边界裁掉（交付值、Diff 文件名、测试原始输出、现场目录路径都被切断） | 详情在同一个被撑开的 `<details class="card">` 里，卡片一撑宽，详情里 `pre` / `code` / 链接的排版宽度也跟着变宽，再被面板裁掉 |

另有父会话给出的**设计层根因**：320px 宽的面板里「状态 + 验证 + 时间」三个不可压缩段合计已超过 270px，**单行本来就放不下四件事** —— 所以紧凑行必须改成两行式，而不是继续在一行里挤。

### 二、本轮改法

#### A. 收缩链写死（`src/hud/panels/task-board.ts` 的 `<style>`）

- `.cards`：`grid-template-columns: minmax(0, 1fr);`（轨道不再按 max-content 撑开）
- `.card`：`min-width: 0; max-width: 100%;`（grid item 允许收缩，且不超容器）
- `.card > summary`：`grid-template-columns: minmax(0, 1fr);`（正面自己的 grid 轨道也可收缩）
- `.card-head`：`min-width: 0;`（卡片头作为 grid item 不再顶着 min-content 撑宽）
- 额外一条防溢出：`.card-head .status { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }` —— 卡片盒子不再变宽后，长的状态标签会改成收缩省略，而不是把文字溢出到卡片外。

#### B. 紧凑行改成两行式（一条仍是一个 `<details class="card card--row">`，高度占两行）

正面 `<summary class="row" data-role="card-front">` 结构：

```html
<span class="status" data-column="…" data-role="status" title="<状态全文>"><状态></span>
<span class="goal" data-role="goal" title="<需求全文>"><短标题></span>
<span class="row-meta">
  <span class="verification" data-role="verification" title="<验证全文>"><验证></span>
  <span class="time" data-role="time"><时间></span>
</span>
```

- 第 1 行：状态胶囊（自然宽度，最长 6em，超出省略，`title` 放状态全文）+ 短标题（单行省略，`title` 放需求全文）；
- 第 2 行：验证（可收缩、单行省略，`title` 放验证全文）+ 时间（不换行，靠右）；
- `data-role` 仍只有 `status` / `goal` / `verification` / `time` 四个；`row-meta` 是**不带** `data-role` 的包裹 span。
- R1 里单行 flex 的那几条**已整条删掉**（`.card--row > summary.row { display: flex … flex-wrap: nowrap … }`、`.card--row .goal { flex: 1 1 0; … }`、`.card--row .status, .card--row .verification, .card--row .time { flex: none; … }`），不两套并存 —— 样式合同测试用 `not.toContain('flex-wrap: nowrap')` 钉死这一点。
- 颜色、字体、间距只用既有 `--srf-*` token，未新增色值、未写死像素字号。

#### C. 短标题去掉行首的机器标记（`src/hud/panels/task-board-catalog.ts`）

新增 `TITLE_BRACKET_MARKER = /^\[[A-Z][A-Z0-9_]{1,40}\]\s*/`，与既有 `TITLE_MARKER` **在同一个循环里**反复剥，直到行首不再是记号。

- `[STRATIX_TEAM_PLAN] 目标：在隔离 worktree 只写 reports/weak-model 目录下的报告。其余不动。` → `目标：在隔离 worktree 只写 reports/weak-model 目录下的报告`（句末标号截断照旧生效）。
- 叠在结构记号后面也行：`## [STRATIX_TEAM_PLAN] 目标：…` → `目标：…`。
- 非全大写形态的方括号正文不动（`[note] 目标：…` 原样保留）。

#### D. 测试（改既有两份测试文件，R1 既有断言一条没删）

- `src/hud/__tests__/task-board.test.ts`
  - 新增「紧凑行改成两行式」：正面 `data-role` 恰好四个；`verification` 与 `time` 的父元素是同一个 `.row-meta`；`status` 的 `title` 是状态全文（用 `needs_human` 评估造出长状态标签，验证 title 确实给全文）；`verification` 的 `title` 是验证全文；`goal` 的 `title` 是需求全文。
  - 新增「样式合同」：直接读 `shadowRoot.querySelector('style').textContent`，用**写死字符串**断言四处片段原样存在，并断言不再包含 `flex-wrap: nowrap`。
  - 新增「短标题剥掉行首的方括号全大写机器标记」。
  - R1 既有的紧凑行四事实位断言、详情事实段 / 标识段 / 需求全文断言、复制 Task ID、游标翻页、取消/重派/去审批/查看现场、Halt、自循环等断言**全部保留**。
- `src/hud/__tests__/task-board-real-data.test.ts`：真实数据用例补一条两行式断言（`verification` 与 `time` 同父、该父元素带 `row-meta`），其余 R1 断言保留。

#### E. 合同修正（验收口径纠正，不是放宽门禁）

R1 报告里的 ESLint 验收命令列了两个 `__tests__` 文件，而仓内 `.eslintrc.cjs` 的 `ignorePatterns` 本来就排除 `**/*.test.ts` 与 `**/__tests__/**` —— 任何测试文件进 ESLint 都会产生 `File ignored because of a matching ignore pattern` warning，`--max-warnings 0` 必然退出码 1（R1 已如实证明）。**本轮 ESLint 命令只列两个源文件**；`.eslintrc.cjs` / `tsconfig.eslint.json` **未改**（两者都在写范围之外）。

### 三、验证命令真实输出摘要

| # | 命令 | 真实结果 | 退出码 |
|---|---|---|---|
| 1 | `npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/current-task-projection.test.ts src/hud/__tests__/main-screen.test.ts --runInBand` | `Test Suites: 4 passed, 4 total`；`Tests: 99 passed, 99 total`；`Time: 7.031 s`（R1 同口径是 96 passed，本轮 +3 条新用例） | 0 |
| 2 | `npm run typecheck` | `tsc --noEmit` 无错误输出 | 0 |
| 3 | `npm run typecheck:app` | `tsc -p tsconfig.app.json --noEmit` 无错误输出 | 0 |
| 4 | `npm run typecheck:tests` | `tsc -p tsconfig.test.json --noEmit` 无错误输出 | 0 |
| 5 | `npx eslint --max-warnings 0 src/hud/panels/task-board.ts src/hud/panels/task-board-catalog.ts` | 无输出（按合同 E 修正后的命令，只列两个源文件） | 0 |
| 6 | `git diff --check` | 无输出 | 0 |

R1 的既有断言与本轮新增断言在同一次 jest 运行里**一起绿**，没有为了变绿删断言或放宽选择器。

### 四、未验证项（如实写明）

- **真实浏览器里的几何**：本单**不验**。父会话量到的 983px / 813px 溢出与本轮的 `minmax(0, 1fr)` + `min-width: 0` 收缩链、两行式布局，是否在 1440×900 真实浏览器里彻底收住，由父会话在 A/B 夹具上量。本单只做了 DOM 结构断言与 CSS 规则字符串断言（jsdom 不做布局，量不出像素）。
- **全量 Jest**：按任务要求未跑（父会话负责）。只跑了合同指定的 4 个测试文件。
- **A/B 拼图与视觉评审**：未做，由父会话负责。
- **真实浏览器里的剪贴板**：仍只验了 jsdom 注入的 `navigator.clipboard`（成功 / 缺失 / reject 三条路径），真实浏览器权限拒绝路径未验。
- **长状态标签在 320px 面板里的观感**：本轮给 `.card-head .status` 加了收缩省略兜底，但没有在真实浏览器里核对省略号是否真的出现（jsdom 无布局）。

### 五、越界与纪律

- 写范围内 5 个文件：`src/hud/panels/task-board.ts`、`src/hud/panels/task-board-catalog.ts`、`src/hud/__tests__/task-board.test.ts`、`src/hud/__tests__/task-board-real-data.test.ts`、`reports/weak-model/task_231.md`。**未越界修改任何其它文件**（`git status --porcelain` 只有这 5 个）。
- 未改依赖 / lockfile / `.eslintrc.cjs` / `tsconfig*.json`。
- 未做 push / PR / merge / rebase / amend / cherry-pick；只在 R1 提交之上新增一个 commit（message 含 `task_231` 与 `R2`）。
- 未写主检出，未写 `.long-run-agent`。

### 六、时间

- R2 报告生成时间（真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）：`2026-12-06T19:21:48Z`

---

## R3 返修记录（父会话带差异返修，返修轮数 = 2）

> 基线：父会话给的 R2 提交 `d14d211c`（**不是**一次通过：R1、R2 两轮都经父会话在真实浏览器里复核出缺陷，本节记录第 2 轮返修）。
> 本轮 worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796585350428_4/worktree`，分支 `autopilot/task-231-board-progressive-disclosure-r3`（Stratix 建好）。
> R1 / R2 的实现整体保留，只改本节列出的范围；未重做、未回退、未 cherry-pick。
> 统一语言沿用：任务看板 / 卡片正面 / 卡片详情。

### 一、父会话看图发现的三条缺陷与根因

| # | 缺陷（真实浏览器 A/B，MiniMax-M4 看图） | 根因 |
|---|---|---|
| 1 | 全字段卡片（待完成 / 进行中 / 异常阻断）的标题被状态胶囊挤扁：正面第一行是「标题 + 状态胶囊」并排，320px 面板里胶囊一长（如「已失败 · verification_failed」）标题只剩十来个字（可见「你是 Stratix worker，执行 t…」），一行里两处省略号，反而看不出是哪条任务 | R1/R2 的全字段卡片正面把标题与状态胶囊包在 `<span class="card-head">` 里并排（`.card-head { display:flex; justify-content: space-between }`）。并排的两个子项共享同一条横向空间，长状态胶囊吃掉固定宽度，标题只剩 `flex: 1 1 auto` 剩下的零头，于是两处同时出现省略号 |
| 2 | 紧凑行的状态胶囊上限 6em 太紧：评估状态「副驾已确认合并」被截成「副驾已确…」 | `.card--row .status { max-width: 6em }` 的上限按 6 个字算，「副驾已确认合并」是 7 个字，必然被省略号吃掉尾字 |
| 3 | 卡片详情里 Diff 列表的增删行数（如 `+100 / -0`）被拆成两行（`+100 /` 与 `-0`），各行数字列对不齐 | `.files` 容器带着 `white-space: pre-wrap`（R1 的 `.detail pre, .files { … white-space: pre-wrap; … }`），行数那个 `<span>+100 / -0</span>` 继承了 `pre-wrap`，` / ` 处的空格成了合法换行点；`.files li` 又是 flex，行数随内容宽度被挤到两行 |

### 二、本轮改法

#### A. 全字段卡片：状态胶囊独占一行，标题占满整行（`src/hud/panels/task-board.ts`）

- `renderCard` 的 `<summary data-role="card-front">` 不再输出 `<span class="card-head">` 包裹，直接子元素顺序改为：`status` → `goal` → 既有四个事实位 `owner` / `changes` / `verification` / `delivery`。
- CSS 新增（声明原样出现）：

  ```css
  .card > summary > .status { justify-self: start; max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  ```

  `<summary>` 已经是 `display: grid; grid-template-columns: minmax(0, 1fr)`，所以 `status` / `goal` 自然各占一行；`goal` 仍是单行省略（`white-space: nowrap; text-overflow: ellipsis`），`title` 属性仍是需求全文。长状态（如「已失败 · verification_failed」）在 320px 面板里换行显示，不再吃掉标题的宽度。
- `.card-head` 相关的三条 CSS（`.card-head { … }` / `.card-head .goal { … }` / `.card-head .status { … }`）与共享的 flex 列表里那个 `.card-head` 选择器**一并删掉** —— 全仓 `card-head` 只在 `lobby-panel.ts` / `atlas-screen.ts` 里另有各自自带的 shadow DOM 样式，与任务看板不共用作用域，不受影响。

#### B. 紧凑行状态胶囊上限放宽到 8em

- 声明按合同改成 `max-width: 8em`（原 `6em`），其余声明一字未动：

  ```css
  .card--row .status, .card--row > summary > .status { grid-area: status; justify-self: start; min-width: 0; max-width: 8em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  ```

- **一处需要父会话知情的偏差（不是偷改，是必需的）**：合同 A 的 `.card > summary > .status` 与合同 B 的 `.card--row .status` **都匹配紧凑行的状态胶囊**，而 `.card > summary > .status` 的特异度是 `(0,2,1)`、`.card--row .status` 是 `(0,2,0)` —— 只按合同字面写，A 会把 B 盖掉，紧凑行的 `max-width: 8em` 与 `white-space: nowrap` 直接失效（状态胶囊会按整段文字撑开列宽，紧凑行又被挤回横向溢出，等于把 R2 修好的缺陷请回来）。所以 B 的选择器补了一条更具体的 `.card--row > summary > .status`（`(0,3,0)`），**声明完全按合同原样**，只把选择器加强；`.card--row .status` 一并保留在选择器列表里（等价、无副作用），合同 B 的选择器字面仍在样式里。若父会话不接受这个写法，退一步的替代方案是把 A 改成 `.card:not(.card--row) > summary > .status`，但那样 A 的选择器字面就与合同不一致了 —— 我选了保 B 的行为，因为 B 是本轮要修的缺陷之一。

#### C. Diff 列表的行数不拆行

- 既有 `.files li { display: flex; justify-content: space-between; gap: var(--srf-spacing-xs); }` 之后新增：

  ```css
  .files li > span { flex: none; white-space: nowrap; }
  ```

  行数那个 span 不再继承 `.files` 的 `white-space: pre-wrap`，`+100 / -0` 永远在一行里，`flex: none` 保证它不被挤窄；路径 `code` 仍按既有 `overflow-wrap: anywhere` 换行，不受影响。

#### D. 测试（只改 `src/hud/__tests__/task-board.test.ts`，R1/R2 的既有断言一条没删）

- 「样式合同」用例：`.card--row .status` 的期望片段从 `max-width: 6em; …` 改成 `max-width: 8em; overflow: hidden; text-overflow: ellipsis;`；新增三条期望片段（`.card > summary > .status` 的 `justify-self: start; max-width: 100%; white-space: normal; overflow-wrap: anywhere;`、`.files li > span` 的 `flex: none; white-space: nowrap;`，以及两条带完整选择器的整条规则），并新增 `expect(css).not.toContain('.card-head')` 钉死包裹层删干净。
- 新增结构用例「全字段卡片正面：状态独占第一行、标题独占第二行，不再有 card-head 包裹」：用一张 `failed` 的全字段卡片（状态胶囊最长，最容易被挤扁），断言 `[data-role="card-front"]` 的**直接子元素** `data-role` 顺序是 `status`、`goal`、`owner`、`changes`、`verification`、`delivery`，且 `front.querySelector('.card-head')` 为 `null`。
- 「点卡片补拉单条信封和原始输出」用例补一条：Diff 列表每行只有一个 `<span>`，内容是 `+12 / -3`（渲染层与 CSS 层一起兜住不拆行）。
- R1 / R2 的既有断言（正面四事实位、紧凑行两行式、详情事实段 / 标识段 / 需求全文、复制 Task ID、游标翻页、取消/重派/去审批/查看现场、Halt、自循环等）**全部保留**；没有一条断言依赖 `.card-head`，因此无需改写。

### 三、验证命令真实输出摘要

| # | 命令 | 真实结果 | 退出码 |
|---|---|---|---|
| 1 | `npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/current-task-projection.test.ts src/hud/__tests__/main-screen.test.ts --runInBand` | `Test Suites: 4 passed, 4 total`；`Tests: 100 passed, 100 total`；`Time: 7.099 s`（R2 同口径是 99 passed，本轮 +1 条结构用例；改 CSS 注释后又跑一次，仍是 4 passed / 100 passed） | 0 |
| 2 | `npm run typecheck` | `tsc --noEmit` 无错误输出（仅 task-engine 依赖构建日志） | 0 |
| 3 | `npm run typecheck:app` | `tsc -p tsconfig.app.json --noEmit` 无错误输出 | 0 |
| 4 | `npm run typecheck:tests` | `tsc -p tsconfig.test.json --noEmit` 无错误输出 | 0 |
| 5 | `npx eslint --max-warnings 0 src/hud/panels/task-board.ts src/hud/panels/task-board-catalog.ts` | 无输出（按 R2 合同 E 修正后的口径，只列两个源文件；`__tests__` 在仓内 `ignorePatterns` 里，不列） | 0 |
| 6 | `git diff --check` | 无输出 | 0 |

> 过程中有**一次真实的失败**，如实记录：第一次跑 jest 时 4 个 suite 全部 "failed to run"，报 `TS1005/TS2304` 等 —— 我在 `<style>` 模板字符串里的 CSS 注释写了反引号（``.card--row > summary > .status``），把模板字面量提前闭合了。修法：注释里不用反引号。改正后同一条命令 4 passed / 100 passed。

### 四、未验证项（如实写明）

- **真实浏览器里的几何与看图**：本单**不验**。父会话看图指出的「标题被挤扁」「6em 截断」「Diff 行数拆行」三条，本单只做了 DOM 结构断言与 CSS 规则字符串断言（jsdom 不做布局，量不出像素）；改完之后标题是否真的占满整行、状态胶囊是否真的换行而不是撑宽、Diff 行数是否真的不折行，由父会话在 A/B 夹具上量。
- **紧凑行 8em 的真实截断位置**：`max-width: 8em` 对「副驾已确认合并」（7 字）是否刚好放得下，取决于 `--srf-font-size-xs` 的实际像素值与字体，jsdom 量不出来，由父会话看图。
- **全量 Jest**：按任务要求未跑（父会话负责）。只跑了合同指定的 4 个测试文件。
- **A/B 拼图与视觉评审**：未做，由父会话负责。
- **真实浏览器里的剪贴板**：仍只验了 jsdom 注入的 `navigator.clipboard`（成功 / 缺失 / reject 三条路径），真实浏览器权限拒绝路径未验。

### 五、越界与纪律

- 写范围内 3 个文件：`src/hud/panels/task-board.ts`、`src/hud/__tests__/task-board.test.ts`、`reports/weak-model/task_231.md`（`task-board-catalog.ts` 本轮**未改**，纯投影口径无需动）。**未越界修改任何其它文件**。
- 未改依赖 / lockfile / `.eslintrc.cjs` / `tsconfig*.json`。
- 未做 push / PR / merge / rebase / amend / cherry-pick；只在 R2 提交 `d14d211c` 之上新增一个 commit（message 含 `task_231` 与 `R3`）。
- 未写主检出，未写 `.long-run-agent`。

### 六、时间

- R3 报告生成时间（真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"`）：`2026-12-06T19:32:00Z`

## 父会话复核（寻迹，2026-12-07）

- 结论：**一次通过 = 否**；返修轮数 2（R1 → R2 → R3）；越界 0；人工介入 0（没有替 worker 改过一行实现）。
- 三轮的失败原因如实分开记：
  - **R1 `725037f5`**：实现与 96 条 jsdom 测试全绿，但 G2 `verification_failed` —— **合同写错**（父会话的 eslint 验收命令列了两个 `__tests__` 文件，仓内 `.eslintrc.cjs` 的 ignorePatterns 本来就排除测试文件，`--max-warnings 0` 必然退出码 1；worker 报告如实证明且没有越界去改 lint 配置）。更要紧的是父会话在真实浏览器 A/B 里量出 **R1 判不通过**：320px 宽的看板里紧凑行 `summary.row` 实测 983px、全字段卡片 813px，验证与时间整段被裁到面板外、标题硬切无省略号（根因：nowrap 之后 grid 轨道 `auto` + grid item `min-width: auto`，收缩链没放开）。证据 `reports/ui-ab/2026-12-07/task-231/r1/`。
  - **R2 `d14d211c`**：G2 passed；溢出归零（四列 `scrollWidth == clientWidth`、紧凑行 282×45px）、「已完成」列表胜出；MiniMax-M4 看图又指出全字段卡片标题被状态胶囊挤成十来个字、紧凑行胶囊 6em 太紧、Diff 行数拆成两行（`r2/`）。
  - **R3 `fd63d9c3`**：G2 passed；三处修掉，复核通过（`verdict.md`）。
- 教训（父会话侧，已写进后续 SPEC 纪律）：SPEC 里的 eslint 命令只列源码文件；界面改动必须先在真实浏览器里量几何，jsdom 全绿不代表布局成立；A/B 截图用「槽位在视口内的可见区」裁剪，不做超长元素的整元素截图。
- 逐文件看 diff：R1–R3 共改 `src/hud/panels/task-board.ts`、`src/hud/panels/task-board-catalog.ts`、`src/hud/__tests__/task-board.test.ts`、`src/hud/__tests__/task-board-real-data.test.ts` 与本报告，全部在授权写范围内；`current-task-projection.test.ts` 未改（它断言 `card.goal` 是需求全文，仍绿）。
- 父会话实跑（集成分支 `autopilot/task-231-board-progressive-disclosure-final` = `origin/master 34b371fb` + R1 / R2 / R3 三个提交 cherry-pick，无冲突，干净检出）：
  - 合同 4 个测试文件 `--runInBand`：**4 suites / 100 tests passed**；
  - `npm run typecheck && npm run typecheck:app && npm run typecheck:tests`：三条 rc=0；eslint（两个源文件）rc=0；`git diff --check` rc=0；
  - 全量 Jest（并行）：**484 suites passed / 1 skipped（485），7497 tests passed / 19 skipped / 0 failed**。
- A/B：同数据（222 条任务，SQLite 只读导出）五镜头几何断言两侧均无横向溢出；同一份数据下看板「已完成」展开的内容总高度 A 59685px / B 1352px，「异常阻断」展开 A 261423px / B 12356px；M4 两轮看图 B 胜出，裁决与 25 条镜头见 `reports/ui-ab/2026-12-07/task-231/verdict.md`。
- 同族缺口（不在本单范围）：派单带目标标题、结果信封回带 goalTitle 与起止时间（service 重启后 WorldState 不再带历史任务的 prompt / 时间，看板标题与时间会退化；首句套话导致标题同质）—— 已记 task_266。
