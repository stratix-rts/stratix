/** task_173 真库 + 真 boot + 真执行环验收：当前归属、历史隔离、后续 cwd/项目块、执行中确认。 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import type { ProjectInstanceView } from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import { ensureExpEventsTable } from '../../../app/services/persistence/exp-event-dao';
import { ensureGameSaveTables, upsertCharacters, type SqliteDatabaseLike } from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import { upsertSessionRecord } from '../../../app/services/persistence/session-dao';
import { ensureCharacterTasksTable, upsertTask } from '../../../app/services/persistence/task-record-dao';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { Database } from '../../../stratix-database/sqlite-adapter';
import { bootStratixService, type BootedStratixService } from '../boot';

const NOW = 1_700_000_000_000;
const CHARACTER_ID = 'agent_one';
const UNIT_ID = `unit_${CHARACTER_ID}`;

interface Harness {
  readonly dir: string;
  readonly db: Database;
  readonly booted: BootedStratixService;
  /** chdir 之前的进程 cwd（还原用 —— jest 会复用 worker 进程，cwd 泄漏会带偏下一个测试文件）。 */
  readonly originCwd: string;
}

function instance(instanceId: string, root: string): ProjectInstanceView {
  return {
    instanceId,
    projectId: `spx_${instanceId}`,
    path: root,
    title: instanceId,
    lastOpenedAt: 0,
    pinned: false,
    archived: false,
    status: 'idle',
    vcs: { branch: `${instanceId}-branch` },
  };
}

function project(dir: string, id: string): string {
  const root = path.join(dir, id);
  fs.mkdirSync(path.join(root, '.stratix'), { recursive: true });
  fs.writeFileSync(path.join(root, '.stratix', 'project.json'), JSON.stringify({
    id: `spx_${id}`,
    name: `项目 ${id}`,
    description: `${id} 的 .stratix 上下文`,
    formatVersion: 1,
  }));
  return root;
}

/**
 * 夹具的可调项（默认 = 原行为；只给「项目身份回落」那条守卫用）。
 */
interface HarnessOptions {
  /**
   * 角色档案**不带归属**（老档案口径：`instance_id` 缺省 ⇒ 读出的视图没有 `instanceId` 键）。
   * why 需要它：归属缺省与「显式待分配（null）」在读侧**不可分**（character-record.ts:92 缺省不写这个键）
   * ⇒ 归属缺省时归活跃副本（既有口径），而活跃副本查不到时实例根解析会**回落进程 cwd** ——
   * 这正是「进程 cwd 所在检出被当成任务的项目」的入口。
   */
  readonly characterWithoutAttribution?: boolean;
  /** 活跃副本 id（缺省 'wsp_alpha'）。 */
  readonly activeInstanceId?: string;
}

/**
 * 建夹具：临时目录 + 真库 + 真 boot + 真执行环。
 *
 * ============ 为什么把进程 cwd 钉到临时目录（测试隔离，mission_1797015926361_5）============
 *   「待分配」（角色没有归属实例）的派单根回落**进程 cwd**
 *   （boot.ts 的 `resolveDispatchRoot`：`resolveInstanceRoot(...) ?? nodeProcessCwd()`）。
 *   项目契约块则只随实例加载：宿主 cwd 即使存在 `.stratix/`，待分配任务也不得注入外来项目契约块；
 *   归属实例后，cwd 与项目契约块仍必须来自同一目标实例。
 *
 *   ⇒ 处置：夹具**自己** chdir 到自己的临时目录，让待分配任务的 cwd 断言不依赖共享检出路径；
 *     目标用例还会在该 cwd 写入外来 `.stratix/project.json`，直接守卫项目契约块不随派单根回落注入。
 *   ⇒ 收尾必须**还原 cwd**：jest 会复用 worker 进程跑下一个测试文件，cwd 泄漏会把
 *     依赖「cwd == 仓根」的文件（如 project-context-loader.test.ts 扫 `src/core`）带偏。
 */
