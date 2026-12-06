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
