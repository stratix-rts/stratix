/**
 * 文件职责：`stratix_mission_cancel`（放弃出口）与 `stratix_mission_halt` 的**取消审计链**单测
 *   （task_1797480260230_14）—— 取消前先落审计检查点（来源 + 原因 + 时间戳 + 操作者）。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 取消是相位迁移，必须真的过一遍 core 状态机；
 *   2. 不动取消语义 —— 审计链是**追加**留痕：相位照旧 cancelled / remove 路径照旧零审计。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { missionCancelTool, missionHaltTool } from '../tools/mission';
import type { McpHost, ToolSpec } from '../types';

function makeMission(patch: Partial<MissionView> = {}): MissionView {
  return {
    id: 'mission_1',
    title: '审计链钉子',
    phase: 'running',
    unitIds: [],
    createdAt: 1000,
    ...patch,
  };
}

function makeStore(missions: MissionView[]): CoreStore {
  return createStore({
    characters: [],
    detectedAgents: [],
    units: [],
    missions,
    tasks: [],
  });
}

const checkpointNotes = (store: CoreStore): readonly string[] =>
  (store.getState().missions[0]?.checkpoints ?? []).map((item) => item.note);

async function call(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: Record<string, unknown> };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

describe('取消审计链 · MCP 取消入口先检查点后取消（task_1797480260230_14）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore([makeMission()]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  const makeHost = (): McpHost => createCoreMcpHost({ store, dispatch: emitCommand });

  it('stratix_mission_cancel 放弃出口：取消前落审计检查点（带 reason），任务落 cancelled', async () => {
    const host = makeHost();
    const data = await call(missionCancelTool, host, { mission_id: 'mission_1', reason: '复核没过不要了' });

    expect(data.abandoned).toBe(true);
    expect(store.getState().missions[0]?.phase).toBe('cancelled');

    // 审计链四要素：来源 / 原因 / 任务 / 操作者；原因是调用方带的。
    const notes = checkpointNotes(store);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain('取消（cancelled）：来源=mission-cancel');
    expect(notes[0]).toContain('原因=复核没过不要了');
    expect(notes[0]).toContain('任务=-');
    expect(notes[0]).toContain('操作者=driver');
  });

  it('stratix_mission_cancel 缺省 reason ⇒ 默认来源标注（不拒绝 —— 放弃出口不能因为没写原因就堵死）', async () => {
    const host = makeHost();
    const data = await call(missionCancelTool, host, { mission_id: 'mission_1' });

    expect(data.abandoned).toBe(true);
    expect(store.getState().missions[0]?.phase).toBe('cancelled');
    expect(checkpointNotes(store)[0]).toContain('原因=未提供原因（默认标注：调用方未携带）');
  });

  it('stratix_mission_cancel 撤掉路径（draft → remove）不写取消审计：名册里消失、零检查点', async () => {
    stopRuntime();
    store = makeStore([makeMission({ phase: 'draft' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHost();

    const data = await call(missionCancelTool, host, { mission_id: 'mission_1', reason: '建错了' });

    expect(data.removed).toBe(true);
    expect(store.getState().missions ?? []).toHaveLength(0);
  });

  it('stratix_mission_halt 带原因：检查点与回执 audit 同一份文案，任务落 cancelled', async () => {
    const host = makeHost();
    const data = await call(missionHaltTool, host, { mission_id: 'mission_1', reason: '卡住待人工' });

    expect(data.halted).toBe(true);
    expect(data.phase).toBe('cancelled');
    // 回执 audit 与检查点同源（口径只有一份）。
    expect(data.audit).toContain('取消（cancelled）：来源=mission-halt');
    expect(data.audit).toContain('原因=卡住待人工');
    const notes = checkpointNotes(store);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toBe(data.audit);
  });

  it('stratix_mission_halt 缺省原因 ⇒ 默认来源标注落检查点与回执', async () => {
    const host = makeHost();
    const data = await call(missionHaltTool, host, { mission_id: 'mission_1' });

    expect(data.halted).toBe(true);
    expect(data.audit).toContain('原因=未提供原因（默认标注：调用方未携带）');
    expect(checkpointNotes(store)[0]).toContain('来源=mission-halt');
  });

  it('先记后取消的次序铁律：终态任务上取消被拒时不留孤账（mission_terminal 在派发前挡住）', async () => {
    stopRuntime();
    store = makeStore([makeMission({ phase: 'cancelled' })]);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    const host = makeHost();

    await expect(missionHaltTool.handler({ mission_id: 'mission_1' }, host)).rejects.toMatchObject({
      code: 'mission_terminal',
    });
    // 命令一条都没发（终态拒绝在派发之前）⇒ 零检查点，账面干净。
    expect(checkpointNotes(store)).toHaveLength(0);
  });
});
