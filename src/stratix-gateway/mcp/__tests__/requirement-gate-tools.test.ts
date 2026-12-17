/**
 * 文件职责：需求门在 MCP 工具面的单测（mission_1796617749310_16 R2）—— 三件事：
 *   ① stratix_mission_decompose 的 children[i].gate：拆解落地后把子任务登记成需求门（账本 + 回执），
 *      gate 不进发给 core 的 spec；没有账本的宿主零副作用拒绝；
 *   ② stratix_mission_complete：门没过不放行（按门的状态说清下一步）；
 *   ③ stratix_copilot_status 的 requirement_gates 段。
 *   另有 mission_1796698998842_32 R1 的两件：④ `stratix_mission_cancel` 的需求门放弃出口（门卡住的 running 可叫停）；
 *   ⑤ requirement_gates 段不列终态 / 已删除任务上的门。
 *   另有 mission_1796770596007_7 S2 的一件：⑥ `requirement_gates` 段按实例过滤（别的副本的门计入 omitted_other_instance）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ 纯逻辑需求门账本。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 拆解与关单必须真的过一遍 core 状态机（否则测的是"回执长得对"）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 */

import { createRequirementGateLedger, type RequirementGateLedger } from '../../../app/services/requirement-gate';
import { emitCommand } from '../../../core/bus';
import { createMissionManager } from '../../../core/mission';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { HudCommand } from '../../../core/types';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { MCP_ERROR_CATALOG, McpToolError, type McpFailureEnvelope } from '../envelope';
import { buildToolRegistry } from '../registry';
import { createMcpServer, DEFAULT_MCP_TOOLS } from '../server';
import { copilotStatusTool } from '../tools/governance';
import { missionCancelTool, missionCompleteTool, missionCreateTool, missionDecomposeTool } from '../tools/mission';
import type { JsonRpcSuccessResponse, McpHost, ToolCallResult, ToolSpec } from '../types';

function makeStore(): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
      { id: 'ch_codex', name: 'Codex', persona: '你是 Codex', level: 5, experience: 40, agentKind: 'codex' },
    ],
    detectedAgents: [
      { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/bin/kimi' },
    ],
    units: [
      { id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true },
      { id: 'unit_codex', name: 'Codex', status: 'idle', missionId: null, power: 0, characterId: 'ch_codex', online: true },
    ],
    missions: [],
    tasks: [],
  });
}

interface DecomposeData {
  parent_id: string;
  children: Array<{ key: string; mission_id: string; gate?: string }>;
  gates: Array<{ key: string; mission_id: string; kind: string }>;
}

/** 合法的子任务条目（四段 brief 齐全）。 */
function okChild(key: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key,
    title: `子任务 ${key}`,
    brief: {
      requirements: `把 ${key} 做完`,
      acceptance: `${key} 的验收标准`,
      deliverables: `${key} 的交付物`,
      constraints: `${key} 的约束`,
    },
    ...extra,
  };
}

/** 账本（纯逻辑，不落盘）；时钟递增，登记先后稳定。 */
function makeGates(): RequirementGateLedger {
  let clock = 0;
  return createRequirementGateLedger({ now: () => ++clock, append: () => undefined });
}

/** 问初的澄清单（围栏代码块）。 */
function clarifyDelivery(questions: ReadonlyArray<{ id: string; ask: string }>): string {
  return [
    '```requirement-clarify',
    JSON.stringify({
      version: 1,
      gate: 'requirement-clarify',
      restatement: '把需求门接进 MCP',
      checklist: [{ id: 'c1', question: '拆解带 gate 是否登记', evidence: 'requirement-gate-tools.test.ts' }],
      questions,
    }),
    '```',
  ].join('\n');
}

/** 问初的对照单（围栏代码块）：一条 fail 项 + conclusion=reject ⇒ 打回。 */
function rejectedMatchDelivery(): string {
  return [
    '```requirement-match',
    JSON.stringify({
      version: 1,
      gate: 'requirement-match',
      items: [{ id: 'i1', verdict: 'fail', expected: '关单被拦', actual: '关单放行了', evidence: '验收红了' }],
      conclusion: 'reject',
      gaps: ['关单拦截这条没做'],
    }),
    '```',
  ].join('\n');
}

/** 问初的对照单（围栏代码块）：条目全 pass + conclusion=pass ⇒ 通过。 */
function passedMatchDelivery(): string {
  return [
    '```requirement-match',
    JSON.stringify({ version: 1, items: [{ id: 'i1', verdict: 'pass', expected: 'x', actual: 'x' }], conclusion: 'pass' }),
    '```',
  ].join('\n');
}

async function createMission(host: McpHost, args: Record<string, unknown>): Promise<string> {
  const result = await missionCreateTool.handler(args, host);
  return ((result.structuredContent as { data: { mission_id: string } }).data).mission_id;
}

