/**
 * 文件职责：编组任务（mission）**终态历史的保留期与淘汰顺序**的守卫测试
 *   （task_1797182697845_38 —— 真机事故 2026-12-14 00:54，实例 wsp_sandbox：
 *   `stratix_mission_complete` 关单成功后按回执里的 poll 建议调 `stratix_mission_status`，
 *   `mission_1796617749605_97`（创建于 12-07 12:29）与 `mission_1796696777398_10`（创建于 12-08 10:26）
 *   均回 `mission_not_found` ⇒ 关单回执的 poll 建议自打脸）。
 *
 * 输入：真实 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 关单 / 建单必须真的过一遍 core 状态机（淘汰发生在 core 的建单路径里，
 *      打桩就测不到「谁被挤掉」）；
 *   2. 不复用全局 worldStore —— 每个用例一份隔离的 store，跑完即弃。
 *
 * 判据（与 docs/MCP-SPEC.md §2.6 / §2.22 的保留期口径一一对应）：
 *   ① 关单后**立即** status 可查（done 相位）—— 回执里的 poll 建议当场成立；
 *   ② 关单后**再建一条**（触发挤位）⇒ 刚关的那条**仍可查**（名册里有更早收尾的终态历史可淘汰时）；
 *   ③ 挤位淘汰的是**最早收尾**的终态单（不是创建最早的那条）—— 淘汰顺序 = 收尾先后；
 *   ④ 可见集合口径一致：`stratix_world_snapshot` 的 missions 段与 `stratix_mission_status`
 *      的列表模式读的是**同一份名册**。
 */

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { MAX_MISSIONS, type MissionView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { missionCompleteTool, missionCreateTool, missionStatusTool } from '../tools/mission';
import { worldSnapshotTool } from '../tools/world';
import type { McpHost } from '../types';

/** 一份隔离的世界态（一个单位够用了 —— 建单要有个真单位才接得了单）。 */
function makeStore(missions: MissionView[]): CoreStore {
  return createStore({
    characters: [
      { id: 'ch_kimi', name: 'Kimi', persona: '你是 Kimi', level: 7, experience: 120, agentKind: 'kimi' },
    ],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    missions,
    tasks: [],
  });
}

/** 造一条在办（pending）编组任务 —— 终态历史腾位时它一条都不能被丢。 */
function pendingMission(index: number): MissionView {
  return {
    id: `mission_pending_${index}`,
    title: `在办 ${index}`,
    phase: 'pending',
    unitIds: [],
    createdAt: 10_000 + index,
  };
}

/** 造一条待复核（awaiting_review）编组任务 —— 关单（done）的前一相位。 */
function awaitingReviewMission(id: string, createdAt: number): MissionView {
  return {
    id,
    title: `待复核 ${id}`,
    phase: 'awaiting_review',
    unitIds: [],
    createdAt,
  };
}

/** 造一条已关单（done）的终态历史。 */
function doneMission(id: string, createdAt: number): MissionView {
  return {
    id,
    title: `已关单 ${id}`,
    phase: 'done',
    unitIds: [],
    createdAt,
  };
}

describe('编组任务终态历史：保留期与淘汰顺序（task_1797182697845_38）', () => {
  let store: CoreStore;
  let stopRuntime: (() => void) | undefined;

  const boot = (missions: MissionView[]): McpHost => {
    stopRuntime?.();
    store = makeStore(missions);
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
    return createCoreMcpHost({ store, dispatch: emitCommand });
  };

  afterEach(() => {
    stopRuntime?.();
    stopRuntime = undefined;
  });

  const callComplete = async (host: McpHost, missionId: string): Promise<void> => {
    const result = await missionCompleteTool.handler({ mission_id: missionId }, host);
    const envelope = result.structuredContent as { ok: boolean; data: { phase: string } };
    expect(envelope.ok).toBe(true);
    expect(envelope.data.phase).toBe('done');
  };

  const readPhase = async (host: McpHost, missionId: string): Promise<string | null> => {
    try {
      const result = await missionStatusTool.handler({ mission_id: missionId }, host);
      const envelope = result.structuredContent as { ok: boolean; data: { mission?: { phase: string } } };
      return envelope.data.mission?.phase ?? null;
    } catch (error) {
      expect((error as McpToolError).code).toBe('mission_not_found');
      return null;
    }
  };

  const callCreate = async (host: McpHost, title: string): Promise<string> => {
    const result = await missionCreateTool.handler({ title, units: ['unit_kimi'] }, host);
    const envelope = result.structuredContent as { ok: boolean; data: { mission_id: string } };
    expect(envelope.ok).toBe(true);
    return envelope.data.mission_id;
  };

  it('① 关单后立即 status 可查（done 相位）—— 关单回执里的 poll 建议当场成立', async () => {
    const host = boot([awaitingReviewMission('mission_target', 1000)]);

    await callComplete(host, 'mission_target');

    expect(await readPhase(host, 'mission_target')).toBe('done');
  });

  it('② 关单后再建一条（挤位）⇒ 刚关的那条仍可查，被挤掉的是更早收尾的终态历史', async () => {
    // 名册正好到上限（100 条 = 每副本的 MAX_MISSIONS）：
    //   目标单（最靠前、待复核）+ 一条更早收尾的终态历史 + 98 条在办。
    //   修前：目标单一关单就成了「最靠前的终态条」⇒ 下一个建单把它挤掉 ⇒ poll 建议自打脸。
    //   修后：目标单进终态即移尾 ⇒ 挤位丢的是**更早收尾**的那条历史。
    const host = boot([
      awaitingReviewMission('mission_target', 1000),
      doneMission('mission_older_done', 2000),
      ...Array.from({ length: MAX_MISSIONS - 2 }, (_, index) => pendingMission(index)),
    ]);
    expect(store.getState().missions).toHaveLength(MAX_MISSIONS);

    await callComplete(host, 'mission_target');
    await callCreate(host, '挤掉一条老历史');

    expect(await readPhase(host, 'mission_target')).toBe('done');
    expect(await readPhase(host, 'mission_older_done')).toBeNull();
    expect(store.getState().missions).toHaveLength(MAX_MISSIONS);
  });

  it('③ 挤位淘汰的是**最早收尾**的终态单（不是创建最早的那条）', async () => {
    // 三条待复核的任务按**创建顺序**排（X 最早创建、Z 最晚创建），但按**收尾顺序**倒着关
    // （先关 Z）—— 淘汰顺序必须是收尾先后：先被挤掉的是**最早收尾**的 Z。
    const host = boot([
      awaitingReviewMission('mission_x', 1000),
      awaitingReviewMission('mission_y', 2000),
      awaitingReviewMission('mission_z', 3000),
      ...Array.from({ length: MAX_MISSIONS - 3 }, (_, index) => pendingMission(index)),
    ]);

    await callComplete(host, 'mission_z');
    await callComplete(host, 'mission_y');
    await callComplete(host, 'mission_x');
    await callCreate(host, '挤掉最早收尾的那条');

    expect(await readPhase(host, 'mission_z')).toBeNull(); // 最早收尾 ⇒ 先被挤掉
    expect(await readPhase(host, 'mission_y')).toBe('done');
    expect(await readPhase(host, 'mission_x')).toBe('done');
  });

  it('④ 被挤出保留期后 status 回 mission_not_found，且文案说清是名册容量淘汰', async () => {
    const host = boot([
      awaitingReviewMission('mission_target', 1000),
      doneMission('mission_older_done', 2000),
      ...Array.from({ length: MAX_MISSIONS - 2 }, (_, index) => pendingMission(index)),
    ]);
    await callComplete(host, 'mission_target');
    await callCreate(host, '挤掉一条老历史');

    let failure: McpToolError | null = null;
    try {
      await missionStatusTool.handler({ mission_id: 'mission_older_done' }, host);
    } catch (error) {
      failure = error as McpToolError;
    }
    expect(failure).not.toBeNull();
    expect(failure?.code).toBe('mission_not_found');
    expect(failure?.message).toContain('mission_older_done');
    // 文案要点名「名册容量淘汰」这条口径 —— 不让调用方以为是 id 写错了。
    expect(failure?.message).toContain('不在名册里');
    expect(failure?.hint).toContain('名册');
  });

  it('⑤ 口径一致：world_snapshot 的 missions 段与 mission_status 列表模式读的是同一份名册', async () => {
    const host = boot([
      awaitingReviewMission('mission_target', 1000),
      doneMission('mission_older_done', 2000),
      ...Array.from({ length: MAX_MISSIONS - 2 }, (_, index) => pendingMission(index)),
    ]);

    const status = await missionStatusTool.handler({ limit: MAX_MISSIONS }, host);
    const statusData = (status.structuredContent as {
      data: { missions: { items: Array<{ id: string }>; total: number } };
    }).data;
    const snapshot = await worldSnapshotTool.handler(
      { filters: { domains: ['missions'], limit: MAX_MISSIONS } },
      host
    );
    const snapshotData = (snapshot.structuredContent as {
      data: { missions: { items: Array<{ id: string }>; total: number } };
    }).data;

    expect(statusData.missions.total).toBe(MAX_MISSIONS);
    expect(snapshotData.missions.total).toBe(MAX_MISSIONS);
    expect(new Set(statusData.missions.items.map((item) => item.id))).toEqual(
      new Set(snapshotData.missions.items.map((item) => item.id))
    );
  });
});
