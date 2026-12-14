/**
 * 集成测试：设置屏（hud/screens/settings-screen.ts）。
 * 覆盖：三组设置项渲染、皮肤切换（真 theme-controller + 真 token 文件 → 断言 DOM 上 token 换掉）、
 *   四个偏好开关走 localStorage 直写（点击文字翻转 + 键落盘 + 刷新保持）、
 *   危险区的弹窗二次确认（确认/取消/ESC/点遮罩，且不莫名退屏）、未落地命令不给可点按钮、
 *   卸载退订、渲染判重，以及纯派生函数。
 * @jest-environment jsdom
 *
 * @since v3.6（task_116）偏好改为 localStorage 直写：core 从未接线 settings.set
 *   （WorldState 是进程内状态，刷新即回默认值），故本屏不再派发 settings.set，
 *   也不再等 core 广播 —— 断言口径改为"键值 + DOM 文字"。
 *
 * 闭环那一段不打桩总线：store / bus-adapter / theme-controller 都是真件。
 * 唯一接缝是 emitCommand：只记账，便于断言"屏发了什么命令"。
 */

import * as fs from 'fs';
import * as path from 'path';

import { resetBus } from '../../core/bus';
import { DEFAULT_LOCALE } from '../../core/locale';
import { createStore } from '../../core/store';
import type { HudCommand, UnitView, WorldState } from '../../core/types';
import { createHudBusAdapter } from '../bridge/bus-adapter';
import { createOcclusionController } from '../layers/occlusion';
import { readSoundVolume } from '../sound-engine';
import { createThemeController, STYLE_ID_PREFIX } from '../theme/theme-controller';
import type { CustomAgentsPort } from '../screens/custom-agents-port';
import type { CopilotAgentPort } from '../screens/copilot-agent-port';
import type { BackendPreferencesPort } from '../screens/backend-preferences-port';
import type { CopilotModelSnapshot } from '../../core/preferences';
// task_212_02：设置屏「重看轻引导」的回调由组合根经主屏透传 —— 透传链在下方专项用例里走真实主屏。
import { createMainScreen } from '../screens/main-screen';

import {
  DANGER_ACTIONS,
  DANGER_CONFIRM_OCCLUSION_ID,
  LOCALE_OPTIONS,
  PREFERENCE_ROWS,
  SETTINGS_SCREEN_TAG,
  mountSettingsScreen,
  resolvePreferences,
  settingsSignature,
  type SettingsScreenDeps,
  type StratSettingsScreenElement,
} from '../screens/settings-screen';

const MODEL_SNAPSHOT: CopilotModelSnapshot = {
  source: 'cli', endpoint: '', model: '', hasApiKey: false, configured: true,
  status: 'configured', statusText: '本机 CLI · 可用性由 Agent 探测决定',
  credentialError: null, lastCheck: null,
};

function backendPort(overrides: Partial<BackendPreferencesPort> = {}): BackendPreferencesPort {
  return {
    getContext: async () => ({ contextEnabled: true, initialized: true }),
    setContext: async (enabled) => ({ contextEnabled: enabled, initialized: true }),
    getModel: async () => MODEL_SNAPSHOT,
    saveModel: async () => MODEL_SNAPSHOT,
    testModel: async () => ({ ok: true, message: '连接成功', at: 1, latencyMs: 2 }),
    ...overrides,
  };
}

const UNITS: UnitView[] = [
  { id: 'u-neo', name: 'Neo', status: 'idle', missionId: null, power: 3 },
];

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: UNITS,
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

const readCss = (name: string): string =>
  fs.readFileSync(path.join(__dirname, '..', 'theme', name), 'utf-8');

/**
 * 测试夹具：真 store + 真 adapter；emitCommand 只记账（便于断言"屏发了什么"）。
 * ★ @since v3.7（task_130）：偏好不再有 settings.set 命令 —— 契约里那两个偏好字段已删
 *   （没人消费的死字段），偏好统一由本屏直写本机持久层（localStorage）。
 * 屏拿到的是包了一层的 deps：只多包一个订阅计数器，用来断言卸载确实退订。
 */
interface Harness {
  readonly screen: StratSettingsScreenElement;
  readonly host: HTMLElement;
  readonly commands: HudCommand[];
  readonly store: ReturnType<typeof createStore>;
  /** core 广播一份新状态（走 adapter.subscribe 的真实订阅链）。 */
  emit(state: WorldState): void;
  /** 本屏在 adapter 上的订阅数（用来验证退订）。 */
  screenSubscriberCount(): number;
  unmount(): void;
}

