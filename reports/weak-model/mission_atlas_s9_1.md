# mission_atlas_s9_1 · Atlas 下线 S9-1：Esc 在抽屉外也能关 + 打开即聚焦 + 焦点还给按钮内层

- 任务：`mission_1796687228840_16` / S9-1（键盘与焦点）· worker 砌墨（openclaw）
- 模型标识：newapi/glm-5.4（取自运行时上下文 Current model identity）
- 报告时间：2026-12-08T00:51:34Z（`date -u +"%Y-%m-%dT%H:%M:%SZ"`）
- worktree：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796690723018_16/worktree`，分支 `autopilot/mission-atlas-s9-1-keyboard`
- 轮数：第 1 轮，返修 0 轮；一次通过率：待父会话复核

## 1. 开工检查

| 项 | 实得 |
| --- | --- |
| `git log --oneline -8` | HEAD = `d6c3ef4d`（message 含 `S7`）= 基线 `autopilot/mission-atlas-s6-final`（`git diff 基线..HEAD --stat` 为空） |
| `src/hud/screens/atlas-screen.ts` | 不存在（`ls` 报「没有那个文件或目录」） |
| `git status --short`（开工时） | 空 |
| 运行时 | `.mise.toml` node = 23.11.1；经 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`：`node -v` ⇒ `v23.11.1`，`npm -v` ⇒ `10.9.2` |
| master 漂移 | `origin/master` = `6d081188`，比基线多 2 个提交（`6d081188` Merge PR #143、`db54fdae` docs(release-verification)），merge-base = `8368f739`。master 侧只改了 `reports/weak-model/mission_context_release.md`、`reports/weak-model/mission_gap_ledger_release.md`，不在写范围。`git merge-tree --write-tree --name-only origin/master HEAD` ⇒ 退出码 0、树 `9a4560789350d41b12c96248ab09c874315899ce`、没有冲突文件。写范围没被 master 碰过，所以没有在合并树上另跑验收。没 rebase、没改基线。 |

## 2. 落盘

只落了补丁的 4 个文件（+96 / −9），补丁之外没改任何东西：

| 文件 | ± | 落点（落盘后 `grep -n`） |
| --- | --- | --- |
| `src/hud/panels/project-drawer.ts` | +36 / −6 | `:117` `outline: none;`；`:188` 容器 `tabindex="-1"`；`:463` `this.focusPanel();`；`:581` / `:584` `document` 上挂 / 摘 `keydown`；`:592` `focusPanel()`；`:695–698` `onKeydown` 的 `defaultPrevented` 判定 + `preventDefault()` / `stopPropagation()` |
| `src/app/main/main-entry.ts` | +6 / −2 | `:873` `returnFocusTo = () => {`；`:875` 取内层 `<button>`，取不到才退回宿主 |
| `src/hud/__tests__/project-drawer.test.ts` | +52 / −0 | `:1024` describe「项目抽屉组件 · 键盘与焦点」；`:1032` 用例 19；`:1054` 用例 20 |
| `src/app/__tests__/project-drawer-wiring.test.ts` | +2 / −1 | `:34` 焦点归还断言改成内层按钮的写法 |

`git apply --check <补丁>` 真实输出：没有任何输出（stdout + stderr 共 0 字节），退出码 0。随后 `git apply` 同样无输出、退出码 0。

## 3. 验收（变异抽检还原之后、提交之前，按顺序重跑的这一轮）

每条命令都前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`（`node -v` = `v23.11.1`，`npm -v` = `10.9.2`）。

| # | 命令 | 真实输出摘要 | 退出码 |
| --- | --- | --- | --- |
| 1 | `npx jest src/hud/__tests__/project-drawer.test.ts src/app/__tests__/project-drawer-wiring.test.ts src/app/__tests__/atlas-screen-removed.test.ts src/hud/__tests__/main-screen.test.ts src/architecture --runInBand` | 8 个套件全 PASS（project-drawer / project-drawer-wiring / atlas-screen-removed / main-screen / architecture-laws / command-parity / task-engine-boundary / lint-waivers）。`Test Suites: 8 passed, 8 total`；`Tests: 148 passed, 148 total`；`Snapshots: 0 total`；`Time: 10.2 s, estimated 11 s` | 0 |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 三段都跑完，`error TS` 0 条 | 0 |
| 3 | `npx eslint --max-warnings 0 src/hud/panels/project-drawer.ts src/app/main/main-entry.ts` | 无输出 | 0 |
| 4 | `git diff --check` | 无输出 | 0 |

- 用例总数：补丁前基线 146，落盘后 148，增量 +2 = 新增的 2 条（19 / 20）。
- 没有红过的验收命令。

## 4. 变异抽检（3 处，全部杀死）

每处：`cp <文件> /tmp/s91_<序号>.bak` → 精确字符串替换（恰好命中 1 处才算改上）→ `diff -q` 报「不同」→ 跑第 1 条验收 → `cp` 还原 → `cmp` 退出码 0。三处都没有 `Test suite failed to run` / TS 编译错，红的是用例断言，不是编译。

| # | 变异 | jest 退出码 | 结果 | 红的用例 |
| --- | --- | --- | --- | --- |
| ① | 删 `document.addEventListener('keydown', this.onKeydown);`（project-drawer.ts:581） | 1 | 杀死 | `Tests: 1 failed, 147 passed, 148 total`；用例 19 |
| ② | 删 `this.focusPanel();`（project-drawer.ts:463） | 1 | 杀死 | `Tests: 1 failed, 147 passed, 148 total`；用例 19 |
| ③ | `return toggle?.shadowRoot?.querySelector<HTMLElement>('button') ?? toggle;` → `return toggle;`（main-entry.ts:875） | 1 | 杀死 | `Tests: 1 failed, 147 passed, 148 total`；接线用例「焦点归还与外部点击豁免都指向顶栏「项目」按钮；焦点在 Esc 那一刻才取（给的是函数）」 |

还原核对：变异前后 `git diff | sha256sum` 前缀一致（`c99fdd4499e5be33`），`git diff --numstat` 仍是 2/1、6/2、52/0、36/6；`git status --short` 里只有补丁的 4 个文件。

## 5. 偏差与自裁

- 无。补丁之外没改任何东西；没 rebase / amend / push / 开 PR / merge；没碰主检出、`.long-run-agent`、依赖与 lockfile。
- 没验证的：本通道没做真浏览器复测（派单写明由父会话复测通过）；全量 Jest 按派单没跑，留给父会话。
