/**
 * 单测：**有序任务管线**的 MCP 工具面（stratix_pipeline_create / query / advance）。
 *
 * 本文件钉 SPEC 的钉子：
 *   ① **入参形状**：schema 门拒未知字段 / 缺必填 / 空数组 / 非字符串段（零副作用）；
 *   ② **错误码**：invalid_arguments / pipeline_rejected / pipeline_not_found / internal_error
 *      （缺管线口的宿主如实报 internal_error，不冒充「没有管线」）；
 *   ③ **回执形状**：成功信封 structuredContent.data.pipeline 走 snake_case
 *      （segments 逐段 mission_id + status）；advance 回执带 stalled 标记；
 *   ④ **直通语义**：工具不打桩 core —— 用真 manager 推进，激活真的落在正常
 *      confirm 路径上（WIP 满时 advance 不绕闸，如实回信封里的段状态）。
 *
 * 架设照 dualtrack.test.ts：真 store + 真 manager，host 经 createCoreMcpHost 造一份
 * 再展开注 missionPipelines 窄口（生产接线同款 —— gateway index.ts 的组合根展开）。
 *
 * @since task_1798220727984_47（mission_1798216997307_33 · 有序任务管线）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { createMissionManager, type MissionManager } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterView, MissionView, UnitView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import { PIPELINE_MCP_TOOLS } from '../tools/pipeline';
import type { McpHost, ToolCallResult } from '../types';

const CHARACTERS: CharacterView[] = [
  { id: 'ch_kimi', name: 'Kimi', persona: '', level: 7, experience: 0, agentKind: 'kimi' },
];

const UNITS: UnitView[] = [
  { id: 'u_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 3, characterId: 'ch_kimi' },
];

let dataDir: string;
let store: CoreStore;
let host: McpHost;
let manager: MissionManager;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-pipeline-'));
  store = createStore({ characters: CHARACTERS, units: UNITS, missions: [], tasks: [] });
  const seq = { n: 0 };
  manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq.n}`,
  });
  // 生产接线同款：窄口经展开注到 host（gateway index.ts 组合根的 `...{ missionPipelines: … }`）。
  host = { ...createCoreMcpHost({ store, dataDir }), missionPipelines: manager };
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 经注册表调用（带上运行期 schema 门与参数方言层：入参按驼峰拼写）。 */
async function call(
  toolName: string,
  args: Record<string, unknown>,
  callHost: McpHost = host
): Promise<ToolCallResult> {
  const registry = buildToolRegistry(PIPELINE_MCP_TOOLS);
  const gated = registry.getTool(toolName)!;
  return gated.handler(args, callHost);
}

/** 取失败信封里的错误码（失败时抛 McpToolError）。 */
function failureCode(error: unknown): string {
  if (error instanceof McpToolError) return error.code;
  throw error;
}

interface PipelineData {
  readonly pipeline?: {
    readonly id: string;
    readonly title?: string;
    readonly segments: ReadonlyArray<{
      readonly mission_id: string;
      readonly status: string;
      readonly repo?: string;
    }>;
    readonly created_at: number;
    readonly updated_at: number;
  };
  readonly pipelines?: ReadonlyArray<{
    readonly id: string;
    readonly segments: ReadonlyArray<{ readonly mission_id: string; readonly status: string }>;
  }>;
  readonly total?: number;
  readonly stalled?: boolean;
}
/** 信封剥壳：ToolCallResult → structuredContent（成功信封的 data 层）。 */
function dataOf(result: ToolCallResult): PipelineData {
  const structured = result.structuredContent as { readonly ok: boolean; readonly data: PipelineData };
  expect(structured.ok).toBe(true);
  return structured.data;
}

/** 立一条待确认候选。 */
function newMission(title: string): MissionView {
  const created = manager.createMission({ title, unitIds: ['u_kimi'] }) as MissionView;
  expect(created.phase).toBe('pending');
  return created;
}

