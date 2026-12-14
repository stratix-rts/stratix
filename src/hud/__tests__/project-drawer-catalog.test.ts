/**
 * 项目抽屉视图模型（project-drawer-catalog）：行派生、新行识别、读屏文案。
 * 不加 jsdom 声明 —— 本文件必须能在 node 环境跑，证明视图模型零 DOM。
 */

import {
  buildAtlasProjection,
  type AtlasInstanceProjectionInput,
} from '../../core/project/atlas-projection';
import { DEFAULT_TASK_DRIVER, type ProjectDriverState } from '../../core/task';
import {
  DEFAULT_INSTANCE_ID,
  type CharacterTask,
  type ProjectInstanceView,
  type UnitView,
  type WorldState,
} from '../../core/types';

import {
  buildProjectDrawerModel,
  findAddedInstanceId,
  type ProjectDrawerRow,
  PROJECT_DRAWER_REFRESH_MS,
  projectRowAriaLabel,
} from '../panels/project-drawer-catalog';

const NOW = 1_700_000_000_000;

function makeState(patch: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    activeInstanceId: null,
    ...patch,
  };
}

function instance(id: string, patch: Partial<ProjectInstanceView> = {}): ProjectInstanceView {
  return {
    instanceId: id,
    projectId: `spx_${id}`,
    path: `/work/${id}`,
    title: id.toUpperCase(),
    lastOpenedAt: 0,
    pinned: false,
    archived: false,
    status: 'idle',
    vcs: { branch: `feat/${id}` },
    ...patch,
  };
}

function unit(id: string, instanceId: string | null, patch: Partial<UnitView> = {}): UnitView {
  return {
    id: `unit_${id}`,
    characterId: id,
    name: id,
    status: 'idle',
    missionId: null,
    power: 0,
    instanceId,
    ...patch,
  };
}

function task(id: string, characterId: string, instanceId: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId,
    instanceId,
    prompt: 'work',
    status: 'running',
    output: '',
    createdAt: NOW - 1000,
    startedAt: NOW - 900,
    endedAt: null,
    ...patch,
  };
}

function input(
  id: string,
  units: readonly UnitView[],
  tasks: readonly CharacterTask[],
  patch: Partial<AtlasInstanceProjectionInput> = {},
): AtlasInstanceProjectionInput {
  return {
    instance: instance(id),
    entities: { units, tasks, sessions: [] },
    now: NOW,
    projectName: id.toUpperCase(),
    ...patch,
  };
}

function projectionWith(...inputs: readonly AtlasInstanceProjectionInput[]) {
  return buildAtlasProjection(inputs, NOW);
}

function rowOf(rows: readonly ProjectDrawerRow[], instanceId: string): ProjectDrawerRow {
  const row = rows.find((item) => item.card.instanceId === instanceId);
  if (!row) throw new Error(`没有 ${instanceId} 这一行`);
  return row;
}

/** 两张未归档（working 活跃 / idle 空闲）+ 默认沙盒 + 目录丢失 + 一张已归档。 */
function fixtureProjection() {
  return projectionWith(
    input('working', [unit('worker', 'working', { status: 'busy' })], [task('work', 'worker', 'working')], { unreadNotificationCount: 3 }),
    input('idle', [], []),
    input(DEFAULT_INSTANCE_ID, [], []),
    input('lost', [], [], { directoryMissing: true }),
    input('old', [unit('keeper', 'old')], [], { instance: instance('old', { archived: true, status: 'archived' }) }),
  );
}

