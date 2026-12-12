/**
 * 集成测试：命令面板的**副驾工具栏形态**（hud/panels/command-panel.ts，task_222）。
 * 覆盖合同 E.1–E.12：非副驾模式逐字不变 / 就绪态 / 路由 / 忙碌 / 四种回执 / 自动收起 /
 *   取消 / 外部驱动 / 离线 / 降级 / Esc / 装配进 main-screen。
 * @jest-environment jsdom
 *
 * 面板是真组件（真 Shadow DOM、真事件链、真 composer），替身只有 adapter 两个方法与副驾端口五个方法
 * —— 也就是 HUD 与外界之间的全部边界。断言打在「派发出了什么 / DOM 上看得见什么」，不断言像素。
 */

import type { AtlasCopilotResultSegment, AtlasCopilotSubmitResult } from '../../core/project/atlas-copilot';
import type { ProjectDriverState } from '../../core/task/driver';
import type { DetectedAgent, HudCommand, MissionView, UnitView, WorldState } from '../../core/types';
import type { CopilotToolbarPort } from '../panels/copilot-toolbar-model';
import {
  COMMAND_PANEL_TAG,
  mountCommandPanel,
  type CommandPanelDeps,
  type StratCommandPanelElement,
} from '../panels/command-panel';
import { NEW_TASK_OPEN_EVENT } from '../components/new-task-dialog/new-task-dialog';
import { createMainScreen } from '../screens/main-screen';

// —— 夹具 ——

const AGENT_UNITS: UnitView[] = [
  { id: 'u-neo', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'c-neo' },
];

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

/** 一个有角色档案、有单位、且角色绑了 agent 的世界（直派需要承接人）。 */
function withAgent(partial: Partial<WorldState> = {}): WorldState {
  return makeState({
    units: AGENT_UNITS,
    characters: [
      { id: 'c-neo', name: 'Neo', persona: '重构好手', level: 1, experience: 0, agentKind: 'claude-code' },
    ],
    ...partial,
  });
}

/** 选中若干单位（选择组的命令才会出现）。 */
function selected(...ids: string[]): Partial<WorldState> {
  return { selection: { unitIds: ids, previewUnitIds: [], revision: ids.length } };
}

function mission(id: string, title: string, phase: MissionView['phase']): MissionView {
  return { id, title, phase, unitIds: ['u-neo'], createdAt: 1 };
}

function detectedAgent(kind: string, installed: boolean): DetectedAgent {
  return {
    kind: kind as DetectedAgent['kind'],
    tier: 'T1',
    installed,
    status: installed ? 'installed' : 'not-installed',
    version: null,
    path: null,
  };
}

/** 「在本副本里、kimi 已装」的世界（副驾就绪的前提）。 */
function copilotState(partial: Partial<WorldState> = {}): WorldState {
  return makeState({
    activeInstanceId: 'inst-1',
    detectedAgents: [detectedAgent('kimi', true)],
    ...partial,
  });
}

function target(instanceId: string, projectName: string): AtlasCopilotResultSegment['target'] {
  return { instanceId, projectId: `proj-${instanceId}`, projectName };
}

function segment(prompt: string, instanceId: string, name: string): AtlasCopilotResultSegment {
  return {
    prompt,
    target: target(instanceId, name),
    routeReason: 'description',
    dependsOn: null,
    segmentId: `seg-${instanceId}`,
    dependsOnTaskId: null,
    taskId: null,
    characterId: null,
    characterName: null,
    status: 'queued',
    summary: '',
  };
}

const responded = (reply: string): AtlasCopilotSubmitResult =>
  ({ kind: 'responded', requestId: 'r-1', done: true, reply });

function dispatched(count: number, extra: object = {}): AtlasCopilotSubmitResult {
  const segments = Array.from({ length: count }, (_, index) =>
    segment(`第 ${index + 1} 段的活`, `inst-${index + 1}`, `项目${index + 1}`)
  );
  return { kind: 'dispatched', requestId: 'r-2', done: true, reply: '已拆单', segments, ...extra };
}

const confirmation = (): AtlasCopilotSubmitResult => ({
  kind: 'confirmation-required',
  requestId: 'req-confirm',
  question: '你说的是哪个项目？',
  candidates: [target('a', '甲项目'), target('b', '乙项目'), target('c', '丙项目')],
  proposedSegments: [segment('做点事', 'a', '甲项目')],
});

const rejected = (error: string): AtlasCopilotSubmitResult =>
  ({ kind: 'rejected', requestId: 'r-3', error });

function deferred<T>(): {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 让在途的微任务链（端口读取 / 提交回执）全部落地；真 / 假定时器下都适用（微任务不被 jest 假定时器接管）。 */
const settle = async (rounds = 24): Promise<void> => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
};

// —— 假端口（五个方法，实现可随时替换）——

interface FakePort {
  port: CopilotToolbarPort;
  readonly submitCalls: Array<{ prompt: string; confirmationId: string | undefined }>;
  submitImpl: (prompt: string, confirmationId?: string) => Promise<AtlasCopilotSubmitResult>;
  driversImpl: () => Promise<readonly ProjectDriverState[]>;
  readonly reclaimCalls: string[];
  reclaimImpl: (instanceId: string) => Promise<void>;
  agentKindImpl: () => Promise<string | null>;
  gateway: 'online' | 'degraded' | 'offline';
}

function makeFakePort(): FakePort {
  const fake: FakePort = {
    port: null as unknown as CopilotToolbarPort,
    submitCalls: [],
    // 缺省：请求悬着不回（忙碌态），由用例自己换实现
    submitImpl: () => new Promise<AtlasCopilotSubmitResult>(() => undefined),
    driversImpl: () => Promise.resolve([]),
    reclaimCalls: [],
    reclaimImpl: () => Promise.resolve(),
    agentKindImpl: () => Promise.resolve('kimi'),
    gateway: 'online',
  };
  fake.port = {
    submit: (prompt: string, confirmationId?: string) => {
      fake.submitCalls.push({ prompt, confirmationId });
      return fake.submitImpl(prompt, confirmationId);
    },
    drivers: () => fake.driversImpl(),
    reclaim: (instanceId: string) => {
      fake.reclaimCalls.push(instanceId);
      return fake.reclaimImpl(instanceId);
    },
    agentKind: () => fake.agentKindImpl(),
    gatewayState: () => fake.gateway,
  };
  return fake;
}

const EXTERNAL_DRIVER: readonly ProjectDriverState[] = [
  { instanceId: 'inst-1', driver: 'external:xunji', updatedAt: 1 },
];
const DEFAULT_DRIVER: readonly ProjectDriverState[] = [
  { instanceId: 'inst-1', driver: 'ui-copilot', updatedAt: 1 },
];

// —— 挂载 ——

interface Harness {
  readonly panel: StratCommandPanelElement;
  readonly host: HTMLElement;
  readonly fake: FakePort | null;
  readonly commands: HudCommand[];
  emit(state: WorldState): void;
  unmount(): void;
}

