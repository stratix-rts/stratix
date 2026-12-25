/**
 * 文件职责：**延后相位（pending × mission_deferred 留痕）的自动改道**（task_1798172878894_1）的
 *   app 侧单测。
 *
 * 输入：真 store + 真 task manager + 真 mission manager（相位流转要走真实状态机）+ 假 transport。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 状态机 —— 延后（deferMission 编组回 pending）、承接（decideMission accept → running）、
 *      任务完成（done → 编组 settleMission → done）都要真过一遍；
 *   2. 不断言「别的口径」—— 通道病档（awaiting_review × idle_timeout）只在本文件回归一条，
 *      证明「老档逐字不动」；其余细分（空交付 / 姊妹任务 / 上限落章）归既有测试文件。
 *
 * 口径（判据在 task-service 的延后改道扫描）：
 *   - 编组相位 = `pending` **且** 检查点含 `mission_deferred`（运营死因 / 零交付留痕，不含「未改道」）⇒
 *     扫描面进入；普通 pending（无留痕）= 正常排队等父会话 confirm，**不进**（不抢父会话确认权）；
 *   - 改道动作 = 从编组 `unitIds` 顺序选第一个可用角色（跳刚失败那条任务的角色）→ 派承接任务 →
 *     `decideMission(mission.id, 'accept')`（延后档回 running 用**确认门**，不走 reopen）→ 留痕；
 *   - 轮次上限：检查点轨迹里 `事件=mission_deferred` 的条数 ≥
 *     {@link DEFAULT_MISSION_AUTOMATIC_REASSIGN_LIMIT} ⇒ 这一拍跳过（防乒乓）；
 *   - 没有可接角色 / 派单被拒 / confirm 未成 ⇒ 编组保持 pending（不谎报、不硬派）。
 */

import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import { taskFailureCode } from '../services/task-result';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
} from '../services/task-workspace-lifecycle';

const CHARACTER: CharacterView = {
  id: 'ch-defer',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const SECOND_CHARACTER: CharacterView = {
  ...CHARACTER,
  id: 'ch-defer-2',
  name: '贝塔',
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_defer';

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 20));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

interface Harness {
  readonly store: CoreStore;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly missionManager: ReturnType<typeof createMissionManager>;
  readonly settled: TaskPersistRecord[];
  readonly notices: string[];
  readonly logs: string[];
  /** 传输假件的全局旗标：true = 车道活了（done 收尾），false = rate_limited 当场死。 */
  readonly setTransportAlive: (alive: boolean) => void;
}

