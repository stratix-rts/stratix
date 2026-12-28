/**
 * 单测：**失联判死留痕 —— 结构化 lastActivity 三件事**（@since task_1798450459820_7）。
 *
 * 钉的是 boot 链路上的三件事（判死语义零改动，只加「证据」）：
 *   1. 误杀钉 —— 影子账缺席（未配 storage）⇒ 现查口不注入 ⇒ 失败原因**逐字现状**
 *      （无「泵侧最后输出活动」对照段、无 `[最后活动口径]` 结构化行）；
 *      真机实证场景：判据停在 16:50:39（startedAt 基线）、泵侧 16:53:59 仍在产出，
 *      两 timestamps 差 3'20" —— 过去这类误杀在留痕里查不出时差，本钉先钉「缺席不加痕」。
 *      注：开工即建 task_run 会话（task_started 一条）⇒ 判据吃②级（session_last_event_at）
 *      —— 与生产派单式开工路径同形。
 *   2. 真失联对照钉 —— ①级埋点喂食（activity_feed）与泵侧影子账**同刻** ⇒
 *      对照段（人话）与结构化行（机器）带**同一个数值**：source=activity_feed、at=泵侧读数。
 *   3. 时差钉 —— 判据停在 startedAt（③级）、泵侧晚于判据（仍在产出）⇒
 *      留痕里 `at < pump_last_output_at` 方向可对（正是误杀场景的形状）。
 *      去墙钟悬摆（@since task_1798456908341_1 R2）：判据锚读开工定格的会话
 *      `lastEventAt` 当固定基线，泵侧经 markWorkspaceProgress 显式时刻直填（基线+偏移）
 *      —— 两侧数值由构造钉死，不再依赖两次真实时钟取值的间隔
 *      （上轮两次 `Date.now()` 同毫秒 ⇒ `toBeLessThan` 悬摆，全量并发复跑挂过 1 次）。
 *
 * 夹具：真 bootStratixService（dataDir = 临时目录）+ 假 transport（吐一条有信息量的消息后
 *   挂在 abort 上）+ 手动 sweep（sweepIntervalMs 0：不起定时器，判定拍由用例拨）。
 *   带 storage 的用例用真 createServiceStorage（生产同款 SQLite 适配器，套件级一份）；
 *   泵侧影子账 / ①级埋点经 boot 句柄 seam（observe / markActivity）确定性喂食 ——
 *   执行环的自然落库节流拍是 60s，夹具里喂不进去，只能走 seam（喂食口本身就是本单接线）。
 * 禁止事项：不调真 CLI；不 mock boot / 处置节点 / 执行环（验的就是这条链）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import type { DetectedAgent } from '../../../core/types';
import { destroyDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';
import type { LostContactEvent } from '../probe-dispatch';
import { LAST_ACTIVITY_TRACE_MARKER } from '../probe-dispatch-disposition';
import { createServiceStorage, type ServiceStorage } from '../storage';

const CHARACTER_ID = 'ch-lost-last-activity';
const noopLogger = (): void => undefined;

const CLAUDE_DETECTED: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/bin/claude',
};

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitFor(what: string, predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${what}`);
    await delay(10);
  }
}

/** 种一个可接单的角色（执行环的出队守门看本机检测结果，生产由开机探测写入）。 */
function seedStore(): CoreStore {
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [{
      id: CHARACTER_ID,
      name: '照野',
      persona: '先量再画。',
      level: 6,
      experience: 1570,
      agentKind: 'claude-code',
      skinId: null,
      externalSessionId: null,
    }],
    units: [],
  }));
  store.setDetectedAgents([CLAUDE_DETECTED]);
  return store;
}

/** 假执行体：吐一条**有信息量**的消息后挂在 abort 上（abort 才以 error{aborted} 收尾）。 */
function fakeTransport(onSpawn: () => void): TaskTransportFactory {
  return () => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
      if (prompt === 'HEARTBEAT') {
        const probeRun = async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: 'probe' };
        };
        return { [Symbol.asyncIterator]: () => probeRun() };
      }
      onSpawn();
      const signal = options?.signal ?? null;
      const run = async function* (): AsyncGenerator<TransportEvent> {
        yield { type: 'message', text: '正常产出中的一段话' };
        await new Promise<void>((resolve) => {
          signal?.addEventListener('abort', () => resolve(), { once: true });
        });
        yield { type: 'error', code: 'aborted', message: '已被中止' };
      };
      return { [Symbol.asyncIterator]: () => run() };
    },
  });
}

/** 派一条任务跑到 running（阈值 1ms 的探测配置 ⇒ 拍 1 基线、拍 2 判 timeout）。 */
async function assignAndWaitRunning(
  store: CoreStore,
  booted: ReturnType<typeof bootStratixService>,
  spawnCount: () => number
): Promise<string> {
  emitCommand({ type: 'task.assign', characterId: CHARACTER_ID, prompt: '跑到被判死' });
  await waitFor('任务 running', () =>
    (store.getState().tasks ?? []).some((task) => task.status === 'running'));
  await waitFor('执行体拉起', () => spawnCount() === 1);
  const taskId = (store.getState().tasks ?? []).find((task) => task.status === 'running')!.id;
  // 拍 1：基线拍（只登记观测值，不出事件 —— 既有夹具已证的时序）。
  expect(await booted.lostContactProbe!.sweep()).toBe(0);
  return taskId;
}

