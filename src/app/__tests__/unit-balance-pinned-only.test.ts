/**
 * 文件职责：**按池均衡挪单不落 pinned-only 池**的契约测试（@since task_1797874799075_76）——
 *   owner 配额令（2026-12-13 22:39）：kimi 池只接钉死 kimi 的任务与看图评审。
 *
 * 缺省档改钉（@since task_1798051473178_18 · 本单 task_1798056843884_32 改钉）：
 *   改道从**缺省行为**降级为**显式授权动作** —— 点名角色在办达上限时，缺省**拒收**
 *   （零副作用 + 占用明细点名「谁占着」），要改道必须显式 `allow_reroute=true`。
 *   why：点名与编组 units 是**合同**，静默换人 = 单方面改合同（真机事故 2026-12-24
 *   dsh 秒死第三案：点名试墨却被按池均衡静默改道到试锋）。
 *
 * 三组验收（每条都钉两段：**缺省拒收** + **显式授权后**的旧场景骨架）：
 *   ① 三连场景：钉 dsh 的单在 dsh 深度到上限时，缺省拒收；显式授权后策略判 kimi 为
 *      pinned-only ⇒ 宁排队（留在 dsh）不落 kimi；
 *   ② 两个正例：mission units 显式含该池角色 ⇒ 可挪；mission labels 按 byKind 命中评审类
 *      ⇒ 可挪（两者都需显式授权）；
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
import { McpToolError } from '../../stratix-gateway/mcp/envelope';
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

/**
 * **显式授权改道**的派单参数（@since task_1798051473178_18）——
 *   缺省已翻成拒收，要挪单必须显式 opt-in。
 */
