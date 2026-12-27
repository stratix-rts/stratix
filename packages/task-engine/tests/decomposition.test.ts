import {
  DEFAULT_INSTANCE_ID,
  MAX_DECOMPOSITION_CHILDREN,
  MIN_DECOMPOSITION_CHILDREN,
  applyMissionAction,
  evaluateParentMissionCompletion,
  materializeMissionDecomposition,
  validateMissionDecomposition,
  type MissionDecompositionIssue,
  type MissionDecompositionPlan,
  type MissionDecompositionSpec,
  type MissionPhase,
  type MissionView,
} from '@stratix-rts/task-engine';

const PARENT_ID = 'mission_parent';

function childSpec(key: string, patch: Partial<MissionDecompositionSpec> = {}): MissionDecompositionSpec {
  return {
    key,
    title: `child ${key}`,
    unitIds: [],
    brief: {
      requirements: `requirements of ${key}`,
      acceptance: `acceptance of ${key}`,
      deliverables: `deliverables of ${key}`,
      constraints: `constraints of ${key}`,
    },
    ...patch,
  };
}

function parentAt(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: PARENT_ID,
    title: 'parent',
    phase: 'confirmed',
    unitIds: ['unit_1'],
    createdAt: 1,
    priority: 'P1',
    instanceId: 'wsp_a',
    ...patch,
  };
}

function childAt(
  parentId: string,
  id: string,
  phase: MissionPhase,
  patch: Partial<MissionView> = {},
): MissionView {
  return {
    id,
    title: id,
    phase,
    unitIds: ['unit_1'],
    createdAt: 1,
    parentId,
    instanceId: 'wsp_a',
    ...patch,
  };
}

type Validation = ReturnType<typeof validateMissionDecomposition>;

function expectPlan(result: Validation): MissionDecompositionPlan {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(`unexpected issues: ${JSON.stringify(result.issues)}`);
  return result.plan;
}

function issuesOf(result: Validation): MissionDecompositionIssue[] {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error('unexpected plan');
  return [...result.issues];
}

