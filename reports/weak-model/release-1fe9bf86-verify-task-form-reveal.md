# 发版验收核对报告 · Agent 面板「派任务」表单送进可视区 · 专用实例 1fe9bf86（task_1796782818713_1）

编组任务 `mission_1796740696927_17` · 核对人：验潮（openclaw 通道）· 性质：只读核对 + 真浏览器复测（不改源码，不 push / 不开 PR / 不 merge）· 第 1 轮，0 返修 · 一次通过率：待父会话复核

## 0. 开工现场

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796782818713_1/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-1fe9bf86-verify-task-form-reveal
$ git rev-parse HEAD
1fe9bf86a9ca4d2294c1f6f9fda49538bf8ff2db
```

开工时 `git status --short` 为空。

- **模型标识**：`newapi/glm-5.4`（运行时上下文的 Current model identity；不支持图像输入，见 §1.7）。
- **运行时**：`node -v` = `v23.11.1`，`npm -v` = `10.9.2`（经 `PATH="$(mise where node@23.11.1)/bin:$PATH"` 打印作证；`command -v node` = `/home/hotjp/.local/share/mise/installs/node/23.11.1/bin/node`）。
- **基线漂移**：worktree HEAD = `1fe9bf86`；本地 `origin/master` = `1fe9bf86`；`git ls-remote origin refs/heads/master` = `1fe9bf86a9ca4d2294c1f6f9fda49538bf8ff2db`（只读，未 fetch）。`git log HEAD..origin/master` 为空 —— **无漂移**。`9980cedb..origin/master` 共 32 个提交。
- **祖先关系**：`9980cedb`（Merge PR #184，2026-12-09 08:24:38 +0800）与 `9e78b730`（Merge PR #171，2026-12-09 09:38:39 +0800）都是 HEAD 的祖先。
- **Stratix 时间戳**（`stratix_task_list` 读得，没有自造起止时间）：本单 `createdAt` 1796782818713、`startedAt` 1796782818715（= 2026-12-09T02:20:18Z = 10:20:18 +08:00）；查询时 `endedAt` 为 `null` —— 写这份报告时任务还没结束，结束时间以 Stratix 记录为准。

## 1. 逐条核对

### 1.1 版本 — PASS

`curl -s http://127.0.0.1:7724/health`（curl 退出码 0）原文：

```json
{"status":"ok","timestamp":1796782829064,"mode":"standalone","services":{"http":"running","websocket":"running","dataStore":"initialized","sqlite":"initialized"},"commit":"1fe9bf86a9ca4d2294c1f6f9fda49538bf8ff2db","startedAt":1796782663941,"build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,"sourceFingerprint":"ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044","distFingerprint":"ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044","packageDir":"/home/hotjp/Work/stratix-autopilot/packages/task-engine","detail":"dist 指纹与源码指纹一致：ae8a857d2b1ca6fe959e2113faaa09316cdcf12495538e952e935b52daf84044"}}}
```

| 项 | 值 |
|---|---|
| `status` | `ok` |
| `commit` | `1fe9bf86a9ca4d2294c1f6f9fda49538bf8ff2db`（以 `1fe9bf86` 开头） |
| `build.taskEngine.fresh` | `true` |

顺带两点（都是真实输出）：`startedAt` 1796782663941 = 2026-12-09T02:17:43Z = 10:17:43 +08:00；本 worktree 跑 `npm run typecheck` 时 task-engine 构建清单打出的指纹 `ae8a857d2b1c…84044` 与专用实例的 `sourceFingerprint` / `distFingerprint` 相同。

### 1.2 用例 — PASS

在本任务 worktree 里 `npx jest src/hud/__tests__/agent-panel.test.ts src/architecture --runInBand`，退出码 0：

```
Test Suites: 6 passed, 6 total
Tests:       88 passed, 88 total
Snapshots:   0 total
Time:        8.941 s
```

