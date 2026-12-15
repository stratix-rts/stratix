/**
 * 单测：**方案双轨**的 MCP 工具面（`stratix_mission_dualtrack` / `stratix_dualtrack_synthesize`）。
 *
 * 本文件钉 SPEC 的四组钉子：
 *   ① **入参形状**：schema 门拒未知字段 / 缺必填 / 条数越界（零副作用）；
 *   ② **错误码**：mission_not_found / invalid_arguments / dualtrack_rejected / internal_error；
 *   ③ **audit 追加与 sha256 一致**：审计账本那一行的哈希 = 落盘那一稿 synthesis.json 的哈希；
 *   ④ **重复调用 version 递增**：第二稿覆盖写、version +1、审计追加一行。
 *
 * 落盘一律落**临时目录**（运行 dataDir 只读 —— 本单不许碰真机的 dataDir）。
 * 写入面用**真 core 的 manager**（createCoreMcpHost 用同一份 store 构造），
 * 不打桩 core：双轨派生必须真的过一遍 core 的原子写与单位占用纪律。
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { createMissionManager, clearDualTrackRecords } from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterView, MissionView, UnitView, WorldState } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { buildToolRegistry } from '../registry';
import { dualTrackSynthesizeTool, missionDualTrackTool } from '../tools/mission';
import type { McpHost, ToolCallResult } from '../types';

const CHARACTERS: CharacterView[] = [
  { id: 'ch_kimi', name: 'Kimi', persona: '', level: 7, experience: 0, agentKind: 'kimi' },
  { id: 'ch_codex', name: 'Codex', persona: '', level: 5, experience: 0, agentKind: 'codex' },
  { id: 'ch_kimi2', name: 'Kimi 二号', persona: '', level: 3, experience: 0, agentKind: 'kimi' },
];

const UNITS: UnitView[] = [
  { id: 'u_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi' },
  { id: 'u_codex', name: 'Codex', status: 'idle', missionId: null, power: 0, characterId: 'ch_codex' },
  { id: 'u_kimi2', name: 'Kimi 二号', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi2' },
];

const BRIEF = {
  requirements: '把登录流程拆成两层',
  acceptance: '两层都有单测',
  deliverables: '实现 + 测试',
  constraints: '不许改协议',
};

const TRACKS = [
  { character_id: 'ch_kimi', label: '架构师' },
  { character_id: 'ch_codex', label: '实现者' },
];

let dataDir: string;
let store: CoreStore;
let host: McpHost;
let parent: MissionView;

beforeEach(() => {
  clearDualTrackRecords();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-dualtrack-'));
  store = createStore({ characters: CHARACTERS, units: UNITS, missions: [], tasks: [] });
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
  });
  parent = manager.createMission({ title: '登录流程重构', unitIds: [] })!;
  host = createCoreMcpHost({ store, dataDir });
});

afterEach(() => {
  clearDualTrackRecords();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 经注册表调用（带上运行期 schema 门与参数方言层：入参按驼峰拼写）。 */
async function call(
  tool: typeof missionDualTrackTool | typeof dualTrackSynthesizeTool,
  args: Record<string, unknown>,
  callHost: McpHost = host
): Promise<ToolCallResult> {
  const registry = buildToolRegistry([tool]);
  const gated = registry.getTool(tool.name)!;
  return gated.handler(args, callHost);
}

/** 取失败信封里的错误码（失败时抛 McpToolError）。 */
function failureCode(error: unknown): string {
  if (error instanceof McpToolError) return error.code;
  throw error;
}

