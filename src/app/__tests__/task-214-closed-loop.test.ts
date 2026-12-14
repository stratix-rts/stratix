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
import { MapBoard } from '../../world/objects/task-building';
import { taskTimelineToReplayBeats } from '../../world/objects/timeline-replay';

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

test('假数据闭环：timeline → worldAt → 窗色/工位/位置/批准计数；同事件集两次回放逐字节一致', async () => {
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

    const before = worldAt(BASE + 550, beats, [], buildings);
    const researchBefore = before.buildings.find((item) => item.id === 'research')!;
    const buildBefore = before.buildings.find((item) => item.id === 'build')!;
    expect(researchBefore).toMatchObject({ phase: 'awaiting_approval', windowLight: 'progress', facilityType: 'library' });
    expect(buildBefore).toMatchObject({ phase: 'running', windowLight: 'progress', stationLit: false, facilityType: 'workshop' });
    const researchUnitBefore = before.units.find((item) => item.characterId === 'ch_research')!;
    expect(researchUnitBefore).toMatchObject({
      x: researchBefore.x,
      y: researchBefore.y,
      phase: 'awaiting_approval',
      posture: 'awaiting',
    });

    const after = worldAt(BASE + 750, beats, [], buildings);
    const researchAfter = after.buildings.find((item) => item.id === 'research')!;
    const buildAfter = after.buildings.find((item) => item.id === 'build')!;
    expect(researchAfter).toMatchObject({ phase: 'completed', windowLight: 'success' });
    expect(buildAfter.stationLit).toBe(true);
    expect(after.units.find((item) => item.characterId === 'ch_research')?.posture).toBe('idle');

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
