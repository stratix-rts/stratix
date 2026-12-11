/**
 * 单测：拉取式任务的写入面（core/task/manager.ts，SAC A1）—— 入队分支、原子认领、租约续租与过期。
 * 覆盖：
 *   - 入队（assignTask + source: 'pull'）：占位承接人 / spec 与流水线缺省 / 发 task.enqueued 而不是 task.queued /
 *     守门（驱动者、prompt）与容量和派单同一口径 / 经真 runtime 的命令闭环与事件接地；
 *   - 认领（claimTask）：认领记录与 epoch / 先来后到恰好一个成功 / revalidate 复核 / 同步落库失败整次作废 /
 *     只认拉取式任务 / 事件在落库与写入之后才发；
 *   - 租约：续租 / 到点标过期并递增 epoch / 过期后不可续租。
 * 隔离靠 resetBus() 与每个用例新建的 createStore()。时钟注入但起点取真实当前时刻 ——
 * 通知的过期剔除走 store 自己的 Date.now()，假到 1970 年会让通知落地即被剔掉（task.test.ts 同一教训）。
 */

import { emitCommand, onWorldEvent, resetBus } from '../../bus';
import type { CoreCommandRejection } from '../../command-rejection';
import { DEFAULT_FANOUT_LIMITS, resolveFanoutLimits } from '../../dispatch/fanout-gate';
import { createCoreRuntime } from '../../runtime';
import { createStore, type CoreStore } from '../../store';
import {
  DEFAULT_CLAIM_LEASE_MS,
  MAX_TASK_PROMPT_LEN,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type MissionView,
  type WorldEvent,
} from '../../types';
import { createTaskManager, type TaskFanoutLimitsProvider, type TaskManager } from '..';

type TaskEvent = Extract<WorldEvent, { type: 'task.enqueued' | 'task.queued' | 'task.claimed' }>;
type AssignInput = Parameters<TaskManager['assignTask']>[0];

/** 可拨的时钟：now() 给 manager（认领时刻、租约到期），at() 供断言读取当前时刻。 */
function clock(): { now: () => number; at: () => number; tick: (ms: number) => void } {
  let at = Date.now();
  return {
    now: () => at,
    at: () => at,
    tick: (ms) => {
      at += ms;
    },
  };
}

/** 带一个角色（及其单位）的初始状态 —— 认领不得把占位角色派生成 busy，拿它当对照。 */
function seedStore(store: CoreStore): void {
  store.setState((state) => ({
    ...state,
    characters: [
      { id: 'ch-1', name: '阿尔法', persona: '冷静', level: 1, experience: 0, agentKind: 'claude-code' },
    ],
    units: [
      { id: 'unit_ch-1', name: '阿尔法', status: 'idle', missionId: null, power: 0, characterId: 'ch-1', skinId: null, appearance: null },
    ],
  }));
}

let seq = 0;
beforeEach(() => {
  seq = 0;
  resetBus();
});

/** 一套隔离的夹具：真 store + 注入时钟的 manager + 拒绝上报口 + task.* 事件记录（订阅在建单之前）。 */
function setup(options: { readonly maxTasks?: number } = {}) {
  const time = clock();
  const store = createStore();
  seedStore(store);
  const rejections: CoreCommandRejection[] = [];
  const events: TaskEvent[] = [];
  const off = onWorldEvent((event) => {
    if (event.type === 'task.enqueued' || event.type === 'task.queued' || event.type === 'task.claimed') {
      events.push(event);
    }
  });
  const manager = createTaskManager({
    store,
    now: time.now,
    createId: (prefix) => `${prefix}_${++seq}`,
    maxTasks: options.maxTasks,
    onRejection: (rejection) => rejections.push(rejection),
  });
  return { time, store, manager, rejections, events, off };
}

