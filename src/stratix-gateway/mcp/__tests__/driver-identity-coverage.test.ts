/**
 * 文件职责：MCP 工具面 **driver 鉴权入参**的守卫（task_1797399499333_14）——
 *   给「按端点缺省身份鉴权且无 driver 入参」的工具补上**可选** driver 入参，身份取
 *   「driver 入参 → 端点缺省」，与 stratix_dispatch_policy_get / _set 同一把尺：
 *   ① 活跃 driver **带着自己的身份**可以调（端点缺省身份不是活跃 driver 时也能用）；
 *   ② **非活跃身份仍然拒**（driver_not_active 守卫一字未松，不可重试，且零副作用）；
 *   ③ 形状门在鉴权之前（形状不合规 ⇒ invalid_arguments，不静默回落成端点身份）。
 *
 * 覆盖的五件（本单动过的全部工具）：
 *   - stratix_task_discard_delivery（§2.62）
 *   - stratix_delivery_merge（§2.64）
 *   - stratix_release_deploy（§2.65）
 *   - stratix_escalate_report（§2.66）
 *   - stratix_worker_profile_set（§2.30）
 *
 * 输入：真 MCP server（createMcpServer —— 走完整协议路径：schema 门 + 信封 + isError）
 *   + 真驱动者服务（生产装配口径）+ 临时 dataDir（真落盘断言审计与台账）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不直接调 handler —— 走完整协议路径（schema 门在 handler 之前，形状错的那例要靠它拦）；
 *   2. 不打桩落盘 —— 「留痕记的是谁」「拒绝时一个文件都不落」只有真文件验得住；
 *   3. 不弱化既有守卫 —— 非活跃身份仍拒、缺省身份行为逐字不变，这两条都钉住。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createTaskDriverService, type TaskDriverService } from '../../../app/services/task-driver';
import type { TaskResultEnvelope, TaskResultService } from '../../../app/services/task-result';
import {
  createNodeCapabilityStore,
} from '../../../app/services/persistence/capability-store';
import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import { createStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { createMcpServer } from '../server';
import type { McpHost, ToolCallResult } from '../types';

import {
  DELIVERY_DISCARD_AUDIT_FILE_NAME,
  DELIVERY_DISCARDS_FILE_NAME,
  deliveryDiscardTool,
} from '../tools/governance';
import {
  DELIVERY_MERGES_AUDIT_FILE_NAME,
  ESCALATIONS_AUDIT_FILE_NAME,
  ESCALATIONS_LEDGER_FILE_NAME,
  RELEASE_DEPLOYS_AUDIT_FILE_NAME,
  deliveryMergeTool,
  escalateReportTool,
  releaseDeployTool,
} from '../tools/orchestration';
import { workerProfileSetTool } from '../tools/capability';

/** 事故里的活跃 driver（真机 drivers.json：wsp_sandbox 由 external:xunji 编排）。 */
const ACTIVE_DRIVER = 'external:xunji';
/** 公共端点的缺省身份（端点属性，不是调用方属性）。 */
const ENDPOINT_DRIVER = 'external:mcp';
/** 别的 driver（既不是活跃的，也不是端点缺省的那个）。 */
const OTHER_DRIVER = 'external:other-agent';
/** 交付分支上的一条任务。 */
const TASK_ID = 'task_driver_auth_1';

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly retryable: boolean;
    readonly hint: string;
  };
}

let dataDir: string;

function readJsonl(fileName: string): Array<Record<string, unknown>> {
  const target = path.join(dataDir, fileName);
  if (!fs.existsSync(target)) return [];
  return fs
    .readFileSync(target, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/** 一条「已跑完、门禁已过、还没并回」的交付信封（merge / discard 都要它）。 */
function makeEnvelope(): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    status: 'completed',
    characterId: 'ch_kimi',
    instanceId: DEFAULT_INSTANCE_ID,
    driver: ACTIVE_DRIVER,
    goalTitle: 'driver 鉴权入参守卫',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/driver-auth',
      branch: 'autopilot/driver-auth',
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
      wipCommit: null,
    },
    g2: {
      status: 'passed',
      failureCode: null,
      baseCommit: 'a'.repeat(40),
      headCommit: 'b'.repeat(40),
      changes: [],
      verification: [
        { command: 'npm run typecheck', exitCode: 0, passed: true, failed: 0, skipped: 0, logPath: '/tmp/log' },
      ],
      auditPath: '/tmp/g2-audit',
    },
  } as unknown as TaskResultEnvelope;
}

interface HostOptions {
  readonly defaultDriver?: string;
  readonly activeDriver?: string;
}

