"use client";
import { createElement, forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, } from "react";
import { createSpriteStack, resolveInteraction, resolveOutline, resolveShadow, } from "./controller.js";
import { loadVolume, } from "./importers/load.js";
import { clamp, mul3, mulVec3, packRgba, parseColor, rotZXY } from "./math.js";
import { applyOutlines, drawProjectedShadow, drawVolumeInverse, makeLight } from "./raster.js";
import { composeHierarchy } from "./rig.js";
import { createLoop, createScene, } from "./scene.js";
import { createStage } from "./stage.js";
const DEFAULT_LIGHT = [-0.52, -0.40, 0.75];
const DEFAULT_SCENE_BG = packRgba(244, 242, 236);
function isVolume(value) {
    return !!value && typeof value === "object" && "voxId" in value && "sliceBounds" in value && "w" in value && "h" in value;
}
function normalizeSize(size) {
    if (Array.isArray(size))
        return [Math.max(8, Math.round(size[0])), Math.max(8, Math.round(size[1]))];
    const s = Math.max(8, Math.round(size));
    return [s, s];
}
function mapKey(map) {
    return typeof map === "string" || map instanceof URL ? String(map) : !!map;
}
/**
 * Load a `Volume` from a PNG strip, `.stack.json` manifest, `.vox`, `.aseprite`, `.glb`, `.obj`,
 * binary buffer, or existing `Volume` with automatic `AbortController` cancellation.
 * Pre-decoded `Volume` instances resolve synchronously as `"ready"` on the first render.
 *
 * @example
 * const { volume, status } = useSpriteVolume("/sprites/car.vox");
 */
export function useSpriteVolume(source, options) {
    const direct = isVolume(source) ? source : null;
    const [asyncState, setAsyncState] = useState(() => ({
        volume: null,
        status: source && !direct ? "loading" : "idle",
        error: null,
    }));
    const [nonce, setNonce] = useState(0);
    const optsRef = useRef(options);
    optsRef.current = options;
    const optsKey = options
        ? JSON.stringify([
            options.format,
            options.slices,
            options.resolution,
            options.colors,
            options.axisUp,
            options.fill,
            options.normals,
            options.frame,
            options.modelIndex,
            options.name,
            mapKey(options.normalsMap),
            mapKey(options.materialsMap),
            mapKey(options.emissiveMap),
        ])
        : "";
    const reload = useCallback(() => setNonce((n) => n + 1), []);
    useEffect(() => {
        if (!source || direct) {
            setAsyncState((prev) => (prev.status === "idle" && prev.volume === null && prev.error === null ? prev : { volume: null, status: "idle", error: null }));
            return;
        }
        const ac = new AbortController();
        setAsyncState((prev) => ({ volume: prev.volume, status: "loading", error: null }));
        loadVolume(source, { ...optsRef.current, signal: ac.signal })
            .then((vol) => {
            if (ac.signal.aborted)
                return;
            setAsyncState({ volume: vol, status: "ready", error: null });
        })
            .catch((err) => {
            if (ac.signal.aborted)
                return;
            setAsyncState({ volume: null, status: "error", error: err instanceof Error ? err : new Error(String(err)) });
        });
        return () => ac.abort();
    }, [source, direct, optsKey, nonce]);
    if (direct)
        return { volume: direct, status: "ready", error: null, reload };
    if (!source)
        return { volume: null, status: "idle", error: null, reload };
    return { volume: asyncState.volume, status: asyncState.status, error: asyncState.error, reload };
}
/**
 * Interactive zero-WebGL sprite-stack turntable rendered on a plain 2D `<canvas>`.
 * Accepts a slice strip, manifest, `.vox`, `.aseprite`, `.glb`, `.obj`, or pre-decoded `Volume`.
 *
 * @example
 * <SpriteStack src="/sprites/car_slices.png" slices={14} scale={6} interactive autoSpin />
 */
