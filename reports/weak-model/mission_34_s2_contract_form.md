# 交付报告 · mission_34 S2 · Agent 面板：派任务改合同式 + 上下文开关写人话 + 编组行「取消选择」悬停说明

- **执行者**：筑衡（OpenClaw 通道 worker）· 任务 `task_1796739400801_15`（worktree 目录名；`dispatch-specs/mission-34-s2-assign.json` 里是同一个号）
- **自报模型标识**：`newapi/glm-5.4`（取自运行时上下文 Current model identity）
- **运行时**：`node v23.11.1` / `npm 10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，实测输出原样）
- **分支 / 基线**：`autopilot/mission-34-s2-contract-form`，分支起点 `b62a4a1d`。开工时 `origin/master` = `b62a4a1d`（无漂移）。**施工期间 master 前进到 `04c442bf`**：`git log --oneline b62a4a1d..origin/master` 共 4 个提交，`git diff --stat b62a4a1d..origin/master` 只新增 `reports/weak-model/closeout-mission_1796618059913_144.md` 与 `closeout-mission_1796734319579_4.md` 两份报告，**没碰写范围内任何文件**；分支起点是 `origin/master` 的祖先，合并无冲突。未 rebase、未改基线。A/B 的 A 侧按合同取 `git archive origin/master`（= `04c442bf`，其中写范围内的源码与 `b62a4a1d` 逐字节相同）。
- **时间戳（系统 `date -u`，UTC；耗时一律以 Stratix 时间戳为准）**：第一条命令 `2026-12-08T14:17:00Z`；A/B 取证收场 `14:29:42Z`；最终验收轮 `START 14:33:04Z` → `END 14:34:49Z`；提交前最后一次读数 `14:35:02Z`
- **轮数**：初派第 1 轮；一次通过率：待父会话复核
- **禁止动作**：未 push / 未开 PR / 未 merge / rebase / amend，未写主检出；未引入任何依赖；`.long-run-agent/` 未动

---

## 0. 偏差与需父会话裁决（先看这里）

1. **说明行「开」的措辞与派单建议不同**（按合同「与源码不符就改成准确的」）。派单写「每次对话或派任务时，自动附上战场现状…」；源码是对话**只在首发**附一次、续发只发原文（`src/app/services/chat-service.ts:29`「首发」定义；`session.sessionId === null` 才拼块，`:722`），任务每次执行附一次（`src/app/services/task-service.ts:1268`）。「每次对话…时」容易被读成每条消息都附，改成：**「对话开头或每次派任务时，自动附一次战场现状（它的档案、同场角色、近期任务、最近话题，合计最多 4000 字）。设置里的全局开关关掉时不附。」** 其余三个事实核对无误：四节内容与「与」关系见 `src/app/services/stratix-context.ts` 文件头，上限 `:51`（`STRATIX_CONTEXT_MAX_CHARS = 4000`，含包裹标签），全局开关由设置屏写入（`src/hud/screens/settings-screen.ts:168`）。4000 在 hud 侧是字面量（hud 不许 import app），注释写明两处同步。
2. **合同三栏落在模式切换按钮正下方、承接人列表之上**（派单「模式切换按钮之下」的字面落位）：标题 → 模式切换 → 目标 / 位置 / 交付 → 交给谁 → 派发 / 取消。
3. **`openTaskForm` 开表单时也清空三栏、并把焦点落到「目标」**（`src/hud/panels/agent-panel.ts:713`、`:730`）：派单只写了 `closeTaskForm` 的清理口径；原代码开表单时本就清 `task-input` 并聚焦它，按同一口径对齐（单任务模式下 `task-input` 已隐藏，聚焦它会落空）。
4. **`setFormMode` 的早退分支现在也收口显隐**（`src/hud/panels/agent-panel.ts:863`）：`closeTaskForm` 直接把模式复位成 single、不经过 `setFormMode`，不在早退分支里收口的话「流水线会话 → 取消 → 再开」会残留上一轮显隐（开发中「输入框按模式互斥」用例变红两次：一次是我把 `hidden` 写反，一次是这个顺序问题；都被用例抓住后修正）。副作用：顺手修掉一个既有小毛病 —— 以前流水线会话关掉再开单任务时，文本框占位文案还停在「流水线议题…」。流水线模式下的行为与文案一字未动。
5. **既有单任务派发用例的输入从 `task-input` 换成 `task-goal`、prompt 期望值改成合同三段**（§3 逐条），测试标题没改。`typeIssue`（`src/hud/__tests__/agent-panel.test.ts:129`）在本文件没有调用点，仍按合同把选择器改成 `task-goal`。
6. **改前基线只跑了三个目标测试文件（98/98 绿）**，没跑全量 jest 与三向 typecheck 的改前基线（35 分钟预算）。全量 jest 的跳过项（1 套件 / 19 条，web_search / httpbin / browser-tool 类）不在写范围内，本次 diff 没有新增 skip / todo。
7. **A/B 图我没有做过视觉判断**：本轮模型不支持看图（`read` PNG 返回 `Current model does not support images`）。图是真浏览器截图，几何有探针读数（§5），「好不好看」请父会话真看图。
8. **队列摘要会带出 `# `**：合同 prompt 以「# 目标」开头，队列列表的 40 字摘要（`truncateTaskSummary`）原样显示它。合同没提摘要，我没动（写范围内能改，但属于合同外行为）；要改是一行的事，请裁决。
9. **观测（未处理）**：表单块高度 366.8 → 488.5（+121.7px）；1440×900 视口下详情 + 表单合计 914.9px，「派发」按钮在未滚动时落到首屏下沿之外（滚一下可达，见 §5 几何）。

