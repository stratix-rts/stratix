# 派任务表单送进可视区 · R2 返修：候选人列表限高 + 按钮条吸底 · 施工报告（mission_1796740696927_17 · task_1796754681905_12）

开工时在任务 worktree 里执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的输出：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796754681905_12/worktree
autopilot/mission-agent-task-form-reveal-r2
```

- 自报模型标识：`newapi/glm-5.4`（读自运行时上下文的 Current model identity）。
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）。
- `git log --oneline -4`（开工时）：

  ```
  bbd4be39 docs(report): 派任务表单送进可视区的施工报告（mission_1796740696927_17）
  5636611c chore(stratix): WIP task_1796751736600_12
  635f325c Merge pull request #167 from stratix-rts/autopilot/mission-session-drawer-visibility
  b62a4082 fix(hud): 会话面板展开历史抽屉后把抽屉送进可视区
  ```

  基线确认：`5636611c` 在分支上，没动；本轮的提交叠在它上面。**开工时 HEAD 是 `bbd4be39`，不是 `5636611c`** —— 两者差一个提交，只装上一轮的报告（`reports/weak-model/mission_agent_task_form_reveal.md`，151 行，无代码无证据）。与派单「基线就是 5636611c」差这一层，如实记下。本文件被本轮报告整篇替换，上一轮的报告原文用 `git show bbd4be39:reports/weak-model/mission_agent_task_form_reveal.md` 取。
- master 漂移：`origin/master` = `1363a9c3`（上一轮 A 侧是 `23cbfa00`；`23cbfa00..origin/master` 3 个提交，`git diff --stat 23cbfa00 origin/master -- src/hud` 为空）。未 rebase、未改基线、未 push。
- 耗时以 Stratix 时间戳为准。旁证只留我自己的 `date` 读数：开工首个读数 `2026-12-09 02:31:30 CST`，最终取证收尾 `02:48:06`，验收最后一条跑完 `02:53:04`。

## 0. 先看这三条

1. **1440×900 下，两套夹具 × 三种模式，「派发 / 取消」全部在视口内且中心点命中。** 17 个在档角色（18 张候选人卡）的单任务表单 1388.5px → **645.5px**（左栏可视高 657px），派发 / 取消 1400.9–1427.9（视口外）→ 660.9–687.9（命中）。自定义流水线表单仍比左栏高，按钮条吸底：派发 / 取消 879.1–906.1（出视口）→ 674–701（命中）。读数见第 5 节。
2. **640×1200 × 17 个角色，按钮还是点不到，原因换了。** 限高之后表单整块进了视口（498.2–1143.8），按钮 1095.8–1122.8 也在视口内，但这一条位置被 `strat-minimap` 盖住，中心点落空；取证脚本真鼠标点「取消」落在小地图上，表单没关（读数里记了 `swallowed: true`）。这是窄屏版式的叠层问题，写范围里改不了，**没修**，线索见第 8 节，请父会话裁决。
3. **拼图没做视觉判断。** `read` 拼图时通道返回「当前模型不支持看图」。几何全是真浏览器量的，图本身请父会话真看（与派单第 4 节第 2 条一致）。

## 1. 上一轮已做 / 本轮补做

上一轮（task_1796751736600_12，提交 `5636611c`）已有、本轮没重做、只读懂：`revealTaskForm()` 及三处调用点、`src/hud/__tests__/agent-panel.test.ts` 的 8 条用例、夹具与取证脚本四个、两套读数里的 A 侧。

本轮补做：

| 文件 | 改了什么 |
|---|---|
| `src/hud/panels/agent-panel.ts` | `.assignee-list { max-height: 328px; overflow-y: auto; }`（`:402`，带注释）；`.task-form-actions { position: sticky; bottom: 0; padding-bottom: var(--srf-spacing-sm); background: var(--srf-panel); }`（`:459` 起，带注释）。只引用既有 `--srf-*` token，没有硬编码颜色。 |
| `src/hud/__tests__/agent-panel.test.ts` | 新增 describe「派任务表单：候选人列表限高 + 按钮条吸底」（`:1493`）共 1 条用例（`:1509`）：读 shadowRoot 里 `<style>` 的文本，断言两条独立规则接线；另钉 `bottom: 0`、背景是 `var(--srf-…)`、`.task-form[hidden] { display: none }`。既有 55 条一字未动。 |
| `reports/ui-ab/agent-panel-task-form/ab-capture.mjs` | 取消那一步多一个兜底（`:335`–`:355`）：真鼠标点了表单却没关上 ⇒ 记 `swallowed: true` 并程序化点击收场。A 侧行为不变（按钮出视口照旧走原来的兜底）。 |
| `reports/ui-ab/agent-panel-task-form/ab-montage.sh` | 新增：拼图脚本（上一轮的拼图没有留脚本）。左 A 右 B，各带一条顶部标注条。 |
| `reports/ui-ab/agent-panel-task-form/` | 拼图重出两张 + 新增一张；侧栏裁图 4 张重出；B 侧读数两份重出；A 侧读数两份删除。目录合计 2.1MB（≤ 5MB）。 |

没动的：`.hud-rail-left` 及其它左栏样式、`revealTaskForm()` 及其调用点、命令构造、状态；没引入新依赖。

## 2. 限高取值的测量依据

量的办法：上一轮 B 侧读数 JSON 定出量级，再用一个不进 git 的一次性探针（`/tmp/tf2_probe.mjs`，最终样式、1440×900、17 个在档角色）把表单逐个子块量到 0.1px。探针的窄屏镜头超时没量到，下面都是宽屏读数。

| 量到的数 | 值 | 来源 |
|---|---|---|
| 左栏可视高（1440×900） | 657px（rail `clientHeight`） | 读数 JSON |
| 表单里除列表以外的固定高度（单任务、统计已回） | **309.55px** = 标题 15.39 + 模式切换 27 + 三栏输入 182.16 + 按钮条 27 + 4 道 8px 间距 32 + 内边距 24 + 边框 2 | 探针（表单 `grid-template-rows: 15.39px 27px 182.16px 328px 35px`） |
| 候选人卡 | 高 55–60px（实测三档：55 / 56 / 60），间距 4px | 探针 |
| 17 个在档角色的列表自然高 | 1079px（18 张卡，`scrollHeight`） | 探针 |
| 按钮条吸底后多出的下内边距 | 8px（`--srf-spacing-sm`） | 探针（按钮条高 35 = 27 + 8） |

- 预算 = 657 −（309.55 + 8）= **339.45px**。上限只要 ≤ 339px，单任务模式下整张表单就落得进左栏可视高。
- 取 **328px**：约 5 张整卡 + 第 6 张露出半张上下（卡片 55–60px 一张，第 6 张具体露出多少取决于排在那一位的卡多高，没逐张量）。留 11.5px 余量给「预算是按这一套 token 算的」。
- 实测（B 侧读数）：17 角色 wide `formOpen` 表单 **645.5px**（63.3–708.9），比左栏可视高矮 11.5px，整块在栏内。
- 到了上限之后角色再多表单也不长：探针加到 18 个在档角色（19 张卡，`EXTRA_CHARACTERS=16`）表单仍是 645.5px（只在 `/tmp` 量过，没进 git）。
- 候选人 ≤ 5 个时列表不到上限：3 候选人夹具列表自然高 179px，卡片宽高与基线相同 —— 640×1200 下派发 / 取消 rect 与基线 B 逐项相同（946.8–973.8）；表单只比上一轮高 8px（按钮条下内边距）。

按钮条只加下内边距、没加上内边距，理由见第 7 节第 1 条。

## 3. 验收（最后一次代码改动之后按派单顺序各跑一遍）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | 无报错 |
| `npm run typecheck:app` | 0 | 无报错 |
| `npm run typecheck:tests` | 0 | 无报错 |
| `npx jest src/hud/__tests__/agent-panel.test.ts --runInBand` | 0 | `Tests: 56 passed, 56 total`（基线 55，+1 = 新增用例数） |
| `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total`，`Tests: 31 passed, 31 total` |
| `npx jest --maxWorkers=4` | 0 | 跑前 `nproc` = 20、load average 1.61；`Test Suites: 1 skipped, 529 passed, 529 of 530 total`，`Tests: 19 skipped, 8618 passed, 8637 total`，`Time: 65.975 s` |
| `git diff --check` | 0 | 无输出；暂存后又跑 `git diff --cached --check`，退出码 0 |

施工中红过的：没有产品代码报红。取证脚本 `ab-montage.sh` 头一跑因为我把函数参数位数写错（`$6` 未绑定）退出 1，改成 `$5` 后转绿。

## 4. 用例

新增 1 条（`src/hud/__tests__/agent-panel.test.ts:1509`）：`.assignee-list` 的独立规则含 `max-height: 328px` 与 `overflow-y: auto`；`.task-form-actions` 的独立规则含 `position: sticky`、`bottom: 0`、`background: var(--srf-…)`；`.task-form[hidden]` 的规则含 `display: none`。jsdom 量不了布局，这条只防接线被顺手删掉。基线 8 条保持全绿。

「只在表单打开时可见」靠的是表单自己的 `.task-form[hidden] { display: none; }`：按钮条在表单里面，表单收起时整块不渲染。读数里取消后 `formHidden = true`、派发 / 取消 rect 为 0×0（两套夹具 × 两视口）。

## 5. 判定表（全部照读数 JSON）

取证命令：`bash reports/ui-ab/agent-panel-task-form/ab-run.sh /tmp/tf2-base "$PWD" /tmp/tf2-cap3`，加档那套前面带 `EXTRA_CHARACTERS=15`（夹具自带的开关）。A 侧 = `git archive origin/master`（`1363a9c3`）。两套两侧四个退出码都是 0，页面错误 0。

「取消 rect」各状态都与派发同一行（y 与高相同），表里并成一格。

### 1440×900 · B 候选

| 夹具 | 场景 | form rect（高） | 派发 / 取消 rect | 派发在视口内 | 中心命中（派发 / 取消） | 目标 / 位置 / 交付在视口内 | 左栏 scrollTop（scrollHeight / clientHeight） |
|---|---|---|---|---|---|---|---|
| 3 候选人 | 单任务 · 打开后未滚动 | 212.3–708.9（496.5） | 660.9–687.9 | 是 | 命中 / 命中 | 是 · 是 · 是 | 253（923 / 657） |
| 3 候选人 | 单任务 · 2 秒后 | 212.3–708.9（496.5） | 660.9–687.9 | 是 | 命中 / 命中 | 是 · 是 · 是 | 253（923 / 657） |
| 3 候选人 | 预设流水线 | 134.3–709.1（574.8） | 661.1–688.1 | 是 | 命中 / 命中 | —（流水线模式不显示三栏） | 331（1001 / 657） |
| 3 候选人 | 自定义流水线 | 134.3–919.1（784.8，比栏高） | 674–701 | 是（吸底） | 命中 / 命中 | — | 331（1211 / 657） |
| 3 候选人 | 取消后 | 表单收起、详情在 | — | — | — | — | 0（657 / 657） |
| 3 候选人 | 广播后 | 同上 | — | — | — | — | 0 → 0（seq 9，重画检出） |
| 17 角色 | 单任务 · 打开后未滚动 | **63.3–708.9（645.5）** | **660.9–687.9** | 是 | 命中 / 命中 | 是 · 是 · 是 | 402（1072 / 657） |
| 17 角色 | 单任务 · 2 秒后 | 63.3–708.9（645.5） | 660.9–687.9 | 是 | 命中 / 命中 | 是 · 是 · 是 | 402（1072 / 657） |
| 17 角色 | 预设流水线 | 52.3–776.1（723.8，比栏高） | 674–701 | 是（吸底） | 命中 / 命中 | — | 413（1150 / 657） |
| 17 角色 | 自定义流水线 | 52.3–986.1（933.8） | 674–701 | 是（吸底） | 命中 / 命中 | — | 413（1360 / 657） |
| 17 角色 | 取消后 | 表单收起、详情在 | — | — | — | — | 0（657 / 657） |
| 17 角色 | 广播后 | 同上 | — | — | — | — | 0 → 0（seq 9，重画检出） |

- 左栏可视区是 52.1–709.1。「form 完整在左栏可视区内」两套都成立：212.3–708.9 与 63.3–708.9。
- 吸底的数对得上：按钮条下缘 = 左栏可视底 709.1，按钮 = 709.1 − 8 − 27 = 674–701。
- 切回单任务（表里没单列）：3 候选人 199.3–695.9、派发 647.9–674.9 命中、scrollTop 266；17 角色 52.3–697.9、649.9–676.9 命中、scrollTop 413。
- 取消全部是真鼠标点的（`mode: mouse`，没有走程序化兜底）。
- 「`scrollIntoView` 调用数不增」：真浏览器量的是滚动位不变；调用数由基线用例「取消 → 之后的状态广播不调用它」在 jsdom 里钉着，本轮没动它、仍然全绿。

### 640×1200 · B 候选（如实记录）

| 夹具 | 场景 | form rect（高） | 派发 / 取消 rect | 派发在视口内 | 中心命中（派发 / 取消） | 目标 / 位置 / 交付在视口内 | 左栏 scrollTop（scrollHeight / clientHeight） |
|---|---|---|---|---|---|---|---|
| 3 候选人 | 单任务 · 打开后未滚动 | 498.2–994.8（496.5） | 946.8–973.8 | 是 | 命中 / 命中 | 是 · 是 · 是 | 0（1268 / 1268） |
| 3 候选人 | 单任务 · 2 秒后 | 498.2–994.8（496.5） | 946.8–973.8 | 是 | 命中 / 命中 | 是 · 是 · 是 | 0（1268 / 1268） |
| 3 候选人 | 预设流水线 | 498.2–1073（574.8） | 1025–1052 | 是 | 命中 / 命中 | — | 0（1346 / 1346） |
| 3 候选人 | 自定义流水线 | 498.2–1283（784.8） | 1235–1262 | 否（出视口） | 落空 / 落空 | — | 0（1556 / 1556） |
| 3 候选人 | 取消后 | 表单收起、详情在（真鼠标） | — | — | — | — | 0（763 / 763） |
| 3 候选人 | 广播后 | 同上 | — | — | — | — | 0 → 0（seq 12，重画检出） |
| 17 角色 | 单任务 · 打开后未滚动 | 498.2–1143.8（645.5） | 1095.8–1122.8 | 是 | **落空 / 落空**（`strat-minimap` 盖住） | 是 · 是 · 是 | 0（1417 / 1417） |
| 17 角色 | 单任务 · 2 秒后 | 498.2–1143.8（645.5） | 1095.8–1122.8 | 是 | 落空 / 落空（同上） | 是 · 是 · 是 | 0（1417 / 1417） |
| 17 角色 | 预设流水线 | 498.2–1222（723.8） | 1174–1201 | 否（底边超出 1px） | 命中 / 命中（中心 y = 1187.5 在视口内） | — | 0（1495 / 1495） |
| 17 角色 | 自定义流水线 | 498.2–1432（933.8） | 1384–1411 | 否 | 落空 / 落空 | — | 0（1705 / 1705） |
| 17 角色 | 取消后 | 真鼠标点取消被吞（`swallowed: true`）→ 程序化点击后表单收起、详情在 | — | — | — | — | 0（763 / 763） |
| 17 角色 | 广播后 | 同上 | — | — | — | — | 0 → 0（seq 12，重画检出） |

- 3 候选人的四行与上一轮 B 侧逐项相同（按钮 rect 没变；表单只多 8px 下内边距），没有变差。
- 窄屏下左栏不是滚动容器（左栏 `clientHeight` 等于 `scrollHeight`），吸底条没有把按钮拉回视口（它贴的是哪一层没量）—— 自定义流水线照旧出视口，与派单第 4 节第 1 条一致，没为它改 `.hud-rail-left`。

### A 侧

本轮 A 侧重取了一遍（只在 `/tmp/tf2-cap3`、`/tmp/tf2-cap17`，没进 git），与上一轮提交 `5636611c` 里的 A 侧读数逐项比较：两套 × 两视口 × 10 个状态共 40 个状态，表单 / 派发 / 取消 rect 与左栏滚动读数 **不同 = 0**。所以仓内只留 B 侧读数，**A 侧读数见上一轮提交 `5636611c`**（`capture/ab-capture-before.json`、`capture/prodlike-17chars-ab-capture-before.json`，`git show 5636611c:<路径>` 可取）。关键几行：wide 单任务 3 候选人 465.3–953.9、派发 913.9–940.9 出视口；wide 17 角色 465.3–1853.9、派发 1813.9–1840.9 出视口；narrow 17 角色 498.2–1886.8、派发 1846.8–1873.8 出视口。

## 6. 截图与证据

都在 `reports/ui-ab/agent-panel-task-form/`，合计 2.1MB。

- `ab-wide-form.png`（1312×1370）：A 左 B 右，1440×900，3 候选人，点「派任务」后未滚动，整张左栏裁图。
- `ab-wide-form-17chars.png`（1312×1370，本轮新增）：A 左 B 右，1440×900，17 个在档角色，同状态。
- `ab-narrow-form.png`（2560×1260）：A 左 B 右，640×1200，3 候选人，同状态，裁到表单那一段。
- 侧栏裁图：`capture/{before,after}-{wide,narrow}-rail-form.png`（2×，3 候选人）。
- 读数：`capture/ab-capture-after.json`（3 候选人，B）、`capture/prodlike-17chars-ab-capture-after.json`（17 角色，B）。抓取时刻 2026-12-08T18:47:03Z 与 18:47:46Z（= 12-09 02:47 CST）。
- 拼图命令：`bash reports/ui-ab/agent-panel-task-form/ab-montage.sh <3 候选人原图目录> <17 角色原图目录> <输出目录> "<A 侧标注>" "<B 侧标注>"`。
- 整屏原图与日志只在 `/tmp/tf2-cap3`、`/tmp/tf2-cap17`，没进 git。

## 7. 偏差（原条款 → 做法 → 理由，请父会话裁决）

1. 原条款：「必要时加上下内边距让按钮不贴边」。做法：**只加下内边距 8px**。理由是量出来的：我先按上下各 8px 取证了一轮（读数摘要只在 `/tmp/tf2_12.log`，没进 git），上内边距会把没吸底时的按钮整体往下挪 8px，640×1200 × 3 候选人 × 预设流水线的按钮从 1025–1052（命中）变成 1033–1060（中心点被 `strat-minimap` 盖住、落空）—— 既有读数变差。去掉上内边距后这一行回到 1025–1052 命中。代价：吸底时内容滚到按钮上沿就被裁掉，中间没有留白；按钮离左栏底边有 8px。
2. 原条款：「用现成夹具，不新增镜头」。镜头没加；但 `ab-capture.mjs` 的取消那一步多了一个兜底（`swallowed`）。理由：640×1200 × 17 角色时取消按钮进了视口、真鼠标点得到位置却被小地图盖住，原脚本只在「按钮出视口」时才程序化收场，这一轮表单关不上，后面的取消后 / 广播后读数量不到。
3. 原条款：「基线是 `5636611c`」。它确实在分支上、没被动；但开工时 HEAD 是 `bbd4be39`（上一轮的报告提交，叠在它上面），本轮提交落在 `bbd4be39` 之后。
4. 原条款：「A 侧用 `git archive origin/master`，与上一轮同条件」。照做了，A = `1363a9c3`（上一轮是 `23cbfa00`）；两者 `src/hud` 无差异，A 侧读数逐项相同（见第 5 节）。
5. 原条款：「17 个角色」「专用实例名册就是 18 个角色」。夹具是 17 个在档角色，渲染出 18 张候选人卡（多出的那一张是什么我没查）。18 个在档角色（19 张卡）只用探针量过表单高度（仍是 645.5px），没走取证脚本。
6. 原条款：按钮条 `background: var(--srf-panel)`。照做了。表单自己的底色是 `--srf-panel-elevated`，所以吸底条在表单里是一条略不同的底色（与表单内输入框的底色同一个 token）—— 这是合同指定的 token，好不好看我没法判断，留给看图评审。

## 8. 已知限制 / 未验证项

- **640×1200 下左栏高度不受视口约束**（派单第 4 节第 1 条，不在本单范围）：左栏 `clientHeight` 1268 / 1417 / 1556 / 1705，都高于 `innerHeight` 1200，document `overflow: hidden`，超出的内容滚不到。本轮如实记录：3 候选人自定义流水线派发 1235–1262，出视口，与上一轮相同。
- **640×1200 × 17 个角色：按钮被 `strat-minimap` 盖住**（第 0 节第 2 条）。线索：小地图的上沿在 y ≈ 1038.5–1046.5 之间（预设流水线按钮中心 1038.5 命中、1046.5 落空，是两轮读数夹出来的，没直接量小地图）。按这套数算，把列表上限压到 220px 左右能把窄屏 17 角色的按钮抬到小地图上沿之上，**但没验证**，而且会牺牲宽屏的可见卡片数（约 3 张）—— 要不要这么做由父会话定，我没擅自改。
- 强模型看图评审由父会话补做（派单第 4 节第 2 条）。
- 选中的候选人忙碌时列表下方会多一行排队提示，表单会比 657px 高出一些，由吸底条兜住。夹具里首推候选人是空闲的，这一条**没量**。
- 滚动条：无头 Chromium 用的是悬浮滚动条（列表 `offsetWidth` = `clientWidth` = 268）。真实桌面若是经典滚动条会占掉一截宽度，卡片文案可能折行变高 —— 列表封顶，表单高度不变，但露头那张卡露出多少会变；没量。
- 328px 是按当前主题 token（字号、行高、间距）量的；换主题或调 token 之后要重量。
- 一次通过率：待父会话复核。

---

## R3. 窄屏下候选人列表上限再压一档（mission_1796740696927_17 · R3 · task_1796756445301_18）

开工时在任务 worktree 里执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的输出：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796756445301_18/worktree
autopilot/mission-agent-task-form-reveal-r3
```