describe('项目抽屉视图模型 · buildProjectDrawerModel', () => {
  it('行顺序与 view.cards 一致；逐字段符合状态矩阵（活跃 / 空闲 / 默认沙盒 / 目录丢失 / 已归档）', () => {
    const projection = fixtureProjection();
    const drivers: readonly ProjectDriverState[] = [
      { instanceId: 'working', driver: 'xunji:main', updatedAt: 42 },
      { instanceId: 'idle', driver: DEFAULT_TASK_DRIVER, updatedAt: 7 },
    ];
    const model = buildProjectDrawerModel(projection, makeState({ activeInstanceId: 'idle' }), drivers, false);

    expect(model.rows.map((row) => row.card.instanceId)).toEqual(
      model.view.cards.map((card) => card.instanceId),
    );
    expect(model.rows.map((row) => row.card.instanceId)).toEqual(['working', 'idle', 'lost', DEFAULT_INSTANCE_ID]);
    expect(model.archivedRows).toEqual([]);

    const working = rowOf(model.rows, 'working');
    expect(working.statusColor).toBe('green');
    expect(working.statusTitle).toBe('近期活跃');
    expect(working.externalDriver).toBe('xunji:main');
    expect(working.isCurrent).toBe(false);
    expect(working.enterLabel).toBe('进入');
    expect(working.enterDisabled).toBe(false);
    expect(working.canArchive).toBe(true);
    expect(working.card).toBe(model.view.cards[0]);

    const idle = rowOf(model.rows, 'idle');
    expect(idle.statusColor).toBe('gray');
    expect(idle.statusTitle).toBe('空闲');
    expect(idle.externalDriver).toBeNull();
    expect(idle.isCurrent).toBe(true);
    expect(idle.enterLabel).toBe('当前');
    expect(idle.enterDisabled).toBe(true);
    expect(idle.canArchive).toBe(true);

    const sandbox = rowOf(model.rows, DEFAULT_INSTANCE_ID);
    expect(sandbox.card.sandbox).toBe(true);
    expect(sandbox.canArchive).toBe(false);
    expect(sandbox.enterLabel).toBe('进入');
    expect(sandbox.enterDisabled).toBe(false);

    const lost = rowOf(model.rows, 'lost');
    expect(lost.statusColor).toBe('red');
    expect(lost.card.enterable).toBe(false);
    expect(lost.enterLabel).toBe('进入');
    expect(lost.enterDisabled).toBe(true);
    expect(lost.canArchive).toBe(true);

    expect(model.moveTargets).toEqual([
      { instanceId: 'working', projectName: 'WORKING' },
      { instanceId: 'idle', projectName: 'IDLE' },
      { instanceId: DEFAULT_INSTANCE_ID, projectName: DEFAULT_INSTANCE_ID.toUpperCase() },
    ]);
    expect(model.moveTargets.map((target) => target.instanceId)).not.toContain('lost');
    expect(PROJECT_DRAWER_REFRESH_MS).toBe(30_000);
  });

  it('已归档行只在 showArchived=true 时经 view.archivedCards 可见，字段按归档口径', () => {
    const projection = fixtureProjection();
    const hidden = buildProjectDrawerModel(projection, makeState(), [], false);
    expect(hidden.view.archivedCount).toBe(1);
    expect(hidden.archivedRows).toEqual([]);

    const shown = buildProjectDrawerModel(projection, makeState(), [], true);
    expect(shown.archivedRows.map((row) => row.card.instanceId)).toEqual(
      shown.view.archivedCards.map((card) => card.instanceId),
    );
    const old = rowOf(shown.archivedRows, 'old');
    expect(old.enterLabel).toBe('已收起');
    expect(old.enterDisabled).toBe(true);
    expect(old.canArchive).toBe(true);
    expect(old.statusColor).toBe('gray');
    // 未归档行不因展开归档区而改变。
    expect(shown.rows).toEqual(hidden.rows);
  });

  it('projection 为 null ⇒ 行为空、不抛；state 为 null ⇒ isCurrent 全 false、待分配为空', () => {
    const noProjection = buildProjectDrawerModel(null, makeState({ activeInstanceId: 'alpha' }), [], true);
    expect(noProjection.rows).toEqual([]);
    expect(noProjection.archivedRows).toEqual([]);
    expect(noProjection.moveTargets).toEqual([]);
    expect(noProjection.view.empty).toBe(true);

    const noState = buildProjectDrawerModel(fixtureProjection(), null, [], false);
    expect(noState.rows.length).toBeGreaterThan(0);
    expect(noState.rows.every((row) => row.isCurrent === false && row.enterLabel !== '当前')).toBe(true);
    expect(noState.view.unassignedUnits).toEqual([]);
    expect(noState.moveTargets.length).toBeGreaterThan(0);

    const neither = buildProjectDrawerModel(null, null, [], false);
    expect(neither.rows).toEqual([]);
    expect(neither.view.unassignedUnits).toEqual([]);
  });

  it('moveTargets 只含未归档且 enterable 的项目，顺序同 view.cards；待分配单位来自 state', () => {
    const state = makeState({ units: [unit('free', null, { status: 'busy' }), unit('owned', 'working')] });
    const model = buildProjectDrawerModel(fixtureProjection(), state, [], false);
    expect(model.view.unassignedUnits.map((item) => item.id)).toEqual(['unit_free']);
    expect(model.moveTargets.map((target) => target.instanceId)).toEqual(['working', 'idle', DEFAULT_INSTANCE_ID]);
  });
});

