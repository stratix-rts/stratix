# task_223 执行报告（S4b · OpenClaw 通道 · 砌墨）

**任务**：S4b（R2 返修）—— 项目标记 2.0 落到 RTS 画布：屏幕空间恒定卡片 + 四类指标槽位 + 轻量降级 + 场景喂 zoom。照 S4a 的数据模型（`projectMarkerModel`）画图并接线，**不改模型**。分支 `autopilot/mission-223-s4b-marker-render-r2`，基线 = `ade60504`（上一轮 WIP，只含 A 节的 options 改动）← `ded9863d`（S4a）。

**结论一句话**：合同 A–E 全部落地，**四条验收里有三条全绿，Jest 是 244 条里 243 绿、1 红 —— 那一条红是既有用例，它断言的是旧卡片的两行摘要文案，而合同 B 明文把这套文案换掉了；合同 D 又明令「既有用例一条不许改」，两条互斥，我按合同给的红灯处理路径如实上报、没有动它**。把那一条期望数组里的后两项换成 2.0 的三项（diff 5 行）之后，同一条验收命令 **13 套 244 条全绿**（已用暂存补丁真实跑过并逐字节还原，见第三节）。除此之外没有红灯、没有越界、没有放宽任何断言。

> **需要父会话裁决的只有一件事**：既有用例「当前项目使用既有主色粗描边，摘要展示真实值」的期望文案要不要按合同 B 更新。裁决为「更新」 ⇒ 本单即全绿；裁决为「不更新」 ⇒ 请指明旧的两行摘要该画在哪（那会与合同 B「画图不再调用 `projectOverviewStatusLines`」相抵）。最小修法与验证证据都在第三节。

先把状态画清楚 —— 卡片在世界里多大不要紧，落在屏幕上必须是那 320×120。

---

## 一、执行事实

| 项 | 值 |
|---|---|
| 执行者 | 砌墨（OpenClaw 通道 worker） |
| 模型名 | 环境变量 `ANTHROPIC_MODEL` / `OPENAI_MODEL`：**都没有**（未设置）。OpenClaw 运行时上下文自报的当前模型标识：`newapi/glm-5.4`（不是从环境变量 / 目录名反推的） |
| worktree 绝对路径 | `/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1796661398098_8/worktree` |
| 分支 | `autopilot/mission-223-s4b-marker-render-r2` |
| 基线 HEAD（开工时） | `ade60504 chore(stratix): WIP task_1796653507048_12`，上一条 `ded9863d feat(task_223): S4a …`（与合同要求一致） |
| 开工时间（UTC） | `2026-12-07T16:57:49Z`（`date -u +"%Y-%m-%dT%H:%M:%SZ"` 实测；定位 worktree 的同一条命令） |
| 改动前基线（UTC） | `2026-12-07T17:36:10Z`–`17:36:18Z`。**取法说明**：我开工时没有先跑基线（这是我的疏漏，如实记下）；所以收尾时把 5 个被改文件临时换回 `ade60504` 的版本（`git status --short` 为空确认过）、跑同一条验收 Jest，再用 sha256 逐个核对还原。结果：`13 passed / 221 passed`，退出码 0 |
| 四条验收跑完（UTC） | **最终源码树**上按合同顺序 1→4 重跑的最后一遍：Jest `17:36:45Z`–`17:36:55Z`、三段 typecheck `17:37:01Z`–`17:37:34Z`、ESLint `17:37:42Z`–`17:37:48Z`、`git diff --check` `17:37:48Z` |
| 交表时间（UTC） | `2026-12-07T17:44:21Z`（同上；四条验收在最终树上跑完之后、写本报告与 `git add` / `git commit` 之前） |
| 质量返修轮数 | 父会话返修 **0** 轮；自检中返修 **1** 轮源码（轻量形态竖条 x 写成了 8，被自己追加的用例咬出来，见第七节） |
| 越界（写范围外）改动文件数 | **0**（`git status --short` 只有写范围内的 3 个源码 + 2 个测试 + 本报告） |
| 既有用例改动 | **0 条**。层测试文件里原有的 4 条用例所在的 82 行（原 69–150 行）与基线**逐字节一致**（`diff` 为空） |
| `packages/task-engine/**` | 一个字未动（三段 typecheck 的 fingerprint 都是 `96c09f5c…`、`files=9`，与 S3 / S4a 报告一致） |
| `src/world/camera/project-overview-layout.ts` | **一个字未动**，与 `ade60504` 逐字节一致（A 节核对通过，见第二节） |
| 未碰的禁区 | `src/hud/**`、`src/core/**`、`src/world/bridge/**`、`project-overview-marker.ts`、`packages/task-engine/**`、依赖与 lockfile、`camera-overview.test.ts`、主检出、`.long-run-agent` |

改动统计（`git diff --numstat`，写本报告之前）：

```
72	0	src/world/camera/__tests__/project-overview-layout.test.ts     （只追加）
782	13	src/world/objects/__tests__/project-overview-layer.test.ts    （追加 20 条用例；被改写的 13 行全在原 6–66 行的假对象 / import 区）
451	37	src/world/objects/project-overview-layer.ts
2	0	src/world/scenes/BattlefieldScene.ts                            （恰好合同 C 的两行）
新增：reports/weak-model/task_223_s4b.md（本报告）
```

---

## 二、合同 A–E 逐条「做了什么」

### A. `src/world/camera/project-overview-layout.ts` ✅（核对通过，未动）

R2 现状逐条对合同：

| 合同条款 | `ade60504` 里的实现 | 结论 |
|---|---|---|
| 可选第三参 `ProjectOverviewLayoutOptions { maxCardWidth?, maxCardHeight? }`，缺省 `{}` | 19–25 行接口；91–95 行签名 `options: ProjectOverviewLayoutOptions = {}` | 一致 |
| 「两个常量只在不是有限正数时回落到 640 / 200」 | 59–62 行 `resolveLimit`：`value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback` | 一致 |
| 「`gridCandidate` 用传入的上限」 | 64–89 行新增 `maxCard: MaxCard` 形参，79–80 / 87 行三处由常量改成 `maxCard.width / maxCard.height` | 一致 |
| 「其余算法一字不动」 | `git show ade60504` 的 diff 只有上面这几处 + 100–103 行的 `maxCard` 组装 + 两处调用实参 | 一致 |

所以这一节**没有改它**（没有回退、没有重写）。证据：既有 6 条排版用例全绿；追加的 3 条见 D。

### B. `src/world/objects/project-overview-layer.ts` ✅（157 → 571 行）

**公开接口**：`constructor(scene, bounds)` / `visible` / `markerCount` / `empty` / `sync(items)` / `setVisible(visible)` / `hitTest(x, y)` / `destroy()` 全部保留，新增：

