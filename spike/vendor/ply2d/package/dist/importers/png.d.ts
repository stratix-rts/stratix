import type { RgbaImage } from "../types.js";
export declare function isPngBytes(bytes: Uint8Array): boolean;
/**
 * Encode an 8-bit RGBA image buffer into a valid PNG byte stream (zero dependencies).
 */
export declare function encodePng(img: RgbaImage): Promise<Uint8Array>;
/**
 * Decode a non-interlaced 8-bit PNG (grayscale, RGB, indexed, grayscale+alpha, or RGBA)
 * into an `RgbaImage` with zero external dependencies.
 */
export declare function decodePng(bytes: Uint8Array): Promise<RgbaImage>;
