# mission_board_backlog_k6 —— K6 执行报告

- 角色：砌墨（openclaw）｜worker 模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）
- 任务：`mission_1796649463041_3` K6（小改动；本单是 K6 的第 1 次施工，收的是 K4 / K5 截图评审的两条裁决）｜一次通过率：待父会话复核
- 时间（全部是真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` 的输出）：开工 `2026-12-07T22:12:15Z`；最终一轮验收 `2026-12-07T22:17:37Z` → `2026-12-07T22:18:26Z`；报告落笔前取时 `2026-12-07T22:18:34Z`。提交时间以 git 提交时间戳为准。
- 运行时：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`（仓库钉 23.11.1，`.mise.toml` / `.nvmrc` 一致；最终一轮每条命令逐条前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）
- 现场：worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796681522879_15/worktree`，分支 `autopilot/mission-board-backlog-k6-disabled`，HEAD `dacc6bd8`（message 含 K5，与合同一致）；`git diff dacc6bd8..HEAD --stat` 为空；开工时 `git status --short` 为空。

## 改了什么

### `src/hud/panels/task-board.ts`（合同 A，三处逐字符照抄）

- 189–199（原 189–191 三行换成 11 行，+8）：189–191 是注释三行；192–196 是 `const confirm` 的三层判断 —— 非 pending → 空；pending 且被阻断 → 带 `disabled` 与 `title="前置未满足，确认会被拒绝：<状态>"` 的「确认」；其余 pending → 原样可点。
- 488（原 483）：空态分支 `note.textContent = '没有待办的编组任务';`。在制未满那处（500 行的 `note.textContent = model.atWipLimit ? … : ''`）没动。
- 637（原 631 之后追加一行）：`.action[data-action="backlog-confirm"]:disabled { color: var(--srf-text-disabled); border-color: var(--srf-border); cursor: not-allowed; }`。没有注释、裸颜色值、z-index，没有新造 token（`--srf-border` 在 `src/hud/theme/tokens-default.css:19`，`--srf-text-disabled` 在 `:25`）。

### `src/hud/__tests__/task-board.test.ts`（合同 B，只动末尾的 K2 describe）

- 831：空态用例名改成「…、写「没有待办的编组任务」、说明行写『没有待办的编组任务』、没有行 / 展开按钮」。
- 839：`expect(noteOf(panel)).toBe('没有待办的编组任务');`
- 891：被阻断用例名改成「…，「确认」禁用、「撤掉」照渲染（能不能确认由 core 裁决）」。
- 907：新增 `expect(actionButton(row, 'backlog-confirm')!.disabled).toBe(true);`。
- 914–916：原三行（旧注释 + `click()` + `toEqual([{ … mission.confirm … }])`）换成 K6 三行（`click()` 之后 `expect(harness.commands).toEqual([])`）。
- 963–968：原 962 一行换成六行（注释 + `blockedConfirm` 非空 + `disabled === true` + 注释 + `gate` 行 `disabled === false`）。
- 1140–1141：`toHaveLength(25)` → `26`，后面追加 `toContain('.action[data-action="backlog-confirm"]:disabled { … }')`。
- 其余断言一条没改没删；单文件仍是 43 条（改的都是既有用例内部的断言，没有新增用例）。

### `reports/weak-model/mission_board_backlog_k6.md`

新建，就是本文件。

## 验收（最后一次代码改动之后、按派单顺序跑的最终一轮，全绿）

1. `npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/task-board-catalog-backlog.test.ts src/hud/__tests__/mission-confirm.test.ts src/architecture --runInBand` → exit 0
   - `Test Suites: 7 passed, 7 total`；`Tests: 120 passed, 120 total`；`Time: 7.937 s`
   - PASS：task-board、architecture-laws、task-board-real-data、mission-confirm、task-engine-boundary、task-board-catalog-backlog、lint-waivers
2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` → 三条各自 exit 0，`error TS` 0 条，没有 ELIFECYCLE
3. `npx eslint --max-warnings 0 src/hud/panels/task-board.ts` → exit 0，无输出
4. `git diff --check` → exit 0

- 子进程版本取证：jest 与三条 typecheck 都套了只把 `process.version` / `process.execPath` 追加到文件的 `NODE_OPTIONS="-r …"` 预载探针（不改行为），26 个 node 进程全部自报 `v23.11.1 /home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node`。
- 改前基线（动手前，HEAD 还是 `dacc6bd8`）：同一条 Jest 命令 exit 0，`7 passed` / `120 passed`，`Time: 9.443 s`。本轮仍是 120 条，对得上（没有新增用例）。
- 施工中红过的验收命令：无。验收跑过两轮（22:16–22:17:00Z 一轮用一次 `export PATH`，22:17:37Z 起一轮逐条 `env PATH=` 前置并套探针），两轮都是全绿，报告只抄后一轮。