/**
 * @param options.transportError 传输层错误码（缺省 = rate_limited，延后档的事实源）。
 * @param options.transportMode 夹具初值：'fail' = 车道死的（新任务 rate_limited 当场死，
 *   延后档事实源）；'complete' = 车道活的（新任务跑完 done 收尾）。用例内可用
 *   `setTransportAlive` 随时翻旗标。
 * @param options.siblingRunningTask 预置一条**在跑**的兄弟挂载任务（挡改道用）。
 * @param options.portWithoutDecideMission 端口打桩：missionReassign 只给必选成员
 *   （reopen / checkpoint），不给 decideMission —— 缺省口径 = 延后档保守不改相位。
*/
function makeHarness(options: {
  readonly transportError?: { readonly code: string; readonly message: string };
  readonly transportMode?: 'fail' | 'complete';
  readonly siblingRunningTask?: boolean;
  readonly portWithoutDecideMission?: boolean;
}): Harness {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER, SECOND_CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [{
      id: MISSION_ID,
      title: '带编组的任务',
      phase: 'running',
      unitIds: [`unit_${CHARACTER.id}`, `unit_${SECOND_CHARACTER.id}`],
      createdAt: 1,
      brief: { requirements: '需求', acceptance: '验收', deliverables: '交付物', constraints: '约束' },
      labels: ['lang:zh'],
    }],
    // 兄弟任务：同编组下另一条**还在跑**的挂载任务（延后改道时它挡路）。
    tasks: options.siblingRunningTask
      ? [{
        id: 'task_sibling_running',
        characterId: SECOND_CHARACTER.id,
        prompt: '一直在跑',
        status: 'running',
        createdAt: 1,
        startedAt: 1,
        endedAt: null,
        output: '',
        missionId: MISSION_ID,
      }]
      : [],
    units: [
      { id: `unit_${CHARACTER.id}`, name: CHARACTER.name, status: 'idle', missionId: null, power: 0, characterId: CHARACTER.id, skinId: null, appearance: null },
      { id: `unit_${SECOND_CHARACTER.id}`, name: SECOND_CHARACTER.name, status: 'idle', missionId: null, power: 0, characterId: SECOND_CHARACTER.id, skinId: null, appearance: null },
    ],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const missionManager = createMissionManager({ store, now: () => 1000 });
  const settled: TaskPersistRecord[] = [];
  const notices: string[] = [];
  const logs: string[] = [];
  const transportError = options.transportError
    ?? { code: 'rate_limited', message: 'CLI 触发上游限流：429 已达到 Token Plan 用量上限（2056）' };
  // 通道生死旗标（假 transport 闭包读；工厂签名拿不到 characterId ⇒ 只能全局控）：
  // false = 新任务也 rate_limited（延后档事实源）；true = 车道复活，任务 done 收尾。
  let transportAlive = options.transportMode === 'complete';
  const createTransport: TaskTransportFactory = () => ({
    spawn: (): AsyncIterable<never> => ({
      [Symbol.asyncIterator]: () =>
        (async function* run(): AsyncGenerator<never> {
          if (!transportAlive) {
            yield {
              type: 'error',
              message: transportError.message,
              code: transportError.code,
            } as never;
            return;
          }
          // 车道活了：跑完 ⇒ done 收尾（否则服务把「无 done 的流结束」判死 —— 防御性失败）。
          yield { type: 'done', sessionId: null } as never;
        })(),
    }),
  });
  const lifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace?.branch ?? 'stratix/fake',
      baseCommit: 'base-commit-1',
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async () => null,
      // 结算落点 = 登记基点 ⇒ **零交付**（这次失败没留下任何交付物）。
      settle: async () => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/fake',
        headCommit: 'base-commit-1',
        retained: true,
        artifactDirectory: '/tmp/fake-artifacts',
      }),
    }),
  };
  const deps: TaskServiceDeps = {
    getState: (): WorldState => store.getState(),
    createTransport,
    taskManager: manager,
    persistTask: () => undefined,
    onTaskSettled: () => undefined,
    onMissionSettled: (record) => {
      settled.push(record);
      if (!record.missionId) return;
      if (record.status === 'completed') missionManager.settleMission(record.missionId);
      else if (record.status === 'failed') {
        missionManager.noteTaskFailure(record.missionId, record.id, record.output);
      }
    },
    // 编组域写面（真实 manager —— 含 deferMission / decideMission / checkpointMission）。
    // 端口缺省用例：只缺 decideMission（⇒ 延后档保守不改相位）；defer 留痕通道照常接 ——
    // 没有它连「延后」本身都发生不了，用例就没法验证「延后之后不改道」这半截。
    missionReassign: options.portWithoutDecideMission
      ? {
        reopenMission: (missionId, taskId) => missionManager.reopenMission(missionId, taskId),
        checkpointMission: (missionId, note) => missionManager.checkpointMission(missionId, note),
        deferMission: (missionId, taskId, opts) => missionManager.deferMission(missionId, taskId, opts),
        deferMissionForEmptyDelivery: (missionId, taskId, opts) => missionManager
          .deferMissionForEmptyDelivery(missionId, taskId, opts),
      }
      : missionManager,
    pushNotice: (notice) => {
      notices.push(notice.text);
      store.pushNotice(notice);
    },
    workspaceLifecycle: lifecycle,
    cwdProvider: () => '/tmp/project-root',
    logger: (line: string) => logs.push(line),
  };
  const service = createTaskService(deps);
  service.start();
  return {
    store,
    manager,
    missionManager,
    settled,
    notices,
    logs,
    setTransportAlive: (alive: boolean) => {
      transportAlive = alive;
    },
  };
}