六个套件：`PASS src/hud/__tests__/agent-panel.test.ts`、`PASS src/architecture/__tests__/architecture-laws.test.ts`、`command-parity.test.ts`、`task-engine-boundary.test.ts`、`lint-waivers.test.ts`、`repo-ignore-rules.test.ts`。

「jsdom 用例钉住打开后的滚动 / 布局逻辑」这一条，另跑 `--verbose` 看了用例名（`agent-panel.test.ts` 单文件 57 passed, 57 total），钉住的是这 6 条：

```
✓ 点「派任务」打开 → 表单被送进可视区一次（入参只有 block: nearest）
✓ 统计回来重画候选人卡片 → 不送（实测表单高度不变，按钮仍在视口内）
✓ 取消 → 表单收起；之后的状态广播（通用 refresh 重画）不调用它
✓ 环境没有 scrollIntoView（jsdom 缺省）→ 打开 / 切模式 / 选预设都不炸
✓ 滚动只落在最近的滚动容器上：更外层的容器被顺带滚走的，送完夹回原位（≤700px 版式下整块 HUD 的根）
✓ 样式接线：.assignee-list 限高内滚、.task-form-actions 吸底（jsdom 量不了布局，只防接线被顺手删掉）
```

### 1.3 真浏览器复测（合并后的代码）— 候选侧 PASS；「修前应为 false」对照项与派单预期不符（偏差 D1）

**怎么跑的**：基线 = `git archive 9980cedb | tar -x -C /tmp/rel17-base`，两侧 `node_modules` 软链主检出；`FIX_PORT=7975 BASE_PORT=7976 CAND_PORT=7977 bash reports/ui-ab/agent-panel-task-form/ab-run.sh /tmp/rel17-base "$PWD" /tmp/rel17-cap`，脚本退出码 0，输出原文：

```
Agent 面板 A/B 夹具（派任务表单滚入）：ws://127.0.0.1:7975/ws/world-sync（4 个单位，2 个在档角色，首帧选中 3 个）
Agent 面板 A/B dev（派任务表单滚入）：<本 worktree> → http://127.0.0.1:7977/（world sync ws://127.0.0.1:7975/ws/world-sync）
Agent 面板 A/B dev（派任务表单滚入）：/tmp/rel17-base → http://127.0.0.1:7976/（world sync ws://127.0.0.1:7975/ws/world-sync）
EXIT_before=0
EXIT_after=0
```

`EXIT_before=0` / `EXIT_after=0` 才是两侧取证脚本的真实退出码（`ab-run.sh` 自己结尾是 `echo`，脚本退出码恒为 0，不能拿它当证据）。读数文件 `capturedAt`：before 2026-12-09T02:21:45.528Z、after 2026-12-09T02:22:05.183Z；四个镜头 `errors` 都是 `[]`。

**口径说明**：派单称夹具是「默认的 3 个候选人」，夹具横幅原文是「4 个单位，2 个在档角色，首帧选中 3 个」，我没有另量候选人卡片张数。「不滚动」按父会话记录与取证脚本头注释的口径 = 取证脚本点完不手动滚动。

**表 A · 候选（合并后的代码）14 个布尔值，逐个抄自 `/tmp/rel17-cap/ab-capture-after.json`：**

