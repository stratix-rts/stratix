# （R2 返修）看板点开态区段缝隙透底 —— 复现、定性与修复报告

- 单号：mission_1797217185263_4（父任务 task_1797217288605_3）
- 执行：衡宇（claude-code 通道）
- 由来：自动驾驶 2026-12-08 06:37 战报 —— MiniMax-M4 看图点名「点开态下角色任务区段缝隙疑似画布透底」

## 0. 开工坐标（粘贴实际输出）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797217288605_3/worktree
$ git rev-parse --abbrev-ref HEAD
stratix/task_1797217288605_3
```

## 1. 结论先行

**是缺陷，已修。**

- 「角色任务」区段之间的缝隙**确实透出战场画布**：实测该像素 = `(28,33,47)`，
  而面板底色应当是 `(24,28,37)`；差值正好等于 **12.16% 的战场画布颜色 `(61,64,116)`** 混进来
  （合成式 `0.88·(24,28,37) + 0.12·(61,64,116) = (28.4,32.4,46.5)`，与实测残差 1/255）。
- 成因：主屏把 `--srf-panel` 改写成了 overlay 版（`src/hud/screens/main-screen-style.ts:74`
  `--srf-panel: var(--srf-panel-overlay)`，默认皮肤 = `rgba(24, 28, 37, 0.88)`，
  见 `src/hud/theme/tokens-default.css:72`）。看板 `.panel` 单层用它 ⇒ 只有 88% 不透明 ⇒
  区段之间的 grid 缝（`.panel` 自己的 grid gap + `.columns` 的 gap + `.cards` 的 gap）
  底下没有不透明层，**画布内容直接合成进来**。
- 修法：`src/hud/panels/task-board.ts` 的 `.panel` 叠「两层同色 + 一层不透明底（`--srf-bg`）」
  ⇒ 等效 100% 不透明，缝里不再透底；颜色仍等于面板底色，不改视觉基调。

## 2. 取证怎么做的（可复现）

- 取证实例：正式形态 main-entry，**本轮 worktree 自起 vite**（端口 **7741**），
  连自动驾驶专用实例的 service（7724 网关 HTTP + 7725 world-sync WS）⇒ 真实 744 条任务结果信封 + 真实战场画布。
  - 配置 `reports/ui-ab/2026-12-14/board-gap/vite.board-gap.mjs`（ROOT 由脚本自身位置反推，端口 7741）。
- 脚本 `reports/ui-ab/2026-12-14/board-gap/ab-capture.mjs`（沿用上轮 a20cd0f3 的骨架）：
  1. **DOM 几何**：`getComputedStyle` / `getBoundingClientRect` 量 `.panel` / `.columns-caption` /
     `.columns` / `.column` / `.card` 的背景与盒模型；
  2. **双标记法解不透明度**（主判据）：把战场画布藏掉、页面底色分别刷洋红 `#ff00ff` 与绿 `#00ff00`，
     各拍一张；同一像素两次采样之差 = `(1-a)·(标记色差)` ⇒ 直接解出该像素**实际绘制的不透明度 a**；
     `a < 1` ⇒ 该像素没有不透明层挡住 ⇒ 底下是什么就合成什么；
  3. **真实态对照**：正常态同一像素 vs「藏掉 HUD 层后同一坐标的画布像素」，
     与 `a·面板色 + (1-a)·画布色` 的预测值比对 ⇒ 证明底下真是战场画布内容。
- 判定阈值：`a ≥ 0.99` 记为「不透底」（脚本 `showsCanvas = a < 0.99`）。

### 2.1 对上轮脚本做的两处修正（否则拿不到证据）

| 问题 | 现象 | 修法 |
|---|---|---|
| 探针点落不进视口 | 744 条信封 ⇒ 「进行中」列高 502px、列区段之间的缝在滚动 900px 之外；上版一屏采全部探针 ⇒ 记成 failures | 改成**逐探针滚动 + 逐探针一组采样**（滚动容器是 `.hud-mission-slot`，不是 window） |
| 「画布参考」等于没藏 | 上版用 `document.querySelector('.hud-root')` —— HUD 在 shadow root 里，document 里查不到 ⇒ 参考图与正常态逐像素相同（假对照） | 从看板自身往上爬出所有 shadow root，藏到最外层宿主；战场画布留在原位 |

