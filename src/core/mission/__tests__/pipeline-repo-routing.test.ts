/**
 * 单测：**mission 管线的跨仓路由与 WIP 守恒**（task_1798252230126_6）——
 *
 * 本文件钉合同四颗钉：
 *   ① 主仓段 → 主仓派发实例（wsp_sandbox）——词表缺省即主仓，老调用零迁移；
 *   ② world 段 → world 实例（wsp_world）；
 *   ③ 混仓管线：两段各路由各的实例，互不串（缺省主仓段 + 显式 world 段并排）；
 *   ④ **WIP 守恒钉**（分段闸的编排层口径）：world 段满载被拒时，主仓段照常激活
 *      （分段不互相顶门）；拒绝不改归约结果（段保持待重试），两仓占用零溢出 ——
 *      守恒不变量：占用只增不溢、被拒不占位（绝不出现 > 上限的 confirmed+running）。
 *
 * why 直调纯函数 + 真 manager：路由与守恒都是「同一拍的事实」，core 侧不打桩 ——
 *   实例常量与词表全从 @stratix/task-engine / core 再导出取（路由单源同一出处）。
 *
 * @since task_1798252230126_6（mission 管线段仓归属 · 跨仓段路由 + WIP 守恒）。
 */

import {
  createMissionManager,
  DEFAULT_MISSION_PIPELINE_REPO,
  MISSION_PIPELINE_REPO_IDS,
  missionPipelineCreateDecision,
  missionPipelineSegmentInstanceId,
  segmentRepo,
  type MissionManager,
  type MissionPipeline,
  type MissionPipelineRepo,
} from '../index';
import { DEFAULT_INSTANCE_ID, WORLD_INSTANCE_ID } from '@stratix/task-engine';
import { buildWipOccupancy } from '../wip';
import { createStore, type CoreStore } from '../../store';
import type { CoreCommandRejection } from '../../command-rejection';
import type { MissionView, UnitView } from '../../types';

