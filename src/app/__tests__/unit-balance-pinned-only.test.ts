/**
 * 文件职责：**按池均衡挪单不落 pinned-only 池**的契约测试（@since task_1797874799075_76）——
 *   owner 配额令（2026-12-13 22:39）：kimi 池只接钉死 kimi 的任务与看图评审。
 *   三组验收：
 *   ① 三连场景：钉 dsh 的单在 dsh 深度到上限时，策略判 kimi 为 pinned-only ⇒ 宁排队（留在 dsh）不落 kimi；
 *   ② 两个正例：mission units 显式含该池角色 ⇒ 可选；mission labels 按 byKind 命中评审类 ⇒ 可选；
 *   ③ pinned-only 池角色不因 other_pool 被选中（含策略没挂时 fail-open 的旧行为保持）。
 * 输入：世界态夹具 + 派单工具的真实 handler（打桩宿主只补命令通道与策略服务）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩派单工具本身 —— 挪动发生在 handler 里，测纯函数不算数；
 *   2. 不依赖跑测环境的环境键（凭据 / 均衡开关）—— describe 内钉死并还原。
 */

import type { CharacterTask, HudCommand, WorldState } from '../../core/types';
import type { DispatchPolicy } from '../../core/dispatch-policy/types';
import { taskAssignTool } from '../../stratix-gateway/mcp/tools/task';
import { pinnedOnlyEligibleForSpread } from '../../stratix-gateway/mcp/tools/unit-balance';
import type { McpHost } from '../../stratix-gateway/mcp/types';

const INSTANCE = 'wsp_sandbox';

type AssignCommand = HudCommand & { type: string; characterId: string };

function task(id: string, characterId: string, status: CharacterTask['status']): CharacterTask {
  return {
    id,
    characterId,
    prompt: `任务 ${id}`,
    status,
    createdAt: 1_700_000_000_000,
    instanceId: INSTANCE,
  } as unknown as CharacterTask;
}

function character(id: string, name: string, agentKind: string): WorldState['characters'][number] {
  return {
    id,
    name,
    persona: `${name} 的人设`,
    level: 1,
    experience: 0,
    agentKind,
  } as unknown as WorldState['characters'][number];
}

function unit(id: string, name: string, characterId: string): WorldState['units'][number] {
  return {
    id,
    name,
    status: 'idle',
    missionId: null,
    power: 0,
    characterId,
    online: true,
  } as unknown as WorldState['units'][number];
}

/** 世界态夹具：dsh 单位压着两条活（到上限）+ kimi 单位闲着（合同三连场景的最小面）。 */
function makeState(): WorldState {
  return {
    activeInstanceId: INSTANCE,
    characters: [
      character('ch_dsh', '试锋', 'dsh'),
      character('ch_kimi', '执秤', 'kimi'),
    ],
    detectedAgents: [
      { kind: 'dsh', tier: 'T1', installed: true, status: 'installed', version: '1', path: '/usr/bin/dsh' },
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1', path: '/usr/bin/kimi' },
    ],
    units: [
      unit('unit_dsh', '试锋', 'ch_dsh'),
      unit('unit_kimi', '执秤', 'ch_kimi'),
    ],
    tasks: [task('task_1', 'ch_dsh', 'queued'), task('task_2', 'ch_dsh', 'running')],
    missions: [],
  } as unknown as WorldState;
}

/** 追加一个闲着的 claude-code 单位（standard 池）——验证闸把铺开方向改到别的池。 */
function withStandardIdle(state: WorldState): WorldState {
  state.characters = [...(state.characters ?? []), character('ch_cc', '拾薪', 'claude-code')];
  state.detectedAgents = [
    ...(state.detectedAgents ?? []),
    {
      kind: 'claude-code',
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1',
      path: '/usr/bin/claude',
    },
  ];
  state.units = [...(state.units ?? []), unit('unit_cc', '拾薪', 'ch_cc')];
  return state;
}

/**
 * 生产策略的最小镜像（不 import 落盘策略文件——测试只关心本用例需要的字面量）：
 * kimi 池 usageClass=pinned-only；byKind: ui → [glm, kimi]。
 */
