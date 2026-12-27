/** task_211_01：纯生成器 + 窄 service 的合同测试 —— 结构化拒绝、真实 DAG 校验、零 dispatch。 */

import * as coreBus from '../../core/bus';
import { DEFAULT_TASK_MAX_OUTPUT_EVENTS, type CharacterView, type UnitView } from '../../core/types';
import { DEFAULT_MISSION_WIP_LIMIT, validateMissionDecomposition, type MissionDecompositionSpec } from '@stratix-rts/task-engine';
import { DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS, DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS } from '../services/eval-optimize-loop';
import {
  MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS,
  MAX_TEAM_PLAN_TITLE_CODEPOINTS,
  TeamPlanError,
  createMemoryTeamPlanStore,
  createTeamPlanService,
  generateTeamPlan,
  type TeamPlan,
  type TeamPlanContext,
  type TeamPlanCreateInput,
  type TeamPlanIssueCode,
} from '../services/team-plan';

const INSTANCE = 'wsp_demo';
const DRIVER = 'external:claude-code';
const NOW = 1764900000000;

function character(id: string, name: string, instanceId: string | null = INSTANCE): CharacterView {
  return { id, name, persona: '', level: 1, experience: 0, agentKind: 'claude-code', instanceId };
}

function unit(id: string, characterId: string, overrides: Partial<UnitView> = {}): UnitView {
  return { id, name: `unit:${id}`, status: 'idle', missionId: null, power: 10, characterId, ...overrides };
}

function context(overrides: Partial<TeamPlanContext> = {}): TeamPlanContext {
  return {
    characters: [
      character('char_lead', '主控'),
      character('char_worker', '工人'),
      character('char_reviewer', '复核'),
      character('char_other', '邻副本', 'wsp_other'),
      character('char_nounit', '无单位'),
    ],
    units: [
      unit('unit_lead', 'char_lead'),
      unit('unit_worker', 'char_worker'),
      unit('unit_reviewer', 'char_reviewer'),
      unit('unit_other', 'char_other'),
    ],
    activeDriver: DRIVER,
    ...overrides,
  };
}

function input(overrides: Partial<TeamPlanCreateInput> = {}): TeamPlanCreateInput {
  // 验证命令必填：正常用例显式给真实命令（缺验证是结构化拒绝，不再有生产默认回退）。
  return {
    goal: '把这个模块的单测补齐并通过',
    instanceId: INSTANCE,
    leadCharacterId: 'char_lead',
    verificationCommands: ['git diff --check'],
    ...overrides,
  };
}

function generate(
  inputOverrides: Partial<TeamPlanCreateInput> = {},
  contextOverrides: Partial<TeamPlanContext> = {},
): TeamPlan {
  return generateTeamPlan(input(inputOverrides), context(contextOverrides), { now: () => NOW, planId: 'team_plan_test' });
}

function expectRejection(run: () => unknown, code: TeamPlanIssueCode, messagePart?: string): void {
  try {
    run();
    throw new Error(`期待被拒绝（${code}）但生成成功了`);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('期待被拒绝')) throw error;
    expect(error).toBeInstanceOf(TeamPlanError);
    const rejection = error as TeamPlanError;
    expect(rejection.code).toBe(code);
    if (messagePart) expect(rejection.message).toContain(messagePart);
  }
}

function specOf(plan: TeamPlan): MissionDecompositionSpec[] {
  return plan.subtasks.map((subtask) => ({
    key: subtask.key,
    title: subtask.title,
    unitIds: subtask.unitIds,
    brief: subtask.brief,
    dependsOnKeys: subtask.dependsOnKeys,
    instanceId: subtask.instanceId,
  }));
}

function codePoints(value: string): number {
  return Array.from(value).length;
}

test('一句话目标生成可读草稿：默认分工=首个非主控可用角色实施、主控独立复核', () => {
  const plan = generate();
  expect(plan.version).toBe(1);
  expect(plan.status).toBe('draft');
  expect(plan.planId).toBe('team_plan_test');
  expect(plan.goal).toBe('把这个模块的单测补齐并通过');
  expect(plan.instanceId).toBe(INSTANCE);
  expect(plan.activeDriver).toBe(DRIVER);
  expect(plan.createdAt).toBe(NOW);
  expect(plan.lead).toMatchObject({ role: 'lead', characterId: 'char_lead', unitId: 'unit_lead' });
  expect(plan.implementer).toMatchObject({ role: 'implementer', characterId: 'char_worker', unitId: 'unit_worker' });
  expect(plan.reviewer).toMatchObject({ role: 'reviewer', characterId: 'char_lead', unitId: 'unit_lead' });
  expect(plan.reviewer.characterId).not.toBe(plan.implementer.characterId);
});

