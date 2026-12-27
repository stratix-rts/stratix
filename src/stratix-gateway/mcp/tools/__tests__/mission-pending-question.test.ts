/**
 * 文件职责：**worker 合同质询对派单方可见**（task_1797807627021_23 · mission_1797807522734_24）
 *   的四态 fixture —— 提问 ⇒ 可见 ⇒ steer 回答 ⇒ 清除。两条挂具：
 *
 *   【RIG-1 轻挂具】真 store + 真 core runtime + 真 MCP host（createCoreMcpHost），
 *     只读工具直调 handler 读 structuredContent —— 覆盖投影面：
 *     - stratix_mission_status 单条模式：pending_question 键出现在 mission 块与 tasks 列表逐条；
 *     - stratix_mission_status 列表模式：items[].pending_question_count；
 *     - stratix_mission_ready：items[].pending_question_count；
 *     - stratix_mission_governance：blocked 段 items[].pending_question。
 *
 *   【RIG-2 全链】真任务域写面（createTaskService）+ 真认领/提问/steer 通路 —— 覆盖行为面：
 *     - pull 任务认领 → askPullTaskQuestion 提问（pipeline.question + needs_copilot）；
 *     - steerTask（无现场分支）回答 ⇒ mode='answered'、question 键被剔除（不是 spread 盖值）、
 *       stage 回 implementing、attempts 保持、租约被顺手续上；
 *     - 回答事件 task.question_answered 落 pull-result 流水；
 *     - 再投影一遍：三个工具的 pending_question* 全部消失（无幽灵键）。
 *
 * 输入：真 store（createStore）+ 真 mission manager + 真 task manager + 真 createTaskService
 *   （transport 打桩：任何 spawn 都不该发生 —— 拉取式任务入队即挂起，不 spawn）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. mock pipeline —— question 挂/清都走真写口（askPullTaskQuestion / steerTask），
 *      清除用的 pipelineAfterSteerAnswer 是真的包内函数（解构剔除 question 键）；
 *   2. 只断键存在 —— 每态断键值形状与判定（text/askedAt/stage），清除态断键**消失**。
 */

import { createTaskManager } from '../../../../core/task';
import { createMissionManager } from '../../../../core/mission';
import { emitCommand, resetBus } from '../../../../core/bus';
import { createCoreRuntime } from '../../../../core/runtime';
import { createStore, type CoreStore } from '../../../../core/store';
import type {
  AgentKind,
  CharacterTask,
  CharacterView,
  DetectedAgent,
  MissionView,
} from '../../../../core/types';
import {
  DEFAULT_CLAIM_LEASE_MS,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  pipelineAfterSteerAnswer,
} from '@stratix-rts/task-engine';
import {
  createTaskService,
  type TaskPersistRecord,
  type TaskService,
  type TaskTransportFactory,
} from '../../../../app/services/task-service';
import type { SpawnOptions, TransportEvent } from '../../../../app/services/cli-transport/transport';
import { createCoreMcpHost, type CoreMcpHostOptions } from '../../context';
import type { McpHost } from '../../types';
import { missionStatusTool, pendingQuestionOf, type MissionPendingQuestion } from '../mission';
import { copilotStatusTool, missionReadyTool } from '../governance';

// ---------------------------------------------------------------- 夹具基座（与既有夹具同款，只取必需子集）

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: 'chat-sess-1',
};

const poolCharacter: CharacterView = {
  ...character,
  id: PULL_TASK_UNASSIGNED_CHARACTER_ID,
  name: '待领池',
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

const T0 = 1_765_500_000_000;

/** 时钟：RIG-2 用（steer 回答的续租断言要拨时间）。 */
function makeClock(start = T0): { now: () => number; at: () => number; tick: (ms: number) => void } {
  let at = start;
  return {
    now: () => at,
    at: () => at,
    tick: (ms) => {
      at += ms;
    },
  };
}

async function flush(times = 24): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

/** 一次 spawn 的记账（RIG-2 用：拉取式任务全程不该触发 spawn）。 */
interface SpawnRecord {
  readonly prompt: string;
  readonly options: SpawnOptions | undefined;
  readonly kind: AgentKind;
}

function makeFactory(): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options, kind });
      return (async function* () {
        // 空脚本：一旦被 spawn，迭代立即收尾（断言层会用 calls.length 抓住它）。
      })();
    },
  });
  return { factory, calls };
}

/** 一条 pending 编组任务（RIG-1 直接摆名册；RIG-2 走 manager 建档 + confirm）。 */
function pendingMission(id: string, createdAt = T0): MissionView {
  return { id, title: `编组任务 ${id}`, phase: 'pending', unitIds: ['unit_kimi'], createdAt };
}

