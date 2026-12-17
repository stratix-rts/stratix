/** 一句话建队最小闭环守卫（mission_1797440650507_23 · 试锋；队形随模板变见 mission_1797517259944_119 · R2）。 */

import {
  createTeamPreviewService,
  TeamPreviewError,
  type TeamPreviewContext,
  type TeamPreviewServiceOptions,
  type TeamPreview,
} from '../services/team-preview-service';
import {
  TEAM_TEMPLATE_SPECS,
  matchTeamIntent,
  type TeamTemplateId,
} from '../services/team-intent-matcher';

/** 构造一个名册角色视图（服务只读 id/name/agentKind/instanceId）。 */
function rosterChar(id: string, name: string, kind = 'dsh', instanceId = 'wsp_demo'): {
  readonly id: string;
  readonly name: string;
  readonly agentKind: 'dsh';
  readonly instanceId: string;
} {
  return { id, name, agentKind: kind as 'dsh', instanceId };
}

interface Harness {
  readonly service: ReturnType<typeof createTeamPreviewService>;
  readonly createCharacter: jest.Mock;
  readonly createMission: jest.Mock;
  readonly context: { characters: ReturnType<typeof rosterChar>[]; activeDriver: string | null };
}

/** 装一台最小 harness：1 个既有角色（老周，dsh）+ 活跃 driver「老周」；写面全 mock。 */
function buildHarness(): Harness {
  const context: Harness['context'] = {
    characters: [rosterChar('char_lead', '老周')],
    activeDriver: '老周',
  };
  const createCharacter = jest.fn(
    (input: { name: string }) => ({ ok: true as const, character: { id: `char_${input.name}`, name: input.name } }),
  );
  const createMission = jest.fn(() => ({ id: 'mission_1' }));
  const options: TeamPreviewServiceOptions = {
    characters: { createCharacter: createCharacter as unknown as TeamPreviewServiceOptions['characters']['createCharacter'] },
    missions: { createMission: createMission as unknown as TeamPreviewServiceOptions['missions']['createMission'] },
    getContext: (instanceId: string): TeamPreviewContext => ({
      characters: context.characters as unknown as TeamPreviewContext['characters'],
      activeDriver: instanceId === 'wsp_demo' ? context.activeDriver : null,
    }),
  };
  return { service: createTeamPreviewService(options), createCharacter, createMission, context };
}

// ============================================================================
// ① 意图匹配守卫（≥6 例：四类短语句 + 变体 + 歧义 + 无关，兜底不建队）
// ============================================================================

describe('一句话建队 · 意图匹配（§2 四模板 + 兜底）', () => {
  test.each([
    ['按步骤来：先调研再实现', 'step-by-step'],
    ['几件事一起干：三个页面同时开工', 'parallel'],
    ['你看着分工，把登录页做掉', 'orchestrator-workers'],
    ['做完自己改到通过为止', 'evaluator-optimizer'],
  ])('四类短语句命中对应模板：%s → %s', (raw, template) => {
    const result = matchTeamIntent(raw);
    if (!result.ok) throw new Error(`应命中而非兜底: ${raw}`);
    expect(result.match.template).toBe(template);
  });

  test.each([
    ['先按步骤来，剩下的几件事一起干', ['step-by-step', 'parallel']],
  ])('跨模板信号句走 ambiguous-intent：%s', (raw, templates) => {
    const result = matchTeamIntent(raw);
    if (result.ok) throw new Error('歧义句应被兜底拒绝');
    expect(result.code).toBe('ambiguous-intent');
    expect(result.message.length).toBeGreaterThan(0);
  });

  test('无关句走 no-template-match（兜底不建队）', () => {
    const result = matchTeamIntent('今天天气怎么样');
    if (result.ok) throw new Error('无关句不应命中任何模板');
    expect(result.code).toBe('no-template-match');
    expect(result.suggestion.length).toBeGreaterThan(0);
  });

  test('空语句走 empty-request；超长语句走 request-too-long（兜底不建队）', () => {
    const empty = matchTeamIntent('   ');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.code).toBe('empty-request');
    const long = matchTeamIntent('按步骤来'.repeat(100));
    expect(long.ok).toBe(false);
    if (!long.ok) expect(long.code).toBe('request-too-long');
  });
});

// ============================================================================
// ② 预览零写守卫 + 预览字段与最终建队逐字一致守卫
// ============================================================================