function mountPanel(options: { readonly copilot?: FakePort | null; readonly variant?: 'default' | 'strip' } = {}): Harness {
  const commands: HudCommand[] = [];
  const subs = new Set<(state: WorldState) => void>();
  const deps: CommandPanelDeps = {
    dispatch: (command) => { commands.push(command); },
    subscribe: (handler) => {
      subs.add(handler);
      return () => { subs.delete(handler); };
    },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const fake = options.copilot ?? null;
  const unmountPanel = mountCommandPanel(deps, host, {
    // 生产装配走的就是 strip（主屏控制岛）；合同 D 的接线也写死 strip
    variant: options.variant ?? 'strip',
    ...(fake ? { copilot: fake.port } : {}),
  });
  const panel = host.querySelector(COMMAND_PANEL_TAG) as StratCommandPanelElement;
  if (!panel?.shadowRoot) throw new Error('命令面板未 upgrade（shadowRoot 为空）');
  return {
    panel,
    host,
    fake,
    commands,
    emit: (state) => { subs.forEach((handler) => handler(state)); },
    unmount: () => { unmountPanel(); host.remove(); },
  };
}

function q<T extends HTMLElement = HTMLElement>(panel: StratCommandPanelElement, selector: string): T | null {
  return (panel.shadowRoot?.querySelector(selector) as T | null) ?? null;
}

function must<T extends HTMLElement = HTMLElement>(panel: StratCommandPanelElement, selector: string): T {
  const node = q<T>(panel, selector);
  if (!node) throw new Error(`面板里找不到 ${selector}`);
  return node;
}

const input = (panel: StratCommandPanelElement): HTMLTextAreaElement =>
  must<HTMLTextAreaElement>(panel, '[data-role="query"]');
const sendButton = (panel: StratCommandPanelElement): HTMLButtonElement =>
  must<HTMLButtonElement>(panel, '[data-role="copilot-send"]');
const summaryText = (panel: StratCommandPanelElement): string =>
  q(panel, '[data-role="copilot-summary"]')?.textContent ?? '';
const badgeText = (panel: StratCommandPanelElement): string =>
  q(panel, '[data-role="driver-badge"]')?.textContent ?? '';
const receipt = (panel: StratCommandPanelElement): HTMLElement | null =>
  q<HTMLElement>(panel, '[data-role="copilot-receipt"]');

function setQuery(panel: StratCommandPanelElement, query: string): void {
  const el = input(panel);
  el.value = query;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function pressInComposer(panel: StratCommandPanelElement, init: { key: string; shiftKey?: boolean }): KeyboardEvent {
  const el = input(panel);
  const ev = new KeyboardEvent('keydown', {
    bubbles: true,
    cancelable: true,
    shiftKey: init.shiftKey ?? false,
    ...init,
  });
  el.dispatchEvent(ev);
  return ev;
}

/** 广播一份状态并等在途的端口读取落地。 */
async function emitAndSettle(harness: Harness, state: WorldState): Promise<void> {
  harness.emit(state);
  await settle();
}

/** 输入一句话回车交给副驾，并等回执落地。 */
async function say(harness: Harness, text: string): Promise<void> {
  setQuery(harness.panel, text);
  pressInComposer(harness.panel, { key: 'Enter' });
  await settle();
}

/** 监听「打开新建任务对话框」事件（直派与副驾的分叉口）。 */
function listenNewTask(): { readonly opened: string[]; dispose(): void } {
  const opened: string[] = [];
  const onOpen = (event: Event): void => {
    opened.push((event as CustomEvent<{ title?: string }>).detail?.title ?? '');
  };
  document.addEventListener(NEW_TASK_OPEN_EVENT, onOpen);
  return { opened, dispose: () => { document.removeEventListener(NEW_TASK_OPEN_EVENT, onOpen); } };
}

let mounted: Array<() => void> = [];

afterEach(() => {
  mounted.forEach((dispose) => dispose());
  mounted = [];
  document.body.innerHTML = '';
  jest.useRealTimers();
});

describe('E1 非副驾模式：不注入端口 ⇒ 一切逐字不变', () => {
  test('没有任何副驾节点 / 属性 / 样式；占位仍是旧文案；自由文本回车仍走直派', async () => {
    const harness = mountPanel();
    mounted.push(harness.unmount);
    const { panel } = harness;

    expect(panel.hasAttribute('data-copilot')).toBe(false);
    for (const role of ['copilot-recipient', 'copilot-send', 'copilot-status', 'copilot-receipt', 'driver-badge']) {
      expect(q(panel, `[data-role="${role}"]`)).toBeNull();
    }
    const el = input(panel);
    expect(el.placeholder).toBe('写点什么，回车直接派活（/ 开头走命令）…');
    expect(el.getAttribute('aria-label')).toBeNull();
    expect(el.getAttribute('aria-describedby')).toBeNull();
    expect(el.getAttribute('aria-busy')).toBeNull();
    // 主屏底部只有一个输入框
    expect(panel.shadowRoot?.querySelectorAll('textarea').length).toBe(1);
    expect(panel.shadowRoot?.querySelectorAll('input').length).toBe(0);

    // 自由文本回车：直派 task.assign（与既有 command-panel.test 同口径），不开新建任务对话框
    const dialog = listenNewTask();
    try {
      await emitAndSettle(harness, withAgent());
      setQuery(panel, '把总线重构一遍');
      pressInComposer(panel, { key: 'Enter' });
      await settle();
      expect(harness.commands).toHaveLength(1);
      expect(harness.commands[0]).toMatchObject({ type: 'task.assign', prompt: '把总线重构一遍' });
      expect(dialog.opened).toEqual([]);
    } finally {
      dialog.dispose();
    }
  });
});

describe('E2 就绪态', () => {
  // @since task_222 R2：末段的断言改了 —— R1 是「任务条与状态行互斥」（有在办任务 ⇒ 状态行隐藏），
  //   R2 是「状态行常驻 + 在办任务内容进摘要位」（R2 合同 B：driver 徽标四态常驻）。
  test('收件人「副驾」、新占位、徽标「副驾 · kimi」、状态行可见；有在办任务且无回执 ⇒ 任务条隐藏、内容进摘要位', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const { panel } = harness;

    expect(panel.getAttribute('data-copilot')).toBe('on');
    await emitAndSettle(harness, copilotState());

    expect(q(panel, '[data-role="copilot-recipient"]')?.textContent).toBe('副驾');
    expect(input(panel).placeholder).toBe('跟副驾说一句话，回车派活（/ 开头走命令）…');
    expect(badgeText(panel)).toBe('副驾 · kimi');
    expect(q(panel, '[data-role="driver-badge"]')?.getAttribute('data-state')).toBe('ready');
    expect(q(panel, '[data-role="driver-badge"]')?.title).toBe(
      '内置副驾 kimi 已就绪。你在这里打的话会交给它，它可以直接回答、拆单派发，或先反问你。'
    );
    const status = must(panel, '[data-role="copilot-status"]');
    const taskBar = must(panel, '[data-role="task-bar"]');
    expect(status.hidden).toBe(false);
    expect(taskBar.hidden).toBe(true);
    expect(sendButton(panel).textContent).toBe('发送');
    expect(sendButton(panel).disabled).toBe(false);
    expect(input(panel).disabled).toBe(false);
    expect(input(panel).readOnly).toBe(false);

    // 可达性：aria-label + aria-describedby 指向徽标
    expect(input(panel).getAttribute('aria-label')).toBe('对副驾说话');
    const badge = must(panel, '[data-role="driver-badge"]');
    expect(input(panel).getAttribute('aria-describedby')).toBe(badge.id);
    expect(badge.id.length).toBeGreaterThan(0);
    expect(q(panel, '[data-role="copilot-send"]')?.getAttribute('aria-label')).toBe('发送');

    // 主屏底部仍只有一个输入框：没有第二个 textarea / input
    expect(panel.shadowRoot?.querySelectorAll('textarea').length).toBe(1);
    expect(panel.shadowRoot?.querySelectorAll('input').length).toBe(0);

    // 有在办任务且没有回执 ⇒（R2）任务条隐藏、状态行常驻，「在办任务」的内容进摘要位
    await emitAndSettle(harness, copilotState({ missions: [mission('m-1', '在办的任务', 'running')] }));
    expect(taskBar.hidden).toBe(true);
    expect(status.hidden).toBe(false);
    expect(summaryText(panel)).toContain('在办的任务');
    expect(summaryText(panel)).toContain('进行中');
  });

  test('只有 draft / pending 排队任务 ⇒ 摘要不显示在办任务', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);

    await emitAndSettle(harness, copilotState({
      missions: [
        mission('m-draft', '待指派任务', 'draft'),
        mission('m-pending', '待确认任务', 'pending'),
      ],
    }));

    expect(summaryText(harness.panel)).toBe('');
  });

  test('running 后面还有 pending ⇒ 摘要仍显示 running 那条', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);

    await emitAndSettle(harness, copilotState({
      missions: [
        mission('m-running', '真正在办的任务', 'running'),
        mission('m-pending', '后排待确认任务', 'pending'),
      ],
    }));

    expect(summaryText(harness.panel)).toContain('真正在办的任务');
    expect(summaryText(harness.panel)).toContain('进行中');
    expect(summaryText(harness.panel)).not.toContain('后排待确认任务');
  });

  test('awaiting_review 返修 / 复核相位 ⇒ 仍算在办', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);

    await emitAndSettle(harness, copilotState({
      missions: [mission('m-review', '等待复核的任务', 'awaiting_review')],
    }));

    expect(summaryText(harness.panel)).toContain('等待复核的任务');
    expect(summaryText(harness.panel)).toContain('待复核');
  });

  test('编组任务全是终态 ⇒ 摘要回落为空', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);

    await emitAndSettle(harness, copilotState({
      missions: [
        mission('m-done', '已完成任务', 'done'),
        mission('m-cancelled', '已取消任务', 'cancelled'),
      ],
    }));

    expect(summaryText(harness.panel)).toBe('');
  });

  test('`/` 开头的输入 ⇒ 收件人临时变「命令」，回到自由文本再变回「副驾」', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    setQuery(harness.panel, '/he');
    expect(q(harness.panel, '[data-role="copilot-recipient"]')?.textContent).toBe('命令');
    setQuery(harness.panel, '随便说点什么');
    expect(q(harness.panel, '[data-role="copilot-recipient"]')?.textContent).toBe('副驾');
  });

  test('副驾模式下按钮行不附「回车直接发起任务」那句引导（与副驾语义冲突）；命令按钮一条不少，命令模式的引导照旧', async () => {
    const plain = mountPanel();
    mounted.push(plain.unmount);
    const plainButtons = plain.panel.shadowRoot?.querySelectorAll('button.command').length ?? -1;
    expect(q(plain.panel, '[data-role="composer-hint"]')?.textContent).toBe('回车直接发起任务 · 标题由 Agent 首轮回报生成');

    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    expect(q(harness.panel, '[data-role="composer-hint"]')).toBeNull();
    expect(harness.panel.shadowRoot?.querySelectorAll('button.command').length).toBe(plainButtons);
    // 同一份更丰富的状态下（选中 + 有草稿）命令按钮数仍逐条相等：一条不少
    await emitAndSettle(plain, withAgent(selected('u-neo')));
    setQuery(plain.panel, '联调验收');
    await emitAndSettle(harness, withAgent(copilotState(selected('u-neo'))));
    setQuery(harness.panel, '联调验收');
    const richPlain = plain.panel.shadowRoot?.querySelectorAll('button.command').length ?? -1;
    expect(richPlain).toBeGreaterThan(plainButtons);
    expect(harness.panel.shadowRoot?.querySelectorAll('button.command').length).toBe(richPlain);

    // 命令模式（/ 开头）的引导照旧：回车执行哪条命令
    setQuery(harness.panel, '/help');
    expect(q(harness.panel, '[data-role="composer-hint"]')?.textContent).toBe('回车执行：help');
  });

  test('收件人徽标跟着编辑区**当下**的值翻：命令跑完清空 / Esc 清空后都从「命令」回到「副驾」', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    const recipient = (): string => q(harness.panel, '[data-role="copilot-recipient"]')?.textContent ?? '';

    setQuery(harness.panel, '/help');
    expect(recipient()).toBe('命令');
    pressInComposer(harness.panel, { key: 'Enter' });
    await settle();
    expect(input(harness.panel).value).toBe('');
    expect(recipient()).toBe('副驾');

    setQuery(harness.panel, '/theme');
    expect(recipient()).toBe('命令');
    pressInComposer(harness.panel, { key: 'Escape' }); // composer 自己清空（不发 input 事件）
    expect(input(harness.panel).value).toBe('');
    harness.panel.shadowRoot
      ?.querySelector('[data-role="query"]')
      ?.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
    expect(recipient()).toBe('副驾');
  });

  test('drivers() / agentKind() 读失败 ⇒ 当不知道：不拆输入面，徽标退成「副驾」', async () => {
    const fake = makeFakePort();
    fake.driversImpl = () => Promise.reject(new Error('503'));
    fake.agentKindImpl = () => Promise.reject(new Error('503'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    expect(badgeText(harness.panel)).toBe('副驾');
    expect(input(harness.panel).disabled).toBe(false);
  });
});

