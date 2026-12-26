/**
 * 单测：**标准问进度动作**（`stratix_task_ask_progress`）——
 *   @since task_1798252386551_8 · mission_1798252243929_3。
 *
 * 钉住四件事（任务书要求「分派四分支各一钉」+ 留证口径）：
 *   ① 活体 + canSteer=yes（kimi）⇒ 走**投喂支路**（经既有 steer 通道投「报告当前进度」）；
 *   ② 活体 + canSteer=no（claude-code）⇒ 走**只读尾支路**（不打扰，不调 steer）；
 *   ③ 死体（failed）⇒ 走**验尸读尾支路**（与活体同一 schema）；
 *   ④ 读不到尾部 ⇒ 走**兜底支路**（回既有 output_tail）。
 * 外加：回执必须带**能力判定与支路**（留证），且不编造尾部。
 */

import type { SessionEventView, SessionReadPort } from '../../../core/session/types';
import type { CharacterTask, WorldState } from '../../../core/types';
import { McpToolError } from '../envelope';
import { taskAskProgressTool } from '../tools/ask-progress';
import type { McpHost } from '../types';

/** 一条任务的最小形状（只填本工具读到的字段）。 */
function makeTask(overrides: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id: 'task_1',
    characterId: 'ch_1',
    prompt: '跑个活',
    status: 'running',
    createdAt: 1,
    startedAt: 1,
    endedAt: null,
    output: '',
    ...overrides,
  } as CharacterTask;
}

/** 尾部事件（session_tail）。 */
function tailEvent(tail: string, seq = 9): SessionEventView {
  return {
    sessionId: 'session_task_run_1',
    seq,
    type: 'session_tail',
    payload: {
      executor: 'claude-code',
      executorSessionRef: 'sess-abc',
      tail,
      tailCount: 3,
      sourceTime: 1_700_000_000_000,
      truncated: false,
    },
    createdAt: seq,
  };
}

/** stdout 尾部事件（output_tail）。 */
function outputEvent(text: string, seq = 8): SessionEventView {
  return {
    sessionId: 'session_task_run_1',
    seq,
    type: 'output_tail',
    payload: { text },
    createdAt: seq,
  };
}

interface HarnessOptions {
  readonly task?: CharacterTask;
  /** 角色的 agentKind（= 执行体）；缺省 claude-code。 */
  readonly agentKind?: string | null;
  /** 会话事件流；缺省 = 空。 */
  readonly events?: readonly SessionEventView[];
  /** 会话读口缺席（模拟「本进程读不到会话」）。 */
  readonly withoutReader?: boolean;
  /** steer 通道的受理结果（缺省 = 受理成功）。 */
  readonly steerOutcome?: 'ok' | 'not-found' | 'not-running';
}

/** 造一个只带本工具用到的那几个端口的宿主。 */
function makeHost(options: HarnessOptions = {}): {
  readonly host: McpHost;
  readonly steerCalls: Array<{ taskId: string; instruction: string; by: string }>;
} {
  const task = options.task ?? makeTask();
  const agentKind = options.agentKind === undefined ? 'claude-code' : options.agentKind;
  const steerCalls: Array<{ taskId: string; instruction: string; by: string }> = [];

  const characters = [
    {
      id: 'ch_1',
      name: '角色',
      persona: '',
      level: 1,
      experience: 0,
      ...(agentKind === null ? {} : { agentKind }),
    },
  ] as unknown as WorldState['characters'];

  const events = options.events ?? [];
  const reader: SessionReadPort = {
    readSessions: () => ({
      items: [
        {
          id: 'session_task_run_1',
          kind: 'task_run',
          title: '任务会话',
          participants: ['ch_1'],
          status: 'closed',
          refId: task.id,
          createdAt: 1,
          lastEventAt: 9,
          closedAt: null,
          eventCount: events.length,
        },
      ],
      total: 1,
    }),
    readSession: () => null,
    readSessionEvents: () => events,
    findSessionByRefId: (refId: string) =>
      refId === task.id
        ? {
            id: 'session_task_run_1',
            kind: 'task_run',
            title: '任务会话',
            participants: ['ch_1'],
            status: 'closed',
            refId: task.id,
            createdAt: 1,
            lastEventAt: 9,
            closedAt: null,
            eventCount: events.length,
          }
        : null,
  };

  const host: McpHost = {
    getWorldState: () =>
      ({
        units: [],
        missions: [],
        selection: { unitIds: [], previewUnitIds: [], revision: 0 },
        characters,
        notices: [],
        links: [],
        messages: [],
        tasks: [task],
      }) as unknown as WorldState,
    dispatchCommand: () => undefined,
    ...(options.withoutReader ? {} : { readSessions: reader }),
    steerTask: async (taskId: string, instruction: string, by: string) => {
      steerCalls.push({ taskId, instruction, by });
      if (options.steerOutcome === 'not-found') {
        return { ok: false, code: 'not-found', status: null, message: '任务不存在' };
      }
      if (options.steerOutcome === 'not-running') {
        return { ok: false, code: 'not-running', status: 'failed', message: '任务不在跑' };
      }
      return { ok: true, taskId, status: 'running', mode: 'resume' };
    },
  } as McpHost;

  return { host, steerCalls };
}

