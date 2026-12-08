# mission_1796686831242_3 · S6-1 —— 项目抽屉组件 strat-project-drawer（视图模型 + 组件 + 单测，不挂载）

## 结论先说

验收通过：合同五条验收命令在最后一次代码改动之后按顺序重跑，**全绿**（输出见「验收」）。
写范围内 5 个新文件、**一个** commit；写范围外改动文件数 = 0；未 push / PR / merge / rebase / amend。
返修轮数 = 0；一次通过率：待父会话复核。

## 执行事实

- 角色：验潮（OpenClaw 通道）。模型标识 = `newapi/glm-5.4`（运行时上下文自报的 Current model identity）。
- 时间：开工 `date -u` → `2026-12-07T23:53:03Z`；写报告前 → `2026-12-08T00:11:47Z`（约 19 分钟，真实命令输出）。
- 工作位置：`/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796687576208_13/worktree`，
  分支 `autopilot/mission-atlas-s6-1-drawer`，HEAD = `15dfe199` = `origin/master`（`git log --oneline -3` 最上一条即它；
  `git log HEAD..origin/master` 为空 ⇒ 基线无漂移；开工时 `git status --short` 为空）。
- 运行时：整条命令链 `export PATH="$(mise where node@23.11.1)/bin:$PATH"`（没用 `mise exec --`），
  同一条链里 `node -v` → `v23.11.1`，`npm -v` → `10.9.2`。

## 落了哪些文件（全部新建）

| 文件 | 行数 | 内容 |
|---|---|---|
| `src/hud/panels/project-drawer-catalog.ts` | 108 | 视图模型：`buildProjectDrawerModel` / `findAddedInstanceId` / `projectRowAriaLabel` / `PROJECT_DRAWER_REFRESH_MS`，复用 `resolveAtlasViewModel` |
| `src/hud/panels/project-drawer.ts` | 713 | 组件：`defineProjectDrawer` / `mountProjectDrawer` / `ProjectDrawerPort` / `ProjectDrawerDeps` / `StratProjectDrawerElement` / `PROJECT_DRAWER_OPEN_EVENT`，Shadow DOM + `--srf-*` token + `zVar('overlay')` |
| `src/hud/__tests__/project-drawer-catalog.test.ts` | 256 | 7 条（node 环境，无 jsdom 声明） |
| `src/hud/__tests__/project-drawer.test.ts` | 971 | 22 条（jsdom，`mountProjectDrawer` + jest.fn 端口 + `bindAtlasAgentMoveCommands`） |
| `reports/weak-model/mission_atlas_s6_1.md` | — | 本报告 |

没碰 `atlas-screen.ts`、`main-entry.ts`、`main-screen-*.ts`、依赖与 lockfile。

## 验收（最后一次代码改动之后的一轮，按派单顺序）

```
$ npx jest src/hud/__tests__/project-drawer --runInBand        → exit 0
PASS src/hud/__tests__/project-drawer.test.ts
PASS src/hud/__tests__/project-drawer-catalog.test.ts
Test Suites: 2 passed, 2 total      Tests: 29 passed, 29 total      Time: 3.566 s

$ npm run typecheck && npm run typecheck:app && npm run typecheck:tests   → exit 0（0 条 error TS）

$ npx eslint --max-warnings 0 src/hud/panels/project-drawer.ts src/hud/panels/project-drawer-catalog.ts → exit 0（无输出）

$ npx jest src/architecture --runInBand                          → exit 0
Test Suites: 4 passed, 4 total      Tests: 27 passed, 27 total      Time: 5.737 s

$ git diff --check                                                → exit 0
```

`git diff --check` 不查未跟踪文件，暂存后又跑了 `git diff --cached --check`（结果见提交段，exit 0 才提交）。

**开工前基线**（同一组命令）：jest drawer → exit 1 `No tests found`（文件还不存在，照记）；
typecheck ×3 → exit 0；eslint → exit 2 `No files matching the pattern`；jest arch → 4 suites / 27 passed；
`git diff --check` → exit 0。

**施工中红过的**：只有 jest（新用例自身的问题，源码没返工）——① `q()` 帮手对行内节点取到了 `shadowRoot`（恒 null），
改成 `shadowRoot ?? scope`；② 两处计数把挂载时那次 `read` 漏算；③ 一条 `findAddedInstanceId` 期望值写错
（before 里已有 b，实得 null 才对）；④ `flush()` 微任务不够，确认重试那一轮还没走完就进下一轮（8 → 60）；
⑤ 归档 / 移出用例的投影夹具没给单位。修完全绿。

## 变异抽检（19 处：18 杀死 / 1 存活（等价变异）/ 0 没改上）

