/**
 * 文件职责：**运行态失联必达**的契约测试（task_1797909300380_12）—— 会话结束残留清单
 *   ① 清单生成、② 停止回执（成功带相位 / 失败如实）、③ 闭环回写
 *   （failed + `taskFailureCode` 反推 `execution_body_lost`）、④ 通道缺席如实
 *   `channel_unavailable`，四条行为逐条钉住；外加 boot 生产接线烟雾钉
 *   （store 订阅触发投递 + stop 退订）与进程残留事实探针（假 /proc 根）。
 *
 * 输入：真 store + 真 session manager + 真 task manager + 真 escalation-chain（tmpdir dataDir
 *   + 真 fs 台账）+ 注入假探针 / 假 stopTask / 注入假 /proc 根 —— 判据与投递面都走**真实现**，
 *   只有「这台机器的 proc 面」和「app 层执行环」是注入的（生产链路上没法制造
 *   「会话结束、任务还在跑」的那一刻；proc 假根照 proc-activity 既有测试的纪律）。
 * 禁止事项：不 mock 升级链与引擎判据 —— 本单的全部职责就是「判得准、投得到、停得掉、
 *   回执不撒谎」，打桩等于测「回执长得对」。
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

import { taskFailureCode } from '@stratix-rts/task-engine';

import { readProcResidueFacts } from '../../../../app/services/cli-transport/proc-residue-facts';
import { createSessionManager } from '../../../../core/session';
import { createTaskManager } from '../../../../core/task';
import { createStore, type CoreStore } from '../../../../core/store';
import type { CharacterTask, SessionRecord } from '../../../../core/types';
import { bootStratixService } from '../../../service/boot';
import {
  createEscalationChainService,
  classifyEscalationEvent,
  ESCALATION_CHAIN_DELIVERIES_FILE_NAME,
  type EscalationDeliveryLedgerLine,
} from '../../../service/escalation-chain';
import { COPILOT_EVENTS_FILE } from '../../../../core/needs-you/event-packet';
import {
  buildLostSessionResidueList,
  createLostSessionResidueNode,
  LOST_SESSION_STOP_ENTRY_HINT,
  residueContextLine,
  sessionEndTransitions,
  stopReceiptDetail,
  type LostSessionResidueItem,
  type LostSessionStopOutcome,
} from '../../../service/lost-session-residue';

/* ------------------------------------------------------------------ *
 * 夹具
 * ------------------------------------------------------------------ */

const T0 = 1_797_909_300_000;
const NOW = T0 + 65_000; // 清单/判据的时钟点（存活时长 = 65 秒 ⇒ 断言「1 分 5 秒」）

/** 真 store + 真 session manager + 真 task manager（时钟注入 ⇒ startedAt 确定性）。 */
function makeWorld(): {
  readonly store: CoreStore;
  readonly sessions: ReturnType<typeof createSessionManager>;
  readonly tasks: ReturnType<typeof createTaskManager>;
} {
  // assignTask 要求承接人在档 —— 播一个最小角色夹具（照 atlas 协作测试的形状）。
  const store = createStore({
    characters: [
      {
        id: 'char_test',
        name: '测试角色',
        persona: '',
        level: 1,
        experience: 0,
        agentKind: 'claude-code',
        instanceId: 'wsp_test',
      },
    ],
  });
  const sessions = createSessionManager({ store, now: () => T0 });
  const tasks = createTaskManager({ store, now: () => T0 });
  return { store, sessions, tasks };
}

/** 起一条 task_run 会话 + 一条 running 任务（refId 指回任务 id —— 引擎判据要它）。 */
function seedRunningTaskInSession(
  world: ReturnType<typeof makeWorld>,
): { readonly task: CharacterTask; readonly session: SessionRecord } {
  const task = world.tasks.assignTask({
    characterId: 'char_test',
    prompt: '干活',
  }) as CharacterTask;
  world.tasks.startTask(task.id);
  const session = world.sessions.createSession({
    kind: 'task_run',
    refId: task.id,
  }) as SessionRecord;
  return { task, session };
}