function assignArgsWithOptIn(args: Record<string, unknown> = ASSIGN_ARGS): Record<string, unknown> {
  return { ...args, allow_reroute: true };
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

/** 捕获缺省档的拒收（派单抛 McpToolError）—— 返回错误对象供断言。 */
async function captureReject(call: unknown): Promise<McpToolError> {
  let thrown: McpToolError | null = null;
  try {
    await Promise.resolve(call);
  } catch (error) {
    thrown = error as McpToolError;
  }
  expect(thrown).not.toBeNull();
  return thrown as McpToolError;
}

/** 受理回执的 data 段（reroute_notice / requested_character 等键都在这里）。 */
function receiptData(result: unknown): Record<string, unknown> {
  return (result as { structuredContent?: { data?: Record<string, unknown> } })?.structuredContent?.data ?? {};
}

/** 命令通道里的**派单**命令（拒收时一条都不该有；编组相位回退是另一类命令，不算）。 */
function assignCommands(commands: readonly HudCommand[]): HudCommand[] {
  return commands.filter((command) => command.type === 'task.assign');
}

/**
 * **缺省拒收**的钉子（@since task_1798051473178_18）——
 *   点名角色在办达上限 ⇒ 零副作用拒派，错误与 details.occupants 点名「谁占着」。
 *   每条改钉用例都复用它 ⇒ 拒收形态只有一处定义，不逐条手抄（抄必然漂）。
 */
function expectDefaultRerouteReject(thrown: McpToolError, requestedCharacter: string): void {
  expect(thrown.code).toBe('invalid_arguments');
  expect(thrown.details?.reason).toBe('reroute_rejected');
  expect(thrown.details?.requested_character).toBe(requestedCharacter);
  expect(thrown.details?.landed_character).toBeNull();
  // 占用明细：点名「谁占着」（id + 状态 + 理由）。
  const occupants = (thrown.details?.occupants ?? []) as ReadonlyArray<{
    id: string;
    status: string;
    reason: string;
  }>;
  expect(occupants.map((item) => item.id)).toEqual(['task_1', 'task_2']);
  expect(occupants.map((item) => item.status)).toEqual(['queued', 'running']);
  // 消息里也点名占用者（派单方不用翻 details 就知道等谁）。
  expect(thrown.message).toContain('占用明细');
  expect(thrown.message).toContain('task_1');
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

  it('三连场景：dsh 深度到上限、kimi 空闲但 pinned-only ⇒ 缺省拒收；显式授权后宁排队（留在 dsh）不落 kimi', async () => {
    const state = makeState();
    const { host, commands } = makeHost(state, { policy: makePolicy() });

    // 缺省档（@since task_1798051473178_18）：点名角色在办到上限 ⇒ 拒收（不再缺省改道）。
    const thrown = await captureReject(taskAssignTool.handler(ASSIGN_ARGS, host));
    expectDefaultRerouteReject(thrown, 'ch_dsh');
    expect(thrown.details?.limit).toBe(2);
    // 零副作用：不建单、不起 CLI（命令通道一条没动）。
    expect(commands).toHaveLength(0);
    expect(state.tasks).toHaveLength(2);

    // 显式授权（allow_reroute=true）⇒ 仍走按池均衡；kimi 被 pinned-only 闸清空
    //   ⇒ 宁排队留在点名单位（不落 kimi）—— 场景骨架与旧缺省语义同形。
    await taskAssignTool.handler(assignArgsWithOptIn(), host);
    expect(commands).toHaveLength(1);
    const command = commands[0] as AssignCommand;
    expect(command.type).toBe('task.assign');
    expect(command.characterId).toBe('ch_dsh');
  });

  it('正例A：mission units 显式含 kimi 池角色（名单里有 ch_kimi）⇒ 缺省拒收；显式授权后可挪进 kimi', async () => {
    // 名单只含 kimi 那条单位 ⇒ 点名的 ch_dsh **不在**编组名单里（units 钉死不成立，
    //   改道不被 units 合同挡住）；名单含 ch_kimi ⇒ kimi 池对这条单显式点名开放
    //   （pinned-only 闸的 ① 分支）。
    const rejectState = makeState();
    rejectState.missions = [
      missionFixture({ unitIds: ['unit_kimi'] }),
    ] as unknown as WorldState['missions'];
    const { host: rejectHost, commands: rejectCommands } = makeHost(rejectState, {
      policy: makePolicy(),
    });

    // 缺省档：拒收 —— 不建单、不落角色（带 mission_id 时另有编组相位回退，见下）。
    const thrown = await captureReject(
      taskAssignTool.handler(assignArgsWithMission('mission_1'), rejectHost)
    );
    expectDefaultRerouteReject(thrown, 'ch_dsh');
    expect(assignCommands(rejectCommands)).toHaveLength(0);
    expect(rejectState.tasks).toHaveLength(2);
    // 带 mission_id 的派单被拒 ⇒ 编组相位回退（running → pending，不留白占名额的相位）；
    //   回退是**编组侧**的动作，不是派单（没有 task.assign 命令、没有新任务）。
    expect(rejectCommands.map((command) => command.type)).toContain('mission.withdraw-confirm');

    // 显式授权 ⇒ 可挪进 kimi；回执第一行明示改道。
    // why 另起一份干净夹具：上一段的拒收已把编组相位回退成 pending，
    //   真机上这一段得先 confirm 才好再挂（挂载闸：pending 不接挂载）。
    const optInState = makeState();
    optInState.missions = [
      missionFixture({ unitIds: ['unit_kimi'] }),
    ] as unknown as WorldState['missions'];
    const { host: optInHost, commands: optInCommands } = makeHost(optInState, {
      policy: makePolicy(),
    });
    const result = await taskAssignTool.handler(
      assignArgsWithOptIn(assignArgsWithMission('mission_1')),
      optInHost
    );
    const command = optInCommands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_kimi');
    const data = receiptData(result);
    expect(Object.keys(data)[0]).toBe('reroute_notice');
    expect(data.reroute_notice as string).toContain('点名「试锋」已改道到「执秤」');
    expect(data.requested_character).toBe('ch_dsh');
    expect(data.landed_character).toBe('ch_kimi');
    // 落点依据 = 编组名单点名（mission_roster）。
    expect(data.reroute_reason).toBe('mission_roster');
  });

  it('正例B：mission labels 命中 byKind（kind:ui → [glm, kimi]）⇒ 缺省拒收；显式授权后可挪进 kimi', async () => {
    // 名单**不含** kimi（也不含点名的 ch_dsh）⇒ 这一条只考 labels 分支：
    //   kimi 池靠 `kind:ui` 命中策略 byKind 才开放（pinned-only 闸的 ② 分支）。
    const rejectState = makeState();
    rejectState.missions = [
      missionFixture({ labels: ['kind:ui'], unitIds: [] }),
    ] as unknown as WorldState['missions'];
    const { host: rejectHost, commands: rejectCommands } = makeHost(rejectState, {
      policy: makePolicy(),
    });

    // 缺省档：拒收 —— 不建单、不落角色。
    const thrown = await captureReject(
      taskAssignTool.handler(assignArgsWithMission('mission_1'), rejectHost)
    );
    expectDefaultRerouteReject(thrown, 'ch_dsh');
    expect(assignCommands(rejectCommands)).toHaveLength(0);
    expect(rejectState.tasks).toHaveLength(2);

    // 显式授权 ⇒ 可挪进 kimi（另起干净夹具：上一段的拒收已把编组相位回退成 pending）。
    const optInState = makeState();
    optInState.missions = [
      missionFixture({ labels: ['kind:ui'], unitIds: [] }),
    ] as unknown as WorldState['missions'];
    const { host: optInHost, commands: optInCommands } = makeHost(optInState, {
      policy: makePolicy(),
    });
    const result = await taskAssignTool.handler(
      assignArgsWithOptIn(assignArgsWithMission('mission_1')),
      optInHost
    );
    const command = optInCommands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_kimi');
    const data = receiptData(result);
    expect(Object.keys(data)[0]).toBe('reroute_notice');
    expect(data.reroute_notice as string).toContain('点名「试锋」已改道到「执秤」');
    expect(data.landed_character).toBe('ch_kimi');
  });

  it('fail-open：宿主没挂策略服务（dispatchPolicy 缺省）⇒ 缺省仍拒收；显式授权后旧行为照挪（落 kimi，other_pool）', async () => {
    const state = makeState();
    const { host, commands } = makeHost(state);

    // 缺省档：拒收（策略没挂也一样 —— 缺省拒收与策略挂不挂无关）。
    const thrown = await captureReject(taskAssignTool.handler(ASSIGN_ARGS, host));
    expectDefaultRerouteReject(thrown, 'ch_dsh');
    expect(commands).toHaveLength(0);

    // 显式授权 ⇒ 策略没挂 ⇒ 不设闸，旧行为照挪（落 kimi，other_pool）。
    const result = await taskAssignTool.handler(assignArgsWithOptIn(), host);
    const command = commands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_kimi');
    const data = receiptData(result);
    expect(data.landed_character).toBe('ch_kimi');
    expect(data.reroute_reason).toBe('other_pool');
  });

  it('留痕：显式授权后候选被 pinned-only 闸清空 ⇒ 打出一行含「pinned-only 闸」的排除依据日志', async () => {
    const state = makeState();
    const { host, commands } = makeHost(state, { policy: makePolicy() });

    // 缺省档：拒收（零副作用，不落任何角色）。
    const thrown = await captureReject(taskAssignTool.handler(ASSIGN_ARGS, host));
    expectDefaultRerouteReject(thrown, 'ch_dsh');
    expect(commands).toHaveLength(0);

    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await taskAssignTool.handler(assignArgsWithOptIn(), host);
      const joined = warnSpy.mock.calls.map((parts) => parts.join(' ')).join('\n');
      expect(joined).toContain('pinned-only 闸');
      expect(joined).toContain('ch_kimi');
      // 闸清空候选 ⇒ 宁排队（留在点名单位），不落 kimi。
      const command = commands[0] as AssignCommand;
      expect(command.characterId).toBe('ch_dsh');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('闸重定向：kimi 被闸住但 standard 池有空闲 ⇒ 缺省拒收；显式授权后改落 standard 池（不排队，也不落 kimi）', async () => {
    const state = withStandardIdle(makeState());
    const { host, commands } = makeHost(state, { policy: makePolicy() });

    // 缺省档：拒收（零副作用，不落任何角色）。
    const thrown = await captureReject(taskAssignTool.handler(ASSIGN_ARGS, host));
    expectDefaultRerouteReject(thrown, 'ch_dsh');
    expect(commands).toHaveLength(0);

    // 显式授权 ⇒ 改落 standard 池（回执第一行点名改道）。
    const result = await taskAssignTool.handler(assignArgsWithOptIn(), host);
    const command = commands[0] as AssignCommand;
    expect(command.characterId).toBe('ch_cc');
    const data = receiptData(result);
    expect(Object.keys(data)[0]).toBe('reroute_notice');
    expect(data.reroute_notice as string).toContain('点名「试锋」已改道到「拾薪」');
    expect(data.requested_character).toBe('ch_dsh');
    expect(data.landed_character).toBe('ch_cc');
    expect(data.reroute_reason).toBe('other_pool');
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
});
