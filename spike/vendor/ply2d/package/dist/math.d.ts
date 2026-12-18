import type { Axis, ColorInput, Mat3, MaterialId, Vec3 } from "./types.js";
export declare const MAT_MATTE: MaterialId;
export declare const MAT_SATIN: MaterialId;
export declare const MAT_CHROME: MaterialId;
export declare const MAT_GLASS: MaterialId;
export declare const BAYER4: Uint8Array<ArrayBuffer>;
export declare const clamp: (x: number, lo?: number, hi?: number) => number;
export declare const mix: (a: number, b: number, k: number) => number;
export declare const smoothstep: (x: number) => number;
export declare const smootherstep: (x: number) => number;
export declare const packRgba: (r: number, g: number, b: number, a?: number) => number;
export declare const unpackRgba: (packed: number) => [number, number, number, number];
/**
 * Convert a `ColorInput` (packed uint32 RGBA, CSS hex string, `"transparent"`, or RGB/RGBA tuple)
 * into a packed little-endian uint32 RGBA value suitable for `Stage.buf32`.
 */
export declare function parseColor(input: ColorInput): number;
export declare function wrapAngle(a: number): number;
export declare function wrapAngleDiff(target: number, cur: number): number;
export declare function dampedSpring(x: number, v: number, target: number, dt: number, freq: number, zeta: number): [number, number];
export declare function rotAxis(axis: Axis | string, rad: number): Mat3;
export declare function rotXYZ(rx: number, ry: number, rz: number): Mat3;
export declare function rotZXY(turn: number, pitch: number, roll: number): Mat3;
export declare const rotMatrix: typeof rotZXY;
export declare function mul3(a: Mat3, b: Mat3): Mat3;
export declare function mulVec3(m: Mat3, x: number, y: number, z: number): Vec3;
