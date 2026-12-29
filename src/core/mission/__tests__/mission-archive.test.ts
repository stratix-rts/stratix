/**
 * 单测：编组任务**归档条目**的写口（@since task_1798562255951_13 · mission_1798562221891_15）。
 *
 * 口径（本文件钉死的三条）：
 *   ① 终态迁移落地的那一拍写**一行**（done / cancelled 各一行），字段是名册条目上
 *      「被挤出后会彻底丢掉的那半」（title / brief 建单值 / unitIds / dependsOn / parentId / createdAt）；
 *   ② **非终态迁移零写**（confirm / settle / assign 等都不是终态 ⇒ 一行都不写）；
 *   ③ 没登记归档端口 ⇒ 零写且**不报错**（core 零 IO：没登记 = 行为与此前逐字一致）。
 *
 * why 与收尾台账同一拍：两条留痕记的是同一次终态迁移 —— 分两拍会留下「台账有、归档没有」的半截现场。
 *
 * 夹具照 mission-settlement-ledger.test.ts：真 store + 真 manager（不走手工改数组的路）。
 */

import {
  createMissionManager,
  getMissionArchive,
  setMissionArchive,
  type MissionArchiveEntry,
  type MissionManager,
} from '../index';
import { createStore } from '../../store';
import type { CharacterView, UnitView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'ch-1' },
];
const CHARACTERS: CharacterView[] = [
  { id: 'ch-1', name: 'Kimi', persona: '', level: 1, experience: 0, agentKind: 'kimi' },
];

const BRIEF = {
  requirements: '需求正文',
  acceptance: '验收口径',
  deliverables: '交付物',
  constraints: '约束',
};

/** 内存归档端口：只记，不落盘（本文件钉的是 core 侧的上报，不是落盘）。 */
function memoryArchive(): {
  readonly port: { readonly read: (id: string) => MissionArchiveEntry | null; readonly record: (entry: MissionArchiveEntry) => void };
  readonly entries: readonly MissionArchiveEntry[];
} {
  const entries: MissionArchiveEntry[] = [];
  return {
    port: {
      read: (id) => entries.find((entry) => entry.missionId === id) ?? null,
      record: (entry) => {
        entries.push(entry);
      },
    },
    get entries() {
      return entries;
    },
  };
}

function setup(): MissionManager {
  const store = createStore({ units: UNITS, characters: CHARACTERS });
  const seq = { mission: 0, notice: 0 };
  return createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
  });
}

/** 跑到 running（confirm 是非终态 ⇒ 这一路上不该有归档行）。 */
function runningMission(manager: MissionManager, title: string): string {
  const mission = manager.createMission({
    title,
    unitIds: ['u1'],
    brief: BRIEF,
    dependsOn: [],
  })!;
  manager.assignMission(mission.id, ['u1']);
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  return mission.id;
}

beforeEach(() => {
  setMissionArchive(null);
});

afterEach(() => {
  setMissionArchive(null);
});

describe('编组任务归档条目 · 终态那一拍写一行（@since task_1798562255951_13）', () => {
  test('① 终态迁移（done）写一行，且带上名册条目上会被挤掉的那半', () => {
    const archive = memoryArchive();
    setMissionArchive(archive.port);
    const manager = setup();

    const missionId = runningMission(manager, '收尾要归档的单');
    // 非终态迁移：assign / accept 都跑完了 ⇒ 此刻零归档行。
    expect(archive.entries).toHaveLength(0);

    expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
    // settle 落的是待复核（**不是终态**）⇒ 仍然零写。
    expect(archive.entries).toHaveLength(0);

    expect(manager.completeMission(missionId)?.phase).toBe('done');
    expect(archive.entries).toHaveLength(1);
    const entry = archive.entries[0]!;
    expect(entry.missionId).toBe(missionId);
    expect(entry.phase).toBe('done');
    expect(entry.settledAt).toBeGreaterThan(0);
    expect(entry.title).toBe('收尾要归档的单');
    expect(entry.unitIds).toEqual(['u1']);
    expect(entry.brief).toEqual(BRIEF);
    expect(entry.createdAt).toBeGreaterThan(0);
    expect(entry.parentId).toBeNull();
  });

  test('② 叫停（cancelled）同样写一行（终态两种相位都记）', () => {
    const archive = memoryArchive();
    setMissionArchive(archive.port);
    const manager = setup();

    const missionId = runningMission(manager, '要被叫停的单');
    expect(manager.cancelMission(missionId)?.phase).toBe('cancelled');
    expect(archive.entries).toHaveLength(1);
    expect(archive.entries[0]!.phase).toBe('cancelled');
    expect(archive.entries[0]!.title).toBe('要被叫停的单');
  });

  test('③ 没登记归档端口 ⇒ 零写且命令照常成功（core 零 IO 的缺省行为）', () => {
    const manager = setup();
    const missionId = runningMission(manager, '没接归档口的单');
    expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
    expect(manager.completeMission(missionId)?.phase).toBe('done');
    // 没登记 ⇒ 登记处为空（没有归档端口可问），也没有抛错 —— 命令结果与此前逐字一致。
    expect(getMissionArchive()).toBeNull();
  });
});