function mountScreen(
  partialState: Partial<WorldState> = {},
  copilotAgents?: CopilotAgentPort,
  backendPreferences?: BackendPreferencesPort,
): Harness {
  const commands: HudCommand[] = [];
  const store = createStore(partialState);
  const themeController = createThemeController({
    sources: { default: readCss('tokens-default.css'), pixel: readCss('tokens-pixel.css') },
    initial: 'default',
  });
  let screenSubscribers = 0;

  const adapter = createHudBusAdapter({
    themeController,
    onState: (handler) => store.subscribe(handler),
    emitCommand: (command) => {
      commands.push(command);
    },
  });
  const unmountAdapter = adapter.mount();

  const screenDeps: SettingsScreenDeps = {
    dispatch: (command) => adapter.dispatch(command),
    subscribe: (handler) => {
      screenSubscribers += 1;
      const off = adapter.subscribe(handler);
      return () => { screenSubscribers -= 1; off(); };
    },
    // 皮肤（@since v3.6，task_115）：本屏的高亮读 adapter.themeId —— 真控制器，token 切换可验。
    // why 用 getter 而不是快照值：皮肤是活的真相，快照会在切完之后停在旧皮肤上。
    get themeId() { return adapter.themeId; },
    subscribeTheme: (listener) => adapter.subscribeTheme(listener),
    ...(copilotAgents ? { copilotAgents } : {}),
    ...(backendPreferences ? { backendPreferences } : {}),
  };

  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmountScreen = mountSettingsScreen(screenDeps, host);
  const screen = host.querySelector(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement;
  if (!screen?.shadowRoot) throw new Error('设置屏未 upgrade（shadowRoot 为空）');

  return {
    screen,
    host,
    commands,
    store,
    // patch 而非 setState：同值也强制广播一次（模拟"core 每次状态变更都全量广播"）
    emit: (state) => { store.patch(state); },
    screenSubscriberCount: () => screenSubscribers,
    unmount: () => {
      unmountScreen();
      unmountAdapter();
      host.remove();
      document.head.querySelectorAll(`style[id^="${STYLE_ID_PREFIX}"]`).forEach((n) => n.remove());
    },
  };
}

/** 进 shadow DOM 点真实控件：走组件自己的事件链，不直接调方法。 */
function clickInScreen(screen: StratSettingsScreenElement, selector: string): void {
  const node = screen.shadowRoot?.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(`控件未渲染: ${selector}`);
  node.click();
}

async function flushScreen(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function screenText(screen: StratSettingsScreenElement, selector: string): string {
  return screen.shadowRoot?.querySelector(selector)?.textContent ?? '';
}

describe('纯派生函数', () => {
  // 偏好真相源是本机持久层（@since v3.6，task_116）：WorldState 是进程内状态，刷新即回默认值，
  // 且 core 从未接线 settings.set —— 派发出去只会等不到广播（死功能 #4 的根因）。
  beforeEach(() => {
    localStorage.clear();
  });

  test('偏好缺省全开（localStorage 无键 = 开 —— 增强项缺省关会让"没反应"难排查）', () => {
    const values = resolvePreferences();
    expect(values.notificationsEnabled).toBe(true);
    expect(values.sfx).toBe(true);
    expect(values.context).toBe(true);
    expect(values.nametags).toBe(true);
  });

  test('preference 值为 0 → 读作关（键值口径：\'0\' = 关，其余 = 开）', () => {
    localStorage.setItem('stratix.sound.enabled', '0');
    localStorage.setItem('stratix.context.enabled', '0');
    const values = resolvePreferences(false);
    expect(values.sfx).toBe(false);
    expect(values.context).toBe(false);
    // 没动的那两行不受影响
    expect(values.notificationsEnabled).toBe(true);
    expect(values.nametags).toBe(true);
  });

  test('渲染签名只跟偏好走：core 状态变动（单位/任务）不改变签名', () => {
    const before = settingsSignature();
    // core 侧的变动（单位、任务）不该影响本屏签名 —— 偏好在 localStorage，不在 WorldState。
    expect(before).toBe(settingsSignature());
    // 偏好翻转 → 签名变（本屏据此重绘）
    localStorage.setItem('stratix.notifications.enabled', '0');
    expect(settingsSignature()).not.toBe(before);
  });

  test('偏好词表与危险动作词表不是空的（防止渲染层漏渲染整组）', () => {
    // 四个偏好行统一走 localStorage（task_116）：通知 / 音效 / 上下文注入 / 单位名字。
    expect(PREFERENCE_ROWS.map((r) => r.id)).toEqual([
      'notificationsEnabled',
      'sfx',
      'context',
      'nametags',
    ]);
    expect(DANGER_ACTIONS.map((a) => a.id)).toEqual(['selection.reset', 'cache.clear']);
    // 危险区：只有落地的命令给可点按钮（未落地 = 不呈现为可用）。
    expect(DANGER_ACTIONS.find((a) => a.id === 'selection.reset')?.implemented).toBe(true);
    // @since v3.52：cache.clear 在 core 侧落地（core/cache.ts + runtime 接线）→ 按钮可用。
    expect(DANGER_ACTIONS.find((a) => a.id === 'cache.clear')?.implemented).toBe(true);
  });
});

describe('设置屏：挂载与渲染', () => {
  let h: Harness | undefined;
  afterEach(() => { h?.unmount(); h = undefined; });

  test('挂载后展示三组设置项（外观 / 偏好 / 危险区）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const root = h.screen.shadowRoot;
    expect(root?.querySelector('[data-group="appearance"]')).not.toBeNull();
    expect(root?.querySelector('[data-group="preferences"]')).not.toBeNull();
    expect(root?.querySelector('[data-group="danger"]')).not.toBeNull();
    expect(root?.querySelector('button[data-skin="default"]')).not.toBeNull();
    expect(root?.querySelector('button[data-skin="pixel"]')).not.toBeNull();
  });

  test('语言行渲染两枚按钮（词表序 zh-CN → en），active 跟 core 广播走', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const zh = h.screen.shadowRoot?.querySelector('button[data-lang="zh-CN"]');
    const en = h.screen.shadowRoot?.querySelector('button[data-lang="en"]');
    expect(zh).not.toBeNull();
    expect(en).not.toBeNull();
    // 夹具不含 locale → 缺省 zh-CN（core/locale 的 DEFAULT_LOCALE 回落口径）
    expect(zh?.getAttribute('data-active')).toBe('true');
    expect(en?.getAttribute('data-active')).toBe('false');
    // 行文案接语言域：缺省中文稿
    expect(screenText(h.screen, '[data-role="language-row"] .row-label')).toBe('语言');
  });

  test('点击语言按钮 → dispatch settings.locale（载荷即按钮语言，不发别的命令）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    clickInScreen(h.screen, 'button[data-lang="en"]');
    expect(h.commands).toEqual([{ type: 'settings.locale', locale: 'en' }]);
  });

  test('core 广播 locale:"en" → active 翻转 + 行文案切英文（真相在 core，本屏不自存）', () => {
    h = mountScreen({ locale: 'en' });
    h.emit(h.store.getState());
    expect(h.screen.shadowRoot?.querySelector('button[data-lang="en"]')?.getAttribute('data-active'))
      .toBe('true');
    expect(h.screen.shadowRoot?.querySelector('button[data-lang="zh-CN"]')?.getAttribute('data-active'))
      .toBe('false');
    expect(screenText(h.screen, '[data-role="language-row"] .row-label')).toBe('Language');
    expect(screenText(h.screen, '[data-role="language-row"] .row-hint'))
      .toBe('Display language for UI and narration, applied immediately');
  });

  test('语言切换随广播重绘：zh-CN 广播后 active 回到中文按钮（render key 含 locale）', () => {
    h = mountScreen({ locale: 'en' });
    h.emit(h.store.getState());
    clickInScreen(h.screen, 'button[data-lang="zh-CN"]');
    expect(h.commands).toEqual([{ type: 'settings.locale', locale: 'zh-CN' }]);
    // 模拟 core 落库后广播（真实链路里由 store.setLocale 完成）
    h.emit({ ...h.store.getState(), locale: 'zh-CN' });
    expect(h.screen.shadowRoot?.querySelector('button[data-lang="zh-CN"]')?.getAttribute('data-active'))
      .toBe('true');
    expect(screenText(h.screen, '[data-role="language-row"] .row-label')).toBe('语言');
  });

  test('语言选项与显示名来自 core/locale（本屏不再手写语言名）', () => {
    expect(LOCALE_OPTIONS.map((o) => o.id)).toEqual([DEFAULT_LOCALE, 'en']);
    expect(LOCALE_OPTIONS.map((o) => o.label)).toEqual(['简体中文', 'English']);
  });

  test('偏好开关按本机持久层的值渲染（开/关）', () => {
    // @since v3.6（task_116）：偏好真相源是 localStorage（不是 core 广播）——
    //   预置 '0' → 挂载即读作关。
    localStorage.setItem('stratix.notifications.enabled', '0');
    h = mountScreen();
    h.emit(h.store.getState());
    const notice = h.screen.shadowRoot?.querySelector('button[data-pref="notificationsEnabled"]');
    expect(notice?.getAttribute('aria-checked')).toBe('false');
    expect(notice?.textContent).toBe('关');
    // 音效行走自己的键（data-pref="sfx"），没有 soundEnabled 这个契约键的按钮了。
    expect(h.screen.shadowRoot?.querySelector('button[data-pref="soundEnabled"]')).toBeNull();
    expect(h.screen.shadowRoot?.querySelector('button[data-pref="sfx"]')).not.toBeNull();
  });

  test('返回主屏 → ui.navigate(main)（点 strat-button 的真按钮，走完整事件链）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const back = h.screen.shadowRoot?.querySelector('[data-role="back"]') as
      | (HTMLElement & { shadowRoot: ShadowRoot | null })
      | null;
    const inner = back?.shadowRoot?.querySelector('button');
    if (!inner) throw new Error('返回按钮未渲染');
    inner.click();
    expect(h.commands).toContainEqual({ type: 'ui.navigate', screen: 'main' });
  });
});

