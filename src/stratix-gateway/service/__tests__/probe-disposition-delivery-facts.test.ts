/**
 * 文件职责：**失联判死路径上的交付事实**（@since task_1798409510735_1）——
 *   判死前取工作区事实 ⇒ 事实随失败原因带到编组相位判据 ⇒ hold 判据在那条路径上可达。
 *
 * what：本文件钉四件事 ——
 *   ① 处置节点：判死**前**读交付事实，读得到 ⇒ 失败理由带**事实信封**（可解码）；
 *      读不到 / 读口抛错 ⇒ 不带信封、判死照常（**不挡**既有处置）；
 *   ② 工作区事实读口：head / 基点 / 未提交改动数 ⇒ 事实信封（判据单源算交付状态）；
 *   ③ 编组回报面：失败原因带信封（工作区有未提交改动）⇒ `idle_timeout` 落 **hold**
 *      （编组留原相位，**不连坐 cancelled**）；
 *   ④ 零 WIP（没有信封 / 信封说工作区干净）⇒ 行为**逐字不变**（既有通道病改道）。
 *
 * 真机依据：task_1798406627999_3（CC）—— 失联探测 05:46:34 判死时 worker 的完整单提交
 *   `3d0fa2c8` **还没落**（提交时刻 05:49:08）⇒ 那一刻的成果形态是**工作区未提交改动**；
 *   编组 mission_1798403314022_24 仍被连坐烧成 `cancelled`（终态不可 reopen）。
 *
 * 禁止事项：
 *   1. 不 mock mission 写入面 —— 相位裁决必须真过一遍 core 状态机；
 *   2. 不断言「编组必须被取消」—— 有非空 WIP 时**恰恰不能**取消；
 *   3. 不在测试里另写一份判据 —— 判据只有 `src/core/mission/failed-delivery-disposition.ts` 一份。
 */

import { spawnSync } from 'child_process';

import {
  createMissionManager,
  decodeFailedDeliveryEnvelope,
  encodeFailedDeliveryEnvelope,
} from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView } from '../../../core/types';

import { settleMissionFromTaskReport } from '../mission-report';
import {
  createLostContactTimeoutDispositionNode,
  createWorkspaceDeliveryEnvelopeReader,
} from '../probe-dispatch-disposition';

const MISSION: MissionView = {
  id: 'mission_probe_wip',
  title: '失联判死但工作区有货的编组',
  phase: 'running',
  unitIds: [],
  createdAt: 1,
};

function makeStore(missions: readonly MissionView[] = [MISSION]): CoreStore {
  return createStore({ missions: [...missions] });
}

/** 失联判死的失败原因（人话证据 + 事实信封）。 */
function probeTimeoutOutput(envelope?: {
  readonly state: 'none' | 'formed' | 'unknown';
  readonly headCommit: string | null;
  readonly baseCommit: string | null;
  readonly dirtyPaths: number;
}): string {
  const base = '空闲超时：失联探测判定 timeout（最后活动=1798407374637，判定时刻=1798407994001，任务=task_p1）';
  // 信封**另起一行**（照处置节点的真实写法）：失败原因的第一行留给人读。
  return envelope ? `${base}\n${encodeFailedDeliveryEnvelope(envelope)}` : base;
}

