/**
 * 单测：**mission 管线的段 repo 随档往返**（task_1798252230126_6）——
 *
 * 钉三件事（world-snapshot 纯函数口径，不碰文件系统）：
 *   ① 序列化：world 段带 repo 键落档，主仓段**不写 repo 键**（老档形状零变化）；
 *   ② 解析：老档段缺 repo 键 = 主仓缺省（纯加键，不升 WORLD_SNAPSHOT_VERSION）；
 *   ③ 宽进：词表外的脏 repo 值按主仓落，不整条丢弃（世界态宽容解析同先例）。
 *
 * @since task_1798252230126_6（段仓归属随档 · 缺键归主仓）。
 */

import { DEFAULT_INSTANCE_ID, WORLD_INSTANCE_ID } from '@stratix/task-engine';
import { createStore } from '../../../core/store';
import { segmentRepo } from '../../../core/mission';
import {
  buildWorldSnapshot,
  parseWorldSnapshot,
  WORLD_SNAPSHOT_VERSION,
} from '../world-snapshot';
import type { MissionPipeline } from '../../../core/mission';

const NOW = 1_800_000_000_000;

/** 一条混仓管线夹具（缺省主仓段 + 显式 world 段并排）。 */
function mixedPipeline(): MissionPipeline {
  return {
    id: 'pipeline_t26_6_1',
    title: '跨仓两段',
    segments: [
      { missionId: 'mission_a', status: 'done' },
      { missionId: 'mission_b', repo: 'world', status: 'pending' },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe('mission 管线 · 段 repo 随档往返（task_1798252230126_6）', () => {
  it('① 序列化 → ② 解析：world 段带 repo 落档；老档缺 repo 键 = 主仓缺省', () => {
    const snapshot = buildWorldSnapshot({
      state: createStore().getState(),
      now: NOW,
      characterCreatedAt: () => NOW,
      pipelines: [mixedPipeline()],
    });
    // 版本钉：纯加键不升版本。
    expect(snapshot.version).toBe(WORLD_SNAPSHOT_VERSION);
    const [rawMain, rawWorld] = snapshot.pipelines![0].segments;
    // 主仓段不写 repo 键（老档形状零变化）；world 段带键。
    expect(rawMain).toEqual({ missionId: 'mission_a', status: 'done' });
    expect(rawWorld).toEqual({ missionId: 'mission_b', repo: 'world', status: 'pending' });

    // 落档 → 读回：段形状与路由口径原样回来。
    const restored = parseWorldSnapshot(JSON.parse(JSON.stringify(snapshot)));
    expect(restored).not.toBeNull();
    const segments = restored!.pipelines![0].segments;
    expect(segments).toHaveLength(2);
    expect(segments[0]).toEqual({ missionId: 'mission_a', status: 'done' });
    expect(segments[1]).toEqual({ missionId: 'mission_b', repo: 'world', status: 'pending' });
    expect(segmentRepo(segments[0])).toBe('stratix');
    expect(segmentRepo(segments[1])).toBe('world');
  });

  it('③ 老档宽进：段缺 repo 键 / repo 值越界 → 都按主仓落（不整条丢弃）', () => {
    const restored = parseWorldSnapshot({
      version: WORLD_SNAPSHOT_VERSION,
      savedAt: NOW,
      missions: [],
      characters: [],
      pipelines: [
        {
          id: 'pipeline_old',
          segments: [
            { missionId: 'mission_old_a', status: 'pending' }, // 老档：没有 repo 键
            { missionId: 'mission_old_b', repo: 'nope', status: 'active' }, // 脏值
          ],
          createdAt: NOW,
          updatedAt: NOW,
        },
      ],
    });
    expect(restored).not.toBeNull();
    const segments = restored!.pipelines![0].segments;
    expect(segments[0]).toEqual({ missionId: 'mission_old_a', status: 'pending' });
    // 脏值按主仓落（不写 repo 键），整条管线不被丢弃。
    expect(segments[1]).toEqual({ missionId: 'mission_old_b', status: 'active' });
    expect(segmentRepo(segments[1])).toBe('stratix');
  });

  it('路由常量钉：实例 id 与 task-engine 单源同一出处（wsp_sandbox / wsp_world）', () => {
    expect(DEFAULT_INSTANCE_ID).toBe('wsp_sandbox');
    expect(WORLD_INSTANCE_ID).toBe('wsp_world');
  });
});
