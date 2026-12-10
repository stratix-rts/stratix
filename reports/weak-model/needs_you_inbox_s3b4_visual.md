# 「需要你」收件箱 S3b-4：看图后的视觉收口 + 小地图让位的 1.4px（验收报告）

- 任务号：`task_1796789930666_13`（真源：Stratix 派单 spec `dispatch-specs/needs-you-inbox-s3b4-assign.json` 的 `task_id`；本单 spec 的 `mission_id` 为 null）
- 编组任务：`mission_1796770596007_7`（派单正文所述）
- 模型标识：`newapi/MiniMax-M3.1-Flash`（运行时上下文 Current model identity）
- 运行时：node `v23.11.1` / npm `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`）

## 0. 开工现场（`pwd` 与 `git rev-parse --abbrev-ref HEAD` 的实际输出）

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796789930666_13/worktree
autopilot/needs-you-inbox-s3b4-visual
```

基线 HEAD `aa9d1968`（S3b-3 几何返修），origin/master `e0dbebdb`。等单期间 master 前进 4 个提交，
但改动只落在 `reports/weak-model/`（两份发版核对报告）：写范围内 4 个文件
`git diff <merge-base>..origin/master --name-only` 为空；`git merge-tree --write-tree origin/master HEAD` 退出码 0、无冲突。
未 rebase、未改基线、未 push / PR / merge。

## 1. 改动表（file:line 取自 `grep -n`）

| # | 位置 | 改了什么 |
|---|---|---|
| A | `src/hud/screens/main-screen-style.ts:472` | `.hud-needs-you-slot` 加 `box-sizing: border-box;`（why 注释 `:457-461`、`:471`） |
| B | `src/hud/panels/needs-you-inbox.ts:113,114,116,117,120` | `.chip` 五条声明照 `strat-button.ts:144-160` 基础规则逐字抄：padding→`xs md`、background→`--srf-panel`、border→`--srf-outer-border-width` 回退 + `--srf-border`、radius→`--srf-radius`、加 `font-weight: --srf-font-weight-semibold` |
| C | `src/hud/panels/needs-you-inbox.ts:227-233` | `.blocked` 加 `border-radius: var(--srf-radius-pill)`；原 `:223` 的「形状编码」注释与 `:224-226` 三条 `[data-blocked=…]` 变体规则删除 |
| D1 | `src/hud/panels/needs-you-inbox.ts:158` | `:host` 加 `container-type: inline-size;`（容器查询的查询对象） |
| D2 | `src/hud/panels/needs-you-inbox.ts:290-313` | 追加 `@container (max-width: 440px)` 窄面板两行排块（grid 骨架 `:293-296`，六个 grid-area `:301-312`） |

`strat-button.ts` 只读参考，未改；`.ny-count` 那几条（S3b-3 改的）未动；元素上的 `data-blocked` 属性照旧输出。

## 2. 新增用例（4 条；只在两个文件末尾各追加一个 describe，既有用例一条未改）

`src/hud/__tests__/needs-you-inbox.test.ts:1037`（describe）：

1. `:1058` 类型标签只有一种形状 —— 样式文本里不再有 `[data-blocked="approval"]/["question"]/["decision"]` 三条变体；`.blocked` 规则体含 `border-radius: var(--srf-radius-pill)`；一条 `decision` 待办的 `data-blocked` 属性照旧在。
2. `:1078` 芯片与 strat-button 同一家 —— `.chip` 规则体含 `background: var(--srf-panel)`、`border: var(--srf-outer-border-width, var(--srf-border-width)) solid var(--srf-border)`、`border-radius: var(--srf-radius)`、`padding: var(--srf-spacing-xs) var(--srf-spacing-md)`、`font-weight: var(--srf-font-weight-semibold)`。
3. `:1090` 窄面板两行排 —— `@container (max-width: 440px)` 块在、块里 `.item-row` 有那三行 `grid-template-areas`；`:host` 有 `container-type: inline-size`；容器查询之外的默认 `.item-row` 仍是 `display: flex` + `flex-wrap: wrap`。

`src/hud/__tests__/needs-you-mount.test.ts:410`（describe）：

4. `:411` 主屏样式里 `.hud-needs-you-slot` 规则体含 `box-sizing: border-box`。

## 3. 变异抽检（写报告前做，两处都杀掉）

| 变异 | 期望 | 实得 |
|---|---|---|
| `@container (max-width: 440px)` → `240px`（`needs-you-inbox.ts`） | 第 3 条红 | `Tests: 1 failed, 51 passed, 52 total` —— 只有「窄面板两行排」红 |
| 删掉 `.hud-needs-you-slot` 的 `box-sizing: border-box;`（`main-screen-style.ts`） | 第 4 条红 | `Tests: 1 failed, 12 passed, 13 total` —— 只有新加的那条红 |

两次都先 `diff -q` 确认真的改上了（并把改动行打出来对眼），恢复后 `cmp` 逐字节还原（两次均 `RESTORE OK`）。

## 4. 验收命令（最后一次改动之后跑的最后一轮）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | — |
| `npm run typecheck:app` | 0 | — |
| `npm run typecheck:tests` | 0 | — |
| `npx jest <inbox> <mount> <main-screen> <architecture> --runInBand` | 0 | 基线 `Tests: 173 passed, 173 total` → 改后 `Tests: 177 passed, 177 total`（+4 = 新增 4 条，差得对上） |
| `npx eslint src/hud/panels/needs-you-inbox.ts src/hud/screens/main-screen-style.ts --max-warnings 0` | 0 | 无输出（基线也是 0 问题） |
| `npx jest --maxWorkers=4`（跑之前 `nproc`=20、`uptime` load 1.65） | 0 | 基线 `Tests: 8980 passed, 8999 total` → 改后 `8984 passed, 9003 total`（+4，套件数不变：545 passed / 1 skipped） |
| `git diff --check` | 0 | 无输出 |

`git diff --check origin/master..HEAD`（提交后跑）：退出码 0、无输出。

## 5. 偏差与已知限制

- **无偏差**：A/B/C/D 四处按派单逐字落地；写范围只碰了派单允许的 4 个文件（+ 本报告），`git status --short` 干净。
- **jsdom 量不了布局、也评不了观感** —— 四处是否真改好，由父会话在真浏览器里复量并请强模型看图判定；本单只钉住样式文本与 DOM 属性。
- **容器查询要真浏览器验**：`:host` 上的 `container-type: inline-size` 是否对自身影子树内的 `@container` 生效，jsdom 不求值容器查询，须在真浏览器里确认窄面板（内宽 ≤ 440px）真的走两行排。
- **`.title` 的 `min-width: min(12ch, 100%)` 保留**（宽面板规则原样保留之列），在窄面板的 grid 列里仍给标题一个 12ch 下限 —— 面板更窄时标题可能被挤出两行的预期，需看图确认。
- **时间**：起 12-09 12:18（Stratix 派单时间戳 / worktree 创建时间）；止以 Stratix 收到本单交付的时间戳为准 —— 本报告不编造结束时刻（写报告时的墙钟为 2026-12-09T04:27:25Z）。
