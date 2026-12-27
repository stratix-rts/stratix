import type { MissionTokenBudget, MissionTokenEstimate } from '@stratix-rts/task-engine';

import { emitCommand } from '../../../../core/bus';
import { createMissionManager } from '../../../../core/mission';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { WorldState } from '../../../../core/types';
import type { MissionTokenHistorySample } from '../../../../app/services/worker-record';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../../context';
import type { McpToolError } from '../../envelope';
import type { McpHost } from '../../types';
import {
  missionConfirmTool,
  missionCreateTool,
  missionDecomposeTool,
  missionStatusTool,
} from '../mission';

interface ChildData {
  readonly key: string;
  readonly mission_id: string;
  readonly phase: string;
  readonly tokenEstimate: MissionTokenEstimate;
}

interface DecomposeData {
  readonly children: readonly ChildData[];
  readonly token_budget: {
    readonly tier: string;
    readonly estimated_total_tokens: number;
    readonly threshold_tokens: number | null;
    readonly unknown_estimates: number;
  };
}

const HISTORY: readonly MissionTokenHistorySample[] = [
  { missionId: 'mission_old_a', title: '修复旧缺陷', totalTokens: 100_000, endedAt: 1 },
  { missionId: 'mission_old_b', title: 'bugfix confirmation', totalTokens: 140_000, endedAt: 3 },
  { missionId: 'mission_old_c', title: '修复回归', totalTokens: 120_000, endedAt: 2 },
];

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

function child(key: string): Record<string, unknown> {
  return {
    key,
    title: `修复${key}缺陷`,
    brief: {
      requirements: `修复 ${key}`,
      acceptance: '回归通过',
      deliverables: '修复与证据',
      constraints: '不越界',
    },
  };
}

async function decompose(host: McpHost, parentId: string, threshold?: number | null) {
  const result = await missionDecomposeTool.handler({
    mission_id: parentId,
    children: [child('a'), child('b')],
    ...(threshold !== undefined ? { token_budget_threshold: threshold } : {}),
  }, host);
  return (result.structuredContent as { data: DecomposeData }).data;
}

async function confirm(host: McpHost, missionId: string) {
  const result = await missionConfirmTool.handler({ mission_id: missionId }, host);
  return (result.structuredContent as { data: { phase: string; confirmed: boolean } }).data;
}

