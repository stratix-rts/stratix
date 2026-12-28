/**
 * 文件职责：**按池均衡派单**的守卫用例（@since task_1797497594922_5 · mission_1797470205184_134）——
 *   两条验收守卫 + 若干边界：① 点名单位队列深度到上限 + 别的池有空闲单位 ⇒ 新单落那个空闲单位；
 *   ② 同池串行语义保持（深度没到上限就不挪）；③ 找不到空闲单位 ⇒ 照旧派（fail-open，不卡死活）。
 * 输入：世界态夹具（角色 / 单位 / 检出清单 / 任务）+ 派单工具的真实 handler（打桩宿主只补命令通道）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩派单工具本身 —— 挪动发生在 handler 里，测纯函数不算数；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离状态，跑完即弃。
 *   3. 不依赖跑测环境的环境键（凭据 / 均衡开关）—— describe 内 beforeEach/afterEach 钉死并还原。
 */

import {
  resolveCharacterPools,
  type CapabilityRecord,
} from '../../../core/capability';
import type { DispatchPolicy } from '../../../core/dispatch-policy/types';
import type { CharacterTask, HudCommand, WorldState } from '../../../core/types';
import { taskAssignTool } from '../tools/task';
import {
  DEFAULT_UNIT_QUEUE_LIMIT,
  chooseSpreadUnit,
  missionRosterCharacterIds,
  unitBalanceFacts,
  unitQueueLimit,
  type UnitBalanceFact,
} from '../tools/unit-balance';
import type { McpHost } from '../types';

const INSTANCE = 'wsp_sandbox';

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

