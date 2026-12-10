# 父会话复核记录 · Agent 面板「派任务」表单送进可视区（mission_1796740696927_17）

评审对象：分支 `autopilot/mission-agent-task-form-reveal-final`（R1–R4）+ R5（eslint）+ R6（吸底条不透明），合到 `origin/master` `6bf50086` 之后的树。
评审判据：编组任务的验收原文 —— 1440×900 与 640×1200 下点「派任务」后不滚动，「派发」「取消」rect 在视口内且 `elementsFromPoint` 命中；三个输入框可见；取消后详情恢复；jsdom 用例钉住；全量 jest 0 失败、三向 typecheck 通过；A/B 拼图经有视觉能力的模型看图评审。

## 1. 怎么验的

- **真 A/B**（不是把 R2 / R3 / R4 各轮自己的 A/B 混在一起看）：A = `git archive origin/master`（`9980cedb`，修前），B = 本分支；同一套夹具（17 个在档角色，照专用实例名册规模）、同一个 `ab-run.sh`、真鼠标坐标点「派任务」、点完不滚动；两侧各跑一遍，退出码都是 0。读数在 `ab-capture-before.json` / `ab-capture-after.json`，拼图四张（`ab-true-*.png`，256 色版），拼图脚本 `ab-montage-true.sh`。
- **DOM 几何**（`elementsFromPoint` 中心命中，取自读数 JSON）。
- **强模型看图**：MiniMax-M4（`minimax/MiniMax-M4`，经 mcode CLI，只问像素）；它每条说法都拿 DOM 读数或像素统计交叉核对。
- 父会话模型没有图像输入，所以父会话一侧的证据是读数 JSON、像素统计与真浏览器探针（`getComputedStyle`、`elementsFromPoint`）。

看图通道：开评前用 48×48 探针图核对过（左红右蓝，M4 答对，父会话解码 PNG 核过）。Kimi K3.1 Pro 周上限已到（429），没有第二家强模型参与。

## 2. DOM 读数（17 个在档角色；「派发」按钮的 rect / 中心命中）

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

- 「取消」的 rect 与命中和「派发」逐项相同。
- 三个输入框（目标 / 位置 / 交付）在两档视口的「打开后未滚动」态全部在视口内；表单整块也在视口内（宽 63.3–708.9、窄 498.2–1025.8）。
- 取消后：表单 `hidden`、详情在（两档视口）。

## 3. 强模型看图（MiniMax-M4 原话摘录）

**`ab-true-narrow-17chars.png`（640×1200 · 单任务）**
> LEFT (before fix) — Q1: No — the two-button row (派发 / 取消) is not visible anywhere in the half; it is entirely off-screen below the viewport bottom … Q4: Yes — the form is clipped at the bottom edge …
> RIGHT (after fix) — Q1: Yes — the button row is fully visible and unclipped … The mini-map does **not** cover it — the mini-map's top edge sits well below the buttons, inside the 任务看板 area. … Q4: No — the form terminates cleanly at the button row …

**`ab-true-wide-17chars.png`（1440×900 · 单任务）**
> LEFT (before fix) — Q1: No. There is no button row anywhere in this half — the form ends mid-`交付` textarea …
> RIGHT (after fix) — Q1: Yes, fully visible and not cut. … Q2: Yes. `目标` textarea, `位置` input and `交付` textarea are all fully visible … the mini-map does not cover the button row …

**`ab-true-wide-17chars-custom.png`（1440×900 · 自定义流水线，R6 之前那一版截图）**
> RIGHT (after fix) — Q1: Yes, fully visible. … Q3: Yes. A sticky footer band overlays the form content beneath it. The 第 2 站 … label is dimmed … and its text runs underneath the 派发 button — the character 站 is faintly visible inside the button's left edge.

这一条被父会话用真浏览器探针与像素统计证实（见 §4 第 2 条），随后派了 R6。

**`ab-true-narrow-17chars-custom.png`（640×1200 · 自定义流水线）**
> RIGHT (B, after) — Q1: No, not visible. … the mini-map is opaque and occupies exactly the right third of the empty footer band in RIGHT, so a *right-aligned* button pair there would be completely hidden …

与 DOM 读数一致（`落空（strat-minimap）`），是已知未达标项（§5）。

## 4. 看图与复核抓到的两条缺陷（都已返修）

