/**
 * 文件职责：**跨实例的池错峰判据**的单测（@since task_1797322410195_8 · mission_1797235013353_49）。
 *
 * 判据一句话（docs/MISSION-GOVERNANCE.md §MULTI-INSTANCE-DRIVING）：
 *   **这个池的跨实例在办合计 ≥ 它在策略里的并发上限，且此刻还有「别的副本」占着这个池
 *     ⇒ 错峰（这条先不加活，等一等）。**
 *
 * 本文件钉住这条判据的每一个分支：
 *   ① 只有本副本占着这个池 ⇒ 放行（单副本部署的既有语义**逐字不变**）；
 *   ② **跨副本**占满 ⇒ 拦（这正是本单补的缺口：core 泵数的是本副本的活）；
 *   ②b 恰好等于上限 ⇒ 也拦（上限 N = 同时最多跑 N 条 ⇒ 第 N+1 条就该等）；
 *   ②c 有别的副本占着、但合计还没到上限 ⇒ 放行（没超发就不拦）；
 *   ③ 池没配上限（不限）⇒ 放行；
 *   ④ 未知池（没点名、策略也没首选）⇒ 放行（不猜）；
 *   ⑤ 终态任务不进账（在办才占额度）；
 *   ⑥ 逐实例分布能说清「哪本副本占着这个池」；
 *   ⑦ 任务落在哪个池：点名用点名、没点名用缺省首选池；
 *   ⑧ 在办相位两态都算在办（running / awaiting_approval）。
 *
 * 真实件：真的策略对象（defaultPolicy 派生）+ 真的判据函数（纯函数，无桩）。
 */

import {
  crossInstancePoolUsage,
  staggerVerdict,
  taskPoolOf,
} from '../services/dispatch-instance-stagger';
import { poolCapacityOf } from '../../core/dispatch';
import { defaultPolicy, type DispatchPolicy } from '../../core/dispatch-policy';

const SANDBOX = 'wsp_sandbox';
const OTHER = 'wsp_uc_other';

/** 一份带两个池的策略（qwen 并发 1 / glm 并发 2）。 */
function policyWithPools(): DispatchPolicy {
  const base = defaultPolicy();
  return {
    ...base,
    pools: {
      qwen: { modelFamilies: ['qwen'], concurrency: 1 },
      glm: { modelFamilies: ['glm'], concurrency: 2 },
    },
    priority: { default: ['qwen', 'glm'], byKind: {} },
  };
}

function fact(
  instanceId: string,
  status: string,
  poolHint?: readonly string[]
) {
  return {
    instanceId,
    status,
    ...(poolHint ? { poolHint } : {}),
  };
}