test('子任务 DAG 与四段 brief 完整，且用包的同一份 validateMissionDecomposition 校验为真', () => {
  const plan = generate();
  expect(plan.subtasks).toHaveLength(4);
  expect(new Set(plan.subtasks.map((subtask) => subtask.key)).size).toBe(4);
  for (const subtask of plan.subtasks) {
    for (const field of ['requirements', 'acceptance', 'deliverables', 'constraints'] as const) {
      const segment = subtask.brief[field];
      expect(typeof segment).toBe('string');
      expect(segment!.trim().length).toBeGreaterThan(0);
      expect(codePoints(segment!)).toBeLessThanOrEqual(MAX_TEAM_PLAN_BRIEF_FIELD_CODEPOINTS);
    }
    expect(codePoints(subtask.title)).toBeLessThanOrEqual(MAX_TEAM_PLAN_TITLE_CODEPOINTS);
    expect(subtask.unitIds.length).toBeGreaterThan(0);
    expect(subtask.instanceId).toBe(INSTANCE);
  }
  const deps = new Map(plan.subtasks.map((subtask) => [subtask.key, subtask.dependsOnKeys]));
  expect(deps.get('implement')).toEqual([]);
  expect(deps.get('verify')).toEqual(['implement']);
  expect(deps.get('review')).toEqual(['verify']);
  expect(deps.get('driver-confirm')).toEqual(['verify', 'review']);
  // 成员单位真实存在：unitIds 全部来自上下文名册
  const rosterUnitIds = new Set(context().units.map((item) => item.id));
  for (const subtask of plan.subtasks) {
    for (const unitId of subtask.unitIds) expect(rosterUnitIds.has(unitId)).toBe(true);
  }
  // 独立复核与真实验证都在 DAG 上，不允许只有“写完就完成”
  expect(plan.subtasks.map((subtask) => subtask.key)).toContain('verify');
  expect(plan.subtasks.map((subtask) => subtask.key)).toContain('review');
  const validation = validateMissionDecomposition(specOf(plan));
  expect(validation.ok).toBe(true);
});

test('默认护栏直接复用既有常量（轮次 3 含首轮 / 共享超时 / 共享输出预算 / WIP=2）', () => {
  const plan = generate();
  expect(DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS).toBe(3);
  expect(DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS).toBe(10 * 60_000);
  expect(DEFAULT_MISSION_WIP_LIMIT).toBe(2);
  expect(plan.guardrails).toEqual({
    maxAttempts: DEFAULT_EVAL_OPTIMIZE_MAX_ATTEMPTS,
    timeoutMs: DEFAULT_EVAL_OPTIMIZE_TIMEOUT_MS,
    maxOutputEvents: DEFAULT_TASK_MAX_OUTPUT_EVENTS,
    wipLimit: DEFAULT_MISSION_WIP_LIMIT,
    verificationCommands: ['git diff --check'],
    mergeAndBudgetConfirmedBy: DRIVER,
    selfMergeAllowed: false,
    sharedBudgetAcrossAttempts: true,
  });
});

test('一键停止合同指向既有 evaluation halt 能力并保留现场', () => {
  const plan = generate();
  expect(plan.stopContract.capability).toBe('evaluation-halt');
  expect(plan.stopContract.httpEndpoint).toBe('POST /api/tasks/:taskId/evaluation/halt');
  expect(plan.stopContract.serviceMethod).toBe('EvalOptimizeLoopService.haltForTask');
  expect(plan.stopContract.guarantees.join('\n')).toContain('保留');
});

