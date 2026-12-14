/**
 * 接线测试：**会话面板的历史抽屉接入阅读列**（task_1797217288789_5）。
 * @jest-environment jsdom
 *
 * 覆盖 SPEC 点名的三件事：
 *   ① 抽屉历史经**阅读列**渲染 —— markdown 代码块 / 表格的 DOM 真在位，
 *      且**容器自己横向滚**（不撑破抽屉）；
 *   ② 连续同身份消息合组、跨分钟插时间线；
 *   ③ 抽屉既有的动作一个不许丢（**从这里分叉** / 加载更早 / 关闭 / 重试）。
 *
 * why 断言打在「画出了什么 / 点了会怎样」上，不断言像素：
 *   jsdom 没有布局 —— 横向滚只能钉在**规则**上（样式表里有 overflow-x: auto），
 *   真几何由父会话的 A/B 图评审（reports/ui-ab/2026-12-14/reading-column/）。
 */

import type { HudCommand, SessionRecord, WorldState } from '../../core/types';
import type { HudBusAdapter } from '../bridge/bus-adapter';
import type {
  SessionHistoryEntry,
  SessionHistoryPort,
} from '../panels/session-catalog';
import {
  historyAuthorRole,
  mountSessionPanel,
  SESSION_PANEL_TAG,
  type SessionPanelDeps,
  type StratSessionPanelElement,
} from '../panels/session-panel';
import { getScrollMemory } from '../components/reading-column/reading-column';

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

function session(partial: Partial<SessionRecord> & { id: string }): SessionRecord {
  return {
    kind: 'peer_chat',
    title: '互聊：甲 × 乙',
    participants: ['a', 'b'],
    status: 'active',
    createdAt: 1_700_000_000_000,
    lastEventAt: 1_700_000_000_000,
    closedAt: null,
    eventCount: 3,
    ...partial,
  };
}

function entry(partial: Partial<SessionHistoryEntry> & { id: string }): SessionHistoryEntry {
  return {
    cursor: partial.id,
    at: 1_700_000_000_000,
    author: '甲',
    text: '正文',
    tone: 'normal',
    ...partial,
  };
}

interface Harness {
  panel: StratSessionPanelElement;
  commands: HudCommand[];
  emit(state: WorldState): void;
  unmount(): void;
}