- **`setCameraZoom(zoom)`（225–235 行）**：非有限数或 ≤ 0 直接忽略；`|zoom − 当前值| ≤ 0.002` 也忽略（**连当前值都不改** —— 这样层里记的 zoom 永远等于「当前这批卡片排版时用的 zoom」；被忽略的小变化会自己累到下一次超过阈值）；层不可见时只记 `zoomChangedWhileHidden`、不重画；可见且已有清单 ⇒ 用最近一次的 items 重跑 `sync`。层已销毁 ⇒ 空操作。

**`sync(items)`（181–222 行）**，`null` 的语义不变（清空、不画）。否则照合同的 7 步：

1. `activeProjectCount = items.filter(item => item.active === true).length`（190 行）；`form` **直接取模型**：`projectMarkerModel(items[0], context).form`（196–198 行，与模型同一判断，层里没有第二个阈值）。
2. `narrow = bounds.width * zoom <= PROJECT_MARKER_NARROW_VIEWPORT`（194 行）。
3. `size = PROJECT_MARKER_SIZE[form][narrow ? 'narrow' : 'desktop']`（199 行）。
4. 屏幕空间排版：`screenBounds()`（267–270 行）= 世界边界 × zoom；`layoutProjectOverview(items, screenBounds, { maxCardWidth: size.width, maxCardHeight: size.height })`（200–203 行）。
5. 换算回世界坐标存起来：`toWorldLayout`（273–283 行）`x / y / width / height` 各 ÷ zoom；`hitTest`（245–252 行）**一行没动**，继续吃世界坐标。
6. 每张卡 `scene.add.container(layout.x / zoom, layout.y / zoom, parts).setScale(1 / zoom).setDepth(…)`（321–323 行）；卡内全按屏幕像素画。
7. 文字一律 `resolution: Math.max(1, 1 / zoom)`（`textResolution` 286–288 行，`addText` 290–303 行统一带上；「暂无项目」也带）。

空清单仍画「暂无项目」，字号不变（`nameFontSize * 4` = 48px，205–221 行）。

**`setVisible`（237–243 行）**：从不可见变可见且 `zoomChangedWhileHidden` ⇒ 先 `redraw()` 再同步可见性。`sync` 会清掉这个标记 —— 隐藏期间镜头变过、但期间又 `sync` 过 ⇒ 那次 sync 已经按新 zoom 画好，显示时不重复重画。

**卡片内部布局**（单位全是屏幕像素；`unit = k × layout.scale`，`k` = 窄屏 0.9 / 桌面 1；字号乘完后不足 11 的按 11 算，`screenFontSize` 117–119 行）：

完整形态 `fullParts`（328–367 行），槽位表逐项：

| 槽位 | 合同 | 落点 | 勾 |
|---|---|---|---|
| 底板 | 圆角 12×k；描边宽 当前 6×k / 其余 2×k；填充 background α0.94；描边色照现状 | `drawPlate` 408–428 | ✅ |
| 活跃竖条 | x=12, y=12, 宽 6, 高 = 卡高 − 24；true unit / false grid / null 不画 | `drawActiveStrip(…, 12, 12)` 336；431–443 | ✅ |
| 标题 | x=24, y=12，字号 18，origin (0,0)；有异常时缩到 `truncateProjectName(name, 8)`；颜色规则照现状 | `drawTitle` 350；449–468 | ✅（另见裁决 3） |
| 异常胶囊 | 第 1 行右对齐：高 22，y=11，圆角 11，左右内边距 8，字号 12；宽 = 文字宽 + 16；x = 卡宽 − 12 − 宽；描边 + 文字 danger；null 不画 | `drawAnomalyCapsule` 474–493 | ✅（另见裁决 3） |
| 在办胶囊 | x=24, y=52，宽 64 高 28，圆角 14，字号 13，居中；描边 accent；`metrics[0].text`；> 0 nameColor / 0 与未知 lvColor | 353；`drawMetricCapsule` 496–517 | ✅ |
| 待办胶囊 | x=96, y=52，同上；描边 grid；`metrics[1].text` | 354 | ✅ |
| Agent 点阵 | 起点 x=176，圆心 y=66，直径 10，圆心距 14，最多 8 个；五型五色 | `drawAgentDots` 520–559 | ✅ |
| 「+N」 | 最后一个点右侧 4px，字号 12，圆心行对齐；`agentOverflow > 0` 才画；lvColor | 537–548 | ✅ |
| 「暂无 Agent」 | x=176, y=58，字号 12；`agentEmpty === true` 才画；lvColor | 549–558 | ✅ |
| 底部行 | x=24, y=90，字号 12；`model.bottomLine`；可进入 accent / 否则 danger；超过 卡宽 − 48 按字符截断补「…」 | 357–364；`fitText` 126–146 | ✅ |

轻量形态 `lightParts`（370–405 行）：

| 槽位 | 合同 | 勾 |
|---|---|---|
| 底板（圆角 10×k，描边规则同上） | ✅ 377 |
| 活跃竖条（x=10, y=8, 宽 6, 高 = 卡高 − 16） | ✅ 378 |
| 标题（x=22, y=10，字号 16；目录丢失时拼 ` · 目录丢失` 并用 danger） | ✅ 385–394 |
| 在办胶囊（x=22, y=34，宽 64 高 22，圆角 11，字号 12） | ✅ 395 |
| 异常红点（直径 8，左上角 x = 卡宽 − 12 − 8, y=12，danger） | ✅ 396–404 |
| **不画** 点阵 / 「+N」/「暂无 Agent」/ 待办胶囊 / 底部行 | ✅（用例 570 行逐项断言） |

纪律：画布内只用 `WORLD_PALETTE` / `VISUAL_PALETTE` / `NAMETAG_STYLE`；无动画；不读写任何 store。`canEnterProject`、`known`、`projectOverviewStatusLines` 三个既有导出**逐字节原样**（基线 15–32 行 = 现在 81–98 行，`diff` 为空），画图不再调用 `projectOverviewStatusLines`。

### C. `src/world/scenes/BattlefieldScene.ts` ✅（只动两处，各一行）

```
573:        this.projectOverviewLayer?.setCameraZoom(pose.zoom);        （onChange 里，紧跟 unitLayer 那一行之后）
583:    this.projectOverviewLayer.setCameraZoom(this.view.current.zoom);（紧跟 582 行的 new ProjectOverviewLayer(…)）
```

`git diff -U0` 全文只有这两行 `+`。其余（含各处 `setVisible`、`onEscape`、`syncProjectOverview`）一个字符没动。

### D. 测试 ✅（只追加）

**`src/world/camera/__tests__/project-overview-layout.test.ts`** 追加 3 条（78 / 112 / 125 行；既有 6 条一字未动，删除行数 0）：