describe('副驾 Agent 设置', () => {
  test('显示 service 当前值，可改成其它已装 Agent；不可用项带原因且禁止选择', async () => {
    const writes: string[] = [];
    const port: CopilotAgentPort = {
      get: async () => ({ agentKind: 'kimi' }),
      set: async (agentKind) => { writes.push(agentKind); return { agentKind }; },
    };
    const h = mountScreen({
      detectedAgents: [
        { kind: 'kimi', tier: 'T1', installed: true, status: 'installed', version: '2.8.1', path: '/bin/kimi' },
        { kind: 'codex', tier: 'T1', installed: true, status: 'installed', version: '1.0.0', path: '/bin/codex' },
        { kind: 'gemini', tier: 'T2', installed: true, status: 'installed', version: '1.0.0', path: '/bin/gemini' },
        { kind: 'claude-code', tier: 'T1', installed: false, status: 'not-installed', version: null, path: null },
      ],
    }, port);
    try {
      h.emit(h.store.getState());
      await Promise.resolve();
      await Promise.resolve();
      expect(screenText(h.screen, '[data-role="copilot-agent-current"]')).toBe('Kimi');
      const gemini = h.screen.shadowRoot?.querySelector<HTMLOptionElement>('option[value="gemini"]');
      const claude = h.screen.shadowRoot?.querySelector<HTMLOptionElement>('option[value="claude-code"]');
      expect(gemini?.disabled).toBe(true);
      expect(gemini?.textContent).toContain('尚未适配');
      expect(claude?.disabled).toBe(true);
      expect(claude?.textContent).toContain('未安装');

      const select = h.screen.shadowRoot?.querySelector<HTMLSelectElement>('select[data-role="copilot-agent"]');
      if (!select) throw new Error('副驾下拉未渲染');
      select.value = 'codex';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      expect(writes).toEqual(['codex']);
      expect(screenText(h.screen, '[data-role="copilot-agent-current"]')).toBe('Codex');
      expect(screenText(h.screen, '[data-role="copilot-agent-notice"]')).toContain('下一条副驾会话消息生效');
    } finally {
      h.unmount();
    }
  });
});

describe('模型与副驾设置（task_180）', () => {
  const custom: CopilotModelSnapshot = {
    source: 'custom-api', endpoint: 'https://api.example.test/v1', model: 'old-model',
    hasApiKey: true, configured: true, status: 'configured', statusText: '已配置，尚未自检',
    credentialError: null, lastCheck: null,
  };

  test('保存自定义 API：Key 只进入端口请求，DOM/localStorage 均不回显', async () => {
    let submitted: unknown;
    const h = mountScreen({}, undefined, backendPort({
      getModel: async () => custom,
      saveModel: async (input) => { submitted = input; return { ...custom, model: 'new-model' }; },
    }));
    try {
      await flushScreen();
      const endpoint = h.screen.shadowRoot?.querySelector<HTMLInputElement>('[data-role="model-endpoint"]')!;
      const model = h.screen.shadowRoot?.querySelector<HTMLInputElement>('[data-role="model-name"]')!;
      const key = h.screen.shadowRoot?.querySelector<HTMLInputElement>('[data-role="model-api-key"]')!;
      model.value = 'new-model';
      key.value = 'sk-ui-secret-never-render';
      clickInScreen(h.screen, 'button[data-role="model-save"]');
      await flushScreen();
      expect(submitted).toEqual({
        source: 'custom-api', endpoint: endpoint.value, model: 'new-model', apiKey: 'sk-ui-secret-never-render',
      });
      expect(h.screen.shadowRoot?.innerHTML).not.toContain('sk-ui-secret-never-render');
      expect(h.screen.shadowRoot?.querySelector<HTMLInputElement>('[data-role="model-api-key"]')?.value).toBe('');
      expect(localStorage.getItem('stratix.model.apiKey')).toBeNull();
    } finally {
      h.unmount();
    }
  });

  test('自检失败原因回到界面；成功后状态变为 ready', async () => {
    let result = { ok: false, message: 'HTTP 401：Key 无效', at: 1, latencyMs: null as number | null };
    const h = mountScreen({}, undefined, backendPort({
      getModel: async () => ({ ...custom, status: result.ok ? 'ready' : 'error', statusText: result.message }),
      testModel: async () => result,
    }));
    try {
      await flushScreen();
      clickInScreen(h.screen, 'button[data-role="model-test"]');
      await flushScreen();
      expect(screenText(h.screen, '[data-role="model-status"]')).toContain('HTTP 401：Key 无效');
      result = { ok: true, message: '连接成功：模型已响应', at: 2, latencyMs: 20 };
      clickInScreen(h.screen, 'button[data-role="model-test"]');
      await flushScreen();
      expect(screenText(h.screen, '[data-role="model-status"]')).toContain('连接成功：模型已响应');
    } finally {
      h.unmount();
    }
  });
});

describe('皮肤切换：实测 token 换掉（真 theme-controller + 真 token 文件）', () => {
  let h: Harness | undefined;
  afterEach(() => { h?.unmount(); h = undefined; });

  test('点像素 → 发 theme.set，且两张 token 表的启用状态真的翻转', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    const sheet = (id: 'default' | 'pixel'): HTMLStyleElement =>
      document.getElementById(`${STYLE_ID_PREFIX}${id}`) as HTMLStyleElement;
    // jsdom 把 style.disabled 当普通 expando：没被显式赋值读到的是 undefined（= 生效中），
    // 所以统一按「是否为 true」判禁用，不直接断言 === false。
    const isDisabled = (id: 'default' | 'pixel'): boolean => sheet(id).disabled === true;

    // 初始皮肤是 modern：default 表生效、pixel 表禁用
    expect(isDisabled('default')).toBe(false);
    expect(isDisabled('pixel')).toBe(true);
    expect(h.screen.currentThemeId).toBe('default');

    clickInScreen(h.screen, 'button[data-skin="pixel"]');

    expect(h.commands).toContainEqual({ type: 'theme.set', themeId: 'pixel' });
    // 真的换掉了：生效的那张表内容是像素皮肤的 token
    expect(isDisabled('pixel')).toBe(false);
    expect(isDisabled('default')).toBe(true);
    expect(sheet('pixel').textContent).toContain('--srf-border-width: 2px;');
    expect(h.screen.currentThemeId).toBe('pixel');
    expect(
      h.screen.shadowRoot?.querySelector('button[data-skin="pixel"]')?.getAttribute('data-active')
    ).toBe('true');
  });

  test('重复点当前皮肤是 no-op：不再发命令（避免来回切的无谓广播）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    clickInScreen(h.screen, 'button[data-skin="default"]');
    expect(h.commands).toHaveLength(0);
  });
});

// ============================================================================
// 偏好开关（@since v3.6，task_116）：四个开关统一走 localStorage 直写
//   —— 点击 → 文字在「开 / 关」之间翻转 + 键落盘 + 刷新后仍是上次那个值。
//   why 不发 settings.set：core 从未接线那条命令，派发出去只会等不到广播（死功能 #4）。
// ============================================================================

