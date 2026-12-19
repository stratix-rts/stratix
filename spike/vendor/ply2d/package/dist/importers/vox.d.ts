import type { Volume } from "../types.js";
export declare function isVoxBytes(bytes: Uint8Array): boolean;
export interface ParseVoxOptions {
    name?: string;
    /** Compute smooth 3D normals automatically (default true). */
    normals?: boolean;
    /** Extract a single sub-model by index instead of flattening the scene graph. */
    modelIndex?: number;
}
/**
 * Parse a MagicaVoxel `.vox` binary buffer into a `Volume` (supports `SIZE`, `XYZI`, `RGBA`,
 * `MATL` metal/glass/emissive, and `nTRN`/`nGRP`/`nSHP` scene graph transforms).
 */
export declare function parseVox(input: Uint8Array | ArrayBuffer, opts?: ParseVoxOptions): Volume;