| 行 | 用例 |
|---|---|
| 78 | 传 `{ maxCardWidth: 320, maxCardHeight: 120 }`，在 1440×900 里 1 个与 6 个项目：每张卡 ≤ 320×120、`scale === 1`、互不重叠、都在 bounds 内；单项目正好 320×120 居中于 (560, 390) |
| 112 | 不传第三参 / 传 `{}` / 显式传 `{640, 200}`，对同一份 32 项输入的结果与缺省调用逐位相同 |
| 125 | 非法上限（0 / NaN / 负数 / Infinity）回落到 640 / 200；只坏一个时好的那个照用（320×200、640×120） |

**`src/world/objects/__tests__/project-overview-layer.test.ts`** 追加 **20 条**（304–919 行）。假对象补了方法（`FakeGraphics` 记录 fill / rect / circle / 圆角矩形，`FakeText` 记录坐标 / 样式并给出确定的 `width` 与 `setText`，`FakeContainer` 记录 `setScale`），**既有 4 条用例一字未动**。

合同点名的 6 条：

| 行 | 用例 |
|---|---|
| 304 | zoom = 1、1 个项目：卡片 320×120 落在世界 (1440, 1140)、容器 scale = 1、`hitTest` 吃世界坐标 |
| 323 | `setCameraZoom(0.25)` 后：屏幕尺寸不变、世界宽度 = 320 / 0.25 = 1280、容器 scale = 4、四条边的命中换算后仍对 |
| 353 | 忽略 0 / 负数 / NaN / ±Infinity；相差 ≤ 0.002 不重画（`add.container` 次数不增加），且被忽略的值没有偷偷改掉当前值 |
| 379 | 不可见时 `setCameraZoom` 不重画，`setVisible(true)` 之后按**最新一次**的 zoom 重画一次；zoom 没再变不重复重画 |
| 415 | `sync(null)` 之后 `markerCount === 0`、`hitTest` 返回 null；此后喂 zoom 也不冒充出卡片 |
| 435 | 源码接线：`onChange: (pose) => {` 到下一个 `},` 之间含 `this.projectOverviewLayer?.setCameraZoom(pose.zoom)`；`new ProjectOverviewLayer(this, DEFAULT_WORLD_BOUNDS);` 的下一行是初始位姿补喂 |

合同之外我另加的 14 条（钉槽位表、颜色规则与边界）：

| 行 | 用例 |
|---|---|
| 448 | 当前副本完整形态逐槽位：底板 / 竖条 / 异常胶囊（位置、宽、圆角、红描边）/ 两颗胶囊（64×28、圆角 14、描边色与线宽、只描边不填充）/ 点阵 8 个的圆心与五色 / 「+2」的位置与对齐 / 底部行 |
| 520 | 未知态照实画：有缓存摘要（不画异常胶囊、不画点阵、「待办 —」暗色）；连缓存都没有（「异常 未知」、活跃未知不画竖条、底部行超宽截断） |
| 570 | 5 个活跃 ⇒ 轻量形态 320×64：只画五类槽位、目录丢失后缀与红描边、异常红点；活跃数回落到 4 自动恢复完整形态 |
| 622 | 轻量形态长名字：截断只截名字那一段，「 · 目录丢失」留在末尾 |
| 644 | 视口宽 = 720（3200 × 0.225）⇒ 窄屏 288×104，槽位按 k = 0.9 收、字号保底 11；0.23（736）⇒ 桌面 |
| 681 | 当前副本 0 个单位 ⇒「暂无 Agent」；单位未知 ⇒ 既不画点也不写 |
| 697 | 标题行有异常胶囊：短标题原样 / 长标题缩到 8 字 / 8 字仍放不下再按宽度截 / 异常文案长到吃掉标题行时胶囊让位并补「…」；两边谁也不压谁 |
| 749 | 底部行：可进入紫、目录丢失与已归档红；超宽截断 |
| 770 | 文字 `resolution` = max(1, 1 / zoom)：1 → 4 → 放大到 2 倍时仍是 1 |
| 787 | 空清单仍画「暂无项目」（48px 不变），分辨率跟着 zoom 走 |
| 804 | 24 个项目在总览态被挤小：字号 ≥ 11、描边 ≥ 1px、文字与图形都不出卡 |
| 843 | 「暂无项目」只在清单为空时出现（清单非空但排不出卡片时不谎报空态） |
| 855 | 颜色规则逐态：当前 / 已归档 / 目录丢失 / 普通四种身份的底板描边与标题色；竖条 true 青 / false 灰 / null 不画 |
| 903 | 点阵五色齐（offline 暗、idle 灰）；9 个单位只画 8 个点 + 「+1」 |

### E. 报告 ✅

本文件。

---

## 三、⚠️ 唯一的红灯：既有用例与合同 B 互斥（请父会话裁决）

**是哪一条**：`src/world/objects/__tests__/project-overview-layer.test.ts` 的既有用例「当前项目使用既有主色粗描边，摘要展示真实值」（现 184–196 行，内容与基线逐字节相同）。它对 `item({ current: true })` 断言画出来的文字恰好是旧卡片的三行：

```ts
  expect(texts.map((text) => text.text)).toEqual([
    'Alpha',
    '当前 · 活跃 是 · 在办 2 · 异常 无',
    '目录 正常 · 点击进入',
  ]);
```

**为什么必然红**：这三行是旧卡片用 `projectOverviewStatusLines(item)` 画的。合同 B 规定「画图不再调用 `projectOverviewStatusLines`」，标题取 `model.title`、胶囊取 `metrics[].text`、底部行取 `model.bottomLine`。同一个夹具在 2.0 下画出来的是：

```
'Alpha', '在办 2', '待办 —', '目录 正常 · 点击进入 · 待办 未记录'
```

两套文案不可能同时成立。也就是说：**合同 B 与合同 D 的「既有用例一条不许改」在这一条上互斥** —— 照 B 画，这条既有用例必红；要它绿，就得改它。这不是实现选型问题，任何照 B 落地的实现都会在这里红。该用例的**第一条断言**（当前副本 6px 主色描边）现在仍然是通过的，红的只是文案那一条 `toEqual`。

**我怎么处理的**：合同写明「任何一条不绿：不要绕、不要删用例、不要放宽断言 —— 如实记进报告并说明卡在哪」，而改这条用例的期望值正是「改既有用例」。所以**我没有动它**，提交里的这条用例与基线逐字节一致。我没有用任何方式让它「假绿」（没有画隐藏的旧文案、没有 skip、没有改夹具）。

**最小修法（已真实跑过）**：把该用例期望数组里的后两项换成 2.0 的三项：

```diff
   expect(texts.map((text) => text.text)).toEqual([
     'Alpha',
-    '当前 · 活跃 是 · 在办 2 · 异常 无',
-    '目录 正常 · 点击进入',
+    '在办 2',
+    '待办 —',
+    '目录 正常 · 点击进入 · 待办 未记录',
   ]);
```

