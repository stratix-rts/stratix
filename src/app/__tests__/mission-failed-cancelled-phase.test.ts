/**
 * 文件职责：**角色任务 failed ⇒ 编组任务 cancelled**（连坐中止）的契约测试
 *   （@since task_1798308183915_58 · mission_32）。
 *
 * 实证（mission_11，2026-12-26 23 时许）：task_1798294802113_16 以 `idle_timeout` failed
 * 落地后，挂载的编组任务 mission_1798294707955_11 相位却是 `awaiting_review`
 * （检查点原文：「通道病自动改道（idle_timeout）：任务 … 执行体判死零产出，第 1/3 次自动改道，
 * 编组待复核」），父会话被迫手工 `stratix_mission_cancel` 收场（23:11）。
 * 新口径：**角色任务 failed ⇒ 编组任务 cancelled**（返修纪律依赖它：父会话据此另立单升档换池）。
 *
 * 本文件钉三件事：
 *   ① 通道病档（`idle_timeout`）failed ⇒ 编组相位 `cancelled`（**不再** `awaiting_review`）；
 *   ② `completed` ⇒ 编组仍落 `awaiting_review`（自动关单语义逐字保留）；
 *   ③ 语义红线：steer 死信族失败（`execution_body_lost`）⇒ 编组 **hold 不连坐**（判据层断言）。
 *
 * 输入：真实 core store + task manager + mission manager（不打桩）+ 替身 transport / 工作区租约。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不 mock 编组写入面 —— 相位裁决必须真过一遍 core 状态机；
 *   2. 宿主接线用**生产同款**的回报面（`src/stratix-gateway/service/mission-report.ts` 的
 *      `settleMissionFromTaskReport`）—— mission_11 的真机路径就是它（service 进程跑任务 ⇒
 *      `onMissionSettled` ⇒ 回报面落相位）；用替身会把「宿主那一侧的判据」藏起来，
 *      回归就测不到真机那个洞（宿主那一侧按「通道病自动改道」判 ⇒ `awaiting_review`）；
 *   3. 不用「上报了失败回报」当作「编组被连坐」—— 断言落在**编组相位**上。
 */

import { resetBus } from '../../core/bus';
import {
  createMissionManager,
  encodeFailedDeliveryEnvelope,
  missionDispositionForFailedTask,
} from '../../core/mission';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { CharacterView, DetectedAgent, WorldState } from '../../core/types';
import type { TransportEvent } from '../services/cli-transport';
import type { TaskDeliveryReview } from '../services/task-delivery';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskServiceDeps,
  type TaskTransportFactory,
} from '../services/task-service';
import { holdMissionForInfrastructureFailure } from '../../stratix-gateway/service/mission-report';
import type {
  TaskWorkspaceLease,
  TaskWorkspaceLifecycle,
  TaskWorkspacePrepareInput,
  TaskWorkspaceSettleInput,
} from '../services/task-workspace-lifecycle';
import { settleMissionFromTaskReport } from '../../stratix-gateway/service/mission-report';

