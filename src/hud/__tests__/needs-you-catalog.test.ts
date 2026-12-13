/**
 * 单测：「需要你」收件箱的纯视图模型（hud/panels/needs-you-catalog.ts；编组任务 mission_1796770596007_7 的 S3b-1 切片）。
 * 覆盖：等待时长文案（未知时长不出现数字）、ready / empty / empty-degraded / error 四态、
 *   计数取全量（counts 之和）而不是 items.length、两组顺序照服务端原样不重排、形状不对不抛、渲染判重签名。
 * 纯函数、零 DOM、零 IO：这里不碰组件（组件用例在 needs-you-inbox.test.ts）。
 */

import type { NeedsYouItem, NeedsYouKind } from '../../core/needs-you';
import {
  NEEDS_YOU_AGE_UNKNOWN_LABEL,
  NEEDS_YOU_BLOCKED_KIND_LABELS,
  NEEDS_YOU_KIND_LABELS,
  NEEDS_YOU_SHAPE_ERROR_MESSAGE,
  NEEDS_YOU_STALE_AFTER_MS,
  buildNeedsYouError,
  buildNeedsYouViewModel,
  formatFreshness,
  formatNeedsYouClock,
  formatWaitingMs,
  type NeedsYouInboxData,
  type NeedsYouInboxSources,
  type NeedsYouViewModel,
} from '../panels/needs-you-catalog';

/** 本机时区 2026-12-09 08:30:00 —— 钟点断言在任何时区的机器上都稳定。 */
const T0 = new Date(2026, 11, 9, 8, 30, 0).getTime();

const ALL_AVAILABLE: NeedsYouInboxSources = {
  world_state: { status: 'available' },
  requirement_gates: { status: 'available' },
  eval_loops: { status: 'available' },
  atlas_segments: { status: 'available' },
  task_results: { status: 'available' },
};

const ZERO_COUNTS: NeedsYouInboxData['counts'] = {
  task_approval: 0,
  mission_confirm: 0,
  requirement_gate: 0,
  eval_loop: 0,
  atlas_block: 0,
  unmerged_delivery: 0,
  task_question: 0,
};

/** 一条「不知道等了多久」的待办；传了 waitingMs / ageUnknown 就变成有时长的。 */
function item(partial: Partial<NeedsYouItem> & Pick<NeedsYouItem, 'id' | 'kind'>): NeedsYouItem {
  return {
    blockedKind: 'decision',
    title: `事项 ${partial.id}`,
    since: null,
    waitingMs: null,
    ageUnknown: true,
    action: { tool: 'stratix_copilot_status', args: {} },
    detail: '说明文字',
    ...partial,
  };
}

function timed(
  id: string,
  kind: NeedsYouKind,
  waitingMs: number,
  extra: Partial<NeedsYouItem> = {},
): NeedsYouItem {
  return item({ id, kind, since: T0 - waitingMs, waitingMs, ageUnknown: false, ...extra });
}

/** 第 2 条用例的数据：三条（两条有时长、一条未知）+ counts 里第四类计 1 但 items 里没有。 */
const READY_DATA: NeedsYouInboxData = {
  generatedAt: T0,
  oldestWaitingMs: 125_000,
  items: [
    timed('task_approval:t-1', 'task_approval', 125_000, {
      blockedKind: 'approval',
      action: { tool: 'task.approve', args: { task_id: 't-1' } },
    }),
    timed('mission_confirm:m-1', 'mission_confirm', 45_000, {
      action: { tool: 'stratix_mission_confirm', args: { mission_id: 'm-1', mode: 'confirm' } },
    }),
    item({ id: 'atlas_block:a-1', kind: 'atlas_block' }),
  ],
  counts: { task_approval: 1, mission_confirm: 1, requirement_gate: 0, eval_loop: 1, atlas_block: 1, task_question: 0, unmerged_delivery: 0 },
  sources: ALL_AVAILABLE,
};

function emptyData(sources: NeedsYouInboxSources = ALL_AVAILABLE): NeedsYouInboxData {
  return { generatedAt: T0, items: [], counts: ZERO_COUNTS, oldestWaitingMs: null, sources };
}

