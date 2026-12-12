# Worker 报告：像素宪法与相位补全（mission_1796651148231_6）

```
$ pwd
/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797051975498_3/worktree
$ git rev-parse --abbrev-ref HEAD
autopilot/mission-pixel-constitution
```

* 自报模型：**MiniMax-M3.1-Flash**（本次会话的 `ANTHROPIC_MODEL`）
* 分支：`autopilot/mission-pixel-constitution`（独立 worktree）
* 交付提交：`35a91a1a`（本次任务的代码 + 证据页）+ 后续提交（本文档与 `docs/pixel-constitution.md`）
* **未** push / **未**开 PR / **未**merge / **未**写主检出

---

## 1. SPEC 五项交付对照

| 交付项 | 落地位置 | 状态 |
|---|---|---|
| ① 文档 + 常量，且常量**被渲染层 import**（grep 可证）+ 非整数比拒绝或明确降级 | `docs/pixel-constitution.md` + `src/core/theme/pixel-constitution.ts`；渲染层引用点：`src/app/main/main-entry.ts:119,2191-2196`、`src/app/services/appearance-preview-game.ts:27,139-142`、`src/world/objects/unit-sprite-sheet.ts:24,210,215` | ✅ |
| ② 战场 pixelArt/roundPixels 生效 + 相位动画接线（六相位在**角色与建筑**上可辨）+ 原地踏步 | `src/app/main/main-entry.ts`（战场 Game 配置）；`src/world/appearance/phase-animation.ts`（六相位规格表）；`src/world/objects/unit-frame-runner.ts`（帧组选择/推进）；`src/world/objects/building-layer.ts`（建筑相位表现） | ✅ |
| ③ 单测：相位→动画映射 / advanceFrames 走路-静止分支 / 缩放校验 | `src/world/appearance/__tests__/phase-animation.test.ts`（6 例）、`src/world/objects/__tests__/unit-frame-runner.test.ts`（13 例）、`src/core/theme/__tests__/pixel-constitution.test.ts`（7 例）；另：`src/world/objects/__tests__/building-layer.test.ts` 新增 4 例（六相位在建筑上） | ✅ |
| ④ 前后帧序截图（同一场景、同一数据） | `reports/ui-ab/2026-12-12-pixel-constitution/`：`shots/before/`、`shots/after/`（各 14 张 PNG + `frames.json` 帧名序列）、三张合成对比图 | ✅ |
| ⑤ Worker 报告（自报模型 / 改动文件 / 验证输出） | 本文件 | ✅ |

---

## 2. 改动文件清单

**新增（生产代码）**

| 文件 | 职责 |
|---|---|
| `src/core/theme/pixel-constitution.ts` | 像素宪法唯一事实源：采样开关、整数比白名单、`validatePixelScale`（拒绝 + 最近整数比降级）、`resolvePixelScale` |
| `src/world/appearance/phase-animation.ts` | 六相位规格表（角色 LPC 行组 / 头顶记号 / 建筑态 / 建筑记号 / 冒烟） |
| `src/world/objects/unit-frame-runner.ts` | 帧组选择 + 帧步进（纯函数，零 Phaser） |

**新增（单测）**：`src/core/theme/__tests__/pixel-constitution.test.ts`、`src/world/appearance/__tests__/phase-animation.test.ts`、`src/world/objects/__tests__/unit-frame-runner.test.ts`

**修改（生产代码）**

| 文件 | 改动 |
|---|---|
| `src/app/main/main-entry.ts` | 战场 `new Phaser.Game` 接入 `PIXEL_CONSTITUTION.pixelArt/roundPixels` |
| `src/app/services/appearance-preview-game.ts` | 形象预览接入同一份开关（不再各写一个 `true`） |
| `src/app/services/unit-sprite-source.ts` | 裁带从「走路 4 行 + idle 4 行」扩到**五组行**；逐组探测空白 ⇒ 如实报出可用组；合成一次画五组 |
| `src/world/objects/unit-sprite-sheet.ts` | 五组行的几何与命名（`UNIT_FRAME_GROUPS` / `UNIT_BAND_LAYOUT`）；缩放走 `resolvePixelScale`（0.8 ⇒ 1:1）并留 `UNIT_SPRITE_SCALE_VERDICT` |
| `src/world/objects/unit-sprite-source.ts` | 端口改成 `{canvas, groups}`（实现方如实报出哪些组可用） |
| `src/world/objects/unit-layer.ts` | 帧步进改走 `frameGroupFor`/`advanceUnitFrames`；相位记号（`…` / `?` / `×`）；相位变化即换帧 |
| `src/world/objects/building-layer.ts` | 建筑相位表现：`?` 记号、叉 vs 斜杠、只有失败才冒烟、相位变化即重画 |
| `src/world/objects/task-building.ts` | `MapBuilding` 带 `phase`；建筑态 / 冒烟口径改从六相位规格表取 |
| `src/world/appearance/task-animation.ts` | 相位板支持六个相位（含 `awaiting_approval` / `cancelled`） |
| `src/world/appearance/unit-animation.ts` | 相位词表扩到六相位 + `'none'` |
| `src/world/appearance/image-cache.ts` | 位图 LRU 上限 100 → 320（五组行 ⇒ 素材变多，避免过早淘汰） |
| `src/world/scenes/BattlefieldScene.ts` | 任务事件 → 相位映射补 `awaiting_approval` |
| `src/hud/components/minimap/minimap-projection.ts` / `minimap.ts` | 小地图相位配色补齐六相位 |

