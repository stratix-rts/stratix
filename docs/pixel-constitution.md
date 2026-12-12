# 像素宪法（Pixel Constitution）

> 版本：`PIXEL_CONSTITUTION_VERSION = 1`
> 事实源：[`src/core/theme/pixel-constitution.ts`](../src/core/theme/pixel-constitution.ts)
> 落地任务：mission_1796651148231_6（task-214 线表现层基建 §4.1–4.2）

---

## 0. 一句话

**1 世界像素 = 1 源像素**：素材按目标尺寸原生烘焙，运行期只用**整数比**缩放，
采样一律最近邻 + 位置取整；非整数比**拒绝**并降级到最近的整数比。

---

## 1. 为什么要有宪法（病症）

战场画面此前同时存在**三种像素网格**：

| 层 | 之前的做法 | 后果 |
|---|---|---|
| 素材 | LPC 64px 一格 | —— |
| 场景画布 | 按设备像素比缩放（非整数） | 采样倍率随时在变 |
| 单位精灵 | 额外乘一个 `0.8`（= 4:5，非整数比） | 每次换帧都重新插值 ⇒ 糊 + 跳 |

三层网格各走各的 ⇒「特效不细腻」与「换帧撕裂」的共同根因。
宪法把这三层收成**一条**，并把取值集中到**一个文件**，杜绝「两处各写一个 `true`，早晚漂成两个采样模式」。

---

## 2. 三条规矩

### §1 采样：最近邻 + 位置取整

```ts
new Phaser.Game({
  pixelArt: PIXEL_CONSTITUTION.pixelArt,     // true
  roundPixels: PIXEL_CONSTITUTION.roundPixels, // true
});
```

* `pixelArt` ⇒ 纹理最近邻采样（像素素材不被线性插值糊掉）。
* `roundPixels` ⇒ 显示位置取整（对象不落在半像素上 ⇒ 换帧不抖）。

**取值只有一处**：`PIXEL_CONSTITUTION`（`src/core/theme/pixel-constitution.ts`）。
战场与形象预览共用同一份，见 §4 的引用点。

### §2 烘焙：按目标尺寸原生烘焙

素材的尺寸变换在**烘焙期**完成（合成器把 LPC 各动画行画进一张目标尺寸的精灵表），
运行期**不再**对素材做尺寸变换 —— 运行期只剩 §1 的采样与 §3 的整数比整放。

精灵带的构造见 `src/app/services/unit-sprite-source.ts`（app 层绑定，world 层零 DOM）：

* 一次合成五组动画行：`walk / idle / emote / hurt / sit`（`ANIMATION_OFFSETS` 给行偏移）；
* 按 `UNIT_BAND_LAYOUT` 裁成 17 行 × 9 列的带（`9 × 64 = 576px` 宽）；
* 逐组探测空白区域 ⇒ 素材缺某组动画时**如实报出该组不可用**（不假装有）。

### §3 缩放：只允许整数比

**整数比** = 源与目标的像素边长之比两端都是整数（1:1 / 1:2 / 1:3 / 2:1 / 3:1）。
整数比 ⇒ 采样是「整块取整」的，不会出现半个像素、不会某些行被丢掉一半。

> 注意口径：整数比**不等于**整数 —— `1:2`（0.5）也是整数比。

| 档位 | 倍率 | 什么时候用 |
|---|---|---|
| 1:3 | 1/3 | 原生素材偏大时的整比缩小 |
| 1:2 | 1/2 | 同上 |
| **1:1** | 1 | **基准**（1 世界像素 = 1 源像素） |
| 2:1 | 2 | 原生素材偏小时的整比放大 |
| 3:1 | 3 | 同上 |

**非整数比一律拒绝**（不静默、不抛异常）：

```ts
validatePixelScale(0.8)
// → { ok: false, requested: 0.8, scale: 1, ratio: '1:1',
//     reason: '缩放 0.8 不是整数比（1:1 / 1:2 / 1:3 / 2:1 / 3:1）—— 降级到 1:1' }
```

降级口径 = **最近的**整数比（不是一律向下取 —— 向下取会把单位缩得过小）。
`0.8` 离 `1`（差 0.2）比离 `0.5`（差 0.3）近 ⇒ 降级到 **1:1**；
`1.6` 离 `2`（差 0.4）比离 `1`（差 0.6）近 ⇒ 降级到 **2:1**（**最近**，不是向下取）。

非法输入（`0` / 负数 / `NaN` / `Infinity`）同样不抛异常：降级到 `1:1`，并在返回值里带 `ok:false` 与理由。

---

## 3. 常量与函数一览（`src/core/theme/pixel-constitution.ts`）

| 名称 | 类型 | 作用 |
|---|---|---|
| `PIXEL_CONSTITUTION_VERSION` | `number` | 宪法版本（口径变了 +1） |
| `PIXEL_SCALE_TABLE` | `readonly {scale, ratio}[]` | 整数比白名单（档位 + 可读写法） |
| `PIXEL_SCALE_ALLOWED` | `readonly number[]` | 白名单倍率（`PIXEL_SCALE_TABLE` 派生） |
| `pixelScaleRatioLabel(scale)` | `(number) => string` | 倍率 → `'1:2'` 这样的可读写法 |
| `PIXEL_CONSTITUTION` | 冻结常量块 | `{version, pixelArt, roundPixels, sourceCellSize: 64, allowedScales, degradation}` |
| `isAllowedPixelScale(scale)` | `(number) => boolean` | 是否白名单档位 |
| `validatePixelScale(scale)` | `(number) => PixelScaleVerdict` | **校验 + 明确降级**（合规 `ok:true`；不合规 `ok:false` + 降级值 + 理由） |
| `resolvePixelScale(scale)` | `(number) => number` | 取实际采用的倍率（合规原样，不合规取降级值） |

