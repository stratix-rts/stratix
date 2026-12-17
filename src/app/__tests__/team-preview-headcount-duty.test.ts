/**
 * 守卫：一句话建队 G5（task_1797526561036_18）—— **人数 / 职责进 preview 队形**。
 *
 * 钉住五件事（前一轮 task_1797525134492_12 就是在这五件上一件没做，才被判假完成）：
 *   1. **人数生效** —— 用户明说的人数逐字等于队形人数（队形随人数伸缩工人位）；
 *   2. **钳制** —— 人数超单次建队上限 ⇒ 钳到上限并**如实标**（clamped / clampedFrom），
 *      不是静默改数、也不是拒了不說；
 *   3. **职责进 persona** —— 用户点名的职责词出现在角色位的 persona 里；
 *   4. **generic 如实** —— parser 兜底补的通用成员**不冒充**用户指定的职责；
 *   5. **固定模板拒伸缩** —— 评估-优化（一名工人 + 一名复核者固定对）不许改人数，
 *      模板语义不许硬改（拒，并说清为什么）。
 *
 * 外加：parser 的拒绝码**透传为人话**（不编造、不硬凑）+ 回执的来源标注字段。
 *
 * 隔离：不打桩总线、不碰真实名册 —— 写面全 mock（本文件只关心队形 / persona / 回执）。
 */

import {
  createTeamPreviewService,
  TeamPreviewError,
  type TeamPreviewContext,
  type TeamPreviewServiceOptions,
} from '../services/team-preview-service';
import { TEAM_TEMPLATE_SPECS } from '../services/team-intent-matcher';
import { MAX_TEAM_MEMBERS } from '../services/team-request-parser';

/** 构造一个名册角色视图（服务只读 id/name/agentKind/instanceId）。 */
function rosterChar(id: string, name: string, instanceId = 'wsp_demo'): {
  readonly id: string;
  readonly name: string;
  readonly agentKind: 'dsh';
  readonly instanceId: string;
} {
  return { id, name, agentKind: 'dsh', instanceId };
}

interface Harness {
  readonly service: ReturnType<typeof createTeamPreviewService>;
  readonly createCharacter: jest.Mock;
  readonly createMission: jest.Mock;
  readonly decideMission: jest.Mock;
}

/** 装一台最小 harness：1 个既有角色（老周）+ 活跃 driver「老周」；写面全 mock。 */
function buildHarness(): Harness {
  const characters = [rosterChar('char_lead', '老周')];
  const createCharacter = jest.fn(
    (input: { name: string }) => ({ ok: true as const, character: { id: `char_${input.name}`, name: input.name } }),
  );
  const createMission = jest.fn(() => ({ id: 'mission_1' }));
  const decideMission = jest.fn((_missionId: string, _decision: 'accept') => ({ id: 'mission_1', phase: 'running' }));
  const options: TeamPreviewServiceOptions = {
    characters: { createCharacter: createCharacter as unknown as TeamPreviewServiceOptions['characters']['createCharacter'] },
    missions: {
      createMission: createMission as unknown as TeamPreviewServiceOptions['missions']['createMission'],
      decideMission: decideMission as unknown as TeamPreviewServiceOptions['missions']['decideMission'],
    },
    getContext: (instanceId: string): TeamPreviewContext => ({
      characters: characters as unknown as TeamPreviewContext['characters'],
      activeDriver: instanceId === 'wsp_demo' ? '老周' : null,
    }),
  };
  return { service: createTeamPreviewService(options), createCharacter, createMission, decideMission };
}

/** 平铺预览成员（队首 + 中段 + 末位 = members 的位置投影）。 */
function flatMembers(preview: { readonly members: readonly { readonly persona: string }[] }): readonly { readonly persona: string }[] {
  return preview.members;
}

// ============================================================================
// ① 人数生效：明说的人数逐字等于队形人数（弹性位伸缩，其余角色位固定）
// ============================================================================

