jest.mock('phaser', () => {
  class Scene {}
  return { __esModule: true, default: { Scene } };
});

import { onWorldEvent, resetBus } from '../../core/bus';
import type { UnitView, WorldEvent } from '../../core/types';
import type { TransportEvent } from '../../app/services/cli-transport/transport';
import { createStratixService } from '../../stratix-gateway/service/stratix-service';
import { createWorldBridge } from '../bridge/bus-adapter';
import { DEFAULT_WORLD_BOUNDS } from '../camera';
import { expGainLabel } from '../objects/task-fx';
import { UnitRegistry } from '../objects/unit-registry';
import { BattlefieldScene } from '../scenes/BattlefieldScene';

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 5000) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function* echoTransport(): AsyncGenerator<TransportEvent> {
  yield { type: 'message', text: '真实完成输出' };
  yield { type: 'done', exitCode: 0, text: '真实完成输出', sessionId: null };
}

test('端到端：任务执行环完成产生 exp.gained，战场飘字使用同一真实数值', async () => {
  resetBus();
  const service = createStratixService({
    taskExecution: { createTransport: () => ({ spawn: () => echoTransport() }) },
  });
  const created = service.character.createCharacter({ name: '经验角色', agentKind: 'claude-code', skinId: 'skin-default' });
  if (!created.ok) throw new Error('建档失败');
  service.store.setDetectedAgents([
    { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
  ]);
  const registry = new UnitRegistry({ worldBounds: DEFAULT_WORLD_BOUNDS });
  const scene = Object.create(BattlefieldScene.prototype) as BattlefieldScene;
  const floats: Array<{ unitId: string; label: string | null }> = [];
  Object.assign(scene, {
    units: registry,
    taskFxLayer: {
      showExpGained: (unitId: string, amount: number) => {
        floats.push({ unitId, label: expGainLabel(amount) });
        return true;
      },
    },
  });
  const bridge = createWorldBridge({
    syncUnits: (units: readonly UnitView[]) => { registry.sync(units); },
    syncSelection: () => undefined,
    syncExpGained: (characterId: string, amount: number) => scene.syncExpGained(characterId, amount),
  }, { readState: () => service.store.getState() });
  bridge.refresh?.();
  const exps: Array<{ amount: number; source: string }> = [];
  const off = onWorldEvent((event: WorldEvent) => {
    if (event.type === 'exp.gained') exps.push({ amount: event.amount, source: event.source });
  });

  try {
    const task = service.task.assignTask({ characterId: created.character.id, prompt: '完成真实任务' });
    if (!task) throw new Error('派发失败');
    await waitFor(() => service.store.getState().tasks?.[0]?.status === 'completed', '任务真实完成');

    expect(exps).toHaveLength(1);
    expect(exps[0]?.source).toBe('task_completed');
    expect(floats).toHaveLength(1);
    expect(floats[0]?.label).toBe(`+${exps[0]?.amount} EXP · 完成任务`);
    expect(service.store.getState().characters[0]?.experience).toBe(exps[0]?.amount);
  } finally {
    off();
    bridge.destroy();
    service.stop();
    resetBus();
  }
});
