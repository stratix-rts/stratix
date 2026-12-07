# task_223 执行报告（S8a · OpenClaw 通道 · 验潮）

**任务**：task_223 · S8a —— 顶栏胶囊撤掉「N 任务 / N 单位」，只留「N 会话」+ 通知徽标。动 2 个生产文件（布局 + 控制器）、4 个 jest 文件、2 个 e2e spec、1 个冒烟脚本、1 份 rubric 文档 + 本报告。

**结论一句话**：合同 A / B / C / D 全部落地，四条验收命令在终态代码上按顺序真实跑完**全绿**（Jest 10 套 / 204 条 = 基线 201 + 新增 3、三段 typecheck 退出码 0 / 0 / 0 且 `error TS` 0 行、ESLint 退出码 0 输出 0 行、`git diff --check` 退出码 0）；合同额外点名的 e2e spec 类型检查 0 报错（基线版同环境也是 0，阴性对照能报错）。8 处变异全部被用例抓到。**与合同字面不一致、需要父会话过目的有 3 处**（第六节 #1–#3：控制器多写两行注释、e2e 读口没用 `any`、冒烟脚本的「等待」没删而是换了等待目标）。**真机没有看过，Playwright 与冒烟脚本都没有跑**，见第七节。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（OpenClaw 通道 worker） |
| 模型名 | 环境变量里**没有**任何模型标识（`printenv` 的键名里没有含 model 的）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796667342859_21/worktree`（`node_modules` 是指向主检出的符号链接，未动） |
| 分支 | `autopilot/mission-223-s8a-topbar-capsule`（Stratix 已建，未 `checkout -b`） |
| 基线 HEAD（开工时） | `91d6e94d`（`git log --oneline -1` 与合同一致；开工时 `git status --short` 为空） |
| 开工时间（UTC） | `2026-12-07T18:15:49Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测，第一条命令，与查 worktree 同一条） |
| 本报告写定时间（UTC） | `2026-12-07T18:34:03Z`（同上；四条验收命令、变异检查、e2e / 冒烟脚本的类型对照都已跑完之后、`git commit` 之前取的时间） |
| 工具链 | 全部命令经 `mise exec --` 跑在仓库钉住的 **Node 23.11.1** 上（`.nvmrc` / `.mise.toml`）。shell 默认的 `node` 是 OpenClaw 自带的 v24.22.1，**没有**用它跑任何一条验收命令 |
| 施工期间的 Stratix WIP 提交 | **没有**：四条验收跑完后 `git log --oneline -1` 仍是 `91d6e94d`，`git log 91d6e94d..HEAD` 为 0 条 |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 恰好是合同内的 10 个 ` M` + 本报告 1 个新增；没有别的） |
| `packages/task-engine/**`、`src/core/**`、`src/world/**`、`src/stratix-gateway/**`、依赖与 lockfile | 一字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…` files=9，与 S2c 报告一致） |
| `status-badge`（「态势」入口徽标） | 一字未动（`main-screen-layout.ts:94`、`main-screen-controls.ts:106`） |
| 产品逻辑为过测试改过吗 | 没有。唯一一次自修是变异检查前给新用例 ① 补了一段断言（见第五节），只动测试 |

改动统计（`git diff --numstat`，终态）：

```
 1  1  docs/rubric/agent_task_097_click_health.md
 5  2  scripts/smoke-onboarding.ts
 3  3  src/app/__tests__/hello-loop.test.ts
 1  1  src/hud/__tests__/click-health.test.ts
106 2  src/hud/__tests__/main-screen.test.ts        （1610 → 1714 行）
 1  3  src/hud/__tests__/v34-feature-matrix.test.ts
 2  4  src/hud/screens/main-screen-controls.ts      （645 → 643 行）
 1  3  src/hud/screens/main-screen-layout.ts        （108 → 106 行）
12  4  tests/e2e/new-task-dialog.spec.ts
 1  1  tests/e2e/type-scale.spec.ts