describe('mission token estimate and confirmation gate', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => stopRuntime());

  function host(overrides: Partial<CoreMcpHostOptions> = {}): McpHost {
    return createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });
  }

  async function parent(mcpHost: McpHost): Promise<string> {
    const result = await missionCreateTool.handler({
      title: '父编组',
      units: ['unit_kimi'],
      auto_confirm: false,
    }, mcpHost);
    return (result.structuredContent as { data: { mission_id: string } }).data.mission_id;
  }

  it('keeps an explicit unknown shape when no history reader is wired and does not invent a gate', async () => {
    const mcpHost = host();
    const parentId = await parent(mcpHost);
    const data = await decompose(mcpHost, parentId);

    expect(data.token_budget).toEqual({
      tier: 'unknown',
      estimated_total_tokens: 0,
      threshold_tokens: 200_000,
      unknown_estimates: 2,
    });
    for (const item of data.children) {
      expect(item.tokenEstimate).toEqual({
        tier: 'unknown',
        kind: 'bugfix',
        sampleCount: 0,
        medianTokens: null,
        sourceMissionIds: [],
        reason: 'token-history-reader-unavailable',
      });
      expect(Object.keys(item.tokenEstimate).sort()).toEqual([
        'kind', 'medianTokens', 'reason', 'sampleCount', 'sourceMissionIds', 'tier',
      ]);
    }
    expect((await confirm(mcpHost, data.children[0].mission_id)).phase).toBe('running');
  });

  it('uses same-kind medians, blocks the first over-threshold confirm, then releases explicitly', async () => {
    const mcpHost = host({ missionTokenHistory: () => HISTORY });
    const parentId = await parent(mcpHost);
    const data = await decompose(mcpHost, parentId);

    expect(data.token_budget).toEqual({
      tier: 'xlarge',
      estimated_total_tokens: 240_000,
      threshold_tokens: 200_000,
      unknown_estimates: 0,
    });
    expect(data.children[0].tokenEstimate).toMatchObject({
      tier: 'large', sampleCount: 3, medianTokens: 120_000,
      sourceMissionIds: ['mission_old_b', 'mission_old_c', 'mission_old_a'],
    });
    const stored = store.getState().missions.find((item) => item.id === data.children[0].mission_id);
    expect(stored?.tokenEstimate).toEqual(data.children[0].tokenEstimate);
    expect(stored?.tokenBudget).toEqual<MissionTokenBudget>({
      estimatedTotalTokens: 240_000,
      thresholdTokens: 200_000,
      unknownEstimates: 0,
    });

    const failure = await confirm(mcpHost, data.children[0].mission_id).then(
      () => { throw new Error('应当被确认闸拒绝'); },
      (error: unknown) => error as McpToolError,
    );
    expect(failure).toMatchObject({ code: 'illegal_transition', retryable: false });
    expect(failure.details).toEqual({
      code: 'token_budget_confirmation_required',
      mission_id: data.children[0].mission_id,
      phase: 'confirmed',
      estimated_total_tokens: 240_000,
      threshold_tokens: 200_000,
      unknown_estimates: 0,
      confirm: {
        tool: 'stratix_mission_confirm',
        args: { mission_id: data.children[0].mission_id },
      },
    });
    expect(store.getState().missions.find((item) => item.id === data.children[0].mission_id)?.phase)
      .toBe('confirmed');

    expect(await confirm(mcpHost, data.children[0].mission_id)).toMatchObject({
      phase: 'running', confirmed: true,
    });
  });

  it.each([null, 250_000])('honors threshold override %p without changing the ordinary confirm result', async (threshold) => {
    const mcpHost = host({ missionTokenHistory: () => HISTORY });
    const parentId = await parent(mcpHost);
    const data = await decompose(mcpHost, parentId, threshold);
    expect(data.token_budget.threshold_tokens).toBe(threshold);
    expect(await confirm(mcpHost, data.children[0].mission_id)).toMatchObject({
      phase: 'running', confirmed: true,
    });
  });

  it('degrades to unknown rather than failing decomposition when history reading fails', async () => {
    const mcpHost = host({ missionTokenHistory: () => Promise.reject(new Error('ledger unavailable')) });
    const parentId = await parent(mcpHost);
    const data = await decompose(mcpHost, parentId);
    expect(data.children.every((item) =>
      item.tokenEstimate.tier === 'unknown'
      && item.tokenEstimate.reason === 'token-history-read-failed'
    )).toBe(true);
  });
});

describe('mission automatic reassignment limit', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => stopRuntime());

  it('rejects the fourth automatic reassignment for human review and preserves manual reopen', async () => {
    const mcpHost = createCoreMcpHost({ store, dispatch: emitCommand });
    const manager = createMissionManager({ store, maxAutomaticReassignments: 3 });
    const created = manager.createMission({ title: '重试上限', unitIds: ['unit_kimi'] });
    expect(created).not.toBeNull();
    const missionId = created!.id;
    expect(manager.decideMission(missionId, 'accept')?.phase).toBe('running');

    expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
    expect(manager.reopenMission(missionId, 'task_manual')?.phase).toBe('running');
    expect(store.getState().missions[0].automaticReassignCount).toBeUndefined();

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
      const reopened = manager.reopenMission(missionId, `task_auto_${attempt}`, { automatic: true });
      expect(reopened).toMatchObject({ phase: 'running', automaticReassignCount: attempt });
    }
    expect(manager.settleMission(missionId)?.phase).toBe('awaiting_review');
    const limited = manager.reopenMission(missionId, 'task_auto_4', { automatic: true });
    expect(limited).toMatchObject({
      phase: 'awaiting_review',
      automaticReassignCount: 3,
      automaticReassignLimit: 3,
      manualReviewReason: 'automatic-reassign-limit',
    });
    expect(manager.reopenMission(missionId, 'task_auto_5', { automatic: true })).toBeNull();

    const status = await missionStatusTool.handler({ mission_id: missionId }, mcpHost);
    const projected = (status.structuredContent as {
      data: { mission: Record<string, unknown> };
    }).data.mission;
    expect(projected).toMatchObject({
      phase: 'awaiting_review',
      automatic_reassign_count: 3,
      automatic_reassign_limit: 3,
      manual_review_required: true,
      manual_review_reason: 'automatic-reassign-limit',
    });

    expect(manager.reopenMission(missionId, 'task_human_release')?.phase).toBe('running');
    expect(store.getState().missions[0]).toMatchObject({
      phase: 'running', automaticReassignCount: 3,
    });
    expect(store.getState().missions[0].manualReviewReason).toBeUndefined();
  });
});
