import type { MeshData, RgbaImage, Volume } from "../types.js";
import { type VoxelizeOptions } from "./voxelize.js";
export declare function isGlbBytes(bytes: Uint8Array): boolean;
export interface ParseGlbOptions {
    name?: string;
    /** Optional custom image decoder for embedded non-PNG textures (e.g. JPEG via `createImageBitmap`). Embedded PNGs decode automatically with zero deps. */
    decodeImage?: (bytes: Uint8Array, mimeType: string) => Promise<RgbaImage | null>;
}
/**
 * Parse a glTF 2.0 binary `.glb` buffer (node hierarchy, TRS/matrix transforms, indexed/non-indexed
 * `TRIANGLES`, `POSITION`, `COLOR_0`, `TEXCOORD_0`, PBR factors, emissive, and embedded PNG textures)
 * into `MeshData`.
 */
export declare function parseGlb(input: Uint8Array | ArrayBuffer, opts?: ParseGlbOptions): Promise<MeshData>;
export declare function parseGlbToVolume(input: Uint8Array | ArrayBuffer, opts?: ParseGlbOptions & VoxelizeOptions): Promise<Volume>;
