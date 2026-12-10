/**
 * 集成测试：Agent 侧栏 Web Component（hud/panels/agent-panel.ts）。
 * 覆盖：空/单选/编组三形态渲染、与 selection 的实时联动、三条交互 → HudCommand 经 adapter 派发、
 *   高频广播下的渲染判重、卸载后订阅释放、装配进 main-screen。
 * @jest-environment jsdom
 *
 * 面板是真组件（真 Shadow DOM、真事件链），替身只有 adapter 两个方法
 * —— 也就是 HUD 与总线之间的全部边界。断言打在"派发出了什么命令 / 画出了什么读数"上，不断言像素。
 */

import type { CharacterTask, HudCommand, UnitView, WorldState } from '../../core/types';
// core 真实的选择状态机（纯函数，零 IO）：取消选择的闭环用例用它把派发出的 unit.select 命令
// 落成下一份广播状态 —— 等价于 src/core/runtime.ts handleCommand('unit.select') 的裁决路径。
import { applySelectionAction } from '../../core/unit/selection';
import {
  AGENT_PANEL_TAG,
  mountAgentPanel,
  type AgentPanelDeps,
  type StratAgentPanelElement,
} from '../panels/agent-panel';
import { CAPABILITIES_UNEVALUATED_TEXT, buildContractTaskPrompt, CONTEXT_NOTE_OFF, CONTEXT_NOTE_ON } from '../panels/agent-catalog';
import { createMainScreen } from '../screens/main-screen';

const UNITS: UnitView[] = [
  {
    id: 'u-neo',
    name: 'Neo',
    status: 'busy',
    missionId: 'm-1',
    power: 72,
    characterId: 'c-neo',
    capabilities: {
      overall: 72,
      level: '优秀',
      dimensions: { offense: 80, defense: 60, mobility: 55, magic: 90, survivability: 65, utility: 40 },
    },
  },
  { id: 'u-trinity', name: 'Trinity', status: 'idle', missionId: null, power: 41 },
  { id: 'u-morpheus', name: 'Morpheus', status: 'offline', missionId: null, power: 12 },
];

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: UNITS,
    missions: [{ id: 'm-1', title: '联调 hello loop', phase: 'running', unitIds: ['u-neo'], createdAt: 1 }],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [{ id: 'c-neo', name: 'Neo 档案', persona: '严谨的实现者', level: 3, experience: 120 }],
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

const selected = (...ids: string[]): WorldState =>
  makeState({ selection: { unitIds: ids, previewUnitIds: [], revision: ids.length } });

interface Harness {
  readonly commands: HudCommand[];
  /** core 广播一份新状态（走 adapter.subscribe 的真实订阅链）。 */
  emit(state: WorldState): void;
  /** 当前挂着的订阅数（验证卸载后没有泄漏）。 */
  subscriberCount(): number;
  unmount(): void;
}

function mountPanel(
  depsExtra: Partial<AgentPanelDeps> = {}
): { panel: StratAgentPanelElement; host: HTMLElement; harness: Harness } {
  const commands: HudCommand[] = [];
  const subs = new Set<(state: WorldState) => void>();
  const deps: AgentPanelDeps = {
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      subs.add(handler);
      return () => { subs.delete(handler); };
    },
    ...depsExtra,
  };

  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmountPanel = mountAgentPanel(deps, host);
  const panel = host.querySelector(AGENT_PANEL_TAG) as StratAgentPanelElement;
  if (!panel?.shadowRoot) throw new Error('Agent 侧栏未 upgrade（shadowRoot 为空）');

  return {
    panel,
    host,
    harness: {
      commands,
      emit: (state) => { subs.forEach((handler) => handler(state)); },
      subscriberCount: () => subs.size,
      unmount: () => { unmountPanel(); host.remove(); },
    },
  };
}

/** 合同式派单（task_1796739400801_15）：只填目标时的 prompt（位置 / 交付走默认句）。 */
const contractPrompt = (goal: string): string =>
  buildContractTaskPrompt({ goal, location: '', delivery: '' });

/** 进 shadow DOM 点真实按钮：走组件自己的事件链，不直接调方法。 */
function clickAction(panel: StratAgentPanelElement, action: string, unitId: string): void {
  const btn = panel.shadowRoot?.querySelector<HTMLButtonElement>(
    `button[data-action="${action}"][data-unit="${unitId}"]`
  );
  if (!btn) throw new Error(`侧栏按钮未渲染: ${action}/${unitId}`);
  btn.click();
}

/** 表单按钮（task-submit/cancel）没有 data-unit，单独一个点击口。 */
function clickFormAction(panel: StratAgentPanelElement, action: string): void {
  const btn = panel.shadowRoot?.querySelector<HTMLButtonElement>(
    `button[data-action="${action}"]`
  );
  if (!btn) throw new Error(`表单按钮未渲染: ${action}`);
  btn.click();
}

/**
 * 模拟用户打字（@since v3.9，task_151）：赋值**并派发 input 事件**。
 *
 * why 必须派事件：「派发」按钮的可用态由 input/change 事件驱动重算
 *   （agent-panel.ts 的 syncSubmitState —— 空指令/缺站位时禁用 + 写明缺什么）。
 *   裸 `input.value = '…'` 不触发事件 → 按钮停在禁用态 → `.click()` 被吞 →
 *   命令端口收不到命令。口径与 chat-drawer 测试的 typeDraft 一致。
 */
function typeIssue(panel: StratAgentPanelElement, value: string): void {
  const input = panel.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="task-goal"]');
  if (!input) throw new Error('目标输入框未渲染');
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

const text = (panel: StratAgentPanelElement, role: string): string | null | undefined =>
  panel.shadowRoot?.querySelector(`[data-role="${role}"]`)?.textContent;

/** 全部 remove 按钮（详情按钮 + 编组行按钮）的文案，按文档序。 */
const removeLabels = (panel: StratAgentPanelElement): string[] =>
  Array.from(panel.shadowRoot?.querySelectorAll<HTMLButtonElement>('button[data-action="remove"]') ?? []).map(
    (button) => button.textContent ?? ''
  );

/**
 * 用 core 真实的选择状态机把一条 unit.select 命令落成下一份状态（选择集外的字段原样）。
 * 只接受 unit.select：取消选择的闭环用例只发这一种命令，别的命令进来说明用例写歪了。
 */
function applySelectCommand(state: WorldState, command: HudCommand): WorldState {
  if (command.type !== 'unit.select') throw new Error(`applySelectCommand 只模拟 unit.select，收到 ${command.type}`);
  const change = applySelectionAction(state.selection, { type: command.mode, unitIds: command.unitIds });
  return { ...state, selection: change.next };
}

let mounted: Array<() => void> = [];

afterEach(() => {
  mounted.forEach((dispose) => dispose());
  mounted = [];
  document.body.innerHTML = '';
});