describe('偏好开关：localStorage 直写 → 文字翻转 → 刷新保持', () => {
  let h: Harness | undefined;
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { h?.unmount(); h = undefined; localStorage.clear(); });

  /** 纯展示三行仍走 localStorage；上下文行由后端端口的专项测试覆盖。 */
  const ROWS: ReadonlyArray<{ id: string; key: string; selector: string }> = [
    { id: 'notificationsEnabled', key: 'stratix.notifications.enabled', selector: 'button[data-pref="notificationsEnabled"]' },
    { id: 'sfx', key: 'stratix.sound.enabled', selector: 'button[data-pref="sfx"]' },
    { id: 'nametags', key: 'stratix.unit.nametags', selector: 'button[data-pref="nametags"]' },
  ];

  test.each(ROWS)('点「$id」→ 文字翻转为关 + 键落盘 0 + 零命令派发', (row) => {
    h = mountScreen();
    h.emit(h.store.getState());
    const node = () => h!.screen.shadowRoot?.querySelector(row.selector);

    // 缺省开
    expect(node()?.getAttribute('aria-checked')).toBe('true');
    expect(node()?.textContent).toBe('开');

    clickInScreen(h.screen, row.selector);

    // 文字真的翻了（0 像素变化 → 死功能 #4 的原症状，这里断言文本与 aria 同时变）
    expect(node()?.getAttribute('aria-checked')).toBe('false');
    expect(node()?.textContent).toBe('关');
    // 值落盘（'0' = 关）
    expect(localStorage.getItem(row.key)).toBe('0');
    // 不发 HudCommand（偏好只在本机生效）
    expect(h.commands).toHaveLength(0);
  });

  test.each(ROWS)('再点一次 → 回到开 + 键写 1', (row) => {
    h = mountScreen();
    h.emit(h.store.getState());

    clickInScreen(h.screen, row.selector);
    clickInScreen(h.screen, row.selector);

    const node = h.screen.shadowRoot?.querySelector(row.selector);
    expect(node?.getAttribute('aria-checked')).toBe('true');
    expect(node?.textContent).toBe('开');
    expect(localStorage.getItem(row.key)).toBe('1');
  });

  test('刷新后仍是上次那个值（卸载重挂 = 刷新；值取自持久层，不是内存计数）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    clickInScreen(h.screen, 'button[data-pref="notificationsEnabled"]');
    expect(localStorage.getItem('stratix.notifications.enabled')).toBe('0');

    // 卸了再挂（等价于刷新页面）
    h.unmount();
    h = mountScreen();
    h.emit(h.store.getState());

    const node = h.screen.shadowRoot?.querySelector('button[data-pref="notificationsEnabled"]');
    expect(node?.getAttribute('aria-checked')).toBe('false');
    expect(node?.textContent).toBe('关');
  });

  test('每行 DOM 上带出存储键（data-storage-key）—— 断言不用猜键名', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    for (const row of ROWS) {
      const node = h.screen.shadowRoot?.querySelector(row.selector);
      expect(node?.getAttribute('data-storage-key')).toBe(row.key);
    }
  });

  test('无实质变化时不重绘（core 侧与偏好无关的变动不改 DOM 节点身份）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const before = h.screen.shadowRoot?.querySelector('[data-pref-row="notificationsEnabled"]');

    // 与偏好无关的状态变动（多了一个单位）：签名不变 → 不重绘
    h.emit(makeState({
      units: [...UNITS, { id: 'u-2', name: 'Trinity', status: 'idle', missionId: null, power: 5 }],
    }));

    const after = h.screen.shadowRoot?.querySelector('[data-pref-row="notificationsEnabled"]');
    expect(after).toBe(before);
  });
});

// ============================================================================
// 危险区（@since v3.6，task_116）：弹窗二次确认（复用 task_112 的遮挡模式）
//   —— 先弹框、确认后才发命令、且**不再莫名退屏**；未落地的命令不给可点按钮。
// ============================================================================

describe('危险区：弹窗二次确认', () => {
  let h: Harness | undefined;
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { h?.unmount(); h = undefined; });

  /** 确认框（遮罩 + 居中面板）是否开着。 */
  const confirmOpen = (): boolean =>
    h!.screen.shadowRoot?.querySelector<HTMLElement>('[data-role="danger-confirm-layer"]')?.hidden === false;

  test('第一下只弹确认框，不发命令（不直接执行破坏性动作）', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    clickInScreen(h.screen, 'button[data-danger="selection.reset"]');

    expect(h.commands).toHaveLength(0);
    expect(confirmOpen()).toBe(true);
    const panel = h.screen.shadowRoot?.querySelector('[data-role="confirm-selection.reset"]');
    expect(panel).not.toBeNull();
    // 模态语义（R1）：role=dialog + aria-modal
    expect(panel?.getAttribute('role')).toBe('dialog');
    expect(panel?.getAttribute('aria-modal')).toBe('true');
  });

  test('确认后才发命令；确认框随之关闭', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    clickInScreen(h.screen, 'button[data-danger="selection.reset"]');
    clickInScreen(h.screen, 'button[data-danger-confirm="selection.reset"]');

    expect(h.commands).toEqual([{ type: 'selection.reset' }]);
    expect(confirmOpen()).toBe(false);
  });

  test('取消 → 什么都不发', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    clickInScreen(h.screen, 'button[data-danger="selection.reset"]');
    clickInScreen(h.screen, 'button[data-danger-cancel="selection.reset"]');

    expect(h.commands).toHaveLength(0);
    expect(confirmOpen()).toBe(false);
  });

  test('ESC 关闭确认框（双关闭途径之一：ESC + 点遮罩）', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    clickInScreen(h.screen, 'button[data-danger="selection.reset"]');
    expect(confirmOpen()).toBe(true);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(confirmOpen()).toBe(false);
    expect(h.commands).toHaveLength(0);
  });

  test('点遮罩关闭确认框（双关闭途径之二）', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    clickInScreen(h.screen, 'button[data-danger="selection.reset"]');
    // 点遮罩本身（面板里的点击不算 —— 事件目标必须正是遮罩）
    clickInScreen(h.screen, '[data-role="danger-confirm-layer"]');

    expect(confirmOpen()).toBe(false);
    expect(h.commands).toHaveLength(0);
  });

  test('确认执行后设置屏仍在（不再莫名退回主界面）', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    clickInScreen(h.screen, 'button[data-danger="selection.reset"]');
    clickInScreen(h.screen, 'button[data-danger-confirm="selection.reset"]');

    // 没有 ui.navigate —— 屏不退出
    expect(h.commands.filter((c) => c.type === 'ui.navigate')).toHaveLength(0);
    expect(h.screen.isConnected).toBe(true);
    expect(h.screen.shadowRoot?.querySelector('[data-group="danger"]')).not.toBeNull();
  });

  test('清理缓存已落地 → 可点按钮进确认流程，确认后发出 cache.clear 命令（@since v3.52）', () => {
    h = mountScreen();
    h.emit(h.store.getState());

    const row = h.screen.shadowRoot?.querySelector('[data-danger-row="cache.clear"]');
    expect(row).not.toBeNull();
    // 文案不再带「未实现」—— 命令在 core 侧真落地了。
    expect(row?.textContent).not.toContain('未实现');
    // 可点按钮：带 data-danger（点击会进确认流程，与 selection.reset 同一条路）。
    const button = row?.querySelector('button');
    expect(button?.hasAttribute('data-danger')).toBe(true);
    expect(button?.disabled).toBe(false);

    // 两步确认：点按钮 → 确认框开着（命令还没发）→ 点「确认执行」→ 命令发出、确认框关闭。
    clickInScreen(h.screen, 'button[data-danger="cache.clear"]');
    expect(confirmOpen()).toBe(true);
    expect(h.commands).toHaveLength(0);

    clickInScreen(h.screen, 'button[data-danger-confirm="cache.clear"]');
    expect(confirmOpen()).toBe(false);
    expect(h.commands).toEqual([{ type: 'cache.clear' } as unknown as HudCommand]);
    // 设置屏不退出（不莫名退屏）。
    expect(h.screen.isConnected).toBe(true);
  });
});