- 自报模型标识：`newapi/glm-5.4`（读自运行时上下文的 Current model identity）。
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）。
- `git log --oneline -3`（开工时）：

  ```
  a53feded docs(report): 派任务表单候选人列表限高 + 按钮条吸底的施工报告（mission_1796740696927_17 · R2）
  3a8e0720 fix(hud): 派任务表单候选人列表限高内滚 + 按钮条吸底（mission_1796740696927_17 · R2）
  bbd4be39 docs(report): 派任务表单送进可视区的施工报告（mission_1796740696927_17）
  ```

- 任务号：派单与 worktree 目录名都是 `task_1796756445301_18`；数据目录的 `world-snapshot.json` 里有 `mission_1796740696927_17`（`phase: running`），但查不到这个任务号（`grep -c -F 'task_1796756445301'` = 0）—— 任务号**未在真源里核实**，照派单原样用。
- master 漂移：开工时 `origin/master` = `c5190d11`，提交前再读是 `d91a397c`（多 3 个提交，限流熔断持久化；`src/hud` 与 `reports/ui-ab` 下无文件变动）。基线 `a53feded` 还没进 master（`git merge-base --is-ancestor a53feded origin/master` 退出码 1），merge-base = `635f325c`；`git diff --name-only 635f325c origin/master -- <写范围四项>` 两次读都是空（master 没碰写范围内的文件）。`git merge-tree --write-tree --name-only origin/master HEAD`（HEAD = `a53feded`）对 `c5190d11`、`d91a397c` 都是退出码 0、无冲突。未 rebase、未改基线、未 push。
- 耗时以 Stratix 时间戳为准。旁证只留我自己的 `date` 读数：首个读数 `2026-12-09 03:06:23 CST`（基线验收开跑），最终验收收尾 `03:19:16`，之后写报告、提交。**比派单的 20 分钟目标长**，多在哪见 R3.7 第 4 条。

