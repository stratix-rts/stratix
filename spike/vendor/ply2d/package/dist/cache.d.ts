import type { Light, OutlineOptions, RgbaImage, SpanSprite, Stage, TurntableCache, TurntableCacheOptions, Volume } from "./types.js";
/**
 * Pack the non-transparent pixels of `stage` into tight contiguous horizontal spans
 * with relative depths so cached sprites still depth-interleave with other actors.
 */
export declare function bakeSpanSprite(stage: Stage, anchorX: number, anchorY: number, baseDepth?: number): SpanSprite;
/**
 * Lazy quantized-yaw sprite cache backed by span-packed RLE sprites.
 */
export declare function createTurntableCache(renderFn: (stage: Stage, angleRad: number, anchorX: number, anchorY: number) => void, { steps, size, anchorX, anchorY, outline, outlineOpts }?: TurntableCacheOptions): TurntableCache;
/**
 * Blit a span-packed sprite into `stage` at integer `(x, y)`. Set `ignoreZ: true` when instances
 * are already Y-sorted for pure opaque-run writes with zero depth reads/writes.
 */
export declare function blitCachedSprite(stage: Stage, sp: SpanSprite, x: number, y: number, baseDepth?: number, { ignoreZ }?: {
    ignoreZ?: boolean;
}): void;
/**
 * Render an N-direction horizontal turntable sprite sheet from a `Volume` for traditional
 * 2D engines (Godot, Unity, Phaser, CSS sprites, or static thumbnails).
 */
export declare function renderSpriteSheet(vol: Volume, { directions, frameSize, squash, lift, pitch, roll, light, outline, outlineOpts, shadow, }?: {
    directions?: number;
    frameSize?: number;
    squash?: number;
    lift?: number;
    pitch?: number;
    roll?: number;
    light?: Light;
    outline?: boolean;
    outlineOpts?: OutlineOptions;
    shadow?: boolean;
}): RgbaImage & {
    frameSize: number;
    directions: number;
};
