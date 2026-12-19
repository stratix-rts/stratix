import { type CanvasHTMLAttributes, type PointerEvent as ReactPointerEvent } from "react";
import { type InteractionOptions, type OutlineConfig, type OutlineProp, type ShadowConfig, type ShadowProp, type SizeProp, type SpriteStackController, type SpriteStackPose } from "./controller.js";
import { type LoadVolumeOptions, type VolumeFormat, type VolumeSource } from "./importers/load.js";
import { type FixedLoop, type Scene, type SceneEntity } from "./scene.js";
import type { ColorInput, Light, RgbaImage, RigPartMeta, RigPartState, Vec3, Volume } from "./types.js";
export type { ColorInput, InteractionOptions, LoadVolumeOptions, OutlineConfig, OutlineProp, ShadowConfig, ShadowProp, SizeProp, SpriteStackController, SpriteStackPose, VolumeFormat, VolumeSource, };
export type VolumeLoadStatus = "idle" | "loading" | "ready" | "error";
/** Source accepted for an auxiliary sprite-stack map (normals, materials, or emissive). */
export type MapSource = string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;
/** Optional companion PNG/image maps for a horizontal slice strip. */
export interface SpriteStackMaps {
    normals?: MapSource;
    materials?: MapSource;
    emissive?: MapSource;
}
/** Extra importer options forwarded to `loadVolume` (e.g. `resolution`, `colors`, `fill`, `format`). */
export type SpriteStackImportOptions = Omit<LoadVolumeOptions, "signal" | "slices" | "normalsMap" | "materialsMap" | "emissiveMap">;
export interface UseSpriteVolumeResult {
    volume: Volume | null;
    status: VolumeLoadStatus;
    error: Error | null;
    /** Re-run loading for the current source. */
    reload: () => void;
}
/**
 * Load a `Volume` from a PNG strip, `.stack.json` manifest, `.vox`, `.aseprite`, `.glb`, `.obj`,
 * binary buffer, or existing `Volume` with automatic `AbortController` cancellation.
 * Pre-decoded `Volume` instances resolve synchronously as `"ready"` on the first render.
 *
 * @example
 * const { volume, status } = useSpriteVolume("/sprites/car.vox");
 */
export declare function useSpriteVolume(source: VolumeSource | null | undefined, options?: Omit<LoadVolumeOptions, "signal">): UseSpriteVolumeResult;
/** Imperative ref handle exposed by `<SpriteStack />`. */
export interface SpriteStackHandle {
    readonly canvas: HTMLCanvasElement | null;
    readonly controller: SpriteStackController | null;
    getPose(): SpriteStackPose;
    setPose(pose: Partial<SpriteStackPose>): void;
    /** Trigger a damped spring burst separating slices vertically. */
    explode(strength?: number): void;
    /** Restore initial yaw, pitch, roll, spread, and clear velocity. */
    reset(): void;
    toDataURL(type?: string): string;
}
/** Props for `<SpriteStack />`. Mirrors `createSpriteStack` options with declarative loading. */
export interface SpriteStackProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "children" | "onError" | "onLoad"> {
    /** URL, binary buffer, `Blob`, `RgbaImage`, or pre-decoded `Volume`. */
    src?: VolumeSource | null;
    /** Required when `src` is a raw horizontal PNG slice strip without a `.stack.json` manifest. */
    slices?: number;
    /** Optional companion maps (`normals`, `materials`, `emissive`) for raw slice strips. */
    maps?: SpriteStackMaps;
    /** Extra importer options (e.g. `{ resolution: 40, colors: 32, fill: true, format: "glb" }`). */
    importOptions?: SpriteStackImportOptions;
    /** Controlled yaw rotation in radians. */
    yaw?: number;
    /** Controlled pitch rotation in radians. */
    pitch?: number;
    /** Controlled roll rotation in radians. */
    roll?: number;
    /** Uncontrolled initial yaw in radians (default `0.55`). */
    defaultYaw?: number;
    /** Uncontrolled initial pitch in radians (default `0`). */
    defaultPitch?: number;
    /** Uncontrolled initial roll in radians (default `0`). */
    defaultRoll?: number;
    /** Continuous yaw spin: `true` uses `0.5` rad/s, `false`/`0` disables, or pass rad/s. */
    autoSpin?: boolean | number;
    /** Enable pointer/keyboard controls. `true` enables drag, hover tilt, and keyboard arrows. */
    interactive?: boolean | InteractionOptions;
    /** Logical art-pixel canvas size (square or `[width, height]`). Auto-fits when omitted. */
    size?: SizeProp;
    /** Integer display scale multiplier applied once on blit (default `4`). */
    scale?: number;
    /** Vertical orthographic pitch squash in `(0.1..1]` (default `0.68`). */
    squash?: number;
    /** Vertical art-pixel spacing per Z slice (default `1`). */
    spacing?: number;
    /** Multiplicative slice separation for exploded views (default `1`). */
    spread?: number;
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
    /** Called after an async `src` resolves into a `Volume`. */
    onLoad?: (volume: Volume) => void;
    /** Called when loading or decoding `src` fails. */
    onError?: (error: Error) => void;
}
/**
 * Interactive zero-WebGL sprite-stack turntable rendered on a plain 2D `<canvas>`.
 * Accepts a slice strip, manifest, `.vox`, `.aseprite`, `.glb`, `.obj`, or pre-decoded `Volume`.
 *
 * @example
 * <SpriteStack src="/sprites/car_slices.png" slices={14} scale={6} interactive autoSpin />
 */