describe('渲染：三种形态随选择集切换', () => {
  test('刚挂载（还没收到 state）显示等待态，不报错', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    expect(panel.mode).toBe('empty');
    expect(text(panel, 'summary')).toBe('等待世界状态…');
  });

  test('未选中 → 空态引导；单选 → 详情（名称/状态/任务/成长/能力）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(makeState());
    expect(panel.mode).toBe('empty');
    expect(text(panel, 'empty')).toContain('在战场上点选单位');

    harness.emit(selected('u-neo'));
    expect(panel.mode).toBe('single');
    expect(text(panel, 'summary')).toBe('Neo');
    expect(text(panel, 'unit-name')).toBe('Neo');
    expect(panel.shadowRoot?.querySelector('[data-role="status"]')?.getAttribute('data-status')).toBe('busy');
    expect(text(panel, 'status')).toBe('忙碌');
    // mission_34 R2：战力读数下掉（UnitView.power 运行时恒为 0，没有真实来源）—— 详情区不再有这一格
    expect(panel.shadowRoot?.querySelector('[data-role="power"]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('[data-role="detail"]')?.textContent).not.toContain('战力');
    expect(text(panel, 'mission')).toBe('联调 hello loop · 进行中');
    expect(text(panel, 'growth')).toBe('Neo 档案 · Lv.3 · EXP 120');
    expect(text(panel, 'cap-level')).toBe('优秀 72');

    // 能力六维按契约词表全画出来
    const bars = panel.shadowRoot?.querySelectorAll('[data-cap]');
    expect(Array.from(bars ?? []).map((b) => b.getAttribute('data-cap'))).toEqual([
      'offense', 'defense', 'mobility', 'magic', 'survivability', 'utility',
    ]);
  });

  test('多选 → 编组列表：每行带状态徽标、在办任务（无任务不渲染读数段）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo', 'u-trinity'));

    expect(panel.mode).toBe('group');
    expect(text(panel, 'summary')).toBe('已选中 2 个单位');
    expect(panel.visibleUnitIds).toEqual(['u-neo', 'u-trinity']);

    const row = panel.shadowRoot?.querySelector('.row[data-unit="u-neo"]');
    expect(row?.textContent).toContain('Neo');
    expect(row?.textContent).toContain('忙碌');
    // mission_34 R2：行内不再出现「战力 N」；读数段只留在办任务标题
    expect(row?.textContent).not.toContain('战力');
    expect(row?.querySelector('.row-meta')?.textContent).toBe('联调 hello loop');
    // 没有任务的单位：不渲染空的读数段（不补占位文案）
    const idleRow = panel.shadowRoot?.querySelector('.row[data-unit="u-trinity"]');
    expect(idleRow?.textContent).toContain('Trinity');
    expect(idleRow?.querySelector('.row-meta')).toBeNull();
    expect(row?.textContent).toContain('联调 hello loop');
  });

  test('单选 → 多选 → 单选 实时联动（core 一广播就跟着换形态）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    expect(panel.mode).toBe('single');

    harness.emit(selected('u-neo', 'u-trinity'));
    expect(panel.mode).toBe('group');
    expect(panel.visibleUnitIds).toEqual(['u-neo', 'u-trinity']);

    harness.emit(selected('u-neo'));
    expect(panel.mode).toBe('single');

    harness.emit(makeState());
    expect(panel.mode).toBe('empty');
  });

  test('能力数据缺失时显示「未评估 + 原因」，不拿战力冒充六维', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-trinity')); // 无 capabilities、无 characterId
    // mission_34 R2：「未评估」是状态，后面必须跟一个说得清的原因分句（不是「暂无」这类零信息文案）
    const capabilitiesText = text(panel, 'capabilities') ?? '';
    expect(capabilitiesText).toContain('未评估');
    expect(capabilitiesText).toMatch(/^未评估 —— 运行时还没有能力评估结果：.+$/);
    expect(capabilitiesText).toBe(CAPABILITIES_UNEVALUATED_TEXT);
    expect(
      panel.shadowRoot?.querySelector('[data-role="capabilities"]')?.getAttribute('data-state')
    ).toBe('unevaluated');
    // 仍不出六维条，也不拿战力 / 等级 / 经验顶替
    expect(panel.shadowRoot?.querySelectorAll('[data-cap]')).toHaveLength(0);
    expect(panel.shadowRoot?.querySelector('[data-role="cap-level"]')).toBeNull();
    expect(text(panel, 'growth')).toBe('未关联角色');
    expect(text(panel, 'mission')).toBe('无在办任务');
  });
});

describe('交互：一切经注入的 adapter 变成 HudCommand', () => {
  test('编组里点某行「查看详情」→ unit.select(set)', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo', 'u-trinity'));
    clickAction(panel, 'inspect', 'u-trinity');

    expect(harness.commands).toEqual([
      { type: 'unit.select', unitIds: ['u-trinity'], mode: 'set' },
    ]);
  });

  test('「聚焦」→ unit.focus（单选与编组两种形态都能点）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickAction(panel, 'focus', 'u-neo');

    harness.emit(selected('u-neo', 'u-trinity'));
    clickAction(panel, 'focus', 'u-trinity');

    expect(harness.commands).toEqual([
      { type: 'unit.focus', unitId: 'u-neo' },
      { type: 'unit.focus', unitId: 'u-trinity' },
    ]);
  });

  test('「取消选择」→ unit.select(toggle)，只带被点的那个 id（编组行按钮）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    const before = selected('u-neo', 'u-trinity', 'u-morpheus');
    harness.emit(before);
    clickAction(panel, 'remove', 'u-morpheus');

    expect(harness.commands).toEqual([
      { type: 'unit.select', unitIds: ['u-morpheus'], mode: 'toggle' },
    ]);

    // core 状态机裁决后的广播：被点的单位移出，其余两个仍在编组里
    const after = applySelectCommand(before, harness.commands[0]);
    expect(after.selection.unitIds).toEqual(['u-neo', 'u-trinity']);
    harness.emit(after);
    expect(panel.mode).toBe('group');
    expect(panel.visibleUnitIds).toEqual(['u-neo', 'u-trinity']);
    expect(panel.shadowRoot?.querySelector('.row[data-unit="u-morpheus"]')).toBeNull();
  });

  test('single 模式点「取消选择」→ 派发 toggle → core 状态机清空选择 → 面板回到无选中态', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    const before = selected('u-neo');
    harness.emit(before);
    expect(panel.mode).toBe('single');
    expect(removeLabels(panel)).toEqual(['取消选择']);

    const button = panel.shadowRoot?.querySelector<HTMLButtonElement>(
      'button[data-action="remove"][data-unit="u-neo"]'
    );
    expect(button?.textContent).toBe('取消选择');
    button?.click();

    // 1. 派发的命令：把唯一选中的单位 toggle 掉（不是 selection.reset、不是 set 空集）
    expect(harness.commands).toEqual([
      { type: 'unit.select', unitIds: ['u-neo'], mode: 'toggle' },
    ]);

    // 2. core 真实状态机对这条命令的裁决：选择集变空、revision +1
    const after = applySelectCommand(before, harness.commands[0]);
    expect(after.selection.unitIds).toEqual([]);
    expect(after.selection.revision).toBe(before.selection.revision + 1);

    // 3. 广播回来：面板回到无选中态（空态引导，没有详情、没有可点的 remove 按钮）
    harness.emit(after);
    expect(panel.mode).toBe('empty');
    expect(panel.visibleUnitIds).toEqual([]);
    expect(text(panel, 'summary')).toBe('未选中单位');
    expect(text(panel, 'empty')).toContain('在战场上点选单位');
    expect(panel.shadowRoot?.querySelector('[data-role="detail"]')).toBeNull();
    expect(removeLabels(panel)).toEqual([]);
  });

  test('编组只剩 2 个时取消其中一个 → 选择降为 1 个，面板切到 single 详情', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    const before = selected('u-neo', 'u-trinity');
    harness.emit(before);
    clickAction(panel, 'remove', 'u-trinity');

    const after = applySelectCommand(before, harness.commands[0]);
    expect(after.selection.unitIds).toEqual(['u-neo']);
    harness.emit(after);
    expect(panel.mode).toBe('single');
    expect(text(panel, 'unit-name')).toBe('Neo');
    expect(removeLabels(panel)).toEqual(['取消选择']);
  });

  test('详情按钮与编组行按钮的 remove 文案统一为「取消选择」，旧文案不再出现', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    expect(removeLabels(panel)).toEqual(['取消选择']);
    expect(panel.shadowRoot?.innerHTML).not.toContain('移出选择');

    harness.emit(selected('u-neo', 'u-trinity', 'u-morpheus'));
    expect(removeLabels(panel)).toEqual(['取消选择', '取消选择', '取消选择']);
    expect(panel.shadowRoot?.innerHTML).not.toContain('移出编组');
    expect(panel.shadowRoot?.innerHTML).not.toContain('移出选择');
  });

  test('编组行的「取消选择」带悬停说明；详情区的「取消选择」不带（single 模式下它就是清空选择）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo', 'u-trinity'));
    const rowRemove = panel.shadowRoot?.querySelector<HTMLButtonElement>(
      'button[data-action="remove"][data-unit="u-neo"]'
    );
    expect(rowRemove?.textContent).toBe('取消选择');
    expect(rowRemove?.getAttribute('title')).toBe('从当前选择里去掉这个单位');

    harness.emit(selected('u-neo'));
    const detailRemove = panel.shadowRoot?.querySelector<HTMLButtonElement>(
      'button[data-action="remove"][data-unit="u-neo"]'
    );
    expect(detailRemove?.textContent).toBe('取消选择');
    expect(detailRemove?.getAttribute('title')).toBeNull();
  });

  test('空态下点不到任何命令（没有按钮可点，也就没有命令）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(makeState());
    // body 里没有可点动作；表单按钮在外壳里但整块 hidden（点不到，也不产生命令）。
    expect(panel.shadowRoot?.querySelector('[data-role="body"] [data-action]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('[data-role="task-form"]')?.hasAttribute('hidden')).toBe(true);
    expect(harness.commands).toEqual([]);
  });
});