describe('失联判死：判死前取交付事实（处置节点侧）', () => {
  it('① 读得到事实 ⇒ 失败理由带信封（可解码：状态 / head / 基点 / 未提交改动数）', () => {
    const reasons: string[] = [];
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({
        tasks: [{
          id: 'task_p1',
          status: 'running',
          missionId: 'm-1',
          workspace: { branch: 'stratix/task_p1', baseRef: 'origin/master' },
        }],
      }),
      failTask: (_taskId, reason) => {
        reasons.push(reason);
        return null;
      },
      readDeliveryEnvelope: (taskId, branch, baseRef) => ({
        state: 'none',
        headCommit: '2222222222222222222222222222222222222222',
        baseCommit: '1111111111111111111111111111111111111111',
        dirtyPaths: 3,
      }),
      logger: () => undefined,
    });

    expect(node.handle({
      task_id: 'task_p1',
      type: 'timeout',
      last_activity_at: 1,
      detected_at: 2,
      detail: '非活动超时',
    }).action).toBe('failed');

    expect(reasons).toHaveLength(1);
    // 分类码判据前缀逐字不变（引擎按它反推 idle_timeout）。
    expect(reasons[0]!.startsWith('空闲超时：')).toBe(true);
    // 判定证据仍在（事后查得出哪一拍、凭什么判死）。
    expect(reasons[0]).toContain('最后活动=1');
    expect(reasons[0]).toContain('判定时刻=2');
    // 交付事实随失败原因带下去（判据在下游拿得到事实）。
    const decoded = decodeFailedDeliveryEnvelope(reasons[0]!);
    expect(decoded?.state).toBe('none');
    expect(decoded?.dirtyPaths).toBe(3);
    expect(decoded?.headCommit).toBe('2222222222222222222222222222222222222222');
  });

  it('①-b 失败原因的第一行留给人读（机器事实不挤占判定证据那一行）', () => {
    const reasons: string[] = [];
    const node = createLostContactTimeoutDispositionNode({
      getState: () => ({
        tasks: [{ id: 'task_p1', status: 'running', missionId: 'm-1' }],
      }),
      failTask: (_taskId, reason) => {
        reasons.push(reason);
        return null;
      },
      readDeliveryEnvelope: () => ({
        state: 'none',
        headCommit: '2222222222222222222222222222222222222222',
        baseCommit: '1111111111111111111111111111111111111111',
        dirtyPaths: 3,
      }),
      logger: () => undefined,
    });

    node.handle({
      task_id: 'task_p1',
      type: 'timeout',
      last_activity_at: 1,
      detected_at: 2,
      detail: '非活动超时',
    });

    // 失败 Notice / 取消审计链都取第一行（firstLine）⇒ 第一行必须仍是人话。
    const firstLine = reasons[0]!.split('\n')[0]!;
    expect(firstLine.startsWith('空闲超时：')).toBe(true);
    expect(firstLine).toContain('最后活动=1');
    expect(firstLine).not.toContain('[交付事实]');
    // 信封在第二行。
    expect(reasons[0]!.split('\n')[1]).toContain('[交付事实]');
  });

  it('② 读不到事实（读口缺席 / 返回 null / 抛错）⇒ 失败理由不带信封，判死照常（不挡处置）', () => {
    for (const reader of [
      undefined,
      () => null,
      () => {
        throw new Error('git 读不出来');
      },
    ]) {
      const reasons: string[] = [];
      const node = createLostContactTimeoutDispositionNode({
        getState: () => ({ tasks: [{ id: 'task_p1', status: 'running', missionId: 'm-1' }] }),
        failTask: (_taskId, reason) => {
          reasons.push(reason);
          return null;
        },
        ...(reader ? { readDeliveryEnvelope: reader as never } : {}),
        logger: () => undefined,
      });

      const outcome = node.handle({
        task_id: 'task_p1',
        type: 'timeout',
        last_activity_at: 1,
        detected_at: 2,
        detail: '非活动超时',
      });

      expect(outcome.action).toBe('failed');
      expect(reasons).toHaveLength(1);
      expect(decodeFailedDeliveryEnvelope(reasons[0]!)).toBeNull();
    }
  });
});