另修两处取数 bug：探针元素引用会因 world-sync 重画而脱树（上版 wide 视口的 `card-gap-0` 探针落到
`x=4`、`a` 量成 0，是假读数）⇒ 改成采样那一刻重算探针；「资源 404」改记 warning 不记 failure
（本实例有角色素材缺失导致 404，属存量资产问题，assets/ 与 src/world 都在本单禁区）。

## 3. A 侧（现状，点开态）实测

实例：真实实例 744 条信封；`.panel` 计算背景 `rgba(24, 28, 37, 0.88)`、`background-image: none`。
两档视口（1400×900 / 640×900），每档 6 个缝隙探针，**failures = []**：

| 探针（缝隙位置） | 1400×900 a | 640×900 a | 透底比例 | 正常态像素 | 同坐标画布像素 |
|---|---|---|---|---|---|
| `caption-to-columns`（角色任务标题↔首列） | 0.8784 | 0.8784 | 12.16% | (28,33,47) | (61,64,116) |
| `column-gap-0`（两列区段之间） | 0.8784 | 0.8863 | 11.4–12.2% | (28,33,47) | (61,64,115) |
| `column-gap-1` | 0.8784 | 0.8784 | 12.16% | (28,33,47) | (65,68,118) |
| `column-gap-2` | 0.8784 | 0.8784 | 12.16% | (28,33,47) | (61,64,115) |
| `card-gap-0`（同列两张卡之间） | 0.8784 | 0.8784 | 12.16% | (28,33,47) | (61,64,115) |
| `backlog-to-caption`（待办↔角色任务标题） | 0.8784 | 0.8863 | 11.4–12.2% | (28,33,47) | (62,64,116) |

- 预测校验：`0.88·(24,28,37) + 0.12·(61,64,116) = (28.4,32.4,46.5)`，实测 `(28,33,47)`，**残差 1/255**
  ⇒ 缝里那点颜色**就是**「88% 面板底色 + 12% 战场画布」的合成结果，不是别的干扰。
- 横向溢出：两档视口 `scrollWidth − clientWidth = 0`（无横向溢出）。
- 截图：`capture/a-*.png`（整屏 / 看板裁剪 / 每个探针的 normal / canvas-ref）。
  双标记法的两张中间图（markA / markB）**没有入库**（纯中间产物，共 8.6MB）——
  它们解出来的 a 值与像素读数都在 JSON 里，脚本重跑即复现。

## 4. 修法（只动 task-board 自己的 `<style>`）

`src/hud/panels/task-board.ts`（`.panel` 规则）：

```css
background-color: var(--srf-bg);
background-image:
  linear-gradient(var(--srf-panel), var(--srf-panel)),
  linear-gradient(var(--srf-panel), var(--srf-panel));
```

- **为什么两层同色还不够**：两层 = `1-(1-0.88)² = 98.56%`，仍差 1.44% 透底 —— 按脚本自己的阈值
  （`a < 0.99` 判为透底）**不算修好**。
- **为什么底色用 `--srf-bg`**：8 套皮肤（default/pixel/crimson/aurora/mono/forest/ocean/sunset）
  的 `--srf-bg` 都是**不透明 hex**，切皮肤自动跟随；写成两层同色 + 这层底 ⇒ 等效 100% 不透明，
  而颜色仍等于面板底色（`0.9856·(24,28,37) + 0.0144·(15,17,22) ≈ (24,28,37)`）——
  视觉上与「本该显示的面板底色」一致，没有换色。
- **边界**：不改信息架构、不改看板交互、不动共享 theme（`src/hud/theme/*`）、不动
  `src/hud/screens/main-screen-style.ts`（那份改写是全 HUD 的统一口径，不该由看板单方面推翻）。

## 5. B 侧（修复后，同数据同实例）实测

**failures = []**；两档视口各 6 个探针：

