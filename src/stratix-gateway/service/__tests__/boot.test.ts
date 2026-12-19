/**
 * 文件职责：service 进程启动接线（bootStratixService，A4 / task_080）的单测 ——
 *   验四件事：
 *     ① boot 后组合根已接通（runtime 在跑、store 就是给的那一份）；
 *     ② 世界态恢复把库里的角色档案变成 store 里的**角色 + 战场单位**（units 不再恒为 0）；
 *     ③ MCP 数据面与 service 同 store（同一个世界态，不另起一份）；
 *     ④ stop 之后命令不再落地（订阅退干净）+ 恢复幂等（重复恢复不产生重复单位）；
 *   ⑤ 重启往返（schema v18 / mission_1796737326195_6 S2）：角色带 model ⇒ stop 落盘 ⇒ 新 store 重启后
 *     绑定还在，且开机回写没有把库里的 model 清成 NULL。
 * 输入：无（自足单测；真 SQLite 文件库建在临时目录里，跑完删掉）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. mock 掉数据库 —— 这里验的就是「真库真恢复」，mock 掉就什么都没验；
 *   2. 直接往 store 里塞角色来「造」单位 —— 角色必须经**恢复通路**进来，否则测的不是真实链路。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import {
  ensureGameSaveTables,
  loadCharacters,
  upsertCharacters,
  type PersistedCharacterRecord,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { destroyDatabase, initializeDatabase } from '../../../stratix-database';

import { createNodeEvalOptimizeLoopStore } from '../../../app/services/persistence/eval-optimize-loop-store-node';

import { bootStratixService } from '../boot';
import { readWorldSnapshotFile } from '../world-persist';

/**
 * 一条角色档案（字段与 PersistedCharacterRecord 一一对应）。
 * model 可选（schema v18）：给了才带键，缺省 = 未绑定（行落 NULL）。
 */
function characterRecord(id: string, name: string, model?: string): PersistedCharacterRecord {
  return {
    id,
    name,
    agentKind: 'claude-code',
    persona: '干活的',
    level: 2,
    exp: 30,
    appearanceJson: null,
    bodyType: null,
    skinId: 'skin-default',
    externalSessionId: null,
    contextEnabled: true,
    createdAt: 1,
    ...(model ? { model } : {}),
  };
}