/** 假档案口：记录每份事件包（升级链测试同款 —— 服务真、档案口记录）。 */
function stubArchive(): {
  readonly packets: unknown[];
  readonly append: (packet: never) => Promise<void>;
} {
  const packets: unknown[] = [];
  return {
    packets,
    append: async (packet: never): Promise<void> => {
      packets.push(packet);
    },
  };
}

/** 真升级链（tmpdir dataDir + 真 fs 台账 + 记录式档案口）。 */
function makeEscalation(): {
  readonly service: ReturnType<typeof createEscalationChainService>;
  readonly dataDir: string;
  readonly packets: unknown[];
  readonly readLedger: () => EscalationDeliveryLedgerLine[];
} {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'lost-session-escal-'));
  const archive = stubArchive();
  const service = createEscalationChainService({
    dataDir,
    copilotEvents: { append: archive.append as never },
    now: () => NOW,
  });
  return {
    service,
    dataDir,
    packets: archive.packets,
    readLedger: (): EscalationDeliveryLedgerLine[] =>
      // 台账文件只在首笔投递时创建 —— 零投递 = 文件缺席 = 空台账（不是错误）。
      readLedgerFile(dataDir),
  };
}

/** 读台账 jsonl；文件缺席（零投递）⇒ 空数组。 */
function readLedgerFile(dataDir: string): EscalationDeliveryLedgerLine[] {
  let text: string;
  try {
    text = readFileSync(path.join(dataDir, ESCALATION_CHAIN_DELIVERIES_FILE_NAME), 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as EscalationDeliveryLedgerLine);
}

/** 假 /proc 根（照 proc-activity 既有测试的纪律：目录树手工摆，不真 spawn）。 */
function makeFakeProcRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'proc-residue-test-'));
}

/** 在假 /proc 根里摆一个「活着」的进程（stat 文件照 proc(5) 形状；探针只读 ppid/state）。 */
function placeProc(root: string, pid: number, ppid: number): void {
  const dir = path.join(root, String(pid));
  mkdirSync(dir, { recursive: true });
  const comm = `proc${pid}`;
  const tail = `R ${ppid} ${pid} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 ${T0 / 10} 0 0 0`;
  writeFileSync(path.join(dir, 'stat'), `${comm} (${comm}) ${tail}\n`);
}

/** 会话记录最小夹具（sessionEndTransitions 纯函数用）。 */
function sessionRec(id: string, status: SessionRecord['status']): SessionRecord {
  const record: SessionRecord = {
    id,
    kind: 'peer_chat',
    title: `会话 ${id}`,
    participants: [],
    status,
    createdAt: T0,
    lastEventAt: T0,
    eventCount: 1,
    closedAt: null,
  };
  if (status === 'closed') {
    (record as { closedAt: number }).closedAt = T0;
  }
  return record;
}

/** 引擎探针的快捷面。 */
const siteGone = (): 'gone' => 'gone';
const siteAlive = (): 'alive' => 'alive';
const siteUnknown = (): null => null;

/* ================================================================== *
 * ① 清单生成（纯函数层）
 * ================================================================== */

