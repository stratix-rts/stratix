/**
 * 文件职责：MCP 返回体 v3 信封层（envelope-v3.ts + server 出口包装器）的单测 ——
 *   §2.4 信封层契约：五码错误各 1 例、具名主键（mission.create→missionId / task.enqueue→taskId）、
 *   既有工具走信封后的返回结构、映射表外透传、上下文附件通道（holder / blockingTasks / blockedBy）、
 *   注册表相干性（桥接表 ⊆ registry 实况，防假契约）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore + emitCommand）+ 真 MCP server
 *   （createMcpServer，v3Envelope:true 开启包装面）；映射/附件单元面直接喂 legacy 错误载荷。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock core —— 建任务 / 入队必须真的过一遍 core 状态机（否则测的是「信封长得对」）；
 *   2. 不断言「没抛」—— 失败路径断言 v3 码与 isError；
 *   3. 默认面字节不变的契约必须有一根钉子（无开关的 server 输出无 envelope_at）。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import {
  buildV3FailureEnvelope,
  buildV3SuccessEnvelope,
  resolveV3DomainAction,
  STRATIX_V3_DOMAIN_ACTIONS,
  STRATIX_V3_KEY_SOURCES,
  toV3ErrorCode,
  V3_ERROR_CODE_BY_LEGACY,
  wrapToolResultWithV3Envelope,
} from '../envelope-v3';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../context';
import { MCP_ERROR_CATALOG, type McpErrorPayload } from '../envelope';
import { createMcpServer, DEFAULT_MCP_TOOLS } from '../server';
import { buildToolRegistry } from '../registry';
import { DOMAIN_ROUTES_BY_TOOL, isDomainTool } from '../tools/domain';
import { DOMAIN_ROUTES_BY_TOOL } from '../tools/domain';
import type { McpHost, ToolCallResult } from '../types';

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    detectedAgents: [],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

describe('v3 信封层 · 五码错误契约（§2.4，每码 1 例）', () => {
  /** 逐码喂一条真实形状的 legacy 失败载荷（错误码取自附录 A 在册码）。 */
  it.each([
    ['lane_busy', 'chat_busy', undefined],
    ['precondition', 'driver_not_active', undefined],
    ['merge_conflict', 'dualtrack_rejected', undefined],
    ['not_found', 'task_not_found', undefined],
    ['invalid_transition', 'illegal_transition', undefined],
  ])('%s ← legacy %s', (v3Code, legacyCode) => {
    const error: McpErrorPayload = {
      code: legacyCode as McpErrorPayload['code'],
      message: '面向人的一句话',
      retryable: v3Code === 'lane_busy',
      hint: '面向模型的下一步',
    };
    const v3 = buildV3FailureEnvelope(error);
    expect(v3).toBeDefined();
    expect(v3?.ok).toBe(false);
    expect(v3?.code).toBe(v3Code);
    expect(v3?.message).toBe('面向人的一句话');
    expect(new Date(v3?.['envelope_at'] as string).toISOString()).toBe(v3?.['envelope_at']);
  });

  it('映射表外（invalid_arguments / internal_error）：返回 undefined，包装器原样透传', () => {
    expect(toV3ErrorCode('invalid_arguments')).toBeUndefined();
    expect(toV3ErrorCode('internal_error')).toBeUndefined();
    expect(
      buildV3FailureEnvelope({ code: 'invalid_arguments', message: 'x', retryable: false, hint: 'y' })
    ).toBeUndefined();
  });

  it('映射表键集恰好是 v3 五码（不多不少，后续单扩走设计文档 §2.4）', () => {
    expect([...new Set(Object.values(V3_ERROR_CODE_BY_LEGACY))].sort()).toEqual(
      ['invalid_transition', 'lane_busy', 'merge_conflict', 'not_found', 'precondition'].sort()
    );
  });
});