export const SpriteStack = /* @__PURE__ */ forwardRef(function SpriteStack(props, forwardedRef) {
    const { src, slices, maps, importOptions, yaw, pitch, roll, defaultYaw, defaultPitch, defaultRoll, autoSpin, interactive, size, scale, squash, spacing, spread, outline, shadow, background, lightDir, planeHysteresis, paused, pauseOffscreen, reducedMotion, onPoseChange, onLoad, onError, className, tabIndex, role, ...rest } = props;
    const canvasRef = useRef(null);
    const ctrlRef = useRef(null);
    const onLoadRef = useRef(onLoad);
    const onErrorRef = useRef(onError);
    const onPoseRef = useRef(onPoseChange);
    onLoadRef.current = onLoad;
    onErrorRef.current = onError;
    onPoseRef.current = onPoseChange;
    const isDirect = isVolume(src);
    const { volume, status, error } = useSpriteVolume(src, isDirect
        ? undefined
        : {
            ...importOptions,
            slices,
            normalsMap: maps?.normals,
            materialsMap: maps?.materials,
            emissiveMap: maps?.emissive,
        });
    useEffect(() => {
        if (volume && !isDirect)
            onLoadRef.current?.(volume);
    }, [volume, isDirect]);
    useEffect(() => {
        if (error)
            onErrorRef.current?.(error);
    }, [error]);
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const ctrl = createSpriteStack(canvas, {
            volume,
            yaw: yaw ?? defaultYaw,
            pitch: pitch ?? defaultPitch,
            roll: roll ?? defaultRoll,
            autoSpin,
            interactive,
            size,
            scale,
            squash,
            spacing,
            spread,
            outline,
            shadow,
            background,
            lightDir,
            planeHysteresis,
            paused,
            pauseOffscreen,
            reducedMotion,
            onPoseChange: (p) => onPoseRef.current?.(p),
        });
        ctrlRef.current = ctrl;
        return () => {
            ctrl.destroy();
            ctrlRef.current = null;
        };
        // Mount controller once per canvas; subsequent prop changes flow through `ctrl.update`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    useEffect(() => {
        ctrlRef.current?.update({
            volume,
            yaw,
            pitch,
            roll,
            autoSpin,
            interactive,
            size,
            scale,
            squash,
            spacing,
            spread,
            outline,
            shadow,
            background,
            lightDir,
            planeHysteresis,
            paused,
            pauseOffscreen,
            reducedMotion,
        });
    }, [
        volume, yaw, pitch, roll, autoSpin, interactive, size, scale, squash,
        spacing, spread, outline, shadow, background, lightDir, planeHysteresis,
        paused, pauseOffscreen, reducedMotion,
    ]);
    useImperativeHandle(forwardedRef, () => ({
        get canvas() { return canvasRef.current; },
        get controller() { return ctrlRef.current; },
        getPose: () => ctrlRef.current?.getPose() ?? { yaw: 0, pitch: 0, roll: 0 },
        setPose: (p) => ctrlRef.current?.setPose(p),
        explode: (s) => ctrlRef.current?.explode(s),
        reset: () => ctrlRef.current?.reset(),
        toDataURL: (t) => ctrlRef.current?.toDataURL(t) ?? "",
    }), []);
    const ix = resolveInteraction(interactive);
    return createElement("canvas", {
        ...rest,
        ref: canvasRef,
        className: className ? `ply2d-canvas ${className}` : "ply2d-canvas",
        role: role ?? "img",
        tabIndex: tabIndex ?? (ix.keyboard ? 0 : undefined),
        "data-status": status,
    });
});
/**
 * Multi-part articulated sprite-stack rig renderer with hierarchical transforms and optional
 * zero-re-render `onFrame` driving.
 *
 * @example
 * <SpriteRig parts={meta} volumes={vols} size={112} onFrame={(t) => ({ yaw: t * 0.6 })} />
 */
