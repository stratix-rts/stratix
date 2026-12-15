import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { taskTimelineDay, type TaskTimelineEntry } from '@stratix/task-engine';

import type { CharacterTask, TaskTimelineEventType } from '../../core/types';
import { Database } from '../../stratix-database/sqlite-adapter';
import {
  appendTaskTimelineEntries,
  ensureTaskTimelineTable,
  loadTaskTimelineDay,
} from '../services/persistence/task-timeline-dao';
import { worldAt } from '../../world/objects/pose-projection';
import { currentTimelineVersion } from '../../world/objects/replay-priority';
import { MapBoard } from '../../world/objects/task-building';
import {
  buildReplayProjectionInput,
  taskTimelineToReplayBeats,
  worldAtFromTimeline,
} from '../../world/objects/timeline-replay';

const BASE = 1_700_000_000_000;
const DAY = taskTimelineDay(BASE, 0);

function taskOf(
  id: string,
  characterId: string,
  kind: string,
  dependsOn?: readonly string[]
): CharacterTask {
  return {
    id,
    characterId,
    prompt: `任务 ${id}`,
    status: 'running',
    createdAt: BASE,
    startedAt: BASE + 100,
    endedAt: null,
    output: '',
    kind,
    ...(dependsOn ? { dependsOn } : {}),
  };
}

function entry(
  taskId: string,
  characterId: string,
  type: TaskTimelineEventType,
  offset: number,
  kind?: string,
  payload?: Record<string, unknown>
): TaskTimelineEntry {
  const at = BASE + offset;
  return {
    taskId,
    characterId,
    type,
    at,
    day: DAY,
    ...(kind || payload
      ? { payload: JSON.stringify({ ...(kind ? { kind } : {}), ...payload }) }
      : {}),
  };
}

