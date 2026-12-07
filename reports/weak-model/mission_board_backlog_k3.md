# mission_1796649463041_3 K3 执行报告 —— 待办行限高内滚 +「展开全部」移出滚动盒

**任务**：P0 —— 任务看板看不见待办：增加「待办（编组任务）」区。
本单是 **K3（收口）**：待办行限高 240px 内滚，「展开全部（N）」按钮挪到滚动盒下方。K1 / K2 的东西只读复用，只动合同点名的 K2 行。

## 执行事实

| 项 | 值 |
|---|---|
| 执行者 | 验潮（openclaw 通道 worker） |
| 模型标识 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796675517396_10/worktree` |
| 分支 | `autopilot/mission-board-backlog-k3-cap`（没 `checkout -b`，没 push / PR / merge / rebase / amend） |
| 基线核对 | HEAD `aab44dac`（message 含 K2）= 派单写的基线；`git diff aab44dac..HEAD --stat` 空 |
| 基线漂移 | 本地 `origin/master` = `91d6e94d` = merge-base，`git log aab44dac..origin/master` 空 ⇒ 相对本地引用零漂移。只读试合并 `git merge-tree --write-tree --name-only origin/master HEAD` ⇒ 树 `3031ded2ec00`、无冲突、exit 0。master 上两个写范围文件最后的改动都是 `6746c935`，没碰到写范围，合并树没另跑。**没有 fetch**（仓库多个 worker 共用，技能也没要求）：`refs/remotes/origin/master` 最后更新于 `17:54:22Z`，远端此后有没有前进**未知** |
| 运行时 | 仓库钉 node `23.11.1`。每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`；实跑 `node -v` = **v23.11.1**、`npm -v` = **10.9.2**（exec 默认 node 是 v24.22.1，没用它）。没用 `mise exec --`。末轮验收外面包了 `NODE_OPTIONS="-r /tmp/k3_10_probe.cjs"`：**28 个 node 子进程全部自报 v23.11.1**，execPath 均为 `…/mise/installs/node/23.11.1/bin/node`（入口：npm-cli 9、tsc 9、write-dist-manifest 3、`node -e` 3、npx 2、jest 1、eslint 1） |
| 开工时间（UTC） | `2026-12-07T20:32:14Z` |
| 末轮验收起止（UTC） | `2026-12-07T20:42:16Z` → `2026-12-07T20:42:59Z`。末次代码改动落在 `20:39:42Z`–`20:40:06Z` 之间；之后只做了变异抽检（每次恢复后 sha256 都是 `92d3e116…`）和写报告 |
| 报告取时（UTC） | `2026-12-07T20:43:20Z` |
| 轮数 | 首轮；质量返修轮数 **0** |
| 一次通过率 | **待父会话复核** |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有写范围内的 3 个文件） |
| 既有断言改动 | **1 条**，合同 D.1 点名的那一条：`expect(backlogRules).toHaveLength(17)` → `19`。测试文件 +64 / −1，删的只有这一行，其余全是追加 |
| 施工中红过的验收命令 | **无**：四条验收首跑即绿。红只出现在变异抽检里（故意的，见第四节） |
| 人工介入次数 | **0** |

---

## 一、改了什么

### `src/hud/panels/task-board.ts`（+14 / −4）

七个 hunk 全在 K2 自己的行上（476–494、604–622、635）；`.empty` 及之前的既有规则一个字符没动。

- **A 模板**（第 635 行）：`<details class="backlog">` 内、`backlog-rows` 之后加 `<div class="backlog-foot" data-role="backlog-foot"></div>`。
- **B `paintBacklog()`**
  - 第 476–477 行：多取 `foot`，四个节点任一缺失就返回。
  - 第 482 行：`model.total === 0` 分支写 `foot.innerHTML = ''`。
  - 第 493–494 行：`rows.innerHTML` 只写行；`foot.innerHTML = expand`（折叠时是那个「展开全部（N）」按钮，HTML 与 K2 第 487 行一字不差，否则 `''`）。
  - 签名闸门（`renderBacklog`）、展开态、说明行、按钮分流没动。点击委托本来就绑在 shadow root 上（`closest('button[data-action]')`），按钮挪进 foot 照样可点，委托没改。
- **C 样式**
  - 第 605 行：`.backlog-rows { …; max-height: 240px; overflow: auto; }`
  - 第 607 行：新增 `.backlog-note:empty { display: none; }`
  - 第 621–622 行：删 `.backlog-expand { justify-self: start; }`，原位换成 `.backlog-foot { padding: 0 var(--srf-spacing-xs) var(--srf-spacing-xs); }` 与 `.backlog-foot:empty { display: none; }`
  - 规则数 17 → **19**；没有裸颜色值、裸 z-index，没有新造 token。
  - 另加了两条注释（第 491–492、604、620 行），逻辑无变化。

### `src/hud/__tests__/task-board.test.ts`（+64 / −1）

七个 hunk 全在末尾的 K2 describe 里（第 713 行起）。

