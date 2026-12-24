/**
 * 单测：角色删除占用守卫（core/character/delete-guard.ts）—— 纯函数 findCharacterDeleteBlock。
 *
 * 守卫的契约面（见模块头注）：输入一份 WorldState 快照 + 角色 id，输出 null（可以删）
 * 或 { reason, detail }（拦截：character-busy / character-online，detail 带具体 id）。
 * 调用方（core/character/manager.ts 的 deleteCharacter 与 MCP 工具 character.delete）
 * 共用这一份口径 —— 本文件只判「能不能删」，不判「角色在不在名册」（那是 manager / 工具的口径），
 * 也不碰状态（落库在 manager 的一次 setState 内）。
 *
 * 覆盖三条线：
 *   1. 允许删 —— 无任何引用；引用全在终态 / 不占资源（终态任务、idle 单位、非 active 会话）；
 *      在线位（units[].online）不是删除闸门（模块头注第 3 条禁止事项的推论）；
 *   2. 拒绝删 —— 未收尾任务（queued / running / awaiting_approval）、挂编组 / 在执行单位、
 *      在办 character_chat 会话；detail 必须带得出具体 id（调用方据此说清「为什么不能删」）；
 *   3. 引用存在性边界 —— 只看**这个角色**的引用：别个角色的任务、别的 kind 的会话、
 *      participants 里没有它的会话，都不拦它；busy 比 online 硬，两占同时报 busy。
 *
 * 断言行为而非实现：只断言返回值（null / reason / detail 含具体 id），不断言内部判定顺序的
 * 实现细节 —— detail 含 id 是对外契约（manager 的 Notice 与 MCP 错误文案直接引用它）。
 */

import { findCharacterDeleteBlock } from '../delete-guard';
import type { CharacterTask, SessionRecord, UnitView, WorldState } from '../../types';

// ============================================================================
// 夹具（假 WorldState 快照；WorldState 必填字段给空表，只往被测维度塞引用）
// ============================================================================

function worldWith(patch: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...patch,
  };
}

function taskWith(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task-1',
    characterId: 'c-1',
    prompt: '做点什么',
    status: 'running',
    createdAt: 1,
    startedAt: 2,
    endedAt: null,
    output: '',
    ...patch,
  };
}

function unitWith(patch: Partial<UnitView> & { id: string }): UnitView {
  return {
    name: '单位',
    status: 'idle',
    missionId: null,
    power: 1,
    ...patch,
  };
}

function sessionWith(patch: Partial<SessionRecord> = {}): SessionRecord {
  return {
    id: 'session-1',
    kind: 'character_chat',
    title: '对话',
    participants: ['c-1'],
    status: 'active',
    createdAt: 1,
    lastEventAt: 2,
    closedAt: null,
    eventCount: 3,
    ...patch,
  };
}

const CHAR = 'c-1';

// ============================================================================
// 1. 允许删（返回 null）
// ============================================================================

describe('findCharacterDeleteBlock：允许删的路径', () => {
  test('无任何引用（含 tasks / sessions 可选字段缺省）→ null', () => {
    // tasks / sessions 是可选增补字段：缺省按空队列 / 空列表处理（契约注释口径）。
    expect(findCharacterDeleteBlock(worldWith(), CHAR)).toBeNull();
    expect(findCharacterDeleteBlock(worldWith({ tasks: [], sessions: [] }), CHAR)).toBeNull();
  });

  test('有单位但 idle 且未挂编组任务 → null', () => {
    const state = worldWith({ units: [unitWith({ id: 'u-1', characterId: CHAR })] });
    expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
  });

  test('在线位 false（绑定的 CLI 离线）但单位 idle → null（在线位不是删除闸门）', () => {
    // 模块头注：判「角色绑的 CLI 装没装」与能不能删无关 —— 没装的角色恰恰最该删。
    const state = worldWith({
      units: [unitWith({ id: 'u-1', characterId: CHAR, online: false })],
    });
    expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
  });

  test('任务全在终态（completed / failed / cancelled）→ null（终态不占资源）', () => {
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      const state = worldWith({
        tasks: [taskWith({ id: 'task-done', characterId: CHAR, status, output: '有产出' })],
      });
      expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
    }
  });

  test('会话不在办（idle / interrupted / closed）→ null', () => {
    for (const status of ['idle', 'interrupted', 'closed'] as const) {
      const state = worldWith({
        sessions: [sessionWith({ id: 'session-old', participants: [CHAR], status })],
      });
      expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
    }
  });

  describe('引用存在性边界：只看这个角色的引用', () => {
    test('running 任务属于别个角色 → 不拦这个角色', () => {
      const state = worldWith({
        tasks: [taskWith({ id: 'task-other', characterId: 'c-other', status: 'running' })],
      });
      expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
    });

    test('busy 单位属于别个角色 → 不拦这个角色', () => {
      const state = worldWith({
        units: [
          unitWith({ id: 'u-other', characterId: 'c-other', status: 'busy', missionId: 'm-1' }),
        ],
      });
      expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
    });

    test('active 会话的 participants 里没有这个角色 → 不拦', () => {
      const state = worldWith({
        sessions: [sessionWith({ id: 'session-other', participants: ['c-other'] })],
      });
      expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
    });

    test('active 会话 kind 不是 character_chat（如 task_run）→ 不拦角色删除', () => {
      // 「在线」的口径是角色对话在办；task_run 会话占的是任务，不是角色的对话位。
      const state = worldWith({
        sessions: [sessionWith({ id: 'session-run', kind: 'task_run', participants: [CHAR] })],
      });
      expect(findCharacterDeleteBlock(state, CHAR)).toBeNull();
    });
  });
});