| # | 视口 | 读数路径（`lenses.<视口>.states.` 下） | 值 | 配套 rect（y 轴，px） | 判定 |
|---|---|---|---|---|---|
| 1 | wide 1440×900 | `formOpen.submit.center.hit` | true | 派发 660.9–687.9 | PASS |
| 2 | wide 1440×900 | `formOpen.cancel.center.hit` | true | 取消 660.9–687.9 | PASS |
| 3 | wide 1440×900 | `formOpen.submit.inViewport` | true | 同 #1 | PASS |
| 4 | wide 1440×900 | `formOpen.inputs.goal.inViewport` | true | 目标 301.1–344.7 | PASS |
| 5 | wide 1440×900 | `formOpen.inputs.location.inViewport` | true | 位置 370.1–396.9 | PASS |
| 6 | wide 1440×900 | `formOpen.inputs.delivery.inViewport` | true | 交付 422.3–465.9 | PASS |
| 7 | wide 1440×900 | `afterCancel.formHidden` | true | `detailPresent` = true | PASS |
| 8 | narrow 640×1200 | `formOpen.submit.center.hit` | true | 派发 946.8–973.8 | PASS |
| 9 | narrow 640×1200 | `formOpen.cancel.center.hit` | true | 取消 946.8–973.8 | PASS |
| 10 | narrow 640×1200 | `formOpen.submit.inViewport` | true | 同 #8 | PASS |
| 11 | narrow 640×1200 | `formOpen.inputs.goal.inViewport` | true | 目标 587.0–630.6 | PASS |
| 12 | narrow 640×1200 | `formOpen.inputs.location.inViewport` | true | 位置 656.0–682.8 | PASS |
| 13 | narrow 640×1200 | `formOpen.inputs.delivery.inViewport` | true | 交付 708.2–751.8 | PASS |
| 14 | narrow 640×1200 | `afterCancel.formHidden` | true | `detailPresent` = true | PASS |

候选 14 / 14 为 true，非 true 项 0。三个输入框的中心命中也都是 true（`lightTop` = `strat-agent-panel`、`shadowTop` = `textarea`）。

**表 B · 基线（修前，`ab-capture-before.json`）同样 14 个值，对照派单的「修前应为 false」：**

| # | 视口 | 读数 | 基线 9980cedb（修前） | 候选 1fe9bf86（修后） | 「修前应为 false」 |
|---|---|---|---|---|---|
| 1 | wide | `submit.center.hit` | **false**（913.9–940.9） | true | 相符 |
| 2 | wide | `cancel.center.hit` | **false** | true | 相符 |
| 3 | wide | `submit.inViewport` | **false**（视口高 900，出视口 13.9px） | true | 相符 |
| 4 | wide | `inputs.goal.inViewport` | true（554.1–597.7） | true | 不符 |
| 5 | wide | `inputs.location.inViewport` | true（623.1–649.9） | true | 不符 |
| 6 | wide | `inputs.delivery.inViewport` | true（675.3–718.9） | true | 不符 |
| 7 | wide | `afterCancel.formHidden` | true | true | 不符 |
| 8 | narrow | `submit.center.hit` | true（946.8–973.8） | true（946.8–973.8） | 不符 |
| 9 | narrow | `cancel.center.hit` | true | true | 不符 |
| 10 | narrow | `submit.inViewport` | true | true | 不符 |
| 11 | narrow | `inputs.goal.inViewport` | true | true | 不符 |
| 12 | narrow | `inputs.location.inViewport` | true | true | 不符 |
| 13 | narrow | `inputs.delivery.inViewport` | true | true | 不符 |
| 14 | narrow | `afterCancel.formHidden` | true | true | 不符 |

相符 3 / 14，不符 11 / 14。原因（都是读数能对上的，不是猜）：

- 默认夹具下表单只有 488.5px 高（宽 465.3–953.9、窄 498.2–986.8）。按钮在宽屏落到 913.9（出 900 的视口），在窄屏是 946.8（1200 的视口装得下）—— **默认夹具只在宽屏复现得了修前缺陷，窄屏这一档两侧读数逐项相同，构不成「修前坏、修后好」的证据**。
- 三个输入框修前就在视口内（两档都是）：修前的缺陷是「按钮落到首屏外」，从来不是「输入框不可见」。
- `afterCancel.formHidden` 修前也是 true：取消收起表单是两版都有的行为。区别在点击方式 —— 修前宽屏的取消按钮真鼠标点不到，取证脚本记了 `{"clicked":false,"reason":"center-out-of-viewport","programmaticFallback":true}`；修后是真鼠标点中（`mode: mouse`，y 674.36）。

