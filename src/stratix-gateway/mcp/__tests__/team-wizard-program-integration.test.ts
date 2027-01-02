/**
 * 文件职责：`stratix_team_wizard` × **真 program 服务**的组合接线验收
 *   （task_1798867012182_1 · mission_1798860184721_4）—— 兑现用户承诺
 *   「一句话建队后，**目标层 program 真实存在且可读**」。
 *
 * 为什么必须单独一份：既有 `team-wizard.test.ts` 的 programService 是**替身**（它自己文件头就写着），
 *   `program-service.test.ts`（服务层）与 `program.test.ts`（协议层）各证一半 ——
 *   **没有任何一份证过 wizard 的组合接线**：真 core 运行时 + 真 `createProgramService` + 真 programs DAO
 *   + 真 SQLite（临时库）+ 真 MCP `tools/call` 串起来时，program 到底存不存得住、读不读得回、回放会不会多建一份。
 *
 * 输入：真 core 运行时（createCoreRuntime + createStore）+ core 总线（emitCommand）+ driver 注册表；
 *      真 program 服务（`createProgramService` + 真 sql.js 库 + 真 programs 表 + 真临时 dataDir）；
 *      真 MCP server（`createMcpServer` + `buildToolRegistry`）—— 一律经 `tools/call` 走协议层（不经 handler 直调）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不用 programService 替身 —— 本单的**全部**价值就在「不替身」（替身只证明回执长得对，不证明落库）；
 *   2. 不碰 7724 与真实用户名册 —— 每例一份隔离 store + 临时目录 + 临时 SQLite 库，收尾关闭并删除；
 *   3. 不复用全局 worldStore / 全局 database —— `getDatabase()` 未初始化 ⇒ 组合根照既有口径降级（不落真实库）；
 *   4. 不断言写死的 id —— 断言的是**等式**：「向导回执 id == 真库那一行 id == program_get 读回的 id」；
 *   5. 失败链不许 mock 拒绝 —— 只用真服务真 DAO 真能触发的拒绝（真删表 / 坏库 / 入参门）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { createProgramService, type ProgramService } from '../../../app/services/program-service';
import { createTaskDriverService } from '../../../app/services/task-driver';
import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import type { TaskManager } from '../../../core/task';
import type { CharacterView } from '../../../core/types';
import { Database } from '../../../stratix-database/sqlite-adapter';

import { createCoreMcpHost } from '../context';
import { MCP_ERROR_CATALOG, type McpErrorPayload } from '../envelope';
import { buildToolRegistry } from '../registry';
import { createMcpServer, type McpServer } from '../server';
import { missionStatusTool } from '../tools/mission';
import { programGetTool } from '../tools/program';
import { registryTool } from '../tools/registry';
import { teamWizardTool } from '../tools/team-wizard';
import type { McpHost } from '../types';

/* ------------------------------------------------------------------ *
 * 夹具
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

/** 回执的数据段（只取本单要断言的字段）。 */
interface WizardData {
  readonly status: string;
  readonly goal: string;
  readonly mission_id: string | null;
  readonly characters: readonly {
    readonly id: string;
    readonly name: string | null;
    readonly unit_id: string | null;
  }[];
  readonly idempotent_replay: boolean;
  /**
   * program 段（缺位时**键不存在** —— compact 投影把 null 占位一律丢键：
   *   「没有」写成 null 与不写等价，见 mcp/compact.ts）。
   */
  readonly program?: {
    readonly id: string;
    readonly goal_phase: string;
    readonly round: number;
    readonly max_rounds: number;
  } | null;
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

/** 调一次向导并取回 data（失败信封直接抛 —— 本单的失败断言单独走 failureOf）。 */
async function callWizard(
  server: McpServer,
  args: Readonly<Record<string, unknown>>,
): Promise<WizardData> {
  const envelope = await callTool(server, 'stratix_team_wizard', args);
  if (!envelope.ok) {
    throw new Error(`期望向导成功，却拿到失败信封：${JSON.stringify(envelope.error)}`);
  }
  return envelope.data as unknown as WizardData;
}

/** 调一次向导并取回失败信封。 */
async function failureOf(
  server: McpServer,
  args: Readonly<Record<string, unknown>>,
): Promise<McpErrorPayload> {
  const envelope = await callTool(server, 'stratix_team_wizard', args);
  expect(envelope.ok).toBe(false);
  if (!envelope.error) throw new Error('期望失败信封带 error');
  return envelope.error;
}

/* ------------------------------------------------------------------ *
 * 装配（真 core + 真 program 服务 + 真 SQLite + 真 MCP）
 * ------------------------------------------------------------------ */

interface Harness {
  readonly store: CoreStore;
  readonly host: McpHost;
  readonly server: McpServer;
  readonly service: ProgramService;
  readonly db: Database;
  readonly dataDir: string;
  readonly dbPath: string;
  /** 关掉 program 服务与 SQLite 连接（退订泵 + 落盘关库）—— 模拟「服务 / 宿主退场」。 */
  closeDb(): void;
  /** 收尾：关库 + 停 core 运行时 + 删临时目录（幂等）。 */
  dispose(): void;
}

interface HarnessOptions {
  /** 复用既有 dataDir（持久链用：第二个宿主按同一目录重建）。 */
  readonly dataDir?: string;
  /** 不挂 program 服务（变异守卫用：断开注入）。 */
  readonly withProgramService?: boolean;
}

/**
 * 装一份真实组合：真 core 运行时 + 真 store + 真 program 服务（真 DAO + 真 sql.js 库）
 *   + 真 MCP server（真注册表）。
 */
async function makeHarness(options: HarnessOptions = {}): Promise<Harness> {
  const ownsDataDir = options.dataDir === undefined;
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-wizard-program-'));
  const dbPath = path.join(dataDir, 'game.sqlite');
  // 隔离 store（不复用全局 worldStore —— 名册与世界态都是本例私有的）。
  const store = createStore({ characters: [LEAD], detectedAgents: [], units: [], missions: [], tasks: [] });
  const runtime = createCoreRuntime({ store });
  const stopRuntime = runtime.start();
  const db = new Database(dbPath);
  await db.initialize();
  // 真 program 服务：真 DAO（programs 表由服务自建）+ 真库 + 真 dataDir（轨迹落点同生产）。
  const service = createProgramService({
    manager: { store } satisfies Pick<TaskManager, 'store'>,
    persistTask: () => undefined,
    db,
    dataDir,
  });
  const withProgramService = options.withProgramService !== false;
  const host = createCoreMcpHost({
    store,
    dispatch: emitCommand,
    // driver 注册表：没登记的项目回落内置副驾（ui-copilot）——与生产同口径。
    drivers: createTaskDriverService(),
    // 落盘目录：显式给 ⇒ 幂等账走真落盘那份（生产同款路径）。
    dataDir,
    ...(withProgramService ? { programService: service } : {}),
    // 屏蔽宿主环境里的 STRATIX_MCP_CALLER（写面调用方名单门不该在单测里生效）。
    mcpWriteCallerEnv: {},
  });
  const server = createMcpServer({
    host,
    registry: buildToolRegistry([teamWizardTool, programGetTool, missionStatusTool, registryTool]),
  });

  let closed = false;
  const closeDb = (): void => {
    if (closed) return;
    closed = true;
    // 退订总线（泵是进程级的 mitt：不退订会把上一条用例的处理器留给下一条用例的 emit）。
    service.stop();
    // 关库（不 skipSave ⇒ 落盘 —— 持久链要的就是这一份真库文件）。
    db.close();
  };
  const dispose = (): void => {
    closeDb();
    stopRuntime();
    if (ownsDataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  };
  return { store, host, server, service, db, dataDir, dbPath, closeDb, dispose };
}

/** 真库里 programs 表的一行（直接查库 —— 不经任何服务面，核对「真的落库了」）。 */
function programRows(db: Database): readonly Record<string, unknown>[] {
  return db.prepare('SELECT id, goal_text, goal_phase, round, max_rounds FROM programs').all();
}

/** 编组任务的检查点备注（真 core store 里的事实）。 */
function checkpointsOf(store: CoreStore, missionId: string): readonly string[] {
  return (
    store
      .getState()
      .missions?.find((mission) => mission.id === missionId)
      ?.checkpoints?.map((checkpoint) => checkpoint.note) ?? []
  );
}

/* ------------------------------------------------------------------ *
 * ① 成功链：一句话建队 ⇒ 真 program 建档 ⇒ 真 stratix_program_get 读回
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard × 真 program 服务 · 成功链', () => {
  it('向导回执的 program id 经真 stratix_program_get 读得回；goal 文本 / 相位 / 轮次与输入一致；真库那一行就是它', async () => {
    const harness = await makeHarness();
    try {
      const data = await callWizard(harness.server, { goal: GOAL });

      // —— 建队本体成功（program 缺位不拖累建队的那一半先钉住）——
      expect(data.status).toBe('succeeded');
      expect(data.mission_id).not.toBeNull();

      // —— 向导回执里的 program 段：不是 null、不是编造的形状 ——
      expect(data.program).not.toBeNull();
      expect(data.program?.goal_phase).toBe('climbing');
      expect(data.program?.round).toBe(0);
      expect(data.program?.max_rounds).toBe(5);
      expect(data.program_note).toContain('program 已为这句话建档');
      const programId = data.program?.id as string;
      expect(programId).toBeTruthy();

      // —— 经真 MCP 协议层用 stratix_program_get 读回同一条 ——
      const got = await callTool(harness.server, 'stratix_program_get', { programId });
      expect(got.ok).toBe(true);
      const program = got.data?.program as Record<string, unknown>;
      expect(program.id).toBe(programId);
      expect(program.goal_text).toBe(GOAL); // goalText 逐字等于向导输入
      expect(program.goal_phase).toBe('climbing');
      expect(program.round).toBe(0);
      expect(program.goal_version).toBe(1);
      expect(program.max_rounds).toBe(5);
      expect(program.score_history).toEqual([]);
      expect(program.human_review).toEqual({ passed: false });
      // 叶子后挂：建档即挂完的队伍此刻还不是叶子（叶子经 attachTask 挂入）。
      expect(got.data?.leaves).toEqual([]);

      // —— 真库核对：programs 表里就是这一行，id 与回执、读面**同一条** ——
      const rows = programRows(harness.db);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(programId);
      expect(rows[0]?.goal_text).toBe(GOAL);
      expect(rows[0]?.goal_phase).toBe('climbing');
      expect(Number(rows[0]?.round)).toBe(0);
    } finally {
      harness.dispose();
    }
  });

  it('编组任务检查点里记的 program id == 真库那一行的 id（看板回放得回同一个号）', async () => {
    const harness = await makeHarness();
    try {
      const data = await callWizard(harness.server, { goal: GOAL });
      const missionId = data.mission_id as string;
      const programId = data.program?.id as string;

      const notes = checkpointsOf(harness.store, missionId);
      const programNote = notes.find((note) => note.startsWith('目标层编组：program'));
      expect(programNote).toBeDefined();
      expect(programNote).toContain(`program ${programId}`);
      // 检查点里的号就是真库那一行的号（不是回执自说自话）。
      expect(programRows(harness.db)[0]?.id).toBe(programId);
      expect(programNote).toContain(programId);

      // 同一条编组任务的看板读面也列得出这条检查点（真 MCP 读面，不是直读 store）。
      const status = await callTool(harness.server, 'stratix_mission_status', { missionId });
      expect(status.ok).toBe(true);
      const mission = (status.data?.mission as { checkpoints: readonly { note: string }[] }).checkpoints;
      expect(mission.some((checkpoint) => checkpoint.note.includes(`program ${programId}`))).toBe(true);
    } finally {
      harness.dispose();
    }
  });

  it('角色与编组任务来自**同一个 core store**：名册 + 编组任务的单位 + 向导回执三者对得上', async () => {
    const harness = await makeHarness();
    try {
      const data = await callWizard(harness.server, { goal: GOAL });
      const missionId = data.mission_id as string;

      // 真 store 里：既有 1 位 + 本队 4 位。
      const roster = harness.store.getState().characters ?? [];
      expect(roster).toHaveLength(5);
      expect(roster.map((character) => character.id)).toContain('char_lead');

      // 向导回执里的 4 位角色**确实在**这份 store 的名册里（不是回执自造的清单）。
      expect(data.characters).toHaveLength(4);
      for (const character of data.characters) {
        expect(roster.map((item) => item.id)).toContain(character.id);
        expect(character.unit_id).toBe(`unit_${character.id}`);
      }

      // 编组任务也在同一份 store 里，且挂着这 4 个单位。
      const mission = harness.store.getState().missions?.find((item) => item.id === missionId);
      expect(mission).toBeDefined();
      expect(mission?.phase).toBe('running');
      expect(mission?.unitIds).toHaveLength(4);
      expect([...(mission?.unitIds ?? [])].sort()).toEqual(
        data.characters.map((character) => character.unit_id as string).sort(),
      );

      // 读面（stratix_registry）列得出这 4 位 —— 看板与名册读的是同一份世界态。
      const registry = await callTool(harness.server, 'stratix_registry', {});
      expect(registry.ok).toBe(true);
      const ids = new Set(
        (registry.data?.characters as readonly { id: string; name: string }[]).map((character) => character.id),
      );
      for (const character of data.characters) {
        expect(ids.has(character.id)).toBe(true);
      }
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ② 持久链：关掉首个服务与库 ⇒ 同一 dataDir 重建 ⇒ 仍读得回；同键回放不多建一份
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard × 真 program 服务 · 持久链', () => {
  it('关掉首个 programService / SQLite 连接后按同一 dataDir 重建服务与 MCP host，program_get 仍读回同一条；同键回放不新建第二份 program', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-wizard-program-persist-'));
    const first = await makeHarness({ dataDir });
    let second: Harness | null = null;
    try {
      // —— 第一轮：真服务建档 ——
      const created = await callWizard(first.server, { goal: GOAL, idempotencyKey: 'wiz-persist-1' });
      expect(created.program).not.toBeNull();
      const programId = created.program?.id as string;

      const got = await callTool(first.server, 'stratix_program_get', { programId });
      expect(got.ok).toBe(true);

      // —— 服务 / 宿主退场（退订泵 + 关库落盘）——
      first.closeDb();

      // —— 重建：同一 dataDir、同一库文件、新的 store 与新的 MCP 宿主 ——
      second = await makeHarness({ dataDir });
      const gotAfter = await callTool(second.server, 'stratix_program_get', { programId });
      expect(gotAfter.ok).toBe(true);
      const program = gotAfter.data?.program as Record<string, unknown>;
      expect(program.id).toBe(programId);
      expect(program.goal_text).toBe(GOAL);
      expect(program.goal_phase).toBe('climbing');
      expect(program.round).toBe(0);

      // —— 同键回放（幂等账跨重启可恢复）：回放**完整终回执**，不再建第二份 program ——
      const replay = await callWizard(second.server, { goal: GOAL, idempotencyKey: 'wiz-persist-1' });
      expect(replay.idempotent_replay).toBe(true);
      expect(replay.program?.id).toBe(programId);
      expect(replay.program_note).toBe(created.program_note);
      expect(replay.mission_id).toBe(created.mission_id);

      // 真库：仍然只有**一行** program（回放没有多建一份）。
      const rows = programRows(second.db);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(programId);
    } finally {
      second?.dispose();
      first.dispose();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

/* ------------------------------------------------------------------ *
 * ③ 失败链：真服务真能触发的拒绝（不 mock 拒绝码）
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard × 真 program 服务 · 失败链（fail-closed）', () => {
  it('真 DAO 抛错（programs 表被真删掉）⇒ wizard 不编造 program id，队照常建成、不记目标层编组检查点', async () => {
    const harness = await makeHarness();
    try {
      // 真删表：让真 DAO 在建档时**真的**抛错（不是塞一个假的失败码进替身）。
      harness.db.exec('DROP TABLE programs');

      const data = await callWizard(harness.server, { goal: GOAL });

      // —— 建队照常成功（program 缺位不拖累建队）——
      expect(data.status).toBe('succeeded');
      expect(harness.store.getState().characters).toHaveLength(5);
      expect(harness.store.getState().missions ?? []).toHaveLength(1);

      // —— program 缺位如实说：**不编造 id** ——
      //   （compact 投影：null 占位被丢键 ⇒ 缺位 = 回执里**没有** program 段）
      expect(data.program).toBeUndefined();
      expect(data.program_note).toContain('program 建档抛错');
      expect(data.program_note).toContain('团队照常建成，目标层编组缺位');

      // —— 不记「目标层编组」检查点（没有 program 就没有那条号）——
      const notes = checkpointsOf(harness.store, data.mission_id as string);
      expect(notes.some((note) => note.startsWith('目标层编组：program'))).toBe(false);
    } finally {
      harness.dispose();
    }
  });

  it('坏库 ⇒ 真 DAO 在建表兜底那一步就炸（fail-closed：真服务装不起来，不静默洗成空库、不写出成功 program）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-wizard-program-bad-'));
    try {
      const badPath = path.join(dataDir, 'corrupt.sqlite');
      const garbage = 'this is definitely not a sqlite database';
      fs.writeFileSync(badPath, garbage, 'utf8');

      const db = new Database(badPath);
      await db.initialize();
      try {
        // 真 program 服务 = 真 DAO：建表兜底（ensureProgramsTable）在坏库上直接抛
        //   ⇒ 服务装不起来 ⇒ 向导根本没有 program 口可用（fail-closed，不假装建出一份空 program）。
        expect(() =>
          createProgramService({
            manager: { store: createStore() } satisfies Pick<TaskManager, 'store'>,
            persistTask: () => undefined,
            db,
            dataDir,
          }),
        ).toThrow();
        // 坏库不被静默改写（没有「洗白成空库再假装成功」）。
        expect(fs.readFileSync(badPath, 'utf8')).toBe(garbage);
      } finally {
        try {
          db.close();
        } catch {
          // 坏库的 export 同样可能炸 —— 关不上就随它去（sql.js 是内存库，不占外部资源）。
        }
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('入参门拒收（目标超长）⇒ invalid_arguments，零副作用（不建队、不建 program）', async () => {
    const harness = await makeHarness();
    try {
      const error = await failureOf(harness.server, { goal: 'x'.repeat(201) });
      expect(error.code).toBe('invalid_arguments');
      expect(MCP_ERROR_CATALOG[error.code]).toBeDefined();

      // 零副作用：名册没动、没有编组任务、库里没有 program。
      expect(harness.store.getState().characters).toHaveLength(1);
      expect(harness.store.getState().missions ?? []).toHaveLength(0);
      expect(programRows(harness.db)).toHaveLength(0);
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ④ 变异守卫：接线断了 / id 编造了 ⇒ 上面的断言必须红
 * ------------------------------------------------------------------ */

describe('stratix_team_wizard × 真 program 服务 · 变异守卫', () => {
  it('断开 programService 注入 ⇒ 回执 program=null（成功链的「真库有一行」此时必红）', async () => {
    const harness = await makeHarness({ withProgramService: false });
    try {
      const data = await callWizard(harness.server, { goal: GOAL });
      expect(data.status).toBe('succeeded');
      // compact 投影下「缺位」= 没有 program 段（null 占位被丢键）。
      expect(data.program).toBeUndefined();
      expect(data.program_note).toContain('未接入本进程');
      // 没有注入 ⇒ 真库里一行也没有（成功链的等式在这里不成立 ⇒ 接线一断必红）。
      expect(programRows(harness.db)).toHaveLength(0);
    } finally {
      harness.dispose();
    }
  });

  it('向导给的 id 读得回；编造的 id 一律 program_not_found（⇒ 向导若编 id，成功链必红）', async () => {
    const harness = await makeHarness();
    try {
      const data = await callWizard(harness.server, { goal: GOAL });
      const programId = data.program?.id as string;

      const real = await callTool(harness.server, 'stratix_program_get', { programId });
      expect(real.ok).toBe(true);
      expect((real.data?.program as Record<string, unknown>).id).toBe(programId);

      // 编造的号读不回（真库没有它）⇒ 向导回执里的号若不是真号，这条读面断言就是红的。
      const fake = await callTool(harness.server, 'stratix_program_get', { programId: 'program_fabricated_id' });
      expect(fake.ok).toBe(false);
      expect(fake.error?.code).toBe('program_not_found');
      expect(fake.error?.retryable).toBe(false);
    } finally {
      harness.dispose();
    }
  });
});

/* ------------------------------------------------------------------ *
 * ⑤ 文档守卫：docs/MCP-SPEC.md §2.80 的那处自相矛盾（遗留项已删）
 * ------------------------------------------------------------------ */

describe('docs/MCP-SPEC.md §2.80 · 遗留矛盾守卫', () => {
  it('program: null 的缺位清单里不再有「幂等回放」（回放原样带回首次那一份）', () => {
    const spec = fs.readFileSync(path.resolve(__dirname, '../../../../docs/MCP-SPEC.md'), 'utf8');
    const start = spec.indexOf('### 2.80 ');
    expect(start).toBeGreaterThan(-1);
    const rest = spec.slice(start);
    const nextHeading = rest.indexOf('\n### ');
    const section = nextHeading === -1 ? rest : rest.slice(0, nextHeading);

    const nullLine = section.split('\n').find((line) => line.includes('program 缺位如实说'));
    expect(nullLine).toBeDefined();
    // 遗留矛盾：清单曾把「幂等回放」列进 program=null 的原因（与下一段「回放完整终回执」自相矛盾）。
    expect(nullLine).not.toMatch(/幂等回放\s*⇒/);
    expect(nullLine).toContain('/ 零写 ⇒');
    // 回放合同仍在（下一段）：回放原样带回首次的 program / program_note。
    expect(section).toContain('原样带回首次的 `program` / `program_note`');
  });
});
