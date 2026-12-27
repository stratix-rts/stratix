/**
 * 单测：拉取式任务的认领裁决（@stratix-rts/task-engine 的 pull-claim.ts，SAC A1）—— 纯函数，不起 store、不碰总线。
 * @since task-engine-extract-s2：自 src/core/task/__tests__/claim.test.ts 迁入包内
 *   （断言逐字未动；import 改包内相对路径）。
 * 覆盖：候选排序 / 写范围前缀重叠 / 三道过滤（依赖未满足、前缀重叠、软预留各一例，SPEC 验收点名）/
 *   selectPullCandidates 的票面提示优先 / 标题推导 / 副本口径。
 */

import {
  isInFlightTask,
  pullCandidateContextOf,
  pullCandidateExclusion,
  pullTaskTitle,
  pullWriteScopesOverlap,
  rankPullTasks,
  selectPullCandidates,
  type PullCandidateContext,
  type PullCandidateSelection,
} from '../src/pull-claim';
import { isPullTask } from '../src/pull-task';
import { createQueuedTask } from '../src/task-machine';
import {
  DEFAULT_INSTANCE_ID,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type MissionView,
  type TaskDeliveryContract,
  type TaskStatus,
} from '../src/types';
import type { WakeTicketHold } from '../src/wake-ticket';
import { DEFAULT_WIRING_SCOPE_PATHS } from '../src/wiring-scope';

const NOW = 5_000_000;