describe('decomposition contract validation', () => {
  it('keeps the declared bounds at two..six children', () => {
    expect(MIN_DECOMPOSITION_CHILDREN).toBe(2);
    expect(MAX_DECOMPOSITION_CHILDREN).toBe(6);
  });

  it('accepts a valid two-child plan, preserving input order and normalizing fields', () => {
    const plan = expectPlan(validateMissionDecomposition([
      childSpec(' b ', { unitIds: ['u1', 'u1', '', 'u2'] }),
      childSpec('a', { dependsOnKeys: [' b '] }),
    ]));
    expect(plan.children.map((child) => child.key)).toEqual(['b', 'a']);
    expect(plan.children[0].title).toBe('child  b');
    expect(plan.children[0].unitIds).toEqual(['u1', 'u2']);
    expect(plan.children[0].brief).toEqual({
      requirements: 'requirements of  b',
      acceptance: 'acceptance of  b',
      deliverables: 'deliverables of  b',
      constraints: 'constraints of  b',
    });
    expect(plan.children[1].dependsOnKeys).toEqual(['b']);
  });

  it('keeps legal empty unitIds as a draft to assign', () => {
    const plan = expectPlan(validateMissionDecomposition([childSpec('a'), childSpec('b')]));
    expect(plan.children.every((child) => child.unitIds.length === 0)).toBe(true);
    expect(plan.children[0].unitIds).toEqual([]);
  });

  it('accepts a six-child diamond DAG at the maximum', () => {
    const plan = expectPlan(validateMissionDecomposition([
      childSpec('a', { dependsOnKeys: ['b', 'c'] }),
      childSpec('b', { dependsOnKeys: ['d'] }),
      childSpec('c', { dependsOnKeys: ['d'] }),
      childSpec('d', { dependsOnKeys: ['e'] }),
      childSpec('e'),
      childSpec('f', { dependsOnKeys: ['a'] }),
    ]));
    expect(plan.children).toHaveLength(6);
    expect(plan.children[5].dependsOnKeys).toEqual(['a']);
  });

  it('rejects one and seven children with a structured count issue', () => {
    for (const count of [1, 7]) {
      const specs = Array.from({ length: count }, (_, index) => childSpec(`k${index}`));
      const result = validateMissionDecomposition(specs);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.issues).toEqual([{
          code: 'children-count',
          key: null,
          detail: `${count} (allowed ${MIN_DECOMPOSITION_CHILDREN}..${MAX_DECOMPOSITION_CHILDREN})`,
        }]);
      }
    }
  });

  it('rejects any missing brief segment by name', () => {
    for (const field of ['requirements', 'acceptance', 'deliverables', 'constraints'] as const) {
      const spec = childSpec('a');
      const result = validateMissionDecomposition([
        childSpec('a', { brief: { ...spec.brief, [field]: '   ' } }),
        childSpec('b'),
      ]);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.issues).toEqual([{ code: 'missing-brief', key: 'a', detail: field }]);
      }
    }
    const empty = validateMissionDecomposition([childSpec('a', { brief: {} }), childSpec('b')]);
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.issues).toEqual([{
        code: 'missing-brief',
        key: 'a',
        detail: 'requirements,acceptance,deliverables,constraints',
      }]);
    }
  });

  it('rejects empty and duplicate client keys without dropping the input', () => {
    const result = validateMissionDecomposition([childSpec('  '), childSpec('a'), childSpec('a')]);
    expect(issuesOf(result)).toEqual([
      { code: 'missing-key', key: null, detail: 'index 0' },
      { code: 'duplicate-key', key: 'a', detail: 'index 2' },
    ]);
  });

  it('rejects an empty title', () => {
    const result = validateMissionDecomposition([childSpec('a', { title: '   ' }), childSpec('b')]);
    expect(issuesOf(result)).toEqual([{ code: 'missing-title', key: 'a', detail: 'index 0' }]);
  });

  it('rejects unknown, self and duplicate dependencies', () => {
    const result = validateMissionDecomposition([
      childSpec('a', { dependsOnKeys: ['a', 'ghost', 'b', 'b'] }),
      childSpec('b'),
    ]);
    expect(issuesOf(result)).toEqual([
      { code: 'self-dependency', key: 'a', detail: 'a' },
      { code: 'unknown-dependency', key: 'a', detail: 'ghost' },
      { code: 'duplicate-dependency', key: 'a', detail: 'b' },
    ]);
  });

  it('rejects circular dependencies and names the cycle path', () => {
    const result = validateMissionDecomposition([
      childSpec('a', { dependsOnKeys: ['c'] }),
      childSpec('b', { dependsOnKeys: ['a'] }),
      childSpec('c', { dependsOnKeys: ['b'] }),
    ]);
    const issues = issuesOf(result);
    expect(issues.map((issue) => issue.code)).toEqual([
      'circular-dependency', 'circular-dependency', 'circular-dependency',
    ]);
    expect(issues.map((issue) => issue.key)).toEqual(['a', 'b', 'c']);
    expect(issues[0].detail).toContain('a -> ');
  });

  it('collects all issues in one structured failure', () => {
    const result = validateMissionDecomposition([
      childSpec('a', { title: ' ' }),
      childSpec('b', { dependsOnKeys: ['zzz'] }),
    ]);
    expect(issuesOf(result)).toEqual([
      { code: 'missing-title', key: 'a', detail: 'index 0' },
      { code: 'unknown-dependency', key: 'b', detail: 'zzz' },
    ]);
  });
});