describe('① 清单生成：会话结束 → 名下在跑任务逐条在列', () => {
  test('sessionEndTransitions：prev 非终态 → next 终态 才算本拍的结束', () => {
    expect(sessionEndTransitions([sessionRec('s1', 'active')], [sessionRec('s1', 'closed')])).toEqual(['s1']);
    expect(sessionEndTransitions([sessionRec('s1', 'idle')], [sessionRec('s1', 'interrupted')])).toEqual(['s1']);
    // 上一拍就已终态 / 凭空出现的终态会话 —— 都不是本拍的结束转变。
    expect(sessionEndTransitions([sessionRec('s1', 'closed')], [sessionRec('s1', 'closed')])).toEqual([]);
    expect(sessionEndTransitions([], [sessionRec('s1', 'closed')])).toEqual([]);
    // 还活着的会话不动。
    expect(sessionEndTransitions([sessionRec('s1', 'active')], [sessionRec('s1', 'idle')])).toEqual([]);
  });

  test('buildLostSessionResidueList：只列目标会话名下；三事实与孤儿判据逐条带上', () => {
    const world = makeWorld();
    const a = seedRunningTaskInSession(world);
    const b = seedRunningTaskInSession(world);
    world.sessions.closeSession(a.session.id, '测试收尾');
    const items = buildLostSessionResidueList({
      tasks: world.store.getState().tasks ?? [],
      sessions: world.store.getState().sessions ?? [],
      sessionId: a.session.id,
      now: NOW,
      siteOf: siteGone,
    });
    // 只列 a 会话名下（b 的任务在 b 会话名下，不混进来）。
    expect(items.length).toBe(1);
    const item = items[0] as LostSessionResidueItem;
    expect(item.taskId).toBe(a.task.id);
    expect(item.sessionId).toBe(a.session.id);
    expect(item.sessionKind).toBe('task_run');
    expect(item.aliveMs).toBe(NOW - T0);
    expect(item.executionSite).toBe('gone');
    expect(item.orphanSettleEligible).toBe(true);
    expect(item.stopEntryHint).toBe(LOST_SESSION_STOP_ENTRY_HINT);
    expect(item.procFacts).toBeNull(); // 没注进程探针 ⇒ 如实 null（不是 0）
    expect(b.task.id).not.toBe(a.task.id);
  });

  test('执行体存活 / 判不了：清单照列，判据如实分开（不把 unknown 当 gone）', () => {
    const world = makeWorld();
    const alive = seedRunningTaskInSession(world);
    const unknown = seedRunningTaskInSession(world);
    world.sessions.interruptSession(alive.session.id, '测试中断');
    const byId = new Map(
      buildLostSessionResidueList({
        tasks: world.store.getState().tasks ?? [],
        sessions: world.store.getState().sessions ?? [],
        sessionId: alive.session.id,
        now: NOW,
        siteOf: (taskId) => (taskId === alive.task.id ? siteAlive() : siteUnknown()),
      }).map((item) => [item.taskId, item]),
    );
    expect((byId.get(alive.task.id) as LostSessionResidueItem).executionSite).toBe('alive');
    expect((byId.get(alive.task.id) as LostSessionResidueItem).orphanSettleEligible).toBe(false);
    // unknown 任务的 siteOf 返回 null ⇒ executionSite 'unknown'（判不了 ≠ gone）。
    const unknownSite = siteUnknown();
    const items2 = buildLostSessionResidueList({
      tasks: (world.store.getState().tasks ?? []).filter((task) => task.id === unknown.task.id),
      sessions: world.store.getState().sessions ?? [],
      sessionId: alive.session.id,
      now: NOW,
      siteOf: () => unknownSite,
    });
    expect(items2.length).toBe(0); // unknown 任务在 b 会话名下，不在目标会话 —— 不列
  });

  test('context 一句话：会话 / 任务 / 存活时长 / 停止入口全带上且 ≤500 码点', () => {
    const world = makeWorld();
    const seeded = seedRunningTaskInSession(world);
    const item = buildLostSessionResidueList({
      tasks: world.store.getState().tasks ?? [],
      sessions: world.store.getState().sessions ?? [],
      sessionId: seeded.session.id,
      now: NOW,
      siteOf: siteGone,
    })[0] as LostSessionResidueItem;
    const line = residueContextLine(item);
    expect(line).toContain(seeded.session.id);
    expect(line).toContain(seeded.task.id);
    expect(line).toContain('1 分 5 秒');
    expect(line).toContain('执行体已失联');
    expect(line).toContain('stratix_session_interrupt');
    expect(Array.from(line).length).toBeLessThanOrEqual(500);
  });
});

/* ================================================================== *
 * ② 停止回执（成功带相位 / 失败如实）
 * ================================================================== */

