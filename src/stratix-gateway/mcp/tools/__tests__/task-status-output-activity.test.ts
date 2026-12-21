/**
 * 文件职责：**输出活动读面**的契约（@since task_1797857393388_25 · mission_1797857356161_36）——
 *   `stratix_task_status` 的 `output_activity` 段：派单方**机器可读**地知道
 *   「这条任务多久没产出」（上游静默挂起时信封尾部会冻结，而 idle 看门狗被 `api-request`
 *   这类会话事件喂活、15 分钟硬顶**从未触发** —— 上一轮 m33-R2 的现场）。
 *
 * 钉的四件事（= 交付合同 AC3）：
 *   ① 观测到 ⇒ 带 `last_output_at`（毫秒时间戳）；
 *   ② 没观测到 ⇒ **null**（未知）—— 绝不拿 0 / 当前时刻冒充「对过账」；
 *   ③ 读口缺席（stdio 等宿主）⇒ null（行为逐字不变）；
 *   ④ 输出冻结可见：台账观测一次后时钟前进，读数不动 ⇒ 冻结时长可算。
 *
 * 夹具：真台账（service/task-output-activity.ts）+ 真 host（createCoreMcpHost）+ 真工具 handler
 *   + 真世界态（store.setState 注入一条 running 任务）—— 不 mock 工具层。
 * 禁止事项：不调真 CLI、不碰运行实例；不写盘（读面是纯内存读口）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { createStore, type CoreStore } from '../../../../core/store';
import type { CharacterTask } from '../../../../core/types';
import { destroyDatabase, initializeDatabase } from '../../../../stratix-database';

import { createCoreMcpHost } from '../../context';
import type { McpHost } from '../../types';
import { createTaskOutputActivityLedger } from '../../../service/task-output-activity';

import { taskStatusTool } from '../task';

const T0 = 1_700_000_000_000;
const SYSTEM_TMP_ROOT = '/tmp';
const TASK_ID = 'task_output_activity_probe';

interface ToolEnvelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message?: string };
}

interface OutputActivityView {
  readonly last_output_at: number;
}

/** 工具 handler 的回执（envelope）；工具抛错时由调用方兜住。 */
async function callStatus(host: McpHost, args: Record<string, unknown>): Promise<ToolEnvelope> {
  try {
    const result = (await taskStatusTool.handler(args, host)) as {
      structuredContent?: ToolEnvelope;
    };
    return result.structuredContent ?? { ok: false };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'unknown';
    return { ok: false, error: { code } };
  }
}

/** 跑一次 status 并取回 data（失败即抛 —— 读面契约不该靠「回执看着像成功」蒙混）。 */
async function statusData(host: McpHost, taskId: string): Promise<Record<string, unknown>> {
  const envelope = await callStatus(host, { task_id: taskId });
  expect(envelope.ok).toBe(true);
  expect(envelope.data).toBeDefined();
  return envelope.data as Record<string, unknown>;
}

describe('stratix_task_status · output_activity 读面（task_1797857393388_25）', () => {
  let root: string;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-output-activity-'));
    await initializeDatabase({ dataDir: root });
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** 世界态里放一条 running 任务（status 工具的优先读面）。 */
  function makeStore(): CoreStore {
    const store = createStore();
    const task: CharacterTask = {
      id: TASK_ID,
      characterId: 'ch_probe',
      prompt: '输出活动读面探针',
      status: 'running',
      createdAt: T0,
      startedAt: T0 + 1_000,
      endedAt: null,
      output: '',
    };
    store.setState((state) => ({ ...state, tasks: [task] }));
    return store;
  }

  it('① 观测到 ⇒ 带 last_output_at（毫秒时间戳）', async () => {
    let clock = T0 + 60_000;
    const ledger = createTaskOutputActivityLedger({ now: () => clock });
    ledger.observe({ id: TASK_ID, status: 'running', output: '还在吐字' });

    const host = createCoreMcpHost({
      store: makeStore(),
      taskOutputActivity: (taskId: string) => ledger.read(taskId),
    });
    const data = await statusData(host, TASK_ID);

    expect(data.output_activity).toEqual({ last_output_at: clock });
    const view = data.output_activity as OutputActivityView;
    expect(typeof view.last_output_at).toBe('number');
    expect(view.last_output_at).toBe(T0 + 60_000);
  });

  it('② 没观测到 ⇒ null（未知，不假装对过账）', async () => {
    const ledger = createTaskOutputActivityLedger({ now: () => T0 });
    const host = createCoreMcpHost({
      store: makeStore(),
      taskOutputActivity: (taskId: string) => ledger.read(taskId),
    });
    const data = await statusData(host, TASK_ID);

    // 键恒在，值为 null —— 消费方 `=== null` 即「不知道」，不用判 undefined。
    expect('output_activity' in data).toBe(true);
    expect(data.output_activity).toBeNull();
  });

  it('③ 读口缺席（stdio 等宿主）⇒ null（行为逐字不变）', async () => {
    const host = createCoreMcpHost({ store: makeStore() });
    const data = await statusData(host, TASK_ID);

    expect('output_activity' in data).toBe(true);
    expect(data.output_activity).toBeNull();
  });

  it('④ 输出冻结可见：观测一次后时钟前进，读数不动 ⇒ 冻结时长可算', async () => {
    let clock = T0 + 120_000;
    const ledger = createTaskOutputActivityLedger({ now: () => clock });
    ledger.observe({ id: TASK_ID, status: 'running', output: '最后一点产出' });

    const host = createCoreMcpHost({
      store: makeStore(),
      taskOutputActivity: (taskId: string) => ledger.read(taskId),
    });

    const before = await statusData(host, TASK_ID);
    expect(before.output_activity).toEqual({ last_output_at: T0 + 120_000 });

    // 上游静默挂起 38 分钟（m33-R2 的现场）：没有新的观测 ⇒ 读数不动。
    clock = T0 + 120_000 + 38 * 60_000;
    const during = await statusData(host, TASK_ID);
    const frozen = during.output_activity as OutputActivityView;
    expect(frozen.last_output_at).toBe(T0 + 120_000);
    expect(clock - frozen.last_output_at).toBe(38 * 60_000);
  });
});
