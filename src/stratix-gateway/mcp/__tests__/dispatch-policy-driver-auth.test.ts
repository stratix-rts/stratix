/**
 * 文件职责：调度策略读写面的 **driver 鉴权入参**守卫（task_1797397222440_6）——
 *   ① 活跃 driver 可以**带着自己的身份**读写策略（此前两件工具没有 driver 入参，身份只能取端点缺省
 *      external:mcp ⇒ 活跃 driver 是 external:xunji 的父会话被 driver_not_active 挡死，2026-12-16 真机事故）；
 *   ② **非活跃身份仍然拒**（driver_not_active 守卫一字未松，不可重试）；
 *   ③ 形状门在鉴权之前（driver 形状不对 ⇒ invalid_arguments，不静默回落成别人的身份）。
 * 输入：真 MCP server（createMcpServer）+ 真调度策略服务（临时目录）+ 真驱动者服务（生产装配口径）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不直接调 handler —— 走完整协议路径（schema 门 + 信封 + isError）；
 *   2. 不打桩落盘 —— 「落盘 / 不落盘 / 审计留痕」只有真文件验得住；
 *   3. 不弱化既有守卫 —— 非活跃身份仍拒、缺省身份行为逐字不变，这两条都要钉住。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  DISPATCH_POLICY_AUDIT_FILE_NAME,
  DISPATCH_POLICY_FILE_NAME,
  createDispatchPolicyService,
  type DispatchPolicyAuditEntry,
  type DispatchPolicyService,
} from '../../../app/services/dispatch-policy-service';
import { createTaskDriverService, type TaskDriverService } from '../../../app/services/task-driver';
import { defaultPolicy } from '../../../core/dispatch-policy';
import { createStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { createMcpServer } from '../server';
import type { McpHost, ToolCallResult } from '../types';

const GET = 'stratix_dispatch_policy_get';
const SET = 'stratix_dispatch_policy_set';
/** 事故里的活跃 driver（真机 drivers.json：wsp_sandbox 由 external:xunji 编排）。 */
const ACTIVE_DRIVER = 'external:xunji';
/** 公共端点的缺省身份（端点属性，不是调用方属性）。 */
const ENDPOINT_DRIVER = 'external:mcp';
/** 别的 driver（既不是活跃的，也不是端点缺省的那个）。 */
const OTHER_DRIVER = 'external:other-agent';
const REASON = '给 m4new 单开一个池';

type Policy = Record<string, unknown>;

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

/** 两个池的策略（设计 §6 的形态，缩成两池）。 */
function policyWithPools(): Policy {
  return {
    ...defaultPolicy(),
    pools: {
      m4new: { modelFamilies: ['m4'], concurrency: 1 },
      local: { modelFamilies: ['qwen'], concurrency: 2 },
    },
    priority: { default: ['m4new', 'local'], byKind: {} },
    balance: 'weighted',
    weights: { m4new: 1, local: 2 },
  };
}

let dataDir: string;
let policyPath: string;
let auditPath: string;
const clock = { value: Date.UTC(2026, 11, 16, 5, 0, 0) };

function makeService(): DispatchPolicyService {
  return createDispatchPolicyService({ dataDir, now: () => clock.value, warn: () => undefined });
}

/**
 * 生产装配口径的 host：真驱动者服务 + 真调度策略服务 + 端点缺省身份。
 * why 端点缺省身份与入参身份要分开摆：事故的根因就是「端点缺省身份 ≠ 活跃 driver」。
 */
