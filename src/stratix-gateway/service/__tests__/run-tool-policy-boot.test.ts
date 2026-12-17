/**
 * 单测：run-scoped tool policy 在**组合根**的接线（AGENT-COMPAT §8 P1-1 守卫之二）。
 *
 * 验的是 boot 里那条 task.* 事件 → 票台的生命周期链（run-policy.test.ts 验过票台本体，这里验接线）：
 *   ① task.started ⇒ 从**这条任务自己**的合同（workspace.delivery）推导 policy/grant 并登记；
 *   ② 终态（completed）⇒ 失效 —— resolve 恒 null（拿不到旧面）；
 *   ③ 缺合同（无 workspace.delivery）⇒ 不签发（宁缺不兜底）；
 *   ④ 同 taskId 重派（换合同）⇒ 旧面整体消失（缓存目录不继承上一 run）；
 *   ⑤ 并发两个 run（合同不同）⇒ 互不串；
 *   ⑥ 缺省不注端口 ⇒ boot 自带票台且同样接线（缺省行为可观察，不是哑口）；
 *   ⑦ stop() ⇒ 事件退订 —— 停机后再发 task.* 票台不动。
 *
 * 夹具：真 bootStratixService（不 mock 组合根）+ 独立 store + 注入的内存票台；
 *   任务事件走**总线合成**（emitWorldEvent），不起执行环、不 spawn、不碰真 CLI。
 */

import { emitWorldEvent, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { createRunPolicyRegistry, type RunPolicyRegistry } from '../../../core/task';
import type { CharacterTask, TaskDeliveryContract } from '../../../core/types';

import { bootStratixService } from '../boot';

const noopLogger = (): void => { /* 守卫测试不往控制台喷 */ };

/** 一份最小交付合同（allowedPaths / verificationCommands 必填非空 —— 派单门钉死的形状）。 */
function contract(patch: Partial<TaskDeliveryContract> = {}): TaskDeliveryContract {
  return {
    allowedPaths: ['src/a'],
    forbiddenPaths: [],
    verificationCommands: ['npm test -- a'],
    ...patch,
  };
}

/** 一条最小任务行（形状与 CharacterTask 对齐；delivery 传 null = 缺合同）。 */
function task(id: string, delivery: TaskDeliveryContract | null, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId: 'ch-1',
    prompt: 'run-scope 守卫夹具',
    status: 'running',
    createdAt: 1,
    startedAt: 2,
    endedAt: null,
    output: '',
    instanceId: 'inst-x',
    ...(delivery ? { workspace: { delivery } } : {}),
    ...patch,
  };
}

/** 起一个带注入票台的 service（独立 store，不碰全局单例）。 */
function boot(store: CoreStore, registry: RunPolicyRegistry): ReturnType<typeof bootStratixService> {
  return bootStratixService({ store, detectAgents: false, logger: noopLogger, runToolPolicies: registry });
}

