/**
 * 集成测试：「需要你」收件箱组件本体（hud/panels/needs-you-inbox.ts；编组任务 mission_1796770596007_7 的 S3b-1 切片）。
 * 覆盖：默认收起且绝不自动展开、点芯片开合与每次打开都读、广播触发重读的节流、副本切换立刻重读、
 *   读失败不出数字、没接读口、只读（没有命令出口、没有链接）、渲染判重、卸载不留订阅与定时器。
 * @jest-environment jsdom
 *
 * 两个自定义元素是真组件（真 Shadow DOM、真事件链）；替身只有 read 与 subscribe —— 也就是组件与
 * 外界之间的全部边界。断言打在「画出了什么 / 点了会怎样 / 读了几次」上，不断言像素。
 */

import type { MissionView, WorldState } from '../../core/types';
import { DEFAULT_INSTANCE_ID } from '../../core/types';
import type { NeedsYouInboxData, NeedsYouReadPort } from '../panels/needs-you-catalog';
import { buildNeedsYouViewModel } from '../panels/needs-you-catalog';
import {
  NEEDS_YOU_CHIP_TAG,
  NEEDS_YOU_CLOSE_EVENT,
  NEEDS_YOU_INBOX_TAG,
  NEEDS_YOU_READ_MIN_INTERVAL_MS,
  NEEDS_YOU_TOGGLE_EVENT,
  mountNeedsYouInbox,
  needsYouMaxHeightBelow,
  type NeedsYouBox,
  type NeedsYouInboxDeps,
  type NeedsYouInboxHandle,
  type StratNeedsYouChipElement,
  type StratNeedsYouInboxElement,
} from '../panels/needs-you-inbox';

function mission(partial: Partial<MissionView> & { id: string }): MissionView {
  return { title: `任务 ${partial.id}`, phase: 'running', unitIds: [], createdAt: 1_700_000_000_000, ...partial };
}

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

type Item = NeedsYouInboxData['items'][number];

const ALL_AVAILABLE: NeedsYouInboxData['sources'] = {
  world_state: { status: 'available' },
  requirement_gates: { status: 'available' },
  eval_loops: { status: 'available' },
  atlas_segments: { status: 'available' },
  task_results: { status: 'available' },
};

/** 一份两条的收件箱：一条等了 45 秒、一条不知道等了多久。mark 用来区分是哪一次读回来的。 */
function inboxData(mark = '甲'): NeedsYouInboxData {
  const generatedAt = Date.now();
  const timedItem: Item = {
    id: 'task_approval:t-1',
    kind: 'task_approval',
    blockedKind: 'approval',
    title: `批一下（${mark}）`,
    since: generatedAt - 45_000,
    waitingMs: 45_000,
    ageUnknown: false,
    action: { tool: 'task.approve', args: { task_id: 't-1' } },
    detail: '计划待批准：批准走 task.approve',
  };
  const unknownItem: Item = {
    id: 'atlas_block:a-1',
    kind: 'atlas_block',
    blockedKind: 'decision',
    title: '地图段卡住',
    since: null,
    waitingMs: null,
    ageUnknown: true,
    action: { tool: 'stratix_copilot_status', args: {} },
    detail: 'Atlas 段被挡住',
  };
  return {
    generatedAt,
    oldestWaitingMs: 45_000,
    items: [timedItem, unknownItem],
    counts: { task_approval: 1, mission_confirm: 0, requirement_gate: 0, eval_loop: 0, atlas_block: 1, task_question: 0, unmerged_delivery: 0 },
    sources: ALL_AVAILABLE,
  };
}

function emptyInboxData(): NeedsYouInboxData {
  return {
    generatedAt: Date.now(),
    items: [],
    counts: { task_approval: 0, mission_confirm: 0, requirement_gate: 0, eval_loop: 0, atlas_block: 0, task_question: 0, unmerged_delivery: 0 },
    oldestWaitingMs: null,
    sources: ALL_AVAILABLE,
  };
}

interface Mounted {
  readonly chip: StratNeedsYouChipElement;
  readonly panel: StratNeedsYouInboxElement;
  readonly handle: NeedsYouInboxHandle;
  /** core 广播一份新状态（走 subscribe 的真实订阅链）。 */
  emit(state: WorldState): void;
  /** 当前挂着的订阅数。 */
  subscriberCount(): number;
  /** 让在飞的读落地（只让微任务跑几轮，不推进定时器）。 */
  flush(): Promise<void>;
}

let cleanup: Array<() => void> = [];

type ReadFn = (instanceId: string) => Promise<NeedsYouInboxData>;

function mountInbox(
  options: { read?: NeedsYouReadPort | ReadFn | null; deps?: Partial<NeedsYouInboxDeps> } = {},
): Mounted {
  const subs = new Set<(state: WorldState) => void>();
  const chipHost = document.createElement('div');
  const panelHost = document.createElement('div');
  document.body.appendChild(chipHost);
  document.body.appendChild(panelHost);
  const given = options.read;
  const port: NeedsYouReadPort | null =
    given === undefined
      ? { read: () => Promise.resolve(inboxData()) }
      : typeof given === 'function'
        ? { read: given }
        : given;
  const handle = mountNeedsYouInbox(
    {
      read: port,
      subscribe: (handler) => {
        subs.add(handler);
        return () => {
          subs.delete(handler);
        };
      },
      ...(options.deps ?? {}),
    },
    { chip: chipHost, panel: panelHost },
  );
  const chip = chipHost.querySelector<StratNeedsYouChipElement>(NEEDS_YOU_CHIP_TAG);
  const panel = panelHost.querySelector<StratNeedsYouInboxElement>(NEEDS_YOU_INBOX_TAG);
  if (!chip || !panel) throw new Error('收件箱元素没挂上');
  const dispose = (): void => {
    handle.unmount();
    chipHost.remove();
    panelHost.remove();
  };
  cleanup.push(dispose);
  return {
    chip,
    panel,
    handle,
    emit: (state) => {
      subs.forEach((handler) => handler(state));
    },
    subscriberCount: () => subs.size,
    flush: async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    },
  };
}

function shadow(element: HTMLElement): ShadowRoot {
  if (!element.shadowRoot) throw new Error('元素未 upgrade（shadowRoot 为空）');
  return element.shadowRoot;
}

const chipButton = (chip: StratNeedsYouChipElement): HTMLButtonElement =>
  shadow(chip).querySelector<HTMLButtonElement>('button') as HTMLButtonElement;

const badge = (chip: StratNeedsYouChipElement): string =>
  shadow(chip).querySelector('[data-role="count"]')?.textContent ?? '';