### R3.0 先看这三条

1. **目标达成：640×1200 × 17 个在档角色，单任务模式「派发 / 取消」中心点 y = 991.3（目标 ≤ 1010），`hit: true`。** 列表上限在 ≤700px 下从 328px 压到 **210px**（`src/hud/panels/agent-panel.ts:408`）。真鼠标点「取消」点得下去、表单关得上（读数里不再有 `swallowed`）。1440×900 两套夹具、640×1200 × 3 候选人的读数与 R2 逐项相同。第 0 节第 2 条、第 8 节最后一条（被小地图盖住）到此解决。
2. **变差了一处，请父会话裁决：同一夹具（640×1200 × 17 角色）的预设流水线模式，按钮从 1174–1201（中心 1187.5，命中）挪到 1056–1083（中心 1069.5），落进 `strat-minimap` 盖住的那一条（小地图矩形 y 1042–1184），`hit: false`。** R2 时它是因为位置更低（中心 1187.5 > 1184）才刚好躲开小地图下沿。合同只点了单任务模式、只给了四个候选 N，我照合同取 N，没为这一条另开规则。选项见 R3.6 第 1 条。
3. **拼图没做视觉判断。** `read` 拼图时通道返回「当前模型不支持看图」。几何全是真浏览器量的，图本身请父会话真看。

### R3.1 改了什么