describe('formatWaitingMs：等待时长文案', () => {
  test('合同第 1 条：null / 0 / 45 秒 / 12 分 / 2 小时 5 分 / 2 小时整 / 1 天 3 小时 / 负数，逐个断言原文', () => {
    expect(formatWaitingMs(null)).toBe('不知道等了多久');
    expect(formatWaitingMs(0)).toBe('等了 0 秒');
    expect(formatWaitingMs(45_000)).toBe('等了 45 秒');
    expect(formatWaitingMs(720_000)).toBe('等了 12 分');
    expect(formatWaitingMs(7_500_000)).toBe('等了 2 小时 5 分');
    expect(formatWaitingMs(7_200_000)).toBe('等了 2 小时');
    expect(formatWaitingMs(97_200_000)).toBe('等了 1 天 3 小时');
    expect(formatWaitingMs(-5_000)).toBe('等了 0 秒');
  });

  test('档位边界与向下取整：差 1ms 不跨档、余数一律舍去', () => {
    expect(formatWaitingMs(59_999)).toBe('等了 59 秒');
    expect(formatWaitingMs(60_000)).toBe('等了 1 分');
    expect(formatWaitingMs(3_599_999)).toBe('等了 59 分');
    expect(formatWaitingMs(3_600_000)).toBe('等了 1 小时');
    expect(formatWaitingMs(86_399_999)).toBe('等了 23 小时 59 分');
    expect(formatWaitingMs(86_400_000)).toBe('等了 1 天');
    expect(formatWaitingMs(1_000_000_000)).toBe('等了 11 天 13 小时');
  });

  test('读不到的时长（NaN / Infinity）也按未知处理：不出数字', () => {
    expect(formatWaitingMs(Number.NaN)).toBe(NEEDS_YOU_AGE_UNKNOWN_LABEL);
    expect(formatWaitingMs(Number.POSITIVE_INFINITY)).toBe('不知道等了多久');
    expect(/\d/.test(formatWaitingMs(Number.NaN))).toBe(false);
  });
});

describe('formatNeedsYouClock / formatFreshness', () => {
  test('钟点：本地时间 HH:MM:SS', () => {
    expect(formatNeedsYouClock(T0)).toBe('08:30:00');
    expect(formatNeedsYouClock(new Date(2026, 11, 9, 23, 5, 9).getTime())).toBe('23:05:09');
  });

  test('新鲜度：生成于 HH:MM:SS（N 秒前 / N 分前）；超过 60 秒算过期并加前缀', () => {
    expect(formatFreshness(T0, T0)).toEqual({ label: '生成于 08:30:00（0 秒前）', stale: false });
    expect(formatFreshness(T0, T0 + 59_999).label).toBe('生成于 08:30:00（59 秒前）');
    // 恰好 60 秒：换成分，但还不算过期（过期口径是「大于」）
    expect(formatFreshness(T0, T0 + NEEDS_YOU_STALE_AFTER_MS)).toEqual({
      label: '生成于 08:30:00（1 分前）',
      stale: false,
    });
    expect(formatFreshness(T0, T0 + NEEDS_YOU_STALE_AFTER_MS + 1)).toEqual({
      label: '数据可能过期 · 生成于 08:30:00（1 分前）',
      stale: true,
    });
    expect(formatFreshness(T0, T0 + 125_000).label).toBe('数据可能过期 · 生成于 08:30:00（2 分前）');
  });

  test('生成时刻比现在还晚（时钟回拨）：不出现负数、不算过期', () => {
    expect(formatFreshness(T0, T0 - 30_000)).toEqual({ label: '生成于 08:30:00（0 秒前）', stale: false });
  });

  test('生成时刻本身不是时间（NaN）⇒ 钟点画占位、不说多久以前、按过期算', () => {
    expect(formatFreshness(Number.NaN, T0)).toEqual({
      label: '数据可能过期 · 生成于 --:--:--（不知道多久以前）',
      stale: true,
    });
    expect(formatNeedsYouClock(Number.NaN)).toBe('--:--:--');
  });
});

