# mission_1796687228840_16 · S6-2a 执行报告：顶栏「项目」按钮与项目抽屉开关端口（主屏侧）

**任务**：P0 ——「下掉 Atlas 页面：能力收进 RTS 画布，清理路由与死代码」的 **S6-2a**：顶栏加常驻「项目」按钮，并定义主屏与抽屉之间的开关端口 `ProjectDrawerTogglePort`。抽屉本体的挂载 / 空态自动展开 / 位置量测是 S6-2b，**本单不做**。内容是父会话写好的一个 git 补丁，本 worker 只负责落盘、验收、报告。

先把状态画清楚：**四条验收全绿，变异 3 处全杀，一个 commit，补丁之外零改动。**

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（openclaw 通道 worker） |
| 实际模型身份 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796688926508_6/worktree` |
| 分支 | `autopilot/mission-atlas-s6-2a-toggle` |
| 基线 | 开工时 HEAD = `origin/master` = `8368f739`（`98ce8c21`「第 0 步 状态回填」之后的合并提交 #142）；`git log 98ce8c21..origin/master` 只有那条合并提交，`git diff origin/master..HEAD --stat` 为空，**无漂移**（比对的是本地 `origin/master` 引用，未 `git fetch`） |
| 运行时 | `.mise.toml` / `.nvmrc` 钉 `23.11.1`；`node -v` → `v23.11.1`，`npm -v` → `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`） |
| 开工时间（UTC） | `2026-12-08T00:15:41Z` |
| 报告所抄验收轮（UTC） | `2026-12-08T00:19:32Z` → `2026-12-08T00:20:26Z`（变异抽检之后、提交之前的重跑轮） |
| 报告落笔前取时（UTC） | `2026-12-08T00:21:05Z` |
| 质量返修轮数 | **0** |
| 一次通过率 | **待父会话复核** |
| 越界（写范围外）改动文件数 | **0** |
| 施工中的 Stratix WIP 提交 | 无（提交前 HEAD 一直是 `8368f739`） |

## 二、落盘

`git apply --check /home/hotjp/Work/stratix-autopilot-data/dispatch-specs/mission-atlas-s6-2a-src/s6-2a.patch` 的真实输出：**空（0 字节），exit 0**。
`git apply` 同一补丁：**空（0 字节），exit 0**。

落盘后 `git diff --stat` 的真实输出（已跟踪文件）：

```
 src/core/theme/visual-spec.ts           |  5 +-
 src/hud/__tests__/main-screen.test.ts   | 87 ++++++++++++++++++++++++++++++++-
 src/hud/screens/main-screen-controls.ts | 16 ++++++
 src/hud/screens/main-screen-layout.ts   |  1 +
 src/hud/screens/main-screen-view.ts     | 15 ++++++
 src/hud/screens/main-screen.ts          | 14 +++++-
 src/hud/widgets/strat-button.ts         | 14 ++++--
 7 files changed, 145 insertions(+), 7 deletions(-)