---

## 1. 改动文件清单

| 文件 | 改了什么 |
|---|---|
| `src/hud/panels/agent-catalog.ts` | 新增 `ContractTaskInput`（`:565`）、`buildContractTaskPrompt`（`:581`）、两条默认句常量（`:552`、`:556`，不导出）、`CONTEXT_NOTE_ON`（`:604`）、`CONTEXT_NOTE_OFF`（`:608`） |
| `src/hud/panels/agent-panel.ts` | 文件头 `@since`（`:37`）；皮肤：`.contract-fields` / `.contract-field` / `.contract-label` / `.contract-tag` / `.contract-input` / `.context-note`（`:470`–`:476`，只引用既有 `--srf-*` 变量），`.contract-input` 并进 `.task-input` 的四组选择器；模板合同块（`:527`–`:538`），`task-input` 初始 `hidden`；快捷提交 `submitOnModifierEnter`（`:672`，三栏同绑 `:682`）；`openTaskForm` 清三栏 + 聚焦目标（`:709`、`:713`、`:730`）；`contractFields` / `clearContractFields`（`:734`、`:739`）；`resolveSubmitState` 单任务分支（`:774`、`:776`）；`submitTaskForm` 按模式取 prompt（`:805`、`:807`）；`closeTaskForm` 清三栏（`:836`）；`syncFormInputVisibility`（`:846`，`issue.hidden = !pipelineMode` 在 `:854`）；`setFormMode`（`:863`）；说明行 `contextNote`（`:1152`）；编组行 `title`（`:1274`），详情区按钮（`:1175`）不加 |
| `src/hud/__tests__/agent-panel.test.ts` | §3；新增 3 条用例（`:377`、`:657`、`:691`）；小工具 `contractPrompt`（`:100`）、`goalOf`（`:535`）、`typeContract`（`:539`）、`contractValues`（`:547`）、`goalOfPanel`（`:1224`）、`contextNoteOf`（`:1246`） |
| `src/hud/__tests__/agent-panel-pipeline.test.ts` | `:246` 的 title 断言改新文案；新增 1 条「输入框按模式互斥」（`:197`） |
| `src/hud/__tests__/agent-catalog.test.ts` | 新增 2 个 describe 共 5 条（`:711`、`:756`） |
| `reports/ui-ab/agent-panel-s2/`（新，3.09MB） | `ab-fixture.mjs` / `ab-dev.mjs` / `ab-capture.mjs` / `ab-run.sh`、拼图 `ab-*.png` ×8、`capture/` 面板元素裁图 16 张 + 几何 JSON 2 份（整屏原图 16 张留在 `/tmp/m34s2-capture`，不进 git） |
| `reports/weak-model/mission_34_s2_contract_form.md`（新） | 本报告 |

未引入任何依赖；`src/core/`、`src/app/`、`src/world/`、`package.json` 等禁改路径未动。

---

## 2. 逐条回答

### ⑤ 合同式派单（只改单任务模式）