describe('词表（冻结）', () => {
  test('七类事项与三种阻塞类型的文案（task_question：SAC B04 追加；unmerged_delivery：task_1797175679268_3 追加）', () => {
    expect(NEEDS_YOU_KIND_LABELS).toEqual({
      task_approval: '任务待批准',
      mission_confirm: '编组待确认',
      requirement_gate: '需求门没过',
      eval_loop: '自循环等确认',
      atlas_block: '地图段被挡',
      task_question: '任务提问待回答',
      unmerged_delivery: '未并回交付',
    });
    expect(NEEDS_YOU_BLOCKED_KIND_LABELS).toEqual({ approval: '等批准', question: '等回答', decision: '等裁决' });
  });
});

describe('buildNeedsYouViewModel：ready', () => {
  test('合同第 2 条：count 取 counts 之和、最久取自 oldestWaitingMs、两组顺序照服务端、只列非零类', () => {
    const vm = buildNeedsYouViewModel(READY_DATA, { now: T0 });

    expect(vm.state).toBe('ready');
    // items 只有 3 条，counts 之和是 4 —— 取后者
    expect(vm.count).toBe(4);
    expect(vm.headline).toBe('4 项 · 最久 等了 2 分');
    expect(vm.timed.map((entry) => entry.id)).toEqual(['task_approval:t-1', 'mission_confirm:m-1']);
    expect(vm.unknownAge.map((entry) => entry.id)).toEqual(['atlas_block:a-1']);
    expect(vm.kindCountsLine).toBe('任务待批准 1 · 编组待确认 1 · 自循环等确认 1 · 地图段被挡 1');
    // counts 之和（4）比画出来的（3）多 1：按公式如实报出有隐藏项（第 3 条另钉「没有隐藏项 ⇒ null」）
    expect(vm.truncatedLine).toBe("显示 3 / 共 4 项");
    expect(vm.sourceNotes).toEqual([]);
    expect(vm.freshness).toEqual({ generatedAt: T0, label: '生成于 08:30:00（0 秒前）', stale: false });

    expect(vm.timed[0]).toEqual({
      id: 'task_approval:t-1',
      blockedKindLabel: '等批准',
      kindLabel: '任务待批准',
      title: '事项 task_approval:t-1',
      detail: '说明文字',
      actionText: '处理：task.approve task_id=t-1',
      waitingLabel: '等了 2 分',
      ageUnknown: false,
    });
    expect(vm.timed[1]?.actionText).toBe('处理：stratix_mission_confirm mission_id=m-1 mode=confirm');
    // 没有参数的工具：不留尾随空格
    expect(vm.unknownAge[0]?.actionText).toBe('处理：stratix_copilot_status');
  });

  test('不重排：服务端给的顺序原样拆成两组（哪怕时长不是降序）', () => {
    const vm = buildNeedsYouViewModel(
      {
        ...READY_DATA,
        items: [
          item({ id: 'eval_loop:e-9', kind: 'eval_loop' }),
          timed('mission_confirm:m-1', 'mission_confirm', 45_000),
          timed('task_approval:t-1', 'task_approval', 125_000),
          item({ id: 'atlas_block:a-1', kind: 'atlas_block' }),
        ],
      },
      { now: T0 },
    );
    expect(vm.timed.map((entry) => entry.id)).toEqual(['mission_confirm:m-1', 'task_approval:t-1']);
    expect(vm.unknownAge.map((entry) => entry.id)).toEqual(['eval_loop:e-9', 'atlas_block:a-1']);
    // 4 条都画出来了：没有隐藏项 ⇒ truncatedLine 为 null
    expect(vm.truncatedLine).toBeNull();
  });

  test('合同第 3 条：有隐藏项 ⇒ truncatedLine = 显示 8 / 共 74 项', () => {
    const extra = Array.from({ length: 5 }, (_, i): NeedsYouItem => timed(`task_approval:x-${i}`, 'task_approval', 1000));
    const vm = buildNeedsYouViewModel(
      {
        ...READY_DATA,
        items: [...READY_DATA.items, ...extra],
        counts: { task_approval: 70, mission_confirm: 2, requirement_gate: 0, eval_loop: 1, atlas_block: 1, task_question: 0, unmerged_delivery: 0 },
      },
      { now: T0 },
    );
    expect(vm.count).toBe(74);
    expect(vm.timed.length + vm.unknownAge.length).toBe(8);
    expect(vm.truncatedLine).toBe('显示 8 / 共 74 项');
    expect(vm.headline).toBe('74 项 · 最久 等了 2 分');
  });

  test('等待时长按 now 走：同一份数据晚 55 秒看，有时长的条目与「最久」一起往前推，未知的仍不出数字', () => {
    const vm = buildNeedsYouViewModel(READY_DATA, { now: T0 + 55_000 });
    expect(vm.timed[0]?.waitingLabel).toBe("等了 3 分");
    expect(vm.timed[1]?.waitingLabel).toBe("等了 1 分");
    expect(vm.headline).toBe("4 项 · 最久 等了 3 分");
    expect(vm.unknownAge[0]?.waitingLabel).toBe('不知道等了多久');
  });

  test('now 早于生成时刻（时钟回拨）：等待时长不被倒扣', () => {
    const vm = buildNeedsYouViewModel(READY_DATA, { now: T0 - 60_000 });
    expect(vm.timed[0]?.waitingLabel).toBe('等了 2 分');
    expect(vm.headline).toBe('4 项 · 最久 等了 2 分');
  });

  test('oldestWaitingMs 是 null（全都不知道等了多久）⇒ 标题只写 N 项', () => {
    const vm = buildNeedsYouViewModel(
      { ...READY_DATA, oldestWaitingMs: null, items: [item({ id: 'atlas_block:a-1', kind: 'atlas_block' })] },
      { now: T0 },
    );
    expect(vm.state).toBe('ready');
    expect(vm.headline).toBe('4 项');
    expect(vm.timed).toEqual([]);
  });

  test('ready 下有读不到的数据源 ⇒ 照样列进 sourceNotes（数量可能不全，要让人看见）', () => {
    const vm = buildNeedsYouViewModel(
      {
        ...READY_DATA,
        sources: {
          ...ALL_AVAILABLE,
          atlas_segments: { status: 'not_available', reason: 'Atlas 段没有列出端口' },
        },
      },
      { now: T0 },
    );
    expect(vm.state).toBe('ready');
    expect(vm.sourceNotes).toEqual(['读不到：地图段（Atlas 段没有列出端口）']);
  });

  test('actionText：参数值一律 String()；读口没给工具名就不编一个', () => {
    const vm = buildNeedsYouViewModel(
      {
        ...READY_DATA,
        items: [
          timed('task_approval:t-1', 'task_approval', 1000, {
            action: { tool: 'task.approve', args: { task_id: 't-1', round: 3, ok: true } },
          }),
          { ...item({ id: 'atlas_block:a-1', kind: 'atlas_block' }), action: undefined } as unknown as NeedsYouItem,
        ],
      },
      { now: T0 },
    );
    expect(vm.timed[0]?.actionText).toBe('处理：task.approve task_id=t-1 round=3 ok=true');
    expect(vm.unknownAge[0]?.actionText).toBe('处理方式读不到');
  });
});