function makePolicy(): DispatchPolicy {
  return {
    version: 1,
    pools: {
      kimi: { usageClass: 'pinned-only' },
      dsh: { usageClass: 'standard' },
      'claude-code': { usageClass: 'standard' },
    },
    priority: { default: [], byKind: { ui: ['glm', 'kimi'] } },
  } as unknown as DispatchPolicy;
}

/** 派单命令收集口（模拟 core 建单：把任务挂到命令指定的角色上）。 */
function makeHost(
  state: WorldState,
  options: { policy?: DispatchPolicy } = {}
): { host: McpHost; commands: HudCommand[] } {
  const commands: HudCommand[] = [];
  const host = {
    getWorldState: () => state,
    dispatchCommand: (command: HudCommand) => {
      commands.push(command);
      if (command.type === 'task.assign') {
        state.tasks = [
          ...(state.tasks ?? []),
          {
            id: 'task_new',
            characterId: command.characterId,
            prompt: command.prompt,
            status: 'queued',
            createdAt: 1_700_000_000_100,
            instanceId: INSTANCE,
          } as unknown as CharacterTask,
        ];
      }
    },
    dispatchPolicy: options.policy ? { get: () => ({ policy: options.policy }) } : undefined,
  } as unknown as McpHost;
  return { host, commands };
}

const ASSIGN_ARGS = {
  character: 'ch_dsh',
  prompt: '把这条单派出去',
  workspace: {},
  allowedPaths: ['src'],
  verificationCommands: ['node --version'],
};

/** 带 mission_id 的派单参数（missionId 值与 state.missions 夹具里的 id 对上）。 */
function assignArgsWithMission(missionId: string | null): Record<string, unknown> {
  return { ...ASSIGN_ARGS, mission_id: missionId };
}

/** 编组任务夹具（phase=running 过挂载闸；不设 brief ⇒ 预检判空正文，不拦派单）。 */
function missionFixture(
  overrides: Partial<{ labels: readonly string[]; unitIds: readonly string[] }> = {}
): Record<string, unknown> {
  return {
    id: 'mission_1',
    unitIds: overrides.unitIds ?? ['unit_dsh'],
    labels: overrides.labels,
    phase: 'running',
    name: '均衡挪单夹具',
  };
}

