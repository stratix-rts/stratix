# 发版验收 R2 · Agent 面板合同式派单 + 上下文说明 · 新版专用实例真机实跑

- 任务号：`mission_1796745850693_1`（取自派单标题；`world-snapshot.json` 命中 1 次）。编组任务 `mission_1796734106314_1`；worktree 目录名 `task_1796747521293_10`（时间戳与任务号不同，原样记录）。
- 角色：筑衡。模型标识：`newapi/glm-5.4`（运行时上下文 Current model identity）。
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`）。
- 时间：开工 `2026-12-08T16:32:07Z`；取证脚本第二轮 `2026-12-08T16:50Z` 前后；报告落盘约 `16:53Z`。
- 取证脚本：`/tmp/rels2_verify.mjs`（sha256 `60ba513f545e3d7689ec30337b14634a43541dbcb8814ea83bfe28425c511e15`，不入库）；完整读数 `/tmp/rels2_result2.json`，日志 `/tmp/rels2_3.log`。
- 基线：`origin/master` = `a722a291`，与派单基线一致，无漂移。本地 `master` 引用是 `c2ae86bd`（落后 527、领先 0），没动。

## 结论

| 条目 | 结论 |
| --- | --- |
| 1 服务版本 | PASS |
| 2 修复在运行实例里 | PASS |
| 3 ① 打开 | PASS |
| 3 ② 选中关联角色的单位 | PASS |
| 3 ③ 开态说明行 | PASS（语义）；字面判据不符，单列在「偏差与未验证项」1 |
| 3 ③ 关态说明行 | 真机未验证（单列在 2） |
| 3 ④ 表单三栏 / 旧单框 / 派发禁用 | PASS |
| 3 ⑤ 填目标后可派发、取消 | PASS |
| 3 ⑥ 横向溢出 | PASS（1440 与 640 各 0 / 0） |
| 3 ⑦ 编组行 title | PASS |
| 3 ⑧ 还原选择集 | PASS |
| 4 偏差 | 无「代码已合并但运行实例没有」的迹象，无 FAIL |

## 1. 服务版本

```
$ curl -s http://127.0.0.1:7724/health
{"status":"ok","timestamp":1796747527424,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"a722a291312a90dacc93fe8c9f3d067bdc921b21","startedAt":1796741598860,...}
```

`commit` 以 `a722a291312a90dacc93fe8c9f3d067bdc921b21` 开头。`16:51Z` 复读一次，commit 不变、`status: ok`。

## 2. 修复在运行实例里

```
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor e25ea75332a312aefde0bedeb9e2739371a91c64 HEAD && echo contains-fix
contains-fix
```

同一判定对服务提交也跑了一次：`merge-base --is-ancestor e25ea753… a722a291…` → `contains-fix-at-service-commit`。
另一条独立证据：运行实例里的说明行文字与 `a722a291` 源码常量逐字相等（见 3③）。

## 3. 表单与说明（真机）

playwright + `/usr/bin/chromium`（headless，`--no-sandbox`），两个镜头：1440×900、640×1200。面板是 Shadow DOM，选择器都在 `strat-agent-panel.shadowRoot` 里读。

**① 打开**：两个镜头都是 `panelHost=true`、`canvas=true`（`#battlefield canvas` 存在）、`lobby=false`、`data-rts-overview="false"`。首屏就是战场，没点「进入」，也没摘全景属性。

**② 选中**：`ws://127.0.0.1:7724/ws/world-sync`，`hello{protocolVersion:3, clientId:"release-verify-s2"}` → `snapshot`。

| 镜头 | 快照 seq | 单位数 / 带 characterId | 原选择集 `state.selection.unitIds` | 选中单位 | `command.ack` | 读回 |
| --- | --- | --- | --- | --- | --- | --- |
| 1440×900 | 64 | 18 / 18 | `[]` | `unit_character_1796478825287_2`（拾薪，`character_1796478825287_2`） | `ok:true, seq:64` | seq 65 → `[unit_character_1796478825287_2]` |
| 640×1200 | 69 | 18 / 18 | `[]` | 同上 | `ok:true, seq:69` | seq 70 → `[unit_character_1796478825287_2]` |

没点画布。

**③ 详情区**（两个镜头读数一致）