describe('decomposition materialization', () => {
  const missionIds = { a: 'mission_a', b: 'mission_b' };

  function twoChildPlan(): MissionDecompositionPlan {
    return expectPlan(validateMissionDecomposition([
      childSpec('a', { unitIds: ['u1'] }),
      childSpec('b', { unitIds: ['u1'], dependsOnKeys: ['a'] }),
    ]));
  }

  function materialize(parent: MissionView, plan: MissionDecompositionPlan, at = 42) {
    const result = materializeMissionDecomposition({ parent, plan, missionIds, at });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`unexpected issues: ${JSON.stringify(result.issues)}`);
    return result;
  }

  it('materializes parentId, real dependsOn ids and the audit record', () => {
    const parent = parentAt();
    const result = materialize(parent, twoChildPlan());
    expect(result.children.map((child) => child.id)).toEqual(['mission_a', 'mission_b']);
    expect(result.children.every((child) => child.parentId === PARENT_ID)).toBe(true);
    expect(result.children[0].dependsOn).toBeUndefined();
    expect(result.children[1].dependsOn).toEqual(['mission_a']);
    expect(result.children.every((child) => child.createdAt === 42)).toBe(true);
    expect(result.children.every((child) => child.instanceId === 'wsp_a')).toBe(true);
    expect(result.children.every((child) => child.priority === 'P1')).toBe(true);
    expect(result.children[0].phase).toBe('pending');
    expect(result.parent).not.toBe(parent);
    expect(result.parent.decomposition).toEqual({
      at: 42,
      children: [
        { key: 'a', missionId: 'mission_a' },
        { key: 'b', missionId: 'mission_b' },
      ],
    });
    const { decomposition, ...rest } = result.parent;
    expect(decomposition).toBeDefined();
    expect(rest).toEqual(parent);
  });

  it('keeps legal empty unitIds as draft children', () => {
    const plan = expectPlan(validateMissionDecomposition([childSpec('a'), childSpec('b')]));
    const result = materialize(parentAt(), plan);
    expect(result.children.every((child) => child.phase === 'draft')).toBe(true);
  });

  it('treats a missing unitIds as an empty list (draft); inheriting the parent units is the caller job (core)', () => {
    // task_1796772010500_5：spec.unitIds 可缺省，但包自己**不**继承父任务单位（父任务带着 unit_1）——
    // 继承要对着战场上的单位对账，那是 core 的 decomposeMission 的事；这里只保证缺省归一成空列表。
    const bare: MissionDecompositionSpec = { key: 'a', title: 'child a', brief: childSpec('a').brief };
    const plan = expectPlan(validateMissionDecomposition([bare, childSpec('b')]));
    expect(plan.children[0].unitIds).toEqual([]);
    const result = materialize(parentAt(), plan);
    expect(result.children[0]).toMatchObject({ phase: 'draft', unitIds: [] });
  });

  it('lets child specs override priority and instance, otherwise inherits the parent', () => {
    const plan = expectPlan(validateMissionDecomposition([
      childSpec('a', { priority: 'P0', instanceId: 'wsp_b' }),
      childSpec('b'),
    ]));
    const result = materialize(parentAt(), plan);
    expect(result.children[0].priority).toBe('P0');
    expect(result.children[0].instanceId).toBe('wsp_b');
    expect(result.children[1].priority).toBe('P1');
    expect(result.children[1].instanceId).toBe('wsp_a');

    const legacy = materialize(parentAt({ priority: undefined, instanceId: undefined }), plan);
    expect(legacy.children[0].priority).toBe('P0');
    expect(legacy.children[1].priority).toBeUndefined();
    expect(legacy.children.every((child) => child.instanceId)).toBe(false);
  });

  it('does not mutate the parent or plan inputs', () => {
    const parent = Object.freeze(parentAt());
    const plan = Object.freeze({ children: [...twoChildPlan().children] });
    const result = materialize(parent, plan);
    expect(result.ok).toBe(true);
    expect(parent.decomposition).toBeUndefined();
    expect(plan.children[1].dependsOnKeys).toEqual(['a']);
  });

  it('rejects id mapping errors without producing a partial tree', () => {
    const plan = twoChildPlan();
    const cases: readonly {
      readonly missionIds: Readonly<Record<string, string>>;
      readonly issues: readonly MissionDecompositionIssue[];
    }[] = [
      {
        missionIds: { b: 'mission_b' },
        issues: [{ code: 'missing-mission-id', key: 'a', detail: 'a' }],
      },
      {
        missionIds: { a: '   ', b: 'mission_b' },
        issues: [{ code: 'missing-mission-id', key: 'a', detail: 'a' }],
      },
      {
        missionIds: { a: 'mission_a', b: 'mission_b', ghost: 'mission_g' },
        issues: [{ code: 'unknown-mission-id-key', key: 'ghost' }],
      },
      {
        missionIds: { a: 'mission_same', b: 'mission_same' },
        issues: [{ code: 'duplicate-mission-id', key: 'a', detail: 'mission_same <- a, b' }],
      },
      {
        missionIds: { a: PARENT_ID, b: 'mission_b' },
        issues: [{ code: 'parent-id-in-mapping', key: 'a', detail: PARENT_ID }],
      },
    ];
    for (const testCase of cases) {
      const result = materializeMissionDecomposition({
        parent: parentAt(), plan, missionIds: testCase.missionIds, at: 42,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect([...result.issues]).toEqual(testCase.issues);
    }
  });

  it('refuses terminal parents and repeated decomposition', () => {
    const plan = twoChildPlan();
    expect(materializeMissionDecomposition({
      parent: parentAt({ phase: 'done' }), plan, missionIds, at: 42,
    })).toEqual({
      ok: false,
      issues: [{ code: 'parent-terminal', key: null, detail: 'done' }],
    });
    expect(materializeMissionDecomposition({
      parent: parentAt({ decomposition: { at: 1, children: [] } }), plan, missionIds, at: 42,
    })).toEqual({
      ok: false,
      issues: [{ code: 'parent-already-decomposed', key: null, detail: PARENT_ID }],
    });
  });

  it('refuses an invalid plan instead of materializing it', () => {
    const badPlan = { children: [childSpec('a')] } as unknown as MissionDecompositionPlan;
    const result = materializeMissionDecomposition({
      parent: parentAt(), plan: badPlan, missionIds: { a: 'mission_a' }, at: 42,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((issue) => issue.code)).toEqual(['children-count']);
    }
  });

  it('replays the materialized tree through the state machine and gates the parent', () => {
    const parent = parentAt();
    const result = materialize(parent, twoChildPlan());
    const drive = (mission: MissionView): MissionView => {
      let current = mission;
      for (const decision of ['accept'] as const) {
        current = applyMissionAction(current, { type: 'decide', decision }).next;
      }
      current = applyMissionAction(current, { type: 'start' }).next;
      // @since task_1797009318241_10：任务完成回报只落待复核（settle），
      // done 只认复核后的显式关闭（complete）—— 两拍，不是一拍。
      current = applyMissionAction(current, { type: 'settle' }).next;
      return applyMissionAction(current, { type: 'complete' }).next;
    };
    const doneA = drive(result.children[0]);
    expect(doneA.phase).toBe('done');
    expect(evaluateParentMissionCompletion(parent, [doneA, result.children[1]]).allowed).toBe(false);
    const doneB = drive(result.children[1]);
    expect(evaluateParentMissionCompletion(parent, [doneA, doneB]).allowed).toBe(true);
  });
});

describe('parent aggregation gate', () => {
  it('keeps childless missions completable', () => {
    const parent = parentAt();
    const allowed = { allowed: true, reason: 'ok', incompleteChildIds: [], cancelledChildIds: [] };
    expect(evaluateParentMissionCompletion(parent, [])).toEqual(allowed);
    expect(evaluateParentMissionCompletion(parent, [parentAt({ id: 'other' })])).toEqual(allowed);
    expect(evaluateParentMissionCompletion(parent, [
      parentAt({ id: 'other' }), childAt('mission_other', 'kid', 'running'),
    ])).toEqual(allowed);
  });

  it('blocks while any same-instance child is not done and lists all offenders', () => {
    const parent = parentAt();
    const gate = evaluateParentMissionCompletion(parent, [
      childAt(PARENT_ID, 'c_done', 'done'),
      childAt(PARENT_ID, 'c_running', 'running'),
      parent,
      childAt(PARENT_ID, 'c_pending', 'pending'),
    ]);
    expect(gate).toEqual({
      allowed: false,
      reason: 'children-incomplete',
      incompleteChildIds: ['c_running', 'c_pending'],
      cancelledChildIds: [],
    });
  });

  it('allows once every child is done', () => {
    const parent = parentAt();
    expect(evaluateParentMissionCompletion(parent, [
      childAt(PARENT_ID, 'c1', 'done'),
      childAt(PARENT_ID, 'c2', 'done'),
    ])).toEqual({ allowed: true, reason: 'ok', incompleteChildIds: [], cancelledChildIds: [] });
  });

  it('treats a cancelled child as settled and lists it separately', () => {
    const parent = parentAt();
    const gate = evaluateParentMissionCompletion(parent, [
      childAt(PARENT_ID, 'c_done', 'done'),
      childAt(PARENT_ID, 'c_cancelled', 'cancelled'),
    ]);
    expect(gate).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: ['c_cancelled'],
    });
  });

  it('blocks on pending/running children and still lists a settled sibling', () => {
    const parent = parentAt();
    const gate = evaluateParentMissionCompletion(parent, [
      childAt(PARENT_ID, 'c_cancelled', 'cancelled'),
      childAt(PARENT_ID, 'c_pending', 'pending'),
    ]);
    expect(gate).toEqual({
      allowed: false,
      reason: 'children-incomplete',
      incompleteChildIds: ['c_pending'],
      cancelledChildIds: ['c_cancelled'],
    });
  });

  it('converges a superseded chain once the replacement chain reaches done', () => {
    const parent = parentAt();
    const r1 = { ...childAt(PARENT_ID, 'c_r1', 'cancelled'), supersededBy: 'c_r2' };
    const r2 = { ...childAt(PARENT_ID, 'c_r2', 'cancelled'), supersededBy: 'c_r3' };
    const r3 = childAt(PARENT_ID, 'c_r3', 'done');
    expect(evaluateParentMissionCompletion(parent, [r1, r2, r3])).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: [],
    });
  });

  it('blocks a superseded chain while its replacement is still in flight', () => {
    const parent = parentAt();
    const r1 = { ...childAt(PARENT_ID, 'c_r1', 'cancelled'), supersededBy: 'c_r2' };
    const r2 = childAt(PARENT_ID, 'c_r2', 'running');
    expect(evaluateParentMissionCompletion(parent, [r1, r2]).incompleteChildIds).toEqual(['c_r2']);
    expect(evaluateParentMissionCompletion(parent, [r1, r2]).cancelledChildIds).toEqual([]);
  });

  it('blocks with a dangling replacement id named explicitly (fail closed)', () => {
    const parent = parentAt();
    const r1 = { ...childAt(PARENT_ID, 'c_r1', 'cancelled'), supersededBy: 'c_ghost' };
    const gate = evaluateParentMissionCompletion(parent, [r1]);
    expect(gate).toEqual({
      allowed: false,
      reason: 'children-incomplete',
      incompleteChildIds: ['c_ghost'],
      cancelledChildIds: [],
    });
  });

  it('isolates children by instance and coalesces legacy scopes to the sandbox', () => {
    const parent = parentAt();
    expect(evaluateParentMissionCompletion(parent, [
      childAt(PARENT_ID, 'foreign', 'running', { instanceId: 'wsp_other' }),
    ]).allowed).toBe(true);
    expect(evaluateParentMissionCompletion(parent, [
      childAt(PARENT_ID, 'legacy_child', 'running', { instanceId: undefined }),
    ]).allowed).toBe(true);

    const legacyParent = parentAt({ instanceId: undefined });
    expect(evaluateParentMissionCompletion(legacyParent, [
      childAt(PARENT_ID, 'legacy_child', 'running', { instanceId: undefined }),
    ]).incompleteChildIds).toEqual(['legacy_child']);
    expect(evaluateParentMissionCompletion(legacyParent, [
      childAt(PARENT_ID, 'sandbox_child', 'running', { instanceId: DEFAULT_INSTANCE_ID }),
    ]).incompleteChildIds).toEqual(['sandbox_child']);
  });
});

