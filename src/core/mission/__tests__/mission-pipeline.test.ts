/**
 * 单测：**有序任务管线**的 core 侧（core/mission/mission-pipeline.ts + manager.ts 的管线三口）。
 *
 * 本文件钉 SPEC 的五个钉子：
 *   ① **create / query / advance 三操作** —— 建管线（段全 pending 起步）、查（list/get）、
 *      推进（第一段走正常 confirm 路径激活到 running）；空段 / 不在册 mission 整体拒绝；
 *   ② **done → 下一段自动 confirm** —— 前段收尾（settle → complete 那一拍，不经显式 advance）
 *      终态扫描同步把下一段激活（phase running）；
 *   ③ **WIP 满拒 → 不推进无溢出；空位重试成功** —— 激活被拒不改归约（段保持 active 待重试），
 *      占用数不因拒绝而变化；撤回一条占用后显式 advance 重试同一段成功；
 *   ④ **幂等推进 + 级联补齐** —— 已过确认点的段直接对齐 active 不重复 confirm；
 *      连续收尾级联放段；全段收尾后 advance 回 stalled=true 且引用稳定（零写入）；
 *   ⑤ **依赖门零回归** —— 管线激活走 decideMission 正常路径：下一段挂着未满足的 depends_on
 *      时激活被拒（dependencies-unmet），门单收尾后重试成功（管线不绕任何既有守门）。
 *
 * 夹具照 dualtrack.test.ts / mission-wip-gate.test.ts：独立 store + createId 计数；
 * 占用者用 store.setState 手工置 confirmed（既有测试可接受做法 —— 只占名额不走相位机）。
 * 登记处纪律：afterEach 必撤（setPipelineWipLimitReader / setPipelineChangeListener）。
 *
 * @since task_1798220727984_47（mission_1798216997307_33 · 有序任务管线）。
 */