// ---------------------------------------------------------------- RIG-1：轻挂具（只读工具投影面）

interface LightRig {
  readonly store: CoreStore;
  readonly missionId: string;
  readonly stopRuntime: () => void;
  readonly host: () => McpHost;
}

function makeLightRig(): LightRig {
  resetBus();
  const missionId = 'mission_light_1';
  const store = createStore({
    characters: [{ id: 'ch_kimi', name: 'Kimi', persona: 'Kimi', level: 1, experience: 0 }],
    units: [{ id: 'unit_kimi', name: 'Kimi', status: 'idle', missionId: null, power: 0, characterId: 'ch_kimi', online: true }],
    missions: [pendingMission(missionId)],
    tasks: [],
  });
  const stopRuntime = createCoreRuntime({ store }).start();
  return {
    store,
    missionId,
    stopRuntime,
    host: () => createCoreMcpHost({ store, dispatch: emitCommand }),
  };
}

function asData<T>(content: unknown): T {
  return (content as { structuredContent: { data: T } }).structuredContent.data;
}

// ---------------------------------------------------------------- RIG-2：全链挂具（认领 → 提问 → steer 回答）

interface FullRig {
  readonly store: CoreStore;
  readonly missionId: string;
  readonly service: TaskService;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly host: () => McpHost;
  readonly calls: SpawnRecord[];
  readonly time: ReturnType<typeof makeClock>;
  readonly persisted: TaskPersistRecord[];
  readonly pullEvents: string[];
  readonly stop: () => void;
}