describe('一句话建队 · 预览零写与逐字一致', () => {
  test('生成预览零写：createCharacter/createMission 一个都不调；确认后才按预览逐字执行', async () => {
    const h = buildHarness();
    const preview = h.service.preview('把登录页重做一遍，你看着分工', 'wsp_demo');
    // 预览阶段零写
    expect(h.createCharacter).not.toHaveBeenCalled();
    expect(h.createMission).not.toHaveBeenCalled();
    // §2 队形：按模板规格生成（编排者-工人 = 1 编排者 + N 工人）
    expect(preview.template).toBe('orchestrator-workers');
    expect(preview.members.map((m) => m.role)).toEqual(['orchestrator', 'worker', 'worker']);
    expect(preview.formation.size).toBe(preview.members.length);
    expect(preview.plannedCommands).toHaveLength(1 + preview.members.length);
    // 确认 → 按队形成员数建档 + 1 立任务，载荷与预览 plannedCommands 逐字一致
    const result = await h.service.confirm(preview.previewId, {
      confirmed: true, instanceId: 'wsp_demo', driverId: preview.guardrails.confirmedBy, idempotencyKey: 'idem-1',
    });
    expect(result.status).toBe('succeeded');
    expect(h.createCharacter).toHaveBeenCalledTimes(preview.members.length);
    expect(h.createMission).toHaveBeenCalledTimes(1);
    // 逐字一致：每次 createCharacter 的入参与对应预览成员字段逐一相等
    preview.members.forEach((m, i) => {
      expect(h.createCharacter.mock.calls[i][0]).toEqual({
        name: m.name, agentKind: m.agentKind, skinId: m.skinId, persona: m.persona,
      });
    });
    const missionInput = h.createMission.mock.calls[0][0];
    expect(missionInput.unitIds).toEqual(result.characterIds.map((id) => `unit_${id}`));
    expect(missionInput.brief.requirements).toContain(preview.goal);
    expect(result.missionId).toBe('mission_1');
    expect(result.characterIds).toHaveLength(preview.members.length);
  });

  test('拒绝确认（confirmed!==true）零写；driver 不符零写', async () => {
    const h = buildHarness();
    const preview = h.service.preview('几件事一起干', 'wsp_demo');
    await expect(h.service.confirm(preview.previewId, {
      confirmed: false as unknown as true, instanceId: 'wsp_demo', driverId: preview.guardrails.confirmedBy, idempotencyKey: 'idem-x',
    })).rejects.toThrow(TeamPreviewError);
    await expect(h.service.confirm(preview.previewId, {
      confirmed: true, instanceId: 'wsp_demo', driverId: '别人', idempotencyKey: 'idem-y',
    })).rejects.toThrow(TeamPreviewError);
    expect(h.createCharacter).not.toHaveBeenCalled();
    expect(h.createMission).not.toHaveBeenCalled();
  });

  test('建档被拒：写后失败如实回执（已建的角色如实列出，任务未立）', async () => {
    const h = buildHarness();
    h.createCharacter.mockImplementation((input: { name: string }) => (
      input.name.includes('复核') ? { ok: false as const, code: 'duplicate-name' } : { ok: true as const, character: { id: `char_${input.name}`, name: input.name } }
    ));
    // 评估-优化队形 = 工人 + 复核者 ⇒ 第二位建档被拒
    const preview = h.service.preview('做完自己改到通过', 'wsp_demo');
    const result = await h.service.confirm(preview.previewId, {
      confirmed: true, instanceId: 'wsp_demo', driverId: preview.guardrails.confirmedBy, idempotencyKey: 'idem-2',
    });
    expect(result.status).toBe('failed');
    expect(result.failedKey).toBe(`character.create#${preview.members.length}`);
    expect(result.characterIds).toHaveLength(preview.members.length - 1);
    expect(result.missionId).toBeNull();
    expect(h.createMission).not.toHaveBeenCalled();
  });
});

// ============================================================================
// ③ 队形与护栏随模板变（R2：四类模板各一条 —— 队形/护栏互不相同 + 逐字稳定）
// ============================================================================

/** 四类模板各一条：一句话 → 期望的队形（角色位序列）与人数。 */
const FORMATION_CASES: readonly {
  readonly goal: string;
  readonly template: TeamTemplateId;
  readonly roles: readonly string[];
  readonly size: number;
}[] = Object.freeze([
  { goal: '按步骤来：先调研再实现', template: 'step-by-step', roles: ['orchestrator', 'worker'], size: 2 },
  { goal: '几件事一起干：三个页面同时开工', template: 'parallel', roles: ['worker', 'worker', 'worker'], size: 3 },
  { goal: '你看着分工，把登录页做掉', template: 'orchestrator-workers', roles: ['orchestrator', 'worker', 'worker'], size: 3 },
  { goal: '做完自己改到通过为止', template: 'evaluator-optimizer', roles: ['worker', 'reviewer'], size: 2 },
]);

/** 队形签名：角色位序列 + 人数（用于断言四类互不相同）。 */
const formationSignature = (preview: TeamPreview): string => (
  `${preview.members.map((m) => m.role).join('+')}|${preview.members.length}`
);

/** 护栏签名：护栏键集合（用于断言四类护栏集合互不相同）。 */
const guardrailSignature = (preview: TeamPreview): string => Object.keys(preview.guardrails).sort().join('+');

/** 模板特有护栏键（守卫用）：每类模板各带各的那一条。 */
const TEMPLATE_CASES_KEYS = new Map<TeamTemplateId, string[]>([
  ['step-by-step', ['chainGate']],
  ['parallel', ['parallelBatchLimit']],
  ['orchestrator-workers', ['dispatchPolicy']],
  ['evaluator-optimizer', ['reworkStopPolicy']],
]);