const closeButton = (panel: StratNeedsYouInboxElement): HTMLButtonElement =>
  shadow(panel).querySelector<HTMLButtonElement>('button[data-action="close"]') as HTMLButtonElement;

const panelText = (panel: StratNeedsYouInboxElement): string => shadow(panel).textContent ?? '';

const rows = (panel: StratNeedsYouInboxElement): Element[] =>
  Array.from(shadow(panel).querySelectorAll('[data-role="item"]'));

const detailButtons = (panel: StratNeedsYouInboxElement): HTMLButtonElement[] =>
  Array.from(shadow(panel).querySelectorAll<HTMLButtonElement>('button[data-action="detail"]'));

const isOpen = (m: Mounted): boolean =>
  !m.panel.hasAttribute('hidden') && chipButton(m.chip).getAttribute('aria-expanded') === 'true';

const isClosed = (m: Mounted): boolean =>
  m.panel.hasAttribute('hidden') && chipButton(m.chip).getAttribute('aria-expanded') === 'false';

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  cleanup.forEach((dispose) => dispose());
  cleanup = [];
  // 每条用例收尾后都不该遗留定时器（卸载要清定时器）。
  expect(jest.getTimerCount()).toBe(0);
  jest.useRealTimers();
  document.body.innerHTML = '';
});

describe('挂载与默认收起', () => {
  test('合同第 9 条：挂载出两个元素；面板默认 hidden、芯片 aria-expanded=false；挂载即读一次，芯片徽标是数量', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });

    expect(m.chip.tagName.toLowerCase()).toBe(NEEDS_YOU_CHIP_TAG);
    expect(m.panel.tagName.toLowerCase()).toBe(NEEDS_YOU_INBOX_TAG);
    expect(m.chip.isConnected).toBe(true);
    expect(m.panel.isConnected).toBe(true);

    expect(m.panel.hasAttribute('hidden')).toBe(true);
    expect(chipButton(m.chip).getAttribute('aria-expanded')).toBe('false');
    // 芯片的 aria-controls 指向面板的 id
    expect(chipButton(m.chip).getAttribute('aria-controls')).toBe(m.panel.id);

    // 读是同步发起的：挂载返回时已经读过一次；还没读到之前徽标是问号
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(DEFAULT_INSTANCE_ID);
    expect(badge(m.chip)).toBe('?');

    await m.flush();
    expect(badge(m.chip)).toBe('2');
    // 读到数据也不会自己展开
    expect(isClosed(m)).toBe(true);
    expect(m.subscriberCount()).toBe(1);
  });

  test('绝不自动展开：读完、广播变更、读失败都不会自己打开面板', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();

    m.emit(makeState());
    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    m.emit(makeState({ tasks: [] }));
    await m.flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(isClosed(m)).toBe(true);

    read.mockRejectedValueOnce(new Error('网关 502'));
    await m.handle.refresh();
    expect(badge(m.chip)).toBe('?');
    expect(isClosed(m)).toBe(true);
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('读到空收件箱 ⇒ 徽标是 0（不是问号）', async () => {
    const m = mountInbox({ read: { read: () => Promise.resolve(emptyInboxData()) } });
    await m.flush();
    expect(badge(m.chip)).toBe('0');
  });
});

describe('开合：点芯片开、点「收起」或按 ESC 收', () => {
  test('合同第 10 条：点芯片 ⇒ 面板可见、aria-expanded=true、又读了一次；点「收起」⇒ 收起；再开后在面板里按 ESC ⇒ 收起', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();

    chipButton(m.chip).click();
    expect(isOpen(m)).toBe(true);
    expect(read).toHaveBeenCalledTimes(2);
    expect(panelText(m.panel)).toContain('2 项');

    await m.flush();
    closeButton(m.panel).click();
    expect(isClosed(m)).toBe(true);

    chipButton(m.chip).click();
    expect(isOpen(m)).toBe(true);
    expect(read).toHaveBeenCalledTimes(3);

    // 在面板里按 ESC（事件从影子树里的按钮冒出来）
    closeButton(m.panel).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(isClosed(m)).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('直接在面板元素上按 ESC 也收起；别的键不收；收起状态下按 ESC 不做事', async () => {
    const m = mountInbox();
    await m.flush();
    const closes: unknown[] = [];
    m.panel.addEventListener(NEEDS_YOU_CLOSE_EVENT, (event) => closes.push(event));

    // 收起状态：ESC 不该派关闭事件
    m.panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(closes).toHaveLength(0);

    chipButton(m.chip).click();
    expect(isOpen(m)).toBe(true);
    m.panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(isOpen(m)).toBe(true);
    m.panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(isClosed(m)).toBe(true);
    expect(closes).toHaveLength(1);
  });

  test('每次打开都读一次，且不受最小间隔约束（刚读完马上开也读）', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();

    chipButton(m.chip).click();
    await m.flush();
    closeButton(m.panel).click();
    chipButton(m.chip).click();
    expect(read).toHaveBeenCalledTimes(3);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('打开时已有读在飞 ⇒ 不重复发', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read }); // 挂载那次读还在飞
    chipButton(m.chip).click();
    expect(isOpen(m)).toBe(true);
    expect(read).toHaveBeenCalledTimes(1);
    await m.flush();
    expect(badge(m.chip)).toBe('2');
  });

  test('点芯片只派一个冒泡的 needs-you-toggle（芯片外面听得到）', async () => {
    const m = mountInbox();
    await m.flush();
    const seen: Event[] = [];
    m.chip.parentElement?.addEventListener(NEEDS_YOU_TOGGLE_EVENT, (event) => seen.push(event));

    chipButton(m.chip).click();
    expect(seen).toHaveLength(1);
    expect(seen[0]?.bubbles).toBe(true);
    expect(isOpen(m)).toBe(true);
  });
});

