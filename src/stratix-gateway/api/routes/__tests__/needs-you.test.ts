/**
 * 文件职责：**「需要你」收件箱只读读口**（`GET /api/needs-you`）的单测（@since task_1796779191256_3）。
 *
 * 输入：真 express 路由（真起 app）+ 真 core store、需求门账本 / 自循环读口的替身（同一个宿主）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 HTTP 层（要真走 express 的状态码与 JSON 封装）；
 *   2. 不测写端点 —— 本路由**只有读口**（待办的处理走既有命令口，不从这里开洞）；
 *   3. 「与 MCP 同源」不拿手写的期望值对 —— 拿**同一个宿主**上 `stratix_copilot_status` 的回执对。
 */

import express from 'express';
import request from 'supertest';

import type {
  EvalOptimizeLoopReader,
  EvalOptimizeLoopState,
} from '../../../../app/services/eval-optimize-loop';
import type {
  RequirementGateLedger,
  RequirementGateState,
} from '../../../../app/services/requirement-gate';
import { createStore, type CoreStore } from '../../../../core/store';
import { DEFAULT_INSTANCE_ID, type MissionView } from '../../../../core/types';
import { createCoreMcpHost } from '../../../mcp/context';
import {
  copilotStatusTool,
  type NeedsYouReadHost,
  type NeedsYouSection,
} from '../../../mcp/tools/governance';
import type { McpHost, ToolSpec } from '../../../mcp/types';
import { createNeedsYouRoutes } from '../needs-you';

/** 钉住的「现在」：HTTP 与 MCP 两次读必须落在同一毫秒，generatedAt 才同值。 */
const PINNED_NOW = 1_700_000_000_000;

function mission(id: string, instanceId: string, patch: Partial<MissionView> = {}): MissionView {
  return {
    id,
    title: `任务 ${id}`,
    phase: 'pending',
    unitIds: [],
    createdAt: 100,
    instanceId,
    ...patch,
  };
}

/** 标准世界态：project-a 与 project-b 各一条挂门的 running 编组；pending 编组 project-a 两条
 *  （mine-a 可确认、child-a 被运行中的 dep-a 挡住），project-b 一条。 */
const MISSIONS: MissionView[] = [
  mission('mine-a', 'project-a'),
  mission('gated-a', 'project-a', { phase: 'running', title: '挂门的编组' }),
  mission('dep-a', 'project-a', { phase: 'running', title: '前置任务' }),
  mission('child-a', 'project-a', { dependsOn: ['dep-a'] }),
  mission('theirs-b', 'project-b'),
  mission('gated-b', 'project-b', { phase: 'running', title: '别的副本挂门的编组' }),
];

/** 一道门（裁定过一次：registeredAt 100 → updatedAt 500），挂在指定副本的那条编组上。 */
function gate(missionId: string, instanceId: string): RequirementGateState {
  return {
    missionId,
    kind: 'requirement-clarify',
    parentMissionId: null,
    instanceId,
    status: 'awaiting_answers',
    questions: ['要不要落库？'],
    gaps: [],
    verdictCount: 1,
    lastTaskId: 'task_wenchu',
    registeredAt: 100,
    updatedAt: 500,
  };
}

/** 只读的需求门账本替身：listOpen 给固定清单，其余口不被 needs_you 调用。 */
function gatesOf(...gates: readonly RequirementGateState[]): RequirementGateLedger {
  return {
    register: () => null,
    recordVerdict: () => null,
    get: () => null,
    listOpen: () => gates,
    lastWriteError: () => null,
  };
}

/** 自循环状态的最小字面量：只填 needs_you 拼装会读的字段（完整形状见 app/services/eval-optimize-loop.ts）。 */
function loop(patch: Record<string, unknown> = {}): EvalOptimizeLoopState {
  return {
    loopId: 'loop-a',
    taskId: 'task-a',
    instanceId: 'project-a',
    status: 'needs_driver',
    updatedAt: 0,
    humanAction: null,
    driverAction: null,
    ...patch,
  } as unknown as EvalOptimizeLoopState;
}

interface Fixture {
  readonly store: CoreStore;
  readonly host: McpHost;
  readonly dispatched: unknown[];
}

/**
 * 同一个宿主：真 core store + 需求门账本替身（两个副本各一道门）+ 自循环读口替身（project-a 一条），
 * 经生产的 createCoreMcpHost 装配 —— HTTP 读口与 MCP 工具拿到的是**同一个对象**。
 */
