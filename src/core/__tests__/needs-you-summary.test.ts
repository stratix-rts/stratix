/**
 * 单测：**「需要你」收件箱 S1 —— core 纯模块 buildNeedsYouSummary**（@since task_1796774501137_4）。
 *
 * 权威依据：设计文档 E-needs-you-inbox.md（P0，编组任务 mission_1796770596007_7 的 S1 切片）。
 *
 * 覆盖合同 §3 的八条：形状 / 排序 / 去重 / 截断与计数 / 过滤 / blockedKind 映射表 / 空输入 / 被依赖挡住的编组；
 *   外加四条守门：可选键缺省不出现、since 不编造、缺实体 id 不入列、缺省时钟。
 * 纯函数 + 注入时钟（now）：不碰 store、DOM、文件；只经模块出口 `../needs-you` 取 API。
 */

import {
  buildNeedsYouSummary,
  NEEDS_YOU_MAX_ITEMS,
  NEEDS_YOU_WINDOW_BY_KIND,
  type NeedsYouBlockedKind,
  type NeedsYouInput,
  type NeedsYouItem,
  type NeedsYouMissionInput,
  type NeedsYouRequirementGateInput,
  type NeedsYouSummary,
  type NeedsYouTaskInput,
} from '../needs-you';
import type { CharacterTask, MissionView } from '../types';

// ============================================================================
// 类型级断言（只在编译期生效）：真实实体可以原样当入参传 —— S2 不必逐字段照抄。
// ============================================================================

const realTaskFits: NeedsYouTaskInput = {} as CharacterTask;
const realMissionFits: NeedsYouMissionInput = {} as MissionView;
void realTaskFits;
void realMissionFits;

// ============================================================================
// 夹具
// ============================================================================

/** 注入的「现在」。 */
const NOW = 1_700_000_000_000;
const SECOND = 1_000;

/** 五类计数全 0 的形状（键齐全，缺省也是 0 而不是没有键）。 */
const EMPTY_COUNTS = { task_approval: 0, mission_confirm: 0, requirement_gate: 0, eval_loop: 0, atlas_block: 0, task_question: 0, unmerged_delivery: 0 };

function idsOf(summary: NeedsYouSummary): string[] {
  return summary.items.map((item) => item.id);
}

function itemOf(summary: NeedsYouSummary, id: string): NeedsYouItem {
  const item = summary.items.find((candidate) => candidate.id === id);
  if (item === undefined) throw new Error(`summary 里没有 ${id}；实得：${idsOf(summary).join(', ')}`);
  return item;
}

/** 一条已等待 waitingMs 毫秒的 pending 编组。 */
function pendingMission(id: string, waitingMs: number, patch: Partial<NeedsYouMissionInput> = {}): NeedsYouMissionInput {
  return { id, phase: 'pending', title: `编组 ${id}`, createdAt: NOW - waitingMs, ...patch };
}

/** 一条待批准的任务。 */
function awaitingTask(id: string, patch: Partial<NeedsYouTaskInput> = {}): NeedsYouTaskInput {
  return { id, status: 'awaiting_approval', ...patch };
}

// ============================================================================
// 1. 形状
// ============================================================================

