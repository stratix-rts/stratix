/**
 * 文件职责：`stratix_world_snapshot` 的单测 —— 摘要形状、过滤、截断标记、非法入参。
 * 输入：构造好的 WorldState 快照（通过 McpHost 注入）。
 * 输出：jest 断言。
 * 禁止事项：不落任何状态 —— 本工具只读，用例只验证"读出来的东西长什么样"。
 */

import type { Notice, WorldState } from '../../../core/types';
import { McpToolError } from '../envelope';
import { worldSnapshotTool } from '../tools/world';
import type { McpHost } from '../types';

function makeState(taskCount = 2, notices: Notice[] = []): WorldState {
  return {
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'busy',
        missionId: 'mission_1',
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
        online: false,
      },
    ],
    missions: [
      {
        id: 'mission_1',
        title: '重构路由层',
        phase: 'running',
        unitIds: ['unit_kimi'],
        createdAt: 1754000000000,
      },
    ],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '一段很长的人设文本，不该被快照回灌',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
        model: 'newapi/qwen4-35b-a3b',
      },
      {
        id: 'ch_codex',
        name: 'Codex',
        persona: '',
        level: 3,
        experience: 10,
        agentKind: 'codex',
      },
    ],
    notices,
    links: [],
    messages: [],
    detectedAgents: [],
    tasks: Array.from({ length: taskCount }, (_, index) => ({
      id: `task_${index}`,
      characterId: 'ch_kimi',
      prompt: `补一条单测覆盖第 ${index} 个分支`,
      status: 'running' as const,
      createdAt: 1754000000000 + index,
      startedAt: null,
      endedAt: null,
      output: '',
      missionId: null,
    })),
  };
}

function makeHost(state: WorldState): McpHost {
  return {
    getWorldState: () => state,
    dispatchCommand: () => {
      throw new Error('只读工具不该投递命令');
    },
  };
}

interface SnapshotData {
  taken_at: number;
  totals: Record<string, number>;
  units?: { returned: number; total: number; truncated: boolean; items: Array<Record<string, unknown>> };
  missions?: { returned: number; total: number; truncated: boolean; items: Array<Record<string, unknown>> };
  tasks?: { returned: number; total: number; truncated: boolean; items: Array<Record<string, unknown>> };
  characters?: {
    returned: number;
    total: number;
    truncated: boolean;
    items: Array<Record<string, unknown>>;
  };
  notices?: {
    returned: number;
    total: number;
    truncated: boolean;
    items: Array<Record<string, unknown>>;
  };
}