**修改（单测）**：`src/app/__tests__/unit-sprite-source.test.ts`（重写，对齐新 `{canvas, groups}` 口径）、`src/app/__tests__/character-bake-degrade.test.ts`、`src/world/objects/__tests__/building-layer.test.ts`（新增六相位 4 例）、`src/world/__tests__/unit-sprite-sheet.test.ts`、`src/world/__tests__/camera-overview.test.ts`

**新增（证据）**：`reports/ui-ab/2026-12-12-pixel-constitution/`（证据页 4 个源文件 + 采集脚本 + 两轮截图 + 帧名序列 + 对比图 + README）

**新增（文档）**：`docs/pixel-constitution.md`

---

## 3. 验证输出（本任务提交后实测）

```
$ npx tsc --noEmit
tsc exit=0            # 无输出

$ npx eslint --cache src/core/theme src/world src/app src/hud
eslint exit=0         # 无输出（0 错误 0 警告）

$ npx jest --maxWorkers=4
Test Suites: 642 passed, 642 total
Tests:       6 skipped, 10961 passed, 10967 total
Snapshots:   1 passed, 1 total
Time:        76.126 s
jest exit=0
```

定向用例（本任务新增的 26 例 + 建筑层六相位 4 例）：

```
$ npx jest src/core/theme/__tests__/pixel-constitution.test.ts \
           src/world/appearance/__tests__/phase-animation.test.ts \
           src/world/objects/__tests__/unit-frame-runner.test.ts
Test Suites: 3 passed, 3 total
Tests:       26 passed, 26 total
```

渲染层引用（grep 可证）：

```
$ grep -rn "pixel-constitution" src --include=*.ts | grep -v __tests__
src/app/services/appearance-preview-game.ts:27:import { PIXEL_CONSTITUTION } from '../../core/theme/pixel-constitution';
src/app/main/main-entry.ts:119:import { PIXEL_CONSTITUTION } from '../../core/theme/pixel-constitution';
src/world/objects/unit-sprite-sheet.ts:24:import { resolvePixelScale, validatePixelScale } from '../../core/theme/pixel-constitution';
```

---

## 4. A/B 证据摘要（详见 `README.md`）

采集口径：同一套场景（六个相位角色 + 六相位建筑 + 一对「静止 / 移动」单位）、同一份数据
（同一角色 id ⇒ 同一张脸；同一批任务状态 ⇒ 同一批工地），只换代码版本；
画布固定 1280×720、缩放 1×；采样前等 800ms 入场走位走完。

**帧名序列（`shots/{before,after}/frames.json` 的 `sequences`）**

| 单位 | 前（基线 `35a91a1a^`） | 后（本任务） |
|---|---|---|
| `phase_queued` | `i3-1, i3-0, …` | `i3-0, i3-1` |
| `phase_running` | `i1-1, i1-0, …` | `i1-0, i1-1` |
| `phase_awaiting_approval` | `i3-1, i3-0, …` ← 与 queued 同 | **`e3-0, e3-1, e3-2, e3-0`**（emote 行） |
| `phase_completed` | `i1-1, i1-0, …` | `i1-0, i1-1` |
| `phase_failed` | `i3-1, i3-0, …` ← 无 hurt | **`h5`**（hurt 行） |
| `phase_cancelled` | `i1-1, i1-0, …` ← 无 sit | **`s1-0`**（sit 行） |
| `march_static`（静止） | `i3-1, i3-0, …` | `i3-0, i3-1` ← **全程 idle，一帧走路帧都没有** |
| `march_moving`（移动） | `i1-1, 1-8, 1-1, 3-3, 3-5, 3-7, …` | `i1-0, 1-8, 1-2, 1-3, i1-0, 3-4, 3-5, i3-0, 3-6` |

