/**
 * 文件职责：`stratix_team_create` 的单测 —— 零写计划面 / 写面闭环（建档 + 立编组 + 接单开工）、
 *   队形自动选择、护栏合同随编组任务落进世界态、幂等回放与错误路径。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ driver 注册表。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建档 / 立编组必须真的过一遍 core（否则测的是「回执长得对」，
 *      不是「队伍真的建出来并上了战场」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离 store，跑完即弃；
 *   3. 不断言具体 id —— 只断言事实（名册里有几个角色、编组任务在哪个相位、护栏合同读不读得回）。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { parseTeamGuardrailBlock } from '../../../app/services/team-guardrail-contract';
import type { CharacterView, WorldState } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { McpToolError } from '../envelope';
import { teamCreateTool } from '../tools/team';
import type { McpHost } from '../types';

/** 名册里既有的一位（建队的硬前置：名册非空 + 有活跃 driver）。 */
const LEAD: CharacterView = {
  id: 'char_lead',
  name: '老周',
  persona: '资深工程师，负责派工与复核。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: 'default',
  instanceId: 'wsp_sandbox',
};

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [LEAD],
    detectedAgents: [],
    units: [],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

/** 回执的数据段（只取本用例要断言的字段；其余字段不钉死，避免契约无谓抖动）。 */
interface BuildData {
  readonly status: string;
  readonly template: string;
  readonly template_source: string;
  readonly formation: { readonly size: number; readonly seats: readonly { readonly role: string; readonly count: number }[] };
  readonly members: readonly { readonly role: string; readonly name: string }[];
  readonly guardrails: {
    readonly wip_limit: number;
    readonly verification_commands: readonly { readonly name: string; readonly command: string }[];
    readonly write_scope: { readonly allowed_paths: readonly string[]; readonly forbidden_paths: readonly string[] };
  };
  readonly planned_commands: readonly { readonly key: string; readonly command: string }[];
  readonly characters: readonly { readonly id: string; readonly name: string | null; readonly unit_id: string | null }[];
  readonly mission_id: string | null;
  readonly mission_phase: string | null;
  readonly idempotent_replay: boolean;
}