/** 直接调 handler（绕过注册表的 schema 门）并断言它抛了 McpToolError。 */
async function toolError(tool: ToolSpec, host: McpHost, args: Record<string, unknown>): Promise<McpToolError> {
  try {
    await tool.handler(args, host);
  } catch (error) {
    if (error instanceof McpToolError) return error;
    throw error;
  }
  throw new Error('应当抛错');
}

/** 经注册表的统一 schema 门调 decompose，取失败信封。 */
async function decomposeThroughSchemaGate(host: McpHost, args: Record<string, unknown>): Promise<McpFailureEnvelope> {
  const server = createMcpServer({ host, registry: buildToolRegistry(DEFAULT_MCP_TOOLS) });
  const response = (await server.handlePayload({
    jsonrpc: '2.0',
    id: 'decompose-gate',
    method: 'tools/call',
    params: { name: 'stratix_mission_decompose', arguments: args },
  })) as JsonRpcSuccessResponse;
  return (response.result as ToolCallResult).structuredContent as McpFailureEnvelope;
}

async function copilotSection(host: McpHost): Promise<Record<string, unknown>> {
  const result = await copilotStatusTool.handler({}, host);
  const data = (result.structuredContent as { data: Record<string, unknown> }).data;
  return data['requirement_gates'] as Record<string, unknown>;
}

