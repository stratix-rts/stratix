import type { Color3, MaterialId, MeshData, Volume } from "../types.js";
import { type VoxelizeOptions } from "./voxelize.js";
export interface MtlMaterial {
    color: Color3;
    material: MaterialId;
    emissive: boolean;
}
export declare function parseMtl(text: string): Record<string, MtlMaterial>;
export interface ParseObjOptions {
    name?: string;
    mtl?: string | Record<string, MtlMaterial>;
    defaultColor?: Color3;
}
/**
 * Parse a Wavefront `.obj` ASCII mesh (with optional `.mtl` materials, vertex colors,
 * UVs, negative indices, and fan triangulation for n-gons) into `MeshData`.
 */
export declare function parseObj(text: string, opts?: ParseObjOptions): MeshData;
export declare function parseObjToVolume(text: string, opts?: ParseObjOptions & VoxelizeOptions): Volume;
