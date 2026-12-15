/**
 * 文件职责：分级投递服务（service/escalation-chain.ts，task_1797343942365_15 · R3）的聚焦单测 ——
 *   ① 归级规则表：验收四样例（ABI 失配⇒一级 / 白名单漏项⇒二级 / 发版失败⇒二级 / 数据丢失⇒三级）
 *      + 缺省档 + 归一化 + 规则表形状不变量；
 *   ② 各级投递通道：一级只记录（无外部通道）、二级走副驾事件档案（task_question 包；端口缺席 /
 *      追加失败如实报）、三级走人类通道落点（escalations/human/ 同形状 + 可选 options）；
 *   ③ 台账读写：最新在前、limit、坏行计数、缺文件空页、滚动保尾、并发串行不踩尾、台账记不上⇒failed。
 * 输入：真 fs（tmpdir）+ 假档案口（append 记录 / 可注入失败）。
 * 禁止事项：
 *   1. 不打桩 fs 层 —— 台账与落点的读写纪律（append-only / 滚动 / 落点形状）要真走文件才验得住；
 *   2. 不放宽断言凑绿 —— 失败路径（channel_unavailable / failed / 台账记不上）逐条钉住。
 */

import { mkdtemp, readFile, rm, writeFile, appendFile } from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';

import type { CopilotEventPacket } from '../../../core/needs-you/event-packet';
import {
  classifyEscalationEvent,
  createEscalationChainService,
  DEFAULT_ESCALATION_CLASSIFICATION,
  ESCALATION_CHANNEL_COPILOT_ARCHIVE,
  ESCALATION_CHANNEL_HUMAN_LANDING,
  ESCALATION_CHANNEL_SELF_HEAL_LEDGER,
  ESCALATION_CLASSIFICATION_RULES,
  ESCALATION_CHAIN_DELIVERIES_FILE_NAME,
  HUMAN_CHANNEL_DIR,
  MAX_ESCALATION_CHAIN_CONTEXT_CODE_POINTS,
  MAX_ESCALATION_CHAIN_EVENT_CODE_POINTS,
  type EscalationDeliveryLedgerLine,
  type EscalationLevel,
} from '../escalation-chain';

/** 假档案口：记录每份包；可注入追加失败。 */
function stubArchive(options: { readonly failWith?: Error } = {}) {
  const packets: CopilotEventPacket[] = [];
  return {
    packets,
    append: async (packet: CopilotEventPacket): Promise<void> => {
      if (options.failWith) throw options.failWith;
      packets.push(packet);
    },
  };
}

async function makeDataDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), `escalation-chain-${prefix}-`));
}

