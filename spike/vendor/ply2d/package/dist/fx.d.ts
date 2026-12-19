import type { RgbaImage, Stage, Vec2, Vec3, VfxStrip, VfxStripSpec } from "./types.js";
/**
 * Decode a crisp 1px-outlined opaque VFX strip (horizontal frames of size `fw x fh`).
 */
export declare function decodeVfxStrip(imgData: RgbaImage, spec: VfxStripSpec): VfxStrip;
/**
 * Blit one opaque pixel-art VFX frame into `stage`, depth-tested against the shared `zBuf`.
 */
export declare function blitVfxFrame(stage: Stage, sheet: VfxStrip, frameIdx: number, cx: number, cy: number, depth: number, { scale, flipX, ignoreZ }?: {
    scale?: number;
    flipX?: boolean;
    ignoreZ?: boolean;
}): void;
export interface FxBuffer {
    aw: number;
    ah: number;
    kind: Uint8Array;
    val: Uint8Array;
    z: Float32Array;
    clear(): void;
}
export declare function createFxBuffer(aw: number, ah: number): FxBuffer;
/**
 * Splat a 3D spherical-bulge smoke/fire/dust puff into `fx`, rejecting pixels behind closer
 * solid voxels in `stage.zBuf` and merging overlapping puffs by max density (no concentric rings).
 */
export declare function splatFxDiscZ(fx: FxBuffer, stage: Stage, cx: number, cy: number, rad: number, intensity: number, kindId: number, zDepth: number, { bulge, priorityKind }?: {
    bulge?: number;
    priorityKind?: number;
}): void;
/**
 * Quantize `fx` scalar density puffs into `stage.buf32` using per-kind packed-RGBA color ramps
 * (darkest -> brightest), with a depth-aware 1px outline that never bleeds onto closer voxels.
 */
export declare function compositeFxZ(fx: FxBuffer, stage: Stage, ramps: Record<number, ArrayLike<number>>, { outlineCol, outline }?: {
    outlineCol?: number;
    outline?: boolean;
}): void;
/**
 * Render a smooth full-resolution taut wire/cable onto a 2D display canvas, depth-masked
 * per sample against the low-res `stage.zBuf` so thin cables stay crisp without 12px staircases.
 */
export declare function drawDepthWire(ctx: CanvasRenderingContext2D, stage: Stage, points: Vec3[], project: (p: Vec3) => {
    sx: number;
    sy: number;
    ax: number;
    ay: number;
    depth: number;
}, { casingWidth, coreWidth, casingColor, coreColor, substeps, }?: {
    casingWidth?: number;
    coreWidth?: number;
    casingColor?: string;
    coreColor?: string;
    substeps?: number;
}): void;
/**
 * Check whether a taut cable leaving `prevPost` toward `target` has swept past the tangent kiss
 * on `nextPost` in the chosen winding direction (`+1` CCW, `-1` CW). Returns `true` when collinear.
 */
export declare function hasTangentCrossed(prevPost: Vec2, nextPost: Vec2, target: Vec2, winding?: 1 | -1): boolean;
