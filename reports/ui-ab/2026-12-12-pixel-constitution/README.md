# A/B 证据：像素宪法与六相位补全

> 任务：mission_1796651148231_6（task-214 线表现层基建 §4.1–4.2）
> 采集日：2026-12-12
> 场景：**同一套**（六个相位角色 + 六相位建筑 + 一对「静止 / 移动」单位）、**同一份数据**
> （同一个角色 id ⇒ 同一张脸；同一批任务状态 ⇒ 同一批工地），只换代码版本。

---

## 1. 目录

| 路径 | 内容 |
|---|---|
| `capture.html` / `capture-main.ts` / `capture-scene.ts` / `capture-env.ts` | 证据页（dev-only，跑**生产渲染层**：UnitLayer / BuildingLayer / MapBoard / 单位形象源） |
| `capture-ab.mjs` | 采集脚本（Playwright + 系统 chromium） |
| `shots/before/` | **前**：基线（提交 `35a91a1a^`）的一轮截图 + `frames.json` |
| `shots/after/` | **后**：本任务提交（`35a91a1a`）的一轮截图 + `frames.json` |
| `compare-phase-units.png` | 合成对比：上=前，下=后（六相位角色一屏，2× 放大） |
| `compare-phase-buildings.png` | 合成对比：上=前，下=后（六相位建筑一屏） |
| `compare-march-frames.png` | 合成对比：上=前，下=后（行军对连续 5 帧） |

---

## 2. 怎么复现

```bash
# ① 素材（worktree 里没有；硬链接主检出已装的 1.4G LPC 素材，秒级）
cp -al /home/hotjp/Work/stratix-autopilot/assets/spritesheets assets/
cp -al /home/hotjp/Work/stratix-autopilot/assets/sheet_definitions assets/

# ② 起 dev server（vite 的 publicDir = assets/ ⇒ /spritesheets/… 可取）
npx vite --port 7523 --host 127.0.0.1

# ③ 采一轮
node reports/ui-ab/2026-12-12-pixel-constitution/capture-ab.mjs <输出目录>
```

采「前」的一轮：把 `src/` 切回基线再跑（**同一套**证据页与数据）：

```bash
git checkout 35a91a1a^ -- src
rm -f src/core/theme/pixel-constitution.ts src/world/appearance/phase-animation.ts \
      src/world/objects/unit-frame-runner.ts   # 基线没有这三个文件
node reports/ui-ab/2026-12-12-pixel-constitution/capture-ab.mjs shots/before
git reset --hard HEAD                          # 切回本任务版本
```

> why 证据页要「动态读」宪法开关：它不自己写 `pixelArt`，
> 而是去读**渲染层的那一份**（`src/core/theme/pixel-constitution.ts`）。
> 基线里没有这个文件 ⇒ 404 ⇒ 回落成「没开 pixelArt」—— 那正是基线战场的样子。
> 同一份证据页，因此前后两轮**只有代码不同**。

---

## 3. 帧名序列（硬证据，在 `shots/{before,after}/frames.json`）

`frames.json.sequences` = 每个单位在采样窗口内**实际贴过的帧名**（去连续重复）。

### 前（基线）

```
phase_queued             ['i3-1','i3-0','i3-1','i3-0']
phase_running            ['i1-1','i1-0','i1-1','i1-0']
phase_awaiting_approval   ['i3-1','i3-0','i3-1','i3-0']
phase_completed          ['i1-1','i1-0','i1-1','i1-0']
phase_failed             ['i3-1','i3-0','i3-1','i3-0']
phase_cancelled          ['i1-1','i1-0','i1-1','i1-0']
march_static             ['i3-1','i3-0','i3-1','i3-0']
march_moving             ['i1-1','1-8','1-1','3-3','3-5','3-7','1-8','1-4','3-6']
```

* **六个相位在角色身上长得一模一样**（全是 `i*` = idle 行）：`awaiting_approval` /
  `failed` / `cancelled` 在角色身上**没有各自的 LPC 表现** ⇒ 分不出。