describe('广播触发重读', () => {
  test('合同第 11 条（主流程）：引用没变不读；隔满间隔后连发变更 ⇒ 立刻读 1 次 + 恰有 1 个定时器；到点再补读 1 次', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();
    expect(read).toHaveBeenCalledTimes(1);

    // tasks / missions 引用没变的广播：不读，也不挂定时器
    const same = makeState({ missions: [mission({ id: 'm-1' })] });
    m.emit(same);
    m.emit(same);
    expect(read).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    // 换 tasks 引用连发 5 次（每次都是新的 tasks 数组）
    for (let i = 0; i < 5; i++) m.emit(makeState({ tasks: [] }));
    expect(read).toHaveBeenCalledTimes(2); // 立刻多读 1 次
    expect(jest.getTimerCount()).toBe(1); // 此刻恰有 1 个定时器
    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    await m.flush();
    expect(read).toHaveBeenCalledTimes(3); // 挂载 1 + 立刻 1 + 补 1
    expect(jest.getTimerCount()).toBe(0);
  });

  test('合同第 11 条（主流程，中间让读先落地）：到点的定时器直接补读', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();

    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    for (let i = 0; i < 5; i++) m.emit(makeState({ tasks: [] }));
    expect(read).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(1);
    await m.flush();

    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    expect(read).toHaveBeenCalledTimes(3);
    await m.flush();
    expect(read).toHaveBeenCalledTimes(3);
  });

  test('合同第 11 条（另）：挂载后不推进定时器就连发变更广播 ⇒ 不立刻读、只有 1 个定时器，推进后补读 1 次', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();

    for (let i = 0; i < 4; i++) m.emit(makeState({ tasks: [] }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(1);

    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    await m.flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('与收件箱无关的广播（选择集、通知变了，tasks / missions 引用没变）⇒ 不读', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();

    const base = makeState({ missions: [mission({ id: 'm-1' })] });
    m.emit(base);
    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    m.emit({ ...base, selection: { unitIds: ['u-1'], previewUnitIds: [], revision: 9 } });
    m.emit({ ...base, notices: [] });
    expect(read).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });

  test('missions 引用变了同样触发重读', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();

    m.emit(makeState()); // 首份状态：只记基线
    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    m.emit(makeState({ missions: [mission({ id: 'm-1' })] }));
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('定时器到点时仍有读在飞 ⇒ 不重复发，等那次读落地后立刻补读', async () => {
    let resolveRead: (data: NeedsYouInboxData) => void = () => undefined;
    const read = jest.fn(
      (): Promise<NeedsYouInboxData> =>
        new Promise<NeedsYouInboxData>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const m = mountInbox({ read }); // 挂载那次读悬着

    m.emit(makeState({ tasks: [] })); // 首份状态：只记基线
    m.emit(makeState({ tasks: [] })); // 变更：读在飞 ⇒ 记待读 + 定时器
    expect(jest.getTimerCount()).toBe(1);

    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS); // 到点：读还在飞
    expect(read).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);

    resolveRead(inboxData());
    await m.flush();
    expect(read).toHaveBeenCalledTimes(2); // 落地后立刻补读
    expect(jest.getTimerCount()).toBe(0);
    await m.flush();
  });
});