function mountPanel(history?: SessionHistoryPort): Harness {
  const subs = new Set<(state: WorldState) => void>();
  const commands: HudCommand[] = [];
  const deps: SessionPanelDeps = {
    adapter: {
      dispatch: (command) => { commands.push(command); },
      subscribe: (handler) => {
        subs.add(handler);
        return () => { subs.delete(handler); };
      },
    },
    ...(history ? { history } : {}),
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmountPanel = mountSessionPanel(deps, host);
  const panel = host.querySelector(SESSION_PANEL_TAG) as StratSessionPanelElement;
  if (!panel?.shadowRoot) throw new Error('会话面板未 upgrade（shadowRoot 为空）');
  return {
    panel,
    commands,
    emit: (state) => { subs.forEach((handler) => handler(state)); },
    unmount: () => { unmountPanel(); host.remove(); },
  };
}

const flush = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

function click(panel: StratSessionPanelElement, selector: string): void {
  const el = panel.shadowRoot?.querySelector<HTMLElement>(selector);
  if (!el) throw new Error(`点不到：${selector}`);
  el.click();
}

const entries = (panel: StratSessionPanelElement): Element[] =>
  Array.from(panel.shadowRoot?.querySelectorAll('[data-role="entry"]') ?? []);

const textOf = (panel: StratSessionPanelElement, role: string): string | null =>
  panel.shadowRoot?.querySelector(`[data-role="${role}"]`)?.textContent ?? null;

/** 抽屉里的阅读列列表（滚动容器）。 */
function readingList(panel: StratSessionPanelElement): HTMLElement | null {
  return panel.shadowRoot?.querySelector<HTMLElement>('[data-role="rc-list"]') ?? null;
}

/** 面板注入的全部样式表文本（阅读列的样式 + 面板自己的样式）。 */
function styleText(panel: StratSessionPanelElement): string {
  const root = panel.shadowRoot;
  if (!root) return '';
  return Array.from(root.querySelectorAll('style'))
    .map((el) => el.textContent ?? '')
    .join('\n');
}

const mounted: Harness[] = [];

afterEach(() => {
  while (mounted.length) mounted.pop()?.unmount();
});

/** 展开面板 → 广播一条会话 → 点开它的抽屉 → 等历史读完。 */
async function openDrawer(
  harness: Harness,
  record: SessionRecord,
): Promise<void> {
  if (harness.panel.collapsed) harness.panel.toggleCollapsed();
  harness.emit(makeState({ sessions: [record] }));
  harness.panel.expandSession(record.id);
  await flush();
}

describe('会话面板 · 历史抽屉接入阅读列', () => {
  test('抽屉历史经阅读列渲染：代码块与表格的 DOM 真在位（不是纯文本行）', async () => {
    const history: SessionHistoryPort = {
      loadSessionEvents: async () => [
        entry({
          id: 'e-1',
          author: '甲',
          text: ['看这段：', '', '```ts', 'const gate = await runGate();', '```'].join('\n'),
        }),
        entry({
          id: 'e-2',
          author: '乙',
          text: ['门禁结果：', '', '| 项 | 结果 |', '| --- | --- |', '| typecheck | 0 错 |'].join('\n'),
        }),
      ],
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(harness, session({ id: 's-md' }));

    // 阅读列的行（data-role 沿用 entry —— 渲染换了，契约没换）。
    expect(entries(harness.panel)).toHaveLength(2);
    const text = harness.panel.shadowRoot?.querySelector<HTMLElement>('[data-role="entry-text"]');
    expect(text).not.toBeNull();
    expect(text?.classList.contains('md-content')).toBe(true);

    // markdown 代码块 → 真 <pre><code>（不是转义后的纯文本）。
    expect(text?.querySelector('pre code')).not.toBeNull();
    expect(text?.querySelector('pre code')?.textContent).toContain('const gate = await runGate();');

    // markdown 表格 → 真 <table>（表头与表体都在）。
    const table = harness.panel.shadowRoot?.querySelector<HTMLElement>('[data-role="entry-text"] table');
    expect(table).not.toBeNull();
    expect(table?.querySelectorAll('th').length).toBeGreaterThan(0);
    expect(table?.textContent).toContain('typecheck');

    // 纯文本行不再是抽屉的渲染方式（老渲染器只出 .entry > .entry-text 纯文本）。
    expect(harness.panel.shadowRoot?.querySelector('.entry-text')).toBeNull();
  });

  test('代码块 / 表格**自己**横向滚（不撑破抽屉）—— 规则在样式表里钉住', async () => {
    const history: SessionHistoryPort = {
      loadSessionEvents: async () => [
        entry({ id: 'e-1', author: '甲', text: '```ts\nconst a = 1;\n```' }),
        entry({ id: 'e-2', author: '乙', text: '| a | b |\n| --- | --- |\n| 1 | 2 |' }),
      ],
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(harness, session({ id: 's-scroll' }));

    const css = styleText(harness.panel);
    // 阅读列自己的收口规则（pre / table 各自横向滚，绝不撑破外层）。
    expect(css).toMatch(/\.rc-text pre\s*\{[^}]*overflow-x:\s*auto/);
    expect(css).toMatch(/\.rc-text table\s*\{[^}]*overflow-x:\s*auto/);
    // 抽屉这一侧：宿主不设宽度上限（min-width: 0），滚动容器是阅读列的列表（上限 14em）。
    expect(css).toMatch(/\.drawer-reading\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.drawer-reading \.rc-list\s*\{[^}]*max-height:\s*14em/);
    // 抽屉体自己不再滚（双滚动条会让用户对不齐位置）。
    expect(css).toMatch(/\.drawer-body\s*\{[^}]*min-width:\s*0/);
    expect(css).not.toMatch(/\.drawer-body\s*\{[^}]*overflow:\s*auto/);
  });

  test('连续同身份消息合组、跨分钟插时间线', async () => {
    const base = new Date(2026, 0, 1, 14, 32, 0).getTime();
    const history: SessionHistoryPort = {
      loadSessionEvents: async () => [
        entry({ id: 'e-1', author: '甲', text: '一', at: base }),
        entry({ id: 'e-2', author: '甲', text: '二', at: base + 30_000 }), // 同一身份、同一分钟
        entry({ id: 'e-3', author: '乙', text: '三', at: base + 60_000 }), // 换身份 + 跨分钟
      ],
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(harness, session({ id: 's-timeline' }));

    const rows = entries(harness.panel);
    expect(rows.map((el) => el.getAttribute('data-opens-group'))).toEqual(['true', 'false', 'true']);
    // 跨分钟插一条分隔条（标签 = 那一刻的「HH:MM」）。
    const seps = Array.from(harness.panel.shadowRoot?.querySelectorAll('[data-role="entry-separator"]') ?? []);
    expect(seps).toHaveLength(1);
    expect(seps[0]?.textContent).toBe('14:33');
  });

  test('身份分野：本人=用户 / 会话事件=系统 / 其余=发言侧', async () => {
    const history: SessionHistoryPort = {
      loadCharacterChat: async () => [
        entry({ id: 'm-1', author: '我', text: '在的' }),
        entry({ id: 'm-2', author: '角色', text: '收到' }),
        entry({ id: 'm-3', author: '系统', text: '会话已建立' }),
      ],
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(
      harness,
      session({ id: 's-chat', kind: 'character_chat', participants: ['char-9'] }),
    );

    expect(
      entries(harness.panel).map((el) => el.getAttribute('data-rc-role')),
    ).toEqual(['user', 'agent', 'system']);
    // 纯函数口径也钉住（面板侧映射：认不出来的名字按发言侧，不猜）。
    expect(historyAuthorRole('我')).toBe('user');
    expect(historyAuthorRole('系统')).toBe('system');
    expect(historyAuthorRole('轮次')).toBe('system');
    expect(historyAuthorRole('阿尔法')).toBe('agent');
  });

  test('「从这里分叉」接线：钮在位 + 点一下只发一条 session.fork', async () => {
    const history: SessionHistoryPort = {
      loadSessionEvents: async () => [
        entry({ id: 'e-1', seq: 2, author: '甲', text: '先侦察' }),
        entry({ id: 'e-2', seq: 5, author: '乙', text: '我守北门' }),
      ],
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(harness, session({ id: 's-peer', kind: 'peer_chat' }));

    const buttons = Array.from(
      harness.panel.shadowRoot?.querySelectorAll('[data-action="fork"]') ?? []
    );
    expect(buttons).toHaveLength(2);
    expect(buttons.map((b) => b.getAttribute('data-at-seq'))).toEqual(['2', '5']);
    expect(buttons.map((b) => b.getAttribute('data-session'))).toEqual(['s-peer', 's-peer']);

    click(harness.panel, '[data-action="fork"][data-at-seq="5"]');
    expect(harness.commands).toEqual([
      { type: 'session.fork', sessionId: 's-peer', atSeq: 5 },
    ]);
  });

  test('既有动作一个没丢：加载更早 / 关闭', async () => {
    const calls: Array<{ sessionId: string; before?: string }> = [];
    const page = (n: number): SessionHistoryEntry[] =>
      Array.from({ length: 50 }, (_, i) => entry({ id: `e-${n}-${i}`, cursor: String(n * 100 + i) }));
    const history: SessionHistoryPort = {
      loadSessionEvents: async (sessionId, _limit, before) => {
        calls.push({ sessionId, before });
        return calls.length === 1 ? page(1) : page(0);
      },
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(harness, session({ id: 's-actions', kind: 'peer_chat' }));

    // 加载更早：仍带游标回读（真读口没换）。
    expect(harness.panel.shadowRoot?.querySelector('[data-action="load-earlier"]')).not.toBeNull();
    click(harness.panel, '[data-action="load-earlier"]');
    await flush();
    expect(calls.length).toBe(2);
    expect(calls[1]?.before).toBe('100');
    expect(harness.panel.historyEntries).toHaveLength(100);

    // 关闭：抽屉收起（动作还在）。
    click(harness.panel, '[data-action="close-drawer"]');
    expect(harness.panel.expandedSessionId).toBeNull();
  });

  test('长会话（200+ 条）：数据完整，DOM 条数有上限（窗口化 —— 不卡）', async () => {
    const history: SessionHistoryPort = {
      loadSessionEvents: async () =>
        Array.from({ length: 220 }, (_, i) =>
          entry({ id: `e-${i}`, author: i % 2 === 0 ? '甲' : '乙', text: `第 ${i} 条` }),
        ),
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(harness, session({ id: 's-long', kind: 'peer_chat' }));

    expect(harness.panel.historyEntries).toHaveLength(220);
    const rendered = entries(harness.panel).length;
    expect(rendered).toBeGreaterThan(0);
    expect(rendered).toBeLessThan(60);
  });

  test('滚动记忆：抽屉里滚过的位置记在阅读列的记忆表里（按会话分桶）', async () => {
    const history: SessionHistoryPort = {
      loadSessionEvents: async () => [
        entry({ id: 'e-1', author: '甲', text: '一' }),
        entry({ id: 'e-2', author: '乙', text: '二' }),
      ],
    };
    const harness = mountPanel(history);
    mounted.push(harness);
    await openDrawer(harness, session({ id: 's-memory', kind: 'peer_chat' }));

    const list = readingList(harness.panel);
    expect(list).not.toBeNull();
    // jsdom 没有布局 —— 把滚动相关尺寸手工钉上去（组件读的就是这几个值）。
    Object.defineProperty(list!, 'clientHeight', { value: 300, configurable: true });
    Object.defineProperty(list!, 'scrollHeight', { value: 900, configurable: true });
    let top = 0;
    Object.defineProperty(list!, 'scrollTop', {
      get: () => top,
      set: (v: number) => { top = v; },
      configurable: true,
    });
    list!.dispatchEvent(new Event('scroll'));
    list!.scrollTop = 450;
    list!.dispatchEvent(new Event('scroll'));

    const memory = getScrollMemory('session-panel');
    // 记的是**比例**：450 / (900 - 300) = 0.75（面板高度变了也不会指错地方）。
    expect(memory.recall('drawer:s-memory')).toBeCloseTo(0.75, 5);
    // 别的会话各记各的（记忆表限 5 条 —— 容量纪律）。
    expect(memory.recall('drawer:s-other')).toBeNull();
  });
});