test('命令编排用真实载荷形状：mission id 一律 null 占位 + fills 声明来源，每步 executed=false', () => {
  const plan = generate();
  expect(plan.parentMission.missionId).toBeNull();
  for (const step of plan.creationSteps) expect(step.executed).toBe(false);

  const create = plan.creationSteps[0];
  expect(create.command).toBe('mission.create');
  expect(create.payload).toMatchObject({
    type: 'mission.create',
    title: plan.goal,
    unitIds: [],
    priority: 'P2',
  });
  expect(create.produces).toEqual(['parent-mission']);

  const decompose = plan.creationSteps[1];
  expect(decompose.command).toBe('mission.decompose');
  expect(decompose.fills).toEqual([{
    field: 'missionId',
    from: 'parent-mission',
    note: expect.any(String),
  }]);
  expect((decompose.payload as { missionId: unknown }).missionId).toBeNull();
  expect((decompose.payload as { specs: unknown[] }).specs).toHaveLength(4);

  const confirm = plan.creationSteps.find((step) => step.key === 'confirm:implement');
  expect(confirm).toBeDefined();
  expect(confirm!.command).toBe('mission.confirm');
  expect((confirm!.payload as { type: string; missionId: unknown; decision: string }).type).toBe('mission.confirm');
  expect((confirm!.payload as { missionId: unknown }).missionId).toBeNull();
  expect((confirm!.payload as { decision: unknown }).decision).toBe('accept');
  expect(confirm!.requiresConfirmationBy).toBe(DRIVER);
  expect(confirm!.fills).toEqual([{
    field: 'missionId',
    from: 'child:implement',
    note: expect.any(String),
  }]);

  const evaluation = plan.creationSteps.find((step) => step.key === 'start-evaluation');
  expect(evaluation).toBeDefined();
  expect(evaluation!.command).toBe('evaluation.start');
  // 既有路由从 URL path 取 taskId、从任务档案推导 instanceId —— body 只保留路由真实消费的字段。
  const payload = evaluation!.payload as { pathParams: Record<string, unknown>; body: Record<string, unknown> };
  expect(payload.pathParams.taskId).toBeNull();
  expect(payload.body).toEqual({
    prompt: expect.any(String),
    implementerId: 'char_worker',
    reviewerId: 'char_lead',
    workspace: { cwd: null, branch: null, baseCommit: null },
    verificationCommands: ['git diff --check'],
    maxAttempts: 3,
    timeoutMs: 10 * 60_000,
    maxOutputEvents: 10_000,
  });
  expect(Object.keys(payload.body)).not.toContain('taskId');
  expect(Object.keys(payload.body)).not.toContain('instanceId');
  expect(evaluation!.fills.map((fill) => fill.field)).toEqual(['pathParams.taskId', 'body.workspace']);
  expect(evaluation!.fills.map((fill) => fill.from)).toEqual(['execution-order:task-id', 'execution-order:workspace']);

  // 全计划没有任何虚构 mission id / task id（所有 id 字段只能是 null 占位）
  const raw = JSON.stringify(plan);
  expect(raw.includes('"missionId":"')).toBe(false);
  expect(raw.includes('"taskId":"')).toBe(false);
});

test('显式复核者时主控承接实施；验证命令可通过入参指定', () => {
  const commands = ['npx jest --runInBand src/demo.test.ts', 'git diff --check'];
  const plan = generate({ reviewerCharacterId: 'char_reviewer', verificationCommands: commands });
  expect(plan.implementer.characterId).toBe('char_lead');
  expect(plan.reviewer.characterId).toBe('char_reviewer');
  expect(plan.reviewer.characterId).not.toBe(plan.implementer.characterId);
  const byKey = new Map(plan.subtasks.map((subtask) => [subtask.key, subtask]));
  expect(byKey.get('implement')!.unitIds).toEqual(['unit_lead']);
  expect(byKey.get('review')!.unitIds).toEqual(['unit_reviewer']);
  expect(plan.guardrails.verificationCommands).toEqual(commands);
  expect(JSON.stringify(byKey.get('verify')!.brief)).toContain('npx jest --runInBand src/demo.test.ts');
});

test('生成是确定性的：同输入同上下文得到逐字节相同的计划', () => {
  const a = generate();
  const b = generate();
  expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  expect(JSON.parse(JSON.stringify(a))).toEqual(a);
});