export const SpriteRig = /* @__PURE__ */ forwardRef(function SpriteRig(props, forwardedRef) {
    const { parts, volumes, pose, center = [0, 0, 0], explode = 0, yaw = 0.55, pitch = 0, roll = 0, size = 96, scale = 4, squash = 0.68, spacing = 1, outline = true, shadow = true, background = 0, lightDir, light, paused = false, onFrame, className, role, ...rest } = props;
    const canvasRef = useRef(null);
    const propsRef = useRef(props);
    propsRef.current = props;
    const scratchRef = useRef(null);
    const setCanvasEl = useCallback((el) => {
        canvasRef.current = el;
        if (typeof forwardedRef === "function")
            forwardedRef(el);
        else if (forwardedRef)
            forwardedRef.current = el;
    }, [forwardedRef]);
    const drawOnce = useCallback((override) => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const cur = propsRef.current;
        const [aw, ah] = normalizeSize(cur.size ?? 96);
        const sc = Math.max(1, Math.round(cur.scale ?? 4));
        if (canvas.width !== aw * sc)
            canvas.width = aw * sc;
        if (canvas.height !== ah * sc)
            canvas.height = ah * sc;
        let scBuf = scratchRef.current;
        if (!scBuf || scBuf.aw !== aw || scBuf.ah !== ah) {
            const off = typeof document !== "undefined" ? document.createElement("canvas") : null;
            if (off) {
                off.width = aw;
                off.height = ah;
            }
            const octx = off?.getContext("2d") ?? null;
            const img = octx ? octx.createImageData(aw, ah) : null;
            scBuf = { aw, ah, stage: createStage(aw, ah), off, octx, img };
            scratchRef.current = scBuf;
        }
        const { stage, off, octx, img } = scBuf;
        const sq = cur.squash ?? 0.68;
        const sp = cur.spacing ?? 1;
        const bg = cur.background !== undefined ? parseColor(cur.background) : 0;
        const activeExplode = override?.explode ?? cur.explode ?? 0;
        stage.clear(bg);
        const lit = cur.light ?? makeLight(cur.lightDir ?? DEFAULT_LIGHT, sq);
        const Mroot = rotZXY(override?.yaw ?? cur.yaw ?? 0.55, override?.pitch ?? cur.pitch ?? 0, override?.roll ?? cur.roll ?? 0);
        const xf = composeHierarchy(cur.parts, override?.pose ?? cur.pose ?? {}, cur.center ?? [0, 0, 0], activeExplode);
        const ox = aw * 0.5, oy = ah * 0.58;
        const shadowOpts = resolveShadow(cur.shadow, bg, ox, oy, sq);
        const shadows = [];
        const drawList = [];
        for (let i = 0; i < cur.parts.length; i++) {
            const p = cur.parts[i];
            const vol = cur.volumes[p.name];
            const tr = xf.get(p.name);
            if (!vol || !tr || !tr.visible)
                continue;
            const M = mul3(Mroot, tr.R);
            const [bx, by, bz] = mulVec3(Mroot, tr.base[0], tr.base[1], tr.base[2]);
            const inst = { M, bx, by, bz, partId: i + 1 };
            drawList.push({ vol, inst });
            if (shadowOpts)
                shadows.push({ vol, ...inst });
        }
        if (shadowOpts && shadows.length > 0)
            drawProjectedShadow(stage, shadows, shadowOpts);
        for (const item of drawList) {
            drawVolumeInverse(stage, item.vol, item.inst, { originX: ox, originY: oy, squash: sq, lift: sp, light: lit });
        }
        const outlineOpts = resolveOutline(cur.outline, activeExplode > 0.05);
        if (outlineOpts)
            applyOutlines(stage, outlineOpts);
        const ctx = canvas.getContext("2d");
        if (ctx && off && octx && img) {
            img.data.set(new Uint8ClampedArray(stage.buf32.buffer, stage.buf32.byteOffset, stage.buf32.byteLength));
            octx.putImageData(img, 0, 0);
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.imageSmoothingEnabled = false;
            ctx.drawImage(off, 0, 0, aw, ah, 0, 0, canvas.width, canvas.height);
        }
    }, []);
    const hasOnFrame = typeof onFrame === "function";
    useEffect(() => {
        if (!hasOnFrame || paused)
            return;
        let prevElapsed = null;
        const loop = createLoop(() => { }, (_alpha, elapsed) => {
            const dt = prevElapsed === null ? 1 / 60 : clamp(elapsed - prevElapsed, 0.001, 0.05);
            prevElapsed = elapsed;
            drawOnce(propsRef.current.onFrame?.(elapsed, dt));
        });
        loop.start();
        return () => loop.stop();
    }, [drawOnce, hasOnFrame, paused]);
    const [sizeW, sizeH] = normalizeSize(size);
    useEffect(() => {
        drawOnce();
    }, [drawOnce, parts, volumes, pose, center, explode, yaw, pitch, roll, sizeW, sizeH, scale, squash, spacing, outline, shadow, background, lightDir, light]);
    return createElement("canvas", {
        ...rest,
        ref: setCanvasEl,
        className: className ? `ply2d-canvas ${className}` : "ply2d-canvas",
        role: role ?? "img",
    });
});
/**
 * Full 2.5D game viewport with quantized sub-pixel camera panning, fixed-timestep loop,
 * and pixel-exact entity picking on a plain 2D `<canvas>`.
 *
 * @example
 * <SpriteScene size={[320, 200]} scale={3} onReady={(s) => s.add({ id: "hero", volume })} />
 */