| 文件 | 改了什么 |
|---|---|
| `src/hud/panels/agent-panel.ts` | `:408` 新增 `@media (max-width: 700px) { .assignee-list { max-height: 210px; } }`，紧跟 `:402` 的 `.assignee-list { max-height: 328px; overflow-y: auto; }`；`:403`–`:407` 是注释（为什么窄屏要更矮）。宽屏规则没动。 |
| `src/hud/__tests__/agent-panel.test.ts` | 既有 56 条一条没动，也没新增用例。R2 那条样式接线用例（`:1518`）末尾追加断言（`:1542`–`:1546`）：媒体查询块内部必须有 `.assignee-list` 的 `max-height: 210px`。为了切出媒体查询块，把取 `<style>` 文本的几行提成 `cssText`（`:1501`），新增 `mediaBody`（`:1512`）。 |
| `reports/ui-ab/agent-panel-task-form/ab-montage.sh` | 新增 17 角色窄屏拼图（`:41` 起，裁到图底）；`:21` 加 `mkdir -p "$OUT"`；窄屏裁剪坐标的注释改成量到的数（`:4`–`:8`）。裁剪框没变。 |
| `reports/ui-ab/agent-panel-task-form/ab-narrow-form.png` | 重出（2560×1260，293,607 B）：A 左 = R2 `a53feded`，B 右 = 本轮，3 候选人。两侧原图逐像素相同（`magick compare -metric AE` = 0）。 |
| `reports/ui-ab/agent-panel-task-form/ab-narrow-form-17chars.png` | 新增（2560×1352，341,117 B）：同条件，裁到视口底，小地图与按钮同框。 |
| `capture/ab-capture-after.json`、`capture/prodlike-17chars-ab-capture-after.json` | 整份重取（B 侧，两视口）。抓取时刻 2026-12-08T19:17:59Z（= 12-09 03:17:59 CST）。 |
| `capture/*-narrow-rail-form.png` | 3 候选人 before / after 两张重出；17 角色 before / after 两张新增（都是 1280×2172）。宽屏四张没动。 |

- 目录合计 3.0MB（3,040,056 字节，≤ 5MB）。宽屏两张拼图（`ab-wide-form.png`、`ab-wide-form-17chars.png`）没重出，仍是 R2 的。
- 没动的：`.hud-rail-left`、小地图与任务板的样式、`revealTaskForm()` 及调用点、`ab-capture.mjs` / `ab-fixture.mjs` / `ab-run.sh`；没引入新依赖。

### R3.2 N 的测量表

量法：四个 N 各起一份 `git archive HEAD` 的 `/tmp` 副本（只往副本里插那一条规则），各配一个 17 个在档角色的夹具（`EXTRA_CHARACTERS=15`）和一个 dev server，用现成的 `ab-capture.mjs` 各跑一遍。夹具、镜头、交互路径一字没改。副本与日志只在 `/tmp/tf3-sweep`，没进 git。

镜头 640×1200 × 17 个在档角色，单任务模式，打开后未滚动（`formOpen`；等满 2 秒的 `formOpen2s` 读数与之相同）：

| N | 表单 rect（高） | 派发 / 取消 rect | 按钮中心 y | 中心命中 | 目标（y ≤ 1010） |
|---|---|---|---|---|---|
| 328（现状） | 498.2–1143.8（645.5） | 1095.8–1122.8 | 1109.3 | 落空（`strat-minimap`） | 否 |
| 260 | 498.2–1075.8（577.5） | 1027.8–1054.8 | 1041.3 | 落空（`strat-minimap`） | 否 |
| 230 | 498.2–1045.8（547.5） | 997.8–1024.8 | 1011.3 | 命中 | 否（超 1.3px） |
| **210（最终）** | 498.2–1025.8（527.5） | 977.8–1004.8 | **991.3** | 命中 | **是** |

- N = 328 的读数与 R2 仓内读数相同（498.2–1143.8、1095.8–1122.8）—— 扫描本身没跑偏。
- 四个点落在一条线上：中心 y = 781.3 + N（表单其余部分不动，列表封顶后表单高 = 317.5 + N）。
- 满足「≤ 1010」的最大 N 是 **210**。230 已经命中，但只比小地图上沿（1042）高 30.7px、比最近的遮挡层上沿（`strat-task-board`，y = 1037.7）高 26.4px，不够合同要的 28px 余量。
- 210px 远没到「一张整卡都露不出」：列表 computed `max-height` = 210px、实高 210px（`scrollHeight` 1079px）；卡高 55–60px、间距 4px（R2 量的）⇒ 3 张整卡 + 第 4 张露出 22–37px。
- 同一轮扫描的 1440×900：四个 N 的 `formOpen` 都是表单 63.3–708.9（645.5）、派发 660.9–687.9、命中 —— 媒体查询在宽屏不生效。
- 扫描里作废的读数：N = 210 那一轮窄屏的流水线三态（`pipeline / preset / custom`）点击没切过去（`presetClick`、`customClick` 记 `missing`，表单高与单任务相同）—— 四个取证与基线验收同跑时的时序抖动，原因没深查。这三态以 R3.3 的最终取证为准（那一轮四次点击全部生效）。

### R3.3 重取后的读数（全部照读数 JSON）

取证命令（`SIDE` 缺省，两侧各跑一遍）：

```
FIX_PORT=7951 BASE_PORT=7952 CAND_PORT=7953 bash reports/ui-ab/agent-panel-task-form/ab-run.sh /tmp/tf3-base "$PWD" /tmp/tf3-cap3
FIX_PORT=7961 BASE_PORT=7962 CAND_PORT=7963 EXTRA_CHARACTERS=15 bash reports/ui-ab/agent-panel-task-form/ab-run.sh /tmp/tf3-base "$PWD" /tmp/tf3-cap17
```

A 侧 = `git archive a53feded`（R2 结果），B 侧 = 本 worktree。两套两侧四个退出码都是 0；B 侧两套两视口页面错误 0，`pipeline / preset / custom / single` 四次点击全部生效。A 侧读数与原图只在 `/tmp/tf3-cap3`、`/tmp/tf3-cap17`，没进 git。

**怎么重取的：整份重取**（`ab-capture.mjs` 一次跑两视口），再逐叶子比 `lenses` 确认宽屏读数与 R2 逐项相同（脚本只在 `/tmp/tf3-sweep/compare2.cjs`）：

| 读数文件 | 1440×900 | 640×1200 |
|---|---|---|
| `ab-capture-after.json`（3 候选人） | 不同 = 0 | 不同 = 0 |
| `prodlike-17chars-ab-capture-after.json`（17 角色） | 不同 = 0 | 不同 = 153 处，只落在 `formOpen`(25)、`formOpen2s`(25)、`pipeline`(29)、`preset`(29)、`custom`(15)、`singleAgain`(25) 六个状态与三次点击的 y 上 |

#### 640×1200 · B 候选 · 17 个在档角色

| 场景 | form rect（高） | 派发 / 取消 rect | 派发在视口内 | 中心命中（派发 / 取消） | 目标 / 位置 / 交付在视口内 | 左栏 scrollTop（scrollHeight / clientHeight） |
|---|---|---|---|---|---|---|
| 单任务 · 打开后未滚动 | **498.2–1025.8（527.5）** | **977.8–1004.8** | 是 | **命中 / 命中**（中心 y = 991.3） | 是 · 是 · 是 | 0（1299 / 1299） |
| 单任务 · 2 秒后 | 同上 | 同上 | 是 | 命中 / 命中 | 是 · 是 · 是 | 0（1299 / 1299） |
| 切回单任务 | 同上 | 同上 | 是 | 命中 / 命中 | 是 · 是 · 是 | 0（1299 / 1299） |
| 预设流水线 | 498.2–1104（605.8） | 1056–1083 | 是 | **落空 / 落空**（`strat-minimap`） | —（流水线模式不显示三栏） | 0（1377 / 1377） |
| 自定义流水线 | 498.2–1314（815.8） | 1266–1293 | 否（出视口） | 落空 / 落空 | — | 0（1587 / 1587） |
| 取消后 | 真鼠标点「取消」→ 表单收起、详情在 | — | — | — | — | 0（763 / 763） |
| 广播后 | 同上 | — | — | — | — | 0 → 0（seq 12，重画检出） |

对 R2：单任务三行 645.5 → 527.5、1095.8–1122.8 → 977.8–1004.8、落空 → 命中，`cancelClick` 的 `swallowed` / `programmaticFallback` 两个兜底标记消失；预设流水线 命中 → 落空（R3.0 第 2 条）；自定义流水线仍出视口（按钮抬了 118px，上沿离视口底还差 66px，没有变差也没有变好）。

#### 640×1200 · B 候选 · 3 候选人

各状态读数与 R2 逐项相同（不同 = 0）：单任务表单 498.2–994.8（496.5）、派发 / 取消 946.8–973.8 命中；预设流水线 498.2–1073、1025–1052 命中；自定义流水线 1235–1262 出视口（与 R2 相同）。列表自然高 179px，不到 210px 的上限，这条规则对它不生效。