1. **eslint：`revealTaskForm` 把 `this` 起了别名**（`@typescript-eslint/no-this-alias`，`agent-panel.ts` R1 引入；基线上这个文件 0 问题）。CI 不跑 eslint，所以 PR 一直是绿的。返修 **R5**（`task_1796777253386_16`）：抽成 `ancestorsFrom(start)`，循环体不动。
2. **吸底按钮条在运行时是半透明的**：代码注释写「背景必须不透明」，但主屏把 `--srf-panel` 换成了带透明度的 overlay 版 —— 真浏览器（1440×900 · 17 角色 · 自定义流水线）`getComputedStyle(条带).backgroundColor` = `rgba(24, 28, 37, 0.88)`；像素统计：条带行范围内、按钮左侧有 235 个文字像素，颜色与条带上方的「第 2 站」标签一致（透出来，不是被盖住）。返修 **R6**（`task_1796778961208_1`）：背景叠两层同色（等效不透明度 1 − (1 − 0.88)² = 98.56%）。返修后同一探针、同一区域：文字像素 **0**（条带上方的对照区 1330 个）。

## 5. 裁决

**通过，合并。** 编组任务点名的场景（单任务模式、两档视口）三条验收全部成立；预设流水线顺带达标；R5 / R6 两条缺陷都已返修并复验。

**已知未达标（不在本单范围，不改裁决）**：640×1200 × 自定义流水线，按钮 1048–1075 在视口内但被 `strat-minimap`（y 1042–1184）盖住、左栏又滚不动，真鼠标点不到。修前它是整块出视口（1925–1952），同样点不到 —— 没有变差。根因是窄屏左栏高度不受视口约束 + 小地图压住左栏下段，已立 `mission_1796754020384_1`（窄屏左栏高度），与 `mission_1796617749565_88` 同域；本 PR 不动 `.hud-rail-left` 与小地图。

## 6. UI-LENSES 过一遍

| 镜头 | 结论 |
|---|---|
| 1 本质体验 | 过：表单的按钮点得到，「派活」这条指挥链路不断在最后一步。 |
| 2 玩具 | 不适用（不改无任务态）。 |
| 3 好奇与惊喜 | 过：没有任何弹窗、自动滚动只发生在用户主动点「派任务」/ 切模式 / 选预设那三下；通用 `refresh()` 与候选人重画不滚（用例钉住）。 |
| 4 可见进步 | 不适用。 |
| 5 心流 | 过：渐进披露没变；候选人列表限高内滚（宽 328px / 窄 210px），17 个角色时表单 1388px → 645.5 / 527.5px。 |
| 6 控制感 | 过：取消后布局回原样（读数：表单 hidden、详情在）。 |
| 7 有意义的选择 | 过：候选人列表仍可滚、卡片仍可选；只是限高。 |
| 8 诚实 | 过：没有新增任何展示状态；所有读数来自真浏览器。 |
| 反模式 | 无：没有皮肤 / 粒子 / 音效替代、没有假数据、没有打断式弹窗。 |

## 7. 代码与测试复核（集成树 = PR 头 + R5 + R6 + `origin/master` `6bf50086`）

- `npm run typecheck` / `typecheck:app` / `typecheck:tests`：3 × 0。
- `npx jest src/hud/__tests__/agent-panel.test.ts src/architecture --runInBand`：6 套 / 88 条全过。
- `npx eslint src/hud/panels/agent-panel.ts --max-warnings 0`：0 问题（R5 之前是 1 个 error）。
- `npx jest --maxWorkers=8`（全量）：540 套通过 / 8848 条通过 / **0 失败**。
- `git diff --check origin/master HEAD`：干净。
- 改动面：`src/hud/panels/agent-panel.ts`（+101）、`src/hud/__tests__/agent-panel.test.ts`（+288，既有 47 条断言 0 改动）、报告与本目录证据；`src/hud/screens/`、小地图、`.hud-rail-left` 样式未动。

## 8. 这一轮的做法教训

- PR 自带的那几张拼图里，窄屏 17 角色那张是「R3 对 R4」在单任务态拍的 —— 两半逐像素相同（R4 不改单任务态），证明不了窄屏修前修后；真正能看出修前修后的窄屏 A/B 原图被 R4 覆盖掉了。所以父会话另跑了「origin/master 对最终分支」的真 A/B。
- 「背景必须不透明」这种断言要拿运行时的计算值核：token 文件里 `--srf-panel` 是十六进制不透明色，主屏作用域里它却带 0.88 的透明度。像素统计能证实 / 证伪看图模型的「隐约可见」。
- 强模型看图会报它读不准的东西（「标签条是一整条」「派发按钮像禁用态」）：逐条拿 DOM 读数或像素核对，不要照单全收，也不要因为一条读错就丢掉整份评审。