- **A. 纯函数**（`src/hud/panels/agent-catalog.ts:581`）：三段固定 `# <goal>` / `## 位置` / `## 交付`；三栏都 `trim`；goal 为空返回空串；未填用合同原句、不改写。单测钉了字面输出（`:711` 起 4 条），不拿被测函数自证。
- **B. 表单**：`[data-role="contract-fields"]` 三个 `textarea`，`maxlength` 4000 / 2000 / 4000，`rows` 2 / 1 / 2，标签带「必填 / 选填」小字（`src/hud/panels/agent-panel.ts:527`–`:538`）；挂在外壳里，草稿不随 body 重建丢（既有「无关广播不冲掉草稿」用例经 `goalOf` 仍绿）。`task-input` 只留给流水线模式，显隐在 `syncFormInputVisibility` 收口，默认显示三栏。`resolveSubmitState` 单任务只看 `task-goal`，空则禁用并写「先写目标：要它做成什么（空目标派不出去）」（`:776`）。`submitTaskForm` 单任务用 `buildContractTaskPrompt`，空串不发；流水线仍用 `task-input`。Ctrl/Cmd+Enter 在三栏里同样直接派发（`:682`）。派发 / 取消后三栏一并清空（`:836`）。
- **长度**：三栏 `maxlength` 之和 10000 + 段名开销 18，远小于 `MAX_TASK_PROMPT_LEN = 20_000`（`src/core/types.ts:126`），core 守门不会被触发。
- **流水线模式**：预设 / 自定义两站、候选人卡片、排队提示的行为与文案一字未动；`agent-panel-pipeline.test.ts` 既有用例除 `:246` 外未改。

### ⑥ 上下文开关写人话

- 两句常量在 `src/hud/panels/agent-catalog.ts:604`、`:608`；措辞核对与改动理由见 §0.1。
- 说明行 `<p class="context-note" data-role="context-note">` 渲染在 `.actions`（含「上下文」按钮）下方，与按钮**同一条件**（`detail.growth`）显示，弱化字色 `--srf-text-muted`，可换行（`overflow-wrap: anywhere`）。按钮文字、`data-action`、`data-enabled`、点击行为未动（既有「点击 → 取反派发」用例断言未改）。

### ⑦ 编组行「取消选择」悬停说明

- `renderRow` 的按钮加 `title="从当前选择里去掉这个单位"`（`src/hud/panels/agent-panel.ts:1274`）；详情区按钮（`:1175`）不加。

---

## 3. 既有断言逐条（其余断言未动；没有放宽、skip 或删除）

`src/hud/__tests__/agent-panel.test.ts`：

| 用例（行号） | 改了什么 |
|---|---|
| 小工具 `typeIssue`（`:129`） | 选择器 `task-input` → `task-goal`（本文件无调用点） |
| 小工具 `goalOf`（原 `inputOf`，`:535`）、`goalOfPanel`（原 `inputOfPanel`，`:1224`） | 选择器改 `task-goal`，随语义改名；它们的断言原样 |
| 「打开 → textarea 可见且聚焦；提交 → task.assign…」（`:564`） | 期望 prompt `'写一份周报并同步到知识库'` → `buildContractTaskPrompt({ goal, location: '知识库仓库 / docs/weekly', delivery: '周报落库并回链接' })`；另加字面断言与三栏清空断言 |
| 「取消 → 不发命令，表单关闭且草稿清空」（`:606`） | 既有断言未动；多写位置 / 交付两栏草稿并断言三栏都清空 |
| 「Ctrl+Enter 在 textarea 里直接派发」（`:638`） | 期望 prompt `'快捷键派发'` → `contractPrompt('快捷键派发')` |
| 「自动提交：推荐人 ≠ 表单角色…」（`:1084`） | 期望 prompt `'侦察北门'` → `contractPrompt('侦察北门')`，`targetCharacterId: 'c-trin'` 断言未动 |
| 「手动指定：点候选人卡切换选中…」（`:1099`） | 期望 prompt `'手动派给 Neo'` → `contractPrompt('手动派给 Neo')` |
| 「无已绑定角色：空态提示 + 提交退 038 行为」（`:1207`） | 期望 prompt `'老路径'` → `contractPrompt('老路径')` |
| 「关联角色的单位渲染开关钮…」（`:1249`） | 既有两条「上下文：开 / 关」断言保留；补 3 条：开时说明行 = `CONTEXT_NOTE_ON`、关时 = `CONTEXT_NOTE_OFF`、无角色单位说明行不渲染；标题加了「与说明行」 |
| 「点击 → character.contextEnabled.update 取反派发」（`:1270`） | 命令断言未动；补 1 条：广播关掉后说明行 = `CONTEXT_NOTE_OFF` |