async function callBuild(host: McpHost, args: Record<string, unknown>): Promise<BuildData> {
  const result = await teamCreateTool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: BuildData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 调工具并把抛出的业务失败收敛成 McpToolError（没抛就是用例失败）。 */
async function expectToolError(
  host: McpHost,
  args: Record<string, unknown>
): Promise<McpToolError> {
  try {
    await teamCreateTool.handler(args, host);
  } catch (error) {
    expect(error).toBeInstanceOf(McpToolError);
    return error as McpToolError;
  }
  throw new Error('期望工具抛业务失败，但它成功了');
}

describe('stratix_team_create', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      // driver 注册表：没登记的项目回落内置副驾（ui-copilot）——与生产同口径。
      drivers: createTaskDriverService(),
      ...overrides,
    });

  it('零写面：confirm 缺省 false ⇒ 名册与编组任务一个都不多，回执给出队形 / 成员 / 护栏 / 将要派发的命令', async () => {
    const host = makeHost();
    const data = await callBuild(host, { goal: '把搜索页也顺手做掉，你看着分工' });

    expect(data.status).toBe('planned');
    // 零写：名册没多角色、战场上没多单位、编组任务一条也没立。
    expect(host.getWorldState().characters).toHaveLength(1);
    expect(host.getWorldState().units).toHaveLength(0);
    expect(host.getWorldState().missions ?? []).toHaveLength(0);
    // 队形：编排者-工人 = 1 编排者 + 2 工人。
    expect(data.formation.size).toBe(3);
    expect(data.members.map((member) => member.role)).toEqual(['orchestrator', 'worker', 'worker']);
    // 护栏随队生成（数值引用既有事实源）。
    expect(data.guardrails.wip_limit).toBeGreaterThan(0);
    expect(data.guardrails.verification_commands.length).toBeGreaterThan(0);
    // 允许写范围刻意为空（不得虚构默认白名单）。
    expect(data.guardrails.write_scope.allowed_paths).toEqual([]);
    // 将要派发的命令：N 条建档 + 1 条立编组。
    expect(data.planned_commands.filter((command) => command.command === 'character.create')).toHaveLength(3);
    expect(data.planned_commands.filter((command) => command.command === 'mission.create')).toHaveLength(1);
  });

  it('写面：confirm=true ⇒ 角色进名册并上场、编组任务立起来且已开工', async () => {
    const host = makeHost();
    const data = await callBuild(host, { goal: '把搜索页也顺手做掉，你看着分工', confirm: true });

    expect(data.status).toBe('succeeded');
    // 名册：既有 1 位 + 新建 3 位。
    expect(host.getWorldState().characters).toHaveLength(4);
    expect(data.characters).toHaveLength(3);
    // 建档即上场：每个角色都有战场单位（unit_<角色 id>）。
    for (const character of data.characters) {
      expect(character.unit_id).toBe(`unit_${character.id}`);
    }
    // 编组任务：立起来并接单开工（phase = running）。
    expect(data.mission_id).not.toBeNull();
    expect(data.mission_phase).toBe('running');
    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === data.mission_id);
    expect(mission?.phase).toBe('running');
    // 编组任务挂了全队（3 个单位）。
    expect(mission?.unitIds).toHaveLength(3);
  });

  it('护栏合同随编组任务落进世界态 ⇒ 事后读得回同一份合同', async () => {
    const host = makeHost();
    const data = await callBuild(host, { goal: '做完自己改到通过为止', confirm: true });

    const mission = (host.getWorldState().missions ?? []).find((item) => item.id === data.mission_id);
    expect(mission).toBeDefined();
    // 合同块落在 brief.constraints（世界态里的编组任务上）⇒ 用既有解析器读回同一份形状。
    const contract = parseTeamGuardrailBlock(mission?.brief?.constraints ?? null);
    expect(contract).not.toBeNull();
    expect(contract?.wipLimit).toBe(data.guardrails.wip_limit);
    expect(contract?.verificationCommands.map((item) => item.name)).toEqual(
      data.guardrails.verification_commands.map((item) => item.name)
    );
    expect(contract?.writeScope.allowedPaths).toEqual([]);
  });

  it('队形自动选：句子里认得出的方式 ⇒ 那一档；认不出 ⇒ 缺省三件套（如实标来源）', async () => {
    const host = makeHost();
    const signaled = await callBuild(host, { goal: '几件事一起干：三个页面同时开工' });
    expect(signaled.template).toBe('parallel');
    expect(signaled.template_source).toBe('goal-signal');

    const fallback = await callBuild(host, { goal: '把登录页重做一遍' });
    expect(fallback.template).toBe('implement-review-copilot');
    expect(fallback.template_source).toBe('default-trio');
    // 三件套 = 一名编排者 + 一名工人 + 一名复核者。
    expect(fallback.members.map((member) => member.role)).toEqual(['orchestrator', 'worker', 'reviewer']);
  });

  it('显式 formation ⇒ 用指定的那一档（来源标「调用方指定」）', async () => {
    const host = makeHost();
    const data = await callBuild(host, { goal: '做完自己改到通过', formation: 'evaluator-optimizer' });
    expect(data.template).toBe('evaluator-optimizer');
    expect(data.template_source).toBe('explicit');
    expect(data.members.map((member) => member.role)).toEqual(['worker', 'reviewer']);
  });

  it('显式 formation 与句中信号不一致 ⇒ 拒（不悄悄换一支队伍）', async () => {
    const host = makeHost();
    const error = await expectToolError(host, { goal: '几件事一起干', formation: 'step-by-step' });
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(1);
  });

  it('显式缺省三件套 ⇒ 走三件套那一档（来源标「调用方指定」）', async () => {
    const host = makeHost();
    const data = await callBuild(host, { goal: '把登录页重做一遍', formation: 'implement-review-copilot' });
    expect(data.template).toBe('implement-review-copilot');
    expect(data.template_source).toBe('explicit');
    expect(data.members.map((member) => member.role)).toEqual(['orchestrator', 'worker', 'reviewer']);
  });

  it('歧义句 ⇒ invalid_arguments（名册一个字没多）', async () => {
    const host = makeHost();
    const error = await expectToolError(host, { goal: '先按步骤来，剩下的几件事一起干' });
    expect(error.code).toBe('invalid_arguments');
    expect(host.getWorldState().characters).toHaveLength(1);
  });

  it('幂等：同一个 idempotency_key 再来 ⇒ 回放首次回执、不再建第二支队', async () => {
    const host = makeHost();
    const first = await callBuild(host, {
      goal: '把搜索页也顺手做掉，你看着分工',
      confirm: true,
      idempotencyKey: 'r5live_team_1',
    });
    const second = await callBuild(host, {
      goal: '把搜索页也顺手做掉，你看着分工',
      confirm: true,
      idempotencyKey: 'r5live_team_1',
    });

    expect(first.idempotent_replay).toBe(false);
    expect(second.idempotent_replay).toBe(true);
    expect(second.characters.map((character) => character.id)).toEqual(
      first.characters.map((character) => character.id)
    );
    // 名册没有多出一支队（既有 1 位 + 一次建队的 3 位）。
    expect(host.getWorldState().characters).toHaveLength(4);
  });

  it('名册为空 ⇒ invalid_arguments（零副作用：不建任何东西）', async () => {
    const emptyStore = makeStore({ characters: [] });
    const stop = createCoreRuntime({ store: emptyStore }).start();
    try {
      const host = createCoreMcpHost({
        store: emptyStore,
        dispatch: emitCommand,
        drivers: createTaskDriverService(),
      });
      const error = await expectToolError(host, { goal: '把搜索页也顺手做掉', confirm: true });
      expect(error.code).toBe('invalid_arguments');
      expect(emptyStore.getState().characters).toHaveLength(0);
      expect(emptyStore.getState().missions ?? []).toHaveLength(0);
    } finally {
      stop();
    }
  });
});