**加测（偏差 D2）：17 个在档角色再跑一轮**，`EXTRA_CHARACTERS=15` + 其余命令不变，输出到 `/tmp/rel17-cap17/`。夹具横幅「4 个单位，17 个在档角色，首帧选中 3 个」，`EXIT_before=0`、`EXIT_after=0`，脚本退出码 0，端口无残留。结果：

- 候选 14 / 14 仍全为 true。
- 基线为 false 的是 6 / 14：两档视口各自的 `submit.center.hit`、`cancel.center.hit`、`submit.inViewport`；输入框三项与 `afterCancel.formHidden` 修前仍为 true。
- 窄屏这一档有了修前修后差别：修前 1846.8–1873.8 / 落空 → 修后 977.8–1004.8 / 命中。
- 与父会话 §2 表 10 格逐格一致，见 §1.4。

**候选侧的其余读数（默认夹具，如实记）：**

| 视口 | 状态 | 派发 rect / 命中 |
|---|---|---|
| 1440×900 | 打开后 2 秒（统计已回） | 660.9–687.9 / 命中（与刚打开时相同） |
| 1440×900 | 预设流水线 | 648.1–675.1 / 命中 |
| 1440×900 | 自定义流水线 | 674.0–701.0 / 命中（表单整块 308.3–906.1，下沿出视口 6.1px，按钮靠吸底条在视口内） |
| 1440×900 | 切回单任务 | 660.9–687.9 / 命中 |
| 640×1200 | 打开后 2 秒（统计已回） | 946.8–973.8 / 命中 |
| 640×1200 | 预设流水线 | 838.0–865.0 / 命中 |
| 640×1200 | 自定义流水线 | 1048.0–1075.0 / **落空（`strat-minimap`）**，见 §1.5 |
| 640×1200 | 切回单任务 | 946.8–973.8 / 命中 |

- 流水线 / 预设 / 自定义三个态里，三个单任务输入框高度读数为 0、不在视口内 —— 不是验收原文「三个输入框可见」所指的状态，不判。
- 滚动落在哪：宽屏修后打开表单时 `div.hud-rail-left` 被滚到 `scrollTop` 253（默认夹具）/ 402（17 角色），`document.scrollTop` 读到的各态都是 0；窄屏没有已滚祖先（`rail.scrollTop` 0）。对应源码 `src/hud/panels/agent-panel.ts:816`（`private revealTaskForm(): void {`）、`:821`（`for (const node of ancestorsFrom(this)) {`）、`:138`（`function ancestorsFrom`），调用点 `:664`、`:670`、`:792`（行号取自 `grep -n`）。
- 取消后详情恢复：两档视口 `detailPresent` = true、`formHidden` = true，`rail.scrollTop` 回到打开前的 0（宽 657/657、窄 763/763）。
- 状态广播前后各滚动容器的读数逐字节相同（`repaintDetected` = true），广播没有拽滚动。

**端口残留**：两次 A/B 跑完后 `ss -ltn | grep -E ':797[567]'` 都无输出（grep 退出码 1）；`pgrep -af "node .*/ab-(dev|fixture|capture)\.mjs"` 无命中。三个服务都退了。

### 1.4 证据对应 — PASS

父会话 `review.md` §2 的表（17 个在档角色；「派发」按钮的 rect / 中心命中），**取自父会话复核记录**，原样转录：