#### 小地图与遮挡层（直接量的）

R2 是用两轮读数夹出来的（1038.5–1046.5）。这轮用一次性探针（`/tmp/tf3-sweep/minimap.mjs`，不进 git）在真实 worktree 上直接量，打开表单并等满统计重画之后读：

| 量到的数 | 640×1200 | 1440×900 |
|---|---|---|
| `matchMedia('(max-width: 700px)').matches` | true | false |
| 列表 computed `max-height` | 210px | 328px |
| `strat-minimap` 矩形 | x 422–624，**y 1042–1184** | x 1222–1424，y 742–884 |
| `.hud-rail-left` 矩形 | x 0，y 117.1，高 1298.2（底边 1415.3，超出视口 1200） | 这轮没量 |
| 沿「取消」中心这一列往下扫，第一个面板外的元素 | `strat-task-board`，y = 1037.7 | 这轮没量 |

N = 210 时按钮底边 1004.8：离最近的遮挡层上沿（1037.7）还有 32.9px，离小地图上沿（1042）37.2px。

### R3.4 验收（最后一次代码改动之后按派单顺序各跑一遍）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | 无报错 |
| `npm run typecheck:app` | 0 | 无报错 |
| `npm run typecheck:tests` | 0 | 无报错 |
| `npx jest src/hud/__tests__/agent-panel.test.ts --runInBand` | 0 | `Tests: 56 passed, 56 total`（基线 56，没新增用例） |
| `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total`，`Tests: 31 passed, 31 total` |
| `npx jest --maxWorkers=4` | 0 | 跑前 load average 0.70；`Test Suites: 1 skipped, 529 passed, 529 of 530 total`，`Tests: 19 skipped, 8618 passed, 8637 total`，`Time: 36.308 s` |
| `git diff --check` | 0 | 写报告后、暂存前跑：无输出；暂存后在提交链里再跑 `git diff --cached --check`，非 0 则链停在提交之前 |

- 动手前在没改动的 worktree 上先跑过一遍留基线：三条 typecheck 0，面板 56、架构 31、全量 8618 passed，与上面逐项相同。
- 施工中红过的：没有验收命令报红。红过的都是取证脚本（R3.7 第 4、5 条）。

### R3.5 用例与变异抽检

R2 那条样式接线用例（`src/hud/__tests__/agent-panel.test.ts:1518`）末尾追加断言（`:1542`–`:1546`）：`mediaBody(panel, '(max-width: 700px)')` 取出媒体查询块**内部**，再要求里面有 `.assignee-list { … max-height: 210px }`。不用全文 `toContain`：规则挪到媒体查询外面（宽屏也被压矮）时全文照样含这几个字。原有断言（独立规则仍是 `328px`）没动，继续钉着宽屏。

变异抽检（`cp` 备份 → 改坏 → 跑该文件 → 还原 → `cmp` 一致）：

| 变异 | 改坏的行 | 结果 |
|---|---|---|
| m1 删掉整条规则 | `408d407` | 1 failed, 55 passed（`Received string: ""`） |
| m2 断点改成 `600px` | `408c408` | 1 failed, 55 passed（`Received string: ""`） |
| m3 规则挪到媒体查询外面（块里换成别的规则） | `408c408,409` | 1 failed, 55 passed（`Received string: " .task-list { margin-top: 0; }"`） |

杀死 3 / 3，存活 0；还原后 `cmp` 一致，全文件 56 passed。

### R3.6 未达标项 / 变差项 / 未验证项

- **变差：640×1200 × 17 个在档角色 × 预设流水线**，派发 / 取消 命中 → 落空（R3.0 第 2 条）。按两端实测的线性关系外推（**中间没量**）：单任务中心 = 781.3 + N、预设流水线中心 = 859.5 + N。要让预设流水线也抬到最近的遮挡层上沿（1037.7）之上，N 得压到 178 以下；要同样留 28px 余量得到 150 左右（列表只剩 2 张整卡）。反方向（两者都落到小地图下沿 1184 之下）走不通：N = 328 时预设流水线的按钮底边已经出视口 1px。小地图、任务板与 `.hud-rail-left` 的样式都不在写范围，我没动。要不要为流水线模式另给一个上限、或者把 210 再压，请父会话定。
- **没量：701–720px 这一段宽度。** 合同指定断点 700px；`src/hud` 里现有的窄屏媒体查询用的是 720px（8 处）和 760px（1 处）。701–720px 宽的视口走窄屏版式，但不走这条规则，列表仍是 328px —— 那个宽度下按钮盖没盖住没量。
- **拼图没做视觉判断**（R3.0 第 3 条）。像素对比只说明「3 候选人窄屏、两套宽屏的 A / B 原图差异像素 = 0，17 角色窄屏两侧不同」，不等于看过图。
- 640×1200 × 17 角色 × 自定义流水线仍出视口（1266–1293）：左栏高度不受视口约束（第 8 节第一条），不在本单范围。
- 只量了 640×1200 与 1440×900 两档；更窄 / 更矮的视口没量。1440×900 的小地图位置探针量了，遮挡层上沿没量（宽屏按钮本来就命中）。
- R2 第 8 节的其余几条（排队提示、经典滚动条、主题 token）这轮没重量，仍然成立；210px 同样是按当前主题 token 量的。
- 一次通过率：待父会话复核。

### R3.7 偏差（原条款 → 做法 → 理由，请父会话裁决）

1. 原条款：「拼图……左 A 基线 / 右 B 候选」。做法：**A 侧 = R2 结果 `a53feded`**（`git archive a53feded`），不是 `origin/master`。理由：本单第 0 节把 `a53feded` 叫「基线」，判定也是「与 R2 逐项比较」；`origin/master`（`c5190d11`）里没有 R2 的代码。代价：仓内宽屏拼图与宽屏侧栏裁图仍是 R2 的（A = `origin/master 1363a9c3`），窄屏的是本轮的（A = `a53feded`）—— 同一个目录里两侧的 A 不同，从文件名上看不出来，记在这里。
2. 原条款：「`ab-narrow-form.png` 换成新的」。做法：换了；裁剪框与 R2 相同（原图 y 860–2080），只换图与标注。理由：同一个文件前后两版要能直接对。另外把脚本注释里的坐标改对：R2 写「= CSS 430–1040」，没扣左栏上沿的偏移（原图行 0 = CSS ≈ 113），实际是 ≈ CSS 543–1153。
3. 原条款：「不要重构夹具」。夹具与 `ab-capture.mjs`、`ab-run.sh` 一字没动。`ab-montage.sh` 加了一个函数（17 角色窄屏拼图，裁到图底）、一行 `mkdir -p "$OUT"`（脚本原本不建输出目录，我头一跑因此退出 1）和几行注释。
4. 原条款：「整个任务请控制在 20 分钟内」。**超了**（见开头的 `date` 旁证）。多出来的时间：小地图探针写错两次（ESM 脚本用了 `.cjs` 后缀；选了单位没还原选择集，第二档等不到 `.row` 超时 120 秒）、拼图输出目录没建、N = 210 那一轮扫描的点击抖动要排查。
5. 施工中红过的命令：探针 2 次（退出码 1）、拼图脚本 1 次（退出码 1），修法见上；都不是验收命令，重跑后都是 0。
6. 原条款：「`@media (max-width: 700px)`」。照做了。与 `src/hud` 现有的 720px 断点不一致，见 R3.6 第 2 条。


## R4. 流水线模式下候选人列表真收起（mission_1796740696927_17 · R4 · task_1796758250338_6）

开工时在任务 worktree 里执行 `pwd` 与 `git rev-parse --abbrev-ref HEAD` 的输出：

```
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796758250338_6/worktree
autopilot/mission-agent-task-form-reveal-r4
```

- 自报模型标识：`newapi/glm-5.4`（读自运行时上下文的 Current model identity）。
- 运行时：`node -v` = v23.11.1，`npm -v` = 10.9.2（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，没用 `mise exec --`）。
- `git log --oneline -3`（开工时）：

  ```
  5b02963d fix(hud): 派任务表单窄屏候选人列表上限压到 210px，640×1200 × 17 角色不再被小地图盖住（mission_1796740696927_17 · R3）
  a53feded docs(report): 派任务表单候选人列表限高 + 按钮条吸底的施工报告（mission_1796740696927_17 · R2）
  3a8e0720 fix(hud): 派任务表单候选人列表限高内滚 + 按钮条吸底（mission_1796740696927_17 · R2）
  ```