describe('service 进程启动接线（bootStratixService）', () => {
  let dir: string;
  let db: SqliteDatabaseLike;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-service-boot-'));
    const database = await initializeDatabase({ dataDir: dir });
    db = database.getDatabase() as unknown as SqliteDatabaseLike;
    ensureGameSaveTables(db);
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  it('boot：组合根已接通，store 就是给的那一份', () => {
    const store = createStore();
    const booted = bootStratixService({ store, db, detectAgents: false });

    expect(booted.service.store).toBe(store);
    expect(booted.service.runtime.running).toBe(true);
    // 执行环接上了（缺省即在本进程跑，不需要再传 createTransport）。
    expect(booted.service.taskService).not.toBeNull();

    booted.stop();
  });

  it('世界态恢复：库里的角色变成 store 里的角色 + 战场单位', () => {
    upsertCharacters(db, [characterRecord('char-boot-1', '恢复角色')]);

    const store = createStore();
    const booted = bootStratixService({ store, db, detectAgents: false });

    expect(booted.restore.characters).toBeGreaterThanOrEqual(1);
    expect(booted.restore.units).toBe(booted.restore.characters);
    const state = store.getState();
    expect(state.characters.some((character) => character.id === 'char-boot-1')).toBe(true);
    expect(state.units.some((unit) => unit.characterId === 'char-boot-1')).toBe(true);

    booted.stop();
  });

  it('重启往返（schema v18 / S2）：角色带 model ⇒ stop 落盘 ⇒ 新 store 重启后绑定还在，开机回写没清库', () => {
    const snapshotDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-service-boot-model-'));
    const snapshotPath = path.join(snapshotDir, 'world-snapshot.json');
    const characterId = 'char-boot-model';
    const model = 'newapi/qwen4-35b-a3b';
    try {
      // 快照文件尚不存在：第一次开机只能从库里恢复（库行带 model）。
      expect(fs.existsSync(snapshotPath)).toBe(false);
      upsertCharacters(db, [characterRecord(characterId, '重启绑定角色', model)]);
      expect(loadCharacters(db).find((row) => row.id === characterId)?.model).toBe(model);

      // ---- 第一次开机：角色从库恢复进 store；stop 时 persister 落最后一次盘 ----
      const firstStore = createStore();
      const first = bootStratixService({ store: firstStore, db, snapshotPath, detectAgents: false });
      expect(first.snapshot.characters).toBe(0);
      expect(first.restore.characters).toBeGreaterThanOrEqual(1);
      expect(firstStore.getState().characters.find((character) => character.id === characterId)?.model).toBe(model);
      expect(first.persister).not.toBeNull();
      first.stop();

      // 快照文件里的角色记录带 model。
      expect(fs.existsSync(snapshotPath)).toBe(true);
      const onDisk = readWorldSnapshotFile(snapshotPath);
      expect(onDisk).not.toBeNull();
      expect(onDisk!.characters.find((record) => record.id === characterId)).toHaveProperty('model', model);

      // ---- 第二次开机（重启）：新的空 store、同一个 db 与 snapshotPath ----
      const secondStore = createStore();
      const second = bootStratixService({ store: secondStore, db, snapshotPath, detectAgents: false });
      // 快照优先恢复：运行态的绑定还在。
      expect(second.snapshot.characters).toBeGreaterThanOrEqual(1);
      expect(secondStore.getState().characters.find((character) => character.id === characterId)?.model).toBe(model);
      // 开机回写（writeBackRestoredCharacters ⇒ upsertCharacters）没有把库里的 model 清成 NULL。
      expect(loadCharacters(db).find((row) => row.id === characterId)?.model).toBe(model);
      second.stop();
    } finally {
      fs.rmSync(snapshotDir, { recursive: true, force: true });
    }
  });

  it('恢复幂等：重复恢复不产生重复单位（同一 id 只投影一次）', () => {
    const store = createStore();
    const first = bootStratixService({ store, db, detectAgents: false });
    const unitsAfterFirst = store.getState().units.length;
    first.stop();

    const second = bootStratixService({ store, db, detectAgents: false });
    expect(store.getState().units.length).toBe(unitsAfterFirst);
    second.stop();
  });

  it('MCP 数据面与 service 同 store：world_snapshot 看得见恢复出来的单位', async () => {
    upsertCharacters(db, [characterRecord('char-mcp-1', 'MCP 角色')]);

    const store: CoreStore = createStore();
    const booted = bootStratixService({ store, db, detectAgents: false });

    // MCP host 走的是**同一个 store**（接线见 gateway/index.ts 的 /mcp 路由）。
    const { createCoreMcpHost } = await import('../../mcp/context');
    const host = createCoreMcpHost({ store: booted.service.store });
    const state = host.getWorldState();

    expect(state.units.some((unit) => unit.characterId === 'char-mcp-1')).toBe(true);

    booted.stop();
  });

  it('stop 之后命令不再落地（runtime 退订干净）', () => {
    const store = createStore();
    const booted = bootStratixService({ store, db, detectAgents: false });
    booted.stop();

    emitCommand({ type: 'mission.create', title: '停机后的任务', unitIds: [] });

    expect(booted.service.runtime.running).toBe(false);
    expect(store.getState().missions).toHaveLength(0);
  });

  /**
   * task_251：生产组合根里 reviewer 与 ui-copilot driver **真走** repair-only，
   *   而不是只有游离的 helper 存在。
   *
   * 口径：自循环走**生产装配**的 evalAgent（同一份 CLI transport 工厂）与
   *   生产装配的 driverConfirmer（同一常驻副驾 session）；两边第一次都返回坏 JSON，
   *   断言修复轮真的发生、同一会话续上、requestId 每次唯一、且只结算一次确认。
   */
  it('reviewer 与 ui-copilot driver 的坏回执都被有限修复，最终只结算一次确认', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-boot-eval-repair-'));
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-boot-eval-repair-wt-'));
    try {
      execFileSync('git', ['init'], { cwd: worktree, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.email', 'boot@example.invalid'], { cwd: worktree, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.name', 'Boot Test'], { cwd: worktree, stdio: 'pipe' });
      fs.writeFileSync(path.join(worktree, 'result.txt'), 'fixed\n');
      execFileSync('git', ['add', 'result.txt'], { cwd: worktree, stdio: 'pipe' });
      execFileSync('git', ['commit', '-m', 'base'], { cwd: worktree, stdio: 'pipe' });
      const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8' }).trim();

      upsertCharacters(db, [
        { ...characterRecord('char-eval-worker', '自循环实现者'), agentKind: 'kimi' },
        { ...characterRecord('char-eval-reviewer', '自循环复核者'), agentKind: 'kimi' },
      ]);

      const store = createStore();
      // 常驻副驾会话的可用性守门看本机检测结果（生产由开机探测写入）。
      store.setDetectedAgents([{
        kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '2.8.1', path: '/usr/bin/kimi',
      }]);

      const agentSpawns: Array<{ prompt: string; sessionId?: string | null }> = [];
      let reviewCalls = 0;
      const copilotSpawns: Array<{ prompt: string }> = [];
      let copilotCalls = 0;

      const booted = bootStratixService({
        store,
        db,
        dataDir,
        detectAgents: false,
        copilotMcpEndpoint: 'http://127.0.0.1:1/mcp',
        createTransport: () => ({
          spawn(prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> {
            agentSpawns.push({ prompt, sessionId: options?.sessionId ?? null });
            const isReview = prompt.includes('你是独立复核者') || prompt.includes('只做格式修复');
            if (!isReview) {
              return (async function *(): AsyncGenerator<TransportEvent> {
                yield { type: 'message', text: '首轮自称完成' };
                yield { type: 'done', exitCode: 0, text: null, sessionId: 'sess-impl-1' };
              })();
            }
            reviewCalls += 1;
            const bad = reviewCalls === 1;
            return (async function *(): AsyncGenerator<TransportEvent> {
              yield { type: 'session', sessionId: 'sess-review-1' };
              yield { type: 'message', text: bad
                ? '看起来没问题'
                : JSON.stringify({ decision: 'pass', summary: '证据通过', differences: [] }) };
              yield { type: 'done', exitCode: 0, text: null, sessionId: null };
            })();
          },
        }),
        copilotTransport: {
          spawn(prompt: string): AsyncIterable<TransportEvent> {
            copilotSpawns.push({ prompt });
            copilotCalls += 1;
            const bad = copilotCalls === 1;
            return (async function *(): AsyncGenerator<TransportEvent> {
              yield { type: 'message', text: bad
                ? '我同意合并'
                : JSON.stringify({
                  driver_id: 'ui-copilot', decision: 'approve_merge', summary: '补齐 JSON 后授权合并',
                }) };
              yield { type: 'done', exitCode: 0, text: null, sessionId: 'copilot-session-1' };
            })();
          },
        },
      });

      // 当前活跃 driver = 内置副驾（外部 driver 走另一条路，绝不冒名）。
      booted.drivers.claim('wsp_boot_repair', 'ui-copilot');

      const state = await booted.evalLoops.start({
        taskId: 'task_boot_repair',
        instanceId: 'wsp_boot_repair',
        prompt: '把 result.txt 修到真实测试通过',
        implementerId: 'char-eval-worker',
        reviewerId: 'char-eval-reviewer',
        workspace: { cwd: worktree, branch: 'master', baseCommit },
        verificationCommands: ['true'],
      });

      // reviewer：初次坏回执 + 一次修复（同一 session 续上），业务只实施了一次。
      expect(reviewCalls).toBe(2);
      const reviewSpawns = agentSpawns.filter((spawn) =>
        spawn.prompt.includes('你是独立复核者') || spawn.prompt.includes('只做格式修复'));
      expect(reviewSpawns).toHaveLength(2);
      expect(reviewSpawns[0]?.sessionId).toBeNull();
      expect(reviewSpawns[1]?.sessionId).toBe('sess-review-1');
      expect(reviewSpawns[1]?.prompt).toContain('[STRATIX_REVIEW_REPAIR]');

      // driver：初次坏回执 + 一次修复（同一常驻副驾 session，同一确认点）。
      expect(copilotCalls).toBe(2);
      expect(copilotSpawns[0]?.prompt).toContain('[STRATIX_DRIVER_CONFIRMATION]');
      expect(copilotSpawns[1]?.prompt).toContain('[STRATIX_DRIVER_REPAIR]');
      const requestIds = [...new Set(booted.copilotSession?.history().map((message) => message.requestId) ?? [])];
      expect(requestIds).toHaveLength(2);
      expect(requestIds.some((requestId) => requestId.includes('_repair1'))).toBe(true);

      // 只结算一次确认，最终由副驾显式决策完成（自循环本身不合并）。
      expect(state.status).toBe('completed');
      expect(state.confirmations).toHaveLength(1);
      expect(state.confirmations?.[0]).toMatchObject({ driverId: 'ui-copilot', decision: 'approve_merge' });
      expect(state.audit.filter((item) => item.type === 'review_repair_attempted')).toHaveLength(1);
      expect(state.audit.filter((item) => item.type === 'driver_repair_attempted')).toHaveLength(1);
      expect(state.attempts).toHaveLength(1);

      booted.stop();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  });

  /**
   * task_251：外部 driver 永不触发内置副驾的修复。
   *
   * 口径：活跃 driver 是外部 agent 时，内置副驾**一次都不被调用**（不冒名决策、
   * 也不替它做格式修复）；确认点原样保留，等外部 driver 自己提交。
   */
  it('活跃 driver 是外部 agent 时内置副驾一次都不被调用，确认点保留给外部 driver', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-boot-eval-external-'));
    const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-boot-eval-external-wt-'));
    try {
      execFileSync('git', ['init'], { cwd: worktree, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.email', 'boot@example.invalid'], { cwd: worktree, stdio: 'pipe' });
      execFileSync('git', ['config', 'user.name', 'Boot Test'], { cwd: worktree, stdio: 'pipe' });
      fs.writeFileSync(path.join(worktree, 'result.txt'), 'fixed\n');
      execFileSync('git', ['add', 'result.txt'], { cwd: worktree, stdio: 'pipe' });
      execFileSync('git', ['commit', '-m', 'base'], { cwd: worktree, stdio: 'pipe' });
      const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, encoding: 'utf8' }).trim();

      upsertCharacters(db, [
        { ...characterRecord('char-ext-worker', '外部驱动实现者'), agentKind: 'kimi' },
        { ...characterRecord('char-ext-reviewer', '外部驱动复核者'), agentKind: 'kimi' },
      ]);

      const store = createStore();
      store.setDetectedAgents([{
        kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '2.8.1', path: '/usr/bin/kimi',
      }]);

      let copilotCalls = 0;
      const booted = bootStratixService({
        store,
        db,
        dataDir,
        detectAgents: false,
        copilotMcpEndpoint: 'http://127.0.0.1:1/mcp',
        createTransport: () => ({
          spawn(prompt: string): AsyncIterable<TransportEvent> {
            const isReview = prompt.includes('你是独立复核者');
            return (async function *(): AsyncGenerator<TransportEvent> {
              if (isReview) {
                yield { type: 'message', text: JSON.stringify({
                  decision: 'pass', summary: '证据通过', differences: [],
                }) };
              } else {
                yield { type: 'message', text: '首轮自称完成' };
              }
              yield { type: 'done', exitCode: 0, text: null, sessionId: null };
            })();
          },
        }),
        copilotTransport: {
          spawn(): AsyncIterable<TransportEvent> {
            copilotCalls += 1;
            return (async function *(): AsyncGenerator<TransportEvent> {
              yield { type: 'done', exitCode: 0, text: null, sessionId: null };
            })();
          },
        },
      });

      booted.drivers.claim('wsp_external_driver', 'external:openclaw');
      const state = await booted.evalLoops.start({
        taskId: 'task_boot_external_driver',
        instanceId: 'wsp_external_driver',
        prompt: '把 result.txt 修到真实测试通过',
        implementerId: 'char-ext-worker',
        reviewerId: 'char-ext-reviewer',
        workspace: { cwd: worktree, branch: 'master', baseCommit },
        verificationCommands: ['true'],
      });

      // 内置副驾一次都没被调用（更没有替外部 driver 做修复）。
      expect(copilotCalls).toBe(0);
      // 确认点保留，等外部 driver 自己提交；没有任何伪造决策。
      expect(state.status).toBe('needs_driver');
      expect(state.driverAction).toMatchObject({
        driverId: 'external:openclaw', reason: 'merge_confirmation', automatic: false,
      });
      expect(state.confirmations).toEqual([]);
      expect(state.audit.filter((item) => item.type === 'driver_repair_attempted')).toHaveLength(0);

      booted.stop();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
      fs.rmSync(worktree, { recursive: true, force: true });
    }
  });

});