describe('渲染判重与资源清理', () => {
  test('重复收到同一份 state 不会重建 DOM（高频广播下的 perf 护栏）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    const state = selected('u-neo');
    harness.emit(state);
    const first = panel.shadowRoot?.querySelector('[data-role="unit-name"]');

    harness.emit({ ...state });
    const second = panel.shadowRoot?.querySelector('[data-role="unit-name"]');

    expect(second).toBe(first); // 同一个节点 = 没重建
  });

  test('选中单位的读数变了才重画（签名判重是真的在起作用）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    const first = panel.shadowRoot?.querySelector('[data-role="unit-name"]');
    // 没被选中的单位变了（选择集不变）→ 签名不变 → 不重画
    harness.emit(
      makeState({
        units: [...UNITS, { id: 'u-ghost', name: 'Ghost', status: 'error', missionId: null, power: 1 }],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    expect(panel.shadowRoot?.querySelector('[data-role="unit-name"]')).toBe(first);
    // 被选中的单位变了 → 必须重画
    harness.emit(
      makeState({
        units: UNITS.map((u) => (u.id === 'u-neo' ? { ...u, name: 'Neo II' } : u)),
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 2 },
      })
    );
    expect(panel.shadowRoot?.querySelector('[data-role="unit-name"]')).not.toBe(first);
    expect(text(panel, 'unit-name')).toBe('Neo II');
  });

  test('卸载后订阅被释放，不再响应后续广播（不泄漏监听器）', () => {
    const { panel, harness } = mountPanel();

    expect(harness.subscriberCount()).toBe(1);
    harness.unmount();
    expect(harness.subscriberCount()).toBe(0);

    const before = panel.mode;
    harness.emit(selected('u-neo'));
    expect(panel.mode).toBe(before);
  });

  test('反复挂载卸载不会把订阅堆起来', () => {
    for (let i = 0; i < 5; i++) {
      const { harness } = mountPanel();
      expect(harness.subscriberCount()).toBe(1);
      harness.unmount();
      expect(harness.subscriberCount()).toBe(0);
    }
  });
});

describe('装配进 main-screen（dev 页走的就是这条路径）', () => {
  test('主屏把命令面板与 Agent 侧栏并排挂上，共用同一条派发通道', () => {
    const commands: HudCommand[] = [];
    const subs = new Set<(state: WorldState) => void>();
    const adapter = {
      dispatch: (command: HudCommand) => { commands.push(command); },
      subscribe: (handler: (state: WorldState) => void) => {
        subs.add(handler);
        return () => { subs.delete(handler); };
      },
      mount: () => () => { /* 本用例不关心 core 订阅 */ },
      latest: null,
      // 皮肤真相（@since task_115）：主屏要读当前皮肤，装配用的假 adapter 也要给一份。
      themeId: 'default' as const,
      subscribeTheme: () => () => undefined,
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = createMainScreen(adapter).mount(host);

    const panel = host.querySelector(AGENT_PANEL_TAG) as StratAgentPanelElement;
    if (!panel?.shadowRoot) throw new Error('主屏未挂上 Agent 侧栏');

    // 走真实的订阅链广播：选中两个单位 → 侧栏切到编组形态
    subs.forEach((handler) => handler(selected('u-neo', 'u-trinity')));
    expect(panel.mode).toBe('group');
    expect(panel.visibleUnitIds).toEqual(['u-neo', 'u-trinity']);

    clickAction(panel, 'focus', 'u-neo');
    expect(commands).toEqual([{ type: 'unit.focus', unitId: 'u-neo' }]);

    unmount();
    host.remove();
    // 主屏卸载后面板随之退订，订阅归零
    expect(subs.size).toBe(0);
  });
});
// ============================================================================
// 派任务表单 + 队列可见性（@since v3.17，task_038）
// ============================================================================

describe('派任务表单：提交 → 命令端口，取消 → 清理', () => {
  const taskOf = (id: string, status: 'queued' | 'running', prompt: string): CharacterTask => ({
    id,
    characterId: 'c-neo',
    prompt,
    status,
    createdAt: Number(id.slice(1)),
    startedAt: null,
    endedAt: null,
    output: '',
  });

  /** 选中带角色的单位（u-neo → c-neo）并可选注入任务队列。 */
  const selectedWithTasks = (tasks?: CharacterTask[]): WorldState =>
    makeState({
      tasks,
      selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
    });

  const formOf = (panel: StratAgentPanelElement): HTMLElement | null =>
    panel.shadowRoot?.querySelector('[data-role="task-form"]') ?? null;

  /** 合同第一栏「目标」（单任务模式的必填输入；038 的文本框 task-input 现在只留给流水线模式）。 */
  const goalOf = (panel: StratAgentPanelElement): HTMLTextAreaElement | null =>
    panel.shadowRoot?.querySelector('[data-role="task-goal"]') ?? null;

  /** 往合同某一栏（data-role）写内容：赋值并派发 input 事件（同 typeIssue 的口径）。 */
  const typeContract = (panel: StratAgentPanelElement, role: string, value: string): void => {
    const field = panel.shadowRoot?.querySelector<HTMLTextAreaElement>(`[data-role="${role}"]`);
    if (!field) throw new Error(`合同输入框未渲染: ${role}`);
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /** 合同三栏的当前值，按 目标 / 位置 / 交付 的顺序。 */
  const contractValues = (panel: StratAgentPanelElement): (string | undefined)[] =>
    ['task-goal', 'task-location', 'task-delivery'].map(
      (role) => panel.shadowRoot?.querySelector<HTMLTextAreaElement>(`[data-role="${role}"]`)?.value
    );

  test('有角色的单位渲染「派任务」按钮；没角色的单位不渲染（也没有队列行）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    expect(panel.shadowRoot?.querySelector('button[data-action="task-open"]')).not.toBeNull();

    harness.emit(selected('u-trinity')); // 无 characterId
    expect(panel.shadowRoot?.querySelector('button[data-action="task-open"]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('[data-role="task-queue"]')).toBeNull();
  });

  test('打开 → textarea 可见且聚焦；提交 → task.assign 经命令端口发出，表单关闭清空', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickAction(panel, 'task-open', 'u-neo');

    const form = formOf(panel);
    const input = goalOf(panel);
    expect(form?.hidden).toBe(false);
    expect(input).not.toBeNull();
    // shadow DOM 焦点重定向：文档层 activeElement 是宿主，真正持焦的是 shadowRoot 里的 textarea
    // （jsdom 与浏览器同一口径），断言两者其一命中即可。
    expect(document.activeElement === input || panel.shadowRoot?.activeElement === input).toBe(true);

    input!.value = '  写一份周报并同步到知识库  ';
    input!.dispatchEvent(new Event('input', { bubbles: true }));
    typeContract(panel, 'task-location', '  知识库仓库 / docs/weekly  ');
    typeContract(panel, 'task-delivery', '周报落库并回链接');
    clickFormAction(panel, 'task-submit');

    // 合同式派单（task_1796739400801_15）：prompt = buildContractTaskPrompt 的固定三段，三栏都裁掉首尾空白
    expect(harness.commands).toEqual([
      {
        type: 'task.assign',
        characterId: 'c-neo',
        prompt: buildContractTaskPrompt({
          goal: '写一份周报并同步到知识库',
          location: '知识库仓库 / docs/weekly',
          delivery: '周报落库并回链接',
        }),
      },
    ]);
    // 三段的字面形状另钉一条（不拿被测函数自证）：首段「# 目标」，其后「## 位置」「## 交付」
    expect((harness.commands[0] as { prompt: string }).prompt).toBe(
      '# 写一份周报并同步到知识库\n\n## 位置\n知识库仓库 / docs/weekly\n\n## 交付\n周报落库并回链接'
    );
    expect(formOf(panel)?.hidden).toBe(true);
    expect(goalOf(panel)?.value).toBe('');
    expect(contractValues(panel)).toEqual(['', '', '']);
  });

  test('取消 → 不发命令，表单关闭且草稿清空', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickAction(panel, 'task-open', 'u-neo');
    goalOf(panel)!.value = '写到一半的草稿';
    typeContract(panel, 'task-location', 'src/hud');
    typeContract(panel, 'task-delivery', '写到一半的交付');
    clickFormAction(panel, 'task-cancel');

    expect(harness.commands).toEqual([]);
    expect(formOf(panel)?.hidden).toBe(true);
    expect(goalOf(panel)?.value).toBe('');
    // 合同三栏一并清空（草稿只是表单瞬时态，不造第二份任务状态）
    expect(contractValues(panel)).toEqual(['', '', '']);
  });

  test('空指令提交 → 不发命令，表单保持开着（用户接着写）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickAction(panel, 'task-open', 'u-neo');
    goalOf(panel)!.value = '   ';
    goalOf(panel)!.dispatchEvent(new Event('input', { bubbles: true }));
    clickFormAction(panel, 'task-submit');

    expect(harness.commands).toEqual([]);
    expect(formOf(panel)?.hidden).toBe(false);
  });

  test('Ctrl+Enter 在 textarea 里直接派发', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickAction(panel, 'task-open', 'u-neo');
    const input = goalOf(panel)!;
    input.value = '快捷键派发';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true })
    );

    expect(harness.commands).toEqual([
      { type: 'task.assign', characterId: 'c-neo', prompt: contractPrompt('快捷键派发') },
    ]);
    expect(formOf(panel)?.hidden).toBe(true);
  });

  test('三个合同输入框里 Ctrl+Enter 都直接派发（在位置 / 交付栏里按也走单任务提交）', () => {
    const roles = ['task-goal', 'task-location', 'task-delivery'];
    for (const role of roles) {
      const { panel, harness } = mountPanel();
      mounted.push(harness.unmount);

      harness.emit(selected('u-neo'));
      clickAction(panel, 'task-open', 'u-neo');
      typeContract(panel, 'task-goal', '补回归用例');
      typeContract(panel, 'task-location', 'src/hud');
      const field = panel.shadowRoot?.querySelector<HTMLTextAreaElement>(`[data-role="${role}"]`);
      if (!field) throw new Error(`合同输入框未渲染: ${role}`);
      // 目标栏按 Cmd+Enter（metaKey），另外两栏按 Ctrl+Enter：两种修饰键都认
      field.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          ctrlKey: role !== 'task-goal',
          metaKey: role === 'task-goal',
          bubbles: true,
          cancelable: true,
        })
      );

      expect(harness.commands).toEqual([
        {
          type: 'task.assign',
          characterId: 'c-neo',
          prompt: buildContractTaskPrompt({ goal: '补回归用例', location: 'src/hud', delivery: '' }),
        },
      ]);
      expect(formOf(panel)?.hidden).toBe(true);
    }
  });

  test('单任务模式的派发可用态只看「目标」：空目标禁用并写明缺什么，只写位置 / 交付仍派不出去', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickAction(panel, 'task-open', 'u-neo');
    const submit = panel.shadowRoot?.querySelector<HTMLButtonElement>('button[data-action="task-submit"]');
    expect(submit?.disabled).toBe(true);
    expect(submit?.getAttribute('title')).toContain('先写目标：要它做成什么');

    typeContract(panel, 'task-location', 'src/hud');
    typeContract(panel, 'task-delivery', '测试全绿');
    expect(submit?.disabled).toBe(true);

    typeContract(panel, 'task-goal', '   ');
    expect(submit?.disabled).toBe(true);
    clickFormAction(panel, 'task-submit');
    expect(harness.commands).toEqual([]);
    expect(formOf(panel)?.hidden).toBe(false);

    typeContract(panel, 'task-goal', '补一条回归用例');
    expect(submit?.disabled).toBe(false);
    expect(submit?.getAttribute('title')).toBeNull();
  });

  test('切换单位/清空选择 → 表单自动收起（表单不跨单位存活）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickAction(panel, 'task-open', 'u-neo');
    goalOf(panel)!.value = '半截草稿';

    harness.emit(selected('u-neo', 'u-trinity')); // 切到编组 → 目标单位不再是单选详情
    expect(formOf(panel)?.hidden).toBe(true);
    expect(goalOf(panel)?.value).toBe('');
    expect(harness.commands).toEqual([]);
  });

  test('表单开着时无关广播不冲掉草稿（表单在外壳，不随 body 重建）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selectedWithTasks([taskOf('t1', 'running', '正在跑')]));
    clickAction(panel, 'task-open', 'u-neo');
    goalOf(panel)!.value = '打了一半';

    // 一次真实的状态广播（未选中单位有变化 → 签名不变；即便签名变了，表单也不重建）
    harness.emit(selectedWithTasks([taskOf('t1', 'running', '正在跑')]));
    expect(goalOf(panel)?.value).toBe('打了一半');
    expect(formOf(panel)?.hidden).toBe(false);

    // 队列读数变了 → body 重画，但 textarea 是外壳节点，草稿仍在
    harness.emit(selectedWithTasks([taskOf('t1', 'running', '正在跑'), taskOf('t2', 'queued', '新排的')]));
    expect(goalOf(panel)?.value).toBe('打了一半');
    expect(text(panel, 'task-queue')).toContain('+1');
  });
});