describe('副本切换', () => {
  test('合同第 12 条：广播一份 activeInstanceId 不同的状态 ⇒ 不推进定时器也立刻读，read 收到的就是新 id', async () => {
    const read = jest.fn((instanceId: string) => Promise.resolve(inboxData(instanceId)));
    const m = mountInbox({ read });
    expect(read).toHaveBeenLastCalledWith(DEFAULT_INSTANCE_ID);
    await m.flush();

    m.emit(makeState({ activeInstanceId: 'inst-b' }));
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith('inst-b');
    await m.flush();
    expect(panelText(m.panel)).toContain('批一下（inst-b）');
    expect(jest.getTimerCount()).toBe(0);

    // 同一副本再广播：不算切换，不读
    m.emit(makeState({ activeInstanceId: 'inst-b' }));
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('副本切换不受最小间隔约束：刚读完立刻切也读', async () => {
    const read = jest.fn((instanceId: string) => Promise.resolve(inboxData(instanceId)));
    const m = mountInbox({ read });
    await m.flush();
    m.emit(makeState({ activeInstanceId: 'inst-b' })); // 首份状态带的是另一个副本：同样算切换
    expect(read).toHaveBeenCalledTimes(2);
  });

  test('instanceId 取法可注入：注入后按注入的取（缺省是 activeInstanceId ?? DEFAULT_INSTANCE_ID）', async () => {
    const read = jest.fn((instanceId: string) => Promise.resolve(inboxData(instanceId)));
    const instanceId = jest.fn((state: WorldState) => `x:${state.activeInstanceId ?? '大厅'}`);
    const m = mountInbox({ read, deps: { instanceId } });
    await m.flush();

    m.emit(makeState({ activeInstanceId: 'inst-b' }));
    expect(read).toHaveBeenLastCalledWith('x:inst-b');
    await m.flush();
    // 回到大厅（activeInstanceId 为 null）
    m.emit(makeState({ activeInstanceId: null }));
    expect(read).toHaveBeenLastCalledWith('x:大厅');
  });

  test('读取中切副本 ⇒ 不重复发；旧副本的结果作废，立刻按新副本重读，旧数据不上屏', async () => {
    let resolveOld: (data: NeedsYouInboxData) => void = () => undefined;
    const read = jest.fn((instanceId: string): Promise<NeedsYouInboxData> => {
      if (instanceId === 'inst-b') return Promise.resolve(inboxData('副本 B'));
      return new Promise<NeedsYouInboxData>((resolve) => {
        resolveOld = resolve;
      });
    });
    const base = inboxData('旧副本');
    // 让旧数据一眼能认出来：共 7 项
    const old: NeedsYouInboxData = { ...base, counts: { ...base.counts, atlas_block: 6, task_question: 0 } };
    const m = mountInbox({ read }); // 挂载那次读悬着

    m.emit(makeState({ activeInstanceId: 'inst-b' }));
    expect(read).toHaveBeenCalledTimes(1); // 读在飞：不重复发

    resolveOld(old);
    await m.flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith('inst-b');
    expect(badge(m.chip)).toBe('2'); // 旧副本的 7 没有上屏
    expect(panelText(m.panel)).not.toContain('旧副本');
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('读失败', () => {
  test('合同第 13 条：read reject ⇒ 面板出现「读不到：」、芯片徽标是 ?、不抛；下一次成功后恢复', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();
    expect(badge(m.chip)).toBe("2");

    read.mockRejectedValueOnce(new Error("网关 502")); // 下一次读（打开面板那次）失败
    chipButton(m.chip).click();
    await expect(m.flush()).resolves.toBeUndefined();
    expect(isOpen(m)).toBe(true);
    expect(panelText(m.panel)).toContain('读不到：网关 502');
    expect(badge(m.chip)).toBe('?');
    // 出错的视图里不列出任何条目
    expect(rows(m.panel)).toHaveLength(0);
    expect(panelText(m.panel)).toContain('上次成功');

    closeButton(m.panel).click();
    chipButton(m.chip).click(); // 再开：读成功
    await m.flush();
    expect(read).toHaveBeenCalledTimes(3);
    expect(badge(m.chip)).toBe('2');
    expect(panelText(m.panel)).not.toContain('读不到：网关 502');
    expect(panelText(m.panel)).toContain('2 项');
    expect(rows(m.panel)).toHaveLength(2);
  });

  test('reject 的不是 Error（字符串）⇒ 原话带出来；没读过成功就失败 ⇒ 不编生成时刻', async () => {
    const read = jest.fn((_instanceId: string): Promise<NeedsYouInboxData> => Promise.reject('挂了'));
    const m = mountInbox({ read });
    await m.flush();
    expect(panelText(m.panel)).toContain('读不到：挂了');
    expect(badge(m.chip)).toBe('?');
    expect(panelText(m.panel)).toContain('还没有成功读到过');
  });

  test('read 同步抛错 ⇒ 同样切到 error 视图，不抛', async () => {
    const read = jest.fn((): Promise<NeedsYouInboxData> => {
      throw new Error('同步炸');
    });
    const m = mountInbox({ read });
    await m.flush();
    expect(badge(m.chip)).toBe('?');
    expect(panelText(m.panel)).toContain('读不到：同步炸');
  });

  test('返回的数据形状不对 ⇒ error 视图 + 问号；上一次成功的数据留着当「上次成功」', async () => {
    const read = jest
      .fn<Promise<NeedsYouInboxData>, [string]>()
      .mockResolvedValueOnce(inboxData())
      .mockResolvedValueOnce({ items: '不是数组' } as unknown as NeedsYouInboxData)
      .mockResolvedValueOnce(inboxData());
    const m = mountInbox({ read });
    await m.flush();
    expect(badge(m.chip)).toBe('2');

    await m.handle.refresh();
    expect(panelText(m.panel)).toContain('读不到：返回的数据形状不对');
    expect(badge(m.chip)).toBe('?');
    expect(panelText(m.panel)).toContain('上次成功');

    await m.handle.refresh();
    expect(badge(m.chip)).toBe('2');
  });
});

describe('没接读口', () => {
  test('合同第 14 条：read 为 null ⇒ 芯片显示「未接读口」，点芯片不展开', () => {
    const m = mountInbox({ read: null });

    expect(badge(m.chip)).toBe('未接读口');
    expect(shadow(m.chip).textContent).toContain('需要你');
    expect(chipButton(m.chip).disabled).toBe(true);
    expect(m.panel.hasAttribute('hidden')).toBe(true);

    chipButton(m.chip).click();
    m.chip.click();
    expect(m.panel.hasAttribute('hidden')).toBe(true);
    expect(chipButton(m.chip).getAttribute('aria-expanded')).toBe('false');
    // 一次读都发不出去：也不占订阅
    expect(m.subscriberCount()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe('只读：没有命令出口、没有链接', () => {
  test('合同第 15 条：按钮的 data-action 只有 close / detail（芯片那个没有）；全文没有 <a>；处理文案在 <code> 里、不在按钮里', async () => {
    const m = mountInbox();
    await m.flush();
    chipButton(m.chip).click();

    const panelButtons = Array.from(shadow(m.panel).querySelectorAll('button'));
    expect(panelButtons.length).toBeGreaterThan(1);
    for (const button of panelButtons) {
      const action = button.getAttribute('data-action');
      expect(action === 'close' || action === 'detail').toBe(true);
      expect(button.getAttribute('type')).toBe('button');
    }
    const chipButtons = Array.from(shadow(m.chip).querySelectorAll('button'));
    expect(chipButtons).toHaveLength(1);
    expect(chipButtons[0]?.hasAttribute('data-action')).toBe(false);
    expect(chipButtons[0]?.getAttribute('type')).toBe('button');

    expect(shadow(m.panel).querySelector('a')).toBeNull();
    expect(shadow(m.chip).querySelector('a')).toBeNull();

    // 展开详情：处理文案出现在 <code> 里
    detailButtons(m.panel)[0]?.click();
    const code = shadow(m.panel).querySelector('code[data-role="action"]');
    expect(code?.textContent).toBe('处理：task.approve task_id=t-1');
    const actionText = code?.textContent ?? '';
    for (const button of panelButtons) {
      expect(button.textContent?.includes(actionText)).toBe(false);
    }
    expect(shadow(m.panel).querySelector('button code')).toBeNull();
    expect(shadow(m.panel).querySelector('a')).toBeNull();
  });

  test('依赖面里没有 dispatch：类型上就发不出命令（运行时把 dispatch 塞进来也没人调）', async () => {
    const dispatch = jest.fn();
    const m = mountInbox({ deps: { dispatch } as unknown as Partial<NeedsYouInboxDeps> });
    await m.flush();
    chipButton(m.chip).click();
    detailButtons(m.panel)[0]?.click();
    closeButton(m.panel).click();
    expect(dispatch).not.toHaveBeenCalled();
  });

  test('点「详情」展开 / 收起：aria-expanded 跟着变；重画后仍保持展开', async () => {
    const data = inboxData();
    const m = mountInbox({ read: { read: () => Promise.resolve(data) } });
    await m.flush();
    chipButton(m.chip).click();
    await m.flush();

    const [first, second] = detailButtons(m.panel);
    expect(first?.getAttribute('aria-expanded')).toBe('false');
    const detailOf = (button: HTMLButtonElement): Element | null =>
      button.closest('[data-role="item"]')?.querySelector('[data-role="detail"]') ?? null;
    expect(detailOf(first as HTMLButtonElement)?.hasAttribute('hidden')).toBe(true);
    // 没展开就不画处理文案
    expect(shadow(m.panel).querySelector('code[data-role="action"]')).toBeNull();

    (first as HTMLButtonElement).click();
    expect(first?.getAttribute('aria-expanded')).toBe('true');
    expect(detailOf(first as HTMLButtonElement)?.hasAttribute('hidden')).toBe(false);
    expect(shadow(m.panel).querySelectorAll('code[data-role="action"]')).toHaveLength(1);
    expect(second?.getAttribute('aria-expanded')).toBe('false');

    // 晚 1 秒再读：等待时长变了 ⇒ 重画，展开态保持
    jest.advanceTimersByTime(1000);
    await m.handle.refresh();
    const again = detailButtons(m.panel)[0];
    expect(again).not.toBe(first);
    expect(again?.getAttribute('aria-expanded')).toBe('true');
    expect(detailOf(again as HTMLButtonElement)?.querySelector('code[data-role="action"]')?.textContent).toBe(
      '处理：task.approve task_id=t-1',
    );
    expect(rows(m.panel)[0]?.querySelector('[data-role="waiting"]')?.textContent).toBe('等了 46 秒');

    (again as HTMLButtonElement).click();
    expect(again?.getAttribute('aria-expanded')).toBe('false');
    expect(detailOf(again as HTMLButtonElement)?.hasAttribute('hidden')).toBe(true);
    expect(shadow(m.panel).querySelector('code[data-role="action"]')).toBeNull();
  });

  test('两组都有 ⇒ 中间画「以下不知道等了多久」；只有一组 ⇒ 不画', async () => {
    const both = mountInbox();
    await both.flush();
    chipButton(both.chip).click();
    const order = Array.from(shadow(both.panel).querySelectorAll('[data-role="item"], [data-role="group-note"]')).map(
      (node) => node.getAttribute('data-role'),
    );
    expect(order).toEqual(['item', 'group-note', 'item']);
    expect(shadow(both.panel).querySelector('[data-role="group-note"]')?.textContent).toBe('以下不知道等了多久');

    const base = inboxData();
    const onlyUnknown: NeedsYouInboxData = { ...base, items: [base.items[1] as Item], counts: { ...base.counts, task_approval: 0 }, oldestWaitingMs: null };
    const single = mountInbox({ read: { read: () => Promise.resolve(onlyUnknown) } });
    await single.flush();
    chipButton(single.chip).click();
    expect(shadow(single.panel).querySelector('[data-role="group-note"]')).toBeNull();
    expect(rows(single.panel)).toHaveLength(1);
    expect(shadow(single.panel).querySelector('[data-role="headline"]')?.textContent).toBe('1 项');
  });

  test('标题 / 详情里的 HTML 字符被转义，不会变成真标签', async () => {
    const base = inboxData();
    const poisoned: Item = { ...base.items[0]!, title: '<img src=x onerror=alert(1)>', detail: '<b>加粗</b>' };
    const m = mountInbox({ read: { read: () => Promise.resolve({ ...base, items: [poisoned] }) } });
    await m.flush();
    chipButton(m.chip).click();
    expect(rows(m.panel)[0]?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(shadow(m.panel).querySelector('img')).toBeNull();
    detailButtons(m.panel)[0]?.click();
    expect(shadow(m.panel).querySelector('b')).toBeNull();
    expect(shadow(m.panel).querySelector('[data-role="detail-text"]')?.textContent).toBe('<b>加粗</b>');
  });
});

describe('面板画了什么', () => {
  test('ready：头行、类别计数行、每行四样（阻塞类型 / 标题 / 类别 / 等了多久）、脚注有生成时刻', async () => {
    const m = mountInbox();
    await m.flush();
    chipButton(m.chip).click();

    expect(shadow(m.panel).querySelector('[data-role="headline"]')?.textContent).toBe('2 项 · 最久 等了 45 秒');
    expect(shadow(m.panel).querySelector('[data-role="kinds"]')?.textContent).toBe('任务待批准 1 · 地图段被挡 1');
    const region = shadow(m.panel).querySelector('[role="region"]');
    expect(region?.getAttribute('aria-label')).toBe('需要你');
    const first = rows(m.panel)[0];
    expect(first?.getAttribute('data-blocked')).toBe('approval');
    expect(first?.querySelector('[data-role="blocked"]')?.textContent).toBe('等批准');
    expect(first?.querySelector('[data-role="title"]')?.textContent).toBe('批一下（甲）');
    expect(first?.querySelector('[data-role="kind"]')?.textContent).toBe('任务待批准');
    expect(first?.querySelector('[data-role="waiting"]')?.textContent).toBe('等了 45 秒');
    expect(rows(m.panel)[1]?.querySelector('[data-role="waiting"]')?.textContent).toBe('不知道等了多久');
    expect(rows(m.panel)[1]?.querySelector('[data-role="waiting"]')?.getAttribute('data-unknown')).toBe('true');
    expect(panelText(m.panel)).toMatch(/生成于 \d{2}:\d{2}:\d{2}/);
  });

  test('空态两句话各画一次（统一空态组件）；有数据源读不到时脚注照画', async () => {
    const empty = mountInbox({ read: { read: () => Promise.resolve(emptyInboxData()) } });
    await empty.flush();
    chipButton(empty.chip).click();
    expect(shadow(empty.panel).querySelector('[data-role="empty"]')?.textContent).toBe('现在没有事等你');
    expect(panelText(empty.panel)).not.toContain('所以这里的 0 不代表没有事等你');
    expect(shadow(empty.panel).querySelector('[data-role="empty"]')?.shadowRoot).not.toBeNull(); // 真的 upgrade 了

    const degraded: NeedsYouInboxData = {
      ...emptyInboxData(),
      sources: { ...ALL_AVAILABLE, atlas_segments: { status: 'not_available', reason: '没有列出端口' } },
    };
    const other = mountInbox({ read: { read: () => Promise.resolve(degraded) } });
    await other.flush();
    chipButton(other.chip).click();
    expect(shadow(other.panel).querySelector('[data-role="empty"]')?.textContent).toBe('现在没有读到任何等待项');
    expect(panelText(other.panel)).toContain('读不到：地图段（没有列出端口）');
    expect(panelText(other.panel)).toContain('所以这里的 0 不代表没有事等你');
  });

  test('数据过期后重读仍是同一份数据 ⇒ 面板标出可能过期', async () => {
    let data = inboxData();
    const m = mountInbox({ read: { read: () => Promise.resolve(data) } });
    await m.flush();
    chipButton(m.chip).click();
    await m.flush();
    expect(shadow(m.panel).querySelector("[data-stale]")).toBeNull();

    data = { ...data, generatedAt: Date.now() - 125_000 };
    await m.handle.refresh();
    expect(panelText(m.panel)).toContain('数据可能过期');
    expect(shadow(m.panel).querySelector('[data-role="inbox"][data-stale]')).not.toBeNull();
  });
});

describe('渲染判重', () => {
  test('合同第 16 条：同一份视图重画两次，行节点是同一个（引用相等）', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();
    chipButton(m.chip).click();
    await m.flush();
    const before = rows(m.panel);
    expect(before).toHaveLength(2);
    const headlineBefore = shadow(m.panel).querySelector('[data-role="headline"]');
    const badgeBefore = shadow(m.chip).querySelector('[data-role="count"]');

    // 同一时刻再读一次：数据逐字相同 ⇒ 签名相同 ⇒ 不碰 DOM
    await m.handle.refresh();
    expect(read).toHaveBeenCalledTimes(3);
    expect(rows(m.panel)[0]).toBe(before[0]);
    expect(rows(m.panel)[1]).toBe(before[1]);
    expect(shadow(m.panel).querySelector('[data-role="headline"]')).toBe(headlineBefore);
    expect(shadow(m.chip).querySelector('[data-role="count"]')).toBe(badgeBefore);

    // 收起再展开（开合变了）也不重建行
    closeButton(m.panel).click();
    chipButton(m.chip).click();
    await m.flush();
    expect(rows(m.panel)[0]).toBe(before[0]);
  });
});

describe('卸载与 refresh', () => {
  test('合同第 17 条：卸载 ⇒ 订阅数归零、没有遗留定时器、两个元素都不在文档里', async () => {
    const read = jest.fn((_instanceId: string) => Promise.resolve(inboxData()));
    const m = mountInbox({ read });
    await m.flush();
    expect(m.subscriberCount()).toBe(1);

    // 先留一个待读的定时器，确认卸载会清掉它
    m.emit(makeState({ tasks: [] }));
    m.emit(makeState({ tasks: [] }));
    expect(jest.getTimerCount()).toBe(1);

    m.handle.unmount();
    expect(m.subscriberCount()).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
    expect(m.chip.isConnected).toBe(false);
    expect(m.panel.isConnected).toBe(false);
    expect(document.querySelector(NEEDS_YOU_CHIP_TAG)).toBeNull();
    expect(document.querySelector(NEEDS_YOU_INBOX_TAG)).toBeNull();

    // 卸载后广播不再触发读
    m.emit(makeState({ tasks: [] }));
    expect(read).toHaveBeenCalledTimes(1);
    await expect(m.handle.refresh()).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    m.handle.unmount(); // 重复卸载是 no-op
  });

  test('读还在飞时卸载 ⇒ 读落地后不抛、不把元素放回去', async () => {
    let resolveRead: (data: NeedsYouInboxData) => void = () => undefined;
    const read = jest.fn(
      (): Promise<NeedsYouInboxData> =>
        new Promise<NeedsYouInboxData>((resolve) => {
          resolveRead = resolve;
        }),
    );
    const m = mountInbox({ read });
    m.handle.unmount();
    resolveRead(inboxData());
    await expect(m.flush()).resolves.toBeUndefined();
    expect(document.querySelector(NEEDS_YOU_CHIP_TAG)).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
  });

  test('refresh()：读落地后才 resolve；失败也 resolve（不 reject）；读在飞时不再发第二个', async () => {
    const read = jest
      .fn<Promise<NeedsYouInboxData>, [string]>()
      .mockResolvedValueOnce(inboxData())
      .mockRejectedValueOnce(new Error('网关 502'));
    const m = mountInbox({ read });
    const first = m.handle.refresh(); // 挂载那次还在飞 ⇒ 复用，不发第二个
    expect(read).toHaveBeenCalledTimes(1);
    await first;
    expect(badge(m.chip)).toBe('2');

    await expect(m.handle.refresh()).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(2);
    expect(badge(m.chip)).toBe('?');
  });

  test('常量 NEEDS_YOU_READ_MIN_INTERVAL_MS = 3000', () => {
    expect(NEEDS_YOU_READ_MIN_INTERVAL_MS).toBe(3000);
  });
});

// ============================================================================
// S3b-2（task_1796782912289_3）追加：宿主槽位同步。
//   组件挂进主屏后面板住在右栏流里的一块槽位内 —— 面板收起时槽位必须也不占位。
//   只在文件末尾追加这一个 describe；上面既有用例一条未改。
// ============================================================================

describe('宿主槽位同步（S3b-2：面板收起 ⇒ 宿主槽位 hidden、不占位）', () => {
  test('挂载后槽位 hidden === true；点芯片 ⇒ false；收起 ⇒ true；再开 / 按 ESC 收也跟着变', async () => {
    const m = mountInbox();
    const chipHost = m.chip.parentElement;
    const panelHost = m.panel.parentElement;
    if (!chipHost || !panelHost) throw new Error('宿主没挂上');
    await m.flush();

    // 挂载即收：槽位带 hidden 属性，不占位。
    expect(panelHost.hidden).toBe(true);
    expect(panelHost.hasAttribute('hidden')).toBe(true);
    expect(isClosed(m)).toBe(true);

    chipButton(m.chip).click();
    expect(panelHost.hidden).toBe(false);
    expect(panelHost.hasAttribute('hidden')).toBe(false);
    expect(isOpen(m)).toBe(true);

    closeButton(m.panel).click();
    expect(panelHost.hidden).toBe(true);
    expect(isClosed(m)).toBe(true);

    // 每一次开合都同步，不是只在第一次。
    chipButton(m.chip).click();
    expect(panelHost.hidden).toBe(false);
    m.panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(panelHost.hidden).toBe(true);
  });

  test('卸载后两个宿主里都没有元素', async () => {
    const m = mountInbox();
    const chipHost = m.chip.parentElement;
    const panelHost = m.panel.parentElement;
    if (!chipHost || !panelHost) throw new Error('宿主没挂上');
    chipButton(m.chip).click();
    await m.flush();

    m.handle.unmount();

    expect(chipHost.children).toHaveLength(0);
    expect(panelHost.children).toHaveLength(0);
    expect(m.chip.isConnected).toBe(false);
    expect(m.panel.isConnected).toBe(false);
  });

  test('收着的时候，广播触发的重读落地也不会碰宿主槽位（还是 hidden）', async () => {
    const read = jest
      .fn<Promise<NeedsYouInboxData>, [string]>()
      .mockResolvedValue(inboxData());
    const m = mountInbox({ read });
    const panelHost = m.panel.parentElement;
    await m.flush();
    expect(read).toHaveBeenCalledTimes(1);
    expect(panelHost?.hidden).toBe(true);

    // 第一份广播只记基线；隔满间隔后 missions 引用变了 ⇒ 立刻重读一次。
    m.emit(makeState());
    jest.advanceTimersByTime(NEEDS_YOU_READ_MIN_INTERVAL_MS);
    m.emit(makeState({ missions: [mission({ id: 'm1' })] }));
    await m.flush();
    expect(read).toHaveBeenCalledTimes(2);
    expect(badge(m.chip)).toBe('2');

    // 画面换了数据，槽位照旧不占位。
    expect(panelHost?.hidden).toBe(true);
    expect(isClosed(m)).toBe(true);
  });

  test('没接读口也一样：挂载即把宿主槽位收起（hidden === true），点芯片也不打开', () => {
    const m = mountInbox({ read: null });
    const panelHost = m.panel.parentElement;
    expect(panelHost?.hidden).toBe(true);
    chipButton(m.chip).click();
    expect(panelHost?.hidden).toBe(true);
    expect(isClosed(m)).toBe(true);
  });
});

// ============================================================================
// S3b-3 几何返修（task_1796786282032_10）：面板不被小地图盖住 —— 封顶规则 + 挂载接线
// ============================================================================

describe('S3b-3：面板按小地图上沿封顶（needsYouMaxHeightBelow + 挂载接线）', () => {
  /** 真浏览器读数（640×1200）：槽位 y 727.1–1101.2；小地图 x 422–624、y 1018–1146。 */
  const SLOT: NeedsYouBox = { top: 727.1, bottom: 1101.2, left: 432, right: 624 };
  const MINIMAP_OVERLAP: NeedsYouBox = { top: 1018, bottom: 1146, left: 422, right: 624 };

  type CapCase = readonly [
    string,
    NeedsYouBox,
    NeedsYouBox | null,
    { readonly gap?: number; readonly minUsable?: number } | undefined,
    number | null,
  ];

  const capCases: readonly CapCase[] = [
    ['小地图 null ⇒ null', SLOT, null, undefined, null],
    ['水平不重叠（小地图在槽位右侧之外）⇒ null', SLOT, { top: 700, bottom: 900, left: 700, right: 800 }, undefined, null],
    ['小地图上沿不高于槽位上沿 ⇒ null', SLOT, { top: 700, bottom: 900, left: 500, right: 600 }, undefined, null],
    ['正常重叠 ⇒ floor(1018 − 727.1 − 8) = 282', SLOT, MINIMAP_OVERLAP, undefined, 282],
    ['留不出 160px 可用高度 ⇒ null', SLOT, { top: 800, bottom: 900, left: 500, right: 600 }, undefined, null],
    ['自定义 gap 生效 ⇒ floor(1018 − 727.1 − 20) = 270', SLOT, MINIMAP_OVERLAP, { gap: 20 }, 270],
  ];

  test.each(capCases)('needsYouMaxHeightBelow %s', (_name, slot, minimap, options, expected) => {
    expect(needsYouMaxHeightBelow(slot, minimap, options)).toBe(expected);
  });

  test('打开 ⇒ 注入的 measure 量到重叠：宿主槽位内联 maxHeight = 282px；收起后清空', async () => {
    const measure = jest.fn(() => ({ slot: SLOT, minimap: MINIMAP_OVERLAP }));
    const m = mountInbox({ deps: { measure } });
    const panelHost = m.panel.parentElement;
    if (!panelHost) throw new Error('宿主没挂上');

    chipButton(m.chip).click();
    await m.flush();
    expect(measure).toHaveBeenCalled();
    expect(panelHost.style.maxHeight).toBe('282px');

    closeButton(m.panel).click();
    expect(panelHost.style.maxHeight).toBe('');
  });

  test('打开 ⇒ 注入的 measure 量到不重叠：内联 maxHeight 保持为空', async () => {
    const measure = jest.fn(() => ({ slot: SLOT, minimap: { top: 700, bottom: 900, left: 700, right: 800 } }));
    const m = mountInbox({ deps: { measure } });
    const panelHost = m.panel.parentElement;
    if (!panelHost) throw new Error('宿主没挂上');

    chipButton(m.chip).click();
    await m.flush();
    expect(measure).toHaveBeenCalled();
    expect(panelHost.style.maxHeight).toBe('');
  });

  test('resize 监听只在打开时存在：打开加 1 次、收起移除 1 次，卸载后没有残留', () => {
    const addSpy = jest.spyOn(window, 'addEventListener');
    const removeSpy = jest.spyOn(window, 'removeEventListener');
    const resizeAdds = (): number => addSpy.mock.calls.filter((call) => call[0] === 'resize').length;
    const resizeRemoves = (): number => removeSpy.mock.calls.filter((call) => call[0] === 'resize').length;

    const m = mountInbox();
    // 挂载（收起态）：不监听。
    expect(resizeAdds()).toBe(0);

    chipButton(m.chip).click();
    // 打开：加 1 次。
    expect(resizeAdds()).toBe(1);

    closeButton(m.panel).click();
    // 收起：移除 1 次。
    expect(resizeRemoves()).toBe(1);

    m.handle.unmount();
    // 卸载：不再加；remove 至少与 add 一样多（卸载后没有残留）。
    expect(resizeAdds()).toBe(1);
    expect(resizeRemoves()).toBeGreaterThanOrEqual(resizeAdds());

    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
});

// ============================================================================
// S3b-4 视觉收口（task_1796789930666_13）：标签同形 + 芯片同族 + 窄面板两行排
// ============================================================================

describe('S3b-4：收件箱视觉收口（样式钉子：标签同形 / 芯片同族 / 窄面板两行排）', () => {
  /** 影子树里那块 <style> 的文本（组件把自己的样式内联在影子树里）。 */
  const shadowStyleText = (element: HTMLElement): string =>
    shadow(element).querySelector('style')?.textContent ?? '';

  /** 取一条规则的规则体：从选择器起，到配平的 '}' 为止（吃进嵌套块）。 */
  const cssRuleBody = (text: string, selector: string): string => {
    const start = text.indexOf(selector);
    if (start < 0) throw new Error(`样式里找不到 ${selector}`);
    const open = text.indexOf('{', start);
    let depth = 0;
    for (let i = open; i < text.length; i += 1) {
      if (text[i] === '{') depth += 1;
      else if (text[i] === '}') {
        depth -= 1;
        if (depth === 0) return text.slice(open + 1, i);
      }
    }
    throw new Error(`${selector} 的规则体没闭合`);
  };

  test('类型标签只有一种形状：三条 data-blocked 变体规则没了，.blocked 统一胶囊；data-blocked 属性照旧在', async () => {
    const m = mountInbox();
    await m.flush();
    chipButton(m.chip).click();
    const styleText = shadowStyleText(m.panel);

    // 形状不再按类型分叉 —— 三条变体规则都不在了。
    expect(styleText).not.toContain('[data-blocked="approval"]');
    expect(styleText).not.toContain('[data-blocked="question"]');
    expect(styleText).not.toContain('[data-blocked="decision"]');

    // .blocked 本体统一胶囊（类型靠文字区分，不靠形状）。
    expect(cssRuleBody(styleText, '.blocked {')).toContain('border-radius: var(--srf-radius-pill)');

    // 属性照旧输出 —— 它标的是类型，不是形状：一条 decision 的待办。
    const decision = rows(m.panel).find((row) => row.getAttribute('data-blocked') === 'decision');
    expect(decision).toBeDefined();
    expect(decision?.querySelector('.blocked')?.getAttribute('data-blocked')).toBe('decision');
  });

  test('芯片与 strat-button 同一家：底色 / 边框 / 圆角 / 内边距 / 字重照基础规则', () => {
    const m = mountInbox();
    const chipRule = cssRuleBody(shadowStyleText(m.chip), '.chip {');
    expect(chipRule).toContain('background: var(--srf-panel);');
    expect(chipRule).toContain(
      'border: var(--srf-outer-border-width, var(--srf-border-width)) solid var(--srf-border);',
    );
    expect(chipRule).toContain('border-radius: var(--srf-radius);');
    expect(chipRule).toContain('padding: var(--srf-spacing-xs) var(--srf-spacing-md);');
    expect(chipRule).toContain('font-weight: var(--srf-font-weight-semibold);');
  });

  test('窄面板两行排：容器查询块在、:host 是查询对象、默认单行排法没被删', () => {
    const m = mountInbox();
    const styleText = shadowStyleText(m.panel);

    // :host 是查询对象（面板自身内宽说了算，不是屏宽）。
    expect(cssRuleBody(styleText, ':host {')).toContain('container-type: inline-size');

    // 容器查询块：两行排的网格骨架。
    const marker = '@container (max-width: 440px)';
    const containerStart = styleText.indexOf(marker);
    expect(containerStart).toBeGreaterThanOrEqual(0);
    const containerBlock = cssRuleBody(styleText.slice(containerStart), marker);
    const flat = containerBlock.replace(/\s+/g, ' ');
    expect(flat).toContain('.item-row {');
    expect(flat).toContain('grid-template-columns: auto minmax(0, 1fr) auto;');
    expect(flat).toContain('grid-template-areas: "blocked title waiting" ". kind detail";');
    expect(flat).toContain('grid-area: detail;');

    // 默认（容器查询之外）仍是单行排法 —— 宽面板不能跟着改。
    const defaultRow = cssRuleBody(styleText.slice(0, containerStart), '.item-row {');
    expect(defaultRow).toContain('display: flex');
    expect(defaultRow).toContain('flex-wrap: wrap');
  });
});

// ============================================================================
// S3b-5（task_1796792231988_16）：窗口截断提示上移到列表上方
//   —— 「显示几条 / 共几条」必须在折叠线之上，不滚动也看得到。
//   只在文件末尾追加这一个 describe；上面既有用例一条未改。
// ============================================================================

describe('S3b-5：窗口截断提示在列表上方（不滚动也看得到「显示几条 / 共几条」）', () => {
  /**
   * 一份「窗口按类别保底」的数据：counts 之和（82）远大于 items.length（3）——
   * 面板只画出 3 行，但标题写着 82 项，这正是诚实镜头要人一眼看见的那句话。
   * 另有一路数据源读不到（脚注里照旧要有那一行）。
   */
  function windowInboxData(): NeedsYouInboxData {
    const generatedAt = Date.now();
    const base = inboxData('窗口');
    const third: Item = {
      id: 'mission_confirm:m-1',
      kind: 'mission_confirm',
      blockedKind: 'approval',
      title: '编组待确认（窗口）',
      since: generatedAt - 120_000,
      waitingMs: 120_000,
      ageUnknown: false,
      action: { tool: 'mission.confirm', args: { mission_id: 'm-1' } },
      detail: '编组任务待确认：确认走 mission.confirm',
    };
    return {
      ...base,
      items: [...base.items, third],
      counts: { ...base.counts, mission_confirm: 80 },
      oldestWaitingMs: 120_000,
      sources: { ...ALL_AVAILABLE, atlas_segments: { status: 'not_available', reason: '没有列出端口' } },
    };
  }

  test('合同第 1 条：有隐藏项 ⇒ 列表上方恰有 1 个 window-note，文本 = 视图模型给的 truncatedLine 原文', async () => {
    const data = windowInboxData();
    const vm = buildNeedsYouViewModel(data, { now: Date.now() });
    expect(vm.truncatedLine).not.toBeNull();

    const m = mountInbox({ read: { read: () => Promise.resolve(data) } });
    await m.flush();
    chipButton(m.chip).click();
    await m.flush();

    const notes = shadow(m.panel).querySelectorAll('[data-role="window-note"]');
    expect(notes).toHaveLength(1);
    expect(notes[0]?.textContent).toBe(vm.truncatedLine);

    // 文档顺序：类别计数行之后、列表之前（在折叠线之上）。
    const order = Array.from(
      shadow(m.panel).querySelectorAll('[data-role="kinds"], [data-role="window-note"], [data-role="list"]'),
    ).map((node) => node.getAttribute('data-role'));
    expect(order).toEqual(['kinds', 'window-note', 'list']);
  });

  test('合同第 2 条：脚注里不再重复 truncatedLine；sourceNotes 与新鲜度那几行照旧在脚注里', async () => {
    const data = windowInboxData();
    const vm = buildNeedsYouViewModel(data, { now: Date.now() });
    expect(vm.sourceNotes.length).toBeGreaterThan(0);

    const m = mountInbox({ read: { read: () => Promise.resolve(data) } });
    await m.flush();
    chipButton(m.chip).click();
    await m.flush();

    const notesRoot = shadow(m.panel).querySelector('[data-role="notes"]');
    expect(notesRoot).not.toBeNull();
    const lines = Array.from(notesRoot?.querySelectorAll('[data-role="note"]') ?? []).map(
      (node) => node.textContent ?? '',
    );
    // 脚注里不再重复那句窗口提示。
    expect(lines).not.toContain(vm.truncatedLine);
    // 数据源说明与新鲜度照旧在脚注里。
    for (const note of vm.sourceNotes) expect(lines).toContain(note);
    expect(lines).toContain(vm.freshness.label);
  });

  test('合同第 3 条：没有隐藏项（counts 之和 === items.length）⇒ 没有 window-note', async () => {
    const data = inboxData('无隐藏');
    const vm = buildNeedsYouViewModel(data, { now: Date.now() });
    expect(vm.truncatedLine).toBeNull();

    const m = mountInbox({ read: { read: () => Promise.resolve(data) } });
    await m.flush();
    chipButton(m.chip).click();
    await m.flush();

    expect(shadow(m.panel).querySelector('[data-role="window-note"]')).toBeNull();
  });
});