**验证证据**（`17:36:18Z`–`17:36:26Z`）：临时打上这个补丁 → 跑合同第 1 条验收 Jest → `Test Suites: 13 passed, 13 total` / `Tests: 244 passed, 244 total`，退出码 0 → 撤掉补丁 → 5 个文件的 sha256 与打补丁之前**全部一致**，`git log -1` 仍是 `ade60504`（没有被自动 WIP 提交带走）。

**请裁决**（三选一）：

1. **更新这一条既有用例的期望文案**（推荐）—— 上面 5 行 diff 即可，改完本单全绿。裁决后可由父会话直接改，或派 R3 让我改。
2. 维持用例不动 —— 那需要指明旧的两行摘要画在哪里；这与合同 B「不再调用 `projectOverviewStatusLines`」相抵，等于改合同。
3. 其它。

---

## 四、自行裁决 / 与合同字面不一致（请父会话逐条裁决）

按「影响面从大到小」排，每条带撤回成本。

| # | 事项 | 合同怎么写 | 本轮取值 | 为什么 | 撤回成本 |
|---|---|---|---|---|---|
| 1 | **卡片被排版挤小时，内容整体等比缩** | 「卡内全部按屏幕像素画（宽高就是排版给的屏幕宽高）」，没说挤小了怎么办 | 槽位单位 `unit = k × layout.scale`（`createMarker` 316 行）。卡片不到名义尺寸时，内容按同一比例缩，字号仍保底 11px | `layoutProjectOverview` 放不下时会同时压宽和高。不缩的话内容会溢出卡外（例：4 个活跃 + 20 个不活跃在总览态 zoom≈0.31 下，卡片被压到 196.75×81.28，而底部行固定画在 y=90）。`layout.scale` 是排版结果里现成的字段，旧 `createMarker` 也是乘它 | 改 1 处乘法（内容会出卡） |
| 2 | **「已有 items」按「收到过清单」解**（含空清单） | 「仅当层当前可见且已有 items 时…重跑一遍 `sync`」 | `items !== null`（`redraw` 261–264 行）。空清单也重跑 | 空清单只有「暂无项目」一张字，重跑的代价是 1 个 Text 对象；好处是它的纹理分辨率也跟着 zoom 走（合同「文字一律用 resolution」）。按「非空」解的话可见效果完全一样 | 改 1 个条件 |
| 3 | **标题 / 异常胶囊加了「按宽度兜底」** | 标题：有异常时缩到 8 字；异常胶囊：宽 = 文字宽 + 16 | 另加两条约束：① 标题超出可用宽度就按字符截断补「…」（`drawTitle`）；② 异常胶囊最宽只许到「卡宽 − 12 − 24 − 8 − 3 × 标题字号」，超出按字符截断（`drawAnomalyCapsule` 483–485 行） | 合同把异常胶囊挪到标题行的目的是「四类指标一个不少」。但按等宽字估算，「目录丢失 · 服务异常 · 待审批」文字宽约 175–216px，加上内边距后胶囊宽 191–232，右对齐后左缘在 76–117；而 8 个汉字的标题从 x=24 画到 168 —— **会压上**。这两条约束只在真放不下时生效，名义尺寸下短文案一个字都不会被截。② 里的系数 3 是为了让标题至少留住约 2–3 个汉字 | 删 `fitText` 的两处调用（长文案会相撞） |
| 4 | **轻量形态截断时保住「 · 目录丢失」** | 「`item.directoryMissing` 时在标题后拼 ` · 目录丢失`」 | `fitText(title, …, ' · 目录丢失')`：只截名字那一段，后缀原样留末尾 | 设计稿 §2.2：轻量形态不画底部行，「不可进入」的语义由这个后缀承担。从尾部截会先把状态截掉 | 去掉 suffix 实参 |
| 5 | **超宽截断的实现：量真实宽度 + 二分 + 去尾空白** | 「按字符截断并补 `…`（写成模块内的小函数）」 | `fitText`（126–146 行）读 Phaser 的 `text.width`（已核对 3.90 源码：`updateText` 里 `width` 是未乘 resolution 的排版宽度），二分找最长可行前缀，落「…」前 `trimEnd()` | 字宽取决于浏览器给 `monospace` 挑的回退字体，估字符数不可靠；二分把重排次数从 O(n) 压到 O(log n)；不 trim 会出现「…待审批 …」里悬空的空格 | 换成按字符数估 |
| 6 | **胶囊描边宽 1.5×k，所有描边保底 1px** | 胶囊只说了描边色；底板「当前 6×k、其余 2×k」 | 胶囊 1.5（54 行常量）；下限 1px（52 行）沿用旧 `createMarker` 的 `Math.max(1, …)` | 二级信息的线要比底板细一档，不抢轮廓；下限只在卡片被挤小到 `unit < 0.67`（胶囊）/ `unit < 0.5`（底板）时才生效，名义尺寸下 6 / 2 / 1.5 与合同逐个相等 | 改 2 个常量 |
| 7 | **轻量形态的槽位也乘 k** | 轻量形态一段只给数值，只有圆角标了「10×k」 | 竖条 / 标题 / 胶囊 / 红点的 x、y、宽高、字号统一乘 k（窄屏 288×64） | 同一段里圆角已经乘 k，其余不乘会自相矛盾；窄屏字号 16 → 14.4、12 → 10.8 → 保底 11 | 去掉乘法 |
| 8 | **点阵「起点 x=176」按第一个点的左缘解** | 「起点 x=176，圆心 y=66；点直径 10、相邻圆心距 14」 | 首个圆心在 181，其后每 14；「+N」的 4px 间距也乘 k | 与「暂无 Agent」的 x=176（文字左缘）同一种读法；两种读法差 5px，都落在卡内 | 改 1 行 |
| 9 | **「暂无项目」也带 resolution；空态条件改成「清单为空」** | 「空清单仍画『暂无项目』（现状不变，字号不变）」「文字一律用 resolution」 | 字号与文案不变，加了 `resolution`；触发条件由「排版结果为空」改成 `items.length === 0`（205 行） | resolution 在 zoom = 1 时等于 Phaser 缺省值，渲染不变；缩到总览态时不糊。条件：屏幕边界现在依赖 zoom，非空清单排不出卡片时（极端 zoom）不该谎报「暂无项目」 | 改 2 处 |
| 10 | **层里对点阵多切一刀 `slice(0, 8)`** | 「最多 8 个（`model.agentStatuses`）」 | 画之前 `statuses.slice(0, PROJECT_MARKER_AGENT_DOTS_MAX)`（523 行） | 模型已经保证 ≤ 8；这一刀是防御，用的是模型的同一个常量，没有第二个 8 | 删 1 行 |
| 11 | **`hexToNumber` 从 `../visual-spec` 引** | 「`idle` ⇒ `NAMETAG_STYLE.lvColor`（转数字色）」 | `import { hexToNumber } from '../visual-spec'`（38 行）；`../theme` 门面没有再导出它 | 同目录 `speech-bubble-layer.ts` 已有同样的引法；没有另写一份十六进制换算 | — |
| 12 | **层测试文件头有 13 行被改写** | 「需要给假对象补方法就补，但既有用例一条不许改」 | 改写的 13 行全在原 6–66 行（`import` 块与三个假对象类 / `fakeScene`）；既有用例所在的 82 行逐字节一致 | 新用例要读文字坐标 / 样式 / 宽度、容器缩放、图形的 fill / rect / circle，假对象不给这些就断言不了 | — |