// ============================================================================
// 队列完整列表：取消按钮与重派按钮（@since v3.23，task_047）
// ============================================================================

describe('队列完整列表：徽标 + 取消/重派按钮的条件渲染与命令派发', () => {
  const taskOf = (
    id: string,
    status: CharacterTask['status'],
    prompt: string
  ): CharacterTask => ({
    id,
    characterId: 'c-neo',
    prompt,
    status,
    createdAt: Number(id.slice(1)),
    startedAt: null,
    endedAt: null,
    output: '',
  });

  const selectedWithTasks = (tasks: readonly CharacterTask[]): WorldState =>
    makeState({
      tasks: [...tasks],
      selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
    });

  const clickTaskAction = (panel: StratAgentPanelElement, action: string, taskId: string): void => {
    const btn = panel.shadowRoot?.querySelector<HTMLButtonElement>(
      `button[data-action="${action}"][data-task="${taskId}"]`
    );
    if (!btn) throw new Error(`队列按钮未渲染: ${action}/${taskId}`);
    btn.click();
  };

  test('每条任务带状态徽标；取消按钮仅 queued，重派按钮仅 failed（running 点不到即提示）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(
      selectedWithTasks([
        taskOf('t1', 'queued', '排队的任务'),
        taskOf('t2', 'running', '正在跑的'),
        taskOf('t3', 'failed', '失败的任务'),
        taskOf('t4', 'completed', '完成的'),
        taskOf('t5', 'cancelled', '取消的'),
      ])
    );

    const items = panel.shadowRoot?.querySelectorAll('.task-item') ?? [];
    expect(Array.from(items).map((el) => el.getAttribute('data-task'))).toEqual([
      't1', 't2', 't5', 't4', 't3', // 在办 FIFO 序在前，终态按时间倒序在后（新的在前）
    ]);
    expect(items[0].querySelector('.task-badge')?.textContent).toContain('排队中');
    expect(items[1].querySelector('.task-badge')?.textContent).toContain('执行中');
    // items[2] = t5 cancelled / items[3] = t4 completed / items[4] = t3 failed
    expect(items[2].querySelector('.task-badge')?.textContent).toContain('已取消');
    expect(items[4].querySelector('.task-badge')?.textContent).toContain('已失败');

    // 取消按钮只在 queued 条目上；重派按钮只在 failed 条目上
    expect(panel.shadowRoot?.querySelector('button[data-action="task-queue-cancel"][data-task="t1"]')).not.toBeNull();
    expect(panel.shadowRoot?.querySelector('button[data-action="task-queue-cancel"][data-task="t2"]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('button[data-action="task-queue-cancel"][data-task="t3"]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('button[data-action="task-reassign"][data-task="t3"]')).not.toBeNull();
    expect(panel.shadowRoot?.querySelector('button[data-action="task-reassign"][data-task="t1"]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('button[data-action="task-reassign"][data-task="t4"]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('button[data-action="task-reassign"][data-task="t5"]')).toBeNull();
  });

  test('点「取消」→ task.cancel 经命令端口发出（载荷是任务 id）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selectedWithTasks([taskOf('t1', 'queued', '排队的任务')]));
    clickTaskAction(panel, 'task-queue-cancel', 't1');

    expect(harness.commands).toEqual([{ type: 'task.cancel', taskId: 't1' }]);
  });

  test('点「重派」→ task.assign 同 prompt 新任务（复用派发表单的命令构造，prompt 是全文）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    const longPrompt = '重写这份很长的侦察报告并同步到知识库'.repeat(3);
    harness.emit(selectedWithTasks([taskOf('t1', 'failed', longPrompt)]));
    clickTaskAction(panel, 'task-reassign', 't1');

    expect(harness.commands).toEqual([
      { type: 'task.assign', characterId: 'c-neo', prompt: longPrompt },
    ]);
  });

  test('无任务的角色不渲染列表区（读数「空闲」，没有空列表壳）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selectedWithTasks([]));
    expect(text(panel, 'task-queue')).toBe('空闲');
    expect(panel.shadowRoot?.querySelector('[data-role="task-list"]')).toBeNull();
  });

  test('取消落地后（相位广播）列表重画：取消按钮消失，徽标变「已取消」（签名覆盖条目变化）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selectedWithTasks([taskOf('t1', 'queued', '排队的任务')]));
    const before = panel.shadowRoot?.querySelector('.task-item');
    expect(before?.getAttribute('data-status')).toBe('queued');

    harness.emit(
      selectedWithTasks([
        { ...taskOf('t1', 'cancelled', '排队的任务'), endedAt: 9, output: '任务在排队时被取消' },
      ])
    );
    const after = panel.shadowRoot?.querySelector('.task-item');
    expect(after).not.toBe(before);
    expect(after?.getAttribute('data-status')).toBe('cancelled');
    expect(after?.querySelector('.task-badge')?.textContent).toContain('已取消');
    expect(panel.shadowRoot?.querySelector('button[data-action="task-queue-cancel"]')).toBeNull();
  });
});

