/**
 * 文件职责：需求门依赖的判定（task_1797091811197_5）—— 门依赖**只有 'done' 才算满足**，
 *   普通依赖的口径一字不变（cancelled 依旧算满足，防"为放行而改判定"）。
 * 输入：编组任务与其依赖编组任务（相位任意）+ 可选的「门依赖信息」参数
 *   （gateDependencyIds：哪些依赖是门；gateKinds：门种类 —— 调用方从需求门账本读出来喂进来）。
 * 输出：依赖明细（satisfied / reason / gateKind）、缺失依赖清单、解锁判定、就绪队列的 ready/blocked 划分。
 * 禁止事项：
 *   1. 不给编组任务加第二份门状态字段 —— 「哪些依赖是门」由调用方从账本读，引擎只判满足与否；
 *   2. 不改普通依赖的判据 —— cancelled 依旧算满足（这条是回归保护）；
 *   3. 不在引擎里认账本（引擎不认识需求门账本）。
 */

import {
  GATE_DEPENDENCY_NOT_PASSED,
  buildMissionQueue,
  findMissingDependencies,
  isMissionUnlocked,
  resolveMissionDependencies,
  type MissionGateDependencyOptions,
  type MissionPhase,
  type MissionView,
} from '@stratix-rts/task-engine';

function missionAt(id: string, phase: MissionPhase, patch: Partial<MissionView> = {}): MissionView {
  return { id, title: `编组任务 ${id}`, unitIds: ['unit_1'], createdAt: 1, phase, ...patch };
}

/** 门依赖信息：只有 'gate-1' 是门（需求澄清门）。 */
const GATE_OPTIONS: MissionGateDependencyOptions = {
  gateDependencyIds: new Set(['gate-1']),
  gateKinds: new Map([['gate-1', 'requirement-clarify']]),
};

function dependentOn(depId: string): MissionView {
  return missionAt('downstream', 'pending', { dependsOn: [depId] });
}

