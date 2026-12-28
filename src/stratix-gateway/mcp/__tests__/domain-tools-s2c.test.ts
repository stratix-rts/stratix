/**
 * S2c 七域工具：路由/schema、19 个 action 的真实 JSON-RPC 调用、15 条新旧整帧对账与 v3 主键。
 * 写面用同夹具孪生宿主，固定 Date.now / Math.random；默认面由 domain-tools.test.ts 与既有套件守住。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { createNodeContextFileStore } from '../../../app/services/persistence/context-file-node';
import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import { createTaskDriverService } from '../../../app/services/task-driver';
import type { EvalOptimizeLoopState } from '../../../app/services/eval-optimize-loop';
import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore } from '../../../core/store';
import type { CharacterView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { buildToolRegistry } from '../registry';
import type { ReconcileReportSnapshot } from '../reconcile-report';
import { createMcpServer, DEFAULT_MCP_TOOLS, type McpServer } from '../server';
import { DOMAIN_ROUTES_BY_TOOL, S2C_DOMAIN_MCP_TOOLS } from '../tools/domain';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';
import type { JsonRpcResponse, McpHost } from '../types';

const LEAD: CharacterView = {
  id: 'char_lead',
  name: '老周',
  persona: '资深工程师，负责派工与复核。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: 'default',
  instanceId: 'wsp_sandbox',
  contextEnabled: true,
};

const REGISTRY_SPECS = [...DEFAULT_MCP_TOOLS, ...PIPELINE_MCP_TOOLS];
const TOOL_NAMES = [
  'stratix_team', 'stratix_context', 'stratix_field', 'stratix_ledger',
  'stratix_governance', 'stratix_vision', 'stratix_label',
] as const;

const RECONCILE: ReconcileReportSnapshot = {
  started_at: '2026-12-28T00:00:00.000Z',
  finished_at: '2026-12-28T00:00:01.000Z',
  stats: { roster_inflight: 0, ledger_active: 0, live_workers: 0, workspaces: 0, rescues: 0, deaths: 0, orphans: 0 },
  deaths: [], rescues: [], rescued: [], orphans: [], reclaim_suggestions: [], truncated: false,
};

function evalState(): EvalOptimizeLoopState {
  return {
    version: 1,
    loopId: 'eval_s2c',
    taskId: 'task_s2c',
    instanceId: 'wsp_sandbox',
    prompt: '确认这一轮',
    implementerId: 'worker-a',
    reviewerId: 'reviewer-b',
    workspace: { root: '/tmp/eval_s2c', cwd: '/tmp/eval_s2c', branch: 'main', baseCommit: 'a'.repeat(40) },
    verificationCommands: [],
    status: 'needs_driver',
    currentAttempt: 1,
    maxAttempts: 3,
    createdAt: 1,
    updatedAt: 2,
    endedAt: null,
    budget: { maxOutputEvents: 100, usedOutputEvents: 10, maxCostUnits: 50, usedCostUnits: 5, timeoutMs: 60_000, deadlineAt: 60_000 },
    attempts: [],
    humanAction: null,
    driverAction: {
      driverId: 'ui-copilot', reason: 'merge_confirmation', summary: '等待确认', requestedAt: 2, automatic: false,
    },
    confirmations: [],
    audit: [],
  } as EvalOptimizeLoopState;
}

interface HostBundle {
  readonly host: McpHost;
  readonly dispose: () => void;
}

function makeHost(): HostBundle {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-s2c-domains-'));
  const store = createStore({
    activeInstanceId: 'wsp_sandbox',
    characters: [LEAD], detectedAgents: [], units: [], missions: [], tasks: [],
  });
  const runtime = createCoreRuntime({ store });
  const stopRuntime = runtime.start();
  const loop = evalState();
  const coreHost = createCoreMcpHost({
    store,
    dataDir,
    dispatch: emitCommand,
    drivers: createTaskDriverService(),
    defaultDriver: 'ui-copilot',
    contextFile: createNodeContextFileStore({ dataDir }),
    labelStore: createNodeLabelStore({ dataDir }),
    taskResults: {
      get: async () => null,
      list: async () => ({ tasks: [], nextCursor: null }),
      wait: async () => null,
    } as never,
    readUsageLedger: async () => ({ events: [], taskIndex: new Map() }),
    taskReconcileReport: async () => RECONCILE,
    reviewService: {
      submitVerdict: (request: { decision: 'approve' | 'request_changes'; findings: unknown[]; note?: string; workerId: string }) => ({
        ok: true,
        verdict: {
          decision: request.decision,
          findings: request.findings,
          ...(request.note === undefined ? {} : { note: request.note }),
          reviewedAt: 5_000,
          reviewer: request.workerId,
        },
      }),
    } as never,
    evalLoopDecisions: {
      getForTask: () => loop,
      decideForTask: async () => ({ ...loop, status: 'completed' as const }),
    },
  });
  const host: McpHost = {
    ...coreHost,
    visionDescribe: {
      describe: async () => ({
        ok: true as const,
        data: {
          description: '画面里有 2 个单位，轮廓清楚。',
          model: 'glm-5.4',
          source: 'new-api',
          endpoint: 'fixture://vision',
          image: { path: 'reports/s2c.png', bytes: 64, mime_type: 'image/png' },
        },
      }),
    },
  };
  return {
    host,
    dispose: () => {
      stopRuntime();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

async function callTool(server: McpServer, name: string, args: Record<string, unknown>): Promise<string> {
  const response = await server.handlePayload({
    jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
  }) as JsonRpcResponse;
  return JSON.stringify(response);
}

async function callOnFresh(
  name: string,
  args: Record<string, unknown>,
  v3Envelope = true,
): Promise<string> {
  const bundle = makeHost();
  try {
    const server = createMcpServer({ host: bundle.host, registry: buildToolRegistry(REGISTRY_SPECS), v3Envelope });
    return await callTool(server, name, args);
  } finally {
    bundle.dispose();
  }
}

interface FrameCase {
  readonly no: number;
  readonly domain: typeof TOOL_NAMES[number];
  readonly action: string;
  readonly legacy: string;
  readonly args: Record<string, unknown>;
  readonly legacyArgs?: Record<string, unknown>;
  readonly namedKey?: 'missionId' | 'characterId' | 'taskId' | 'evalId';
}

const FRAME_CASES: readonly FrameCase[] = [
  { no: 1, domain: 'stratix_team', action: 'bootstrap', legacy: 'stratix_team_bootstrap', args: { goal: '几件事一起干：三个页面同时开工', confirm: false } },
  { no: 2, domain: 'stratix_team', action: 'roster_create', legacy: 'stratix_character_create', args: { name: '垒青', archetype: 'kimi' }, namedKey: 'characterId' },
  { no: 3, domain: 'stratix_team', action: 'roster_edit', legacy: 'stratix_character_edit', args: { characterId: 'char_lead', persona: '改后的人设' }, namedKey: 'characterId' },
  { no: 4, domain: 'stratix_team', action: 'registry', legacy: 'stratix_registry', args: {} },
  { no: 5, domain: 'stratix_context', action: 'append', legacy: 'stratix_context_append', args: { text: '下一轮从七域接', source: 'autopilot' } },
  { no: 6, domain: 'stratix_context', action: 'get', legacy: 'stratix_context_get', args: {} },
  { no: 7, domain: 'stratix_field', action: 'battlefield_snapshot', legacy: 'stratix_world_snapshot', args: { filters: { limit: 2 } } },
  { no: 8, domain: 'stratix_field', action: 'queue_status', legacy: 'stratix_queue_status', args: {} },
  { no: 9, domain: 'stratix_ledger', action: 'usage_list', legacy: 'stratix_usage_list', args: { groupBy: 'task', limit: 5 } },
  { no: 10, domain: 'stratix_ledger', action: 'reconcile_report', legacy: 'stratix_reconcile_report', args: {} },
  { no: 11, domain: 'stratix_governance', action: 'review_submit', legacy: 'stratix_review_submit', args: { taskId: 'task_review_s2c', decision: 'approve', findings: [], workerId: 'ui-copilot', driver: 'ui-copilot', claimEpoch: 1 }, namedKey: 'taskId' },
  { no: 12, domain: 'stratix_governance', action: 'escalate_report', legacy: 'stratix_escalate_report', args: { event: 's2c_frame_check', level: 'copilot', taskId: 'task_s2c', context: '七域整帧对账' } },
  { no: 13, domain: 'stratix_governance', action: 'eval_confirm', legacy: 'stratix_eval_confirm', args: { taskId: 'task_s2c', decision: 'continue', driverId: 'ui-copilot', summary: '证据齐，续跑' }, namedKey: 'evalId' },
  { no: 14, domain: 'stratix_vision', action: 'describe', legacy: 'stratix_vision_describe', args: { imagePath: 'reports/s2c.png', question: '画面里有几个单位？' } },
  { no: 15, domain: 'stratix_label', action: 'define', legacy: 'stratix_label_define', args: { labels: ['domain:domain-tools'] }, legacyArgs: { action: 'add', labels: ['domain:domain-tools'] } },
];

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
  jest.spyOn(Math, 'random').mockReturnValue(0.123456789);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('S2c 七域 · 路由与 schema', () => {
  const EXPECTED: Readonly<Record<string, readonly string[]>> = {
    stratix_team: ['bootstrap', 'create', 'wizard', 'roster_create', 'roster_edit', 'registry'],
    stratix_context: ['append', 'compact', 'get'],
    stratix_field: ['battlefield_snapshot', 'queue_status', 'copilot_status'],
    stratix_ledger: ['usage_list', 'reconcile_report'],
    stratix_governance: ['review_submit', 'escalate_report', 'eval_confirm'],
    stratix_vision: ['describe'],
    stratix_label: ['define'],
  };

  it('七域 action 枚举与 19 条路由逐字对齐；只读域标记正确；S3 / worker 新能力不混入', () => {
    expect(S2C_DOMAIN_MCP_TOOLS.map((tool) => tool.name)).toEqual(TOOL_NAMES);
    expect(Object.values(EXPECTED).reduce((sum, actions) => sum + actions.length, 0)).toBe(19);
    const registry = buildToolRegistry(S2C_DOMAIN_MCP_TOOLS);
    for (const name of TOOL_NAMES) {
      const actions = EXPECTED[name];
      expect(Object.keys(DOMAIN_ROUTES_BY_TOOL[name])).toEqual(actions);
      const tool = registry.getTool(name);
      expect(tool?.inputSchema.properties?.action?.enum).toEqual(actions);
      expect(tool?.inputSchema.required).toEqual(['action']);
      expect(tool?.readOnly).toBe(['stratix_field', 'stratix_ledger', 'stratix_vision'].includes(name));
    }
    expect(EXPECTED.stratix_governance).not.toContain('escalate_get');
    expect(EXPECTED.stratix_governance).not.toContain('escalate_wait');
    expect(EXPECTED.stratix_context).not.toContain('search');
  });

  it('旧参数并集派生；label 固定旧 action=add，域面只剩 define 与 labels', () => {
    const registry = buildToolRegistry(REGISTRY_SPECS);
    for (const name of TOOL_NAMES) {
      const domainProps = registry.getTool(name)?.inputSchema.properties ?? {};
      for (const legacy of Object.values(DOMAIN_ROUTES_BY_TOOL[name])) {
        for (const key of Object.keys(legacy.inputSchema.properties ?? {})) {
          if (key === 'action' || key === 'scope_token' || key === 'scopeToken') continue;
          const camel = key.replace(/_([a-z0-9])/g, (_match, char: string) => char.toUpperCase());
          expect(domainProps).toHaveProperty(camel);
        }
      }
    }
    const label = registry.getTool('stratix_label');
    expect(Object.keys(label?.inputSchema.properties ?? {}).sort()).toEqual(['action', 'debug', 'labels']);
    expect(label?.inputSchema.properties?.action?.enum).toEqual(['define']);
    expect(label?.inputSchema.properties?.labels?.description).toContain('define');
    expect(label?.description).toContain('固定映射旧面 action=add');
  });
});

describe('S2c 七域 · v3 真实调用与 15 条整帧对账', () => {
  it('15/15：默认面新旧 JSON-RPC 整帧逐字节一致；同参域调用的 v3 信封与具名主键正确', async () => {
    for (const testCase of FRAME_CASES) {
      const legacyArgs = testCase.legacyArgs ?? testCase.args;
      const viaLegacy = await callOnFresh(testCase.legacy, legacyArgs, false);
      const viaDomain = await callOnFresh(testCase.domain, { action: testCase.action, ...testCase.args }, false);
      expect(`${testCase.no}: ${viaDomain}`).toBe(`${testCase.no}: ${viaLegacy}`);
      const viaV3 = await callOnFresh(testCase.domain, { action: testCase.action, ...testCase.args });
      const frame = JSON.parse(viaV3) as {
        result: { isError?: boolean; structuredContent: Record<string, unknown> };
      };
      expect(frame.result.isError === true ? `${testCase.no}: ${viaV3}` : undefined).toBeUndefined();
      expect(frame.result.structuredContent.ok).toBe(true);
      expect(frame.result.structuredContent.envelope_at).toBe('2023-11-14T22:13:20.000Z');
      if (testCase.namedKey) {
        const sourceKey = {
          missionId: 'mission_id', characterId: 'character_id', taskId: 'task_id', evalId: 'loop_id',
        }[testCase.namedKey];
        expect(typeof frame.result.structuredContent[testCase.namedKey]).toBe('string');
        expect(frame.result.structuredContent[testCase.namedKey]).toBe(frame.result.structuredContent[sourceKey]);
      }
    }
  }, 120_000);

  it('余下 4 个 action 也真实调用：team.create / wizard、context.compact、field.copilot_status', async () => {
    for (const [action, legacy, args] of [
      ['create', 'stratix_team_create', { goal: '把搜索页顺手做掉', confirm: false }],
      ['wizard', 'stratix_team_wizard', { goal: '做一个像素风平台跳跃游戏', confirm: false }],
    ] as const) {
      const frame = JSON.parse(await callOnFresh('stratix_team', { action, ...args })) as {
        result: { structuredContent: { ok: boolean; status: string } };
      };
      expect(frame.result.structuredContent).toMatchObject({ ok: true, status: 'planned' });
      expect(typeof legacy).toBe('string');
    }

    const context = makeHost();
    try {
      const server = createMcpServer({ host: context.host, registry: buildToolRegistry(REGISTRY_SPECS), v3Envelope: true });
      await callTool(server, 'stratix_context', { action: 'append', text: '旧的第一行', source: 'autopilot' });
      await callTool(server, 'stratix_context', { action: 'append', text: '旧的第二行', source: 'autopilot' });
      const compact = JSON.parse(await callTool(server, 'stratix_context', {
        action: 'compact', content: '短', source: 'autopilot',
      })) as { result: { structuredContent: { ok: boolean; content: string } } };
      expect(compact.result.structuredContent).toMatchObject({ ok: true, content: '短\n' });
    } finally {
      context.dispose();
    }

    const copilot = JSON.parse(await callOnFresh('stratix_field', { action: 'copilot_status' })) as {
      result: { structuredContent: { ok: boolean; instance_id: string } };
    };
    expect(copilot.result.structuredContent).toMatchObject({ ok: true, instance_id: 'wsp_sandbox' });
  }, 60_000);

  it('单 action 域也至少两次真实调用：vision 成功/拒收，label 两次成功；默认面无 v3 键', async () => {
    const vision = JSON.parse(await callOnFresh('stratix_vision', { action: 'describe', imagePath: 'reports/s2c.png' })) as {
      result: { isError: boolean; structuredContent: { ok: boolean; error?: { code: string } } };
    };
    expect(vision.result.isError).toBe(true);
    expect(vision.result.structuredContent.error?.code).toBe('invalid_arguments');

    const bundle = makeHost();
    try {
      const server = createMcpServer({ host: bundle.host, registry: buildToolRegistry(REGISTRY_SPECS), v3Envelope: true });
      for (const label of ['domain:domain-tools', 'domain:pixel']) {
        const frame = JSON.parse(await callTool(server, 'stratix_label', { action: 'define', labels: [label] })) as {
          result: { structuredContent: { ok: boolean; action: string; added: string[] } };
        };
        expect(frame.result.structuredContent).toMatchObject({ ok: true, action: 'add', added: [label] });
      }
    } finally {
      bundle.dispose();
    }

    const legacy = await callOnFresh('stratix_context_get', {}, false);
    const domain = await callOnFresh('stratix_context', { action: 'get' }, false);
    expect(domain).toBe(legacy);
    expect(domain).not.toContain('envelope_at');
  });
});