describe('stratix_mission_decompose · children[i].gate（需求门登记）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  async function createParent(host: McpHost): Promise<string> {
    return createMission(host, { title: '待拆解的父任务', auto_confirm: false });
  }

  it('带 gate 的拆解：账本按真实 id 登记、回执带 gates 与 gate 字段；发给 core 的 specs 里没有 gate', async () => {
    const gates = makeGates();
    const dispatched: HudCommand[] = [];
    const host = createCoreMcpHost({
      store,
      requirementGates: gates,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });
    // 父任务经另一条不计数的 host 建（计数只针对被测的那一次调用）。
    const parentId = await createParent(makeHost({ requirementGates: gates }));

    const result = await missionDecomposeTool.handler(
      {
        mission_id: parentId,
        children: [
          okChild('a', { units: ['unit_kimi'], gate: 'requirement-clarify' }),
          okChild('b', { gate: 'requirement-match', instance_id: 'wsp_test_b' }),
          okChild('c'),
        ],
      },
      host
    );
    const data = (result.structuredContent as { ok: boolean; data: DecomposeData }).data;

    // ① 实际写入只有一条 mission.decompose 命令，specs 里**没有** gate（core 的合同没有这个字段）。
    expect(dispatched).toHaveLength(1);
    const specs = (dispatched[0] as unknown as { specs: ReadonlyArray<Record<string, unknown>> }).specs;
    expect(specs).toHaveLength(3);
    for (const spec of specs) expect(spec).not.toHaveProperty('gate');
    expect(specs.map((spec) => spec['key'])).toEqual(['a', 'b', 'c']);

    // ② 回执：gates 列出挂了门的子任务；带门的 children 条目多一个 gate，没挂门的不出现这个键。
    const [childA, childB, childC] = data.children;
    expect(data.gates).toEqual([
      { key: 'a', mission_id: childA.mission_id, kind: 'requirement-clarify' },
      { key: 'b', mission_id: childB.mission_id, kind: 'requirement-match' },
    ]);
    expect(childA.gate).toBe('requirement-clarify');
    expect(childB.gate).toBe('requirement-match');
    expect(childC).not.toHaveProperty('gate');

    // ③ 账本：门挂在**子任务的真实 id** 上，父任务 = 被拆的这条，副本 = core 实际落库的归属。
    expect(gates.get(childA.mission_id)).toMatchObject({
      kind: 'requirement-clarify',
      parentMissionId: parentId,
      instanceId: 'wsp_sandbox',
      status: 'open',
    });
    expect(gates.get(childB.mission_id)).toMatchObject({
      kind: 'requirement-match',
      parentMissionId: parentId,
      instanceId: 'wsp_test_b',
      status: 'open',
    });
    expect(gates.get(childC.mission_id)).toBeNull();
    expect(gates.get(parentId)).toBeNull();
    expect(gates.listOpen().map((gate) => gate.missionId)).toEqual([childA.mission_id, childB.mission_id]);
  });

  it('没带 gate 的拆解：gates 为空数组、children 条目没有 gate 键、账本一条不记', async () => {
    const gates = makeGates();
    const host = makeHost({ requirementGates: gates });
    const parentId = await createParent(host);

    const result = await missionDecomposeTool.handler(
      { mission_id: parentId, children: [okChild('a'), okChild('b')] },
      host
    );
    const data = (result.structuredContent as { ok: boolean; data: DecomposeData }).data;

    expect(data.gates).toEqual([]);
    for (const child of data.children) expect(child).not.toHaveProperty('gate');
    expect(gates.listOpen()).toEqual([]);
  });

  it('gate 值非法 ⇒ invalid_arguments 且带路径（handler 内读取器与统一 schema 门两道都拦），dispatch=0', async () => {
    const gates = makeGates();
    let dispatched = 0;
    const host = createCoreMcpHost({
      store,
      requirementGates: gates,
      dispatch: (command) => {
        dispatched += 1;
        emitCommand(command);
      },
    });
    const parentId = await createParent(makeHost({ requirementGates: gates }));
    const missionsBefore = store.getState().missions;

    // 直接调 handler（绕过方言层 —— 实现内部读的就是下划线口径的键）：读取器按账本模块的同一份词表判。
    const direct = await toolError(
      missionDecomposeTool,
      host,
      { mission_id: parentId, children: [okChild('a', { gate: 'requirement-clarive' }), okChild('b')] }
    );
    expect(direct.code).toBe('invalid_arguments');
    expect(direct.message).toContain('children[0].gate');
    expect(direct.message).toContain('requirement-clarify / requirement-match');
    // 非字符串同样拒绝。
    const nonString = await toolError(
      missionDecomposeTool,
      host,
      { mission_id: parentId, children: [okChild('a'), okChild('b', { gate: 1 })] }
    );
    expect(nonString.code).toBe('invalid_arguments');
    expect(nonString.message).toContain('children[1].gate');

    // 经 server 分发路径：统一 schema 门在 handler 之前拒收（enum）—— 入参按驼峰拼写。
    const gated = await decomposeThroughSchemaGate(host, {
      missionId: parentId,
      children: [okChild('a', { gate: 'requirement-clarify ' }), okChild('b')],
    });
    expect(gated.ok).toBe(false);
    expect(gated.error.code).toBe('invalid_arguments');
    expect(gated.error.message).toContain('children[0].gate');

    expect(dispatched).toBe(0);
    expect(store.getState().missions).toEqual(missionsBefore);
    expect(gates.listOpen()).toEqual([]);
  });

  it('没有账本的宿主带 gate ⇒ 派发前拒绝、零副作用（dispatch=0，名册不变）', async () => {
    let dispatched = 0;
    const host = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched += 1;
        emitCommand(command);
      },
    });
    const parentId = await createParent(makeHost());
    const missionsBefore = store.getState().missions;

    const error = await toolError(
      missionDecomposeTool,
      host,
      { mission_id: parentId, children: [okChild('a', { gate: 'requirement-clarify' }), okChild('b')] }
    );

    // 码的自裁（R2）：合同点名的 requirement_gate_unavailable 还没进错误码目录，暂借「端口未接」的 internal_error。
    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('没有需求门账本');
    expect(error.hint).toContain('gate');
    expect(dispatched).toBe(0);
    expect(store.getState().missions).toEqual(missionsBefore);
  });

  it('登记冲突（账本拒绝）⇒ internal_error 并说清「拆解已落地、门没挂上」；不回滚拆解', async () => {
    const hostile: RequirementGateLedger = {
      register: () => null,
      recordVerdict: () => null,
      get: () => null,
      listOpen: () => [],
      lastWriteError: () => null,
    };
    const host = makeHost({ requirementGates: hostile });
    const parentId = await createParent(host);

    const error = await toolError(
      missionDecomposeTool,
      host,
      { mission_id: parentId, children: [okChild('a', { gate: 'requirement-match' }), okChild('b')] }
    );

    expect(error.code).toBe('internal_error');
    expect(error.message).toContain('需求门登记冲突');
    expect(error.message).toContain('拆解已落地');
    // 拆解是 core 的原子写入、先于登记：树已经在名册里（父 + 2 子）。
    expect(store.getState().missions).toHaveLength(3);
    expect(store.getState().missions.find((mission) => mission.id === parentId)?.decomposition).toBeDefined();
  });
});