`src/hud/__tests__/agent-panel-pipeline.test.ts`：「派发可用态跟内容走…」里 `:246` 的 `toContain('先写一句要它做什么')` → `toContain('先写目标：要它做成什么')`；下一行 `.not.toContain('流水线议题')` 未动。

**新增用例 9 条**（三文件合计 98 → 107）：目录纯函数 4 条（三栏全填 / 只填目标含「只缺一栏」/ 空目标返回空串 / 首尾空白裁剪）、说明行常量 1 条、表单输入按模式互斥 1 条（含「流水线会话 → 取消 → 再开」）、三个合同输入框 Ctrl/Cmd+Enter 1 条、单任务派发可用态只看目标 1 条、编组行 `title` 1 条（详情按钮 `title` 仍为 null）。

**变异抽检（提交前做完，7 处全部被杀，源码已按字节恢复，`sha256sum` 前后一致）**：

| 变异 | 结果 |
|---|---|
| M1 去掉空目标守门 | 红 1 条（目录「空目标 → 空串」） |
| M2 位置栏不 `trim` | 红 2 条（目录「裁掉首尾空白」+ 面板「打开 → …提交」） |
| M3 可用态改读位置栏 | 红 4 条 |
| M4 关表单不清三栏 | 红 3 条（提交 / 取消 / 切换单位收起） |
| M5 编组行 `title` 改字 | 红 1 条 |
| M6 提交时丢掉位置栏 | 红 2 条 |
| M7 说明行恒为「开」 | 红 2 条 |

施工中红过的验收：目标 jest 红过两轮（§0.4 的两处实现错），修正后全绿；其余命令一次绿。M4 / M7 第一轮变异脚本没改上 / 改法不精确（perl 把 `${…}` 当变量），按技能纪律重做后才计入。

---

## 4. 验收（最后一次代码改动之后按派单顺序重跑；只抄这一轮）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0 | `error TS` 计数 0 |
| `npx jest src/hud/__tests__/agent-panel.test.ts src/hud/__tests__/agent-panel-pipeline.test.ts src/hud/__tests__/agent-catalog.test.ts --runInBand` | 0 | `Test Suites: 3 passed, 3 total` / `Tests: 107 passed, 107 total`（改前基线 98） |
| `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total` / `Tests: 31 passed, 31 total` |
| `npx jest --maxWorkers=4`（跑前 `nproc` = 20，`load average: 2.49, 2.38, 1.65`） | 0 | `Test Suites: 1 skipped, 529 passed, 529 of 530 total` / `Tests: 19 skipped, 8594 passed, 8613 total` / `Time: 61.798 s` |
| `git diff --check` | 0 | 无输出；暂存后另跑 `git diff --cached --check`（未跟踪文件要暂存后才查得到）退出码 0，暂存的 36 个文件全在写范围内 |

另跑：`npx eslint src/hud/panels/agent-panel.ts src/hud/panels/agent-catalog.ts` 退出码 0。

---

## 5. A/B 证据

夹具照抄 `reports/ui-ab/agent-panel/ab-*.mjs`（同一个 world-sync 假服务、同一份数据、同两条镜头：1440×900 与 640×1200，scale 2），只多认一条命令 `character.contextEnabled.update`（取证要看「关」时的说明行）。一键复现：`reports/ui-ab/agent-panel-s2/ab-run.sh <基线检出> <候选检出> <输出目录>`。本轮两侧 `EXIT_before=0` / `EXIT_after=0`，`pageerror` / `console.error` 两侧均为 0，收场后三个端口（7871–7873）无残留监听。

交互路径两版逐字相同：编组态（量行 `title`）→ 点「查看详情」→ 详情展开 → 点「派任务」→ 表单（空）→ 打同一段草稿 → 表单（已填写）→ 取消表单、点「上下文：开」→ 详情（上下文关）。

