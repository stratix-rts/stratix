import type { AtlasImages, Color3, DecodeStripOptions, EncodedStrip, MaterialId, RgbaImage, RigAtlasMeta, Vec3, Volume, VolumeMeta } from "./types.js";
/**
 * Decode RGBA pixel buffer(s) of a horizontal slice strip into a compact typed 3D voxel volume.
 * Occupied voxels live in a palette-indexed table with Int8 normals; legacy `.occ`/`.rgb`/`.norm`/
 * `.mat`/`.emi`/`.surf` views are materialized lazily on demand.
 */
export declare function decodeStripVolume(slices: RgbaImage, meta: VolumeMeta, { normals, materials, emissive, yOffset, isAtlas }?: DecodeStripOptions): Volume;
type RawVolume = Omit<Volume, "surf" | "occ" | "rgb" | "norm" | "mat" | "emi">;
export declare function attachLazyVolumeViews(raw: RawVolume): Volume;
export declare function decodeAtlasPart(atlasImages: AtlasImages, rigMeta: RigAtlasMeta, partMeta: VolumeMeta & {
    name: string;
}): Volume;
/**
 * Estimate crisp outward 3D unit normals per occupied voxel by blending 6-neighbor gradients
 * with a 3x3x3 Sobel kernel, storing quantized Int8 triples on `vol.vNorm`.
 */
export declare function computeNormals(vol: Volume): Volume;
export declare function bevelOccupancy(occ: Uint8Array, w: number, l: number, h: number, passes?: number): Uint8Array;
export interface VoxelSample {
    color: Color3;
    material: MaterialId;
    emissive: boolean;
}
export interface VolumeBuilder {
    readonly w: number;
    readonly l: number;
    readonly h: number;
    set(x: number, y: number, z: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
    clear(x: number, y: number, z: number): this;
    get(x: number, y: number, z: number): VoxelSample | null;
    fillBox(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
    fillSphere(cx: number, cy: number, cz: number, r: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
    fillCylinder(cx: number, cy: number, z0: number, z1: number, r: number, color: Color3, material?: MaterialId, emissive?: boolean): this;
    mirrorX(): this;
    bevel(passes?: number): this;
    recolor(fn: (x: number, y: number, z: number, sample: VoxelSample) => Partial<VoxelSample> | void): this;
    build(opts?: {
        normals?: boolean;
        name?: string;
        pivot?: Vec3;
        offset?: Vec3;
    }): Volume;
}
export declare function createVolume(w: number, l: number, h: number, meta?: Omit<VolumeMeta, "w" | "l" | "h">): VolumeBuilder;
export declare function encodeStrip(vol: Volume, { normals, materials, emissive }?: {
    normals?: boolean;
    materials?: boolean;
    emissive?: boolean;
}): EncodedStrip;
export {};