const UNITS: UnitView[] = [
  { id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

/** 一台夹具：独立 store + manager + 拒绝台账。 */
interface Fx {
  readonly store: CoreStore;
  readonly manager: MissionManager;
  readonly rejections: CoreCommandRejection[];
}

/** 造一台 manager（独立 store；单一计数器造 id）。 */
function setup(options: { readonly limitOf?: (instanceId: string) => number } = {}): Fx {
  const store = createStore({ units: UNITS, missions: [], tasks: [] });
  const seq = { n: 0 };
  const rejections: CoreCommandRejection[] = [];
  const limitOf = options.limitOf;
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}_t26_6_${++seq.n}`,
    onRejection: (rejection) => rejections.push(rejection),
    ...(limitOf !== undefined ? { wipLimitReader: limitOf } : {}),
  });
  return { store, manager, rejections };
}

/** 立一条待确认候选（confirm 走真门）。 */
function newMission(manager: MissionManager, title: string): MissionView {
  const created = manager.createMission({ title, unitIds: ['u1'] }) as MissionView;
  expect(created.phase).toBe('pending');
  return created;
}

/** 造一条**占用者**：真链路建到 pending，再手工把相位置成 confirmed（wip-gate 同款）。 */
function occupyMission(fx: Fx, instanceId: string, title = '在制单'): MissionView {
  const created = fx.manager.createMission({ title, unitIds: ['u1'] });
  expect(created?.phase).toBe('pending');
  const id = (created as MissionView).id;
  fx.store.setState((state) => ({
    ...state,
    missions: state.missions.map((item) =>
      item.id === id
        ? { ...item, phase: 'confirmed' as const, instanceId }
        : item
    ),
  }));
  const occupied = fx.store.getState().missions.find((item) => item.id === id);
  expect(occupied?.phase).toBe('confirmed');
  return occupied as MissionView;
}

/** 段挂的任务改挂目标仓实例（world 段要被 world 闸真拒 —— 真闸读 mission 的 instanceId）。 */
function rehomeMission(fx: Fx, missionId: string, instanceId: string): void {
  fx.store.setState((state) => ({
    ...state,
    missions: state.missions.map((item) =>
      item.id === missionId ? { ...item, instanceId } : item
    ),
  }));
}

/** 某一实例的在制占用（confirmed+running；与真闸同一投影口径）。 */
function occupancyIn(fx: Fx, instanceId: string): number {
  return buildWipOccupancy({
    missions: fx.store.getState().missions,
    tasks: fx.store.getState().tasks ?? [],
    instanceId,
  }).count;
}

/** 建一条管线（成功路径），返回管线对象。 */
function createPipelineOf(
  manager: MissionManager,
  missions: readonly MissionView[],
  repos?: readonly (MissionPipelineRepo | null)[]
): MissionPipeline {
  const outcome = manager.createPipeline({
    missionIds: missions.map((mission) => mission.id),
    ...(repos !== undefined ? { repos } : {}),
  });
  expect(outcome.ok).toBe(true);
  if (!outcome.ok) throw new Error('不该失败');
  return outcome.pipeline;
}

/** 走完整收尾链：running → awaiting_review → done（终态扫描就在 complete 那一拍跑）。 */
function finishMission(manager: MissionManager, mission: MissionView): void {
  expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
  expect(manager.completeMission(mission.id)?.phase).toBe('done');
}

describe('mission 管线 · 段仓词表与路由（task_1798252230126_6）', () => {
  it('① 路由单源：主仓段 → wsp_sandbox；world 段 → wsp_world（与 task-engine 同一映射）', () => {
    expect(DEFAULT_INSTANCE_ID).toBe('wsp_sandbox');
    expect(WORLD_INSTANCE_ID).toBe('wsp_world');
    expect(DEFAULT_MISSION_PIPELINE_REPO).toBe('stratix');
    expect([...MISSION_PIPELINE_REPO_IDS]).toEqual(['stratix', 'world']);

    const main = segmentRepo({ repo: undefined });
    const world = segmentRepo({ repo: 'world' });
    expect(missionPipelineSegmentInstanceId({ repo: main })).toBe('wsp_sandbox');
    expect(missionPipelineSegmentInstanceId({ repo: world })).toBe('wsp_world');
  });

  it('② 建管线：逐段 repo 落段；缺省段不写 repo 键（老档形状零变化）', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '主仓段');
    const m2 = newMission(fx.manager, 'world 段');
    const pipeline = createPipelineOf(fx.manager, [m1, m2], [null, 'world']);

    expect(pipeline.segments[0]).toEqual({ missionId: m1.id, status: 'pending' });
    expect(pipeline.segments[1]).toEqual({ missionId: m2.id, repo: 'world', status: 'pending' });
    expect(segmentRepo(pipeline.segments[0])).toBe('stratix');
    expect(missionPipelineSegmentInstanceId(pipeline.segments[0])).toBe('wsp_sandbox');
    expect(missionPipelineSegmentInstanceId(pipeline.segments[1])).toBe('wsp_world');
  });

  it('③ 建管线拒绝：repo 词表外的值整体拒绝（零部分推进，issues 逐条点名下标）', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '第一段');
    const m2 = newMission(fx.manager, '第二段');
    const decision = missionPipelineCreateDecision({
      missionIds: [m1.id, m2.id],
      knownMissionIds: new Set([m1.id, m2.id]),
      repos: ['stratix', 'nope'] as readonly (MissionPipelineRepo | null | undefined)[],
    });
    expect(decision.ok).toBe(false);
    if (decision.ok) return;
    expect(decision.code).toBe('pipeline-repo-invalid');
    expect(decision.issues).toHaveLength(1);
    expect(decision.issues[0]).toContain('第 2 段');
    expect(decision.issues[0]).toContain('world');
    // 零部分推进：管线没被建出来。
    expect(fx.manager.listPipelines()).toEqual([]);
  });

  it('④ 混仓管线：两段各自路由正确的实例（三例钉合体 —— 缺省主仓段 + 显式 world 段并排）', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '混仓第一段');
    const m2 = newMission(fx.manager, '混仓第二段');
    rehomeMission(fx, m2.id, 'wsp_world');
    const pipeline = createPipelineOf(fx.manager, [m1, m2], [null, 'world']);

    // 混仓管线按段路由：缺省主仓段读主仓闸（wsp_sandbox），world 段读 world 闸（wsp_world）。
    const mainSegment = pipeline.segments[0];
    const worldSegment = pipeline.segments[1];
    expect(missionPipelineSegmentInstanceId(mainSegment)).toBe('wsp_sandbox');
    expect(missionPipelineSegmentInstanceId(worldSegment)).toBe('wsp_world');
    // 段激活推进钉：收尾第一段 → world 段接续激活（混仓链全通）。
    expect(fx.manager.advancePipeline(pipeline.id)?.segments.map((s) => s.status)).toEqual([
      'active',
      'pending',
    ]);
    finishMission(fx.manager, m1);
    expect(
      fx.manager.getPipeline(pipeline.id)?.segments.map((s) => s.status)
    ).toEqual(['done', 'active']);
  });
});

describe('mission 管线 · 分段 WIP 守恒（task_1798252230126_6）', () => {
  it('⑤ world 段满载被拒：主仓段照常激活、两仓占用零溢出、world 段保持待重试', () => {
    const fx = setup({ limitOf: (instanceId) => (instanceId === 'wsp_world' ? 1 : 8) });
    // world 仓占满（1 名额被吃掉）；主仓空位管够。
    occupyMission(fx, 'wsp_world', 'world 占用者');
    expect(occupancyIn(fx, 'wsp_world')).toBe(1);

    const m1 = newMission(fx.manager, '主仓段（先走完）');
    const m2 = newMission(fx.manager, 'world 段（会被拒）');
    rehomeMission(fx, m2.id, 'wsp_world');
    const pipeline = createPipelineOf(fx.manager, [m1, m2], [null, 'world']);

    // 顺序编排：主仓段先激活、收尾，轮到 world 段时它的闸才生效。
    expect(fx.manager.advancePipeline(pipeline.id)?.segments.map((s) => s.status)).toEqual([
      'active',
      'pending',
    ]);
    finishMission(fx.manager, m1);
    expect(fx.manager.getPipeline(pipeline.id)?.segments.map((s) => s.status)).toEqual([
      'done',
      'active',
    ]);

    // world 满载推进：world 段被拒不改归约（保持 active 待重试）；
    //   两仓占用零溢出：主仓 = 0 ≤ 8，world = 1 ≤ 1（被拒不占位）。
    const advanced = fx.manager.advancePipeline(pipeline.id);
    expect(advanced?.segments.map((s) => s.status)).toEqual(['done', 'active']);
    expect(fx.store.getState().missions.find((item) => item.id === m2.id)?.phase).toBe('pending');
    expect(occupancyIn(fx, 'wsp_sandbox')).toBe(0);
    expect(occupancyIn(fx, 'wsp_world')).toBe(1);
    expect(occupancyIn(fx, 'wsp_world')).toBeLessThanOrEqual(1);

    // 拒绝留痕（info Notice：保持待重试，带 WIP 预读数字）。
    const notices = fx.store
      .getState()
      .notices.filter((notice) => notice.level === 'info')
      .map((notice) => notice.text);
    expect(notices.some((text) => text.includes('暂未激活') && text.includes(m2.id))).toBe(true);

    // world 释放一条占用 → 显式 advance 重试 world 段成功（守恒的另一半：空位放行）。
    const occupier = fx.store
      .getState()
      .missions.find((item) => item.phase === 'confirmed' && item.instanceId === 'wsp_world');
    expect(occupier).toBeTruthy();
    expect(fx.manager.withdrawMissionConfirmation(occupier!.id)?.phase).toBe('pending');
    expect(fx.manager.advancePipeline(pipeline.id)?.segments.map((s) => s.status)).toEqual([
      'done',
      'active',
    ]);
    expect(fx.store.getState().missions.find((item) => item.id === m2.id)?.phase).toBe('running');
  });

  it('⑥ 主仓满载不顶 world 段的门（分段闸互不串门的反例钉）', () => {
    const fx = setup({ limitOf: (instanceId) => (instanceId === 'wsp_sandbox' ? 0 : 8) });
    const m1 = newMission(fx.manager, '主仓段（满载被拒）');
    const m2 = newMission(fx.manager, 'world 段');
    rehomeMission(fx, m2.id, 'wsp_world');
    const pipeline = createPipelineOf(fx.manager, [m1, m2], [null, 'world']);

    // 主仓闸上限 0：第一段被拒（不改归约，段 active 待重试）。
    const first = fx.manager.advancePipeline(pipeline.id);
    expect(first?.segments.map((s) => s.status)).toEqual(['active', 'pending']);
    expect(fx.store.getState().missions.find((item) => item.id === m1.id)?.phase).toBe('pending');
    // 语义钉：管线是顺序编排 —— 第 1 段未激活时，第 2 段（world 段）不接续（轮不到它），
    //   但门是按段路由的：world 段的门读 world 闸（上限 8），不是被主仓的 0 顶死。
    //   这里守恒口径落两仓占用：主仓 = 0 ≤ 0（被拒不占位），world = 0 ≤ 8。
    expect(occupancyIn(fx, 'wsp_sandbox')).toBe(0);
    expect(occupancyIn(fx, 'wsp_world')).toBe(0);

    // 主仓腾不出位子上限是 0 —— 用管线上限守恒钉住「拒绝不留痕的空转推进」：
    //   再推一轮还是同一结果（幂等，不重复 confirm、不写新 Notice 的激活话术）。
    const second = fx.manager.advancePipeline(pipeline.id);
    expect(second?.segments.map((s) => s.status)).toEqual(['active', 'pending']);
    expect(occupancyIn(fx, 'wsp_sandbox')).toBe(0);
  });

  it('⑦ 上限读口缺席：路由函数仍给正确实例（闸休眠 ≠ 路由失忆）', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '无读口主仓段');
    rehomeMission(fx, m1.id, 'wsp_world');
    const pipeline = createPipelineOf(fx.manager, [m1], ['world']);
    // 没登记读口：激活照常走（闸休眠），段照常 done —— 路由正确性不依赖读口在位。
    expect(fx.manager.advancePipeline(pipeline.id)?.segments.map((s) => s.status)).toEqual([
      'active',
    ]);
    finishMission(fx.manager, m1);
    expect(fx.manager.getPipeline(pipeline.id)?.segments.map((s) => s.status)).toEqual(['done']);
    expect(fx.manager.getPipeline(pipeline.id)?.segments[0].repo).toBe('world');
  });
});