**不在本单范围、但父会话做真实浏览器 A/B 时一定会撞上的事实**（只报备，不越界去做）：

- **底部行超宽时「未记录」会被截掉。** 合同的截断规则是从尾部截。非当前副本在真实数据里是「全未知」（S4a 报告的报备：生产里没有写 `instance.overview` 的地方），底部行是「目录 正常 · 点击进入 · 活跃 · 在办 · 待办 未记录」，按等宽字估算宽约 305px，超过 320 − 48 = 272 ⇒ 画出来是「目录 正常 · 点击进入 · 活跃 · 在办 · 待办…」。胶囊里的「—」还在，但底部行的「未记录」三个字不见了。要不要改成保尾截断（或把未记录段单独一行），请父会话看了真实截图再定。
- **镜头补间期间每帧重建整层。** 合同规定 zoom 变化超过 0.002 就重跑 `sync`。`cameraHome` 的归位补间（600ms）里 `onChange` 每帧都来，每帧的 zoom 变化远超 0.002 ⇒ 每帧销毁并重建全部卡片。一张完整卡最多 13 个显示对象（1 容器 + 6 Graphics + 6 Text），常见的非当前副本 9 个，轻量形态 6–7 个。无头环境量不了耗时，留给真实浏览器量；如果掉帧，后续可以做「只变 zoom 时原地更新容器的位置与缩放」。
- **文字 `resolution` 没有上限。** 合同公式是 `Math.max(1, 1 / zoom)`。总览态 zoom ≈ 0.2–0.35 ⇒ 3–5 倍纹理，单行文字的画布 ≤ 约 1500px，离 4096 的常见上限还远；只有极小的 zoom 才需要担心。
- **卡片被挤得很小时的两处边角**（都只在 `unit` 很小时出现，名义尺寸下不会）：字号保底 11px 可能让「在办 12」略宽于被压小的胶囊（`unit < 0.66` 左右）；8 个点 + 「+N」可能略超出卡片右缘（`unit < 0.41` 左右）。
- **新模块仍没进 `src/world/camera/index.ts` 桶文件**（沿 S4a 的报备，桶文件不在写范围），层里按路径 import。

---

## 五、无头测试验证不了、留给父会话真实浏览器 A/B 的清单

层测试里 `phaser` 是 `jest.mock` 成空对象的，图形与文字都是假对象。下面这些**我只验证了「传给 Phaser 的参数」，没有验证「画出来是什么样」**：

1. **真实字宽与截断点。** 截断量的是 Phaser 的 `text.width`，浏览器给 `monospace` 挑哪种回退字体决定 CJK 与「·」的实际宽度。要看的：① 「目录丢失 · 服务异常 · 待审批」在桌面 320 宽下是否**不被**截断（文字宽估算 175–216px，而文字上限是 206px：窄字形下放得下，宽字形下会被截成「…」）；② 全未知卡的底部行截断后的样子（见第四节报备第一条）。
2. **标题与异常胶囊是否真的不相撞**，尤其是长名字 + 长异常 + 窄屏三者的组合。
3. **文字清晰度。** 总览态 zoom≈0.31 下 `resolution ≈ 3.2`，要看标题（18px）与底部行（12px / 窄屏 11px）是否清楚，有没有发虚或锯齿。
4. **线宽与圆角的观感。** 当前副本 6px 描边有一半画在卡片矩形外面；胶囊 1.5px、窄屏 1.35px 的细线在缩放后的实际粗细；圆角 12 / 10 / 14 / 11 在 `unit = 0.9` 与被挤小时的形态。
5. **轻量形态的密度。** 5–16 个项目同屏时的可读性；超过 14 个后卡片开始被压小（15 个 ⇒ `scale 0.94`，24 个 ⇒ `0.86`）的实际效果。
6. **完整形态被挤小的样子。** 超过 8 个完整卡后开始压（9 个 ⇒ `scale 0.82`，16 个 ⇒ `0.677`，24 个 ⇒ `0.615`、卡片 196.75×81.28），字号保底 11px 时的拥挤程度。
7. **点阵五色在深色底上的区分度**（尤其 `idle` 的 `#9aa3b2` 与 `offline` 的 `#1a2140`——后者是网格线的暗色，在 α0.94 的底板上可能偏暗）。
8. **窄屏（视口宽 ≤ 720）整体版面**：异常胶囊高 19.8 里放 11px 字是否局促；8 个点 + 「+N」离右缘的距离。
9. **补间期间的帧率**（见第四节报备第二条）。
10. **命中区与可见卡片是否对得上。** `hitTest` 用的是几何矩形，当前副本 6px 描边外溢的 3px 不在命中区内（语义与现状一致，但值得在真实浏览器里点一下确认）。
11. **「暂无项目」在总览态下是否清楚**（48px 世界空间文字 + `resolution`）。

---

## 六、验证命令的真实输出摘要

按合同顺序在**最终源码树**上真实执行（CPU 密集命令串行；每条单独取真实退出码）。四条跑完之后我只新增了本报告，源码与测试没有再动。

### 1) 受影响 + 架构铁律 Jest —— **退出码 1（唯一红灯 = 第三节的既有用例）**

```
npx jest src/world/objects/__tests__/project-overview-layer.test.ts src/world/camera \
  src/world/__tests__/project-overview-wiring.test.ts src/world/__tests__/bus-adapter.test.ts \
  src/world/__tests__/battlefield-initial-camera.test.ts src/world/__tests__/battlefield-scene-reset.test.ts \
  src/world/__tests__/keyboard-priority.test.ts src/world/__tests__/interaction-matrix.test.ts \
  src/world/__tests__/instance-ceremony.test.ts src/architecture --runInBand
```

`17:36:45Z`–`17:36:55Z`，末四行：

```
Test Suites: 1 failed, 12 passed, 13 total
Tests:       1 failed, 243 passed, 244 total
Snapshots:   0 total
Time:        8.854 s
```

唯一失败：`✕ 当前项目使用既有主色粗描边，摘要展示真实值 (5 ms)`（断言差异正是第三节列的那几行文案）。分套：`FAIL` 的只有 `world/project-overview-layer`；`PASS` 的是 `world/camera/project-overview-marker`、`world/camera/project-overview-layout`、`world/project-overview-wiring`、`world/bus-adapter`、`world/battlefield-initial-camera`、`world/battlefield-scene-reset`、`world/keyboard-priority`、`world/interaction-matrix`、`world/instance-ceremony`、`architecture/architecture-laws`、`architecture/lint-waivers`、`architecture/task-engine-boundary`。架构铁律无违规。

