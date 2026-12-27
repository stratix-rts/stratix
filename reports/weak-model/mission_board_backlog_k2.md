# mission_1796649463041_3 K2 执行报告 —— 任务看板画出「待办（编组任务）」区

**任务**：P0 —— 任务看板看不见待办：增加「待办（编组任务）」区，按优先级列出 pending / draft 编组任务。
本单是 **K2（HUD 界面）**：把 K1 的视图模型画到 `<strat-task-board>` 上；K1 的 `task-board-catalog.ts` 只读复用，一字没动。

## 执行事实

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（openclaw 通道 worker，场景与环境 / 像素美术） |
| 模型标识 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796673059629_7/worktree` |
| 分支 | `autopilot/mission-board-backlog-k2-board`（没 `checkout -b`，没 push / PR / merge / rebase / amend） |
| 基线核对 | HEAD `c448fc08`（message 含 K1）= 派单写的基线。`git log c448fc08..HEAD` 空；`origin/master` `91d6e94d` 就是 merge-base ⇒ 相对 origin/master **零漂移**（主检出 `FETCH_HEAD` 更新于 19:42:57Z，开工前 8 分钟）。只读试合并 `git merge-tree --write-tree --name-only origin/master HEAD` ⇒ 树 `e32db20d`、无冲突、exit 0。master 没改写范围内的文件，合并树不用另跑 |
| 运行时 | `.mise.toml` / `.nvmrc` 钉 node `23.11.1`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；实跑 `node -v` = **v23.11.1**、`npm -v` = **10.9.2**（exec 默认 node 是 v24.22.1，没用它）。没用 `mise exec --` |
| 子进程版本取证 | `NODE_OPTIONS="-r /tmp/…_probe.cjs"` 包住同一批验收命令另跑一轮（20:05:13Z–20:05:55Z，三条全 exit 0）：**28 个 node 进程全部自报 v23.11.1**，execPath 均为 `…/mise/installs/node/23.11.1/bin/node`（含 npx → jest / eslint、npm run → tsc）。探针与日志都在 `/tmp`，不在 worktree |
| 开工时间（UTC） | `2026-12-07T19:51:06Z` |
| 末次验收起止（UTC） | `2026-12-07T20:03:43Z` → `2026-12-07T20:04:26Z`（最后一次代码改动之后，按派单顺序；之后只跑过变异抽检与探针轮，两者结束都 `cmp` 确认源码逐字节未变） |
| 报告取时（UTC） | `2026-12-07T20:06:30Z` |
| 轮数 | 首轮；质量返修轮数 **0** |
| 一次通过率 | **待父会话复核** |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有写范围内 3 个文件） |
| 既有断言改动 | **0 条**（`git diff --numstat`：测试文件 +456 / −0，只有两处插入：第 26 行 import、第 651–1105 行 describe；既有 28 条用例一字未改） |
| 人工介入次数 | **0** |

时间线（`date -u` 与日志 mtime）：开工 19:51:06Z → 改动前基线 19:53:28Z / 19:53:39Z（jest 105 条绿、typecheck exit 0）→ 写码 → 测试首跑红（见「施工中红过」）→ 修后绿 20:00:56Z → ESLint 单跑 20:01:02Z → 变异批 20:01:58Z–20:03:11Z、存活变异复跑 20:03:27Z → 末次验收 20:03:43Z–20:04:26Z → 探针轮 20:05:13Z–20:05:55Z。

---

## 一、改了什么

### `src/hud/panels/task-board.ts`（+135 / −0；679 → 814 行；既有行一行没删没改）

| 行 | 内容 |
|---|---|
| 10–13 | 文件头 bullet 列表末尾追加一条待办区说明 |
| 23–31 | 既有 `./task-board-catalog` 多行 import 里追加 `MISSION_BACKLOG_COLLAPSE_AT`、`missionBacklogSignature`、`resolveMissionBacklog`，以及 `taskBoardTimeLabel`、`type MissionBacklogModel`、`type MissionBacklogRow`（见偏差 1）。没写第二条 import |
| 176–182 | 模块级纯函数 `backlogStatusText`：状态说明按 草稿 → 被阻断 → 在制已满 → 可开工 取第一条 |
| 184–197 | 模块级纯函数 `renderBacklogRow`：合同给的两行式行模板；「确认」只对 `row.phase === 'pending'` 渲染；文本与属性值全过 `escapeHtml` |
| 222 / 224 | 字段 `_backlogSignature`、`_backlogExpanded` |
| 445–459 | `runBacklogAction`：`backlog-confirm` → `mission.confirm { decision: 'accept' }`；`backlog-cancel` → `mission.remove`；`backlog-expand` → 记展开态并重画。`missionId` 取自 `data-mission-id`，为空不派 |
| 461–468 | `renderBacklog`：签名闸门；签名变了才记签名、复位展开态、`paintBacklog()` |
| 470–496 | `paintBacklog`：计数、空态、折叠（`collapsed && !expanded` 时切前 10 条并追加「展开全部（N）」）、在制已满说明 |
| 595–613 | 样式只追加（插在 `.empty` 之后、`</style>` 之前）：合同的 17 条规则逐字照抄 + 开头 1 行注释。无裸颜色、无 z-index |
| 622–626 | 模板：`<details class="backlog" data-role="backlog" open>…`，在 `[data-role="columns"]` 之前，结构照合同 |
| 631 | 重连时原地重画待办区（合同外自加，见偏差 3） |
| 641–644 | 点击分流：`event.preventDefault()` 之后、`refresh` 之前，`backlog-*` 交给 `runBacklogAction` 后 `return`（不进 `runAction`） |
| 679 | `render()` 里 `const columns = …` 之前加 `this.renderBacklog();` |

没动：四列、卡片、详情、`refresh`、既有样式规则；`task-board-catalog.ts`、`packages/task-engine/**`、`src/core/**` 等一律没碰。

### `src/hud/__tests__/task-board.test.ts`（+456 / −0；649 → 1105 行）

- 第 26 行：追加一条 `import { applyMissionAction, createMission, shortMissionId, type MissionAction, type MissionView } from '@stratix-rts/task-engine';`
- 第 652–1105 行：追加 `describe('待办（编组任务）区（mission_1796649463041_3 K2）')`，自带夹具（`createMission` ⇒ pending / draft，`applyMissionAction` 走状态机推到 running / done / cancelled；`push()` 给 `harness.subscribers` 的每个 handler 推一份 `WorldState`）。

---

## 二、用例清单（12 条，全在 `src/hud/__tests__/task-board.test.ts`）

| # | 行 | 用例 | 对应合同 |
|---|---|---|---|
| 1 | 762 | 结构契约：待办区是 open 的 `details`、排在四列之前且不在列里，计数等于待办总数；summary 点击不被卡片 / 列的开合托管接管；待办行不带 `card--row` | C-1 |
| 2 | 792 | 空态：计数 `0`、「没有待办的编组任务」、没有行 / 展开按钮 / 说明；在制与终态的编组任务不算待办；有过行之后再清空要收干净 | C-2 |
| 3 | 813 | 排序与内容：P0 / P1 / P2 依序；`data-priority`、chip 文案、标题与 `title`、时间（对 `taskBoardTimeLabel`）；两条按钮各一；未阻断未满 ⇒「可开工」 | C-3 |
| 4 | 846 | 被阻断：`data-blocked="true"`、状态 = `被阻断：缺 ${shortMissionId(B)}`（多依赖用「、」连接）、「确认」「撤掉」照渲染；B 行 `false`；说明行为空；被阻断行点「确认」照派命令 | C-4 |
| 5 | 873 | 在制已满：说明行 = `在制已满 2/2：就绪的单子排在上限之外，等在制的收尾`；pending 行状态同文且仍有「确认」；在制的不进待办；降回上限之内说明清空 | C-5 |
| 6 | 894 | 草稿：`草稿 · 未指派`，无「确认」有「撤掉」；优先级 草稿 > 被阻断 > 在制已满 | C-6 |
| 7 | 921 | 命令：点「确认」恰增一条 `mission.confirm`；点「撤掉」恰增一条 `mission.remove`；没有 `mission.cancel` / `project.exit` 等；面板不改本地相位；不触发信封重取；`data-mission-id` 缺失 / 空串不派；未知 `backlog-*` 不派 | C-7 |
| 8 | 959 | 折叠：10 条不折叠；11 条 ⇒ 10 行 + 「展开全部（11）」；点开 ⇒ 11 行、按钮消失；同状态再推仍 11 行；改一条优先级 ⇒ 回到 10 行且提到 P0 的那条露出 | C-8 |
| 9 | 995 | 闸门：实例上给 `innerHTML` setter 打桩计数；签名没变（`notices` 多一条）⇒ 0 次；改优先级 ⇒ 1 次 | C-9 |
| 10 | 1017 | 转义：标题含 `<script>` / `<img onerror>` / 引号 / `&` ⇒ 不生成元素，`title` 与 `aria-label` 是原文；短码里的 `<b>` 也只是文本 | C-10 |
| 11 | 1042 | 样式约束：17 条 `.backlog` 规则体与整段追加文本都不含 `#hex`、`z-index`；P0 = danger、P1 = warn；用到的 11+ 个 `--srf-*` 都在 `tokens-default.css` 有定义；追加位置在 `.empty` 之后 | C-11 |
| 12 | 1079 | 重连：摘下再挂回 ⇒ chrome 重建后待办区按当前快照重画（计数与行都在）、展开态保留；重连后闸门照常 | 合同外（见偏差 3） |

---

## 三、验收命令与真实输出（末轮，20:03:43Z–20:04:26Z，钉住运行时下）

```
node: v23.11.1  npm: 10.9.2
[1] npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/task-board-catalog-backlog.test.ts src/hud/__tests__/mission-confirm.test.ts src/architecture --runInBand
    EXIT=0 — PASS 7 个套件（architecture-laws / task-engine-boundary / lint-waivers / task-board / task-board-real-data / mission-confirm / task-board-catalog-backlog）
    Test Suites: 7 passed, 7 total   Tests: 117 passed, 117 total   Time: 7.594 s
    （改动前基线同一命令：7 suites / 105 tests 全绿 ⇒ 本单净增 12 条）
[2] npm run typecheck && npm run typecheck:app && npm run typecheck:tests
    EXIT=0 — `error TS` 0 行
[3] npx eslint --max-warnings 0 src/hud/panels/task-board.ts
    EXIT=0 — 输出 0 字节
[4] git diff --check
    EXIT=0（暂存后再跑 `git diff --cached --check`，含新建的报告，结果见提交步骤）
```

探针轮（同一批命令 + eslint，`NODE_OPTIONS="-r …probe.cjs"`，20:05:13Z–20:05:55Z）：jest exit 0（117 / 117）、typecheck exit 0、eslint exit 0；28 个 node 进程全部 v23.11.1。

### 变异抽检（`/tmp/…_mutate.cjs`，逐个改坏源码 → 只跑 K2 的 describe → 恢复 → 逐字节比对）

22 处变异：**21 杀、1 存活、0 编译失败**。校准：M01（`render()` 不调 `renderBacklog`）11 条红，脚本读数正常。

- 杀死：不调 `renderBacklog`（11 红）·「确认」不看 phase ·「撤掉」派成 `mission.cancel` ·「确认」派成 reject（2 红）· 去掉重连重画 · 在制已满压过被阻断 · 标题不转义 · 去掉闸门（3 红）· 展开后仍折叠（2 红）· 展开文案不带总数 · 去掉空 id 守卫 · `data-blocked` 写死 false（2 红）· 计数只数 pending（2 红）· 空态文案改掉 · 不写在制已满说明（2 红）· 签名变了不复位展开态 · 草稿不优先 · P1 chip 改 danger · 待办区挪到四列之后 · 折叠少画一行（2 红）· 展开不记展开态（2 红）。
- 存活 M16：删掉分流后的 `return`（40 / 40 仍绿）。**等价变异**，不是用例没咬住：`backlog-*` 动作往下走时 `action === 'refresh'` 为假，进 `runAction(action, '', button)`，而它开头 `card('')` 必为 null 即返回。用例 7 盯的三个可观测量（派出命令、`port.list` 调用数、行）在变异前后一致。`return` 按合同保留，不为凑红改实现。
- 跑完 `cmp` 源码与变异前副本：一致（exit 0）。

### 施工中红过的验收命令

- `npx jest src/hud/__tests__/task-board.test.ts` 首跑 exit 1：`Test suite failed to run`，`error TS2339: Property 'comparePosition' does not exist on type 'HTMLDetailsElement' / 'Element'`。原因：合同写的 `comparePosition` 在 DOM 里不存在。修法：用例 1 改用 `compareDocumentPosition`。修后 40 / 40 绿。
- 其余三条（typecheck、eslint、`git diff --check`）施工中没红过。

---

## 四、偏差与自裁（留给父会话裁决）

1. **import 多追加 3 个名字**（:23–31）。合同只点名 3 个；但合同正文要求时间用 `taskBoardTimeLabel(row.createdAt)`，而它原本没被 `task-board.ts` import ⇒ 必须加；另加 `type MissionBacklogModel` / `type MissionBacklogRow` 作行渲染纯函数的入参类型。都并进既有 import，`import/no-duplicates` 不会红。
2. **行渲染拆成两个模块级纯函数**（`backlogStatusText` / `renderBacklogRow`，:176–197）。合同写「新增两个私有方法」——类上确实只新增了这两个；行模板与状态说明照本文件既有手法放模块级（同 `renderFacts` / `renderEvaluation`：入参是模型、不碰 `this`）。没导出，只经组件用例测。
3. **`renderChrome()` 末尾多一行**（:631）`if (this._backlogSignature !== null) this.paintBacklog();`，合同没写。原因：`connectedCallback` 每次重连都会 `renderChrome()` 重建 chrome，节点全部换新；签名闸门只认状态，重连时状态没变 ⇒ 闸门直接返回 ⇒ **待办区一片空白**（计数 0、既没有行也没有空态文案），四列却照常重画。没修时用例 12 红（变异 M05 同一处被杀）。修法没选「把签名置空」：那会让 `renderBacklog` 把重连当成「待办集合变了」而折回用户刚点开的「展开全部」，违背合同自己写的「待办集合变了才重新折叠」。
4. **用例比合同多出的断言面**（只加不放宽）：状态说明的优先级（草稿 > 被阻断 > 在制已满）；`data-mission-id` 缺失 / 空串与未知 `backlog-*` 都不派命令；样式用到的每个 `--srf-*` 必须在 `tokens-default.css` 里有定义（防 `--srf-warning` 这类拼错）；重连用例（第 12 条）。
5. **测试顶部那一条 import 比合同多一个 `shortMissionId`**：合同要求期望值用它算，但它不在合同给的 import 清单里。同理，读 token 文件用的 `node:fs` 是在用例内 `require` 的（合同限定顶部只能追加那一条 import）。
6. 结构契约用 `compareDocumentPosition` 而不是合同写的 `comparePosition`（见「施工中红过」）。
7. 样式块最前面加了一行注释（合同允许补注释）；17 条规则逐字照抄，没改义。
8. **P2 / P3 的优先级 chip 没有单独配色**：合同 CSS 只给了 P0 / P1 两档，我照写了。合同同时点名了 `--srf-accent` / `--srf-success` 两个没用上的 token，像是要四档配色但 CSS 没落到纸面 —— 我没擅自补，列进下面的 A/B 清单第 4 条请裁决。

---

## 五、留给父会话真实浏览器 A/B 的清单

本单没做真实浏览器渲染（合同划给父会话）；下面的尺寸全是手算，不是测量。jsdom 不做布局，折叠 / 省略号 / 溢出一律没量过。

1. **1400 与 640 两档宽度不溢出**：重点看 320px 面板（手算：行内宽约 274px，优先级 chip ≈ 27px + 时间 ≈ 98px + 间距 8px ⇒ 标题列约 140px ≈ 11–12 个汉字）。
2. **长标题省略号**：`.goal` 的 ellipsis 在 `minmax(0, 1fr)` 轨道里是否生效；悬浮 `title` 是否出全文。
3. **状态说明过长（缺多个依赖）**：第 2 行的 `status` 跨第 1–2 列，会不会把第 1 列（`auto`）撑宽、把标题挤扁 —— **这是我最没把握的一处**（跨列项会参与 `auto` 轨道的尺寸计算）。
4. **优先级 chip 配色是否可辨**：P0 danger / P1 warn 可辨；**P2 与 P3 同为 muted，只靠文字区分**。要不要补 P2 = accent（见偏差 8）。
5. **10 行两行式会不会把四列挤太远**：手算每行约 50px，10 行加间距约 550–580px，再加说明行。合同模板是默认 `open`，首屏基本看不到四列 —— 要不要默认折叠或把阈值降到 5。
6. **summary 没有展开 / 折叠箭头**（`::-webkit-details-marker` 被隐藏，与四列一致）：用户看不出这块能收起。
7. **说明行为空时** `.backlog-note` 仍留着 2px 上内边距（空 div），看是不是一条细缝。
8. **两种空态长得不一样**：待办区的 `.backlog-empty` 左对齐纯文字，四列的 `.empty` 是居中虚线框；看要不要统一。
9. **点「确认」「撤掉」没有本地反馈**：行要等下一份快照才变；core 拒绝时回 Notice，看 Notice 出现前那一下像不像「没反应」。
10. **reduced-motion**：本单没加任何 transition / animation，不需要额外降级；请确认与四列开合的表现一致。

---

## 六、未验证项

- 真实浏览器像素效果（上面 10 条）：未验证，合同划给父会话并交强视觉模型看图。本报告不含任何视觉评审结论。
- 全量 Jest：没跑（合同：父会话负责）。
- 测试文件的 ESLint：本仓 ignore 了 `**/__tests__/**`（实跑报 `File ignored because of a matching ignore pattern`），测试文件只过了 `typecheck:tests`。
- `npm run typecheck` 会先 `build:task-engine`，产物写在 worktree 自己的 `packages/task-engine/dist`（git-ignored，`git status` 不显示）；没写主检出。
