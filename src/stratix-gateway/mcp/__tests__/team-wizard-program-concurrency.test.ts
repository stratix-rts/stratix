/**
 * 文件职责：`stratix_team_wizard` × **真 service 并发**下的同键幂等验收（R2）
 *   （task_1798892111261_10 · mission_1798869670947_7）—— 补上
 *   `reports/weak-model/task_1798867012182_1.md` §8 明写的那处空白：**并发与竞态未覆盖**。
 *
 * 为什么必须单独一份：PR#273 的组合测试（`team-wizard-program-integration.test.ts`）只证了
 *   **同键顺序回放**（第二个请求排在第一个**完成之后** ⇒ 读到 completed 记录 ⇒ 回放）。
 *   顺序回放证不了竞态：真正危险的是「第二个请求挤在第一个**还没把终回执写回账本**的窗口里」。
 *   ⇒ 本单用**测试屏障**把 N 个请求同时放进同一个窗口，看会不会建出两支队 / 两份角色 / 两份 program。
 *
 * 输入（全部真件，**零替身**）：
 *   · 真 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ driver 注册表；
 *   · 真 program 服务（`createProgramService` + 真 programs DAO + 真 sql.js 库 + 真临时 dataDir）；
 *   · 真 MCP server（`createMcpServer` + `buildToolRegistry`）—— 一律经 `tools/call` 走协议层；
 *   · 真幂等账（`createNodeTeamIdempotencyStore`，`<dataDir>/team-idempotency.json` 原子替换写）。
 *
 * 唯一的测试插桩（**不改生产语义**，只观测 / 只加屏障）：
 *   1. `observingLedger`：包住**真**文件账，逐次记录 read / begin / finalize 的实际结果
 *      —— 用来证明「撞门发生在终回执写回**之前**」（而不是排在完成之后的回放）；
 *   2. `createProgramHold`：包住**真** program 服务，在 `createProgram` 入口停一下
 *      —— 让首个请求**手握一条 pending 记录**停在半路，逼其余并发请求挤进同一个窗口。
 *      真服务照常做全部落库工作，包装层只加一道测试屏障（不改判定、不改返回值）；
 *   3. `createBarrier`：N 个请求同时放行 —— 顺序 `await` 只能证回放面，证不了并发。
 *
 * 禁止事项：
 *   1. 不用 programService 替身 —— 替身只证明回执长得对，不证明落库；
 *   2. 不用顺序 `await` 冒充并发；
 *   3. 不猜哪个请求是首次 —— 并发下「谁是赢家」是时序事实，断言只认**不变量**
 *      （一支队 / 一个编组任务 / 一行 program / 号一致）；
 *   4. 不碰真实用户名册与 7724 —— 每例一份隔离 store + 临时目录 + 临时 SQLite 库，收尾关闭并删除。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createProgramService, type ProgramService } from '../../../app/services/program-service';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { createNodeTeamIdempotencyStore } from '../../../app/services/team-idempotency-store';
import { emitCommand } from '../../../core/bus';
import type {
  TeamIdempotencyIntent,
  TeamIdempotencyLedger,
  TeamIdempotencyRecord,
  TeamIdempotencyScope,
} from '../../../core/team/idempotency';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { TaskManager } from '../../../core/task';
import type { CharacterView } from '../../../core/types';
import { Database } from '../../../stratix-database/sqlite-adapter';

import { createCoreMcpHost } from '../context';
import type { McpErrorPayload } from '../envelope';
import { buildToolRegistry } from '../registry';
import { createMcpServer, type McpServer } from '../server';
import { missionStatusTool } from '../tools/mission';
import { programGetTool } from '../tools/program';
import { registryTool } from '../tools/registry';
import { teamWizardTool } from '../tools/team-wizard';
import type { McpHost } from '../types';

/* ------------------------------------------------------------------ *
 * 夹具常量
 * ------------------------------------------------------------------ */