// ============================================================================
// 危险区 + 遮挡控制器（@since v3.6，task_116）：确认框登记进遮挡栈 ——
//   ESC 由控制器统一路由到栈顶（只关确认框，不连带把设置屏关掉）。
// ============================================================================

describe('危险区 + 遮挡控制器：确认框进栈、ESC 只关栈顶', () => {
  let unmountScreen: (() => void) | undefined;
  let unmountAdapter: (() => void) | undefined;
  let occlusion: ReturnType<typeof createOcclusionController> | undefined;
  let screen: StratSettingsScreenElement | undefined;
  let commands: HudCommand[] = [];

  afterEach(() => {
    unmountScreen?.();
    unmountAdapter?.();
    occlusion?.destroy();
    unmountScreen = undefined;
    unmountAdapter = undefined;
    occlusion = undefined;
    screen = undefined;
    commands = [];
  });

  function mountWithOcclusion(): StratSettingsScreenElement {
    commands = [];
    const store = createStore();
    const themeController = createThemeController({
      sources: { default: readCss('tokens-default.css'), pixel: readCss('tokens-pixel.css') },
      initial: 'default',
    });
    const adapter = createHudBusAdapter({
      themeController,
      onState: (handler) => store.subscribe(handler),
      emitCommand: (command) => { commands.push(command); },
    });
    unmountAdapter = adapter.mount();
    occlusion = createOcclusionController();
    const host = document.createElement('div');
    document.body.appendChild(host);
    unmountScreen = mountSettingsScreen(
      {
        dispatch: (command) => adapter.dispatch(command),
        subscribe: (handler) => adapter.subscribe(handler),
        get themeId() { return adapter.themeId; },
        subscribeTheme: (listener) => adapter.subscribeTheme(listener),
      },
      host,
      { occlusion }
    );
    const node = host.querySelector(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement;
    screen = node;
    return node;
  }

  test('确认框登记进遮挡栈（栈顶 = 当前模态）', () => {
    const s = mountWithOcclusion();
    clickInScreen(s, 'button[data-danger="selection.reset"]');
    expect(occlusion?.state.activeModal).toBe(DANGER_CONFIRM_OCCLUSION_ID);
    expect(occlusion?.state.modals).toContain(DANGER_CONFIRM_OCCLUSION_ID);
  });

  test('ESC → 控制器关栈顶（确认框），设置屏不退出', () => {
    const s = mountWithOcclusion();
    clickInScreen(s, 'button[data-danger="selection.reset"]');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(occlusion?.state.activeModal).not.toBe(DANGER_CONFIRM_OCCLUSION_ID);
    expect(s.isConnected).toBe(true);
    expect(commands).toHaveLength(0);
  });

  test('确认执行 → 确认框出栈', () => {
    const s = mountWithOcclusion();
    clickInScreen(s, 'button[data-danger="selection.reset"]');
    clickInScreen(s, 'button[data-danger-confirm="selection.reset"]');
    expect(occlusion?.state.modals).not.toContain(DANGER_CONFIRM_OCCLUSION_ID);
    expect(commands).toEqual([{ type: 'selection.reset' }]);
  });
});

describe('生命周期', () => {
  let h: Harness | undefined;
  afterEach(() => { h?.unmount(); h = undefined; });

  test('卸载后本屏退订（反复挂卸不累积监听器）', () => {
    resetBus();
    h = mountScreen();
    h.emit(h.store.getState());
    expect(h.screenSubscriberCount()).toBe(1);
    h.unmount();
    expect(h.screenSubscriberCount()).toBe(0);
    h = undefined;
    resetBus();
  });
});
// ============================================================================
// 上下文注入全局开关（@since v3.29，task_053）：localStorage 落地（不走总线）
// ============================================================================

describe('上下文注入全局开关（task_180：后端唯一真相）', () => {
  let h: Harness | undefined;
  beforeEach(() => {
    localStorage.removeItem('stratix.context.enabled');
  });
  afterEach(() => {
    h?.unmount();
    h = undefined;
    localStorage.removeItem('stratix.context.enabled');
  });

  test('偏好组渲染后端值；即使旧 localStorage 相反也不读取它', async () => {
    localStorage.setItem('stratix.context.enabled', '1');
    const getItem = jest.spyOn(Storage.prototype, 'getItem');
    h = mountScreen({}, undefined, backendPort({
      getContext: async () => ({ contextEnabled: false, initialized: true }),
    }));
    h.emit(h.store.getState());
    await flushScreen();
    const row = h.screen.shadowRoot?.querySelector('[data-pref-row="context"]');
    const btn = h.screen.shadowRoot?.querySelector('button[data-context-toggle]');
    expect(row).not.toBeNull();
    expect(btn?.textContent).toContain('关');
    expect(btn?.getAttribute('aria-checked')).toBe('false');
    expect(getItem).not.toHaveBeenCalledWith('stratix.context.enabled');
    getItem.mockRestore();
  });

  test('点击 → 后端写入并本屏重画；再点恢复；旧键和命令总线都不写', async () => {
    const writes: boolean[] = [];
    h = mountScreen({}, undefined, backendPort({
      setContext: async (enabled) => { writes.push(enabled); return { contextEnabled: enabled, initialized: true }; },
    }));
    h.emit(h.store.getState());
    await flushScreen();
    clickInScreen(h.screen, 'button[data-context-toggle]');
    await flushScreen();
    expect(writes).toEqual([false]);
    expect(localStorage.getItem('stratix.context.enabled')).toBeNull();
    expect(h.screen.shadowRoot?.querySelector('button[data-context-toggle]')?.textContent).toContain('关');

    clickInScreen(h.screen, 'button[data-context-toggle]');
    await flushScreen();
    expect(writes).toEqual([false, true]);
    expect(localStorage.getItem('stratix.context.enabled')).toBeNull();
    expect(h.screen.shadowRoot?.querySelector('button[data-context-toggle]')?.textContent).toContain('开');

    expect(h.commands).toHaveLength(0);
  });

  test('后端端口缺席时开关禁用，不回退 localStorage', () => {
    localStorage.setItem('stratix.context.enabled', '0');
    h = mountScreen();
    h.emit(h.store.getState());
    const button = h.screen.shadowRoot?.querySelector<HTMLButtonElement>('button[data-context-toggle]');
    expect(button?.disabled).toBe(true);
    expect(button?.textContent).toContain('开');
  });
});

// ============================================================================
// 单位名字行（@since v3.37，task_062）：localStorage 直写（战场头顶名字标签全局开关，
// 读取方是 world 侧 unit-presence 的 presence tick 现读 —— 不走总线）
// ============================================================================

describe('单位名字行（task_062）', () => {
  let h: Harness | undefined;
  beforeEach(() => {
    localStorage.removeItem('stratix.unit.nametags');
  });
  afterEach(() => {
    h?.unmount();
    h = undefined;
    localStorage.removeItem('stratix.unit.nametags');
  });

  test('偏好组渲染「单位名字」行；缺省读作开', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const row = h.screen.shadowRoot?.querySelector('[data-pref-row="nametags"]');
    const btn = h.screen.shadowRoot?.querySelector('button[data-nametag-toggle]');
    expect(row).not.toBeNull();
    expect(btn?.textContent).toContain('开');
    expect(btn?.getAttribute('aria-checked')).toBe('true');
  });

  test('点击 → 写 localStorage 值 0 并本屏重画为关；再点回 1；全程零命令派发', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    clickInScreen(h.screen, 'button[data-nametag-toggle]');
    expect(localStorage.getItem('stratix.unit.nametags')).toBe('0');
    expect(h.screen.shadowRoot?.querySelector('button[data-nametag-toggle]')?.textContent).toContain('关');

    clickInScreen(h.screen, 'button[data-nametag-toggle]');
    expect(localStorage.getItem('stratix.unit.nametags')).toBe('1');
    expect(h.screen.shadowRoot?.querySelector('button[data-nametag-toggle]')?.textContent).toContain('开');

    // 表现开关只在本机生效：不发 HudCommand（断言零派发）
    expect(h.commands).toHaveLength(0);
  });

  test('预置 0（全局关）→ 挂载即读作关', () => {
    localStorage.setItem('stratix.unit.nametags', '0');
    h = mountScreen();
    h.emit(h.store.getState());
    expect(h.screen.shadowRoot?.querySelector('button[data-nametag-toggle]')?.textContent).toContain('关');
  });
});