/** 入队一条拉取式任务（夹具前置：入队必须成功）。 */
function enqueue(manager: TaskManager, patch: Partial<AssignInput> = {}): CharacterTask {
  const task = manager.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 标题 ${++seq}\n\n正文`,
    source: 'pull',
    ...patch,
  });
  if (!task) throw new Error('夹具前置不成立：入队被拒');
  return task;
}

function eventTypes(events: readonly TaskEvent[]): string[] {
  return events.map((event) => event.type);
}

describe('拉取式入队：assignTask + source: pull', () => {
  test('建单：queued / pull / 占位承接人，带 spec 与流水线，任务字段原样落快照；发 task.enqueued、不发 task.queued', () => {
    const { time, store, manager, events, off } = setup();
    const delivery = { allowedPaths: ['src/app'], forbiddenPaths: [], verificationCommands: ['npm test'] };

    const task = manager.assignTask({
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '# 修登录态过期\n\n正文……',
      source: 'pull',
      labels: { kind: 'tests', requires: ['lang:ts'], excludes: ['area:docs'] },
      family: 'code',
      difficulty: 'medium',
      needs: ['vision'],
      risk: 'low',
      priority: 'P1',
      poolHint: ['local'],
      missionId: 'mission-1',
      timeoutMs: 600_000,
      driver: 'external:mcp',
      workspace: { baseRef: 'origin/master', delivery },
    });

    expect(task).toMatchObject({
      id: 'task_1',
      status: 'queued',
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      instanceId: 'wsp_sandbox',
      source: 'pull',
      prompt: '# 修登录态过期\n\n正文……',
      // 调用方没给 spec ⇒ 拿需求全文当合同正文，版本 1
      spec: { text: '# 修登录态过期\n\n正文……', version: 1 },
      pipeline: { stage: 'queued', attempts: 0 },
      labels: { kind: 'tests', requires: ['lang:ts'], excludes: ['area:docs'] },
      family: 'code',
      difficulty: 'medium',
      needs: ['vision'],
      risk: 'low',
      priority: 'P1',
      poolHint: ['local'],
      missionId: 'mission-1',
      timeoutMs: 600_000,
      driver: 'external:mcp',
      workspace: { baseRef: 'origin/master', delivery },
      createdAt: time.at(),
      startedAt: null,
      endedAt: null,
      output: '',
    });
    expect(task?.claim).toBeUndefined();
    expect(store.getState().tasks).toEqual([task]);
    expect(eventTypes(events)).toEqual(['task.enqueued']);
    expect(store.getState().notices[0]).toMatchObject({ level: 'info', source: 'core/task' });
    expect(store.getState().notices[0].text).toBe('任务已入队，等待认领：修登录态过期');
    off();
  });

  test('给了 spec / pipeline 就用传入的（返修后版本递增的那份不被缺省盖掉）', () => {
    const { manager, store, off } = setup();

    const task = enqueue(manager, {
      spec: { text: '合同正文', version: 3, assumptions: ['假设 A'] },
      pipeline: { stage: 'queued', attempts: 2, lastError: '上一轮被退回' },
    });

    expect(task.spec).toEqual({ text: '合同正文', version: 3, assumptions: ['假设 A'] });
    expect(task.pipeline).toEqual({ stage: 'queued', attempts: 2, lastError: '上一轮被退回' });
    expect(store.getState().tasks?.[0]).toBe(task);
    off();
  });

  test('承接人只是占位：characterId 随便填都不查角色，targetCharacterId 被忽略', () => {
    const { manager, store, rejections, off } = setup();

    const task = manager.assignTask({
      characterId: 'ghost',
      targetCharacterId: 'ghost-2',
      prompt: '干活',
      source: 'pull',
    });

    expect(task?.characterId).toBe(PULL_TASK_UNASSIGNED_CHARACTER_ID);
    expect(store.getState().tasks).toHaveLength(1);
    expect(rejections).toEqual([]);
    off();
  });

  test('幂等键：重复提交返回首次那条，不再建单、不再发事件', () => {
    const { manager, store, events, off } = setup();

    const first = enqueue(manager, { idempotencyKey: 'idem-1' });
    const replay = enqueue(manager, { idempotencyKey: 'idem-1', prompt: '# 另一个标题\n\n另一段正文' });

    expect(replay).toBe(first);
    expect(store.getState().tasks).toHaveLength(1);
    expect(eventTypes(events)).toEqual(['task.enqueued']);
    off();
  });

  test('驱动者被拒 → null + warn Notice + 上报 driver-rejected（targetId 为空），状态不动', () => {
    const { time, store, off } = setup();
    const rejections: CoreCommandRejection[] = [];
    const manager = createTaskManager({
      store,
      now: time.now,
      authorizeDriver: () => '该项目已有活跃 driver',
      onRejection: (rejection) => rejections.push(rejection),
    });

    expect(
      manager.assignTask({ characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID, prompt: '干活', source: 'pull' })
    ).toBeNull();

    expect(store.getState().tasks ?? []).toHaveLength(0);
    expect(rejections).toEqual([{ command: 'task.assign', code: 'driver-rejected', targetId: null, instanceId: null }]);
    expect(store.getState().notices[0]).toMatchObject({ level: 'warn', source: 'core/task' });
    off();
  });

  test('空 prompt / 超长 prompt → null + warn Notice + 上报（targetId 为空），状态不动', () => {
    const { manager, store, rejections, events, off } = setup();

    expect(manager.assignTask({ characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID, prompt: '   ', source: 'pull' })).toBeNull();
    expect(
      manager.assignTask({
        characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
        prompt: 'a'.repeat(MAX_TASK_PROMPT_LEN + 1),
        source: 'pull',
      })
    ).toBeNull();

    expect(store.getState().tasks ?? []).toHaveLength(0);
    expect(rejections.map((rejection) => rejection.code)).toEqual(['empty-prompt', 'prompt-too-long']);
    expect(events).toEqual([]);
    off();
  });

  test('容量与派单同一口径（每副本）：全在办时拒绝并上报 limit-exceeded；出了终态就腾位', () => {
    const { manager, store, rejections, off } = setup({ maxTasks: 3 });
    const first = enqueue(manager);
    const second = enqueue(manager);
    const third = enqueue(manager);

    expect(
      manager.assignTask({ characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID, prompt: '第四条', source: 'pull' })
    ).toBeNull();
    expect(rejections).toEqual([{ command: 'task.assign', code: 'limit-exceeded', targetId: null, instanceId: null }]);
    expect(store.getState().tasks).toHaveLength(3);

    // 第一条被认领后失败收尾 ⇒ 终态历史被腾掉，新任务进得来
    manager.claimTask({ taskId: first.id, workerId: 'worker-a', leaseMs: 60_000 });
    manager.failTask(first.id, '不干了');
    const fourth = enqueue(manager);

    expect(store.getState().tasks?.map((task) => task.id)).toEqual([second.id, third.id, fourth.id]);
    off();
  });

  test('任务落进当前副本：活跃副本切到别处时，新任务归那个副本', () => {
    const { manager, store, off } = setup();
    store.setState((state) => ({ ...state, activeInstanceId: 'wsp_other' }));

    const task = enqueue(manager);

    expect(task.instanceId).toBe('wsp_other');
    off();
  });

  test('不带 source 的旧调用照旧走派单分支：派给角色、发 task.queued', () => {
    const { manager, store, events, off } = setup();

    const pushed = manager.assignTask({ characterId: 'ch-1', prompt: '派单' });

    expect(pushed).toMatchObject({ characterId: 'ch-1', status: 'queued' });
    expect(pushed?.source).toBeUndefined();
    expect(pushed?.spec).toBeUndefined();
    expect(eventTypes(events)).toEqual(['task.queued']);
    off();
  });
});

describe('命令闭环：task.assign + source: pull 经真 runtime 落地', () => {
  test('emitCommand → 待领池多一条 pull 任务，拉取式字段透传；task.enqueued 被 runtime 接地（不进 onUnhandled）', () => {
    const store = createStore();
    seedStore(store);
    const unhandled: string[] = [];
    const runtime = createCoreRuntime({
      store,
      onUnhandled: (channel, payload) => unhandled.push(`${channel}:${payload.type}`),
    });
    const stop = runtime.start();
    const events: string[] = [];
    const off = onWorldEvent((event) => {
      if (event.type.startsWith('task.')) events.push(event.type);
    });

    emitCommand({
      type: 'task.assign',
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '# 修登录态过期\n\n正文',
      source: 'pull',
      spec: { text: '正文', version: 1 },
      labels: { kind: 'tests' },
      priority: 'P0',
      poolHint: ['local'],
    });

    expect(store.getState().tasks).toHaveLength(1);
    expect(store.getState().tasks![0]).toMatchObject({
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      source: 'pull',
      status: 'queued',
      spec: { text: '正文', version: 1 },
      labels: { kind: 'tests' },
      priority: 'P0',
      poolHint: ['local'],
      pipeline: { stage: 'queued', attempts: 0 },
    });
    expect(events).toEqual(['task.enqueued']);
    expect(unhandled).toEqual([]);

    // 不带 source 的旧命令逐字不变：仍走派单分支
    emitCommand({ type: 'task.assign', characterId: 'ch-1', prompt: '派单' });
    expect(store.getState().tasks![1]).toMatchObject({ characterId: 'ch-1', status: 'queued' });
    expect(events).toEqual(['task.enqueued', 'task.queued']);

    off();
    stop();
  });
});

describe('原子认领 claimTask', () => {
  test('queued pull → running：一次迁移写入认领记录、epoch、租约与流水线；发 task.claimed；不碰单位忙闲、不发 Notice、不上报', () => {
    const { time, store, manager, events, rejections, off } = setup();
    const task = enqueue(manager);
    const committed: CharacterTask[] = [];
    const unitsBefore = store.getState().units;
    const noticesBefore = store.getState().notices;

    const outcome = manager.claimTask({
      taskId: task.id,
      workerId: 'worker-a',
      leaseMs: DEFAULT_CLAIM_LEASE_MS,
      wakeTicketId: 'wt_1',
      beforeCommit: (claimed) => committed.push(claimed),
    });

    expect(outcome.ok).toBe(true);
    const claimed = outcome.ok ? outcome.task : null;
    expect(claimed).toMatchObject({
      id: task.id,
      status: 'running',
      // 没带承接角色 ⇒ 占位原样保留（认领记录里也没有 characterId）
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      source: 'pull',
      startedAt: time.at(),
      endedAt: null,
      pipeline: { stage: 'implementing', attempts: 1 },
    });
    expect(claimed?.claim).toEqual({
      workerId: 'worker-a',
      epoch: 1,
      claimedAt: time.at(),
      leaseUntil: time.at() + DEFAULT_CLAIM_LEASE_MS,
      wakeTicketId: 'wt_1',
    });
    expect(store.getState().tasks![0]).toBe(claimed);
    expect(committed).toEqual([claimed]);
    expect(eventTypes(events)).toEqual(['task.enqueued', 'task.claimed']);
    expect(events[1].task).toBe(claimed);
    expect(store.getState().units).toBe(unitsBefore);
    expect(store.getState().notices).toBe(noticesBefore);
    expect(rejections).toEqual([]);
    off();
  });

  test('时序：同步落库时状态还是 queued（没落上就等于没发生）；事件发出时状态已是认领后的', () => {
    const { manager, store, off } = setup();
    const task = enqueue(manager);
    const statusAtCommit: string[] = [];
    const statusAtEvent: string[] = [];
    const offEvent = onWorldEvent((event) => {
      if (event.type === 'task.claimed') {
        statusAtEvent.push(store.getState().tasks!.find((item) => item.id === task.id)!.status);
      }
    });

    manager.claimTask({
      taskId: task.id,
      workerId: 'worker-a',
      leaseMs: 60_000,
      beforeCommit: () => statusAtCommit.push(store.getState().tasks![0].status),
    });

    expect(statusAtCommit).toEqual(['queued']);
    expect(statusAtEvent).toEqual(['running']);
    offEvent();
    off();
  });

  test('先来后到：同一任务先后认领恰好一个成功，后来者 illegal-transition；task.claimed 只发一条', () => {
    const { store, manager, events, off } = setup();
    const task = enqueue(manager);

    const outcomes = ['worker-a', 'worker-b', 'worker-c'].map((workerId) =>
      manager.claimTask({ taskId: task.id, workerId, leaseMs: 60_000 })
    );

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, false, false]);
    expect(outcomes[1]).toEqual({ ok: false, code: 'illegal-transition', status: 'running' });
    expect(outcomes[2]).toEqual({ ok: false, code: 'illegal-transition', status: 'running' });
    expect(store.getState().tasks![0].claim).toMatchObject({ workerId: 'worker-a', epoch: 1 });
    expect(eventTypes(events)).toEqual(['task.enqueued', 'task.claimed']);
    off();
  });

  test('revalidate 复核不通过 → not-claimable + 原因；状态原引用不变；不发事件、不上报', () => {
    const { manager, store, events, rejections, off } = setup();
    const task = enqueue(manager);
    const before = store.getState();

    const outcome = manager.claimTask({
      taskId: task.id,
      workerId: 'worker-b',
      leaseMs: 60_000,
      revalidate: (current, state) => {
        // 复核拿到的是此刻的状态（就是 store 里那一份），任务仍是认领前的快照
        expect(current.status).toBe('queued');
        expect(state).toBe(before);
        return 'held_for_other';
      },
    });

    expect(outcome).toEqual({ ok: false, code: 'not-claimable', status: 'queued', reason: 'held_for_other' });
    expect(store.getState()).toBe(before);
    expect(eventTypes(events)).toEqual(['task.enqueued']);
    expect(rejections).toEqual([]);
    off();
  });

  test('同步落库抛错 → persist-failed：状态原引用返回（任务仍 queued、没被认领），不发事件；之后别的 worker 照样能领', () => {
    const { manager, store, events, rejections, off } = setup();
    const task = enqueue(manager);
    const before = store.getState();

    const failed = manager.claimTask({
      taskId: task.id,
      workerId: 'worker-a',
      leaseMs: 60_000,
      beforeCommit: () => {
        throw new Error('database is locked');
      },
    });

    expect(failed).toEqual({ ok: false, code: 'persist-failed', status: 'queued', reason: 'database is locked' });
    expect(store.getState()).toBe(before);
    expect(eventTypes(events)).toEqual(['task.enqueued']);
    expect(rejections).toEqual([]);

    const retried = manager.claimTask({ taskId: task.id, workerId: 'worker-b', leaseMs: 60_000, beforeCommit: () => {} });

    expect(retried.ok).toBe(true);
    // 没落上的那次认领不计数：epoch 仍是首次认领的 1
    expect(retried.ok ? retried.task.claim : null).toMatchObject({ workerId: 'worker-b', epoch: 1 });
    expect(eventTypes(events)).toEqual(['task.enqueued', 'task.claimed']);
    off();
  });

  test('落库抛的不是 Error 也可以：原因按字符串透出', () => {
    const { manager, off } = setup();
    const task = enqueue(manager);

    const failed = manager.claimTask({
      taskId: task.id,
      workerId: 'worker-a',
      leaseMs: 60_000,
      beforeCommit: () => {
        throw 'SQLITE_BUSY';
      },
    });

    expect(failed).toEqual({ ok: false, code: 'persist-failed', status: 'queued', reason: 'SQLITE_BUSY' });
    off();
  });

  test('任务不在 → not-found；派单式任务不接受认领（queued 也不行）；已认领的再领与终态都是 illegal-transition', () => {
    const { manager, store, off } = setup();
    const pushed = manager.assignTask({ characterId: 'ch-1', prompt: '派单' });

    expect(manager.claimTask({ taskId: 'task_missing', workerId: 'worker-a', leaseMs: 60_000 })).toEqual({
      ok: false,
      code: 'not-found',
      status: null,
    });
    expect(manager.claimTask({ taskId: pushed!.id, workerId: 'worker-a', leaseMs: 60_000 })).toEqual({
      ok: false,
      code: 'illegal-transition',
      status: 'queued',
    });
    expect(store.getState().tasks!.find((item) => item.id === pushed!.id)?.status).toBe('queued');

    const pull = enqueue(manager);
    manager.claimTask({ taskId: pull.id, workerId: 'worker-a', leaseMs: 60_000 });
    manager.failTask(pull.id, '不干了');
    expect(manager.claimTask({ taskId: pull.id, workerId: 'worker-b', leaseMs: 60_000 })).toEqual({
      ok: false,
      code: 'illegal-transition',
      status: 'failed',
    });
    off();
  });

  test('带承接角色时才改写占位 characterId（任务与认领记录一起改）', () => {
    const { manager, store, off } = setup();
    const task = enqueue(manager);

    const outcome = manager.claimTask({ taskId: task.id, workerId: 'worker-a', characterId: 'ch-1', leaseMs: 60_000 });

    expect(outcome.ok).toBe(true);
    expect(outcome.ok ? outcome.task.characterId : null).toBe('ch-1');
    expect(outcome.ok ? outcome.task.claim : null).toMatchObject({ workerId: 'worker-a', characterId: 'ch-1' });
    expect(store.getState().tasks![0].characterId).toBe('ch-1');
    off();
  });

  test('不带票 / 承接角色时认领记录里没有这两个键（回执与落库列不出现 undefined 占位）', () => {
    const { manager, off } = setup();
    const task = enqueue(manager);

    const outcome = manager.claimTask({ taskId: task.id, workerId: 'worker-a', leaseMs: 60_000 });

    expect(outcome.ok).toBe(true);
    expect(Object.keys(outcome.ok ? outcome.task.claim! : {})).toEqual([
      'workerId',
      'epoch',
      'claimedAt',
      'leaseUntil',
    ]);
    off();
  });

  test('再次认领接着上一轮的 epoch 往上加、流水线 attempts 累计（回到 queued 的返修任务）', () => {
    const { store, manager, off } = setup();
    const task = enqueue(manager);
    // 过期后被重新排回队列的形状（重排在别的切片）：相位 queued，留着上一轮的认领记录
    store.setState((state) => ({
      ...state,
      tasks: [
        {
          ...task,
          claim: { workerId: 'worker-old', epoch: 2, claimedAt: 1, leaseUntil: 2, expiredAt: 3 },
          pipeline: { stage: 'lease_expired', attempts: 1 },
        },
      ],
    }));

    const outcome = manager.claimTask({ taskId: task.id, workerId: 'worker-new', leaseMs: 60_000 });

    expect(outcome.ok).toBe(true);
    expect(outcome.ok ? outcome.task.claim : null).toMatchObject({ workerId: 'worker-new', epoch: 3 });
    expect(outcome.ok ? outcome.task.claim?.expiredAt : 'x').toBeUndefined();
    expect(outcome.ok ? outcome.task.pipeline : null).toEqual({ stage: 'implementing', attempts: 2 });
    off();
  });
});

describe('租约：续租与过期', () => {
  test('续租：running + 有效认领 → leaseUntil 改写为 now + leaseMs；认领记录其余不动；不发事件、不发 Notice', () => {
    const { time, store, manager, events, off } = setup();
    const task = enqueue(manager);
    const claimedAt = time.at();
    manager.claimTask({ taskId: task.id, workerId: 'worker-a', leaseMs: 60_000 });
    const noticesBefore = store.getState().notices;
    time.tick(30_000);

    const renewed = manager.renewTaskLease(task.id, 60_000);

    expect(renewed?.status).toBe('running');
    expect(renewed?.claim).toEqual({
      workerId: 'worker-a',
      epoch: 1,
      claimedAt,
      leaseUntil: claimedAt + 30_000 + 60_000,
    });
    expect(store.getState().tasks![0]).toBe(renewed);
    expect(eventTypes(events)).toEqual(['task.enqueued', 'task.claimed']);
    expect(store.getState().notices).toBe(noticesBefore);
    off();
  });

  test('到点标过期：相位仍 running，expiredAt 落档、epoch 递增，流水线记 lease_expired；不发事件、不发 Notice', () => {
    const { time, store, manager, events, off } = setup();
    const task = enqueue(manager);
    const claimedAt = time.at();
    manager.claimTask({ taskId: task.id, workerId: 'worker-a', leaseMs: 60_000, wakeTicketId: 'wt_1' });
    const noticesBefore = store.getState().notices;
    time.tick(60_000);

    const expired = manager.expireTaskLease(task.id);

    expect(expired?.status).toBe('running');
    expect(expired?.endedAt).toBeNull();
    expect(expired?.claim).toEqual({
      workerId: 'worker-a',
      epoch: 2,
      claimedAt,
      leaseUntil: claimedAt + 60_000,
      wakeTicketId: 'wt_1',
      expiredAt: claimedAt + 60_000,
    });
    expect(expired?.pipeline).toEqual({ stage: 'lease_expired', attempts: 1, lastError: expect.stringContaining('租约') });
    expect(store.getState().tasks![0]).toBe(expired);
    expect(eventTypes(events)).toEqual(['task.enqueued', 'task.claimed']);
    expect(store.getState().notices).toBe(noticesBefore);
    off();
  });

  test('过期只认到点的：没到点 / 重复过期 / 排队中的 / 不存在的任务 → null，状态不动', () => {
    const { time, manager, store, off } = setup();
    const claimed = enqueue(manager);
    const queued = enqueue(manager);
    manager.claimTask({ taskId: claimed.id, workerId: 'worker-a', leaseMs: 60_000 });

    const before = store.getState();
    expect(manager.expireTaskLease(claimed.id)).toBeNull(); // 刚认领，没到点
    expect(manager.expireTaskLease(queued.id)).toBeNull(); // 排队中没有租约
    expect(manager.expireTaskLease('task_missing')).toBeNull();
    expect(store.getState()).toBe(before);

    time.tick(60_000);
    expect(manager.expireTaskLease(claimed.id)).not.toBeNull();
    const expired = store.getState();
    expect(manager.expireTaskLease(claimed.id)).toBeNull(); // 已标过期，不重复递增
    expect(store.getState()).toBe(expired);
    off();
  });

  test('过期后不可续租（旧 worker 的租约救不回来）；续租只认持有效认领的 running 任务', () => {
    const { time, manager, store, off } = setup();
    const claimed = enqueue(manager);
    const queued = enqueue(manager);

    expect(manager.renewTaskLease(queued.id, 60_000)).toBeNull(); // 没有认领记录
    expect(manager.renewTaskLease('task_missing', 60_000)).toBeNull();

    manager.claimTask({ taskId: claimed.id, workerId: 'worker-a', leaseMs: 60_000 });
    time.tick(60_000);
    manager.expireTaskLease(claimed.id);
    const expired = store.getState();

    expect(manager.renewTaskLease(claimed.id, 60_000)).toBeNull();
    expect(store.getState()).toBe(expired);
    off();
  });
});

describe('扇出闸（SAC W1）：带 parent 的拉取式入队按注入的上限复审', () => {
  /** 编组任务夹具：深度回溯只看 id / parentId。 */
  function mission(id: string, parentId?: string | null): MissionView {
    return { id, title: `编组 ${id}`, phase: 'running', unitIds: [], createdAt: 1, parentId: parentId ?? null };
  }

  /** 一套带任务树（root → child → grand）的隔离夹具：上限读口可调、事件与拒绝照旧记录。 */
  function setupGate(fanoutLimitsFor?: TaskFanoutLimitsProvider) {
    const time = clock();
    const store = createStore();
    seedStore(store);
    store.setState((state) => ({
      ...state,
      missions: [mission('root'), mission('child', 'root'), mission('grand', 'child')],
    }));
    const rejections: CoreCommandRejection[] = [];
    const events: TaskEvent[] = [];
    const off = onWorldEvent((event) => {
      if (event.type === 'task.enqueued' || event.type === 'task.queued' || event.type === 'task.claimed') {
        events.push(event);
      }
    });
    const manager = createTaskManager({
      store,
      now: time.now,
      createId: (prefix) => `${prefix}_${++seq}`,
      onRejection: (rejection) => rejections.push(rejection),
      fanoutLimitsFor: fanoutLimitsFor ?? (() => DEFAULT_FANOUT_LIMITS),
    });
    return { time, store, manager, rejections, events, off };
  }

  const ENQUEUE_AT = (missionId: string) => ({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 挂在 ${missionId} 下\n\n正文`,
    source: 'pull' as const,
    missionId,
  });

  test('超深被拒：父任务已在上限层，挂上去会超 ⇒ null + warn Notice（扇出闸拦截）+ 上报 fanout-blocked + 不建单、不发事件', () => {
    const { store, manager, rejections, events, off } = setupGate(() => ({ maxDepth: 2, maxFanoutPerLevel: 8 }));
    // grand 在第 2 层（= maxDepth），新任务会到第 3 层 —— 拦。
    const result = manager.assignTask(ENQUEUE_AT('grand'));

    expect(result).toBeNull();
    expect(store.getState().tasks ?? []).toHaveLength(0);
    expect(rejections).toEqual([{ command: 'task.assign', code: 'fanout-blocked', targetId: null, instanceId: null }]);
    expect(store.getState().notices[0]).toMatchObject({ level: 'warn', source: 'core/task' });
    expect(store.getState().notices[0].text).toBe('扇出闸拦截：任务树深度已到上限 2 层，这条任务挂上去会到第 3 层');
    expect(events).toEqual([]);
    off();
  });

  test('边界放行：父任务在上限的上一层，新任务恰落第 maxDepth 层 ⇒ 照常建单', () => {
    const { store, manager, events, off } = setupGate(() => ({ maxDepth: 2, maxFanoutPerLevel: 8 }));

    const task = manager.assignTask(ENQUEUE_AT('child'));

    expect(task?.missionId).toBe('child');
    expect(store.getState().tasks).toHaveLength(1);
    expect(eventTypes(events)).toEqual(['task.enqueued']);
    off();
  });

  test('超兄弟被拒：父任务名下活跃子任务已达上限 ⇒ null + warn Notice + 上报；终态的不占额度（收尾即腾位）', () => {
    const { store, manager, rejections, off } = setupGate(() => ({ maxDepth: 9, maxFanoutPerLevel: 2 }));
    const first = manager.assignTask(ENQUEUE_AT('root'));
    const second = manager.assignTask(ENQUEUE_AT('root'));
    expect(first).not.toBeNull();
    expect(second).not.toBeNull();

    // 活跃已 2 条 = 上限 ⇒ 第三条拦。
    const third = manager.assignTask(ENQUEUE_AT('root'));
    expect(third).toBeNull();
    expect(rejections[rejections.length - 1]).toEqual({
      command: 'task.assign',
      code: 'fanout-blocked',
      targetId: null,
      instanceId: null,
    });
    expect(store.getState().notices[0]).toMatchObject({ level: 'warn', source: 'core/task' });
    expect(store.getState().notices[0].text).toBe('扇出闸拦截：父任务下的活跃子任务已达上限 2 条');
    expect(store.getState().tasks).toHaveLength(2);

    // 第一条收尾成终态 ⇒ 不占额度，第三条进得来（深度不受终态影响 —— root 仍是 0 层）。
    manager.cancelTask(first!.id);
    const retried = manager.assignTask(ENQUEUE_AT('root'));
    expect(retried?.missionId).toBe('root');
    expect(store.getState().tasks).toHaveLength(3);
    off();
  });

  test('逐池覆盖：上限读口拿到任务的 poolHint —— cloud 池的下限拦、local 池放行', () => {
    const { store, manager, off } = setupGate((poolHint) =>
      resolveFanoutLimits(
        {
          fanout: {
            maxDepth: 9,
            maxFanoutPerLevel: 8,
            byPool: { cloud: { maxDepth: 9, maxFanoutPerLevel: 1 } },
          },
        },
        poolHint
      )
    );

    expect(manager.assignTask({ ...ENQUEUE_AT('root'), poolHint: ['cloud'] })).not.toBeNull();
    // cloud 名下活跃已 1 条 = 逐池上限 ⇒ 拦。
    expect(manager.assignTask({ ...ENQUEUE_AT('root'), poolHint: ['cloud'] })).toBeNull();
    // 同一棵树，local 池用基线（8）⇒ 放行。
    expect(manager.assignTask({ ...ENQUEUE_AT('root'), poolHint: ['local'] })).not.toBeNull();
    expect(store.getState().tasks).toHaveLength(2);
    off();
  });

  test('没注入上限读口 = 不设闸：同样的超深树照常入队（缺省行为与 W1 之前逐字一致）', () => {
    const time = clock();
    const store = createStore();
    seedStore(store);
    store.setState((state) => ({
      ...state,
      missions: [mission('root'), mission('child', 'root'), mission('grand', 'child')],
    }));
    const manager = createTaskManager({ store, now: time.now });

    const task = manager.assignTask(ENQUEUE_AT('grand'));

    expect(task?.missionId).toBe('grand');
    expect(store.getState().tasks).toHaveLength(1);
  });

  test('闸只看带 parent 的入队：不挂 missionId 的任务不受深度约束（它本来就不在树上）', () => {
    const { store, manager, off } = setupGate(() => ({ maxDepth: 1, maxFanoutPerLevel: 1 }));

    const task = manager.assignTask({
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '# 不挂树的活\n\n正文',
      source: 'pull',
    });

    expect(task?.missionId).toBeUndefined();
    expect(store.getState().tasks).toHaveLength(1);
    off();
  });
});