describe('stratix_mission_complete · 需求门拦截', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  /** 一条 running 的编组任务 + 一道指定状态的门。 */
  async function gatedMission(
    host: McpHost,
    gates: RequirementGateLedger,
    kind: 'requirement-clarify' | 'requirement-match',
    delivery: string | null
  ): Promise<string> {
    const missionId = await createMission(host, { title: '挂门的在办编组', units: ['unit_kimi'] });
    gates.register({ missionId, kind });
    if (delivery !== null) gates.recordVerdict({ missionId, taskId: 'task_wenchu', resultText: delivery });
    return missionId;
  }

  const scenarios = [
    { label: 'awaiting_answers', kind: 'requirement-clarify', delivery: clarifyDelivery([{ id: 'a1', ask: '要不要落库？' }]),
      status: 'awaiting_answers', hint: /还有 1 个问题待答：「a1：要不要落库？（问 owner）」。回答后让需求守门角色重新交澄清单/ },
    { label: 'rejected', kind: 'requirement-match', delivery: rejectedMatchDelivery(),
      status: 'rejected', hint: /被打回，差距：\[i1\] 期望「关单被拦」实际「关单放行了」（证据：验收红了）；关单拦截这条没做。按差距返修后让需求守门角色重新交对照单/ },
    { label: 'malformed', kind: 'requirement-clarify', delivery: '做完了，但没有裁定块。' as const,
      status: 'malformed', hint: /没有可解析的裁定代码块/ },
    { label: 'open', kind: 'requirement-match', delivery: null,
      status: 'open', hint: /还没有裁定/ },
  ] as const;

  for (const scenario of scenarios) {
  it(`门未过（${scenario.status}）⇒ 拒绝关单、编组任务相位不变、hint 说清怎么办`, async () => {
    const { kind, delivery, status, hint } = scenario;
    const gates = makeGates();
    let dispatched = 0;
    const host = createCoreMcpHost({
      store,
      requirementGates: gates,
      dispatch: (command) => {
        dispatched += 1;
        emitCommand(command);
      },
    });
    const missionId = await gatedMission(makeHost({ requirementGates: gates }), gates, kind, delivery);

    const error = await toolError(missionCompleteTool, host, { mission_id: missionId });

    // 码的自裁（R2）：合同点名的 requirement_gate_not_passed 还没进错误码目录，暂借「关单被守门拒绝」的 illegal_transition。
    expect(error.code).toBe('illegal_transition');
    expect(error.message).toBe(`编组任务「挂门的在办编组」不能关单：需求门（${kind}）未通过，当前状态 ${status}`);
    expect(error.hint).toMatch(hint);
    expect(error.retryable).toBe(false);
    // 零副作用：一条命令都没发，相位还是 running。
    expect(dispatched).toBe(0);
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe('running');
  });
  }

  it('门已 passed ⇒ 照常关单（待复核 → done）', async () => {
    const gates = makeGates();
    const host = makeHost({ requirementGates: gates });
    const missionId = await gatedMission(host, gates, 'requirement-clarify', clarifyDelivery([]));
    expect(gates.get(missionId)?.status).toBe('passed');
    // @since task_1797009318241_10：complete 的相位守门只认 awaiting_review ⇒ 先落待复核。
    createMissionManager({ store }).settleMission(missionId);

    const result = await missionCompleteTool.handler({ mission_id: missionId }, host);
    const data = (result.structuredContent as { ok: boolean; data: { phase: string; closed: boolean } }).data;

    expect(data).toMatchObject({ phase: 'done', closed: true });
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe('done');
  });

  it('没登记门的任务关单行为不变（有账本 / 没账本都照常 done）', async () => {
    const gates = makeGates();
    const manager = createMissionManager({ store });
    const withLedger = makeHost({ requirementGates: gates });
    const first = await createMission(withLedger, { title: '普通在办编组', units: ['unit_kimi'] });
    manager.settleMission(first); // @since task_1797009318241_10：先落待复核，再显式关单。
    await missionCompleteTool.handler({ mission_id: first }, withLedger);
    expect(store.getState().missions.find((mission) => mission.id === first)?.phase).toBe('done');

    const withoutLedger = makeHost();
    const second = await createMission(withoutLedger, { title: '另一条普通编组', units: ['unit_codex'] });
    manager.settleMission(second);
    await missionCompleteTool.handler({ mission_id: second }, withoutLedger);
    expect(store.getState().missions.find((mission) => mission.id === second)?.phase).toBe('done');
  });

  it('存在性 / 终态预检仍在需求门之前：不存在的任务回 mission_not_found，已收尾的回 mission_terminal', async () => {
    const gates = makeGates();
    const host = makeHost({ requirementGates: gates });
    const missionId = await gatedMission(host, gates, 'requirement-clarify', clarifyDelivery([{ id: 'a1', ask: '先问一句' }]));

    expect((await toolError(missionCompleteTool, host, { mission_id: 'mission_nope' })).code).toBe('mission_not_found');
    // 门没过的任务经 core 直接关掉后再关一次：先被终态拦（不会被报成门没过）。
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) => (mission.id === missionId ? { ...mission, phase: 'done' } : mission)),
    }));
    expect((await toolError(missionCompleteTool, host, { mission_id: missionId })).code).toBe('mission_terminal');
  });
});