describe('E3 路由：自由文本走副驾，/ 开头照旧走命令', () => {
  test('自由文本回车 ⇒ port.submit 被以该文本调用一次；不派 task.assign、不开对话框；输入清空', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(responded('收到'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    const dialog = listenNewTask();
    try {
      await emitAndSettle(harness, withAgent(copilotState()));
      await say(harness, '帮我拆个任务');

      expect(fake.submitCalls).toEqual([{ prompt: '帮我拆个任务', confirmationId: undefined }]);
      expect(harness.commands).toEqual([]);
      expect(dialog.opened).toEqual([]);
      expect(input(harness.panel).value).toBe('');
    } finally {
      dialog.dispose();
    }
  });

  test('发送按钮 = 与回车同一条路（提交 + 记历史）', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(responded('收到'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    setQuery(harness.panel, '用按钮发一句');
    sendButton(harness.panel).click();
    await settle();
    expect(fake.submitCalls).toEqual([{ prompt: '用按钮发一句', confirmationId: undefined }]);
    // 记进了 composer 历史：↑ 翻得出这句
    pressInComposer(harness.panel, { key: 'ArrowUp' });
    expect(input(harness.panel).value).toBe('用按钮发一句');
  });

  test('/help 照旧走命令：port.submit 没被调用，回执落在命令输出区', async () => {
    const fake = makeFakePort();
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    setQuery(harness.panel, '/help');
    pressInComposer(harness.panel, { key: 'Enter' });
    await settle();
    expect(fake.submitCalls).toEqual([]);
    expect(q(harness.panel, '[data-role="output"]')?.textContent ?? '').toContain('mission <标题>');
    expect(receipt(harness.panel)).toBeNull();
  });
});

describe('E4 忙碌态', () => {
  test('未 resolve ⇒ 按钮 disabled +「发送中…」、textarea readOnly 且非 disabled；连按三次 Enter 不重复提交；resolve 后解除', async () => {
    const fake = makeFakePort();
    const pending = deferred<AtlasCopilotSubmitResult>();
    fake.submitImpl = () => pending.promise;
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());

    setQuery(harness.panel, '第一句');
    pressInComposer(harness.panel, { key: 'Enter' });

    const send = sendButton(harness.panel);
    const el = input(harness.panel);
    expect(fake.submitCalls).toHaveLength(1);
    expect(send.disabled).toBe(true);
    expect(send.textContent).toBe('发送中…');
    expect(send.getAttribute('aria-label')).toBe('发送中…');
    expect(el.readOnly).toBe(true);
    expect(el.disabled).toBe(false);
    expect(el.getAttribute('aria-busy')).toBe('true');
    expect(summaryText(harness.panel)).toBe('副驾正在处理… 0s');
    // 忙碌压过任务条：哪怕有在办任务，行 2 也是副驾状态行
    harness.emit(copilotState({ missions: [mission('m-1', '在办的任务', 'running')] }));
    expect(must(harness.panel, '[data-role="task-bar"]').hidden).toBe(true);

    for (let i = 0; i < 3; i += 1) pressInComposer(harness.panel, { key: 'Enter' });
    expect(fake.submitCalls).toHaveLength(1);
    // 忙碌时回车连「写一句话就派活」的空输入提示都不出（提交闸挡在 composer 里）
    expect(harness.panel.output).toBe('');

    pending.resolve(responded('好了'));
    await settle();
    expect(send.disabled).toBe(false);
    expect(send.textContent).toBe('发送');
    expect(send.getAttribute('aria-label')).toBe('发送');
    expect(el.readOnly).toBe(false);
    expect(el.getAttribute('aria-busy')).toBe('false');
    expect(summaryText(harness.panel)).toBe('副驾：好了');
  });

  test('摘要秒数每秒刷新（假定时器）', async () => {
    jest.useFakeTimers();
    const fake = makeFakePort();
    const pending = deferred<AtlasCopilotSubmitResult>();
    fake.submitImpl = () => pending.promise;
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '等一会儿');
    expect(summaryText(harness.panel)).toBe('副驾正在处理… 0s');
    jest.advanceTimersByTime(2_000);
    expect(summaryText(harness.panel)).toBe('副驾正在处理… 2s');
    pending.resolve(responded('好'));
    await settle();
  });
});

