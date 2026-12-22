/**
 * 文件职责：调度策略里的**在制上限**（missionWip 段，task_1797184030939_47）与就绪队列口径的守卫单测 ——
 *   策略值 4 而在制 3 时容量为 1、就绪队列非空（泵照旧调 stratix_mission_ready 就有位置派活）；
 *   没有策略时回落缺省上限 2（旧行为回归钉）；非法值（0 / 负数 / 超大 / 小数）不落盘；
 *   stratix_copilot_status 的 ready / wip_occupants / wip_limit 与 stratix_mission_ready 同一口径。
 * 输入：真调度策略服务（临时目录，真落盘）+ 真 MCP 工具 handler。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩策略服务 —— 「改了策略容量就跟着变」只有真落盘 + 真读盘验得住；
 *   2. 只断言「没报错」—— 每一类都要断言具体的数字、字段路径与错误码；
 *   3. 在这里碰真实 dataDir —— 一律用临时目录（运行 dataDir 只读）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  DISPATCH_POLICY_FILE_NAME,
  createDispatchPolicyService,
  type DispatchPolicyService,
} from '../../../app/services/dispatch-policy-service';
import { defaultPolicy } from '../../../core/dispatch-policy';
import { createStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID, type MissionPhase, type MissionView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { dispatchPolicySetTool } from '../tools/dispatch-policy';
import { copilotStatusTool, missionReadyTool } from '../tools/governance';
import { missionConfirmTool } from '../tools/mission';
import type { McpHost, ToolSpec } from '../types';

const OTHER_INSTANCE = 'wsp_other';
const REASON = '并行 3-4 车道：在制上限调到 4';

type Policy = Record<string, unknown>;

interface ReadyData {
  instance_id: string;
  in_progress: number;
  wip_limit: number;
  capacity_available: number;
  items: Array<{ id: string }>;
  wip_occupants: { count: number; items: Array<{ id: string }> };
}

interface StatusData {
  instance_id: string;
  ready: { count: number; items: Array<{ id: string }> };
  running: { count: number };
  in_progress: number;
  wip_limit: number;
  wip_occupants: { count: number; items: Array<{ id: string }> };
}

function mission(id: string, phase: MissionPhase, instanceId = DEFAULT_INSTANCE_ID): MissionView {
  return {
    id,
    title: `任务 ${id}`,
    phase,
    unitIds: [],
    createdAt: 100,
    instanceId,
  };
}

/** 三条在制（confirmed / running）+ 一条就绪候选（pending）。 */
function storeWithBusyInstance() {
  return createStore({
    activeInstanceId: DEFAULT_INSTANCE_ID,
    missions: [
      mission('m-confirmed', 'confirmed'),
      mission('m-running', 'running'),
      mission('m-confirmed-2', 'confirmed'),
      mission('m-pending', 'pending'),
      mission('m-other', 'pending', OTHER_INSTANCE),
    ],
  });
}

function policyWithWip(wip: { limit: number; byInstance?: Record<string, number> }): Policy {
  return { ...defaultPolicy(), missionWip: wip } as Policy;
}

let dataDir: string;
let policyPath: string;
let service: DispatchPolicyService;
let host: McpHost;

async function callData<T>(tool: ToolSpec, args: Record<string, unknown>): Promise<T> {
  const result = await tool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: T };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 调工具并接住业务错误（断言的是错误码与文案，不是「没抛」）。 */