## 变异抽检（提交前做：改坏源码 → 只跑 task-board.test.ts → 从备份恢复并 `cmp`）

校准：未变异 `Tests: 43 passed, 43 total`；删掉既有的 `.action[data-action="backlog-cancel"]` 规则 → 杀死（样式约束用例红），脚本能读到失败数。

| 变异 | 结果 |
| --- | --- |
| M1 被阻断行的「确认」去掉 `disabled` 属性 | 杀死：2 条红（被阻断用例、草稿用例） |
| M2 空态说明行退回空串 | 杀死：1 条红（空态用例） |
| M3 删掉新增的 `:disabled` 样式规则 | 杀死：1 条红（样式约束用例） |
| M4 没被阻断的 pending 行也禁用（`row.blocked` → `true`） | 杀死：2 条红（草稿用例、命令用例） |
| M5 phase 守卫改坏（draft 行也渲染「确认」） | 杀死：6 条红 |

- 5 处全杀、0 存活；每次都是 Jest 正常报 `Tests: N failed`，没有 `Test suite failed to run`（不是编译失败凑的红）。
- 过程里有两处是抽检脚本自己的问题，如实记下：M2 第一次没生效（我的 perl 替换少写了终止符，脚本打出 `MUTATION_NOT_APPLIED`、43 passed），补上后重跑杀死；M5 第一次写成了等价变异（`row.phase !== 'pending'` → `row.phase === 'draft'`，phase 只有 pending / draft 两种，行为完全等价，43 passed 是应当的），换成真变异后杀死。两条都不是用例没咬住。
- 每次变异后从备份恢复并 `cmp` 一致；抽检结束时源码与抽检前逐字节一致（`task-board.ts` sha256 前缀 `d74d8247f7c43156`）。

## 偏差与自裁

- 合同 A1 / A2 / A3 / B1 / B1b / B2 / B3 / C 逐条照做，无偏差。
- 顺手核过、没有改的点：
  - 禁用靠原生 `disabled`：浏览器与 jsdom 对禁用按钮的 `.click()` 不派发 click 事件，面板 665 行的委托监听收不到，所以不派命令。面板没有加任何本地判断，`runBacklogAction` 一个字符没动。
  - 样式特异性：新规则 `.action[data-action="backlog-confirm"]:disabled` 是 (0,3,0)，压过基础规则 `.action`（0,1,0），且只落在被阻断行的「确认」上；没有 `!important`。
  - 173–174 行 K2 的文档注释「被阻断、在制已满都照渲染「确认」，面板不在本地判」在 K6 之后仍然成立：按钮照渲染，禁不禁用取的是 core 给的 `row.blocked`。合同没要求改，没动。
  - 空态下滚动盒里本来就有一句 `backlog-empty`「没有待办的编组任务」（486 行），但默认折叠时藏在 `<details>` 里看不见，所以说明行写同文不会两处同时可见。
- 没改写范围外的文件；没有 push、开 PR、merge、rebase、amend；没改依赖与 lockfile；没碰 `packages/task-engine/**`、`src/core/**`、`src/world/**`、`src/stratix-gateway/**`、`src/app/**`、`task-board-catalog.ts`。
- master 漂移：`origin/master` 在 `fcc0d4e4`，merge-base 是 `91d6e94d`，之后 10 个提交（task_223 / task_224 的画布、顶栏、文档，mission-command-parity 的 K1）。`git diff --name-only 91d6e94d..origin/master -- <写范围三个路径>` 为空；`git merge-tree --write-tree --name-only origin/master HEAD`（HEAD 还是基线时跑）exit 0、无冲突文件。master 没改写范围内的文件，没有另起合并树跑验收。不 rebase、基线不动。

## 未验证项（留给父会话）

- 像素效果：禁用态（灰字 + 普通边框 + not-allowed 光标）在真实浏览器里的观感，以及悬停提示「前置未满足，确认会被拒绝：…」—— jsdom 不渲染，量不了。强模型复量时请看被阻断行与可开工行的「确认」是否已经拉开。
- 禁用按钮不进 Tab 序、没有 focus 环；`title` 只有鼠标悬停看得到。行级琥珀色与状态行文字还在，信息没有丢，但键盘用户对这一行没有可聚焦的提示点。这是「禁用态」方案自带的取舍，如实记下，不自裁。
- 没跑全量 Jest（派单写明由父会话负责）。