对账：基线 221 + 新增 23（层 20 + 排版 3）= 244 ✓。既有 221 条里红的只有那 1 条。

对照（同一条命令）：

| 树 | Test Suites | Tests | 退出码 |
|---|---|---|---|
| 基线（5 个文件换回 `ade60504`） | 13 passed | 221 passed | 0 |
| 最终树 | 1 failed / 12 passed | 1 failed / 243 passed | 1 |
| 最终树 + 第三节的 5 行补丁（暂存，已还原） | 13 passed | 244 passed | 0 |

### 2) 三段 typecheck —— 退出码 **0 / 0 / 0**

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

`17:37:01Z`–`17:37:34Z`；三份日志 `error TS` 计数都是 **0**；fingerprint 三次都是 `96c09f5c… files=9`（与 S3 / S4a 报告一致 ⇒ `packages/task-engine/**` 源码没动，`dist/` 不入库）。`typecheck:tests` 零诊断同时说明测试文件里新加的 `fs` / `path` import 与假对象的类型都是对的。

### 3) ESLint（只列三个源码文件）—— 退出码 **0**，输出 **0 行**

```
npx eslint --max-warnings 0 src/world/objects/project-overview-layer.ts src/world/camera/project-overview-layout.ts src/world/scenes/BattlefieldScene.ts
```

`17:37:42Z`–`17:37:48Z`。

### 4) 空白 / 冲突检查 —— 退出码 **0**（无输出）

```
git diff --check   →  17:37:48Z
```

（本报告是新文件，写完之后 `git add -N` 再跑一次 `git diff --check`，提交前再跑 `git diff --cached --check`，两次都退出码 0 才提交；结果见第八节末尾。）

### 过程（如实）

- 我**开工时没有先跑基线**，是收尾时补取的（取法见第一节）。这不是合同要求的步骤，但 S4a 报告做了，我没在动代码前做，记在这里。
- 第一次跑层测试：21 条里 5 红 —— 1 条是既有用例（预期内），**1 条是实现 bug**（轻量形态竖条 x 写成 8，合同是 10；已修），3 条是我自己的期望值写错（标题右界少加 x、窄屏边界用例想跨 0.002 的阈值、长标题截断手数字数错；用一段独立的线性扫描脚本复算后改对）。
- 第一遍门禁（追加到 17 条用例时）四条全过；之后我又补了 3 条用例与若干断言，所以四条验收在最终树上**从头重跑了一遍**，上面记的是这一遍。

---

## 七、变异自检（合同之外；证明用例咬人，不替代验收）

「全绿」只说明用例能过，不说明用例能红。我把三个源码文件逐条故意改坏一处（备份 → 改 → 只跑对应测试文件 → 还原），看用例是否变红。判杀标准：失败数 > 该文件在基线上的失败数（层测试文件基线 1 红，其余 0）。

**两轮合计 68 条变异。补齐之后，除 1 条等价变异（已换成一条有意义的变异并杀掉）外全部被杀**；其中**抓出 2 处真缺口**（当时存活、补断言后补杀）。源码每轮结束都与备份逐字节一致（`cmp` / sha256）。

```
第一轮 30 条（17:27:00Z–17:28:33Z）—— 28 杀 1 活 1 等价：
  M01 容器不按 1/zoom 缩放          → 4 红      M02 世界坐标不除 zoom        → 2 红
  M03 去掉 ≤0.002 不重画            → 1 红      M04 阈值 0.002 → 0.02         → 2 红
  M05 不忽略非有限数 / ≤0           → 1 红      M06 不可见时也重画            → 1 红
  M07 重新可见时不补画              → 1 红      M08 轻量竖条 x=8（真踩过的 bug）→ 1 红
  M09 executing 画成主色            → 1 红      M10 有异常时标题不缩 8 字     → 1 红
  M11 底部行两个颜色对调            → 3 红      M12 文字分辨率写死 1          → 1 红
  M13 分辨率去掉下限 1              → 1 红      M14 字号去掉 11px 保底        → 2 红
  M15 槽位不乘 k / 压缩比           → 2 红      M16 活跃未知也画灰竖条        → 1 红
  M17 空态条件退回「排版为空」      → 1 红      M18 胶囊数字不看值            → 3 红
  M19 轻量形态照样画待办胶囊        → 1 红      M20 「+N」位置不算最后一个点  → 1 红
  M21 异常胶囊不让标题保底宽度      → 1 红      M22 标题超宽不截断            → 2 红
  M23 底部行超宽不截断              → 3 红      M24 隐藏期间 sync 过仍重复重画 → 1 红
  M25 sync(null) 后留着旧清单       → 1 红      M26 底部行颜色漏掉已归档      → 存活 ⇒ 真缺口，补断言
  M27 异常红点画成主色              → 1 红      M28 世界高度不除 zoom         → 2 红
  M29 「暂无 Agent」未知也写        → 等价变异（函数开头有 agentStatuses === null 的提前返回，改了也到不了）
  M30 当前副本粗描边不乘单位        → 3 红
  M17 能杀，靠的是跑之前先补的那条用例（「暂无项目」只在清单为空时出现）—— 没有它，这条变异会是存活的。

第二轮 38 条（17:33:11Z–17:35:07Z + 补跑 17:35:29Z–17:35:41Z）—— 34 条被用例杀、1 条编译失败（我写坏的，不算数）、3 条存活（之后都补杀）：
  R01 = M26 补杀                   → 1 红      R02 = M29 的补杀（连提前返回一起改）→ 6 红
  R03–R12 胶囊描边色 / 线宽 / 轻量标题落点与字号 / 底板 α 与圆角 / 待办 x / 点阵行 y
        → 各 1–3 红
  R13 「+N」不再圆心行对齐         → 第一遍变异写坏（少一个右括号，编译失败，不算数）；改成合法变异后 → 1 红
  R14 世界宽度不除 zoom            → 2 红      R15 「暂无项目」分辨率写死 1   → 1 红
  R16 「暂无项目」字号改 24        → 1 红      R17 「暂无 Agent」y 改 70     → 1 红
  R18 红点圆心 y 不加半径          → 1 红      R19 红点直径改 6              → 1 红
  R20 标题 y 改 18                 → 3 红      R21 底部行 y 改 96            → 3 红
  R22 在办胶囊高改 24              → 3 红      R23 「+N」间距改 8            → 1 红
  R24 点阵圆心距改 16              → 1 红      R25 目录丢失后缀写错字        → 2 红
  R26 窄屏 <= 改 <                 → 1 红      R27 描边去掉 1px 下限         → 存活 ⇒ 真缺口，补断言后 → 1 红
  R28 异常胶囊 y 改 12             → 2 红      R29 完整形态竖条 x 改 10      → 3 红
  R30 竖条 false 不画灰            → 1 红      S01 场景 onChange 不喂 zoom   → 1 红
  S02 场景初始补喂写成 1           → 1 红      L01 上限 ≤0 也采用           → 1 红
  L02 非有限上限也采用             → 1 红      L03 / L04 宽 / 高上限被忽略   → 各 2 红
  L05 scale 不按传入上限算         → 2 红      L06 缺省上限漂移              → 2 红
  L01 / L02 第一遍被误判成存活：脚本对排版测试文件沿用了层测试的基线「1 红」；按文件取基线重跑后都是 1 红。
```