新增：reports/weak-model/task_223_s8a.md（本报告）
```

---

## 二、改了什么（行号为终树行号）

### A. 布局与控制器

| 合同 | 文件:行 | 改动 |
|---|---|---|
| A.1 | `src/hud/screens/main-screen-layout.ts:44–46` | 删掉 `data-role="mission-count"`、`data-role="unit-count"` 两个 `.hud-capsule-item`；保留 `link-count` 一项与 `notice-badge`；`title`「单位 / 任务 / 会话」→「会话」。`data-topbar-item="capsule"`、`data-role="status-capsule"` 两个标记原样 |
| A.2 | `src/hud/screens/main-screen-controls.ts:97`、`:582` | 删掉 `unitCounter` / `missionCounter` 两个查询与 `subscribeState` 里给它们写值的两行。`linkCounter`、`noticeBadge` 的逻辑一字未动 |

合同写的「约 552–554 行（`subscribeState` 里写 counter）」在基线里实际是 **582–583 行**（S2c / S5 之后行号后移了），内容与合同描述一致。

胶囊现在的形状：

```html
<div class="hud-capsule" data-topbar-item="capsule" data-role="status-capsule" title="会话">
  <span class="hud-capsule-item"><b class="hud-capsule-value" data-role="link-count">0</b> 会话</span>
  <span class="hud-notice-badge" data-role="notice-badge" hidden title="待处理通知">0</span>