| 视口 | 状态 | A 修前：派发 rect / 中心命中 | B 修后：派发 rect / 中心命中 |
|---|---|---|---|
| 1440×900 | 单任务 · 打开后未滚动 | 1813.9–1840.9 / 落空 | 660.9–687.9 / 命中 |
| 1440×900 | 单任务 · 2 秒后 | 1813.9–1840.9 / 落空 | 660.9–687.9 / 命中 |
| 1440×900 | 预设流水线 | 1892.1–1919.1 / 落空 | 648.1–675.1 / 命中 |
| 1440×900 | 自定义流水线 | 1892.1–1919.1 / 落空 | 674–701 / 命中 |
| 1440×900 | 切回单任务 | 1813.9–1840.9 / 落空 | 660.9–687.9 / 命中 |
| 640×1200 | 单任务 · 打开后未滚动 | 1846.8–1873.8 / 落空 | 977.8–1004.8 / 命中 |
| 640×1200 | 单任务 · 2 秒后 | 1846.8–1873.8 / 落空 | 977.8–1004.8 / 命中 |
| 640×1200 | 预设流水线 | 1925–1952 / 落空 | 838–865 / 命中 |
| 640×1200 | 自定义流水线 | 1925–1952 / 落空 | 1048–1075 / **落空（strat-minimap）** |
| 640×1200 | 切回单任务 | 1846.8–1873.8 / 落空 | 977.8–1004.8 / 命中 |

> - 「取消」的 rect 与命中和「派发」逐项相同。
> - 三个输入框（目标 / 位置 / 交付）在两档视口的「打开后未滚动」态全部在视口内；表单整块也在视口内（宽 63.3–708.9、窄 498.2–1025.8）。
> - 取消后：表单 `hidden`、详情在（两档视口）。

**我这一侧的对应**（§1.3 加测的 17 角色那一轮，基线 `9980cedb` 对候选 `1fe9bf86`）：10 格 rect 与命中**逐格一致**（我的读数把整数写成 674.0–701.0、1925.0–1952.0 这种带一位小数的形式，数值相同）。表单整块也对上：宽 63.3–708.9（h645.5）、窄 498.2–1025.8（h527.5），修前都是 h1388.5。取消按钮修前两档都走程序化点击收场（`center-out-of-viewport`），修后两档都是真鼠标点中。

### 1.5 已知未达标 — 未达标（不判 PASS）

`review.md` §5 那一条：640×1200 × 自定义流水线，「派发」按钮在视口内但被小地图盖住。我两次都复现了：

- 候选（默认夹具与 17 角色相同）：派发 / 取消 1048.0–1075.0，`inViewport` = true，`center.hit` = **false**，`lightTop` = `shadowTop` = `strat-minimap`。
- 基线：默认夹具 1235.0–1262.0、17 角色 1925.0–1952.0，出视口，`hit` = false。修前修后真鼠标都点不到，没有变差。

如实记：**未达标；已立 `mission_1796754020384_1`，父会话裁为不在本单范围**。「已立」我只读核实过 —— `stratix_mission_status {"mission_id":"mission_1796754020384_1"}` 返回 `ok: true`，phase `pending`、P2，标题「640px 窄屏左栏高度不受视口约束：内容超过 1200px 的部分滚不到（document overflow hidden、栏自己又不滚）」，名下 0 个任务。我没有动它。

### 1.6 父会话数字 — 记录；其中三项我在 1fe9bf86 上复跑一致，全量没复跑

| 项 | 父会话 `review.md` §7 | 我这一侧 |
|---|---|---|
| `typecheck` / `typecheck:app` / `typecheck:tests` | 3 × 0 | 复跑：整条链退出码 0 |
| `jest agent-panel.test.ts + src/architecture` | 6 套 / 88 条全过 | 复跑：6 passed / 88 passed |
| `eslint agent-panel.ts --max-warnings 0` | 0 问题 | 复跑（偏差 D3）：退出码 0，输出 0 字节 |
| 全量 `npx jest --maxWorkers=8` | 540 套 / 8848 条 / 0 失败 | **没复跑**，沿用父会话数字 |

### 1.7 看图评审 — 已做（父会话 + MiniMax-M4）；我自己没做视觉判断

`review.md` §3 是 MiniMax-M4（`minimax/MiniMax-M4`）的原话，记「已做」。抄两句：