describe('一句话建队 G5 · 人数进队形', () => {
  test('明说三人 ⇒ 队形 3 人（编排者位固定 1 + 工人位伸缩 2）', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，三个人', 'wsp_demo');
    // 队形人数逐字等于请求值。
    expect(preview.members).toHaveLength(3);
    expect(preview.formation.size).toBe(3);
    expect(preview.members.map((m) => m.role)).toEqual(['orchestrator', 'worker', 'worker']);
    // 弹性位伸缩、固定位不动（模板语义不被改写）。
    expect(preview.formation.seats).toEqual([
      { role: 'orchestrator', roleLabel: '编排者', count: 1 },
      { role: 'worker', roleLabel: '工人', count: 2 },
    ]);
    // 建档命令数 = 队形人数。
    expect(preview.plannedCommands.filter((c) => c.command === 'character.create')).toHaveLength(3);
  });

  test('人数与模板默认不同 ⇒ 队形说明跟人数走（不许留在模板默认的「2 名工人执行」上）', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，五个人', 'wsp_demo');
    expect(preview.members).toHaveLength(5);
    expect(preview.members.map((m) => m.role)).toEqual(['orchestrator', 'worker', 'worker', 'worker', 'worker']);
    expect(preview.formation.summary).toContain('4 名工人');
    expect(preview.formation.summary).not.toBe(TEAM_TEMPLATE_SPECS['orchestrator-workers'].summary);
    // persona 与任务 brief 里的队形说明跟人数走（不许说假话）。
    expect(preview.members[1]?.persona).toContain('4 名工人');
    const brief = (preview.plannedCommands.find((c) => c.command === 'mission.create')?.payload ?? {}).brief as { requirements?: string };
    expect(brief.requirements).toContain('4 名工人');
  });

  test('明说两人 ⇒ 顺序链模板 = 编排者 + 1 工人（2 人）', () => {
    const h = buildHarness();
    const preview = h.service.preview('按步骤来，两个人', 'wsp_demo');
    expect(preview.members).toHaveLength(2);
    expect(preview.members.map((m) => m.role)).toEqual(['orchestrator', 'worker']);
    expect(preview.formation.size).toBe(2);
  });

  test('人数超单次上限 ⇒ 钳制到上限并如实标（clamped / clampedFrom），不是静默改数', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，十个人', 'wsp_demo');
    expect(preview.members).toHaveLength(MAX_TEAM_MEMBERS);
    expect(preview.formation.size).toBe(MAX_TEAM_MEMBERS);
    expect(preview.headcountSource.clamped).toBe(true);
    expect(preview.headcountSource.clampedFrom).toBe(10);
    expect(preview.headcountSource.applied).toBe(MAX_TEAM_MEMBERS);
    expect(preview.headcountSource.requested).toBe(10);
    expect(preview.headcountSource.note).toContain('钳制');
  });

  test('人数撑不起模板的固定角色位 ⇒ 拒（不硬凑一个空壳队）', () => {
    const h = buildHarness();
    expect(() => h.service.preview('你看着分工，一个人', 'wsp_demo')).toThrow(TeamPreviewError);
    try {
      h.service.preview('你看着分工，一个人', 'wsp_demo');
    } catch (error) {
      expect((error as TeamPreviewError).code).toBe('formation-too-small');
      expect((error as TeamPreviewError).message).toContain('至少要 2 人');
    }
  });

  test('固定模板（评估-优化：一名工人 + 一名复核者）拒伸缩 —— 模板语义不许硬改', () => {
    const h = buildHarness();
    expect(() => h.service.preview('做完自己改到通过，三个人', 'wsp_demo')).toThrow(TeamPreviewError);
    try {
      h.service.preview('做完自己改到通过，三个人', 'wsp_demo');
    } catch (error) {
      expect((error as TeamPreviewError).code).toBe('fixed-formation');
      expect((error as TeamPreviewError).message).toContain('固定为 2 人');
    }
    // 人数与模板默认一致时照常给队（不是「一律拒」）。
    const ok = h.service.preview('做完自己改到通过，两个人', 'wsp_demo');
    expect(ok.members.map((m) => m.role)).toEqual(['worker', 'reviewer']);
  });
});