- 任务号：派单与 worktree 目录名都是 `task_1796758250338_6`；数据目录的 `world-snapshot.json` 里有 `mission_1796740696927_17`（`phase: running`，P2），但查不到这个任务号（`task_1796758250338_6` 与时间戳 `1796758250338` 都是 0 处）—— 任务号**未在真源里核实**，照派单原样用。
- master 漂移：开工时 `origin/master` = `d91a397c`；基线 `5b02963d` 没进 master，merge-base = `635f325c`，其后 master 有 19 个提交。`git diff --name-only 635f325c origin/master -- <写范围五项>` 为空（master 没碰写范围内的文件）；`git merge-tree --write-tree --name-only origin/master HEAD` 退出码 0、无冲突。未 rebase、未改基线、未 push。
- 耗时以 Stratix 时间戳为准。旁证只留我自己的 `date` 读数：首个读数 `2026-12-09 03:30:57 CST`，最终验收收尾 `03:40:44`，之后写报告、提交。

### R4.0 先看这三条

1. **目标达成：640×1200 × 17 个在档角色，预设流水线模式的「派发 / 取消」从 1056–1083（落空，`strat-minimap`）回到 838–865（中心 y = 851.5），`hit: true`**，比小地图上沿（1042）高 177px。单任务模式三个状态与 R3 逐项相同（977.8–1004.8，命中）。流水线表单不再随在档角色数量变高：两套夹具、两档视口下预设流水线表单都是 387.8px 高（R3：574.8 / 605.8 / 723.8）。R3.0 第 2 条的变差项到此解决。
2. **宽屏读数不是「与 R3 逐项相同」，差异全列在 R4.3，我没有再改任何东西。** `pipeline / preset / custom` 三个状态的表单变矮（合同第 2 节预期之内）；连带两处：宽屏 `singleAgain`（切回单任务）的滚动位差 13px（3 候选人）/ 11px（17 角色）—— 表单高度不变、按钮仍命中；宽屏四次点击的坐标 y 跟着变。`detail / formOpen / formOpen2s / afterCancel` 与广播前后两档视口都是 0 处不同。
3. **自定义流水线在 640×1200 下仍点不中，但换了原因：按钮从「出视口」变成「在视口内、被 `strat-minimap` 盖住」（1048–1075，中心 1061.5）。** `hit` 仍是 false —— 没有变差，也没有达标（合同没要求这一条，见 R4.6 第 1 条）。**拼图与截图都没做视觉判断**：`read` PNG 时通道返回「当前模型不支持看图」，几何全是真浏览器量的，图请父会话真看。

### R4.1 改了什么

| 文件 | 改了什么 |
|---|---|
| `src/hud/panels/agent-panel.ts` | `:526` 新增 `.assignee-list[hidden] { display: none; }`，紧挨 `:520` 的 `.pipeline-presets[hidden], .pipeline-custom[hidden]`；`:521`–`:525` 是注释（为什么：`:395` 的 `.task-list, .assignee-list, .pipeline-presets { display: grid }` 压过 `[hidden]`）。TS 逻辑没动（`:977` 的 `assigneeList.hidden = pipelineMode` 原样）。 |
| `src/hud/__tests__/agent-panel.test.ts` | 既有 56 条一条没动。R2 那条样式接线用例末尾追加断言（`:1551`–`:1557`）：顶层样式（`:1518` 的 `topLevelCss` 掐掉 `@media` 块）里，选择器列表含 `.assignee-list[hidden]` 的规则必须是 `display: none`。另加 1 条行为用例（`:1560`）：表单开着切到流水线，`[data-role="assignee-list"]` 的 `hidden === true`；单任务与切回后是 `false`。既有用例里没有覆盖这一条的（全文件只有 `:1053`、`:1214` 两处提到这个节点，都不断言 `hidden`）。 |
| `reports/ui-ab/agent-panel-task-form/capture/ab-capture-after.json`、`capture/prodlike-17chars-ab-capture-after.json` | 整份重取（B 侧，两视口）。抓取时刻 2026-12-08T19:35:40.810Z 与 19:36:24.221Z（= 12-09 03:35:40 / 03:36:24 CST）。 |
| `capture/prodlike-17chars-before-narrow-rail-form.png`、`capture/prodlike-17chars-after-narrow-rail-form.png` | 换成这一轮的 A（R3）/ B（R4）两张（1280×2172）。 |
| `reports/ui-ab/agent-panel-task-form/ab-narrow-form-17chars.png` | 重出（2560×1352，305,597 B）：A = R3 `5b02963d`，B = 本轮。**两侧画面逐像素相同**（标注条以下 AE = 0.03），见 R4.7 第 3 条。 |

- 目录合计 3,009,553 字节（≤ 5MB）。其余三张拼图与 3 候选人两张窄屏裁图没换（像素不变）。
- 没动的：`ab-capture.mjs` / `ab-fixture.mjs` / `ab-run.sh` / `ab-dev.mjs` / `ab-montage.sh`、`.task-list, .assignee-list, .pipeline-presets` 那条规则、`renderPipelineFormSections()`；没引入新依赖。

### R4.2 重取后的读数（全部照读数 JSON）

取证命令（脚本一字没动；`SIDE` 缺省 = 两侧各跑一遍，三个退出码两套都是 0；B 侧两套两视口页面错误 0，`pipeline / preset / custom / single / cancel` 五次点击全部生效）：

```
FIX_PORT=7951 BASE_PORT=7952 CAND_PORT=7953 bash reports/ui-ab/agent-panel-task-form/ab-run.sh /tmp/tf4-base "$PWD" /tmp/tf4-cap3
FIX_PORT=7961 BASE_PORT=7962 CAND_PORT=7963 EXTRA_CHARACTERS=15 bash reports/ui-ab/agent-panel-task-form/ab-run.sh /tmp/tf4-base "$PWD" /tmp/tf4-cap17
```

A 侧 = `git archive 5b02963d`（R3 结果）。A 侧读数与仓内 R3 的两份 JSON 逐叶子比过：只有 `label`、截图文件名前缀、`broadcast` 三类非几何字段不同（各 11 处）—— A 侧就是 R3。

#### 640×1200 · B 候选 · 17 个在档角色

| 场景 | form rect（高） | 派发 / 取消 rect | 派发在视口内 | 中心命中（派发 / 取消） | 左栏 scrollTop（scrollHeight / clientHeight） |
|---|---|---|---|---|---|
| 单任务 · 打开后未滚动 | 498.2–1025.8（527.5） | 977.8–1004.8 | 是 | 命中 / 命中（中心 991.3） | 0（1299 / 1299） |
| 单任务 · 2 秒后 | 同上 | 同上 | 是 | 命中 / 命中 | 0（1299 / 1299） |
| 预设流水线 | **498.2–886（387.8）** | **838–865** | 是 | **命中 / 命中**（中心 851.5） | 0（1159 / 1159） |
| 自定义流水线 | 498.2–1096（597.8） | 1048–1075 | 是 | 落空 / 落空（`strat-minimap`，中心 1061.5） | 0（1369 / 1369） |
| 切回单任务 | 498.2–1025.8（527.5） | 977.8–1004.8 | 是 | 命中 / 命中 | 0（1299 / 1299） |
| 取消后 | 真鼠标点「取消」→ 表单收起 | — | — | 无 `swallowed` / `programmaticFallback` | 0（763 / 763） |

#### 640×1200 · B 候选 · 3 候选人

| 场景 | form rect（高） | 派发 / 取消 rect | 派发在视口内 | 中心命中 |
|---|---|---|---|---|
| 单任务 · 打开后未滚动 / 2 秒后 / 切回 | 498.2–994.8（496.5） | 946.8–973.8 | 是 | 命中 / 命中 |
| 预设流水线 | **498.2–886（387.8）** | **838–865** | 是 | **命中 / 命中**（中心 851.5） |
| 自定义流水线 | 498.2–1096（597.8） | 1048–1075 | 是 | 落空 / 落空（`strat-minimap`，中心 1061.5） |

#### 1440×900 · B 候选

| 场景 | 17 个在档角色：form rect（高） · 派发 rect · 命中 · 左栏 scrollTop | 3 候选人：form rect（高） · 派发 rect · 命中 · 左栏 scrollTop |
|---|---|---|
| 单任务 · 打开后未滚动 / 2 秒后 | 63.3–708.9（645.5） · 660.9–687.9 · 命中 · 402 | 212.3–708.9（496.5） · 660.9–687.9 · 命中 · 253 |
| 预设流水线 | **308.3–696.1（387.8）** · **648.1–675.1** · 命中 · 157 | **308.3–696.1（387.8）** · **648.1–675.1** · 命中 · 157 |
| 自定义流水线 | **308.3–906.1（597.8）** · 674–701 · 命中 · 157 | **308.3–906.1（597.8）** · 674–701 · 命中 · 157 |
| 切回单任务 | 63.3–708.9（645.5） · 660.9–687.9 · 命中 · 402 | 212.3–708.9（496.5） · 660.9–687.9 · 命中 · 253 |