describe('队列可见性：当前任务摘要 + 排队数', () => {
  const taskOf = (id: string, status: 'queued' | 'running', prompt: string): CharacterTask => ({
    id,
    characterId: 'c-neo',
    prompt,
    status,
    createdAt: Number(id.slice(1)),
    startedAt: null,
    endedAt: null,
    output: '',
  });

  test('running 优先显示；排队数以 +N 呈现；无任务显示空闲', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(
      makeState({
        tasks: [taskOf('t1', 'queued', '先排的'), taskOf('t2', 'running', '正在跑的任务'), taskOf('t3', 'queued', '后又排的')],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    expect(text(panel, 'task-queue')).toContain('正在跑的任务');
    expect(text(panel, 'queue-badge')).toBe('+2');

    harness.emit(makeState({ selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 } }));
    expect(text(panel, 'task-queue')).toBe('空闲');
  });

  test('长指令 40 字截断（卡片读数不撑爆）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(
      makeState({
        tasks: [taskOf('t1', 'running', '长'.repeat(60))],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    const summary = text(panel, 'task-queue') ?? '';
    expect(summary.length).toBe(41); // 40 字 + 省略号
    expect(summary.endsWith('…')).toBe(true);
  });
});


// ============================================================================
// 审批卡（task_049）：awaiting_approval 任务 → 计划全文 + 批准 / 驳回
// ============================================================================

describe('审批卡：条件渲染与命令派发（task_049）', () => {
  const taskOf = (
    id: string,
    status: CharacterTask['status'],
    patch: Partial<CharacterTask> = {}
  ): CharacterTask => ({
    id,
    characterId: 'c-neo',
    prompt: '重构登录模块',
    status,
    createdAt: Number(id.slice(1)),
    startedAt: null,
    endedAt: null,
    output: '',
    ...patch,
  });

  const selectedWithTasks = (tasks: readonly CharacterTask[]): WorldState =>
    makeState({
      tasks: [...tasks],
      selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
    });

  const clickTaskAction = (panel: StratAgentPanelElement, action: string, taskId: string): void => {
    const btn = panel.shadowRoot?.querySelector<HTMLButtonElement>(
      `button[data-action="${action}"][data-task="${taskId}"]`
    );
    if (!btn) throw new Error(`审批按钮未渲染: ${action}/${taskId}`);
    btn.click();
  };

  test('awaiting 任务 → 审批卡渲染计划全文与指令摘要；批准 / 驳回按钮在卡上', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(
      selectedWithTasks([taskOf('t1', 'awaiting_approval', { plan: '一、摸底\n二、动手' })])
    );

    const card = panel.shadowRoot?.querySelector('[data-role="approval-card"][data-task="t1"]');
    expect(card).not.toBeNull();
    expect(card?.querySelector('.approval-plan')?.textContent).toContain('一、摸底\n二、动手');
    expect(card?.querySelector('.approval-head')?.textContent).toContain('计划待审批');
    expect(card?.querySelector('.approval-summary')?.textContent).toContain('重构登录模块');
    // 计划是 pre-wrap 展示（不折叠不截断 —— 逐条核对才是审批）
    expect(card?.querySelector('.approval-plan')?.getAttribute('class')).toContain('approval-plan');
    expect(panel.shadowRoot?.querySelector('button[data-action="task-approve"][data-task="t1"]')).not.toBeNull();
    expect(panel.shadowRoot?.querySelector('button[data-action="task-reject"][data-task="t1"]')).not.toBeNull();
  });

  test('点批准 → dispatch(task.approve)；点驳回 → dispatch(task.reject)', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selectedWithTasks([taskOf('t2', 'awaiting_approval', { plan: 'p' })]));
    clickTaskAction(panel, 'task-approve', 't2');
    expect(harness.commands.at(-1)).toEqual({ type: 'task.approve', taskId: 't2' });

    clickTaskAction(panel, 'task-reject', 't2');
    expect(harness.commands.at(-1)).toEqual({ type: 'task.reject', taskId: 't2' });
  });

  test('相位翻转卡即消失：批准回 running / 驳回成 failed 都不再有审批卡', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selectedWithTasks([taskOf('t3', 'awaiting_approval', { plan: 'p' })]));
    expect(panel.shadowRoot?.querySelector('[data-role="approval-card"]')).not.toBeNull();

    harness.emit(selectedWithTasks([taskOf('t3', 'running', { plan: 'p' })]));
    expect(panel.shadowRoot?.querySelector('[data-role="approval-card"]')).toBeNull();

    // 驳回路径同理：failed 后队列里还有这条（带已失败徽标），但审批卡没了
    harness.emit(selectedWithTasks([taskOf('t4', 'awaiting_approval', { plan: 'p' })]));
    harness.emit(selectedWithTasks([taskOf('t4', 'failed', { output: '计划被驳回', plan: 'p' })]));
    expect(panel.shadowRoot?.querySelector('[data-role="approval-card"]')).toBeNull();
    expect(panel.shadowRoot?.querySelector('.task-item[data-task="t4"] .task-badge')?.textContent).toContain('已失败');
  });

  test('无 awaiting 任务（或未选单位）→ 不渲染审批卡；计划里的 HTML 转义后展示', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selectedWithTasks([taskOf('t5', 'running')]));
    expect(panel.shadowRoot?.querySelector('[data-role="approval-card"]')).toBeNull();

    // 计划里带标签字符 → 转义进文本节点，不进 DOM（escapeHtml 口径与队列摘要同款）
    harness.emit(selectedWithTasks([taskOf('t6', 'awaiting_approval', { plan: '<script>evil()</script>' })]));
    const plan = panel.shadowRoot?.querySelector('[data-role="approval-card"] .approval-plan');
    expect(plan?.textContent).toContain('<script>evil()</script>');
    expect(panel.shadowRoot?.querySelector('[data-role="approval-card"] script')).toBeNull();
  });
});

// ============================================================================
// 「交给谁」选择器（@since v3.26，task_050）
// ============================================================================