- 宽屏 `ab-true-wide-17chars.png`：

  > RIGHT (after fix) — Q1: Yes, fully visible and not cut. … Q2: Yes. `目标` textarea, `位置` input and `交付` textarea are all fully visible … the mini-map does not cover the button row …

- 窄屏 `ab-true-narrow-17chars.png`：

  > RIGHT (after fix) — Q1: Yes — the button row is fully visible and unclipped … The mini-map does **not** cover it — the mini-map's top edge sits well below the buttons, inside the 任务看板 area. … Q4: No — the form terminates cleanly at the button row …

本通道模型不支持图像输入：`read` 两张 17 角色截图（`after-narrow-rail-form.png`、`before-narrow-rail-form.png`）都返回 `Current model does not support images. The image will be omitted from this request.`。所以这两张图我没看过，报告里没有任何来自看图的判断；需要人看图的话请父会话真看。我这一轮也没有做拼图（montage），32 张单侧截图（默认夹具 16 张在 `/tmp/rel17-cap/`、17 角色 16 张在 `/tmp/rel17-cap17/`）留在 /tmp。

### 1.8 只读预期 — 已记录

`python3 /home/hotjp/.openclaw/workspace/scripts/stratix-mcp.py stratix_task_list '{}'`（脚本缺省地址 `http://127.0.0.1:7724/mcp`，即专用实例）退出码 0，`next_cursor` 为 `null`，共 2 条，都是 `running`：

- `task_1796782818713_1` —— 本单自身（发版验收：派任务表单送进可视区 · 专用实例 1fe9bf86）。
- `task_1796782912289_3` —— 「需要你」收件箱 S3b-2：挂进主屏（右栏披露条入口 + 槽位）+ HTTP 读口接线，分支 `autopilot/needs-you-inbox-s3b2-mount`，`createdAt` 1796782912289。

除本单外在办 1 个。我没有动它们，也没有派单、取消或改任何任务 / 编组任务的状态。

## 2. 验收命令（我自己先跑了一遍，都在钉住的 Node 23.11.1 下）

| 命令 | 结果 |
|---|---|
| `npm run typecheck && npm run typecheck:app && npm run typecheck:tests` | 退出码 0（三条各自先跑 `build:task-engine` 再 `tsc --noEmit`，无 `error TS`） |
| `npx jest src/hud/__tests__/agent-panel.test.ts src/architecture --runInBand` | 退出码 0，`Tests: 88 passed, 88 total` |
| `git diff --check` | 退出码 0、无输出（报告落盘前跑在干净工作区上，是空跑；报告落盘后以暂存区上的 `git diff --cached --check` 为准，它排在提交链的 `git commit` 之前，非 0 就不会提交） |

验收命令没有红过。`packages/task-engine/dist/` 被 `.gitignore` 的 `dist/` 覆盖，typecheck 的构建产物不进提交。

## 3. 总判（逐条口径）

| # | 条目 | 判定 |
|---|---|---|
| 1 | 版本：专用实例 `commit` 以 `1fe9bf86` 开头，`status` = ok，`fresh` = true | PASS |
| 2 | 用例：6 套 88 条全过，滚动 / 布局逻辑有 6 条 jsdom 用例钉着 | PASS |
| 3 | 真浏览器复测：候选 14 / 14 为 true，两侧取证退出码 0，端口无残留 | PASS（候选侧） |
| 3′ | 对照项「修前应为 false」：默认夹具下只相符 3 / 14 | **与派单预期不符（D1）**，不是合并代码的缺陷，请父会话裁 |
| 4 | 证据对应：§2 表原样转录；我用 17 角色夹具重跑 10 格逐格一致 | PASS |
| 5 | 已知未达标：640×1200 × 自定义流水线被小地图盖住，两次都复现 | **未达标**，不判 PASS；已立 `mission_1796754020384_1` |
| 6 | 父会话数字：typecheck ×3、88 条、eslint 0 复跑一致；全量 8848 条没复跑 | 记录（全量沿用父会话） |
| 7 | 看图评审：父会话 + MiniMax-M4 已做；本通道无图像输入 | 已做（沿用父会话），我未做视觉判断 |
| 8 | 只读预期：除本单外在办 `task_1796782912289_3` | 已记录 |

