import type { FlexibleProp, GaitAudit, GaitAuditFrame, GaitController, GaitLegSpec, GaitOptions, KinematicsAudit, LimbIK2Options, LimbIK2Result, LimbIK3Options, LimbIK3Result, RigPartMeta, RigPartState, RigTransform, RotorcraftState, Vec2, Vec3 } from "./types.js";
/**
 * Recursively resolve parent -> child world rotation matrices and offsets for a rig's parts.
 */
export declare function composeHierarchy(parts: RigPartMeta[], stateByName?: Record<string, RigPartState | undefined>, center?: Vec3, explode?: number): Map<string, RigTransform>;
/**
 * Exact 2-bone analytical limb IK (coxa yaw + femur/tibia pitch) with sector clamping.
 */
export declare function solveLimbIK2(hip: Vec3, foot: Vec3, L1: number, L2: number, { nomYaw, maxYawDelta, coxaLen, kneeUp }?: LimbIK2Options): LimbIK2Result;
/**
 * Exact 3-segment biological arachnid/insect IK (femur, patella-tibia, steep tarsus tip).
 */
export declare function solveLimbIK3(hip: Vec3, foot: Vec3, L1: number, L2: number, L3: number, { nomYaw, maxYawDelta, tarsusPitchNear, tarsusPitchFar }?: LimbIK3Options): LimbIK3Result;
/** Elephant-style lateral-sequence quadruped gait (`RL -> FL -> RR -> FR` for `[FL, FR, RL, RR]`). */
export declare const GAIT_LATERAL_QUADRUPED: number[][];
/**
 * Deterministic world-space foot-locked multi-legged gait scheduler.
 * Defaults to a C1 `smootherstep` peel-glide-stomp arc with zero lift/land velocity kink.
 */
export declare function createGaitController(legs: GaitLegSpec[], { groups, stepDur, stepHeight, strideThresh, stagger, lead, flare, groundZ, swingCurve, }?: GaitOptions): GaitController;
/**
 * Audit a recorded multi-legged simulation for over-extension, adjacent leg crossing,
 * target stance foot-slide, and solved IK ankle rendered foot-slide.
 */
export declare function auditGait(frames: GaitAuditFrame[]): GaitAudit;
/**
 * Zero-phase multi-pass 1D Gaussian smoother (no phase lag, no C0 clamp kinks).
 */
export declare function gaussianSmooth(values: ArrayLike<number>, sigmaSamples: number, passes?: number): Float64Array;
/**
 * Centered finite-difference derivative with one-sided endpoints (avoids phase shift of backward diffs).
 */
export declare function centeredDiff(values: ArrayLike<number>, dt: number): Float64Array;
/**
 * Fritsch-Carlson monotone cubic Hermite spline evaluator (zero overshoot between keyframes).
 */
export declare function createMonotoneSpline<K extends string>(keys: Array<{
    t: number;
} & Record<K, number>>, channels: K[]): (t: number) => {
    val: Record<K, number>;
    vel: Record<K, number>;
};
export declare function stepRotorcraftCoupled(state: RotorcraftState, target: {
    x: number;
    y: number;
    alt: number;
    turn: number;
    pitchBias?: number;
    rollBias?: number;
}, dt: number, { posFreq, posZeta, altFreq, altZeta, yawFreq, yawZeta, maxTurnRate, attFreq, attZeta, pitchAccelGain, pitchDragGain, rollAccelGain, maxPitch, maxRoll, }?: {
    posFreq?: number | undefined;
    posZeta?: number | undefined;
    altFreq?: number | undefined;
    altZeta?: number | undefined;
    yawFreq?: number | undefined;
    yawZeta?: number | undefined;
    maxTurnRate?: number | undefined;
    attFreq?: number | undefined;
    attZeta?: number | undefined;
    pitchAccelGain?: number | undefined;
    pitchDragGain?: number | undefined;
    rollAccelGain?: number | undefined;
    maxPitch?: number | undefined;
    maxRoll?: number | undefined;
}): RotorcraftState;
export declare function stepFlexibleProps(props: FlexibleProp[], { t, dt, downwash, wind, blasts, }?: {
    t?: number;
    dt?: number;
    downwash?: {
        x: number;
        y: number;
        alt: number;
        strength: number;
        radius?: number;
        geHeight?: number;
    } | null;
    wind?: Vec2;
    blasts?: Array<{
        t: number;
        x: number;
        y: number;
        power: number;
        speed?: number;
    }>;
}): void;
export declare function auditKinematics(samples: Array<{
    x: number;
    y: number;
    turn: number;
    pitch?: number;
    roll?: number;
}>, dt: number): KinematicsAudit;