/** 造一条 pull 任务（缺省 queued，带一级标题的 prompt）。 */
function pullTask(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return createQueuedTask({
    id,
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 标题 ${id}\n\n正文`,
    createdAt: 1_000,
    source: 'pull',
    pipeline: { stage: 'queued', attempts: 0 },
    ...patch,
  });
}

/** 把任务摆到指定相位（在办任务的 startedAt / 认领记录按真实迁移的形状补齐）。 */
function atStatus(task: CharacterTask, status: TaskStatus): CharacterTask {
  if (status === 'running') {
    return {
      ...task,
      status,
      startedAt: 2_000,
      claim: { workerId: 'worker-other', epoch: 1, claimedAt: 2_000, leaseUntil: NOW + 60_000 },
      pipeline: { stage: 'implementing', attempts: 1 },
    };
  }
  if (status === 'awaiting_approval') return { ...task, status, startedAt: 2_000, plan: '计划' };
  if (status === 'queued') return { ...task, status };
  return { ...task, status, startedAt: 2_000, endedAt: 3_000, output: '结果' };
}

/** 带写范围合同的任务补丁。 */
function scope(allowedPaths: string[], forbiddenPaths: string[] = []): Partial<CharacterTask> {
  return {
    workspace: {
      baseRef: 'origin/master',
      delivery: { allowedPaths, forbiddenPaths, verificationCommands: ['npm test'] },
    },
  };
}

function contract(allowedPaths: string[], forbiddenPaths: string[] = []): TaskDeliveryContract {
  return { allowedPaths, forbiddenPaths, verificationCommands: ['true'] };
}

function mission(id: string, patch: Partial<MissionView> = {}): MissionView {
  return { id, title: id, phase: 'pending', unitIds: [], createdAt: 1, ...patch };
}

function hold(taskId: string, heldFor: string, holdUntil = NOW + 30_000): [string, WakeTicketHold] {
  return [taskId, { taskId, heldFor, holdUntil }];
}

function context(patch: Partial<PullCandidateContext> = {}): PullCandidateContext {
  return { tasks: [], now: NOW, ...patch };
}

describe('isPullTask / isInFlightTask', () => {
  test('没有 source 的旧任务 = 派单式；source = pull 才是拉取式', () => {
    expect(isPullTask({ source: 'pull' })).toBe(true);
    expect(isPullTask({ source: 'push' })).toBe(false);
    expect(isPullTask({})).toBe(false);
  });

  test('在办 = running 或 awaiting_approval；排队与终态都不算', () => {
    expect(isInFlightTask({ status: 'running' })).toBe(true);
    expect(isInFlightTask({ status: 'awaiting_approval' })).toBe(true);
    for (const status of ['queued', 'completed', 'failed', 'cancelled'] as const) {
      expect(isInFlightTask({ status })).toBe(false);
    }
  });
});

describe('候选排序 rankPullTasks：（priority P0→P3，createdAt，id）', () => {
  test('只收 queued 且 source = pull 的任务', () => {
    const queuedPull = pullTask('task_pull');
    const pushQueued = createQueuedTask({ id: 'task_push', characterId: 'ch-1', prompt: '派单', createdAt: 1 });
    const runningPull = atStatus(pullTask('task_running'), 'running');
    const donePull = atStatus(pullTask('task_done'), 'completed');
    expect(rankPullTasks([pushQueued, runningPull, donePull, queuedPull]).map((task) => task.id)).toEqual([
      'task_pull',
    ]);
  });

  test('P0 → P1 → 没给（按 P2）→ P3；同一优先级按入队时间，再按 id', () => {
    const p3 = pullTask('task_p3', { priority: 'P3', createdAt: 1 });
    const p0 = pullTask('task_p0', { priority: 'P0', createdAt: 900 });
    const p1 = pullTask('task_p1', { priority: 'P1', createdAt: 800 });
    const unset = pullTask('task_unset', { createdAt: 700 });
    const p2 = pullTask('task_p2', { priority: 'P2', createdAt: 600 });
    const p2Late = pullTask('task_p2_late', { priority: 'P2', createdAt: 650 });
    const tieB = pullTask('task_tie_b', { priority: 'P0', createdAt: 900 });
    const tieA = pullTask('task_tie_a', { priority: 'P0', createdAt: 900 });
    expect(
      rankPullTasks([p3, p2Late, unset, p2, p1, tieB, p0, tieA]).map((task) => task.id)
    ).toEqual([
      'task_p0', // P0：同createdAt 按 id
      'task_tie_a',
      'task_tie_b',
      'task_p1',
      'task_p2', // P2：没给优先级的与显式 P2 同档，按入队时间
      'task_p2_late',
      'task_unset',
      'task_p3',
    ]);
  });

  test('不改入参数组的次序', () => {
    const later = pullTask('task_later', { createdAt: 200 });
    const earlier = pullTask('task_earlier', { createdAt: 100 });
    const input = [later, earlier];
    rankPullTasks(input);
    expect(input[0]).toBe(later);
  });
});

describe('写范围前缀重叠 pullWriteScopesOverlap（DESIGN §9.1）', () => {
  test('相同 / 一侧包含另一侧 ⇒ 重叠（两个方向都算）', () => {
    expect(pullWriteScopesOverlap(contract(['src/app']), contract(['src/app']))).toBe(true);
    // 对方范围大、这一侧范围小
    expect(pullWriteScopesOverlap(contract(['src/app/services/x.ts']), contract(['src/app']))).toBe(true);
    // 这一侧范围大、对方范围小（只审一边会漏掉这一种）
    expect(pullWriteScopesOverlap(contract(['src/app']), contract(['src/app/services/x.ts']))).toBe(true);
    // 多条路径里只要有一条撞上就算
    expect(
      pullWriteScopesOverlap(contract(['docs', 'README.md']), contract(['docs/guide', 'scripts']))
    ).toBe(true);
  });

  test('按路径段比：兄弟目录 / 同名前缀的不同目录 / 不同文件 ⇒ 不重叠', () => {
    expect(pullWriteScopesOverlap(contract(['src/app']), contract(['src/appx']))).toBe(false);
    expect(pullWriteScopesOverlap(contract(['src/app']), contract(['src/hud']))).toBe(false);
    expect(pullWriteScopesOverlap(contract(['a.ts']), contract(['b.ts']))).toBe(false);
  });

  test('禁区先把范围切掉：对方禁写的目录恰好是这一侧唯一能写的地方 ⇒ 不重叠', () => {
    const holder = contract(['src'], ['src/gen']);
    expect(pullWriteScopesOverlap(contract(['src/gen']), holder)).toBe(false);
    expect(pullWriteScopesOverlap(contract(['src/gen/a.ts']), holder)).toBe(false);
    // 禁区之外仍然重叠
    expect(pullWriteScopesOverlap(contract(['src/gen', 'src/core']), holder)).toBe(true);
  });

  test('路径归一：允许写在合同里的写法与交付门禁同一个归一（尾斜杠 / 首尾空白）', () => {
    expect(pullWriteScopesOverlap(contract([' src/app/ ']), contract(['src/app/a.ts']))).toBe(true);
  });

  test('组合根接线缺省白名单是**共享授权**：不参与排他判定（否则所有任务互相排除，队列瘫掉）', () => {
    const wiring = [...DEFAULT_WIRING_SCOPE_PATHS];
    // 两份显式范围互不相干、只共享同一份接线缺省 ⇒ 不算重叠（认领面不会全量排除）。
    expect(pullWriteScopesOverlap(contract(['src/app'], wiring), contract(['src/hud'], wiring))).toBe(false);
    // 显式范围真的撞上时照旧排他（排他判定本身没被放松）。
    expect(pullWriteScopesOverlap(contract(['src/app'], wiring), contract(['src/app/services'], wiring))).toBe(true);
    // 合同的写范围只有缺省条目 ⇒ 没有排他范围 ⇒ 不排他。
    expect(pullWriteScopesOverlap(contract(wiring), contract(['src/hud'], wiring))).toBe(false);
  });

  test('归一失败（绝对路径 / .. / 空 allowedPaths）⇒ 说不清边界，保守按重叠算', () => {
    expect(pullWriteScopesOverlap(contract(['/etc']), contract(['src']))).toBe(true);
    expect(pullWriteScopesOverlap(contract(['src', '../x']), contract(['src']))).toBe(true);
    expect(pullWriteScopesOverlap(contract([]), contract(['src']))).toBe(true);
  });
});

describe('三道过滤 pullCandidateExclusion', () => {
  test('【依赖未满足】任务挂的编组任务还有没完成的前置 ⇒ dependency_unmet；前置完成 ⇒ 可领', () => {
    const child = mission('mission_child', { dependsOn: ['mission_parent'] });
    const task = pullTask('task_child', { missionId: 'mission_child' });
    const blocked = pullCandidateExclusion(task, context({ missions: [child, mission('mission_parent', { phase: 'running' })] }));
    expect(blocked).toBe('dependency_unmet');

    const open = pullCandidateExclusion(task, context({ missions: [child, mission('mission_parent', { phase: 'done' })] }));
    expect(open).toBeNull();
  });

  test('【依赖】编组任务不在名册里 = 没有依赖信息，不拦；没挂编组任务的任务不看依赖', () => {
    const task = pullTask('task_child', { missionId: 'mission_gone' });
    expect(pullCandidateExclusion(task, context({ missions: [] }))).toBeNull();
    expect(pullCandidateExclusion(pullTask('task_plain'), context({ missions: [mission('m', { dependsOn: ['x'] })] }))).toBeNull();
  });

  test('【前缀重叠】候选的 allowedPaths 与在办任务的 allowedPaths 重叠 ⇒ scope_conflict；不重叠的可领', () => {
    const inFlight = atStatus(pullTask('task_running', scope(['src/app'])), 'running');
    const overlapping = pullTask('task_over', scope(['src/app/services/x.ts']));
    const separate = pullTask('task_separate', scope(['docs']));
    expect(pullCandidateExclusion(overlapping, context({ tasks: [inFlight, overlapping] }))).toBe('scope_conflict');
    expect(pullCandidateExclusion(separate, context({ tasks: [inFlight, separate] }))).toBeNull();
  });

  test('【前缀重叠】只有**在办**任务算数：排队里的、已终态的不拦；在办的派单式任务照样拦', () => {
    const candidate = pullTask('task_over', scope(['src/app']));
    const queuedSibling = pullTask('task_sibling', scope(['src/app']));
    const done = atStatus(pullTask('task_done', scope(['src/app'])), 'completed');
    const failed = atStatus(pullTask('task_failed', scope(['src/app'])), 'failed');
    const cancelled = atStatus(pullTask('task_cancelled', scope(['src/app'])), 'cancelled');
    expect(
      pullCandidateExclusion(candidate, context({ tasks: [candidate, queuedSibling, done, failed, cancelled] }))
    ).toBeNull();

    // 派单式（push）任务带着写范围合同在办 —— 互斥不分来源。
    const pushRunning: CharacterTask = {
      ...createQueuedTask({ id: 'task_push', characterId: 'ch-1', prompt: '派单', createdAt: 1, ...scope(['src']) }),
      status: 'running',
      startedAt: 2,
    };
    expect(pullCandidateExclusion(candidate, context({ tasks: [candidate, pushRunning] }))).toBe('scope_conflict');

    // 审批挂起也算在办（任务没结束，worktree 还在）。
    const awaiting = atStatus(pullTask('task_awaiting', scope(['src'])), 'awaiting_approval');
    expect(pullCandidateExclusion(candidate, context({ tasks: [candidate, awaiting] }))).toBe('scope_conflict');
  });

  test('【前缀重叠】租约已过期的在办 pull 任务仍然拦（旧 worker 可能还在写）；没有写范围合同的在办任务不参与比较', () => {
    const candidate = pullTask('task_over', scope(['src/app']));
    const expired: CharacterTask = {
      ...atStatus(pullTask('task_expired', scope(['src'])), 'running'),
      claim: { workerId: 'worker-old', epoch: 2, claimedAt: 2_000, leaseUntil: NOW - 1, expiredAt: NOW - 1 },
    };
    expect(pullCandidateExclusion(candidate, context({ tasks: [candidate, expired] }))).toBe('scope_conflict');

    const noContract = atStatus(pullTask('task_no_contract'), 'running');
    expect(pullCandidateExclusion(candidate, context({ tasks: [candidate, noContract] }))).toBeNull();
  });

  test('【软预留】别的 worker 的票占着这条任务且没过期 ⇒ held_for_other；留给本 worker 的不拦', () => {
    const task = pullTask('task_first');
    const holds = new Map([hold('task_first', 'worker-a')]);
    expect(pullCandidateExclusion(task, context({ tasks: [task], holds, workerId: 'worker-b' }))).toBe(
      'held_for_other'
    );
    expect(pullCandidateExclusion(task, context({ tasks: [task], holds, workerId: 'worker-a' }))).toBeNull();
  });

  test('【软预留】过了 90 秒自动失效；没有身份（只看候选）时任何软预留都拦', () => {
    const task = pullTask('task_first');
    expect(
      pullCandidateExclusion(task, context({ tasks: [task], workerId: 'worker-b', holds: new Map([hold('task_first', 'worker-a', NOW)]) }))
    ).toBeNull();
    expect(pullCandidateExclusion(task, context({ tasks: [task], holds: new Map([hold('task_first', 'worker-a')]) }))).toBe(
      'held_for_other'
    );
  });

  test('多个原因同时命中 ⇒ 按依赖 → 互斥 → 软预留的先后报第一个', () => {
    const child = mission('mission_child', { dependsOn: ['mission_parent'] });
    const task = pullTask('task_child', { missionId: 'mission_child', ...scope(['src']) });
    const inFlight = atStatus(pullTask('task_running', scope(['src'])), 'running');
    const parentRunning = mission('mission_parent', { phase: 'running' });
    const parentDone = mission('mission_parent', { phase: 'done' });
    const base = {
      workerId: 'worker-b',
      holds: new Map([hold('task_child', 'worker-a')]),
    };

    expect(
      pullCandidateExclusion(task, context({ ...base, tasks: [task, inFlight], missions: [child, parentRunning] }))
    ).toBe('dependency_unmet');
    expect(
      pullCandidateExclusion(task, context({ ...base, tasks: [task, inFlight], missions: [child, parentDone] }))
    ).toBe('scope_conflict');
    expect(pullCandidateExclusion(task, context({ ...base, tasks: [task], missions: [child, parentDone] }))).toBe(
      'held_for_other'
    );
  });
});

describe('selectPullCandidates：候选、排除原因与票面提示', () => {
  test('候选 = queued 且 pull；排除的带原因；非 pull / 非排队的任务两边都不出现', () => {
    const p1 = pullTask('task_p1', { priority: 'P1', createdAt: 20 });
    const p0 = pullTask('task_p0', { priority: 'P0', createdAt: 10 });
    const held = pullTask('task_held');
    const overlapping = pullTask('task_over', scope(['src']));
    const inFlight = atStatus(pullTask('task_running', scope(['src'])), 'running');
    const pushQueued = createQueuedTask({ id: 'task_push', characterId: 'ch-1', prompt: '派单', createdAt: 1 });
    const done = atStatus(pullTask('task_done'), 'completed');

    const selection = selectPullCandidates(
      context({ tasks: [p1, held, done, pushQueued, overlapping, p0, inFlight], workerId: 'worker-b', holds: new Map([hold('task_held', 'worker-a')]) }),
    );
    expect(selection.candidates.map((task) => task.id)).toEqual(['task_p0', 'task_p1']);
    expect(selection.excluded).toEqual([
      { taskId: 'task_held', reason: 'held_for_other' },
      { taskId: 'task_over', reason: 'scope_conflict' },
    ]);
  });

  test('票面提示（首选 + 备选）排在最前，次序照票面；其余候选按排名接在后面；重复提示只算一次', () => {
    const a = pullTask('task_a', { priority: 'P0', createdAt: 1 });
    const b = pullTask('task_b', { priority: 'P1', createdAt: 2 });
    const c = pullTask('task_c', { priority: 'P2', createdAt: 3 });
    const selection = selectPullCandidates(context({ tasks: [c, b, a] }), ['task_c', 'task_b', 'task_c', 'task_missing']);
    expect(selection.candidates.map((task) => task.id)).toEqual(['task_c', 'task_b', 'task_a']);
  });

  test('提示的任务此刻被排除 ⇒ 它不进候选（排除原因照常列出）', () => {
    const held = pullTask('task_held');
    const other = pullTask('task_other', { createdAt: 9 });
    const selection = selectPullCandidates(
      context({ tasks: [held, other], workerId: 'worker-b', holds: new Map([hold('task_held', 'worker-a')]) }),
      ['task_held'],
    );
    expect(selection.candidates.map((task) => task.id)).toEqual(['task_other']);
    expect(selection.excluded).toEqual([{ taskId: 'task_held', reason: 'held_for_other' }]);
  });

  test('空的：没有任务 ⇒ 候选与排除都是空', () => {
    expect(selectPullCandidates(context())).toEqual({ candidates: [], excluded: [] });
  });
});

describe('pullTaskTitle：与任务看板同一份推导', () => {
  test('首行一级标题被剥成短标题；没有标题的取第一条非空行', () => {
    expect(pullTaskTitle({ prompt: '# 修登录态过期\n\n正文……' })).toBe('修登录态过期');
    expect(pullTaskTitle({ prompt: '\n\n  把文档补齐。后续再说  \n正文' })).toBe('把文档补齐');
    expect(pullTaskTitle({ prompt: '   ' })).toBe('');
  });
});

describe('pullCandidateContextOf：只看当前副本', () => {
  test('任务与编组任务都按活跃副本过滤；归属缺省的任务归默认沙盒；参数原样带上', () => {
    const inSandbox = pullTask('task_sandbox');
    const elsewhere = pullTask('task_other', { instanceId: 'wsp_other' });
    const ctx = pullCandidateContextOf(
      {
        tasks: [inSandbox, elsewhere],
        missions: [mission('mission_sandbox'), mission('mission_other', { instanceId: 'wsp_other' })],
        activeInstanceId: DEFAULT_INSTANCE_ID,
      },
      { now: NOW, workerId: 'worker-a', holds: new Map() },
    );
    expect(ctx.tasks.map((task) => task.id)).toEqual(['task_sandbox']);
    expect(ctx.missions?.map((item) => item.id)).toEqual(['mission_sandbox']);
    expect(ctx.now).toBe(NOW);
    expect(ctx.workerId).toBe('worker-a');
    expect(ctx.holds?.size).toBe(0);

    const other = pullCandidateContextOf({ tasks: [inSandbox, elsewhere], activeInstanceId: 'wsp_other' }, { now: NOW });
    expect(other.tasks.map((task) => task.id)).toEqual(['task_other']);
    expect(other.workerId).toBeUndefined();
    expect(other.holds).toBeUndefined();
  });
});

// ============================================================================
// 编组钉死名单（units_pinned）：认领资格判定（@since task_1797867063521_64）
// 契约三态：名单外 worker ⇒ 拒（独立通道，不进 excluded 的三值词表）；
//   名单内 worker（id / 名字 / 外部会话 id 三认法）⇒ 放行；无钉死 ⇒ 按池序不变（零回归）。
// ============================================================================

/** 钉死测试用的角色 / 单位名册（两角色，各自带一种认法字段都齐的最小形状）。 */
const PINNED_ROSTER = {
  characters: [
    { id: 'char_dsh', name: 'DSH', externalSessionId: 'sess_dsh', instanceId: DEFAULT_INSTANCE_ID },
    { id: 'char_kimi', name: 'Kimi', externalSessionId: 'sess_kimi', instanceId: DEFAULT_INSTANCE_ID },
  ],
  units: [
    { id: 'unit_dsh', characterId: 'char_dsh', instanceId: DEFAULT_INSTANCE_ID },
    { id: 'unit_kimi', characterId: 'char_kimi', instanceId: DEFAULT_INSTANCE_ID },
  ],
};

/** 钉死给 DSH 的编组（unitIds 非空 = 钉死名单）。 */
function pinnedMission(id = 'mission_pinned'): MissionView {
  return mission(id, { unitIds: ['unit_dsh'] });
}

describe('编组钉死名单：认领资格判定', () => {
  test('钉死任务被名单外 worker 认领 ⇒ 不进候选、不进 excluded，进 unitsPinnedOut（带人话 detail）', () => {
    const task = pullTask('task_pinned', { missionId: 'mission_pinned' });
    const selection = selectPullCandidates(
      context({
        tasks: [task],
        missions: [pinnedMission()],
        characters: PINNED_ROSTER.characters,
        units: PINNED_ROSTER.units,
        workerId: 'char_kimi',
      }),
    );
    expect(selection.candidates).toEqual([]);
    // 三值穷举词表不扩 —— 钉死不进 excluded（match.ts / pump.ts 按穷举消费，多一个值 = 破环）
    expect(selection.excluded).toEqual([]);
    expect(selection.unitsPinnedOut).toHaveLength(1);
    expect(selection.unitsPinnedOut?.[0]?.taskId).toBe('task_pinned');
    expect(selection.unitsPinnedOut?.[0]?.reason).toBe('units_pinned');
    // 人话 detail：钉的是谁（角色名）+ 来的是谁（workerId 与角色）
    expect(selection.unitsPinnedOut?.[0]?.detail).toContain('DSH');
    expect(selection.unitsPinnedOut?.[0]?.detail).toContain('char_kimi');
  });

  test('钉死任务被名单内 worker（id / 名字 / 外部会话 id 三认法各一）认领 ⇒ 放行进候选', () => {
    const task = pullTask('task_pinned', { missionId: 'mission_pinned' });
    for (const workerId of ['char_dsh', 'DSH', 'sess_dsh']) {
      const selection = selectPullCandidates(
        context({
          tasks: [task],
          missions: [pinnedMission()],
          characters: PINNED_ROSTER.characters,
          units: PINNED_ROSTER.units,
          workerId,
        }),
      );
      expect(selection.candidates.map((item) => item.id)).toEqual(['task_pinned']);
      // 名单内放行 ⇒ 通道为空 ⇒ 键缺省（回执形状与旧路径逐字一致）
      expect(selection.unitsPinnedOut).toBeUndefined();
      expect(selection.excluded).toEqual([]);
    }
  });

  test('无钉死 / 证据不足 ⇒ 按池序不变、unitsPinnedOut 恒空（零回归）', () => {
    const a = pullTask('task_a', { createdAt: 1_001 });
    const pinned = pullTask('task_b', { missionId: 'mission_pinned', createdAt: 1_002 });
    const pinnedWithRoster = context({
      tasks: [a, pinned],
      missions: [pinnedMission()],
      characters: PINNED_ROSTER.characters,
      units: PINNED_ROSTER.units,
    });
    // 没挂编组、编组空名单：没钉死，谁都能领
    const free = pullTask('task_free', { missionId: 'mission_free', createdAt: 1_003 });
    expect(
      selectPullCandidates(context({ tasks: [a, free], missions: [mission('mission_free')], workerId: 'char_kimi' })).candidates.map(
        (task) => task.id,
      ),
    ).toEqual(['task_a', 'task_free']);
    // 挂了钉死编组但没给名册 ⇒ 闸不启用（认不出人就不拦 —— 不误伤既有认领）
    expect(selectPullCandidates(context({ tasks: [a, pinned], missions: [pinnedMission()], workerId: 'char_kimi' })).candidates.map((task) => task.id)).toEqual([
      'task_a',
      'task_b',
    ]);
    // 没给 workerId（候选列举面）⇒ 不比
    expect(selectPullCandidates(pinnedWithRoster).candidates.map((task) => task.id)).toEqual(['task_a', 'task_b']);
    // workerId 认不上任何角色（泵并发位形状 `<runtime>+<model>#<n>`）⇒ 不比
    expect(
      selectPullCandidates({ ...pinnedWithRoster, workerId: 'openclaw+kimi#0' }).candidates.map((task) => task.id),
    ).toEqual(['task_a', 'task_b']);
    // 名单里的 unit 在单位名册对不上角色（roster 缺 units）⇒ 无法确证 ⇒ 不拦
    expect(
      selectPullCandidates({ ...pinnedWithRoster, workerId: 'char_kimi', units: undefined }).candidates.map(
        (task) => task.id,
      ),
    ).toEqual(['task_a', 'task_b']);
    // unitsPinnedOut 是可选通道，仅非空时出现：无钉死的回执形状逐字不变（零回归面）
    const legacy: PullCandidateSelection = { candidates: [], excluded: [] };
    expect(legacy.unitsPinnedOut).toBeUndefined();
    expect(selectPullCandidates(context({ tasks: [a], missions: [pinnedMission()], workerId: 'char_kimi' }))).toEqual({
      candidates: [a],
      excluded: [],
    });
  });

  test('钉死闸前置不改既有三道过滤：闸放行（名单内 worker）后 dependency_unmet / scope_conflict / held_for_other 照拦', () => {
    const task = pullTask('task_pinned', { missionId: 'mission_pinned' });
    // dependency_unmet：钉死编组自身挂着未满足的依赖（名单内 worker 也照拦）
    const parent = mission('mission_parent', { phase: 'pending' });
    const pinnedChild = { ...pinnedMission('mission_pinned_child'), dependsOn: ['mission_parent'] };
    const roster = {
      characters: PINNED_ROSTER.characters,
      units: PINNED_ROSTER.units,
      workerId: 'char_dsh',
    };
    const depUnmet = selectPullCandidates(
      context({ tasks: [pullTask('task_dep', { missionId: 'mission_pinned_child' })], missions: [pinnedChild, parent], ...roster }),
    );
    expect(depUnmet.unitsPinnedOut).toBeUndefined();
    expect(depUnmet.excluded.map((item) => item.taskId)).toEqual(['task_dep']);
    expect(depUnmet.excluded[0]?.reason).toBe('dependency_unmet');
    // scope_conflict：钉死放行后与在办任务写范围前缀重叠照拦（干净钉死编组，不带 dependsOn）
    const runner = atStatus(pullTask('task_run', scope(['src/stratix-gateway'])), 'running');
    const conflicting = pullTask('task_conflict', {
      missionId: 'mission_pinned',
      ...scope(['src/stratix-gateway/mcp']),
    });
    const scopeClash = selectPullCandidates(
      context({ tasks: [conflicting, runner], missions: [pinnedMission()], ...roster }),
    );
    expect(scopeClash.excluded.find((item) => item.taskId === 'task_conflict')?.reason).toBe('scope_conflict');
    // held_for_other：钉死放行后软预留照拦
    const held = selectPullCandidates(
      context({
        tasks: [task],
        missions: [pinnedMission()],
        ...roster,
        holds: new Map([hold('task_pinned', 'worker-other')]),
      }),
    );
    expect(held.excluded[0]?.reason).toBe('held_for_other');
  });
});