/** 名册里既有的一位（建队的硬前置：名册非空 + 有活跃 driver）。 */
const LEAD: CharacterView = {
  id: 'char_lead',
  name: '老周',
  persona: '资深工程师，负责派工与复核。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: 'default',
  instanceId: 'wsp_sandbox',
};

/** 一句话目标（命中游戏开发队；program 的 goal_text 逐字等于它）。 */
const GOAL = '做一个像素风平台跳跃游戏，有两关和一个 boss';

/** 本单用的幂等键（同作用域 = 同实例 + 同键）。 */
const KEY = 'wiz-concurrent-1';

/** 同键并发请求数（合同要求 ≥ 4）。 */
const CONCURRENCY = 4;

/** 回执的数据段（只取本单要断言的字段）。 */
interface WizardData {
  readonly status: string;
  readonly mission_id: string | null;
  readonly characters: readonly { readonly id: string; readonly unit_id: string | null }[];
  readonly idempotent_replay: boolean;
  /** program 段（缺位时**键不存在** —— compact 投影把 null 占位一律丢键）。 */
  readonly program?: { readonly id: string; readonly goal_phase: string; readonly round: number; readonly max_rounds: number };
  readonly program_note: string;
}

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: McpErrorPayload;
}

let sequence = 0;

/** 经真 MCP 协议层发一次 tools/call，取回信封（工具失败走信封，不走协议层错误）。 */
async function callTool(
  server: McpServer,
  name: string,
  args: Readonly<Record<string, unknown>>,
): Promise<Envelope> {
  const frame = await server.handlePayload({
    jsonrpc: '2.0',
    id: ++sequence,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (!frame || !('result' in frame)) throw new Error('期望 JSON-RPC 成功帧（工具失败走信封，不走协议层错误）');
  const result = frame.result as { structuredContent?: Envelope; isError?: boolean };
  const envelope = (result.structuredContent ?? {}) as Envelope;
  expect(result.isError === true).toBe(envelope.ok === false);
  return envelope;
}

/** 调一次向导并取回信封（**成功与失败都返回信封** —— 并发面要统计的是信封本身）。 */
async function callWizardEnvelope(
  server: McpServer,
  args: Readonly<Record<string, unknown>>,
): Promise<Envelope> {
  return callTool(server, 'stratix_team_wizard', args);
}

/* ------------------------------------------------------------------ *
 * 小工具：延迟量 / 超时闸 / 放行屏障 / 在飞计数
 * ------------------------------------------------------------------ */

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T | PromiseLike<T>): void;
  reject(reason?: unknown): void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 给 promise 加时限（卡住时给出人话原因，而不是让 jest 干等到超时）。 */
async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 放行屏障：N 个参与者**同时**放行（不是顺序 await）。
 *
 * why 不用顺序 await：顺序 await 让后到的请求排在前面那个**完成之后** ⇒ 走的是回放面，
 *   证不了「撞在 pending 窗口里」这件要命的事（PR#273 已覆盖回放面）。
 */
function createBarrier(participants: number): { arrive(): Promise<void> } {
  let arrived = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  return {
    async arrive(): Promise<void> {
      arrived += 1;
      if (arrived >= participants) open();
      await gate;
    },
  };
}

/** 在飞请求计数（证明「请求真实重叠」而不是排着队来）。 */
class InFlightMeter {
  private current = 0;
  private high = 0;

  async track<T>(run: () => Promise<T>): Promise<T> {
    this.current += 1;
    this.high = Math.max(this.high, this.current);
    try {
      return await run();
    } finally {
      this.current -= 1;
    }
  }

  /** 同时在飞的最大请求数。 */
  get peak(): number {
    return this.high;
  }
}

/** 把事件循环里挂着的微任务 / immediate 跑干净（core 状态是同步落的，但留一道保险）。 */
async function flushAsync(): Promise<void> {
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
}

/* ------------------------------------------------------------------ *
 * 幂等账观察器（包真账：只观测，不改判定）
 * ------------------------------------------------------------------ */

type LedgerOp = 'read' | 'begin' | 'finalize';
/** 观察到的状态：absent = 没有记录；pending = 未决；completed = 终回执已落；rejected = 真实现抛了。 */
type LedgerState = 'absent' | 'pending' | 'completed' | 'rejected';

interface LedgerEvent {
  readonly op: LedgerOp;
  readonly state: LedgerState;
}

/**
 * 包住**真**幂等账，逐次记录调用与结果。
 *
 * why 必须包真的：替身账证不了「真文件账在并发下到底写了什么」。
 * 本包装层**逐字转发**给真账（返回值、抛错都不改），只多记一份事件流水。
 */
function observingLedger(inner: TeamIdempotencyLedger, events: LedgerEvent[]): TeamIdempotencyLedger {
  const note = (op: LedgerOp, state: LedgerState): void => {
    events.push({ op, state });
  };
  return {
    read(scope: TeamIdempotencyScope): TeamIdempotencyRecord | null {
      try {
        const found = inner.read(scope);
        note('read', found === null ? 'absent' : found.state);
        return found;
      } catch (error) {
        note('read', 'rejected');
        throw error;
      }
    },
    begin(scope: TeamIdempotencyScope, intent: TeamIdempotencyIntent): TeamIdempotencyRecord {
      try {
        const created = inner.begin(scope, intent);
        note('begin', created.state);
        return created;
      } catch (error) {
        note('begin', 'rejected');
        throw error;
      }
    },
    finalize(scope: TeamIdempotencyScope, data: Readonly<Record<string, unknown>>): TeamIdempotencyRecord {
      try {
        const done = inner.finalize(scope, data);
        note('finalize', done.state);
        return done;
      } catch (error) {
        note('finalize', 'rejected');
        throw error;
      }
    },
  };
}

/**
 * **变异件**：绕开 pending 幂等门的账（只在「变异守卫」那一条用例里注入）。
 *
 * 形状 = 「生产若丢了 pending 门」会长成的样子：未决记录一律当「没有」⇒ 放行第二次建队；
 * 重复 begin 也不拒。⇒ 并发同键会真的建出两支队 —— 这正是本单并发断言必须能抓住的回归。
 */
function bypassPendingGateLedger(inner: TeamIdempotencyLedger): TeamIdempotencyLedger {
  return {
    read(scope: TeamIdempotencyScope): TeamIdempotencyRecord | null {
      const found = inner.read(scope);
      if (found !== null && found.state === 'pending') return null;
      return found;
    },
    begin(scope: TeamIdempotencyScope, intent: TeamIdempotencyIntent): TeamIdempotencyRecord {
      try {
        return inner.begin(scope, intent);
      } catch {
        return {
          instanceId: scope.instanceId,
          idempotencyKey: scope.idempotencyKey,
          state: 'pending',
          intent,
          data: null,
          startedAt: 0,
          updatedAt: 0,
        };
      }
    },
    finalize(scope: TeamIdempotencyScope, data: Readonly<Record<string, unknown>>): TeamIdempotencyRecord {
      return inner.finalize(scope, data);
    },
  };
}

/* ------------------------------------------------------------------ *
 * program 建档屏障（包真服务：只加屏障，不改判定）
 * ------------------------------------------------------------------ */

interface ProgramHold {
  /** 当前到达 createProgram 的请求数（活数）。 */
  readonly arrivals: number;
  /** 到达数达到 expected 时 resolve（首个请求已停在建档那一步）。 */
  readonly arrived: Promise<void>;
  /** 每来一个请求就通知一次（并发窗口的闭合判定要用）。 */
  onArrival?: (count: number) => void;
  /** 放行：让停在 createProgram 的请求继续走真服务。 */
  release(): void;
}

/**
 * 包住**真** program 服务，在 `createProgram` 入口停一下。
 *
 * why：向导的建队链是「落 pending 意图 → 建队写面 → 建 program → 写终回执」。
 *   「建 program」这一步是真异步 ⇒ 天然就是那个「首个请求还没写回终回执」的窗口。
 *   把这一段按住不放，其余并发请求就必然挤进这个窗口（而不是排在完成之后）。
 *   真服务的判定与落库一字未改 —— 只是晚一点让它跑。
 */
function createProgramHold(service: ProgramService, expected: number): { hold: ProgramHold; service: ProgramService } {
  let count = 0;
  const arrived = deferred<void>();
  const released = deferred<void>();
  const hold: ProgramHold = {
    get arrivals(): number {
      return count;
    },
    arrived: arrived.promise,
    release: () => released.resolve(),
  };
  const wrapped: ProgramService = {
    createProgram: async (goalText: string, maxRounds?: number | null) => {
      count += 1;
      if (count >= expected) arrived.resolve();
      hold.onArrival?.(count);
      await released.promise;
      return service.createProgram(goalText, maxRounds);
    },
    describeProgram: (programId: string) => service.describeProgram(programId),
    advanceProgram: (programId: string, humanReviewRef?: string | null) =>
      service.advanceProgram(programId, humanReviewRef),
    attachTask: (programId: string, taskId: string) => service.attachTask(programId, taskId),
    stop: () => service.stop(),
  };
  return { hold, service: wrapped };
}

/* ------------------------------------------------------------------ *
 * 装配（真 core + 真 program 服务 + 真 SQLite + 真 MCP + 真文件账）
 * ------------------------------------------------------------------ */

interface HarnessHost {
  readonly host: McpHost;
  readonly server: McpServer;
  /** 这台宿主的账事件流水（观测用）。 */
  readonly events: LedgerEvent[];
}

interface Harness {
  readonly store: CoreStore;
  readonly db: Database;
  readonly service: ProgramService;
  readonly dataDir: string;
  readonly hosts: readonly HarnessHost[];
  readonly hold: ProgramHold;
  /** 收尾：停 core 运行时 + 退订总线 + 关库 + 删临时目录（幂等）。 */
  dispose(): void;
}

interface HarnessOptions {
  /** 宿主台数（跨 host 用例给 2；每台宿主各持一份**真**文件账实例，同一 dataDir）。 */
  readonly hostCount?: number;
  /** 幂等账形态：真文件账（默认）/ 绕开 pending 门的变异件。 */
  readonly ledger?: 'file' | 'permissive';
  /** 期望停在 createProgram 的请求数（默认 1 = 只有赢家会走到建档那一步）。 */
  readonly holdExpected?: number;
}

async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-wizard-concurrency-'));
  const dbPath = path.join(dataDir, 'game.sqlite');
  // 隔离 store（不复用全局 worldStore —— 名册与世界态都是本例私有的）。
  const store = createStore({ characters: [LEAD], detectedAgents: [], units: [], missions: [], tasks: [] });
  const runtime = createCoreRuntime({ store });
  const stopRuntime = runtime.start();
  const db = new Database(dbPath);
  await db.initialize();
  // 真 program 服务：真 DAO（programs 表由服务自建）+ 真库 + 真 dataDir（轨迹落点同生产）。
  const realService = createProgramService({
    manager: { store } satisfies Pick<TaskManager, 'store'>,
    persistTask: () => undefined,
    db,
    dataDir,
  });
  const { hold, service } = createProgramHold(realService, options.holdExpected ?? 1);

  const hostCount = options.hostCount ?? 1;
  const hosts: HarnessHost[] = [];
  for (let index = 0; index < hostCount; index += 1) {
    const events: LedgerEvent[] = [];
    // 每台宿主各装一份**真** Node 文件账（同一 dataDir ⇒ 同一份 team-idempotency.json）。
    const fileLedger = createNodeTeamIdempotencyStore({ dataDir });
    const ledger = options.ledger === 'permissive' ? bypassPendingGateLedger(fileLedger) : fileLedger;
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      // driver 注册表：没登记的项目回落内置副驾（ui-copilot）——与生产同口径。
      drivers: createTaskDriverService(),
      // 落盘目录：显式给 ⇒ 幂等账走真落盘那份（生产同款路径）。
      dataDir,
      teamIdempotency: observingLedger(ledger, events),
      programService: service,
      // 屏蔽宿主环境里的 STRATIX_MCP_CALLER（写面调用方名单门不该在单测里生效）。
      mcpWriteCallerEnv: {},
    });
    const server = createMcpServer({
      host,
      registry: buildToolRegistry([teamWizardTool, programGetTool, missionStatusTool, registryTool]),
    });
    hosts.push({ host, server, events });
  }

  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    hold.release();
    // 退订总线（泵是进程级的 mitt：不退订会把上一条用例的处理器留给下一条用例的 emit）。
    realService.stop();
    db.close();
    stopRuntime();
    fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { store, db, service, dataDir, hosts, hold, dispose };
}