// ============================================================================
// 2. 拒绝删（返回 { reason, detail }，detail 带具体 id）
// ============================================================================

describe('findCharacterDeleteBlock：拒绝删的路径', () => {
  test('未收尾任务（queued / running / awaiting_approval）→ character-busy，detail 带任务 id 与相位', () => {
    for (const status of ['queued', 'running', 'awaiting_approval'] as const) {
      const state = worldWith({
        tasks: [taskWith({ id: 'task-busy', characterId: CHAR, status })],
      });
      const block = findCharacterDeleteBlock(state, CHAR);
      expect(block).not.toBeNull();
      expect(block?.reason).toBe('character-busy');
      // detail 是对外契约：manager 的 Notice 与 MCP 错误文案直接拼它 —— 必须说得出哪条任务。
      expect(block?.detail).toContain('task-busy');
      expect(block?.detail).toContain(status);
    }
  });

  test('只命中第一条未收尾任务即报（多条在办不重复罗列）', () => {
    const state = worldWith({
      tasks: [
        taskWith({ id: 'task-first', characterId: CHAR, status: 'queued' }),
        taskWith({ id: 'task-second', characterId: CHAR, status: 'running' }),
      ],
    });
    const block = findCharacterDeleteBlock(state, CHAR);
    expect(block?.reason).toBe('character-busy');
    expect(block?.detail).toContain('task-first');
  });

  test('单位挂着编组任务（missionId 非空）→ character-busy，detail 带编组任务 id', () => {
    // 编组任务在跑时 state.tasks 里未必有对应条目 —— 单位侧是这条线的真相。
    const state = worldWith({
      units: [unitWith({ id: 'u-1', characterId: CHAR, missionId: 'mission-7' })],
    });
    const block = findCharacterDeleteBlock(state, CHAR);
    expect(block?.reason).toBe('character-busy');
    expect(block?.detail).toContain('mission-7');
  });

  test('单位在执行（status 非 idle）且未挂编组 → character-busy，detail 带单位 id', () => {
    const state = worldWith({
      units: [unitWith({ id: 'u-busy', characterId: CHAR, status: 'busy' })],
    });
    const block = findCharacterDeleteBlock(state, CHAR);
    expect(block?.reason).toBe('character-busy');
    expect(block?.detail).toContain('u-busy');
  });

  test('在办 character_chat 会话（active 且 participants 含它）→ character-online，detail 带会话 id', () => {
    const state = worldWith({
      sessions: [sessionWith({ id: 'session-live', participants: [CHAR], status: 'active' })],
    });
    const block = findCharacterDeleteBlock(state, CHAR);
    expect(block?.reason).toBe('character-online');
    expect(block?.detail).toContain('session-live');
  });

  test('任务占用与在办会话同时成立 → 报更硬的 character-busy（先 busy 后 online）', () => {
    const state = worldWith({
      tasks: [taskWith({ id: 'task-busy', characterId: CHAR, status: 'running' })],
      sessions: [sessionWith({ id: 'session-live', participants: [CHAR], status: 'active' })],
    });
    const block = findCharacterDeleteBlock(state, CHAR);
    expect(block?.reason).toBe('character-busy');
    expect(block?.detail).toContain('task-busy');
  });

  test('终态任务 + 在办会话 → 会话这条线仍然拦（character-online）', () => {
    const state = worldWith({
      tasks: [taskWith({ id: 'task-done', characterId: CHAR, status: 'completed', output: '有产出' })],
      sessions: [sessionWith({ id: 'session-live', participants: [CHAR], status: 'active' })],
    });
    expect(findCharacterDeleteBlock(state, CHAR)?.reason).toBe('character-online');
  });
});