// ============================================================================
// 音效行（@since v3.36，task_060）：localStorage 直写（总开关 + 音量滑条，不走总线）
// ============================================================================

describe('音效行（task_060）', () => {
  let h: Harness | undefined;
  beforeEach(() => {
    localStorage.removeItem('stratix.sfx.enabled');
    localStorage.removeItem('stratix.sfx.volume');
    localStorage.removeItem('stratix.sound.enabled');
    localStorage.removeItem('stratix.sound.volume');
  });
  afterEach(() => {
    h?.unmount();
    h = undefined;
    localStorage.removeItem('stratix.sfx.enabled');
    localStorage.removeItem('stratix.sfx.volume');
    localStorage.removeItem('stratix.sound.enabled');
    localStorage.removeItem('stratix.sound.volume');
  });

  test('偏好组渲染「音效」行：开关缺省开 + 音量档位按钮缺省 70%（声音引擎缺省音量）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const row = h.screen.shadowRoot?.querySelector('[data-pref-row="sfx"]');
    expect(row).not.toBeNull();
    const toggle = h.screen.shadowRoot?.querySelector('button[data-sfx-toggle]');
    expect(toggle?.getAttribute('aria-checked')).toBe('true');
    expect(toggle?.textContent).toContain('开');
    // 音量控件：档位按钮 + 滑条（@since v3.6，task_116）
    const preset = h.screen.shadowRoot?.querySelector('button[data-role="sfx-volume-preset"]');
    expect(preset?.textContent).toBe('70%');
    expect(preset?.getAttribute('title')).toContain('音量 70%');
    const slider = h.screen.shadowRoot?.querySelector<HTMLInputElement>('input[data-role="sfx-volume"]');
    expect(slider).not.toBeNull();
    expect(slider?.value).toBe('70');
    expect(slider?.getAttribute('min')).toBe('0');
    expect(slider?.getAttribute('max')).toBe('100');
  });

  test('点开关 → 写 localStorage 值 0 并本屏重画为关；再点回 1；全程零命令派发', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    clickInScreen(h.screen, 'button[data-sfx-toggle]');
    expect(localStorage.getItem('stratix.sound.enabled')).toBe('0');
    expect(h.screen.shadowRoot?.querySelector('button[data-sfx-toggle]')?.textContent).toContain('关');

    clickInScreen(h.screen, 'button[data-sfx-toggle]');
    expect(localStorage.getItem('stratix.sound.enabled')).toBe('1');
    expect(h.screen.shadowRoot?.querySelector('button[data-sfx-toggle]')?.textContent).toContain('开');

    // 开关只在本机生效：不发 HudCommand（与上下文注入行同一口径 —— 断言零派发）
    expect(h.commands).toHaveLength(0);
  });

  test('音效开关只写一个键（收敛：两条声音通路听同一道闸，老键不再被写）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    clickInScreen(h.screen, 'button[data-sfx-toggle]');
    expect(localStorage.getItem('stratix.sound.enabled')).toBe('0');
    clickInScreen(h.screen, 'button[data-sfx-toggle]');
    expect(localStorage.getItem('stratix.sound.enabled')).toBe('1');
    // 老键（stratix.sfx.enabled）不再是活跃键：切换过程中一个字节都不写
    expect(localStorage.getItem('stratix.sfx.enabled')).toBeNull();
  });

  test('老键迁移（task_130）：老机器上的 stratix.sfx.* 值被搬进新键，老键清掉', () => {
    localStorage.setItem('stratix.sfx.enabled', '0');
    localStorage.setItem('stratix.sfx.volume', '0.3');
    h = mountScreen();
    h.emit(h.store.getState());
    // 老值落到新键（音量 0-1 口径 → 0-100）
    expect(localStorage.getItem('stratix.sound.enabled')).toBe('0');
    expect(localStorage.getItem('stratix.sound.volume')).toBe('30');
    // 老键清掉：收敛后只剩一个活跃键
    expect(localStorage.getItem('stratix.sfx.enabled')).toBeNull();
    expect(localStorage.getItem('stratix.sfx.volume')).toBeNull();
    // 界面显示的是迁移后的值（音效行读作关）
    expect(h.screen.shadowRoot?.querySelector('button[data-sfx-toggle]')?.textContent).toContain('关');
  });

  test('预置 0（全局关）→ 挂载即读作关；音量预置 40 → 档位按钮与滑条都按存储值渲染', () => {
    localStorage.setItem('stratix.sound.enabled', '0');
    localStorage.setItem('stratix.sound.volume', '40');
    h = mountScreen();
    h.emit(h.store.getState());
    expect(h.screen.shadowRoot?.querySelector('button[data-sfx-toggle]')?.getAttribute('aria-checked')).toBe('false');
    const slider = h.screen.shadowRoot?.querySelector<HTMLInputElement>('input[data-role="sfx-volume"]');
    expect(slider?.value).toBe('40');
    expect(h.screen.shadowRoot?.querySelector('button[data-role="sfx-volume-preset"]')?.textContent).toBe('40%');
  });

  test('拖动音量滑条 → input 即写声音引擎的音量键（不等 change）；不发命令', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const slider = h.screen.shadowRoot?.querySelector<HTMLInputElement>('input[data-role="sfx-volume"]');
    if (!slider) throw new Error('音量滑条未渲染');
    slider.value = '30';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    // 引擎每次播放现读这个键 → 拖完即生效（死功能 #5 的正解）
    expect(localStorage.getItem('stratix.sound.volume')).toBe('30');
    expect(readSoundVolume()).toBe(30);
    // 收敛（task_130）：音效服务读的是**同一个**键（0-100 口径），老键不再被写
    expect(localStorage.getItem('stratix.sfx.volume')).toBeNull();
    expect(h.commands).toHaveLength(0);
  });

  test('拖动音量 → title 与档位文字实时同步（不重画，拖拽不断）', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const slider = h.screen.shadowRoot?.querySelector<HTMLInputElement>('input[data-role="sfx-volume"]');
    if (!slider) throw new Error('音量滑条未渲染');
    slider.value = '0';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(slider.getAttribute('title')).toBe('音量 静音');
    const preset = h.screen.shadowRoot?.querySelector('button[data-role="sfx-volume-preset"]');
    expect(preset?.textContent).toBe('静音');
    expect(preset?.getAttribute('title')).toContain('音量 静音');
  });

  test('点档位按钮 → 循环 静音 → 30 → 70 → 100 → 静音，且实时反映到声音引擎', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const presetText = (): string | null | undefined =>
      h!.screen.shadowRoot?.querySelector('button[data-role="sfx-volume-preset"]')?.textContent;

    // 缺省 70 → 点一下到 100
    expect(presetText()).toBe('70%');
    clickInScreen(h.screen, 'button[data-role="sfx-volume-preset"]');
    expect(readSoundVolume()).toBe(100);
    expect(presetText()).toBe('100%');

    // 100 → 回到静音
    clickInScreen(h.screen, 'button[data-role="sfx-volume-preset"]');
    expect(readSoundVolume()).toBe(0);
    expect(presetText()).toBe('静音');

    // 静音 → 30 → 70
    clickInScreen(h.screen, 'button[data-role="sfx-volume-preset"]');
    expect(readSoundVolume()).toBe(30);
    clickInScreen(h.screen, 'button[data-role="sfx-volume-preset"]');
    expect(readSoundVolume()).toBe(70);
    expect(h.commands).toHaveLength(0);
  });

  test('音量档位按钮的 title 与 aria-label 都带当前档位', () => {
    h = mountScreen();
    h.emit(h.store.getState());
    const preset = h.screen.shadowRoot?.querySelector('button[data-role="sfx-volume-preset"]');
    expect(preset?.getAttribute('title')).toContain('音量 70%');
    expect(preset?.getAttribute('aria-label')).toBe('音量 70%');
  });
});

