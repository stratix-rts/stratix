/**
 * 单测：拉取式任务的唤醒票内存票台（core/task/wake-ticket.ts，SAC A1）。
 * 覆盖：签发票面 / 查票 / 一次性 / 任务提示归一 / 首选任务软预留 / 回收与上限 / secret 随机源。
 * 时钟与随机源全部注入（确定性）；随机源缺省分支单独验（真 Web Crypto 与「没有随机源就报错」）。
 */

import {
  createWakeTicketTable,
  DEFAULT_WAKE_TICKET_TTL_MS,
  MAX_WAKE_TICKET_HINTS,
  MAX_WAKE_TICKETS,
  WAKE_TICKET_HOLD_MS,
} from '../wake-ticket';

/** 可拨的时钟。 */
function clock(start = 1_000_000): { now: () => number; tick: (ms: number) => void } {
  let at = start;
  return {
    now: () => at,
    tick: (ms) => {
      at += ms;
    },
  };
}

/** 顺序号随机源：每次给出一个不重复的 secret。 */
function sequencedSecret(prefix = 'secret-'): { next: () => string; count: () => number } {
  let seq = 0;
  return {
    next: () => `${prefix}${++seq}`,
    count: () => seq,
  };
}

describe('唤醒票：签发与查票', () => {
  test('issueWakeTicket 回 { id, secret, expiresAt }：有效期缺省 10 分钟，可由 ttlMs 覆盖', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });

    const ticket = table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_1'] });
    expect(ticket).toEqual({ id: 'wt_1000000_1', secret: 'secret-1', expiresAt: 1_000_000 + DEFAULT_WAKE_TICKET_TTL_MS });
    expect(DEFAULT_WAKE_TICKET_TTL_MS).toBe(10 * 60_000);

    const short = table.issueWakeTicket({ workerId: 'worker-a', taskHints: [], ttlMs: 5_000 });
    expect(short).toEqual({ id: 'wt_1000000_2', secret: 'secret-2', expiresAt: 1_000_000 + 5_000 });
    expect(table.size).toBe(2);
  });

  test('查票按 secret：回票面（带 worker / 提示 / 期限），票面里没有 secret', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    const { secret } = table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_1', 'task_2'] });

    expect(table.peekWakeTicket(secret)).toEqual({
      id: 'wt_1000000_1',
      workerId: 'worker-a',
      taskHints: ['task_1', 'task_2'],
      issuedAt: 1_000_000,
      expiresAt: 1_000_000 + DEFAULT_WAKE_TICKET_TTL_MS,
    });
    // 票 id 不是凭据：拿 id 当 secret 查不到。
    expect(table.peekWakeTicket('wt_1000000_1')).toBeNull();
  });

  test('未知 / 空 secret 查不到；过了有效期也查不到（有效期最后一毫秒仍有效）', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    expect(table.peekWakeTicket('nope')).toBeNull();
    expect(table.peekWakeTicket('')).toBeNull();

    const { secret, expiresAt } = table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_1'] });
    time.tick(DEFAULT_WAKE_TICKET_TTL_MS - 1);
    expect(table.peekWakeTicket(secret)?.expiresAt).toBe(expiresAt);
    time.tick(1);
    expect(table.peekWakeTicket(secret)).toBeNull();
  });

  test('任务提示去空白、去重、丢空串、截到上限；顺序不变（第一条仍是首选）', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    const many = Array.from({ length: MAX_WAKE_TICKET_HINTS + 5 }, (_, index) => `task_${index}`);
    const { secret } = table.issueWakeTicket({
      workerId: 'worker-a',
      taskHints: ['  task_first  ', '', 'task_first', ...many, 'task_last'],
    });
    expect(table.peekWakeTicket(secret)?.taskHints).toEqual([
      'task_first',
      ...many.slice(0, MAX_WAKE_TICKET_HINTS - 1),
    ]);
  });
});

describe('唤醒票：一次性', () => {
  test('同一张票只能消费一次；消费后查票仍回得到（带 consumedForTaskId）—— 幂等窗口靠它', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    const { secret, id } = table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_1'] });

    expect(table.consumeWakeTicket(secret, 'task_1')).toBe(true);
    expect(table.consumeWakeTicket(secret, 'task_2')).toBe(false);
    expect(table.peekWakeTicket(secret)).toEqual({
      id,
      workerId: 'worker-a',
      taskHints: ['task_1'],
      issuedAt: 1_000_000,
      expiresAt: 1_000_000 + DEFAULT_WAKE_TICKET_TTL_MS,
      consumedForTaskId: 'task_1',
    });
  });

  test('未知 / 已过期的票消费不了', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    expect(table.consumeWakeTicket('nope', 'task_1')).toBe(false);
    const { secret } = table.issueWakeTicket({ workerId: 'worker-a', taskHints: [], ttlMs: 1_000 });
    time.tick(1_000);
    expect(table.consumeWakeTicket(secret, 'task_1')).toBe(false);
  });
});