export declare const SpriteStack: import("react").ForwardRefExoticComponent<SpriteStackProps & import("react").RefAttributes<SpriteStackHandle>>;
/** Per-frame pose overrides returned by `SpriteRig`'s `onFrame` callback without React re-renders. */
export interface SpriteRigFrameOverride {
    yaw?: number;
    pitch?: number;
    roll?: number;
    explode?: number;
    pose?: Record<string, RigPartState | undefined>;
}
/** Props for `<SpriteRig />`. Renders an articulated multi-part hierarchy on a 2D `<canvas>`. */
export interface SpriteRigProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "children"> {
    parts: RigPartMeta[];
    volumes: Record<string, Volume | undefined>;
    pose?: Record<string, RigPartState | undefined>;
    center?: Vec3;
    /** Radial part separation distance in art pixels (default `0`). */
    explode?: number;
    yaw?: number;
    pitch?: number;
    roll?: number;
    /** Logical art-pixel canvas size (square or `[width, height]`, default `96`). */
    size?: SizeProp;
    scale?: number;
    squash?: number;
    spacing?: number;
    outline?: OutlineProp;
    shadow?: ShadowProp;
    background?: ColorInput;
    lightDir?: Vec3;
    /** Prebuilt `Light` object; takes precedence over `lightDir`. */
    light?: Light;
    paused?: boolean;
    /** Optional animation callback returning per-part overrides without React re-renders. */
    onFrame?: (elapsed: number, dt: number) => SpriteRigFrameOverride | void;
}
/**
 * Multi-part articulated sprite-stack rig renderer with hierarchical transforms and optional
 * zero-re-render `onFrame` driving.
 *
 * @example
 * <SpriteRig parts={meta} volumes={vols} size={112} onFrame={(t) => ({ yaw: t * 0.6 })} />
 */
export declare const SpriteRig: import("react").ForwardRefExoticComponent<SpriteRigProps & import("react").RefAttributes<HTMLCanvasElement>>;
/** Imperative ref handle exposed by `<SpriteScene />`. */
export interface SpriteSceneHandle {
    readonly canvas: HTMLCanvasElement | null;
    readonly scene: Scene | null;
    readonly loop: FixedLoop | null;
}
/** Props for `<SpriteScene />`. Hosts a fixed-timestep 2.5D `Scene` with pixel-exact picking. */
export interface SpriteSceneProps extends Omit<CanvasHTMLAttributes<HTMLCanvasElement>, "children"> {
    /** Logical art-pixel viewport (square or `[width, height]`, default `[320, 200]`). */
    size?: SizeProp;
    /** Integer display scale multiplier (default `3`). */
    scale?: number;
    squash?: number;
    spacing?: number;
    background?: ColorInput;
    outline?: OutlineProp;
    shadow?: boolean;
    lightDir?: Vec3;
    /** Prebuilt `Light` object; takes precedence over `lightDir`. */
    light?: Light;
    planeHysteresis?: number;
    /** Fixed simulation step in seconds (default `1 / 60`). */
    fixedDt?: number;
    paused?: boolean;
    onReady?: (scene: Scene) => void;
    onTick?: (dt: number, scene: Scene, elapsed: number) => void;
    onRender?: (scene: Scene, alpha: number, ctx: CanvasRenderingContext2D | null) => void;
    /** Fired on pointer down with the pixel-exact `SceneEntity` under the cursor, or `null`. */
    onPick?: (entity: SceneEntity | null, event: ReactPointerEvent<HTMLCanvasElement>) => void;
}
/**
 * Full 2.5D game viewport with quantized sub-pixel camera panning, fixed-timestep loop,
 * and pixel-exact entity picking on a plain 2D `<canvas>`.
 *
 * @example
 * <SpriteScene size={[320, 200]} scale={3} onReady={(s) => s.add({ id: "hero", volume })} />
 */
export declare const SpriteScene: import("react").ForwardRefExoticComponent<SpriteSceneProps & import("react").RefAttributes<SpriteSceneHandle>>;
