import type { Color3 } from "../types.js";
/**
 * Quantize a list of RGB colors down to at most `maxColors` representative palette entries
 * using median-cut splitting, returning the quantized color per input entry.
 */
export declare function quantizeRgb(colors: Color3[], maxColors: number): Color3[];