describe('派发智能推荐：「交给谁」选择器（task_050）', () => {
  /** 两角色档案：c-neo=kimi（表单角色，忙）；c-trin=openclaw（空闲+专属预设 → 推荐）。 */
  const boundState = (tasks: CharacterTask[]): WorldState =>
    makeState({
      characters: [
        { id: 'c-neo', name: 'Neo', persona: '', level: 3, experience: 120, agentKind: 'kimi' },
        { id: 'c-trin', name: 'Trinity', persona: '', level: 1, experience: 0, agentKind: 'openclaw' },
      ],
      tasks,
      selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
    });

  const runningOn = (characterId: string): CharacterTask => ({
    id: `t-${characterId}`,
    characterId,
    prompt: '在办的活',
    status: 'running',
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
  });

  /** 进 shadow DOM 点候选人卡（data-character 口径，与单位按钮的 data-unit 不同）。 */
  const clickAssignee = (panel: StratAgentPanelElement, action: string, character?: string): void => {
    const selector = character
      ? `button[data-action="${action}"][data-character="${character}"]`
      : `button[data-action="${action}"]`;
    const btn = panel.shadowRoot?.querySelector<HTMLButtonElement>(selector);
    if (!btn) throw new Error(`候选人卡未渲染: ${action}/${character ?? ''}`);
    btn.click();
  };

  const assigneeCards = (panel: StratAgentPanelElement): NodeListOf<HTMLElement> | undefined =>
    panel.shadowRoot?.querySelectorAll('[data-role="assignee-list"] .assignee');

  const hintText = (panel: StratAgentPanelElement): string | null | undefined =>
    panel.shadowRoot?.querySelector('[data-role="queue-hint"]')?.textContent;

  const hintHidden = (panel: StratAgentPanelElement): boolean | undefined =>
    panel.shadowRoot?.querySelector<HTMLElement>('[data-role="queue-hint"]')?.hidden;

  test('表单打开：自动卡缺省选中；候选人按推荐排序（推荐角标在第一位）+ kind 徽标 + 忙闲读数', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    // neo 在办 2 条（忙），trin 空闲 → trin 是推荐人（idle 加分压过）
    harness.emit(boundState([runningOn('c-neo'), { ...runningOn('c-neo'), id: 't-neo-2', status: 'queued' }]));
    clickAction(panel, 'task-open', 'u-neo');

    const cards = assigneeCards(panel)!;
    // 自动卡（第一位）缺省选中；其后是按推荐排序的候选卡
    expect(cards[0]?.querySelector('.assignee-name')?.textContent).toContain('自动（推荐）');
    expect(cards[0]?.classList.contains('selected')).toBe(true);
    // trin（推荐）在 neo 前：推荐角标 + kind 徽标 + 空闲读数
    const reco = cards[1]!;
    expect(reco.querySelector('.assignee-reco')?.textContent).toBe('推荐');
    expect(reco.querySelector('.assignee-kind')?.textContent).toBe('OpenClaw');
    expect(reco.querySelector('.assignee-busy')?.textContent).toBe('空闲');
    // neo（表单角色）排后：忙闲读数 = 队列长度
    const busy = cards[2]!;
    expect(busy.getAttribute('data-character')).toBe('c-neo');
    expect(busy.querySelector('.assignee-busy')?.textContent).toBe('排队 2');
  });

  test('自动提交：推荐人 ≠ 表单角色 → 命令带 targetCharacterId 直达推荐人队列', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState([runningOn('c-neo')]));
    clickAction(panel, 'task-open', 'u-neo');
    goalOfPanel(panel)!.value = '侦察北门';
    goalOfPanel(panel)!.dispatchEvent(new Event('input', { bubbles: true }));

    clickFormAction(panel, 'task-submit');
    expect(harness.commands).toEqual([
      { type: 'task.assign', characterId: 'c-neo', prompt: contractPrompt('侦察北门'), targetCharacterId: 'c-trin' },
    ]);
  });

  test('手动指定：点候选人卡切换选中；提交直达所选角色；「自动」卡可切回', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState([])); // 两人都空闲：推荐 = trin（专属加分），自动解析仍走 trin
    clickAction(panel, 'task-open', 'u-neo');

    // 手动选 neo：自动卡失选，neo 卡选中
    clickAssignee(panel, 'task-target', 'c-neo');
    const cards = assigneeCards(panel)!;
    expect(cards[0]?.classList.contains('selected')).toBe(false);
    expect(cards[2]?.classList.contains('selected')).toBe(true);

    goalOfPanel(panel)!.value = '手动派给 Neo';
    goalOfPanel(panel)!.dispatchEvent(new Event('input', { bubbles: true }));
    clickFormAction(panel, 'task-submit');
    // 指定 = 表单角色 → 载荷最小化（不带 targetCharacterId，缺省即本人）
    expect(harness.commands).toEqual([{ type: 'task.assign', characterId: 'c-neo', prompt: contractPrompt('手动派给 Neo') }]);

    // 再开一次：手动选择不跨表单存活（自动回缺省）
    clickAction(panel, 'task-open', 'u-neo');
    expect(assigneeCards(panel)![0]?.classList.contains('selected')).toBe(true);
  });

  test('全忙提示：全员在办 → 队列长度 + 历史均值预计；无历史 → 未知；空闲目标不显示', async () => {
    // neo 排队 2 条、trin 在办 1 条（全忙）；stats：trin 均值 10 分钟，neo 无行
    const statsDeferred = { calls: 0 };
    const { panel, harness } = mountPanel({
      taskStats: async () => {
        statsDeferred.calls += 1;
        return [
          { characterId: 'c-trin', completed: 9, failed: 1, avgDurationMs: 10 * 60_000 },
        ];
      },
    });
    mounted.push(harness.unmount);

    harness.emit(
      boundState([runningOn('c-neo'), { ...runningOn('c-neo'), id: 't-neo-2', status: 'queued' }, runningOn('c-trin')])
    );
    clickAction(panel, 'task-open', 'u-neo');

    // 打开即刷新一次统计（task_050 ⑤：打开时刷新，不做实时订阅）
    await Promise.resolve();
    expect(statsDeferred.calls).toBe(1);

    // 自动目标 = 推荐第一位（同分全忙 → 在办少的 trin 在前）：提示它的排队预计
    expect(hintHidden(panel)).toBe(false);
    expect(hintText(panel)).toContain('Trinity 队列 1 条 · 预计 ~10 分钟');

    // 手动选 neo（无历史）→ 预计「未知」，队列读数跟上
    clickAssignee(panel, 'task-target', 'c-neo');
    expect(hintText(panel)).toContain('Neo 队列 2 条 · 预计未知');

    // 手动切回自动卡 → 提示回到推荐人
    clickAssignee(panel, 'task-target-auto');
    expect(hintText(panel)).toContain('Trinity 队列 1 条 · 预计 ~10 分钟');
  });

  test('统计到达后卡片更新（成功率读数）且不打草稿；无 provider 不炸（中性降级）', async () => {
    // 手写 deferred（不用 let 赋值收 resolve：闭包赋值在控制流分析里不可见，调用点会被窄化成 never）
    const deferred: {
      resolve: ((rows: readonly { characterId: string; completed: number; failed: number; avgDurationMs: number | null }[]) => void) | null;
    } = { resolve: null };
    const pending = new Promise<readonly { characterId: string; completed: number; failed: number; avgDurationMs: number | null }[] | null>(
      (resolve) => {
        deferred.resolve = resolve;
      }
    );
    const { panel, harness } = mountPanel({
      taskStats: () => pending,
    });
    mounted.push(harness.unmount);

    harness.emit(boundState([]));
    clickAction(panel, 'task-open', 'u-neo');
    goalOfPanel(panel)!.value = '打了一半';

    // 统计未到达：无成功率段（中性降级不编数）
    expect(assigneeCards(panel)![1]?.querySelector('.assignee-reason')?.textContent).not.toContain('成功率');

    // 统计到达：推荐卡补上成功率段；textarea 草稿不受影响（统计不在忙闲签名里，强制重画）
    deferred.resolve?.([{ characterId: 'c-trin', completed: 86, failed: 14, avgDurationMs: null }]);
    await Promise.resolve();
    await Promise.resolve();
    expect(assigneeCards(panel)![1]?.querySelector('.assignee-reason')?.textContent).toContain('成功率 86%');
    expect(goalOfPanel(panel)?.value).toBe('打了一半');
  });

  test('忙闲实时：表单开着，别的角色任务变化 → 卡片读数跟上（不依赖选中单位的签名）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState([]));
    clickAction(panel, 'task-open', 'u-neo');
    // trin 空闲读数（按 data-character 定位 —— 排序会随忙闲洗牌，下标不是稳定锚点）
    const busyOf = (characterId: string): string | null | undefined =>
      panel.shadowRoot
        ?.querySelector(`.assignee[data-character="${characterId}"] .assignee-busy`)?.textContent;
    expect(busyOf('c-trin')).toBe('空闲');

    // trin 接了活（选中单位 neo 的读数没变 —— 面板签名不变，但承接人签名变了）：
    // 卡片实时跟上，且推荐排序换位（neo 空闲升到 trin 前）
    harness.emit(boundState([runningOn('c-trin')]));
    expect(busyOf('c-trin')).toBe('排队 1');
    expect(busyOf('c-neo')).toBe('空闲');
  });

  test('无已绑定角色：空态提示 + 提交退 038 行为（派给表单角色）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    // c-neo 未绑定 agentKind（基础 fixture）→ 无候选
    harness.emit(selected('u-neo'));
    clickAction(panel, 'task-open', 'u-neo');
    expect(panel.shadowRoot?.querySelector('[data-role="assignee-list"]')?.textContent).toContain('暂无已绑定');

    goalOfPanel(panel)!.value = '老路径';
    goalOfPanel(panel)!.dispatchEvent(new Event('input', { bubbles: true }));
    clickFormAction(panel, 'task-submit');
    expect(harness.commands).toEqual([{ type: 'task.assign', characterId: 'c-neo', prompt: contractPrompt('老路径') }]);
  });
});

/** 测试内小工具：合同第一栏「目标」textarea（与本文件上方 describe 的 goalOf 同款，命名避开冲突）。 */
function goalOfPanel(panel: StratAgentPanelElement): HTMLTextAreaElement | null {
  return panel.shadowRoot?.querySelector('[data-role="task-goal"]') ?? null;
}

// ============================================================================
// 上下文注入开关（@since v3.29，task_053）：角色卡开关位 → HudCommand
// ============================================================================

