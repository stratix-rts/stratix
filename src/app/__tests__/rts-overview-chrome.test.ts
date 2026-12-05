/**
 * task_239_02_01 R4：真实相机全景 → 纯展示 DOM 标记 → 窄屏工作面板恢复/清理。
 * @jest-environment jsdom
 */

import * as fs from 'fs';
import * as path from 'path';
import * as ts from 'typescript';
import * as vm from 'vm';

import { emitWorldEvent, onWorldEvent, resetBus } from '../../core/bus';
import type { Bounds, WorldEvent } from '../../core/types';
import {
  DEFAULT_WORLD_BOUNDS,
  type CameraPose,
  type Viewport,
} from '../../world/camera/camera-math';
import { overviewPose } from '../../world/camera/camera-nav';

const MAIN_ENTRY = path.join(__dirname, '..', 'main', 'main-entry.ts');
const SOURCE = fs.readFileSync(MAIN_ENTRY, 'utf8');

interface MainEntryOverviewHelpers {
  readonly isRtsOverviewPose: (pose: CameraPose, viewport: Viewport, bounds?: Bounds) => boolean;
  readonly mountRtsOverviewChrome: (ports: {
    readonly root: HTMLElement;
    readonly viewport: () => Viewport;
    readonly onWorldEvent: (handler: (event: WorldEvent) => void) => () => void;
  }) => () => void;
}