/** 真库里 programs 表的一行（直接查库 —— 不经任何服务面，核对「真的落库了」）。 */
function programRows(db: Database): readonly Record<string, unknown>[] {
  return db.prepare('SELECT id, goal_text, goal_phase, round, max_rounds FROM programs').all();
}

/* ------------------------------------------------------------------ *
 * 并发跑批（屏障 + pending 窗口）
 * ------------------------------------------------------------------ */

interface ConcurrentRun {
  readonly outcomes: readonly PromiseSettledResult<Envelope>[];
  /** 同时在飞的最大请求数（证明请求真的重叠）。 */
  readonly peak: number;
}

/**
 * 放一批**真并发**请求：N 个同时放行 ⇒ 首个请求手握 pending 记录停在建档那一步
 *   ⇒ 其余请求挤进同一个窗口 ⇒ 放行首个请求 ⇒ 收全部信封。
 */
async function runConcurrent(
  calls: readonly (() => Promise<Envelope>)[],
  hold: ProgramHold,
): Promise<ConcurrentRun> {
  const barrier = createBarrier(calls.length);
  const meter = new InFlightMeter();
  let settled = 0;
  const windowClosed = deferred<void>();
  // 并发窗口的闭合判据：**每个请求都已经做出决定**（要么落定，要么也挤进了建档那一步）。
  // 正常形态 = 1 个停在建档那一步 + 其余撞幂等门落定；变异形态 = 全部挤进建档那一步。
  const checkWindow = (): void => {
    if (settled + hold.arrivals >= calls.length) windowClosed.resolve();
  };
  hold.onArrival = () => checkWindow();

  const promises = calls.map((call) =>
    (async () => {
      await barrier.arrive();
      return meter.track(call);
    })(),
  );
  // 落定计数（成功与失败都算落定）。
  for (const promise of promises) {
    promise.then(
      () => {
        settled += 1;
        checkWindow();
      },
      () => {
        settled += 1;
        checkWindow();
      },
    );
  }

  // 等首个请求停在建档那一步（账上一条 pending 记录，且终回执还没写回）。
  await withTimeout(
    hold.arrived,
    5000,
    '并发请求没有到达 program 建档窗口（屏障没生效：请求被排成了顺序）',
  );
  // 等每个请求都做出决定（正常形态：其余请求撞幂等门落定 ⇒ 撞门发生在终回执写回之前）。
  await withTimeout(
    windowClosed.promise,
    5000,
    '并发请求没有在 pending 窗口内各自落定（并发没有真实重叠）',
  );
  // 放行停在建档那一步的请求 ⇒ 它们落终回执（账从 pending 变 completed）。
  hold.release();
  return { outcomes: await Promise.allSettled(promises), peak: meter.peak };
}

