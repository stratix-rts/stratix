import type { DrawContext, DrawInstance, Light, OutlineOptions, ShadowInstance, ShadowOptions, Stage, Vec3, Volume } from "./types.js";
export declare function defaultShadeVoxel(r8: number, g8: number, b8: number, wnx: number, wny: number, wnz: number, matId: number, isEmi: number, light: Light): number;
export declare function makeLight(keyDir?: Vec3, squash?: number, { ambient, emissiveBoost }?: {
    ambient?: number;
    emissiveBoost?: number;
}): Light;
/**
 * Watertight multi-axis inverse-mapped rasterizer into `stage`'s shared depth buffer.
 */
export declare function drawVolumeInverse(stage: Stage, vol: Volume, inst: DrawInstance, ctx: DrawContext): void;
export declare function drawProjectedShadow(stage: Stage, instances: ShadowInstance[], { originX, originY, squash, shiftX, shiftY, nearCol, farCol, dither, stride: strideOverride, }: ShadowOptions): void;
export declare function applyOutlines(stage: Stage, { outlineCol, creaseCol, sliceRimCol, creaseDepth, isSpread, }?: OutlineOptions): void;
/**
 * Inverse-mapped crisp 2D surface decal (screens, dials, labels) drawn into `stage`'s shared `zBuf`.
 * `origin`, `uAxis`, `vAxis` are in screen-projected `(sx, sy, depth)` space (per texture pixel).
 */
export declare function drawDecal(stage: Stage, texBuf: Uint32Array, tw: number, th: number, origin: Vec3, uAxis: Vec3, vAxis: Vec3, partId?: number): void;
