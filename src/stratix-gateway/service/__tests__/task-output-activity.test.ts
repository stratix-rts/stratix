/**
 * 文件职责：**输出活动台账**的契约（@since task_1797857393388_25 · mission_1797857356161_36）。
 *
 * 为什么有这扇门：m33-R2 实证 —— CC 上游慢调用期间信封输出尾部冻结约 38 分钟、worker CPU 仅 0:17，
 *   而 `idle_timeout_ms=900000`（15min）**从未触发**（②级探活被 `api-request` 这类会话事件喂活 ⇒
 *   看门狗只顺延），最后靠 45 分钟**墙钟**判死。派单方当时**机器读不到**「这条任务多久没产出」。
 *   本台账把「最近一次被观测到还在产出」的时刻显式化 —— 它是派单方读面的唯一事实源。
 *
 * 钉的四件事（= 交付合同 AC2）：
 *   ① observe **只记** running + 非空 output；终态记录与空 output **不记**；
 *   ② LRU **有界淘汰**（超上限丢最久没观测到的那条）；
 *   ③ 时钟**可注入**（options.now）—— 不靠 Date.now 的毫秒精度碰运气；
 *   ④ **输出冻结可见**：观测一次后时钟前进，读数**不动** ⇒ 冻结时长 = now − last_output_at 可算。
 *
 * 夹具：纯内存台账（零 IO、零 mock）—— 被测对象就是本模块的公开面。
 * 禁止事项：不碰真库 / 不起 gateway（组合根接线另有源码级守卫钉在组合根测试里）。
 */

import {
  createTaskOutputActivityLedger,
  TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES,
} from '../task-output-activity';

/** 造一条「运行中 + 有产出」的落库快照。 */
function running(id: string, output: string): {
  readonly id: string;
  readonly status: string;
  readonly output: string;
} {
  return { id, status: 'running', output };
}