function makeHost(options: {
  readonly defaultDriver?: string;
  readonly activeDriver?: string;
}): { readonly host: McpHost; readonly drivers: TaskDriverService } {
  const drivers = createTaskDriverService();
  if (options.activeDriver) drivers.claim(DEFAULT_INSTANCE_ID, options.activeDriver);
  return {
    drivers,
    host: createCoreMcpHost({
      store: createStore({ activeInstanceId: DEFAULT_INSTANCE_ID }),
      dispatch: () => undefined,
      drivers,
      defaultDriver: options.defaultDriver,
      dispatchPolicy: makeService(),
    }),
  };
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

/** 读回审计账本：一行一条 JSON。 */
function readAudit(): DispatchPolicyAuditEntry[] {
  return fs.readFileSync(auditPath, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as DispatchPolicyAuditEntry);
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-dispatch-policy-driver-auth-'));
  policyPath = path.join(dataDir, DISPATCH_POLICY_FILE_NAME);
  auditPath = path.join(dataDir, DISPATCH_POLICY_AUDIT_FILE_NAME);
  clock.value = Date.UTC(2026, 11, 16, 5, 0, 0);
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('MCP 工具面 · 调度策略的 driver 鉴权入参（task_1797397222440_6）', () => {
  it('守卫例一：活跃 driver 带着自己的身份写入成功，并留痕（策略文件 + 审计行的 actor 就是它）', async () => {
    // 事故现场：端点缺省身份 external:mcp，活跃 driver 是 external:xunji（父会话本人）。
    const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });

    const read = envelopeOf(await call(host, GET, { driver: ACTIVE_DRIVER }));
    expect(read.ok).toBe(true);
    expect(read.data?.source).toBe('default');

    const applied = envelopeOf(await call(host, SET, {
      policy: policyWithPools(),
      reason: REASON,
      confirm: true,
      driver: ACTIVE_DRIVER,
    }));
    expect(applied.ok).toBe(true);
    expect(applied.data).toMatchObject({ status: 'policy_applied', actor: ACTIVE_DRIVER });
    // 落盘的那份就是发过去的那份策略。
    expect(JSON.parse(fs.readFileSync(policyPath, 'utf8'))).toEqual(policyWithPools());
    // 留痕：审计行的 actor 是过鉴权的那个身份（不是端点缺省身份）。
    expect(readAudit()).toMatchObject([{ at: clock.value, actor: ACTIVE_DRIVER, reason: REASON }]);
  });

  it('守卫例二：缺省身份 external:mcp 不是活跃 driver ⇒ 仍然拒（不可重试），文件与账本都不出现', async () => {
    const { host, drivers } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
    const cases: Array<[string, Record<string, unknown>]> = [
      [GET, {}],
      [SET, { policy: policyWithPools(), reason: REASON }],
      [SET, { policy: policyWithPools(), reason: REASON, confirm: true }],
    ];
    for (const [name, args] of cases) {
      const result = await call(host, name, args);
      expect([name, result.isError]).toEqual([name, true]);
      const { error } = envelopeOf(result);
      expect(error?.code).toBe('driver_not_active');
      expect(error?.retryable).toBe(false);
      expect(error?.message).toContain(`driver「${ENDPOINT_DRIVER}」不是活跃驱动者`);
    }
    expect(fs.readdirSync(dataDir)).toEqual([]);
    // 拒绝是只读的先拒：不替调用方改驱动者注册表。
    expect(drivers.get(DEFAULT_INSTANCE_ID).driver).toBe(ACTIVE_DRIVER);
  });

  it('显式给了别的（非活跃）身份同样拒：守卫认的是身份，不是「有没有带 driver 入参」', async () => {
    const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
    const { error } = envelopeOf(await call(host, SET, {
      policy: policyWithPools(),
      reason: REASON,
      confirm: true,
      driver: OTHER_DRIVER,
    }));
    expect(error).toMatchObject({ code: 'driver_not_active', retryable: false });
    expect(error?.message).toContain(`driver「${OTHER_DRIVER}」不是活跃驱动者`);
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('预览也要过守卫：活跃身份看得见 diff（但不落盘），非活跃身份连 diff 都看不到', async () => {
    const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });

    const preview = envelopeOf(await call(host, SET, {
      policy: policyWithPools(),
      reason: REASON,
      driver: ACTIVE_DRIVER,
    }));
    expect(preview.data?.status).toBe('policy_preview');
    expect(fs.readdirSync(dataDir)).toEqual([]);

    const rejected = envelopeOf(await call(host, SET, { policy: policyWithPools(), reason: REASON }));
    expect(rejected.error?.code).toBe('driver_not_active');
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('形状门在鉴权之前：driver 形状不对 ⇒ invalid_arguments，不静默回落成端点身份、也不落盘', async () => {
    const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
    const cases: Array<[string, Record<string, unknown>]> = [
      ['two words', { driver: 'two words' }],
      ['全空白', { driver: '   ' }],
      ['不是字符串', { driver: 42 }],
      ['超长', { driver: 'x'.repeat(101) }],
    ];
    for (const [label, extra] of cases) {
      const result = await call(host, SET, {
        policy: policyWithPools(),
        reason: REASON,
        confirm: true,
        ...extra,
      });
      expect([label, result.isError]).toEqual([label, true]);
      expect(envelopeOf(result).error?.code).toBe('invalid_arguments');
    }
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('回归钉子：不给 driver 时行为与改前逐字不变（端点缺省身份就是活跃 driver 时照旧放行，actor 记端点身份）', async () => {
    // 没人接管 ⇒ 项目的活跃 driver 是内置副驾 ui-copilot（端点缺省身份取它）。
    const { host } = makeHost({ defaultDriver: 'ui-copilot' });
    const applied = envelopeOf(await call(host, SET, {
      policy: policyWithPools(),
      reason: REASON,
      confirm: true,
    }));
    expect(applied.ok).toBe(true);
    expect(applied.data).toMatchObject({ status: 'policy_applied', actor: 'ui-copilot' });
    expect(readAudit()).toMatchObject([{ actor: 'ui-copilot' }]);
  });

  it('入参形状门仍在前面：策略本身不合规时先报 dispatch_policy_invalid（身份对了才谈内容）', async () => {
    const { host } = makeHost({ defaultDriver: ENDPOINT_DRIVER, activeDriver: ACTIVE_DRIVER });
    const bad: Policy = { ...policyWithPools(), claimGraceMs: -1 };
    const result = await call(host, SET, {
      policy: bad,
      reason: REASON,
      confirm: true,
      driver: ACTIVE_DRIVER,
    });
    expect(envelopeOf(result).error?.code).toBe('dispatch_policy_invalid');
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });
});