describe('buildNeedsYouViewModel：空态两种', () => {
  test('合同第 4 条（empty）：count 为 0 且四路数据源都在 ⇒ 现在没有事等你', () => {
    const vm = buildNeedsYouViewModel(emptyData(), { now: T0 });
    expect(vm.state).toBe('empty');
    expect(vm.count).toBe(0);
    expect(vm.headline).toBe('现在没有事等你');
    expect(vm.kindCountsLine).toBeNull();
    expect(vm.timed).toEqual([]);
    expect(vm.unknownAge).toEqual([]);
    expect(vm.sourceNotes).toEqual([]);
    expect(vm.truncatedLine).toBeNull();
  });

  test('合同第 4 条（empty-degraded）：有数据源读不到 ⇒ 现在没有读到任何等待项，并说明这个 0 不代表没有', () => {
    const vm = buildNeedsYouViewModel(
      emptyData({
        world_state: { status: 'available' },
        requirement_gates: { status: 'not_available', reason: '本进程没有需求门账本' },
        eval_loops: { status: 'available' },
        atlas_segments: { status: 'unavailable', reason: '读地图段超时' },
        task_results: { status: 'available' },
      }),
      { now: T0 },
    );
    expect(vm.state).toBe('empty-degraded');
    expect(vm.count).toBe(0);
    expect(vm.headline).toBe('现在没有读到任何等待项');
    expect(vm.sourceNotes).toEqual([
      '读不到：需求门（本进程没有需求门账本）',
      '读不到：地图段（读地图段超时）',
      '所以这里的 0 不代表没有事等你',
    ]);
  });

  test('数据源读不到但没给原因 ⇒ 照样列一行，不吞', () => {
    const vm = buildNeedsYouViewModel(
      emptyData({ ...ALL_AVAILABLE, eval_loops: { status: 'not_available', reason: '' } }),
      { now: T0 },
    );
    expect(vm.state).toBe('empty-degraded');
    expect(vm.sourceNotes).toEqual(['读不到：自循环（没有说明原因）', '所以这里的 0 不代表没有事等你']);
  });
});