/** 调一次工具，取回执数据。 */
async function callTool(
  host: McpHost,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const result = await taskAskProgressTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 调一次工具（期望抛错）。 */
async function callToolExpectError(
  host: McpHost,
  args: Record<string, unknown>
): Promise<McpToolError> {
  try {
    await taskAskProgressTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('应当抛错');
}

describe('stratix_task_ask_progress：分派四分支（mission_1798252243929_3 M1）', () => {
  it('① 活体 + canSteer=yes（kimi）⇒ 投喂支路：经既有 steer 通道投「报告当前进度」，回执带支路与能力判定', async () => {
    const { host, steerCalls } = makeHost({
      agentKind: 'kimi',
      events: [outputEvent('stdout 尾巴'), tailEvent('assistant: 正在做 X')],
    });
    const data = await callTool(host, { task_id: 'task_1', by: 'external:mcp' });

    // 投喂支路：真的调了既有 steer 通道，指令是那句标准问进度。
    expect(steerCalls).toHaveLength(1);
    expect(steerCalls[0]!.taskId).toBe('task_1');
    expect(steerCalls[0]!.by).toBe('external:mcp');
    expect(steerCalls[0]!.instruction).toContain('报告当前进度');

    // 留证：支路 + 能力判定都在回执里。
    expect(data['branch']).toBe('steer');
    expect(data['executor']).toBe('kimi');
    expect(data['capability']).toEqual({
      can_steer: 'yes',
      can_read_session: 'yes',
      can_probe: 'yes',
      known: true,
    });
    // 尾部也一并给出（读尾部不打扰活体）。
    expect((data['session_tail'] as Record<string, unknown> | null)?.['tail']).toBe(
      'assistant: 正在做 X'
    );
    expect(data['steer']).toMatchObject({ accepted: true, mode: 'resume' });
  });

  it('② 活体 + canSteer=no（claude-code）⇒ 只读尾支路：不调 steer、不打扰，只给尾部', async () => {
    const { host, steerCalls } = makeHost({
      agentKind: 'claude-code',
      events: [outputEvent('stdout 尾巴'), tailEvent('assistant: 正在做 Y')],
    });
    const data = await callTool(host, { task_id: 'task_1' });

    expect(steerCalls).toHaveLength(0); // 不打扰
    expect(data['branch']).toBe('read_tail');
    expect(data['content_source']).toBe('session_tail');
    expect((data['session_tail'] as Record<string, unknown>)['executor']).toBe('claude-code');
    expect((data['session_tail'] as Record<string, unknown>)['tail']).toBe('assistant: 正在做 Y');
    expect(data['steer']).toBeNull();
    // 只读支路不需要 by（不投喂就不必认 driver）。
    expect(data['capability']).toMatchObject({ can_steer: 'no' });
  });

  it('③ 死体（failed）⇒ 验尸读尾支路：读的是同一条 session_tail schema', async () => {
    const { host, steerCalls } = makeHost({
      task: makeTask({ status: 'failed' }),
      agentKind: 'claude-code',
      events: [tailEvent('custom_message: 已达到 Token Plan 用量上限')],
    });
    const data = await callTool(host, { task_id: 'task_1' });

    expect(steerCalls).toHaveLength(0); // 死体不投喂
    expect(data['branch']).toBe('autopsy');
    expect(data['content_source']).toBe('session_tail');
    expect((data['session_tail'] as Record<string, unknown>)['tail']).toContain('Token Plan');
    expect(data['task_status']).toBe('failed');
  });

  it('④ 读不到尾部 ⇒ 兜底支路：回既有 output_tail，不编造尾部', async () => {
    const { host } = makeHost({
      agentKind: 'claude-code',
      events: [outputEvent('stdout 尾巴')],
    });
    const data = await callTool(host, { task_id: 'task_1' });

    expect(data['branch']).toBe('fallback');
    expect(data['content_source']).toBe('output_tail');
    expect(data['output_tail']).toBe('stdout 尾巴');
    expect(data['session_tail']).toBeNull(); // 如实当「没有」，不编
  });

  it('会话读口缺席 ⇒ 兜底支路（不炸、不编尾部）', async () => {
    const { host } = makeHost({ agentKind: 'claude-code', withoutReader: true });
    const data = await callTool(host, { task_id: 'task_1' });
    expect(data['branch']).toBe('fallback');
    expect(data['content_source']).toBe('none');
    expect(data['session_tail']).toBeNull();
    expect(data['session_id']).toBeNull();
  });
});

describe('stratix_task_ask_progress：拒因与边界', () => {
  it('任务不存在 ⇒ task_not_found', async () => {
    const { host } = makeHost();
    const error = await callToolExpectError(host, { task_id: 'task_nope' });
    expect(error.code).toBe('task_not_found');
  });

  it('投喂支路缺 by ⇒ invalid_arguments（只读支路不需要 by）', async () => {
    const { host } = makeHost({ agentKind: 'kimi' });
    const error = await callToolExpectError(host, { task_id: 'task_1' });
    expect(error.code).toBe('invalid_arguments');
  });

  it('投喂支路被 steer 通道拒（不在跑）⇒ task_not_steerable', async () => {
    const { host } = makeHost({ agentKind: 'kimi', steerOutcome: 'not-running' });
    const error = await callToolExpectError(host, { task_id: 'task_1', by: 'external:mcp' });
    expect(error.code).toBe('task_not_steerable');
  });

  it('执行体认不得 ⇒ known=false + 兜底支路（不拿没验证的假设去打扰活体）', async () => {
    const { host, steerCalls } = makeHost({
      agentKind: 'codex',
      events: [tailEvent('assistant: 干到哪了')],
    });
    const data = await callTool(host, { task_id: 'task_1' });
    expect(steerCalls).toHaveLength(0);
    expect(data['executor']).toBe('codex');
    expect((data['capability'] as Record<string, unknown>)['known']).toBe(false);
    expect(data['branch']).toBe('read_tail');
  });
});