describe('E5 四种回执', () => {
  test('responded ⇒ 浮层 data-kind="responded"、头「副驾 · 直答」、正文是回复文本（纯文本，不解析 HTML）', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(responded('<b>不是粗体</b>\n第二行'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '讲讲现状');

    const box = receipt(harness.panel);
    expect(box?.dataset.kind).toBe('responded');
    expect(box?.getAttribute('role')).toBe('status');
    expect(box?.getAttribute('aria-live')).toBe('polite');
    expect(q(harness.panel, '.copilot-receipt-title')?.textContent).toBe('副驾 · 直答');
    expect(q(harness.panel, '[data-role="copilot-receipt-text"]')?.textContent).toBe('<b>不是粗体</b>\n第二行');
    expect(box?.querySelector('b')).toBeNull(); // 不走 markdown / innerHTML
    expect(q(harness.panel, '[data-role="copilot-receipt-close"]')).not.toBeNull();
    expect(summaryText(harness.panel)).toBe('副驾：<b>不是粗体</b>');
    // 点 × ⇒ 浮层收起、摘要留在行 2
    must(harness.panel, '[data-role="copilot-receipt-close"]').click();
    expect(receipt(harness.panel)).toBeNull();
    expect(summaryText(harness.panel)).toBe('副驾：<b>不是粗体</b>');
  });

  test('dispatched ⇒ data-kind="dispatched"、头「副驾 · 已派单 n 段」、每段一行；第 4 段起折叠成「还有 n 段」', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(dispatched(2));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '拆成两段');

    expect(receipt(harness.panel)?.dataset.kind).toBe('dispatched');
    expect(q(harness.panel, '.copilot-receipt-title')?.textContent).toBe('副驾 · 已派单 2 段');
    expect(harness.panel.shadowRoot?.querySelectorAll('.copilot-segment').length).toBe(2);
    expect(q(harness.panel, '.copilot-segment-title')?.textContent).toBe('第 1 段的活');
    expect(q(harness.panel, '.copilot-segment-status')?.textContent).toBe('排队中');
    expect(q(harness.panel, '.copilot-segment-more')).toBeNull();
    expect(summaryText(harness.panel)).toBe('副驾已派单 2 段');

    // 5 段 ⇒ 只列 3 行 + 「还有 2 段」；新一轮提交替换旧浮层（任何时刻最多一个）
    fake.submitImpl = () => Promise.resolve(dispatched(5));
    await say(harness, '拆成五段');
    expect(harness.panel.shadowRoot?.querySelectorAll('[data-role="copilot-receipt"]').length).toBe(1);
    expect(harness.panel.shadowRoot?.querySelectorAll('.copilot-segment').length).toBe(3);
    expect(q(harness.panel, '.copilot-segment-more')?.textContent).toBe('还有 2 段');
    expect(q(harness.panel, '.copilot-receipt-title')?.textContent).toBe('副驾 · 已派单 5 段');
    expect(summaryText(harness.panel)).toBe('副驾已派单 5 段');
  });

  test('rejected（结果）⇒ role="alert"、单行「✕ 副驾拒绝：<原因>」；端口 reject ⇒ 原因 = 错误消息', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(rejected('任务合同缺目标'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '派个活');
    expect(receipt(harness.panel)?.dataset.kind).toBe('rejected');
    expect(receipt(harness.panel)?.getAttribute('role')).toBe('alert');
    expect(receipt(harness.panel)?.textContent).toBe('✕ 副驾拒绝：任务合同缺目标');
    expect(summaryText(harness.panel)).toBe('副驾拒绝：任务合同缺目标');

    fake.submitImpl = () => Promise.reject(new Error('Atlas 服务不可达'));
    await say(harness, '再派个活');
    expect(receipt(harness.panel)?.textContent).toBe('✕ 副驾拒绝：Atlas 服务不可达');
    // reject 之后忙碌解除
    expect(sendButton(harness.panel).textContent).toBe('发送');
    expect(input(harness.panel).readOnly).toBe(false);
  });

  test('confirmation ⇒ 候选按钮数量与文案；点第 2 个 ⇒ 第二次 submit 带该 requestId；「都不是」⇒ 折叠成「待确认 1」chip，点 chip 重新展开', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(confirmation());
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '给甲和乙各派一点');

    // 确认期间输入框保持可用
    expect(input(harness.panel).disabled).toBe(false);
    expect(input(harness.panel).readOnly).toBe(false);
    expect(receipt(harness.panel)?.dataset.kind).toBe('confirmation');
    expect(q(harness.panel, '.copilot-receipt-title')?.textContent).toBe('副驾 · 需要你确认');
    expect(q(harness.panel, '.copilot-receipt-question')?.textContent).toBe('你说的是哪个项目？');
    const candidates = Array.from(
      harness.panel.shadowRoot?.querySelectorAll<HTMLButtonElement>('[data-role="copilot-candidate"]') ?? []
    );
    expect(candidates.map((button) => [button.dataset.index, button.textContent])).toEqual([
      ['0', '甲项目'],
      ['1', '乙项目'],
      ['2', '丙项目'],
    ]);
    expect(q(harness.panel, '[data-role="copilot-dismiss"]')?.textContent).toBe('都不是');
    expect(summaryText(harness.panel)).toBe('副驾需要你确认');

    // 「都不是」⇒ 浮层收起、行 2 出「待确认 1」chip；点 chip 浮层重新出现
    must(harness.panel, '[data-role="copilot-dismiss"]').click();
    expect(receipt(harness.panel)).toBeNull();
    const chip = must<HTMLButtonElement>(harness.panel, '[data-role="copilot-action"][data-action="pending"]');
    expect(chip.hidden).toBe(false);
    expect(chip.textContent).toBe('待确认 1');
    expect(q(harness.panel, '[data-role="copilot-action"][data-action="reclaim"]')?.hidden).toBe(true);
    chip.click();
    expect(receipt(harness.panel)?.dataset.kind).toBe('confirmation');

    // 点第 2 个候选 ⇒ 把刚才那句原文带上 requestId 再提交一次（进入新一轮忙碌）
    // （浮层是重新建的节点 —— 候选按钮要重新查，旧节点已不在 DOM 里）
    const reopened = Array.from(
      harness.panel.shadowRoot?.querySelectorAll<HTMLButtonElement>('[data-role="copilot-candidate"]') ?? []
    );
    expect(reopened.map((button) => button.textContent)).toEqual(['甲项目', '乙项目', '丙项目']);
    const next = deferred<AtlasCopilotSubmitResult>();
    fake.submitImpl = () => next.promise;
    reopened[1].click();
    expect(fake.submitCalls).toEqual([
      { prompt: '给甲和乙各派一点', confirmationId: undefined },
      { prompt: '给甲和乙各派一点', confirmationId: 'req-confirm' },
    ]);
    expect(sendButton(harness.panel).textContent).toBe('发送中…');
    next.resolve(dispatched(1));
    await settle();
    expect(receipt(harness.panel)?.dataset.kind).toBe('dispatched');
    // 这条确认已被处理：chip 收起
    expect(must<HTMLButtonElement>(harness.panel, '[data-role="copilot-action"][data-action="pending"]').hidden).toBe(true);
  });
});