- `button[data-action="context-toggle"]`：文字「上下文：开」，`data-enabled="1"`，`data-character="character_1796478825287_2"`，可见。尺寸 78×27，位置 (137, 324.8) / (125, 356.3)。
- `[data-role="context-note"]`：存在 1 个，非空（69 字），可见。文字：
  > 对话开头或每次派任务时，自动附一次战场现状（它的档案、同场角色、近期任务、最近话题，合计最多 4000 字）。设置里的全局开关关掉时不附。

  尺寸 294×46.2 @ (25, 359.8) / 614×30.8 @ (13, 391.3)。
- 与源码常量 `CONTEXT_NOTE_ON`（`src/hud/panels/agent-catalog.ts:604`）逐字相等：两个镜头都是 `True`。
- 判据：语义读法（「自动附…战场现状」）成立；派单写的字面「自动附上战场现状」不成立（实际是「自动附一次战场现状」）。见「偏差与未验证项」1。

**④ 派任务表单（单任务模式）**：真点击 `button[data-action="task-open"]`（playwright 定位器点击，命中检查通过）。

| 元素 | 1440×900 | 640×1200 | 判定 |
| --- | --- | --- | --- |
| `[data-role="task-goal"]` | 可见，268×43.6 @ (38, 502.7) | 可见，588×43.6 @ (26, 518.8) | 在 |
| `[data-role="task-location"]` | 可见，268×26.8 @ (38, 571.7) | 可见，588×26.8 @ (26, 587.8) | 在 |
| `[data-role="task-delivery"]` | 可见，268×43.6 @ (38, 623.9) | 可见，588×43.6 @ (26, 640) | 在 |
| 旧单框 `[data-role="task-input"]` | `hidden=true`、`offsetParent===null`、`display:none`、0×0 | 同左 | 不可见 |
| `button[data-action="task-submit"]` | `disabled=true`，`title` =「先写目标：要它做成什么（空目标派不出去）」 | 同左 | 禁用且含「先写目标」 |

三栏标签读数：`["目标必填","位置选填","交付选填"]`。「可见」的口径：`hidden` 属性没开、`display` 不是 `none`、`visibility` 不是 `hidden`、矩形面积大于 0、`offsetParent` 不为 `null`。

**⑤ 填目标 → 取消**

- 往目标框写入「验收探针，不派发」（playwright `fill`，走真实输入事件）。读回 `task-goal.value` =「验收探针，不派发」。
- `button[data-action="task-submit"]`：`disabled=false`，`title` 属性已移除。两个镜头一致。
- **没点「派发」**，也没按 Enter。
- 真点击 `button[data-action="task-cancel"]`：`task-form.hidden` 变回 `true`，`task-goal.value` 变回空串（草稿清空）。

**⑥ 面板内横向溢出**（口径：面板 shadowRoot 内全部元素，含嵌套 shadow root；跳过 `display:none`；`scrollWidth > clientWidth` 的元素里，`text-overflow` 含 `ellipsis` 的归「省略号截断」，其余归「溢出」）

| 镜头 | 状态 | 溢出元素 | 省略号截断元素 |
| --- | --- | --- | --- |
| 1440×900 | 详情态 ③ | 0 | 0 |
| 1440×900 | 表单态 ④ | 0 | 0 |
| 640×1200 | 详情态 ③ | 0 | 0 |
| 640×1200 | 表单态 ④ | 0 | 0 |

面板本体 `.panel` 四种状态都是 `scrollWidth === clientWidth`（318 / 318，638 / 638）。

**⑦ 编组行 title**：`unit.select` `mode:"set"` 选中三个单位 `["unit_character_1796478825287_2","unit_character_1796478825289_3","unit_character_1796484736671_1"]`，`ack ok`（seq 65 / 70），读回 seq 66 / 71 一致，面板渲染 3 行。

- 编组列表每行「取消选择」：3 颗的 `title` 都是「从当前选择里去掉这个单位」（两个镜头一致）。
- 详情区那颗（单选详情态里 `[data-role="detail"] button[data-action="remove"]`）：文字「取消选择」，`title` 为 `null`（没有该属性）。
- 编组态面板里没有行外的「取消选择」按钮（3 颗全在 `.row` 里）。

**⑧ 还原**：把 ② 记下的 `[]` 用 `mode:"set"` 发回去。

| 镜头 | 发出 | `command.ack` | 读回 |
| --- | --- | --- | --- |
| 1440×900 | `unitIds: []` | `ok:true, seq:66` | seq 67 → `[]` |
| 640×1200 | `unitIds: []` | `ok:true, seq:71` | seq 72 → `[]` |

收尾另开一条新连接读一次：seq 73，`unitIds: []`，与开工时的原值一致。连接已关。

**pageerror**：两个镜头都是 0 条；`console.error` 0 条；world-sync `error` 帧 0 条。

