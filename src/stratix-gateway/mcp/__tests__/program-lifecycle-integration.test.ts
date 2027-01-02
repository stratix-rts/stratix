/**
 * 文件职责：**program 叶子挂载 / 结局聚合 / 人审闭环**的组合验收（task_1798892113030_12）——
 *   把「建档 → 挂叶子 → 叶子结局驱动聚合 → 人审证据 → 收敛 → 重启读回」这条链在**真服务**上跑一遍。
 *
 * 为什么必须单独一份（三份各证一半，谁也没证过这一段）：
 *   · `src/app/__tests__/program-service.test.ts`：服务层，但**假 store + 假轨迹盘**（叶子是手工构造的夹具）；
 *   · `src/stratix-gateway/mcp/__tests__/program.test.ts`：协议层，但**program 服务是替身**；
 *   · `src/stratix-gateway/mcp/__tests__/team-wizard-program-integration.test.ts`：wizard 接线，但
 *     **叶子始终是空的**（建档后没挂过叶子 ⇒ 聚合 / 人审闭环整段没被证过）。
 *   PR#273 的 `reports/weak-model/task_1798867012182_1.md` §8 点名的正是这一段：
 *   「attachTask 之后的聚合、stratix_program_advance 与人审证据路径」无人证过。
 *
 * 本单的组合面（**一处替身都没有**）：
 *   · 真 core store + 真 core runtime（createStore / createCoreRuntime）；
 *   · 真任务管理器（createTaskManager）：叶子经 assignTask → startTask → completeTask / failTask 走
 *     真状态机（packages/task-engine 的 applyTaskAction），结局经**真总线事件**
 *     （core/bus 的 task.completed / task.failed / task.cancelled）上报 —— 泵的输入是生产同一条口；
 *   · 真 program 服务（createProgramService）：真 DAO + 真 programs 表 + 真 SQLite 库 + 真 dataDir；
 *   · 真落库路径（taskEventToRecord → upsertTask ⇒ `character_tasks.program_id` 列）；
 *   · 真 MCP 协议层（createMcpServer + buildToolRegistry + PROGRAM_MCP_TOOLS）：一律经 tools/call。
 *
 * 禁止事项：
 *   1. 不 mock DAO / 总线 / ProgramService —— 本单的**全部**价值就在「不替身」（替身只证明回执长得对）；
 *   2. 不直调 handler 冒充入口 —— args 门 / 作用域守门必须经 tools/call；
 *   3. 不断言写死的 id —— 断言的是**等式**（回执 id == 真库那一行 id == program_get 读回的 id）；
 *   4. 不写死轮次数字而不解释来由 —— 每处轮次读数都在注释里写清「哪一拍的哪一次聚合」；
 *   5. 不碰真机数据 —— 每例一份隔离 store + 临时目录 + 临时 SQLite 库，收尾关闭并删除。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type TaskGoal,
} from '@stratix-rts/task-engine';

import { createProgramService, type ProgramService } from '../../../app/services/program-service';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { taskEventToRecord } from '../../../app/services/task-service';
import { toCharacterTask } from '../../../app/services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
} from '../../../app/services/persistence/task-record-dao';
import { emitCommand, onWorldEvent } from '../../../core/bus';
import { encodeGoalTrailLine } from '../../../core/goal';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager, type TaskManager } from '../../../core/task';
import { Database } from '../../../stratix-database/sqlite-adapter';

import { createCoreMcpHost } from '../context';
import type { McpErrorPayload } from '../envelope';
import { buildToolRegistry } from '../registry';
import { createMcpServer, type McpServer } from '../server';
import { PROGRAM_MCP_TOOLS } from '../tools/program';

/* ------------------------------------------------------------------ *
 * 夹具常量
 * ------------------------------------------------------------------ */

/** 建档用的目标文本（逐字进 programs 表的 goal_text）。 */
const GOAL_TEXT = '把 program 叶子闭环跑通：挂载 → 结局聚合 → 人审 → 收敛';

/** 人审证据里的通过时刻（固定值 ⇒ 能钉住「证据里的 at 真的被采信」）。 */
const REVIEW_AT = 1_700_000_900_000;

