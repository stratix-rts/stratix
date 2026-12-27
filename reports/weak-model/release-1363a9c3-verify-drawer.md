# 发版验收 · 会话抽屉进可视区（mission_1796734849055_11）在新版专用实例真机实跑

## 开工现场

```text
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753778563_3/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/release-1363a9c3-verify-drawer
```

## 执行事实

| 项 | 值 |
|---|---|
| 任务号 | `task_1796753778563_3`（取自派单文本，与 worktree 目录名一致） |
| 实际模型标识 | `newapi/glm-5.4`（运行时上下文 Current model identity） |
| worktree | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796753778563_3/worktree` |
| 分支 | `autopilot/release-1363a9c3-verify-drawer`（Stratix 已建好，未执行 `git checkout -b`） |
| 基点 / HEAD | `1363a9c327f4ebcf98b3230a9c189a7f014916f3`；`git rev-parse --short origin/master` = `1363a9c3`，`git log --oneline 1363a9c3..origin/master` 为空（无漂移） |
| 返修轮数 | 0（首轮即本轮） |
| 一次通过率 | 待父会话复核后才能定 |
| 运行时 | `node -v` → `v23.11.1`；`npm -v` → `10.9.2`（每条命令前置 `env PATH="$(mise where node@23.11.1)/bin:$PATH"`，未用 `mise exec --`） |
| 时间（`date -u`） | 开工 `2026-12-08T18:16:57Z`；实跑 1440×900 `18:23:01Z`–`18:23:32Z`、640×1200 `18:23:32Z`–`18:24:02Z`；补测 `18:25:22Z` |
| 改动范围 | 只写本报告 + `reports/ui-ab/2026-12-09/release-session-drawer/` 下 4 张 PNG；源码、测试、文档一字未动 |
| push / PR / merge / rebase / amend | 全部未做 |
| 未碰 | owner 的 dev 实例（7523 / 7524）、局域网演示（53317）、`.long-run-agent`、主检出；未建角色、未派任务；未点「中断 / 恢复」「从这里分叉」 |
| `docs/WEAK-MODEL-EVAL.md` | 基线上不存在（`grep` 报「没有那个文件或目录」），指标口径无文件可循 |

## 结论：PASS（两视口）

| 视口 | ④ 三点命中 | ④ 抽屉 rect 在视口内 | ⑤ 6 秒后滚动位 / `__siv.length` | ⑥ 关闭 |
|---|---|---|---|---|
| 1440×900 | 3 / 3 | 是（top 120.796875，底边距视口底 504.203125） | 相同（269 / 2） | 抽屉消失，`__siv.length` 2 → 2 |
| 640×1200 | 3 / 3 | **底边超出视口 0.421875px**（在 ≤ 1px 容差内，见下） | 相同（56 / 2） | 抽屉消失，`__siv.length` 2 → 2 |

- 真机未验证项：无（两视口都有会话行、都点到了）。
- 保留意见两条（不改变判定，留给父会话裁决）：**⑤ 的窗口内面板一次都没重画**，「广播后不滚屏」没有被真正触发；**截图没做过视觉判断**（当前模型不支持看图），请父会话真看图。

## 1. 服务版本 —— PASS

```text
$ curl -s http://127.0.0.1:7724/health
{"status":"ok",…,"commit":"1363a9c327f4ebcf98b3230a9c189a7f014916f3","startedAt":1796753720780,
 "build":{"taskEngine":{"packageName":"@stratix-rts/task-engine","status":"fresh","fresh":true,…}}}
