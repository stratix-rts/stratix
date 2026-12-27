import { createMission } from '@stratix-rts/task-engine';

import type { TaskResultEnvelope, TaskResultService } from '../../../../app/services/task-result';
import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import type { McpHost } from '../../types';
import { missionCreateTool } from '../mission';

interface DuplicateCandidate {
  readonly mission_id: string;
  readonly title: string;
  readonly phase: string;
  readonly evidence: {
    readonly source: 'active_mission' | 'recent_terminal';
    readonly exact_title: boolean;
    readonly title_terms: readonly string[];
    readonly requirement_terms: readonly string[];
    readonly score: number;
  };
}

interface CreateData {
  readonly mission_id: string;
  readonly title: string;
  readonly phase: string;
  readonly priority: string;
  readonly auto_confirm_applied: boolean;
  readonly units: readonly unknown[];
  readonly dropped_units: number;
  readonly created_at: number;
  readonly duplicate_suspect?: { readonly candidates: readonly DuplicateCandidate[] };
  readonly next: unknown;
  readonly poll: unknown;
}

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [{ id: 'ch_kimi', name: 'Kimi', persona: 'Kimi', level: 1, experience: 0 }],
    units: [{
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_kimi',
      online: true,
    }],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

function terminalResult(taskId: string, goalTitle: string): TaskResultEnvelope {
  return {
    taskId,
    goalTitle,
    status: 'completed',
    endedAt: 100,
  } as TaskResultEnvelope;
}

function taskResultsStub(
  list: TaskResultService['list'],
): TaskResultService {
  return {
    list,
    get: async () => null,
    wait: async () => null,
  };
}

describe('mission create duplicate suspect', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => stopRuntime());

  function host(taskResults?: TaskResultService): McpHost {
    return createCoreMcpHost({ store, dispatch: emitCommand, ...(taskResults ? { taskResults } : {}) });
  }

  function seedMission(title: string) {
    const mission = createMission({
      id: `mission_existing_${store.getState().missions.length}`,
      title,
      unitIds: [],
      createdAt: 1,
    });
    store.patch({ missions: [...store.getState().missions, mission] });
    return mission;
  }

  async function create(
    mcpHost: McpHost,
    args: Readonly<Record<string, unknown>>,
  ): Promise<CreateData> {
    const result = await missionCreateTool.handler({
      units: [],
      auto_confirm: false,
      ...args,
    }, mcpHost);
    return (result.structuredContent as { data: CreateData }).data;
  }

  test('keeps the no-match receipt shape exactly unchanged', async () => {
    const list = jest.fn(async () => ({ tasks: [], nextCursor: null }));
    const data = await create(host(taskResultsStub(list)), { title: '独立的新需求' });

    expect(data).toEqual({
      mission_id: expect.any(String),
      title: '独立的新需求',
      phase: 'draft',
      priority: 'P2',
      auto_confirm_applied: false,
      units: [],
      dropped_units: 0,
      created_at: expect.any(Number),
      next: {
        tool: 'stratix_task_assign',
        args: { mission_id: data.mission_id },
        hint: '派具体任务时带上 mission_id，任务终态会自动回报到这条编组任务',
      },
      poll: {
        tool: 'stratix_mission_status',
        args: { mission_id: data.mission_id },
      },
    });
    expect(data).not.toHaveProperty('duplicate_suspect');
  });

  test('reports an active mission with evidence and still creates the mission', async () => {
    const existing = seedMission('建单查重：pending 单创建重复提示');
    const data = await create(host(), { title: '建单前查重：pending 单创建提示' });

    expect(data.duplicate_suspect?.candidates).toEqual([expect.objectContaining({
      mission_id: existing!.id,
      title: existing!.title,
      phase: 'draft',
      evidence: expect.objectContaining({
        source: 'active_mission',
        title_terms: expect.arrayContaining(['建单', '查重', 'pending']),
        requirement_terms: [],
      }),
    })]);
    expect(store.getState().missions).toHaveLength(2);
    expect(store.getState().missions.some((mission) => mission.id === data.mission_id)).toBe(true);
  });

  test('checks recent terminal results from both views', async () => {
    const recent = terminalResult('task_recent', '跨重启对账与失败必达');
    const list = jest.fn(async ({ view }: { view: 'done' | 'failed' }) => ({
      tasks: view === 'done' ? [recent] : [],
      nextCursor: null,
    }));
    const data = await create(host(taskResultsStub(list as TaskResultService['list'])), {
      title: '跨重启对账与失败必达',
      brief: { requirements: '确认既有交付是否已经覆盖这条需求' },
    });

    expect(data.duplicate_suspect?.candidates).toEqual([expect.objectContaining({
      mission_id: 'task_recent',
      title: '跨重启对账与失败必达',
      phase: 'completed',
      evidence: expect.objectContaining({ source: 'recent_terminal', exact_title: true }),
    })]);
    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ view: 'done', limit: 20 }));
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ view: 'failed', limit: 20 }));
  });

  test('null disables checking without reading task results', async () => {
    seedMission('查重');
    const list = jest.fn(async () => ({ tasks: [], nextCursor: null }));
    const data = await create(host(taskResultsStub(list)), {
      title: '查重',
      duplicate_check_threshold: null,
    });

    expect(data).not.toHaveProperty('duplicate_suspect');
    expect(list).not.toHaveBeenCalled();
  });

  test('honors a higher threshold for non-identical titles', async () => {
    seedMission('建单查重：pending 单创建重复提示');
    const data = await create(host(), {
      title: '建单前查重：pending 单创建提示',
      duplicate_check_threshold: 100,
    });

    expect(data).not.toHaveProperty('duplicate_suspect');
  });

  test('degrades to world-state matches when task result reading fails', async () => {
    const existing = seedMission('建单查重：pending 单创建重复提示');
    const list = jest.fn(async () => { throw new Error('result store unavailable'); });
    const data = await create(host(taskResultsStub(list)), {
      title: '建单前查重：pending 单创建提示',
    });

    expect(data.duplicate_suspect?.candidates[0]).toMatchObject({
      mission_id: existing!.id,
      evidence: { source: 'active_mission' },
    });
    expect(store.getState().missions).toHaveLength(2);
  });
});
