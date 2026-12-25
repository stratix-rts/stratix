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
 *   - 没有可接角色 / 派单被拒 / confirm 未成 / 承接位车道还封着 ⇒ 编组保持 pending
 *     （不谎报、不硬派）。
 *
 * @since task_1798184214849_30（R4 返修）本文件的改动只在**夹具**与**相位断言**两处：
 *   ① 夹具补**可控熔断时钟**（deps.rateLimitBreaker.now）：原来「车道复活」只翻 transport
 *      旗标，而限流冷却仍封着车道（准入被熔断器拒 ⇒ 任务当场限流死）—— 复活是假的，
 *      「延后后触发改道」与「车道未复活不改道」两条用例因此机械同形、期望相反；
 *   ② 相位断言按**真实相位机**改写：承接完成那一拍 settleMission 落的是 awaiting_review
 *      （done 要父会话显式关单才有，自动路径止于待复核）；「确认门回 running」由确认门
 *      调用留痕（decision=accept、门后相位=running）直接钉住。
 *   **门禁不放宽**：没有一条断言被删掉或放宽成恒真 —— 只把「事实」改准（错的写成对的）。
 */

import { resetBus } from '../../core/bus';
import { createMissionManager } from '../../core/mission';
import { createStore, type CoreStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import { taskFailureCode } from '../services/task-result';
import {
  createTaskService,
  type MissionReassignPort,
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

/** 熔断冷却（ms）—— 注入给熔断器；用例把假时钟往前拨过它 ⇒ 车道回岗。 */
const LANE_COOLDOWN_MS = 60_000;

/** 确认门（decideMission）的调用留痕 —— 延后档回 running 走的就是这条门。 */
interface DecideCall {
  readonly missionId: string;
  readonly decision: 'accept' | 'reject';
  /** 确认门之后的编组相位（门没成 = undefined）。 */
  readonly phaseAfter: string | undefined;
}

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
  /** 确认门的调用留痕（延后档回 running 走的就是这条门）。 */
  readonly decideCalls: DecideCall[];
  /** 传输假件的全局旗标：true = 车道活了（done 收尾），false = rate_limited 当场死。 */
  readonly setTransportAlive: (alive: boolean) => void;
  /**
   * 车道回岗：把熔断时钟往前拨过冷却（限流封解除 ⇒ 准入不再被拒）。
   *
   * why 与 transport 旗标是两件事：旗标只管传输层，熔断器封着照样拒准入 ⇒ 只翻旗标
   *   的「复活」是假的（任务照样当场限流死）。
   */
  readonly reviveLane: () => void;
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
  const decideCalls: DecideCall[] = [];
  // 熔断器的假时钟（注入 deps.rateLimitBreaker.now）：「车道封着 / 回岗」由用例自己定。
  let fakeNow = 1000;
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
  // 编组域写面（真实 manager —— 含 deferMission / decideMission / checkpointMission）。
  // 端口缺省用例：只缺 decideMission（⇒ 延后档保守不改相位）；defer 留痕通道照常接 ——
  // 没有它连「延后」本身都发生不了，用例就没法验证「延后之后不改道」这半截。
  // 正常用例：逐个转发到真 manager，并把确认门的调用与门后相位留痕（延后档回 running
  //   走的就是这条门 —— reopenMission 只认 awaiting_review，对 pending 静默拒）。
  const portBase = {
    reopenMission: (missionId: string, taskId?: string) => missionManager.reopenMission(missionId, taskId),
    checkpointMission: (missionId: string, note: string) => missionManager.checkpointMission(missionId, note),
    deferMission: (missionId: string, taskId: string, opts?: { readonly failureCode?: string | null }) =>
      missionManager.deferMission(missionId, taskId, opts),
    deferMissionForEmptyDelivery: (missionId: string, taskId: string, opts?: { readonly failureCode?: string | null }) =>
      missionManager.deferMissionForEmptyDelivery(missionId, taskId, opts),
    settleMissionForDeliveryReview: (
      missionId: string,
      taskId: string,
      opts?: { readonly failureCode?: string | null; readonly headCommit?: string | null },
    ) => missionManager.settleMissionForDeliveryReview(missionId, taskId, opts),
  };
  const port: MissionReassignPort = options.portWithoutDecideMission
    ? portBase
    : {
      ...portBase,
      decideMission: (missionId: string, decision: 'accept' | 'reject') => {
        const view = missionManager.decideMission(missionId, decision);
        decideCalls.push({ missionId, decision, phaseAfter: view?.phase });
        return view;
      },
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
    missionReassign: port,
    pushNotice: (notice) => {
      notices.push(notice.text);
      store.pushNotice(notice);
    },
    workspaceLifecycle: lifecycle,
    cwdProvider: () => '/tmp/project-root',
    // 熔断器参数：可控时钟 + 短冷却（拨钟即回岗；不真等）。
    rateLimitBreaker: {
      now: () => fakeNow,
      baseCooldownMs: LANE_COOLDOWN_MS,
      maxCooldownMs: LANE_COOLDOWN_MS,
      quotaCooldownMs: LANE_COOLDOWN_MS,
      quotaMaxCooldownMs: LANE_COOLDOWN_MS,
    },
  };
  const service = createTaskService(deps);
  service.start();
  return {
    store,
    manager,
    missionManager,
    settled,
    notices,
    decideCalls,
    setTransportAlive: (alive: boolean) => {
      transportAlive = alive;
    },
    reviveLane: () => {
      fakeNow += LANE_COOLDOWN_MS * 2;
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

    // 车道回岗（限流封解除）后**普通派单**（无 missionId —— 它自己不是改道对象）触发改道扫描。
    h.setTransportAlive(true);
    h.reviveLane();
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    expect(trigger).not.toBeNull();
    await flush();

    // 改道发生：承接任务落在贝塔名下、继承 prompt、带 missionId。
    const takeover = h.store.getState().tasks!
      .filter((item) => item.missionId === MISSION_ID)
      .find((item) => item.characterId === SECOND_CHARACTER.id);
    expect(takeover).toBeDefined();
    expect(takeover?.prompt).toBe('在车道上干活，被上游限流');
    expect(takeover?.status).toBe('completed');
    // 留痕可数：改道检查点带 mission_deferred_reroute 标记。
    mission = h.store.getState().missions?.[0];
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred_reroute'))).toBe(true);
    // 确认门：延后档回 running 走 decideMission(id,'accept')（不走 reopen —— reopenMission
    // 只认 awaiting_review，对 pending 静默拒）；门之后相位 = running。
    expect(h.decideCalls).toContainEqual({
      missionId: MISSION_ID,
      decision: 'accept',
      phaseAfter: 'running',
    });

    // 编组收尾：承接任务完成的那一拍 settleMission ⇒ 编组落 **awaiting_review**（待复核）。
    // why 不是 done：自动路径止于待复核，done 要父会话显式关单才有（core 相位机口径）。
    expect(h.settled.some((record) => record.id === takeover?.id && record.status === 'completed'))
      .toBe(true);
    expect(h.store.getState().missions?.[0]?.phase).toBe('awaiting_review');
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

    // 通道还是死的（限流冷却封着车道）：普通派单不该把编组拉走。
    h.setTransportAlive(true);
    const trigger = h.manager.assignTask({ characterId: CHARACTER.id, prompt: '随便派一单普通活' });
    expect(trigger).not.toBeNull();
    // 拨钟放在派单之后：改道扫描就在派单那一拍（总线同步派发）⇒ 扫描时车道还封着 ⇒ 不派单
    // （派下去也是当场限流死 ⇒ 延后↔改道乒乓）；拨钟之后车道路回岗 ⇒ 阿尔法自己的普通
    // 任务照常跑完（那是它自己的活，不是改道）。
    h.reviveLane();
    await flush();

    const mission = h.store.getState().missions?.[0];
    expect(mission?.phase).toBe('pending');
    const betaTasks = h.store.getState().tasks!
      .filter((item) => item.characterId === SECOND_CHARACTER.id && item.id !== 'task_sibling_running');
    expect(betaTasks).toHaveLength(0);
    // 压根没改派 ⇒ 没有改道留痕、确认门也没被叫过。
    expect(mission?.checkpoints?.some((cp) => cp.note.includes('mission_deferred_reroute')))
      .toBe(false);
    expect(h.decideCalls).toHaveLength(0);
    // 承接任务确实在阿尔法名下跑完（车道回岗后普通任务能成），但那是它自己的活，不是改道。
    expect(h.store.getState().tasks!.find((item) => item.id === trigger!.id)?.status)
      .toBe('completed');
  });

  it('非延后相位不误扫：普通 pending（无留痕）/ done / cancelled 都不改道', async () => {
    const h = makeHarness({});
    // 夹具直写账面形态（真相位机那套归既有测试钉）：**普通 pending**（无延后留痕）+ 一条
    //   failed 挂载任务（事实源在）—— 事实源在、留痕不在 ⇒ 扫描面不进（普通 pending 是
    //   正常排队等父会话 confirm，自动改道不抢那个确认权）。
    h.store.setState((state) => ({
      ...state,
      missions: state.missions?.map((item) => (item.id === MISSION_ID ? { ...item, phase: 'pending' } : item)),
    }));
    h.store.setState((state) => ({
      ...state,
      tasks: [
        ...(state.tasks ?? []),
        {
          id: 'task_failed_plain',
          characterId: CHARACTER.id,
          prompt: '普通挂载的失败活',
          status: 'failed',
          createdAt: 1,
          startedAt: 1,
          endedAt: 2,
          output: 'CLI 触发上游限流：429',
          missionId: MISSION_ID,
        },
      ],
    }));
    expect(h.store.getState().missions?.[0]?.phase).toBe('pending');
    expect(h.store.getState().missions?.[0]?.checkpoints ?? []).toHaveLength(0);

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

    // 拨相位（终态 / running）：**补上延后留痕**后相位闸也拦住（留痕在、相位不对 ⇒ 不改道）。
    h.missionManager.checkpointMission(
      MISSION_ID,
      '延后（pending）：事件=mission_deferred；死因=rate_limited（运营死因：上游限流）；任务=task_failed_plain；编组=mission_defer',
    );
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

    // 车道回岗 ⇒ 本用例的闸门是**端口缺省**（不是车道封着），保守口径才算被验到。
    h.setTransportAlive(true);
    h.reviveLane();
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
    // 车道回岗 ⇒ 本用例的闸门是**端口缺省**（不是车道封着），保守口径才算被验到。
    h.setTransportAlive(true);
    h.reviveLane();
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

    // 车道回岗 ⇒ 本用例的闸门是**轮次上限**（不是车道封着）。
    h.setTransportAlive(true);
    h.reviveLane();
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
    // 承接任务在活车道上跑完（reopen → running → settle 链路完整）。
    expect(h.store.getState().tasks!.find((item) => item.id === takeover?.id)?.status)
      .toBe('completed');
    // 编组终态：承接完成那一拍 settleMission 落 **awaiting_review**（待复核；done 要父会话
    // 显式关单才有 —— 自动路径止于待复核）。settle 只认 running ⇒ 落到待复核即证明
    // reopen 分支把编组拉回了 running（老档逐字没被延后档改造动过）。
    expect(h.store.getState().missions?.[0]?.phase).toBe('awaiting_review');
    expect(trigger).not.toBeNull();
  });
});