---

## 4. 渲染层引用点（grep 可证）

```bash
grep -rn "pixel-constitution" src --include=*.ts | grep -v __tests__
```

| 引用点 | 用途 |
|---|---|
| `src/app/main/main-entry.ts:119` → `:2191-2196` | **战场**的 `new Phaser.Game({pixelArt, roundPixels})` |
| `src/app/services/appearance-preview-game.ts:27` → `:139-142` | **形象预览**的同一份取值 |
| `src/world/objects/unit-sprite-sheet.ts:24` → `:210` / `:215` | 单位精灵缩放走 `resolvePixelScale` / `validatePixelScale` |

单位精灵的实际取值（写进代码，不是注释）：

```ts
export const UNIT_SPRITE_SCALE_DESIRED = 0.8;                       // 想要的（历史值：4:5）
export const UNIT_SPRITE_SCALE = resolvePixelScale(UNIT_SPRITE_SCALE_DESIRED); // → 1
export const UNIT_SPRITE_SCALE_VERDICT = validatePixelScale(UNIT_SPRITE_SCALE_DESIRED); // ok:false
```

⇒ 战场里单位精灵按 **1:1** 画（64px 源 = 64px 世界），不再被缩到 0.8 再插值。

---

## 5. 已知豁免（如实记账，不假装没有）

| 豁免 | 为什么不算违例 | 遗留影响 |
|---|---|---|
| **表演缩放**（rig 的 squash-stretch / hover 放大，≤ 5%） | 那是**演出**不是摆位，作用在整具骨架（含矢量形体）上 | 会让像素精灵短暂地非整数缩放 —— **已知违例**，不是常态 |
| **相机取景放大** | 相机放大的是**整个世界**，不改变「素材像素 ↔ 世界坐标」的对应关系 | 采样倍率非整数；像素模式下靠最近邻 + `roundPixels` 保持稳定（静止时是恒定映射 ⇒ 不闪；只在缩放动画过程中有采样抖动） |

两条豁免都写在宪法文件头 —— 后人接手时**看得见**，不会误以为「全站已经 1:1 了」。

---

## 6. 六相位在角色与建筑上的落法（§4.2 配套）

相位规格表的唯一事实源：[`src/world/appearance/phase-animation.ts`](../src/world/appearance/phase-animation.ts)
（`PHASE_SPECS` / `phaseKeyForTaskStatus` / `phaseSpec`）。

| 相位（= core `TaskStatus`） | 角色 LPC 行组 | 角色记号 | 建筑态 | 建筑记号 | 冒烟 |
|---|---|---|---|---|---|
| `queued` | idle | `…`（琥珀） | foundation | —— | 否 |
| `running` | idle | 头顶进度弧（既有） | building | —— | 否 |
| `awaiting_approval` | **emote** | `?`（强调色） | building | `?`（吊臂停） | 否 |
| `completed` | idle | ——（庆祝演出是正交瞬态） | done | —— | 否 |
| `failed` | **hurt** | `❗`（既有） | foundation | **红叉** | **是** |
| `cancelled` | **sit** | `×`（中性灰） | foundation | **灰斜杠** | 否 |

配套的帧行几何与命名在 [`src/world/objects/unit-sprite-sheet.ts`](../src/world/objects/unit-sprite-sheet.ts)
（`UNIT_FRAME_GROUPS` / `UNIT_BAND_LAYOUT`），帧步进的纯逻辑在
[`src/world/objects/unit-frame-runner.ts`](../src/world/objects/unit-frame-runner.ts)。

**帧组选择口径**（`frameGroupFor`）：

```
有位移            ⇒ walk   （只有真的在动的单位播走路帧）
离线              ⇒ sit
否则按相位        ⇒ emote / hurt / sit（素材里没这组 ⇒ 回落 idle）
素材里没有该组    ⇒ idle（再没有 ⇒ walk）
```

⇒ **在线且静止的单位只会播 idle 站姿帧，不会原地踏步**；
有位移的单位播走路帧。

---

## 7. 怎么验证

```bash
# ① 宪法常量与降级口径
npx jest src/core/theme/__tests__/pixel-constitution.test.ts

# ② 六相位规格（角色行组 / 建筑态 / 记号 / 冒烟）
npx jest src/world/appearance/__tests__/phase-animation.test.ts

# ③ 帧组选择与帧推进（走路 / 静止 / 离线 / 相位 / 素材缺组回落）
npx jest src/world/objects/__tests__/unit-frame-runner.test.ts

# ④ 渲染层真的引用了这份常量（grep 可证）
grep -rn "pixel-constitution" src --include=*.ts | grep -v __tests__
```

A/B 画面与帧名序列证据：[`reports/ui-ab/2026-12-12-pixel-constitution/`](../reports/ui-ab/2026-12-12-pixel-constitution/README.md)
（同一套场景 / 同一份数据，前后两轮各出一份截图 + `frames.json` 帧名序列）。

---

## 8. 禁止事项

1. 在别处另写一份 `pixelArt` / `roundPixels` 取值 —— 取值只有 `PIXEL_CONSTITUTION` 一处；
2. 把「整数比」写成「整数」；
3. 在 `pixel-constitution.ts` 里 import phaser / DOM —— 纯常量 + 纯函数（node 环境直接单测）；
4. 绕过 `validatePixelScale` 直接给素材设缩放 —— 想缩就得进白名单。
