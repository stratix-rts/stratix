/**
 * 文件职责：**在制占用明细的三档分类**（@since task_1798037696563_18 · mission_1797999789279_35）——
 *   `stratix_mission_ready` 的占用明细按编组当前事实分三档：
 *   active_work（挂着在跑的活儿）/ queued_only（只有 queued 在排）/ not_dispatched（confirmed 但零任务）。
 *
 * 三条钉子：① 三档各一案（分类正确）；② by_class 汇总与条目一致；
 *   ③ confirmed_at（确认时刻锚点）如实回读 —— 锚点在非相位账本里，读不回时是 null（不编造）。
 *
 * 输入：真 core 运行时（createCoreRuntime + emitCommand + createCoreMcpHost）+ 真元数据账本（临时目录）。
 * 禁止事项：不打桩 core（占用明细来自 core 的 buildWipOccupancy）。
 */

import { mkdtemp, rm } from 'fs/promises';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { CharacterTask, MissionView, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { missionReadyTool } from '../governance';
import {
  emptyMissionMetadataLedger,
  saveMissionMetadataLedger,
} from '../mission-metadata-store';
import type { McpHost } from '../../types';

const INSTANCE = 'wsp_sandbox';
const CONFIRMED_AT = 1_700_000_123_456;

function missionView(id: string, phase: MissionView['phase']): MissionView {
  return {
    id,
    title: `编组 ${id}`,
    phase,
    unitIds: ['u-1'],
    createdAt: 1,
    instanceId: INSTANCE,
  } as unknown as MissionView;
}

function taskOf(id: string, status: CharacterTask['status'], missionId: string): CharacterTask {
  return {
    id,
    characterId: 'ch_x',
    prompt: `活儿 ${id}`,
    status,
    createdAt: 1,
    startedAt: status === 'running' ? 2 : null,
    endedAt: null,
    output: '',
    missionId,
    instanceId: INSTANCE,
  } as unknown as CharacterTask;
}

interface OccupantView {
  readonly id: string;
  readonly reason: string;
}

interface ClassView {
  readonly count: number;
  readonly items: ReadonlyArray<{ readonly id: string; readonly confirmed_at: number | null }>;
}

interface ReadyView {
  readonly wip_occupants: {
    readonly count: number;
    readonly items: readonly OccupantView[];
    readonly by_class: Record<string, ClassView>;
  };
}

async function readReady(host: McpHost): Promise<ReadyView> {
  const result = (await missionReadyTool.handler({}, host)) as {
    structuredContent?: { ok: boolean; data: ReadyView };
  };
  expect(result.structuredContent?.ok).toBe(true);
  return result.structuredContent?.data as ReadyView;
}

describe('在制占用明细的三档分类（task_1798037696563_18 · mission_1797999789279_35）', () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'stratix-wip-class-'));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('①②③ 三档各一案 + by_class 汇总 + confirmed_at 锚点回读', async () => {
    const store: CoreStore = createStore({
      characters: [],
      detectedAgents: [],
      units: [],
      missions: [
        missionView('m-active', 'running'),
        missionView('m-queued', 'running'),
        missionView('m-none', 'confirmed'),
      ],
      tasks: [
        taskOf('t-run', 'running', 'm-active'),
        taskOf('t-queue', 'queued', 'm-queued'),
      ],
    } as unknown as Parameters<typeof createStore>[0]);
    const runtime = createCoreRuntime({ store });
    const stopRuntime = runtime.start();
    try {
      // 确认时刻锚点落在非相位账本里（与 missionConfirmTool 写的是同一份）。
      const ledger = emptyMissionMetadataLedger();
      saveMissionMetadataLedger(dataDir, {
        ...ledger,
        savedAt: CONFIRMED_AT,
        missions: {
          'm-active': { confirmedAt: CONFIRMED_AT, updatedAt: CONFIRMED_AT },
          'm-queued': { confirmedAt: CONFIRMED_AT + 1, updatedAt: CONFIRMED_AT + 1 },
          'm-none': { confirmedAt: CONFIRMED_AT + 2, updatedAt: CONFIRMED_AT + 2 },
        },
      });

      const host = createCoreMcpHost({ store, dispatch: emitCommand, dataDir });
      const ready = await readReady(host);

      expect(ready.wip_occupants.count).toBe(3);
      const active = ready.wip_occupants.items.find((item) => item.id === 'm-active');
      const queued = ready.wip_occupants.items.find((item) => item.id === 'm-queued');
      const none = ready.wip_occupants.items.find((item) => item.id === 'm-none');

      // ① 三档分类：既有 reason 字段逐字保留（core 的五档口径一个字不改）。
      expect(active?.reason).toBe('active_work');
      expect(queued?.reason).toBe('queued_only');
      expect(none?.reason).toBe('not_dispatched');

      // ② 三档分类段：active_work / queued_only / not_dispatched 各一条。
      expect(ready.wip_occupants.by_class.active_work.count).toBe(1);
      expect(ready.wip_occupants.by_class.active_work.items[0]?.id).toBe('m-active');
      expect(ready.wip_occupants.by_class.queued_only.count).toBe(1);
      expect(ready.wip_occupants.by_class.queued_only.items[0]?.id).toBe('m-queued');
      expect(ready.wip_occupants.by_class.not_dispatched.count).toBe(1);
      expect(ready.wip_occupants.by_class.not_dispatched.items[0]?.id).toBe('m-none');

      // ③ confirmed_at：每档都带确认时刻（锚点在账本里）。
      expect(ready.wip_occupants.by_class.active_work.items[0]?.confirmed_at).toBe(CONFIRMED_AT);
      expect(ready.wip_occupants.by_class.queued_only.items[0]?.confirmed_at).toBe(CONFIRMED_AT + 1);
      expect(ready.wip_occupants.by_class.not_dispatched.items[0]?.confirmed_at).toBe(CONFIRMED_AT + 2);

      // 既有条目键集逐字不变（三档与确认时刻是**新增段**，不挤进既有条目）。
      expect(Object.keys(active as object).sort()).toEqual([
        'active_task_ids',
        'created_at',
        'id',
        'phase',
        'priority',
        'reason',
        'reason_text',
        'roles',
        'settle',
        'tasks',
        'title',
        'units',
      ].sort());
    } finally {
      stopRuntime();
    }
  });
});
