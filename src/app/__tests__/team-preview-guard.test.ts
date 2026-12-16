/** 一句话建队最小闭环守卫（mission_1797440650507_23 · 试锋）。 */

import {
  MAX_PENDING_PREVIEWS,
  TEAM_SIZE,
  TeamPreviewError,
  createTeamPreviewService,
  type TeamPreviewContext,
  type TeamPreviewServiceOptions,
} from '../services/team-preview-service';
import { matchTeamIntent } from '../services/team-intent-matcher';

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
    // §2 队形：1 编排者 + 2 工人 + 1 复核者
    expect(preview.orchestrator.role).toBe('orchestrator');
    expect(preview.workers).toHaveLength(2);
    expect(preview.reviewer.role).toBe('reviewer');
    expect(preview.plannedCommands).toHaveLength(1 + TEAM_SIZE);
    // 确认 → 4 建档 + 1 立任务，载荷与预览 plannedCommands 逐字一致
    const result = await h.service.confirm(preview.previewId, {
      confirmed: true, instanceId: 'wsp_demo', driverId: preview.guardrails.confirmedBy, idempotencyKey: 'idem-1',
    });
    expect(result.status).toBe('succeeded');
    expect(h.createCharacter).toHaveBeenCalledTimes(TEAM_SIZE);
    expect(h.createMission).toHaveBeenCalledTimes(1);
    // 逐字一致：每次 createCharacter 的入参与对应预览成员字段逐一相等
    const members = [preview.orchestrator, ...preview.workers, preview.reviewer];
    members.forEach((m, i) => {
      expect(h.createCharacter.mock.calls[i][0]).toEqual({
        name: m.name, agentKind: m.agentKind, skinId: m.skinId, persona: m.persona,
      });
    });
    const missionInput = h.createMission.mock.calls[0][0];
    expect(missionInput.unitIds).toEqual(result.characterIds.map((id) => `unit_${id}`));
    expect(missionInput.brief.requirements).toContain(preview.goal);
    expect(result.missionId).toBe('mission_1');
    expect(result.characterIds).toHaveLength(TEAM_SIZE);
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
    const preview = h.service.preview('按步骤来先调研后实现', 'wsp_demo');
    const result = await h.service.confirm(preview.previewId, {
      confirmed: true, instanceId: 'wsp_demo', driverId: preview.guardrails.confirmedBy, idempotencyKey: 'idem-2',
    });
    expect(result.status).toBe('failed');
    expect(result.failedKey).toBe(`character.create#${TEAM_SIZE}`);
    expect(result.characterIds).toHaveLength(TEAM_SIZE - 1);
    expect(result.missionId).toBeNull();
    expect(h.createMission).not.toHaveBeenCalled();
  });
});