describe('上下文注入开关（task_053）', () => {
  /** 按 data-character 点开关钮（开关钮不带 data-unit）。 */
  const clickContextToggle = (panel: StratAgentPanelElement, characterId: string): void => {
    const btn = panel.shadowRoot?.querySelector<HTMLButtonElement>(
      `button[data-action="context-toggle"][data-character="${characterId}"]`
    );
    if (!btn) throw new Error('上下文开关钮未渲染');
    btn.click();
  };

  const contextToggleOf = (panel: StratAgentPanelElement): HTMLButtonElement | null =>
    panel.shadowRoot?.querySelector<HTMLButtonElement>('button[data-action="context-toggle"]') ?? null;

  /** 开关钮下方的说明行（task_1796739400801_15）。 */
  const contextNoteOf = (panel: StratAgentPanelElement): HTMLElement | null =>
    panel.shadowRoot?.querySelector<HTMLElement>('[data-role="context-note"]') ?? null;

  test('关联角色的单位渲染开关钮（读数随广播：开 → 关）与说明行；无角色单位两者都不渲染', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    expect(contextToggleOf(panel)).not.toBeNull();
    expect(contextToggleOf(panel)?.textContent).toContain('上下文：开');
    expect(contextNoteOf(panel)?.textContent).toBe(CONTEXT_NOTE_ON);

    // 广播关掉的真相 → 签名含 contextEnabled → 按钮读数与说明行跟着走（本地不存第二份）
    const offState = selected('u-neo');
    offState.characters = [{ ...(offState.characters[0] as NonNullable<WorldState['characters'][number]>), contextEnabled: false }];
    harness.emit(offState);
    expect(contextToggleOf(panel)?.textContent).toContain('上下文：关');
    expect(contextNoteOf(panel)?.textContent).toBe(CONTEXT_NOTE_OFF);

    harness.emit(selected('u-trinity')); // 无 characterId → 无开关位
    expect(contextToggleOf(panel)).toBeNull();
    expect(contextNoteOf(panel)).toBeNull();
  });

  test('点击 → character.contextEnabled.update 取反派发（enabled = 目标值）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(selected('u-neo'));
    clickContextToggle(panel, 'c-neo');
    expect(harness.commands).toEqual([
      { type: 'character.contextEnabled.update', characterId: 'c-neo', enabled: false },
    ]);

    // 广播回来已是关 → 再点 → 派发开
    const offState = selected('u-neo');
    offState.characters = [{ ...(offState.characters[0] as NonNullable<WorldState['characters'][number]>), contextEnabled: false }];
    harness.emit(offState);
    expect(contextNoteOf(panel)?.textContent).toBe(CONTEXT_NOTE_OFF);
    clickContextToggle(panel, 'c-neo');
    expect(harness.commands[1]).toEqual({
      type: 'character.contextEnabled.update',
      characterId: 'c-neo',
      enabled: true,
    });
  });
});

describe('派任务表单：打开后送进可视区（mission_1796740696927_17）', () => {
  /**
   * scrollIntoView 替身：jsdom 没实现它 —— 这里只记「谁被送、带什么入参」，不滚屏。
   * 装在 Element.prototype 上：Shadow DOM 里的元素同属一个 realm，查原型链就命中。
   */
  const originalScrollIntoView = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  const sent: Element[] = [];
  const sentArgs: Array<boolean | ScrollIntoViewOptions | undefined> = [];
  const formOf = (panel: StratAgentPanelElement): HTMLElement | null | undefined =>
    panel.shadowRoot?.querySelector<HTMLElement>('[data-role="task-form"]');

  /** 进 shadow DOM 点任意选择器命中的第一个按钮（预设卡带 data-preset，clickFormAction 选不到）。 */
  const clickSelector = (panel: StratAgentPanelElement, selector: string): void => {
    const button = panel.shadowRoot?.querySelector<HTMLButtonElement>(selector);
    if (!button) throw new Error(`表单按钮未渲染: ${selector}`);
    button.click();
  };

  /** 有 agentKind 的角色档案：候选人卡片（「交给谁」）要它才渲染。 */
  const boundState = (unitStatus: UnitView['status'] = 'busy'): WorldState => {
    const state = makeState({
      characters: [{ id: 'c-neo', name: 'Neo', persona: '', level: 3, experience: 120, agentKind: 'kimi' }],
    });
    return {
      ...state,
      units: [{ ...UNITS[0]!, status: unitStatus }, ...UNITS.slice(1)],
      selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
    };
  };

  beforeEach(() => {
    sent.length = 0;
    sentArgs.length = 0;
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions): void {
      sent.push(this);
      sentArgs.push(arg);
    };
  });

  afterEach(() => {
    if (originalScrollIntoView) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScrollIntoView);
    else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  test('点「派任务」打开 → 表单被送进可视区一次（入参只有 block: nearest）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState());
    expect(sent).toHaveLength(0);

    clickAction(panel, 'task-open', 'u-neo');

    expect(formOf(panel)?.hidden).toBe(false);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBe(formOf(panel));
    // toEqual（不是 toMatchObject）：入参里**没有** behavior —— 任何动效档下都不平滑滚动。
    expect(sentArgs[0]).toEqual({ block: 'nearest' });
  });

  test('表单开着切模式 → 每次各送一次（切流水线实测 +78.3px，不送按钮被栏裁掉）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState());
    clickAction(panel, 'task-open', 'u-neo');
    expect(sent).toHaveLength(1);

    // 切流水线：表单变高 → 再送一次
    clickFormAction(panel, 'form-mode-pipeline');
    expect(sent).toHaveLength(2);

    // 切回单任务：同理（内容变矮后浏览器自己夹回，已在可视区 = no-op，但口径一致）
    clickFormAction(panel, 'form-mode-single');
    expect(sent).toHaveLength(3);

    for (const [index, target] of sent.entries()) {
      expect(target).toBe(formOf(panel));
      expect(sentArgs[index]).toEqual({ block: 'nearest' });
    }
  });

  test('选预设 → 不送（实测「自定义两站」显形后表单比左栏还高，送了按钮照样被裁，窄屏下还会顶走整块 HUD）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState());
    clickAction(panel, 'task-open', 'u-neo');
    clickFormAction(panel, 'form-mode-pipeline');
    expect(sent).toHaveLength(2);

    // 选普通预设（高度不变）与「自定义两站」（两套站位控件显形）：两次都不许再滚
    clickFormAction(panel, 'pipeline-preset');
    clickSelector(panel, 'button[data-action="pipeline-preset"][data-preset="custom"]');
    expect(panel.shadowRoot?.querySelector<HTMLElement>('[data-role="pipeline-custom"]')?.hidden).toBe(false);
    expect(sent).toHaveLength(2);
  });

  test('统计回来重画候选人卡片 → 不送（实测表单高度不变，按钮仍在视口内）', async () => {
    const deferred: { resolve: ((rows: readonly { characterId: string; completed: number; failed: number; avgDurationMs: number | null }[]) => void) | null } = { resolve: null };
    const pending = new Promise<readonly { characterId: string; completed: number; failed: number; avgDurationMs: number | null }[] | null>(
      (resolve) => {
        deferred.resolve = resolve;
      }
    );
    const { panel, harness } = mountPanel({ taskStats: () => pending });
    mounted.push(harness.unmount);

    harness.emit(boundState());
    clickAction(panel, 'task-open', 'u-neo');
    expect(sent).toHaveLength(1);

    deferred.resolve?.([{ characterId: 'c-neo', completed: 12, failed: 5, avgDurationMs: 1_260_000 }]);
    await Promise.resolve();
    await Promise.resolve();
    // 重画真的发生了（成功率读数上卡），但滚动次数不变
    expect(panel.shadowRoot?.querySelector('.assignee-reason')?.textContent).toContain('成功率 71%');
    expect(sent).toHaveLength(1);
  });

  test('点候选人卡 → 不送（用户正在写目标，不许被拽走）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState());
    clickAction(panel, 'task-open', 'u-neo');
    expect(sent).toHaveLength(1);

    clickSelector(panel, 'button[data-action="task-target"]');
    expect(sent).toHaveLength(1);
    clickSelector(panel, 'button[data-action="task-target-auto"]');
    expect(sent).toHaveLength(1);
  });

  test('取消 → 表单收起；之后的状态广播（通用 refresh 重画）不调用它', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState());
    clickAction(panel, 'task-open', 'u-neo');
    clickFormAction(panel, 'task-cancel');
    expect(formOf(panel)?.hidden).toBe(true);
    expect(sent).toHaveLength(1);

    // 给详情节点打标记：广播后面板签名变 → body 重建 → 标记消失 = 通用 refresh 真的重画过
    panel.shadowRoot?.querySelector('[data-role="detail"]')?.setAttribute('data-ab-mark', '1');
    harness.emit(boundState('idle'));
    expect(panel.shadowRoot?.querySelector('[data-role="detail"]')?.hasAttribute('data-ab-mark')).toBe(false);
    expect(sent).toHaveLength(1);
  });

  test('环境没有 scrollIntoView（jsdom 缺省）→ 打开 / 切模式 / 选预设都不炸', () => {
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(boundState());
    clickAction(panel, 'task-open', 'u-neo');
    clickFormAction(panel, 'form-mode-pipeline');
    clickSelector(panel, 'button[data-action="pipeline-preset"][data-preset="custom"]');
    expect(formOf(panel)?.hidden).toBe(false);
  });

  test('滚动只落在最近的滚动容器上：更外层的容器被顺带滚走的，送完夹回原位（≤700px 版式下整块 HUD 的根）', () => {
    const { panel, harness, host } = mountPanel();
    mounted.push(harness.unmount);

    // 层次照窄屏版式：HUD 根（overflow: auto，但用户滚不回来）> 左栏（overflow: auto）> 面板。
    // jsdom 没有布局、scrollTop 不记忆：用自有访问器属性顶掉原型上的那一对，模拟「被滚了多少」。
    const scrollPosition = (node: HTMLElement): { read: () => number } => {
      let value = 0;
      Object.defineProperty(node, 'scrollTop', { configurable: true, get: () => value, set: (next: number) => { value = Number(next); } });
      return { read: () => value };
    };
    const hudRoot = document.createElement('div');
    hudRoot.style.overflowY = 'auto';
    hudRoot.style.overflowX = 'auto';
    const rail = document.createElement('div');
    rail.style.overflowY = 'auto';
    rail.style.overflowX = 'auto';
    hudRoot.appendChild(rail);
    rail.appendChild(host);
    document.body.appendChild(hudRoot);
    const hudScroll = scrollPosition(hudRoot);
    const railScroll = scrollPosition(rail);
    // 替身模拟浏览器的行为：左栏和 HUD 根都被滚了。
    Element.prototype.scrollIntoView = function (): void {
      rail.scrollTop = 245;
      hudRoot.scrollTop = 498;
    };

    harness.emit(boundState());
    clickAction(panel, 'task-open', 'u-neo');

    expect(railScroll.read()).toBe(245); // 最近的滚动容器：保留
    expect(hudScroll.read()).toBe(0); // 更外层：夹回原位
  });
});