/** 读台账（jsonl → 对象数组；按追加序）。 */
async function readLedger(dataDir: string): Promise<Record<string, unknown>[]> {
  const raw = await readFile(path.join(dataDir, ESCALATION_CHAIN_DELIVERIES_FILE_NAME), 'utf8');
  return raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe('归级规则表（验收四样例必须覆盖）', () => {
  test('ABI 失配 ⇒ 一级（规则自愈：流程内可规则自愈，归级无需人 / 副驾介入）', () => {
    const result = classifyEscalationEvent('abi_mismatch');
    expect(result.level).toBe(1);
    expect(result.ruleId).toBe('abi-mismatch');
    expect(result.rationale).toContain('自愈');
  });

  test('白名单漏项 ⇒ 二级（需判断升级副驾）', () => {
    const result = classifyEscalationEvent('whitelist_missing');
    expect(result.level).toBe(2);
    expect(result.ruleId).toBe('whitelist-gap');
    expect(result.rationale).toContain('副驾');
  });

  test('发版失败 ⇒ 二级（需判断升级副驾）', () => {
    const result = classifyEscalationEvent('release_failed');
    expect(result.level).toBe(2);
    expect(result.ruleId).toBe('release-failure');
    expect(result.rationale).toContain('副驾');
  });

  test('数据丢失 ⇒ 三级（产品级严重直报人类）', () => {
    const result = classifyEscalationEvent('data_loss');
    expect(result.level).toBe(3);
    expect(result.ruleId).toBe('data-loss');
    expect(result.rationale).toContain('人类');
  });

  test('自愈动作失败 ⇒ 二级（规则路径用尽，接下来要判断）', () => {
    expect(classifyEscalationEvent('self_heal_failed').level).toBe(2);
  });

  test('未登记事件缺省升二级（不猜自愈、不打扰人）', () => {
    const result = classifyEscalationEvent('some_unregistered_event');
    expect(result.level).toBe(2);
    expect(result.ruleId).toBe(DEFAULT_ESCALATION_CLASSIFICATION.ruleId);
    expect(result.rationale).toBe(DEFAULT_ESCALATION_CLASSIFICATION.rationale);
  });

  test('归一化：大小写与首尾空白不影响查表（匹配仍精确，不模糊）', () => {
    expect(classifyEscalationEvent('  ABI_MISMATCH\n').level).toBe(1);
    expect(classifyEscalationEvent('Data_Loss').level).toBe(3);
    // 前缀相似不算命中（精确匹配）：
    expect(classifyEscalationEvent('abi_mismatch_extra').ruleId).toBe(DEFAULT_ESCALATION_CLASSIFICATION.ruleId);
  });

  test('规则表形状不变量：级合法、依据非空、事件号全局唯一、规则号唯一', () => {
    const seenEvents = new Set<string>();
    const seenIds = new Set<string>();
    for (const rule of ESCALATION_CLASSIFICATION_RULES) {
      const level: EscalationLevel = rule.level;
      expect([1, 2, 3]).toContain(level);
      expect(rule.rationale.trim().length).toBeGreaterThan(0);
      expect(rule.id.trim().length).toBeGreaterThan(0);
      expect(seenIds.has(rule.id)).toBe(false);
      seenIds.add(rule.id);
      expect(rule.events.length).toBeGreaterThan(0);
      for (const event of rule.events) {
        expect(event).toBe(event.trim().toLowerCase());
        expect(seenEvents.has(event)).toBe(false);
        seenEvents.add(event);
      }
    }
  });
});

describe('一级投递（规则自愈 = 自愈动作记录，无外部通道）', () => {
  test('投递 = 记录：回执 recorded + 台账行落全（谁 / 何时 / 哪级 / 投到哪 / 结果 + 自愈动作）', async () => {
    const dataDir = await makeDataDir('l1');
    try {
      const archive = stubArchive();
      const service = createEscalationChainService({ dataDir, copilotEvents: archive, now: () => 1700000000000 });
      const receipt = await service.deliver({
        event: 'abi_mismatch',
        by: 'qimo',
        taskId: 'task_1',
        selfHeal: { action: 'base_ref_reanchor', outcome: 'applied', detail: '显式 --base-ref 重立工作区' },
      });
      expect(receipt.status).toBe('recorded');
      expect(receipt.level).toBe(1);
      expect(receipt.ruleId).toBe('abi-mismatch');
      expect(receipt.channels).toEqual([ESCALATION_CHANNEL_SELF_HEAL_LEDGER]);
      expect(receipt.deliveredTo).toBe(ESCALATION_CHAIN_DELIVERIES_FILE_NAME);
      expect(receipt.at).toBe(1700000000000);

      // 一级不开外部通道：档案零追加。
      expect(archive.packets).toHaveLength(0);

      const lines = await readLedger(dataDir);
      expect(lines).toHaveLength(1);
      const line = lines[0] as unknown as EscalationDeliveryLedgerLine;
      expect(line.kind).toBe('escalation_delivery');
      expect(line.by).toBe('qimo');
      expect(line.level).toBe(1);
      expect(line.event).toBe('abi_mismatch');
      expect(line.task_id).toBe('task_1');
      expect(line.outcome).toBe('recorded');
      expect(line.channels).toEqual([ESCALATION_CHANNEL_SELF_HEAL_LEDGER]);
      expect(line.self_heal).toEqual({ action: 'base_ref_reanchor', outcome: 'applied', detail: '显式 --base-ref 重立工作区' });
      // 可选键缺省不出现：没给 context / options 就没有键。
      expect('context' in line).toBe(false);
      expect('options' in line).toBe(false);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('不带自愈动作明细也如实记录（detail 说清「只记录」，不编造动作）', async () => {
    const dataDir = await makeDataDir('l1-plain');
    try {
      const service = createEscalationChainService({ dataDir, now: () => 1 });
      const receipt = await service.deliver({ event: 'abi_mismatch', by: 'qimo' });
      expect(receipt.status).toBe('recorded');
      const lines = await readLedger(dataDir);
      const line = lines[0] as unknown as EscalationDeliveryLedgerLine;
      expect('self_heal' in line).toBe(false);
      expect(line.detail).toContain('只记录');
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('二级投递（question 通道 + 飞书私聊 = 副驾事件档案追加 task_question 包）', () => {
  test('投递成功：档案收到一份 task_question 包（问题原文 / 任务号 / 时刻都带对），台账 outcome=delivered', async () => {
    const dataDir = await makeDataDir('l2');
    try {
      const archive = stubArchive();
      const service = createEscalationChainService({ dataDir, copilotEvents: archive, now: () => 1700000001111 });
      const receipt = await service.deliver({
        event: 'release_failed',
        by: 'qimo',
        taskId: 'task_42',
        context: '发版核对不一致：期望 abc1234，实到 def5678',
      });
      expect(receipt.status).toBe('delivered');
      expect(receipt.level).toBe(2);
      expect(receipt.channels).toEqual([ESCALATION_CHANNEL_COPILOT_ARCHIVE]);
      expect(receipt.deliveredTo).toBe('copilot-events.jsonl');

      expect(archive.packets).toHaveLength(1);
      const packet = archive.packets[0];
      expect(packet.kind).toBe('task_question');
      expect(packet.taskId).toBe('task_42');
      expect(packet.context.question).toBe('发版核对不一致：期望 abc1234，实到 def5678');
      expect(packet.reason).toBe('发版核对不一致：期望 abc1234，实到 def5678');
      expect(packet.title).toContain('release_failed');
      expect(packet.createdAt).toBe(1700000001111);

      const lines = await readLedger(dataDir);
      const line = lines[0] as unknown as EscalationDeliveryLedgerLine;
      expect(line.outcome).toBe('delivered');
      expect(line.level).toBe(2);
      expect(line.delivered_to).toBe('copilot-events.jsonl');
      expect(line.context).toBe('发版核对不一致：期望 abc1234，实到 def5678');
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('没给 context：问题原文 = 归级依据（规则表的人话句），不编造死因', async () => {
    const dataDir = await makeDataDir('l2-nocontext');
    try {
      const archive = stubArchive();
      const service = createEscalationChainService({ dataDir, copilotEvents: archive, now: () => 2 });
      await service.deliver({ event: 'whitelist_missing', by: 'qimo' });
      const packet = archive.packets[0];
      const rationale = classifyEscalationEvent('whitelist_missing').rationale;
      expect(packet.context.question).toBe(rationale);
      expect(packet.reason).toBe(rationale);
      // 没给任务号 ⇒ 包里不带 taskId 键（可选键缺省不出现）。
      expect('taskId' in packet).toBe(false);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('档案口未接 ⇒ channel_unavailable（如实报，不假装投出去），台账照实落', async () => {
    const dataDir = await makeDataDir('l2-noport');
    try {
      const service = createEscalationChainService({ dataDir, now: () => 3 });
      const receipt = await service.deliver({ event: 'release_failed', by: 'qimo' });
      expect(receipt.status).toBe('channel_unavailable');
      expect(receipt.channels).toEqual([]);
      expect(receipt.deliveredTo).toBeNull();
      expect(receipt.detail).toContain('副驾事件档案口未接');

      const lines = await readLedger(dataDir);
      const line = lines[0] as unknown as EscalationDeliveryLedgerLine;
      expect(line.outcome).toBe('channel_unavailable');
      expect(line.detail).toContain('副驾事件档案口未接');
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('档案追加失败 ⇒ failed（死因带进回执与台账，不静默吞）', async () => {
    const dataDir = await makeDataDir('l2-fail');
    try {
      const archive = stubArchive({ failWith: new Error('disk on fire') });
      const service = createEscalationChainService({ dataDir, copilotEvents: archive, now: () => 4 });
      const receipt = await service.deliver({ event: 'release_failed', by: 'qimo' });
      expect(receipt.status).toBe('failed');
      expect(receipt.detail).toContain('disk on fire');

      const lines = await readLedger(dataDir);
      const line = lines[0] as unknown as EscalationDeliveryLedgerLine;
      expect(line.outcome).toBe('failed');
      expect(line.detail).toContain('disk on fire');
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('三级投递（直报人类 = 既有落点面 escalations/human/，与 R2 落点同形状 + 可选 options）', () => {
  test('投递成功：落点文件落盘（行形状与 escalate_report 台账行一致），附最小事实与可选项', async () => {
    const dataDir = await makeDataDir('l3');
    try {
      const service = createEscalationChainService({ dataDir, now: () => 1700000002222 });
      const receipt = await service.deliver({
        event: 'data_loss',
        by: 'qimo',
        taskId: 'task_7',
        context: '任务台账损坏且备份不可用',
        options: ['人工介入修复', '从备份回滚'],
      });
      expect(receipt.status).toBe('delivered');
      expect(receipt.level).toBe(3);
      expect(receipt.channels).toEqual([ESCALATION_CHANNEL_HUMAN_LANDING]);
      expect(receipt.deliveredTo).toBe(path.join(HUMAN_CHANNEL_DIR, '1700000002222-data_loss.jsonl'));

      const landingRaw = await readFile(path.join(dataDir, receipt.deliveredTo as string), 'utf8');
      const landing = JSON.parse(landingRaw) as Record<string, unknown>;
      // 与 escalate_report 的人类落点行同形状（kind/at/level/event/task_id/context/by/delivered_to）：
      expect(landing.kind).toBe('escalation');
      expect(landing.at).toBe(1700000002222);
      expect(landing.level).toBe('human');
      expect(landing.event).toBe('data_loss');
      expect(landing.task_id).toBe('task_7');
      expect(landing.context).toBe('任务台账损坏且备份不可用');
      expect(landing.by).toBe('qimo');
      expect(landing.delivered_to).toBe(receipt.deliveredTo);
      // 三级的「附可选项」面：
      expect(landing.options).toEqual(['人工介入修复', '从备份回滚']);

      const lines = await readLedger(dataDir);
      const line = lines[0] as unknown as EscalationDeliveryLedgerLine;
      expect(line.outcome).toBe('delivered');
      expect(line.level).toBe(3);
      expect(line.delivered_to).toBe(receipt.deliveredTo);
      expect(line.options).toEqual(['人工介入修复', '从备份回滚']);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('没给 options ⇒ 落点行不出现 options 键（不编造选项）', async () => {
    const dataDir = await makeDataDir('l3-nooptions');
    try {
      const service = createEscalationChainService({ dataDir, now: () => 5 });
      const receipt = await service.deliver({ event: 'data_loss', by: 'qimo' });
      const landingRaw = await readFile(path.join(dataDir, receipt.deliveredTo as string), 'utf8');
      const landing = JSON.parse(landingRaw) as Record<string, unknown>;
      expect('options' in landing).toBe(false);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('落点写不进去 ⇒ failed（现场如实报，不清洗不重试）', async () => {
    const dataDir = await makeDataDir('l3-fail');
    try {
      // 占住 escalations 这个名字为一个普通文件 ⇒ mkdir(recursive) 必炸（ENOTDIR）。
      await writeFile(path.join(dataDir, 'escalations'), 'blocked', 'utf8');
      const service = createEscalationChainService({ dataDir, now: () => 6 });
      const receipt = await service.deliver({ event: 'data_loss', by: 'qimo' });
      expect(receipt.status).toBe('failed');
      expect(receipt.detail).toContain('人类通道落点写入失败');

      const lines = await readLedger(dataDir);
      const line = lines[0] as unknown as EscalationDeliveryLedgerLine;
      expect(line.outcome).toBe('failed');
      expect(line.detail).toContain('人类通道落点写入失败');
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe('投递台账（审计记录：每级每次投递都落，读口可查）', () => {
  test('三级各投一次 ⇒ 台账三行，读口最新在前、limit 生效', async () => {
    const dataDir = await makeDataDir('ledger-order');
    try {
      const archive = stubArchive();
      const service = createEscalationChainService({ dataDir, copilotEvents: archive, now: (() => {
        let tick = 100;
        return () => ++tick;
      })() });
      await service.deliver({ event: 'abi_mismatch', by: 'a' });
      await service.deliver({ event: 'release_failed', by: 'b' });
      await service.deliver({ event: 'data_loss', by: 'c' });

      const page = await service.listDeliveries();
      expect(page.deliveries).toHaveLength(3);
      // 最新在前：第三笔（data_loss）在最前。
      expect(page.deliveries.map((item) => item.event)).toEqual(['data_loss', 'release_failed', 'abi_mismatch']);
      expect(page.skipped).toBe(0);
      expect(page.limit).toBe(50);

      const capped = await service.listDeliveries({ limit: 2 });
      expect(capped.deliveries).toHaveLength(2);
      expect(capped.deliveries.map((item) => item.event)).toEqual(['data_loss', 'release_failed']);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('缺文件 = 空页（不冒充有数据，也不报错）', async () => {
    const dataDir = await makeDataDir('ledger-empty');
    try {
      const service = createEscalationChainService({ dataDir });
      const page = await service.listDeliveries();
      expect(page.deliveries).toEqual([]);
      expect(page.skipped).toBe(0);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('坏行如实计数（skipped），不拿脏台账冒充干净', async () => {
    const dataDir = await makeDataDir('ledger-badline');
    try {
      const service = createEscalationChainService({ dataDir, now: () => 7 });
      await service.deliver({ event: 'abi_mismatch', by: 'a' });
      // 手工塞两行脏数据（一行非 JSON、一行是 JSON 数组）。
      await appendFile(path.join(dataDir, ESCALATION_CHAIN_DELIVERIES_FILE_NAME), 'not-json\n[1,2]\n', 'utf8');
      const page = await service.listDeliveries();
      expect(page.deliveries).toHaveLength(1);
      expect(page.skipped).toBe(2);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('滚动保尾：超过上限丢最旧、保最新（与编排审计同款纪律）', async () => {
    const dataDir = await makeDataDir('ledger-roll');
    try {
      const service = createEscalationChainService({ dataDir, now: (() => {
        let tick = 0;
        return () => ++tick;
      })(), maxLedgerLines: 5 });
      for (let index = 0; index < 7; index += 1) {
        await service.deliver({ event: 'abi_mismatch', by: `by-${index}` });
      }
      const lines = await readLedger(dataDir);
      expect(lines).toHaveLength(5);
      // 保尾：最旧两行（by-0 / by-1）被丢掉，最新一行还在。
      expect(lines.map((item) => item.by)).toEqual(['by-2', 'by-3', 'by-4', 'by-5', 'by-6']);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('并发投递串行化：三笔同时投 ⇒ 台账三行不踩尾', async () => {
    const dataDir = await makeDataDir('ledger-concurrent');
    try {
      const archive = stubArchive();
      const service = createEscalationChainService({ dataDir, copilotEvents: archive, now: (() => {
        let tick = 0;
        return () => ++tick;
      })() });
      await Promise.all([
        service.deliver({ event: 'abi_mismatch', by: 'a' }),
        service.deliver({ event: 'whitelist_missing', by: 'b' }),
        service.deliver({ event: 'data_loss', by: 'c' }),
      ]);
      const lines = await readLedger(dataDir);
      expect(lines).toHaveLength(3);
      expect(new Set(lines.map((item) => item.by))).toEqual(new Set(['a', 'b', 'c']));
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('台账记不上 ⇒ 回执 failed（没落账就不算投出去；投递面结局写进死因）', async () => {
    // dataDir 指到一个普通文件下面 ⇒ 台账写必炸（ENOTDIR）。
    const dir = await makeDataDir('ledger-unwritable');
    try {
      const blocker = path.join(dir, 'blocker');
      await writeFile(blocker, 'x', 'utf8');
      const service = createEscalationChainService({ dataDir: path.join(blocker, 'sub'), now: () => 8 });
      const receipt = await service.deliver({ event: 'abi_mismatch', by: 'a' });
      expect(receipt.status).toBe('failed');
      expect(receipt.detail).toContain('投递台账记不上');
      expect(receipt.channels).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('投递口输入校验（端口边缘一次校验完）', () => {
  test('event 空白 / 超长 ⇒ 拒（不截断混过去）', async () => {
    const dataDir = await makeDataDir('validate');
    try {
      const service = createEscalationChainService({ dataDir });
      await expect(service.deliver({ event: '   ', by: 'a' })).rejects.toThrow(/event 不能为空/);
      await expect(service.deliver({ event: 'x'.repeat(MAX_ESCALATION_CHAIN_EVENT_CODE_POINTS + 1), by: 'a' }))
        .rejects.toThrow(/event 超过/);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('by 空白 ⇒ 拒（台账要留「谁」）', async () => {
    const dataDir = await makeDataDir('validate-by');
    try {
      const service = createEscalationChainService({ dataDir });
      await expect(service.deliver({ event: 'abi_mismatch', by: '  ' })).rejects.toThrow(/by 不能为空/);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('context 超长 ⇒ 拒（与 escalate_report 同口径，逐字落台账不截断）', async () => {
    const dataDir = await makeDataDir('validate-context');
    try {
      const service = createEscalationChainService({ dataDir });
      await expect(service.deliver({
        event: 'abi_mismatch',
        by: 'a',
        context: '死'.repeat(MAX_ESCALATION_CHAIN_CONTEXT_CODE_POINTS + 1),
      })).rejects.toThrow(/context 超过/);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  test('selfHeal.action 空白 ⇒ 拒（记不了「谁干了什么」的记录不如不记）', async () => {
    const dataDir = await makeDataDir('validate-selfheal');
    try {
      const service = createEscalationChainService({ dataDir });
      await expect(service.deliver({ event: 'abi_mismatch', by: 'a', selfHeal: { action: ' ' } }))
        .rejects.toThrow(/selfHeal.action 不能为空/);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});