describe('输出活动台账 · 观测口径（task_1797857393388_25）', () => {
  it('① 只记 running + 非空 output；终态记录与空 output 一律不记', () => {
    let clock = 1_000;
    const ledger = createTaskOutputActivityLedger({ now: () => clock });

    // 运行中 + 有产出 ⇒ 记。
    ledger.observe(running('task_alive', '产出中'));
    expect(ledger.read('task_alive')).toEqual({ taskId: 'task_alive', lastOutputAt: 1_000 });

    // 终态（completed / failed）不是「还在产出」的证据 ⇒ 不记。
    clock = 2_000;
    ledger.observe({ id: 'task_done', status: 'completed', output: '全文' });
    ledger.observe({ id: 'task_failed', status: 'failed', output: '失败原因' });
    expect(ledger.read('task_done')).toBeNull();
    expect(ledger.read('task_failed')).toBeNull();

    // 其它相位（queued / awaiting_approval）也不是产出活动 ⇒ 不记。
    ledger.observe({ id: 'task_queued', status: 'queued', output: '排队中' });
    ledger.observe({ id: 'task_waiting', status: 'awaiting_approval', output: '待批' });
    expect(ledger.read('task_queued')).toBeNull();
    expect(ledger.read('task_waiting')).toBeNull();

    // 运行中但 output 为空（首轮还没吐字 / 产出被清空）⇒ 不是输出活动 ⇒ 不记。
    ledger.observe({ id: 'task_silent', status: 'running', output: '' });
    ledger.observe({ id: 'task_no_output', status: 'running' });
    ledger.observe({ id: 'task_null_output', status: 'running', output: null });
    expect(ledger.read('task_silent')).toBeNull();
    expect(ledger.read('task_no_output')).toBeNull();
    expect(ledger.read('task_null_output')).toBeNull();

    // 没 id ⇒ 记不下来 ⇒ 不记（也不许炸）。
    ledger.observe({ id: '', status: 'running', output: 'x' });
    expect(ledger.read('')).toBeNull();

    // 终态记录不覆盖同 id 之前记下的运行中读数（终态不是产出证据，也不是「撤销证据」）。
    clock = 3_000;
    ledger.observe({ id: 'task_alive', status: 'completed', output: '收尾全文' });
    expect(ledger.read('task_alive')).toEqual({ taskId: 'task_alive', lastOutputAt: 1_000 });
  });

  it('② LRU 有界淘汰：超上限丢最久没观测到的那条', () => {
    let clock = 10;
    const ledger = createTaskOutputActivityLedger({ now: () => (clock += 1), maxEntries: 3 });

    ledger.observe(running('t1', 'a'));
    ledger.observe(running('t2', 'b'));
    ledger.observe(running('t3', 'c'));
    expect(ledger.read('t1')).not.toBeNull();
    expect(ledger.read('t3')).not.toBeNull();

    // 第 4 条 ⇒ 超限 ⇒ 丢最久没观测到的 t1。
    ledger.observe(running('t4', 'd'));
    expect(ledger.read('t1')).toBeNull();
    expect(ledger.read('t2')).not.toBeNull();
    expect(ledger.read('t3')).not.toBeNull();
    expect(ledger.read('t4')).not.toBeNull();

    // 再观测 t2 ⇒ 它变成「最新观测」⇒ 下一轮淘汰丢的是 t3（不是 t2）。
    ledger.observe(running('t2', 'b2'));
    ledger.observe(running('t5', 'e'));
    expect(ledger.read('t2')).not.toBeNull();
    expect(ledger.read('t3')).toBeNull();
    expect(ledger.read('t4')).not.toBeNull();
    expect(ledger.read('t5')).not.toBeNull();

    // 缺省上限是常量（perf 硬约束：数据不许无限增长）。
    expect(TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES).toBe(512);
    const defaulted = createTaskOutputActivityLedger({ now: () => 1 });
    for (let index = 0; index < TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES + 5; index += 1) {
      defaulted.observe(running(`bulk_${index}`, 'x'));
    }
    expect(defaulted.read('bulk_0')).toBeNull();
    expect(defaulted.read(`bulk_${TASK_OUTPUT_ACTIVITY_LEDGER_MAX_ENTRIES + 4}`)).not.toBeNull();
  });

  it('③ 时钟可注入（options.now）—— 读数就是注入的那个时刻', () => {
    const ledger = createTaskOutputActivityLedger({ now: () => 42_000 });
    ledger.observe(running('task_clock', '产出'));
    expect(ledger.read('task_clock')).toEqual({ taskId: 'task_clock', lastOutputAt: 42_000 });

    // 两次观测 ⇒ 读数刷新到后一次的时刻（最新观测序 = 时刻序）。
    const times = [100, 200];
    let index = 0;
    const stepped = createTaskOutputActivityLedger({ now: () => times[index++] ?? 999 });
    stepped.observe(running('task_step', '一'));
    expect(stepped.read('task_step')?.lastOutputAt).toBe(100);
    stepped.observe(running('task_step', '二'));
    expect(stepped.read('task_step')?.lastOutputAt).toBe(200);
  });

  it('④ 输出冻结可见：观测一次后时钟前进，读数不动 ⇒ 冻结时长可算', () => {
    let clock = 5_000;
    const ledger = createTaskOutputActivityLedger({ now: () => clock });

    ledger.observe(running('task_frozen', '最后一点产出'));
    const frozenAt = ledger.read('task_frozen')?.lastOutputAt;
    expect(frozenAt).toBe(5_000);

    // 上游静默挂起：没有新的观测（watchdog 顺延、任务仍在跑）。
    clock = 5_000 + 38 * 60_000;
    const stillFrozen = ledger.read('task_frozen');
    expect(stillFrozen?.lastOutputAt).toBe(frozenAt);
    // 派单方拿读数与当前时刻相减 ⇒ 冻结时长（38 分钟）机器可读。
    expect(clock - (stillFrozen?.lastOutputAt ?? 0)).toBe(38 * 60_000);

    // 一旦又有产出 ⇒ 读数刷新（冻结结束）。
    ledger.observe(running('task_frozen', '又有产出了'));
    expect(ledger.read('task_frozen')?.lastOutputAt).toBe(clock);
  });
});
