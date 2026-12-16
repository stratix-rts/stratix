/**
 * 候选预取守卫（@since task_1797434528762_10 · R2 真机读取链）。
 *
 * why 夹具逐字段抄自**真机读口**：service 7724 的 `GET /api/tasks?view=done|failed`
 *   （原始回执存档在 `reports/ui-ab/2026-12-16-demo-mode-m0/read-port-shapes/`）。
 *   R1 的现场症状是「候选预取没读到任何终态任务」⇒ 面板把「读口形状漂了」说成了
 *   「本实例没有可回放的终态任务」—— 守卫钉住真形状 ⇒ 漂了先在这里红。
 */

import {
  createDemoCandidateLister,
  DEMO_CANDIDATE_HISTORY_LIMIT,
  type DemoCandidateEnvelope,
  type DemoCandidateSource,
} from '../components/demo-mode/demo-candidates';

/**
 * 真机 done 视图里的一条结果信封（字段名与真机一致：
 * timing / referenceFiles / createdAt / startedAt / endedAt / goalTitle）。
 */
const realDoneEnvelope: DemoCandidateEnvelope = {
  taskId: 'task_1797429837692_5',
  characterId: 'character_1796624114448_2',
  instanceId: 'wsp_sandbox',
  status: 'completed',
  createdAt: 1797429837692,
  startedAt: 1797429837695,
  endedAt: 1797431653492,
};

/** 真机 failed 视图里的一条（失败分类码与 timing 同形）。 */
const realFailedEnvelope: DemoCandidateEnvelope = {
  taskId: 'task_1797429806506_3',
  characterId: 'character_1796484736671_1',
  instanceId: 'wsp_sandbox',
  status: 'failed',
  createdAt: 1797429806506,
  startedAt: 1797429806509,
  endedAt: 1797433411591,
};

function source(pages: Record<'done' | 'failed', DemoCandidateEnvelope[]>) {
  const calls: Array<[string, string | undefined, number | undefined]> = [];
  const list = jest.fn(async (view: 'active' | 'done' | 'failed', cursor?: string, limit?: number) => {
    calls.push([view, cursor, limit]);
    return { tasks: pages[view === 'failed' ? 'failed' : 'done'] ?? [], nextCursor: null };
  });
  const port: DemoCandidateSource = { list };
  return { port, calls, list };
}

test('候选预取读 done / failed 两个批量视图，字段按真机形状翻成候选', async () => {
  const { port, calls } = source({ done: [realDoneEnvelope], failed: [realFailedEnvelope] });
  const candidates = await createDemoCandidateLister(port)();

  expect(calls).toEqual([
    ['done', undefined, DEMO_CANDIDATE_HISTORY_LIMIT],
    ['failed', undefined, DEMO_CANDIDATE_HISTORY_LIMIT],
  ]);
  // 真机字段口径：taskId / status / characterId / instanceId 原样，
  // 终态时刻取 endedAt（没有才退回 startedAt / createdAt）。
  expect(candidates).toEqual([
    {
      taskId: 'task_1797429837692_5',
      status: 'completed',
      characterId: 'character_1796624114448_2',
      instanceId: 'wsp_sandbox',
      finishedAt: 1797431653492,
    },
    {
      taskId: 'task_1797429806506_3',
      status: 'failed',
      characterId: 'character_1796484736671_1',
      instanceId: 'wsp_sandbox',
      finishedAt: 1797433411591,
    },
  ]);
});

test('候选窗口有上限：limit 固定为 5（真机实测 limit=20 ≈ 1.4MB/视图）', () => {
  expect(DEMO_CANDIDATE_HISTORY_LIMIT).toBe(5);
});

test('在办任务不进候选（回放在办任务 = 干扰在办任务）', async () => {
  const { port } = source({
    done: [{ ...realDoneEnvelope, status: 'running' }],
    failed: [],
  });
  await expect(createDemoCandidateLister(port)()).resolves.toEqual([]);
});

test('一个视图读失败不拖垮另一个：另一路的真实候选照常给', async () => {
  const list = jest.fn(async (view: 'active' | 'done' | 'failed') => {
    if (view === 'done') throw new Error('done 视图读失败（HTTP 500）');
    return { tasks: [realFailedEnvelope], nextCursor: null };
  });
  const candidates = await createDemoCandidateLister({ list })();
  expect(candidates.map((candidate) => candidate.taskId)).toEqual(['task_1797429806506_3']);
});

test('没有读口就没有候选（不编 task id）', async () => {
  await expect(createDemoCandidateLister(null)()).resolves.toEqual([]);
});