/* ------------------------------------------------------------------ *
 * 协议层入口
 * ------------------------------------------------------------------ */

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
  if (!frame || !('result' in frame)) {
    throw new Error('期望 JSON-RPC 成功帧（工具失败走信封，不走协议层错误）');
  }
  const result = frame.result as { structuredContent?: Envelope; isError?: boolean };
  const envelope = (result.structuredContent ?? {}) as Envelope;
  expect(result.isError === true).toBe(envelope.ok === false);
  return envelope;
}

/** program 快照（回执里的蛇形视图）。 */
interface ProgramView {
  readonly id: string;
  readonly goal_phase: string;
  readonly round: number;
  readonly score_history: readonly number[];
  readonly human_review: { readonly passed: boolean; readonly at?: number };
}

function programOf(data: Record<string, unknown> | undefined): ProgramView {
  return (data?.program ?? {}) as ProgramView;
}

/* ------------------------------------------------------------------ *
 * 组合装配（真 core + 真 program 服务 + 真 SQLite + 真 MCP）
 * ------------------------------------------------------------------ */

interface Harness {
  readonly store: CoreStore;
  readonly manager: TaskManager;
  readonly service: ProgramService;
  readonly db: Database;
  readonly server: McpServer;
  readonly dataDir: string;
  readonly dbPath: string;
  /** program 轨迹文件路径（与服务层同一条规则：<dataDir>/program-artifacts/<id>/program-trail.jsonl）。 */
  trailFileOf(programId: string): string;
  /** 关服务（退订泵 + 关库落盘）—— 模拟「服务 / 宿主退场」。 */
  close(): void;
  /** 收尾：关库 + 停 core 运行时 + 删临时目录（幂等）。 */
  dispose(): void;
}

interface HarnessOptions {
  /** 复用既有 dataDir（重启链用：同一 dataDir / 同一库文件）。 */
  readonly dataDir?: string;
  /** 重启后从真库读回这几条叶子、重建世界态（生产走 world-snapshot 恢复；这里走同一条 DAO 读口 + 同一份映射）。 */
  readonly restoreTaskIds?: readonly string[];
}