* 前：六个相位在角色身上**帧完全相同**（全是 idle 行）⇒ 分不出；
  后：六相位各有行组（`i` / `e` / `h` / `s`）+ 各自记号 ⇒ 可辨。
* 前：failed 与 cancelled 的**建筑都是同一个红叉**（分不出两种结局）；
  后：failed = 红叉 + 冒烟，cancelled = 灰斜杠 + 不冒烟，awaiting_approval = 问号 + 吊臂停。

对比图：`compare-phase-units.png`（六相位角色前/后，2×）、`compare-phase-buildings.png`（六相位建筑前/后）、`compare-march-frames.png`（行军对连续 5 帧前/后）。

---

## 5. 如实的差距与风险（不粉饰）

1. **SPEC 的「原地踏步」前提与基线不符。**
   任务书写「所有在线单位都在循环播走路帧」；实测基线（`35a91a1a^`）**静止单位本来就不播走路帧**
   —— 基线 `unit-layer.ts` 的 `applyFrame` 已有「有 idle 行且没在移动 ⇒ 播 idle 行」分支，
   `shots/before/frames.json` 的 `march_static` 是实测证据。
   本任务因此做的是：**把这条不变量抽成纯函数并单测钉死**（`frameGroupFor`）+ **扩面到五个行组**
   （静止 ⇒ idle / 离线 ⇒ sit / 等裁决 ⇒ emote / 失败 ⇒ hurt）+ 补齐降级链
   （素材缺该组 ⇒ 回落 idle ⇒ 再回落 walk）。**没有**把「已修好的东西」再修一遍。

2. **六相位的「可辨」在角色身上依赖 LPC 素材确有 emote / hurt / sit 三组行。**
   素材缺组时按宪法降级（回落 idle），此时该相位靠**头顶记号**（`…` / `?` / `×` / `❗`）保持可辨，
   但精灵姿态会与 idle 相同。合成时逐组探测空白并**如实报出**可用组（不假装有）。

3. **豁免两处（如实记账）**：表演缩放（squash-stretch / hover，≤ 5%）与相机取景放大仍会让采样倍率非整数。
   两者都写进了宪法文件头与 `docs/pixel-constitution.md` §5，不是「假装已经全站 1:1」。

4. **证据页不是生产战场入口**：`reports/ui-ab/.../capture.html` 是 dev-only 沙盒，
   跑的是**生产渲染层**（UnitLayer / BuildingLayer / MapBoard / app 层形象源）与真实 LPC 素材，
   但**不接后端、不接 core 状态广播**（样例单位由证据页自己摆）——
   这正是 dev 页该有的样子（`src/world/dev/animation-dev.html` 是同一路子）。

5. **lint 覆盖缺口（既有，非本次引入）**：`reports/ui-ab/**` 下的 `.ts` 文件不在 `tsconfig.eslint.json`
   的 include 里 ⇒ `eslint reports/ui-ab/...` 会报解析错。**既有**证据目录
   `reports/ui-ab/2026-12-12-daynight/` 的 `.ts` 文件同样如此（已实测），
   根因是 `tsconfig.eslint.json` 只 include `src` / `e2e-tests` / `bin` / `tools` / `packages/task-engine/src`。
   修它要改仓根配置（不在本任务写范围内），故如实记账，未擅自改。

6. **素材依赖**：A/B 采集需要 LPC 素材（1.4G）。本 worktree 用硬链接从主检出复制
   （`cp -al`，2.9 秒），`assets/spritesheets` / `assets/sheet_definitions` 均在 `.gitignore` 里 ⇒ 不入库。

7. **未做**：没有改 `docs/rubric/*`；没有动 `packages` / `scripts` / `.stratix` / `.long-run-agent` / `reports/design`；
   没有 push / PR / merge；没有写主检出（`git` 操作全在本 worktree 内）。

---

## 6. 复现清单

```bash
# 门禁
npx tsc --noEmit
npx eslint --cache src/core/theme src/world src/app src/hud
npx jest --maxWorkers=4

# 文档与引用
test -f docs/pixel-constitution.md
grep -rn "pixel-constitution" src --include=*.ts | grep -v __tests__

# A/B 复现（见 reports/ui-ab/2026-12-12-pixel-constitution/README.md）
cp -al /home/hotjp/Work/stratix-autopilot/assets/spritesheets assets/
cp -al /home/hotjp/Work/stratix-autopilot/assets/sheet_definitions assets/
npx vite --port 7523 --host 127.0.0.1 &
node reports/ui-ab/2026-12-12-pixel-constitution/capture-ab.mjs <输出目录>
```