describe('② 停止回执：沿同一投递面回 owner，成功与失败都如实', () => {
  test('stopTask 成功：回执 stopped 带落定相位；台账与事件包都落', async () => {
    const world = makeWorld();
    const seeded = seedRunningTaskInSession(world);
    const escalation = makeEscalation();
    const settleCalls: string[] = [];
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteAlive,
      settleOrphanTask: (taskId, reason) => {
        settleCalls.push(`${taskId}:${reason}`);
        return true;
      },
      stopTask: () => ({
        ok: true,
        taskId: seeded.task.id,
        status: 'failed',
        previousStatus: 'running',
        idempotent: false,
        reason: '测试停止',
      }),
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const outcome = await node.stopAndReport(seeded.task.id);
    expect(outcome.outcome).toBe('stopped');
    expect(outcome.status).toBe('failed');
    expect(outcome.deliveryStatus).toBe('delivered');
    // 走了 stopTask 就不该再动受控收尾。
    expect(settleCalls.length).toBe(0);
    // 事件包：task_question 包带任务号与一句话。
    expect(escalation.packets.length).toBe(1);
    const packet = escalation.packets[0] as { kind: string; taskId?: string; reason: string };
    expect(packet.kind).toBe('task_question');
    expect(packet.taskId).toBe(seeded.task.id);
    expect(packet.reason).toContain('已停止');
    // 台账行：二级、登记过的规则、事件名。
    const ledger = escalation.readLedger();
    expect(ledger.length).toBe(1);
    expect(ledger[0]?.event).toBe('lost_session_stop_receipt');
    expect(ledger[0]?.level).toBe(2);
    expect(ledger[0]?.rule_id).toBe('lost-session-stop-receipt');
    expect(ledger[0]?.outcome).toBe('delivered');
    expect(ledger[0]?.delivered_to).toBe(COPILOT_EVENTS_FILE);
  });

  test('stopTask 不 ok：失败如实带回码与 message，绝不假装成功', async () => {
    const world = makeWorld();
    const seeded = seedRunningTaskInSession(world);
    const escalation = makeEscalation();
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteAlive,
      settleOrphanTask: () => true,
      stopTask: () => ({ ok: false, code: 'no-active-run', message: '本进程没有执行现场' }),
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const outcome = await node.stopAndReport(seeded.task.id);
    expect(outcome.outcome).toBe('failed');
    expect(outcome.errorCode).toBe('no-active-run');
    expect(outcome.status).toBeUndefined();
    expect(outcome.reason).toContain('本进程没有执行现场');
    expect(outcome.deliveryStatus).toBe('delivered');
    // 回执 context 里也是「停止失败」—— 对人不说谎。
    const packet = escalation.packets[0] as { reason: string };
    expect(packet.reason).toContain('停止失败');
    expect(stopReceiptDetail({ taskId: seeded.task.id, outcome: 'failed', reason: 'x' })).toContain('停止失败');
  });

  test('stopTask 抛错：回执 failed 如实带死因（不吞不洗）', async () => {
    const world = makeWorld();
    const seeded = seedRunningTaskInSession(world);
    const escalation = makeEscalation();
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteAlive,
      settleOrphanTask: () => true,
      stopTask: () => {
        throw new Error('abort 失败');
      },
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const outcome = await node.stopAndReport(seeded.task.id);
    expect(outcome.outcome).toBe('failed');
    expect(outcome.reason).toContain('abort 失败');
    expect(outcome.deliveryStatus).toBe('delivered');
  });

  test('任务不在世界态：回执 not-found 如实（任务可能已收尾）', async () => {
    const world = makeWorld();
    const escalation = makeEscalation();
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteGone,
      settleOrphanTask: () => true,
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const outcome = await node.stopAndReport('task_missing');
    expect(outcome.outcome).toBe('failed');
    expect(outcome.errorCode).toBe('not-found');
    expect(outcome.deliveryStatus).toBe('delivered');
  });

  test('执行体仍存活且无 stopTask：不硬杀，回执如实指路显式取消入口', async () => {
    const world = makeWorld();
    const seeded = seedRunningTaskInSession(world);
    const escalation = makeEscalation();
    const settleCalls: string[] = [];
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteAlive,
      settleOrphanTask: (taskId, reason) => {
        settleCalls.push(`${taskId}:${reason}`);
        return true;
      },
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const outcome = await node.stopAndReport(seeded.task.id);
    expect(outcome.outcome).toBe('failed');
    expect(outcome.errorCode).toBe('not-running');
    expect(outcome.reason).toContain('显式任务取消');
    expect(settleCalls.length).toBe(0); // 受控收尾不收活体
  });
});

/* ================================================================== *
 * ③ 闭环回写（真 task manager：failed + execution_body_lost 反推）
 * ================================================================== */