describe('工作区交付事实读口（读工作区 git）', () => {
  /** 假 git（按 args 里的关键字应答；不落真仓库）。 */
  function fakeGit(handlers: {
    readonly head?: string;
    readonly reflog?: string;
    readonly mergeBase?: string;
    readonly status?: string;
  }): typeof spawnSync {
    return ((
      _command: string,
      args: readonly string[],
    ): ReturnType<typeof spawnSync> => {
      const joined = args.join(' ');
      const answer = (text: string): ReturnType<typeof spawnSync> =>
        ({ status: 0, stdout: text, stderr: '' } as unknown as ReturnType<typeof spawnSync>);
      if (joined.includes('rev-parse HEAD')) return answer(handlers.head ?? '');
      if (joined.includes('reflog show')) return answer(handlers.reflog ?? '');
      if (joined.includes('merge-base')) return answer(handlers.mergeBase ?? '');
      if (joined.includes('status')) return answer(handlers.status ?? '');
      return answer('');
    }) as unknown as typeof spawnSync;
  }

  it('③ 工作区有未提交改动（成果还没提交）⇒ 事实信封：state=none + dirty>0', () => {
    const reader = createWorkspaceDeliveryEnvelopeReader({
      dataDir: '/tmp/data',
      runner: fakeGit({
        head: '1111111111111111111111111111111111111111\n',
        reflog: 'branch: Created from 1111111111111111111111111111111111111111\n',
        status: 'M src/a.ts\0?? src/b.ts\0',
      }),
    });

    const envelope = reader('task_p1', 'stratix/task_p1', 'origin/master');
    expect(envelope?.state).toBe('none');
    expect(envelope?.dirtyPaths).toBe(2);
    expect(envelope?.baseCommit).toBe('1111111111111111111111111111111111111111');
  });

  it('④ 分支长过提交 ⇒ 事实信封：state=formed（提交级那把尺）', () => {
    const reader = createWorkspaceDeliveryEnvelopeReader({
      dataDir: '/tmp/data',
      runner: fakeGit({
        head: '3333333333333333333333333333333333333333\n',
        reflog: 'branch: Created from 1111111111111111111111111111111111111111\n',
        status: '',
      }),
    });

    const envelope = reader('task_p1', 'stratix/task_p1', 'origin/master');
    expect(envelope?.state).toBe('formed');
    expect(envelope?.dirtyPaths).toBe(0);
  });

  it('⑤ 工作区干净（零 WIP）⇒ 事实信封：state=none + dirty=0（判据据此走既有档）', () => {
    const reader = createWorkspaceDeliveryEnvelopeReader({
      dataDir: '/tmp/data',
      runner: fakeGit({
        head: '1111111111111111111111111111111111111111\n',
        reflog: 'branch: Created from 1111111111111111111111111111111111111111\n',
        status: '',
      }),
    });

    const envelope = reader('task_p1', 'stratix/task_p1', 'origin/master');
    expect(envelope?.state).toBe('none');
    expect(envelope?.dirtyPaths).toBe(0);
  });

  it('⑥ git 读不出来（工作区不在 / git 失败）⇒ 事实判不了（null），绝不猜成「零交付」', () => {
    const reader = createWorkspaceDeliveryEnvelopeReader({
      dataDir: '/tmp/data',
      runner: fakeGit({}),
    });

    expect(reader('task_p1', 'stratix/task_p1', 'origin/master')).toBeNull();
  });

  it('⑥-b reflog 被剪掉 ⇒ 退 merge-base 取基点（fork point）', () => {
    const reader = createWorkspaceDeliveryEnvelopeReader({
      dataDir: '/tmp/data',
      runner: fakeGit({
        head: '3333333333333333333333333333333333333333\n',
        reflog: '',
        mergeBase: '1111111111111111111111111111111111111111\n',
        status: '',
      }),
    });

    const envelope = reader('task_p1', 'stratix/task_p1', 'origin/master');
    expect(envelope?.baseCommit).toBe('1111111111111111111111111111111111111111');
    expect(envelope?.state).toBe('formed');
  });

  it('⑥-c merge-base 落回 head（基点其实没查出来）⇒ 基点判不了（state=unknown），不猜成「零交付」', () => {
    // why 这条要钉：baseRef 缺省是 `HEAD` ⇒ `merge-base HEAD HEAD` 恒等于 head；
    //   拿它当基点会把「没查出来」说成「head == base ⇒ 零交付」（state=none）——
    //   那是猜不是事实 ⇒ 必须落 `unknown`（判不了 ≠ 判没了）。
    const reader = createWorkspaceDeliveryEnvelopeReader({
      dataDir: '/tmp/data',
      runner: fakeGit({
        head: '1111111111111111111111111111111111111111\n',
        reflog: '',
        mergeBase: '1111111111111111111111111111111111111111\n',
        status: 'M src/a.ts\0',
      }),
    });

    const envelope = reader('task_p1', 'stratix/task_p1', null);
    expect(envelope?.baseCommit).toBeNull();
    expect(envelope?.state).toBe('unknown');
    // 未提交改动数照样读得到（这一维不依赖基点）。
    expect(envelope?.dirtyPaths).toBe(1);
  });
});