describe('派任务表单：候选人列表限高 + 按钮条吸底（mission_1796740696927_17 · R2）', () => {
  /**
   * 从 shadowRoot 的 <style> 文本里取一条**独立**规则的主体（`选择器 { … }` 的字面形态）。
   * why 不走 CSSOM：jsdom 没有布局，量不了「限高之后表单多高、吸底之后按钮在哪」—— 几何由真浏览器取证
   * （reports/ui-ab/agent-panel-task-form/），这条只防样式接线被顺手删掉。选择器前面必须是行首：
   * `.task-list, .assignee-list { … }` 那种并列写法不算。
   */
  /** 整份 <style> 文本（媒体查询块横跨多层花括号，ruleBody 那种单条规则的取法切不出来）。 */
  const cssText = (panel: StratAgentPanelElement): string =>
    Array.from(panel.shadowRoot?.querySelectorAll('style') ?? [])
      .map((style) => style.textContent ?? '')
      .join('\n');
  const ruleBody = (panel: StratAgentPanelElement, selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(cssText(panel));
    return match?.[1] ?? '';
  };
  /** 取一条媒体查询块的内部（块里的完整内层规则，不带最外层花括号）；没有这条查询 = 空串。
   * why 不对全文 toContain：`.assignee-list { max-height: 210px }` 挪到媒体查询外面（宽屏也被压矮）时全文照样含这几个字。 */
  const mediaBody = (panel: StratAgentPanelElement, query: string): string => {
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = new RegExp(`@media\\s*${escaped}\\s*\\{((?:[^{}]*\\{[^{}]*\\})*)\\s*\\}`).exec(cssText(panel));
    return match?.[1] ?? '';
  };
  /** 顶层样式文本（掐掉 @media 块；只处理一层嵌套 —— 这份样式里媒体查询内没有再嵌套的）：收起规则不许只在窄屏生效。 */
  const topLevelCss = (panel: StratAgentPanelElement): string =>
    cssText(panel).replace(/@media[^{\n]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');

  test('样式接线：.assignee-list 限高内滚、.task-form-actions 吸底（jsdom 量不了布局，只防接线被顺手删掉）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(
      makeState({
        characters: [{ id: 'c-neo', name: 'Neo', persona: '', level: 3, experience: 120, agentKind: 'kimi' }],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    clickAction(panel, 'task-open', 'u-neo');

    const list = ruleBody(panel, '.assignee-list');
    expect(list).toMatch(/max-height:\s*328px/);
    expect(list).toMatch(/overflow-y:\s*auto/);

    const actions = ruleBody(panel, '.task-form-actions');
    expect(actions).toMatch(/position:\s*sticky/);
    expect(actions).toMatch(/bottom:\s*0/);
    // R6：背景是两层同色叠放 —— 主屏里的 --srf-panel 是带透明度的 overlay 版（真浏览器实测 0.88），单层会透出
    // 从条底下滚过的文字。两段都只许引用既有 --srf-* token（不许硬编码颜色），且必须恰好两段。
    // 读数与等效不透明度算式见 reports/weak-model/mission_agent_task_form_reveal.md 的 R6 一节。
    expect(actions).toMatch(/background:\s*linear-gradient\(/);
    expect(actions.match(/linear-gradient\(\s*var\(--srf-panel\)\s*,\s*var\(--srf-panel\)\s*\)/g) ?? []).toHaveLength(2);
    // 吸底条在表单里面：表单收起时必须整块不渲染，条才不会单独露出来。
    expect(ruleBody(panel, '.task-form[hidden]')).toMatch(/display:\s*none/);

    // R3：窄屏（≤700px）的覆盖规则必须挂在媒体查询**里面** —— 挪到外面会把宽屏的 328px 一起改掉。
    // 210px 是真浏览器量的（640×1200 × 17 个在档角色：按钮中心 y = 781.3 + 上限，≤ 1010 才给 strat-minimap 留够余量），
    // 读数见 reports/weak-model/mission_agent_task_form_reveal.md 的 R3 一节。
    const narrow = mediaBody(panel, '(max-width: 700px)');
    expect(narrow).toMatch(/\.assignee-list\s*\{[^}]*max-height:\s*210px/);

    // R4：流水线模式下候选人列表靠 hidden 属性收起，但上面的 `.task-list, .assignee-list, .pipeline-presets { display: grid }`
    // 是类选择器，压得过 [hidden] 的 UA 样式 —— 必须显式补 display: none，否则列表照常占高（640×1200 × 17 个在档角色：
    // 预设流水线的「派发 / 取消」被它顶到 1056–1083，落进 strat-minimap 盖住的那一条）。单独一条、并入并列选择器都算；
    // 必须在顶层（掐掉 @media 之后才找得到）—— 只挂在窄屏媒体查询里的话宽屏照样漏。
    // 读数见 reports/weak-model/mission_agent_task_form_reveal.md 的 R4 一节。
    const hideRules = Array.from(topLevelCss(panel).matchAll(/(?:^|\n)\s*([^{}\n]+)\{([^{}]*)\}/g)).filter((match) => /display:\s*none/.test(match[2] ?? ''));
    expect(hideRules.some((match) => (match[1] ?? '').split(',').some((selector) => selector.trim() === '.assignee-list[hidden]'))).toBe(true);
  });

  test('R4：流水线模式收起候选人列表、切回单任务恢复（只钉 hidden 属性；jsdom 量不了布局，display: none 由上面那条样式钉子保证）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    harness.emit(
      makeState({
        characters: [{ id: 'c-neo', name: 'Neo', persona: '', level: 3, experience: 120, agentKind: 'kimi' }],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    const assigneeList = () => panel.shadowRoot?.querySelector<HTMLElement>('[data-role="assignee-list"]') ?? null;
    clickAction(panel, 'task-open', 'u-neo');
    expect(assigneeList()?.hidden).toBe(false); // 单任务模式：照常显示

    clickFormAction(panel, 'form-mode-pipeline');
    expect(assigneeList()?.hidden).toBe(true); // 流水线模式：收起

    clickFormAction(panel, 'form-mode-single');
    expect(assigneeList()?.hidden).toBe(false); // 切回单任务：恢复
  });
});