describe('项目抽屉视图模型 · findAddedInstanceId', () => {
  it('恰好多一个 ⇒ 返回它；没多 / 多两个 / 少了 ⇒ null', () => {
    expect(findAddedInstanceId(['a'], ['a', 'b'])).toBe('b');
    expect(findAddedInstanceId(['a'], ['b', 'a'])).toBe('b');
    expect(findAddedInstanceId([], ['new'])).toBe('new');
    expect(findAddedInstanceId(['a'], ['a'])).toBeNull();
    expect(findAddedInstanceId(['a'], ['a', 'b', 'c'])).toBeNull();
    expect(findAddedInstanceId(['a', 'b'], ['a'])).toBeNull();
    expect(findAddedInstanceId([], [])).toBeNull();
    // 换了一个（少 b 多 c）仍算「多出一个」—— 找的是新出现的那个 id。
    expect(findAddedInstanceId(['a', 'b'], ['c'])).toBe('c');
    // 同一个新 id 重复出现仍算「多出一个」。
    expect(findAddedInstanceId(['a'], ['a', 'b', 'b'])).toBe('b');
  });
});

describe('项目抽屉视图模型 · projectRowAriaLabel', () => {
  it('无异常：「<项目名>，<分支>，Agent N，活跃任务 N，待办 N」（设计规格 §3.2 指标读屏）', () => {
    const projection = projectionWith(
      input('alpha', [unit('a1', 'alpha'), unit('a2', 'alpha')], [task('t1', 'a1', 'alpha')]),
    );
    const [row] = buildProjectDrawerModel(projection, makeState(), [], false).rows;
    expect(projectRowAriaLabel(row)).toBe('ALPHA，feat/alpha，Agent 2，活跃任务 1，待办 0');
  });

  it('待办数 = 排队（queued）任务条数：与 activeTaskCount 同源切分（活跃 = 待办 + 在跑 + 待审批）', () => {
    const projection = projectionWith(
      input('alpha', [unit('a1', 'alpha')], [
        { ...task('t1', 'a1', 'alpha'), status: 'queued' },
        { ...task('t2', 'a1', 'alpha'), status: 'queued' },
        task('t3', 'a1', 'alpha'),
      ]),
    );
    const [row] = buildProjectDrawerModel(projection, makeState(), [], false).rows;
    expect(row.queuedTaskCount).toBe(2);
    expect(row.card.activeTaskCount).toBe(3);
    expect(projectRowAriaLabel(row)).toBe('ALPHA，feat/alpha，Agent 1，活跃任务 3，待办 2');
  });

  it('有异常：追加「，<异常用、连接>」；读屏文案与状态点口径一致', () => {
    const projection = projectionWith(
      input('broken', [unit('b1', 'broken')], [], { directoryMissing: true, serviceError: true }),
    );
    const [row] = buildProjectDrawerModel(projection, makeState(), [], false).rows;
    expect(projectRowAriaLabel(row)).toBe('BROKEN，feat/broken，Agent 1，活跃任务 0，待办 0，目录丢失、服务异常');
    expect(row.statusColor).toBe('red');
  });
});