async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
  const ownsDataDir = options.dataDir === undefined;
  const dataDir =
    options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-program-lifecycle-'));
  const dbPath = path.join(dataDir, 'game.sqlite');

  // 固定基准时钟（可断言时刻，不用真墙钟）。
  let clock = 1_700_000_000_000;
  const now = (): number => ++clock;

  // 真 core store + 真 core runtime（runtime 与任务管理器共用同一份 store ⇒ 命令与相位回报同一处世界态）。
  const store = createStore({ characters: [], detectedAgents: [], units: [], missions: [], tasks: [] });
  const manager = createTaskManager({ store, now });
  const runtime = createCoreRuntime({ store, task: manager });
  const stopRuntime = runtime.start();

  // 真 SQLite（sql.js 适配器）+ 真 character_tasks 表（含 program_id 列）。
  const db = new Database(dbPath);
  await db.initialize();
  ensureCharacterTasksTable(db);

  // 落库口 = 生产同一条写路径：快照 → taskEventToRecord → upsertTask（character_tasks.program_id 列）。
  const persistTask = (snapshot: CharacterTask): void => {
    upsertTask(db, taskEventToRecord(snapshot));
  };

  const service = createProgramService({
    manager,
    persistTask,
    db,
    dataDir,
    now,
  });

  // 生产里 task-service 在终态事件落库；本夹具把**同一条写路径**接在总线上（落库内容与生产一致：
  // 同一份 taskEventToRecord → upsertTask）。不接的话库里的相位会停在入队那拍，重启链读不回真相位。
  const offTaskPersist = onWorldEvent((event) => {
    if (
      event.type !== 'task.completed' &&
      event.type !== 'task.failed' &&
      event.type !== 'task.cancelled'
    ) {
      return;
    }
    persistTask(event.task);
  });

  // 重启链：世界态从真库读回（DAO 读口 → core 任务视图，与 instance-loader 同一条逆过程）。
  if (options.restoreTaskIds !== undefined) {
    const restored = options.restoreTaskIds
      .map((id) => loadTaskById(db, id))
      .filter((record): record is NonNullable<typeof record> => record !== null)
      .map((record) => toCharacterTask(record));
    store.patch({ tasks: restored });
  }

  const host = createCoreMcpHost({
    store,
    dispatch: emitCommand,
    // driver 注册表：没登记的项目回落内置副驾（ui-copilot）—— 与生产同口径。
    drivers: createTaskDriverService(),
    dataDir,
    programService: service,
    // 屏蔽宿主环境里的 STRATIX_MCP_CALLER（写面调用方名单门不该在单测里生效）。
    mcpWriteCallerEnv: {},
  });
  const server = createMcpServer({ host, registry: buildToolRegistry([...PROGRAM_MCP_TOOLS]) });

  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    // 退订总线（泵与落库订阅都是进程级的 mitt：不退订会把处理器留给下一条用例的 emit）。
    service.stop();
    offTaskPersist();
    // 关库（不 skipSave ⇒ 落盘 —— 重启链要的就是这一份真库文件）。
    db.close();
  };
  const dispose = (): void => {
    close();
    stopRuntime();
    if (ownsDataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return {
    store,
    manager,
    service,
    db,
    server,
    dataDir,
    dbPath,
    trailFileOf: (programId: string): string =>
      path.join(dataDir, 'program-artifacts', programId, 'program-trail.jsonl'),
    close,
    dispose,
  };
}

/* ------------------------------------------------------------------ *
 * 事实取数口（直查真库 / 真盘，不经服务面）
 * ------------------------------------------------------------------ */

/** 真库里 character_tasks 的一行（直接查库）。 */
function taskRows(db: Database): readonly Record<string, unknown>[] {
  return db
    .prepare('SELECT id, status, program_id FROM character_tasks ORDER BY created_at, id')
    .all();
}

/** 真库里 programs 的一行（直接查库）。 */
function programRows(db: Database): readonly Record<string, unknown>[] {
  return db
    .prepare('SELECT id, goal_text, goal_phase, round, score_history, human_review FROM programs')
    .all();
}

/**
 * 等轨迹文件落够行数（服务层的 appendTrail 是 fire-and-forget ⇒ 断言前得等它落地）。
 * 轮询而非死等：文件 IO 完成时刻不可控，死等会变成 flaky。
 */
async function waitForTrailLines(file: string, expected: number): Promise<string[]> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    let raw = '';
    try {
      raw = fs.readFileSync(file, 'utf8');
    } catch {
      raw = '';
    }
    const lines = raw.split('\n').filter((line) => line.trim() !== '');
    if (lines.length >= expected) return lines;
    if (Date.now() > deadline) {
      throw new Error(`轨迹文件 ${file} 未在 5s 内落够 ${expected} 行（现有 ${lines.length} 行）`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * 轨迹行按**轮次字段**配对（不按文件位置）。
 *
 * why 不能按位置断言：服务层的 `appendTrail` 是 fire-and-forget（`void appendTrail(...)`），
 *   连续两轮聚合各自排一次「mkdir + appendFile」⇒ 谁先落盘不可控 —— 轨迹文件的**行序**
 *   不保证与轮次同序（实测：整套件连跑时出现过 [2,3,1] 的倒序，单跑时是 [1,2,3]）。
 *   这是生产既有事实（不是本单引入的），本单只据**每轮一行**的事实断言，不据行序断言。
 */
function trailByRound(lines: readonly string[]): Map<number, Record<string, unknown>> {
  const byRound = new Map<number, Record<string, unknown>>();
  for (const line of lines) {
    const parsed = JSON.parse(line) as Record<string, unknown>;
    const round = parsed.round;
    if (typeof round === 'number') byRound.set(round, parsed);
  }
  return byRound;
}

/* ------------------------------------------------------------------ *
 * 场景动作
 * ------------------------------------------------------------------ */

/** 建档（经真 MCP → 真服务 → 真 programs 表）。 */
async function createProgram(harness: Harness, goalText: string = GOAL_TEXT): Promise<string> {
  const created = await callTool(harness.server, 'stratix_program_create', { goalText });
  expect(created.ok).toBe(true);
  const programId = programOf(created.data).id;
  expect(programId).toBeTruthy();
  return programId;
}

/** 真任务管理器入队一条叶子（pull 入口：任务进待领池，承接人是占位）。 */
function makeLeaf(harness: Harness, prompt: string): CharacterTask {
  const task = harness.manager.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt,
    source: 'pull',
  });
  if (!task) throw new Error('叶子入队失败（真守门拒了？）');
  return task;
}

/**
 * 给叶子挂上 goal 快照 + 真实的 goal 轨迹文件（分数信号 = 真文件 + 生产读口
 * readLatestGoalTrailLine，不注入假盘）。
 */
function attachGoalSignal(harness: Harness, taskId: string, score: number): void {
  const goal: TaskGoal = {
    text: '把这条叶子跑绿',
    version: 1,
    phase: 'climbing',
    maxRounds: 5,
    round: 1,
    bestScore: score,
  };
  harness.store.patch({
    tasks: (harness.store.getState().tasks ?? []).map((item) =>
      item.id === taskId ? { ...item, goal } : item,
    ),
  });
  const file = path.join(harness.dataDir, 'task-artifacts', taskId, 'goal-trail.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const line = encodeGoalTrailLine({
    round: 1,
    goalVersion: 1,
    score,
    verdict: null,
    accepted: false,
    at: 1_700_000_000_500,
  });
  fs.writeFileSync(file, `${line}\n`, 'utf8');
}