/** 把一批信封拆成「成功 / 被拒」两堆（成功那堆取 data）。 */
function splitEnvelopes(outcomes: readonly PromiseSettledResult<Envelope>[]): {
  readonly succeeded: readonly WizardData[];
  readonly rejected: readonly McpErrorPayload[];
} {
  const succeeded: WizardData[] = [];
  const rejected: McpErrorPayload[] = [];
  for (const outcome of outcomes) {
    expect(outcome.status).toBe('fulfilled');
    if (outcome.status !== 'fulfilled') continue;
    const envelope = outcome.value;
    // 每个信封都要能解析：要么 ok + data，要么 !ok + error（两者都不许缺）。
    expect(typeof envelope.ok).toBe('boolean');
    if (envelope.ok) {
      expect(envelope.data).toBeDefined();
      succeeded.push(envelope.data as unknown as WizardData);
    } else {
      expect(envelope.error).toBeDefined();
      rejected.push(envelope.error as McpErrorPayload);
    }
  }
  return { succeeded, rejected };
}

/* ------------------------------------------------------------------ *
 * ① 同 host · 同键真并发（核心面）
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard · 真并发同键幂等（同 host）', () => {
  it(`同键并发 ${CONCURRENCY} 次（屏障同时放行 + 撞进 pending 窗口）⇒ 只建出一支队 / 一个编组任务 / 一行 program；撞门者在终回执写回前被拒`, async () => {
    const harness = await makeHarness();
    try {
      const target = harness.hosts[0]!;
      const calls = Array.from({ length: CONCURRENCY }, () => () =>
        callWizardEnvelope(target.server, { goal: GOAL, idempotencyKey: KEY }),
      );

      const { outcomes, peak } = await runConcurrent(calls, harness.hold);
      await flushAsync();

      // —— 全部终回执可解析（成功与失败都是完整信封）——
      const { succeeded, rejected } = splitEnvelopes(outcomes);
      expect(succeeded).toHaveLength(1);
      expect(rejected).toHaveLength(CONCURRENCY - 1);

      // —— 撞门者被幂等门拒（不是「多建一队」）——
      //   两种拒法都算撞门：读到一条未决记录（pending）／写 pending 时发现已有记录。
      for (const error of rejected) {
        expect(error.code).toBe('internal_error');
        expect(error.message).toMatch(/未决记录|幂等账写入失败/);
      }

      // —— 赢家的回执：真建队 + 真 program，号齐 ——
      const winner = succeeded[0]!;
      expect(winner.status).toBe('succeeded');
      expect(winner.idempotent_replay).toBe(false);
      expect(winner.mission_id).not.toBeNull();
      expect(winner.characters).toHaveLength(4);
      expect(winner.program?.id).toBeTruthy();

      // —— 真 core：只新增一个编组任务与一队角色（既有 1 位 + 本队 4 位）——
      expect(harness.store.getState().characters).toHaveLength(5);
      expect(harness.store.getState().missions ?? []).toHaveLength(1);
      const mission = (harness.store.getState().missions ?? [])[0];
      expect(mission?.unitIds).toHaveLength(4);

      // —— 真 programs 表：只有一行，且就是回执里那个号 ——
      const rows = programRows(harness.db);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(winner.program?.id);
      expect(rows[0]?.goal_text).toBe(GOAL);

      // —— 账事件流水：撞门发生在 finalize（终回执写回）**之前** ⇒ 不是排在完成之后的回放 ——
      const events = target.events;
      const finalizeIndex = events.findIndex((event) => event.op === 'finalize');
      expect(finalizeIndex).toBeGreaterThan(-1);
      const beforeFinalize = events.slice(0, finalizeIndex);
      expect(
        beforeFinalize.some(
          (event) =>
            event.state === 'rejected' || (event.op === 'read' && event.state === 'pending'),
        ),
      ).toBe(true);
      // 只有一条 pending 意图被成功落下（只有一个请求拿到这个作用域）。
      expect(events.filter((event) => event.op === 'begin' && event.state === 'pending')).toHaveLength(1);

      // —— 请求真的重叠（不是排着队来）——
      expect(peak).toBeGreaterThanOrEqual(2);
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ② 终回执落账后再并发（回放面）
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard · 真并发同键幂等（完成后回放面）', () => {
  it(`终回执落账后再并发 ${CONCURRENCY} 次同键 ⇒ 全部回放首次的完整终回执（idempotent_replay 全为 true、号一致、库里不多一行）`, async () => {
    const harness = await makeHarness();
    try {
      const target = harness.hosts[0]!;
      // 首个请求停在建档那一步（账上一条 pending 记录、终回执还没写回）⇒ 放行它落终回执。
      const firstPromise = callWizardEnvelope(target.server, { goal: GOAL, idempotencyKey: KEY });
      await withTimeout(harness.hold.arrived, 5000, '首个请求没有到达 program 建档窗口');
      harness.hold.release();
      const first = await firstPromise;
      expect(first.ok).toBe(true);
      const firstData = first.data as unknown as WizardData;
      expect(firstData.idempotent_replay).toBe(false);
      const firstProgramId = firstData.program?.id as string;
      const firstMissionId = firstData.mission_id as string;

      // 并发回放面（同样用屏障同时放行 —— 这一面是「读 completed 记录 ⇒ 原样带回」）。
      const barrier = createBarrier(CONCURRENCY);
      const meter = new InFlightMeter();
      const envelopes = await Promise.all(
        Array.from({ length: CONCURRENCY }, () =>
          (async () => {
            await barrier.arrive();
            return meter.track(() =>
              callWizardEnvelope(target.server, { goal: GOAL, idempotencyKey: KEY }),
            );
          })(),
        ),
      );

      for (const envelope of envelopes) {
        expect(envelope.ok).toBe(true);
        const data = envelope.data as unknown as WizardData;
        // 回放标 + 原样带回首次的号（mission / program 都不许各说各话）。
        expect(data.idempotent_replay).toBe(true);
        expect(data.mission_id).toBe(firstMissionId);
        expect(data.program?.id).toBe(firstProgramId);
      }
      expect(meter.peak).toBeGreaterThanOrEqual(2);

      // 回放不多建：名册、编组任务、program 表都跟首次一模一样。
      await flushAsync();
      expect(harness.store.getState().characters).toHaveLength(5);
      expect(harness.store.getState().missions ?? []).toHaveLength(1);
      expect(programRows(harness.db)).toHaveLength(1);
      expect(programRows(harness.db)[0]?.id).toBe(firstProgramId);
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ③ 跨 host · 同一 dataDir（两份账实例 · 同一份账文件）
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard · 真并发同键幂等（跨 host · 同一 dataDir）', () => {
  it(`两台宿主各持一份真文件账（同一 dataDir ⇒ 同一份 team-idempotency.json）并发同键 ⇒ 仍然只建出一支队 / 一行 program`, async () => {
    const harness = await makeHarness({ hostCount: 2 });
    try {
      // 4 个请求分派到 2 台宿主上（每台 2 个）—— 同 host 与跨 host 的竞争混在一起。
      const calls = Array.from({ length: CONCURRENCY }, (_unused, index) => {
        const host = harness.hosts[index % 2]!;
        return () => callWizardEnvelope(host.server, { goal: GOAL, idempotencyKey: KEY });
      });

      const { outcomes, peak } = await runConcurrent(calls, harness.hold);
      await flushAsync();

      const { succeeded, rejected } = splitEnvelopes(outcomes);
      expect(succeeded).toHaveLength(1);
      expect(rejected).toHaveLength(CONCURRENCY - 1);
      for (const error of rejected) {
        expect(error.code).toBe('internal_error');
        expect(error.message).toMatch(/未决记录|幂等账写入失败/);
      }

      // 真 core / 真库：还是一支队、一个编组任务、一行 program。
      expect(harness.store.getState().characters).toHaveLength(5);
      expect(harness.store.getState().missions ?? []).toHaveLength(1);
      expect(programRows(harness.db)).toHaveLength(1);
      expect(programRows(harness.db)[0]?.id).toBe(succeeded[0]?.program?.id);
      expect(peak).toBeGreaterThanOrEqual(2);

      // 两台宿主的账事件合起来看：整个作用域只被成功 begin 过一次。
      const merged = harness.hosts.flatMap((host) => host.events);
      expect(merged.filter((event) => event.op === 'begin' && event.state === 'pending')).toHaveLength(1);
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ④ 变异守卫：绕开 pending 幂等门 ⇒ 真的建出两支队
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard · 真并发同键幂等（变异守卫）', () => {
  it(`注入一份绕开 pending 门的账 ⇒ 并发同键真的建出两支队 / 两行 program（⇒ 生产若丢了 pending 门，① 的断言必红）`, async () => {
    const harness = await makeHarness({ ledger: 'permissive', holdExpected: 2 });
    try {
      const target = harness.hosts[0]!;
      const calls = Array.from({ length: 2 }, () => () =>
        callWizardEnvelope(target.server, { goal: GOAL, idempotencyKey: KEY }),
      );

      const { outcomes } = await runConcurrent(calls, harness.hold);
      await flushAsync();

      // 两个请求都建成了队 —— 这正是「pending 门被绕开」的样子。
      const { succeeded } = splitEnvelopes(outcomes);
      expect(succeeded).toHaveLength(2);
      const missionIds = new Set(succeeded.map((data) => data.mission_id));
      expect(missionIds.size).toBe(2);

      // 真 core：两支队（既有 1 位 + 4 + 4）、两个编组任务；真库：两行 program。
      expect(harness.store.getState().characters).toHaveLength(9);
      expect(harness.store.getState().missions ?? []).toHaveLength(2);
      expect(programRows(harness.db)).toHaveLength(2);
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ⑤ 跨进程边界（如实标「未支持跨进程并发」）
 * ------------------------------------------------------------------ */