describe('方案双轨 · MCP 工具面（task_1797187170991_66）', () => {
  it('① schema 门：未知字段 / 缺必填 / 条数越界一律 invalid_arguments（零副作用）', async () => {
    const before = store.getState().missions.length;

    // 顶层未知字段。
    await expect(
      call(missionDualTrackTool, {
        missionId: parent.id,
        tracks: TRACKS,
        brief: BRIEF,
        神秘字段: 1,
      })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });

    // 轨道条目未知字段。
    await expect(
      call(missionDualTrackTool, {
        missionId: parent.id,
        tracks: [{ ...TRACKS[0], 神秘字段: 1 }, TRACKS[1]],
        brief: BRIEF,
      })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });

    // 轨道条数不足 2。
    await expect(
      call(missionDualTrackTool, { missionId: parent.id, tracks: [TRACKS[0]], brief: BRIEF })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });

    // brief 缺一段。
    await expect(
      call(missionDualTrackTool, {
        missionId: parent.id,
        tracks: TRACKS,
        brief: { requirements: 'x', acceptance: 'y', deliverables: 'z' },
      })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });

    // 零副作用：名册里一条都没多。
    expect(store.getState().missions.length).toBe(before);
  });

  it('② 派生成功：回执带两条轨道（任务 id / agent 族）与 twin 对', async () => {
    const result = await call(missionDualTrackTool, {
      missionId: parent.id,
      tracks: TRACKS,
      brief: BRIEF,
    });
    const envelope = result.structuredContent as { ok: boolean; data: Record<string, unknown> };
    expect(envelope.ok).toBe(true);
    const data = envelope.data as {
      mission_id: string;
      tracks: Array<{ label: string; agent_kind: string; task_id: string; phase: string }>;
      twins: string[][];
    };
    expect(data.mission_id).toBe(parent.id);
    expect(data.tracks.map((track) => track.label)).toEqual(['架构师', '实现者']);
    expect(data.tracks.map((track) => track.agent_kind)).toEqual(['kimi', 'codex']);
    expect(data.tracks.map((track) => track.phase)).toEqual(['pending', 'pending']);
    expect(data.twins).toEqual([[data.tracks[0].task_id, data.tracks[1].task_id]]);
    // 两条轨道子任务真的落进了名册（父任务名下）。
    expect(store.getState().missions.length).toBe(3);
  });

  it('②bis 派生被拒的两种典型：mission 不存在 / agent 族撞车', async () => {
    // mission_id 形状合法但不存在 ⇒ mission_not_found（形状非法是另一回事，见 ②sext）。
    await expect(
      call(missionDualTrackTool, {
        missionId: 'mission_1760000000000_99',
        tracks: TRACKS,
        brief: BRIEF,
      })
    ).rejects.toMatchObject({ code: 'mission_not_found' });

    let caught: McpToolError | null = null;
    try {
      await call(missionDualTrackTool, {
        missionId: parent.id,
        tracks: [
          { character_id: 'ch_kimi', label: '架构师' },
          { character_id: 'ch_kimi2', label: '实现者' },
        ],
        brief: BRIEF,
      });
    } catch (error) {
      caught = error as McpToolError;
    }
    expect(failureCode(caught)).toBe('dualtrack_rejected');
    expect(caught?.details?.reason).toBe('dualtrack-rejected');
    expect(JSON.stringify(caught?.details?.issues)).toContain('duplicate-agent-kind');
  });

  it('②ter 没有编组任务写入面 ⇒ internal_error（不假装派生成功）', async () => {
    const bare: McpHost = {
      getWorldState: host.getWorldState,
      dispatchCommand: () => undefined,
    };
    await expect(
      call(missionDualTrackTool, { missionId: parent.id, tracks: TRACKS, brief: BRIEF }, bare)
    ).rejects.toMatchObject({ code: 'internal_error' });
  });

  it('③ 合成：落盘 + 审计追加，且审计行里的 sha256 = 那一稿 synthesis.json 的哈希', async () => {
    const derived = await derive();
    finishTracks(derived.taskIds);

    const result = await call(dualTrackSynthesizeTool, {
      missionId: parent.id,
      sections: [
        { topic: '分层方式', adopted: true, source_track: '架构师', reason: '更贴合现状' },
        { topic: '会话存储', adopted: false, reason: '两侧都不合适，另议' },
      ],
      decision: '采纳架构师的分层方案',
      dissent: '实现者主张用缓存',
      madeBy: '副驾',
    });
    const data = (result.structuredContent as { ok: boolean; data: Record<string, unknown> }).data as {
      version: number;
      synthesis_path: string;
      synthesis_sha256: string;
      audit_path: string;
      audit_entries: number;
      tracks: Array<{ label: string; branch: string | null; base_commit: string | null }>;
    };
    expect(data.version).toBe(1);
    expect(data.audit_entries).toBe(1);

    // 合成记录落盘了。
    const record = JSON.parse(fs.readFileSync(data.synthesis_path, 'utf8')) as {
      version: number;
      missionId: string;
      sections: Array<{ topic: string; adopted: boolean; sourceTrack: string | null }>;
      decision: string;
      dissent: string;
      madeBy: string;
      tracks: Array<{ label: string; taskId: string }>;
    };
    expect(record.version).toBe(1);
    expect(record.missionId).toBe(parent.id);
    expect(record.sections).toHaveLength(2);
    expect(record.decision).toBe('采纳架构师的分层方案');
    expect(record.dissent).toBe('实现者主张用缓存');
    expect(record.madeBy).toBe('副驾');
    expect(record.tracks.map((track) => track.taskId)).toEqual(derived.taskIds);

    // 审计账本：append-only 一行，且哈希与落盘文件对得上。
    const auditLines = fs
      .readFileSync(data.audit_path, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0);
    expect(auditLines).toHaveLength(1);
    const entry = JSON.parse(auditLines[0]) as {
      version: number;
      synthesisSha256: string;
      inputSummary: { sections: number; adopted: number; rejected: number; madeBy: string };
    };
    expect(entry.version).toBe(1);
    expect(entry.inputSummary).toEqual({
      sections: 2,
      adopted: 1,
      rejected: 1,
      decision: '采纳架构师的分层方案',
      dissent: '实现者主张用缓存',
      madeBy: '副驾',
    });
    expect(entry.synthesisSha256).toBe(data.synthesis_sha256);
    // 哈希真的等于文件内容的哈希（不是随手编的）。
    expect(entry.synthesisSha256).toBe(
      createHash('sha256').update(fs.readFileSync(data.synthesis_path)).digest('hex')
    );
  });

  it('④ 重复调用 = 新版本：synthesis.json 覆盖、version 递增、审计追加一行', async () => {
    const derived = await derive();
    finishTracks(derived.taskIds);

    const first = (await call(dualTrackSynthesizeTool, {
      missionId: parent.id,
      sections: [{ topic: '分层方式', adopted: true, source_track: '架构师', reason: '更贴合现状' }],
      decision: '第一稿',
    })).structuredContent as { data: { version: number; synthesis_path: string; audit_path: string } };

    const second = (await call(dualTrackSynthesizeTool, {
      missionId: parent.id,
      sections: [
        { topic: '分层方式', adopted: true, source_track: '架构师', reason: '更贴合现状' },
        { topic: '会话存储', adopted: true, source_track: '实现者', reason: '缓存更省事' },
      ],
      decision: '第二稿',
    })).structuredContent as {
      data: { version: number; synthesis_path: string; audit_path: string; audit_entries: number; synthesis_sha256: string };
    };

    expect(first.data.version).toBe(1);
    expect(second.data.version).toBe(2);
    expect(second.data.audit_entries).toBe(2);
    // 同一份文件被覆盖（路径不变），内容是第二稿。
    expect(second.data.synthesis_path).toBe(first.data.synthesis_path);
    const record = JSON.parse(fs.readFileSync(second.data.synthesis_path, 'utf8')) as {
      version: number;
      decision: string;
      sections: unknown[];
    };
    expect(record.version).toBe(2);
    expect(record.decision).toBe('第二稿');
    expect(record.sections).toHaveLength(2);
    // 审计账本两行（append-only），两行哈希各自对得上当时那一稿。
    const lines = fs
      .readFileSync(second.data.audit_path, 'utf8')
      .split('\n')
      .filter((line) => line.trim().length > 0);
    expect(lines).toHaveLength(2);
    expect((JSON.parse(lines[0]) as { version: number }).version).toBe(1);
    expect((JSON.parse(lines[1]) as { version: number }).version).toBe(2);
    expect((JSON.parse(lines[1]) as { synthesisSha256: string }).synthesisSha256).toBe(
      second.data.synthesis_sha256
    );
  });

  it('②quater 合成被拒：不是双轨 / 轨道未终态 / source_track 不是真实轨道', async () => {
    // 不是双轨派生的任务。
    await expect(
      call(dualTrackSynthesizeTool, {
        missionId: parent.id,
        sections: [{ topic: 'x', adopted: true, source_track: '架构师', reason: 'y' }],
        decision: '总裁决',
      })
    ).rejects.toMatchObject({ code: 'dualtrack_rejected' });

    // 轨道未终态。
    const derived = await derive();
    await expect(
      call(dualTrackSynthesizeTool, {
        missionId: parent.id,
        sections: [{ topic: 'x', adopted: true, source_track: '架构师', reason: 'y' }],
        decision: '总裁决',
      })
    ).rejects.toMatchObject({ code: 'dualtrack_rejected' });

    // 轨道终态了，但 source_track 不是真实轨道标签。
    finishTracks(derived.taskIds);
    await expect(
      call(dualTrackSynthesizeTool, {
        missionId: parent.id,
        sections: [{ topic: 'x', adopted: true, source_track: '不存在的轨道', reason: 'y' }],
        decision: '总裁决',
      })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
  });

  it('②quinquies 合成时 adopted=true 必须点名轨道；没点名 ⇒ invalid_arguments', async () => {
    const derived = await derive();
    finishTracks(derived.taskIds);
    await expect(
      call(dualTrackSynthesizeTool, {
        missionId: parent.id,
        sections: [{ topic: 'x', adopted: true, reason: 'y' }],
        decision: '总裁决',
      })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
  });

  it('②sext 合成落盘目录拼不出（mission_id 形状非法）⇒ invalid_arguments（防目录穿越）', async () => {
    await expect(
      call(dualTrackSynthesizeTool, {
        missionId: '../../etc/passwd',
        sections: [{ topic: 'x', adopted: false, reason: 'y' }],
        decision: '总裁决',
      })
    ).rejects.toMatchObject({ code: 'invalid_arguments' });
  });
});

/** 先派生一次双轨，回执里的两条轨道子任务 id。 */
async function derive(): Promise<{ taskIds: string[] }> {
  const result = await call(missionDualTrackTool, {
    missionId: parent.id,
    tracks: TRACKS,
    brief: BRIEF,
  });
  const data = (result.structuredContent as { data: { tracks: Array<{ task_id: string }> } }).data;
  return { taskIds: data.tracks.map((track) => track.task_id) };
}

/** 把两条轨道子任务推进到终态（合成的前提）。 */
function finishTracks(taskIds: readonly string[]): void {
  store.setState((state: WorldState) => ({
    ...state,
    missions: state.missions.map((mission) =>
      taskIds.includes(mission.id) ? { ...mission, phase: 'done' as const } : mission
    ),
  }));
}