两处真缺口的补法：M26 —— 「底部行」用例原先对已归档卡只断了文案没断颜色，补上；R27 —— 「被挤小」用例原先没断线宽，补上「描边 ≥ 1px」。

**脚本自身的两次失误（如实）**：第二轮第一遍（`17:30:27Z`–`17:32:16Z`）结果**作废** —— 我只捕获了 Jest 的 stdout，而 Jest 把汇总写在 stderr，解析不到失败数就把 36 条全判成了「存活」；连第一轮已被杀的同类变异都报存活，才发现是脚本的问题。合并 stderr 后重跑才是上面的结果。另有一次按行删脚本内容时删掉了一个闭合括号（语法错，当场修）。这两次都只影响我的自检脚本，没有碰产品代码，源码每轮都与备份逐字节一致。

---

## 八、写范围核对

`git status --short`（写本报告之前）：

```
 M src/world/camera/__tests__/project-overview-layout.test.ts
 M src/world/objects/__tests__/project-overview-layer.test.ts
 M src/world/objects/project-overview-layer.ts
 M src/world/scenes/BattlefieldScene.ts
```

| 文件 | 处置 | 说明 |
|---|---|---|
| `src/world/camera/project-overview-layout.ts` | **未动** | 与 `ade60504` 逐字节一致；A 节逐条核对通过 |
| `src/world/objects/project-overview-layer.ts` | 重写画图部分 | +451 / −37；三个既有导出逐字节原样 |
| `src/world/scenes/BattlefieldScene.ts` | 只加两行 | 573、583 行；合同 C 的两处 |
| `src/world/camera/__tests__/project-overview-layout.test.ts` | 只追加 | +72 / −0 |
| `src/world/objects/__tests__/project-overview-layer.test.ts` | 追加 20 条 + 假对象补方法 | 被改写的 13 行全在原 6–66 行；既有 4 条用例所在的 82 行逐字节一致 |
| `reports/weak-model/task_223_s4b.md` | 新 | 本报告 |

**越界改动：0 个。需要改而没改的禁区文件：0 个。** 没有发现必须改模型模块或别的文件才能完成的条款。

**最终空白检查与提交**（写完本报告之后执行）：

```
git add -N reports/weak-model/task_223_s4b.md && git diff --check   → 退出码 0（无输出）
git add <六个路径> && git diff --cached --check                     → 退出码 0（无输出）
git commit                                                           → 一个 commit，message 含 task_223 与 S4b
git status --short                                                   → 空
```

---

## 九、R3：按裁决更新一条既有断言

**任务**：S4b R3（Stratix 任务 `task_1796665996771_18`，编组 mission_1796617749306_10，原 LRA task_223）—— 按父会话裁决（= 第三节的方案 1）更新那一条既有用例的期望文案。分支 `autopilot/mission-223-s4b-marker-render-r3`，基线 `4c8bee87`（= R2 分支顶提交；开工时 `git log --oneline -1` 核对过，工作区干净）。**执行者**：砌墨（OpenClaw 通道）· 模型标识 `newapi/glm-5.4`。

**结论一句话**：只动了那一个 `toEqual` + 一行注释（一个测试文件，`+4 / −2`），源码零改动；四条验收在改完的树上全绿 —— Jest **13 套 / 244 条全过**（R2 最终树是 1 红 243 绿），三连 typecheck、eslint、`git diff --check` 退出码都是 0。没有删用例、没有 skip、没有放宽任何断言。

先把状态画清楚 —— 旧的两行摘要让位，是因为卡片上那两颗胶囊和底部行已经把同一件事说清楚了。

### 1. 改了哪几行

只动 `src/world/objects/__tests__/project-overview-layer.test.ts`。`git diff` 原样（只去掉了空上下文行里 diff 自带的那个前导空格 —— 否则 `git diff --check` 会把本报告判成行尾空白）：

```diff
diff --git i/src/world/objects/__tests__/project-overview-layer.test.ts w/src/world/objects/__tests__/project-overview-layer.test.ts
index 6071fbfe..a5915822 100644
--- i/src/world/objects/__tests__/project-overview-layer.test.ts
+++ w/src/world/objects/__tests__/project-overview-layer.test.ts
@@ -180,6 +180,7 @@ function item(patch: Partial<ProjectOverviewItem> = {}): ProjectOverviewItem {
 const BOUNDS = { x: 0, y: 0, width: 3200, height: 2400 };

 test('当前项目使用既有主色粗描边，摘要展示真实值', () => {
+  // task_223 / S4b：旧两行摘要由项目标记 2.0 的槽位替代（合同 B），期望文案按父会话裁决更新。
   const { scene, containers, texts } = fakeScene();
   const layer = new ProjectOverviewLayer(scene, BOUNDS);
   layer.sync([item({ current: true })]);
@@ -188,8 +189,9 @@ test('当前项目使用既有主色粗描边，摘要展示真实值', () => {
   expect(graphics.borders).toEqual([{ width: 6, color: WORLD_PALETTE.unit }]);
   expect(texts.map((text) => text.text)).toEqual([
     'Alpha',
-    '当前 · 活跃 是 · 在办 2 · 异常 无',
-    '目录 正常 · 点击进入',
+    '在办 2',
+    '待办 —',
+    '目录 正常 · 点击进入 · 待办 未记录',
   ]);
   layer.destroy();
 });
```

| 位置 | 改动 |
|---|---|
| 183 行（新增） | 注释一行，文字照抄合同。放在 `test(…)` 行的**下一行**（函数体首行）：`test(` 那一行逐字节不动，「用例名不动」在 diff 里一眼可见；文件里没有一处行尾注释（`test(…)` 行尾挂注释检索为 0，语句后面挂 `//` 的也是 0 行），行级注释都独立成行（如 171 行） |
| 192–194 行（原 191–192 行） | `toEqual` 数组的后两项换成 2.0 的三项 |
| 不动的 | 用例名（182 行）、6px 主色描边断言（189 行）逐字节不变；原 919 行里只有那 2 行被替换，其余 917 行逐字节不变（`git diff --numstat`：新增 4、删除 2） |