const CHARACTER: CharacterView = {
  id: 'ch-failed-cancel',
  name: '衡镜',
  persona: '按交付合同验收。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const DETECTED: readonly DetectedAgent[] = [
  { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/usr/bin/claude' },
];

const MISSION_ID = 'mission_failed_cancelled';
const BASE_COMMIT = 'base-commit';
const AUDIT_PATH = '/tmp/fake-artifacts/delivery.json';

async function flush(): Promise<void> {
  for (let index = 0; index < 24; index += 1) await Promise.resolve();
}

interface HarnessOptions {
  /** 收尾落下的 head 提交（与登记基点相等 ⇒ 零交付；不等 ⇒ 快照已成形）。 */
  readonly headCommit: string;
  readonly changes: readonly string[];
  readonly events: readonly TransportEvent[];
  /**
   * 传输体**永不收尾**（模拟失联探测那条路：任务一直 running，判死由外部直投）。
   *
   * why 需要它：失联探测判死**不经**执行环的失败收尾 ⇒ 执行环的换乘表拿不到交付事实
   *   （真机 task_1798406627999_3）⇒ 判据的交付状态维输入恒为 `unknown`。
   */
  readonly hang?: boolean;
  /**
   * hold 留痕走**生产缺省接线**（`stratix-gateway/service/stratix-service.ts` 的
   *   `holdMissionForInfrastructureFailure` 缺省装配）：检查点 + Notice，相位一字不动。
   *
   * why 需要它（@since task_1798459232087_12）：定谳「failed 后编组相位终态」要把
   *   **判死 → 判据 → 留痕**整条生产链走完 —— 用空 stub 会把「检查点里写了什么」藏起来。
   */
  readonly productionHoldFace?: boolean;
}

function makeHarness(options: HarnessOptions) {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [CHARACTER],
    detectedAgents: [...DETECTED],
    missions: [{
      id: MISSION_ID,
      title: 'failed ⇒ 编组 cancelled 的编组',
      phase: 'running',
      unitIds: [],
      createdAt: 1,
    }],
  }));
  const manager = createTaskManager({ store, now: () => 1000 });
  const missionManager = createMissionManager({ store, now: () => 1000 });
  const missionReports: TaskPersistRecord[] = [];
  const createTransport: TaskTransportFactory = () => ({
    spawn: async function* spawn() {
      if (options.hang) {
        // 传输体永不收尾 ⇒ 任务一直 running（等外部判死）。
        await new Promise<void>(() => undefined);
        return;
      }
      yield* options.events;
    },
  });
  const workspaceLifecycle: TaskWorkspaceLifecycle = {
    prepare: async (input: TaskWorkspacePrepareInput): Promise<TaskWorkspaceLease> => ({
      cwd: '/tmp/fake-worktree',
      branch: input.workspace.branch ?? 'stratix/failed-cancel',
      baseCommit: BASE_COMMIT,
      executionEnvironment: { dataDir: '/tmp/fake-exec/data', logDir: '/tmp/fake-exec/logs' },
      reviewDelivery: async (): Promise<TaskDeliveryReview> => ({
        status: 'passed',
        failureCode: null,
        auditPath: AUDIT_PATH,
        audit: {
          version: 1,
          taskId: input.taskId,
          status: 'passed',
          failureCode: null,
          baseCommit: BASE_COMMIT,
          headCommit: options.headCommit,
          changes: options.changes,
          verificationCommands: ['npm test'],
          verification: [{
            command: 'npm test',
            cwd: '/tmp/fake-worktree',
            exitCode: 0,
            timedOut: false,
            durationMs: 1,
            stdout: '1 passed',
            stderr: '',
          }],
          writeScope: {
            status: 'passed',
            allowedPaths: ['reports'],
            forbiddenPaths: [],
            violations: [],
          },
          auditPath: AUDIT_PATH,
          startedAt: '2026-12-13T00:00:00.000Z',
          endedAt: '2026-12-13T00:00:01.000Z',
        },
      }),
      settle: async (settleInput: TaskWorkspaceSettleInput) => ({
        directory: '/tmp/fake-worktree',
        branch: 'stratix/failed-cancel',
        headCommit: options.headCommit,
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
    // 宿主接线 = **生产同款**的回报面（gateway 的 service 进程那一侧）：mission_11 的真机
    //   路径就是它（任务在 service 进程里跑 ⇒ onMissionSettled ⇒ 回报面落编组相位）。
    onMissionSettled: (record) => {
      missionReports.push(record);
      settleMissionFromTaskReport(
        { store, mission: missionManager },
        {
          taskId: record.id,
          status: record.status,
          missionId: record.missionId ?? null,
          output: record.output,
          ...(record.failureReviewReason ? { failureReviewReason: record.failureReviewReason } : {}),
          ...(record.failedDelivery ? { failedDelivery: record.failedDelivery } : {}),
        },
      );
    },
    onMissionInfrastructureFailure: options.productionHoldFace
      ? (record) => {
          // 生产缺省接线（stratix-service.ts:670 的同款形状）：hold 留痕 =
          //   holdMissionForInfrastructureFailure（missionHoldNote 文案的检查点 + Notice）。
          holdMissionForInfrastructureFailure(
            { store, mission: missionManager },
            {
              taskId: record.id,
              status: record.status,
              missionId: record.missionId ?? null,
              output: record.output,
            },
          );
        }
      : () => undefined,
    // 编组域窄口（照生产接线：两个组合根都把整个 core mission manager 当窄口传进来）。
    missionReassign: missionManager,
    workspaceLifecycle,
    cwdProvider: () => '/tmp/project-root',
    // 关停不做受控收尾（既有测试旋钮）：本文件有「传输体永不收尾」的用例 ⇒ 受控收尾会
    //   等 abort 预算到期（秒级），把用例拖慢并留下未收净的定时器。
    //   why 安全：本文件的用例要么已终态、要么本来就钉「判死由外部直投」⇒ 不依赖收尾面。
    serviceStopDrainEnabled: false,
  };
  const service = createTaskService(deps);
  const stop = service.start();
  return { store, manager, missionManager, missionReports, stop, service };
}

function assignWorkspaceTask(manager: ReturnType<typeof createTaskManager>): ReturnType<typeof manager.assignTask> {
  const task = manager.assignTask({
    characterId: CHARACTER.id,
    prompt: '干一单会挂在通道上的活儿',
    missionId: MISSION_ID,
    workspace: {
      branch: 'stratix/failed-cancel',
      retain: true,
      delivery: {
        allowedPaths: ['reports'],
        forbiddenPaths: [],
        verificationCommands: ['npm test'],
      },
    },
  });
  expect(task).not.toBeNull();
  return task;
}

/** mission_11 的失败形状：空闲看门狗判死（idle_timeout），工作区留下了一个提交。 */
const IDLE_TIMEOUT_EVENTS: readonly TransportEvent[] = [
  { type: 'error', code: 'idle_timeout', message: '连续 900000ms 无输出，已终止本地 CLI 进程' },
];

// ============================================================================
// 零产出判死 ⇒ 通道健康账（@since task_1798549269842_121 · SPEC mission_160R2）
//   喂账集成钉子：失败收尾链（task.failed）是唯一汇聚点 ⇒ 判死进账走同一拍。
// ============================================================================

describe('零产出判死进通道健康账（失败收尾链喂账）', () => {
  it('idle_timeout 判死 ⇒ 快照里该通道 zeroOutputDeaths ≥ 1（2026-12-29 openclaw 三连案的喂账路径）', async () => {
    const h = makeHarness({ headCommit: BASE_COMMIT, changes: [], events: IDLE_TIMEOUT_EVENTS });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');

      // 进账：claude-code 通道的零产出判死账 ≥ 1（观察态落 degraded —— 证据异常，不是 unavailable）。
      const channel = h.service
        .rateLimitSnapshot()
        .channels.find((item) => item.kinds.includes('claude-code'));
      expect(channel).toBeDefined();
      expect(channel!.view.zeroOutputDeaths ?? 0).toBeGreaterThanOrEqual(1);
      expect(channel!.view.observation).toBe('degraded');
    } finally {
      h.stop();
    }
  });

  it('nonzero_exit（这单做砸了）⇒ 不进账：零产出账只记「受理后零产出」的死因族', async () => {
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      events: [{ type: 'error', code: 'nonzero_exit', message: 'connection lost' }],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');

      const channel = h.service
        .rateLimitSnapshot()
        .channels.find((item) => item.kinds.includes('claude-code'));
      // 通道存在（跑过单），但零产出账是 0 ——「做砸了」≠「车道坏了」。
      expect(channel).toBeDefined();
      expect(channel!.view.zeroOutputDeaths ?? 0).toBe(0);
    } finally {
      h.stop();
    }
  });
});

afterEach(() => resetBus());

describe('failed ⇒ 编组任务 cancelled（mission_32 · 真机形状回归）', () => {
  it('通道病档 failed（idle_timeout + 有交付快照）⇒ hold 留原相位可重派（@since task_1798398900664_22：不连坐 cancelled）', async () => {
    // 语义变更（P3-R2）：idle_timeout + 登记处有非空 WIP 快照 ⇒ hold（可重派失败）——
    //   worker 明明干了活儿（快照非空），死因在通道不在工作质量，连坐烧成 cancelled 墓碑
    //   的代价不该由调用方承担（真机事故 mission_1798370385200_16）。旧期望（cancelled）
    //   钉的是变更前的 abort 语义，随本变更一并更新；零交付档仍落 cancelled（下方用例）。
    const h = makeHarness({
      headCommit: 'da8268a00cc3881bdbf6a51fcf6c8d211c6b277e',
      changes: ['reports/weak-model/task_x.md'],
      events: IDLE_TIMEOUT_EVENTS,
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      // ① 相位断言落在**编组相位**上：留原相位（hold，可重派），不是墓碑也不是待复核。
      const mission = h.store.getState().missions[0];
      expect(mission?.phase).not.toBe('cancelled');
      expect(mission?.phase).not.toBe('awaiting_review');
      // ② 失败审计链：来源点名 task-failed，触发任务 id 与分类码点名。
      // ② hold 档无取消审计链：本 harness 的 onMissionInfrastructureFailure 是空 stub
      //    （真实组合根 main-entry 在该回调里 checkpointMission(missionHoldNote)）——
      //    这里只断言「没有取消（cancelled）留痕」：检查点里不存在『取消（cancelled）：来源=task-failed』。
      const cancelAudit = (mission?.checkpoints ?? []).find((entry) =>
        entry.note.includes('取消（cancelled）：来源=task-failed'));
      expect(cancelAudit).toBeUndefined();
      // ③ 宿主那一侧没被叫去落「通道病自动改道」（那一拍会落 awaiting_review）。
      expect(h.missionReports).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('通道病档 failed（idle_timeout + 零交付）⇒ 编组同样落 cancelled', async () => {
    const h = makeHarness({ headCommit: BASE_COMMIT, changes: [], events: IDLE_TIMEOUT_EVENTS });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      expect(h.store.getState().missions[0]?.phase).toBe('cancelled');
    } finally {
      h.stop();
    }
  });

  it('completed ⇒ 编组仍落 awaiting_review（自动关单语义逐字保留）', async () => {
    const h = makeHarness({
      headCommit: 'snapshot-commit',
      changes: ['reports/weak-model/task_x.md'],
      events: [
        { type: 'message', text: '执行完毕' },
        { type: 'done', exitCode: 0, text: '执行完毕', sessionId: null },
      ],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('completed');
      expect(h.store.getState().missions[0]?.phase).toBe('awaiting_review');
    } finally {
      h.stop();
    }
  });

  it('mission_32 实证形状：rate_limited failed + 交付快照已成形 ⇒ 编组落 awaiting_review（不连坐）', async () => {
    // 第二例实证（mission_1798297955116_32 · task_1798308183915_58，2026-12-27 02:44）：R1 那单
    //   自己在验收前死于上游 429（Token Plan 上限）⇒ 任务 failed（rate_limited），但 WIP 快照
    //   已成形（head dde260db ≠ 基点）⇒ 判据 ⑤ 交付状态维先于 ⑥ 运营死因命中 ⇒ 编组落
    //   awaiting_review 等复核 —— **不是** cancelled（连坐只认门禁红 / 人为否决，上游限流
    //   留下了可复核的快照就不越权烧单）。本用例照真机形状钉住这一档，防「failed ⇒ cancelled
    //   新口径」被扩到把可复核交付也连坐掉。
    const h = makeHarness({
      headCommit: 'dde260dbac18484a171ce0aea5f12ebb92be4ad4',
      changes: ['reports/weak-model/task_x.md'],
      events: [
        { type: 'error', code: 'rate_limited', message: '429 已达到 Token Plan 用量上限，请稍后再试（2056）' },
      ],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      // ① 相位断言落在**编组相位**上：待复核（快照可复核），不是 cancelled 墓碑。
      const mission = h.store.getState().missions[0];
      expect(mission?.phase).toBe('awaiting_review');
      expect(mission?.phase).not.toBe('cancelled');
      // ② 落点出自「快照已成形」档（settleMissionForDeliveryReview 的检查点点名死因与 head），
      //    不是宿主回报面那一路（宿主被叫到 = missionReports 非空）。
      const checkpoints = mission?.checkpoints ?? [];
      expect(checkpoints.some((entry) => entry.note.includes('rate_limited'))).toBe(true);
      expect(checkpoints.some((entry) => entry.note.includes('dde260dbac18484a171ce0aea5f12ebb92be4ad4'))).toBe(true);
      expect(h.missionReports).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('失联判死路径（外部直投判死 + 失败原因带交付事实信封）+ 工作区有未提交改动 ⇒ 编组 hold 不连坐（@since task_1798409510735_1）', async () => {
    // 真机形状（task_1798406627999_3 · mission_1798403314022_24）：失联探测 05:46:34 判死时，
    //   worker 的完整单提交 3d0fa2c8 **还没落**（提交时刻 05:49:08）⇒ 那一刻的成果形态是
    //   **工作区未提交改动** ⇒ 提交级判据（head ≠ base）恒假 ⇒ 只看提交的 hold 档不可达。
    //   本用例模拟那条路：执行环**没收尾**（不经失败收尾 ⇒ 换乘表恒空），判死由外部直投，
    //   失败原因里带着判死前取到的交付事实信封（工作区有 3 处未提交改动）。
    const h = makeHarness({ headCommit: BASE_COMMIT, changes: [], events: [], hang: true });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('running');

      const reason =
        `空闲超时：失联探测判定 timeout（最后活动=1798407374637，判定时刻=1798407994001，任务=${task!.id}）\n` +
        encodeFailedDeliveryEnvelope({
          state: 'none',
          headCommit: BASE_COMMIT,
          baseCommit: BASE_COMMIT,
          dirtyPaths: 3,
        });
      h.manager.failTask(task!.id, reason);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      // 相位断言落在**编组相位**上：留原相位（hold，可重派），不是墓碑。
      const mission = h.store.getState().missions[0];
      expect(mission?.phase).toBe('running');
      expect(mission?.phase).not.toBe('cancelled');
      // 取消审计链不许出现（没连坐 ⇒ 不许留「取消（cancelled）」的账）。
      const cancelAudit = (mission?.checkpoints ?? []).find((entry) =>
        entry.note.includes('取消（cancelled）：来源=task-failed'));
      expect(cancelAudit).toBeUndefined();
      // 宿主那一侧没被叫去落相位（hold 档只留痕，不收尾）。
      expect(h.missionReports).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('失联判死路径 + 零 WIP（失败原因不带信封）⇒ 行为逐字不变（编组照旧连坐 cancelled）', async () => {
    // 反向钉子：判死那一拍工作区**没有任何东西** ⇒ 既有连坐口径一个字不变
    //   （idle_timeout ⇒ 通道病连坐 cancelled；真机 mission_1798403314022_24 就是这个结局）。
    const h = makeHarness({ headCommit: BASE_COMMIT, changes: [], events: [], hang: true });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('running');

      h.manager.failTask(
        task!.id,
        `空闲超时：失联探测判定 timeout（最后活动=1798407374637，判定时刻=1798407994001，任务=${task!.id}）`,
      );
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      expect(h.store.getState().missions[0]?.phase).toBe('cancelled');
    } finally {
      h.stop();
    }
  });

  it('failed 后编组相位终态定谳·running 形（19:34 实证：失联判死 + 非空 WIP）⇒ hold 留原相位 running（生产同款留痕接线）', async () => {
    // 定谳钉（@since task_1798459232087_12 · 真机 mission_1798456835075_1 / task_1798456908341_1，
    //   2026-12-28 19:34）：confirm 后任务被失联探测判死（直投 failTask，不经执行环失败收尾；
    //   失败原因带交付事实信封：工作区有未提交改动 ⇒ 登记处非空 WIP）⇒ 判据 ②-b 档 `hold`
    //   ⇒ 编组**留原相位 running**（既不 cancelled 也不 pending），只补一条 hold 留痕检查点。
    //   「未自动结算」不是回归 —— hold 档设计如此（留原相位等父会话重派）；真机两单的 done
    //   都是父会话随后派发版验收任务、走 completed → awaiting_review → done 关的单。
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      events: [],
      hang: true,
      productionHoldFace: true,
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();
      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('running');

      h.manager.failTask(
        task!.id,
        `空闲超时：失联探测判定 timeout（最后活动=1798457340306，判定时刻=1798457640344，任务=${task!.id}）\n` +
        encodeFailedDeliveryEnvelope({
          state: 'none',
          headCommit: BASE_COMMIT,
          baseCommit: BASE_COMMIT,
          dirtyPaths: 3,
        }),
      );
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      const mission = h.store.getState().missions[0];
      // 终态断言（三选一定谳：本形态 = running）。
      expect(mission?.phase).toBe('running');
      expect(mission?.phase).not.toBe('cancelled');
      expect(mission?.phase).not.toBe('pending');
      // hold 留痕：生产缺省接线（holdMissionForInfrastructureFailure → missionHoldNote）的检查点，
      //   与真机 19:34 检查点同款：「失联探测超时（idle_timeout）… **不连带中止**（留在原相位，可重派）」。
      expect((mission?.checkpoints ?? []).some((entry) =>
        entry.note.includes('失联探测超时（idle_timeout）')
        && entry.note.includes('不连带中止'))).toBe(true);
      // 宿主 settle 回报面没被叫（hold 档不收尾 ⇒ 不会自动结算成任何终态）。
      expect(h.missionReports).toHaveLength(0);
    } finally {
      h.stop();
    }
  });

  it('failed 后编组相位终态定谳·pending 形（13:03 实证：minimax 429 ⇒ cli_error 零交付）⇒ 回 pending 可重派，显式 confirm 才回 running', async () => {
    // 定谳钉（@since task_1798459232087_12 · 真机 mission_1798433401976_16 / task_1798433609919_21，
    //   2026-12-28 13:03）：brief 预期「应为 cancelled（mission_76 已修语义）」—— 定谳为**不是**：
    //   mission_76（task_1798308183915_58）的「failed ⇒ cancelled」新口径**只覆盖 idle_timeout 档**
    //   （task-service.ts 编组处置分流只有那一档接了 cancelMission）；13:03 那一单检查点实录
    //   死因=cli_error（429 以「CLI 报错」形态落地）+ 零交付 ⇒ 交付状态维 ⑤ 档 `defer_pending`
    //   ⇒ 编组回 **pending**（可再次确认重派）。pending 也不自动回 running —— 显式 confirm 才回。
    //   （429 若带「CLI 触发上游限流：」前缀则归 rate_limited 第四类运营死因，同样回 pending
    //   —— 那一档由 task-service-mission-deferral.test.ts 既有钉子锁死。）
    const h = makeHarness({
      headCommit: BASE_COMMIT,
      changes: [],
      events: [
        { type: 'error', code: 'cli_error', message: 'CLI 报错：worker 崩了（minimax 429）' },
      ],
    });
    try {
      const task = assignWorkspaceTask(h.manager);
      await flush();

      expect(h.store.getState().tasks?.find((item) => item.id === task!.id)?.status).toBe('failed');
      const mission = h.store.getState().missions[0];
      // 终态断言（三选一定谳：本形态 = pending）。
      expect(mission?.phase).toBe('pending');
      expect(mission?.phase).not.toBe('cancelled');
      // 留痕：改道事件名 mission_deferred（运营死因/零交付改道的检查点）。
      expect((mission?.checkpoints ?? []).some((entry) =>
        entry.note.includes('mission_deferred'))).toBe(true);
      // 宿主 settle 回报面没被叫（改道走编组域窄口，不走连坐回报口）。
      expect(h.missionReports).toHaveLength(0);
      // 「未自动结算」的另一半定谳：pending 不自动回 running —— 显式 confirm（accept）才回。
      const confirmed = h.missionManager.decideMission(MISSION_ID, 'accept');
      expect(confirmed?.phase).toBe('running');
    } finally {
      h.stop();
    }
  });

  it('语义红线：steer 死信族失败（execution_body_lost）⇒ 编组 hold 不连坐（判据层）', async () => {
    // 死信族（任务级前缀「执行体失联」⇒ failureCode=execution_body_lost）⇒ hold 档：
    //   编组**留原相位**、不连坐 cancelled（mission_61 落的语义，@since task_1798304567922_52）。
    //   why 这里只钉判据层：死信那一条链（busy 重投耗尽 → 受理表 → 执行体消失）由
    //   task-service.test.ts 的 ⑬⑮⑯ 三条用例钉住（任务终态 / 收尾事实），本文件不重造那条链。
    expect(missionDispositionForFailedTask({
      failureCode: 'execution_body_lost',
      deliveryState: 'unknown',
    })).toBe('hold');
  });
});