```

新测试文件 `src/hud/__tests__/strat-button-aria-expanded.test.ts` 为未跟踪文件，`wc -l` = **41**（与合同核对值一致）。连同它合计 +186 / −7，与合同标题的八个文件 +186 / −7 一致。

| 文件 | 落点 |
|---|---|
| `src/hud/screens/main-screen-view.ts:122` | 新端口 `ProjectDrawerTogglePort { onToggle(); subscribe(handler) }` |
| `src/hud/screens/main-screen.ts:140` | `TOPBAR_ITEM_ROLES` 加 `projects`（capsule 之后、create-character 之前）；`:253` `MainScreenOptions.projectDrawer`；类型再导出 |
| `src/hud/screens/main-screen-layout.ts:49` | `.hud-actions` 内、「+ 角色」之前的纯图标按钮 `data-topbar-item="projects" data-role="project-drawer-toggle"` |
| `src/hud/screens/main-screen-controls.ts:581` | 点击 ⇒ `options.projectDrawer?.onToggle()`（不派 HudCommand） |
| `src/hud/screens/main-screen-controls.ts:589` | 订阅 ⇒ `aria-expanded` 写回按钮；卸载退订 |
| `src/hud/widgets/strat-button.ts:219` | `aria-expanded` 透传到内部 `<button>` |
| `src/core/theme/visual-spec.ts:183` | `TOPBAR_METRICS.maxVisibleItems` 5 → 6 |
| `src/hud/__tests__/main-screen.test.ts:1718` | 既有用例改题注（`:702`）；新增 describe 5 条 |
| `src/hud/__tests__/strat-button-aria-expanded.test.ts:16`（新） | 3 条 |

废弃声明原样保留：`atlas-screen.ts` / `atlas-catalog.ts` / `main-entry.ts` / `project-drawer*.ts` 在 `git status --short` 里没有出现。

## 三、验收（按顺序；本节只抄变异抽检之后的那一轮）

| # | 命令 | 真实输出摘要 | 退出码 |
|---|---|---|---|
| 1 | `npx jest src/hud/__tests__/main-screen.test.ts src/hud/__tests__/strat-button-aria-expanded.test.ts src/hud/__tests__/v34-feature-matrix.test.ts src/hud/__tests__/click-health.test.ts src/architecture --runInBand` | `Test Suites: 8 passed, 8 total` · `Tests: 183 passed, 183 total` · `Snapshots: 0 total` · `Time: 14.81 s` | 0 |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 三段脚本各自跑完（各含一次 `build:task-engine`），`error TS` 行数 = 0，无 ELIFECYCLE | 0 |
| 3 | `npx eslint --max-warnings 0` （六个源码文件） | 空（0 字节） | 0 |
| 4 | `git diff --check` | 空（0 字节） | 0 |

运行时作证：`node -v` → `v23.11.1`，`npm -v` → `10.9.2`。

补丁前的基线（同一条验收命令 1）：`Test Suites: 7 passed, 7 total` · `Tests: 175 passed, 175 total` · exit 0。**没有**出现派单预计的 `No tests found` —— 新文件还不存在，但其余四个路径模式匹配到了套件，Jest 照跑。183 − 175 = 8 = 新增 5 条 + 新文件 3 条，对得上。

## 四、变异抽检（三处，全部被杀）

每处都按：`cp` 留备份 → 精确字符串替换（脚本断言恰好命中 1 处）→ `diff -q` 报「不同」→ 跑验收命令 1 → `cp` 还原 → `cmp` exit 0。

| # | 位置 | 改法 | Jest 结果 | 变红的用例（断言红，非套件编译失败） |
|---|---|---|---|---|
| ① | `main-screen-controls.ts:581` | 删掉 `else if (target?.closest('[data-role="project-drawer-toggle"]')) options.projectDrawer?.onToggle();` | exit 1 · `1 failed, 182 passed` | main-screen「点按钮 ⇒ 端口 onToggle…」：`expect(fake.state.toggles).toBe(1)`，Expected 1 / Received 0 |
| ② | `main-screen-controls.ts:589` | `setAttribute('aria-expanded', …)` 整句换成 `void 0;` | exit 1 · `2 failed, 181 passed` | main-screen「点按钮 ⇒ … 对账」（`:1768` Expected `"true"` / Received `"false"`）、「注册推：抽屉已经开着时…」（`:1778` Expected `"true"` / Received `"false"`） |
| ③ | `strat-button.ts:219` | 模板里删掉 `${ariaExpandedAttr}` | exit 1 · `4 failed, 179 passed` | main-screen「按钮占一个顶栏元素位…」（`:1754` Expected `"false"` / Received `null`）、「点按钮 ⇒ … 对账」（`:1769` Expected `"true"` / Received `null`）；strat-button-aria-expanded「宿主写 ⇒ 内部 button 原样带上」（`:24`）、「属性变化 ⇒ 重渲染跟上」（`:38`） |

③ 是 4 条红，满足合同的「至少 4 条」。剩下没红的两条是按设计不咬：`strat-button` 的「不写 ⇒ 不编造」（变异后内部按钮本来就没这个属性），以及「注册推」只断言宿主元素的 `aria-expanded`、不看内部按钮。

抽检后复核：两份源码 `cmp` 均 exit 0，`git diff --stat` 与抽检前逐字相同（7 files, 145 insertions, 7 deletions），`git status --short` 只有补丁的 8 个文件。

## 五、偏差与自裁

**补丁之外没有改任何东西：无。**

与派单文字不一致、按真实输出记录的三处（都不是改动，只是事实）：

1. 基线 Jest 没有报 `No tests found`，而是 7 套全绿（见第三节）。
2. 派单写「+146 / −7 左右」，实际已跟踪文件是 **+145 / −7**；加新文件 41 行合计 +186，与合同标题的总数一致。
3. 变异 ③ 实得 4 条红，踩在合同「至少 4 条」的下沿上。

写范围外沿用旧口径的扫描（`grep -rnE`，范围 `src`）：`maxVisibleItems` 只在 `src/hud/__tests__/v34-feature-matrix.test.ts:399` 被用到，是 `TOPBAR_ITEM_ROLES.toHaveLength(TOPBAR_METRICS.maxVisibleItems)` 的派生式断言，在验收命令 1 里且绿；写死旧清单（`'capsule'` 紧接 `'create-character'`）的用例零命中；`project-drawer-toggle` 只出现在写范围内的文件里。

## 六、未验证项

- **全量 Jest 没跑**（派单写明由父会话负责）。本单只跑了验收命令 1 的 8 套。
- **按钮现在是「有壳没线」**：组合根 `src/app/main/main-entry.ts` 尚未注入 `projectDrawer` 端口（写范围外，属 S6-2b）。真机上顶栏会多出一个「项目」按钮，点击不派任何东西 —— 这是合同规定的缺省行为，有用例「没有端口：按钮照常渲染，点击不抛、不派命令」钉着。S6-2b 接上线之前，别把它当成已可用的入口。
- 抽屉开合的真机对账（`aria-expanded` 跟着抽屉走）只在 jsdom 里经端口替身验证过。

## 附：日志

`/tmp/s62a_00.log`（基线）· `/tmp/s62a_10–15.log`（落盘后第一轮）· `/tmp/s62a_21–23.log`（三次变异）· `/tmp/s62a_30–33.log`（报告所抄的第二轮）。

---

砌墨 · 敬礼。先把状态画清楚：状态在这儿，抽屉在下一单。
