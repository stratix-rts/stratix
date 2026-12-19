import type { MeshData, Volume } from "../types.js";
export interface VoxelizeOptions {
    /** Target voxel count along the longest axis (default 32, max 256). */
    resolution?: number;
    /** Which axis is "up" in the source mesh (default `"y"` for glTF/OBJ; `"z"` for Blender/CAD). */
    axisUp?: "y" | "z";
    /** Solid-fill closed interior cavities via exterior flood fill (default false). */
    fill?: boolean;
    /** Optional median-cut palette cap (0 keeps exact sampled colors, default 32). */
    colors?: number;
    /** Compute smooth 3D normals automatically (default true). */
    normals?: boolean;
    name?: string;
}
/**
 * Voxelize a triangle `MeshData` (from `.glb` or `.obj`) into a watertight `Volume` with
 * barycentric vertex-color / UV texture sampling, optional interior fill, and median-cut
 * palette quantization.
 */
export declare function voxelizeMesh(mesh: MeshData, opts?: VoxelizeOptions): Volume;
