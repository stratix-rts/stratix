/**
 * 文件职责：编组任务的**标签**与**非相位字段更新**的包级单测 ——
 *   `createMission` 带 labels、`normalizeLabels` 的归一口径、`applyMissionMetadata`
 *   （改 priority / labels；相位一个字都不动；终态不改写）。
 * 输入：包纯函数入参。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不在包里做词表校验 —— 词表是 core 的事（MCP 层用 core 的 validateLabels）；
 *   2. 不在这里改相位 —— 相位裁决只在 applyMissionAction 一处。
 */

import {
  applyMissionMetadata,
  createMission,
  MAX_MISSION_LABELS,
  normalizeLabels,
  type MissionPhase,
} from '@stratix-rts/task-engine';

function mission(phase: MissionPhase = 'pending', labels?: readonly string[]) {
  // createMission 的相位由「名单非空 = pending」判 —— 这里要指定相位，所以建完覆写它
  // （相位机只判一次；被测的 applyMissionMetadata **不碰**相位）。
  const created = createMission({
    id: 'mission_1',
    title: '标签试验',
    unitIds: ['u1'],
    createdAt: 1,
    ...(labels ? { labels } : {}),
  });
  return { ...created, phase };
}

describe('编组任务的标签（mission labels）', () => {
  it('createMission 带 labels：原样落进 mission.labels（缺省 = 无此键）', () => {
    expect(mission('pending', ['kind:feature', 'domain:mcp']).labels).toEqual(['kind:feature', 'domain:mcp']);
    expect(mission('pending').labels).toBeUndefined();
  });

  it('normalizeLabels：去重保序 / 丢空串 / 截断到上限 / 原样不 trim', () => {
    expect(normalizeLabels(['kind:feature', 'kind:feature', 'domain:mcp'])).toEqual([
      'kind:feature',
      'domain:mcp',
    ]);
    expect(normalizeLabels(['kind:feature', '   ', ''])).toEqual(['kind:feature']);
    // 原样不 trim：带空白的标签是「形式不合法」，洗白它会把拼错的标签变成另一个标签。
    expect(normalizeLabels([' kind:feature'])).toEqual([' kind:feature']);
    expect(normalizeLabels(undefined)).toBeUndefined();
    expect(normalizeLabels([])).toBeUndefined();
    const many = Array.from({ length: MAX_MISSION_LABELS + 5 }, (_, index) => `kind:tag${index}`);
    expect(normalizeLabels(many)?.length).toBe(MAX_MISSION_LABELS);
  });
});

describe('applyMissionMetadata：只碰 priority / labels 两个非相位字段', () => {
  it('改 priority：只改这一个字段，相位与其它字段逐字不动', () => {
    const current = mission('running', ['kind:feature']);
    const step = applyMissionMetadata(current, { priority: 'P0' });
    expect(step.error).toBeUndefined();
    expect(step.changed).toBe(true);
    expect(step.next.priority).toBe('P0');
    expect(step.next.phase).toBe('running');
    expect(step.next.labels).toEqual(['kind:feature']);
    expect(step.next.title).toBe(current.title);
  });

  it('改 labels：替换语义（传什么就是什么）；传空数组 = 清空', () => {
    const current = mission('pending', ['kind:feature', 'domain:mcp']);
    const replaced = applyMissionMetadata(current, { labels: ['domain:mcp'] });
    expect(replaced.next.labels).toEqual(['domain:mcp']);
    const cleared = applyMissionMetadata(current, { labels: [] });
    expect(cleared.next.labels).toEqual([]);
  });

  it('不给要改的字段 = 不动；同值 = changed=false（幂等）', () => {
    const current = mission('pending', ['kind:feature']);
    expect(applyMissionMetadata(current, {}).changed).toBe(false);
    expect(applyMissionMetadata(current, { labels: ['kind:feature'] }).changed).toBe(false);
  });

  it('终态（done / cancelled）不改写：回 illegal-transition，相位与字段都不动', () => {
    const done = mission('done');
    const step = applyMissionMetadata(done, { priority: 'P0' });
    expect(step.error).toBe('illegal-transition');
    expect(step.changed).toBe(false);
    expect(step.next).toBe(done);
    const cancelled = mission('cancelled');
    expect(applyMissionMetadata(cancelled, { labels: ['kind:feature'] }).error).toBe('illegal-transition');
  });
});