describe('pullCandidateContextOf 透传名册（钉死闸的数据面）', () => {
  test('characters / units 照副本口径过滤并进 context；不给名册 ⇒ 缺省空数组（闸自动不启用）', () => {
    const ctx = pullCandidateContextOf(
      {
        tasks: [],
        missions: [],
        characters: [
          { id: 'char_in', name: 'A', instanceId: DEFAULT_INSTANCE_ID },
          { id: 'char_out', name: 'B', instanceId: 'wsp_other' },
        ],
        units: [
          { id: 'unit_in', characterId: 'char_in', instanceId: DEFAULT_INSTANCE_ID },
          { id: 'unit_out', characterId: 'char_out', instanceId: 'wsp_other' },
        ],
        activeInstanceId: DEFAULT_INSTANCE_ID,
      },
      { now: NOW, workerId: 'char_in' },
    );
    expect(ctx.characters?.map((character) => character.id)).toEqual(['char_in']);
    expect(ctx.units?.map((unit) => unit.id)).toEqual(['unit_in']);

    const bare = pullCandidateContextOf({ tasks: [], activeInstanceId: null }, { now: NOW });
    expect(bare.characters).toEqual([]);
    expect(bare.units).toEqual([]);
  });

  test('泵面形状（state 不带 characters/units）⇒ 即便带 workerId 也不启用钉死闸（派单面零回归）', () => {
    const task = pullTask('task_pinned', { missionId: 'mission_pinned' });
    // PumpState 只带 tasks / missions（结构化兼容 —— 不带名册字段照样能传进来）
    const pumpState = { tasks: [task], missions: [pinnedMission()], activeInstanceId: null };
    const scope = pullCandidateContextOf(pumpState, { now: NOW, workerId: 'char_kimi' });
    const selection = selectPullCandidates(scope);
    expect(selection.candidates.map((item) => item.id)).toEqual(['task_pinned']);
    expect(selection.unitsPinnedOut).toBeUndefined();
  });
});