interface TestHost {
  readonly host: McpHost;
  readonly drivers: TaskDriverService;
  /** 合并端口被调用的分支（零副作用断言用）。 */
  readonly mergeCalls: string[];
  /** 发版端口收到的 actor（端口也拿到过鉴权身份）。 */
  readonly deployCalls: string[];
}

/** 生产装配口径的 host：真驱动者服务 + 端点缺省身份 + 真落盘目录。 */
function makeHost(options: HostOptions = {}): TestHost {
  const drivers = createTaskDriverService();
  drivers.claim(DEFAULT_INSTANCE_ID, options.activeDriver ?? ACTIVE_DRIVER);

  const envelope = makeEnvelope();
  const taskResults: TaskResultService = {
    get: async (taskId: string) => (taskId === TASK_ID ? envelope : null),
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  } as unknown as TaskResultService;

  const mergeCalls: string[] = [];
  const deployCalls: string[] = [];

  const host = {
    ...createCoreMcpHost({
      store: createStore({ activeInstanceId: DEFAULT_INSTANCE_ID }),
      dispatch: () => undefined,
      drivers,
      defaultDriver: options.defaultDriver ?? ENDPOINT_DRIVER,
      dataDir,
      taskResults,
      capabilityStore: createNodeCapabilityStore({ dataDir }),
      labelStore: createNodeLabelStore({ dataDir }),
    }),
    // 血统探针：false = 还没并回（discard 的前提成立）。
    deliveryLineage: () => false,
    mergeDelivery: async (input: { readonly branch: string }) => {
      mergeCalls.push(input.branch);
      return {
        outcome: 'merged',
        mergeCommit: 'c'.repeat(40),
        branch: input.branch,
        baseCommit: 'a'.repeat(40),
        detail: null,
        scene: null,
      };
    },
    releaseDeploy: async (input: { readonly actor: string }) => {
      deployCalls.push(input.actor);
      return {
        outcome: 'verify_only',
        restarted: false,
        observedCommit: 'a'.repeat(40),
        commitMatched: null,
        elapsedMs: 1,
        detail: null,
      };
    },
  } as unknown as McpHost;

  return { host, drivers, mergeCalls, deployCalls };
}