describe('按池均衡挪单不落 pinned-only 池（task_1797874799075_76）', () => {
  // ── 测试自持：凭据预检读进程环境，钉死并还原（同范本 unit-balance.test.ts 口径）──
  const ENV_NAMES = ['DEEPSEEK_API_KEY', 'STRATIX_DSH_MODEL_ENDPOINT', 'STRATIX_UNIT_QUEUE_LIMIT'];
  const originalEnv = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of ENV_NAMES) {
      originalEnv.set(name, process.env[name]);
      delete process.env[name];
    }
    process.env.DEEPSEEK_API_KEY = 'test-only-placeholder';
  });

  afterEach(() => {
    for (const name of ENV_NAMES) {
      const value = originalEnv.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    originalEnv.clear();
  });

  it('三连场景：dsh 深度到上限、kimi 空闲但 pinned-only ⇒ 宁排队（留在 dsh）不落 kimi', async () => {
    const state = makeState();
    const { host, commands } = makeHost(state, { policy: makePolicy() });
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    expect(commands).toHaveLength(1);
    const command = commands[0] as AssignCommand;
    expect(command.type).toBe('task.assign');
    expect(command.characterId).toBe('ch_dsh');
  });

  it('正例A：mission units 显式含 kimi 池角色（名单里有 ch_kimi）⇒ 可挪进 kimi', async () => {
    const state = makeState();
    state.missions = [
      missionFixture({ unitIds: ['unit_dsh', 'unit_kimi'] }),
    ] as unknown as WorldState['missions'];
    const { host, commands } = makeHost(state, { policy: makePolicy() });
    await taskAssignTool.handler(assignArgsWithMission('mission_1'), host);
    const command = commands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_kimi');
  });

  it('正例B：mission labels 命中 byKind（kind:ui → [glm, kimi]）⇒ 可挪进 kimi', async () => {
    const state = makeState();
    state.missions = [
      missionFixture({ labels: ['kind:ui'] }),
    ] as unknown as WorldState['missions'];
    const { host, commands } = makeHost(state, { policy: makePolicy() });
    await taskAssignTool.handler(assignArgsWithMission('mission_1'), host);
    const command = commands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_kimi');
  });

  it('fail-open：宿主没挂策略服务（dispatchPolicy 缺省）⇒ 旧行为照挪（落 kimi，other_pool）', async () => {
    const state = makeState();
    const { host, commands } = makeHost(state);
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    const command = commands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_kimi');
  });

  it('留痕：宁排队场景会打出一行含「pinned-only 闸」的排除依据日志', async () => {
    const state = makeState();
    const { host } = makeHost(state, { policy: makePolicy() });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await taskAssignTool.handler(ASSIGN_ARGS, host);
      const joined = warnSpy.mock.calls.map((parts) => parts.join(' ')).join('\n');
      expect(joined).toContain('pinned-only 闸');
      expect(joined).toContain('ch_kimi');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('纯函数：策略没挂 ⇒ 不设闸（fail-open，pinned-only 池也放行）', () => {
    expect(pinnedOnlyEligibleForSpread({ kind: 'kimi', mission: { rosterKinds: [] } })).toBe(true);
  });

  it('纯函数：策略没提该池 ⇒ 不设闸（池不在策略里 = 生产缺省 fail-open）', () => {
    const policy = { pools: {}, priority: { default: [], byKind: {} } } as unknown as DispatchPolicy;
    // 与拉取面同一把尺（poolUsageClassOf 的共享缺省）：kimi 不在策略里也判 pinned-only；
    // 非 kimi 池缺省 standard 照旧放行。
    expect(pinnedOnlyEligibleForSpread({ kind: 'kimi', policy, mission: undefined })).toBe(false);
    expect(pinnedOnlyEligibleForSpread({ kind: 'dsh', policy, mission: undefined })).toBe(true);
  });

  it('纯函数：standard 池不受影响（dsh 照旧可入候选）', () => {
    expect(pinnedOnlyEligibleForSpread({ kind: 'dsh', policy: makePolicy(), mission: undefined })).toBe(
      true
    );
  });

  it('纯函数：pinned-only 池默认挡下（无 mission 关联 ⇒ 无显式点名依据）', () => {
    expect(pinnedOnlyEligibleForSpread({ kind: 'kimi', policy: makePolicy(), mission: undefined })).toBe(
      false
    );
  });

  it('纯函数：pinned-only 池角色不因 other_pool 被选中 —— 名单没点 kimi、labels 不沾 ⇒ 排除', () => {
    expect(
      pinnedOnlyEligibleForSpread({
        kind: 'kimi',
        policy: makePolicy(),
        mission: { rosterKinds: ['dsh', 'claude-code'], labels: ['area:dispatch'] },
      })
    ).toBe(false);
  });

  it('纯函数：rosterKinds 显式含 kimi ⇒ 放行（正例A 的纯函数面）', () => {
    expect(
      pinnedOnlyEligibleForSpread({
        kind: 'kimi',
        policy: makePolicy(),
        mission: { rosterKinds: ['dsh', 'kimi'] },
      })
    ).toBe(true);
  });

  it('纯函数：labels 的 kind:* 命中策略 byKind ⇒ 放行（正例B 的纯函数面）', () => {
    expect(
      pinnedOnlyEligibleForSpread({
        kind: 'kimi',
        policy: makePolicy(),
        mission: { labels: ['kind:ui'] },
      })
    ).toBe(true);
  });

  it('闸重定向：kimi 被闸住但 standard 池有空闲 ⇒ 改落 standard 池（不排队，也不落 kimi）', async () => {
    const state = withStandardIdle(makeState());
    const { host, commands } = makeHost(state, { policy: makePolicy() });
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    const command = commands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_cc');
  });
});