describe('buildNeedsYouViewModel：形状不对就是错', () => {
  test('合同第 6 条：items 不是数组 ⇒ state 是 error，不抛', () => {
    const got: { vm: NeedsYouViewModel | null } = { vm: null };
    expect(() => {
      got.vm = buildNeedsYouViewModel({ ...READY_DATA, items: '不是数组' } as unknown as NeedsYouInboxData, {
        now: T0,
      });
    }).not.toThrow();
    expect(got.vm?.state).toBe('error');
    expect(got.vm?.count).toBeNull();
    expect(got.vm?.headline).toBe(`读不到：${NEEDS_YOU_SHAPE_ERROR_MESSAGE}`);
  });

  test.each([
    ['counts 缺一个键', { ...READY_DATA, counts: { task_approval: 1, mission_confirm: 1, requirement_gate: 0, eval_loop: 1 } }],
    ['counts 的值不是有限数', { ...READY_DATA, counts: { ...READY_DATA.counts, atlas_block: '很多' } }],
    ['counts 是负数', { ...READY_DATA, counts: { ...READY_DATA.counts, atlas_block: -1 } }],
    ['generatedAt 不是数', { ...READY_DATA, generatedAt: '刚刚' }],
    ['sources 缺失', { ...READY_DATA, sources: undefined }],
    ['整段是 null', null],
    ['整段是字符串', 'ok'],
  ])('%s ⇒ error，不抛', (_label, bad) => {
    const got: { vm: NeedsYouViewModel | null } = { vm: null };
    expect(() => {
      got.vm = buildNeedsYouViewModel(bad as unknown as NeedsYouInboxData, { now: T0 });
    }).not.toThrow();
    expect(got.vm?.state).toBe('error');
    expect(got.vm?.count).toBeNull();
    expect(got.vm?.timed).toEqual([]);
  });
});

describe('未知时长的那一行', () => {
  test('合同第 7 条：waitingLabel 恰好是「不知道等了多久」，且不含任何数字', () => {
    const vm = buildNeedsYouViewModel(READY_DATA, { now: T0 });
    const waitingLabel = vm.unknownAge[0]?.waitingLabel ?? '';
    expect(waitingLabel).toBe('不知道等了多久');
    expect(/\d/.test(waitingLabel)).toBe(false);
    expect(vm.unknownAge[0]?.ageUnknown).toBe(true);
  });

  test('ageUnknown 与 waitingMs 对不上（标了未知却带着时长）⇒ 按未知画，不挑一个数字糊弄', () => {
    const vm = buildNeedsYouViewModel(
      { ...READY_DATA, items: [{ ...timed('task_approval:t-1', 'task_approval', 5000), ageUnknown: true }] },
      { now: T0 },
    );
    expect(vm.timed).toEqual([]);
    expect(vm.unknownAge[0]?.waitingLabel).toBe('不知道等了多久');
  });
});

