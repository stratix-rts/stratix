import type { Volume } from "../types.js";
export declare function isAsepriteBytes(bytes: Uint8Array): boolean;
export interface ParseAsepriteOptions {
    name?: string;
    /** Zero-based frame index to import (default 0). */
    frame?: number;
    /** Include hidden Aseprite layers as slices (default false). */
    includeHidden?: boolean;
    /** Compute smooth 3D normals automatically (default true). */
    normals?: boolean;
}
/**
 * Parse an Aseprite `.ase` / `.aseprite` file, turning each visible layer (bottom-to-top)
 * into a Z slice of a `Volume`. Supports 32-bit RGBA, 16-bit grayscale, 8-bit indexed,
 * raw & zlib-compressed cels, and linked cels.
 */
export declare function parseAseprite(input: Uint8Array | ArrayBuffer, opts?: ParseAsepriteOptions): Promise<Volume>;
