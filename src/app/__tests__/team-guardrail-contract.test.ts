/**
 * 文件职责：一句话建队**护栏合同**（在制品上限 / 验收命令 / 写范围）的守卫
 *   （@since task_1797684978433_28 · R4 · 拾薪）。
 *
 * ============ 钉住什么 ============
 *   ① 默认值**全部引用既有事实源**（不许另造数）：
 *      在制品上限 = DEFAULT_MISSION_WIP_LIMIT；验收命令 = core 缺省门禁表 code-light；
 *      禁改红线 = core DEFAULT_PROTECTED_PATHS；**允许白名单刻意为空**（不虚构）。
 *   ② 落盘 → 读回**往返一致**（渲染出的块能被解析回同一份合同）。
 *   ③ 读不回就返回 null（坏 JSON / 坏形状 / 版本不认识）—— **不拿默认值冒充读回结果**。
 *   ④ 护栏合同**随队落进世界态**：确认建队时编组任务的 brief 里带合同块，
 *      且能从那份 brief 里**读回同一份合同**（读回口吃的就是世界态里的 brief）。
 *   ⑤ 预览里的护栏字段与合同一致（屏上看到的 = 落进世界态的）。
 */

import { DEFAULT_MISSION_WIP_LIMIT } from '@stratix-rts/task-engine';

import { CODE_LIGHT_GATES, DEFAULT_PROTECTED_PATHS } from '../../core/pipeline/gate-table';
import {
  defaultTeamGuardrailContract,
  parseTeamGuardrailBlock,
  renderTeamGuardrailBlock,
  renderTeamGuardrailHumanLine,
  TEAM_GUARDRAIL_BLOCK_MARKER,
} from '../services/team-guardrail-contract';
import {
  createTeamPreviewService,
  type TeamPreviewContext,
  type TeamPreviewServiceOptions,
} from '../services/team-preview-service';

// ---------------------------------------------------------------- 夹具

/** 最小名册 + 活跃 driver（服务只读 id/name/agentKind/instanceId）。 */
function buildService(): {
  readonly service: ReturnType<typeof createTeamPreviewService>;
  readonly createMission: jest.Mock;
} {
  const context: TeamPreviewContext = {
    characters: [{
      id: 'char_lead',
      name: '老周',
      agentKind: 'claude-code',
      instanceId: 'wsp_demo',
      level: 1,
      experience: 0,
      persona: '',
      skinId: 'default',
    }],
    activeDriver: '老周',
  };
  const createMission = jest.fn(() => ({ id: 'mission_1' }));
  const options: TeamPreviewServiceOptions = {
    characters: {
      createCharacter: (input) => ({ ok: true as const, character: { id: `char_${input.name}`, name: input.name } }),
    },
    missions: {
      createMission: createMission as unknown as TeamPreviewServiceOptions['missions']['createMission'],
      decideMission: () => ({ id: 'mission_1', phase: 'running' }),
    },
    getContext: () => context,
  };
  return { service: createTeamPreviewService(options), createMission };
}

// ---------------------------------------------------------------- 守卫