describe('一句话建队幂等账 · 跨进程边界（如实标：未支持跨进程并发）', () => {
  it(`同一 dataDir 上的两份账实例：同作用域第二次 begin 被真实现拒（台账是单机单写 ⇒ 跨进程并发不在合同内）`, () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-ledger-boundary-'));
    try {
      const first = createNodeTeamIdempotencyStore({ dataDir });
      const second = createNodeTeamIdempotencyStore({ dataDir });
      const scope: TeamIdempotencyScope = { instanceId: 'wsp_sandbox', idempotencyKey: KEY };

      // 第一份账落 pending（真文件写）。
      const pending = first.begin(scope, { tool: 'stratix_team_wizard', goal: GOAL });
      expect(pending.state).toBe('pending');

      // 第二份账（另一个宿主 / 另一个进程持有的同一份账文件）看得见这条未决记录。
      expect(second.read(scope)?.state).toBe('pending');
      // 再 begin 同作用域 ⇒ 真实现拒（不能重复 begin）—— 这是真实现里现有的一道闸。
      expect(() => second.begin(scope, { tool: 'stratix_team_wizard', goal: GOAL })).toThrow();

      // 完成写回后，第二份账读得到首次的完整终回执（顺序恢复成立）。
      first.finalize(scope, { mission_id: 'mission_x', program: { id: 'program_x' } });
      expect(second.read(scope)?.state).toBe('completed');
      expect(second.read(scope)?.data).toEqual({ mission_id: 'mission_x', program: { id: 'program_x' } });
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('事实源守卫：Node 幂等账仍自认「单机单写、不做跨进程文件锁」（边界漂移即红）', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../../../app/services/team-idempotency-store.ts'),
      'utf8',
    );
    expect(source).toContain('单机单写');
    expect(source).toContain('不做跨进程文件锁');
  });
});