## 4. 偏差

无「代码已合并但运行实例没有」的迹象：三栏在、旧单框不可见、说明行在、空目标时派发禁用。没有 FAIL 项。

## 偏差与未验证项

1. **③ 开态的字面判据与已合并文案不一致。** 派单写「开 = 含『自动附上战场现状』」；`a722a291` 的常量（`src/hud/panels/agent-catalog.ts:605`）和运行实例读数都是「自动附**一次**战场现状」。`includes('自动附上战场现状')` = `false`，`/自动附.{0,6}战场现状/` = `true`。运行实例与源码逐字相同，所以这不是运行实例缺修复，是派单用词和实现的措辞不同。我按语义判 PASS；要不要按字面算 FAIL，请父会话裁决。
2. **③ 关态文案真机未验证。** 没点上下文开关：点击会发 `character.contextEnabled.update`，改的是真实角色的状态，本单只看表单。想只读挑一个已是关态的角色，但 world-sync 快照里 `state.characters[*].contextEnabled` 18 条全是 `undefined`，挑不出来。源码常量 `CONTEXT_NOTE_OFF`（`src/hud/panels/agent-catalog.ts:608`）含「只发你写的内容」，这是源码读数，不是运行实例读数。
3. **截图没做视觉判断。** 本通道模型不支持看图（`read` PNG 返回 "Current model does not support images"）。只做了几何核对：裁剪框坐标，加要点元素是否落在框内（四张全部为 `true`）。请父会话真看图。
4. **表单态面板比首屏高。** 表单打开后宿主高 1823.5（1440×900）/ 1774.5（640×1200），「派发 / 取消」按钮在 y≈1822 / 1838，落在 900 / 1200 高的首屏之外，要滚动才够得着（真点击「取消」时 playwright 自动滚到了）。合同没把这条列为判据，只记读数，不下结论。
5. **用时超出 20 分钟预算。** 脚本跑了两轮：第一轮写到 `/tmp` 试跑，发现两处脚本问题后修了重跑 —— 读回判定在状态静止时等不到新快照会超时；截图没核对要点元素是否在裁剪框内。第一轮的读数没进本报告，报告只抄第二轮。
6. **第 2 条的命令是在任务 worktree 里跑的**（HEAD = `a722a291`，与服务提交相同），之后补跑了派单原样针对主检出的命令，结果相同。两次都是只读。

## 截图

`reports/ui-ab/2026-12-08/release-agent-panel-s2-r2/`，只截面板宿主元素（裁剪框 = 宿主矩形 ∩ 视口），合计 774,162 B（≤ 2MB）。

| 文件 | 字节 | 裁剪框 | 框内核对 |
| --- | --- | --- | --- |
| `wide-1440x900-detail.png` | 121,254 | 320×366.9 @ (12, 52) | 说明行、上下文按钮、派任务按钮都在框内 |
| `wide-1440x900-form.png` | 161,194 | 320×900 @ (12, 0) | 模式切换、目标 / 位置 / 交付三栏都在框内 |
| `narrow-640x1200-detail.png` | 134,353 | 640×317.9 @ (0, 117) | 同第一行 |
| `narrow-640x1200-form.png` | 357,361 | 640×1200 @ (0, 0) | 同第二行 |

## 源码落点核对（a722a291）

- `button[data-action="task-open"]`：`src/hud/panels/agent-panel.ts:1143`
- `button[data-action="context-toggle"]`：`src/hud/panels/agent-panel.ts:1149`
- `[data-role="context-note"]`：`src/hud/panels/agent-panel.ts:1153`
- `[data-role="task-goal"]` / `task-location` / `task-delivery`：`src/hud/panels/agent-panel.ts:530` / `:534` / `:538`
- `[data-role="task-input"]`：`src/hud/panels/agent-panel.ts:552`
- `button[data-action="task-submit"]` / `task-cancel`：`src/hud/panels/agent-panel.ts:559` / `:560`
- 禁用理由「先写目标…」：`src/hud/panels/agent-panel.ts:776`
- 详情区「取消选择」（无 title）：`src/hud/panels/agent-panel.ts:1175`
- 编组行「取消选择」title：`src/hud/panels/agent-panel.ts:1274`
- `CONTEXT_NOTE_ON` / `CONTEXT_NOTE_OFF`：`src/hud/panels/agent-catalog.ts:604` / `:608`

一次通过率：待父会话复核。本轮是本单第 1 轮（同名上一单 23:04 判失败，原因不在本单范围，没查）。