describe('跨实例的池错峰判据', () => {
  it('① 只有本副本占着这个池 ⇒ 放行（单副本部署的既有语义逐字不变）', () => {
    const policy = policyWithPools();
    // 沙盒自己占满了 qwen（并发上限 1）：这是**既有**语义（core 的 pool_full 在派活时判），
    // 跨实例闸不许改它 ⇒ 放行。
    const usage = crossInstancePoolUsage([fact(SANDBOX, 'running', ['qwen'])], policy);
    const verdict = staggerVerdict(usage, policy, 'qwen', SANDBOX);
    expect(verdict.ok).toBe(true);
    expect(verdict.inFlight).toBe(1);
    expect(verdict.otherInFlight).toBe(0);
    expect(verdict.capacity).toBe(1);
  });

  it('①b 入队方副本未知 ⇒ 放行（fail-open：不猜、不改既有行为）', () => {
    const policy = policyWithPools();
    const usage = crossInstancePoolUsage(
      [fact(SANDBOX, 'running', ['qwen']), fact(OTHER, 'running', ['qwen'])],
      policy
    );
    const verdict = staggerVerdict(usage, policy, 'qwen', null);
    expect(verdict.ok).toBe(true);
    expect(verdict.otherInFlight).toBe(0);
  });

  it('② 跨副本超上限 ⇒ 错峰拦下（core 泵数的是本副本的活 —— 这正是本单补的缺口）', () => {
    const policy = policyWithPools();
    // 沙盒已经占满了 qwen（并发上限 1），另一本副本又要往 qwen 上加活。
    const usage = crossInstancePoolUsage(
      [fact(SANDBOX, 'running', ['qwen']), fact(OTHER, 'running', ['qwen'])],
      policy
    );
    const verdict = staggerVerdict(usage, policy, 'qwen', OTHER);
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toBe('pool_capacity_reached');
    expect(verdict.inFlight).toBe(2);
    expect(verdict.otherInFlight).toBe(1);
    expect(verdict.capacity).toBe(1);
    // 文案要点名「是哪些副本占着」——副驾要知道先收哪本。
    expect(verdict.detail).toContain(SANDBOX);
    expect(verdict.detail).toContain(OTHER);
  });

  it('②b 恰好等于上限 ⇒ 也拦（第 N+1 条就该等；上限 N = 同时最多跑 N 条）', () => {
    const policy = policyWithPools();
    // 单副本占到上限 ⇒ 既有语义，放行。
    const own = crossInstancePoolUsage([fact(SANDBOX, 'running', ['glm'])], policy);
    expect(staggerVerdict(own, policy, 'glm', SANDBOX).ok).toBe(true);
    // 加上另一本副本 ⇒ 合计等于上限 2 ⇒ 拦。
    const shared = crossInstancePoolUsage(
      [fact(SANDBOX, 'running', ['glm']), fact(OTHER, 'running', ['glm'])],
      policy
    );
    const verdict = staggerVerdict(shared, policy, 'glm', OTHER);
    expect(verdict.capacity).toBe(2);
    expect(verdict.inFlight).toBe(2);
    expect(verdict.ok).toBe(false);
  });

  it('②c 有别的副本占着、但合计还没到上限 ⇒ 放行（没超发就不拦）', () => {
    const policy = policyWithPools();
    const usage = crossInstancePoolUsage(
      [fact(SANDBOX, 'running', ['glm']), fact(OTHER, 'running', ['glm'])],
      policy
    );
    // glm 上限 2，两本副本各 1 条在办 ⇒ 合计 2 已经等于上限 ⇒ 拦（见 ②b）。
    expect(staggerVerdict(usage, policy, 'glm', OTHER).ok).toBe(false);
    // 只有一本副本占着 1 条（上限 2）⇒ 合计 1 < 2 ⇒ 放行。
    const one = crossInstancePoolUsage([fact(SANDBOX, 'running', ['glm'])], policy);
    const verdict = staggerVerdict(one, policy, 'glm', OTHER);
    expect(verdict.ok).toBe(true);
    expect(verdict.inFlight).toBe(1);
    expect(verdict.capacity).toBe(2);
  });

  it('③ 池没配上限（不限）⇒ 放行', () => {
    const policy = defaultPolicy();
    const usage = crossInstancePoolUsage([fact(SANDBOX, 'running', ['qwen'])], policy);
    const verdict = staggerVerdict(usage, policy, 'qwen', OTHER);
    expect(verdict.ok).toBe(true);
    expect(verdict.capacity).toBe(0);
    // 池的并发额度取自 core 的唯一一份口径（策略里没配这个池 ⇒ 0 = 不限）。
    expect(poolCapacityOf('qwen', policy, [])).toBe(0);
  });

  it('④ 未知池（没点名、策略也没首选）⇒ 放行（不猜、不拦）', () => {
    const policy = defaultPolicy();
    const usage = crossInstancePoolUsage([], policy);
    const verdict = staggerVerdict(usage, policy, null, OTHER);
    expect(verdict.ok).toBe(true);
    expect(verdict.pool).toBeNull();
  });

  it('⑤ 终态任务不进账（在办才占池的并发额度）', () => {
    const policy = policyWithPools();
    const usage = crossInstancePoolUsage(
      [fact(SANDBOX, 'completed', ['qwen']), fact(SANDBOX, 'failed', ['qwen'])],
      policy
    );
    expect(usage.get('qwen')?.inFlight ?? 0).toBe(0);
    expect(staggerVerdict(usage, policy, 'qwen', OTHER).ok).toBe(true);
  });

  it('⑥ 逐实例分布能说清「哪本副本占着这个池」', () => {
    const policy = policyWithPools();
    const usage = crossInstancePoolUsage(
      [fact(SANDBOX, 'running', ['glm']), fact(OTHER, 'running', ['glm'])],
      policy
    );
    expect(usage.get('glm')?.byInstance).toEqual({ [SANDBOX]: 1, [OTHER]: 1 });
  });

  it('⑦ 任务落在哪个池：点名用点名、没点名用缺省首选池', () => {
    const policy = policyWithPools();
    expect(taskPoolOf({ poolHint: ['glm'] }, policy)).toBe('glm');
    expect(taskPoolOf({}, policy)).toBe('qwen');
    expect(taskPoolOf({}, defaultPolicy())).toBeNull();
  });

  it('⑧ 在办相位两态都算在办（running / awaiting_approval）', () => {
    const policy = policyWithPools();
    const usage = crossInstancePoolUsage(
      [fact(SANDBOX, 'awaiting_approval', ['qwen']), fact(OTHER, 'queued', ['qwen'])],
      policy
    );
    // awaiting_approval 占着额度；queued 还在排队，没开工，不占。
    expect(usage.get('qwen')?.inFlight).toBe(1);
  });
});