// ============================================================================
// ② 职责进 persona + generic 如实
// ============================================================================

describe('一句话建队 G5 · 职责进 persona', () => {
  test('用户点名的职责词进角色 persona（且落在工人位上）', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，负责前端和后端', 'wsp_demo');
    // 两个职责 ⇒ 两个工人位（+1 编排者位）。
    expect(preview.members.map((m) => m.role)).toEqual(['orchestrator', 'worker', 'worker']);
    const personas = flatMembers(preview).map((m) => m.persona);
    expect(personas.some((p) => p.includes('前端'))).toBe(true);
    expect(personas.some((p) => p.includes('后端'))).toBe(true);
    // 职责词落在工人位上（活派给工人，模板的固定角色位不被改写）。
    const workerPersonas = preview.members.filter((m) => m.role === 'worker').map((m) => m.persona);
    expect(workerPersonas.some((p) => p.includes('前端'))).toBe(true);
    expect(workerPersonas.some((p) => p.includes('后端'))).toBe(true);
  });

  test('parser 兜底补的通用成员如实标 generic（不冒充用户指定的职责）', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，三个人，负责前端', 'wsp_demo');
    expect(preview.members).toHaveLength(3);
    const byDuty = preview.members.map((m) => m.dutySource);
    // 恰好一个位子带用户点名的职责。
    expect(byDuty.filter((d) => d.duty === '前端')).toHaveLength(1);
    expect(byDuty.filter((d) => d.duty === '前端')[0]?.generic).toBe(false);
    expect(byDuty.filter((d) => d.duty === '前端')[0]?.origin).toBe('user-specified');
    // 其余位子如实标「用户没点名」（generic = true，origin = 模板默认，duty = null）。
    const generic = byDuty.filter((d) => d.generic);
    expect(generic).toHaveLength(2);
    for (const duty of generic) {
      expect(duty.duty).toBeNull();
      expect(duty.origin).toBe('template-default');
    }
    // persona 里也要说清哪个是兜底位（不许让兜底位冒充用户指定）。
    const genericPersona = preview.members
      .filter((m) => m.dutySource.generic)
      .map((m) => m.persona);
    expect(genericPersona.every((p) => p.includes('用户未点名'))).toBe(true);
  });

  test('只说人数不说职责 ⇒ 没有用户指定职责，位子全标 generic', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，三个人', 'wsp_demo');
    expect(preview.members.every((m) => m.dutySource.generic)).toBe(true);
    expect(preview.members.every((m) => m.dutySource.duty === null)).toBe(true);
  });
});

// ============================================================================
// ③ 回执的来源标注（用户指定 vs 模板默认）
// ============================================================================

describe('一句话建队 G5 · 回执来源标注', () => {
  test('明说人数 ⇒ 来源标「用户指定人数」，并说清模板默认是多少', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，五个人', 'wsp_demo');
    expect(preview.headcountSource.origin).toBe('user-specified');
    expect(preview.headcountSource.label).toBe('用户指定人数');
    expect(preview.headcountSource.basis).toBe('explicit');
    expect(preview.headcountSource.requested).toBe(5);
    expect(preview.headcountSource.applied).toBe(5);
    expect(preview.headcountSource.templateDefault).toBe(TEAM_TEMPLATE_SPECS['orchestrator-workers'].size);
    expect(preview.headcountSource.note).toContain('用户指定 5 人');
  });

  test('只点职责 ⇒ 人数按职责数反推（basis 如实标 derived-from-duties）', () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，负责前端和后端', 'wsp_demo');
    expect(preview.headcountSource.basis).toBe('derived-from-duties');
    expect(preview.headcountSource.origin).toBe('user-specified');
    expect(preview.headcountSource.note).toContain('点名了 2 个职责');
  });

  test('没说人数也没点职责 ⇒ 来源标「模板默认人数」', () => {
    const h = buildHarness();
    const preview = h.service.preview('按步骤来：先调研再实现', 'wsp_demo');
    expect(preview.headcountSource.origin).toBe('template-default');
    expect(preview.headcountSource.label).toBe('模板默认人数');
    expect(preview.headcountSource.requested).toBeNull();
    expect(preview.headcountSource.basis).toBe('template-default');
    expect(preview.headcountSource.applied).toBe(TEAM_TEMPLATE_SPECS['step-by-step'].size);
    expect(preview.headcountSource.clamped).toBe(false);
  });
});

