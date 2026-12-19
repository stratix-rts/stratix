import type { RgbaImage, Volume } from "../types.js";
import type { ParseGlbOptions } from "./glb.js";
import type { ParseObjOptions } from "./obj.js";
import type { ParseVoxOptions } from "./vox.js";
import type { VoxelizeOptions } from "./voxelize.js";
export type VolumeSource = string | URL | Uint8Array | ArrayBuffer | Blob | RgbaImage | Volume;
export type VolumeFormat = "auto" | "strip" | "vox" | "aseprite" | "obj" | "glb" | "manifest";
export interface LoadVolumeOptions extends ParseVoxOptions, ParseObjOptions, ParseGlbOptions, VoxelizeOptions {
    format?: VolumeFormat;
    /** Required when loading a raw horizontal PNG slice strip without a `.stack.json` manifest. */
    slices?: number;
    normalsMap?: string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;
    materialsMap?: string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;
    emissiveMap?: string | URL | Uint8Array | ArrayBuffer | RgbaImage | null;
    frame?: number;
    signal?: AbortSignal;
}
/**
 * Load a `Volume` from a URL, binary buffer, `Blob`, `RgbaImage`, or existing `Volume`.
 * Auto-detects MagicaVoxel `.vox`, glTF `.glb`, Wavefront `.obj`, Aseprite `.ase`/`.aseprite`,
 * `ply2d-stack/1` JSON manifests, and horizontal PNG slice strips.
 */
export declare function loadVolume(source: VolumeSource, opts?: LoadVolumeOptions): Promise<Volume>;