describe('E6 自动收起（假定时器）', () => {
  test('responded 8 秒后浮层消失、摘要留在行 2；confirmation 60 秒后仍在', async () => {
    jest.useFakeTimers();
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(responded('一句话回答'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());

    await say(harness, '问一句');
    expect(receipt(harness.panel)).not.toBeNull();
    jest.advanceTimersByTime(7_999);
    expect(receipt(harness.panel)).not.toBeNull();
    jest.advanceTimersByTime(1);
    expect(receipt(harness.panel)).toBeNull();
    expect(summaryText(harness.panel)).toBe('副驾：一句话回答');

    fake.submitImpl = () => Promise.resolve(confirmation());
    await say(harness, '再问一句');
    expect(receipt(harness.panel)?.dataset.kind).toBe('confirmation');
    jest.advanceTimersByTime(60_000);
    expect(receipt(harness.panel)?.dataset.kind).toBe('confirmation');
  });

  test('dispatched 12 秒、rejected 8 秒、notice 8 秒后收起', async () => {
    jest.useFakeTimers();
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(dispatched(1));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());

    await say(harness, '一');
    jest.advanceTimersByTime(11_999);
    expect(receipt(harness.panel)).not.toBeNull();
    jest.advanceTimersByTime(1);
    expect(receipt(harness.panel)).toBeNull();

    fake.submitImpl = () => Promise.resolve(rejected('不行'));
    await say(harness, '二');
    expect(receipt(harness.panel)?.dataset.kind).toBe('rejected');
    jest.advanceTimersByTime(8_000);
    expect(receipt(harness.panel)).toBeNull();
    expect(summaryText(harness.panel)).toBe('副驾拒绝：不行');

    // notice（取消回执）8 秒后收起
    fake.submitImpl = () => new Promise<AtlasCopilotSubmitResult>(() => undefined);
    await say(harness, '三');
    jest.advanceTimersByTime(3_000);
    sendButton(harness.panel).click();
    expect(receipt(harness.panel)?.dataset.kind).toBe('notice');
    jest.advanceTimersByTime(8_000);
    expect(receipt(harness.panel)).toBeNull();
    expect(summaryText(harness.panel)).toBe('已取消');
  });
});

describe('E7 取消（假定时器）', () => {
  test('忙碌 3 秒后按钮变「取消」可点；点它 ⇒ notice「已取消」；原请求 resolve 不覆盖浮层', async () => {
    jest.useFakeTimers();
    const fake = makeFakePort();
    const pending = deferred<AtlasCopilotSubmitResult>();
    fake.submitImpl = () => pending.promise;
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());

    await say(harness, '一句要等很久的话');
    const send = sendButton(harness.panel);
    jest.advanceTimersByTime(2_999);
    expect(send.textContent).toBe('发送中…');
    expect(send.disabled).toBe(true);
    jest.advanceTimersByTime(1);
    expect(send.textContent).toBe('取消');
    expect(send.disabled).toBe(false);
    expect(send.getAttribute('aria-label')).toBe('取消');

    send.click();
    expect(receipt(harness.panel)?.dataset.kind).toBe('notice');
    expect(receipt(harness.panel)?.textContent).toBe('已取消');
    expect(input(harness.panel).readOnly).toBe(false);
    expect(send.textContent).toBe('发送');

    // 原请求这才回来：交互序号已作废 ⇒ 不覆盖浮层、不改摘要
    pending.resolve(responded('迟到的回答'));
    await settle();
    expect(receipt(harness.panel)?.dataset.kind).toBe('notice');
    expect(summaryText(harness.panel)).toBe('已取消');
  });

  test('未满 3 秒时按钮是 disabled 的，点了不取消', async () => {
    jest.useFakeTimers();
    const fake = makeFakePort();
    fake.submitImpl = () => new Promise<AtlasCopilotSubmitResult>(() => undefined);
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '等');
    sendButton(harness.panel).click(); // disabled 按钮：浏览器不派发 click；这里直接派发事件也该被挡住
    sendButton(harness.panel).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(receipt(harness.panel)).toBeNull();
    expect(input(harness.panel).readOnly).toBe(true);
  });
});

describe('E8 外部驱动与收回', () => {
  test('本副本 external:xunji ⇒ 徽标「外部驱动 · xunji」、出现「收回」chip；点它 ⇒ reclaim(instanceId)；读回默认 ⇒ 徽标回「副驾 · kimi」', async () => {
    const fake = makeFakePort();
    fake.driversImpl = () => Promise.resolve(EXTERNAL_DRIVER);
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());

    expect(badgeText(harness.panel)).toBe('外部驱动 · xunji');
    expect(q(harness.panel, '[data-role="driver-badge"]')?.getAttribute('data-state')).toBe('external');
    expect(q(harness.panel, '[data-role="copilot-recipient"]')?.textContent).toBe('外部');
    expect(input(harness.panel).placeholder).toBe('外部驱动「xunji」在听，回车派活（/ 开头走命令）…');
    const chip = must<HTMLButtonElement>(harness.panel, '[data-role="copilot-action"][data-action="reclaim"]');
    expect(chip.hidden).toBe(false);
    expect(chip.textContent).toBe('收回');
    // 徽标本体不可点：是 span，不是按钮
    expect(must(harness.panel, '[data-role="driver-badge"]').tagName).toBe('SPAN');

    // 外部驱动下自由文本仍走副驾端口
    fake.submitImpl = () => Promise.resolve(responded('外部收到'));
    await say(harness, '给外部驱动发一句');
    expect(fake.submitCalls).toHaveLength(1);

    fake.driversImpl = () => Promise.resolve(DEFAULT_DRIVER);
    chip.click();
    expect(fake.reclaimCalls).toEqual(['inst-1']);
    await settle();

    expect(badgeText(harness.panel)).toBe('副驾 · kimi');
    expect(must<HTMLButtonElement>(harness.panel, '[data-role="copilot-action"][data-action="reclaim"]').hidden).toBe(true);
    expect(receipt(harness.panel)?.dataset.kind).toBe('notice');
    expect(receipt(harness.panel)?.textContent).toBe('已收回副驾控制权');
    expect(summaryText(harness.panel)).toBe('已收回副驾控制权');
  });

  test('收回失败 ⇒ 如实回一条 notice「收回失败：<原因>」，徽标不动', async () => {
    const fake = makeFakePort();
    fake.driversImpl = () => Promise.resolve(EXTERNAL_DRIVER);
    fake.reclaimImpl = () => Promise.reject(new Error('驱动者服务 503'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    must(harness.panel, '[data-role="copilot-action"][data-action="reclaim"]').click();
    await settle();
    expect(receipt(harness.panel)?.textContent).toBe('收回失败：驱动者服务 503');
    expect(badgeText(harness.panel)).toBe('外部驱动 · xunji');
  });

  test('别的副本的外部驱动不影响本副本：不出现「收回」', async () => {
    const fake = makeFakePort();
    fake.driversImpl = () => Promise.resolve([{ instanceId: 'inst-other', driver: 'external:xunji', updatedAt: 1 }]);
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    expect(badgeText(harness.panel)).toBe('副驾 · kimi');
    expect(q(harness.panel, '[data-role="copilot-action"][data-action="reclaim"]')?.hidden).toBe(true);
  });
});

describe('E9 离线', () => {
  test('gatewayState()=offline ⇒ textarea disabled、占位「网关离线，暂时无法派活」、发送按钮 disabled；恢复后自动回到副驾', async () => {
    const fake = makeFakePort();
    fake.gateway = 'offline';
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());

    const el = input(harness.panel);
    expect(el.disabled).toBe(true);
    expect(el.placeholder).toBe('网关离线，暂时无法派活');
    expect(sendButton(harness.panel).disabled).toBe(true);
    expect(badgeText(harness.panel)).toBe('网关离线');
    expect(q(harness.panel, '[data-role="driver-badge"]')?.getAttribute('data-state')).toBe('disconnected');
    expect(q(harness.panel, '[data-role="copilot-recipient"]')?.textContent).toBe('离线');

    fake.gateway = 'online';
    await emitAndSettle(harness, copilotState());
    expect(el.disabled).toBe(false);
    expect(el.placeholder).toBe('跟副驾说一句话，回车派活（/ 开头走命令）…');
    expect(sendButton(harness.panel).disabled).toBe(false);
    expect(badgeText(harness.panel)).toBe('副驾 · kimi');
  });

  test('离线期间不白发 driver / CLI 种类请求（读口必然失败）；恢复在线后下一次广播补读', async () => {
    const fake = makeFakePort();
    fake.gateway = 'offline';
    let driverReads = 0;
    let kindReads = 0;
    fake.driversImpl = () => { driverReads += 1; return Promise.resolve([]); };
    fake.agentKindImpl = () => { kindReads += 1; return Promise.resolve('kimi'); };
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await emitAndSettle(harness, copilotState());
    expect(driverReads).toBe(0);
    expect(kindReads).toBe(0);

    fake.gateway = 'online';
    await emitAndSettle(harness, copilotState());
    expect(driverReads).toBe(1);
    expect(kindReads).toBe(1);
  });

  test('广播连发时 driver 读取合并成最多一对在途请求（读完再补读一次）', async () => {
    const fake = makeFakePort();
    const first = deferred<readonly ProjectDriverState[]>();
    let driverReads = 0;
    fake.driversImpl = () => {
      driverReads += 1;
      return driverReads === 1 ? first.promise : Promise.resolve(DEFAULT_DRIVER);
    };
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    // 挂载时第一对请求悬着；连发 5 次广播只记一笔「读完再读」
    for (let i = 0; i < 5; i += 1) harness.emit(copilotState());
    expect(driverReads).toBe(1);
    first.resolve([]);
    await settle(40);
    expect(driverReads).toBe(2);
  });
});