test('结构化拒绝：空目标 / 单句形状 / 伪造主控 / 跨副本主控 / 主控无可用单位', () => {
  expectRejection(() => generate({ goal: '' }), 'empty-goal');
  expectRejection(() => generate({ goal: '    ' }), 'empty-goal');
  expectRejection(() => generate({ goal: '第一句\n第二句' }), 'bad-goal-shape');
  expectRejection(() => generate({ goal: '一'.repeat(501) }), 'bad-goal-shape');
  expectRejection(() => generate({ goal: 42 as unknown as string }), 'bad-goal-shape');
  expectRejection(() => generate({ leadCharacterId: 'char_ghost' }), 'unknown-lead-character', '真实存在');
  expectRejection(() => generate({ leadCharacterId: 'char_other' }), 'lead-character-cross-instance');
  expectRejection(() => generate({ leadCharacterId: 'char_nounit' }), 'lead-character-without-usable-unit');
  expectRejection(() => generate({}, {
    units: [unit('unit_lead', 'char_lead', { status: 'offline' }), unit('unit_worker', 'char_worker')],
  }), 'lead-character-without-usable-unit');
  expectRejection(() => generate({}, { units: [] }), 'lead-character-without-usable-unit');
});

test('结构化拒绝：缺独立复核者（含“只有一个角色”的真实场景，不复制主控冒充两人）', () => {
  expectRejection(() => generate({}, {
    characters: [character('char_lead', '主控')],
    units: [unit('unit_lead', 'char_lead')],
  }), 'no-independent-reviewer', '缺独立复核者');
  expectRejection(() => generate({}, {
    characters: [character('char_lead', '主控'), character('char_worker', '工人')],
    units: [unit('unit_lead', 'char_lead'), unit('unit_worker', 'char_worker', { status: 'offline' })],
  }), 'no-independent-reviewer');
  expectRejection(() => generate({}, {
    characters: [character('char_lead', '主控'), character('char_worker', '工人')],
    units: [unit('unit_lead', 'char_lead'), unit('unit_worker', 'char_worker', { online: false })],
  }), 'no-independent-reviewer');
});

test('结构化拒绝：显式复核者的伪造 / 跨副本 / 无可用单位 / 与实施者同一 character', () => {
  expectRejection(() => generate({ reviewerCharacterId: 'char_ghost' }), 'unknown-reviewer-character');
  expectRejection(() => generate({ reviewerCharacterId: 'char_other' }), 'reviewer-character-cross-instance');
  expectRejection(() => generate({ reviewerCharacterId: 'char_nounit' }), 'reviewer-character-without-usable-unit');
  expectRejection(() => generate({ reviewerCharacterId: 'char_lead' }), 'reviewer-conflicts-with-implementer');
});

test('结构化拒绝：缺活跃 driver、缺验证命令（含 undefined，不回退默认弱检查）、验证命令形状非法', () => {
  expectRejection(() => generate({}, { activeDriver: null }), 'no-active-driver');
  expectRejection(() => generate({}, { activeDriver: '   ' }), 'no-active-driver');
  // undefined = 调用方没给验证（模拟 JS 调用方绕过类型）——缺真实验证必须拒绝。
  expectRejection(() => generate({ verificationCommands: undefined as unknown as readonly string[] }),
    'missing-verification-commands', '不用默认弱检查冒充');
  expectRejection(() => generate({ verificationCommands: [] }), 'missing-verification-commands');
  expectRejection(() => generate({ verificationCommands: ['   '] }), 'missing-verification-commands');
  expectRejection(() => generate({ verificationCommands: ['', '  '] }), 'missing-verification-commands');
  expectRejection(() => generate({ verificationCommands: [42] as unknown as string[] }), 'bad-verification-commands');
  expectRejection(() => generate({ verificationCommands: ['x'.repeat(201)] }), 'bad-verification-commands');
  expectRejection(() => generate({
    verificationCommands: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
  }), 'bad-verification-commands');
});

test('结构化拒绝：副本 id 形状非法', () => {
  expectRejection(() => generate({ instanceId: '' }), 'bad-instance-id');
  expectRejection(() => generate({ instanceId: '   ' }), 'bad-instance-id');
  expectRejection(() => generate({ instanceId: 'a'.repeat(201) }), 'bad-instance-id');
  expectRejection(() => generate({ instanceId: 'wsp_\u0007_demo' }), 'bad-instance-id');
  expectRejection(() => generate({ instanceId: 42 as unknown as string }), 'bad-instance-id');
});

