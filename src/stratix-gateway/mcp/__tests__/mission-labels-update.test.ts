/**
 * 文件职责：编组任务标签与批量优先级的 MCP 单测 —— **测试三钉**：
 *   ① 建单带 labels → stratix_mission_status 读回一致；
 *   ② stratix_mission_update 批量改多单 priority 生效（读回 + 就绪队列排序真的变了）；
 *   ③ 非法标签（词表外 / 命名空间错）拒收，且整批不落盘。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真落盘的标签词表与元数据账本（临时目录）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 建任务必须真的过一遍 core 状态机（否则测的是「回执长得对」）；
 *   2. 不打桩落盘 —— 「拒绝时账本一个字不改」只有真文件验得住；
 *   3. 不断言「没抛」—— 每类失败都断言信封里的 error.code。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createNodeLabelStore } from '../../../app/services/persistence/label-store';
import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { createMcpServer } from '../server';
import type { McpHost, ToolCallResult } from '../types';

interface Envelope {
  readonly ok: boolean;
  readonly data?: {
    mission_id?: string;
    title?: string;
    phase?: string;
    priority?: string;
    labels?: string[];
    updated_count?: number;
    updated?: MissionData[];
    mission?: MissionData;
    missions?: { returned: number; total: number; truncated: boolean; items: MissionData[] };
    items?: MissionData[];
  };
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly hint?: string;
    readonly details?: Record<string, unknown>;
  };
}

interface MissionData {
  id: string;
  title: string;
  phase: string;
  priority: string;
  labels: string[];
}

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
      { id: 'ch_codex', name: 'Codex', persona: '你是 Codex', level: 5, experience: 40, agentKind: 'codex' },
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
      {
        id: 'unit_codex',
        name: 'Codex',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_codex',
        online: true,
      },
    ],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

describe('MCP 工具面 · 编组任务标签与批量优先级', () => {
  let dataDir: string;
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mission-labels-'));
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeHost = (): McpHost =>
    createCoreMcpHost({
      store,
      dispatch: emitCommand,
      dataDir,
      labelStore: createNodeLabelStore({ dataDir }),
    });

  /** 走完整协议路径（schema 门 + 信封 + isError）—— 错误码只看信封里的 error.code。 */
  async function call(
    host: McpHost,
    name: string,
    args: Record<string, unknown>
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

  const create = (host: McpHost, args: Record<string, unknown>): Promise<Envelope> =>
    call(host, 'stratix_mission_create', args);
  const status = (host: McpHost, args: Record<string, unknown>): Promise<Envelope> =>
    call(host, 'stratix_mission_status', args);
  const update = (host: McpHost, args: Record<string, unknown>): Promise<Envelope> =>
    call(host, 'stratix_mission_update', args);

  it('钉一：建单带 labels → status 读回一致（同一份清单，不洗白、不缺席）', async () => {
    const host = makeHost();
    const created = await create(host, {
      title: '标签聚合试验',
      units: ['unit_kimi'],
      labels: ['kind:feature', 'domain:mcp'],
    });
    expect(created.ok).toBe(true);
    expect(created.data?.labels).toEqual(['kind:feature', 'domain:mcp']);

    const read = await status(host, { mission_id: created.data?.mission_id });
    expect(read.ok).toBe(true);
    expect(read.data?.mission?.labels).toEqual(['kind:feature', 'domain:mcp']);

    // 列表模式同一口径。
    const list = await status(host, {});
    expect(list.data?.missions?.items[0].labels).toEqual(['kind:feature', 'domain:mcp']);
  });

  it('钉二：stratix_mission_update 批量改多单 priority 生效（读回 + 就绪队列排序真的变了）', async () => {
    const host = makeHost();
    const first = await create(host, { title: '批量甲', units: ['unit_kimi'], auto_confirm: false });
    const second = await create(host, { title: '批量乙', units: ['unit_codex'], auto_confirm: false });
    const third = await create(host, { title: '批量丙', units: ['unit_kimi'], auto_confirm: false });
    const firstId = first.data!.mission_id!;
    const secondId = second.data!.mission_id!;
    const thirdId = third.data!.mission_id!;

    // 改之前：三条都是缺省 P2，就绪队列按创建时间排（丙最后）。
    const before = await call(host, 'stratix_mission_ready', {});
    expect(before.data?.items?.map((item) => item.id)).toEqual([firstId, secondId, thirdId]);

    const updated = await update(host, {
      mission_ids: [thirdId, firstId],
      priority: 'P0',
    });
    expect(updated.ok).toBe(true);
    expect(updated.data?.updated_count).toBe(2);
    expect(updated.data?.updated?.map((item) => item.id)).toEqual([thirdId, firstId]);
    expect(updated.data?.updated?.every((item) => item.priority === 'P0')).toBe(true);

    // 读回一致：两条都是 P0，没改的那条仍是 P2。
    expect((await status(host, { mission_id: thirdId })).data?.mission?.priority).toBe('P0');
    expect((await status(host, { mission_id: firstId })).data?.mission?.priority).toBe('P0');
    expect((await status(host, { mission_id: secondId })).data?.mission?.priority).toBe('P2');

    // 生效的另一半：就绪队列的排序真的按新优先级变了 —— 两条 P0（甲、丙）排到 P2 的乙前面；
    // 两条 P0 之间按创建时间（甲更早）。改之前乙在丙前面。
    const after = await call(host, 'stratix_mission_ready', {});
    expect(after.data?.items?.map((item) => item.id)).toEqual([firstId, thirdId, secondId]);
    expect(after.data?.items?.map((item) => item.priority)).toEqual(['P0', 'P0', 'P2']);
  });

  it('钉三：非法标签（词表外 / 命名空间错）拒收，且整批不落盘', async () => {
    const host = makeHost();
    const created = await create(host, { title: '非法标签试验', units: ['unit_kimi'], auto_confirm: false });
    const missionId = created.data!.mission_id!;

    const unknownLabel = await update(host, { mission_ids: [missionId], labels: ['kind:does-not-exist'] });
    expect(unknownLabel.ok).toBe(false);
    expect(unknownLabel.error?.code).toBe('unknown_label');

    const wrongNamespace = await update(host, { mission_ids: [missionId], labels: ['bogus:thing'] });
    expect(wrongNamespace.ok).toBe(false);
    expect(wrongNamespace.error?.code).toBe('unknown_label');

    // 被拒的两批都没落盘：标签仍是空的，优先级仍是缺省 P2。
    const read = await status(host, { mission_id: missionId });
    expect(read.data?.mission?.labels).toEqual([]);
    expect(read.data?.mission?.priority).toBe('P2');
  });

  it('建单带词表外标签 ⇒ unknown_label，且一条编组任务都不建（零副作用）', async () => {
    const host = makeHost();
    const rejected = await create(host, {
      title: '不该建成的单',
      units: ['unit_kimi'],
      labels: ['kind:does-not-exist'],
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('unknown_label');

    const list = await status(host, {});
    expect(list.data?.missions?.total).toBe(0);
  });

  it('批量里有一条不在名册 ⇒ 整批拒收（mission_not_found），已改的那条也不落盘', async () => {
    const host = makeHost();
    const created = await create(host, { title: '原子性试验', units: ['unit_kimi'], auto_confirm: false });
    const missionId = created.data!.mission_id!;

    const rejected = await update(host, {
      mission_ids: [missionId, 'mission_not_exists_1'],
      priority: 'P0',
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('mission_not_found');
    expect((await status(host, { mission_id: missionId })).data?.mission?.priority).toBe('P2');
  });

  it('两个字段都不给 ⇒ invalid_arguments（没有要改的东西不改）', async () => {
    const host = makeHost();
    const created = await create(host, { title: '空改试验', units: ['unit_kimi'], auto_confirm: false });
    const rejected = await update(host, { mission_ids: [created.data!.mission_id!] });
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('invalid_arguments');
  });

  it('非法 priority ⇒ invalid_arguments（复用既有信封错误码口径）', async () => {
    const host = makeHost();
    const created = await create(host, { title: '优先级试验', units: ['unit_kimi'], auto_confirm: false });
    const rejected = await update(host, {
      mission_ids: [created.data!.mission_id!],
      priority: 'P9',
    });
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('invalid_arguments');
  });

  it('收尾（done）的编组任务不改写 ⇒ mission_terminal', async () => {
    const host = makeHost();
    const created = await create(host, { title: '终态试验', units: ['unit_kimi'] });
    const missionId = created.data!.mission_id!;
    // 直接把名册里那条推成 done（core 侧走正常收尾链路太重，这里只验工具的守门口径）。
    store.setState((state) => ({
      ...state,
      missions: (state.missions ?? []).map((mission) =>
        mission.id === missionId ? { ...mission, phase: 'done' as const } : mission
      ),
    }));
    const rejected = await update(host, { mission_ids: [missionId], priority: 'P0' });
    expect(rejected.ok).toBe(false);
    expect(rejected.error?.code).toBe('mission_terminal');
  });
});