describe('E10 降级', () => {
  test('结果带 degraded:true ⇒ 徽标「未就绪 · 限流冷却中」、占位含「直接发起任务」、收件人「直派」；下一次 mode=session 的结果清掉', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(dispatched(1, { degraded: true, degradationReason: '限流冷却中', mode: 'rules' }));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    expect(badgeText(harness.panel)).toBe('副驾 · kimi');

    await say(harness, '降级着也要派');
    expect(badgeText(harness.panel)).toBe('未就绪 · 限流冷却中');
    expect(q(harness.panel, '[data-role="driver-badge"]')?.getAttribute('data-state')).toBe('degraded');
    expect(input(harness.panel).placeholder).toContain('直接发起任务');
    expect(input(harness.panel).placeholder).toBe('副驾未就绪（限流冷却中），回车直接发起任务（/ 开头走命令）…');
    expect(q(harness.panel, '[data-role="copilot-recipient"]')?.textContent).toBe('直派');
    // 降级仍交给副驾端口（服务端退回规则路由）—— 所以能靠下一次结果恢复
    expect(fake.submitCalls).toHaveLength(1);

    // rules 模式、又没标 degraded 的结果：不清（合同只认 mode==='session'）
    fake.submitImpl = () => Promise.resolve({ ...responded('规则路由的回答'), mode: 'rules' });
    await say(harness, '规则路由再来一次');
    expect(badgeText(harness.panel)).toBe('未就绪 · 限流冷却中');

    // 下一次 mode==='session' 的结果 ⇒ 清掉
    fake.submitImpl = () => Promise.resolve({ ...responded('会话恢复了'), mode: 'session' });
    await say(harness, '再试一次');
    expect(badgeText(harness.panel)).toBe('副驾 · kimi');
    expect(q(harness.panel, '[data-role="driver-badge"]')?.getAttribute('data-state')).toBe('ready');
    expect(input(harness.panel).placeholder).toBe('跟副驾说一句话，回车派活（/ 开头走命令）…');
  });

  test('kimi 未安装（在线、无外部驱动）⇒ 徽标「未就绪 · 副驾 CLI 未安装」', async () => {
    const fake = makeFakePort();
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState({ detectedAgents: [detectedAgent('kimi', false)] }));
    expect(badgeText(harness.panel)).toBe('未就绪 · 副驾 CLI 未安装');
    expect(input(harness.panel).placeholder).toBe('副驾未就绪（副驾 CLI 未安装），回车直接发起任务（/ 开头走命令）…');
  });

  test('探测超时（installed=false 但 status=timeout）⇒ 不知道 ≠ 没装：不判降级', async () => {
    const fake = makeFakePort();
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState({
      detectedAgents: [{ kind: 'kimi', tier: 'T1', installed: false, status: 'timeout', version: null, path: null }],
    }));
    expect(badgeText(harness.panel)).toBe('副驾 · kimi');
  });
});

describe('E11 Esc', () => {
  test('浮层打开时按 Esc ⇒ 只收浮层（输入不清）；再按一次 ⇒ composer 既有行为（清空）', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(responded('回答'));
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '问一句');
    expect(receipt(harness.panel)).not.toBeNull();

    setQuery(harness.panel, '还没发的草稿');
    const first = pressInComposer(harness.panel, { key: 'Escape' });
    expect(first.defaultPrevented).toBe(true);
    expect(receipt(harness.panel)).toBeNull();
    expect(input(harness.panel).value).toBe('还没发的草稿');
    expect(summaryText(harness.panel)).toBe('副驾：回答');

    pressInComposer(harness.panel, { key: 'Escape' });
    expect(input(harness.panel).value).toBe('');
  });

  test('确认浮层按 Esc ⇒ 只折叠成「待确认 1」chip（Esc 不能取消待确认）', async () => {
    const fake = makeFakePort();
    fake.submitImpl = () => Promise.resolve(confirmation());
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState());
    await say(harness, '需要确认的一句');
    pressInComposer(harness.panel, { key: 'Escape' });
    expect(receipt(harness.panel)).toBeNull();
    const chip = must<HTMLButtonElement>(harness.panel, '[data-role="copilot-action"][data-action="pending"]');
    expect(chip.hidden).toBe(false);
    expect(chip.textContent).toBe('待确认 1');
    // 浮层已收：Esc 交还给 composer
    setQuery(harness.panel, '草稿');
    const ev = pressInComposer(harness.panel, { key: 'Escape' });
    expect(ev.defaultPrevented).toBe(true);
    expect(input(harness.panel).value).toBe('');
  });
});