describe('一句话建队 · 护栏合同（task_1797684978433_28 · R4）', () => {
  test('① 默认值逐字引用既有事实源（不另造数）', () => {
    const contract = defaultTeamGuardrailContract();
    // 在制品上限 = task-engine 的唯一出处。
    expect(contract.wipLimit).toBe(DEFAULT_MISSION_WIP_LIMIT);
    // 验收命令 = core 的本部署缺省门禁表（code-light）逐字。
    expect(contract.verificationCommands.map((item) => item.command))
      .toEqual(CODE_LIGHT_GATES.map((gate) => gate.command));
    expect(contract.verificationCommands.map((item) => item.name))
      .toEqual(CODE_LIGHT_GATES.map((gate) => gate.name));
    // 禁改红线 = core 的缺省保护路径逐字。
    expect(contract.writeScope.forbiddenPaths).toEqual([...DEFAULT_PROTECTED_PATHS]);
    // 允许白名单**刻意为空**（仓内铁律：白名单须按任务真实目标与项目实际结构确定，不得虚构）。
    expect(contract.writeScope.allowedPaths).toEqual([]);
  });

  test('② 落盘 → 读回往返一致（同一份合同解出同一份）', () => {
    const contract = defaultTeamGuardrailContract();
    const block = renderTeamGuardrailBlock(contract);
    expect(block.startsWith(TEAM_GUARDRAIL_BLOCK_MARKER)).toBe(true);
    const parsed = parseTeamGuardrailBlock(block);
    expect(parsed).toEqual(contract);
    // 两次渲染逐字相同（同一份合同不因渲染时刻不同而漂）。
    expect(renderTeamGuardrailBlock(contract)).toBe(block);
  });

  test('③ 读不回就 null（坏 JSON / 坏形状 / 版本不认识 / 没有标记）', () => {
    expect(parseTeamGuardrailBlock(null)).toBeNull();
    expect(parseTeamGuardrailBlock('')).toBeNull();
    expect(parseTeamGuardrailBlock('没有任何标记的一段话')).toBeNull();
    expect(parseTeamGuardrailBlock(`${TEAM_GUARDRAIL_BLOCK_MARKER} {不是 JSON`)).toBeNull();
    expect(parseTeamGuardrailBlock(`${TEAM_GUARDRAIL_BLOCK_MARKER} {"version":1}`)).toBeNull();
    expect(parseTeamGuardrailBlock(`${TEAM_GUARDRAIL_BLOCK_MARKER} {"version":99,"wipLimit":1,"verificationCommands":[],"writeScope":{"allowedPaths":[],"forbiddenPaths":[]}}`)).toBeNull();
  });

  test('④ 人话一行说清三件事（在制品上限 / 验收命令 / 写范围）', () => {
    const line = renderTeamGuardrailHumanLine(defaultTeamGuardrailContract());
    expect(line).toContain(`在制品上限 ${DEFAULT_MISSION_WIP_LIMIT}`);
    expect(line).toContain('验收命令');
    expect(line).toContain('未预设');
    expect(line).toContain(DEFAULT_PROTECTED_PATHS[0] as string);
  });

  test('⑤ 护栏合同随队落进世界态（编组任务的 brief 里带合同块，且能读回）', async () => {
    const { service, createMission } = buildService();
    const preview = service.preview('把登录页重做一遍，你看着分工', 'wsp_demo');
    const result = await service.confirm(preview.previewId, {
      confirmed: true,
      instanceId: 'wsp_demo',
      driverId: preview.guardrails.confirmedBy,
      idempotencyKey: 'idem-guardrail-1',
    });
    expect(result.status).toBe('succeeded');

    // 落进编组任务的 brief（世界态里 mission 的一部分）。
    const brief = (createMission.mock.calls[0][0] as { brief: { constraints?: string; acceptance?: string } }).brief;
    expect(brief.constraints).toContain(TEAM_GUARDRAIL_BLOCK_MARKER);
    // 从那份 brief 里读回同一份合同（读回口吃的就是它）。
    const parsed = parseTeamGuardrailBlock(brief.constraints);
    expect(parsed).not.toBeNull();
    expect(parsed?.wipLimit).toBe(DEFAULT_MISSION_WIP_LIMIT);
    expect(parsed?.verificationCommands.map((item) => item.name))
      .toEqual(CODE_LIGHT_GATES.map((gate) => gate.name));
    expect(parsed?.writeScope.forbiddenPaths).toEqual([...DEFAULT_PROTECTED_PATHS]);
    // 验收命令也在验收条件里说了（每条 exit 0 才算通过）。
    expect(brief.acceptance).toContain('验收命令');
    expect(brief.acceptance).toContain('exit 0');
  });

  test('⑥ 预览里的护栏字段与合同一致（屏上看到的 = 落进世界态的）', () => {
    const { service } = buildService();
    const preview = service.preview('做完自己改到通过', 'wsp_demo');
    const contract = defaultTeamGuardrailContract();
    expect(preview.guardrails.wipLimit).toBe(contract.wipLimit);
    expect(preview.guardrails.verificationCommands).toEqual(contract.verificationCommands);
    expect(preview.guardrails.writeScope).toEqual(contract.writeScope);
  });

  test('⑦ 预览零写：合同只是**算出来给人看**，不写任何东西', () => {
    const { service, createMission } = buildService();
    service.preview('按步骤来', 'wsp_demo');
    expect(createMission).not.toHaveBeenCalled();
  });
});