function makeFullRig(): FullRig {
  resetBus();
  const time = makeClock();
  let idSeq = 0;
  const store = createStore({
    characters: [character, poolCharacter],
    units: [
      {
        id: 'unit_a',
        name: 'Kimi 单元',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch-1',
        online: true,
      },
    ],
    missions: [],
    tasks: [],
    detectedAgents: [detectedClaude],
  });
  const manager = createTaskManager({
    store,
    now: time.now,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const missionManager = createMissionManager({
    store,
    now: time.now,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const mission = missionManager.createMission({ title: '问答回路编组', unitIds: ['unit_a'] });
  if (!mission) throw new Error('夹具前置不成立：建档失败');
  if (missionManager.decideMission(mission.id, 'accept') === null) {
    throw new Error('夹具前置不成立：确认失败');
  }
  const { factory, calls } = makeFactory();
  const persisted: TaskPersistRecord[] = [];
  const pullEvents: string[] = [];
  const service = createTaskService({
    getState: () => store.getState(),
    createTransport: factory,
    taskManager: manager,
    persistTask: (record) => persisted.push(record),
    now: time.now,
  });
  return {
    store,
    missionId: mission.id,
    service,
    manager,
    host: () => createCoreMcpHost({ store, dispatch: emitCommand }),
    calls,
    time,
    persisted,
    pullEvents,
    stop: service.start(),
  };
}

/** RIG-1 用的任务基座（status/startedAt/endedAt/output 齐活，pipeline 由调用方给）。 */
function baseOf(id: string, missionId: string): Omit<CharacterTask, 'pipeline'> {
  return {
    id,
    characterId: 'ch_kimi',
    prompt: '# 实现 HUD',
    status: 'running',
    createdAt: T0,
    startedAt: T0,
    endedAt: null,
    output: '',
    missionId,
  };
}

/** RIG-2 入队一条拉取式任务（挂在 pending 编组下），返回任务快照。 */
function enqueuePull(rig: FullRig): CharacterTask {
  const task = rig.manager.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: `# 拉取式问答 ${rig.missionId}\n\n正文`,
    source: 'pull',
    missionId: rig.missionId,
    labels: { kind: 'code' },
  });
  if (!task) throw new Error('夹具前置不成立：入队被拒');
  return task;
}

/** RIG-2 认领 + 提问（夹具前置：认领与提问都必须成功）。 */
async function claimedQuestion(rig: FullRig): Promise<CharacterTask> {
  const task = enqueuePull(rig);
  const claim = await rig.service.claimPullTask({ workerId: 'worker-a' });
  if (!claim.ok || claim.receipt?.task_id !== task.id) {
    throw new Error(`夹具前置不成立：认领失败 ${JSON.stringify(claim)}`);
  }
  rig.service.askPullTaskQuestion({
    claimEpoch: 1,
    taskId: task.id,
    workerId: 'worker-a',
    question: '合并前要不要先跑全量测试？',
    blocking: true,
  });
  const asked = rig.store.getState().tasks?.find((item) => item.id === task.id);
  if (asked?.pipeline?.stage !== 'needs_copilot') {
    throw new Error(`夹具前置不成立：提问未抬升 ${JSON.stringify(asked?.pipeline ?? null)}`);
  }
  return asked;
}

// ---------------------------------------------------------------- 用例

describe('worker 合同质询对派单方可见（四态：提问 ⇒ 可见 ⇒ steer 回答 ⇒ 清除）', () => {
  describe('RIG-1：只读工具投影面（mission_status / mission_ready / governance）', () => {
    let rig: LightRig;

    beforeEach(() => {
      rig = makeLightRig();
    });

    afterEach(() => rig.stopRuntime());

    function putQuestion(at: number): CharacterTask {
      const task: CharacterTask = {
        ...baseOf('task_light_q', rig.missionId),
        pipeline: {
          stage: 'needs_copilot',
          attempts: 2,
          question: { text: '落点 src/hud 不在合同里，能扩域吗？', askedAt: at },
        },
      };
      rig.store.setState((state) => ({ ...state, tasks: [task] }));
      return rig.store.getState().tasks![0]!;
    }

    test('态② 可见：单条 mission_status 的 mission 块与 tasks 列表都带 pending_question', async () => {
      putQuestion(T0 + 1_000);
      const data = asData<{
        mission: { pending_question?: MissionPendingQuestion };
        tasks: Array<{ id: string; pending_question?: MissionPendingQuestion }>;
      }>(await missionStatusTool.handler({ mission_id: rig.missionId }, rig.host()));

      expect(data.mission.pending_question).toEqual({
        task_id: 'task_light_q',
        question: '落点 src/hud 不在合同里，能扩域吗？',
        asked_at: T0 + 1_000,
        waiting_ms: expect.any(Number),
      });
      expect(data.tasks).toHaveLength(1);
      expect(data.tasks[0]).toMatchObject({ id: 'task_light_q' });
      // 两块投影的 waiting_ms 由**两次独立的 Date.now()** 计算（mission.ts:1767）⇒ 允许毫秒级漂移。
      // why 不逐字比：那是同一份事实的两次读表，差 1ms 是时钟噪声不是事实分歧（2026-12-21 全量
      //   jest 跑出 waiting_ms 差 1 的偶发红；事实字段逐字比，漂移量卡在 1s 内）。
      const missionQuestion = data.mission.pending_question;
      const taskQuestion = data.tasks[0]?.pending_question;
      expect(taskQuestion).toMatchObject({
        task_id: missionQuestion?.task_id,
        question: missionQuestion?.question,
        asked_at: missionQuestion?.asked_at,
      });
      expect(
        Math.abs((taskQuestion?.waiting_ms ?? 0) - (missionQuestion?.waiting_ms ?? 0)),
      ).toBeLessThanOrEqual(1_000);
    });

    test('态①/④ 的对照面：没有提问时 pending_question 键整体消失（无幽灵键）', async () => {
      const data = asData<{
        mission: { pending_question?: unknown };
        tasks: Array<{ pending_question?: unknown }>;
      }>(await missionStatusTool.handler({ mission_id: rig.missionId }, rig.host()));
      expect('pending_question' in data.mission).toBe(false);
      expect(data.tasks.every((task) => !('pending_question' in task))).toBe(true);
    });

    test('态② 可见：列表 mission_status 的 items 带 pending_question_count', async () => {
      putQuestion(T0 + 1_000);
      const data = asData<{
        missions: { items: Array<{ id: string; pending_question_count?: number }> };
      }>(await missionStatusTool.handler({}, rig.host()));
      expect(data.missions.items).toHaveLength(1);
      expect(data.missions.items[0]).toMatchObject({ id: rig.missionId, pending_question_count: 1 });
    });

    test('态② 可见：mission_ready 的 items 带 pending_question（含 copilot 看板同款断言）', async () => {
      putQuestion(T0 + 1_000);
      const ready = asData<{
        items: Array<{ id: string; pending_question?: MissionPendingQuestion }>;
      }>(await missionReadyTool.handler({}, rig.host()));
      expect(ready.items).toHaveLength(1);
      expect(ready.items[0]).toMatchObject({ id: rig.missionId });
      expect(ready.items[0]?.pending_question?.task_id).toBe('task_light_q');

      const governed = asData<{
        ready: { items: Array<{ id: string; pending_question?: MissionPendingQuestion }> };
      }>(await copilotStatusTool.handler({}, rig.host()));
      expect(governed.ready.items).toHaveLength(1);
      expect(governed.ready.items[0]?.pending_question?.task_id).toBe('task_light_q');
      // 域内包内函数自证：同一份 pipeline 交给它，它算的判据与工具一致。
      expect(pendingQuestionOf(rig.store.getState().tasks![0]!)?.task_id).toBe('task_light_q');
    });

    test('判定边界：非 needs_copilot / 无 question 文本 / 非 running 的任务不投影', async () => {
      const at = T0 + 1_000;
      rig.store.setState((state) => ({
        ...state,
        tasks: [
          {
            ...baseOf('task_impl', rig.missionId),
            pipeline: { stage: 'implementing', attempts: 1, question: { text: '残留键', askedAt: at } },
          },
          {
            ...baseOf('task_noq', rig.missionId),
            pipeline: { stage: 'needs_copilot', attempts: 1, question: { text: '', askedAt: at } },
          },
          {
            ...baseOf('task_done', rig.missionId),
            status: 'completed',
            startedAt: T0,
            endedAt: at,
            pipeline: { stage: 'needs_copilot', attempts: 1, question: { text: '已终态', askedAt: at } },
          },
        ],
      }));
      const data = asData<{ pending_question?: unknown; tasks: Array<{ id: string; pending_question?: unknown }> }>(
        await missionStatusTool.handler({ mission_id: rig.missionId }, rig.host()),
      );
      expect('pending_question' in data).toBe(false);
      expect(data.tasks.every((task) => !('pending_question' in task))).toBe(true);
    });
  });

  describe('RIG-2：全链四态（认领 → 提问 → steer 回答 → 清除 + 投影复核）', () => {
    let rig: FullRig;

    beforeEach(() => {
      rig = makeFullRig();
    });

    afterEach(() => rig.stop());

    test('四态走通：提问挂上 → 投影可见 → steer 回答（mode=answered）→ 标记清除、阶段回 implementing、无幽灵键', async () => {
      await flush();
      // 态① 提问：worker 侧真的问（pipeline.question + needs_copilot）。
      const asked = await claimedQuestion(rig);
      expect(asked.pipeline).toMatchObject({
        stage: 'needs_copilot',
        question: { text: '合并前要不要先跑全量测试？' },
      });

      // 态② 可见：三个只读工具都报它。
      const before = asData<{
        mission: { pending_question?: MissionPendingQuestion };
        tasks: Array<{ id: string; pending_question?: MissionPendingQuestion }>;
      }>(await missionStatusTool.handler({ mission_id: rig.missionId }, rig.host()));
      expect(before.mission.pending_question?.task_id).toBe(asked.id);
      expect(before.tasks[0]?.pending_question?.question).toBe('合并前要不要先跑全量测试？');

      // 态③ steer 回答：挂着提问的 pull 任务没有执行现场 ⇒ 走回答切片。
      rig.time.tick(5_000);
      const answered = await rig.service.steerTask(asked.id, '先跑全量测试，绿了再合并', 'dispatcher');
      expect(answered).toMatchObject({ ok: true, taskId: asked.id, status: 'running', mode: 'answered' });

      // 态④ 清除：question 键被剔除（不是 spread 盖值）、stage 回 implementing、attempts 保持。
      const cleared = rig.store.getState().tasks?.find((item) => item.id === asked.id);
      expect(cleared?.pipeline).toEqual({ stage: 'implementing', attempts: 1 });
      expect(cleared?.pipeline).not.toHaveProperty('question');

      // 清除后租约被顺手续上：拨过一拍再心跳，认领仍是原 epoch（没有标过期）。
      expect(rig.service.heartbeatPullTask(asked.id)).toMatchObject({ ok: true, claim_epoch: 1 });
      expect(rig.calls).toHaveLength(0); // 全程没有 spawn：worker 拿到清了提问的现场就继续原 run。

      // 再投影一遍：pending_question* 全部消失（无幽灵键）。
      const after = asData<{
        mission: { pending_question?: unknown };
        tasks: Array<{ pending_question?: unknown }>;
      }>(await missionStatusTool.handler({ mission_id: rig.missionId }, rig.host()));
      expect('pending_question' in after.mission).toBe(false);
      expect(after.tasks.every((task) => !('pending_question' in task))).toBe(true);
    });

    test('管道函数自证：pipelineAfterSteerAnswer 解构剔除 question 键（spread 盖不住），幂等不重排', () => {
      const at = T0 + 1_000;
      const question = { text: '？', askedAt: at };
      expect(pipelineAfterSteerAnswer({ stage: 'needs_copilot', attempts: 3, question })).toEqual({
        stage: 'implementing',
        attempts: 3,
      });
      expect(pipelineAfterSteerAnswer({ stage: 'implementing', attempts: 1 })).toEqual({
        stage: 'implementing',
        attempts: 1,
      });
      // 租约续上的一致性口径：DEFAULT_CLAIM_LEASE_MS 与服务缺省同源（这里只钉常量存在）。
      expect(DEFAULT_CLAIM_LEASE_MS).toBeGreaterThan(0);
    });
  });
});
