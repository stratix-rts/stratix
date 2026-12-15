/**
 * 文件职责：assign 缺省 timeout_ms=600s 的**误杀防御**（task_1797313713300_6，方案 b+c 组合）——
 *   ① 受理回执：未显式传 timeout_ms 时带 timeout_default_warning（文案逐字钉住，含建议值 1800000）；
 *   ② 显式传值（含 600000 本身）零警告 —— 回执形状与旧版逐字不变（连键都不带）；
 *   ③ stratix_task_status 任务详情与受理回执同一结论（任务快照缺 timeoutMs 才说）；
 *   ④ 幂等重放：重放记录不带 timeoutMs 时警告照带；带 timeoutMs 时零警告；
 *   ⑤ 契约文案三方一致：description 两处与 schema description 同一口径，schema default
 *      仍指 DEFAULT_TASK_TIMEOUT_MS（本单不改数值 —— 取舍与证据见交付报告）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）——
 *   不打桩 core（派单必须真的过一遍 core 状态机，与 task.test.ts 同一夹具纪律）。
 * 禁止事项：不 mock core；既有测试不删不 skip；门禁不放宽。
 */

import { emitCommand } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import { DEFAULT_TASK_TIMEOUT_MS } from '../../../../core/types';
import type { PersistedTaskRecord } from '../../../../app/services/persistence/task-record-dao';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../../context';
import { assertToolInputMatchesSchema } from '../../validation';
import { taskAssignTool, taskStatusTool } from '../task';
import type { McpHost } from '../../types';

/** 警告文案逐字钉住（含建议值 1800000）—— 与 task.ts 的 TIMEOUT_DEFAULT_WARNING 同源对照。 */
const EXPECTED_WARNING =
  '本任务未显式传 timeout_ms，将用 600000 缺省；沙箱真实任务建议显式传 1800000 或更高。';

interface AssignData {
  task_id: string;
  timeout_ms: number;
  timeout_default_warning?: string;
  idempotent_replay?: boolean;
}

function makeStore(): CoreStore {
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
    detectedAgents: [
      {
        kind: 'kimi',
        tier: 'T1',
        installed: true,
        status: 'installed',
        version: '1.0.0',
        path: '/usr/local/bin/kimi',
      },
    ],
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
    tasks: [],
    missions: [],
  });
}