* 帧名只有两种形态：idle 行 `i<行>-<列>` 与走路行 `<行>-<列>`（`1-8` / `3-3`）
  ⇒ 精灵带里**只有走路与 idle 两组行**，emote / hurt / sit 无处可播。

### 后（本任务）

```
phase_queued             ['i3-0','i3-1']
phase_running            ['i1-0','i1-1']
phase_awaiting_approval   ['e3-0','e3-1','e3-2','e3-0']   ← emote 行
phase_completed          ['i1-0','i1-1']
phase_failed             ['h5']                            ← hurt 行
phase_cancelled          ['s1-0']                          ← sit 行
march_static             ['i3-0','i3-1']                   ← 只有 idle
march_moving             ['i1-0','1-8','1-2','1-3','i1-0','3-4','3-5','i3-0','3-6']
```

* 六相位各有各的行组：`i`（idle）/ `e`（emote）/ `h`（hurt）/ `s`（sit）⇒ **可辨**。
* `march_static` 全程只有 `i*`（idle）⇒ **静止的在线单位一帧走路帧都没播**；
  `march_moving` 的帧以走路行 `1-*` / `3-*` 为主（采样点之间 tween 短暂停顿 ⇒ 偶尔夹一帧 idle）
  ⇒ 动起来的单位播走路帧。

### ★ 关于「修原地踏步」的如实结论

**基线（本任务开工时的 HEAD）里，静止单位本来就不播走路帧** ——
基线 `unit-layer.ts` 的 `applyFrame` 已有「有 idle 行且没在移动 ⇒ 播 idle 行」的分支，
`shots/before/frames.json` 的 `march_static = ['i3-1','i3-0',…]` 是实测证据。

⇒ 任务书里「所有在线单位都在循环播走路帧」这句**与基线不符**。
本任务做的是：**把这条不变量钉死并扩面** ——
① 帧组选择抽成纯函数 `frameGroupFor` 并单测钉死（`unit-frame-runner.test.ts`）；
② 扩到五个行组：静止 ⇒ idle；离线 ⇒ sit；等裁决 ⇒ emote；失败 ⇒ hurt；
③ 相位优先级与「素材缺该组 ⇒ 回落 idle ⇒ 再回落 walk」的降级链都写进单测。

---

## 4. 画面证据（`compare-*.png`）

| 对比图 | 看什么 |
|---|---|
| `compare-phase-units.png` | 上=前：六个相位**一模一样**、单位偏小（0.8 非整数比 ⇒ 糊）。下=后：单位 1:1（像素硬边）、queued 有 `…`、awaiting 有 `?`、failed 有 `❗` 且姿态是 hurt 行、cancelled 有 `×` 且姿态是 sit 行。 |
| `compare-phase-buildings.png` | 上=前：failed 与 cancelled **都是同样的地基 + 红叉**（分不出「失败」与「取消」），没有问号。下=后：failed = 红叉 + 冒烟，cancelled = 灰斜杠 + 不冒烟，awaiting_approval = 问号 + 吊臂停，completed = 完工亮绿灯。 |
| `compare-march-frames.png` | 上下两排各 5 帧（间隔 125ms ≈ 8fps）：左边的「静止」单位每一帧姿势与位置都不变；右边的「移动」单位姿势与位置逐帧变化。 |

---

## 5. 采集口径（别当成「随便截的图」）

* 画布固定 **1280×720**，浏览器缩放 1×（`--force-device-scale-factor=1`）⇒ 前后逐像素可比。
* 采样前**等入场走位走完**（单位有 800ms「从战场外沿走进格位」的入场演出，
  走位期间容器坐标 ≠ 真相坐标 ⇒ 拍到的是半路）。
  判据：所有单位的显示容器坐标与真相坐标差 < 2px。
* 角色长相用**生产的裁决函数** `resolveCharacterLook`（按角色 id 播种 ⇒ 前后同一张脸）。
* 建筑态 / 失败标记 / 窗光四态全部由**生产的 `MapBoard`** 从同一批任务状态派生，
  证据页不复制业务规则。
* 帧名是从显示对象树里读 `sprite.frame.name`（生产侧的显示对象，不碰私有字段）。
