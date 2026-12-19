import type { ColorInput, OutlineOptions, ShadowOptions, Stage, Vec2, Vec3, Volume } from "./types.js";
/** Euler orientation of a rendered sprite stack, in radians. */
export interface SpriteStackPose {
    yaw: number;
    pitch: number;
    roll: number;
}
/** Fine-grained pointer and keyboard interaction flags for a sprite-stack turntable. */
export interface InteractionOptions {
    /** Drag horizontally/vertically to orbit with soft release inertia (default `true`). */
    drag?: boolean;
    /** Subtle pitch/roll tilt toward the pointer while hovering (default `true`). */
    tilt?: boolean;
    /** Steer the key light toward the pointer while hovering (default `false`). */
    light?: boolean;
    /** Click (without dragging) to spring-explode slices apart (default `false`). */
    shatter?: boolean;
    /** Arrow keys to orbit and `R` to reset while focused (default `true`). */
    keyboard?: boolean;
}
/** High-level outline styling accepting any `ColorInput`. */
export interface OutlineConfig {
    color?: ColorInput;
    crease?: ColorInput;
    sliceRim?: ColorInput;
    creaseDepth?: number;
}
/** High-level projected ground shadow styling accepting any `ColorInput`. */
export interface ShadowConfig {
    near?: ColorInput;
    far?: ColorInput;
    offset?: Vec2;
    dither?: boolean;
    stride?: number;
}
export type OutlineProp = boolean | ColorInput | OutlineConfig;
export type ShadowProp = boolean | ShadowConfig;
export type SizeProp = number | [width: number, height: number];
/** Options for `createSpriteStack`. */
export interface SpriteStackOptions {
    /** Pre-decoded 3D `Volume` to display. */
    volume?: Volume | null;
    /** Logical art-pixel canvas size (square or `[width, height]`). Auto-fits the volume when omitted. */
    size?: SizeProp;
    /** Integer display scale multiplier applied once on blit (default `4`). */
    scale?: number;
    /** Vertical orthographic pitch squash in `(0.1..1]` (default `0.68`). */
    squash?: number;
    /** Vertical art-pixel spacing per Z slice (default `1`). */
    spacing?: number;
    /** Multiplicative slice separation for exploded views (default `1`). */
    spread?: number;
    /** Initial/controlled yaw rotation in radians (default `0.55`). */
    yaw?: number;
    /** Initial/controlled pitch rotation in radians (default `0`). */
    pitch?: number;
    /** Initial/controlled roll rotation in radians (default `0`). */
    roll?: number;
    /** Continuous yaw spin: `true` uses `0.5` rad/s, `false`/`0` disables, or pass rad/s. */
    autoSpin?: boolean | number;
    /** Enable pointer/keyboard controls. `true` enables drag, hover tilt, and keyboard arrows. */
    interactive?: boolean | InteractionOptions;
    /** Crisp 1px outer ink outline: boolean, color string/tuple/uint32, or config object (default `true`). */
    outline?: OutlineProp;
    /** Projected ground shadow: boolean or config object (default `true`). */
    shadow?: ShadowProp;
    /** Canvas clear color (default `"transparent"`). */
    background?: ColorInput;
    /** Key light direction `[x, y, z]` (default `[-0.52, -0.4, 0.75]`). */
    lightDir?: Vec3;
    /** Minimum `|detXY|` to keep using XY slices instead of switching planes mid-bank (default `0`). */
    planeHysteresis?: number;
    /** Suspend animation while preserving the current frame (default `false`). */
    paused?: boolean;
    /** Pause animation automatically while scrolled off-screen (default `true`). */
    pauseOffscreen?: boolean;
    /** Respect `prefers-reduced-motion: reduce` by disabling auto-spin, tilt, and shatter (default `true`). */
    reducedMotion?: boolean;
    /** Called when `yaw`, `pitch`, or `roll` changes during interaction or auto-spin. */
    onPoseChange?: (pose: SpriteStackPose) => void;
}
/** Imperative handle returned by `createSpriteStack`. */
export interface SpriteStackController {
    readonly stage: Stage;
    setVolume(volume: Volume | null): void;
    setPose(pose: Partial<SpriteStackPose>): void;
    getPose(): SpriteStackPose;
    update(options: Partial<SpriteStackOptions>): void;
    /** Trigger a damped spring burst separating slices vertically. */
    explode(strength?: number): void;
    /** Restore initial yaw, pitch, roll, spread, and clear velocity. */
    reset(): void;
    render(): void;
    toDataURL(type?: string): string;
    destroy(): void;
}
export declare function resolveAutoSpin(autoSpin: boolean | number | undefined): number;
export declare function resolveInteraction(interactive: boolean | InteractionOptions | undefined): Required<InteractionOptions>;
export declare function resolveOutline(outline: OutlineProp | undefined, isSpread: boolean): OutlineOptions | null;
export declare function resolveShadow(shadow: ShadowProp | undefined, bgPacked: number, originX: number, originY: number, squash: number): ShadowOptions | null;
/**
 * Mount an interactive, zero-WebGL sprite-stack turntable onto a `<canvas>`.
 * Renders at 1x art pixels and blits once at integer scale with `imageSmoothingEnabled = false`.
 *
 * @example
 * const ctrl = createSpriteStack(canvas, { volume, scale: 6, interactive: true, autoSpin: true });
 * ctrl.explode();
 * ctrl.destroy();
 */
export declare function createSpriteStack(canvas: HTMLCanvasElement, initial?: SpriteStackOptions): SpriteStackController;