async function callAssign(host: McpHost, args: Record<string, unknown> = {}): Promise<AssignData> {
  const result = await taskAssignTool.handler({
    character: 'ch_kimi',
    prompt: '超时缺省警觉单',
    workspace: {},
    allowedPaths: ['src'],
    verificationCommands: ['npm test'],
    ...args,
  }, host);
  const envelope = result.structuredContent as { ok: boolean; data: AssignData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

async function callStatus(host: McpHost, taskId: string): Promise<Record<string, unknown>> {
  const result = await taskStatusTool.handler({ task_id: taskId }, host);
  const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('assign 缺省 timeout 误杀防御：回执警告（方案 b）', () => {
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

  it('未显式传 timeout_ms：受理回执带 timeout_default_warning（逐字），任务快照仍不带 timeoutMs（行为不变）', async () => {
    const host = makeHost();
    const data = await callAssign(host, { prompt: '未传超时的单子' });

    expect(data.timeout_default_warning).toBe(EXPECTED_WARNING);
    expect(EXPECTED_WARNING).toContain('1800000');
    // 缺省回显仍按 ?? DEFAULT_TASK_TIMEOUT_MS 的既有口径（本单不改数值）。
    expect(data.timeout_ms).toBe(DEFAULT_TASK_TIMEOUT_MS);
    // core 快照的「未显式传」形状不变：任务上不出现 timeoutMs（app 层回落链路原样）。
    const task = (store.getState().tasks ?? []).find((item) => item.id === data.task_id);
    expect(task?.timeoutMs).toBeUndefined();
  });

  it('显式传 timeout_ms：零警告（含 600000 本身 —— 不把显式值误判成缺省）', async () => {
    const host = makeHost();

    const explicit600 = await callAssign(host, { prompt: '显式 600000', timeout_ms: 600_000 });
    expect('timeout_default_warning' in explicit600).toBe(false);
    expect(explicit600.timeout_ms).toBe(600_000);

    const explicit1800 = await callAssign(host, { prompt: '显式 1800000', timeout_ms: 1_800_000 });
    expect('timeout_default_warning' in explicit1800).toBe(false);
    expect(explicit1800.timeout_ms).toBe(1_800_000);
  });

  it('stratix_task_status 任务详情与受理回执同一结论：未显式传带警告，显式传零警告', async () => {
    const host = makeHost();

    const defaulted = await callAssign(host, { prompt: '详情缺省警告' });
    const statusDefaulted = await callStatus(host, defaulted.task_id);
    expect(statusDefaulted.timeout_default_warning).toBe(EXPECTED_WARNING);

    const explicit = await callAssign(host, { prompt: '详情显式零警告', timeout_ms: 600_000 });
    const statusExplicit = await callStatus(host, explicit.task_id);
    expect('timeout_default_warning' in statusExplicit).toBe(false);
  });

  it('幂等重放：重放记录不带 timeoutMs 时警告照带；带 timeoutMs 时零警告', async () => {
    const baseRecord: PersistedTaskRecord = {
      id: 'task_replay_default',
      characterId: 'ch_kimi',
      prompt: '幂等重放的缺省警告',
      status: 'queued',
      output: '',
      createdAt: Date.now(),
      startedAt: null,
      endedAt: null,
      idempotencyKey: 'replay-default-key',
    };
    const withTimeout: PersistedTaskRecord = {
      ...baseRecord,
      id: 'task_replay_explicit',
      timeoutMs: 600_000,
      idempotencyKey: 'replay-explicit-key',
    };
    const seen = new Map<string, PersistedTaskRecord>([
      ['replay-default-key', baseRecord],
      ['replay-explicit-key', withTimeout],
    ]);
    const host = makeHost({
      findTaskByIdempotencyKey: async (key: string) => seen.get(key) ?? null,
    });

    const replayDefault = await callAssign(host, { prompt: '重放缺省', idempotency_key: 'replay-default-key' });
    expect(replayDefault.idempotent_replay).toBe(true);
    expect(replayDefault.timeout_default_warning).toBe(EXPECTED_WARNING);

    const replayExplicit = await callAssign(host, { prompt: '重放显式', idempotency_key: 'replay-explicit-key' });
    expect(replayExplicit.idempotent_replay).toBe(true);
    expect('timeout_default_warning' in replayExplicit).toBe(false);
  });
});

describe('assign 超时契约文案三方一致（方案 c）', () => {
  it('description 两处与 schema description 同一口径；schema default 仍指 DEFAULT_TASK_TIMEOUT_MS', () => {
    const ADVICE = '沙箱真实任务请显式传 ≥1800000，否则大概率超时误杀';

    expect(taskAssignTool.description).toContain(`缺省 600000（⚠ ${ADVICE}）`);
    expect(taskAssignTool.description).toContain('timeout_default_warning');
    expect(taskAssignTool.description).toContain('显式传值时零警告');

    const schema = taskAssignTool.inputSchema.properties?.timeout_ms as Record<string, unknown>;
    expect(schema.default).toBe(DEFAULT_TASK_TIMEOUT_MS);
    expect(schema.maximum).toBe(3_600_000);
    expect(String(schema.description)).toContain(`缺省 600000（⚠ ${ADVICE}）`);

    // 合同自洽：schema 门对显式 600000 照旧放行（文案改动不收紧、也不放宽既有校验）。
    expect(() =>
      assertToolInputMatchesSchema(taskAssignTool, {
        character: 'ch_kimi',
        prompt: 'schema 门放行',
        workspace: {},
        allowedPaths: ['src'],
        verificationCommands: ['npm test'],
        timeout_ms: 600_000,
      }),
    ).not.toThrow();
  });
});
