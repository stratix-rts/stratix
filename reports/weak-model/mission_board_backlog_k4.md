# mission_board_backlog_k4 —— K4（返修）执行报告

- 角色：验潮（openclaw）｜worker 模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）
- 任务：`mission_1796649463041_3` K4（返修，本轮是 K4 的第 1 次施工）｜一次通过率：待父会话复核
- 时间（全部是真实命令 `date -u +"%Y-%m-%dT%H:%M:%SZ"` 的输出）：开工 `2026-12-07T21:30:14Z`（定位 worktree 的同一条命令）；最终一轮验收收尾 `2026-12-07T21:36:32Z`（验收脚本末尾）；报告落笔 `2026-12-07T21:37:00Z`（取行号的命令）。提交时间以 git 提交时间戳为准。
- 运行时：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`（仓库钉 23.11.1；每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）
- 现场：worktree `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796679007444_1/worktree`，分支 `autopilot/mission-board-backlog-k4-fold`，HEAD `1226aafc`（message 含 K3，与合同一致）；`git diff autopilot/mission-board-backlog-k3-cap..HEAD --stat` 为空；开工时 `git status --short` 为空。

## 改了什么

### `src/hud/panels/task-board.ts`（8 个 hunk，全落在样式段与模板段；逻辑函数一个字符没动）

- 601–632：`.backlog` 样式段按合同 A 整段替换（原 601–622 的 22 行 → 32 行，第 600 行注释没动）。
  - 601 `.backlog`：强边框 + 左侧 2px 强调条 + 下外边距（与四列分层）。
  - 602–603：`.backlog > summary` 换成 `.backlog-summary`（两行网格：箭头 / 标题 / 说明行同住一块 summary，折叠时也看得见）。
  - 605–608：新增 `.backlog-caret` 三条（含 `[open]` 时的 ▼）与 `.backlog-summary .column-summary`。
  - 611：`.backlog-note` 规则体换成 `grid-area: note; min-width: 0;`。
  - 620–622：被阻断行新增左侧警示条（`box-shadow: inset 2px 0 0 var(--srf-warn)`）与标题警示色两条。
  - 628–630：`.backlog-foot` 自成底栏（四周内边距 + 上边线），不贴被裁的半行。
  - 631–632：新增 `.columns-caption`。
- 641–647：模板 7 行按合同 B 整段替换。641 `<details>` 去掉 `open`；642 `summary` 加类 `backlog-summary`，内含箭头 `backlog-caret`（`aria-hidden="true"`）、原 `column-summary`、挪进来的 `backlog-note`；646 `</details>` 与 `columns` 之间加「角色任务」标题行。
- 四个 `data-role`（`backlog-count` / `backlog-note` / `backlog-rows` / `backlog-foot`）没改名没删；`paintBacklog()`、`renderBacklog()`、`runBacklogAction()`、`renderBacklogRow()`、`backlogStatusText()` 没动。

### `src/hud/__tests__/task-board.test.ts`（6 个 hunk，只动末尾 `describe('待办（编组任务）区（mission_1796649463041_3 K2）')`，652–1202）

- 结构契约用例（775）：改名为「待办区是默认折叠的 details …」；783 的 `open` 断言 true → false；791–801 追加 K4 断言 11 行（summary 的类名、箭头与说明行住在 summary 里、「角色任务」标题存在 / 文字 / 不在 details 里 / 夹在待办区与四列之间）。
- 新增用例（816 起）：`K4 默认折叠：details 不带 open，说明行住在 summary 里并照常更新`。
- 样式约束用例：1134 规则数 19 → 25；1143 `.backlog-foot` 的断言换成新规则体；1144–1151 追加 7 条 K4 断言。
- 其余断言一条没改、没删。

### `reports/weak-model/mission_board_backlog_k4.md`

新建，就是本文件。

## 用例清单

| 用例 | 处理 | 钉住什么 |
| --- | --- | --- |
| 结构契约：待办区是默认折叠的 details、排在四列之前且不在列里，计数等于待办总数 | 改名 + 改 1 条断言 + 追加 11 行 | 默认折叠；summary 类名；箭头、说明行在 summary 内；「角色任务」标题夹在待办区与四列之间 |
| K4 默认折叠：details 不带 open，说明行住在 summary 里并照常更新 | 新增 | 空态与有数据两步都 `open === false`；说明行在 summary 里并照常更新；计数照常 |
| 样式约束：.backlog 相关规则没有裸十六进制颜色与 z-index，用到的 --srf-* 都在默认皮肤里有定义 | 改 2 条断言 + 追加 7 条 | 规则数 25；`.backlog` / `.backlog-summary` / 箭头两种字形 / 被阻断行两条 / foot 底栏 / `.columns-caption` |

`task-board.test.ts` 单文件 41 → 42 条。

## 验收（最后一次代码改动之后、按派单顺序跑的一轮，全绿）

1. `npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/task-board-catalog-backlog.test.ts src/hud/__tests__/mission-confirm.test.ts src/architecture --runInBand` → exit 0
   - `Test Suites: 7 passed, 7 total`；`Tests: 119 passed, 119 total`；`Time: 7.692 s`
   - PASS：task-board、task-board-real-data、task-board-catalog-backlog、mission-confirm、architecture-laws、task-engine-boundary、lint-waivers
   - 改动前的基线同一条命令是 118 passed，多出的 1 条就是新增的 K4 用例
2. `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` → 链 exit 0（三条都跑完，tsc 无报错输出）
3. `npx eslint --max-warnings 0 src/hud/panels/task-board.ts` → exit 0，无输出
4. `git diff --check` → exit 0

- 子进程版本取证：整轮套了一个只把 `process.version` / `process.execPath` 追加到文件的 `NODE_OPTIONS="-r …"` 预载探针（不改行为），29 个 node 进程全部自报 `v23.11.1 /home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node`。
- 施工中没有红过的验收命令。
- `npm run typecheck*` 会先跑 `build:task-engine`，重建的 `packages/task-engine/dist` 被 git 忽略，`git status --short` 里没有它。

## 变异抽检（提交前做：改坏源码 → 只跑 task-board.test.ts → 还原后 `cmp` 与 sha256 一致）

| 变异 | 结果 |
| --- | --- |
| M1 `<details>` 加回 `open`（校准用） | 杀死：结构契约 + K4 默认折叠 2 条红 |
| M2 「角色任务」文字改掉 | 杀死：结构契约红 |
| M3 说明行挪出 summary | 杀死：结构契约 + K4 默认折叠 2 条红 |
| M4 删掉被阻断行的左侧警示条规则 | 杀死：样式约束红 |
| M5 折叠箭头字形 ▶ 改掉 | 杀死：样式约束红 |
| M6 `.backlog-foot` 去掉上边线 | 杀死：样式约束红 |

6 处全杀、0 存活；每次都是 `Tests: N failed`，没有 `Test suite failed to run`（不是编译失败凑的红）。

没有断言兜底、改坏也不会红的地方：箭头的 `aria-hidden="true"`、箭头 span 的 `backlog-caret` 类名（用例只认 `data-role`）、标题行的 `small muted` 类、`.backlog-summary` 网格定义的后半段（用例只钉到 `list-style: none;`）。合同没给这些断言，我没有自加。

## 偏差与自裁

- 合同 A / B / C 逐条照做，无偏差。样式段与模板段做了第二遍录入再 `diff`，与合同文本逐字一致。
- 没有改写范围外的文件；没有 push、开 PR、merge、rebase、amend。
- master 漂移：`origin/master` 在 `c3924126`，比基线多 9 个提交（task_223 / task_224 的画布、顶栏与文档）。`git log 1226aafc..origin/master -- src/hud/panels/task-board.ts src/hud/__tests__/task-board.test.ts` 为空，master 没碰写范围内的源码与测试；它在 `reports/weak-model/` 下改的是别的文件（`2026-12-08.md`、`task_223_*.md`），与本报告文件名不撞。`git merge-tree --write-tree --name-only origin/master HEAD` 在 HEAD 还是基线时跑过，exit 0、无冲突文件。因为 master 没改写范围内的文件，没有另起合并树跑验收。不 rebase、基线不动。
- 验收第 2 条按派单原样的 `&&` 链跑，没拆开。
- 接受命令被通道转后台两次（变异抽检、最终验收），都是 `process poll` 等到 `Process exited` 才继续，没有带着在跑的命令往下走。

## 未验证项（留给父会话）

- 像素效果：折叠态下四列起点是否落在板顶 +150px 以内、被阻断行被折叠线裁掉下半行后是否可辨、「展开全部」底栏观感 —— jsdom 不算布局，量不了。
- jsdom 不实现 `<details>` 的折叠行为，用例只断言 `open` 属性、DOM 结构与 CSS 文本。真浏览器里「折叠时说明行可见、箭头随开合转向」要看真机。
- `summary` 上的 grid 布局（`list-style: none` + 自绘箭头）在目标浏览器下的表现没有实测。
- 没跑全量 Jest（派单写明由父会话负责）。
