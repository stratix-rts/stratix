import type { CompositeStageOptions, Stage } from "./types.js";
export declare function createStage(aw: number, ah: number): Stage;
/**
 * Safely composite a private actor stage into a world stage with depth-masking,
 * self-ID culling guard (for scaled < 1 write-back), and dirty-rect tracking.
 */
export declare function compositeStage(dst: Stage, src: Stage, dstX: number, dstY: number, baseDepth?: number, { selfId, writeDepth, depthTest, scale }?: CompositeStageOptions): void;