function character(id: string, name: string, agentKind: string, model?: string): WorldState['characters'][number] {
  return {
    id,
    name,
    persona: `${name} 的人设`,
    level: 1,
    experience: 0,
    agentKind,
    // 模型绑定（@since task_1798447289537_53）：池归属按**记录**绑池 ⇒ 角色得带模型。
    ...(model !== undefined ? { model } : {}),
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

/** 世界态夹具：一个 dsh 单位（压着两条活）+ 一个 claude-code 单位（闲着）。 */
function makeState(): WorldState {
  return {
    activeInstanceId: INSTANCE,
    characters: [character('ch_dsh', '试锋', 'dsh'), character('ch_cc', '拾薪', 'claude-code')],
    detectedAgents: [
      { kind: 'dsh', tier: 'T1', installed: true, status: 'installed', version: '1', path: '/usr/bin/dsh' },
      {
        kind: 'claude-code',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1',
        path: '/usr/bin/claude',
      },
    ],
    units: [unit('unit_dsh', '试锋', 'ch_dsh'), unit('unit_cc', '拾薪', 'ch_cc')],
    tasks: [task('task_1', 'ch_dsh', 'queued'), task('task_2', 'ch_dsh', 'running')],
    missions: [],
  } as unknown as WorldState;
}

/** 派单命令的收集口（模拟 core 建单：把任务挂到命令指定的角色上）。 */
function makeHost(state: WorldState): { host: McpHost; commands: HudCommand[] } {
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
  } as unknown as McpHost;
  return { host, commands };
}

const ASSIGN_ARGS = {
  character: 'ch_dsh',
  prompt: '把这条单派出去',
  workspace: {},
  allowedPaths: ['src'],
  verificationCommands: ['node --version'],
  // @since task_1798051473178_18：按池均衡改道必须**显式授权**（缺省档翻成拒收）——
  //   本文件钉的是「授权后均衡照跑」，故显式传 allow_reroute=true；断言逐字未改。
  allow_reroute: true,
};

describe('按池均衡派单', () => {
  // ── 测试自持（@since task_1797500651161_15 · R2 返修）──
  //   派单 handler 在受理前有一道**凭据预检**（tools/task.ts：missing_required_env），
  //   读的是**进程环境**：点名的 dsh 通道默认要 DEEPSEEK_API_KEY。环境里没有这条凭据时
  //   handler 直接抛 McpToolError —— 用例挂在守门上，而不是挂在均衡逻辑上
  //   （R2 返修起因：服务机有 DEEPSEEK_API_KEY、父检主检出没有 ⇒ 同一份代码 2 例红）。
  //   口径：测试内自持，不引全局 setup；跑测环境有多少环境键都不影响判定。
  //   钉死的三处环境依赖：
  //     1. DEEPSEEK_API_KEY —— 占位凭据（值不参与任何断言，只让预检过闸）；
  //     2. STRATIX_DSH_MODEL_ENDPOINT —— dsh 自定义端点会让预检改看端点自带的 apiKeyEnv
  //        （本机是 STRATIX_DSH_API_KEY），删掉 ⇒ 预检回到默认路由的 DEEPSEEK_API_KEY；
  //     3. STRATIX_UNIT_QUEUE_LIMIT —— 均衡深度上限的现场开关（0/负数 = 关守门），
  //        删掉 ⇒ 守卫①的「到上限就挪」按缺省 2 判定，不受跑测环境影响。
  const ENV_NAMES = [
    'DEEPSEEK_API_KEY',
    'STRATIX_DSH_MODEL_ENDPOINT',
    'STRATIX_UNIT_QUEUE_LIMIT',
  ] as const;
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

  it('守卫①：点名单位深度到上限 + 别的池有空闲单位 ⇒ 新单落那个空闲单位（跨池铺开）', async () => {
    const state = makeState();
    const { host, commands } = makeHost(state);
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    expect(commands).toHaveLength(1);
    const command = commands[0] as HudCommand & { type: string; characterId: string };
    expect(command.type).toBe('task.assign');
    // 点名的试锋（dsh）已经压着 2 条（queued + running）⇒ 深度到上限（2）⇒ 落到闲着的拾薪（claude-code）。
    expect(command.characterId).toBe('ch_cc');
  });

  it('守卫②：同池串行语义保持 —— 深度没到上限就不挪（还是点名那个单位）', async () => {
    const state = makeState();
    state.tasks = [task('task_1', 'ch_dsh', 'running')];
    const { host, commands } = makeHost(state);
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    const command = commands[0] as HudCommand & { type: string; characterId: string };
    expect(command.characterId).toBe('ch_dsh');
  });

  it('fail-open：没有空闲单位可挪 ⇒ 照旧派给点名单位（均衡不卡死活）', async () => {
    const state = makeState();
    state.tasks = [
      task('task_1', 'ch_dsh', 'queued'),
      task('task_2', 'ch_dsh', 'running'),
      task('task_3', 'ch_cc', 'running'),
    ];
    const { host, commands } = makeHost(state);
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    const command = commands[0] as HudCommand & { type: string; characterId: string };
    expect(command.characterId).toBe('ch_dsh');
  });

  it('纯函数：同编组名单上的空闲单位优先（编组语义优先于跨池铺开）', () => {
    const facts: UnitBalanceFact[] = [
      { id: 'ch_dsh', name: '试锋', kind: 'dsh', backlog: 2, runnable: true },
      { id: 'ch_cc', name: '拾薪', kind: 'claude-code', backlog: 0, runnable: true },
      { id: 'ch_team', name: '织云', kind: 'claude-code', backlog: 0, runnable: true },
    ];
    const decision = chooseSpreadUnit({
      facts,
      targetId: 'ch_dsh',
      limit: 2,
      rosterIds: ['ch_team'],
    });
    expect(decision).toEqual({ from: 'ch_dsh', to: 'ch_team', reason: 'mission_roster' });
  });

  it('纯函数：跨池优先于同池（多池空闲 ⇒ 分铺到不同的池）', () => {
    const facts: UnitBalanceFact[] = [
      { id: 'ch_dsh', name: '试锋', kind: 'dsh', backlog: 2, runnable: true },
      { id: 'ch_dsh2', name: '试锋二号', kind: 'dsh', backlog: 0, runnable: true },
      { id: 'ch_cc', name: '拾薪', kind: 'claude-code', backlog: 0, runnable: true },
    ];
    const decision = chooseSpreadUnit({ facts, targetId: 'ch_dsh', limit: 2 });
    expect(decision).toEqual({ from: 'ch_dsh', to: 'ch_cc', reason: 'other_pool' });
  });

  it('纯函数：只有同池有空闲单位 ⇒ 同池内挪（池内串行不越池乱序）', () => {
    const facts: UnitBalanceFact[] = [
      { id: 'ch_dsh', name: '试锋', kind: 'dsh', backlog: 2, runnable: true },
      { id: 'ch_dsh2', name: '试锋二号', kind: 'dsh', backlog: 0, runnable: true },
    ];
    const decision = chooseSpreadUnit({ facts, targetId: 'ch_dsh', limit: 2 });
    expect(decision).toEqual({ from: 'ch_dsh', to: 'ch_dsh2', reason: 'same_pool' });
  });

  it('纯函数：深度没到上限 ⇒ 不挪（null）', () => {
    const facts: UnitBalanceFact[] = [
      { id: 'ch_dsh', name: '试锋', kind: 'dsh', backlog: 1, runnable: true },
      { id: 'ch_cc', name: '拾薪', kind: 'claude-code', backlog: 0, runnable: true },
    ];
    expect(chooseSpreadUnit({ facts, targetId: 'ch_dsh', limit: 2 })).toBeNull();
  });

  it('纯函数：不可接活的单位（离线 / 未装 / 未绑定）不作为候选', () => {
    const facts: UnitBalanceFact[] = [
      { id: 'ch_dsh', name: '试锋', kind: 'dsh', backlog: 2, runnable: true },
      { id: 'ch_off', name: '离线角色', kind: 'claude-code', backlog: 0, runnable: false },
    ];
    expect(chooseSpreadUnit({ facts, targetId: 'ch_dsh', limit: 2 })).toBeNull();
  });

  it('纯函数：被排除的单位（熔断冷却 / 不支持本次参考图）不作为候选', () => {
    const facts: UnitBalanceFact[] = [
      { id: 'ch_dsh', name: '试锋', kind: 'dsh', backlog: 2, runnable: true },
      { id: 'ch_cc', name: '拾薪', kind: 'claude-code', backlog: 0, runnable: true },
      { id: 'ch_cc2', name: '执矩', kind: 'claude-code', backlog: 0, runnable: true },
    ];
    const decision = chooseSpreadUnit({
      facts,
      targetId: 'ch_dsh',
      limit: 2,
      excludedIds: ['ch_cc'],
    });
    expect(decision?.to).toBe('ch_cc2');
  });

  it('环境开关：0 / 负数 = 关闭守门（逐字旧行为）；缺省 = 2', () => {
    expect(unitQueueLimit({})).toBe(DEFAULT_UNIT_QUEUE_LIMIT);
    expect(unitQueueLimit({ STRATIX_UNIT_QUEUE_LIMIT: '0' })).toBeNull();
    expect(unitQueueLimit({ STRATIX_UNIT_QUEUE_LIMIT: '-1' })).toBeNull();
    expect(unitQueueLimit({ STRATIX_UNIT_QUEUE_LIMIT: '3' })).toBe(3);
  });

  it('事实投影：在办深度只数未终态的活（终态不占深度）', () => {
    const state = makeState();
    state.tasks = [
      task('task_1', 'ch_dsh', 'queued'),
      task('task_2', 'ch_dsh', 'running'),
      task('task_3', 'ch_dsh', 'awaiting_approval'),
      task('task_4', 'ch_dsh', 'completed'),
    ];
    const facts = unitBalanceFacts(state);
    expect(facts.find((fact) => fact.id === 'ch_dsh')?.backlog).toBe(3);
    expect(facts.find((fact) => fact.id === 'ch_cc')?.backlog).toBe(0);
  });

  it('编组名单：mission 的单位 id 映射到角色 id', () => {
    const state = makeState();
    state.missions = [
      { id: 'mission_1', unitIds: ['unit_cc', 'unit_dsh'], phase: 'running' },
    ] as unknown as WorldState['missions'];
    expect(missionRosterCharacterIds(state, 'mission_1').sort()).toEqual(['ch_cc', 'ch_dsh']);
    expect(missionRosterCharacterIds(state, null)).toEqual([]);
  });
});

// ============================================================================
// 按角色绑池（@since task_1798447289537_53 · mission_1798433527648_19）
//   池归属按**角色**解（core/capability 的共享解析器 resolveCharacterPools）：
//   同一条通道下的两个角色可以落在**不同的池**里 —— 按通道折叠会把它们挤进同一个池
//   （生产形态：openclaw 通道被 glm 池占住 ⇒ 千问池在派单侧根本表达不出来）。
// ============================================================================

describe('按角色绑池：同通道的两个角色各落各的池', () => {
  /** 能力登记表夹具：同一条 openclaw 通道下的两条记录（glm 池 / qwen 池）。 */
  const RECORDS: readonly CapabilityRecord[] = [
    {
      key: 'openclaw+newapi/glm-5.4',
      runtime: 'openclaw',
      model: 'newapi/glm-5.4',
      pool: 'glm',
    } as unknown as CapabilityRecord,
    {
      key: 'openclaw+newapi/qwen4-35b-a3b',
      runtime: 'openclaw',
      model: 'newapi/qwen4-35b-a3b',
      pool: 'qwen',
    } as unknown as CapabilityRecord,
  ];

  /** 策略夹具：qwen / glm 两个池，池序 qwen 在前。 */
  const POLICY = {
    version: 1,
    pools: {
      glm: { modelFamilies: ['glm'], concurrency: 1 },
      qwen: { modelFamilies: ['qwen'], concurrency: 2 },
    },
    priority: { default: ['qwen', 'glm'], byKind: {} },
  } as unknown as DispatchPolicy;

  /** 世界态夹具：两个同通道（openclaw）角色，各绑各的模型；glm 那个压着两条活（到缺省上限 2）。 */
  function makeTwoPoolState(): WorldState {
    return {
      activeInstanceId: INSTANCE,
      characters: [
        character('ch_glm', '照野', 'openclaw', 'newapi/glm-5.4'),
        character('ch_qwen', '砌墨', 'openclaw', 'newapi/qwen4-35b-a3b'),
      ],
      detectedAgents: [
        {
          kind: 'openclaw',
          tier: 'T1',
          installed: true,
          status: 'installed',
          version: '1',
          path: '/usr/bin/openclaw',
        },
      ],
      units: [unit('unit_glm', '照野', 'ch_glm'), unit('unit_qwen', '砌墨', 'ch_qwen')],
      tasks: [task('task_1', 'ch_glm', 'queued'), task('task_2', 'ch_glm', 'running')],
      missions: [],
    } as unknown as WorldState;
  }

  /** 生产同款接线：共享解析器出「角色 id ⇒ 池」⇒ 均衡事实按角色 id 取池。 */
  function factsOf(state: WorldState): UnitBalanceFact[] {
    const pools = resolveCharacterPools({
      records: RECORDS,
      characters: (state.characters ?? []).map((item) => ({
        id: item.id,
        agentKind: item.agentKind ?? null,
        model: item.model ?? null,
      })),
      poolOrder: POLICY.priority.default,
    });
    return unitBalanceFacts(state, pools);
  }

  it('unitBalanceFacts：池标注按**角色 id** 查 ⇒ 同通道的两个角色池各不相同', () => {
    const facts = factsOf(makeTwoPoolState());
    expect(facts.find((fact) => fact.id === 'ch_glm')?.pool).toBe('glm');
    expect(facts.find((fact) => fact.id === 'ch_qwen')?.pool).toBe('qwen');
  });

  it('选路不串池：点名的角色到上限 ⇒ 挪到**另一个池**的那个角色（不是同池串行）', () => {
    const facts = factsOf(makeTwoPoolState());
    const decision = chooseSpreadUnit({
      facts,
      targetId: 'ch_glm',
      limit: 2,
      policy: POLICY,
    });
    expect(decision?.to).toBe('ch_qwen');
    expect(decision?.reason).toBe('other_pool');
  });

  it('没绑模型的角色 ⇒ 回退折叠（该通道下池序最靠前那条记录的池）', () => {
    const state = makeTwoPoolState();
    state.characters = [
      character('ch_unbound', '负暄', 'openclaw'),
      ...(state.characters ?? []),
    ] as unknown as WorldState['characters'];
    const facts = factsOf(state);
    // 池序 ['qwen','glm'] ⇒ 回退折叠取 qwen（绑定模型的那条记录也在 qwen 池，一致）。
    expect(facts.find((fact) => fact.id === 'ch_unbound')?.pool).toBe('qwen');
  });

  it('变异抽检：只改登记表一行（qwen 记录 pool → glm）⇒ 泵面读到的池归属**跟着翻**（登记表是唯一事实源）', () => {
    // 基准：生产同款接线（resolveCharacterPools → unitBalanceFacts）下，砌墨落 qwen 池。
    expect(factsOf(makeTwoPoolState()).find((fact) => fact.id === 'ch_qwen')?.pool).toBe('qwen');

    // 变异：只改那一行登记（qwen 记录 pool: qwen → glm），角色绑定 / 池序 / 世界态全不动
    //   ⇒ 同一条生产接线下，砌墨的池归属翻成 glm。
    //   为什么这就证明了「同源」：泵面（本文件的接线）与改道面（task-service 的改道候选）
    //   吃的是**同一个解析器** resolveCharacterPools / resolveCharacterPool + **同一份登记表**
    //   —— 登记表上这一行变了，两面对同一个角色解析出的池必然同时变，
    //   不存在「改了登记 routing 不动」的第二套映射。
    const mutated: readonly CapabilityRecord[] = [
      RECORDS[0] as CapabilityRecord,
      { ...RECORDS[1], pool: 'glm' } as CapabilityRecord,
    ];
    const pools = resolveCharacterPools({
      records: mutated,
      characters: (makeTwoPoolState().characters ?? []).map((item) => ({
        id: item.id,
        agentKind: item.agentKind ?? null,
        model: item.model ?? null,
      })),
      poolOrder: POLICY.priority.default,
    });
    const facts = unitBalanceFacts(makeTwoPoolState(), pools);
    expect(facts.find((fact) => fact.id === 'ch_qwen')?.pool).toBe('glm');
    // 对照组：绑 glm 模型的照野不受这一行影响（仍按自己的记录落 glm 池）。
    expect(facts.find((fact) => fact.id === 'ch_glm')?.pool).toBe('glm');
  });
});
