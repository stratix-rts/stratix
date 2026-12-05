/**
 * @jest-environment node
 */

import * as fs from 'fs';
import * as path from 'path';

import { emitCommand, resetBus } from '../../core/bus';
import { createCoreRuntime } from '../../core/runtime';
import { createStore } from '../../core/store';
import { createWorldBridge, type WorldScenePort } from '../bridge/bus-adapter';

afterEach(() => {
  resetBus();
});

test('命令经真实 runtime 与 bridge 到达场景，任务和活跃副本保持不变', () => {
  const store = createStore({
    activeInstanceId: 'wsp_alpha',
    missions: [{ id: 'm1', title: '保留任务', phase: 'running', unitIds: [], createdAt: 1 }],
    tasks: [{
      id: 't1',
      characterId: 'c1',
      prompt: '仍在执行',
      status: 'running',
      output: '',
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
    }],
  });
  const before = store.getState();
  const runtime = createCoreRuntime({ store });
  const stop = runtime.start();
  let overviewCalls = 0;
  const port: WorldScenePort = {
    syncUnits: () => undefined,
    syncSelection: () => undefined,
    syncCameraOverview: () => { overviewCalls += 1; },
  };
  const bridge = createWorldBridge(port);

  emitCommand({ type: 'camera.overview' });

  expect(overviewCalls).toBe(1);
  expect(store.getState()).toBe(before);
  expect(store.getState().activeInstanceId).toBe('wsp_alpha');
  expect(store.getState().missions).toBe(before.missions);
  expect(store.getState().tasks).toBe(before.tasks);

  bridge.destroy();
  stop();
});

describe('BattlefieldScene 全景接线', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'scenes', 'BattlefieldScene.ts'), 'utf8');
  const overviewMethod = extractMethod(source, 'syncCameraOverview(): void {');
  const homeMethod = extractMethod(source, 'private cameraHome(durationMs: number): void {');
  const escapeMethod = extractMethod(source, 'private onEscape(): void {');

  test('顶栏入口与 ESC 都复用 cameraHome；cameraHome 仍走 overviewPose', () => {
    expect(overviewMethod).toContain('this.cameraHome(CAMERA_METRICS.moveDurationMs)');
    expect(homeMethod).toContain('overviewPose(this.viewport(), DEFAULT_WORLD_BOUNDS)');
    expect(escapeMethod).toContain('this.syncCameraOverview()');
    expect(overviewMethod).not.toMatch(/syncTasks|syncUnits|mapBoard|units\.destroy|project\./);
    expect(overviewMethod).not.toMatch(/overviewPose\(/);
  });
});

function extractMethod(source: string, signature: string): string {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`方法签名未找到：${signature}`);
  let depth = 0;
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, index + 1);
    }
  }
  throw new Error(`方法体括号不配对：${signature}`);
}
