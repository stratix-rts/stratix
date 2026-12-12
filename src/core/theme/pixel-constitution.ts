/**
 * 文件职责：**像素宪法**（@since mission_1796651148231_6，task_214 线表现层基建 §4.1）——
 *   战场像素渲染的**唯一事实源**：采样模式（pixelArt / roundPixels）、
 *   资产缩放档位（整数比白名单）、缩放校验与**明确的降级路径**。
 *
 * ============ 为什么要有宪法 ============
 * 「三种像素网格并存」是战场画面「特效不细腻」与「换帧撕裂」的共同根因：
 *   素材是 64px 的 LPC 像素格，渲染器却用线性插值放大它（糊），
 *   场景画布又按设备像素比缩放（非整数），单位精灵再乘一个 0.8（非整数比）——
 *   三层网格各走各的，换一帧就跳。
 *   宪法把这三层收成一条：**1 世界像素 = 1 源像素**，
 *   运行期只允许**整数比**缩放，其余一律拒绝并走降级路径。
 *
 * ============ 三条规矩 ============
 *   §1 采样：纹理最近邻（pixelArt）+ 位置取整（roundPixels）——
 *      渲染器的开关由本文件给出，战场与形象预览用**同一份**取值。
 *   §2 烘焙：素材按**目标尺寸原生烘焙**（烘焙期完成尺寸变换，运行期不再变换）。
 *   §3 缩放：资产在世界里只用**整数比**缩放（1:1 / 1:2 / 1:3 / 2:1 / 3:1）；
 *      非整数比（如 0.8）**拒绝**，降级到**最近的整数比**（见 resolvePixelScale）。
 *
 * ============ 已知豁免（如实记账，不假装没有） ============
 *   - **表演缩放**（rig 的 squash-stretch / hover 放大）：那是**演出**不是摆位，
 *     作用在整具骨架（含矢量形体）上，量级 ≤ 5%，不属「资产缩放」；
 *     但它会让像素精灵短暂地非整数缩放 —— 这是**已知违例**，不是本文件认可的常态。
 *   - **相机取景放大**：相机放大的是**整个世界**，不改变「素材像素 ↔ 世界坐标」的对应关系；
 *     但它确实让采样倍率非整数 —— 像素模式下靠最近邻 + roundPixels 保持稳定
 *     （静止时是恒定映射 ⇒ 不闪；只在缩放动画过程中有采样抖动）。
 *
 * 禁止事项：
 *   1. 在别处另写一份 pixelArt / roundPixels 取值 —— 取值只有本文件一处；
 *   2. 把「整数比」写成「整数」—— 1:2（0.5）也是整数比（比例的两端都是整数）；
 *   3. 在本文件 import phaser / DOM —— 纯常量 + 纯函数（node 环境直接单测）。
 */

/** 像素宪法的版本号（口径变了就 +1，报告与文档据此对照）。 */
export const PIXEL_CONSTITUTION_VERSION = 1;

/**
 * 整数比白名单（档位 + 可读写法）。
 *
 * why 是这些而不是任意有理数：
 *   整数比 = 源与目标的像素边长之比是整数 ⇒ 采样是「整块取整」的，
 *   不会出现半个像素、不会出现某些行被丢掉一半。
 *   1:1 是基准（1 世界像素 = 1 源像素）；1:2 / 1:3 是原生素材偏大时的整比缩小；
 *   2:1 / 3:1 是原生素材偏小时的整比放大（不产生半像素）。
 */
export const PIXEL_SCALE_TABLE: readonly { readonly scale: number; readonly ratio: string }[] =
  Object.freeze([
    Object.freeze({ scale: 1 / 3, ratio: '1:3' }),
    Object.freeze({ scale: 1 / 2, ratio: '1:2' }),
    Object.freeze({ scale: 1, ratio: '1:1' }),
    Object.freeze({ scale: 2, ratio: '2:1' }),
    Object.freeze({ scale: 3, ratio: '3:1' }),
  ]);

/** 运行期允许的资产缩放档位（**整数比白名单**，只含倍率）。 */
export const PIXEL_SCALE_ALLOWED: readonly number[] = Object.freeze(
  PIXEL_SCALE_TABLE.map((entry) => entry.scale),
);

/** 缩放档位 → 比例写法（报告 / 文档 / 日志里的可读口径，如 '1:2'）。 */
export function pixelScaleRatioLabel(scale: number): string {
  for (const entry of PIXEL_SCALE_TABLE) {
    if (Math.abs(entry.scale - scale) < 1e-9) return entry.ratio;
  }
  return `${scale}:1`;
}