describe('v3 信封层 · 上下文附件通道（通道与类型立好，业务填充在 S3）', () => {
  it('lane_busy 带 holder：details 里的占用者原样桥接（characterId + taskId）', () => {
    const v3 = buildV3FailureEnvelope({
      code: 'chat_busy',
      message: '该角色已有对话轮次在跑',
      retryable: true,
      hint: '等这一轮结束后再发',
      details: { character: 'ch_kimi', task_id: 'task_1' },
    });
    expect(v3?.holder).toEqual({ characterId: 'ch_kimi', taskId: 'task_1' });
  });

  it('lane_busy 无占用事实：holder 键整个缺席（宁缺勿假）', () => {
    const v3 = buildV3FailureEnvelope({
      code: 'chat_busy',
      message: '该角色已有对话轮次在跑',
      retryable: true,
      hint: '等这一轮结束后再发',
    });
    expect(v3?.holder).toBeUndefined();
    expect('holder' in (v3 as object)).toBe(false);
  });

  it('前置不满足附 blockingTasks：details.tasks / blocked_by_dependencies 的字符串清单透传', () => {
    const fromTasks = buildV3FailureEnvelope({
      code: 'task_not_claimable',
      message: '任务当前不可认领',
      retryable: false,
      hint: '按 details.tasks 的逐条原因处理',
      details: { tasks: ['task_a', 'task_b'] },
    });
    expect(fromTasks?.blockingTasks).toEqual(['task_a', 'task_b']);
    const fromDependencies = buildV3FailureEnvelope({
      code: 'illegal_transition',
      message: '依赖未满足',
      retryable: false,
      hint: '先补前置',
      details: { blocked_by_dependencies: ['task_c'] },
    });
    expect(fromDependencies?.blockingTasks).toEqual(['task_c']);
  });

  it('advance 被拒附 blockedBy：details.blocked_by / blocked_by_gates 的 id 列透传', () => {
    const v3 = buildV3FailureEnvelope({
      code: 'illegal_transition',
      message: '状态机拒绝该迁移',
      retryable: false,
      hint: '先查当前相位',
      details: { blocked_by: ['task_x'] },
    });
    expect(v3?.blockedBy).toEqual(['task_x']);
  });

  it('非字符串清单形状对不上：不带该通道（不造形状）', () => {
    const v3 = buildV3FailureEnvelope({
      code: 'task_not_claimable',
      message: 'x',
      retryable: false,
      hint: 'y',
      details: { tasks: [{ id: 'task_a', reason: 'held' }] },
    });
    expect(v3?.blockingTasks).toBeUndefined();
  });
});

describe('v3 信封层 · 具名主键桥接与 state 推导（单元面）', () => {
  it('mission.create：missionId ← mission_id，state ← phase，载荷展平零丢失', () => {
    const v3 = buildV3SuccessEnvelope('mission.create', {
      mission_id: 'mission_1',
      title: '重构路由层',
      phase: 'running',
      at: 1767000000000,
    });
    expect(v3.ok).toBe(true);
    expect(v3.missionId).toBe('mission_1');
    expect(v3.state).toBe('running');
    expect(v3.envelope_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
    // 展平：既有键全保留（含业务时间戳 at —— 信封元数据键是 envelope_at，不顶载荷键）。
    expect(v3['mission_id']).toBe('mission_1');
    expect(v3['title']).toBe('重构路由层');
    expect(v3['at']).toBe(1767000000000);
  });

  it('task.enqueue：taskId ← task_id，state ← status', () => {
    const v3 = buildV3SuccessEnvelope('task.enqueue', { task_id: 'task_9', status: 'queued' });
    expect(v3.taskId).toBe('task_9');
    expect(v3.state).toBe('queued');
  });

  it('源键缺失 / 动作不在表：不加主键（宁缺勿假），仍带 envelope_at', () => {
    expect(buildV3SuccessEnvelope('task.enqueue', { status: 'queued' }).taskId).toBeUndefined();
    const outside = buildV3SuccessEnvelope(null, { world: 'snapshot' });
    expect(outside.envelope_at).toMatch(/Z$/);
    expect('taskId' in outside).toBe(false);
  });

  it('回执无状态事实：state 键缺席（不发明状态语义）', () => {
    const v3 = buildV3SuccessEnvelope('task.enqueue', { task_id: 'task_9' });
    expect('state' in v3).toBe(false);
  });
});

describe('v3 信封层 · 注册表相干性（桥接表 ⊆ registry 实况，防假契约）', () => {
  const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);

  it('两表键集一致（DOMAIN_ACTIONS ↔ KEY_SOURCES 一一对应）', () => {
    expect(Object.keys(STRATIX_V3_KEY_SOURCES).sort()).toEqual(
      Object.keys(STRATIX_V3_DOMAIN_ACTIONS).sort()
    );
  });

  it('桥接表的每个「域.动词」都是 registry 里真实注册的动作（不立假契约）', () => {
    const registered = new Set(
      DEFAULT_MCP_TOOLS.flatMap((tool) => {
        const domainRoutes = DOMAIN_ROUTES_BY_TOOL[tool.name];
        if (domainRoutes && tool.domain) return Object.keys(domainRoutes).map((action) => `${tool.domain}.${action}`);
        const action = resolveV3DomainAction(tool);
        return action === null ? [] : [action];
      })
    );
    // 域工具的动词是运行期的 action 入参（S2a task_1798433676158_24 / S2b task_1798435694482_36）：
    //   「域.动作」按它的 action 枚举逐个解析进集合（delivery.merge 这类只在域工具 action 面上存在的动作由此入集）。
    for (const tool of DEFAULT_MCP_TOOLS) {
      if (!isDomainTool(tool) || !tool.domain) continue;
      for (const action of Object.keys(DOMAIN_ROUTES_BY_TOOL[tool.name])) {
        registered.add(`${tool.domain}.${action}`);
      }
    }
    for (const action of Object.keys(STRATIX_V3_DOMAIN_ACTIONS)) {
      expect(registered).toContain(action);
    }
  });

  it('映射表的每个 legacy 码都是附录 A 在册码（MCP_ERROR_CATALOG）', () => {
    for (const legacyCode of Object.keys(V3_ERROR_CODE_BY_LEGACY)) {
      expect({ code: legacyCode, inCatalog: legacyCode in MCP_ERROR_CATALOG }).toEqual({
        code: legacyCode,
        inCatalog: true,
      });
    }
    expect(registry.size).toBeGreaterThan(0);
  });
});