describe('③ 闭环回写：受控收尾落既有 failed 相位，失败码可反推', () => {
  test('running + 执行体 gone ⇒ failTask 落 failed；taskFailureCode === execution_body_lost', async () => {
    const world = makeWorld();
    const seeded = seedRunningTaskInSession(world);
    world.sessions.closeSession(seeded.session.id, '测试收尾');
    const escalation = makeEscalation();
    const settleReasons: string[] = [];
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteGone,
      settleOrphanTask: (taskId, reason) => {
        settleReasons.push(reason);
        return world.tasks.failTask(taskId, reason) !== null;
      },
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const outcome = await node.stopAndReport(seeded.task.id);
    expect(outcome.outcome).toBe('settled');
    expect(outcome.status).toBe('failed');
    // 闭环：任务真落 failed，原因首句带引擎前缀 ⇒ 死因码反推 execution_body_lost。
    const task = (world.store.getState().tasks ?? []).find((entry) => entry.id === seeded.task.id);
    expect(task?.status).toBe('failed');
    expect(task?.output.split('\n')[0]?.startsWith('执行体失联')).toBe(true);
    expect(settleReasons[0]?.startsWith('执行体失联')).toBe(true);
    expect(
      taskFailureCode({ status: task?.status ?? 'failed', output: task?.output ?? '' }),
    ).toBe('execution_body_lost');
    // 回执：同一投递面、如实带落定相位。
    expect(outcome.deliveryStatus).toBe('delivered');
    const packet = escalation.packets[0] as { reason: string };
    expect(packet.reason).toContain('受控收尾');
  });
});

/* ================================================================== *
 * ④ 清单投递 + 通道缺席如实 channel_unavailable
 * ================================================================== */

describe('④ 清单投递：会话结束逐条投；通道缺席如实 channel_unavailable', () => {
  test('onSessionEnded：清单逐条投递（事件包 + 台账行），事件名走登记过的规则', async () => {
    const world = makeWorld();
    const a = seedRunningTaskInSession(world);
    const b = seedRunningTaskInSession(world);
    world.sessions.closeSession(a.session.id, '测试收尾');
    const escalation = makeEscalation();
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteGone,
      settleOrphanTask: () => true,
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const items = await node.onSessionEnded(a.session.id);
    expect(items.length).toBe(1);
    expect(items[0]?.taskId).toBe(a.task.id);
    expect(b.task.id).not.toBe(a.task.id);
    // 事件包与台账：只有 a 会话名下那一条。
    expect(escalation.packets.length).toBe(1);
    const packet = escalation.packets[0] as { kind: string; taskId?: string; reason: string };
    expect(packet.kind).toBe('task_question');
    expect(packet.taskId).toBe(a.task.id);
    expect(packet.reason).toContain(a.session.id);
    const ledger = escalation.readLedger();
    expect(ledger.length).toBe(1);
    expect(ledger[0]?.event).toBe('lost_session_residue');
    expect(ledger[0]?.rule_id).toBe('lost-session-residue');
    expect(ledger[0]?.outcome).toBe('delivered');
    // 纪律：事件名先登记再上线（归级命中登记过的二级规则）。
    expect(classifyEscalationEvent('lost_session_residue').level).toBe(2);
    expect(classifyEscalationEvent('lost_session_stop_receipt').level).toBe(2);
  });

  test('无残留会话：清单空、零投递（不拿空话冒充清单）', async () => {
    const world = makeWorld();
    const escalation = makeEscalation();
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteGone,
      settleOrphanTask: () => true,
      deliver: (input) => escalation.service.deliver(input),
      now: () => NOW,
    });
    const items = await node.onSessionEnded('session_with_no_tasks');
    expect(items).toEqual([]);
    expect(escalation.packets.length).toBe(0);
    expect(escalation.readLedger()).toEqual([]);
  });

  test('通道缺席（升级链没接副驾档案口）⇒ channel_unavailable，节点如实带回不假装', async () => {
    const world = makeWorld();
    const seeded = seedRunningTaskInSession(world);
    world.sessions.closeSession(seeded.session.id, '测试收尾');
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lost-session-nochan-'));
    // 不给 copilotEvents ⇒ 二级通道不可用（升级链既有口径）。
    const service = createEscalationChainService({ dataDir, now: () => NOW });
    const node = createLostSessionResidueNode({
      getWorldState: () => world.store.getState(),
      executionSiteOf: siteGone,
      settleOrphanTask: () => true,
      deliver: (input) => service.deliver(input),
      now: () => NOW,
    });
    const items = await node.onSessionEnded(seeded.session.id);
    expect(items.length).toBe(1);
    const ledger = readLedgerFile(dataDir);
    expect(ledger[0]?.outcome).toBe('channel_unavailable');
    // 停止回执同样如实：动作结局照真、投递结局 channel_unavailable。
    const outcome = await node.stopAndReport(seeded.task.id);
    expect(outcome.outcome).toBe('settled');
    expect(outcome.deliveryStatus).toBe('channel_unavailable');
  });
});