// ============================================================================
// task_056：自定义 agent 注册管理组（端口注入才有；移除 = 断检测，角色保留）
// ============================================================================

describe('task_056 设置屏：自定义 agent 注册组', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  function mountWithPort(
    script: { rows?: Array<{ id: string; name: string; probeCmd: string; runCmdTemplate: string; outputParser: 'plain' | 'json'; createdAt: number }>; removeResult?: { ok: boolean; error?: string } } = {}
  ): { screen: StratSettingsScreenElement; calls: string[]; unmount: () => void } {
    const calls: string[] = [];
    const port: CustomAgentsPort = {
      async list() {
        calls.push('list');
        return { ok: true, agents: script.rows ?? [] };
      },
      // 设置屏不消费 create / probe（新增入口在向导）—— 空实现只满足端口形状。
      async create() {
        return { ok: false, error: 'not supported here' };
      },
      async remove(id) {
        calls.push(`remove:${id}`);
        return script.removeResult ?? { ok: true };
      },
      async probe() {
        return { ok: false, error: 'not supported here' };
      },
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const commands: HudCommand[] = [];
    const store = createStore();
    const themeController = createThemeController({
      sources: { default: readCss('tokens-default.css'), pixel: readCss('tokens-pixel.css') },
      initial: 'default',
    });
    const adapter = createHudBusAdapter({
      themeController,
      onState: (handler) => store.subscribe(handler),
      emitCommand: (command) => { commands.push(command); },
    });
    const unmountAdapter = adapter.mount();
    const deps: SettingsScreenDeps = {
      dispatch: (command) => adapter.dispatch(command),
      subscribe: (handler) => adapter.subscribe(handler),
      // 皮肤（@since v3.6，task_115）：活读 adapter.themeId（getter），别用快照。
      get themeId() { return adapter.themeId; },
      subscribeTheme: (listener) => adapter.subscribeTheme(listener),
    };
    const unmountScreen = mountSettingsScreen(deps, host, { customAgents: port });
    const screen = host.querySelector(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement;
    return {
      screen,
      calls,
      unmount: () => {
        unmountScreen();
        unmountAdapter();
        host.remove();
      },
    };
  }

  test('端口注入 + 注册行：列表渲染（名字 / 探测命令 / 解析器），移除按钮打端口并重拉', async () => {
    const h = mountWithPort({
      rows: [{ id: 'myagent', name: 'MyAgent', probeCmd: 'myagent --version', runCmdTemplate: 'myagent ask {prompt}', outputParser: 'json', createdAt: 0 }],
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const row = h.screen.shadowRoot?.querySelector('[data-role="custom-agent-row"][data-id="myagent"]');
    expect(row).not.toBeNull();
    expect(row?.textContent).toContain('MyAgent');
    expect(row?.textContent).toContain('myagent --version');
    expect(row?.textContent).toContain('json');

    const button = row?.querySelector<HTMLButtonElement>('[data-custom-remove]');
    button?.click();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(h.calls).toContain('remove:myagent');
    expect(h.calls.filter((call) => call === 'list').length).toBeGreaterThanOrEqual(2); // 移除后重拉
    h.unmount();
  });

  test('端口注入但注册表为空：空态提示（指向向导的新增入口）', async () => {
    const h = mountWithPort({ rows: [] });
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const group = h.screen.shadowRoot?.querySelector('[data-group="custom-agents"]');
    expect(group).not.toBeNull();
    expect(group?.textContent).toContain('还没有自定义 agent 注册');
    expect(group?.textContent).toContain('角色档案保留'); // 删除语义的文案契约：断检测不删角色
    h.unmount();
  });

  test('端口未注入：整组不渲染（非 Electron 降级）', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const store = createStore();
    const themeController = createThemeController({
      sources: { default: readCss('tokens-default.css'), pixel: readCss('tokens-pixel.css') },
      initial: 'default',
    });
    const adapter = createHudBusAdapter({
      themeController,
      onState: (handler) => store.subscribe(handler),
      emitCommand: () => undefined,
    });
    const unmountAdapter = adapter.mount();
    const unmountScreen = mountSettingsScreen(
      {
        dispatch: (command) => adapter.dispatch(command),
        subscribe: (handler) => adapter.subscribe(handler),
        get themeId() { return adapter.themeId; },
        subscribeTheme: (listener) => adapter.subscribeTheme(listener),
      },
      host
    );
    const screen = host.querySelector(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement;
    expect(screen.shadowRoot?.querySelector('[data-group="custom-agents"]')).toBeNull();
    unmountScreen();
    unmountAdapter();
    host.remove();
  });
});

// ============================================================================
// task_212_02：重看轻引导（偏好组四行之后追加的一行）
//   轻引导标记的真相源在后端偏好（task_212_01）—— 本屏**不读不写**它，只经回调叫组合根
//   `tour.start({ force: true })`。回调缺席 ⇒ 不给可点按钮（假按钮禁令，与危险区同一口径）。
// ============================================================================

describe('task_212_02 设置屏：重看轻引导', () => {
  let cleanup: (() => void) | undefined;
  afterEach(() => {
    cleanup?.();
    cleanup = undefined;
  });

  interface ReplayHarness {
    readonly screen: StratSettingsScreenElement;
    readonly commands: HudCommand[];
    readonly replay: jest.Mock<void, []>;
  }

  /** 真 store + 真 adapter（与文件头夹具同口径）；重看回调经 deps 或经 mountSettingsScreen 的 options 给。 */
  function mountWithReplay(via: 'deps' | 'options' | 'none'): ReplayHarness {
    const commands: HudCommand[] = [];
    const store = createStore();
    const themeController = createThemeController({
      sources: { default: readCss('tokens-default.css'), pixel: readCss('tokens-pixel.css') },
      initial: 'default',
    });
    const adapter = createHudBusAdapter({
      themeController,
      onState: (handler) => store.subscribe(handler),
      emitCommand: (command) => { commands.push(command); },
    });
    const replay = jest.fn<void, []>();
    const deps: SettingsScreenDeps = {
      dispatch: (command) => adapter.dispatch(command),
      subscribe: (handler) => adapter.subscribe(handler),
      get themeId() { return adapter.themeId; },
      subscribeTheme: (listener) => adapter.subscribeTheme(listener),
      ...(via === 'deps' ? { onReplayOnboardingTour: replay } : {}),
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmountScreen = mountSettingsScreen(
      deps,
      host,
      via === 'options' ? { onReplayOnboardingTour: replay } : {}
    );
    const unmountAdapter = adapter.mount();
    store.patch(makeState());
    const screen = host.querySelector(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement;
    cleanup = () => {
      unmountScreen();
      unmountAdapter();
      host.remove();
      document.head.querySelectorAll(`style[id^="${STYLE_ID_PREFIX}"]`).forEach((n) => n.remove());
    };
    return { screen, commands, replay };
  }

  const tourRow = (screen: StratSettingsScreenElement): Element | null | undefined =>
    screen.shadowRoot?.querySelector('[data-role="onboarding-tour-row"]');
  const replayButton = (screen: StratSettingsScreenElement): HTMLButtonElement | null | undefined =>
    screen.shadowRoot?.querySelector<HTMLButtonElement>('button[data-role="replay-onboarding-tour"]');

  test('有回调 ⇒ 偏好组四行之后渲染「轻引导」行 + 可点的「重看」；点击调用回调恰好一次、不发命令', () => {
    const h = mountWithReplay('deps');
    const row = tourRow(h.screen);
    const group = h.screen.shadowRoot?.querySelector('[data-group="preferences"]');

    // 行在偏好组里，排在四个偏好开关行之后（位置契约：「在偏好行之后新增一行」）。
    expect(group?.contains(row ?? null)).toBe(true);
    expect(group?.querySelectorAll('[data-pref-row]').length).toBe(4);
    expect(row?.previousElementSibling?.getAttribute('data-pref-row')).toBe('nametags');
    expect(group?.lastElementChild).toBe(row);

    // 文案契约。
    expect(row?.querySelector('.row-label')?.textContent).toBe('轻引导');
    expect(row?.querySelector('.row-hint')?.textContent).toBe('三步指路：命令行 → 新建角色 → 看战场态势');
    expect(replayButton(h.screen)?.textContent).toBe('重看');
    expect(replayButton(h.screen)?.disabled).toBe(false);

    clickInScreen(h.screen, 'button[data-role="replay-onboarding-tour"]');

    expect(h.replay).toHaveBeenCalledTimes(1);
    // 重看是组合根的事（tour.start）：本屏不派 HudCommand、不写任何 localStorage 键。
    expect(h.commands).toHaveLength(0);
    expect(localStorage.getItem('stratix.onboarding.tour.done')).toBeNull();
  });

  test('回调经 mountSettingsScreen 的 options 传入 ⇒ 并进 deps；皮肤 getter 仍是活的（高亮跟着切）', () => {
    const h = mountWithReplay('options');
    expect(replayButton(h.screen)?.disabled).toBe(false);

    // 并进 deps 的那一下不许把 themeId 拍成快照：切皮肤后高亮要跟上。
    clickInScreen(h.screen, 'button[data-skin="pixel"]');
    expect(h.screen.currentThemeId).toBe('pixel');
    expect(h.screen.shadowRoot?.querySelector('button[data-skin="pixel"]')?.getAttribute('data-active'))
      .toBe('true');
    expect(h.screen.shadowRoot?.querySelector('button[data-skin="default"]')?.getAttribute('data-active'))
      .toBe('false');

    clickInScreen(h.screen, 'button[data-role="replay-onboarding-tour"]');
    expect(h.replay).toHaveBeenCalledTimes(1);
    expect(h.commands).toEqual([{ type: 'theme.set', themeId: 'pixel' }]); // 只有切皮肤那一条
  });

  test('无回调 ⇒ 没有可点的「重看」按钮：行还在、按钮禁用并说明原因；点了也不发命令', () => {
    const h = mountWithReplay('none');

    expect(h.screen.shadowRoot?.querySelector('button[data-role="replay-onboarding-tour"]:not([disabled])'))
      .toBeNull();
    const button = replayButton(h.screen);
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute('title') ?? '').not.toBe('');
    // 行还在（二选一里取「行还在、说明为什么不能点」—— 与危险区未落地命令同一口径）。
    expect(tourRow(h.screen)).not.toBeNull();

    expect(() => clickInScreen(h.screen, 'button[data-role="replay-onboarding-tour"]')).not.toThrow();
    expect(h.commands).toHaveLength(0);
  });

  test('主屏把 onReplayOnboardingTour 透传到设置屏（点「重看」⇒ 先回主屏，回主屏后才回调一次）', () => {
    const commands: HudCommand[] = [];
    const store = createStore();
    const themeController = createThemeController({
      sources: { default: readCss('tokens-default.css'), pixel: readCss('tokens-pixel.css') },
      initial: 'default',
    });
    const adapter = createHudBusAdapter({
      themeController,
      onState: (handler) => store.subscribe(handler),
      emitCommand: (command) => { commands.push(command); },
    });
    const replay = jest.fn<void, []>();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const screen = createMainScreen(adapter, { onReplayOnboardingTour: replay });
    const unmountMain = screen.mount(host);
    const unmountAdapter = adapter.mount();
    cleanup = () => {
      unmountMain();
      unmountAdapter();
      host.remove();
      document.head.querySelectorAll(`style[id^="${STYLE_ID_PREFIX}"]`).forEach((n) => n.remove());
    };
    store.patch(makeState());
    expect(host.querySelector(SETTINGS_SCREEN_TAG)).toBeNull(); // 起始在主屏

    // core 广播切到设置屏（顶栏 ⋯ → 去设置 的落点）。
    store.patch({ ...makeState(), currentScreen: 'settings' });
    const settings = host.querySelector(SETTINGS_SCREEN_TAG) as StratSettingsScreenElement;
    const button = replayButton(settings);
    expect(button?.disabled).toBe(false);

    button?.click();

    // task_212_02 R3：点「重看」不再就地开引导 —— 设置屏开着时主屏布局已被拆掉，
    //   三步目标不在 DOM 里（聚光框 0×0）。改为「先回主屏」：派发与返回/ESC/遮罩同一条命令，
    //   主屏布局回来（renderMain 走完）才开走三步 ⇒ 此刻回调还没被调。
    expect(commands).toEqual([{ type: 'ui.navigate', screen: 'main' }]);
    expect(replay).not.toHaveBeenCalled();

    // core 回报「回到主屏」⇒ 主屏布局重建 ⇒ 这时才回调一次。
    store.setCurrentScreen(null);
    expect(replay).toHaveBeenCalledTimes(1);
  });
});