</div>
```

### B. Jest（按条改）

| 文件:行 | 改动 |
|---|---|
| `src/app/__tests__/hello-loop.test.ts:222` | 用例改名：「HUD 侧 main-screen 的单元计数来自真实广播」→「HUD 侧 main-screen 的顶栏不再显示单位 / 任务计数（task_223 S8a）」 |
| 同上 `:226`、`:228` | 两条 `unit-count` 文本断言 → `:226` `unit-count` 为 `null`、`:228` `mission-count` 为 `null`。中间的 `app.store.patch({ units: UNITS })` 与 `:229` 的 `MAIN_SCREEN_TAG` 断言一字未动 |
| `src/hud/__tests__/click-health.test.ts:280` | `unit-count` 文本 `'2'` → `unit-count` 为 `null` |
| `src/hud/__tests__/v34-feature-matrix.test.ts:241` | `.hud-capsule-value` `toHaveLength(3)` → `toHaveLength(1)` |
| 同上（原 `:244–245`） | 删掉 `unit-count` / `mission-count` 两条；`link-count` 那条保留（现 `:243`） |
| `src/hud/__tests__/main-screen.test.ts:429–430` | 两条文本断言原地改成 `unit-count` / `mission-count` 为 `null`；`link-count`（`:431`）与 `badge` 的断言一字未动 |
| 同上 `:1612–1714` | **只追加**：`describe('顶栏胶囊（task_223 / S8a）')`（见第三节）。没有新增 import |

### C. e2e 与冒烟脚本（读口换成 `window.__srfApp.snapshot()`）

| 文件:行 | 改动 |
|---|---|
| `tests/e2e/new-task-dialog.spec.ts:31–41` | `missionCount(page)` 改读 `window.__srfApp.snapshot().missions.length`；句柄不在时抛一条说得出原因的错误 |
| 同上 `:97` | `toHaveText(String(before + 1))` → `await expect.poll(() => missionCount(page)).toBe(before + 1);` |
| `tests/e2e/type-scale.spec.ts:79` | `.hud-topbar [data-role="unit-count"]` → `.hud-topbar [data-role="link-count"]` |
| `scripts/smoke-onboarding.ts:108–112` | 等待目标 `[data-role="unit-count"]` → `[data-role="status-capsule"]`；读值 → `String(await page.evaluate(() => (window as any).__srfApp.snapshot().units.length))`。日志文案「[smoke] 战场单位计数：…」与「单位计数与建档数不一致」校验原样（`:113–116`） |
| `docs/rubric/agent_task_097_click_health.md:40` | 那一处后面补了「（task_223 S8a 起已撤除，读口改 `window.__srfApp.snapshot()`）」，其余不动 |

**读口等价性（读代码得出，没真机验证）**：原顶栏「N 任务」写的是 `String(state.missions.length)`（被删的那一行），HUD 的 `state` 由总线发出；`__srfApp.snapshot()` 是 `worldStore.getState()`（`src/app/main/main-entry.ts:749`），总线上的状态正是从同一个 `worldStore` 发出去的（`:651–653` 远程模式同一份 `state` 既写 `worldStore` 又 `emitState`；`:1069`、`:2050`、`:2231` `emitState(worldStore.getState())`）。所以是同一个量。

**句柄就位时机（读代码得出）**：`__srfApp` 的赋值在 `main-entry.ts:747`，没有 DEV 门控；`boot()` 里 638 行之后到 747 行之间没有顶层 `await`；主屏（连同 `strat-command-panel`：`main-screen.ts:359` → `main-screen-panels.ts:61`）要到 `:1063` 才挂载。e2e 的 `boot()` 等到命令面板出现时，句柄必然已经在。

---

## 三、用例增删清单

| 类别 | 数量 | 明细 |
|---|---|---|
| 改名 | 1 | hello-loop「HUD 侧 main-screen 的顶栏不再显示单位 / 任务计数（task_223 S8a）」 |
| 既有断言改写 | 6 | hello-loop ×2、click-health ×1、v34-feature-matrix ×1（`3` → `1`）、main-screen ×2 —— 全是合同逐条点名的 |
| 既有断言删除 | 2 | v34-feature-matrix 的 `unit-count` / `mission-count` —— 合同点名 |
| 新增用例 | 3 | `src/hud/__tests__/main-screen.test.ts` › `顶栏胶囊（task_223 / S8a）`（合同「只追加」的 ①②③） |

条数：基线 **201** → **204**（+3），套数 10 → 10。主屏单套 73 → 76。

| # | 行 | 用例 | 断言要点 |
|---|---|---|---|
| ① | `:1645` | 胶囊里只剩「会话」一项：item / value 各恰好 1 个，value 是 link-count | `data-topbar-item="capsule"` 与 `data-role="status-capsule"` 是同一个元素；`.hud-capsule-item`、`.hud-capsule-value` 各恰好 1 个；value 的 `data-role` 是 `link-count`、文案「0 会话」；`unit-count` / `mission-count` 为 `null`。广播「2 单位 · 1 任务 · 0 会话」⇒ 胶囊还是同一个节点、仍 1 项、值是 `'0'`（不是 `'2'` 也不是 `'1'`）。再广播「+3 条会话」⇒ 值是 `'3'`、仍 1 项 |
| ② | `:1678` | 胶囊 title 是「会话」，广播后不回退 | `title === '会话'`（广播前、广播后各一次） |
| ③ | `:1686` | 通知徽标仍在胶囊里：随 `state.notices` 显隐并显示条数 | 徽标在胶囊里，且就是宿主里那一个（`toBe`）；`title`「待处理通知」；无通知 `hidden` → 1 条 `'1'` → 2 条 `'2'` → 清空 `hidden` → 单位 / 任务有值时 1 条通知仍是 `'1'` |

---

## 四、验证命令的真实输出摘要

按合同顺序**真实执行**，每条单独取退出码（重定向到日志文件后再 `echo $?`，不经管道吞掉）。时间全部是 `date -u` 实测。日志在 `/tmp/task_223_s8a_logs/`（不在 worktree 内）。

### 改动前的基线（18:16:57Z – 18:17:15Z，动代码之前；合同第 1 条原样）

```
退出码 0 · Test Suites: 10 passed, 10 total · Tests: 201 passed, 201 total · Time: 16.593 s
```

### 1) 受影响 + 架构铁律 Jest —— **全绿**（终态：18:26:43Z – 18:27:02Z）

```
npx jest src/app/__tests__/hello-loop.test.ts src/hud/__tests__/click-health.test.ts src/hud/__tests__/v34-feature-matrix.test.ts src/hud/__tests__/main-screen.test.ts src/hud/__tests__/main-screen-world-sync-status.test.ts src/app/__tests__/v34-main-entry-buttons.test.ts src/app/__tests__/camera-view-wiring.test.ts src/architecture --runInBand
退出码 0
PASS src/hud/__tests__/main-screen.test.ts (7.945 s)
PASS src/hud/__tests__/click-health.test.ts
PASS src/hud/__tests__/v34-feature-matrix.test.ts
PASS src/architecture/__tests__/architecture-laws.test.ts
PASS src/app/__tests__/hello-loop.test.ts
PASS src/hud/__tests__/main-screen-world-sync-status.test.ts
PASS src/architecture/__tests__/task-engine-boundary.test.ts
PASS src/app/__tests__/v34-main-entry-buttons.test.ts
PASS src/app/__tests__/camera-view-wiring.test.ts
PASS src/architecture/__tests__/lint-waivers.test.ts
Test Suites: 10 passed, 10 total
Tests:       204 passed, 204 total
Snapshots:   0 total
Time:        18.776 s
```

基线 201 → 204，**+3 即本单 3 条新用例**。架构铁律三套照常全绿。日志里有 jsdom 的 `console.error: Could not parse CSS stylesheet` 噪声——**既有的**（基线日志里 152 处，终态 155 处，多出的 3 处是 3 条新用例各挂载一次主屏），不是本单引入，也不影响结果。

### 2) 三段 typecheck（18:27:07Z – 18:27:45Z）

```
npm run typecheck        退出码 0，error TS 0 行
npm run typecheck:app    退出码 0，error TS 0 行
npm run typecheck:tests  退出码 0，error TS 0 行
```

每段内部先跑 `build:task-engine`，fingerprint 三次相同：`96c09f5c6ef5b57480110947e031a49f42b5e5e87acc6ec9cf6e7b0f3c357966 files=9`。

### 3) ESLint（只列两个源码文件；18:27:52Z – 18:27:56Z）

```
npx eslint --max-warnings 0 src/hud/screens/main-screen-layout.ts src/hud/screens/main-screen-controls.ts
退出码 0，输出 0 行
```

### 4) 空白 / 冲突检查（18:27:56Z）

```
git diff --check  → 退出码 0（无输出）
```

10 个改动文件另查过行尾空白（`grep -cE '[[:space:]]+$'`）全是 0。

### 这四条跑的期间树没有变

10 个改动文件的 sha256 在四条命令之前（`10-SHA256.before`）与全部跑完之后逐个一致（`sha256sum -c` 十个「成功」）；HEAD 仍是 `91d6e94d`。

### 合同点名的 e2e spec 类型检查

```
npx tsc --noEmit --skipLibCheck --target es2022 --module esnext --moduleResolution bundler tests/e2e/new-task-dialog.spec.ts tests/e2e/type-scale.spec.ts
（worktree 内原样跑，改后版本）退出码 0，输出 0 行
```

「0 报错」也可能是检查没牙，所以另做了同环境对照（`/tmp` 下各放一份，`node_modules` 软链到 worktree 的）：

| 版本 | 退出码 | `error TS` 行数 |
|---|---|---|
| 基线（`git show HEAD:…`） | 0 | 0 |
| 改后（与 worktree 内逐字节相同） | 0 | 0 |
| 阴性对照（改后版本末尾追加一行非法语句） | 2 | 2 |

⇒ **没有新增报错**，检查有效。

### 写范围外的自查：冒烟脚本（不在任何门禁里，但我改了它）

ESLint 忽略 `scripts`，`typecheck:tests` 也不含 `scripts/smoke-*`。同一条 `tsc` 加 `--types node`：基线版退出码 0 / 0 行，改后版退出码 0 / 0 行。

### 写范围核对

```
git status --short
 M docs/rubric/agent_task_097_click_health.md
 M scripts/smoke-onboarding.ts
 M src/app/__tests__/hello-loop.test.ts
 M src/hud/__tests__/click-health.test.ts
 M src/hud/__tests__/main-screen.test.ts
 M src/hud/__tests__/v34-feature-matrix.test.ts
 M src/hud/screens/main-screen-controls.ts
 M src/hud/screens/main-screen-layout.ts
 M tests/e2e/new-task-dialog.spec.ts
 M tests/e2e/type-scale.spec.ts