describe('1. 形状：五类输入各一条', () => {
  const summary = buildNeedsYouSummary({
    tasks: [{ id: 't-1', status: 'awaiting_approval', characterId: 'char_a', title: '写登录页', missionId: 'm-9', since: NOW - 60 * SECOND }],
    missions: [{ id: 'm-2', phase: 'pending', title: '侦察北门', createdAt: NOW - 120 * SECOND }],
    requirementGates: [
      {
        missionId: 'm-3',
        kind: 'requirement-clarify',
        status: 'awaiting_answers',
        questions: ['登录用哪种方式？', '要不要记住我？'],
        since: NOW - 180 * SECOND,
      },
    ],
    evalLoops: [{ id: 'loop-1', status: 'needs_driver', title: '自循环 A', instanceId: 'inst_1', taskId: 'task-loop-1', driverId: 'copilot-a', since: NOW - 240 * SECOND }],
    atlasSegments: [{ id: 'seg-1', title: 'Atlas 第一段', detail: '前段没收尾', since: NOW - 300 * SECOND }],
    now: NOW,
  });

  test('五条都在，按等待时长降序', () => {
    expect(idsOf(summary)).toStrictEqual([
      'atlas_block:seg-1',
      'eval_loop:loop-1',
      'requirement_gate:m-3:requirement-clarify',
      'mission_confirm:m-2',
      'task_approval:t-1',
    ]);
  });

  test('task_approval：waitingMs = now − since', () => {
    expect(itemOf(summary, 'task_approval:t-1')).toStrictEqual({
      id: 'task_approval:t-1',
      kind: 'task_approval',
      blockedKind: 'approval',
      title: '写登录页',
      characterId: 'char_a',
      missionId: 'm-9',
      taskId: 't-1',
      since: NOW - 60 * SECOND,
      waitingMs: 60 * SECOND,
      ageUnknown: false,
      action: { tool: 'task.approve', args: { task_id: 't-1' } },
      detail: '计划待批准：批准走 task.approve，驳回走 task.reject',
    });
  });

  test('mission_confirm：since 取 createdAt', () => {
    expect(itemOf(summary, 'mission_confirm:m-2')).toStrictEqual({
      id: 'mission_confirm:m-2',
      kind: 'mission_confirm',
      blockedKind: 'decision',
      title: '侦察北门',
      missionId: 'm-2',
      since: NOW - 120 * SECOND,
      waitingMs: 120 * SECOND,
      ageUnknown: false,
      action: { tool: 'stratix_mission_confirm', args: { mission_id: 'm-2' } },
      detail: '待确认开工：确认或拒绝走 stratix_mission_confirm',
    });
  });

  test('requirement_gate：detail 写清哪种门、几个问题待答', () => {
    expect(itemOf(summary, 'requirement_gate:m-3:requirement-clarify')).toStrictEqual({
      id: 'requirement_gate:m-3:requirement-clarify',
      kind: 'requirement_gate',
      blockedKind: 'question',
      title: '需求澄清门（m-3）',
      missionId: 'm-3',
      since: NOW - 180 * SECOND,
      waitingMs: 180 * SECOND,
      ageUnknown: false,
      action: { tool: 'stratix_mission_status', args: { mission_id: 'm-3' } },
      detail: '需求澄清门等回答：2 个问题待答：登录用哪种方式？、要不要记住我？',
    });
  });

  test('eval_loop（needs_driver）：action 指向副驾确认工具，带任务 id 与副驾 id', () => {
    expect(itemOf(summary, 'eval_loop:loop-1')).toStrictEqual({
      id: 'eval_loop:loop-1',
      kind: 'eval_loop',
      blockedKind: 'decision',
      title: '自循环 A',
      since: NOW - 240 * SECOND,
      waitingMs: 240 * SECOND,
      ageUnknown: false,
      action: { tool: 'stratix_eval_confirm', args: { task_id: 'task-loop-1', driver_id: 'copilot-a' } },
      detail: '自循环等副驾处理（needs_driver）：走 stratix_eval_confirm 给裁决',
    });
  });

  test('atlas_block：没有 characterId / missionId / taskId 这些键', () => {
    expect(itemOf(summary, 'atlas_block:seg-1')).toStrictEqual({
      id: 'atlas_block:seg-1',
      kind: 'atlas_block',
      blockedKind: 'decision',
      title: 'Atlas 第一段',
      since: NOW - 300 * SECOND,
      waitingMs: 300 * SECOND,
      ageUnknown: false,
      action: { tool: 'stratix_copilot_status', args: {} },
      detail: '前段没收尾',
    });
  });

  test('summary 一层：counts 五类各 1、oldestWaitingMs 取最大、generatedAt = now', () => {
    expect(summary.counts).toStrictEqual({ ...EMPTY_COUNTS, task_approval: 1, mission_confirm: 1, requirement_gate: 1, eval_loop: 1, atlas_block: 1, task_question: 0 });
    expect(summary.oldestWaitingMs).toBe(300 * SECOND);
    expect(summary.generatedAt).toBe(NOW);
  });
});

// ============================================================================
// 2. 排序
// ============================================================================

