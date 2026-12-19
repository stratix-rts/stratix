import type { Light, OutlineOptions, Stage, TurntableCache, Vec2, Volume } from "./types.js";
export interface CameraBounds {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
}
export interface CameraOptions {
    x?: number;
    y?: number;
    squash?: number;
    lift?: number;
    followFreq?: number;
    followZeta?: number;
    bounds?: CameraBounds | null;
}
export interface Camera2D {
    x: number;
    y: number;
    vx: number;
    vy: number;
    squash: number;
    lift: number;
    sinE: number;
    cosE: number;
    bounds: CameraBounds | null;
    /** Integer-locked world origin and sub-pixel remainder for jitter-free art-pixel panning. */
    quantizedOrigin(aw: number, ah: number, scale: number): {
        originX: number;
        originY: number;
        offsetX: number;
        offsetY: number;
    };
    project(wx: number, wy: number, wz: number, aw: number, ah: number): {
        x: number;
        y: number;
        depth: number;
    };
    unproject(sx: number, sy: number, wz: number, aw: number, ah: number): Vec2;
    depthOf(wy: number, wz: number): number;
    follow(targetX: number, targetY: number, dt: number): void;
    snap(targetX: number, targetY: number): void;
}
export declare function createCamera({ x, y, squash, lift, followFreq, followZeta, bounds, }?: CameraOptions): Camera2D;
export interface SceneEntityInput {
    id: string;
    volume?: Volume;
    cache?: TurntableCache;
    x?: number;
    y?: number;
    z?: number;
    yaw?: number;
    pitch?: number;
    roll?: number;
    radius?: number;
    shadow?: boolean;
    visible?: boolean;
    swayX?: number;
    swayY?: number;
    sliceSpread?: number;
    data?: Record<string, unknown>;
}
export interface SceneEntity {
    id: string;
    /** Numeric part ID written into `stage.idBuf` (1..511) for pixel-exact picking. */
    pickId: number;
    volume?: Volume;
    cache?: TurntableCache;
    x: number;
    y: number;
    z: number;
    yaw: number;
    pitch: number;
    roll: number;
    radius: number;
    shadow: boolean;
    visible: boolean;
    swayX: number;
    swayY: number;
    sliceSpread: number;
    data: Record<string, unknown>;
}
export interface SceneOptions {
    background?: number;
    squash?: number;
    lift?: number;
    light?: Light;
    outline?: boolean;
    outlineOpts?: OutlineOptions;
    shadows?: boolean;
    planeHysteresis?: number;
}
export interface Scene {
    stage: Stage;
    camera: Camera2D;
    light: Light;
    background: number;
    outline: boolean;
    outlineOpts?: OutlineOptions;
    shadows: boolean;
    planeHysteresis: number;
    add(input: SceneEntityInput): SceneEntity;
    remove(id: string): boolean;
    get(id: string): SceneEntity | undefined;
    list(): SceneEntity[];
    clear(): void;
    pick(artX: number, artY: number): SceneEntity | null;
    render(opts?: {
        scale?: number;
        onBeforeEntities?: (stage: Stage, originX: number, originY: number) => void;
        onAfterOutlines?: (stage: Stage, originX: number, originY: number) => void;
    }): {
        offsetX: number;
        offsetY: number;
        originX: number;
        originY: number;
    };
    resize(aw: number, ah: number): void;
}
export declare function createScene(aw: number, ah: number, opts?: SceneOptions): Scene;
/**
 * Push overlapping orthographic bodies apart in 2D screen space (prevents actors at different
 * heights from appearing to pass through each other).
 */
export declare function resolveOverlaps2D(bodies: Array<{
    x: number;
    y: number;
    radius: number;
    fixed?: boolean;
}>, { squash, iterations, padding }?: {
    squash?: number;
    iterations?: number;
    padding?: number;
}): number;
export interface FixedLoop {
    readonly running: boolean;
    start(): void;
    stop(): void;
    step(dt: number): void;
}
/**
 * Fixed-timestep game loop (`requestAnimationFrame`) with accumulator clamping so tab switches
 * never produce giant physics jumps.
 */
export declare function createLoop(onTick: (dt: number, elapsed: number) => void, onRender: (alpha: number, elapsed: number) => void, { fixedDt, maxFrameDt }?: {
    fixedDt?: number;
    maxFrameDt?: number;
}): FixedLoop;
