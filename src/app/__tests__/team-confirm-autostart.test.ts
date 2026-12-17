/**
 * G3 确认链补开工步守卫（task_1797530690518_1 · 试锋）。
 *
 * 合同：confirm() 在 mission.create 成功后**立即** decideMission(mission.id, 'accept') ——
 * 确认 = 接单并开工，不再要求第二次显式确认。三态如实回执：
 *   running（已开工）／confirmed（已接单但排队未开工，超预算停）／拒走 failed（编组任务
 *   真实存在但停在 pending —— 不回滚不编造，failedKey = 'mission.confirm'）。
 * 写面全 mock；开工语义单源 core MissionManager.decideMission（本文件不打桩 core，
 * core 语义由 team-command-core.test.ts 的真总线闭环守卫）。
 */

import {
  createTeamPreviewService,
  type TeamPreviewContext,
  type TeamPreviewServiceOptions,
} from '../services/team-preview-service';

function rosterChar(id: string, name: string): {
  readonly id: string;
  readonly name: string;
  readonly agentKind: 'dsh';
  readonly instanceId: string;
} {
  return { id, name, agentKind: 'dsh', instanceId: 'wsp_demo' };
}

interface Harness {
  readonly service: ReturnType<typeof createTeamPreviewService>;
  readonly createCharacter: jest.Mock;
  readonly createMission: jest.Mock;
  readonly decideMission: jest.Mock;
}

/** 装一台最小 harness：1 个既有角色（老周）+ 活跃 driver「老周」；写面全 mock。 */
function buildHarness(): Harness {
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
    getContext: (_instanceId: string): TeamPreviewContext => ({
      characters: [rosterChar('char_lead', '老周')] as unknown as TeamPreviewContext['characters'],
      activeDriver: '老周',
    }),
  };
  return { service: createTeamPreviewService(options), createCharacter, createMission, decideMission };
}

const CONFIRM_INPUT_BASE = {
  confirmed: true as const,
  instanceId: 'wsp_demo',
  driverId: '老周',
};

/** 走到 mission.create 成功为止的公共前置：预览 + 确认，返回两者。 */
async function confirmThroughMission(h: Harness, idempotencyKey: string) {
  const preview = h.service.preview('按步骤来：先调研再实现', 'wsp_demo');
  const result = await h.service.confirm(preview.previewId, {
    ...CONFIRM_INPUT_BASE,
    idempotencyKey,
  });
  return { preview, result };
}