$ git -C /home/hotjp/Work/stratix-autopilot merge-base --is-ancestor b62a408258118c67a5288638f42d80dd4a88d4d4 HEAD && echo contains-fix
contains-fix
```

`commit` 以 `1363a9c3` 开头。检查时间 `2026-12-08T18:16:57Z` 之后的第一条命令。

## 2. 修复在源码与运行实例里 —— PASS

```text
$ grep -n "revealDrawer" /home/hotjp/Work/stratix-autopilot/src/hud/panels/session-panel.ts | head -6
325:        if (reveal) this.revealDrawer();
391:    private revealDrawer(): void {
```

运行实例一侧的证据是真机记录器抓到的调用（见 ④）：点行后恰好两次 `[data-role="drawer"]` 上的 `scrollIntoView({ block: 'nearest' })`，第一次抽屉高 75（读取中一帧），第二次高 275（读取结束一帧）；关闭时零次。与 `src/hud/panels/session-panel.ts:325` 的重画路径一致。

滚动容器来自 `src/hud/screens/main-screen-style.ts:450`（`.hud-session-slot { flex: 0 0 auto; max-height: 45%; overflow: auto; }`），挂载点 `src/hud/screens/main-screen-layout.ts:99`。

## 3. 真机实跑（playwright 1.58.2，`executablePath: '/usr/bin/chromium'`，`headless: true`，`args: ['--no-sandbox']`）

### ① 打开

两视口首屏都直接是主屏（`document.title` = `Stratix · 指挥台`），没有「进入」类按钮，没点。`strat-session-panel` 存在且未折叠，shadowRoot 里有 3 行（摘要「3 / 3 条 · 2 进行中」）。

两视口点的都是 DOM 顺序第一行：`session_task_run_1796753967708_6`（`task_run` / `active`，「任务执行：发版验收 · 角色级模型绑定…」，4 事件）—— 别的任务的会话，展开只读历史。

### ② 记录器

`page.addInitScript` 里包了一层 `Element.prototype.scrollIntoView`：每次调用记 `data-role`、入参、调用时 `getBoundingClientRect().height`，再调原函数。

### ③ 点行前对位（只记不判）—— 未触发

| 视口 | 首行展开钮 rect | `window.innerHeight` | 底边 > 视口高？ | 动了谁 |
|---|---|---|---|---|
| 1440×900 | left 1086，top 170.796875，285.984375×67，bottom 237.796875 | 900 | 否 | 无（没调 `scrollIntoView`，没改任何 `scrollTop`） |
| 640×1200 | left 18，top 756.421875，565.984375×67，bottom 823.421875 | 1200 | 否 | 无 |

点前滚动位：1440×900 `div.hud-session-slot` 为 0 / 312 / 305；640×1200 没有可滚祖先。

### ④ 点第一行（`page.mouse.click`，x = 钮左缘 + 14，y = 钮竖向中点，全程没滚）

| 读数 | 1440×900 | 640×1200 |
|---|---|---|
| 点击坐标 | (1100, 204.296875) | (32, 792.849853515625) |
| 该点第一命中 | `span.badge.status`（在展开钮内） | `span.badge.status`（在展开钮内） |
| `[data-role="entry"]` 出现 | 710ms | 593ms |
| 抽屉 top / bottom / height | 120.796875 / 395.796875 / 275 | 925.421875 / 1200.421875 / 275 |
| 抽屉 left / right | 1081 / 1415 | 13 / 627 |
| `top >= 0 && bottom <= innerHeight` | true（900） | **false**（1200；底边超出 **0.421875px**） |
| 1/6 点（y） | 166.630208 → `div.entry-head`，命中 | 971.255208 → `div.entry-head`，命中 |
| 1/2 点（y） | 258.296875 → `div.entry-text`，命中 | 1062.921875 → `div.entry-text`，命中 |
| 5/6 点（y） | 349.963542 → `div.entry-text`，命中 | 1154.588542 → `div.entry-text`，命中 |
| 可滚祖先（`scrollHeight > clientHeight`） | 仅 `div.hud-session-slot.hud-surface[data-role="session-panel"]`：scrollTop **269** / scrollHeight 587 / clientHeight 305（overflow-y auto） | 仅 `div.hud-root`：scrollTop **56** / scrollHeight 1475 / clientHeight 1200（overflow-y auto） |
| `window.__siv` | 2 条：`{role:"drawer", args:[{block:"nearest"}], h:75}`、`{role:"drawer", args:[{block:"nearest"}], h:275}` | 2 条：同形（h:75、h:275） |

**640×1200 的 0.421875px**：抽屉底边内容坐标 1256.421875（视口坐标 1200.421875 + scrollTop 56），滚动口底在 1200，应滚 56.421875px；实测 `scrollTop` 是整数 56，余 0.421875px。推断是滚动偏移按整像素吸附（推断，没读 Chromium 源码求证）。三个采样点都在视口内且第一命中都在抽屉里。

### ⑤ 不擅自滚动（点完行后等 6 秒）

| 读数 | 1440×900 | 640×1200 |
|---|---|---|
| 各层 scrollTop / scrollHeight / clientHeight | 269 / 587 / 305（与 ④ 相同） | 56 / 1475 / 1200（与 ④ 相同） |
| `window.__siv.length` | 2（与 ④ 相同） | 2（与 ④ 相同） |
| 抽屉 rect 与三点 | 与 ④ 逐值相同 | 与 ④ 逐值相同 |
| 窗口内面板 shadowRoot 的 Mutation 计数（合同外补的只观测数） | **0** | **0** |
| 额外再等到首次重画 | 再等 20096ms 仍为 0，滚动位仍 269，`__siv.length` 仍 2 | 再等 20057ms 仍为 0，滚动位仍 56，`__siv.length` 仍 2 |

滚动位与 `__siv.length` 没变，判定成立；但合同的前提「期间至少会重画几次」在这两个样本里没出现——`refresh()` 会整段重写 `main.innerHTML`（`src/hud/panels/session-panel.ts:727`），窗口内零变更说明这 26 秒里没有广播触达面板。**「广播后不滚屏」这一条没有被真正触发，证据偏弱。**

### ⑥ 关闭

| 读数 | 1440×900 | 640×1200 |
|---|---|---|
| `button[data-action="close-drawer"]` rect（文本「关闭」） | left 1363.984375，top 129.796875，42.015625×27 | left 575.984375，top 934.421875，42.015625×27 |
| 在视口内 / 该点第一命中在钮里 | 是 / 是（`button.chip`） | 是 / 是（`button.chip`） |
| 点击坐标 | (1384.992188, 143.296875) | (596.992188, 947.921875) |
| 抽屉 | 消失 | 消失 |
| `window.__siv.length` | 2 → 2（不增） | 2 → 2（不增） |
| 关闭后可滚祖先 | `div.hud-session-slot` 7 / 312 / 305 | 无 |

1440×900 关闭后槽位停在 `scrollTop` 7 而不是 0：内容从 587px 缩回 312px 时浏览器把偏移夹到最大值，面板代码没滚（`__siv.length` 不增）。

### ⑦ 截图（`reports/ui-ab/2026-12-09/release-session-drawer/`，合计 230833 字节 ≈ 225KB，≤ 2MB）

| 文件 | 尺寸 | 字节 | 内容 |
|---|---|---|---|
| `session-panel-expanded-1440x900.png` | 360×305 | 39219 | 展开态：面板在槽内的可见部分（面板宿主 360×587，槽滚到 269，上方列表部分滚出槽外） |
| `session-panel-closed-1440x900.png` | 360×305 | 34491 | 关闭后 |
| `session-panel-expanded-640x1200.png` | 640×573 | 112774 | 展开态：面板可见部分（y 626.42–1200） |
| `session-panel-closed-640x1200.png` | 640×312 | 44349 | 关闭后 |

截图用「面板 rect ∩ 视口 ∩ 裁剪祖先客户区」裁剪，截图动作本身不滚屏。**这四张图没做过视觉判断**（`read` 返回「当前模型不支持看图」），请父会话真看图。

### `pageerror`

两视口实跑各 **0** 条（另：首轮两次实跑与两次只读探查也各 0 条）。`console.error` 每轮 1 条「Failed to load resource: 404」，URL 没被 `response` 事件捕到，与本单修复的关系未查。

## 4. 偏差与观察

「代码已合并但运行实例没有」的迹象：**没有**。`health.commit` 对得上、源码里有 `revealDrawer`、点完行抽屉三点全中、6 秒后滚动位没变。

合同之外的做法与如实记录：

1. **点前加了一道保险**（合同外）：点之前用 `elementsFromPoint` 确认该点第一命中在展开钮里，不在就不点。首轮 640×1200 因此中止——行已在 DOM 里但面板 rect 是 0×0（打开后约 1.0 秒），按坐标会点到 `header.hud-topbar`，脚本没点。重跑时打开后 975ms 已排版，正常点到。0×0 的原因没查（时间预算内没追）。
2. **1440×900 跑了两遍**：首轮 `18:21:10Z`，改脚本（加排版等待、改截图裁剪、加 ⑤ 补测）后 `18:23:01Z` 重跑；两遍读数相同（scrollTop 269，抽屉 120.796875–395.796875，`__siv.length` 2）。本报告抄第二遍。
3. **⑤ 多等了 20 秒**（合同只要求 6 秒）并加了 MutationObserver 计数，都是只观测；目的是看「广播后滚动位变没变」，结果是窗口内没有广播触达面板。
4. 首行的会话是别的任务在跑的会话，展开只读历史，没点行内任何动作钮。
5. 本单不改源码，没跑测试与 typecheck。