describe('断开与资源', () => {
  test('面板卸载后原请求才 resolve ⇒ 不改 DOM、不抛错；定时器不残留', async () => {
    const fake = makeFakePort();
    const pending = deferred<AtlasCopilotSubmitResult>();
    fake.submitImpl = () => pending.promise;
    const harness = mountPanel({ copilot: fake });
    await emitAndSettle(harness, copilotState());
    await say(harness, '一句');
    harness.unmount();
    pending.resolve(responded('迟到的回答'));
    await settle();
    expect(harness.panel.isConnected).toBe(false);
    expect(receipt(harness.panel)).toBeNull();
    // 卸载后不再有订阅
    const before = fake.submitCalls.length;
    harness.emit(copilotState());
    await settle();
    expect(fake.submitCalls).toHaveLength(before);
  });

  test('副驾模式下的样式规则全挂在 :host([data-copilot="on"]) 之下；行高写的是 22 / 行距沿用 6', () => {
    // @since task_222 R2：状态行的高度断言改了 —— R1 写死 22px，R2 改成与任务条同一行位
    //   （calc：文字行高 + 上下内边距 + 描边 = 25.4）⇒ 副驾模式下面板总高与 master 一致（87.4）。
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const style = must<HTMLStyleElement>(harness.panel, 'style').textContent ?? '';
    // 新增的每一条规则都带 data-copilot 前缀（抽几条关键选择器逐条核对）
    for (const selector of [
      ':host([data-copilot="on"]) label.field-composer',
      ':host([data-copilot="on"]) textarea.composer',
      ':host([data-copilot="on"]) [data-role="copilot-recipient"]',
      ':host([data-copilot="on"]) [data-role="copilot-send"]',
      ':host([data-copilot="on"]) .copilot-status',
      ':host([data-copilot="on"]) .copilot-badge',
      ':host([data-copilot="on"]) [data-role="copilot-receipt"]',
    ]) {
      expect(style).toContain(selector);
    }
    // 没有任何副驾类名裸露在 data-copilot 作用域之外
    for (const line of style.split('\n')) {
      const selector = line.split('{')[0] ?? '';
      if (/copilot-|\.copilot-/.test(selector)) {
        expect(selector).toContain('data-copilot');
      }
    }
    // 行 2 高 = 任务条那一行（R2：calc 表达式）、徽标 max-width 136 / 高 22、发送按钮宽 56、浮层 max-height 124 / 窄屏 96
    expect(style).toMatch(/:host\(\[data-copilot="on"\]\) \.copilot-status \{[^}]*height: calc\(/s);
    expect(style).toMatch(/height: calc\(\s*var\(--srf-font-size-xs\) \* var\(--srf-line-height, 1\.4\)\s*\+ 2 \* var\(--srf-spacing-xs\)\s*\+ 2 \* var\(--srf-border-width\)\s*\);/s);
    expect(style).toMatch(/\.copilot-badge \{[^}]*max-width: 136px[^}]*height: 22px/s);
    expect(style).toMatch(/\[data-role="copilot-send"\] \{[^}]*flex: 0 0 56px/s);
    expect(style).toMatch(/\[data-role="copilot-receipt"\] \{[^}]*max-height: 124px/s);
    expect(style).toMatch(/@media \(max-width: 720px\) \{\s*:host\(\[data-copilot="on"\]\) \[data-role="copilot-receipt"\] \{ max-height: 96px; \}/);
    expect(style).toMatch(/bottom: calc\(100% \+ 35px\)/);
    // 既有 strip 规则原样在：行距 6（gap: xs sm）
    expect(style).toContain('gap: var(--srf-spacing-xs) var(--srf-spacing-sm);');
    // 不写死颜色：新增规则（全部以 :host([data-copilot="on"]) 开头）里没有任何 #rgb / rgb( 字面量
    const copilotRules = (style.match(/:host\(\[data-copilot="on"\]\)[^{]*\{[^}]*\}/g) ?? []).join('\n');
    expect(copilotRules.length).toBeGreaterThan(1_000);
    expect(copilotRules).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(copilotRules).not.toMatch(/rgba?\(/);
    // 只用现有令牌：颜色只许 accent / success / danger + text / muted / border / panel / bg 这几组中性色；
    // 不许 warn / disabled / hover / badge 等别的语义色（合同：不新造颜色，只用点名的那几组）
    const bannedTokens = copilotRules.match(
      /--srf-(?!accent\b|success\b|danger\b|text\b|text-muted\b|border\b|border-strong\b|panel\b|panel-elevated\b|bg\b|radius\b|radius-pill\b|border-width\b|spacing-|font-|line-height\b|motion-|z-)/g
    );
    expect(bannedTokens).toBeNull();
  });
});

describe('R2 返修（task_222 R2）：状态行常驻 + 行 1 等高 + 窄屏发送按钮靠左', () => {
  test('有在办任务、无忙碌 / 待确认 / 回执 ⇒ 状态行可见、driver 徽标可见、摘要位含标题与相位、任务条隐藏', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const { panel } = harness;
    await emitAndSettle(harness, copilotState({ missions: [mission('m-1', '限流分类两处缺口', 'running')] }));

    // 状态行恒显示（徽标是输入框的署名，四态常驻）
    const status = must(panel, '[data-role="copilot-status"]');
    expect(status.hidden).toBe(false);
    const badge = must(panel, '[data-role="driver-badge"]');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('副驾 · kimi');
    expect(badge.getAttribute('data-state')).toBe('ready');

    // 「在办任务」的内容进摘要位（同一份数据源：currentMission()）
    const summary = q(panel, '[data-role="copilot-summary"]');
    expect(summary?.textContent).toContain('限流分类两处缺口');
    expect(summary?.textContent).toContain('进行中');
    expect(summary?.getAttribute('title')).toBe(summary?.textContent);

    // 任务条在副驾模式下恒隐藏（内容已在摘要位）
    expect(must(panel, '[data-role="task-bar"]').hidden).toBe(true);
  });

  test('外部驱动态下徽标同样可见（在办任务时也不许消失）', async () => {
    const fake = makeFakePort();
    fake.driversImpl = () => Promise.resolve(EXTERNAL_DRIVER);
    const harness = mountPanel({ copilot: fake });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState({ missions: [mission('m-1', '在办的任务', 'running')] }));

    const badge = must(harness.panel, '[data-role="driver-badge"]');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('外部驱动 · xunji');
    expect(must(harness.panel, '[data-role="copilot-status"]').hidden).toBe(false);
    expect(must(harness.panel, '[data-role="task-bar"]').hidden).toBe(true);
  });

  test('无在办任务、无回执 ⇒ 状态行仍可见、徽标可见、摘要位为空', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const { panel } = harness;
    await emitAndSettle(harness, copilotState());

    expect(must(panel, '[data-role="copilot-status"]').hidden).toBe(false);
    const badge = must(panel, '[data-role="driver-badge"]');
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe('副驾 · kimi');
    expect(summaryText(panel)).toBe('');
    expect(must(panel, '[data-role="task-bar"]').hidden).toBe(true);
  });

  test('摘要位是固定单行：nowrap + ellipsis + hidden（长标题不硬切）', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    await emitAndSettle(harness, copilotState({
      missions: [mission('m-1', '限流分类两处缺口：dsh 的上游 429 记成 cli_error 不进熔断', 'running')],
    }));

    const summary = must(harness.panel, '[data-role="copilot-summary"]');
    // 内容在位（长标题不被截断，全文进 title）
    expect(summary.textContent).toContain('限流分类两处缺口');
    expect(summary.getAttribute('title')).toBe(summary.textContent);

    // 样式断言打在**样式表规则**上，不打 getComputedStyle：
    // why jsdom 不把 shadow root 里的 <style> 算进 getComputedStyle（实测 whiteSpace 返回空串），
    //   断言它等于 'nowrap' 只能靠假造 —— 规则文本才是浏览器真正会算的值。
    const style = must<HTMLStyleElement>(harness.panel, 'style').textContent ?? '';
    const rule = style.match(/:host\(\[data-copilot="on"\]\) \.copilot-summary \{[^}]*\}/s)?.[0] ?? '';
    expect(rule).not.toBe('');
    expect(rule).toMatch(/white-space: nowrap/);
    expect(rule).toMatch(/text-overflow: ellipsis/);
    expect(rule).toMatch(/overflow: hidden/);
    expect(rule).toMatch(/height: 22px/);
    expect(rule).toMatch(/min-width: 0/);
  });

  test('窄屏（≤720px）：发送按钮排到输入框左边（order 2 < 输入框 order 3）', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const style = must<HTMLStyleElement>(harness.panel, 'style').textContent ?? '';
    const media = style.match(/@media \(max-width: 720px\) \{([\s\S]*?)\n {10}\}/);
    expect(media).not.toBeNull();
    const block = media?.[1] ?? '';

    const sendOrder = block.match(/\[data-role="copilot-send"\][^}]*order: (\d+)/s)?.[1];
    const composerOrder = block.match(/textarea\.composer[^}]*order: (\d+)/s)?.[1];
    const recipientOrder = block.match(/\[data-role="copilot-recipient"\][^}]*order: (\d+)/s)?.[1];
    expect(sendOrder).toBeDefined();
    expect(composerOrder).toBeDefined();
    expect(recipientOrder).toBeDefined();
    // 收件人徽标 → 发送按钮 → 输入框
    expect(Number(recipientOrder)).toBeLessThan(Number(sendOrder));
    expect(Number(sendOrder)).toBeLessThan(Number(composerOrder));
    // 窄屏发送按钮仍 48 宽
    expect(block).toMatch(/\[data-role="copilot-send"\] \{ flex-basis: 48px; width: 48px; \}/);
  });

  test('行 1 与既有 label 等高：副驾外壳不再自己写更小的 min-height（既有 strip 规则 32px 生效）', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const style = must<HTMLStyleElement>(harness.panel, 'style').textContent ?? '';

    // 既有规则还在：紧凑形态的 label.field-composer 高 32px
    expect(style).toMatch(/:host\(\[variant="strip"\]\) label\.field-composer \{[^}]*min-height: 32px/s);
    // 副驾外壳那条规则里**没有**更小的最小高度（不许再压矮 1px）—— 先剥注释再匹配
    const bare = style.replace(/\/\*[\s\S]*?\*\//g, '');
    const copilotShell = bare.match(/:host\(\[data-copilot="on"\]\) label\.field-composer \{[^}]*\}/s)?.[0] ?? '';
    expect(copilotShell).not.toBe('');
    expect(copilotShell).not.toContain('min-height');
  });
});