**几何读数**（`capture/ab-capture-{before,after}.json`；`scrollWidth/clientWidth`，单位 CSS px）：

| 状态 | 镜头 | A（基线） | B（候选） |
|---|---|---|---|
| `.panel` | 1440 / 640 | 318/318、638/638 | 318/318、638/638（全程无横向溢出） |
| 表单块 | 1440 | 292/292，高 366.8 | 292/292，高 488.5 |
| 表单块 | 640 | 612/612，高 366.8 | 612/612，高 488.5 |
| `task-input` 可见性 | 两档 | `display: block`，268×60.4 / 588×60.4 | `display: none`，0×0 |
| 合同三栏可见性 | 两档 | 元素不存在 | `contract-fields` `display: grid`，268×182.2 / 588×182.2；目标 43.6 高、位置 26.8、交付 43.6（三栏宽度都等于内容区宽） |
| 派发按钮（空表单） | 两档 | 禁用，title「先写一句要它做什么（空指令派不出去）」 | 禁用，title「先写目标：要它做成什么（空目标派不出去）」 |
| 派发按钮（已填写） | 两档 | 可用 | 可用 |
| 说明行（开） | 1440 | 不存在；按钮「上下文：开」 | 294×46.2 = **3 行**，全文 = `CONTEXT_NOTE_ON` |
| 说明行（开） | 640 | 不存在 | 614×30.8 = 2 行 |
| 说明行（关） | 两档 | 不存在；按钮「上下文：关」 | 1 行（294×15.4），全文 = `CONTEXT_NOTE_OFF` |
| 侧栏总高（详情态） | 1440 | 364.1 | 418.3（+54.2 = 3 行说明） |
| 编组行「取消选择」`title` | 两档 | `[null, null, null]` | 三行都是「从当前选择里去掉这个单位」 |
| 详情区「取消选择」`title` | 两档 | `null` | `null`（未加） |
| 溢出元素（`scrollWidth > clientWidth + 1`） | 全部 20 次量测 | 0 | 0 |

说明：1440 视口下面板在右栏只有 **318px**，这才是「300~360px 窄栏」那一档；640 视口下面板反而占满 638px。两档都量了。

**左右拼图**（`reports/ui-ab/agent-panel-s2/`，左 A 右 B，`/home/hotjp/Work/stratix-docs/scripts/ab-stitch.py` 生成）：

| 图 | 尺寸 | 证明什么 |
|---|---|---|
| `ab-wide-form.png` | 1272×1064 | 1440 派任务表单（单任务，空）：A 只有一个文本框；B 是「目标（必填）/ 位置（选填）/ 交付（选填）」三栏，`task-input` 不见，按钮禁用原因换了人话 |
| `ab-wide-form-filled.png` | 1272×1064 | 同上，打完同一段草稿：B 三栏各自成段、不溢出；两侧「派发」都变可用 |
| `ab-wide-detail.png` | 1376×924 | 1440 详情展开（上下文：开）：B 按钮下方多 3 行说明；A 只有一个没有解释的按钮 |
| `ab-wide-detail-off.png` | 1376×862 | 1440 点按钮切到「关」：B 说明行换成一句「只发你写的内容…」；按钮与点击行为两侧一致 |
| `ab-narrow-form.png` | 2552×1064 | 640 派任务表单（空），同上 |
| `ab-narrow-form-filled.png` | 2552×1064 | 640 已填写，同上 |
| `ab-narrow-detail.png` | 2560×860 | 640 详情展开：说明行 2 行 |
| `ab-narrow-detail-off.png` | 2560×828 | 640 上下文关 |

`capture/` 里是对应的 16 张面板元素裁图（未拼、无标注）。**图我没有肉眼看过（§0.7）。**

---

## 6. 已知限制 / 未验证项

- 视觉评审未做（模型不支持看图），见 §0.7。
- 改前全量基线缺（§0.6）：全量 jest 的通过数 8594 没有改前对照；能对照的是三个目标文件 98 → 107（+9 恰等于新增用例数）与架构测试 31/31。
- 队列摘要带 `# `（§0.8）、表单变高后首屏下沿（§0.9）两项未处理，待裁决。
- 合同 prompt 真派给 worker 之后承接角色读起来顺不顺，没有端到端验证（本单写范围到 hud 为止）。
- Stratix 侧时间戳与一次通过率：以父会话复核为准。
