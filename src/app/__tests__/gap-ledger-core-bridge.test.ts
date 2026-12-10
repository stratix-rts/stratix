import { aggregateGapEvents, sanitizeGapRejection } from '../services/gap-ledger';
import { gapCodeOfCoreRejection, gapRejectionOfCore } from '../services/gap-ledger-core-bridge';

describe('缺口账本 · core 命令拒绝 → 账本事件（mission_1796653799589_22 K3）', () => {
  it('core 拒绝码映射成 MCP 附录 A 的码；对不上的原样保留', () => {
    expect(gapCodeOfCoreRejection('mission.confirm', 'not-found')).toBe('mission_not_found');
    expect(gapCodeOfCoreRejection('mission.create', 'limit-exceeded')).toBe('mission_capacity_exceeded');
    expect(gapCodeOfCoreRejection('mission.create', 'empty-title')).toBe('invalid_arguments');
    expect(gapCodeOfCoreRejection('mission.confirm', 'dependencies-unmet')).toBe('dependencies-unmet');
    expect(gapCodeOfCoreRejection('mission.complete', 'children-incomplete')).toBe('children-incomplete');
    expect(gapCodeOfCoreRejection('mission.decompose', 'decompose-rejected')).toBe('decompose-rejected');
    expect(gapCodeOfCoreRejection('mission.complete', 'requirement-gate-not-passed')).toBe('requirement-gate-not-passed');
    expect(gapCodeOfCoreRejection('mission.remove', 'illegal-transition')).toBe('illegal-transition');
    expect(gapCodeOfCoreRejection('mission.cancel', 'something-new')).toBe('illegal_transition');
    expect(gapCodeOfCoreRejection('task.assign', 'not-found')).toBe('unknown_character');
    expect(gapCodeOfCoreRejection('task.assign', 'limit-exceeded')).toBe('task_capacity_exceeded');
    expect(gapCodeOfCoreRejection('task.assign', 'driver-rejected')).toBe('driver_not_active');
    expect(gapCodeOfCoreRejection('task.assign', 'prompt-too-long')).toBe('invalid_arguments');
    expect(gapCodeOfCoreRejection('task.cancel', 'not-found')).toBe('task_not_found');
    expect(gapCodeOfCoreRejection('task.cancel', 'not-queued')).toBe('task_not_cancellable');
    expect(gapCodeOfCoreRejection('task.approve', 'illegal-transition')).toBe('illegal_transition');
  });

  it('面是 hud、工具名是命令类型；目标 id 按命令族落进白名单字段，没有目标就不带', () => {
    expect(gapRejectionOfCore({ command: 'mission.confirm', code: 'dependencies-unmet', targetId: 'mission_1', instanceId: 'proj-a' }))
      .toEqual({ surface: 'hud', tool: 'mission.confirm', code: 'dependencies-unmet', instanceId: 'proj-a', args: { mission_id: 'mission_1' } });
    expect(gapRejectionOfCore({ command: 'task.assign', code: 'not-found', targetId: 'character_9', instanceId: null }).args)
      .toEqual({ character_id: 'character_9' });
    expect(gapRejectionOfCore({ command: 'task.cancel', code: 'not-found', targetId: 'task_3', instanceId: null }).args)
      .toEqual({ task_id: 'task_3' });
    expect(gapRejectionOfCore({ command: 'mission.create', code: 'empty-title', targetId: null, instanceId: 'wsp_sandbox' }))
      .toMatchObject({ surface: 'hud', code: 'invalid_arguments', instanceId: 'wsp_sandbox', args: {} });
  });

  it('进真实账本后与 MCP 那一分得开（surface 不同 ⇒ 聚合键不同）', () => {
    // at 必须写死：两条计数相同时聚合按 last_seen_at 降序排，而 sanitizeGapRejection 对缺省的 at
    // 回落 Date.now() —— 两次调用跨毫秒就会翻序（R2 报告 D2 的间歇性红）。
    const events = [
      sanitizeGapRejection({
        ...gapRejectionOfCore({ command: 'mission.confirm', code: 'dependencies-unmet', targetId: 'mission_1', instanceId: null }),
        at: 2000,
      }),
      sanitizeGapRejection({ surface: 'mcp', tool: 'mission.confirm', code: 'illegal_transition', at: 1000 }),
    ];
    const entries = aggregateGapEvents(events).entries;
    expect(entries.map((entry) => entry.key)).toEqual([
      'hud|mission.confirm|dependencies-unmet|mission_id',
      'mcp|mission.confirm|illegal_transition|',
    ]);
  });
});