describe('R4：窄屏下动作 chip 挪到徽标右边（task_222 R4）', () => {
  test('窄屏（≤720px）：状态行排版顺序 徽标(1) → 动作 chip(2) → 摘要位(3)（chip 落在小地图左边的可见段）', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const style = must<HTMLStyleElement>(harness.panel, 'style').textContent ?? '';
    const media = style.match(/@media \(max-width: 720px\) \{([\s\S]*?)\n {10}\}/);
    expect(media).not.toBeNull();
    const block = media?.[1] ?? '';

    // 样式断言打在样式表规则文本上（jsdom 不做媒体查询，也不把 shadow root 的 <style> 算进 getComputedStyle），
    // 不为它假造布局断言；取块与正则写法照 R2 第 5 条。
    const badgeOrder = block.match(/\[data-role="driver-badge"\][^}]*order: (\d+)/s)?.[1];
    const actionOrder = block.match(/\[data-role="copilot-action"\][^}]*order: (\d+)/s)?.[1];
    const summaryOrder = block.match(/\[data-role="copilot-summary"\][^}]*order: (\d+)/s)?.[1];
    expect(badgeOrder).toBeDefined();
    expect(actionOrder).toBeDefined();
    expect(summaryOrder).toBeDefined();
    // 徽标 → 动作 chip → 摘要位（两个 chip 同 order，按 DOM 顺序 pending 在前、reclaim 在后）
    expect(Number(badgeOrder)).toBeLessThan(Number(actionOrder));
    expect(Number(actionOrder)).toBeLessThan(Number(summaryOrder));
    // 每条规则上方都有 why 注释（小地图盖住底栏右段）
    expect(block).toMatch(/\/\* [^*]*小地图[^*]*\*\/\s*\n\s*:host\(\[data-copilot="on"\]\) \[data-role="copilot-action"\] \{ order: 2; \}/);
  });

  test('媒体查询块之外没有给 driver-badge / copilot-action / copilot-summary 写 order（1440 下顺序不变）', async () => {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    const style = must<HTMLStyleElement>(harness.panel, 'style').textContent ?? '';
    // 删掉整个 @media (max-width: 720px) { … } 块（取块写法照 R2 第 5 条）
    const outside = style.replace(/@media \(max-width: 720px\) \{[\s\S]*?\n {10}\}/, '');
    expect(outside).not.toMatch(/\[data-role="(driver-badge|copilot-action|copilot-summary)"\]\s*\{[^}]*order\s*:/);
  });
});

describe('E12 装配进 main-screen', () => {
  function makeAdapter(commands: HudCommand[], subs: Set<(state: WorldState) => void>) {
    return {
      dispatch: (command: HudCommand) => { commands.push(command); },
      subscribe: (handler: (state: WorldState) => void) => {
        subs.add(handler);
        return () => { subs.delete(handler); };
      },
      mount: () => () => undefined,
      latest: null,
      themeId: 'default' as const,
      subscribeTheme: () => () => undefined,
    };
  }

  test('createMainScreen({ copilot }) ⇒ 底栏命令面板带 data-copilot="on"；不传 ⇒ 不带', () => {
    const fake = makeFakePort();
    const withCopilot = document.createElement('div');
    document.body.appendChild(withCopilot);
    const unmountA = createMainScreen(makeAdapter([], new Set()), { copilot: fake.port }).mount(withCopilot);
    const panelA = withCopilot.querySelector(COMMAND_PANEL_TAG) as StratCommandPanelElement | null;
    expect(panelA?.getAttribute('data-copilot')).toBe('on');
    expect(panelA?.shadowRoot?.querySelector('[data-role="copilot-send"]')).not.toBeNull();
    unmountA();
    withCopilot.remove();

    const without = document.createElement('div');
    document.body.appendChild(without);
    const unmountB = createMainScreen(makeAdapter([], new Set())).mount(without);
    const panelB = without.querySelector(COMMAND_PANEL_TAG) as StratCommandPanelElement | null;
    expect(panelB?.hasAttribute('data-copilot')).toBe(false);
    expect(panelB?.shadowRoot?.querySelector('[data-role="copilot-send"]')).toBeNull();
    unmountB();
    without.remove();
  });
});

describe('R5：状态行带不透明底（task_222 R5）', () => {
  // 与 .task-bar 逐字相同的四条声明（合同 A）。
  // 样式断言打在样式表规则文本上（取块写法照 R2「摘要位是固定单行」那条）：
  // jsdom 不把 shadow root 的 <style> 算进 getComputedStyle，规则文本才是浏览器真正会算的值。
  const OPAQUE_BASE = [
    'padding: var(--srf-spacing-xs) var(--srf-spacing-sm);',
    'background: var(--srf-panel-elevated);',
    'border: var(--srf-border-width) solid var(--srf-border-strong);',
    'border-radius: var(--srf-radius);',
  ] as const;

  function styleText(): string {
    const harness = mountPanel({ copilot: makeFakePort() });
    mounted.push(harness.unmount);
    return must<HTMLStyleElement>(harness.panel, 'style').textContent ?? '';
  }

  function declarationLine(rule: string, property: string): string {
    // 取该属性在块里的整行声明；属性名后紧跟冒号 ⇒ padding 不会吃到 padding-top、border 不会吃到 border-radius
    return rule.match(new RegExp(`^[ \\t]*${property}\\s*:[^;\\n]*;$`, 'm'))?.[0].trim() ?? '';
  }

  test('.copilot-status 规则块带任务条那套不透明底：padding / background / border / border-radius 四条齐，height: calc( 行高不动', () => {
    const style = styleText();
    const statusRule = style.match(/:host\(\[data-copilot="on"\]\) \.copilot-status \{[^}]*\}/s)?.[0] ?? '';
    expect(statusRule).not.toBe('');
    for (const declaration of OPAQUE_BASE) {
      expect(statusRule).toContain(declaration);
    }
    // R2 的行高与 box-sizing 原样在（面板 87.4 与回放时间轴位置不能变）
    expect(statusRule).toContain('height: calc(');
    expect(statusRule).toContain('box-sizing: border-box');
  });

  test('四条声明与 .task-bar 规则块里的写法逐字相同（同一套底，不是另写一份）', () => {
    const style = styleText();
    // 行首锚定的 .task-bar { ⇒ 不会误取 :host([variant="strip"]) .task-bar { 那条只管排版的规则
    const taskBarRule = style.match(/^[ \t]*\.task-bar \{[^}]*\}/m)?.[0] ?? '';
    const statusRule = style.match(/:host\(\[data-copilot="on"\]\) \.copilot-status \{[^}]*\}/s)?.[0] ?? '';
    expect(taskBarRule).not.toBe('');
    expect(statusRule).not.toBe('');
    for (const declaration of OPAQUE_BASE) {
      const property = declaration.slice(0, declaration.indexOf(':'));
      const inTaskBar = declarationLine(taskBarRule, property);
      const inStatus = declarationLine(statusRule, property);
      expect(inTaskBar).not.toBe('');
      expect(inTaskBar).toBe(declaration);
      expect(inStatus).toBe(inTaskBar);
    }
  });
});
