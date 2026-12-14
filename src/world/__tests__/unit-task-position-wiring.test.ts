/**
 * 实时任务快照 → 单位落位的场景接线（mission_94）。
 * 真 BattlefieldScene / UnitRegistry / MapBoard，假 Phaser 表现层；
 * 断言同快照不位移、设施变更才走既有 applyUnitPosition 转移口。
 *
 * @jest-environment node
 */

jest.mock('phaser', () => {
  class Scene {
    constructor(_config?: unknown) {}
  }
  return {
    __esModule: true,
    default: { Scene, Scenes: { Events: { SHUTDOWN: 'shutdown' } } },
  };
});

import type { CharacterTask } from '../../core/types';
import { unitPoseForTasks } from '../objects/pose-projection';
import { UnitRegistry } from '../objects/unit-registry';
import { BattlefieldScene } from '../scenes/BattlefieldScene';

interface MoveCall {
  readonly unitId: string;
  readonly x: number;
  readonly y: number;
}

function task(id: string, characterId: string, status: CharacterTask['status']): CharacterTask {
  return {
    id,
    characterId,
    prompt: id,
    status,
    createdAt: 1,
    startedAt: status === 'queued' ? null : 2,
    endedAt: status === 'completed' || status === 'failed' || status === 'cancelled' ? 3 : null,
    output: '',
    missionId: null,
  };
}

function createHarness() {
  const scene = new BattlefieldScene();
  const registry = (scene as unknown as { units: UnitRegistry }).units;
  registry.sync([
    { id: 'u1', name: 'u1', status: 'idle', missionId: null, power: 1, characterId: 'c1' },
    { id: 'u2', name: 'u2', status: 'idle', missionId: null, power: 1, characterId: 'c2' },
  ]);
  registry.get('u1')!.setPosition(100, 100);
  registry.get('u2')!.setPosition(200, 200);

  const moves: MoveCall[] = [];
  const internals = scene as unknown as Record<string, unknown>;
  internals.unitLayer = {
    applyUnitPosition: (unitId: string, x: number, y: number) => {
      if (registry.get(unitId)?.setPosition(x, y)) moves.push({ unitId, x, y });
    },
    setTaskPhase: () => 'unchanged',
    hasTaskPhase: () => true,
    triggerCompleted: () => {},
    triggerGesture: () => {},
  };
  internals.speechLayer = { speak: () => {}, speakText: () => {} };
  internals.speechTrigger = { noteActivity: () => {} };
  internals.fxRouter = { play: () => {} };
  internals.taskFxLayer = { sync: () => {}, flipCard: () => {}, raiseFlag: () => {} };
  internals.buildingLayer = { sync: () => {} };
  internals.dependencyFlowLayer = { sync: () => {} };
  internals.bridge = { soundCue: () => {} };
  internals.taskRegionFraming = { peek: () => null, commit: () => {}, reset: () => {} };
  return { scene, registry, moves };
}

describe('syncTasks：实时单位复用站位投影', () => {
  test('无任务落广场、工作落设施；同快照静止，换设施才转移', () => {
    const { scene, registry, moves } = createHarness();
    const running = task('t1', 'c1', 'running');

    scene.syncTasks([], [running]);
    const buildings = (scene as unknown as { mapBuildings: Parameters<typeof unitPoseForTasks>[2] }).mapBuildings;
    const expectedWorker = unitPoseForTasks('c1', [running], buildings);
    const expectedIdle = unitPoseForTasks('c2', [running], buildings);
    expect(moves).toEqual([
      { unitId: 'u1', x: expectedWorker.x, y: expectedWorker.y },
      { unitId: 'u2', x: expectedIdle.x, y: expectedIdle.y },
    ]);
    expect(expectedIdle.posture).toBe('idle');
    expect(registry.get('u1')?.position).toEqual({ x: expectedWorker.x, y: expectedWorker.y });
    expect(registry.get('u2')?.position).toEqual({ x: expectedIdle.x, y: expectedIdle.y });

    moves.length = 0;
    scene.syncTasks([], [running]);
    expect(moves).toEqual([]);

    const transferred = task('t2', 'c1', 'running');
    scene.syncTasks([], [task('t1', 'c1', 'completed'), transferred]);
    const transferredBuildings = (scene as unknown as { mapBuildings: Parameters<typeof unitPoseForTasks>[2] }).mapBuildings;
    const expectedTransfer = unitPoseForTasks('c1', [transferred], transferredBuildings);
    expect(moves).toEqual([{ unitId: 'u1', x: expectedTransfer.x, y: expectedTransfer.y }]);
    expect(expectedTransfer).not.toMatchObject({ x: expectedWorker.x, y: expectedWorker.y });
  });
});