function loadHelpers(): MainEntryOverviewHelpers {
  const { outputText } = ts.transpileModule(SOURCE, {
    fileName: MAIN_ENTRY,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const sandboxModule = { exports: {} as Record<string, unknown> };
  vm.runInNewContext(outputText, {
    require: (id: string) => {
      if (id === '../../world/camera/camera-math') return { DEFAULT_WORLD_BOUNDS };
      if (id === '../../world/camera/camera-nav') return { overviewPose };
      return {};
    },
    module: sandboxModule,
    exports: sandboxModule.exports,
    document: { readyState: 'loading', addEventListener: () => undefined },
  });
  return sandboxModule.exports as unknown as MainEntryOverviewHelpers;
}

afterEach(() => {
  resetBus();
  document.documentElement.removeAttribute('data-rts-overview');
});

describe('同源 overview 判定', () => {
  test.each([
    ['640×900 / 默认边界', { width: 640, height: 900 }, DEFAULT_WORLD_BOUNDS],
    ['1280×720 / 默认边界', { width: 1280, height: 720 }, DEFAULT_WORLD_BOUNDS],
    ['800×600 / 自定义边界', { width: 800, height: 600 }, { x: 100, y: -50, width: 1600, height: 1200 }],
  ])('%s：只接受 overviewPose 算出的 center/zoom', (_name, viewport, bounds) => {
    const { isRtsOverviewPose } = loadHelpers();
    const expected = overviewPose(viewport, bounds);

    expect(isRtsOverviewPose(expected, viewport, bounds)).toBe(true);
    expect(isRtsOverviewPose({
      center: { x: expected.center.x + 1, y: expected.center.y },
      zoom: expected.zoom,
    }, viewport, bounds)).toBe(false);
    expect(isRtsOverviewPose({
      center: expected.center,
      zoom: expected.zoom * 1.1,
    }, viewport, bounds)).toBe(false);
  });

  test('zoom 浮点尾差在小 epsilon 内仍算全景，真实缩放立即离开', () => {
    const { isRtsOverviewPose } = loadHelpers();
    const viewport = { width: 640, height: 900 };
    const expected = overviewPose(viewport, DEFAULT_WORLD_BOUNDS);

    expect(isRtsOverviewPose({
      center: expected.center,
      zoom: expected.zoom + 0.0000005,
    }, viewport)).toBe(true);
    expect(isRtsOverviewPose({
      center: expected.center,
      zoom: expected.zoom + 0.000005,
    }, viewport)).toBe(false);
  });

  test('视口尚未布局或位姿非有限值时不打全景标记', () => {
    const { isRtsOverviewPose } = loadHelpers();
    const viewport = { width: 640, height: 900 };
    const expected = overviewPose(viewport, DEFAULT_WORLD_BOUNDS);

    expect(isRtsOverviewPose(expected, { width: 0, height: 900 })).toBe(false);
    expect(isRtsOverviewPose({ center: expected.center, zoom: Number.NaN }, viewport)).toBe(false);
  });
});

describe('组合根订阅与恢复', () => {
  test('真实 camera.moved 驱动 true/false；清理同时退订并移除属性', () => {
    const { mountRtsOverviewChrome } = loadHelpers();
    let viewport = { width: 640, height: 900 };
    const stop = mountRtsOverviewChrome({
      root: document.documentElement,
      viewport: () => viewport,
      onWorldEvent,
    });
    const move = (pose: CameraPose): void => {
      emitWorldEvent({ type: 'camera.moved', center: pose.center, zoom: pose.zoom });
    };

    expect(document.documentElement.getAttribute('data-rts-overview')).toBe('false');
    move(overviewPose(viewport, DEFAULT_WORLD_BOUNDS));
    expect(document.documentElement.getAttribute('data-rts-overview')).toBe('true');

    emitWorldEvent({ type: 'project.click', instanceId: 'wsp_real' });
    expect(document.documentElement.getAttribute('data-rts-overview')).toBe('true');

    viewport = { width: 800, height: 600 };
    move(overviewPose(viewport, DEFAULT_WORLD_BOUNDS));
    expect(document.documentElement.getAttribute('data-rts-overview')).toBe('true');

    move({
      center: { x: DEFAULT_WORLD_BOUNDS.x + 100, y: DEFAULT_WORLD_BOUNDS.y + 100 },
      zoom: 1,
    });
    expect(document.documentElement.getAttribute('data-rts-overview')).toBe('false');

    move(overviewPose(viewport, DEFAULT_WORLD_BOUNDS));
    expect(document.documentElement.getAttribute('data-rts-overview')).toBe('true');
    stop();
    expect(document.documentElement.hasAttribute('data-rts-overview')).toBe(false);

    move(overviewPose(viewport, DEFAULT_WORLD_BOUNDS));
    expect(document.documentElement.hasAttribute('data-rts-overview')).toBe(false);
  });

  test('生产装配在 Phaser 前订阅，并在 pagehide 走同一清理闭包', () => {
    const mount = SOURCE.indexOf('const stopRtsOverviewChrome = mountRtsOverviewChrome');
    const game = SOURCE.indexOf('const game = new Phaser.Game');
    const pagehide = SOURCE.indexOf("'pagehide'");
    expect(mount).toBeGreaterThan(-1);
    expect(game).toBeGreaterThan(mount);
    expect(pagehide).toBeGreaterThan(game);
    expect(SOURCE.slice(pagehide)).toContain('stopRtsOverviewChrome();');
  });
});

describe('统一搜索下的 RTS overview 回归', () => {
  test('生产只保留统一焦点协调器，pagehide 清理且未引入 project.exit', () => {
    expect(SOURCE).toContain('const worldFocusNavigation = createWorldFocusNavigation');
    expect(SOURCE).not.toContain('const focusDemoTarget');
    expect(SOURCE).toContain('projectOverview: (state) => projectOverviewItems(state)');
    const pagehide = SOURCE.indexOf("'pagehide'");
    expect(SOURCE.slice(pagehide)).toContain('worldFocusNavigation.dispose();');
    const search = SOURCE.indexOf('focusSearch: {');
    expect(search).toBeGreaterThan(-1);
    expect(SOURCE.slice(search, SOURCE.indexOf('taskStats:', search))).not.toContain('project.exit');
  });

  test('仅 demoPlayback 开启结果信封回放，Atlas 保持默认任务存在性检查', () => {
    const atlas = SOURCE.indexOf('const onAtlasFocus');
    const playback = SOURCE.indexOf('const demoPlayback');
    const playbackEnd = SOURCE.indexOf('characterName:', playback);
    expect(atlas).toBeGreaterThan(-1);
    expect(playback).toBeGreaterThan(atlas);
    expect(playbackEnd).toBeGreaterThan(playback);
    expect(SOURCE.slice(atlas, playback)).not.toContain("source: 'result-envelope'");
    expect(SOURCE.slice(playback, playbackEnd)).toContain("source: 'result-envelope'");
    expect(SOURCE.match(/source: 'result-envelope'/g)).toHaveLength(1);
  });
});