describe('parent aggregation gate with decomposition record', () => {
  function atPhase(mission: MissionView, phase: MissionPhase): MissionView {
    return { ...mission, phase };
  }

  /**
   * 复现父会话差异场景：父任务在 wsp_a，两个子任务经本包合法物化，
   * 其中子任务 a 依公开合同覆盖 instanceId 到 wsp_b（跨副本）。
   */
  function materializeCrossInstanceTree() {
    const plan = expectPlan(validateMissionDecomposition([
      childSpec('a', { instanceId: 'wsp_b' }),
      childSpec('b'),
    ]));
    const result = materializeMissionDecomposition({
      parent: parentAt(),
      plan,
      missionIds: { a: 'mission_a', b: 'mission_b' },
      at: 42,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(`unexpected issues: ${JSON.stringify(result.issues)}`);
    expect(result.children[0].instanceId).toBe('wsp_b');
    expect(result.children[1].instanceId).toBe('wsp_a');
    expect(result.parent.decomposition?.children).toEqual([
      { key: 'a', missionId: 'mission_a' },
      { key: 'b', missionId: 'mission_b' },
    ]);
    return result;
  }

  it('blocks a materialized parent while a cross-instance record child is running', () => {
    const { parent, children } = materializeCrossInstanceTree();
    const gate = evaluateParentMissionCompletion(parent, [
      atPhase(children[0], 'running'),
      atPhase(children[1], 'done'),
    ]);
    expect(gate).toEqual({
      allowed: false,
      reason: 'children-incomplete',
      incompleteChildIds: ['mission_a'],
      cancelledChildIds: [],
    });
  });

  it('allows a materialized parent once every cross-instance record child is done', () => {
    const { parent, children } = materializeCrossInstanceTree();
    expect(evaluateParentMissionCompletion(parent, [
      atPhase(children[0], 'done'),
      atPhase(children[1], 'done'),
    ])).toEqual({ allowed: true, reason: 'ok', incompleteChildIds: [], cancelledChildIds: [] });
  });

  it('treats cancelled record children as settled and lists them separately', () => {
    const { parent, children } = materializeCrossInstanceTree();
    const gate = evaluateParentMissionCompletion(parent, [
      atPhase(children[0], 'done'),
      atPhase(children[1], 'cancelled'),
    ]);
    expect(gate).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: ['mission_b'],
    });
  });

  it('rejects when a declared record child is missing from the missions array', () => {
    const { parent, children } = materializeCrossInstanceTree();
    const missingOnly = evaluateParentMissionCompletion(parent, [atPhase(children[1], 'done')]);
    expect(missingOnly).toEqual({
      allowed: false,
      reason: 'children-incomplete',
      incompleteChildIds: ['mission_a'],
      cancelledChildIds: [],
    });
    const missingAndRunning = evaluateParentMissionCompletion(parent, [atPhase(children[1], 'running')]);
    expect(missingAndRunning.incompleteChildIds).toEqual(['mission_a', 'mission_b']);
  });

  it('keeps legacy instance isolation for parents without a decomposition record', () => {
    const { parent, children } = materializeCrossInstanceTree();
    const missions = [atPhase(children[0], 'running'), atPhase(children[1], 'done')];
    expect(evaluateParentMissionCompletion(parent, missions).allowed).toBe(false);

    const { decomposition, ...legacyParent } = parent;
    expect(decomposition).toBeDefined();
    const legacyGate = evaluateParentMissionCompletion(legacyParent, missions);
    expect(legacyGate).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: [],
    });
  });

  it('ignores missions whose parentId points at the parent but are absent from the record', () => {
    const { parent, children } = materializeCrossInstanceTree();
    const gate = evaluateParentMissionCompletion(parent, [
      atPhase(children[0], 'done'),
      atPhase(children[1], 'done'),
      childAt(PARENT_ID, 'stray_foreign', 'running', { instanceId: 'wsp_zzz' }),
    ]);
    expect(gate).toEqual({
      allowed: true,
      reason: 'ok',
      incompleteChildIds: [],
      cancelledChildIds: [],
    });
  });
});