describe('stratix_copilot_status · requirement_gates 段', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  it('没接账本端口的宿主 ⇒ status=not_available', async () => {
    const section = await copilotSection(makeHost());
    expect(section.status).toBe('not_available');
    expect(section.reason).toContain('没有需求门账本');
    expect(section.open).toBeUndefined();
  });

  it('有账本 ⇒ status=available，列出未通过的门（含 title / phase）；已删除任务上的门不列出、计入 omitted_terminal，排在 gap_ledger 之后', async () => {
    const gates = makeGates();
    const host = makeHost({ requirementGates: gates });
    const waiting = await createMission(host, { title: '等回答的编组', units: ['unit_kimi'] });
    gates.register({ missionId: waiting, kind: 'requirement-clarify' });
    gates.recordVerdict({
      missionId: waiting,
      taskId: 'task_wenchu',
      resultText: clarifyDelivery([{ id: 'a1', ask: '要不要落库？' }]),
    });
    const passed = await createMission(host, { title: '已经过关的编组', units: ['unit_codex'] });
    gates.register({ missionId: passed, kind: 'requirement-match' });
    // 登记了门但任务已不在名册里（被撤掉 / 删除）：账本只追加，这道门还在 listOpen 里，但副驾摘要不再列出。
    const orphan = 'mission_removed_1';
    gates.register({ missionId: orphan, kind: 'requirement-match' });
    gates.recordVerdict({ missionId: orphan, taskId: 'task_wenchu', resultText: rejectedMatchDelivery() });
    gates.recordVerdict({
      missionId: passed,
      taskId: 'task_wenchu',
      resultText: passedMatchDelivery(),
    });
    expect(gates.get(passed)?.status).toBe('passed');
    // 账本口径：未通过的门两条（waiting + orphan），其中 orphan 的任务查不到。
    expect(gates.listOpen().map((gate) => gate.missionId)).toEqual([waiting, orphan]);

    const result = await copilotStatusTool.handler({}, host);
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;

    expect(Object.keys(data).indexOf('requirement_gates')).toBe(Object.keys(data).indexOf('gap_ledger') + 1);
    expect(data['requirement_gates']).toEqual({
      status: 'available',
      count: 1,
      omitted_terminal: 1,
      omitted_other_instance: 0,
      open: [
        {
          mission_id: waiting,
          kind: 'requirement-clarify',
          status: 'awaiting_answers',
          questions: ['「a1：要不要落库？（问 owner）」'],
          gaps: [],
          title: '等回答的编组',
          phase: 'running',
        },
      ],
    });
  });

  it('终态任务上的门不列出：cancelled / done 各计入 omitted_terminal；没有被过滤的门时 omitted_terminal 如实为 0', async () => {
    const gates = makeGates();
    const host = makeHost({ requirementGates: gates });
    const live = await createMission(host, { title: '在办的挂门编组', units: ['unit_kimi'] });
    gates.register({ missionId: live, kind: 'requirement-clarify' });
    const cancelled = await createMission(host, { title: '被叫停的挂门编组', units: ['unit_codex'] });
    gates.register({ missionId: cancelled, kind: 'requirement-clarify' });
    // 过滤前：两条在办任务的门都列出，omitted_terminal 如实为 0。
    expect(await copilotSection(host)).toMatchObject({ status: 'available', count: 2, omitted_terminal: 0 });

    // 一条经 core 的 mission.cancel 叫停（留墓碑）；一条先人工关单成 done，之后才被挂上打回的门。
    emitCommand({ type: 'mission.cancel', missionId: cancelled });
    expect(store.getState().missions.find((mission) => mission.id === cancelled)?.phase).toBe('cancelled');
    const closed = await createMission(host, { title: '先关单后挂门的编组', units: ['unit_codex'] });
    // @since task_1797009318241_10：先落待复核，再显式关单成 done。
    createMissionManager({ store }).settleMission(closed);
    await missionCompleteTool.handler({ mission_id: closed }, host);
    expect(store.getState().missions.find((mission) => mission.id === closed)?.phase).toBe('done');
    gates.register({ missionId: closed, kind: 'requirement-match' });
    gates.recordVerdict({ missionId: closed, taskId: 'task_wenchu', resultText: rejectedMatchDelivery() });
    expect(gates.listOpen().map((gate) => gate.missionId)).toEqual([live, cancelled, closed]);

    const section = await copilotSection(host);
    expect(section).toEqual({
      status: 'available',
      count: 1,
      omitted_terminal: 2,
      omitted_other_instance: 0,
      open: [
        {
          mission_id: live,
          kind: 'requirement-clarify',
          status: 'open',
          questions: [],
          gaps: [],
          title: '在办的挂门编组',
          phase: 'running',
        },
      ],
    });
  });
});