describe('唤醒票：首选任务软预留（DESIGN §9.4）', () => {
  test('票面第一条提示被占 90 秒：heldFor = 持票人，holdUntil = 签发 + 90 秒', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_first', 'task_backup'] });
    expect(WAKE_TICKET_HOLD_MS).toBe(90_000);

    expect(table.listWakeTicketHolds().get('task_first')).toEqual({
      taskId: 'task_first',
      heldFor: 'worker-a',
      holdUntil: 1_000_000 + WAKE_TICKET_HOLD_MS,
    });
    expect(table.listWakeTicketHolds().has('task_backup')).toBe(false); // 备选不占

    time.tick(WAKE_TICKET_HOLD_MS - 1);
    expect(table.listWakeTicketHolds().has('task_first')).toBe(true);
    time.tick(1);
    expect(table.listWakeTicketHolds().size).toBe(0); // 到点自动失效
  });

  test('票的有效期比 90 秒短 ⇒ 软预留随票到期（不留一条没人能用的占位）', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_first'], ttlMs: 30_000 });
    expect(table.listWakeTicketHolds().get('task_first')?.holdUntil).toBe(1_000_000 + 30_000);
  });

  test('票被消费（持票人已领走任务）⇒ 它的软预留释放；没带提示的票不占任何任务', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    const { secret } = table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_first', 'task_backup'] });
    table.issueWakeTicket({ workerId: 'worker-b', taskHints: [] });
    expect(table.listWakeTicketHolds().size).toBe(1);

    expect(table.consumeWakeTicket(secret, 'task_backup')).toBe(true);
    expect(table.listWakeTicketHolds().size).toBe(0);
  });

  test('同一条任务被两张票点作首选 ⇒ 先签发的那张说了算', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    table.issueWakeTicket({ workerId: 'worker-a', taskHints: ['task_1'] });
    time.tick(1_000);
    table.issueWakeTicket({ workerId: 'worker-b', taskHints: ['task_1'] });
    expect(table.listWakeTicketHolds().get('task_1')?.heldFor).toBe('worker-a');
  });
});

describe('唤醒票：回收与上限', () => {
  test('sweep 清掉过期票（在册数下降），未过期的留着', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    table.issueWakeTicket({ workerId: 'worker-a', taskHints: [], ttlMs: 1_000 });
    table.issueWakeTicket({ workerId: 'worker-a', taskHints: [], ttlMs: 60_000 });
    expect(table.size).toBe(2);

    time.tick(1_000);
    expect(table.sweep()).toBe(1);
    expect(table.sweep()).toBe(1);
  });

  test('票台有上限：满了先清过期票，清完还满 ⇒ 最老的票让位，在册数永不越界', () => {
    const time = clock();
    const secrets = sequencedSecret();
    const table = createWakeTicketTable({ now: time.now, createSecret: secrets.next });
    const issued: string[] = [];
    for (let index = 0; index < MAX_WAKE_TICKETS; index += 1) {
      issued.push(table.issueWakeTicket({ workerId: 'worker-a', taskHints: [] }).secret);
    }
    expect(table.size).toBe(MAX_WAKE_TICKETS);

    // 没有过期票可清 ⇒ 挤掉最老的一张（它的幂等窗口提前结束）。
    const overflow = table.issueWakeTicket({ workerId: 'worker-a', taskHints: [] });
    expect(table.size).toBe(MAX_WAKE_TICKETS);
    expect(table.peekWakeTicket(issued[0])).toBeNull();
    expect(table.peekWakeTicket(issued[1])).not.toBeNull();
    expect(table.peekWakeTicket(overflow.secret)).not.toBeNull();

    // 再签一张短命的：此刻仍没有过期票 ⇒ 又挤掉当前最老的一张（issued[1]）。
    const stale = table.issueWakeTicket({ workerId: 'worker-a', taskHints: [], ttlMs: 1 });
    expect(table.peekWakeTicket(issued[1])).toBeNull();
    expect(table.peekWakeTicket(issued[2])).not.toBeNull();

    // 短命票过期后再签：先清过期票，不挤未过期的。
    time.tick(1);
    table.issueWakeTicket({ workerId: 'worker-a', taskHints: [] });
    expect(table.size).toBe(MAX_WAKE_TICKETS);
    expect(table.peekWakeTicket(stale.secret)).toBeNull();
    expect(table.peekWakeTicket(issued[2])).not.toBeNull();
  });

  test('secret 为空 ⇒ 报错且不留半张票', () => {
    const time = clock();
    const table = createWakeTicketTable({ now: time.now, createSecret: () => '' });
    expect(() => table.issueWakeTicket({ workerId: 'worker-a', taskHints: [] })).toThrow('secret 不能为空');
    expect(table.size).toBe(0);
  });
});

describe('唤醒票：secret 随机源', () => {
  test('缺省用 Web Crypto：64 位十六进制，两张票的 secret 互不相同', () => {
    const table = createWakeTicketTable({ now: () => 1 });
    const first = table.issueWakeTicket({ workerId: 'worker-a', taskHints: [] });
    const second = table.issueWakeTicket({ workerId: 'worker-a', taskHints: [] });
    expect(first.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(second.secret).toMatch(/^[0-9a-f]{64}$/);
    expect(first.secret).not.toBe(second.secret);
    // id 不是 secret：票 id 可预测，凭据不可预测。
    expect(first.secret).not.toContain(first.id);
  });

  test('没有密码学随机源 ⇒ 签发报错，不降级到可预测的随机数', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    // 一张票台在缺省随机源上只认 globalThis.crypto；把它摘掉即「没有随机源」。
    // 先在摘掉之前建票台（建表本身不取随机数），再摘掉，确认取随机数发生在签发那一刻。
    const table = createWakeTicketTable({ now: () => 1 });
    try {
      Object.defineProperty(globalThis, 'crypto', { configurable: true, writable: true, value: undefined });
      expect(() => table.issueWakeTicket({ workerId: 'worker-a', taskHints: [] })).toThrow(
        '唤醒票签发缺少密码学随机源'
      );
    } finally {
      if (original) Object.defineProperty(globalThis, 'crypto', original);
      else delete (globalThis as { crypto?: unknown }).crypto;
    }
  });
});