export const SpriteScene = /* @__PURE__ */ forwardRef(function SpriteScene(props, forwardedRef) {
    const { size = [320, 200], scale = 3, squash = 0.68, spacing = 1, background, outline, shadow = true, lightDir, light, planeHysteresis, fixedDt = 1 / 60, paused = false, onReady, onTick, onRender, onPick, onPointerDown, className, ...rest } = props;
    const [artWidth, artHeight] = normalizeSize(size);
    const canvasRef = useRef(null);
    const sceneRef = useRef(null);
    const loopRef = useRef(null);
    const renderRef = useRef(null);
    const pausedRef = useRef(paused);
    pausedRef.current = paused;
    const cbRef = useRef({ onReady, onTick, onRender, onPick });
    cbRef.current = { onReady, onTick, onRender, onPick };
    useEffect(() => {
        const canvas = canvasRef.current;
        if (!canvas)
            return;
        const sc = Math.max(1, Math.round(scale));
        const pad = 2;
        const outOpts = resolveOutline(outline, false);
        const scene = createScene(artWidth + pad * 2, artHeight + pad * 2, {
            background: background !== undefined ? parseColor(background) : DEFAULT_SCENE_BG,
            squash,
            lift: spacing,
            light: light ?? makeLight(lightDir ?? DEFAULT_LIGHT, squash),
            outline: outOpts !== null,
            outlineOpts: outOpts ?? undefined,
            shadows: shadow,
            planeHysteresis,
        });
        sceneRef.current = scene;
        canvas.width = artWidth * sc;
        canvas.height = artHeight * sc;
        const off = typeof document !== "undefined" ? document.createElement("canvas") : null;
        if (off) {
            off.width = scene.stage.aw;
            off.height = scene.stage.ah;
        }
        const octx = off?.getContext("2d") ?? null;
        const img = octx ? octx.createImageData(scene.stage.aw, scene.stage.ah) : null;
        cbRef.current.onReady?.(scene);
        const renderFrame = (alpha) => {
            const q = scene.render({ scale: sc });
            const dctx = canvas.getContext("2d");
            if (dctx && off && octx && img) {
                img.data.set(new Uint8ClampedArray(scene.stage.buf32.buffer, scene.stage.buf32.byteOffset, scene.stage.buf32.byteLength));
                octx.putImageData(img, 0, 0);
                dctx.imageSmoothingEnabled = false;
                dctx.drawImage(off, 0, 0, scene.stage.aw, scene.stage.ah, Math.round(-pad * sc + q.offsetX), Math.round(-pad * sc + q.offsetY), scene.stage.aw * sc, scene.stage.ah * sc);
            }
            cbRef.current.onRender?.(scene, alpha, dctx);
        };
        const loop = createLoop((dt, elapsed) => cbRef.current.onTick?.(dt, scene, elapsed), (alpha) => renderFrame(alpha), { fixedDt });
        loopRef.current = loop;
        renderRef.current = renderFrame;
        renderFrame(0);
        if (!paused)
            loop.start();
        return () => {
            loop.stop();
            loopRef.current = null;
            renderRef.current = null;
            sceneRef.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [artWidth, artHeight, scale, fixedDt]);
    useEffect(() => {
        const scene = sceneRef.current;
        if (!scene)
            return;
        scene.background = background !== undefined ? parseColor(background) : DEFAULT_SCENE_BG;
        const outOpts = resolveOutline(outline, false);
        scene.outline = outOpts !== null;
        scene.outlineOpts = outOpts ?? undefined;
        scene.shadows = shadow;
        scene.camera.squash = squash;
        scene.camera.lift = spacing;
        scene.light = light ?? makeLight(lightDir ?? DEFAULT_LIGHT, squash);
        scene.planeHysteresis = planeHysteresis ?? 0;
        if (pausedRef.current)
            renderRef.current?.(0);
    }, [background, outline, shadow, squash, spacing, light, lightDir, planeHysteresis]);
    useEffect(() => {
        if (paused)
            loopRef.current?.stop();
        else
            loopRef.current?.start();
    }, [paused]);
    useImperativeHandle(forwardedRef, () => ({
        get canvas() { return canvasRef.current; },
        get scene() { return sceneRef.current; },
        get loop() { return loopRef.current; },
    }), []);
    const handlePointerDown = (e) => {
        onPointerDown?.(e);
        if (!cbRef.current.onPick || !canvasRef.current || !sceneRef.current)
            return;
        const rect = canvasRef.current.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0)
            return;
        const ax = ((e.clientX - rect.left) / rect.width) * artWidth + 2;
        const ay = ((e.clientY - rect.top) / rect.height) * artHeight + 2;
        cbRef.current.onPick(sceneRef.current.pick(ax, ay), e);
    };
    return createElement("canvas", {
        ...rest,
        ref: canvasRef,
        onPointerDown: handlePointerDown,
        className: className ? `ply2d-canvas ${className}` : "ply2d-canvas",
    });
});