describe('stratix_copilot_status · requirement_gates 段按实例过滤（mission_1796770596007_7 S2）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (overrides: Partial<CoreMcpHostOptions> = {}): McpHost =>
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  /** 带副本参数读 requirement_gates 段。 */
  async function sectionOf(host: McpHost, instanceId: string): Promise<Record<string, unknown>> {
    const result = await copilotStatusTool.handler({ instance_id: instanceId }, host);
    const data = (result.structuredContent as { data: Record<string, unknown> }).data;
    return data['requirement_gates'] as Record<string, unknown>;
  }

  /**
   * 把一条编组任务挪到指定副本。`missionCreateTool` 没有 `instance_id` 入参（`mission.create` 命令不带副本，
   * 归属取建单时的活跃副本），所以别的副本的任务在这里直接改世界态里的归属 —— 与上面「先人工改相位」同一写法。
   */
  function moveToInstance(missionId: string, instanceId: string): void {
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) => (mission.id === missionId ? { ...mission, instanceId } : mission)),
    }));
  }

  it('门登记了别的副本 ⇒ 不列出、计入 omitted_other_instance（门记的副本优先于任务的）；count + 两类省略数 = listOpen().length', async () => {
    const gates = makeGates();
    const host = makeHost({ requirementGates: gates });
    const mine = await createMission(host, { title: '本副本的挂门编组', units: ['unit_kimi'] });
    const foreign = await createMission(host, { title: '别的副本的挂门编组', units: ['unit_codex'] });
    gates.register({ missionId: mine, kind: 'requirement-clarify', instanceId: 'project-a' });
    gates.register({ missionId: foreign, kind: 'requirement-clarify', instanceId: 'project-b' });
    expect(gates.listOpen().map((gate) => gate.instanceId)).toEqual(['project-a', 'project-b']);

    // 本副本的门照列；别的副本的不列出、如实计数。
    expect(await sectionOf(host, 'project-a')).toEqual({
      status: 'available',
      count: 1,
      omitted_terminal: 0,
      omitted_other_instance: 1,
      open: [
        {
          mission_id: mine,
          kind: 'requirement-clarify',
          status: 'open',
          questions: [],
          gaps: [],
          title: '本副本的挂门编组',
          phase: 'running',
        },
      ],
    });
    // 反过来请求 project-b：列出的是另一条（两条任务本身都还在默认沙盒里 —— 归属以门记的为准）。
    expect(await sectionOf(host, 'project-b')).toMatchObject({
      status: 'available',
      count: 1,
      omitted_terminal: 0,
      omitted_other_instance: 1,
      open: [{ mission_id: foreign }],
    });
    // 谁都不认的门：请求默认沙盒时两条全计入 omitted_other_instance，open 为空。
    expect(await sectionOf(host, 'wsp_sandbox')).toMatchObject({
      status: 'available',
      count: 0,
      omitted_terminal: 0,
      omitted_other_instance: 2,
      open: [],
    });
  });

  it('门没记副本（老账本）⇒ 取所属任务的副本；先副本、后终态：别的副本里已收尾的门计入 omitted_other_instance 而不是 omitted_terminal', async () => {
    const gates = makeGates();
    const host = makeHost({ requirementGates: gates });
    const mine = await createMission(host, { title: '本副本的挂门编组', units: ['unit_kimi'] });
    const foreign = await createMission(host, { title: '别的副本的挂门编组', units: ['unit_codex'] });
    // 一条别的副本里已经收尾（done）的挂门任务：既属于别的副本、又是终态 —— 只该记进「别的副本」那一类。
    const settled = await createMission(host, { title: '别的副本里已收尾的挂门编组', auto_confirm: false });
    moveToInstance(mine, 'project-a');
    moveToInstance(foreign, 'project-b');
    moveToInstance(settled, 'project-b');
    store.setState((state) => ({
      ...state,
      missions: state.missions.map((mission) => (mission.id === settled ? { ...mission, phase: 'done' } : mission)),
    }));
    gates.register({ missionId: mine, kind: 'requirement-clarify' });
    gates.register({ missionId: foreign, kind: 'requirement-clarify' });
    gates.register({ missionId: settled, kind: 'requirement-clarify' });
    expect(gates.listOpen().map((gate) => gate.instanceId)).toEqual([null, null, null]);

    const section = await sectionOf(host, 'project-a');
    expect(section).toEqual({
      status: 'available',
      count: 1,
      omitted_terminal: 0,
      omitted_other_instance: 2,
      open: [
        {
          mission_id: mine,
          kind: 'requirement-clarify',
          status: 'open',
          questions: [],
          gaps: [],
          title: '本副本的挂门编组',
          phase: 'running',
        },
      ],
    });
    // 不变量：列出条数 + 两类省略数 = 账本里未通过的门数。
    expect(
      Number(section['count']) + Number(section['omitted_terminal']) + Number(section['omitted_other_instance'])
    ).toBe(gates.listOpen().length);

    // 对照：请求 project-b 时，那条已收尾的门才是终态过滤（计入 omitted_terminal）。
    expect(await sectionOf(host, 'project-b')).toMatchObject({
      count: 1,
      omitted_terminal: 1,
      omitted_other_instance: 1,
      open: [{ mission_id: foreign }],
    });
  });
});

