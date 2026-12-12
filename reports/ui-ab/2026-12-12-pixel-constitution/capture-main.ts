/**
 * 文件职责：像素宪法 A/B 证据页的**启动入口** —— 起 Phaser.Game，装宪法开关，暴露自动化口。
 *
 * ★ 采样开关怎么来的（这是「前 / 后」差异的来源）：
 *   证据页**不自己写** pixelArt / roundPixels，而是去读**渲染层的那一份**
 *   （src/core/theme/pixel-constitution.ts）。基线检出里没有这个文件 ⇒ 404 ⇒
 *   回落成「没开 pixelArt」—— 那正是基线战场的样子（线性插值 + 0.8 非整数缩放）。
 *   why 用运行时 URL import（@vite-ignore）：模块不存在时 vite 不会在转译期炸掉，
 *   只是运行时 404 ⇒ Promise reject ⇒ catch 兜底。
 *
 * 禁止事项：
 *   1. 被生产入口 import —— 本目录只配 capture.html；
 *   2. 在这里实现任何相位 / 动画规则 —— 那些全在 world/ 与 app/ 的生产模块里。
 */

import Phaser from 'phaser';

import { buildCaptureEnv } from './capture-env';
import { CAPTURE_SCENE_KEY, CaptureScene, type CaptureApi } from './capture-scene';

/** 页面暴露给 Playwright 的口。 */
export interface AbWindow {
  /** 六个相位都贴上精灵之后才 resolve。 */
  readonly ready: Promise<void>;
  /** 场景口。 */
  readonly api: CaptureApi;
  /** 采样开关的实际取值（前 / 后 的差异点）。 */
  readonly constitution: { readonly pixelArt: boolean; readonly roundPixels: boolean };
}

declare global {
  interface Window {
    __ab?: AbWindow;
  }
}

/**
 * 读渲染层的像素宪法开关。
 *
 * @returns 取到的开关；基线（没有这个文件）⇒ 全 false。
 */
async function readConstitution(): Promise<{ pixelArt: boolean; roundPixels: boolean }> {
  try {
    const url = '/src/core/theme/pixel-constitution.ts';
    const mod = (await import(/* @vite-ignore */ url)) as {
      PIXEL_CONSTITUTION?: { pixelArt: boolean; roundPixels: boolean };
    };
    const constitution = mod.PIXEL_CONSTITUTION;
    if (constitution) {
      return { pixelArt: constitution.pixelArt, roundPixels: constitution.roundPixels };
    }
  } catch {
    // 基线检出里没有这个文件 —— 回落即「战场没开像素采样」。
  }
  return { pixelArt: false, roundPixels: false };
}

async function boot(): Promise<void> {
  const constitution = await readConstitution();
  await buildCaptureEnv();

  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'battlefield',
    width: 1280,
    height: 720,
    backgroundColor: '#0f131b',
    // ★ 像素宪法 §1：采样模式（最近邻 + 位置取整）。
    pixelArt: constitution.pixelArt,
    roundPixels: constitution.roundPixels,
    scene: [CaptureScene],
  });

  const scene = () => game.scene.getScene(CAPTURE_SCENE_KEY) as CaptureScene;

  const ready = new Promise<void>((resolve) => {
    const timer = window.setInterval(() => {
      const current = scene();
      if (!current) return;
      const frames = current.phaseList().map((item) => current.frameOf(item.id));
      if (frames.length > 0 && frames.every((frame) => frame !== null)) {
        window.clearInterval(timer);
        resolve();
      }
    }, 100);
  });

  game.events.once(Phaser.Core.Events.POST_RENDER, () => {
    const current = scene();
    const api: CaptureApi = {
      phases: current.phaseList(),
      frameOf: (unitId) => current.frameOf(unitId),
      setPhase: (unitId, phase) => current.setPhase(unitId, phase),
      focus: (kind) => current.focus(kind),
      startMarch: () => current.startMarch(),
      stopMarch: () => current.stopMarch(),
      snapshot: () => current.snapshot(),
      positions: () => current.positions(),
      containers: () => current.containers(),
    };
    window.__ab = { ready, api, constitution };
  });
}

void boot();