**总判**：专用实例 `1fe9bf86` 上，编组任务点名的验收口径成立 —— 版本对、用例绿、两档视口下「派发」「取消」在视口内且命中、三个输入框可见、取消后详情恢复、三向 typecheck 通过。挂着 1 条已知未达标（640×1200 × 自定义流水线），不判 PASS。全量 jest 与看图两项沿用父会话证据，我没有独立复现。

## 4. 偏差与未验证项

**偏差**

- **D1** 派单写「修前应为 false」，实测默认夹具下只相符 3 / 14（§1.3 表 B）。窄屏用默认夹具复现不了修前缺陷；要窄屏的修前修后对照得用 17 角色夹具。即便换成 17 角色，输入框三项与 `afterCancel.formHidden` 修前也是 true。
- **D2** 加测了一轮 17 角色夹具的 A/B（`EXTRA_CHARACTERS=15`，同三个端口，输出 `/tmp/rel17-cap17/`），不在派单清单里；只写 /tmp，没动 worktree。
- **D3** 加跑了 `npx eslint src/hud/panels/agent-panel.ts --max-warnings 0`，不在派单清单里；只读。
- **D4** 技能 `stratix-worker-dispatch` 读晚了：读它之前已经跑完开工检查、用例、基线解包与第一轮 A/B，而且读技能那次和别的命令同批并行。所有命令都显式 `cd` 进了任务 worktree，没有在默认目录跑过 git。
- **D5** 三条只读的 `node -e` JSON 取数命令没前置钉住的 PATH，用的是默认 node v24.22.1（只解析取证 JSON，不碰仓库代码）。其余 node / npm / jest / typecheck / 取证命令都是 23.11.1。
- **D6** 三向 typecheck 与 17 角色 A/B 两条长命令传了 `awaitResults: true` 仍被 exec 转成后台会话（`warm-cedar:4e7cd4479fea`、`vivid-cloud:4e7cd4479fea`）；按技能用 `process poll` 等到 `Process exited` 才继续，没有带着在跑的命令结束回合。
- **D7** 额外的只读 MCP 调用：`--tools`、`stratix_mission_status`。第一次把键名写成 `missionId`，被拒 `invalid_arguments`（无状态变化）；按 schema 改成 `mission_id` 后成功。
- **D8** 第一次查残留进程的 `pgrep` 宽模式匹配到了本会话自己的命令行（假阳性），换成 `node .*/ab-(dev|fixture|capture)\.mjs` 后无命中。

**未验证**

- 全量 jest（540 套 / 8848 条）没复跑：25 分钟预算内跑不完，沿用父会话数字。
- 看图：本通道模型不支持图像输入，32 张截图都没做过视觉判断，拼图也没做。
- 没有在专用实例 7724 的真实页面上点：复测的是同一提交号（`1fe9bf86`）的 vite dev + 同数据夹具。专用实例页面本身的真机点击不在派单清单内。
- R6（吸底条不透明）的 `getComputedStyle` 探针与像素统计没复跑，沿用父会话记录。

**日志**：`/tmp/rel17_1.log`（jest）、`/tmp/rel17_2.log`（默认夹具 A/B）、`/tmp/rel17_3.log`（三向 typecheck）、`/tmp/rel17_4.log`（jest --verbose）、`/tmp/rel17_5.log`（17 角色 A/B）、`/tmp/rel17_6.log`（eslint，0 字节）、`/tmp/rel17_8.log`（任务列表）、`/tmp/rel17_9.log`（工具名）、`/tmp/rel17_10.log`（编组任务状态）。
