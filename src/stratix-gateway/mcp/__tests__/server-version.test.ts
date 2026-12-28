/**
 * 文件职责：MCP 服务端版本发现（@since task_1797448002857_5）的守卫测试 ——
 *   构建指纹判定、world_snapshot 的 server 段投影（挂 / 不挂端口两种形态）、
 *   注册表件数与「结果面唯一性」三件只读工具不被扩编。
 * 输入：纯函数直调 + 构造好的最小 WorldState（经 McpHost 注入）。
 * 输出：jest 断言。
 * 禁止事项：不落任何状态 —— 全部用例只读；不在此刻新增工具（tools/list 七十八件是契约）。
 */

import type { WorldState } from '../../../core/types';
import { buildToolRegistry } from '../registry';
import { DEFAULT_MCP_TOOLS } from '../server';
import { resolveBuildId } from '../server-version';
import { worldSnapshotTool } from '../tools/world';
import type { McpHost } from '../types';

function makeState(): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
  };
}

function makeHost(state: WorldState, identity?: McpHost['serverIdentity']): McpHost {
  return {
    getWorldState: () => state,
    dispatchCommand: () => {
      throw new Error('只读工具不该投递命令');
    },
    ...(identity ? { serverIdentity: identity } : {}),
  };
}

interface SnapshotData {
  taken_at: number;
  totals?: Record<string, number>;
  server?: { build: string; started_at: number; tool_count: number };
}

async function callSnapshot(host: McpHost): Promise<SnapshotData> {
  const result = await worldSnapshotTool.handler({}, host);
  const envelope = result.structuredContent as { ok: boolean; data: SnapshotData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('resolveBuildId（构建指纹判定）', () => {
  it('STRATIX_BUILD_ID 注入优先：给了注入值就逐字跟随（A / B 两个指纹都验）', () => {
    expect(resolveBuildId({ STRATIX_BUILD_ID: 'ci-20261217-a' }, 'df1069a9')).toBe('ci-20261217-a');
    expect(resolveBuildId({ STRATIX_BUILD_ID: 'ci-20261217-b' }, 'df1069a9')).toBe('ci-20261217-b');
  });

  it('没注入 ⇒ 回 git commit；注入为空白串不算值（同样回 commit）', () => {
    expect(resolveBuildId({}, 'df1069a9')).toBe('df1069a9');
    expect(resolveBuildId({ STRATIX_BUILD_ID: '   ' }, 'df1069a9')).toBe('df1069a9');
  });

  it('注入与 commit 都没有 ⇒ null（不编造指纹）', () => {
    expect(resolveBuildId({}, null)).toBeNull();
  });
});

describe('world_snapshot 的 server 段（挂 / 不挂端口）', () => {
  it('挂了端口 ⇒ 回执带 server 段三键；buildId 为 null 时兜 unknown（不丢字段）', async () => {
    const data = await callSnapshot(
      makeHost(makeState(), () => ({ buildId: null, startedAt: 1754000000000, toolCount: 79 })),
    );
    expect(data.server).toEqual({ build: 'unknown', started_at: 1754000000000, tool_count: 79 });
  });

  it('挂了端口且注入指纹 ⇒ build 逐字回注入值；tool_count 与注册表一致', async () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const data = await callSnapshot(
      makeHost(makeState(), () => ({
        buildId: 'ci-20261217-a',
        startedAt: 1754000000000,
        toolCount: registry.size,
      })),
    );
    expect(data.server).toEqual({ build: 'ci-20261217-a', started_at: 1754000000000, tool_count: registry.size });
  });

  it('没挂端口 ⇒ 回执不发 server 键（形状与此前逐字一致）', async () => {
    const data = await callSnapshot(makeHost(makeState()));
    expect('server' in data).toBe(false);
  });

  it('server 段三键在 compact 投影后全部存活（三字段全非 null 兜底）', async () => {
    const host = makeHost(makeState(), () => ({ buildId: null, startedAt: 1754000000000, toolCount: 79 }));
    const result = await worldSnapshotTool.handler({}, host);
    // server.ts 的 tools/call 路径对非 debug 调用统一走 compactToolResult。
    const { compactToolResult } = jest.requireActual('../compact') as typeof import('../compact');
    const compacted = compactToolResult(result);
    const envelope = compacted.structuredContent as { ok: boolean; data: SnapshotData };
    expect(envelope.data.server).toEqual({ build: 'unknown', started_at: 1754000000000, tool_count: 79 });
  });
});

describe('版本面事实（注册表 / 结果面唯一性）', () => {
  it('toolCount 的取值来源恒等注册表件数（九十四件：83 件逐动作工具 + S2a 四域工具 + S2b 七域工具）', () => {
  it('toolCount 的取值来源恒等注册表件数（九十四件：83 件逐动作工具 + 11 件域工具）', () => {
    expect(buildToolRegistry(DEFAULT_MCP_TOOLS).size).toBe(94);
  });

  it('结果面唯一：result 动词只有 stratix_task_result 一件；list / wait 各就各位', () => {
    const registry = buildToolRegistry(DEFAULT_MCP_TOOLS);
    const names = registry.listTools().map((tool) => tool.name);
    expect(registry.getTool('stratix_task_result')?.verb).toBe('result');
    expect(registry.getTool('stratix_task_list')?.verb).toBe('list');
    expect(registry.getTool('stratix_task_wait')?.verb).toBe('wait');
    expect(registry.listTools().filter((tool) => tool.verb === 'result')).toHaveLength(1);
    // 不许出现第二个「读一条任务结果」面工具（如 stratix_task_read 之类的名字）。
    expect(names).not.toContain('stratix_task_read');
    expect(names.filter((name) => name.startsWith('stratix_task_result'))).toEqual(['stratix_task_result']);
    expect(registry.listTools()).toHaveLength(94);
    // S2a 域工具的 verb 是整张 action 清单（如 'enqueue/assign/…/result/…'），不是单词动词 ——
    //   「result 动词只有一件」的口径不被域工具稀释（task_1798433676158_24）；S2b 七件同此（task_1798435694482_36）。
    expect(registry.getTool('stratix_task')?.verb).not.toBe('result');
  });
});