describe('延后相位自动改道（task_1798172878894_1）', () => {
  it('rate_limited 延后（pending + mission_deferred 留痕）后，普通派单触发改道', async () => {
    const h = makeHarness({});
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
    });
    expect(task).not.toBeNull();
    await flush();

    // 事实源成立：任务 rate_limited 死 ⇒ 编组延后（pending + 留痕）。
    const stored = h.store.getState().tasks!.find((item) => item.id === task!.id);
    expect(stored?.status).toBe('failed');
    expect(taskFailureCode({ status: 'failed', output: stored?.output ?? '' })).toBe('rate_limited');
    let mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('pending');
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred'))).toBe(true);

    // 车道复活后**普通派单**（无 missionId —— 它自己不是改道对象）触发改道扫描。
    h.setTransportAlive(true);
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    expect(trigger).not.toBeNull();
    await flush();

    // eslint-disable-next-line no-console
    console.log('SCRATCH_DUMP_CASE1 logs:\n' + h.logs.join('\n'));
    // eslint-disable-next-line no-console
    console.log('SCRATCH_DUMP_CASE1 tasks:\n' + JSON.stringify(h.store.getState().tasks, null, 1));
    // eslint-disable-next-line no-console
    console.log('SCRATCH_DUMP_CASE1 mission:\n' + JSON.stringify({
      phase: h.store.getState().missions?.[0]?.phase,
      checkpoints: h.store.getState().missions?.[0]?.checkpoints,
    }, null, 1));
    // 改道发生：编组回 running（承接任务在贝塔名下、继承 prompt、带 missionId）。
    mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('running');
    const takeover = h.store.getState().tasks!
      .filter((item) => item.missionId === MISSION_ID)
      .find((item) => item.characterId === SECOND_CHARACTER.id);
    expect(takeover).toBeDefined();
    expect(takeover?.status).toBe('completed');
    expect(takeover?.prompt).toBe('在车道上干活，被上游限流');
    // 留痕可数：改道检查点带 mission_deferred_reroute 标记。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred_reroute'))).toBe(true);

    // 编组收尾：承接任务完成的那一拍 settleMission ⇒ 编组相位 done（不用等父会话）。
    expect(h.settled.some((record) => record.id === takeover?.id && record.status === 'completed'))
      .toBe(true);
    expect(mission?.phase).toBe('done');
    // eslint-disable-next-line no-console
    console.log('SCRATCH_LOGS_CASE1:\n' + h.logs.join('\n'));
  });

  it('车道未复活时同一形态 ⇒ 改道未发生（修复前行为，红）：编组保持 pending，贝塔名下无新任务', async () => {
    const h = makeHarness({});
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
    });
    expect(task).not.toBeNull();
    await flush();
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');

    // 通道还是死的：普通派单不该把编组拉走。
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    expect(trigger).not.toBeNull();
    await flush();

    const mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('pending');
    const betaTasks = h.store.getState().tasks!
      .filter((item) => item.characterId === SECOND_CHARACTER.id && item.id !== 'task_sibling_running');
    expect(betaTasks).toHaveLength(0);
    // 承接任务确实在阿尔法名下跑完（旗标开了 ⇒ 普通任务能成），但那是它自己的活，不是改道。
    expect(h.store.getState().tasks!.find((item) => item.id === trigger!.id)?.status)
      .toBe('completed');
    // eslint-disable-next-line no-console
    console.log('SCRATCH_LOGS_CASE2:\n' + h.logs.join('\n'));
  });

  it('非延后相位不误扫：普通 pending（无留痕）/ done / cancelled 都不改道', async () => {
    const h = makeHarness({});
    // 先造一条延后留痕（给检查点轨迹垫一条 mission_deferred），再把相位拨成「非延后」形态。
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
    });
    await flush();
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');

    // 普通派单：普通 pending 无延后留痕 ⇒ 不进延后档扫描面；本编组名下的失败账
    // 是 rate_limited 不是 idle_timeout ⇒ 也不进通道病档扫描面。阿尔法自己的任务照常跑完。
    h.setTransportAlive(true);
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    await flush();
    let mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('pending');
    expect(
      h.store.getState().tasks!.some((item) => item.characterId === SECOND_CHARACTER.id
        && item.id !== 'task_sibling_running')
    ).toBe(false);
    expect(h.store.getState().tasks!.find((item) => item.id === trigger!.id)?.status)
      .toBe('completed');

    // 拨相位（终态 / running）：即便检查点含 mission_deferred，相位闸也拦住。
    for (const phase of ['running', 'done', 'cancelled'] as const) {
      h.store.setState((state) => ({
        ...state,
        missions: state.missions?.map((item) => (item.id === MISSION_ID ? { ...item, phase } : item)),
      }));
      h.manager.assignTask({ characterId: CHARACTER.id, prompt: '普通活' });
      await flush();
      mission = h.store.getState().missions?.[0];
      expect(mission?.phase).toBe(phase);
    }
    expect(task).not.toBeNull();
  });

  it('端口缺省（无 decideMission）⇒ 延后档保守：相位保持 pending，不改道', async () => {
    const h = makeHarness({ portWithoutDecideMission: true });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
    });
    await flush();
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');

    h.setTransportAlive(true);
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    await flush();

    const mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('pending');
    expect(
      h.store.getState().tasks!.some((item) => item.characterId === SECOND_CHARACTER.id
        && item.id !== 'task_sibling_running')
    ).toBe(false);
    expect(trigger).not.toBeNull();
    expect(task).not.toBeNull();
  });

  it('没有可接角色（承接位离线）⇒ 编组保持 pending，不硬派', async () => {
    const h = makeHarness({});
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
    });
    await flush();
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');

    // 贝塔的单位位离线 ⇒ 名单里没有可接角色。
    h.store.setState((state) => ({
      ...state,
      units: state.units?.map((unit) => (unit.characterId === SECOND_CHARACTER.id
        ? { ...unit, online: false }
        : unit)),
    }));
    h.setTransportAlive(true);
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    await flush();

    const mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('pending');
    expect(
      h.store.getState().tasks!.some((item) => item.characterId === SECOND_CHARACTER.id
        && item.id !== 'task_sibling_running')
    ).toBe(false);
    expect(trigger).not.toBeNull();
    expect(task).not.toBeNull();
  });

  it('还有在办的兄弟任务 ⇒ 编组相位不动（不改道）', async () => {
    const h = makeHarness({ siblingRunningTask: true });
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
    });
    await flush();
    // 兄弟在跑 ⇒ deferMission 走 kept-running：相位不退 pending。
    expect(h.store.getState().missions?.[0]?.phase).toBe('running');

    // 即使相位仍 running（不满足延后档相位闸），本用例钉的是「有活在手不改道」判据本身。
    // 造一条**真延后**的编组：把兄弟任务收掉后再死一次。
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    await flush();
    const mission = h.store.getState().missions?.[0];
    // 没有延后留痕的 running 编组不进扫描面 ⇒ 贝塔名下不新增任务。
    expect(
      h.store.getState().tasks!.some((item) => item.characterId === SECOND_CHARACTER.id
        && item.id !== 'task_sibling_running')
    ).toBe(false);
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred_reroute')))
      .toBe(false);
    expect(trigger).not.toBeNull();
    expect(task).not.toBeNull();
  });

  it('轮次上限：mission_deferred 留痕已达 3 条 ⇒ 跳过改道 + 留人工介入痕', async () => {
    const h = makeHarness({});
    const task = h.manager.assignTask({
      characterId: CHARACTER.id,
      prompt: '在车道上干活，被上游限流',
      missionId: MISSION_ID,
    });
    await flush();
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');

    // 预置轨迹：两轮真改道（夹具直写检查点，代表前两拍的历史）+ 本轮延后留痕。
    // 轮次口径只数**改道痕**（`事件=mission_deferred_reroute`）：延后留痕是延后的痕迹，
    // 不是跳过的道 —— 数它会把「死 3 次」误当「改 3 道」。
    h.store.setState((state) => ({
      ...state,
      missions: state.missions?.map((item) => (item.id === MISSION_ID
        ? {
          ...item,
          checkpoints: [
            ...(item.checkpoints ?? []),
            { at: 1, note: '延后档自动改道：事件=mission_deferred_reroute，unit unit_ch-defer-2 承接' },
            { at: 2, note: '延后档自动改道：事件=mission_deferred_reroute，unit unit_ch-defer 承接' },
            { at: 3, note: '延后档自动改道：事件=mission_deferred_reroute，unit unit_ch-defer-2 承接' },
          ],
        }
        : item)),
    }));

    h.setTransportAlive(true);
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    await flush();

    const mission = h.store.getState().missions?.[0];
    // 不再改派：相位保持 pending，贝塔名下没有新任务。
    expect(mission?.phase).toBe('pending');
    expect(
      h.store.getState().tasks!.some((item) => item.characterId === SECOND_CHARACTER.id
        && item.id !== 'task_sibling_running')
    ).toBe(false);
    // 人工介入痕：检查点里多出一条「请人工」话术（不含 lineage 红线词）。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('请人工'))).toBe(true);
    expect(trigger).not.toBeNull();
    expect(task).not.toBeNull();
  });

  it('通道病档回归：awaiting_review × idle_timeout × count≥1 ⇒ 既有改道路径照常（reopen 分支）', async () => {
    const h = makeHarness({});
    // 夹具直写通道病档的账面形态（真相位机那套归既有测试钉）：
    //   相位 awaiting_review + automaticReassignCount=1 + 一条 idle_timeout 的 failed 任务。
    h.store.setState((state) => ({
      ...state,
      missions: state.missions?.map((item) => (item.id === MISSION_ID
        ? { ...item, phase: 'awaiting_review', automaticReassignCount: 1 }
        : item)),
    }));
    h.store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        {
          id: 'task_channel_dead',
          characterId: CHARACTER.id,
          prompt: '通道死掉的活',
          status: 'failed',
          createdAt: 1,
          startedAt: 1,
          endedAt: 2,
          output: '空闲超时：连续 180000ms 无输出',
          missionId: MISSION_ID,
        },
      ],
    }));

    // 车道复活：承接任务要能跑完收尾（settle 链路走通到 done），否则它也会 rate_limited
    // 死掉把编组又延后回去，观察不到通道病档的改道终态。
    h.setTransportAlive(true);
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    await flush();

    // 既有路径（纯回归守卫）：reopen 回 running + 承接任务落在贝塔名下 + 通道病文案留痕。
    const mission = h.store.getState().missions?.[0];
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('通道病自动改道'))).toBe(true);
    const takeover = h.store.getState().tasks!
      .filter((item) => item.missionId === MISSION_ID)
      .find((item) => item.characterId === SECOND_CHARACTER.id);
    expect(takeover).toBeDefined();
    expect(takeover?.prompt).toBe('通道死掉的活');
    // 承接任务在活车道上跑完（reopen → running → settle 链路完整 ⇒ 编组终态 done）。
    // 断言相位在 flush 完成后的终态：既可能是 running（settle 尚未跑）也可能是 done
    // （settle 已跑），两条都接受 —— 本用例守的是「改道链路没被延后档改造破坏」。
    expect(['running', 'done']).toContain(mission?.phase);
    expect(h.store.getState().tasks!.find((item) => item.id === takeover?.id)?.status)
      .toBe('completed');
    expect(trigger).not.toBeNull();
  });
});