test('默认沙盒归属口径：instanceId 缺省/null 的 legacy 角色按 COALESCE 归 wsp_sandbox 可生成，其他副本仍拒绝', () => {
  // legacy 名册：instanceId 显式 null 与「字段整个缺省」各一个 —— COALESCE 口径下都归默认沙盒。
  const unmarkedWorker: CharacterView = {
    id: 'char_worker', name: '沙盒工人', persona: '', level: 1, experience: 0, agentKind: 'claude-code',
  }; // 不带 instanceId 键 = 字段缺省（老档案形状）
  const legacyContext: TeamPlanContext = {
    characters: [
      character('char_lead', '沙盒主控', null),
      unmarkedWorker,
      character('char_explicit', '别的副本', 'wsp_other'),
      character('char_demo_lead', '本副本主控', 'wsp_demo'), // 真实归属 wsp_demo，供复核者拒绝用例放行主控检查
    ],
    units: [
      unit('unit_lead', 'char_lead'),
      unit('unit_worker', 'char_worker'),
      unit('unit_explicit', 'char_explicit'),
      unit('unit_demo_lead', 'char_demo_lead'),
    ],
    activeDriver: DRIVER,
  };
  // 目标副本 = 默认沙盒：legacy 角色命中 COALESCE，可以生成（实施者=沙盒工人）。
  const sandboxPlan = generateTeamPlan(
    input({ instanceId: 'wsp_sandbox' }),
    legacyContext,
    { now: () => NOW, planId: 'team_plan_sandbox' },
  );
  expect(sandboxPlan.instanceId).toBe('wsp_sandbox');
  expect(sandboxPlan.lead.characterId).toBe('char_lead');
  expect(sandboxPlan.implementer.characterId).toBe('char_worker');
  expect(sandboxPlan.reviewer.characterId).toBe('char_lead');
  // 同一份 legacy 名册换到非沙盒副本：缺归属不跨入，主控与自动实施者双双拒绝。
  expectRejection(() => generateTeamPlan(
    input({ instanceId: 'wsp_demo' }),
    legacyContext,
    { now: () => NOW, planId: 'team_plan_demo' },
  ), 'lead-character-cross-instance');
  // 显式复核者走同一口径：null 归属的复核者在非沙盒副本同样拒绝，不因换入口放宽。
  expectRejection(() => generateTeamPlan(
    input({ instanceId: 'wsp_demo', leadCharacterId: 'char_demo_lead', reviewerCharacterId: 'char_worker' }),
    legacyContext,
    { now: () => NOW, planId: 'team_plan_demo2' },
  ), 'reviewer-character-cross-instance');
});

test('成功与失败生成都不 dispatch 任何 core 命令', () => {
  const spy = jest.spyOn(coreBus, 'emitCommand');
  try {
    const plan = generate();
    expect(plan.status).toBe('draft');
    expect(() => generate({ leadCharacterId: 'char_ghost' })).toThrow(TeamPlanError);
    expect(() => generate({ goal: '' })).toThrow(TeamPlanError);
    expect(spy.mock.calls).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

test('窄 service：创建即读回同一份计划；未知 id 读到 null；store 有界且满员拒绝新建', () => {
  const service = createTeamPlanService({
    resolveContext: () => context(),
    now: () => NOW,
    createPlanId: (_createdAt, sequence) => `team_plan_${NOW}_${sequence}`,
    store: createMemoryTeamPlanStore(),
    maxPlans: 2,
  });
  const first = service.create(input());
  expect(first.planId).toBe(`team_plan_${NOW}_1`);
  expect(service.get(first.planId)).toEqual(first);
  expect(service.get('team_plan_missing')).toBeNull();

  const second = service.create(input({ goal: '第二句目标：把文档补齐' }));
  expect(second.planId).toBe(`team_plan_${NOW}_2`);
  expect(service.list()).toHaveLength(2);
  expect(service.list().map((plan) => plan.planId)).toEqual([`team_plan_${NOW}_2`, `team_plan_${NOW}_1`]);

  try {
    service.create(input({ goal: '第三句目标：不该被创建' }));
    throw new Error('期待 store 满员拒绝');
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('期待 store 满员拒绝')) throw error;
    expect(error).toBeInstanceOf(TeamPlanError);
    expect((error as TeamPlanError).code).toBe('plan-store-full');
  }
  expect(service.list()).toHaveLength(2);
});