// ============================================================================
// ④ parser 拒绝码透传为人话（不编造、不硬凑）
// ============================================================================

describe('一句话建队 G5 · parser 拒绝码透传', () => {
  test('职责比人数多 ⇒ 拒，且说的是人话（parser 的原话透出）', () => {
    const h = buildHarness();
    try {
      h.service.preview('你看着分工，两个人负责前端后端测试', 'wsp_demo');
      throw new Error('应拒绝');
    } catch (error) {
      expect(error).toBeInstanceOf(TeamPreviewError);
      const typed = error as TeamPreviewError;
      expect(typed.code).toBe('role-headcount-conflict');
      // 人话：说清矛盾在哪 + 下一步怎么说。
      expect(typed.message).toContain('职责');
      expect(typed.message).toContain('2 个人');
      expect(typed.suggestion ?? '').toContain('人数');
    }
  });

  test('职责条数本身超上限 ⇒ 拒（不静默丢职责）', () => {
    const h = buildHarness();
    const many = '你看着分工，负责前端后端测试产品设计运维数据算法移动端';
    try {
      h.service.preview(many, 'wsp_demo');
      throw new Error('应拒绝');
    } catch (error) {
      expect(error).toBeInstanceOf(TeamPreviewError);
      expect((error as TeamPreviewError).code).toBe('too-many-members');
      expect((error as TeamPreviewError).message).toContain('8 人');
    }
  });

  test('模板信号缺失 ⇒ 仍是意图匹配的兜底（既有口径不变，不被解析层抢走）', () => {
    const h = buildHarness();
    try {
      h.service.preview('帮我重构总线', 'wsp_demo');
      throw new Error('应拒绝');
    } catch (error) {
      expect((error as TeamPreviewError).code).toBe('no-template-match');
    }
  });
});

// ============================================================================
// ⑤ 预览仍是「零写合同」：人数 / 职责消费不碰写面
// ============================================================================

describe('一句话建队 G5 · 零写不变', () => {
  test('带人数与职责的预览依旧零写；确认后才按预览逐字建档', async () => {
    const h = buildHarness();
    const preview = h.service.preview('你看着分工，三个人，负责前端', 'wsp_demo');
    expect(h.createCharacter).not.toHaveBeenCalled();
    expect(h.createMission).not.toHaveBeenCalled();
    const result = await h.service.confirm(preview.previewId, {
      confirmed: true, instanceId: 'wsp_demo', driverId: preview.guardrails.confirmedBy, idempotencyKey: 'idem-g5',
    });
    expect(result.status).toBe('succeeded');
    expect(h.createCharacter).toHaveBeenCalledTimes(3);
    // 逐字一致：建档载荷 = 预览成员字段（职责不进载荷，只进 persona）。
    preview.members.forEach((m, i) => {
      expect(h.createCharacter.mock.calls[i][0]).toEqual({
        name: m.name, agentKind: m.agentKind, skinId: m.skinId, persona: m.persona,
      });
    });
    // 任务 brief 里的队形说明跟人数走（与预览逐字一致）。
    const brief = (h.createMission.mock.calls[0][0].brief ?? {}) as { requirements?: string };
    expect(brief.requirements).toContain(preview.formation.summary);
  });
});