describe('组合根：失联判死留痕 —— 结构化 lastActivity（source / at / 泵侧现查）', () => {
  /** 套件级：真 storage 的库目录（两个带 storage 的用例共用一份，任务 id 互不相干）。 */
  let storeRoot: string;
  let storage: ServiceStorage;
  /** 用例级：boot 的 dataDir（每用例独立，互不踩工作区/死信台账）。 */
  let caseDir: string;

  beforeAll(async () => {
    storeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-lost-trace-store-'));
    storage = await createServiceStorage({ dataDir: storeRoot, logger: noopLogger });
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(storeRoot, { recursive: true, force: true });
  });

  beforeEach(() => {
    resetBus();
    caseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-lost-trace-case-'));
  });

  afterEach(() => {
    resetBus();
    fs.rmSync(caseDir, { recursive: true, force: true });
  });

  it('误杀钉：无 storage ⇒ 影子账缺席 ⇒ 现查口不注入 ⇒ 留痕与现状逐字一致（零回归面）', async () => {
    const store = seedStore();
    const lines: string[] = [];
    const delivered: LostContactEvent[] = [];
    let spawnCount = 0;
    const booted = bootStratixService({
      store,
      dataDir: caseDir,
      detectAgents: false,
      createTransport: fakeTransport(() => {
        spawnCount += 1;
      }),
      logger: (line) => lines.push(line),
      lostContactProbe: {
        enabled: true,
        sweepIntervalMs: 0, // 判定拍由本用例拨。
        inactivityTimeoutMs: 1, // 阈值压到 1ms：第二拍必判 timeout。
        deliver: (event) => delivered.push(event),
      },
    });

    try {
      // 影子账缺席的直接证据：句柄上没有读口（⇒ 处置节点也不注入现查口）。
      expect(booted.lostContactProbe).not.toBeNull();
      expect(booted.outputActivityShadow).toBeNull();

      const taskId = await assignAndWaitRunning(store, booted, () => spawnCount);
      await delay(5);
      expect(await booted.lostContactProbe!.sweep()).toBe(1);
      expect(delivered.map((event) => event.type)).toEqual(['timeout']);
      // 无埋点喂食 ⇒ 判据吃②级：task_run 会话在开工即建（task_started 一条，≈startedAt），
      // 事件自带信号源口径 —— 与生产派单式开工路径同形。
      expect(delivered[0]!.task_id).toBe(taskId);
      expect(delivered[0]!.last_activity_source).toBe('session_last_event_at');

      // 终态与失败原因：判据串逐字现状 —— 对照段与结构化行**都不追加**。
      const task = store.getState().tasks!.find((item) => item.id === taskId)!;
      expect(task.status).toBe('failed');
      expect(task.output?.startsWith('空闲超时：')).toBe(true);
      expect(task.output).toContain('失联探测判定 timeout');
      expect(task.output).not.toContain('泵侧最后输出活动');
      expect(task.output).not.toContain(LAST_ACTIVITY_TRACE_MARKER);
      // 处置面照旧走了（通知面 + 处置日志并存，既有口径不受影响）。
      expect(lines.some((line) => line.startsWith('[probe-disposition] 失联处置'))).toBe(true);
    } finally {
      booted.stop();
    }
  });

  it('真失联对照钉：①级埋点与泵侧影子账同刻 ⇒ 对照段与结构化行同源同值', async () => {
    const store = seedStore();
    const delivered: LostContactEvent[] = [];
    let spawnCount = 0;
    const booted = bootStratixService({
      store,
      dataDir: caseDir,
      detectAgents: false,
      createTransport: fakeTransport(() => {
        spawnCount += 1;
      }),
      logger: noopLogger,
      storage,
      lostContactProbe: {
        enabled: true,
        sweepIntervalMs: 0,
        inactivityTimeoutMs: 1,
        deliver: (event) => delivered.push(event),
      },
    });

    try {
      expect(booted.outputActivityShadow).not.toBeNull();
      const taskId = await assignAndWaitRunning(store, booted, () => spawnCount);

      // 基线拍后**成对同刻喂食**：①级判据埋点与泵侧影子账同一时刻推进
      //   （复现生产拍：埋点 mark 与落库观测读数同源 —— 真失联前最后一拍产出）。
      const fedAt = Date.now();
      booted.outputActivityShadow!.markActivity!(taskId, fedAt);
      booted.outputActivityShadow!.markWorkspaceProgress!(taskId, fedAt);
      expect(booted.outputActivityShadow!.read(taskId)?.lastOutputAt).toBe(fedAt);

      await delay(5);
      expect(await booted.lostContactProbe!.sweep()).toBe(1);
      expect(delivered.map((event) => event.type)).toEqual(['timeout']);
      expect(delivered[0]!.last_activity_source).toBe('activity_feed');
      expect(delivered[0]!.last_activity_at).toBe(fedAt);

      const task = store.getState().tasks!.find((item) => item.id === taskId)!;
      expect(task.status).toBe('failed');
      expect(task.output?.startsWith('空闲超时：')).toBe(true);

      // 结构化三件事（末行）：source / at / pump_last_output_at —— 与文案同源同一数值。
      const traceLine = task.output!
        .split('\n')
        .find((line) => line.startsWith(LAST_ACTIVITY_TRACE_MARKER))!;
      expect(traceLine).toBe(
        `${LAST_ACTIVITY_TRACE_MARKER} source=activity_feed;at=${fedAt};pump_last_output_at=${fedAt}`
      );
      // 人话对照段（第一行行尾）：泵侧时刻与结构化字段**同一个数**，且不写「未知」。
      const firstLine = task.output!.split('\n')[0]!;
      expect(firstLine).toContain('失联探测判定 timeout');
      expect(firstLine).toContain(`最后活动=${fedAt}`);
      expect(firstLine).toContain(`泵侧最后输出活动=${fedAt}`);
      expect(firstLine).toContain('（信号源=activity_feed）');
      expect(firstLine).not.toContain('未知');
    } finally {
      booted.stop();
    }
  });

  it('时差钉：判据停在 startedAt（③级）、泵侧晚于判据 ⇒ 留痕里两侧时差方向可对', async () => {
    const store = seedStore();
    const delivered: LostContactEvent[] = [];
    let spawnCount = 0;
    const booted = bootStratixService({
      store,
      dataDir: caseDir,
      detectAgents: false,
      createTransport: fakeTransport(() => {
        spawnCount += 1;
      }),
      logger: noopLogger,
      storage,
      lostContactProbe: {
        enabled: true,
        sweepIntervalMs: 0,
        inactivityTimeoutMs: 1,
        deliver: (event) => delivered.push(event),
      },
    });

    try {
      const taskId = await assignAndWaitRunning(store, booted, () => spawnCount);
      // 判据锚（去墙钟悬摆 · task_1798456908341_1 R2）：task_run 会话的 `lastEventAt`
      //   在开工事件后定格（本用例窗口内不再追加会话事件）⇒ 开工读一次当**固定基线**
      //   —— 判死判定读的就是同一份定格账面（②级），与真实时钟取值间隔解耦。
      const sessionAnchor = store
        .getState()
        .sessions?.find((record) => record.kind === 'task_run' && record.refId === taskId);
      expect(sessionAnchor).toBeDefined();
      const judgedAt = sessionAnchor!.lastEventAt;
      // 判死前只喂影子账（不喂①级埋点）：执行环仍在产出 ⇒ 泵侧读数晚于判据锚。
      //   真机实证场景：判据 16:50:39（startedAt 基线）vs 泵侧 16:53:59 仍在产出，差 3'20"
      //   泵侧走**显式时刻直填**（markWorkspaceProgress 带时刻参数 —— 既有注入口，
      //   task-output-activity.ts:125）：固定基线 + 3'20"（=200s，实证时差形状的复刻）。
      //   两侧数值由构造钉死，「泵侧 > 判据」方向不再吃两次真实时钟取值的间隔
      //   （时差幅度本就不在钉面上，偏移取大以免疫负载抖动）。
      const pumpAt = judgedAt + 200_000;
      booted.outputActivityShadow!.markWorkspaceProgress!(taskId, pumpAt);
      expect(booted.outputActivityShadow!.read(taskId)!.lastOutputAt).toBe(pumpAt);
      // 泵侧读数晚于开工锚（startedAt ≤ 会话锚 < 泵侧读数 —— 构造保证的方向）。
      expect(pumpAt).toBeGreaterThan(
        store.getState().tasks!.find((item) => item.id === taskId)!.startedAt!
      );

      await delay(5);
      expect(await booted.lostContactProbe!.sweep()).toBe(1);
      expect(delivered.map((event) => event.type)).toEqual(['timeout']);
      expect(delivered[0]!.last_activity_source).toBe('session_last_event_at');
      // 判据吃的正是上面定格的会话锚（防串台：旁路事件若动了 lastEventAt，此处先红）。
      expect(delivered[0]!.last_activity_at).toBe(judgedAt);
      expect(delivered[0]!.last_activity_at!).toBeLessThan(pumpAt);

      const task = store.getState().tasks!.find((item) => item.id === taskId)!;
      expect(task.status).toBe('failed');
      const traceLine = task.output!
        .split('\n')
        .find((line) => line.startsWith(LAST_ACTIVITY_TRACE_MARKER))!;
      expect(traceLine).toBe(
        `${LAST_ACTIVITY_TRACE_MARKER} source=session_last_event_at;at=${judgedAt};pump_last_output_at=${pumpAt}`
      );
      const firstLine = task.output!.split('\n')[0]!;
      expect(firstLine).toContain(`最后活动=${judgedAt}`);
      expect(firstLine).toContain(`泵侧最后输出活动=${pumpAt}`);
      expect(firstLine).toContain('（信号源=session_last_event_at）');
    } finally {
      booted.stop();
    }
  });
});