describe('一句话建队 · 队形与护栏随模板变（R2）', () => {
  test.each(FORMATION_CASES)('队形随模板变：$template → $roles（$size 人）', ({ goal, template, roles, size }) => {
    const h = buildHarness();
    const preview = h.service.preview(goal, 'wsp_demo');
    expect(preview.template).toBe(template);
    // 队形 = 角色位构成 + 人数（逐字等于模板规格表）
    expect(preview.members.map((m) => m.role)).toEqual(roles);
    expect(preview.members).toHaveLength(size);
    expect(preview.formation.size).toBe(size);
    expect(preview.formation.seats).toEqual(TEAM_TEMPLATE_SPECS[template].seats);
    // 每位成员都有名字与职责（不是空壳）
    for (const m of preview.members) {
      expect(m.name.length).toBeGreaterThan(0);
      expect(m.persona).toContain(preview.templateLabel);
    }
    // 建档命令数 = 队形人数（队形变了 ⇒ 派发命令数也跟着变）
    const characterCommands = preview.plannedCommands.filter((c) => c.command === 'character.create');
    expect(characterCommands).toHaveLength(size);
  });

  test('四类模板的队形互不相同（人数/角色位构成）', () => {
    const h = buildHarness();
    const signatures = FORMATION_CASES.map((c) => formationSignature(h.service.preview(c.goal, 'wsp_demo')));
    expect(new Set(signatures).size).toBe(FORMATION_CASES.length);
  });

  test('四类模板的护栏集合互不相同（各有各的护栏键）', () => {
    const h = buildHarness();
    const previews = FORMATION_CASES.map((c) => h.service.preview(c.goal, 'wsp_demo'));
    const signatures = previews.map(guardrailSignature);
    expect(new Set(signatures).size).toBe(FORMATION_CASES.length);
    // 模板特有护栏条目只挂在自己的模板上（别的模板不许带）
    previews.forEach((preview, i) => {
      const own = TEMPLATE_CASES_KEYS.get(FORMATION_CASES[i].template) ?? [];
      const allExtra = [...TEMPLATE_CASES_KEYS.values()].flat();
      const present = allExtra.filter((key) => key in preview.guardrails);
      expect(present).toEqual(own);
    });
    // 停止条件也逐字随模板变（共有基句 + 模板自己的那段）
    const stops = previews.map((p) => p.guardrails.verificationStopCondition);
    expect(new Set(stops).size).toBe(previews.length);
    for (const preview of previews) {
      expect(preview.guardrails.verificationStopCondition).toContain('真实验证作停止条件');
    }
  });

  test('plannedCommands 逐字随模板变化（四类两两不同）', () => {
    const h = buildHarness();
    const payloads = FORMATION_CASES.map((c) => JSON.stringify(h.service.preview(c.goal, 'wsp_demo').plannedCommands));
    expect(new Set(payloads).size).toBe(FORMATION_CASES.length);
    // 任务 brief 里带模板标签与模板约束（逐字随模板变）
    for (const c of FORMATION_CASES) {
      const preview = h.service.preview(c.goal, 'wsp_demo');
      const mission = preview.plannedCommands.find((cmd) => cmd.command === 'mission.create');
      const brief = (mission?.payload ?? {}).brief as { requirements?: string; constraints?: string; deliverables?: string };
      expect(brief.requirements).toContain(preview.templateLabel);
      expect(brief.constraints).toContain(TEAM_TEMPLATE_SPECS[c.template].constraint);
      expect(brief.deliverables).toContain(`${preview.members.length} 个新角色档案`);
    }
  });

  test('模板不变则预览逐字稳定（幂等：同一句话两次预览的队形/护栏/派发命令逐字相同）', () => {
    const h = buildHarness();
    const first = h.service.preview('几件事一起干：三个页面同时开工', 'wsp_demo');
    const second = h.service.preview('几件事一起干：三个页面同时开工', 'wsp_demo');
    expect(second.formation).toEqual(first.formation);
    expect(second.members).toEqual(first.members);
    expect(second.guardrails).toEqual(first.guardrails);
    expect(second.plannedCommands).toEqual(first.plannedCommands);
    expect(second.previewId).not.toBe(first.previewId);
  });

  test('意图结果带队形规格（不再只填标签）', () => {
    const result = matchTeamIntent('做完自己改到通过为止');
    if (!result.ok) throw new Error('应命中模板');
    expect(result.match.spec).toBe(TEAM_TEMPLATE_SPECS['evaluator-optimizer']);
    expect(result.match.spec.size).toBe(2);
    expect(result.match.spec.seats.map((s) => s.role)).toEqual(['worker', 'reviewer']);
    expect(Object.keys(result.match.spec.guardrailExtras)).toEqual(['reworkStopPolicy']);
  });
});