import {
  createMissionManager,
  setPipelineChangeListener,
  setPipelineWipLimitReader,
  MAX_PIPELINES,
  MAX_PIPELINE_SEGMENTS,
  missionPipelineAdvance,
  missionPipelineCreateDecision,
  type MissionManager,
  type MissionPipeline,
} from '../index';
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
function setup(options: { readonly wipLimit?: number } = {}): Fx {
  const store = createStore({ units: UNITS, missions: [], tasks: [] });
  const seq = { n: 0 };
  const rejections: CoreCommandRejection[] = [];
  // 局部常量接住窄化：闭包里读 options.wipLimit 会被重新放宽成 number | undefined。
  const wipLimit = options.wipLimit;
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}_t47_${++seq.n}`,
    onRejection: (rejection) => rejections.push(rejection),
    ...(wipLimit !== undefined ? { wipLimitReader: () => wipLimit } : {}),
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
function occupyMission(fx: Fx, title = '在制单'): MissionView {
  const created = fx.manager.createMission({ title, unitIds: ['u1'] });
  expect(created?.phase).toBe('pending');
  const id = (created as MissionView).id;
  fx.store.setState((state) => ({
    ...state,
    missions: state.missions.map((item) =>
      item.id === id ? { ...item, phase: 'confirmed' as const } : item
    ),
  }));
  const occupied = fx.store.getState().missions.find((item) => item.id === id);
  return occupied as MissionView;
}

const occupancyCount = (fx: Fx): number =>
  buildWipOccupancy({
    missions: fx.store.getState().missions,
    tasks: fx.store.getState().tasks ?? [],
    instanceId: null,
  }).count;

/** 建一条管线（成功路径），返回管线对象。 */
function createPipelineOf(
  manager: MissionManager,
  missions: readonly MissionView[],
  title?: string
): MissionPipeline {
  const outcome = manager.createPipeline({
    missionIds: missions.map((mission) => mission.id),
    ...(title !== undefined ? { title } : {}),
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

const segmentStatuses = (pipeline: MissionPipeline | null): readonly string[] =>
  (pipeline?.segments ?? []).map((segment) => segment.status);
const phaseOf = (fx: Fx, id: string): string | undefined =>
  fx.store.getState().missions.find((item) => item.id === id)?.phase;
const infoNotices = (fx: Fx): readonly string[] =>
  fx.store
    .getState()
    .notices.filter((notice) => notice.level === 'info')
    .map((notice) => notice.text);

afterEach(() => {
  // 登记处纪律：用例走构造参数读口，这里撤下登记处，防跨用例污染。
  setPipelineWipLimitReader(null);
  setPipelineChangeListener(null);
});

describe('有序任务管线 · core 侧（task_1798220727984_47）', () => {
  it('① create / query / advance 三操作：段全 pending 起步；空段与不在册 mission 整体拒', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '第一段');
    const m2 = newMission(fx.manager, '第二段');

    // 查空：还没建，清单为空。
    expect(fx.manager.listPipelines()).toEqual([]);

    // 建：全 pending 起步；title 可选。
    const pipeline = createPipelineOf(fx.manager, [m1, m2], '先骨架后填肉');
    expect(pipeline.id.startsWith('pipeline_')).toBe(true);
    expect(pipeline.title).toBe('先骨架后填肉');
    expect(segmentStatuses(pipeline)).toEqual(['pending', 'pending']);
    expect(fx.manager.getPipeline(pipeline.id)?.id).toBe(pipeline.id);
    expect(fx.manager.listPipelines().map((item) => item.id)).toEqual([pipeline.id]);

    // 推进：第一段走正常 confirm 路径（pending → running），第二段还在排队。
    const advanced = fx.manager.advancePipeline(pipeline.id);
    expect(segmentStatuses(advanced)).toEqual(['active', 'pending']);
    expect(phaseOf(fx, m1.id)).toBe('running');
    expect(phaseOf(fx, m2.id)).toBe('pending');
    expect(advanced?.segments[1]).toEqual({ missionId: m2.id, status: 'pending' });

    // 查单条不存在的：null + 拒绝台账（工具面翻成 pipeline_not_found）。
    expect(fx.manager.getPipeline('pipeline_ghost')).toBeNull();
    expect(fx.manager.advancePipeline('pipeline_ghost')).toBeNull();
    expect(fx.rejections.some((item) => item.code === 'pipeline-not-found')).toBe(true);

    // 拒：空段。
    const empty = fx.manager.createPipeline({ missionIds: [] });
    expect(empty.ok).toBe(false);
    if (empty.ok) throw new Error('不该成功');
    expect(empty.code).toBe('pipeline-rejected');
    expect(empty.issues.some((issue) => issue.includes('至少要有 1 段'))).toBe(true);

    // 拒：不在册 mission 整体拒（零部分推进 —— 名册里没有半条管线）。
    const before = fx.manager.listPipelines().length;
    const ghost = fx.manager.createPipeline({ missionIds: [m1.id, 'mission_ghost'] });
    expect(ghost.ok).toBe(false);
    if (ghost.ok) throw new Error('不该成功');
    expect(ghost.code).toBe('pipeline-rejected');
    expect(ghost.issues.some((issue) => issue.includes('mission_ghost'))).toBe(true);
    expect(fx.manager.listPipelines().length).toBe(before);
    expect(fx.rejections.some((item) => item.code === 'pipeline-rejected')).toBe(true);
  });

  it('② done → 下一段自动 confirm：终态扫描在收尾那一拍同步放段（不经显式 advance）', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '第一段');
    const m2 = newMission(fx.manager, '第二段');
    const pipeline = createPipelineOf(fx.manager, [m1, m2]);

    // 第一段激活（显式 advance 一次即可 —— 激活就是 decideMission(accept)）。
    fx.manager.advancePipeline(pipeline.id);
    expect(phaseOf(fx, m1.id)).toBe('running');

    // 第一段收尾 —— settle → complete 那一拍，终态扫描自动把第二段激活。
    finishMission(fx.manager, m1);

    expect(phaseOf(fx, m2.id)).toBe('running');
    expect(segmentStatuses(fx.manager.getPipeline(pipeline.id))).toEqual(['done', 'active']);
    // 激活留了痕（info Notice 点名「已激活」）。
    expect(
      infoNotices(fx).some((text) => text.includes(m2.id) && text.includes('已激活'))
    ).toBe(true);
  });

  it('③ WIP 满拒：段保持 active 待重试、占用零溢出；空位后显式 advance 重试成功', () => {
    const fx = setup({ wipLimit: 1 });
    const occupier = occupyMission(fx, '在制单');
    expect(occupancyCount(fx)).toBe(1);

    const m1 = newMission(fx.manager, '管线第一段');
    const m2 = newMission(fx.manager, '管线第二段');
    const pipeline = createPipelineOf(fx.manager, [m1, m2]);

    // 满载推进：归约把段 1 置 active（轮到它了），但 confirm 被 WIP 闸拒 ——
    //   m1 相位纹丝不动（pending）、占用不溢出（拒绝不占位）。
    const advanced = fx.manager.advancePipeline(pipeline.id);
    expect(segmentStatuses(advanced)).toEqual(['active', 'pending']);
    expect(phaseOf(fx, m1.id)).toBe('pending');
    expect(occupancyCount(fx)).toBe(1);
    expect(fx.rejections.some((item) => item.code === 'mission-wip-limit-reached')).toBe(true);
    // 拒绝留了痕（info Notice：保持待重试）。
    expect(
      infoNotices(fx).some((text) => text.includes('暂未激活') && text.includes(m1.id))
    ).toBe(true);

    // 释放：撤回占用者（confirmed → pending，名额归还），显式 advance 重试同一段。
    expect(fx.manager.withdrawMissionConfirmation(occupier.id)?.phase).toBe('pending');
    const retried = fx.manager.advancePipeline(pipeline.id);
    expect(phaseOf(fx, m1.id)).toBe('running');
    expect(segmentStatuses(retried)).toEqual(['active', 'pending']);

    // 第一段收尾：终态扫描激活第二段（这次有名额）。
    finishMission(fx.manager, m1);
    expect(phaseOf(fx, m2.id)).toBe('running');
  });

  it('④ 幂等推进 + 级联补齐：已确认段对齐 active 不重复 confirm；全收尾后 stalled 且零写入', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '一段');
    const m2 = newMission(fx.manager, '二段');
    const m3 = newMission(fx.manager, '三段');
    const pipeline = createPipelineOf(fx.manager, [m1, m2, m3]);

    // 断点制造：第一段被外部直接确认（管线还不知道）→ advance 幂等补齐：
    //   段对齐 active、**不**重复 confirm（m1 相位不被二次迁移）。
    expect(fx.manager.decideMission(m1.id, 'accept')?.phase).toBe('running');
    const aligned = fx.manager.advancePipeline(pipeline.id);
    expect(segmentStatuses(aligned)).toEqual(['active', 'pending', 'pending']);
    expect(phaseOf(fx, m1.id)).toBe('running');

    // 级联：m1 收尾 ⇒ m2 激活；m2 收尾 ⇒ m3 激活（连续两拍全由终态扫描接续）。
    finishMission(fx.manager, m1);
    expect(phaseOf(fx, m2.id)).toBe('running');
    finishMission(fx.manager, m2);
    expect(phaseOf(fx, m3.id)).toBe('running');
    expect(segmentStatuses(fx.manager.getPipeline(pipeline.id))).toEqual(['done', 'done', 'active']);

    // m3 收尾 ⇒ 全段 done；advance 回引用稳定（幂等 = 零写入），纯函数 stalled 直证。
    finishMission(fx.manager, m3);
    const settled = fx.manager.getPipeline(pipeline.id);
    expect(segmentStatuses(settled)).toEqual(['done', 'done', 'done']);
    const stalledRun = fx.manager.advancePipeline(pipeline.id);
    expect(stalledRun).toBe(settled);
    const pureAgain = missionPipelineAdvance(settled as MissionPipeline, () => 'done');
    expect(pureAgain.ok && pureAgain.stalled).toBe(true);
    expect(pureAgain.ok && pureAgain.toActivate).toEqual([]);
    expect(pureAgain.ok && pureAgain.pipeline).toBe(settled);
  });

  it('⑤ 依赖门零回归：下一段挂着未满足 depends_on 时激活被拒，门单收尾后重试成功', () => {
    const fx = setup();
    const m1 = newMission(fx.manager, '管线第一段');
    const gate = newMission(fx.manager, '需求门单');
    // m2 挂依赖：门单收尾（done）前不许确认 —— 既有 depends_on 语义（判据在 package，零改动）。
    const m2 = fx.manager.createMission({
      title: '被门挡的一段',
      unitIds: ['u1'],
      dependsOn: [gate.id],
    }) as MissionView;
    const pipeline = createPipelineOf(fx.manager, [m1, m2]);

    // 第一段激活 + 收尾 —— 终态扫描尝试激活 m2，被依赖门拒。
    fx.manager.advancePipeline(pipeline.id);
    expect(phaseOf(fx, m1.id)).toBe('running');
    finishMission(fx.manager, m1);

    expect(phaseOf(fx, m2.id)).toBe('pending');
    expect(segmentStatuses(fx.manager.getPipeline(pipeline.id))).toEqual(['done', 'active']);
    expect(
      fx.rejections.some((item) => item.code === 'dependencies-unmet' && item.targetId === m2.id)
    ).toBe(true);

    // 门单走正常路径收尾，然后显式 advance 重试：m2 过门激活。
    expect(fx.manager.decideMission(gate.id, 'accept')?.phase).toBe('running');
    finishMission(fx.manager, gate);
    expect(fx.manager.advancePipeline(pipeline.id)?.segments[1]).toEqual({
      missionId: m2.id,
      status: 'active',
    });
    expect(phaseOf(fx, m2.id)).toBe('running');
  });

  it('⑥ 判据表直证：建管线裁决三拒与上限常量（纯函数面）', () => {
    // 上限常量合同值。
    expect(MAX_PIPELINE_SEGMENTS).toBe(16);
    expect(MAX_PIPELINES).toBe(32);

    // 空 / 超长 / 不在册三拒（纯函数面）。
    const empty = missionPipelineCreateDecision({ missionIds: [], knownMissionIds: new Set(['m1']) });
    expect(empty.ok).toBe(false);
    const tooLong = missionPipelineCreateDecision({
      missionIds: Array.from({ length: MAX_PIPELINE_SEGMENTS + 1 }, (_, index) => `m${index}`),
      knownMissionIds: new Set(
        Array.from({ length: MAX_PIPELINE_SEGMENTS + 1 }, (_, index) => `m${index}`)
      ),
    });
    expect(tooLong.ok).toBe(false);
    const missing = missionPipelineCreateDecision({
      missionIds: ['m1', 'ghost'],
      knownMissionIds: new Set(['m1']),
    });
    expect(missing.ok).toBe(false);

    // manager 面：三条在册单正常成管线。
    const fx = setup();
    const missions = Array.from({ length: 3 }, (_, index) => newMission(fx.manager, `第${index}段`));
    const outcome = fx.manager.createPipeline({ missionIds: missions.map((mission) => mission.id) });
    expect(outcome.ok).toBe(true);
  });
});