/**
 * 像素宪法（常量块）。
 *
 * why 常量在 core：战场（world）与形象预览（app）都要用同一份开关 ——
 * 两处各写一个 true，早晚漂成两个不同的采样模式（那正是本宪法要消灭的病根）。
 */
export const PIXEL_CONSTITUTION = Object.freeze({
  /** 宪法版本（改了口径就 +1）。 */
  version: PIXEL_CONSTITUTION_VERSION,
  /** §1 采样：纹理最近邻（像素素材不被线性插值糊掉）。 */
  pixelArt: true,
  /** §1 采样：显示位置取整（对象不落在半像素上 ⇒ 换帧不抖）。 */
  roundPixels: true,
  /** §2 烘焙：源素材一格边长（LPC 一格 64px —— 世界像素网格即此网格）。 */
  sourceCellSize: 64,
  /** §3 缩放：整数比白名单（见 PIXEL_SCALE_ALLOWED）。 */
  allowedScales: PIXEL_SCALE_ALLOWED,
  /** §3 降级口径：取**最近的**整数比（不是一律向下取 —— 向下取会把单位缩得过小）。 */
  degradation: 'nearest-allowed-ratio',
});

/** 缩放校验的结论。 */
export type PixelScaleVerdict =
  | {
      /** 合规（就是整数比白名单里的某一档）。 */
      readonly ok: true;
      /** 实际采用的缩放（= 请求值）。 */
      readonly scale: number;
      /** 比例写法（'1:1' 等）。 */
      readonly ratio: string;
    }
  | {
      /** 不合规（非整数比）。 */
      readonly ok: false;
      /** 请求的缩放（原样带回，便于报告里说清「本来想要多少」）。 */
      readonly requested: number;
      /** 降级后实际采用的缩放（最近的整数比）。 */
      readonly scale: number;
      /** 比例写法。 */
      readonly ratio: string;
      /** 降级理由（人话，进日志与报告）。 */
      readonly reason: string;
    };

/**
 * 这个缩放是不是整数比白名单里的某一档。
 * @param scale 缩放倍率（> 0）。
 */
export function isAllowedPixelScale(scale: number): boolean {
  if (!Number.isFinite(scale) || scale <= 0) return false;
  return PIXEL_SCALE_ALLOWED.some((allowed) => Math.abs(allowed - scale) < 1e-9);
}

/**
 * 缩放校验（纯函数）：合规就放行，不合规就给出**明确的降级结果**。
 *
 * why 不抛异常：渲染层要在运行期拿到一个能用的倍率（抛异常等于整个战场起不来）；
 *   但也**不静默** —— 不合规的返回值带 ok=false + 降级后的值 + 理由，
 *   调用方（unit-layer）会把它打进控制台，测试也会把它钉死。
 *
 * @param scale 期望的缩放倍率。
 */
export function validatePixelScale(scale: number): PixelScaleVerdict {
  if (!Number.isFinite(scale) || scale <= 0) {
    const fallback = 1;
    return {
      ok: false,
      requested: scale,
      scale: fallback,
      ratio: pixelScaleRatioLabel(fallback),
      reason: `缩放 ${scale} 不是正数 —— 降级到 1:1`,
    };
  }
  if (isAllowedPixelScale(scale)) {
    return { ok: true, scale, ratio: pixelScaleRatioLabel(scale) };
  }
  // 最近整数比：按倍率差比（0.8 离 1（差 0.2）比离 0.5（差 0.3）近 ⇒ 选 1:1）。
  let best = PIXEL_SCALE_ALLOWED[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const allowed of PIXEL_SCALE_ALLOWED) {
    const distance = Math.abs(allowed - scale);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = allowed;
    }
  }
  return {
    ok: false,
    requested: scale,
    scale: best,
    ratio: pixelScaleRatioLabel(best),
    reason: `缩放 ${scale} 不是整数比（1:1 / 1:2 / 1:3 / 2:1 / 3:1）—— 降级到 ${pixelScaleRatioLabel(best)}`,
  };
}

/**
 * 取实际采用的缩放（合规原样，不合规取降级值）。
 * @param scale 期望的缩放倍率。
 */
export function resolvePixelScale(scale: number): number {
  return validatePixelScale(scale).scale;
}