function fixture(missions: MissionView[], activeInstanceId?: string): Fixture {
  const store = createStore({
    ...(activeInstanceId === undefined ? {} : { activeInstanceId }),
    missions,
  });
  const dispatched: unknown[] = [];
  const host = createCoreMcpHost({
    store,
    dispatch: (command) => dispatched.push(command),
    requirementGates: gatesOf(gate('gated-a', 'project-a'), gate('gated-b', 'project-b')),
    evalLoops: { list: () => [loop({ driverAction: { requestedAt: 800, summary: '等副驾确认合并' } })] },
  });
  return { store, host, dispatched };
}

function appOf(host: NeedsYouReadHost | null) {
  const app = express();
  app.use(express.json());
  app.use('/api/needs-you', createNeedsYouRoutes({ host }));
  return app;
}

async function callTool<T>(tool: ToolSpec, host: McpHost, args: Record<string, unknown>): Promise<T> {
  const result = await tool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: T };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 收件箱条目 id 清单（原顺序）—— 看副本过滤与排序最直接。 */
function idsOf(data: unknown): string[] {
  const items = (data as { items: readonly { readonly id: string }[] }).items;
  return items.map((item) => item.id);
}

/** 去掉 generatedAt 的那一份（契约的比法：generatedAt 单独比）。 */
function withoutGeneratedAt(section: NeedsYouSection): Record<string, unknown> {
  return Object.fromEntries(Object.entries(section).filter(([key]) => key !== 'generatedAt'));
}