describe('2. 排序', () => {
  test('三条已知 since（久 / 中 / 短）+ 一条 ageUnknown ⇒ 久、中、短、未知', () => {
    const summary = buildNeedsYouSummary({
      // 输入顺序故意不是答案顺序。
      missions: [pendingMission('m-mid', 100 * SECOND), pendingMission('m-old', 300 * SECOND), pendingMission('m-new', 10 * SECOND)],
      tasks: [awaitingTask('t-unknown')],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual([
      'mission_confirm:m-old',
      'mission_confirm:m-mid',
      'mission_confirm:m-new',
      'task_approval:t-unknown',
    ]);
    expect(itemOf(summary, 'task_approval:t-unknown')).toMatchObject({ since: null, waitingMs: null, ageUnknown: true });
  });

  test('同为未知时按 id 字典序；已知组等待时长相同时也按 id 字典序（都与输入顺序无关）', () => {
    const summary = buildNeedsYouSummary({
      tasks: [awaitingTask('t-b'), awaitingTask('t-a')],
      atlasSegments: [{ id: 'seg-z' }, { id: 'seg-a' }],
      missions: [pendingMission('m-b', 50 * SECOND), pendingMission('m-a', 50 * SECOND)],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual([
      'mission_confirm:m-a',
      'mission_confirm:m-b',
      'atlas_block:seg-a',
      'atlas_block:seg-z',
      'task_approval:t-a',
      'task_approval:t-b',
    ]);
  });
});

// ============================================================================
// 3. 去重
// ============================================================================

describe('3. 去重：重复 id 只留一条', () => {
  test('同一 task_approval:<id> 出现两次（since 一早一晚）⇒ 只留一条且 since 取早的', () => {
    const summary = buildNeedsYouSummary({
      tasks: [awaitingTask('t-dup', { since: NOW - 1 * SECOND }), awaitingTask('t-dup', { since: NOW - 9 * SECOND })],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual(['task_approval:t-dup']);
    expect(itemOf(summary, 'task_approval:t-dup')).toMatchObject({
      since: NOW - 9 * SECOND,
      waitingMs: 9 * SECOND,
      ageUnknown: false,
    });
    expect(summary.counts.task_approval).toBe(1);
  });

  test('先到的 since 反而更晚：since 仍取早的，detail 取先到的', () => {
    const summary = buildNeedsYouSummary({
      evalLoops: [
        { id: 'loop-dup', status: 'needs_human', detail: '先到的说明', since: NOW - 1 * SECOND },
        { id: 'loop-dup', status: 'needs_human', detail: '后到的说明', since: NOW - 9 * SECOND },
      ],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual(['eval_loop:loop-dup']);
    expect(itemOf(summary, 'eval_loop:loop-dup')).toMatchObject({
      since: NOW - 9 * SECOND,
      waitingMs: 9 * SECOND,
      ageUnknown: false,
      detail: '先到的说明',
    });
  });

  test('一条未知、一条已知 ⇒ 取已知的时间（谁先到都一样）', () => {
    const unknownFirst = buildNeedsYouSummary({
      evalLoops: [{ id: 'l-1', status: 'needs_human' }, { id: 'l-1', status: 'needs_human', since: NOW - 5 * SECOND }],
      now: NOW,
    });
    expect(itemOf(unknownFirst, 'eval_loop:l-1')).toMatchObject({ since: NOW - 5 * SECOND, ageUnknown: false });
    const knownFirst = buildNeedsYouSummary({
      evalLoops: [{ id: 'l-1', status: 'needs_human', since: NOW - 5 * SECOND }, { id: 'l-1', status: 'needs_human' }],
      now: NOW,
    });
    expect(itemOf(knownFirst, 'eval_loop:l-1')).toMatchObject({ since: NOW - 5 * SECOND, ageUnknown: false });
  });

  test('两条都未知 ⇒ 还是未知', () => {
    const summary = buildNeedsYouSummary({
      evalLoops: [{ id: 'l-1', status: 'needs_human' }, { id: 'l-1', status: 'needs_human', since: null }],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual(['eval_loop:l-1']);
    expect(itemOf(summary, 'eval_loop:l-1')).toMatchObject({ since: null, waitingMs: null, ageUnknown: true });
  });
});

// ============================================================================
// 4. 截断与计数
// ============================================================================

describe('4. 截断与计数', () => {
  // 25 条 pending 编组：等待 1s … 25s；输入顺序是 0..24 的一个置换（不是现成的降序）。
  const permutation = Array.from({ length: 25 }, (_, i) => (i * 7) % 25);
  const summary = buildNeedsYouSummary({
    missions: permutation.map((n) => pendingMission(`m-${String(n).padStart(2, '0')}`, (n + 1) * SECOND)),
    // 3 条不知道等了多久的任务：排在已知组之后；编组一类最多取 8 条，它们进得了窗口。计数照旧按全量。
    tasks: [awaitingTask('t-1'), awaitingTask('t-2'), awaitingTask('t-3')],
    now: NOW,
  });

  test('items 是等得最久的 8 条编组 + 3 条任务，共 11 条（编组超出类上限的 17 条不占窗口）', () => {
    expect(summary.items).toHaveLength(11);
    // 等得最久的 8 条编组。
    expect(idsOf(summary)[0]).toBe('mission_confirm:m-24');
    expect(idsOf(summary)[7]).toBe('mission_confirm:m-17');
    // 后三条：未知组殿后，组内按 id 字典序。
    expect(idsOf(summary).slice(8)).toStrictEqual(['task_approval:t-1', 'task_approval:t-2', 'task_approval:t-3']);
  });

  test('counts 按全量算（25 条编组 + 3 条任务），不是截断后的 20 条', () => {
    expect(summary.counts).toStrictEqual({ ...EMPTY_COUNTS, mission_confirm: 25, task_approval: 3 });
  });

  test('oldestWaitingMs 是那 25 条里最大的', () => {
    expect(summary.oldestWaitingMs).toBe(25 * SECOND);
  });
});

// ============================================================================
// 4b. 窗口按类别保底（S2.5）
// ============================================================================

describe('4b. 窗口按类别保底：积压的待确认编组不把批准 / 提问挤出窗口（task_1796780416387_8）', () => {
  const MINUTE = 60 * SECOND;
  const pad = (n: number): string => String(n).padStart(2, '0');

  test('两个常量从 ../needs-you 出口取得到，值与合同一致，表是冻结的', () => {
    expect(NEEDS_YOU_MAX_ITEMS).toBe(20);
    expect(NEEDS_YOU_WINDOW_BY_KIND).toStrictEqual({
      task_approval: 20,
      requirement_gate: 20,
      eval_loop: 20,
      mission_confirm: 8,
      atlas_block: 4,
      // SAC B04 追加的一路：阻塞提问与待批准同上限（20），不另设小上限。
      task_question: 20,
      // 未并回交付（task_1797175679268_3）：与待批准同上限（20）。
      unmerged_delivery: 20,
    });
    expect(Object.isFrozen(NEEDS_YOU_WINDOW_BY_KIND)).toBe(true);
  });

  test('74 条编组积压 + 1 条待批准任务 + 1 条需求门 ⇒ 窗口 10 条：最久的 8 条编组、需求门、待批准任务', () => {
    // 复刻真机读数（专用实例 6bf50086）：74 条待确认编组，createdAt 递增 ⇒ m-01 等得最久（74 分钟）。
    const missions = Array.from({ length: 74 }, (_, index) =>
      pendingMission(`m-${pad(index + 1)}`, (74 - index) * MINUTE),
    );
    const summary = buildNeedsYouSummary({
      missions,
      // 新进的：等得比每条编组都短（旧规则下排在 74 条编组之后，被前 20 条截掉）；任务没有时间戳 ⇒ ageUnknown。
      requirementGates: [
        {
          missionId: 'm-gated',
          kind: 'requirement-clarify',
          status: 'awaiting_answers',
          questions: ['要不要落库？'],
          since: NOW - 30 * SECOND,
        },
      ],
      tasks: [awaitingTask('t-new')],
      now: NOW,
    });

    // 前 8 条：createdAt 最小的 8 条编组；第 9 条需求门（已知组里等得最短，仍在未知组之前）；第 10 条任务。
    expect(idsOf(summary)).toStrictEqual([
      ...Array.from({ length: 8 }, (_, index) => `mission_confirm:m-${pad(index + 1)}`),
      'requirement_gate:m-gated:requirement-clarify',
      'task_approval:t-new',
    ]);
    expect(summary.items).toHaveLength(10);
    expect(summary.counts).toStrictEqual({
      ...EMPTY_COUNTS,
      mission_confirm: 74,
      requirement_gate: 1,
      task_approval: 1,
    });
    expect(summary.oldestWaitingMs).toBe(74 * MINUTE);
  });

  test('10 条 Atlas 段 ⇒ 窗口里只有等得最久的 4 条（类上限 4）', () => {
    const summary = buildNeedsYouSummary({
      // seg-01 等得最久（10s）… seg-10 最短（1s）；输入顺序故意倒着给。
      atlasSegments: Array.from({ length: 10 }, (_, index) => ({
        id: `seg-${pad(10 - index)}`,
        since: NOW - (index + 1) * SECOND,
      })),
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual(['atlas_block:seg-01', 'atlas_block:seg-02', 'atlas_block:seg-03', 'atlas_block:seg-04']);
    expect(summary.items.map((item) => item.waitingMs)).toStrictEqual([10 * SECOND, 9 * SECOND, 8 * SECOND, 7 * SECOND]);
    expect(summary.counts).toStrictEqual({ ...EMPTY_COUNTS, atlas_block: 10, task_question: 0 });
    expect(summary.oldestWaitingMs).toBe(10 * SECOND);
  });

  test('不回填：30 条编组、别的类没有 ⇒ 窗口 8 条（不是 20）', () => {
    const summary = buildNeedsYouSummary({
      missions: Array.from({ length: 30 }, (_, index) =>
        pendingMission(`m-${pad(index + 1)}`, (30 - index) * SECOND)),
      now: NOW,
    });
    expect(summary.items).toHaveLength(8);
    expect(idsOf(summary)[0]).toBe('mission_confirm:m-01');
    expect(idsOf(summary)[7]).toBe('mission_confirm:m-08');
    expect(summary.counts).toStrictEqual({ ...EMPTY_COUNTS, mission_confirm: 30 });
    expect(summary.oldestWaitingMs).toBe(30 * SECOND);
  });

  test('总上限仍在：3 条编组 + 25 条自循环（都带 since）⇒ 窗口 20 条，不是 28', () => {
    const summary = buildNeedsYouSummary({
      missions: [pendingMission('m-a', 300 * SECOND), pendingMission('m-b', 200 * SECOND), pendingMission('m-c', 100 * SECOND)],
      // loop-01 等得最久（25s）… loop-25 最短（1s）。
      evalLoops: Array.from({ length: 25 }, (_, index) => ({
        id: `loop-${pad(index + 1)}`,
        status: 'needs_human',
        since: NOW - (25 - index) * SECOND,
      })),
      now: NOW,
    });
    expect(summary.items).toHaveLength(20);
    expect(idsOf(summary).slice(0, 3)).toStrictEqual([
      'mission_confirm:m-a',
      'mission_confirm:m-b',
      'mission_confirm:m-c',
    ]);
    // 自循环不设类上限（只受总上限约束）：编组用掉 3 个名额后，窗口里是等得最久的 17 条自循环。
    expect(idsOf(summary).slice(3)).toStrictEqual(
      Array.from({ length: 17 }, (_, index) => `eval_loop:loop-${pad(index + 1)}`),
    );
    expect(summary.counts).toStrictEqual({ ...EMPTY_COUNTS, mission_confirm: 3, eval_loop: 25 });
    expect(summary.oldestWaitingMs).toBe(300 * SECOND);
  });
});

// ============================================================================
// 5. 过滤
// ============================================================================

describe('5. 过滤：不在等人的不入列', () => {
  const summary = buildNeedsYouSummary({
    tasks: [
      { id: 't-run', status: 'running' },
      { id: 't-done', status: 'completed' },
      { id: 't-fail', status: 'failed' },
      { id: 't-cancel', status: 'cancelled' },
      { id: 't-queue', status: 'queued' },
      awaitingTask('t-keep'),
    ],
    missions: [
      pendingMission('m-run', 0, { phase: 'running' }),
      pendingMission('m-done', 0, { phase: 'done' }),
      pendingMission('m-cancel', 0, { phase: 'cancelled' }),
      pendingMission('m-confirmed', 0, { phase: 'confirmed' }),
      pendingMission('m-draft', 0, { phase: 'draft' }),
      pendingMission('m-parent', 0, { decomposition: { at: NOW, children: [] } }),
      pendingMission('m-keep', 0),
      // decomposition 键在但没值 = 没有拆解记录（与就绪队列同一判据）。
      pendingMission('m-plain', 0, { decomposition: undefined }),
    ],
    requirementGates: [
      { missionId: 'm-passed-1', kind: 'requirement-clarify', status: 'passed' },
      { missionId: 'm-passed-2', kind: 'requirement-match', status: 'passed' },
      { missionId: 'm-gate', kind: 'requirement-match', status: 'open' },
    ],
    evalLoops: [
      { id: 'loop-run', status: 'running' },
      { id: 'loop-done', status: 'completed' },
      { id: 'loop-halt', status: 'halted' },
      { id: 'loop-keep', status: 'needs_human' },
    ],
    now: NOW,
  });

  test('只留 awaiting_approval / 未拆解的 pending / 未通过的门 / needs_*；顺序照排序规则', () => {
    expect(idsOf(summary)).toStrictEqual([
      'mission_confirm:m-keep',
      'mission_confirm:m-plain',
      'eval_loop:loop-keep',
      'requirement_gate:m-gate:requirement-match',
      'task_approval:t-keep',
    ]);
  });

  test('counts 只数入列的', () => {
    expect(summary.counts).toStrictEqual({
      ...EMPTY_COUNTS,
      task_approval: 1,
      mission_confirm: 2,
      requirement_gate: 1,
      eval_loop: 1,
    });
  });
});

// ============================================================================
// 6. blockedKind 映射表
// ============================================================================

describe('6. blockedKind 映射表（逐格）', () => {
  const gate = (status: string): NeedsYouInput => ({
    requirementGates: [{ missionId: 'm-gate', kind: 'requirement-clarify', status }],
  });
  const loop = (status: string): NeedsYouInput => ({ evalLoops: [{ id: 'loop-x', status }] });

  const TABLE: ReadonlyArray<readonly [string, NeedsYouInput, string, NeedsYouBlockedKind]> = [
    ['任务待批准 ⇒ approval', { tasks: [awaitingTask('t-1')] }, 'task_approval:t-1', 'approval'],
    ['编组待确认 ⇒ decision', { missions: [pendingMission('m-1', 0)] }, 'mission_confirm:m-1', 'decision'],
    ['需求门 open ⇒ question', gate('open'), 'requirement_gate:m-gate:requirement-clarify', 'question'],
    ['需求门 awaiting_answers ⇒ question', gate('awaiting_answers'), 'requirement_gate:m-gate:requirement-clarify', 'question'],
    ['需求门 rejected ⇒ decision', gate('rejected'), 'requirement_gate:m-gate:requirement-clarify', 'decision'],
    // 合同原文是「只取不是 passed 的」⇒ malformed 也入列，归「其余 ⇒ question」。
    ['需求门 malformed ⇒ question', gate('malformed'), 'requirement_gate:m-gate:requirement-clarify', 'question'],
    ['自循环 needs_driver ⇒ decision', loop('needs_driver'), 'eval_loop:loop-x', 'decision'],
    ['自循环 needs_human ⇒ question', loop('needs_human'), 'eval_loop:loop-x', 'question'],
    ['Atlas 段被挡 ⇒ decision', { atlasSegments: [{ id: 'seg-1' }] }, 'atlas_block:seg-1', 'decision'],
  ];

  test.each(TABLE)('%s', (_name, input, id, blockedKind) => {
    const summary = buildNeedsYouSummary({ ...input, now: NOW });
    expect(idsOf(summary)).toStrictEqual([id]);
    expect(itemOf(summary, id).blockedKind).toBe(blockedKind);
  });

  test('action 指向：needs_driver ⇒ stratix_eval_confirm（带 task_id）；needs_human ⇒ stratix_copilot_status', () => {
    const summary = buildNeedsYouSummary({
      evalLoops: [
        { id: 'loop-d', status: 'needs_driver', taskId: 'task-d', driverId: 'copilot-a' },
        { id: 'loop-h', status: 'needs_human' },
      ],
      now: NOW,
    });
    expect(itemOf(summary, 'eval_loop:loop-d').action).toStrictEqual({
      tool: 'stratix_eval_confirm',
      args: { task_id: 'task-d', driver_id: 'copilot-a' },
    });
    expect(itemOf(summary, 'eval_loop:loop-h').action).toStrictEqual({ tool: 'stratix_copilot_status', args: {} });
    expect(itemOf(summary, 'eval_loop:loop-h').detail).toBe('自循环等人工处理（needs_human）：详情看 stratix_copilot_status');
  });
});

// ============================================================================
// 7. 空输入 / 全部缺省
// ============================================================================

describe('7. 空输入 / 全部缺省', () => {
  const CASES: ReadonlyArray<readonly [string, () => NeedsYouSummary]> = [
    ['不传入参', () => buildNeedsYouSummary()],
    ['显式 undefined', () => buildNeedsYouSummary(undefined)],
    ['空对象', () => buildNeedsYouSummary({})],
    [
      '五个空数组',
      () => buildNeedsYouSummary({ tasks: [], missions: [], requirementGates: [], evalLoops: [], atlasSegments: [] }),
    ],
    [
      '五个 undefined / null',
      () => buildNeedsYouSummary({ tasks: undefined, missions: null, requirementGates: null, evalLoops: undefined, atlasSegments: null }),
    ],
  ];

  test.each(CASES)('%s ⇒ 空 summary、counts 全 0、oldestWaitingMs: null，不抛', (_name, build) => {
    expect(() => build()).not.toThrow();
    expect(build()).toStrictEqual({
      items: [],
      counts: EMPTY_COUNTS,
      oldestWaitingMs: null,
      generatedAt: expect.any(Number),
    });
  });
});

// ============================================================================
// 8. 被依赖挡住的 pending 编组
// ============================================================================

describe('8. 被依赖挡住的 pending 编组', () => {
  test('入列、detail 含「被依赖挡住」与依赖标题（它确实在等人，只是现在还不能确认）', () => {
    const summary = buildNeedsYouSummary({
      missions: [pendingMission('m-cross', 5 * SECOND, { title: '渡河', blockedBy: ['架桥', '侦察对岸'] })],
      now: NOW,
    });
    const item = itemOf(summary, 'mission_confirm:m-cross');
    expect(summary.items).toHaveLength(1);
    expect(item.detail).toContain('被依赖挡住');
    expect(item.detail).toContain('架桥');
    expect(item.detail).toContain('侦察对岸');
    expect(item.detail).toBe('被依赖挡住：架桥、侦察对岸');
    expect(item.blockedKind).toBe('decision');
    expect(item.action).toStrictEqual({ tool: 'stratix_mission_confirm', args: { mission_id: 'm-cross' } });
    expect(item.waitingMs).toBe(5 * SECOND);
    expect(summary.counts.mission_confirm).toBe(1);
  });

  test('blockedBy 是空数组 / 空标题 ⇒ 当作没被挡', () => {
    const summary = buildNeedsYouSummary({
      missions: [pendingMission('m-empty', 0, { blockedBy: [] }), pendingMission('m-blank', 0, { blockedBy: ['', '  '] })],
      now: NOW,
    });
    expect(itemOf(summary, 'mission_confirm:m-empty').detail).toBe('待确认开工：确认或拒绝走 stratix_mission_confirm');
    expect(itemOf(summary, 'mission_confirm:m-blank').detail).toBe('待确认开工：确认或拒绝走 stratix_mission_confirm');
  });
});

// ============================================================================
// 9. 可选键缺省就不出现
// ============================================================================

describe('9. 可选键缺省就不出现', () => {
  const BASE_KEYS = ['id', 'kind', 'blockedKind', 'title'] as const;
  const TAIL_KEYS = ['since', 'waitingMs', 'ageUnknown', 'action', 'detail'] as const;

  test('没有的 characterId / missionId / taskId 不占键', () => {
    const summary = buildNeedsYouSummary({
      atlasSegments: [{ id: 'seg-1' }],
      requirementGates: [{ missionId: 'm-3', kind: 'requirement-match', status: 'rejected' }],
      evalLoops: [{ id: 'loop-1', status: 'needs_driver' }],
      tasks: [awaitingTask('t-1', { missionId: null })],
      now: NOW,
    });
    expect(Object.keys(itemOf(summary, 'atlas_block:seg-1'))).toStrictEqual([...BASE_KEYS, ...TAIL_KEYS]);
    expect(Object.keys(itemOf(summary, 'eval_loop:loop-1'))).toStrictEqual([...BASE_KEYS, ...TAIL_KEYS]);
    expect(Object.keys(itemOf(summary, 'requirement_gate:m-3:requirement-match'))).toStrictEqual([
      ...BASE_KEYS,
      'missionId',
      ...TAIL_KEYS,
    ]);
    expect(Object.keys(itemOf(summary, 'task_approval:t-1'))).toStrictEqual([...BASE_KEYS, 'taskId', ...TAIL_KEYS]);
  });

  test('needs_driver 没给 taskId ⇒ 退回只读入口（参数不许编）；给了 taskId ⇒ 指向确认工具', () => {
    const summary = buildNeedsYouSummary({
      evalLoops: [
        { id: 'loop-1', status: 'needs_driver' },
        { id: 'loop-2', status: 'needs_driver', taskId: 'task-2', instanceId: 'inst_2' },
      ],
      now: NOW,
    });
    expect(itemOf(summary, 'eval_loop:loop-1').action).toStrictEqual({ tool: 'stratix_copilot_status', args: {} });
    expect(itemOf(summary, 'eval_loop:loop-2').action).toStrictEqual({
      tool: 'stratix_eval_confirm',
      args: { task_id: 'task-2' },
    });
  });

  test('没给标题 ⇒ 用「类别 + id」兜底，不留空串', () => {
    const summary = buildNeedsYouSummary({
      tasks: [awaitingTask('t-1'), awaitingTask('t-2', { title: '   ' })],
      missions: [pendingMission('m-1', 0, { title: '' })],
      evalLoops: [{ id: 'loop-1', status: 'needs_human' }],
      atlasSegments: [{ id: 'seg-1' }],
      now: NOW,
    });
    expect(itemOf(summary, 'task_approval:t-1').title).toBe('任务 t-1');
    expect(itemOf(summary, 'task_approval:t-2').title).toBe('任务 t-2');
    expect(itemOf(summary, 'mission_confirm:m-1').title).toBe('任务 m-1');
    expect(itemOf(summary, 'eval_loop:loop-1').title).toBe('自循环 loop-1');
    expect(itemOf(summary, 'atlas_block:seg-1').title).toBe('Atlas 段 seg-1');
  });
});

// ============================================================================
// 10. since 不编造
// ============================================================================

describe('10. since 不编造：传不了的时间一律未知', () => {
  const BAD_SINCE: ReadonlyArray<readonly [string, unknown]> = [
    ['字段缺省', undefined],
    ['null', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['字符串（脏数据）', String(NOW)],
  ];

  test.each(BAD_SINCE)('since = %s ⇒ since=null、waitingMs=null、ageUnknown=true，不抛', (_name, value) => {
    const summary = buildNeedsYouSummary({
      tasks: [awaitingTask('t-1', { since: value as number | null | undefined })],
      now: NOW,
    });
    expect(itemOf(summary, 'task_approval:t-1')).toMatchObject({ since: null, waitingMs: null, ageUnknown: true });
    expect(summary.oldestWaitingMs).toBeNull();
  });

  test('编组没有 createdAt ⇒ 同样未知（不拿 now 或 0 冒充）', () => {
    const summary = buildNeedsYouSummary({
      missions: [{ id: 'm-1', phase: 'pending', title: 'T' }],
      now: NOW,
    });
    expect(itemOf(summary, 'mission_confirm:m-1')).toMatchObject({ since: null, waitingMs: null, ageUnknown: true });
  });
});

// ============================================================================
// 11. 没有可用实体 id 的不入列
// ============================================================================

describe('11. 没有可用实体 id 的不入列（id = <kind>:<实体 id>，动作参数无从指向），不抛', () => {
  const CASES: ReadonlyArray<readonly [string, NeedsYouInput]> = [
    ['任务 id 空串', { tasks: [{ id: '', status: 'awaiting_approval' }] }],
    ['任务 id 缺省', { tasks: [{ status: 'awaiting_approval' } as unknown as NeedsYouTaskInput] }],
    ['任务 id 是 null', { tasks: [{ id: null, status: 'awaiting_approval' } as unknown as NeedsYouTaskInput] }],
    ['编组 id 空串', { missions: [{ id: '', phase: 'pending', title: 'T', createdAt: NOW }] }],
    ['编组 id 缺省', { missions: [{ phase: 'pending', title: 'T', createdAt: NOW } as unknown as NeedsYouMissionInput] }],
    ['需求门 missionId 空串', { requirementGates: [{ missionId: '', kind: 'requirement-clarify', status: 'open' }] }],
    ['需求门 missionId 缺省', { requirementGates: [{ kind: 'requirement-clarify', status: 'open' } as unknown as NeedsYouRequirementGateInput] }],
    ['自循环 id 空串', { evalLoops: [{ id: '', status: 'needs_human' }] }],
    ['Atlas 段 id 空串', { atlasSegments: [{ id: '' }] }],
  ];

  test.each(CASES)('%s', (_name, input) => {
    const built: NeedsYouSummary[] = [];
    expect(() => {
      built.push(buildNeedsYouSummary({ ...input, now: NOW }));
    }).not.toThrow();
    expect(built).toHaveLength(1);
    expect(built[0].items).toStrictEqual([]);
    expect(built[0].counts).toStrictEqual(EMPTY_COUNTS);
  });

  test('缺 id 的邻居不受影响', () => {
    const summary = buildNeedsYouSummary({
      tasks: [awaitingTask(''), awaitingTask('t-ok'), awaitingTask('')],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual(['task_approval:t-ok']);
  });
});

// ============================================================================
// 12. 缺省时钟
// ============================================================================

describe('12. 缺省时钟', () => {
  test('不传 now ⇒ 用 Date.now()（本模块唯一允许的「现在」）', () => {
    const spy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
    try {
      const summary = buildNeedsYouSummary({ tasks: [awaitingTask('t-1', { since: NOW - 4 * SECOND })] });
      expect(summary.generatedAt).toBe(NOW);
      expect(itemOf(summary, 'task_approval:t-1').waitingMs).toBe(4 * SECOND);
    } finally {
      spy.mockRestore();
    }
  });
});

// ============================================================================
// 13. 需求门的 detail 与 id
// ============================================================================

describe('13. 需求门的 detail 写清哪种门、几个问题待答 / 几处差距', () => {
  const buildClarifyGate = (patch: Partial<NeedsYouRequirementGateInput>): NeedsYouItem => {
    const summary = buildNeedsYouSummary({
      requirementGates: [{ missionId: 'm-3', kind: 'requirement-clarify', status: 'open', ...patch }],
      now: NOW,
    });
    return itemOf(summary, 'requirement_gate:m-3:requirement-clarify');
  };

  test('open / awaiting_answers / rejected / malformed 四种说法', () => {
    expect(buildClarifyGate({}).detail).toBe('需求澄清门已登记，还没有裁定');
    expect(buildClarifyGate({ status: 'awaiting_answers', questions: ['问一', '问二', '问三'] }).detail).toBe(
      '需求澄清门等回答：3 个问题待答：问一、问二、问三',
    );
    expect(buildClarifyGate({ status: 'awaiting_answers' }).detail).toBe('需求澄清门等回答：0 个问题待答');
    expect(buildClarifyGate({ status: 'rejected', gaps: ['缺登录', '缺登出'] }).detail).toBe(
      '需求澄清门被打回：2 处差距：缺登录、缺登出',
    );
    expect(buildClarifyGate({ status: 'malformed' }).detail).toBe(
      '需求澄清门裁定不了：交付里没有可解析的裁定块（malformed），等人工处理',
    );
  });

  test('门的名字与实体 id 跟着 kind 走', () => {
    const match = buildNeedsYouSummary({
      requirementGates: [{ missionId: 'm-3', kind: 'requirement-match', status: 'open' }],
      now: NOW,
    });
    expect(idsOf(match)).toStrictEqual(['requirement_gate:m-3:requirement-match']);
    expect(itemOf(match, 'requirement_gate:m-3:requirement-match').detail).toBe('需求对照门已登记，还没有裁定');
    expect(itemOf(match, 'requirement_gate:m-3:requirement-match').title).toBe('需求对照门（m-3）');
  });

  test('问题超过 3 个：条数照实给，明细只列前 3 个', () => {
    const questions = ['问一', '问二', '问三', '问四', '问五'];
    expect(buildClarifyGate({ status: 'awaiting_answers', questions }).detail).toBe(
      '需求澄清门等回答：5 个问题待答：问一、问二、问三 等 5 条',
    );
  });

  test('调用方给了 title ⇒ 用它；没给 ⇒「门名（missionId）」', () => {
    expect(buildClarifyGate({ title: '做登录页' }).title).toBe('做登录页');
    expect(buildClarifyGate({}).title).toBe('需求澄清门（m-3）');
  });

  test('调用方给了 id ⇒ 实体 id 用它（同一任务下的门不会互相撞成一条）', () => {
    const summary = buildNeedsYouSummary({
      requirementGates: [
        { id: 'g-1', missionId: 'm-3', kind: 'requirement-clarify', status: 'open' },
        { id: 'g-2', missionId: 'm-3', kind: 'requirement-match', status: 'open' },
      ],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual(['requirement_gate:g-1', 'requirement_gate:g-2']);
    expect(summary.counts.requirement_gate).toBe(2);
  });
});

// ============================================================================
// 14. 拉取式任务的阻塞提问（SAC B04：worker 协议 stratix_task_question 的阻塞提问进「需要你」）
// ============================================================================

describe('14. task_question：阻塞提问挂起的在办 pull 任务（SAC B04）', () => {
  /** 一条问过阻塞问题、在等回答的在办任务。 */
  function blockedTask(id: string, patch: Partial<NeedsYouTaskInput> = {}): NeedsYouTaskInput {
    return {
      id,
      status: 'running',
      title: `实现 ${id}`,
      missionId: 'm-7',
      pipeline: { stage: 'needs_copilot', question: { text: '用哪个分支？', askedAt: NOW - 30 * SECOND } },
      ...patch,
    };
  }

  test('在办 + stage = needs_copilot + 挂起的提问 ⇒ 入列一类 task_question（blockedKind = question）', () => {
    const summary = buildNeedsYouSummary({ tasks: [blockedTask('t-q')], now: NOW });
    expect(idsOf(summary)).toStrictEqual(['task_question:t-q']);
    expect(itemOf(summary, 'task_question:t-q')).toStrictEqual({
      id: 'task_question:t-q',
      kind: 'task_question',
      blockedKind: 'question',
      taskId: 't-q',
      missionId: 'm-7',
      title: '实现 t-q',
      since: NOW - 30 * SECOND,
      waitingMs: 30 * SECOND,
      ageUnknown: false,
      action: { tool: 'stratix_task_status', args: { task_id: 't-q' } },
      detail: 'worker 阻塞在提问上，等回答：用哪个分支？',
    });
    expect(summary.counts).toStrictEqual({ ...EMPTY_COUNTS, task_question: 1 });
    expect(summary.oldestWaitingMs).toBe(30 * SECOND);
  });

  test('带假设 ⇒ detail 追加 worker 的假设', () => {
    const summary = buildNeedsYouSummary({
      tasks: [blockedTask('t-q', { pipeline: { stage: 'needs_copilot', question: { text: '日志放哪？', assumption: '先放 /tmp', askedAt: NOW } } })],
      now: NOW,
    });
    expect(itemOf(summary, 'task_question:t-q').detail).toBe(
      'worker 阻塞在提问上，等回答：日志放哪？；worker 的假设：先放 /tmp',
    );
  });

  test('非阻塞提问只记事件、阶段不动 ⇒ 不进「需要你」；已收尾的、阶段已往前走的同样不入列', () => {
    const summary = buildNeedsYouSummary({
      tasks: [
        // 非阻塞：worker 继续干，阶段还是 implementing。
        blockedTask('t-nonblocking', { pipeline: { stage: 'implementing', question: { text: '日志放哪？', askedAt: NOW } } }),
        // 问过阻塞问题后已交付。
        blockedTask('t-done', { status: 'completed', pipeline: { stage: 'delivered' } }),
        // needs_copilot 但没有挂起的提问（不是 worker 协议记下来的）。
        blockedTask('t-bare', { pipeline: { stage: 'needs_copilot' } }),
        // 在办、阶段对得上，但没有提问原文 ⇒ 不编造一条空提问。
        blockedTask('t-empty', { pipeline: { stage: 'needs_copilot', question: { text: '  ', askedAt: NOW } } }),
      ],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual([]);
    expect(summary.counts).toStrictEqual(EMPTY_COUNTS);
    expect(summary.oldestWaitingMs).toBeNull();
  });

  test('与待批准任务同在：各算各的类，排序照等待时长', () => {
    const summary = buildNeedsYouSummary({
      tasks: [
        awaitingTask('t-a'),
        blockedTask('t-q'),
        blockedTask('t-q2', { pipeline: { stage: 'needs_copilot', question: { text: '早问的', askedAt: NOW - 5 * 60 * SECOND } } }),
      ],
      now: NOW,
    });
    expect(idsOf(summary)).toStrictEqual(['task_question:t-q2', 'task_question:t-q', 'task_approval:t-a']);
    expect(summary.counts).toStrictEqual({ ...EMPTY_COUNTS, task_approval: 1, task_question: 2 });
    expect(summary.oldestWaitingMs).toBe(5 * 60 * SECOND);
  });

  test('提问没有时刻 ⇒ since / waitingMs 不编造（ageUnknown = true）', () => {
    const summary = buildNeedsYouSummary({
      tasks: [blockedTask('t-q', { pipeline: { stage: 'needs_copilot', question: { text: '用哪个分支？' } } })],
      now: NOW,
    });
    const item = itemOf(summary, 'task_question:t-q');
    expect(item.since).toBeNull();
    expect(item.waitingMs).toBeNull();
    expect(item.ageUnknown).toBe(true);
    expect(summary.oldestWaitingMs).toBeNull();
  });

  test('窗口保底表：task_question 与待批准同上限（20），键齐全', () => {
    expect(Object.keys(NEEDS_YOU_WINDOW_BY_KIND)).toStrictEqual([
      'task_approval',
      'requirement_gate',
      'eval_loop',
      'mission_confirm',
      'atlas_block',
      'task_question',
      'unmerged_delivery',
    ]);
    expect(NEEDS_YOU_WINDOW_BY_KIND.task_question).toBe(NEEDS_YOU_MAX_ITEMS);
  });
});