describe('编组回报面：失联判死 + 非空 WIP ⇒ hold（不连坐 cancelled）', () => {
  it('⑦ 失败原因带信封（工作区有未提交改动）⇒ 编组留原相位，不连坐 cancelled', () => {
    const store = makeStore();
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_p1',
      status: 'failed',
      missionId: MISSION.id,
      output: probeTimeoutOutput({
        state: 'none',
        headCommit: '2222222222222222222222222222222222222222',
        baseCommit: '2222222222222222222222222222222222222222',
        dirtyPaths: 3,
      }),
    });

    // 相位断言落在**编组相位**上：留原相位（hold，可重派），不是墓碑。
    expect(store.getState().missions[0]?.phase).toBe('running');
    expect(store.getState().missions[0]?.phase).not.toBe('cancelled');
    expect(outcome.kind).toBe('infrastructure_failure');
    // 留痕：hold 档写检查点（绝不静默）。
    const checkpoints = store.getState().missions[0]?.checkpoints ?? [];
    expect(checkpoints.some((entry) => entry.note.includes('task_p1'))).toBe(true);
    // 没有取消审计链。
    expect(checkpoints.some((entry) => entry.note.includes('取消（cancelled）：来源=task-failed'))).toBe(false);
  });

  it('⑧ 失败原因带信封（分支长过提交）⇒ 同样 hold（提交级那把尺）', () => {
    const store = makeStore();
    const mission = createMissionManager({ store });

    settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_p1',
      status: 'failed',
      missionId: MISSION.id,
      output: probeTimeoutOutput({
        state: 'formed',
        headCommit: '3333333333333333333333333333333333333333',
        baseCommit: '1111111111111111111111111111111111111111',
        dirtyPaths: 0,
      }),
    });

    expect(store.getState().missions[0]?.phase).toBe('running');
  });

  it('⑨ 零 WIP（没有信封）⇒ 行为逐字不变（既有通道病改道：落 awaiting_review，不落 cancelled）', () => {
    const store = makeStore();
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_p1',
      status: 'failed',
      missionId: MISSION.id,
      output: probeTimeoutOutput(),
    });

    expect(outcome.kind).toBe('settled');
    expect(store.getState().missions[0]?.phase).toBe('awaiting_review');
  });

  it('⑩ 零 WIP（信封说工作区干净 + 没有提交）⇒ 行为逐字不变（同样走既有通道病改道）', () => {
    const store = makeStore();
    const mission = createMissionManager({ store });

    const outcome = settleMissionFromTaskReport({ store, mission }, {
      taskId: 'task_p1',
      status: 'failed',
      missionId: MISSION.id,
      output: probeTimeoutOutput({
        state: 'none',
        headCommit: '1111111111111111111111111111111111111111',
        baseCommit: '1111111111111111111111111111111111111111',
        dirtyPaths: 0,
      }),
    });

    expect(outcome.kind).toBe('settled');
    expect(store.getState().missions[0]?.phase).toBe('awaiting_review');
  });
});