async function callExpectError(
  tool: ToolSpec,
  args: Record<string, unknown>,
): Promise<{ code: string; message: string }> {
  try {
    await tool.handler(args, host);
  } catch (error) {
    if (error instanceof McpToolError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error('期望报错，但工具正常返回了');
}

/**
 * 同上，但**连 details 一起接住** —— 在制闸的机器码（wip_limit_reached）与结构化事实
 * （上限、在制数、占用明细）都在 details 里，只看 code / message 看不全。
 */
async function callExpectToolError(
  tool: ToolSpec,
  args: Record<string, unknown>,
): Promise<{
  code: string;
  message: string;
  details?: Readonly<Record<string, unknown>>;
}> {
  try {
    await tool.handler(args, host);
  } catch (error) {
    if (error instanceof McpToolError) {
      return { code: error.code, message: error.message, details: error.details };
    }
    throw error;
  }
  throw new Error('期望报错，但工具正常返回了');
}

/** 经真工具落盘一份策略（复用同一条落盘与审计链路）。 */
async function writePolicy(policy: Policy): Promise<void> {
  await callData(dispatchPolicySetTool, { policy, reason: REASON, confirm: true });
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mission-wip-policy-'));
  policyPath = path.join(dataDir, DISPATCH_POLICY_FILE_NAME);
  service = createDispatchPolicyService({ dataDir });
  host = createCoreMcpHost({
    store: storeWithBusyInstance(),
    dispatch: () => undefined,
    defaultDriver: 'ui-copilot',
    dispatchPolicy: service,
  });
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe('在制上限 · 走调度策略（task_1797184030939_47）', () => {
  it('策略值 4：在制 3 ⇒ 容量 1、就绪队列非空（泵照旧调本工具就有位置派活）', async () => {
    await writePolicy(policyWithWip({ limit: 4 }));

    const data = await callData<ReadyData>(missionReadyTool, {});
    expect(data).toMatchObject({
      instance_id: DEFAULT_INSTANCE_ID,
      in_progress: 3,
      wip_limit: 4,
      capacity_available: 1,
    });
    expect(data.items.map((item) => item.id)).toEqual(['m-pending']);
  });

  it('没有策略：回落缺省上限 2（现行为不变）—— 在制已满就绪队列为空、容量 0', async () => {
    const data = await callData<ReadyData>(missionReadyTool, {});
    expect(data).toMatchObject({ wip_limit: 2, in_progress: 3, capacity_available: 0 });
    expect(data.items).toEqual([]);
  });

  it('显式传入的 wip_limit 优先于策略（这一次说了算）', async () => {
    await writePolicy(policyWithWip({ limit: 4 }));
    const data = await callData<ReadyData>(missionReadyTool, { wip_limit: 5 });
    expect(data.wip_limit).toBe(5);
  });

  it('逐实例覆盖优先于全局 limit：别的实例仍按全局上限', async () => {
    await writePolicy(policyWithWip({ limit: 2, byInstance: { [DEFAULT_INSTANCE_ID]: 4 } }));

    const sandbox = await callData<ReadyData>(missionReadyTool, {});
    expect(sandbox).toMatchObject({ instance_id: DEFAULT_INSTANCE_ID, wip_limit: 4, capacity_available: 1 });

    const other = await callData<ReadyData>(missionReadyTool, { instance_id: OTHER_INSTANCE });
    expect(other).toMatchObject({ instance_id: OTHER_INSTANCE, wip_limit: 2, capacity_available: 2 });
    expect(other.items.map((item) => item.id)).toEqual(['m-other']);
  });

  it('非法值（0 / 负数 / 超大 / 小数）一律不落盘：dispatch_policy_invalid，文案带字段路径', async () => {
    const cases: Array<[number, string]> = [
      [0, 'missionWip.limit 必须是正数（收到 0）'],
      [-1, 'missionWip.limit 必须是正数（收到 -1）'],
      [101, 'missionWip.limit 不能超过 100（收到 101）'],
      [2.5, 'missionWip.limit 必须是正整数（收到 2.5）'],
    ];
    for (const [limit, expected] of cases) {
      const error = await callExpectError(dispatchPolicySetTool, {
        policy: policyWithWip({ limit }),
        reason: REASON,
        confirm: true,
      });
      expect(error.code).toBe('dispatch_policy_invalid');
      expect(error.message).toContain(expected);
    }
    // 什么都没写：策略文件与审计账本都不出现。
    expect(fs.existsSync(policyPath)).toBe(false);
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('逐实例的值同样要 1..100：非法的一条也不落盘', async () => {
    const error = await callExpectError(dispatchPolicySetTool, {
      policy: policyWithWip({ limit: 2, byInstance: { [DEFAULT_INSTANCE_ID]: 0 } }),
      reason: REASON,
      confirm: true,
    });
    expect(error.code).toBe('dispatch_policy_invalid');
    expect(error.message).toContain('missionWip.byInstance.wsp_sandbox 必须是正数（收到 0）');
    expect(fs.existsSync(policyPath)).toBe(false);
  });

  it('副驾看板与就绪队列同一口径：ready / wip_occupants / wip_limit 三个数字对得上', async () => {
    await writePolicy(policyWithWip({ limit: 4 }));

    const ready = await callData<ReadyData>(missionReadyTool, {});
    const status = await callData<StatusData>(copilotStatusTool, {});

    expect(status.wip_limit).toBe(ready.wip_limit);
    expect(status.in_progress).toBe(ready.in_progress);
    expect(status.wip_occupants.count).toBe(ready.in_progress);
    expect(status.wip_occupants.count).toBe(ready.wip_occupants.count);
    expect(status.wip_occupants.items.map((item) => item.id))
      .toEqual(ready.wip_occupants.items.map((item) => item.id));
    // 就绪队列也是同一份投影：同口径下 ready 段与 items 一致。
    expect(status.ready.count).toBe(ready.items.length);
    expect(status.ready.items.map((item) => item.id)).toEqual(ready.items.map((item) => item.id));
  });

  it('策略文件坏了：如实降级为缺省上限 2，不装作读到的是落盘那份', async () => {
    await writePolicy(policyWithWip({ limit: 4 }));
    fs.writeFileSync(policyPath, '{ 坏文件');

    const data = await callData<ReadyData>(missionReadyTool, {});
    expect(data.wip_limit).toBe(2);
    expect(data.capacity_available).toBe(0);
  });
});

/**
 * 在制闸（@since task_1797942340730_12）—— 受理前预检，零副作用拒收。
 * 钉的是**闸与看板读同一份上限**：看板报 wip_limit 是几，闸就按几判。
 */
describe('在制闸 · 确认受理前预检（task_1797942340730_12）', () => {
  it('策略值 1（在制 3）⇒ confirm 被闸拒：details.code=wip_limit_reached，带占用明细', async () => {
    await writePolicy(policyWithWip({ limit: 1 }));

    const error = await callExpectToolError(missionConfirmTool, { mission_id: 'm-pending' });
    expect(error.code).toBe('invalid_arguments');
    expect(error.details?.code).toBe('wip_limit_reached');
    // 上限取的是**策略里那个数**（1）—— 缺省是 2，钉住「同一份事实源」。
    expect(error.details?.wip_limit).toBe(1);
    expect(error.details?.in_progress).toBe(3);
    // 错误带当前占用明细（occupant id + 相位 + 占用理由）。
    expect(error.message).toContain('m-confirmed');
    expect(error.message).toContain('not_dispatched');
    const occupants = (error.details?.occupants ?? []) as Array<{
      id: string;
      phase: string;
      reason: string;
    }>;
    expect(occupants.map((item) => item.id)).toEqual(['m-confirmed', 'm-confirmed-2', 'm-running']);
    expect(occupants.every((item) => item.phase !== '' && item.reason !== '')).toBe(true);
  });

  it('策略值 4（在制 3，未满）⇒ 闸放行：不再报 wip_limit_reached', async () => {
    await writePolicy(policyWithWip({ limit: 4 }));

    const error = await callExpectToolError(missionConfirmTool, { mission_id: 'm-pending' });
    // 放行后请求走到 core 那一步（这台 dispatch 是空实现 ⇒ 相位没动 ⇒ core 的相位拒绝）；
    // 关键：拒绝原因不是「在制名额已满」。
    expect(error.details?.code).not.toBe('wip_limit_reached');
  });

  it('闸拒时零副作用：名册里不多一条、状态机一步不动', async () => {
    await writePolicy(policyWithWip({ limit: 1 }));
    const before = host.getWorldState().missions ?? [];

    await callExpectToolError(missionConfirmTool, { mission_id: 'm-pending' });

    const after = host.getWorldState().missions ?? [];
    expect(after.length).toBe(before.length);
    expect(after.map((item) => `${item.id}:${item.phase}`)).toEqual(
      before.map((item) => `${item.id}:${item.phase}`),
    );
  });
});