describe('buildNeedsYouError：出错时不出数字', () => {
  test('合同第 5 条：count 为 null、headline 以「读不到：」开头', () => {
    const vm = buildNeedsYouError('网关 502', null, { now: T0 });
    expect(vm.state).toBe('error');
    expect(vm.count).toBeNull();
    expect(vm.headline).toBe('读不到：网关 502');
    expect(vm.headline.startsWith('读不到：')).toBe(true);
    expect(vm.kindCountsLine).toBeNull();
    expect(vm.timed).toEqual([]);
    expect(vm.unknownAge).toEqual([]);
    expect(vm.truncatedLine).toBeNull();
    expect(vm.sourceNotes).toEqual([]);
    // 从没成功读到过：不编一个生成时刻
    expect(vm.freshness.label).toBe('还没有成功读到过');
    expect(/\d/.test(vm.freshness.label)).toBe(false);
  });

  test('合同第 5 条：带 last ⇒ freshness.label 以「上次成功」开头，时刻取 last.generatedAt', () => {
    const vm = buildNeedsYouError('网关 502', READY_DATA, { now: T0 + 5_000 });
    expect(vm.freshness.generatedAt).toBe(T0);
    expect(vm.freshness.label.startsWith('上次成功')).toBe(true);
    expect(vm.freshness.label).toBe('上次成功 · 生成于 08:30:00（5 秒前）');
    expect(vm.freshness.stale).toBe(false);
  });

  test('带 last 且已过期 ⇒ 前缀里说明可能过期；last 的数据条目不进列表（出错不出数字）', () => {
    const vm = buildNeedsYouError('网关 502', READY_DATA, { now: T0 + 125_000 });
    expect(vm.freshness).toEqual({
      generatedAt: T0,
      label: '上次成功 · 数据可能过期 · 生成于 08:30:00（2 分前）',
      stale: true,
    });
    expect(vm.count).toBeNull();
    expect(vm.timed).toEqual([]);
  });

  test('last 里有读不到的数据源 ⇒ 这些说明留在 error 视图里（不带「所以这里的 0」那句）', () => {
    const last: NeedsYouInboxData = {
      ...READY_DATA,
      sources: { ...ALL_AVAILABLE, eval_loops: { status: 'unavailable', reason: '自循环读口抛错' } },
    };
    const vm = buildNeedsYouError('网关 502', last, { now: T0 });
    expect(vm.sourceNotes).toEqual(['读不到：自循环（自循环读口抛错）']);
  });

  test('错误消息为空 ⇒ 不留一个空白的「读不到：」', () => {
    expect(buildNeedsYouError('', null, { now: T0 }).headline).toBe('读不到：没有说明原因');
  });
});

describe('signature：渲染判重', () => {
  test('合同第 8 条：同数据同 now 相等；换 now 让一条的 waitingLabel 变了 ⇒ 不同', () => {
    const first = buildNeedsYouViewModel(READY_DATA, { now: T0 });
    const same = buildNeedsYouViewModel(READY_DATA, { now: T0 });
    expect(first.signature).toBe(same.signature);

    const later = buildNeedsYouViewModel(READY_DATA, { now: T0 + 55_000 });
    expect(later.timed[0]?.waitingLabel).toBe("等了 3 分");
    expect(later.timed[0]?.waitingLabel).not.toBe(first.timed[0]?.waitingLabel);
    expect(later.signature).not.toBe(first.signature);
  });

  test('条目标题 / 详情 / 处理文案变了（id 与等待时长都没变）⇒ 签名也变，不让旧行留在屏上', () => {
    const base = buildNeedsYouViewModel(READY_DATA, { now: T0 });
    const retitled = buildNeedsYouViewModel(
      { ...READY_DATA, items: [{ ...READY_DATA.items[0]!, title: '改过的标题' }, ...READY_DATA.items.slice(1)] },
      { now: T0 },
    );
    expect(retitled.timed[0]?.waitingLabel).toBe(base.timed[0]?.waitingLabel);
    expect(retitled.signature).not.toBe(base.signature);
  });

  test('只变新鲜度文案（没过过期线）⇒ 签名不变；跨过过期线 ⇒ 变', () => {
    // 全是未知时长的条目：等待文案不随 now 变，只剩新鲜度在变
    const allUnknown: NeedsYouInboxData = {
      ...READY_DATA,
      oldestWaitingMs: null,
      items: [item({ id: 'atlas_block:a-1', kind: 'atlas_block' })],
    };
    const fresh = buildNeedsYouViewModel(allUnknown, { now: T0 + 1000 });
    const stillFresh = buildNeedsYouViewModel(allUnknown, { now: T0 + 2000 });
    expect(stillFresh.freshness.label).not.toBe(fresh.freshness.label);
    expect(stillFresh.signature).toBe(fresh.signature);
    expect(buildNeedsYouViewModel(allUnknown, { now: T0 + 61_000 }).signature).not.toBe(fresh.signature);
  });
});
