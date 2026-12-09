# 「需要你」收件箱 S3b-5：窗口截断提示上移到列表上方

- 任务号：task_1796792231988_16 ｜ 分支：autopilot/needs-you-inbox-s3b5-window-note
- 模型标识：newapi/MiniMax-M3.1-Flash（`session_status` 读出，非 unknown）｜角色：筑衡（OpenClaw 通道 worker）
- 运行时：`node -v` = v23.11.1 ｜ `npm -v` = 10.9.2（`env PATH="$(mise where node@23.11.1)/bin:$PATH"` 前置）
- 工作区：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796792231988_16/worktree`
- 时间：Stratix 派单 12-09 12:57；本报告写于 13:03（`session_status`）。耗时以 Stratix 时间戳为准。

## 改动表（file:line）

| 文件 | 行 | 改了什么 |
| --- | --- | --- |
| `src/hud/panels/needs-you-inbox.ts` | 560–561 | 脚注 `lines` 去掉 `model.truncatedLine`，只剩 `sourceNotes` + `freshness.label`；加注释说明 |
| `src/hud/panels/needs-you-inbox.ts` | 581–587 | `_bodyHtml` 里新增 `windowNote`：`.kinds` 同款样式的一行 `<div class="kinds" data-role="window-note">`，注释写明为什么（窗口按类别保底后 items 可能远少于 counts 之和；这句话必须在折叠线之上） |
| `src/hud/panels/needs-you-inbox.ts` | 596 | 返回串 `${kinds}${windowNote}<ul …>` —— window-note 排在类别计数行之后、列表之前 |
| `src/hud/__tests__/needs-you-inbox.test.ts` | 14 | 追加 import `buildNeedsYouViewModel`（只读引用视图模型，catalog 本身未改） |
| `src/hud/__tests__/needs-you-inbox.test.ts` | 1117–1207 | 文件末尾追加一个 describe（3 条用例）；既有用例一条未改 |

- 视图模型 `src/hud/panels/needs-you-catalog.ts` **未改**（`truncatedLine` 文案与计算照旧）。
- 未新增 CSS 规则：window-note 沿用 `.kinds`（弱化色 / 小字号）。
- `state !== 'ready'` 分支未动（window-note 只在 ready 路径画；truncatedLine 非空 ⇔ count>0 ⇔ ready）。

## 新增用例（3 条，全部在末尾新 describe 里）

1. 合同第 1 条：`counts` 之和 82 / `items` 3 条 ⇒ `[data-role="window-note"]` 恰 1 个，文本 = 视图模型 `truncatedLine` 原文（`显示 3 / 共 82 项`）；文档顺序断言 `['kinds','window-note','list']`。
2. 合同第 2 条：脚注 `[data-role="notes"]` 里没有任何一行等于 `truncatedLine`；`sourceNotes`（`读不到：地图段（没有列出端口）`）与 `freshness.label` 照旧在脚注里。
3. 合同第 3 条：`counts` 之和 === `items.length` ⇒ 没有 `[data-role="window-note"]`。

**既有用例点名**：grep 过 `needs-you-inbox.test.ts` / `needs-you-mount.test.ts` / `main-screen.test.ts` / `src/architecture` —— **没有任何一条断言「脚注含 truncatedLine」**，所以既有 52 条用例一条未改（无需要改认新位置的用例）。

## 变异抽检（2 处，两处都红）

| 变异 | 结果 |
| --- | --- |
| A：删掉第 1 步那行（去掉 `windowNote` 定义与模板里的 `${windowNote}`） | 第 1 条红：`Expected length: 1 / Received length: 0`（jest 退出码 1） |
| B：把 `truncatedLine` 加回脚注 `lines` | 第 2 条红：`not "显示 3 / 共 82 项"`，收到 `["读不到：地图段（没有列出端口）","显示 3 / 共 82 项","生成于 13:00:57（0 秒前）"]`（jest 退出码 1） |

恢复后 `cmp` 逐字节比对：`RESTORE_A_OK byte-identical` / `RESTORE_B_OK byte-identical`（与变异前的副本完全一致）。

## 验收命令（退出码 + 关键行）

| 命令 | 退出码 | 关键行 |
| --- | --- | --- |
| `npm run typecheck` | 0 | tsc --noEmit 无输出 |
| `npm run typecheck:app` | 0 | tsc -p tsconfig.app.json --noEmit 无输出 |
| `npm run typecheck:tests` | 0 | tsc -p tsconfig.test.json --noEmit 无输出 |
| `npx jest needs-you-inbox / needs-you-mount / main-screen / src/architecture --runInBand` | 0 | `Test Suites: 8 passed, 8 total` ／ `Tests: 180 passed, 180 total`（基线 177 ⇒ **+3**） |
| `npx eslint src/hud/panels/needs-you-inbox.ts --max-warnings 0` | 0 | 无输出 |
| `npx jest --maxWorkers=4`（全量，先 `nproc; uptime` ⇒ 20 核 / load 2.34，未与其它重命令并行） | 0 | `Test Suites: 1 skipped, 545 passed` ／ `Tests: 19 skipped, 8987 passed, 9006 total` |
| `git diff --check` | 0 | 无输出 |
| `git diff --check origin/master..HEAD`（提交之后跑） | 0 | 无输出 |

**基线 vs 改后**：全量 jest 基线 `Tests: 19 skipped, 8984 passed, 9003 total` ⇒ 改后 `8987 passed, 9006 total`，**增量 +3**，与新增用例数 3 对得上；scoped 基线 177 ⇒ 改后 180，同样 +3。

## 交付

- 提交 1：`7705d70d` `fix(hud): 「需要你」收件箱 S3b-5：窗口截断提示上移到列表上方（task_1796792231988_16）`（代码 + 用例）
- 提交 2：本报告（`reports/weak-model/needs_you_inbox_s3b5_window_note.md`）
- 未 push、未开 PR、未 merge、未 rebase、未 amend；未碰运行中的专用实例；写入范围只碰合同允许的 3 个文件。
- 写完本报告后 `git status --short` 为空。