async function call(host: McpHost, name: string, args: Record<string, unknown>): Promise<ToolCallResult> {
  const server = createMcpServer({ host });
  const response = await server.handlePayload({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  return (response as { result: ToolCallResult }).result;
}

const envelopeOf = (result: ToolCallResult): Envelope => result.structuredContent as Envelope;

const DISCARD = deliveryDiscardTool.name;
const MERGE = deliveryMergeTool.name;
const DEPLOY = releaseDeployTool.name;
const ESCALATE = escalateReportTool.name;
const PROFILE = workerProfileSetTool.name;

/** 五件工具各自的最小可调用入参（都带上 driver 之外的部分）。 */
const BASE_ARGS: Record<string, Record<string, unknown>> = {
  // 入参方言是 camelCase（§2.0.1 参数方言硬切换）：wire 上是 taskId，不是 task_id。
  [DISCARD]: { taskId: TASK_ID, reason: '探针单，结论作废' },
  [MERGE]: { taskId: TASK_ID },
  [DEPLOY]: {},
  [ESCALATE]: { event: 'verification_loop_failed', level: 'human', context: '门禁不过' },
  [PROFILE]: { key: 'openclaw+newapi/qwen4-35b-a3b', patch: { competence: { code: 'medium' } } },
};

/** 五件工具各自的审计 / 台账落点（留痕要看出是谁做的）。 */
const AUDIT_FILES: Record<string, readonly string[]> = {
  [DISCARD]: [DELIVERY_DISCARDS_FILE_NAME, DELIVERY_DISCARD_AUDIT_FILE_NAME],
  [MERGE]: [DELIVERY_MERGES_AUDIT_FILE_NAME],
  [DEPLOY]: [RELEASE_DEPLOYS_AUDIT_FILE_NAME],
  [ESCALATE]: [ESCALATIONS_LEDGER_FILE_NAME, ESCALATIONS_AUDIT_FILE_NAME],
  [PROFILE]: ['capability-registry.json'],
};

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-driver-identity-'));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('MCP 工具面 · driver 鉴权入参补齐（task_1797399499333_14）', () => {
  describe('守卫例一：活跃 driver 带着自己的身份放行，留痕记的是**过鉴权的那个身份**', () => {
    it('stratix_task_discard_delivery：放行 + 废弃账本与审计行的归属就是活跃 driver', async () => {
      const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      const result = await call(host, DISCARD, { ...BASE_ARGS[DISCARD], driver: ACTIVE_DRIVER });
      const body = envelopeOf(result);
      expect(body.ok).toBe(true);
      expect(body.data?.by).toBe(ACTIVE_DRIVER);

      const ledger = JSON.parse(
        fs.readFileSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME), 'utf8'),
      ) as { readonly discards: Record<string, { readonly by: string }> };
      expect(ledger.discards[TASK_ID].by).toBe(ACTIVE_DRIVER);
      expect(readJsonl(DELIVERY_DISCARD_AUDIT_FILE_NAME)).toMatchObject([
        { actor: ACTIVE_DRIVER, task_id: TASK_ID },
      ]);
    });

    it('stratix_delivery_merge：放行 + 合并审计行的 actor 就是活跃 driver', async () => {
      const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      const result = await call(host, MERGE, { ...BASE_ARGS[MERGE], driver: ACTIVE_DRIVER });
      expect(envelopeOf(result).ok).toBe(true);
      expect(readJsonl(DELIVERY_MERGES_AUDIT_FILE_NAME)).toMatchObject([
        { kind: 'delivery_merge', actor: ACTIVE_DRIVER, taskId: TASK_ID, outcome: 'merged' },
      ]);
    });

    it('stratix_release_deploy：放行 + 发版审计行的 actor 就是活跃 driver（端口收到的也是它）', async () => {
      const { host, deployCalls } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      const result = await call(host, DEPLOY, { ...BASE_ARGS[DEPLOY], driver: ACTIVE_DRIVER });
      expect(envelopeOf(result).ok).toBe(true);
      expect(readJsonl(RELEASE_DEPLOYS_AUDIT_FILE_NAME)).toMatchObject([
        { kind: 'release_deploy', actor: ACTIVE_DRIVER },
      ]);
      expect(deployCalls).toEqual([ACTIVE_DRIVER]);
    });

    it('stratix_escalate_report：放行 + 台账行的 by 与审计行的 actor 都是活跃 driver', async () => {
      const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      const result = await call(host, ESCALATE, { ...BASE_ARGS[ESCALATE], driver: ACTIVE_DRIVER });
      expect(envelopeOf(result).ok).toBe(true);
      expect(readJsonl(ESCALATIONS_LEDGER_FILE_NAME)).toMatchObject([
        { kind: 'escalation', by: ACTIVE_DRIVER, event: 'verification_loop_failed' },
      ]);
      expect(readJsonl(ESCALATIONS_AUDIT_FILE_NAME)).toMatchObject([
        { kind: 'escalation_audit', actor: ACTIVE_DRIVER },
      ]);
    });

    it('stratix_worker_profile_set：放行 + 画像落盘（登记表里没有 actor 字段，本单不发明）', async () => {
      const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      const result = await call(host, PROFILE, { ...BASE_ARGS[PROFILE], driver: ACTIVE_DRIVER });
      const body = envelopeOf(result);
      expect(body.ok).toBe(true);
      expect(body.data?.key).toBe('openclaw+newapi/qwen4-35b-a3b');
      // 画像真的落盘了（读回得到那条记录）。
      const registry = JSON.parse(
        fs.readFileSync(path.join(dataDir, 'capability-registry.json'), 'utf8'),
      ) as { readonly records: Array<{ readonly key: string }> };
      expect(registry.records.map((record) => record.key)).toContain('openclaw+newapi/qwen4-35b-a3b');
    });
  });

  describe('守卫例二：非活跃身份仍然拒（driver_not_active，不可重试，且零副作用）', () => {
    it.each([DISCARD, MERGE, DEPLOY, ESCALATE, PROFILE])(
      '%s：端点缺省身份 external:mcp 不是活跃 driver ⇒ 拒，文件一个都不落',
      async (name) => {
        const { host, drivers } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
        const result = await call(host, name, BASE_ARGS[name]);
        expect(result.isError).toBe(true);
        const { error } = envelopeOf(result);
        expect(error?.code).toBe('driver_not_active');
        expect(error?.retryable).toBe(false);
        expect(error?.message).toContain(`driver「${ENDPOINT_DRIVER}」不是活跃驱动者`);
        // 零副作用：落点目录里一个文件都不出现。
        expect(fs.readdirSync(dataDir)).toEqual([]);
        // 拒绝是只读的先拒：不替调用方改驱动者注册表。
        expect(drivers.get(DEFAULT_INSTANCE_ID).driver).toBe(ACTIVE_DRIVER);
      },
    );

    it.each([DISCARD, MERGE, DEPLOY, ESCALATE, PROFILE])(
      '%s：显式给了别的（非活跃）身份同样拒 —— 守卫认的是身份，不是「有没有带 driver 入参」',
      async (name) => {
        const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
        const result = await call(host, name, { ...BASE_ARGS[name], driver: OTHER_DRIVER });
        expect(result.isError).toBe(true);
        expect(envelopeOf(result).error).toMatchObject({ code: 'driver_not_active', retryable: false });
        expect(envelopeOf(result).error?.message).toContain(`driver「${OTHER_DRIVER}」不是活跃驱动者`);
        expect(fs.readdirSync(dataDir)).toEqual([]);
      },
    );
  });

  describe('守卫例三：形状门在鉴权之前（不合规 ⇒ invalid_arguments，不静默回落成端点身份）', () => {
    it.each([DISCARD, MERGE, DEPLOY, ESCALATE, PROFILE])(
      '%s：driver 形状不对一律 invalid_arguments，不落盘',
      async (name) => {
        const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
        const cases: Array<[string, unknown]> = [
          ['两个词', 'two words'],
          ['全空白', '   '],
          ['不是字符串', 42],
          ['超长', 'x'.repeat(101)],
        ];
        for (const [label, driver] of cases) {
          const result = await call(host, name, { ...BASE_ARGS[name], driver });
          expect([label, result.isError]).toEqual([label, true]);
          expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
        }
        expect(fs.readdirSync(dataDir)).toEqual([]);
      },
    );
  });

  describe('回归钉子：端点缺省身份就是活跃 driver 时，不给 driver 入参照旧放行', () => {
    it.each([DISCARD, MERGE, DEPLOY, ESCALATE, PROFILE])(
      '%s：缺省行为逐字不变（端点缺省身份 = 活跃 driver ⇒ 照旧放行）',
      async (name) => {
        const { host } = makeHost({ defaultDriver: ACTIVE_DRIVER, activeDriver: ACTIVE_DRIVER });
        const result = await call(host, name, BASE_ARGS[name]);
        // 成功回执不带 isError 键（协议层只给失败信封标 true）—— 用 toBeFalsy 断「不是失败」。
        expect(result.isError).toBeFalsy();
        expect(envelopeOf(result).ok).toBe(true);
      },
    );
  });

  describe('审计留痕：actor 记的是过鉴权的那个身份，不是端点缺省身份', () => {
    it('stratix_task_discard_delivery：入参给了别的身份时，留痕记的是入参那个（活跃的那个）', async () => {
      const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      await call(host, DISCARD, { ...BASE_ARGS[DISCARD], driver: ACTIVE_DRIVER });
      // 端点缺省身份是 external:mcp —— 留痕里不能是它。
      expect(readJsonl(DELIVERY_DISCARD_AUDIT_FILE_NAME)[0].actor).toBe(ACTIVE_DRIVER);
      expect(readJsonl(DELIVERY_DISCARD_AUDIT_FILE_NAME)[0].actor).not.toBe(ENDPOINT_DRIVER);
    });

    it('stratix_delivery_merge：入参身份进审计行，不是端点缺省身份', async () => {
      const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      await call(host, MERGE, { ...BASE_ARGS[MERGE], driver: ACTIVE_DRIVER });
      expect(readJsonl(DELIVERY_MERGES_AUDIT_FILE_NAME)[0].actor).toBe(ACTIVE_DRIVER);
      expect(readJsonl(DELIVERY_MERGES_AUDIT_FILE_NAME)[0].actor).not.toBe(ENDPOINT_DRIVER);
    });

    it('stratix_escalate_report：入参身份进台账行与审计行', async () => {
      const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
      await call(host, ESCALATE, { ...BASE_ARGS[ESCALATE], driver: ACTIVE_DRIVER });
      expect(readJsonl(ESCALATIONS_LEDGER_FILE_NAME)[0].by).toBe(ACTIVE_DRIVER);
      expect(readJsonl(ESCALATIONS_AUDIT_FILE_NAME)[0].actor).toBe(ACTIVE_DRIVER);
    });
  });

  describe('入参契约：五件都声明了可选的 driver 属性（minLength 1 / maxLength 100）', () => {
    it.each([DISCARD, MERGE, DEPLOY, ESCALATE, PROFILE])('%s：schema 里有 driver 属性', async (name) => {
      const { host } = makeHost();
      const server = createMcpServer({ host });
      const response = await server.handlePayload({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      });
      const tools = (response as { result: { tools: Array<{ name: string; inputSchema: { properties?: Record<string, { minLength?: number; maxLength?: number }> } }> } })
        .result.tools;
      const spec = tools.find((tool) => tool.name === name);
      const driver = spec?.inputSchema.properties?.driver;
      expect(driver).toBeDefined();
      expect(driver?.minLength).toBe(1);
      expect(driver?.maxLength).toBe(100);
    });
  });
});
