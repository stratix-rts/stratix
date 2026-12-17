import { emitCommand } from '../../../../core/bus';
import { DEFAULT_WIRING_SCOPE_PATHS } from '../../../../core/dispatch';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type { HudCommand, WorldState } from '../../../../core/types';
import { createCoreMcpHost } from '../../context';
import type { McpHost, ToolCallResult } from '../../types';
import { taskAssignTool } from '../task';

function makeStore(): CoreStore {
  return createStore({
    characters: [{
      id: 'ch_kimi',
      name: 'Kimi',
      persona: '只读调研与交付实现',
      level: 6,
      experience: 0,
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

describe('taskAssignTool 空交付合同', () => {
  let store: CoreStore;
  let stopRuntime: () => void;
  let host: McpHost;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    host = createCoreMcpHost({
      store,
      dispatch: (command: HudCommand) => emitCommand(command),
    });
  });

  afterEach(() => stopRuntime());

  async function assign(allowEmptyDelivery?: boolean): Promise<ToolCallResult> {
    return taskAssignTool.handler({
      character: 'ch_kimi',
      prompt: '只读调研，不修改仓库',
      workspace: {},
      allowedPaths: ['reports'],
      verificationCommands: ['npm test'],
      ...(allowEmptyDelivery !== undefined ? { allowEmptyDelivery } : {}),
    }, host);
  }

  it('schema 与落库合同缺省 false', async () => {
    const schema = taskAssignTool.inputSchema.properties?.allowEmptyDelivery;
    expect(schema).toMatchObject({ type: 'boolean', default: false });

    const result = await assign();
    const envelope = result.structuredContent as { data: { task_id: string } };
    const task = (store.getState().tasks ?? []).find((item) => item.id === envelope.data.task_id);
    expect(task?.workspace?.delivery?.allowEmptyDelivery ?? false).toBe(false);
    expect(task?.workspace?.delivery).toEqual({
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      allowedPaths: ['reports', ...DEFAULT_WIRING_SCOPE_PATHS],
      forbiddenPaths: [],
      verificationCommands: ['npm test'],
    });
  });

  it('只读调研可显式声明 true，归一化与落库不丢开关', async () => {
    const result = await assign(true);
    const envelope = result.structuredContent as { data: { task_id: string } };
    const task = (store.getState().tasks ?? []).find((item) => item.id === envelope.data.task_id);
    expect(task?.workspace?.delivery).toMatchObject({
      // 生效写范围 = 显式条目 + 组合根接线缺省条目（@since task_1797513034002_65）。
      allowedPaths: ['reports', ...DEFAULT_WIRING_SCOPE_PATHS],
      verificationCommands: ['npm test'],
      allowEmptyDelivery: true,
    });
  });
});