async function makeHarness(
  transport: TaskTransportFactory,
  options: HarnessOptions = {},
): Promise<Harness> {
  resetBus();
  const originCwd = process.cwd();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-atlas-move-'));
  // 钉 cwd 到本夹具的临时目录（realpath 归一 —— 与 nodeProcessCwd() 的口径一致，
  // 保证 `options.cwd` 与 `process.cwd()` 是同一个绝对路径字符串）。
  process.chdir(fs.realpathSync(dir));
  try {
    const alpha = project(dir, 'alpha');
    const beta = project(dir, 'beta');
    const missing = path.join(dir, 'missing');
    const registry = createInMemoryInstanceRegistry([
      instance('wsp_alpha', alpha),
      instance('wsp_beta', beta),
      instance('wsp_missing', missing),
    ]);
    const db = new Database(path.join(dir, 'world.sqlite'));
    await db.initialize();
    ensureGameSaveTables(db);
    ensureCharacterTasksTable(db);
    upsertTask(db, {
      id: 'task_history',
      characterId: CHARACTER_ID,
      prompt: '历史任务',
      status: 'completed',
      output: 'done',
      createdAt: NOW,
      startedAt: NOW,
      endedAt: NOW,
      instanceId: 'wsp_alpha',
    });
    upsertCharacters(db, [{
      id: CHARACTER_ID,
      name: '移动甲',
      agentKind: 'claude-code',
      persona: '认真干活',
      level: 2,
      exp: 30,
      appearanceJson: null,
      bodyType: null,
      skinId: null,
      externalSessionId: null,
      contextEnabled: true,
      createdAt: NOW,
      ...(options.characterWithoutAttribution ? {} : { instanceId: 'wsp_alpha' }),
    }]);
    upsertSessionRecord(db, {
      id: 'session_history',
      kind: 'character_chat',
      title: '移动前会话',
      participants: [CHARACTER_ID],
      status: 'closed',
      refId: null,
      createdAt: NOW,
      lastEventAt: NOW,
      closedAt: NOW,
      eventCount: 1,
      instanceId: 'wsp_alpha',
    });
    ensureExpEventsTable(db);
    db.prepare(
      'INSERT INTO exp_events (character_id, delta, reason, level, created_at, instance_id) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(CHARACTER_ID, 7, 'task_completed', null, NOW, 'wsp_alpha');
    const store = createStore();
    const booted = bootStratixService({
      db: db as unknown as SqliteDatabaseLike,
      store,
      instanceRegistry: registry,
      dataDir: dir,
      createTransport: transport,
      detectAgents: false,
      logger: () => undefined,
    });
    store.setState((state) => ({ ...state, activeInstanceId: options.activeInstanceId ?? 'wsp_alpha' }));
    store.setDetectedAgents([{
      kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null,
    }]);
    return { dir, db, booted, originCwd };
  } catch (error) {
    // 装配失败 ⇒ 还原 cwd 并清临时目录（否则 cwd 泄漏到下一个测试文件）。
    process.chdir(originCwd);
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function immediateFactory(calls: Array<{ prompt: string; options?: SpawnOptions }>): TaskTransportFactory {
  return () => ({
    spawn: (prompt, options): AsyncIterable<TransportEvent> => {
      calls.push({ prompt, options });
      return {
        async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
          yield { type: 'message', text: '完成' };
          yield { type: 'done', exitCode: 0, text: '完成', sessionId: null };
        },
      };
    },
  });
}

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function cleanup(h: Harness): void {
  // 先还原进程 cwd（jest 复用 worker 进程 —— cwd 泄漏会带偏下一个测试文件），
  // 再停服务、关库、删临时目录（cwd 已在临时目录里时不能先删）。
  process.chdir(h.originCwd);
  h.booted.stop();
  h.db.close();
  fs.rmSync(h.dir, { recursive: true, force: true });
  resetBus();
}

describe('Atlas Agent 归属移动（真实 service 接线）', () => {
  it('task_183：外部接管后内置不能重复派单，任务/审计同源且切回后历史不变', async () => {
    const calls: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const h = await makeHarness(immediateFactory(calls));
    try {
      h.booted.drivers.claim('wsp_alpha', 'xunji:main');
      expect(h.booted.service.task.assignTask({ characterId: CHARACTER_ID, prompt: '内置重复派单' })).toBeNull();
      const task = h.booted.service.task.assignTask({
        characterId: CHARACTER_ID, prompt: '外部驱动任务', driver: 'xunji:main',
      });
      expect(task).toMatchObject({ driver: 'xunji:main', instanceId: 'wsp_alpha' });
      if (!task) throw new Error('外部任务未创建');
      await waitFor(() => {
        const status = h.booted.service.store.getState().tasks?.find((item) => item.id === task.id)?.status;
        return status === 'completed' || status === 'failed' || status === 'cancelled';
      }, '外部任务终态落 core');
      expect(h.booted.service.store.getState().tasks?.find((item) => item.id === task.id))
        .toMatchObject({ driver: 'xunji:main', status: 'completed', output: '完成' });
      expect(h.booted.copilot!.audit(200).filter((entry) => entry.driver === 'xunji:main'))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ action: 'task_assigned', taskId: task.id, instanceId: 'wsp_alpha' }),
        ]));

      h.booted.drivers.claim('wsp_alpha', 'ui-copilot');
      expect(h.booted.service.task.assignTask({
        characterId: CHARACTER_ID, prompt: '旧外部继续派单', driver: 'xunji:main',
      })).toBeNull();
      expect(h.booted.service.store.getState().tasks?.find((item) => item.id === task.id)).toMatchObject({
        id: task.id, status: 'completed', output: '完成', driver: 'xunji:main',
      });
      expect(calls).toHaveLength(1);
    } finally {
      cleanup(h);
    }
  });

  it('task_175：副驾拿到真实契约/信箱通道，投递只产生目标项目任务与消息回执', async () => {
    const calls: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const h = await makeHarness(immediateFactory(calls));
    try {
      const contracts = path.join(h.dir, 'beta', '.stratix', 'contracts');
      fs.mkdirSync(contracts, { recursive: true });
      const contractFile = path.join(contracts, 'api.ts');
      const contractText = 'export interface BetaApi { readonly version: string; }\n';
      fs.writeFileSync(contractFile, contractText);
      const copilot = h.booted.copilot!;
      const collaboration = copilot.collaboration!;
      expect(collaboration).toBe(h.booted.collaboration);
      expect(copilot.jointDebug).toBe(h.booted.jointDebug);
      expect(copilot.jointDebug).not.toBeNull();

      const injected = collaboration.injectContract({
        sourceInstanceId: 'wsp_beta', targetInstanceId: 'wsp_alpha', targetCharacterId: CHARACTER_ID,
        contractPath: 'api.ts', prompt: '按只读契约完成 Alpha 侧联调',
      });
      expect(injected.ok).toBe(true);
      if (!injected.ok) throw new Error(injected.error);
      expect(injected.task.instanceId).toBe('wsp_alpha');
      expect(injected.contract.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(injected.task.prompt).toContain(injected.contract.sha256);
      expect(fs.readFileSync(contractFile, 'utf8')).toBe(contractText);

      const sent = collaboration.sendMessage({
        sourceInstanceId: 'wsp_beta', targetInstanceId: 'wsp_alpha',
        subject: '接口联调', body: '请只阅读这封信', artifactPath: 'artifacts/api.json',
      });
      expect(sent.ok).toBe(true);
      if (!sent.ok) throw new Error(sent.error);
      const delivered = collaboration.deliverMessage({
        messageId: sent.message.id, targetCharacterId: CHARACTER_ID,
      });
      expect(delivered.ok).toBe(true);
      if (!delivered.ok) throw new Error(delivered.error);
      expect(delivered.task.instanceId).toBe('wsp_alpha');
      expect(delivered.task.prompt).toContain('kind: xproject');
      expect(delivered.task.prompt).not.toContain(contractText);
      expect(collaboration.listMessages('wsp_alpha')[0]).toMatchObject({
        id: sent.message.id, deliveredTaskId: delivered.task.id,
      });
      const persisted = h.db.prepare(
        'SELECT kind, target_instance_id, delivered_task_id FROM atlas_xproject_messages WHERE id = ?',
      ).get(sent.message.id);
      expect(persisted).toEqual({
        kind: 'xproject', target_instance_id: 'wsp_alpha', delivered_task_id: delivered.task.id,
      });
      await waitFor(() => calls.length === 2, '契约与消息目标任务执行');
      expect(calls.every((call) => call.options?.cwd === path.join(h.dir, 'alpha'))).toBe(true);
    } finally {
      cleanup(h);
    }
  });

  it('全局副驾从持久化名册路由非活跃项目，经真实执行环汇总且不改项目文件', async () => {
    const calls: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const h = await makeHarness(immediateFactory(calls));
    try {
      const copilot = h.booted.copilot!;
      expect(copilot).toBeDefined();
      const projectFile = path.join(h.dir, 'alpha', '.stratix', 'project.json');
      const before = fs.readFileSync(projectFile, 'utf8');
      // 模拟已经退出项目：全局态没有角色/单位，派单必须走 SQLite 名册补读而非 activeInstanceId。
      h.booted.service.store.replaceEntities({
        missions: [], tasks: [], sessions: [], characters: [], units: [],
      });
      h.booted.service.store.patch({ activeInstanceId: null });

      const submitted = await copilot.submit('项目 alpha 检查登录接口');
      expect(submitted).toMatchObject({
        kind: 'dispatched',
        segments: [{ target: { instanceId: 'wsp_alpha' }, characterId: CHARACTER_ID }],
      });
      if (submitted.kind !== 'dispatched') throw new Error('副驾未派单');
      await waitFor(() => copilot.status(submitted.requestId)?.done === true, '副驾全局终态汇总');
      const result = copilot.status(submitted.requestId)!;
      expect(result.reply).toContain('wsp_alpha（已完成）：完成');
      expect(calls[0]?.options?.cwd).toBe(path.join(h.dir, 'alpha'));
      expect(calls[0]?.prompt).toContain('检查登录接口');
      expect(calls[0]?.prompt).not.toContain('项目 beta');
      expect(h.booted.service.store.getState().activeInstanceId).toBeNull();
      expect(fs.readFileSync(projectFile, 'utf8')).toBe(before);
      const auditFile = path.join(h.dir, 'atlas-copilot-audit.jsonl');
      const audit = fs.readFileSync(auditFile, 'utf8').trim().split('\n').map((line) =>
        JSON.parse(line) as { action: string; taskId?: string; driver?: string });
      expect(audit.map((entry) => entry.action)).toEqual(expect.arrayContaining([
        'received', 'segment_planned', 'assignment_started', 'task_assigned', 'task_settled',
      ]));
      const assignedTaskId = result.segments[0]?.taskId;
      expect(audit.filter((entry) => entry.action === 'task_assigned' && entry.taskId === assignedTaskId))
        .toEqual([expect.objectContaining({ driver: 'ui-copilot' })]);
    } finally {
      cleanup(h);
    }
  });

  it('移动只改当前归属并留日志；后续任务 cwd、任务归属与项目块都来自目标项目', async () => {
    const calls: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const h = await makeHarness(immediateFactory(calls));
    try {
      const first = h.booted.service.task.assignTask({ characterId: CHARACTER_ID, prompt: '移动前的任务' });
      expect(first?.instanceId).toBe('wsp_alpha');
      await waitFor(() => calls.length === 1, '移动前任务派发');
      await waitFor(
        () => h.booted.service.store.getState().tasks?.find((task) => task.id === first?.id)?.status === 'completed',
        '移动前任务收尾',
      );
      expect(calls[0]?.options?.cwd).toBe(path.join(h.dir, 'alpha'));
      expect(calls[0]?.prompt).toContain('项目 alpha');

      const moves = h.booted.agentMoves!;
      expect((await moves.move({ unitId: UNIT_ID, targetInstanceId: 'wsp_beta' }))).toMatchObject({
        ok: true, sourceInstanceId: 'wsp_alpha', targetInstanceId: 'wsp_beta', stoppedTaskId: null,
      });
      // 待分配区也可作为移动目标；再移回 beta 就是一次新的正向日志，不删旧日志。
      expect((await moves.move({ unitId: UNIT_ID, targetInstanceId: null }))).toMatchObject({
        ok: true, sourceInstanceId: 'wsp_beta', targetInstanceId: null,
      });
      const hostContractDir = path.join(h.dir, '.stratix');
      fs.mkdirSync(hostContractDir);
      fs.writeFileSync(path.join(hostContractDir, 'project.json'), JSON.stringify({
        id: 'spx_foreign_host',
        name: '宿主检出外来项目',
        description: '待分配任务不得注入这个项目契约块',
        formatVersion: 1,
      }));
      const unassigned = h.booted.service.task.assignTask({ characterId: CHARACTER_ID, prompt: '待分配期间的任务' });
      expect(unassigned?.instanceId).toBeUndefined();
      await waitFor(() => calls.length === 2, '待分配任务派发');
      await waitFor(
        () => h.booted.service.store.getState().tasks?.find((task) => task.id === unassigned?.id)?.status === 'completed',
        '待分配任务收尾',
      );
      // 待分配 ⇒ 派单根仍回落进程 cwd；但项目契约块只随实例，宿主 cwd 的外来 `.stratix` 不得注入。
      expect(calls[1]?.options?.cwd).toBe(process.cwd());
      expect(calls[1]?.prompt).not.toContain('<stratix-project>');
      expect((await moves.move({ unitId: UNIT_ID, targetInstanceId: 'wsp_beta' }))).toMatchObject({
        ok: true, sourceInstanceId: null, targetInstanceId: 'wsp_beta',
      });
      expect((await moves.move({ unitId: UNIT_ID, targetInstanceId: 'wsp_missing' }))).toMatchObject({
        ok: false, code: 'missing-path',
      });
      expect(h.booted.service.store.getState().characters.find((c) => c.id === CHARACTER_ID)?.instanceId)
        .toBe('wsp_beta');

      const second = h.booted.service.task.assignTask({ characterId: CHARACTER_ID, prompt: '移动后的任务' });
      expect(second?.instanceId).toBe('wsp_beta');
      await waitFor(() => calls.length === 3, '移动后任务完成');
      expect(calls[2]?.options?.cwd).toBe(path.join(h.dir, 'beta'));
      expect(calls[2]?.prompt).toContain('<stratix-project>');
      expect(calls[2]?.prompt).toContain('项目 beta');
      expect(calls[2]?.prompt).toContain(path.join(h.dir, 'beta'));
      expect(calls[2]?.prompt).not.toContain('项目 alpha');

      // 预置历史任务行从未被移动改写；新任务归属见上面的 WorldState 断言。
      expect(h.db.prepare('SELECT instance_id FROM character_tasks WHERE id = ?').get('task_history'))
        .toMatchObject({ instance_id: 'wsp_alpha' });
      const logs = h.db.prepare(
        'SELECT source_instance_id, target_instance_id, forced_stop FROM agent_assignment_log ORDER BY id ASC',
      ).all() as Array<Record<string, unknown>>;
      expect(logs.map((row) => [row.source_instance_id, row.target_instance_id])).toEqual([
        ['wsp_alpha', 'wsp_beta'],
        ['wsp_beta', null],
        [null, 'wsp_beta'],
      ]);
      expect(logs.every((row) => Number(row.forced_stop) === 0)).toBe(true);
      // 历史会话与经验事件保持原归属；移动并未调用 N7 的整批历史迁移。
      expect(h.db.prepare('SELECT instance_id FROM sessions WHERE id = ?').get('session_history'))
        .toMatchObject({ instance_id: 'wsp_alpha' });
      expect(h.db.prepare(
        'SELECT instance_id FROM exp_events WHERE character_id = ? AND created_at = ?',
      ).get(CHARACTER_ID, NOW)).toMatchObject({ instance_id: 'wsp_alpha' });
    } finally {
      cleanup(h);
    }
  });

  it('解析不到显式目标时：派单 cwd 仍回落进程 cwd，但进程 cwd 所在检出不得被当成任务的项目', async () => {
    // 守卫「项目身份不猜」（task_1797381429050_17 · cwd-fallback）：
    //   角色档案不带归属（老档案口径 ⇒ 归活跃副本）＋ 活跃副本在实例清单里**查不到**
    //   ⇒ 实例根解析只能回落**进程 cwd**。此时：
    //     · 执行位置：回落进程 cwd（既有口径，不动）；
    //     · 项目身份：解析不到显式目标就不猜 ⇒ 进程 cwd 所在检出**不得**被当成任务的项目。
    const calls: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const h = await makeHarness(immediateFactory(calls), {
      characterWithoutAttribution: true,
      activeInstanceId: 'wsp_sandbox',
    });
    try {
      // 进程 cwd（夹具临时目录）放一份外来项目契约 —— 模拟「进程 cwd 所在检出是个 Stratix 项目」。
      const hostContractDir = path.join(h.dir, '.stratix');
      fs.mkdirSync(hostContractDir, { recursive: true });
      fs.writeFileSync(path.join(hostContractDir, 'project.json'), JSON.stringify({
        id: 'spx_cwd_host',
        name: '宿主检出外来项目',
        description: '无显式目标时不得注入这个项目契约块',
        formatVersion: 1,
      }));
      const task = h.booted.service.task.assignTask({ characterId: CHARACTER_ID, prompt: '无归属角色的任务' });
      expect(task).not.toBeNull();
      await waitFor(() => calls.length === 1, '任务派发');
      await waitFor(
        () => h.booted.service.store.getState().tasks?.find((item) => item.id === task?.id)?.status === 'completed',
        '任务收尾',
      );
      // 执行位置口径不变：解析不到实例根 ⇒ 回落进程 cwd。
      expect(calls[0]?.options?.cwd).toBe(process.cwd());
      // 项目身份口径：解析不到显式目标 ⇒ 不注入进程 cwd 所在检出的项目契约块。
      expect(calls[0]?.prompt).not.toContain('<stratix-project>');
      expect(calls[0]?.prompt).not.toContain('宿主检出外来项目');
    } finally {
      cleanup(h);
    }
  });

  it('执行中移动先拦截；确认后停止当前任务、保留旧任务归属，再移动并记强制停止日志', async () => {
    let abortable = true;
    let aborted = false;
    const calls: Array<{ prompt: string; options?: SpawnOptions }> = [];
    const factory: TaskTransportFactory = () => ({
      spawn: (prompt, options): AsyncIterable<TransportEvent> => {
        calls.push({ prompt, options });
        return {
          async *[Symbol.asyncIterator](): AsyncIterator<TransportEvent> {
            yield { type: 'message', text: '正在执行' };
            if (abortable) {
              await new Promise<void>((resolve) => {
                const signal = options?.signal;
                if (!signal) throw new Error('执行环没有传 AbortSignal');
                if (signal.aborted) { aborted = true; resolve(); }
                else signal.addEventListener('abort', () => { aborted = true; resolve(); }, { once: true });
              });
              yield { type: 'error', code: 'aborted', message: '已取消' };
            } else {
              yield { type: 'done', exitCode: 0, text: '完成', sessionId: null };
            }
          },
        };
      },
    });
    const h = await makeHarness(factory);
    try {
      const running = h.booted.service.task.assignTask({ characterId: CHARACTER_ID, prompt: '跑到一半移动' });
      await waitFor(() => calls.length === 1 && h.booted.service.taskService?.isBusy(CHARACTER_ID) === true, '任务开始');
      const moves = h.booted.agentMoves!;
      expect((await moves.move({ unitId: UNIT_ID, targetInstanceId: 'wsp_beta' }))).toMatchObject({
        ok: false, code: 'confirmation-required',
      });
      expect(aborted).toBe(false);
      expect(h.booted.service.store.getState().characters.find((c) => c.id === CHARACTER_ID)?.instanceId)
        .toBe('wsp_alpha');

      const moved = await moves.move({ unitId: UNIT_ID, targetInstanceId: 'wsp_beta', force: true });
      expect(moved).toMatchObject({ ok: true, stoppedTaskId: running?.id, targetInstanceId: 'wsp_beta' });
      expect(aborted).toBe(true);
      const oldTask = h.booted.service.store.getState().tasks?.find((task) => task.id === running?.id);
      expect(oldTask).toMatchObject({ status: 'failed', instanceId: 'wsp_alpha' });
      expect(h.db.prepare('SELECT instance_id FROM character_tasks WHERE id = ?').get('task_history'))
        .toMatchObject({ instance_id: 'wsp_alpha' });
      expect(h.db.prepare(
        'SELECT forced_stop, stopped_task_id FROM agent_assignment_log WHERE character_id = ?',
      ).get(CHARACTER_ID)).toMatchObject({ forced_stop: 1, stopped_task_id: running?.id });

      // release 后队列恢复；新任务正常在 beta 跑完，不会被移动锁永久卡住。
      abortable = false;
      const next = h.booted.service.task.assignTask({ characterId: CHARACTER_ID, prompt: '移动后继续' });
      expect(next?.instanceId).toBe('wsp_beta');
      await waitFor(() => calls.length === 2, '移动释放后的任务');
      await waitFor(
        () => h.booted.service.store.getState().tasks?.find((task) => task.id === next?.id)?.status === 'completed',
        '移动后任务收尾',
      );
      expect(calls[1]?.options?.cwd).toBe(path.join(h.dir, 'beta'));
    } finally {
      cleanup(h);
    }
  });
});
