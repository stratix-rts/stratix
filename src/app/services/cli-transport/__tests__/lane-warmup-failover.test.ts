/**
 * 单测：**预热失败的池级改道纯函数**（@since task_1798430768293_14 · mission_1798419025184_65）。
 *
 * 钉住三件事（接线面见 src/app/__tests__/task-service-lane-failover.test.ts）：
 *   ① `LANE_FAILOVER_MAX = 2`（同任务改道上限：原池 + 2 次 = 最多 3 池）；
 *   ② `laneFailoverExhaustedReason`：一池 ⇒ 与 `laneWarmupRejectReason` **逐字相同**（既有守卫的
 *      `车道预热失败:` 标记不动）；多池 ⇒ 聚合全部死因 + 停止原因；
 *   ③ `laneFailoverStepText`：原池 + 死因码 + 改道目标 + 次序，200 码点内（core 会话 step 的上限）。
 */

import {
  LANE_FAILOVER_MAX,
  LANE_FAILOVER_STEP_LABEL,
  laneFailoverExhaustedReason,
  laneFailoverStepText,
  laneWarmupRejectReason,
  type LaneWarmupOutcome,
} from '../lane-warmup';

const DEAD: LaneWarmupOutcome = {
  attempted: true,
  ok: false,
  elapsedMs: 12,
  detail: '预热 ping 失败：连接被拒绝；死因=endpoint_unreachable（端点不可达）',
  failureCode: 'endpoint_unreachable',
};

describe('预热失败改道：常量', () => {
  test('① 改道上限 2 次（原池 + 2 = 3 池）；留痕事件名 lane_failover', () => {
    expect(LANE_FAILOVER_MAX).toBe(2);
    expect(LANE_FAILOVER_STEP_LABEL).toBe('lane_failover');
  });
});

describe('预热失败改道：失败原因聚合', () => {
  test('② 一池 ⇒ 与 laneWarmupRejectReason 逐字相同（单池拒派口径不变）', () => {
    expect(laneFailoverExhaustedReason([{ lane: 'qwen', detail: DEAD.detail, failureCode: DEAD.failureCode }])).toBe(
      laneWarmupRejectReason('qwen', DEAD)
    );
  });

  test('② 多池 ⇒ 失败标记 + 按死亡顺序聚合 + 停止原因', () => {
    expect(
      laneFailoverExhaustedReason(
        [
          { lane: 'qwen', detail: 'A', failureCode: 'cold_start_timeout' },
          { lane: 'dsh', detail: 'B', failureCode: 'endpoint_unreachable' },
          { lane: 'glm', detail: 'C', failureCode: 'cold_start_timeout' },
        ],
        { reroutes: 2, stop: 'limit' }
      )
    ).toBe('车道预热失败:qwen：A；dsh：B；glm：C（连续 3 池预热全死，改道 2 次；停止=limit）');
    // 不给停止信息 ⇒ 只有池数，不编「停止=…」。
    expect(laneFailoverExhaustedReason([{ lane: 'qwen', detail: 'A' }, { lane: 'dsh', detail: 'B' }])).toBe(
      '车道预热失败:qwen：A；dsh：B（连续 2 池预热全死）'
    );
  });

  test('② 空死因链 ⇒ 仍带失败标记（不抛、不返回空串）', () => {
    expect(laneFailoverExhaustedReason([])).toMatch(/^车道预热失败:/);
  });
});

describe('预热失败改道：留痕文案', () => {
  test('③ 原池 + 死因码 + 目标（角色 / CLI / 池 / 车道）+ 次序；不带探针全文（200 码点内）', () => {
    const text = laneFailoverStepText({
      from: { lane: 'qwen', detail: 'x'.repeat(300), failureCode: 'cold_start_timeout' },
      to: { characterId: 'ch-dsh', kind: 'dsh', pool: 'dsh', lane: 'lane-b' },
      attempt: 1,
    });
    expect(text).toBe(
      '车道 qwen 预热失败（死因=cold_start_timeout）⇒ 改道角色 ch-dsh（dsh，池 dsh，车道 lane-b）；第 1/2 次改道'
    );
    expect([...text].length).toBeLessThanOrEqual(200);
  });

  test('③ 缺省值如实：探针没给死因码 ⇒ unknown；池没登记 ⇒ 池未登记；目标不属车道 ⇒ 无车道', () => {
    expect(
      laneFailoverStepText({
        from: { lane: 'a', detail: 'd' },
        to: { characterId: 'c', kind: 'kimi', lane: null },
        attempt: 2,
        max: 5,
      })
    ).toBe('车道 a 预热失败（死因=unknown）⇒ 改道角色 c（kimi，池未登记，无车道）；第 2/5 次改道');
  });
});