describe('一句话建队 · 确认即开工（G3 · task_1797530690518_1）', () => {
  test('① mission.create 成功 ⇒ 立即 decideMission(accept)；running 如实回执（已开工）', async () => {
    const h = buildHarness();
    const { preview, result } = await confirmThroughMission(h, 'idem-run-1');

    expect(result.status).toBe('succeeded');
    // 接单开工：紧跟立任务，参数逐字（missionId 来自 mission.create 的真实回执）。
    expect(h.createMission).toHaveBeenCalledTimes(1);
    expect(h.decideMission).toHaveBeenCalledTimes(1);
    expect(h.decideMission).toHaveBeenCalledWith('mission_1', 'accept');
    // unitIds 用真实单位 id：`unit_<characterId>`（形状唯一真相 = unit-projection）。
    expect(h.createMission.mock.calls[0][0].unitIds)
      .toEqual(result.characterIds.map((id) => `unit_${id}`));
    // 回执如实：最终编组相位 running；mission.confirm 步在最末且 executed，ref 指向编组任务。
    expect(result.missionId).toBe('mission_1');
    expect(result.missionPhase).toBe('running');
    const last = result.steps[result.steps.length - 1];
    expect(last).toEqual({
      key: 'mission.confirm', command: 'mission.confirm', executed: true, ref: { kind: 'mission', id: 'mission_1' },
    });
    // 确认前预览零写（开工只发生在确认链内）。
    expect(preview.plannedCommands.some((c) => String(c.command) === 'mission.confirm')).toBe(false);
  });

  test('② 超预算停 confirmed ⇒ 回执如实「已接单但排队未开工」，不伪造 running', async () => {
    const h = buildHarness();
    h.decideMission.mockImplementation(() => ({ id: 'mission_1', phase: 'confirmed' }));
    const { result } = await confirmThroughMission(h, 'idem-queue-1');

    // 成功仍是成功（角色与编组任务都真实存在），但相位如实 = confirmed。
    expect(result.status).toBe('succeeded');
    expect(result.missionPhase).toBe('confirmed');
    expect(result.failedKey).toBeNull();
    expect(result.error).toBeNull();
    expect(h.decideMission).toHaveBeenCalledWith('mission_1', 'accept');
  });

  test('③ decideMission 返回 null（core 拒）⇒ 写后失败如实回执：编组任务在、停在 pending、不回滚', async () => {
    const h = buildHarness();
    h.decideMission.mockImplementation(() => null);
    const { preview, result } = await confirmThroughMission(h, 'idem-reject-1');

    expect(result.status).toBe('failed');
    expect(result.failedKey).toBe('mission.confirm');
    // 编组任务真实存在 ⇒ missionId 保留；相位如实 = pending（未接单）。
    expect(result.missionId).toBe('mission_1');
    expect(result.missionPhase).toBe('pending');
    // 已建的角色如实列出（不回滚）。
    expect(result.characterIds).toHaveLength(preview.members.length);
    // mission.confirm 步 executed:false，ref 仍指向编组任务（发生了调用但被拒）。
    const last = result.steps[result.steps.length - 1];
    expect(last).toEqual({
      key: 'mission.confirm', command: 'mission.confirm', executed: false, ref: { kind: 'mission', id: 'mission_1' },
    });
    expect(result.error).toContain('未开工');
  });

  test('③b decideMission 抛错 ⇒ 同走 failed，人话错误带上 core 原话', async () => {
    const h = buildHarness();
    h.decideMission.mockImplementation(() => { throw new Error('illegal-transition'); });
    const { result } = await confirmThroughMission(h, 'idem-throw-1');

    expect(result.status).toBe('failed');
    expect(result.failedKey).toBe('mission.confirm');
    expect(result.missionPhase).toBe('pending');
    expect(result.error).toContain('illegal-transition');
    expect(result.error).toContain('未开工');
  });

  test('④ 确认幂等：成功后重复确认被拒，decideMission 只执行一次（不二次开工）', async () => {
    const h = buildHarness();
    const { preview, result } = await confirmThroughMission(h, 'idem-once');
    expect(result.status).toBe('succeeded');

    // 同一幂等键重放 ⇒ 拒（守门先看预览状态：已确认过，不可重复确认）；换新键同样拒。
    await expect(h.service.confirm(preview.previewId, {
      ...CONFIRM_INPUT_BASE, idempotencyKey: 'idem-once',
    })).rejects.toThrow(/已确认过/);
    await expect(h.service.confirm(preview.previewId, {
      ...CONFIRM_INPUT_BASE, idempotencyKey: 'idem-once-2',
    })).rejects.toThrow(/已确认过/);
    expect(h.decideMission).toHaveBeenCalledTimes(1);
  });

  test('⑤ 预览零写 + 预写守门拒 ⇒ decideMission 一次都不跑（零写面）', async () => {
    const h = buildHarness();
    const preview = h.service.preview('按步骤来：先调研再实现', 'wsp_demo');
    expect(h.createMission).not.toHaveBeenCalled();
    expect(h.decideMission).not.toHaveBeenCalled();

    await expect(h.service.confirm(preview.previewId, {
      confirmed: false as unknown as true, instanceId: 'wsp_demo', driverId: '老周', idempotencyKey: 'idem-zero',
    })).rejects.toThrow(/confirmed/);
    expect(h.decideMission).not.toHaveBeenCalled();
    expect(h.createMission).not.toHaveBeenCalled();
  });
});