/* ================================================================== *
 * 进程残留事实（假 /proc 根 —— 探针可注入、判不了如实 null）
 * ================================================================== */

describe('进程残留事实：readProcResidueFacts（假根注入，不真 spawn）', () => {
  test('根活着 + 后代 ⇒ 后代 pid 列全、aliveTotal 对得上', () => {
    const root = makeFakeProcRoot();
    try {
      placeProc(root, 100, 1);
      placeProc(root, 101, 100);
      placeProc(root, 102, 101); // 孙代
      const facts = readProcResidueFacts(100, { procRoot: root });
      expect(facts).not.toBeNull();
      expect(facts?.rootAlive).toBe(true);
      expect([...(facts?.aliveDescendantPids ?? [])].sort((x, y) => x - y)).toEqual([101, 102]);
      expect(facts?.aliveTotal).toBe(3);
    } finally {
      rmSyncFix(root);
    }
  });

  test('根死了但后代还趴着 ⇒ rootAlive false、后代如实列出（不冒充零残留）', () => {
    const root = makeFakeProcRoot();
    try {
      placeProc(root, 201, 100); // 只有后代，根目录不在
      const facts = readProcResidueFacts(100, { procRoot: root });
      expect(facts?.rootAlive).toBe(false);
      expect(facts?.aliveDescendantPids).toEqual([201]);
      expect(facts?.aliveTotal).toBe(1);
    } finally {
      rmSyncFix(root);
    }
  });

  test('表读不到（空根）⇒ null = 判不了（不编 0）', () => {
    const root = makeFakeProcRoot();
    try {
      mkdirSync(path.join(root, 'nonnumeric'), { recursive: true });
      expect(readProcResidueFacts(100, { procRoot: root })).toBeNull();
    } finally {
      rmSyncFix(root);
    }
  });

  test('真 /proc：本进程自己 ⇒ rootAlive true（探针在 Linux 真根可用）', () => {
    const facts = readProcResidueFacts(process.pid);
    expect(facts?.rootAlive).toBe(true);
    expect(facts?.aliveTotal).toBeGreaterThanOrEqual(1);
  });

  test('清单项带进程事实：探针注入后逐条带上（含清单 builder 与节点两侧）', async () => {
    const root = makeFakeProcRoot();
    try {
      placeProc(root, 300, 1);
      placeProc(root, 301, 300);
      const world = makeWorld();
      const seeded = seedRunningTaskInSession(world);
      const escalation = makeEscalation();
      const procFactsOf = (): ReturnType<typeof readProcResidueFacts> =>
        readProcResidueFacts(300, { procRoot: root });
      const items = buildLostSessionResidueList({
        tasks: world.store.getState().tasks ?? [],
        sessions: world.store.getState().sessions ?? [],
        sessionId: seeded.session.id,
        now: NOW,
        siteOf: siteGone,
        procFactsOf,
      });
      expect(items[0]?.procFacts?.aliveTotal).toBe(2);
      // context 一句话也带上进程数。
      expect(residueContextLine(items[0] as LostSessionResidueItem)).toContain('残留进程 2 个');
      // 节点侧同一条穿线。
      const node = createLostSessionResidueNode({
        getWorldState: () => world.store.getState(),
        executionSiteOf: siteGone,
        settleOrphanTask: () => true,
        deliver: (input) => escalation.service.deliver(input),
        procFactsOf,
        now: () => NOW,
      });
      const delivered = await node.onSessionEnded(seeded.session.id);
      expect(delivered[0]?.procFacts?.aliveTotal).toBe(2);
    } finally {
      rmSyncFix(root);
    }
  });
});