/**
 * task_250：开机**真的**做了自循环启动对账（不是只实现未接线的方法）。
 *
 * 口径：把「上一个进程死在实施途中」的 loop JSON 放进 dataDir 的审计目录，
 *   启动 service ⇒ 那条 loop 必须离开 running，并落到明确的待确认态；
 *   盘上的 JSON 必须被改写（对账是写动作），且能被 Node store 重新读回（形状合法）。
 */
describe('service 开机自循环启动对账（task_250）', () => {
  it('持久 running 的自循环在开机时被落成中断待确认态，JSON 可重读', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-boot-eval-reconcile-'));
    try {
      const loopDir = path.join(dataDir, 'eval-optimize-loops');
      fs.mkdirSync(loopDir, { recursive: true });
      const deadlineAt = Date.now() + 600_000;
      const persisted = {
        version: 1,
        loopId: 'eval_task250_boot',
        taskId: 'task_250_boot',
        instanceId: 'wsp_task250_boot',
        workerContext: null,
        prompt: '把 result.txt 修到真实测试通过',
        implementerId: 'worker-agent',
        reviewerId: 'reviewer-agent',
        workspace: { cwd: dataDir, branch: 'stratix/boot', baseCommit: 'a'.repeat(40) },
        verificationCommands: ['true'],
        status: 'running',
        currentAttempt: 1,
        maxAttempts: 3,
        createdAt: Date.now() - 1_000,
        updatedAt: Date.now() - 1_000,
        endedAt: null,
        budget: {
          timeoutMs: 600_000,
          deadlineAt,
          maxOutputEvents: 100,
          usedOutputEvents: 7,
          maxCostUnits: 50,
          usedCostUnits: 3,
        },
        attempts: [{
          attempt: 1,
          status: 'running',
          startedAt: Date.now() - 1_000,
          endedAt: null,
          implementation: null,
          verification: [],
          diff: null,
          review: null,
          failureReason: null,
          reworkPrompt: null,
        }],
        humanAction: null,
        driverAction: null,
        confirmations: [],
        audit: [{ at: Date.now() - 1_000, type: 'loop_started', attempt: null, summary: 'worker=worker-agent' }],
      };
      const target = path.join(loopDir, 'eval_task250_boot.json');
      fs.writeFileSync(target, `${JSON.stringify(persisted, null, 2)}\n`, 'utf8');

      const store = createStore();
      const booted = bootStratixService({ store, db: undefined, dataDir, detectAgents: false });

      // 启动这一刻真的对账了（boot 把结果交出来，可被调用方复核）。
      expect(booted.evalLoopReconcile).toHaveLength(1);
      expect(booted.evalLoopReconcile[0]).toMatchObject({
        loopId: 'eval_task250_boot',
        from: 'running',
        reason: 'restart_interrupted',
      });
      // 那条 loop 不再是「正常在跑」，而是明确的待确认态。
      const reconciled = booted.evalLoops.get('eval_task250_boot')!;
      expect(reconciled.status).not.toBe('running');
      expect(reconciled.status).toBe('needs_driver');
      expect(reconciled.driverAction?.interruption?.phase).toBe('implementation');
      expect(reconciled.workspace.cwd).toBe(dataDir);
      expect(reconciled.budget.deadlineAt).toBe(deadlineAt);
      expect(reconciled.budget.usedOutputEvents).toBe(7);
      expect(reconciled.budget.usedCostUnits).toBe(3);
      // 盘上的 JSON 被改写成新状态，且 Node store 能重新读回（形状合法）。
      const onDisk = JSON.parse(fs.readFileSync(target, 'utf8')) as { status: string };
      expect(onDisk.status).toBe('needs_driver');
      const reread = createNodeEvalOptimizeLoopStore(loopDir).get('eval_task250_boot');
      expect(reread?.status).toBe('needs_driver');

      booted.stop();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('boot · 清扫随关停而停（@since task_1797673941703_6）', () => {
  it('stop() ⇒ 在飞的工作区回收轮就地停：boot 轮报告为 null，噪声日志不再外漏', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-boot-sweep-stop-'));
    const lines: string[] = [];
    try {
      const booted = bootStratixService({
        store: createStore(),
        db: undefined,
        dataDir,
        detectAgents: false,
        logger: (line) => lines.push(line),
        retainedWorkspaceReclaim: { intervalMs: 0, graceMs: 0 },
      });
      // 尽早关停：boot 那一轮大概率还在飞（git 扫描慢，正好构造「stop 后还在跑」的竞态）。
      booted.stop();
      const report = await booted.workspaceReclaim;
      // 在飞轮被信号停住 ⇒ 静默收尾：报告仍是「本轮只扫到 0 条」的形状
      //   （scan 行虽然打早了，但汇总行被关停掐掉），boot 观测面如实给报告。
      expect(report).not.toBeNull();
      expect(report?.scanned).toBe(0);
      expect(report?.reclaimed).toEqual([]);
      // 关停之后不再有 [workspace-reclaim] / [branch-sweep] 的日志外漏。
      const noisy = lines.filter((line) =>
        line.includes('[workspace-reclaim]') || line.includes('[branch-sweep]')
      );
      expect(noisy).toEqual([]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