describe('门依赖的满足判据：只有 done 才算门通过', () => {
  it('门依赖 cancelled（门被取消 / 问初交付验证失败派生）⇒ 不满足，带机器可读原因与门种类', () => {
    const target = dependentOn('gate-1');
    const gate = missionAt('gate-1', 'cancelled');
    const deps = resolveMissionDependencies(target, [gate], GATE_OPTIONS);
    expect(deps).toEqual([
      {
        id: 'gate-1',
        shortId: 'gate-1',
        title: '编组任务 gate-1',
        phase: 'cancelled',
        satisfied: false,
        gateKind: 'requirement-clarify',
        reason: GATE_DEPENDENCY_NOT_PASSED,
      },
    ]);
    expect(findMissingDependencies(target, [gate], GATE_OPTIONS)).toEqual(['gate-1']);
    expect(isMissionUnlocked(target, [gate], GATE_OPTIONS)).toBe(false);
  });

  it('门依赖 awaiting_review / running / confirmed / pending ⇒ 一律不满足', () => {
    for (const phase of ['awaiting_review', 'running', 'confirmed', 'pending'] as MissionPhase[]) {
      const target = dependentOn('gate-1');
      const gate = missionAt('gate-1', phase);
      const [dep] = resolveMissionDependencies(target, [gate], GATE_OPTIONS);
      expect(dep.satisfied).toBe(false);
      expect(dep.reason).toBe(GATE_DEPENDENCY_NOT_PASSED);
      expect(dep.gateKind).toBe('requirement-clarify');
      expect(findMissingDependencies(target, [gate], GATE_OPTIONS)).toEqual(['gate-1']);
    }
  });

  it('门依赖 done ⇒ 满足（门过了才放行下游），不带未满足原因', () => {
    const target = dependentOn('gate-1');
    const gate = missionAt('gate-1', 'done');
    const [dep] = resolveMissionDependencies(target, [gate], GATE_OPTIONS);
    expect(dep.satisfied).toBe(true);
    expect(dep.reason).toBeUndefined();
    expect(dep.gateKind).toBe('requirement-clarify');
    expect(findMissingDependencies(target, [gate], GATE_OPTIONS)).toEqual([]);
    expect(isMissionUnlocked(target, [gate], GATE_OPTIONS)).toBe(true);
  });

  it('门那条不在名册里（被撤下 / 删了）⇒ 仍不满足：门没了不等于门过了', () => {
    const target = dependentOn('gate-1');
    const [dep] = resolveMissionDependencies(target, [], GATE_OPTIONS);
    expect(dep.satisfied).toBe(false);
    expect(dep.reason).toBe(GATE_DEPENDENCY_NOT_PASSED);
    expect(dep.phase).toBeNull();
  });

  it('普通依赖的判据一字不变：cancelled 依旧算满足（回归保护，防"为放行而改判定"）', () => {
    const target = dependentOn('dep-1');
    const dep = missionAt('dep-1', 'cancelled');
    const [status] = resolveMissionDependencies(target, [dep], GATE_OPTIONS);
    expect(status.satisfied).toBe(true);
    expect(status.reason).toBeUndefined();
    expect(status.gateKind).toBeUndefined();
    expect(findMissingDependencies(target, [dep], GATE_OPTIONS)).toEqual([]);
    expect(isMissionUnlocked(target, [dep], GATE_OPTIONS)).toBe(true);
  });

  it('普通依赖未满足时没有 reason 字段（门判据不外溢）', () => {
    const target = dependentOn('dep-1');
    const dep = missionAt('dep-1', 'running');
    const [status] = resolveMissionDependencies(target, [dep], GATE_OPTIONS);
    expect(status.satisfied).toBe(false);
    expect(status.reason).toBeUndefined();
    expect(status.gateKind).toBeUndefined();
  });

  it('不传门信息参数 ⇒ 行为与旧口径逐字一致（cancelled 的门依赖依旧算满足）', () => {
    const target = dependentOn('gate-1');
    const gate = missionAt('gate-1', 'cancelled');
    const [status] = resolveMissionDependencies(target, [gate]);
    expect(status.satisfied).toBe(true);
    expect(status.reason).toBeUndefined();
    expect(findMissingDependencies(target, [gate])).toEqual([]);
  });

  it('普通依赖与门依赖混在一起：只卡门依赖那条', () => {
    const target = missionAt('downstream', 'pending', { dependsOn: ['dep-1', 'gate-1'] });
    const deps = resolveMissionDependencies(
      target,
      [missionAt('dep-1', 'done'), missionAt('gate-1', 'cancelled')],
      GATE_OPTIONS
    );
    expect(deps.map((dep) => [dep.id, dep.satisfied])).toEqual([
      ['dep-1', true],
      ['gate-1', false],
    ]);
    expect(findMissingDependencies(target, [missionAt('dep-1', 'done'), missionAt('gate-1', 'cancelled')], GATE_OPTIONS)).toEqual(['gate-1']);
  });
});

describe('就绪队列：门没过的任务不进 ready', () => {
  it('带门信息时，门没过的 pending 任务落在 blocked 而不是 ready', () => {
    const missions = [
      missionAt('gate-1', 'cancelled'),
      missionAt('downstream', 'pending', { dependsOn: ['gate-1'] }),
      missionAt('free', 'pending'),
    ];
    const gated = buildMissionQueue(missions, undefined, 2, GATE_OPTIONS);
    expect(gated.ready.map((mission) => mission.id)).toEqual(['free']);
    expect(gated.blocked.map((blockage) => blockage.mission.id)).toEqual(['downstream']);
    expect(gated.blocked[0]?.dependencies[0]?.reason).toBe(GATE_DEPENDENCY_NOT_PASSED);

    // 不传门信息 ⇒ 旧口径（门依赖算满足 ⇒ 进 ready；ready 按 id 排序）。
    const legacy = buildMissionQueue(missions, undefined, 2);
    expect(legacy.ready.map((mission) => mission.id)).toEqual(['downstream', 'free']);
  });
});