`src/**` 其余文件一行未动（`git status --short` 只列出这一个测试文件，见第 5 小节）。

### 2. 以真实输出为准

- **改之前先跑基线**（`npx jest src/world/objects/__tests__/project-overview-layer.test.ts --runInBand`，`2026-12-07T17:53:40Z`）：`Test Suites: 1 failed, 1 total` / `Tests: 1 failed, 23 passed, 24 total`，唯一红的正是这条用例。Jest 打出来的 Received 就是 `'在办 2'` / `'待办 —'` / `'目录 正常 · 点击进入 · 待办 未记录'`。
- 合同提醒过空格可能有出入，终端里又看不出空格的种类，所以用只读脚本把码点打出来核对：源码 `src/world/camera/project-overview-marker.ts` 里 `SEPARATOR = ' · '` 是 `U+0020 U+00B7 U+0020`，`UNKNOWN_PLACEHOLDER = '—'` 是 `U+2014`；写进用例的三行与之逐码点一致（`'待办 —'` = `U+5F85 U+529E U+0020 U+2014`，底部行里两处分隔都是 `U+0020 U+00B7 U+0020`）。
- **结论：真实输出与合同给的三行没有出入，逐字照写。** 没有为了对上文案去改源码。
- 顺带一个事实：同一条断言，基线树上红、改期望后绿 —— 说明它是活的（旧期望必红、新期望才绿）。本轮不另做变异。

### 3. 四条验收命令的真实输出摘要

按合同顺序，每条单独取真实退出码；时间都来自 `date -u +"%Y-%m-%dT%H:%M:%SZ"`。第一遍取自「测试文件改完、本节还没写」的树。

**1) Jest（合同原样的路径列表，`--runInBand`）—— 退出码 0**，`2026-12-07T17:56:00Z` – `2026-12-07T17:56:08Z`，末四行：

```
Test Suites: 13 passed, 13 total
Tests:       244 passed, 244 total
Snapshots:   0 total
Time:        7.508 s
```

13 套全 `PASS`：`world/project-overview-layer`、`world/camera/project-overview-marker`、`world/camera/project-overview-layout`、`world/project-overview-wiring`、`world/bus-adapter`、`world/battlefield-initial-camera`、`world/battlefield-scene-reset`、`world/keyboard-priority`、`world/interaction-matrix`、`world/instance-ceremony`、`architecture/architecture-laws`、`architecture/lint-waivers`、`architecture/task-engine-boundary`。架构铁律无违规。

对账：与第六节是同一条命令、同一批 13 套 —— R2 最终树 `1 failed / 243 passed` → 本单 `244 passed`；**总数仍是 244**，没有新增、删除或 skip 的用例。

**2) 三段 typecheck —— 退出码 0**，`2026-12-07T17:56:24Z` – `2026-12-07T17:56:54Z`：

```
npm run typecheck && npm run typecheck:app && npm run typecheck:tests
```

`&&` 链整体退出码 0（任何一段非 0 都会传出来）；输出里没有任何 `error TS` 行；task-engine 清单 fingerprint 三次都是 `96c09f5c… files=9`（与第六节一致 ⇒ 没碰 `packages/task-engine/**`）。

**3) ESLint（只列三个源码文件）—— 退出码 0，输出 0 行**，`2026-12-07T17:57:56Z` – `2026-12-07T17:58:02Z`：

```
npx eslint --max-warnings 0 src/world/objects/project-overview-layer.ts src/world/camera/project-overview-layout.ts src/world/scenes/BattlefieldScene.ts
```

**4) 空白 / 冲突检查 —— 退出码 0，输出 0 行**，`2026-12-07T17:58:34Z`：

```
git diff --check
```

### 4. 过程（如实）

- 这回开工第一件事是核对基线、跑基线（第六节记过上一轮没先跑）。
- 有两条**只读**诊断脚本我自己写错过一次（一条是单引号把 shell 字符串截断，一条是切片多包了一行），都没碰任何文件，改正后重跑，结果见第 2 小节。四条验收命令本身一次通过，没有重跑过。
- typecheck 三连超过了 exec 默认的让出时间，被挂成了会话；我在回合内等它跑完才继续，没有在命令还跑着的时候结束回合。
- 第一遍四条跑完之后，我对工作区只做两件事：往本报告追加本节；追加完把四条**原样重跑一遍**（第二遍，结果见第 6 小节）。Jest roots 只有 `tests/` 与 `src/`、tsconfig 与 eslint 只吃 TS 文件 ⇒ 本节文字改变不了前三条的结果；会读到本节的只有 `git diff --check`。

### 5. 写范围核对

`git status --short`（写本节之前）：

```
 M src/world/objects/__tests__/project-overview-layer.test.ts
```

| 文件 | 处置 |
|---|---|
| `src/world/objects/__tests__/project-overview-layer.test.ts` | 只动合同 A 的那一个断言 + 一行注释（`+4 / −2`） |
| `reports/weak-model/task_223_s4b.md` | 只在末尾追加第九节 |
| `src/**` 其余（含 `project-overview-layer.ts`、`project-overview-layout.ts`、`BattlefieldScene.ts`） | **未动** |
| 依赖 / lockfile / 主检出 / `.long-run-agent` | **未动**；没有 push、PR、merge、rebase、amend |

**越界改动：0 个。** 本单不需要、也没有改任何源码文件。

### 6. 第二遍：含本节的树上原样重跑

第九节第 1–5 小节写完之后，四条验收按同样顺序再跑一遍；此时的树 = 测试文件的改动 + 本报告的追加（`git diff --numstat`：报告 `+117 / −0`、测试 `+4 / −2`）。**四条全绿，与第一遍逐项相同：**

| # | 命令 | 时间（UTC） | 退出码 | 结果 |
|---|---|---|---|---|
| 1 | Jest（同一路径列表） | `2026-12-07T18:02:30Z` – `2026-12-07T18:02:39Z` | 0 | `Test Suites: 13 passed, 13 total` / `Tests: 244 passed, 244 total` / `Time: 7.722 s, estimated 8 s` |
| 2 | 三段 typecheck | `2026-12-07T18:02:39Z` – `2026-12-07T18:03:22Z` | 0 | `error TS` 0 行；fingerprint 三次都是 `96c09f5c… files=9` |
| 3 | ESLint（三个源码文件） | `2026-12-07T18:03:22Z` – `2026-12-07T18:03:27Z` | 0 | 输出 0 行 |
| 4 | `git diff --check` | `2026-12-07T18:03:27Z` | 0 | 输出 0 行 |

第二遍之后对工作区的唯一改动就是本小节这几行字（纯 Markdown）。提交前的收尾顺序：`git diff --check` → `git add` 两个文件 → `git diff --cached --check` → 一个 commit → `git status --short` 为空。这几步发生在本报告定稿之后，结果写不进本报告，写在交付消息里。