- 夹具：新增 `boxOf()`（714）、`footOf()`（720）两个取节点的函数。
- 空态用例：`expectEmpty()` 里追加 `foot.innerHTML === ''`（814）；末尾追加「有过展开按钮之后再清空」三步（825–829）。
- 折叠用例：`expect(expand).not.toBeNull()` 之后追加 4 条（994–997：按钮不在 `backlog-rows` 里、父元素是 `backlog-foot`、盒的子元素恰好 10）；点开之后追加 `foot.innerHTML === ''`（1002）。
- 新用例「展开全部按钮不在滚动盒里」（1019–1045）。
- 样式约束用例：`17` → `19`（1108）；追加 `.backlog-rows` 规则体含 `max-height: 240px` 与 `overflow: auto`（1110–1114）、`.backlog-foot:empty` / `.backlog-foot` 内边距 / `.backlog-note:empty` 三条字面断言（1116–1118）、不再含 `.backlog-expand {`（1119）。

## 二、用例清单（K2 / K3 describe 共 13 条，全绿）

1. 结构契约：待办区是 open 的 details、排在四列之前且不在列里，计数等于待办总数
2. 空态：没有 pending / draft 时计数 0、写「没有待办的编组任务」、没有行 / 展开按钮 / 说明 —— **K3 追加**：foot 为空；有过展开按钮之后再清空，foot 也收干净
3. 排序与内容：P0 / P1 / P2 依序，每行带优先级、标题、时间与「确认」「撤掉」
4. 被阻断：行标 data-blocked、状态写「被阻断：缺 <前置短码>」
5. 在制已满：说明行写「在制已满 2/2」
6. 草稿：状态写「草稿 · 未指派」
7. 命令：点「确认」只派 mission.confirm，点「撤掉」只派 mission.remove
8. 折叠：11 条只画 10 行 +「展开全部（11）」 —— **K3 追加**：按钮的父元素是 `backlog-foot`、不在 `backlog-rows` 里；盒的子元素恰好 10；点开后 foot 为空
9. **K3 新增**：展开全部按钮不在滚动盒里 —— 盒里恰好 10 行、没有第 11 个节点；foot 里恰好一个「展开全部（11）」；点开 ⇒ 11 行、foot 为空；再推一次 ⇒ 仍 11 行
10. 闸门：签名没变的快照不重写 backlog-rows
11. 转义：标题里的 `<script>` 不会变成元素
12. 样式约束：规则数 19；`.backlog-rows` 含 `max-height: 240px` 与 `overflow: auto`；`.backlog-foot:empty` / `.backlog-foot` 内边距 / `.backlog-note:empty` 字面断言；不含 `.backlog-expand {`；没有裸颜色与 z-index；token 都有定义
13. 重连：chrome 重建后待办区按当前快照重画，展开态保留

## 三、验收命令与真实输出（末轮，`20:42:16Z` → `20:42:59Z`）

同一条 `env` 下的 `node -v` = `v23.11.1`，`npm -v` = `10.9.2`。