test('假数据闭环：timeline → worldAt → 静态设施/工位/位置/批准计数；同事件集两次回放逐字节一致', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-214-closed-loop-'));
  const db = new Database(path.join(dir, 'timeline.sqlite'));
  try {
    await db.initialize();
    ensureTaskTimelineTable(db);
    appendTaskTimelineEntries(db, [
      entry('research', 'ch_research', 'queued', 100, 'research', { packageVersion: 'pack-v1', recipeVersion: 'recipe-v1' }),
      entry('build', 'ch_build', 'queued', 110, 'development', { packageVersion: 'pack-v1', recipeVersion: 'recipe-v1' }),
      entry('research', 'ch_research', 'started', 200, 'research'),
      entry('build', 'ch_build', 'started', 210, 'development'),
      entry('research', 'ch_research', 'awaiting_approval', 300, 'research'),
      entry('research', 'ch_research', 'rejected', 400, 'research'),
      entry('research', 'ch_research', 'resubmitted', 500, 'research', { resubmissionCount: 1 }),
      entry('research', 'ch_research', 'approved', 600, 'research'),
      entry('research', 'ch_research', 'completed', 700, 'research'),
    ]);

    const persisted = loadTaskTimelineDay(db, DAY);
    expect(persisted.map((item) => item.type)).toEqual([
      'queued', 'queued', 'started', 'started', 'awaiting_approval',
      'rejected', 'resubmitted', 'approved', 'completed',
    ]);
    expect(persisted.find((item) => item.type === 'resubmitted')?.payload).toContain('"resubmissionCount":1');
    expect(persisted[0]?.payload).toContain('"packageVersion":"pack-v1"');
    expect(persisted[0]?.payload).toContain('"recipeVersion":"recipe-v1"');
    const approvedCountAt = (at: number) =>
      persisted.filter((item) => item.type === 'approved' && item.at <= at).length;
    expect(approvedCountAt(BASE + 550)).toBe(0);
    expect(approvedCountAt(BASE + 650)).toBe(1);

    const beats = taskTimelineToReplayBeats(persisted);
    const buildings = new MapBoard().sync([], [
      taskOf('research', 'ch_research', 'research'),
      taskOf('build', 'ch_build', 'development', ['research']),
    ]).buildings;
    const researchStation = buildings.find((item) => item.id === 'research')!;
    const buildStationBefore = buildings.find((item) => item.id === 'build')!;

    const before = worldAt(BASE + 550, beats, [], buildings);
    const researchBefore = before.buildings.find((item) => item.facilityType === 'library')!;
    const buildBefore = before.buildings.find((item) => item.facilityType === 'workshop')!;
    expect(researchBefore).toMatchObject({ facilityType: 'library' });
    expect(buildBefore).toMatchObject({ facilityType: 'workshop' });
    expect(before.buildings.every((item) =>
      !('phase' in item) && !('windowLight' in item) && !('stationLit' in item)
    )).toBe(true);
    expect(buildStationBefore).toMatchObject({ stationLit: false, facilityType: 'workshop' });
    const researchUnitBefore = before.units.find((item) => item.characterId === 'ch_research')!;
    expect(researchUnitBefore).toMatchObject({
      x: researchStation.x,
      y: researchStation.y,
      phase: 'awaiting_approval',
      posture: 'awaiting',
    });
    expect(before.units.find((item) => item.characterId === 'ch_build')).toMatchObject({
      phase: 'running',
      posture: 'work',
    });

    const after = worldAt(BASE + 750, beats, [], buildings);
    const researchAfter = after.buildings.find((item) => item.facilityType === 'library')!;
    expect(researchAfter).toEqual(researchBefore);
    const researchUnitAfter = after.units.find((item) => item.characterId === 'ch_research')!;
    expect(researchUnitAfter).toMatchObject({ phase: 'completed', posture: 'idle' });
    const buildAfter = new MapBoard().sync([], [
      { ...taskOf('research', 'ch_research', 'research'), status: 'completed', endedAt: BASE + 700 },
      taskOf('build', 'ch_build', 'development', ['research']),
    ]).buildings.find((item) => item.id === 'build')!;
    expect(buildAfter.stationLit).toBe(true);

    const replayOnce = Buffer.from(JSON.stringify(after));
    const replayTwice = Buffer.from(JSON.stringify(worldAt(BASE + 750, beats, [], buildings)));
    expect(replayOnce.equals(replayTwice)).toBe(true);
    expect(worldAt(BASE + 550, beats, [], buildings)).toEqual(before);

    console.log('[task214-closed-loop]', JSON.stringify({
      timelineEvents: persisted.length,
      rejectedAt: persisted.find((item) => item.type === 'rejected')?.at,
      resubmissionCount: 1,
      approvedBefore: approvedCountAt(BASE + 550),
      approvedAfter: approvedCountAt(BASE + 650),
      before: {
        research: researchBefore,
        build: buildBefore,
        researchUnit: researchUnitBefore,
      },
      after: {
        research: researchAfter,
        build: buildAfter,
        researchUnit: after.units.find((item) => item.characterId === 'ch_research'),
      },
      replayBytes: replayOnce.length,
      replayByteIdentical: true,
    }));
  } finally {
    db.close(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('旧数据兼容闭环：存量无版本行（R3 之前落库）经真实 DAO 往返 ⇒ 回退当前事实源；混合流按 t 各归各档', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-214-legacy-version-'));
  const db = new Database(path.join(dir, 'timeline-legacy.sqlite'));
  try {
    await db.initialize();
    ensureTaskTimelineTable(db);
    // ① 存量行：payload 无版本键（旧事件形状；DAO 存什么读回什么，不代盖章）。
    appendTaskTimelineEntries(db, [
      entry('research', 'ch_research', 'queued', 100, 'research'),
      entry('research', 'ch_research', 'started', 200),
      entry('research', 'ch_research', 'completed', 300),
    ]);
    const legacy = loadTaskTimelineDay(db, DAY);
    expect(legacy).toHaveLength(3);
    const legacyInput = buildReplayProjectionInput({ entries: legacy });
    const legacySnapshot = worldAtFromTimeline(BASE + 300, legacyInput);
    // 旧事件 ⇒ 回退当前事实源并标注 fallback-current（读侧口径只有 replay-priority 一份）。
    expect(legacySnapshot).toMatchObject({ ...currentTimelineVersion(), versionSource: 'fallback-current' });
    // 逐条旧事件同样回退当前（versions 旁路的每一条都标注 fallback-current）。
    for (const version of legacyInput.versions ?? []) {
      expect(version).toEqual({ at: version.at, ...currentTimelineVersion() });
    }

    // ② 混合流：前段无版本（旧事件）+ 后段带版本（新写口盖章后的形状）⇒ 各归各档。
    appendTaskTimelineEntries(db, [
      entry('build', 'ch_build', 'queued', 400, 'development', { packageVersion: 'pack-v9', recipeVersion: 'recipe-v9' }),
    ]);
    const mixed = loadTaskTimelineDay(db, DAY);
    const mixedInput = buildReplayProjectionInput({ entries: mixed });
    // t=350：≤t 的最后一条是无版本旧事件 ⇒ 回退当前（fallback-current）。
    expect(worldAtFromTimeline(BASE + 350, mixedInput))
      .toMatchObject({ ...currentTimelineVersion(), versionSource: 'fallback-current' });
    // t=400：版本事件生效 ⇒ 按事件渲染（versionSource=event，值原样、不被当前版本覆盖）。
    expect(worldAtFromTimeline(BASE + 400, mixedInput))
      .toMatchObject({ packageVersion: 'pack-v9', recipeVersion: 'recipe-v9', versionSource: 'event' });

    // ③ 同事件集两次回放一致（版本旁路也钉进一致性口径）。
    const once = Buffer.from(JSON.stringify(worldAtFromTimeline(BASE + 350, mixedInput)));
    const twice = Buffer.from(JSON.stringify(worldAtFromTimeline(BASE + 350, mixedInput)));
    expect(once.equals(twice)).toBe(true);
  } finally {
    db.close(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