| 探针 | 1400×900 a | 640×900 a | 透底比例 | 正常态像素 | 同坐标画布像素 |
|---|---|---|---|---|---|
| `caption-to-columns` | **1.0** | **1.0** | **0** | (24,28,37) | (61,64,116) |
| `column-gap-0` | **1.0** | **1.0** | **0** | (24,28,37) | (61,64,115) |
| `column-gap-1` | **1.0** | **1.0** | **0** | (24,28,37) | (61,64,115) |
| `column-gap-2` | **1.0** | 1.0078 | **0** | (24,28,37) | (61,64,115) |
| `card-gap-0` | **1.0** | **1.0** | **0** | (24,28,37) | (61,64,115) |
| `backlog-to-caption` | **1.0** | **1.0** | **0** | (24,28,37) | (62,64,116) |

- **缝隙不再透底**：12 个探针的 a 全部 ≥ 1.0，透底比例 0；缝里那像素 = `(24,28,37)` = 面板底色本身，
  画布颜色 `(61,64,116)` **一点没混进来**（a=1 ⇒ 合成式里画布那项系数为 0）。
- **无横向溢出**：两档视口 `scrollWidth − clientWidth = 0`。
- 说明：B 侧 JSON 里的 `residualMax ≈ 15` 不是异常 —— 脚本的预测式用
  `geometry.panel.style.backgroundColor`（现在是**底色** `rgb(15,17,22)`），而实际画出来的是
  两层同色叠上去的复合色 `(24,28,37)`；主判据是双标记法解出的 a（=1.0），已单独给出。

## 6. 门禁

- `npm run typecheck`：**0 错**（exit=0）。
- `npx jest src/hud --silent`：**0 失败** —— `Test Suites: 107 passed / 107 total`，
  `Tests: 2106 passed / 2106 total`，exit=0。其中新增一条样式合同用例
  （`src/hud/__tests__/task-board.test.ts`「样式合同（R2 mission_1797217185263_4）：面板底下不透明——
  区段缝隙不得透出战场画布」），钉住：底色必须是 `--srf-bg`、同色层恰好两层、
  不许留单层 `background: var(--srf-panel)` shorthand、不许拿带透明度的面板色当底。

## 7. 产出清单

| 路径 | 内容 |
|---|---|
| `reports/ui-ab/2026-12-14/board-gap/ab-capture.mjs` | A/B 取证脚本（含双标记法与逐探针滚动） |
| `reports/ui-ab/2026-12-14/board-gap/vite.board-gap.mjs` | 取证用独立 vite 实例（7741） |
| `reports/ui-ab/2026-12-14/board-gap/probe.mjs` | 调试探针（页面状态/看板 DOM） |
| `reports/ui-ab/2026-12-14/board-gap/geo-probe.mjs` | 一次性几何诊断探针 |
| `reports/ui-ab/2026-12-14/board-gap/ab-capture.json` | **合并后的 A/B 汇总**（含 `failures: []`） |
| `reports/ui-ab/2026-12-14/board-gap/capture/ab-capture-a.json` / `-b.json` | 两轮原始 JSON（几何 + 逐探针读数） |
| `reports/ui-ab/2026-12-14/board-gap/capture/*.png` | 整屏 / 看板裁剪 / 每个探针的 normal·canvas-ref·markA·markB |
| `src/hud/panels/task-board.ts` | 修复本体（`.panel` 不透明底） |
| `src/hud/__tests__/task-board.test.ts` | 样式合同回归用例 |

## 8. 遗留与说明（如实记录）

- **取舍**：修复后看板面板整体不再半透明（原设计里 HUD 面板浮在战场上、底色 0.88）。
  这是 SPEC 明确许可的「给区段容器补不透明底」口径，且只有这样才能把
  `caption-to-columns` / `backlog-to-caption` 这两处**面板自己的 grid gap** 一并堵住 ——
  只给 `.columns` 之类的区段容器加底，这两处仍会透底。若后续要保留「悬浮半透明」观感，
  另一条路是收掉缝隙（gap→0，用边框分隔）并给每层加不透明底，代价是版式改动更大，本轮未做。
- 资源类告警：真机上有个别角色素材 404（角色形象回落占位图），属**存量**问题，
  与看板无关，`assets/` 与 `src/world` 在本单禁区内，未处理。
- 未 push、未开 PR、未 merge、未写主检出；全部改动只落在本 worktree。