| # | 命令 | 结果 |
|---|---|---|
| 1 | `npx jest src/hud/__tests__/task-board.test.ts src/hud/__tests__/task-board-real-data.test.ts src/hud/__tests__/task-board-catalog-backlog.test.ts src/hud/__tests__/mission-confirm.test.ts src/architecture --runInBand` | **exit 0**。`Test Suites: 7 passed, 7 total`；`Tests: 118 passed, 118 total`；`Time: 7.679 s`。七套件：task-board、task-board-real-data、task-board-catalog-backlog、mission-confirm、architecture-laws（五条铁律未豁免违规均为 0）、task-engine-boundary、lint-waivers |
| 2 | `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | **exit 0**（整条链）。三条脚本各跑一次 `build:task-engine` + `tsc --noEmit`；日志里 `error TS` 0 处 |
| 3 | `npx eslint --max-warnings 0 src/hud/panels/task-board.ts` | **exit 0**，输出 0 字节（只列了源码文件） |
| 4 | `git diff --check` | **exit 0**，输出 0 字节 |

## 四、验证：变异抽检

做法：`cp` 源码到 `/tmp/k3_src.bak` → `perl -0pi` 改坏**一处** → 跑 K2 / K3 describe → `cp` 还原 → `cmp` 确认逐字节恢复。脚本与日志都在 `/tmp`（`/tmp/k3_mut_batch.sh`、`/tmp/k3_mut_*.log`、`/tmp/k3_02_mut_batchB.log`、`/tmp/k3_03_mut_batchC.log`），不在 worktree。每次恢复后 sha256 都是 `92d3e116…`。

13 处单点变异，最终 **13 杀 / 0 存活**。过程中抓到两处真存活并补了断言：

| 变异 | 改坏的一处 | 谁咬住 |
|---|---|---|
| M0（校准） | 源码整份换回基线 `aab44dac` | 空态、折叠、新用例、样式约束（4 红）—— 证明解析没读错 |
| M1 | 空态分支删掉 `foot.innerHTML = ''` | **补断言前存活**（13 条全绿）：空态用例里 foot 从没装过按钮，这条清理是空转的 → 追加「有过展开按钮之后再清空」后杀死（空态） |
| M2 | 按钮又拼回 `rows.innerHTML` | 折叠、新用例 |
| M3 | `foot.innerHTML` 永远写 `''` | 空态、折叠、新用例、重连 |
| M4 | 折叠 / 展开写反 | 空态、折叠、新用例、重连 |
| M5 | 展开后不清旧按钮 | 折叠、新用例 |
| M6 | `.backlog-rows` 去掉 `max-height: 240px` | 样式约束 |
| M7 | `.backlog-rows` 去掉 `overflow: auto` | 样式约束 |
| M8 | 删 `.backlog-foot:empty` 规则 | 样式约束 |
| M9 | 删 `.backlog-note:empty` 规则 | 样式约束 |
| M10 | 模板里 foot 挪到 rows 上方 | 新用例 |
| M11 | 模板里删掉 foot | 13 条里 12 条红 |
| M12 | `.backlog-foot` 内边距改成 `0` | **补断言前存活**：没有任何断言碰它 → 样式约束追加字面断言后杀死 |
| M13 | 取 foot 的选择器拼成 `backlog-footx` | 13 条里 12 条红 |

抽检自身出过三次错，都如实记下、没拿来凑数：

- M6 / M7 首次定义写的是 `s/ max-height: 240px;//`，`perl` 命中了文件里**第一处**同名句子 —— 第 585 行既有的 `.detail pre, .files` 规则，不是第 605 行的 `.backlog-rows`。那一次报「存活」是变异打偏，不说明断言强弱。重定义为锚定 `.backlog-rows {` 后复跑，两条都杀死（行尾证据：去掉的分别是 `max-height: 240px;` 与 `overflow: auto;`）。
- M13 首次定义把 `']'` 的顺序写反，脚本报「未生效，不算存活」；改正后杀死。
- 顺带的一个事实：M6 / M7 打偏时改坏的是第 585 行既有规则，13 条照样全绿 —— 本 describe 不看那条规则，与本单无关，没动它。

## 五、偏差与自裁

1. **技能读晚了**（流程偏差）。工作区约定「动手前先读 `stratix-worker-dispatch`」，我是改完代码、跑完首轮验收（约 `20:36Z`）才读的。读完按 12 步对账补齐：基线漂移核对与试合并、逐处变异抽检、子进程版本探针、末次改动后按顺序重跑全部验收、`git diff --cached --check`。**没补的**：技能第 7 步建议的「动手前先跑一遍验收留基线」—— 合同没要求，且四条验收全程没红过，没有需要归因的红。
2. **超出合同 D 字面追加的断言**（都在 K2 describe 内、都是追加，请父会话裁决）：
   - 空态用例末尾追加「有过展开按钮之后再清空」三步（825–829）。合同 D.3 的字面断言对合同 B.2 的清空是空转的，变异 M1 证实。
   - 样式约束追加两条合同没点名的字面断言：`.backlog-note:empty { display: none; }`（对应合同 C 第二条，否则没人验）、`.backlog-foot` 的内边距（变异 M12 证实原本没人咬）。
   - 新用例里追加两条模板位置断言：foot 在 `details.backlog` 内、排在 `backlog-rows` 之后（对应合同 A，否则合同 A 没人验）。
   - 夹具区新增 `boxOf()` / `footOf()`。合同 D 没提夹具；取不到节点时抛明确错误，比 `null.innerHTML` 的 TypeError 好认。
3. **源码里加了两条注释**（第 491–492、604、620 行），合同没要求；逻辑一个字符没动。
4. **漂移核对没有 fetch**，结论只相对本地 `origin/master`（`17:54:22Z` 更新）成立。合并树干净、master 没碰写范围文件，所以没在合并树上另跑验收。
5. 合同 D.2 写「不是 `[data-role="backlog-rows"]`」，实现成 `closest('[data-role="backlog-rows"]')` 为 null 加 `parentElement` 的 `data-role` 为 `backlog-foot` 两条。

## 六、没验证的（留给父会话）

- **像素效果**：jsdom 不算布局，`max-height: 240px` / `overflow: auto` / `:empty` 只验了字符串，没验渲染。四列起点是否落到板顶 +400px 以内、盒内是否真的滚，要真机复量。
- **盒内滚动条占宽**：限高后 10 行在盒内滚，滚动条会吃掉 320px 面板里的一截宽度，两行式待办行的标题省略是否还好看，要看真机。
- **foot 里按钮的基线留白**：`.backlog-foot` 是块容器，按钮按行内排，按钮下方会多出基线到行底的一小截，实际占高要量。
- **展开后的观感**：点「展开全部」后行数变多但盒仍限高 240px，要在盒内滚着看 —— 这是合同的设计，提一句免得当成缺陷。