describe('有序管线 · MCP 工具面（task_1798220727984_47）', () => {
  it('① schema 门：未知字段 / 缺必填 / 空 mission_ids / 非字符串段 一律 invalid_arguments（零副作用）', async () => {
    await expect(
      call('stratix_pipeline_create', { mission_ids: ['m1'], 神秘字段: 1 })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    await expect(call('stratix_pipeline_create', {})).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
    await expect(call('stratix_pipeline_create', { mission_ids: [] })).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
    await expect(
      call('stratix_pipeline_create', { mission_ids: ['m1', 42] })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
    await expect(call('stratix_pipeline_advance', {})).rejects.toMatchObject({
      code: 'invalid_arguments',
    });
    // 零副作用：没有管线被建出来。
    expect(manager.listPipelines()).toEqual([]);
  });

  it('② create → query 全流程：回执 snake_case；query 清单与单条双口径', async () => {
    const m1 = newMission('第一段');
    const m2 = newMission('第二段');

    const created = (await call('stratix_pipeline_create', {
      missionIds: [m1.id, m2.id],
      title: '先骨架后填肉',
    }));
    const pipeline = dataOf(created).pipeline!;
    expect(pipeline.title).toBe('先骨架后填肉');
    // 回执摊平 repo（@since task_1798252230126_6）：主仓段显式 'stratix'。
    expect(pipeline.segments).toEqual([
      { mission_id: m1.id, status: 'pending', repo: 'stratix' },
      { mission_id: m2.id, status: 'pending', repo: 'stratix' },
    ]);
    expect(typeof pipeline.created_at).toBe('number');

    // 清单口径（不给 pipeline_id）。
    const listed = dataOf(await call('stratix_pipeline_query', {}));
    expect(listed.total).toBe(1);
    expect(listed.pipelines![0].id).toBe(pipeline.id);

    // 单条口径（给 pipeline_id，驼峰方言）。
    const single = dataOf(await call('stratix_pipeline_query', {
      pipelineId: pipeline.id,
    }));
    expect(single.pipeline!.id).toBe(pipeline.id);
  });

  it('③ pipeline_rejected：不在册 mission 整体拒，details.issues 逐条点名', async () => {
    const m1 = newMission('在册单');
    const error = await call('stratix_pipeline_create', {
      missionIds: [m1.id, 'mission_ghost'],
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(McpToolError);
    expect(failureCode(error)).toBe('pipeline_rejected');
    const details = (error as McpToolError).details as { readonly issues: readonly string[] };
    expect(details.issues.some((issue) => issue.includes('mission_ghost'))).toBe(true);
    // 零半条管线。
    expect(manager.listPipelines()).toEqual([]);
  });

  it('④ pipeline_not_found：query / advance 都如实拒（不可重试码）', async () => {
    await expect(
      call('stratix_pipeline_query', { pipelineId: 'pipeline_ghost' })
    ).rejects.toMatchObject({ code: 'pipeline_not_found' });
    await expect(
      call('stratix_pipeline_advance', { pipelineId: 'pipeline_ghost' })
    ).rejects.toMatchObject({ code: 'pipeline_not_found' });
  });

  it('⑤ advance 直通语义：激活真落在正常 confirm 路径上（WIP 满时不绕闸）', async () => {
    const m1 = newMission('第一段');
    const m2 = newMission('第二段');
    const created = (await call('stratix_pipeline_create', {
      missionIds: [m1.id, m2.id],
    }));
    const pipelineId = dataOf(created).pipeline!.id;

    // advance：第一段激活（pending → running，真 confirm）。
    const advanced = (await call('stratix_pipeline_advance', {
      pipelineId,
    }));
    const advancedData = dataOf(advanced);
    expect(advancedData.pipeline!.segments[0]).toMatchObject({ mission_id: m1.id, status: 'active', repo: 'stratix' });
    expect(advancedData.stalled).toBe(false);
    expect(
      store.getState().missions.find((mission) => mission.id === m1.id)?.phase
    ).toBe('running');

    // 第一段收尾 → 终态扫描激活第二段；advance 幂等（无事可做但如实回快照）。
    expect(manager.settleMission(m1.id)?.phase).toBe('awaiting_review');
    expect(manager.completeMission(m1.id)?.phase).toBe('done');
    expect(
      store.getState().missions.find((mission) => mission.id === m2.id)?.phase
    ).toBe('running');
    const again = (await call('stratix_pipeline_advance', {
      pipelineId,
    }));
    const againData = dataOf(again);
    expect(againData.pipeline!.segments.map((segment) => segment.status)).toEqual([
      'done',
      'active',
    ]);
    expect(againData.stalled).toBe(false);
  });

  it('⑥ internal_error：缺管线口的宿主如实报错（不冒充「没有管线」）', async () => {
    const bareHost = createCoreMcpHost({ store, dataDir }); // 不展开注 missionPipelines。
    await expect(
      call('stratix_pipeline_query', {}, bareHost)
    ).rejects.toMatchObject({ code: 'internal_error' });
    await expect(
      call('stratix_pipeline_create', { missionIds: ['x'] }, bareHost)
    ).rejects.toMatchObject({ code: 'internal_error' });
    await expect(
      call('stratix_pipeline_advance', { pipelineId: 'p1' }, bareHost)
    ).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('⑦ 白名单三件都在 copilot 名单里；domain/verb 与排序位（30.4–30.6）合同一致', () => {
    expect(PIPELINE_MCP_TOOLS.map((tool) => tool.name)).toEqual([
      'stratix_pipeline_create',
      'stratix_pipeline_query',
      'stratix_pipeline_advance',
    ]);
    expect(PIPELINE_MCP_TOOLS.map((tool) => tool.order)).toEqual([30.4, 30.5, 30.6]);
    expect(PIPELINE_MCP_TOOLS.map((tool) => tool.readOnly)).toEqual([false, true, false]);
  });

  // @since task_1798252230126_6：段仓归属上工具面 —— repos 逐段入参、回执摊平 repo、词表外拒。
  it('⑧ repos 入参：逐段落仓、回执摊平 repo、词表外 pipeline_rejected（蛇/驼两拼写同值）', async () => {
    const m1 = newMission('主仓段');
    const m2 = newMission('world 段');
    const created = await call('stratix_pipeline_create', {
      missionIds: [m1.id, m2.id],
      repos: [null, 'world'],
      title: '跨仓两段',
    });
    const pipeline = dataOf(created).pipeline!;
    expect(pipeline.segments[0]).toMatchObject({ mission_id: m1.id, status: 'pending', repo: 'stratix' });
    expect(pipeline.segments[1]).toMatchObject({ mission_id: m2.id, status: 'pending', repo: 'world' });

    // 蛇形拼写同值（方言层归一）。
    const snake = await call('stratix_pipeline_create', {
      mission_ids: [m1.id],
      repos: [null],
    });
    expect(dataOf(snake).pipeline!.segments[0]).toMatchObject({ repo: 'stratix' });

    // 单条 query 同样摊平 repo。
    const queried = await call('stratix_pipeline_query', { pipelineId: pipeline.id });
    expect(dataOf(queried).pipeline!.segments.map((segment) => segment.repo)).toEqual([
      'stratix',
      'world',
    ]);

    // 词表外：入参 schema 门先行拦下（invalid_arguments）——core 建档侧的
    //   pipeline-repo-invalid 裁决是直调面的兜底，工具面到不了（见 core 钉 ③）。
    await expect(
      call('stratix_pipeline_create', { missionIds: [m1.id], repos: ['nope'] })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });

    // 零副作用核对：本轮只建出上面两条管线。
    expect(manager.listPipelines()).toHaveLength(2);
  });
});