describe('stratix_mission_cancel · 需求门卡住时的放弃出口（mission_1796698998842_32 R1）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    stopRuntime = createCoreRuntime({ store }).start();
  });

  afterEach(() => {
    stopRuntime();
  });

  /** 一道门：类型 + 问初的裁定（null = 还没交）。 */
  interface StuckGate {
    readonly kind: 'requirement-clarify' | 'requirement-match';
    readonly delivery: string | null;
  }

  /** 建一条 running 的编组任务并按需挂门；返回的 host 记下之后派发的每一条命令（建任务的不算）。 */
  async function runningMission(
    gates: RequirementGateLedger,
    gate: StuckGate | null,
    title = '挂门的在办编组',
    unit = 'unit_kimi'
  ): Promise<{ host: McpHost; missionId: string; dispatched: HudCommand[] }> {
    const dispatched: HudCommand[] = [];
    const host = createCoreMcpHost({
      store,
      requirementGates: gates,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });
    const missionId = await createMission(host, { title, units: [unit] });
    if (gate) {
      gates.register({ missionId, kind: gate.kind });
      if (gate.delivery !== null) gates.recordVerdict({ missionId, taskId: 'task_qimo', resultText: gate.delivery });
    }
    dispatched.length = 0;
    return { host, missionId, dispatched };
  }

  const stuckGates = [
    { label: 'rejected', kind: 'requirement-match', delivery: rejectedMatchDelivery(), status: 'rejected' },
    { label: 'awaiting_answers', kind: 'requirement-clarify', delivery: clarifyDelivery([{ id: 'a1', ask: '要不要落库？' }]),
      status: 'awaiting_answers' },
    { label: 'malformed', kind: 'requirement-clarify', delivery: '做完了，但没有裁定块。', status: 'malformed' },
    { label: 'open', kind: 'requirement-match', delivery: null, status: 'open' },
  ] as const;

  for (const scenario of stuckGates) {
    it(`running + 门 ${scenario.status} ⇒ 派发的是 mission.cancel（不是 mission.remove），回执 abandoned=true、gate 如实，任务转 cancelled 留墓碑`, async () => {
      const gates = makeGates();
      const { host, missionId, dispatched } = await runningMission(gates, scenario);

      const result = await missionCancelTool.handler({ mission_id: missionId }, host);
      const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data;

      // 取消审计链（task_1797480260230_14）：放弃出口先派 mission.checkpoint（审计正文），再派 mission.cancel。
      expect(dispatched).toEqual([
        { type: 'mission.checkpoint', missionId, note: expect.stringContaining('来源=mission-cancel') },
        { type: 'mission.cancel', missionId },
      ]);
      expect(data).toEqual({
        mission_id: missionId,
        title: '挂门的在办编组',
        previous_phase: 'running',
        abandoned: true,
        gate: { kind: scenario.kind, status: scenario.status },
        note: expect.stringContaining('放弃出口'),
        poll: { tool: 'stratix_mission_status', args: { mission_id: missionId } },
      });
      // note 不对「下游依赖放不放行」下结论。
      expect(String(data['note'])).not.toMatch(/依赖|解锁/);
      // 任务真的转 cancelled 并留在名册里（墓碑）；门原样留在账本里。
      expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe('cancelled');
      expect(gates.get(missionId)).toMatchObject({ kind: scenario.kind, status: scenario.status });
    });
  }

  /**
   * 给一条编组任务挂一条**在跑**的角色任务。
   * why 写世界态而不是派命令：角色任务的相位由 app 层执行环驱动（MCP 单测没有执行环，
   *   也没有对应的 HudCommand）—— 这里要的是「世界态长这样」的那份事实。
   */
  function mountRunningTask(missionId: string, id = 'task_live'): void {
    store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        {
          id,
          characterId: 'ch_kimi',
          prompt: '跑这条活儿',
          status: 'running',
          createdAt: 1,
          startedAt: 1,
          endedAt: null,
          output: '',
          missionId,
        },
      ],
    }));
  }

  // @since mission_1797038335850_21 R1d：受控释放口放行的是「挂载任务已结清」的 running ——
  //   「没挂门的 running 不走放弃分支」这条保护改挂在「名下还有活儿在跑」的情形上（语义不变，措辞随新合同更新）。
  it('running + 没登记门 + 名下有在跑的挂载任务 ⇒ 仍拒、零派发（行为不变；有账本 / 没账本的宿主都一样）', async () => {
    const gates = makeGates();
    const first = await runningMission(gates, null, '没挂门的在办编组');
    mountRunningTask(first.missionId);

    const error = await toolError(missionCancelTool, first.host, { mission_id: first.missionId });

    // 零派发：受控释放口的结清自查在派发前完成 ⇒ 不再发那条注定被 core 拒的 mission.remove。
    expect(first.dispatched).toHaveLength(0);
    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('挂载任务没收尾');
    expect(error.message).toContain('在跑 1 条');
    expect(error.hint).toContain('撤任务不等于撤活儿');
    expect(store.getState().missions.find((mission) => mission.id === first.missionId)?.phase).toBe('running');

    // 没接需求门账本端口的宿主：同一条路径、同一个报法。
    const dispatched: HudCommand[] = [];
    const bare = createCoreMcpHost({
      store,
      dispatch: (command) => {
        dispatched.push(command);
        emitCommand(command);
      },
    });
    const second = await createMission(bare, { title: '没账本宿主的在办编组', units: ['unit_codex'] });
    mountRunningTask(second, 'task_live_bare');
    dispatched.length = 0;

    const bareError = await toolError(missionCancelTool, bare, { mission_id: second });

    expect(dispatched).toHaveLength(0);
    expect(bareError.code).toBe('illegal_transition');
    expect(bareError.message).toContain('挂载任务没收尾');
    expect(store.getState().missions.find((mission) => mission.id === second)?.phase).toBe('running');
  });

  // @since mission_1797038335850_21 R1d：门已 passed 的 running 走的是**受控释放口**（挂载结清时放行），
  //   这条保护改挂在「名下还有活儿在跑」的情形上：门已过 + 活儿在跑 ⇒ 仍拒、零派发，任务与门都不动。
  it('running + 门已 passed + 名下有在跑的挂载任务 ⇒ 同上：仍拒、零派发，任务与门都不动', async () => {
    const gates = makeGates();
    const { host, missionId, dispatched } = await runningMission(gates, {
      kind: 'requirement-clarify',
      delivery: clarifyDelivery([]),
    });
    expect(gates.get(missionId)?.status).toBe('passed');
    mountRunningTask(missionId);

    // 不经 toolError：先钉「一条命令都不发」再钉抛错 —— 放弃条件一旦被放宽，先红在派发这条断言上。
    //    handler 是同步抛的，所以包一层 async 函数再 try/catch（直接 .then 的拒绝分支接不住同步抛）。
    const outcome: unknown = await (async (): Promise<unknown> => {
      try {
        return await missionCancelTool.handler({ mission_id: missionId }, host);
      } catch (error) {
        return error;
      }
    })();

    expect(dispatched).toHaveLength(0);
    expect(outcome).toBeInstanceOf(McpToolError);
    const error = outcome as McpToolError;
    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('挂载任务没收尾');
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe('running');
    expect(gates.get(missionId)?.status).toBe('passed');
  });

  it('放弃后留下的墓碑再撤一次 ⇒ mission_terminal、零派发（放弃出口不绕过存在性 / 终态预检）', async () => {
    const gates = makeGates();
    const { host, missionId, dispatched } = await runningMission(gates, stuckGates[0]);
    await missionCancelTool.handler({ mission_id: missionId }, host);
    dispatched.length = 0;

    expect((await toolError(missionCancelTool, host, { mission_id: missionId })).code).toBe('mission_terminal');
    expect((await toolError(missionCancelTool, host, { mission_id: 'mission_nope' })).code).toBe('mission_not_found');
    expect(dispatched).toHaveLength(0);
  });

  it('core 没把任务转成 cancelled ⇒ 落到既有的 illegal_transition 报错路径（不新造错误码）', async () => {
    const gates = makeGates();
    const { missionId } = await runningMission(gates, stuckGates[0]);
    // 派了命令但没人接管（命令落空）：任务仍在 running。
    const noopHost = createCoreMcpHost({
      store,
      requirementGates: gates,
      dispatch: () => undefined,
    });

    const error = await toolError(missionCancelTool, noopHost, { mission_id: missionId });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('没能放弃');
    expect(error.message).toContain('running');
    expect(error.retryable).toBe(false);
    expect(store.getState().missions.find((mission) => mission.id === missionId)?.phase).toBe('running');
  });
});

describe('需求门错误码 · 现状钉子（mission_1796617749310_16 R2）', () => {
  it('专用码还没进错误码目录：需求门的两种拒绝暂借既有码报出', () => {
    // 合同点名的 requirement_gate_unavailable / requirement_gate_not_passed 要先进 MCP_ERROR_CATALOG
    // （src/stratix-gateway/mcp/envelope.ts —— 附录 A 的唯一实现处，不在本单写范围）。
    // 目录补上后下面两条 not.toContain 变红，提醒：把 tools/mission.ts 的两处码改回专用码、
    // 补进 errors 声明与 docs/MCP-SPEC.md 附录 A，再改本文件里的码断言。
    expect(Object.keys(MCP_ERROR_CATALOG)).not.toContain('requirement_gate_unavailable');
    expect(Object.keys(MCP_ERROR_CATALOG)).not.toContain('requirement_gate_not_passed');
    // 现行落点：两个工具的 errors 声明里确实是借用的那两枚既有码。
    expect(missionDecomposeTool.errors).toContain('internal_error');
    expect(missionCompleteTool.errors).toContain('illegal_transition');
  });
});