describe('run-scoped tool policy 组合根接线（AGENT-COMPAT §8 P1-1）', () => {
  afterEach(() => {
    resetBus();
  });

  it('① task.started ⇒ 合同面在册；② task.completed ⇒ 失效（拿不到旧面）', () => {
    const store = createStore();
    const registry = createRunPolicyRegistry();
    const booted = boot(store, registry);

    emitWorldEvent({ type: 'task.started', task: task('t1', contract()) });
    const policy = registry.resolveRunPolicy('t1');
    expect(policy).not.toBeNull();
    expect(policy!.allowedPaths).toEqual(['src/a']);
    expect(policy!.forbiddenPaths).toEqual([]);
    expect(policy!.verificationCommands).toEqual(['npm test -- a']);
    const grant = registry.resolveRunGrant('t1');
    expect(grant).not.toBeNull();
    expect(grant!.instanceId).toBe('inst-x');

    emitWorldEvent({
      type: 'task.completed',
      task: task('t1', contract(), { status: 'completed', endedAt: 3 }),
    });
    expect(registry.resolveRunPolicy('t1')).toBeNull();
    expect(registry.resolveRunGrant('t1')).toBeNull();
    expect(registry.isPathAllowed('t1', 'src/a/x.ts')).toBe(false);

    booted.stop();
  });

  it('③ 缺合同（无 workspace.delivery）⇒ 不签发，终态事件也不炸', () => {
    const store = createStore();
    const registry = createRunPolicyRegistry();
    const booted = boot(store, registry);

    emitWorldEvent({ type: 'task.started', task: task('t2', null) });
    expect(registry.resolveRunPolicy('t2')).toBeNull();
    expect(registry.resolveRunGrant('t2')).toBeNull();

    emitWorldEvent({
      type: 'task.cancelled',
      task: task('t2', null, { status: 'cancelled', endedAt: 3 }),
    });
    // 没签发过 ⇒ endRun 无记录可失效，但调用必须安全（不抛、不误伤别的 run）。
    expect(registry.size()).toBe(0);

    booted.stop();
  });

  it('④ 同 taskId 重派换合同 ⇒ 旧面整体消失（缓存目录不继承上一 run）', () => {
    const store = createStore();
    const registry = createRunPolicyRegistry();
    const booted = boot(store, registry);

    // 第一轮 run：合同 A。
    emitWorldEvent({ type: 'task.started', task: task('t3', contract({ allowedPaths: ['src/a'] })) });
    expect(registry.resolveRunPolicy('t3')!.allowedPaths).toEqual(['src/a']);
    emitWorldEvent({
      type: 'task.failed',
      task: task('t3', contract(), { status: 'failed', endedAt: 3, output: '第一轮失败' }),
    });

    // 重派（返修重开）：同 taskId、合同 B —— 旧面必须整体消失。
    emitWorldEvent({
      type: 'task.started',
      task: task('t3', contract({ allowedPaths: ['src/b'], verificationCommands: ['npm test -- b'] })),
    });
    expect(registry.resolveRunPolicy('t3')!.allowedPaths).toEqual(['src/b']);
    expect(registry.isPathAllowed('t3', 'src/a/x.ts')).toBe(false);
    expect(registry.isPathAllowed('t3', 'src/b/x.ts')).toBe(true);

    booted.stop();
  });

  it('⑤ 并发两个 run（合同不同）⇒ 互不串；结束 A 不影响 B', () => {
    const store = createStore();
    const registry = createRunPolicyRegistry();
    const booted = boot(store, registry);

    emitWorldEvent({
      type: 'task.started',
      task: task('t-a', contract({ allowedPaths: ['src/a'] }), { instanceId: 'inst-a' }),
    });
    emitWorldEvent({
      type: 'task.started',
      task: task('t-b', contract({ allowedPaths: ['src/b'] }), { instanceId: 'inst-b' }),
    });

    expect(registry.resolveRunPolicy('t-a')!.allowedPaths).toEqual(['src/a']);
    expect(registry.resolveRunPolicy('t-b')!.allowedPaths).toEqual(['src/b']);
    expect(registry.resolveRunGrant('t-a')!.instanceId).toBe('inst-a');
    expect(registry.resolveRunGrant('t-b')!.instanceId).toBe('inst-b');
    expect(registry.isPathAllowed('t-a', 'src/b/x.ts')).toBe(false);
    expect(registry.isPathAllowed('t-b', 'src/b/x.ts')).toBe(true);

    // A 结束只收 A 的面，B 的面原封不动。
    emitWorldEvent({
      type: 'task.completed',
      task: task('t-a', contract({ allowedPaths: ['src/a'] }), { status: 'completed', endedAt: 4 }),
    });
    expect(registry.resolveRunPolicy('t-a')).toBeNull();
    expect(registry.resolveRunPolicy('t-b')).not.toBeNull();

    booted.stop();
  });

  it('⑥ 缺省不注端口 ⇒ boot 自带票台且同样接线（缺省行为可观察）', () => {
    const store = createStore();
    const booted = bootStratixService({ store, detectAgents: false, logger: noopLogger });
    try {
      emitWorldEvent({ type: 'task.started', task: task('t5', contract()) });
      const policy = booted.runToolPolicies.resolveRunPolicy('t5');
      expect(policy).not.toBeNull();
      expect(policy!.allowedPaths).toEqual(['src/a']);
    } finally {
      booted.stop();
    }
  });

  it('⑦ stop() ⇒ 退订：停机后再发 task.* 事件，票台不动（stop 幂等）', () => {
    const store = createStore();
    const registry = createRunPolicyRegistry();
    const booted = boot(store, registry);
    booted.stop();
    expect(() => booted.stop()).not.toThrow();

    emitWorldEvent({ type: 'task.started', task: task('t6', contract()) });
    expect(registry.resolveRunPolicy('t6')).toBeNull();
    expect(registry.size()).toBe(0);
  });
});
