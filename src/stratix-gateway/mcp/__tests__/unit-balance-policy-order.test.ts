/**
 * 文件职责：**按池均衡改道按策略池序选路 + 无凭据车道跳过**的契约测试（@since task_1797954818655_45）。
 *   实证事故（2026-12-22 23:10）：dsh 满载改道按单位 id 码位序选中织素 —— 其 kind（codex）
 *   不在任何策略池里且缺 NEWAPI_API_KEY，受理后直接拒单，浪费两轮派单。
 *   四组验收：
 *   ① 满载改道按策略池序逐池找：候选带画像池标注 ⇒ 绝不落非策略池 kind（codex 这类不入池的）；
 *   ② 无凭据车道在均衡挪单时就跳过（留痕 missing_required_env），不再白派一轮；
 *   ③ pinned-only 语义逐字保持：闸住不回退（宁排队），standard 池空闲照旧改落；
 *   ④ 宿主没挂 capabilityStore / 策略没挂 ⇒ 行为逐字回旧（kind 当池键的兼容口径）。
 * 输入：世界态夹具 + 纯函数（unitBalanceFacts / policyPoolOrderOf / chooseSpreadUnit）+ 真实 handler。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩派单工具本身 —— 挪动发生在 handler 里，测纯函数不算数；
 *   2. 不依赖跑测环境的环境键（凭据 / 均衡开关）—— describe 内钉死并还原。
 */

import type { CharacterTask, DetectedAgent, HudCommand, WorldState } from '../../../core/types';
import type { DispatchPolicy } from '../../../core/dispatch-policy/types';
import type { CapabilityRecord } from '../../../core/capability/types';
import type { CapabilityStore } from '../../../app/services/persistence/capability-store';
import { taskAssignTool } from '../tools/task';
import {
  chooseSpreadUnit,
  policyPoolOrderOf,
  type SpreadExclusion,
  type UnitBalanceFact,
  unitBalanceFacts,
} from '../tools/unit-balance';
import type { McpHost } from '../types';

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

function detected(kind: string): DetectedAgent {
  return {
    kind: kind as DetectedAgent['kind'],
    tier: 'T1',
    installed: true,
    status: 'installed',
    version: '1',
    path: `/usr/bin/${kind}`,
  };
}

/** 纯函数夹具：一条均衡事实（pool 可空 = 没有画像标注）。 */
function fact(
  id: string,
  kind: string | null,
  backlog: number,
  pool?: string | null
): UnitBalanceFact {
  return { id, name: id, kind: kind as UnitBalanceFact['kind'], pool, backlog, runnable: true };
}

/**
 * 世界态夹具：dsh 单位（试锋）压着两条活（到缺省上限 2）。
 * 追加角色用 withCharacter —— 每个角色都要有单位 + 已检出通道才算 runnable 候选。
 */
function makeState(): WorldState {
  return {
    activeInstanceId: INSTANCE,
    characters: [character('ch_dsh', '试锋', 'dsh')],
    detectedAgents: [detected('dsh')],
    units: [unit('unit_dsh', '试锋', 'ch_dsh')],
    tasks: [task('task_1', 'ch_dsh', 'queued'), task('task_2', 'ch_dsh', 'running')],
    missions: [],
  } as unknown as WorldState;
}

function withCharacter(state: WorldState, id: string, name: string, kind: string): WorldState {
  state.characters = [...(state.characters ?? []), character(id, name, kind)];
  state.detectedAgents = [...(state.detectedAgents ?? []), detected(kind)];
  state.units = [...(state.units ?? []), unit(`unit_${id}`, name, id)];
  return state;
}

/**
 * 生产策略的最小镜像（不 import 落盘策略文件——测试只关心本用例需要的字面量）：
 * 池 = cc 生产键的同构 {dsh, qwen, glm, minimax}；default 序 = 生产的 minimax>dsh>qwen>glm。
 */
function makePolicy(overrides: Record<string, unknown> = {}): DispatchPolicy {
  return {
    version: 1,
    pools: {
      dsh: { usageClass: 'standard' },
      qwen: { usageClass: 'standard' },
      glm: { usageClass: 'standard' },
      minimax: { usageClass: 'standard' },
      ...overrides,
    },
    priority: { default: ['minimax', 'dsh', 'qwen', 'glm'], byKind: {} },
  } as unknown as DispatchPolicy;
}

/** 能力画像记录夹具（只填本测试读的字段：runtime + pool）。 */
function record(runtime: string, pool: string, model = 'newapi/test-model'): CapabilityRecord {
  return { key: `${runtime}+${model}`, runtime, model, pool } as unknown as CapabilityRecord;
}

