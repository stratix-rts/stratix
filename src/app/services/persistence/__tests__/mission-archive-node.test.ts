/**
 * 单测：编组任务**归档档**的落盘纪律（@since task_1798562255951_13 · mission_1798562221891_15）。
 *
 * 口径（本文件钉死的四条）：
 *   ① 一条归档 = 一行（append-only，一行一条）；
 *   ② 条数上限 512 ⇒ 超限按 settledAt 淘汰最旧的，并**留水位**（累计淘汰数 + 淘汰边界时刻）；
 *   ③ 坏行跳过并计数；整档坏 ⇒ degraded（不拿空账冒充「没归档过」）；
 *   ④ 缺文件 = missing（查询面据此优雅降级，不是错误）。
 *
 * 落点：<dataDir>/mission-archive.jsonl（与收尾台账 / 交付审计同目录、同款 jsonl 口径）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createNodeMissionArchive,
  MISSION_ARCHIVE_FILE_NAME,
  MAX_MISSION_ARCHIVE_ENTRIES,
  missionArchivePath,
  readMissionArchiveFile,
} from '../mission-archive-node';
import type { MissionArchiveEntry } from '../../../../core/mission/archive';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mission-archive-'));
}

function entry(missionId: string, settledAt: number, patch: Partial<MissionArchiveEntry> = {}): MissionArchiveEntry {
  return {
    missionId,
    phase: 'done',
    settledAt,
    instanceId: 'wsp_sandbox',
    title: `标题 ${missionId}`,
    unitIds: ['u1'],
    createdAt: settledAt - 10,
    brief: { requirements: '需求', acceptance: '验收', deliverables: '交付', constraints: '约束' },
    dependsOn: [],
    parentId: null,
    ...patch,
  };
}

describe('归档档落盘（@since task_1798562255951_13）', () => {
  test('① 一条归档 = 一行（append-only；行里带 kind 与那一拍的时刻）', () => {
    const dir = tempDir();
    const archive = createNodeMissionArchive({ dataDir: dir, now: () => 4242 });
    archive.record(entry('mission_1', 1000));

    const raw = fs.readFileSync(missionArchivePath(dir), 'utf8');
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.kind).toBe('mission_archive');
    expect(parsed.missionId).toBe('mission_1');
    expect(parsed.phase).toBe('done');
    expect(parsed.settledAt).toBe(1000);
    expect(parsed.title).toBe('标题 mission_1');
    expect(parsed.unitIds).toEqual(['u1']);
    expect(parsed.brief).toEqual({
      requirements: '需求',
      acceptance: '验收',
      deliverables: '交付',
      constraints: '约束',
    });
    // 追加第二条 ⇒ 两行（不是覆盖重写）。
    archive.record(entry('mission_2', 2000));
    const lines2 = fs
      .readFileSync(missionArchivePath(dir), 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0);
    expect(lines2).toHaveLength(2);
  });

  test('② 条数上限 512 ⇒ 淘汰最旧的一条并留水位（淘汰数 + 边界时刻）', () => {
    const dir = tempDir();
    const archive = createNodeMissionArchive({ dataDir: dir, now: () => 1 });
    for (let index = 0; index <= MAX_MISSION_ARCHIVE_ENTRIES; index += 1) {
      archive.record(entry(`mission_${index}`, 1000 + index));
    }
    expect(archive.evictedCount()).toBe(1);
    expect(archive.evictedBefore()).toBe(1000);

    const view = readMissionArchiveFile(dir);
    expect(view.state).toBe('ok');
    // 留 512 条 + 1 行水位。
    expect(view.entries).toHaveLength(MAX_MISSION_ARCHIVE_ENTRIES);
    expect(view.evicted).toBe(1);
    expect(view.evictedBefore).toBe(1000);
    // 最旧的那条被淘汰了（其余都在）。
    expect(view.entries.some((item) => item.missionId === 'mission_0')).toBe(false);
    expect(view.entries.some((item) => item.missionId === 'mission_1')).toBe(true);
    const raw = fs.readFileSync(missionArchivePath(dir), 'utf8');
    const lines = raw.split('\n').filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(MAX_MISSION_ARCHIVE_ENTRIES + 1);
    expect(JSON.parse(lines[0]!).kind).toBe('mission_archive_watermark');
  });

  test('③ 坏行跳过并计数；整档坏 ⇒ degraded（不冒充「没归档过」）', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, MISSION_ARCHIVE_FILE_NAME), '这行不是 JSON\n', 'utf8');
    const view = readMissionArchiveFile(dir);
    expect(view.state).toBe('degraded');
    expect(view.ignoredLines).toBe(1);
    expect(view.entries).toHaveLength(0);
  });

  test('④ 缺文件 = missing（查询面据此优雅降级）', () => {
    const dir = tempDir();
    const view = readMissionArchiveFile(dir);
    expect(view.state).toBe('missing');
    expect(view.entries).toHaveLength(0);
  });

  test('⑤ 读口按 id 取条目；写口失败不抛（旁路留痕不打断终态迁移）', () => {
    const dir = tempDir();
    const archive = createNodeMissionArchive({ dataDir: dir });
    archive.record(entry('mission_x', 1000));
    expect(archive.read('mission_x')?.title).toBe('标题 mission_x');
    expect(archive.read('mission_none')).toBeNull();
    // 非法事实（空 id / 非法相位）丢弃，不抛错。
    expect(() => archive.record({ missionId: '  ', phase: 'done', settledAt: 1 })).not.toThrow();
    expect(() =>
      archive.record({ missionId: 'm', phase: 'running' as never, settledAt: 1 })
    ).not.toThrow();
    expect(archive.readAll()).toHaveLength(1);
  });
});
