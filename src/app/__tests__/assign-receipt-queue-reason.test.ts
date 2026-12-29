/**
 * 单测：**assign 回执透出 queueReason 五键**（@since task_1798514396126_81 · 需求③）。
 *
 * 钉子（回执层零判据 —— 全部经 @stratix-rts/task-engine 的 taskQueueReasonOf 单源）：
 *   ① queued 任务 + 同角色有在办 ⇒ 回执带 character_busy 五键组（blocking_task_id 点名占着谁）；
 *   ② queued 任务、无阻塞源 ⇒ queue_reason 为 null（刚排上还没到滞留阈值，五键仍成组出现）；
 *   ③ 非 queued（直接开跑的受理）⇒ 五键整个缺席（回执形状与引入前逐字不变 —— 零回退钉）。
 *
 * why 直接测 assignmentReceipt（本单 export 化）：受理与幂等重放两条回执路都过它，
 *   函数级钉子最小且不依赖 service 进程。
 */

import { assignmentReceipt } from '../../stratix-gateway/mcp/tools/task';
import type { WorldState } from '../../core/types';

/** 最小世界态（本用例只用到 characters / tasks / missions / activeInstanceId）。 */
function makeState(overrides: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...overrides,
  } as WorldState;
}

/** 持久化任务行的最小形状（assignmentReceipt 的入参之一）。 */
function taskOf(overrides: {
  readonly id: string;
  readonly characterId: string;
  readonly status: 'queued' | 'running' | 'awaiting_approval' | 'completed' | 'failed' | 'cancelled';
  readonly createdAt: number;
  readonly startedAt: number | null;
  readonly missionId?: string | null;
}) {
  return {
    prompt: '干一单',
    output: '',
    endedAt: null,
    ...overrides,
  };
}

const NOW = Date.now();

describe('assign 回执 queueReason（task_1798514396126_81）', () => {
  it('① queued + 同角色在办 ⇒ character_busy 五键组（含 blocking_task_id）', () => {
    const running = taskOf({
      id: 'task_runner',
      characterId: 'ch-1',
      status: 'running',
      createdAt: NOW - 60_000,
      startedAt: NOW - 59_000,
    });
    const queued = taskOf({
      id: 'task_queued',
      characterId: 'ch-1',
      status: 'queued',
      createdAt: NOW - 5_000,
      startedAt: null,
    });
    const receipt = assignmentReceipt(
      queued,
      makeState({ tasks: [running, queued] }),
      'mcp',
      false,
      null
    );
    expect(receipt.status).toBe('queued');
    expect(receipt.queue_reason).toBe('character_busy');
    expect(receipt.blocking_task_id).toBe('task_runner');
    expect(receipt.queue_wait_ms).toBeGreaterThanOrEqual(0);
    expect(receipt.queue_wait_ms).toBeLessThan(60_000);
    expect(receipt.missing_dependency_ids).toEqual([]);
    expect(receipt.missing_instance_id).toBeNull();
  });

  it('② queued 无阻塞源 ⇒ 五键成组、queue_reason 为 null（刚排上不归因）', () => {
    const queued = taskOf({
      id: 'task_fresh',
      characterId: 'ch-2',
      status: 'queued',
      createdAt: NOW - 1_000,
      startedAt: null,
    });
    const receipt = assignmentReceipt(queued, makeState({ tasks: [queued] }), 'mcp', false, null);
    expect(receipt.status).toBe('queued');
    expect(receipt.queue_reason).toBeNull();
    expect(receipt.blocking_task_id).toBeNull();
    expect(receipt.queue_wait_ms).toBeGreaterThanOrEqual(0);
    expect(receipt.missing_dependency_ids).toEqual([]);
    expect(receipt.missing_instance_id).toBeNull();
  });

  it('③ 非 queued（直接开跑）⇒ 五键整个缺席（回执形状零回退）', () => {
    const running = taskOf({
      id: 'task_direct',
      characterId: 'ch-3',
      status: 'running',
      createdAt: NOW - 1_000,
      startedAt: NOW,
    });
    const receipt = assignmentReceipt(running, makeState({ tasks: [running] }), 'mcp', false, null);
    expect(receipt.status).toBe('running');
    expect('queue_reason' in receipt).toBe(false);
    expect('blocking_task_id' in receipt).toBe(false);
    expect('queue_wait_ms' in receipt).toBe(false);
    expect('missing_dependency_ids' in receipt).toBe(false);
    expect('missing_instance_id' in receipt).toBe(false);
  });
});