两档视口四个流水线状态的「取消」rect 与命中都和「派发」相同。宽屏四次点击全部生效（`pipelineClick` 中心 y = 113.2，17 角色那套的「流水线」按钮在视口内点得到）。

### R4.3 与 R3 相比变了哪些读数

逐叶子比仓内 R3 的两份 after JSON（`/tmp/tf4-compare.cjs`，不进 git）：3 候选人 140 处、17 角色 180 处不同，全部落在下表；其余状态（`detail / formOpen / formOpen2s / afterCancel / beforeBroadcast / afterBroadcast`）两档视口都是 0 处。

| 读数 | 17 角色 · 640×1200 | 17 角色 · 1440×900 | 3 候选人 · 640×1200 | 3 候选人 · 1440×900 |
|---|---|---|---|---|
| 预设流水线 form（高） | 498.2–1104（605.8）→ **498.2–886（387.8）** | 52.3–776.1（723.8）→ **308.3–696.1（387.8）** | 498.2–1073（574.8）→ **498.2–886（387.8）** | 134.3–709.1（574.8）→ **308.3–696.1（387.8）** |
| 预设流水线 派发 | 1056–1083，落空 → **838–865，命中** | 674–701，命中 → **648.1–675.1，命中** | 1025–1052，命中 → **838–865，命中** | 661.1–688.1，命中 → **648.1–675.1，命中** |
| 自定义流水线 form（高） | 498.2–1314（815.8）→ **498.2–1096（597.8）** | 52.3–986.1（933.8）→ **308.3–906.1（597.8）** | 498.2–1283（784.8）→ **498.2–1096（597.8）** | 134.3–919.1（784.8）→ **308.3–906.1（597.8）** |
| 自定义流水线 派发 | 1266–1293，出视口 → **1048–1075，在视口内，被小地图盖住** | 674–701，命中 → 674–701，命中 | 1235–1262，出视口 → **1048–1075，在视口内，被小地图盖住** | 674–701，命中 → 674–701，命中 |
| 切回单任务 form / 左栏 scrollTop | 498.2–1025.8 / 0 → 不变 | 52.3–697.9 / 413 → **63.3–708.9 / 402** | 498.2–994.8 / 0 → 不变 | 199.3–695.9 / 266 → **212.3–708.9 / 253** |
| 切回单任务 派发 | 不变，命中 | 649.9–676.9 → **660.9–687.9**，命中 | 不变，命中 | 647.9–674.9 → **660.9–687.9**，命中 |
| 点击坐标 y | `presetClick` 614.2 → 592.1，`customClick` 761.2 → 739.1 | `presetClick` 482.2 → 402.2，`customClick` 629.2 → 549.2，`singleClick` 102.2 → 358.2，`cancelClick` 663.4 → 674.4 | `presetClick` 614.2 → 592.1，`customClick` 761.2 → 739.1 | `presetClick` 415.2 → 402.2，`customClick` 562.2 → 549.2，`singleClick` 184.2 → 358.2，`cancelClick` 661.4 → 674.4 |

- **合同预期之内的**：预设 / 自定义流水线的 form rect 变矮。四处表单高度的减少量正好等于候选人列表高度 + 8px 间距：3 候选人 179 + 8 = 187（574.8 → 387.8、784.8 → 597.8）；17 角色宽屏 328 + 8 = 336（723.8 → 387.8、933.8 → 597.8）；17 角色窄屏 210 + 8 = 218（605.8 → 387.8、815.8 → 597.8）—— 这就是「列表在流水线模式下不再占高度」的直接读数。
- **连带的**：宽屏切回单任务后的滚动位 —— R3 时流水线表单更高，`scrollIntoView` 把左栏多推了 13 / 11px，切回后停在那里；R4 流水线表单矮了，左栏停在打开时的位置（与 `formOpen` 逐项相同）。表单高度（496.5 / 645.5）与命中都没变。宽屏点击坐标跟着滚动位变，不影响判定（点击全部生效）。
- 窄屏的 `presetClick` / `customClick` 中心 y 抬 22px：预设列表上移了一个列表的高度。

### R4.4 验收（最后一次代码改动之后按派单顺序各跑一遍）

| 命令 | 退出码 | 关键行 |
|---|---|---|
| `npm run typecheck` | 0 | 无报错 |
| `npm run typecheck:app` | 0 | 无报错 |
| `npm run typecheck:tests` | 0 | 无报错 |
| `npx jest src/hud/__tests__/agent-panel.test.ts --runInBand` | 0 | `Tests: 57 passed, 57 total`（基线 56 + 新增 1） |
| `npx jest src/architecture --runInBand` | 0 | `Test Suites: 5 passed, 5 total`，`Tests: 31 passed, 31 total` |
| `npx jest --maxWorkers=4` | 0 | `Test Suites: 1 skipped, 529 passed, 529 of 530 total`，`Tests: 19 skipped, 8619 passed, 8638 total`（R3 在同一基线提交上是 8618 / 8637，+1 = 新增用例），`Time: 66.43 s` |
| `git diff --check` | 0 | 写报告后、暂存前跑：无输出；暂存后在提交链里再跑 `git diff --cached --check`，非 0 则链停在提交之前 |

- 三条命令是并行起的（typecheck 链、面板 + 架构、全量）：全量 jest 跑前 load average 0.92，跑中 4.10。
- 改动前的对照：新增断言先落、样式还没改时跑面板这一份是 `1 failed, 56 passed`（红的只有样式钉子；行为用例在基线上就是绿的 —— TS 本来就在设 `hidden`）；全量与架构没有另跑一遍改动前基线，对照用的是 R3 报告在同一提交 `5b02963d` 上的最终验收读数（56 / 31 / 8618）。
- 施工中红过的验收命令：没有。

### R4.5 用例与变异抽检

样式钉子（`:1551`–`:1557`）不 对全文 `toContain`：先用 `topLevelCss` 掐掉 `@media` 块（对真实样式文本自检：`@media` 1 处 → 0 处），再找「选择器列表含 `.assignee-list[hidden]` 且规则体含 `display: none`」的规则。单独一条、并入并列选择器都算；只挂在窄屏媒体查询里不算（宽屏照样漏）。

变异抽检（`cp` 备份 → 精确替换恰好 1 处 → 跑该文件 → 还原 → `cmp` 一致；脚本 `/tmp/tf4-mut/mutate.cjs`，不进 git）：

| 变异 | 改坏的行 | 结果 |
|---|---|---|
| m1 删掉整条规则 | `:526` | 1 failed, 56 passed（样式钉子） |
| m2 `display: none` → `display: grid` | `:526` | 1 failed, 56 passed（样式钉子） |
| m3 规则包进 `@media (max-width: 700px)` | `:526` | 1 failed, 56 passed（样式钉子） |
| m4 `assigneeList.hidden = pipelineMode` → `= false` | `:977` | 1 failed, 56 passed（行为用例） |

杀死 4 / 4，存活 0；每次还原后 `cmp` 一致，还原后全文件 57 passed（R4.4）。

### R4.6 未达标项 / 遗留 / 未验证项

- **遗留（不是本轮变差）：自定义流水线 × 640×1200（3 候选人与 17 角色都是），「派发 / 取消」1048–1075、中心 1061.5，在视口内但被 `strat-minimap`（y 1042–1184）盖住，`hit: false`，左栏又滚不动（scrollHeight = clientHeight），真鼠标点不到。** R3 时它出视口（1235–1262 / 1266–1293），同样点不到；R4 把它抬进视口，正好停在小地图那一条。要让它也上去，得再压 38px 以上（按钮底沿 1075 → 1037.7 之下要 ≤ 1009.7 才留 28px 余量，即 ≥ 65px）。合同没要求、写范围里也没有 obvious 的下手处（自定义两站的控件高度），我没动，请父会话定。
- **流水线预设态没有仓内截图。** `ab-capture.mjs` 只在自定义流水线态截了一张（`*-narrow-rail-custom.png`，且没进仓）；`/tmp/tf4-cap17/before-narrow-rail-custom.png` 与 `after-narrow-rail-custom.png` 两张（A = R3 / B = R4，像素 AE = 21384）留在 /tmp。
- 拼图与截图没做视觉判断（R4.0 第 3 条）。
- 取证脚本不量 `[data-role="assignee-list"]` 的 computed `display`：「列表不占高」是由表单高度差 = 列表高 + 8px 反推的（四组读数都对得上，见 R4.3），没有直接读列表自己的矩形。jsdom 用例只钉属性与样式文本，钉不了级联结果。
- 只量了 640×1200 与 1440×900 两档；701–720px 这一段（R3.6 第 2 条）仍然没量。
- 一次通过率：待父会话复核。