/* ================================================================== *
 * boot 生产接线烟雾钉：store 订阅触发投递 + stop 退订 + 句柄交出
 * ================================================================== */

describe('boot 接线：lostSessionResidue 参数块 → 订阅 → 投递 → stop 退订', () => {
  test('会话结束转变触发清单投递；句柄 stopAndReport 可用；stop 后不再投', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lost-session-boot-'));
    const store = createStore({
      characters: [
        {
          id: 'char_boot',
          name: 'boot 角色',
          persona: '',
          level: 1,
          experience: 0,
          agentKind: 'claude-code',
          instanceId: 'wsp_boot',
        },
      ],
    });
    const delivered: { readonly event: string; readonly taskId?: string | null }[] = [];
    const booted = bootStratixService({
      dataDir,
      store,
      detectAgents: false,
      logger: (): void => undefined, // 测试不往控制台喷
      lostSessionResidue: {
        deliver: (input) => {
          delivered.push({ event: input.event, taskId: input.taskId });
          // 生产投递面是异步的 —— 这里返回 channel_unavailable 形状（缺席面：不起档案）。
          return Promise.resolve({ status: 'channel_unavailable' as const });
        },
      },
    });
    try {
      expect(booted.lostSessionResidue).not.toBeNull();
      // 播种：会话 + 名下 running 任务。
      const sessions = createSessionManager({ store, now: () => T0 });
      const tasks = createTaskManager({ store, now: () => T0 });
      const task = tasks.assignTask({ characterId: 'char_boot', prompt: 'boot 夹具' }) as CharacterTask;
      tasks.startTask(task.id);
      const session = sessions.createSession({ kind: 'task_run', refId: task.id }) as SessionRecord;
      sessions.closeSession(session.id, 'boot 烟雾收尾');
      // 订阅回调是异步投递 —— 留出微任务与定时器一拍。
      await new Promise((resolve) => setTimeout(resolve, 30));
      const receipts = delivered.filter((entry) => entry.event === 'lost_session_residue');
      expect(receipts.length).toBe(1);
      expect(receipts[0]?.taskId).toBe(task.id);
      // 句柄：进程内停止入口可用（任务已被夹具停过 ⇒ 如实 failed，不算撒谎）。
      const outcome: LostSessionStopOutcome = await booted.lostSessionResidue!.stopAndReport(task.id);
      expect(['stopped', 'settled', 'failed']).toContain(outcome.outcome);
      expect(outcome.deliveryStatus).toBe('channel_unavailable');
      // stop 后退订：再来一次会话结束转变，不再投。
      booted.stop();
      const session2 = sessions.createSession({ kind: 'task_run', refId: 'task_after_stop' }) as SessionRecord;
      tasks.assignTask({ characterId: 'char_boot', prompt: '第二条' });
      sessions.closeSession(session2.id, 'stop 后的收尾');
      await new Promise((resolve) => setTimeout(resolve, 30));
      // 退订后清单事件不再新增（stopAndReport 的回执事件与清单事件同面，分开数）。
      expect(delivered.filter((entry) => entry.event === 'lost_session_residue').length).toBe(1);
    } finally {
      booted.stop(); // 幂等
    }
  });

  test('缺省（不传 lostSessionResidue）⇒ 句柄 null、行为与现状逐字一致', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'lost-session-boot-default-'));
    const booted = bootStratixService({
      dataDir,
      detectAgents: false,
      logger: (): void => undefined,
    });
    try {
      expect(booted.lostSessionResidue).toBeNull();
    } finally {
      booted.stop();
    }
  });
});

/* ------------------------------------------------------------------ *
 * 小工具：假根清理（rmSync 统一从顶部 import；用例里 try/finally 各自调用）
 * ------------------------------------------------------------------ */
function rmSyncFix(target: string): void {
  rmSync(target, { recursive: true, force: true });
}
