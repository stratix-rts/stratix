import type { AtlasCopilotStatusResult } from '../../../core/project/atlas-copilot';
import { createStore } from '../../../core/store';

import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../copilot';
import { atlasDispatchStatusTool, atlasDispatchTool } from '../tools/atlas';
import type { AtlasMcpHost, McpHost } from '../types';

const RESULT: AtlasCopilotStatusResult = {
  kind: 'dispatched',
  requestId: 'atlas_copilot_ordered',
  done: false,
  reply: 'Atlas 全局回复（执行中）\n- Alpha（排队中）\n- Beta（已阻断）：等待前序任务 completed 后派单',
  segments: [],
};

function harness(): {
  readonly host: McpHost;
  readonly dispatch: jest.MockedFunction<AtlasMcpHost['dispatch']>;
  readonly dispatchStatus: jest.MockedFunction<AtlasMcpHost['dispatchStatus']>;
} {
  const store = createStore();
  const dispatch = jest.fn(async (_input: Parameters<AtlasMcpHost['dispatch']>[0]) => RESULT);
  const dispatchStatus = jest.fn((_requestId: string) => RESULT);
  return {
    dispatch,
    dispatchStatus,
    host: {
      getWorldState: store.getState,
      dispatchCommand: () => undefined,
      atlas: {
        projection: { snapshot: async () => { throw new Error('not used'); } },
        dispatch,
        dispatchStatus,
        moveAgent: async () => { throw new Error('not used'); },
        startJointDebug: async () => { throw new Error('not used'); },
        advanceJointDebug: async () => null,
        getJointDebug: () => null,
        listJointDebug: () => [],
        runIntegration: async () => { throw new Error('not used'); },
      },
    },
  };
}

describe('Atlas MCP 有序派单工具', () => {
  it('把 snake_case 结构化段原样映射到共享执行器，并保留全局回复', async () => {
    const h = harness();
    const result = await atlasDispatchTool.handler({ segments: [
      { instance_id: 'wsp_a', character_id: 'agent-a', prompt: '先产出接口' },
      { instance_id: 'wsp_b', character_id: 'agent-b', prompt: '再消费接口', contract_path: 'api.ts' },
    ] }, h.host);
    expect(h.dispatch).toHaveBeenCalledWith({ segments: [
      { instanceId: 'wsp_a', characterId: 'agent-a', prompt: '先产出接口' },
      { instanceId: 'wsp_b', characterId: 'agent-b', prompt: '再消费接口', contractPath: 'api.ts' },
    ] });
    expect(result.structuredContent).toMatchObject({
      ok: true,
      data: { requestId: RESULT.requestId, reply: RESULT.reply },
    });

    const status = await atlasDispatchStatusTool.handler({
      request_id: RESULT.requestId,
    }, h.host);
    expect(h.dispatchStatus).toHaveBeenCalledWith(RESULT.requestId);
    expect(status.structuredContent).toMatchObject({ ok: true, data: RESULT });
  });

  it('常驻副驾白名单包含同一组启动/推进工具', () => {
    expect(ATLAS_COPILOT_MCP_TOOL_NAMES).toEqual(expect.arrayContaining([
      'stratix_atlas_dispatch', 'stratix_atlas_dispatch_status',
    ]));
  });
});