/** 写一份真实、可读取的人审证据文件（顶层布尔 passed 的 JSON —— 生产读口的形状）。 */
function writeHumanReviewEvidence(dataDir: string, passed: boolean, at?: number): string {
  const file = path.join(dataDir, 'review', 'signoff.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify(at === undefined ? { passed } : { passed, at }),
    'utf8',
  );
  return file;
}

/* ------------------------------------------------------------------ *
 * ① 编组入口缝：挂叶子（幂等 / 冲突 / 与真任务记录一致）
 * ------------------------------------------------------------------ */

describe('program 生命周期 · 叶子挂载', () => {
  it('同一 task 重复挂同 program 幂等直过；挂到别家 program 仍按 program_task_conflict 拒绝；叶子列表与真任务记录里的 programId 一致', async () => {
    const harness = await makeHarness();
    try {
      // —— 建档（真 MCP → 真服务 → 真 programs 表）——
      const programId = await createProgram(harness);
      expect(programRows(harness.db)).toHaveLength(1);
      expect(programRows(harness.db)[0]?.id).toBe(programId);
      expect(programRows(harness.db)[0]?.goal_text).toBe(GOAL_TEXT);

      // —— 两条叶子（真任务管理器入队 ⇒ 真状态机里的 queued 任务）——
      const leafA = makeLeaf(harness, '叶子 A：把门禁跑绿');
      const leafB = makeLeaf(harness, '叶子 B：把文档补齐');
      expect(leafA.id).not.toBe(leafB.id);

      // —— 挂叶子（服务面 attachTask：MCP 合同面只有三件工具，挂叶子不占工具位）——
      expect(await harness.service.attachTask(programId, leafA.id)).toMatchObject({
        ok: true,
        programId,
        taskId: leafA.id,
      });
      expect(await harness.service.attachTask(programId, leafB.id)).toMatchObject({
        ok: true,
        programId,
        taskId: leafB.id,
      });

      // —— 幂等：同一 task 重复挂同 program ⇒ 直过，归属不动、库里不多出一行 ——
      expect(await harness.service.attachTask(programId, leafA.id)).toMatchObject({ ok: true });
      const rows = taskRows(harness.db);
      expect(rows.filter((row) => row.id === leafA.id)).toHaveLength(1);
      expect(rows.find((row) => row.id === leafA.id)?.program_id).toBe(programId);

      // —— 挂到别家 program ⇒ program_task_conflict（带回 attachedTo），归属**不动**——
      const otherId = await createProgram(harness, '另一族相关任务');
      expect(otherId).not.toBe(programId);
      expect(await harness.service.attachTask(otherId, leafA.id)).toMatchObject({
        ok: false,
        code: 'program_task_conflict',
        attachedTo: programId,
      });
      expect(taskRows(harness.db).find((row) => row.id === leafA.id)?.program_id).toBe(programId);

      // —— 叶子列表 = 真任务记录里挂着这个 program 的任务（经真 MCP 读面）——
      const got = await callTool(harness.server, 'stratix_program_get', { programId });
      expect(got.ok).toBe(true);
      expect(got.data?.leaves).toEqual([
        { id: leafA.id, state: 'queued' },
        { id: leafB.id, state: 'queued' },
      ]);
      // 真库两行的 program_id 与读面看到的是同一棵树。
      expect(taskRows(harness.db).map((row) => row.program_id)).toEqual([programId, programId]);
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ② 结局驱动的聚合（泵）
 * ------------------------------------------------------------------ */

describe('program 生命周期 · 叶子结局驱动聚合', () => {
  it('一个叶子 completed ⇒ 泵自动聚合（round 增长 / scoreHistory 与轨迹各增一条）；另一个 failed ⇒ 照样聚合且不把失败洗成成功', async () => {
    const harness = await makeHarness();
    try {
      const programId = await createProgram(harness);
      const leafA = makeLeaf(harness, '叶子 A：把门禁跑绿');
      const leafB = makeLeaf(harness, '叶子 B：把文档补齐');
      attachGoalSignal(harness, leafA.id, 90);
      attachGoalSignal(harness, leafB.id, 70);
      await harness.service.attachTask(programId, leafA.id);
      await harness.service.attachTask(programId, leafB.id);

      // —— 叶子 A 真收尾：真状态机 → 真总线事件（task.completed）——
      harness.manager.startTask(leafA.id);
      const completed = harness.manager.completeTask(leafA.id, '叶子 A 交付完成');
      expect(completed?.status).toBe('completed');

      // —— 泵已自动聚合一轮（不手调 advance）：A 收敛、B 还在爬 ⇒ action=advance ——
      const afterA = await callTool(harness.server, 'stratix_program_get', { programId });
      const programAfterA = programOf(afterA.data);
      expect(programAfterA.round).toBe(1);
      // 聚合分 = 有分数信号的叶子取平均（(90 + 70) / 2 = 80）。
      expect(programAfterA.score_history).toEqual([80]);
      expect(programAfterA.goal_phase).toBe('climbing');

      // —— 轨迹真落盘（每轮一行；按轮次字段配对，不按文件位置 —— 见 trailByRound 的注释）——
      const trailAfterA = trailByRound(await waitForTrailLines(harness.trailFileOf(programId), 1));
      expect(trailAfterA.get(1)).toMatchObject({
        round: 1,
        score: 80,
        action: 'advance',
        leaves: 2,
        converged: 1,
      });

      // —— 叶子 B 真失败：真状态机 → 真总线事件（task.failed）——
      harness.manager.startTask(leafB.id);
      const failed = harness.manager.failTask(leafB.id, '叶子 B 跑挂了');
      expect(failed?.status).toBe('failed');

      // —— 泵照样聚合（round 2）：但**不把失败洗成成功** ——
      //    没有在爬的叶子了、又没全收敛 ⇒ 既有语义 = stalled（不是 converged）。
      const afterB = await callTool(harness.server, 'stratix_program_get', { programId });
      const programAfterB = programOf(afterB.data);
      expect(programAfterB.round).toBe(2);
      expect(programAfterB.score_history).toEqual([80, 80]);
      expect(programAfterB.goal_phase).toBe('stalled');
      expect(programAfterB.goal_phase).not.toBe('converged');

      const trailAfterB = trailByRound(await waitForTrailLines(harness.trailFileOf(programId), 2));
      expect(trailAfterB.get(2)).toMatchObject({
        round: 2,
        score: 80,
        action: 'stalled',
        leaves: 2,
        converged: 1,
      });

      // —— 真库：programs 行与读面一致；失败叶子的相位在真任务记录里如实是 failed ——
      const row = programRows(harness.db)[0];
      expect(row?.goal_phase).toBe('stalled');
      expect(Number(row?.round)).toBe(2);
      expect(JSON.parse(String(row?.score_history))).toEqual([80, 80]);
      const leafBRow = taskRows(harness.db).find((item) => item.id === leafB.id);
      expect(leafBRow?.status).toBe('failed');
      expect(leafBRow?.status).not.toBe('completed');
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ③ 人审闭环
 * ------------------------------------------------------------------ */

describe('program 生命周期 · 人审闭环', () => {
  it('全叶 completed 且人审未过 ⇒ stratix_program_advance 回 blocked-human-review（phase 不错误跳转）；写真实证据后再 advance ⇒ converged', async () => {
    const harness = await makeHarness();
    try {
      const programId = await createProgram(harness);
      const leafA = makeLeaf(harness, '叶子 A：把门禁跑绿');
      const leafB = makeLeaf(harness, '叶子 B：把文档补齐');
      attachGoalSignal(harness, leafA.id, 90);
      attachGoalSignal(harness, leafB.id, 70);
      await harness.service.attachTask(programId, leafA.id);
      await harness.service.attachTask(programId, leafB.id);

      harness.manager.startTask(leafA.id);
      harness.manager.completeTask(leafA.id, '叶子 A 交付完成');
      harness.manager.startTask(leafB.id);
      harness.manager.completeTask(leafB.id, '叶子 B 交付完成');

      // —— 泵已经聚过两轮（A 完成一轮 advance、B 完成一轮 blocked-human-review）——
      //    本次是**第三轮**（经 MCP advance 显式推进）：全叶已收敛但人审未过 ⇒ blocked-human-review。
      const blocked = await callTool(harness.server, 'stratix_program_advance', { programId });
      expect(blocked.ok).toBe(true);
      expect(blocked.data?.action).toBe('blocked-human-review');
      const blockedProgram = programOf(blocked.data);
      // phase **保持 climbing**（不是终态，也不是收敛）—— 只差人点头。
      expect(blockedProgram.goal_phase).toBe('climbing');
      expect(blockedProgram.goal_phase).not.toBe('converged');
      expect(blockedProgram.human_review.passed).toBe(false);
      expect(blockedProgram.round).toBe(3);
      expect(blocked.data?.leaf_summary).toEqual({ total: 2, converged: 2, climbing: 0 });

      // —— 读不出来的证据 ⇒ 拒收（绝不猜人审），且不产生新的一轮 ——
      const unreadable = await callTool(harness.server, 'stratix_program_advance', {
        programId,
        humanReviewRef: path.join(harness.dataDir, 'review', 'nope.json'),
      });
      expect(unreadable.ok).toBe(false);
      expect(unreadable.error?.code).toBe('program_evidence_unreadable');
      const afterUnreadable = programOf(
        (await callTool(harness.server, 'stratix_program_get', { programId })).data,
      );
      expect(afterUnreadable.round).toBe(3);

      // —— 真实、可读取的人审证据文件（顶层布尔 passed 的 JSON）——
      const ref = writeHumanReviewEvidence(harness.dataDir, true, REVIEW_AT);
      expect(fs.existsSync(ref)).toBe(true);

      const converged = await callTool(harness.server, 'stratix_program_advance', {
        programId,
        humanReviewRef: ref,
      });
      expect(converged.ok).toBe(true);
      expect(converged.data?.action).toBe('converged');
      const convergedProgram = programOf(converged.data);
      expect(convergedProgram.goal_phase).toBe('converged');
      expect(convergedProgram.human_review.passed).toBe(true);
      // 人审通过时刻取的是**证据里的 at**（不是服务时钟）。
      expect(convergedProgram.human_review.at).toBe(REVIEW_AT);
      expect(convergedProgram.round).toBe(4);

      // 真库：phase 与人审节点都已落库。
      const row = programRows(harness.db)[0];
      expect(row?.goal_phase).toBe('converged');
      expect(JSON.parse(String(row?.human_review))).toEqual({ passed: true, at: REVIEW_AT });
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ④ 终态与重启读回
 * ------------------------------------------------------------------ */

describe('program 生命周期 · 终态与重启读回', () => {
  it('终态 program 再 advance ⇒ program_not_climbing（phase 带回）；关库并按同 dataDir 重建服务后 program_get 仍读回 phase / round / 叶子 / scoreHistory / 轨迹', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-program-lifecycle-restart-'));
    const first = await makeHarness({ dataDir });
    let second: Harness | null = null;
    try {
      const programId = await createProgram(first);
      const leafA = makeLeaf(first, '叶子 A：把门禁跑绿');
      const leafB = makeLeaf(first, '叶子 B：把文档补齐');
      attachGoalSignal(first, leafA.id, 90);
      attachGoalSignal(first, leafB.id, 70);
      await first.service.attachTask(programId, leafA.id);
      await first.service.attachTask(programId, leafB.id);

      first.manager.startTask(leafA.id);
      first.manager.completeTask(leafA.id, '叶子 A 交付完成');
      first.manager.startTask(leafB.id);
      first.manager.completeTask(leafB.id, '叶子 B 交付完成');

      // 人审通过 ⇒ 收敛（第三轮）。
      const ref = writeHumanReviewEvidence(dataDir, true, REVIEW_AT);
      const converged = await callTool(first.server, 'stratix_program_advance', {
        programId,
        humanReviewRef: ref,
      });
      expect(converged.data?.action).toBe('converged');

      // —— 终态再 advance ⇒ program_not_climbing（phase 照实带回，不假装还能推）——
      const terminal = await callTool(first.server, 'stratix_program_advance', { programId });
      expect(terminal.ok).toBe(false);
      expect(terminal.error?.code).toBe('program_not_climbing');
      expect(terminal.error?.details).toEqual({ phase: 'converged' });

      // —— 服务 / 宿主退场（退订泵 + 关库落盘）——
      await waitForTrailLines(first.trailFileOf(programId), 3);
      first.close();

      // —— 重建：同一 dataDir / 同一库文件；世界态从真库读回 ——
      second = await makeHarness({ dataDir, restoreTaskIds: [leafA.id, leafB.id] });
      const got = await callTool(second.server, 'stratix_program_get', { programId });
      expect(got.ok).toBe(true);

      const program = programOf(got.data);
      expect(program.id).toBe(programId);
      expect(program.goal_phase).toBe('converged');
      expect(program.round).toBe(3);
      expect(program.score_history).toEqual([80, 80, 80]);
      expect(program.human_review).toEqual({ passed: true, at: REVIEW_AT });

      // —— 叶子读得回（id / 相位 / 分数信号都还在）——
      expect(got.data?.leaves).toEqual([
        { id: leafA.id, state: 'completed', score: 90 },
        { id: leafB.id, state: 'completed', score: 70 },
      ]);

      // —— 轨迹读得回（每一轮都还在；按轮次字段配对，不按行序 —— 见 trailByRound 的注释）——
      const trailTail = got.data?.trail_tail as readonly Record<string, unknown>[];
      expect(trailTail).toHaveLength(3);
      const byRound = new Map<number, Record<string, unknown>>();
      for (const line of trailTail) {
        const round = line.round;
        if (typeof round === 'number') byRound.set(round, line);
      }
      expect([...byRound.keys()].sort()).toEqual([1, 2, 3]);
      expect(byRound.get(1)).toMatchObject({ action: 'advance', score: 80, leaves: 2, converged: 1 });
      expect(byRound.get(2)).toMatchObject({
        action: 'blocked-human-review',
        score: 80,
        leaves: 2,
        converged: 2,
      });
      expect(byRound.get(3)).toMatchObject({ action: 'converged', score: 80, leaves: 2, converged: 2 });

      // —— 真库核对：重建后 programs 行还是那一行 ——
      expect(programRows(second.db)).toHaveLength(1);
      expect(programRows(second.db)[0]?.goal_phase).toBe('converged');
    } finally {
      second?.dispose();
      first.dispose();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * ⑤ 生产接线守卫（组合根 ↔ program 服务 ↔ 落库口）
 * ------------------------------------------------------------------ */

describe('program 生命周期 · 生产接线守卫', () => {
  it('组合根用 taskEventToRecord 落库（该搬运带走 programId ⇒ character_tasks.program_id 列）', async () => {
    const harness = await makeHarness();
    try {
      const programId = await createProgram(harness);
      const leaf = makeLeaf(harness, '叶子：接线守卫');
      await harness.service.attachTask(programId, leaf.id);

      // —— 搬运口径：真实生产函数 taskEventToRecord 带走 programId ——
      const snapshot = harness.store.getState().tasks?.find((item) => item.id === leaf.id);
      expect(snapshot?.programId).toBe(programId);
      const record = taskEventToRecord(snapshot as CharacterTask);
      expect(record.programId).toBe(programId);

      // —— 真库那一列真的落到位 ——
      const row = taskRows(harness.db).find((item) => item.id === leaf.id);
      expect(row?.program_id).toBe(programId);
    } finally {
      harness.dispose();
    }
  });

  it('gateway 组合根把 program 服务接在同一份落库口上（源码级守卫：接线断了这条就红）', () => {
    const gatewayIndex = fs.readFileSync(
      path.resolve(__dirname, '../../index.ts'),
      'utf8',
    );
    expect(gatewayIndex).toContain('createProgramService({');
    // program 服务的 persistTask 与 goal 服务同一口径：经 taskEventToRecord 搬运（带走 programId）。
    const block = gatewayIndex.slice(gatewayIndex.indexOf('createProgramService({'));
    expect(block.slice(0, 800)).toContain('taskEventToRecord');
  });
});