describe('v3 信封层 · 真 server 出口（v3Envelope:true）与默认面并存', () => {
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
    createCoreMcpHost({ store, dispatch: emitCommand, ...overrides });

  async function call(
    host: McpHost,
    name: string,
    args: Record<string, unknown>,
    options: { readonly v3?: boolean } = {}
  ): Promise<ToolCallResult> {
    const server = createMcpServer({ host, ...(options.v3 ? { v3Envelope: true } : {}) });
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    return (response as { result: ToolCallResult }).result;
  }

  it('既有工具 ① stratix_mission_create：v3 信封带 missionId + state + envelope_at，载荷键全保留', async () => {
    const result = await call(
      makeHost(),
      'stratix_mission_create',
      { title: '重构路由层', units: ['unit_kimi'] },
      { v3: true }
    );
    expect(result.isError).toBeFalsy();
    const v3 = result.structuredContent as Record<string, unknown>;
    expect(v3['ok']).toBe(true);
    expect(v3['missionId']).toMatch(/^mission_/);
    expect(v3['state']).toBe('running');
    expect(v3['envelope_at']).toMatch(/Z$/);
    // 既有回执键全保留（只增键，零信息丢失）。
    expect(v3['mission_id']).toBe(v3['missionId']);
    expect(v3['phase']).toBe('running');
    expect(v3['title']).toBe('重构路由层');
    // content 文本块与 structuredContent 同一份 v3 信封（两处不漂移）。
    expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(v3);
  });

  it('既有工具 ② stratix_task_enqueue：v3 信封带 taskId + state，state=queued', async () => {
    const result = await call(
      makeHost(),
      'stratix_task_enqueue',
      {
        title: '补任务域信封测试',
        prompt: '给 task 域返回补 v3 信封结构与具名主键断言。',
        kind: 'tests',
        delivery: {
          allowedPaths: ['src/stratix-gateway/mcp/**'],
          verificationCommands: ['npx jest src/stratix-gateway/mcp --silent'],
        },
      },
      { v3: true }
    );
    expect(result.isError).toBeFalsy();
    const v3 = result.structuredContent as Record<string, unknown>;
    expect(v3['ok']).toBe(true);
    expect(v3['taskId']).toMatch(/^task_/);
    expect(v3['state']).toBe('queued');
    expect(v3['task_id']).toBe(v3['taskId']);
    expect(v3['envelope_at']).toMatch(/Z$/);
  });

  it('失败回执走同一出口：mission_status 未知 id → v3 not_found + isError', async () => {
    const result = await call(
      makeHost(),
      'stratix_mission_status',
      { mission_id: 'mission_missing' },
      { v3: true }
    );
    expect(result.isError).toBe(true);
    const v3 = result.structuredContent as Record<string, unknown>;
    expect(v3['ok']).toBe(false);
    expect(v3['code']).toBe('not_found');
    expect(typeof v3['message']).toBe('string');
    expect(v3['envelope_at']).toMatch(/Z$/);
  });

  it('默认面字节不动（金丝雀并存）：无开关的 server 输出无 v3 键', async () => {
    const result = await call(makeHost(), 'stratix_mission_create', {
      title: '默认面对照',
      units: ['unit_kimi'],
    });
    const legacy = result.structuredContent as Record<string, unknown>;
    expect(legacy['ok']).toBe(true);
    expect(legacy['data']).toBeDefined();
    expect('envelope_at' in legacy).toBe(false);
    expect('missionId' in legacy).toBe(false);
    expect('state' in legacy).toBe(false);
  });
});

describe('v3 信封层 · 包装器透传面', () => {
  it('非信封结果（structuredContent 缺 ok）原样返回', () => {
    const raw: ToolCallResult = { content: [{ type: 'text', text: 'plain' }] };
    expect(wrapToolResultWithV3Envelope('mission.create', raw)).toBe(raw);
  });

  it('映射表外的失败信封原样返回（不投影）', () => {
    const result: ToolCallResult = {
      content: [{ type: 'text', text: '{"ok":false}' }],
      isError: true,
      structuredContent: {
        ok: false,
        error: { code: 'invalid_arguments', message: 'x', retryable: false, hint: 'y' },
      },
    };
    expect(wrapToolResultWithV3Envelope('mission.create', result)).toBe(result);
  });
});