describe('「需要你」收件箱读口：/api/needs-you（task_1796779191256_3）', () => {
  test('读口未附着 ⇒ 503 + unavailable（如实说没接，不返回空收件箱冒充「没有在等你的事」）', async () => {
    const app = appOf(null);
    for (const path of ['/api/needs-you', '/api/needs-you?instance_id=project-b']) {
      const response = await request(app).get(path).expect(503);
      expect(response.body).toEqual({
        success: false,
        error: 'needs-you host not attached',
        code: 'unavailable',
      });
    }
  });

  test('与 MCP 同源：同一份 store + 需求门账本、同一毫秒 ⇒ HTTP 的 data 与 copilot_status 回执里的 needs_you 相等', async () => {
    const { host, store, dispatched } = fixture(MISSIONS, 'project-a');
    const before = store.getState();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(PINNED_NOW);
    let httpData: NeedsYouSection;
    let toolSection: NeedsYouSection;
    try {
      const response = await request(appOf(host)).get('/api/needs-you').expect(200);
      expect(response.body.success).toBe(true);
      httpData = response.body.data as NeedsYouSection;
      const data = await callTool<{ needs_you: NeedsYouSection }>(copilotStatusTool, host, {});
      toolSection = data.needs_you;
    } finally {
      clock.mockRestore();
    }

    // 两处的 generatedAt 都等于钉住的值。
    expect(httpData.generatedAt).toBe(PINNED_NOW);
    expect(toolSection.generatedAt).toBe(PINNED_NOW);
    // 契约的比法：去掉 generatedAt 后逐字段相等；整份（含 generatedAt）也相等。
    expect(withoutGeneratedAt(httpData)).toEqual(withoutGeneratedAt(toolSection));
    expect(httpData).toEqual(toolSection);
    // 三路数据源都走了一遍（不是拿两份空收件箱互相比）：按等待时长降序 ——
    //   pending 编组（createdAt 100；等长按 id）→ 需求门（500）→ 自循环（800）；别的副本的一条都不在。
    expect(httpData.items.map((item) => item.id)).toEqual([
      'mission_confirm:child-a',
      'mission_confirm:mine-a',
      'requirement_gate:gated-a:requirement-clarify',
      'eval_loop:loop-a',
    ]);
    // 被依赖挡住的 pending 编组带说明（blocked 清单来自就绪队列，与工具同源）。
    expect(httpData.items[0]).toMatchObject({
      id: 'mission_confirm:child-a',
      detail: expect.stringContaining('被依赖挡住：前置任务'),
    });
    expect(httpData.sources).toEqual({
      world_state: { status: 'available' },
      requirement_gates: { status: 'available' },
      eval_loops: { status: 'available' },
      atlas_segments: { status: 'not_available', reason: expect.any(String) },
    });
    // 纯读：没发命令、世界态没动。
    expect(dispatched).toEqual([]);
    expect(store.getState()).toBe(before);
  });

  describe('instance_id：缺省 ⇒ 活跃副本；给了就按它过滤', () => {
    test('缺省 ⇒ 只列活跃副本（project-a）的条目，project-b 的不入列', async () => {
      const { host } = fixture(MISSIONS, 'project-a');

      const response = await request(appOf(host)).get('/api/needs-you').expect(200);

      expect(idsOf(response.body.data)).toEqual([
        'mission_confirm:child-a',
        'mission_confirm:mine-a',
        'requirement_gate:gated-a:requirement-clarify',
        'eval_loop:loop-a',
      ]);
    });

    test('?instance_id=project-b ⇒ 只列 project-b 的', async () => {
      const { host } = fixture(MISSIONS, 'project-a');

      const response = await request(appOf(host)).get('/api/needs-you?instance_id=project-b').expect(200);

      expect(idsOf(response.body.data)).toEqual([
        'mission_confirm:theirs-b',
        'requirement_gate:gated-b:requirement-clarify',
      ]);
    });

    test('空串 / 纯空白 ⇒ 与缺省同一份（活跃副本）', async () => {
      const { host } = fixture(MISSIONS, 'project-a');
      const app = appOf(host);
      const expected = [
        'mission_confirm:child-a',
        'mission_confirm:mine-a',
        'requirement_gate:gated-a:requirement-clarify',
        'eval_loop:loop-a',
      ];

      for (const query of ['?instance_id=', `?instance_id=${encodeURIComponent('   ')}`]) {
        const response = await request(app).get(`/api/needs-you${query}`).expect(200);
        expect(idsOf(response.body.data)).toEqual(expected);
      }
    });

    test('没有活跃副本 ⇒ 默认沙盒', async () => {
      const { host } = fixture([
        mission('sandbox-mine', DEFAULT_INSTANCE_ID),
        mission('theirs-b', 'project-b'),
      ]);

      const response = await request(appOf(host)).get('/api/needs-you').expect(200);

      expect(idsOf(response.body.data)).toEqual(['mission_confirm:sandbox-mine']);
    });

    test('129 个字符 ⇒ 400 + bad-request', async () => {
      const { host } = fixture(MISSIONS, 'project-a');

      const response = await request(appOf(host))
        .get(`/api/needs-you?instance_id=${'a'.repeat(129)}`)
        .expect(400);

      expect(response.body.success).toBe(false);
      expect(response.body.code).toBe('bad-request');
      expect(response.body.error).toContain('instance_id');
    });

    test('128 个码点 ⇒ 200；129 个码点 ⇒ 400（按码点计：增补平面字符算一个，不按 UTF-16 码元）', async () => {
      const { host } = fixture(MISSIONS, 'project-a');
      const app = appOf(host);
      // U+20000：一个码点、两个 UTF-16 码元。
      const astral = '\u{20000}';

      const accepted = await request(app).get(`/api/needs-you?instance_id=${astral.repeat(128)}`).expect(200);
      // 给了副本 id却没有这个副本 ⇒ 如实回空收件箱，不回落到活跃副本。
      expect(accepted.body.data.items).toEqual([]);
      expect(accepted.body.data.counts.mission_confirm).toBe(0);

      const rejected = await request(app).get(`/api/needs-you?instance_id=${astral.repeat(129)}`).expect(400);
      expect(rejected.body.code).toBe('bad-request');
    });

    test('不是字符串（重复的 query 参数 ⇒ 数组）⇒ 400 + bad-request', async () => {
      const { host } = fixture(MISSIONS, 'project-a');

      const response = await request(appOf(host)).get('/api/needs-you?instance_id=a&instance_id=b').expect(400);

      expect(response.body.success).toBe(false);
      expect(response.body.code).toBe('bad-request');
      expect(response.body.error).toContain('instance_id');
    });
  });

  test('只读：没有写端点（POST / DELETE ⇒ 404），读口本身不发命令', async () => {
    const { host, dispatched } = fixture(MISSIONS, 'project-a');
    const app = appOf(host);

    await request(app).get('/api/needs-you').expect(200);
    await request(app).post('/api/needs-you').send({}).expect(404);
    await request(app).post('/api/needs-you/confirm').send({}).expect(404);
    await request(app).delete('/api/needs-you').expect(404);

    expect(dispatched).toEqual([]);
  });
});
