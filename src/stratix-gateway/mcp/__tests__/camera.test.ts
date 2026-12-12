/**
 * 文件职责：相机四件（`stratix_camera_enter_overview` / `_exit_overview` / `_center` /
 *   `_focus_unit`）的单测 —— 命令投递、世界通道上的同名事件、坐标钳制、名册守门。
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ 真实总线（emitCommand / onWorldEvent）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 相机命令的价值恰恰在于「core 真的把同名事件转到了世界通道」，
 *      打桩就只剩「回执长得对」；
 *   2. 不在测试里造第二份镜头状态 —— 断言只看命令与事件，不看任何相机位姿字段
 *      （WorldState 里本来就没有相机字段）。
 */

import { emitCommand, onWorldEvent, type Unsubscribe } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { WorldState, WorldEvent } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import {
  cameraCenterTool,
  cameraEnterOverviewTool,
  cameraExitOverviewTool,
  cameraFocusUnitTool,
} from '../tools/camera';
import type { McpHost, ToolSpec } from '../types';

function makeStore(overrides: Partial<WorldState> = {}): CoreStore {
  return createStore({
    characters: [],
    detectedAgents: [],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        online: true,
      },
    ],
    missions: [],
    tasks: [],
    ...overrides,
  });
}

interface CameraData {
  command: string;
  dispatched: boolean;
  view?: string;
  requested?: { x: number; y: number };
  center?: { x: number; y: number };
  clamped?: boolean;
  unit_id?: string;
  unit?: { id: string; name: string; status: string };
  note: string;
}

async function call(
  tool: ToolSpec,
  host: McpHost,
  args: Record<string, unknown>
): Promise<CameraData> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: CameraData };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

describe('相机四条（mission_1796679285548_11）：派发 core 既有命令，世界通道收到同名事件', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let events: WorldEvent[];
  let unsubscribe: Unsubscribe;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    events = [];
    unsubscribe = onWorldEvent((event) => {
      events.push(event);
    });
  });

  afterEach(() => {
    unsubscribe();
    stopRuntime();
  });

  const makeHost = (): McpHost => createCoreMcpHost({ store, dispatch: emitCommand });

  it('进总览：派 camera.overview，世界通道收到同名事件（core 只转发、world 层落位）', async () => {
    const host = makeHost();
    const data = await call(cameraEnterOverviewTool, host, {});

    expect(data.command).toBe('camera.overview');
    expect(data.view).toBe('overview');
    expect(data.dispatched).toBe(true);
    // 回执如实说「已投递」，不说「镜头已对过去」—— 相机位姿不在 WorldState 里。
    expect(data.note).toContain('命令已投递');
    expect(events).toContainEqual({ type: 'camera.overview' });
  });

  it('退出总览：派 camera.exit-overview，世界通道收到同名事件', async () => {
    const host = makeHost();
    const data = await call(cameraExitOverviewTool, host, {});

    expect(data.command).toBe('camera.exit-overview');
    expect(data.view).toBe('battlefield');
    expect(events).toContainEqual({ type: 'camera.exit-overview' });
  });

  it('对中：派 camera.center，世界坐标超界时由 core 钳回世界边界（回执报钳制后的落点）', async () => {
    const host = makeHost();
    const data = await call(cameraCenterTool, host, { x: 1200, y: 800 });

    expect(data.requested).toEqual({ x: 1200, y: 800 });
    expect(data.center).toEqual({ x: 1200, y: 800 });
    expect(data.clamped).toBe(false);
    expect(events).toContainEqual({ type: 'camera.center', x: 1200, y: 800 });

    // 超界：core 用 clampWorldPoint 钳进世界边界（0..3200 × 0..2400），事件带的是钳制后的点。
    const clamped = await call(cameraCenterTool, host, { x: 99999, y: -50 });
    expect(clamped.center).toEqual({ x: 3200, y: 0 });
    expect(clamped.clamped).toBe(true);
    expect(events).toContainEqual({ type: 'camera.center', x: 3200, y: 0 });
  });

  it('聚焦单位：派 unit.focus，世界通道收到同名事件（单位不存在就拒收，不派命令）', async () => {
    const host = makeHost();
    const data = await call(cameraFocusUnitTool, host, { unit_id: 'unit_kimi' });

    expect(data.command).toBe('unit.focus');
    expect(data.unit_id).toBe('unit_kimi');
    expect(data.unit).toMatchObject({ id: 'unit_kimi', name: 'Kimi' });
    expect(events).toContainEqual({ type: 'unit.focus', unitId: 'unit_kimi' });

    // 名册里没有的单位：拒收（invalid_arguments），一条命令都不发。
    const before = events.length;
    await expect(
      cameraFocusUnitTool.handler({ unit_id: 'unit_ghost' }, host)
    ).rejects.toBeInstanceOf(McpToolError);
    expect(events.length).toBe(before);
  });

  it('入参形状不对：x / y 缺失或不是数字 → invalid_arguments（零命令）', async () => {
    const host = makeHost();
    const before = events.length;

    await expect(cameraCenterTool.handler({ x: 1 }, host)).rejects.toThrow(/参数 y 缺失/);
    await expect(cameraCenterTool.handler({ x: '1', y: 2 }, host)).rejects.toThrow(/参数 x 必须是有限数字/);
    await expect(cameraFocusUnitTool.handler({}, host)).rejects.toThrow(/参数 unit_id 缺失/);
    expect(events.length).toBe(before);
  });

  it('schema 门：未声明的字段被拒（注册表统一门 —— 错拼的键不静默吞掉）', async () => {
    const host = makeHost();
    const registry = buildToolRegistry([cameraCenterTool]);
    const tool = registry.getTool('stratix_camera_center');
    expect(tool).toBeDefined();

    await expect(
      tool?.handler({ x: 1, y: 2, zoom: 3 }, host)
    ).rejects.toThrow(/参数 zoom 不是已知字段/);
  });
});