async function callSnapshot(
  state: WorldState,
  args: Record<string, unknown> = {}
): Promise<SnapshotData> {
  const result = await worldSnapshotTool.handler(args, makeHost(state));
  const envelope = result.structuredContent as { ok: boolean; data: SnapshotData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('stratix_world_snapshot', () => {
  it('默认回四段摘要：计数 + 精简条目 + 截断标记', async () => {
    const data = await callSnapshot(makeState());

    expect(data.totals).toEqual({ units: 2, missions: 1, tasks: 2, characters: 2 });
    expect(data.units).toMatchObject({ returned: 2, total: 2, truncated: false });
    expect(data.missions).toMatchObject({ returned: 1, total: 1, truncated: false });
    expect(data.tasks).toMatchObject({ returned: 2, total: 2, truncated: false });
    expect(data.characters).toMatchObject({ returned: 2, total: 2, truncated: false });
  });

  it('条目只带摘要字段，不带人设全文与输出全文', async () => {
    const data = await callSnapshot(makeState());

    const character = data.characters!.items[0];
    expect(character).toEqual({
      id: 'ch_kimi',
      name: 'Kimi',
      agent_kind: 'kimi',
      model: 'newapi/qwen4-35b-a3b',
      // 池：宿主的画像表没挂 ⇒ 如实 null（不反推）。
      pool: null,
      level: 7,
      online: true,
    });
    expect(JSON.stringify(data)).not.toContain('一段很长的人设文本');
    expect(data.characters!.items[1]).toHaveProperty('model', null);

    const task = data.tasks!.items[0];
    expect(Object.keys(task).sort()).toEqual(
      ['character_id', 'created_at', 'id', 'status', 'summary'].sort()
    );
  });

  it('单位条目带忙闲、在线位与归属角色', async () => {
    const data = await callSnapshot(makeState());

    expect(data.units!.items[0]).toEqual({
      id: 'unit_kimi',
      name: 'Kimi',
      status: 'busy',
      online: true,
      character_id: 'ch_kimi',
      mission_id: 'mission_1',
    });
    expect(data.units!.items[1]).toMatchObject({ id: 'unit_codex', status: 'idle', online: false });
  });

  it('超过 limit 时截断并标 truncated（returned < total）', async () => {
    const data = await callSnapshot(makeState(22));

    expect(data.tasks).toMatchObject({ returned: 20, total: 22, truncated: true });
    expect(data.tasks!.items).toHaveLength(20);
  });

  it('limit 可调小', async () => {
    const data = await callSnapshot(makeState(5), { filters: { limit: 2 } });
    expect(data.tasks).toMatchObject({ returned: 2, total: 5, truncated: true });
  });

  it('filters.domains 只回要的那几段', async () => {
    const data = await callSnapshot(makeState(), { filters: { domains: ['tasks'] } });

    expect(data.tasks).toBeDefined();
    expect(data.units).toBeUndefined();
    expect(data.missions).toBeUndefined();
    expect(data.characters).toBeUndefined();
    expect(data.totals).toEqual({ tasks: 2 });
  });

  it('filters 按状态筛单位与任务', async () => {
    const data = await callSnapshot(makeState(), {
      filters: { domains: ['units', 'tasks'], unit_status: ['busy'], task_status: ['running'] },
    });

    expect(data.units!.items.map((item) => item.id)).toEqual(['unit_kimi']);
    expect(data.tasks!.items).toHaveLength(2);
  });

  it('过滤器取值非法 → invalid_arguments', async () => {
    await expect(
      callSnapshot(makeState(), { filters: { unit_status: ['sleeping'] } })
    ).rejects.toBeInstanceOf(McpToolError);

    try {
      await callSnapshot(makeState(), { filters: { domains: ['unknown'] } });
      throw new Error('应当抛错');
    } catch (error) {
      expect(error).toBeInstanceOf(McpToolError);
      expect((error as McpToolError).code).toBe('invalid_arguments');
    }
  });

  it('description 写明 characters.model 及未绑定的 null 语义', () => {
    expect(worldSnapshotTool.description).toContain('characters 条目带 model');
    expect(worldSnapshotTool.description).toContain('null = 未绑定');
    expect(worldSnapshotTool.description).toContain('pool');
  });

  // ---- 池投影（@since task_1797381363436_13：池归属与容量约束）----

  it('characters 段带 pool：从角色继承的 worker 画像读；没标 / 查不到 ⇒ 如实 null', async () => {
    const state = makeState();
    const host = {
      ...makeHost(state),
      capabilityStore: {
        load: () => ({
          records: [
            {
              key: 'kimi+newapi/qwen4-35b-a3b',
              runtime: 'kimi',
              model: 'newapi/qwen4-35b-a3b',
              competence: {},
              evidence: {},
              modalities: {},
              labels: [],
              pool: 'mini',
            },
            {
              key: 'codex+no-pool',
              runtime: 'codex',
              model: 'no-pool',
              competence: {},
              evidence: {},
              modalities: {},
              labels: [],
            },
          ],
        }),
        save: () => {
          throw new Error('只读工具不该写登记表');
        },
      },
    } as unknown as McpHost;

    const result = await worldSnapshotTool.handler({ filters: { domains: ['characters'] } }, host);
    const envelope = result.structuredContent as {
      ok: boolean;
      data: { characters: { items: Array<Record<string, unknown>> } };
    };
    expect(envelope.ok).toBe(true);
    const items = envelope.data.characters.items;
    // ch_kimi 绑了 kimi + newapi/qwen4-35b-a3b ⇒ 继承那份画像标注的池。
    expect(items[0]).toMatchObject({ id: 'ch_kimi', pool: 'mini' });
    // ch_codex 没绑模型 ⇒ 不继承任何画像 ⇒ null（不猜）。
    expect(items[1]).toMatchObject({ id: 'ch_codex', pool: null });
  });

  it('画像表读不出来 ⇒ 池一律 null，不把整份快照拖垮（只读投影是附加数据面）', async () => {
    const host = {
      ...makeHost(makeState()),
      capabilityStore: {
        load: () => {
          throw new Error('登记表读不出来');
        },
        save: () => {
          throw new Error('只读工具不该写登记表');
        },
      },
    } as unknown as McpHost;

    const result = await worldSnapshotTool.handler({ filters: { domains: ['characters'] } }, host);
    const envelope = result.structuredContent as {
      ok: boolean;
      data: { characters: { items: Array<Record<string, unknown>> } };
    };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.characters.items.map((item) => item.pool)).toEqual([null, null]);
  });

  // ---- notices 投影（@since task_1797178408926_16：拒因对外可见，WS 面有、MCP 面无的对称缺口）----

  it('filters.domains 含 notices：投影未过期项，列口径 level/text/source/created_at/expires_at', async () => {
    const now = Date.now();
    const state = makeState(0, [
      {
        id: 'notice_1',
        level: 'warn',
        text: '删除角色被拒：有在办任务',
        createdAt: now - 1000,
        expiresAt: now + 60000,
        source: 'core/character',
      },
      {
        id: 'notice_2',
        level: 'info',
        text: '已存入编组 1（x 单位）',
        createdAt: now - 500,
        expiresAt: now + 60000,
      },
    ]);

    const data = await callSnapshot(state, { filters: { domains: ['notices'] } });

    expect(data.totals).toEqual({ notices: 2 });
    expect(data.notices).toMatchObject({ returned: 2, total: 2, truncated: false });
    // 列口径只这五个字段；source 缺省 → null（core 未标注来源时不编造）。
    expect(data.notices!.items[0]).toEqual({
      level: 'warn',
      text: '删除角色被拒：有在办任务',
      source: 'core/character',
      created_at: now - 1000,
      expires_at: now + 60000,
    });
    expect(data.notices!.items[1]).toMatchObject({ level: 'info', source: null });
    expect(Object.keys(data.notices!.items[0]).sort()).toEqual(
      ['created_at', 'expires_at', 'level', 'source', 'text'].sort()
    );
    // 不回灌 Notice 的 id / missionId（投影列按 SPEC 只定这五列）。
    expect(data.notices!.items[0]).not.toHaveProperty('id');
  });

  it('过期 notices 默认滤除：只含未过期项（total 也是滤除后的数）', async () => {
    const now = Date.now();
    const state = makeState(0, [
      { id: 'notice_expired', level: 'error', text: '过期拒因', createdAt: now - 90000, expiresAt: now - 1 },
      { id: 'notice_alive', level: 'warn', text: '未过期拒因', createdAt: now, expiresAt: now + 60000 },
    ]);

    const data = await callSnapshot(state, { filters: { domains: ['notices'] } });

    expect(data.notices).toMatchObject({ returned: 1, total: 1, truncated: false });
    expect(data.notices!.items.map((item) => item.text)).toEqual(['未过期拒因']);
    expect(data.totals).toEqual({ notices: 1 });
  });

  it('notices 段受 limit 控制（截断标 truncated，total 为未过期总数）', async () => {
    const now = Date.now();
    const state = makeState(
      0,
      Array.from({ length: 5 }, (_, index) => ({
        id: `notice_${index}`,
        level: 'warn' as const,
        text: `拒因 ${index}`,
        createdAt: now,
        expiresAt: now + 60000,
      }))
    );

    const data = await callSnapshot(state, { filters: { domains: ['notices'], limit: 2 } });

    expect(data.notices).toMatchObject({ returned: 2, total: 5, truncated: true });
    expect(data.notices!.items).toHaveLength(2);
  });

  it('notices 不在缺省四段：缺省载荷形状不变（其它段照常、无 notices 段与计数）', async () => {
    const now = Date.now();
    const state = makeState(2, [
      { id: 'notice_1', level: 'warn', text: '拒因', createdAt: now, expiresAt: now + 60000 },
    ]);

    const data = await callSnapshot(state);

    expect(data.notices).toBeUndefined();
    expect(data.totals).not.toHaveProperty('notices');
    expect(data.totals).toEqual({ units: 2, missions: 1, tasks: 2, characters: 2 });
  });

  it('filters schema 有 notices：domains 枚举同步词表（tools/list 对外可见）', () => {
    const schema = worldSnapshotTool.inputSchema as unknown as {
      properties: {
        filters: {
          properties: {
            domains: { items: { enum?: readonly string[] }; description?: string };
          };
        };
      };
    };
    const domains = schema.properties.filters.properties.domains;
    expect(domains.items.enum).toContain('notices');
    expect(domains.description).toContain('notices');
  });
});