### R4.7 偏差（原条款 → 做法 → 理由，请父会话裁决）

1. 原条款：「拼图：`ab-narrow-form-17chars.png` 换成新的」。做法：换了，A = R3 `5b02963d`、B = 本轮，标注条写了本轮的结论。**但两侧画面逐像素相同（标注条以下 AE = 0.03 / 3.4M 像素）** —— 这张拼图的镜头是单任务态（点「派任务」后未滚动），R4 不改单任务态。它现在证明的是「切回单任务列表照常显示、按钮位置没被改坏」，证明不了流水线态。要一张看得出 R4 的拼图，得给 `ab-capture.mjs` 加一个流水线态镜头 —— 合同写明不扩镜头，没加（R4.6 第 2 条）。同一条里的「其余拼图若像素不变就不动」照做：宽屏两张与 3 候选人窄屏那张没重出（本轮 A / B 原图：宽屏 AE = 0，窄屏 AE = 0.03）。
2. 原条款：「整份重取后确认宽屏读数与 R3 逐项相同；不同就如实列出差异并停下写报告」。做法：宽屏有不同（R4.3），如实列出、停下写报告，没有再改代码。理由：同一节又写了「1440×900 两套读数里流水线 / 自定义流水线的 form rect 会变矮」，两句互有出入，按后一句执行；预期之外的连带差异（切回单任务的滚动位、点击坐标）不影响命中。
3. 原条款：「A 侧」。做法：A = R3 结果 `5b02963d`（`git archive` 到 `/tmp/tf4-base`），不是 `origin/master`（里面没有 R1–R3 的代码）。代价：同一个目录里宽屏拼图的 A 仍是 R2 那轮的（R3.7 第 1 条已记）。
4. 技能的开工检查顺序没照做：`stratix-worker-dispatch` 要求读技能的调用不与命令同批并行、第一条命令只跑 worktree 列表。我把 `pwd` / `git rev-parse` / `node -v` 与读技能放在同一批（命令已经 `cd` 进任务 worktree，没在默认目录跑 `git status`）；`git -C <主检出> worktree list | grep mission-agent-task-form-reveal` 在下一批补跑，`-r4` 那条的路径、提交（`5b02963d`）与派单一致。
5. 原条款：「动手前把验收命令跑一遍留基线」。做法：只跑了面板这一份（见 R4.4 第二条），全量与架构借用 R3 在同一提交上的读数。理由：18 分钟预算，全量一遍约 66 秒。
6. 原条款：「另加 1 条行为钉子……若已有用例覆盖这一条就不重复加」。查过没有（R4.1），加了 1 条。

## R5. revealTaskForm 不再给 this 起别名（mission_1796740696927_17 · R5 · task_1796777253386_16）
- 开工现场：`pwd` = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796777253386_16/worktree`，`git rev-parse --abbrev-ref HEAD` = `autopilot/mission-agent-task-form-reveal-r5`，起点 `edd940d4`（= `autopilot/mission-agent-task-form-reveal-final`）。模型 `newapi/glm-5.4`（openclaw），`node -v` = v23.11.1，`npm -v` = 10.9.2。任务号取自派单信封（= worktree 目录名；`world-snapshot.json` 里查无此号，未在快照核实）。
- 改法：`src/hud/panels/agent-panel.ts` 新增模块级 `ancestorsFrom(start)`（`:138`，从起点自身起、逐级走 `ancestorOf` 的祖先链数组），`revealTaskForm` 的循环头改成 `for (const node of ancestorsFrom(this))`（`:817`）；循环体与 JSDoc 一字未动，`ancestorOf` / `isScrollContainer` 未动，没有禁用注释、没动规则配置。
- 用例：没追加。「外层容器被夹回原位」既有用例已覆盖（`agent-panel.test.ts:1457`），57 条原样。变异抽检 3 处：杀死 1（链只剩起点 → `:1457` 变红），存活 2（起点换成 `form`、丢掉起点 —— 既有用例只断言左栏 / HUD 根的滚动位，没钉起点；没在基线上另跑对照，没为凑红加用例）。改前基线：eslint 正是 `808:16 no-this-alias` 一条（exit 1），其余四条都是 0（88 / 8685 passed）。漂移：`origin/master` 已到 `9980cedb`（基线之后 55 个文件），没有一个落在写范围；`git merge-tree` 试合并无冲突，没在合并树上另跑验收。

| 命令（最后一次代码改动之后按派单顺序） | 退出码 |
|---|---|
| `npx eslint src/hud/panels/agent-panel.ts --max-warnings 0` | 0（无输出；改前 1 error） |
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0（三段各自 0） |
| `npx jest src/hud/__tests__/agent-panel.test.ts src/architecture --runInBand` → `npx jest --maxWorkers=4` | 0 / 0（`Tests: 88 passed, 88 total` / `19 skipped, 8685 passed, 8704 total`） |
| `git diff --check`（提交后另跑范围版 `autopilot/mission-agent-task-form-reveal-final..HEAD`，结果见回执） | 0 |
## R6. 派任务表单吸底条叠两层同色背景，运行时真遮得住（mission_1796740696927_17 · R6 · task_1796778961208_1）
- 开工现场：`pwd` = `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796778961208_1/worktree`，`git rev-parse --abbrev-ref HEAD` = `autopilot/mission-agent-task-form-reveal-r6`，起点 `5e929c0d`（= `autopilot/mission-agent-task-form-reveal-r5`）。自报模型 `newapi/glm-5.4`（openclaw），`node -v` = v23.11.1，`npm -v` = 10.9.2。任务号取自派单信封（= worktree 目录名；`world-snapshot.json` 里查无此号，未在快照核实）。漂移：`origin/master` 已到 `6bf50086`（分叉点 `093fe39b` 之后 34 个提交），没有一个落在写范围；`git merge-tree` 试合并无冲突，没在合并树上另跑验收。改前基线四条都是 0（88 / 8685 passed）。
- 改法：`.task-form-actions` 的 `background: var(--srf-panel)` 换成两段 `linear-gradient(var(--srf-panel), var(--srf-panel))` 叠放（`src/hud/panels/agent-panel.ts:481`–`482`）；同一段注释（`:471`–`474`）里「背景必须不透明」改成事实：主屏里 `--srf-panel` 是带透明度的 overlay 版（`main-screen-style.ts:70`），所以叠两层，等效不透明度 = 1 − (1 − a)²，a = 0.88 ⇒ 98.56%。`position` / `bottom` / `padding-bottom` 一字未动，没加别的属性。用例只改背景那一条断言（`src/hud/__tests__/agent-panel.test.ts:1543`–`1544`：`background:` 起头 `linear-gradient(`，规则体里恰好两段），其余断言未动，用例总数不变（88）。
- 变异抽检：删掉第二段渐变 ⇒ 这条用例红（`Expected length: 2` / `Received length: 1`，`Tests: 1 failed, 56 skipped, 57 total`）；还原后 `cmp` 逐字节一致。杀死 1，存活 0。
- 未验证：真浏览器没重量，98.56% 是按父会话实测的 0.88 算的（主题里 `--srf-panel-overlay` = 0.88，pixel 皮肤 0.95）；条带底下的字是否已经看不出，请父会话看图。合同「条带必须跟着面板随信息层降对比，所以只能引用面板作用域的 token」这条理由我没核实（`src/hud/layers/occlusion.ts:86` 的 L1 通道是给四角件整体写 `opacity`），注释里只写了核实过的事实。一次通过率：待父会话复核。

| 命令（最后一次代码改动之后按派单顺序） | 退出码 |
|---|---|
| `npx eslint src/hud/panels/agent-panel.ts --max-warnings 0` | 0（无输出） |
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 0（三段各自 0） |
| `npx jest src/hud/__tests__/agent-panel.test.ts src/architecture --runInBand` → `npx jest --maxWorkers=4` | 0 / 0（`Tests: 88 passed, 88 total` / `19 skipped, 8685 passed, 8704 total`） |
| `git diff --check`（提交后另跑范围版 `autopilot/mission-agent-task-form-reveal-r5..HEAD`，结果见回执） | 0 |