/** 登记表端口夹具：load() 返回给定 records（handler 的 capabilityStore 打桩）。 */
function makeCapabilityStore(records: readonly CapabilityRecord[]): CapabilityStore {
  return {
    load: () => ({ records }),
    save: () => undefined,
  } as unknown as CapabilityStore;
}

/** 派单命令收集口（模拟 core 建单：把任务挂到命令指定的角色上）。 */
function makeHost(
  state: WorldState,
  options: { policy?: DispatchPolicy; records?: readonly CapabilityRecord[] } = {}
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
    capabilityStore: options.records ? makeCapabilityStore(options.records) : undefined,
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

describe('均衡改道按策略池序选路（task_1797954818655_45）', () => {
  // ── 测试自持：凭据预检读进程环境，钉死并还原（同范本 unit-balance-pinned-only.test.ts 口径）──
  const ENV_NAMES = ['DEEPSEEK_API_KEY', 'NEWAPI_API_KEY', 'STRATIX_DSH_MODEL_ENDPOINT', 'STRATIX_UNIT_QUEUE_LIMIT'];
  const originalEnv = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of ENV_NAMES) {
      originalEnv.set(name, process.env[name]);
      delete process.env[name];
    }
    process.env.DEEPSEEK_API_KEY = 'test-only-placeholder';
    process.env.NEWAPI_API_KEY = 'test-only-placeholder';
  });

  afterEach(() => {
    for (const name of ENV_NAMES) {
      const value = originalEnv.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    originalEnv.clear();
  });

  // ── 纯函数：policyPoolOrderOf ──

  it('policyPoolOrderOf：default 序 + pools 没排到的池按码位序垫底 + 点名池垫最前', () => {
    const policy = makePolicy();
    // default [minimax, dsh, qwen, glm] 已铺满 ⇒ 序不变。
    expect(policyPoolOrderOf({ policy })).toEqual(['minimax', 'dsh', 'qwen', 'glm']);
    // default 只排了 qwen ⇒ 其余池（dsh/glm/minimax）按码位序垫底。
    const partial = { ...policy, priority: { default: ['qwen'], byKind: {} } } as unknown as DispatchPolicy;
    expect(policyPoolOrderOf({ policy: partial })).toEqual(['qwen', 'dsh', 'glm', 'minimax']);
    // 点名池垫最前（同池优先的既有语义保持）。
    expect(policyPoolOrderOf({ policy: partial, targetPool: 'glm' })).toEqual(['glm', 'qwen', 'dsh', 'minimax']);
  });

  it('policyPoolOrderOf：labels 的 kind:* 命中 byKind ⇒ 用那份序；没命中 ⇒ default', () => {
    const policy = {
      version: 1,
      pools: { kimi: { usageClass: 'pinned-only' }, glm: { usageClass: 'standard' }, dsh: { usageClass: 'standard' } },
      priority: { default: ['dsh'], byKind: { ui: ['glm', 'kimi'] } },
    } as unknown as DispatchPolicy;
    expect(policyPoolOrderOf({ policy, mission: { labels: ['kind:ui'] } })).toEqual(['glm', 'kimi', 'dsh']);
    expect(policyPoolOrderOf({ policy, mission: { labels: ['area:dispatch'] } })).toEqual(['dsh', 'glm', 'kimi']);
  });

  it('policyPoolOrderOf：default 里的未知池名丢弃（pools 没定义的不进序）', () => {
    const policy = {
      version: 1,
      pools: { dsh: { usageClass: 'standard' }, qwen: { usageClass: 'standard' } },
      priority: { default: ['ghost', 'qwen'], byKind: {} },
    } as unknown as DispatchPolicy;
    expect(policyPoolOrderOf({ policy })).toEqual(['qwen', 'dsh']);
  });

  // ── 纯函数：unitBalanceFacts 的画像池标注 ──

  it('unitBalanceFacts：characterPools 有标注 ⇒ fact.pool 带上；没传 ⇒ undefined（行为不变）', () => {
    const state = makeState();
    // 映射键 = **角色 id**（@since task_1798447289537_53：池归属按角色解 ——
    //   同一条通道下的两个角色可以落在不同的池里，键位不再是通道种类）。
    const withPool = unitBalanceFacts(state, new Map([['ch_dsh', 'dsh']]));
    expect(withPool[0]?.pool).toBe('dsh');
    const withoutPool = unitBalanceFacts(state);
    expect(withoutPool[0]?.pool).toBeUndefined();
  });

  // ── 纯函数：chooseSpreadUnit ① 满载改道按策略序、绝不落非策略池 kind ──

  it('纯函数①：dsh 满、候选 qwen 池标注 + codex 无标注 ⇒ 按策略序落 qwen，绝不落 codex', () => {
    const policy = makePolicy();
    const exclusions: SpreadExclusion[] = [];
    const spread = chooseSpreadUnit({
      facts: [
        fact('ch_dsh', 'dsh', 2, 'dsh'),
        fact('ch_qw', 'openclaw', 0, 'qwen'),
        fact('ch_cx', 'codex', 0), // 无画像标注 = 不在任何已登记的池里（实证里织素的形状）
      ],
      targetId: 'ch_dsh',
      limit: 2,
      policy,
      onExcluded: (exclusion) => exclusions.push(exclusion),
    });
    expect(spread?.to).toBe('ch_qw');
    expect(spread?.reason).toBe('other_pool');
    // 无标注的 codex 是 fail-open 尾部候选：没被闸、也没被选中（策略序先接住了 qwen）。
    expect(exclusions.some((item) => item.id === 'ch_cx')).toBe(false);
  });

  it('纯函数①：候选标注池不在策略 pools ⇒ 闸掉并留痕（非策略池），改落策略池候选', () => {
    const policy = makePolicy();
    const exclusions: SpreadExclusion[] = [];
    const spread = chooseSpreadUnit({
      facts: [
        fact('ch_dsh', 'dsh', 2, 'dsh'),
        fact('ch_bad', 'opencode', 0, 'ghost_pool'), // 画像标注了策略外的池
        fact('ch_qw', 'openclaw', 0, 'qwen'),
      ],
      targetId: 'ch_dsh',
      limit: 2,
      policy,
      onExcluded: (exclusion) => exclusions.push(exclusion),
    });
    expect(spread?.to).toBe('ch_qw');
    expect(exclusions.find((item) => item.id === 'ch_bad')?.reason).toContain('非策略池');
  });

  it('纯函数④：策略没挂 ⇒ 旧码位序逐字（无标注候选照选，不设池闸）', () => {
    const spread = chooseSpreadUnit({
      facts: [fact('ch_dsh', 'dsh', 2, 'dsh'), fact('ch_a', 'claude-code', 0), fact('ch_cx', 'codex', 0)],
      targetId: 'ch_dsh',
      limit: 2,
    });
    expect(spread?.to).toBe('ch_a'); // id 码位序第一个「别的池」= 旧行为
    expect(spread?.reason).toBe('other_pool');
  });

  it('纯函数③：候选只有 pinned-only 池（未点名）⇒ 不挪（宁排队，语义逐字保持）', () => {
    const policy = makePolicy({
      kimi: { usageClass: 'pinned-only' },
    });
    const spread = chooseSpreadUnit({
      facts: [fact('ch_dsh', 'dsh', 2, 'dsh'), fact('ch_k', 'kimi', 0, 'kimi')],
      targetId: 'ch_dsh',
      limit: 2,
      policy,
    });
    expect(spread).toBeNull();
  });

  // ── handler 级①：满载改道按策略序落 qwen 池角色（实证事故的复现与修复）──

  it('handler①：dsh 满、候选 qwen 池角色（画像标注）+ codex（无标注）⇒ 落 qwen，绝不落 codex', async () => {
    const state = withCharacter(makeState(), 'ch_qw', '砌墨', 'openclaw');
    withCharacter(state, 'ch_cx', '织素', 'codex');
    const { host, commands } = makeHost(state, {
      policy: makePolicy(),
      records: [record('openclaw', 'qwen', 'newapi/qwen4-35b-a3b')],
    });
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    expect(commands).toHaveLength(1);
    expect((commands[0] as AssignCommand).characterId).toBe('ch_qw');
  });

  it('handler②：环境删 NEWAPI_API_KEY ⇒ codex 车道均衡时就跳过（留痕 missing_required_env），落凭据齐的 qwen', async () => {
    const state = withCharacter(makeState(), 'ch_qw', '砌墨', 'openclaw');
    withCharacter(state, 'ch_cx', '织素', 'codex');
    const { host, commands } = makeHost(state, {
      policy: makePolicy(),
      records: [record('openclaw', 'qwen', 'newapi/qwen4-35b-a3b')],
    });
    delete process.env.NEWAPI_API_KEY; // 实证里织素的处境：缺凭据，受理后必拒单
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await taskAssignTool.handler(ASSIGN_ARGS, host);
    } finally {
      warnSpy.mockRestore();
    }
    expect(commands).toHaveLength(1);
    expect((commands[0] as AssignCommand).characterId).toBe('ch_qw');
  });

  it('handler②留痕：均衡日志写明 codex 缺 NEWAPI_API_KEY 的排除依据', async () => {
    const state = withCharacter(makeState(), 'ch_qw', '砌墨', 'openclaw');
    withCharacter(state, 'ch_cx', '织素', 'codex');
    const { host } = makeHost(state, {
      policy: makePolicy(),
      records: [record('openclaw', 'qwen', 'newapi/qwen4-35b-a3b')],
    });
    delete process.env.NEWAPI_API_KEY;
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await taskAssignTool.handler(ASSIGN_ARGS, host);
      const joined = warnSpy.mock.calls.map((parts) => parts.join(' ')).join('\n');
      expect(joined).toContain('missing_required_env');
      expect(joined).toContain('NEWAPI_API_KEY');
      expect(joined).toContain('ch_cx');
    } finally {
      warnSpy.mockRestore();
    }
  });

  // ── handler 级③：pinned-only 不回退（宁排队）+ standard 空闲照旧改落 ──

  it('handler③：kimi 池空闲但未点名 ⇒ 排队不挪（闸语义逐字保持，不回退 pinned-only）', async () => {
    const state = withCharacter(makeState(), 'ch_kimi', '执秤', 'kimi');
    const policy = makePolicy({ kimi: { usageClass: 'pinned-only' } });
    const { host, commands } = makeHost(state, {
      policy,
      records: [record('kimi', 'kimi', 'kimi-official')],
    });
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await taskAssignTool.handler(ASSIGN_ARGS, host);
    } finally {
      warnSpy.mockRestore();
    }
    // 宁排队 = 留在点名单位照常建单（对齐 unit-balance-pinned-only.test.ts 的三连场景口径）。
    expect(commands).toHaveLength(1);
    expect((commands[0] as AssignCommand).characterId).toBe('ch_dsh');
  });

  it('handler③：kimi 被闸但 standard 池（qwen）空闲 ⇒ 改落 qwen 池角色', async () => {
    const state = withCharacter(makeState(), 'ch_kimi', '执秤', 'kimi');
    withCharacter(state, 'ch_qw', '砌墨', 'openclaw');
    const policy = makePolicy({ kimi: { usageClass: 'pinned-only' } });
    const { host, commands } = makeHost(state, {
      policy,
      records: [record('kimi', 'kimi', 'kimi-official'), record('openclaw', 'qwen', 'newapi/qwen4-35b-a3b')],
    });
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    expect(commands).toHaveLength(1);
    expect((commands[0] as AssignCommand).characterId).toBe('ch_qw');
  });

  // ── handler 级④：宿主没挂 capabilityStore / 画像没标注 ⇒ 行为逐字回旧 ──

  it('handler④：没挂 capabilityStore ⇒ kind 当池键的兼容口径照跑（default 序命中 kind 同名池）', async () => {
    const state = withCharacter(makeState(), 'ch_kimi', '执秤', 'kimi');
    // 夹具里池名与 kind 同名（旧测试的形状）：无标注 ⇒ 回退 kind 读池 ⇒ kimi ∈ 策略池。
    const policy = makePolicy({ kimi: { usageClass: 'standard' } });
    const { host, commands } = makeHost(state, { policy });
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    expect(commands).toHaveLength(1);
    expect((commands[0] as AssignCommand).characterId).toBe('ch_kimi');
  });

  it('handler④：同 runtime 多条画像记录 ⇒ 取策略池序最靠前的池（冲突确定性，不被坏标注带偏）', async () => {
    const state = withCharacter(makeState(), 'ch_qw', '砌墨', 'openclaw');
    const { host, commands } = makeHost(state, {
      policy: makePolicy(),
      // openclaw 两条记录：qwen（策略里）+ ghost_pool（策略外）。映射必须取 qwen ——
      //   取错 ghost_pool ⇒ 候选被「非策略池」闸掉 ⇒ 本单挪不成（可观测的分界）。
      records: [record('openclaw', 'ghost_pool', 'newapi/ghost'), record('openclaw', 'qwen', 'newapi/qwen4-35b-a3b')],
    });
    await taskAssignTool.handler(ASSIGN_ARGS, host);
    expect(commands).toHaveLength(1);
    expect((commands[0] as AssignCommand).characterId).toBe('ch_qw');
  });
});