（+ 本报告 reports/weak-model/task_223_s8a.md）
```

⇒ 越界文件数 **0**。未 push / 未开 PR / 未 merge / rebase / amend；未改依赖或 lockfile；未写主检出与 `.long-run-agent`；未跑全量 Jest（合同规定父会话负责）；**没有跑 Playwright，也没有起任何开发服务器**（仓库默认 Playwright 配置的 globalSetup 会杀 7523 / 7524 端口上的进程，可能伤到父会话正在用的服务）。

---

## 五、变异检查（合同之外；证明用例真的钉住了）

逐处把实现改坏，跑 hello-loop / click-health / v34-feature-matrix / main-screen 四个文件（157 条），每处跑完立即还原并比对 sha256（8 处全部一致）。脚本与日志在 `/tmp/task_223_s8a_logs/mut*`。时间 18:24:39Z – 18:26:24Z。

| 变异 | 结果 | 红的用例 |
|---|---|---|
| m1 布局：把「单位」一项加回胶囊 | `5 failed` | hello-loop（S8a 改名那条）、main-screen「态势摘要横条…」、v34 A2、click-health 2、**S8a ①** |
| m2 布局：把「任务」一项加回胶囊 | `4 failed` | hello-loop、main-screen「态势摘要横条…」、v34 A2、**S8a ①** |
| m3 布局：`title` 改回「单位 / 任务 / 会话」 | `1 failed` | **只有 S8a ②** |
| m4 布局：通知徽标从胶囊里删掉 | `4 failed` | main-screen「态势摘要横条…」、v34 A3、click-health 3、**S8a ③** |
| m5 控制器：徽标不写文案 | `4 failed` | 同 m4 |
| m6 控制器：会话数不写 | `2 failed` | main-screen「态势摘要横条…」、**S8a ①** |
| m7 控制器：会话位错写成单位数 | `3 failed` | main-screen「态势摘要横条…」、v34 A2、**S8a ①** |
| m8 控制器：徽标不显隐 | `4 failed` | 同 m4 |

三个发现：

- **m3 只有新用例 ② 抓得到**。既有用例没有任何一条钉胶囊的 `title`——合同 B「② 胶囊 title」不是凑数的。
- **S8a ① 是补强过的**。第一版广播后只断言 `'0'`，而初值本来就是 `'0'`，「会话数不写」（m6）在那一版抓不到。补了「再广播 3 条会话 ⇒ 值是 `'3'`」之后才抓到。这是正式验收之前对测试的唯一一次改动。
- m2（加回「任务」）click-health 2 抓不到——它只查 `unit-count`，符合预期；另外三条用例兜住了。

---

## 六、偏差与自裁（请父会话过目）

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **控制器多写了两行注释** | A.2：删掉两个查询与两行写值 | 删了；另在 `main-screen-controls.ts:95–96` 加了两行 why 注释（task_223 / S8a、owner 拍板日期、计数改在哪看） | 这个文件每处改动都带 why 注释，是既有约定。只删不加，下一个读的人会以为两个 counter 是丢了 | 删掉 `:95–96` |
| 2 | **e2e 读口没用 `(window as any)`** | `page.evaluate(() => (window as any).__srfApp.snapshot().missions.length)`，「类型按文件既有写法处理，别引 `any` 以外的新依赖」 | `window as unknown as { __srfApp?: { snapshot: () => { missions: unknown[] } } }`，句柄不在时抛 `window.__srfApp 不在：主屏还没 boot 完` | 「既有写法」：`tests/e2e/` 既有 5 个 spec 里 `__srfApp` 共 21 行，全部是结构化类型断言（`window as unknown as {…}`），没有一处 `any`。没引新依赖 | 换回那一行 |
| 3 | **冒烟脚本的「等待」没删，换了目标** | 「`unit-count` 的等待与读值改成读 `page.evaluate(…)`」 | 读值按合同原表达式；等待保留，目标从 `[data-role="unit-count"]` 换成 `[data-role="status-capsule"]`（`:111`） | 原先那行 `waitFor` 兼作「回主屏后主屏已渲染」的同步点，直接删掉会丢掉它（后面的战场截图会失去这层保护）。若改成「等快照里单位数等于建档数」，保留的「与建档数一致」校验就成了恒真 | 删掉 `:111` |
| 4 | **hello-loop 两条断言是字面映射** | 两条 `unit-count` 断言改成 `unit-count` 为 null 与 `mission-count` 为 null | 第一条（广播前）→ `unit-count` 为 null；第二条（`app.store.patch` 之后）→ `mission-count` 为 null | 按合同字面。如实说明后果：**广播后只查了 `mission-count`**，`unit-count` 只在广播前查。广播后的结构由 S8a ① 兜着 | 把两条都查两遍 |
| 5 | **三个既有用例的标题没改** | 只点了 hello-loop 改名 | click-health 2「态势胶囊：纯展示 —— 点它不发命令；数值随 state 广播更新」、v34 A2「…单位 / 任务 / 会话三值合一…」、main-screen「态势摘要横条：单位 / 任务 / 会话计数随广播更新…」——标题原样 | 合同没让改，我没自己动。**其中 click-health 2 改后不再断言任何数值**，标题后半句已名不副实（会话数随广播更新的覆盖在 main-screen `:431` 与 S8a ①） | 改三处标题字符串 |
| 6 | **新用例 ①③ 比合同字面多钉了几处** | ① item / value 各恰好 1 个且是 link-count；② title；③ 徽标仍在、随 `notices` 变 | ① 另钉两个标记是同一元素、文案「0 会话」、两次广播后的值；③ 另钉徽标是宿主里那一个、`title`、1 → 2 → 隐藏 → 1 | 见第五节：不多钉的话 m6 抓不到；「其余标记不变」是合同 A.1 的原话 | 删对应断言 |
| 7 | **验收命令经 `mise exec --`** | 只给了命令，没规定 node 版本 | 每条原样，外面套 `mise exec --` | shell 默认的 node 是 OpenClaw 自带的 v24.22.1，不是仓库钉的版本；S2b / S2c 报告同一做法 | 去掉前缀直接跑 |
| 8 | **typecheck 三段各自包一层** | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 三段分开跑，各取退出码 0 / 0 / 0 | 同上；三段皆 0，与 `&&` 链退出码 0 等价 | 同 #7 |

不算偏差、如实说明的几点：

- **写范围外有两处注释已经过时，没动**：`src/hud/screens/main-screen-style.ts:214`「态势胶囊…单位 / 任务 / 会话三值合一」、`src/hud/screens/main-screen.ts:120`「capsule 态势胶囊：单位 / 任务 / 会话三值合一」。都不在本单写范围内。最小改法：把「单位 / 任务 / 会话三值合一」改成「会话计数 + 通知徽标（task_223 S8a 起）」。
- `tests/e2e/new-task-dialog.spec.ts` 文件头的「② 点「单任务」→ 态势面板任务计数 +1」没动——说的仍是同一件事，只是读口从顶栏换成了快照（`missionCount` 的注释里写明了）。
- 冒烟脚本用的是合同给的原表达式 `(window as any)`，e2e spec 用的是结构化断言——两个目录既有约定不同（`scripts/` 里原本没有 `__srfApp` 读口，`tests/e2e/` 里全是结构化断言）。
- 变异脚本、对照副本、日志都放在 `/tmp/task_223_s8a_logs/`，worktree 里没有留下任何临时文件。

---

## 七、未验证项（如实列出）

1. **真机没有看过。** 本单的全部证据是单测与静态检查。胶囊变短后顶栏右侧的观感请父会话做 A/B。给一个**只读推断**（来自 `main-screen-style.ts`，没真机验证）：`.hud-task` 是 `flex: 1 1 auto` 且 `max-width: 48%`，`.hud-actions` 是 `margin-left: auto` ⇒ 胶囊省下的宽度先给当前任务位（到 48% 上限为止），余下并入胶囊与右侧操作区之间那段自动外边距。预期是胶囊**向右靠拢操作按钮**、两者间距变小，而不是在胶囊右边留白；窄窗口（`flex-wrap: wrap`）下的表现我没推。
2. **Playwright 没跑。** 两个 spec 只做了类型检查（第四节，含阴性对照）。`window.__srfApp` 与命令面板就位的先后、`snapshot().missions.length` 与原顶栏读数等价，都是读代码得出的（第二节）。建议父会话复验时用非默认配置跑：`npx playwright test --config=tests/e2e/playwright.new-task-dialog.config.ts tests/e2e/new-task-dialog.spec.ts`。
3. **冒烟脚本没跑。** 它要 Electron 构建 + 本机真装 CLI agent。只做了类型检查（基线 / 改后都是 0 报错）。另如实说明：脚本里「战场出现单位」的程序化证据从「顶栏 DOM 上渲染出来的数字」变成「store 快照里的数字」，离界面远了一步；像素证据仍靠它自己那张战场截图。
4. **全量 Jest 没跑**（合同规定父会话负责）。
5. **`type-scale.spec.ts` 改选择器后的度量值没实测。** 推断不变：`link-count` 与被撤的 `unit-count` 同是 `.hud-capsule-value` 类，样式里没有按 `data-role` 区分字号的选择器。
