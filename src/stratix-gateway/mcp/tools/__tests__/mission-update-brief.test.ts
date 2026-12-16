/**
 * 文件职责：stratix_mission_update 的 **brief 四段编辑**守卫
 *   （@since task_1797386391433_32 · mission_1797384301306_34）。
 *
 * 事故形态：brief 写错只能 cancel 重建（且 running 相位 withdraw 不认，只能 cancel）——
 *   改一份正文要把整条编组任务连同检查点、子任务链一起扔掉。
 *
 * 测试四钉：
 *   ① brief 四段可逐段改（部分更新语义：没传的段一个字都不动）；
 *   ② 改完 stratix_mission_status 读回得到**有效** brief（世界态 ⊕ 账本覆盖）；
 *   ③ 派单预检判的是**改过之后**的 brief（改完能派、没改完照样拒）；
 *   ④ 终态不改写（mission_terminal）/ 形状错拒收（invalid_arguments）。
 *
 * 禁止事项：不打桩 core（建单与相位真过一遍状态机）；不打桩落盘（账本真写真读）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import { McpToolError } from '../../envelope';
import { createMcpServer } from '../../server';
import type { McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

interface Envelope {
  readonly ok: boolean;
  readonly data?: {
    readonly mission_id?: string;
    readonly updated_count?: number;
    readonly updated?: Array<{
      readonly id: string;
      readonly phase: string;
      readonly brief?: Record<string, string>;
    }>;
    readonly mission?: {
      readonly id: string;
      readonly phase: string;
      readonly brief?: Record<string, string>;
    };
  };
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly hint?: string;
    readonly details?: Record<string, unknown>;
  };
}

const BASE_BRIEF = {
  requirements: '做一份归因报告',
  acceptance: '每条结论带测量证据',
  deliverables: 'reports/perf/attribution-m1-20261216.md',
  constraints: '纯报告零代码；allowed=reports/perf/ 与 reports/weak-model/',
};

function makeStore(): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: '你是 Kimi',
      level: 7,
      experience: 120,
      agentKind: 'kimi',
    }],
    detectedAgents: [{
      kind: 'kimi',
      tier: 'T1',
      installed: true,
      status: 'installed',
      version: '1.0.0',
      path: '/usr/local/bin/kimi',
    }],
    units: [{
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'idle',
      missionId: null,
      power: 0,
      characterId: 'ch_kimi',
      online: true,
    }],
    tasks: [],
    missions: [],
  } satisfies Partial<WorldState>);
}

describe('stratix_mission_update · brief 四段编辑', () => {
  let dataDir: string;
  let store: CoreStore;
  let stopRuntime: () => void;
  let dispatch: jest.Mock<void, [HudCommand]>;
  let host: McpHost;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mission-brief-'));
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    dispatch = jest.fn((command: HudCommand) => emitCommand(command));
    host = createCoreMcpHost({ store, dispatch, dataDir });
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  /** 走完整协议路径（schema 门 + 信封）—— 错误码只看信封里的 error.code。 */
  async function call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<Envelope> {
    const server = createMcpServer({ host });
    const response = await server.handlePayload({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    return (response as { result: ToolCallResult }).result.structuredContent as Envelope;
  }

  async function createMission(brief: Record<string, string> = BASE_BRIEF): Promise<string> {
    // autoConfirm=false ⇒ 落成待指派的草稿（draft 相位可挂 mission_id 派单；
    //   pending 相位挂单会被相位机拒 —— 那道门与本单无关，不掺进来）。
    const created = await call('stratix_mission_create', {
      title: '归因报告（brief 编辑试验）',
      brief,
      autoConfirm: false,
    });
    expect(created.ok).toBe(true);
    const id = created.data?.mission_id;
    expect(id).toBeTruthy();
    return id as string;
  }

  async function assign(missionId: string, allowedPaths: readonly string[]): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: 'brief 编辑后的派单预检',
      workspace: {},
      allowedPaths: [...allowedPaths],
      verificationCommands: ['npm test'],
      mission_id: missionId,
    }, host);
  }

  it('钉一：四段可改，且是**部分更新**（没传的段一个字都不动）', async () => {
    const missionId = await createMission();
    const updated = await call('stratix_mission_update', {
      missionId,
      brief: { constraints: '纯报告零代码；allowed=reports/perf/ 与 reports/weak-model/；术语按 docs/UBIQUITOUS-LANGUAGE.md' },
    });

    expect(updated.ok).toBe(true);
    expect(updated.data?.updated_count).toBe(1);
    expect(updated.data?.updated?.[0]?.brief).toMatchObject({
      requirements: BASE_BRIEF.requirements,
      acceptance: BASE_BRIEF.acceptance,
      deliverables: BASE_BRIEF.deliverables,
      constraints: '纯报告零代码；allowed=reports/perf/ 与 reports/weak-model/；术语按 docs/UBIQUITOUS-LANGUAGE.md',
    });
  });

  it('钉二：改完 stratix_mission_status 读回得到**有效** brief', async () => {
    const missionId = await createMission();
    await call('stratix_mission_update', {
      missionId,
      brief: { deliverables: 'reports/perf/attribution-m1-20261216.md + reports/weak-model/perf-attribution-m1-20261216.md' },
    });

    const read = await call('stratix_mission_status', { missionId });
    expect(read.ok).toBe(true);
    expect(read.data?.mission?.brief?.deliverables).toBe(
      'reports/perf/attribution-m1-20261216.md + reports/weak-model/perf-attribution-m1-20261216.md',
    );
    // 没改的那几段仍然在（部分更新，不是整份替换）。
    expect(read.data?.mission?.brief?.requirements).toBe(BASE_BRIEF.requirements);
  });

  it('钉二之二：传空串 = 该段清空（读回时那一段消失）', async () => {
    const missionId = await createMission();
    await call('stratix_mission_update', { missionId, brief: { acceptance: '' } });

    const read = await call('stratix_mission_status', { missionId });
    expect(read.data?.mission?.brief?.acceptance).toBeUndefined();
    expect(read.data?.mission?.brief?.requirements).toBe(BASE_BRIEF.requirements);
  });

  it('钉三：派单预检判的是**改过之后**的 brief —— 改完能派', async () => {
    const missionId = await createMission({
      ...BASE_BRIEF,
      deliverables: 'reports/weak-model/x.md',
    });
    // 改之前：reports/weak-model 不在写范围里 ⇒ 照旧拒（既有拒单场景不因本单放宽）。
    await expect(assign(missionId, ['reports/perf'])).rejects.toBeInstanceOf(McpToolError);

    await call('stratix_mission_update', {
      missionId,
      brief: { deliverables: 'reports/perf/x.md' },
    });

    const result = await assign(missionId, ['reports/perf']);
    expect((result.structuredContent as { ok: boolean }).ok).toBe(true);
  });

  it('钉三之二：改后的 brief 里写语义路径没被覆盖 ⇒ 仍拒（零副作用）', async () => {
    const missionId = await createMission();
    await call('stratix_mission_update', {
      missionId,
      brief: { deliverables: 'reports/perf/x.md + reports/other/y.md' },
    });

    await expect(assign(missionId, ['reports/perf'])).rejects.toBeInstanceOf(McpToolError);
    expect(store.getState().tasks ?? []).toEqual([]);
  });

  it('钉四：终态不改写（mission_terminal）', async () => {
    const missionId = await createMission();
    const halted = await call('stratix_mission_halt', { missionId });
    expect(halted.ok).toBe(true);

    const updated = await call('stratix_mission_update', {
      missionId,
      brief: { requirements: '终态不许改' },
    });
    expect(updated.ok).toBe(false);
    expect(updated.error?.code).toBe('mission_terminal');
  });

  it('钉四之二：形状错拒收（brief 段不是字符串 / 三项都不给）', async () => {
    const missionId = await createMission();

    const badShape = await call('stratix_mission_update', {
      missionId,
      brief: { requirements: 42 },
    });
    expect(badShape.ok).toBe(false);
    expect(badShape.error?.code).toBe('invalid_arguments');

    const nothing = await call('stratix_mission_update', { missionId });
    expect(nothing.ok).toBe(false);
    expect(nothing.error?.code).toBe('invalid_arguments');
  });
});