| 变异 | 结果 |
|---|---|
| M01 `enter` 去掉 `isCurrent` 守门（合同点名） | 杀死（1/29）—— 用例用 `dispatchEvent(click)` 绕过 disabled，守门在处理器里被咬住 |
| M02 `findAddedInstanceId` 恒返回 null（合同点名，兼脚本校准） | 杀死（2/29：catalog 1 条 + 组件 5b） |
| M03 `project-empty` 的 `hidden` 取反（合同点名） | 杀死（3/29：0 项目可见 + 端口缺席 + 首读失败） |
| M04 `setOpen` 的 `hidden` 取反 / M05 enter 后不关闭 / M06 `canArchive` 恒 true / M07 去掉请求序号守卫 | 杀死 |
| M08 归档区 `hidden` 不再看 `showArchived` | **存活**：等价变异 —— `archivedRows` 来自 `view.archivedCards`，而 atlas-catalog.ts:164 在 `showArchived=false` 时恒给 `[]`，条件被模型兜住；实现按合同原文 `showArchived && archivedRows.length > 0` 保留 |
| M09 checkbox 永不 disabled / M10 添加 title 对调 / M11 `moveTargets` 不过滤 / M13 `enterDisabled` 去 isCurrent / M14 状态点去掉 red | 杀死 |
| M12 低频刷新不看 `open` | 首轮**存活** → 用例没咬住：补 `setInterval` / `clearInterval` 侦听（关着不许起定时器、关闭与卸载必须清）→ 重跑**杀死** |
| M15 外部 pointerdown 不再关闭 / M16 enter 不叠加 busy / M17 外部驱动不看 `DEFAULT_TASK_DRIVER` | 杀死 |
| M18 `mutate` 去 busy 互斥 | 首轮没改上（缩进写错，全绿不算数）→ 改法重跑**杀死** |
| M19 `moveAgent` 去 busy 互斥 | 首轮**存活** → busy 用例补「更新进行中时移出 / 移入都不碰端口」→ 重跑**杀死** |

每处都 `cp` 备份 → 精确串替换（恰好命中 1 次才算改上）→ 跑 → `cp` 还原 → `cmp` 确认一致；
Jest 的 stderr 已合并进解析（先用 M02 校准）。

## 偏差与自裁（合同没写清而我自己定的）

1. **`AtlasActionResult` 的来源**：合同签名写 `Promise<AtlasActionResult>`，但这个类型只定义在 `atlas-screen.ts`
   （合同禁止 import；`atlas-move-command.ts` 里是另一个 `AtlasMoveActionResult`）。自裁：在 `project-drawer.ts` 声明
   结构相同的 `ProjectDrawerActionResult`，既有 Atlas 端口对象结构兼容、S6-2 可原样注入。
2. **`.name` 加 `display: block`**：合同给的 `.name` 规则没写，而它是 `<span>`，不加则 ellipsis 不生效（与 §1.4
   「semibold, ellipsis + title」不符）。另给 `:host` 补了 `line-height: var(--srf-line-height)`。
3. **徽标文案**：Atlas 的 `badge('', '默认沙盒')` 实际输出带前导空格；抽屉里 label 为空时只输出 value。
4. **空态判据**：`project-empty` 只在「成功读到过一次投影且 0 个项目」时显示（`_loaded` 标记）；端口缺席时清空本地投影，
   不拿上一个端口的旧行冒充。
5. **低频刷新判据**直接看 `projection.instances` 是否有 `!active`（归档与否都算）：Atlas 原判据用的 `model.archivedCards`
   在 `showArchived=false` 时恒空，照搬会漏掉归档的非活跃项目。
6. **状态行分两类**：读取成功只清「读取类」（读取中 / 读取失败 / 端口未连接 / 正在更新项目…），动作反馈
   （「已添加 X」「Agent 已加入目标项目」）留到下一次动作。否则 mutate 成功后的 `await refresh()` 会把「已添加 <项目名>」当场清掉。
7. `moveAgent` 进行中文案「正在移动 Agent…」（合同只给 mutate 写了进行中文案，照 Atlas 同口径补上）。
8. 「移入」复位实现为 `moveAgent(...).then(() => { select.value = ''; })`（被 busy 挡住时同样复位）。
9. `add` 找不到新行时把高亮清成 null（合同只写了文案）。高亮与「已添加」文案一起保留到下一次 add，关抽屉不清。
10. `disconnectedCallback` 里 `_requestVersion += 1`（照 atlas-screen）：重新挂上后旧一轮结果也不会覆盖新读取。
11. 单位行加了状态点（复用 `.status-dot`，补 blue → `--srf-accent`），以及 `.unit-row` / `.btn.compact` / `.hint` /
    `.unit-move` / `.unassigned` 这几条合同没列的样式；全部只用 token，合同点名的同名规则按 `ATLAS_STYLE` 原样搬。
12. Esc 不 `stopPropagation`、不拦冒泡（合同没写）。合同外的用例见测试文件：0 项目空态、busy 互斥、移动失败与需确认重试、
    订阅判据、低频刷新、元素注册名与依赖纪律。
13. `findAddedInstanceId(['a','b'], ['c'])`（少一个多一个）按定义返回 `'c'`；合同测试条目里的「少了」按 `after ⊆ before` 理解并钉了用例。

## 未验证项 / 交给 S6-2 的提醒

- **没做真机渲染**（本单不挂载），Shadow DOM 结构只在 jsdom 里断言；视觉没看过。
- **顶栏「项目」按钮**：落在抽屉外的 `pointerdown` 会先关抽屉，随后按钮的 click 若调 `toggle()` 会再打开。S6-2 需在按钮上
  拦 `pointerdown` 冒泡，或改用 pointerdown 切换。
- `--hud-topbar-h` 定义在 `src/hud/screens/main-screen-style.ts`（主屏作用域）；抽屉挂载位置继承不到就回落 40px。
- `OVERLAY_REGISTRY`（`src/hud/theme/layer-tokens.ts`，写范围外）没有项目抽屉这一行；现有用例不强制新家族登记，S6-2 挂载时补。
- 卡片顺序沿用 `compareAtlasCards` 的 `localeCompare`，依赖运行环境 locale（本机「乙项目」排在「ALPHA」前），用例只断言与 `moveTargets` 一致。
