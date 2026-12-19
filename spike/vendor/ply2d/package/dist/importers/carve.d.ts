import type { RgbaImage, Volume } from "../types.js";
export interface FourViews {
    top: RgbaImage;
    side: RgbaImage;
    front: RgbaImage;
    back: RgbaImage;
}
export interface CarveOptions {
    name?: string;
    /** Clip solid contiguous rows to an ellipse so round bodies (towers, balloons) do not carve square. Gapped rows stay square. */
    round?: boolean;
    /** Chamfer harsh 3-axis outer box corners while preserving flat faces and thin 1-2px features. */
    bevel?: number;
    /** Subtle ambient side darkening (0..0.4, default 0.15). */
    shade?: number;
    /** Compute smooth 3D normals automatically (default true). */
    normals?: boolean;
}
/**
 * Carve four orthographic pixel-art views (`top`, `side`, `front`, `back`) into a 3D `Volume`
 * via visual-hull intersection (`z = 0` on the ground), with optional lathe rounding and beveling.
 */
export declare function carveFourViews(views: FourViews, opts?: CarveOptions): Volume;
