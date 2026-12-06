/**
 * 集成测试：角色屏「能力」tab（@since task_217_03_02）—— 把 ③a 的 Adapter Manifest
 *   变成人读能力表。
 *
 * 覆盖：
 *   - 空态：端口未接（能力信息未接上）/ 角色没绑 agent 类型 / 该 kind 不在清单内；
 *   - 读取中；
 *   - 读取失败（503 口径）：显示**真实原因** + 可重试入口，点重试后恢复；
 *   - 表格六行（Harness / 版本 / 可指挥性 / 最终结构化输出 / 视觉 / 设计评审资格）+ 证据状态中文标签；
 *   - 设计评审资格纯函数：只认 vision=verified；documented/unknown/unsupported/blocked 一律不可承担；
 *     弱模型（glm-5.3-flash）不得被标成设计评审可用，且不按模型名开白名单；
 *   - 长 note 完整呈现（收在可展开详情里，不截断）；
 *   - 32 个角色只发一次请求；切 tab / 切角色不重复请求；
 *   - 竞态：端口替换后旧端口的慢响应不许覆盖新快照；卸载后陈旧回写被拦。
 *
 * @jest-environment jsdom
 *
 * 夹具口径：store / bus-adapter 都是真件（同 character-editor-tabs.test.ts），
 *   能力数据经**注入的假端口**进来（真 HTTP 链由 app 侧单测与父会话真机验证负责）。
 */

import { createStore } from '../../core/store';
import type { CharacterView, HudCommand, UnitView, WorldState } from '../../core/types';
import { createHudBusAdapter } from '../bridge/bus-adapter';
import { createThemeController } from '../theme/theme-controller';
import type {
  AgentCapabilityClaim,
  AgentManifestCapabilities,
  AgentManifestPort,
  AgentManifestView,
} from '../screens/agent-manifest-port';
import {
  CHARACTER_SCREEN_TAG,
  mountCharacterScreen,
  type StratCharacterScreenElement,
} from '../screens/character-screen';
import { renderCharacterCapabilitiesTab } from '../screens/character-screen-templates';
import { CHARACTER_SCREEN_CHROME } from '../screens/character-screen-chrome';

/* ------------------------------------------------------------------ 夹具 —— */

const claim = (status: AgentCapabilityClaim['status'], note?: string): AgentCapabilityClaim =>
  note === undefined ? { status } : { status, note };

const capabilities = (overrides: Partial<AgentManifestCapabilities> = {}): AgentManifestCapabilities => ({
  drivability: claim('verified', '`claude -p` 实测可指挥'),
  machineEvents: claim('verified'),
  finalStructuredOutput: claim('verified', 'result 信封实测'),
  session: claim('verified'),
  vision: claim('unknown', '未探测'),
  model: claim('verified', '模型身份由机器输出自证：glm-5.3-flash'),
  ...overrides,
});

const manifest = (overrides: Partial<AgentManifestView> = {}): AgentManifestView => ({
  kind: 'claude-code',
  binary: 'claude',
  outputMode: 'streamJson',
  launchPath: { status: 'verified', value: '/usr/local/bin/claude' },
  installSource: { status: 'verified', value: 'system-path' },
  version: { status: 'verified', value: '2.1.337' },
  auth: { status: 'unknown', value: null, note: '现有探测器不执行认证探测' },
  probeDiagnostics: [],
  capabilities: capabilities(),
  ...overrides,
});

const LONG_NOTE = 'result 信封实测（result=PONG-217-GLM、subtype=success、is_error=false）收尾；'
  + 'result 文本不重复上送成 message（assistant 已带同段文本）。';

const CHARACTERS: CharacterView[] = [
  { id: 'c-neo', name: 'Neo', persona: '引路人', level: 2, experience: 130, agentKind: 'claude-code' },
  { id: 'c-morph', name: '墨菲斯', persona: '领航员', level: 1, experience: 0, agentKind: 'codex' },
  { id: 'c-nokind', name: '无名', persona: '还没绑 agent', level: 1, experience: 0 },
];

const UNITS: UnitView[] = [
  { id: 'unit_c-neo', name: 'Neo', status: 'idle', missionId: null, power: 3, characterId: 'c-neo' },
  { id: 'unit_c-morph', name: '墨菲斯', status: 'idle', missionId: null, power: 2, characterId: 'c-morph' },
  { id: 'unit_c-nokind', name: '无名', status: 'idle', missionId: null, power: 1, characterId: 'c-nokind' },
];

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: UNITS,
    missions: [],
    selection: { unitIds: ['unit_c-neo'], previewUnitIds: [], revision: 0 },
    characters: CHARACTERS,
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

/** 可控的假端口：每次 list() 都挂起，由测试显式放行 / 拒绝（模拟慢响应与 503）。 */
class FakeManifestPort implements AgentManifestPort {
  calls = 0;
  private _pending: Array<{
    resolve: (value: readonly AgentManifestView[]) => void;
    reject: (error: unknown) => void;
  }> = [];

  list(): Promise<readonly AgentManifestView[]> {
    this.calls += 1;
    return new Promise<readonly AgentManifestView[]>((resolve, reject) => {
      this._pending.push({ resolve, reject });
    });
  }

  /** 放行最早那次挂起的请求。 */
  resolveNext(value: readonly AgentManifestView[]): void {
    const pending = this._pending.shift();
    pending?.resolve(value);
  }

  /** 让最早那次挂起的请求失败（模拟 503 / 网络失败）。 */
  rejectNext(error: Error): void {
    const pending = this._pending.shift();
    pending?.reject(error);
  }
}

interface Harness {
  readonly screen: StratCharacterScreenElement;
  readonly commands: HudCommand[];
  readonly store: ReturnType<typeof createStore>;
  unmount(): void;
}

function mountScreen(
  options: { port?: AgentManifestPort | null; state?: Partial<WorldState> } = {}
): Harness {
  const commands: HudCommand[] = [];
  const store = createStore(makeState(options.state));
  const themeController = createThemeController({ sources: { default: '', pixel: '' }, initial: 'default' });
  const adapter = createHudBusAdapter({
    themeController,
    onState: (handler) => store.subscribe(handler),
    emitCommand: (command) => { commands.push(command); },
  });
  const unmountAdapter = adapter.mount();
  const screenDeps = {
    dispatch: (command: HudCommand) => adapter.dispatch(command),
    subscribe: (handler: (state: WorldState) => void) => adapter.subscribe(handler),
  };

  const host = document.createElement('div');
  document.body.appendChild(host);
  const unmountScreen = mountCharacterScreen(screenDeps, host, {
    agentManifests: options.port ?? null,
  });
  const screen = host.querySelector(CHARACTER_SCREEN_TAG) as StratCharacterScreenElement;
  if (!screen?.shadowRoot) throw new Error('角色屏未 upgrade（shadowRoot 为空）');
  store.patch({});

  return {
    screen,
    commands,
    store,
    unmount: () => { unmountScreen(); unmountAdapter(); host.remove(); },
  };
}

/* -------------------------------------------------------------- 测试助手 —— */

function clickTab(screen: StratCharacterScreenElement, tab: string): void {
  screen.shadowRoot
    ?.querySelector(`[data-role="editor-tab"][data-tab="${tab}"]`)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

function clickAction(screen: StratCharacterScreenElement, action: string): void {
  screen.shadowRoot
    ?.querySelector(`[data-action="${action}"]`)
    ?.dispatchEvent(new CustomEvent('strat-button-click', { bubbles: true }));
}

function clickCard(screen: StratCharacterScreenElement, characterId: string): void {
  screen.shadowRoot
    ?.querySelector(`[data-role="card"][data-character-id="${characterId}"]`)
    ?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

/** 放掉微任务 + 宏任务，让在途 promise 的回调落地。 */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function textOf(screen: StratCharacterScreenElement, selector: string): string {
  return screen.shadowRoot?.querySelector(selector)?.textContent ?? '';
}

/* -------------------------------------------------------------- 测试体 —— */

describe('角色屏 · 能力 tab（task_217_03_02）', () => {
  beforeEach(() => { document.body.innerHTML = ''; });
  afterEach(() => { document.body.innerHTML = ''; });

  test('空态：端口未接 → 「能力信息未接上」（不是「无能力」）；角色没绑 agent 类型 → 如实说没绑', async () => {
    const harness = mountScreen();
    clickTab(harness.screen, 'capabilities');
    await settle();

    expect(textOf(harness.screen, '[data-role="capabilities-unavailable"]')).toContain('能力信息未接上');
    // 没端口 ≠ 没能力：不得出现「无能力」这类结论，也不得报错。
    expect(harness.screen.shadowRoot?.querySelector('[data-role="capabilities-error"]')).toBeNull();
    expect(harness.screen.shadowRoot?.querySelector('[data-cap-row="harness"]')).toBeNull();

    // 角色没绑 agent 类型 → 说「没绑」，不说「没能力」。
    const port = new FakeManifestPort();
    harness.screen.agentManifestPort = port;
    clickCard(harness.screen, 'c-nokind');
    await settle();
    port.resolveNext([manifest()]);
    await settle();

    expect(textOf(harness.screen, '[data-role="capabilities-no-kind"]')).toContain('未绑定 agent 类型');
    expect(harness.screen.shadowRoot?.querySelector('[data-cap-row="harness"]')).toBeNull();

    harness.unmount();
  });

  test('读取中 → 真实失败（503 口径）→ 显示原因 + 重试入口 → 点重试后恢复', async () => {
    const port = new FakeManifestPort();
    const harness = mountScreen({ port });

    clickTab(harness.screen, 'capabilities');
    await settle();
    expect(textOf(harness.screen, '[data-role="capabilities-loading"]')).toContain('能力读取中');

    // 服务侧 503（探测未启用）：端口抛错，屏显示真实原因。
    port.rejectNext(new Error('读取 Agent 能力清单失败：本进程未启用本地 CLI agent 探测（detectAgents=false）'));
    await settle();
    const error = textOf(harness.screen, '[data-role="capabilities-error"]');
    expect(error).toContain('读取失败');
    expect(error).toContain('detectAgents=false');
    // 不许把失败写成「无能力」。
    expect(harness.screen.shadowRoot?.querySelector('[data-role="capabilities-missing"]')).toBeNull();

    // 重试：显式动作 → 再发一次请求 → 成功出表。
    clickAction(harness.screen, 'retry-capabilities');
    await settle();
    expect(port.calls).toBe(2);
    port.resolveNext([manifest()]);
    await settle();
    expect(harness.screen.shadowRoot?.querySelector('[data-cap-row="harness"]')).not.toBeNull();

    harness.unmount();
  });

  test('能力表六行齐全 + 证据状态中文标签（unknown → 未记录）', async () => {
    const port = new FakeManifestPort();
    const harness = mountScreen({ port });
    clickTab(harness.screen, 'capabilities');
    await settle();
    port.resolveNext([manifest()]);
    await settle();

    for (const key of ['harness', 'version', 'drivability', 'final-output', 'vision', 'design-review']) {
      expect(harness.screen.shadowRoot?.querySelector(`[data-cap-row="${key}"]`)).not.toBeNull();
    }
    const harnessRow = harness.screen.shadowRoot?.querySelector('[data-cap-row="harness"]');
    expect(harnessRow?.textContent).toContain('claude');
    expect(harnessRow?.textContent).toContain('streamJson');
    // 证据状态标签：verified → 实测；unknown → 未记录。
    expect(harnessRow?.querySelector('.cap-status')?.textContent).toBe('实测');
    const visionRow = harness.screen.shadowRoot?.querySelector('[data-cap-row="vision"]');
    expect(visionRow?.querySelector('.cap-status')?.textContent).toBe('未记录');
    expect(visionRow?.textContent).toContain('未记录');

    harness.unmount();
  });

  test('设计评审资格：只认 vision=verified；弱模型不得被标成可用；不按模型名开白名单', async () => {
    // vision=verified → 可承担。
    const okPort = new FakeManifestPort();
    const ok = mountScreen({
      port: okPort,
      state: { selection: { unitIds: ['unit_c-morph'], previewUnitIds: [], revision: 0 } },
    });
    clickTab(ok.screen, 'capabilities');
    await settle();
    okPort.resolveNext([
      manifest({
        kind: 'codex',
        capabilities: capabilities({ vision: claim('verified', '实测支持图片输入') }),
      }),
    ]);
    await settle();
    const reviewRow = ok.screen.shadowRoot?.querySelector('[data-cap-row="design-review"]');
    expect(reviewRow?.textContent).toContain('可承担视觉评审');
    ok.unmount();

    // vision=documented/unknown/unsupported/blocked → 一律不可承担 + 原因。
    // 注意：这份 Manifest 的 model note 写着 glm-5.3-flash（弱模型）——
    //   结论仍必须是「不可承担」：资格只看 vision 证据，不看模型名。
    for (const status of ['documented', 'unknown', 'unsupported', 'blocked'] as const) {
      const port = new FakeManifestPort();
      const harness = mountScreen({ port });
      clickTab(harness.screen, 'capabilities');
      await settle();
      port.resolveNext([manifest({ capabilities: capabilities({ vision: claim(status, '视觉口径说明') }) })]);
      await settle();
      const row = harness.screen.shadowRoot?.querySelector('[data-cap-row="design-review"]');
      // 结论格必须是「不可承担视觉评审」（精确相等 —— 不拿子串糊弄）。
      expect(row?.querySelector('.cap-value')?.textContent).toBe('不可承担视觉评审');
      expect(row?.textContent).toContain(status);
      harness.unmount();
    }
  });

  test('长 note 完整收在可展开详情里（不截断、不撑破表格）', async () => {
    const port = new FakeManifestPort();
    const harness = mountScreen({ port });
    clickTab(harness.screen, 'capabilities');
    await settle();
    port.resolveNext([manifest({
      capabilities: capabilities({ finalStructuredOutput: claim('verified', LONG_NOTE) }),
    })]);
    await settle();

    const row = harness.screen.shadowRoot?.querySelector('[data-cap-row="final-output"]');
    const details = row?.querySelector('[data-role="cap-details"]');
    expect(details).not.toBeNull();
    expect(details?.textContent).toContain('PONG-217-GLM');
    expect(details?.textContent).toContain('is_error=false');
    // 结论格不塞长文（长文只在可展开详情里 —— 渐进披露，不撑破表格）。
    expect(row?.querySelector('.cap-value')?.textContent).not.toContain('PONG-217-GLM');

    harness.unmount();
  });

  test('32 个角色只发一次请求；切 tab / 切角色不重复请求', async () => {
    const many: CharacterView[] = Array.from({ length: 32 }, (_, index) => ({
      id: `c-${index}`,
      name: `角色${index}`,
      persona: '干活的',
      level: 1,
      experience: 0,
      agentKind: 'claude-code' as const,
    }));
    const manyUnits: UnitView[] = many.map((character) => ({
      id: `unit_${character.id}`,
      name: character.name,
      status: 'idle' as const,
      missionId: null,
      power: 1,
      characterId: character.id,
    }));

    const port = new FakeManifestPort();
    const harness = mountScreen({
      port,
      state: {
        characters: many,
        units: manyUnits,
        selection: { unitIds: ['unit_c-0'], previewUnitIds: [], revision: 0 },
      },
    });

    clickTab(harness.screen, 'capabilities');
    await settle();
    expect(port.calls).toBe(1);
    port.resolveNext([manifest()]);
    await settle();

    // 切角色（同一个 kind，仍是同一份快照）。
    clickCard(harness.screen, 'c-7');
    await settle();
    expect(port.calls).toBe(1);

    // 切走再切回 tab。
    clickTab(harness.screen, 'profile');
    clickTab(harness.screen, 'capabilities');
    await settle();
    expect(port.calls).toBe(1);

    harness.unmount();
  });

  test('竞态：端口替换后旧端口的慢响应不许覆盖新快照；卸载后陈旧回写被拦', async () => {
    const slow = new FakeManifestPort();
    const harness = mountScreen({ port: slow });

    clickTab(harness.screen, 'capabilities');
    await settle();
    expect(slow.calls).toBe(1);

    // 换端口（新真相源），并让新端口返回另一份快照。
    const fresh = new FakeManifestPort();
    harness.screen.agentManifestPort = fresh;
    clickTab(harness.screen, 'profile');
    clickTab(harness.screen, 'capabilities');
    await settle();
    expect(fresh.calls).toBe(1);
    fresh.resolveNext([manifest({ version: { status: 'verified', value: '9.9.9' } })]);
    await settle();
    expect(textOf(harness.screen, '[data-cap-row="version"]')).toContain('9.9.9');

    // 旧端口的慢响应此刻才到 —— 必须被丢弃（不能覆盖 9.9.9）。
    slow.resolveNext([manifest({ version: { status: 'verified', value: '0.0.1' } })]);
    await settle();
    expect(textOf(harness.screen, '[data-cap-row="version"]')).toContain('9.9.9');
    expect(textOf(harness.screen, '[data-cap-row="version"]')).not.toContain('0.0.1');

    // 卸载后：挂起的请求回执不得回写（不抛错、不动 DOM）。
    const pending = new FakeManifestPort();
    const second = mountScreen({ port: pending });
    clickTab(second.screen, 'capabilities');
    await settle();
    second.unmount();
    expect(() => pending.resolveNext([manifest()])).not.toThrow();
    await settle();

    harness.unmount();
  });

  test('该 kind 不在清单内 → 如实说没有记录（不编能力）', async () => {
    const port = new FakeManifestPort();
    const harness = mountScreen({
      port,
      state: { selection: { unitIds: ['unit_c-morph'], previewUnitIds: [], revision: 0 } },
    });
    clickTab(harness.screen, 'capabilities');
    await settle();
    port.resolveNext([manifest({ kind: 'claude-code' })]);
    await settle();

    expect(textOf(harness.screen, '[data-role="capabilities-missing"]')).toContain('codex');
    expect(harness.screen.shadowRoot?.querySelector('[data-cap-row="harness"]')).toBeNull();

    harness.unmount();
  });
});

/* ------------------------------------------------------------------
 * 角色级模型绑定的只读行（task_254_01）：能力 tab 顶部恒一行 ——
 *   绑定了 ⇒「模型：<model>」；没绑定 ⇒「模型：默认」。
 * 只增不改：上面的既有用例一条未动。
 * ------------------------------------------------------------------ */

/** 能力 tab 表格态的基础入参（端口已接、快照已到）。 */
const capsBase = {
  agentKind: 'claude-code',
  manifest: manifest(),
  portAvailable: true,
  loading: false,
  error: null,
};

/** 把模板输出的 HTML 解析成 DOM，读模型行的文本（不挂到页面）。 */
function modelLineOf(html: string): { count: number; text: string | null; isFirst: boolean } {
  const container = document.createElement('div');
  container.innerHTML = html;
  const lines = container.querySelectorAll('[data-role="capabilities-model"]');
  const body = container.querySelector('[data-tab-body="capabilities"]');
  return {
    count: lines.length,
    text: lines[0]?.textContent ?? null,
    isFirst: body?.firstElementChild === lines[0],
  };
}

describe('角色屏 · 能力 tab · 模型绑定只读行（task_254_01）', () => {
  beforeEach(() => { document.body.innerHTML = ''; });
  afterEach(() => { document.body.innerHTML = ''; });

  test('绑定了模型 ⇒「模型：<model>」（标识原样显示）', () => {
    const html = renderCharacterCapabilitiesTab({ ...capsBase, model: 'minimax/MiniMax-M4' });
    expect(modelLineOf(html)).toEqual({
      count: 1,
      text: '模型：minimax/MiniMax-M4',
      isFirst: true,
    });
  });

  test('没绑定（null）⇒「模型：默认」', () => {
    const html = renderCharacterCapabilitiesTab({ ...capsBase, model: null });
    expect(modelLineOf(html).text).toBe('模型：默认');
    expect(modelLineOf(html).count).toBe(1);
  });

  test('调用方没接线（undefined）⇒ 如实显示「模型：未接入」，不冒充「默认」', () => {
    const html = renderCharacterCapabilitiesTab(capsBase);
    const line = modelLineOf(html);
    expect(line.text).toBe('模型：未接入');
    expect(line.text).not.toContain('默认');
  });

  test('模型标识是外部输入：按文本转义，不当成 HTML 注入', () => {
    const hostile = '<img src=x onerror=alert(1)>';
    const html = renderCharacterCapabilitiesTab({ ...capsBase, model: hostile });
    const container = document.createElement('div');
    container.innerHTML = html;
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-role="capabilities-model"]')?.textContent).toBe(`模型：${hostile}`);
  });

  test('每个状态都恰好一处、都在 tab body 顶部（端口未接 / 读取失败 / 没绑 agent / 读取中 / 无记录 / 表格）', () => {
    const states: Array<Parameters<typeof renderCharacterCapabilitiesTab>[0]> = [
      { ...capsBase, model: 'glm-5.4', portAvailable: false },
      { ...capsBase, model: 'glm-5.4', error: '503' },
      { ...capsBase, model: 'glm-5.4', agentKind: null },
      { ...capsBase, model: 'glm-5.4', manifest: null, loading: true },
      { ...capsBase, model: 'glm-5.4', manifest: null },
      { ...capsBase, model: 'glm-5.4' },
    ];
    for (const input of states) {
      expect(modelLineOf(renderCharacterCapabilitiesTab(input))).toEqual({
        count: 1,
        text: '模型：glm-5.4',
        isFirst: true,
      });
    }
  });

  test('不改表格与空态的既有内容：模型行是新增的一行，六行能力表照旧', () => {
    const html = renderCharacterCapabilitiesTab({ ...capsBase, model: 'glm-5.4' });
    const container = document.createElement('div');
    container.innerHTML = html;
    for (const key of ['harness', 'version', 'drivability', 'final-output', 'vision', 'design-review']) {
      expect(container.querySelector(`[data-cap-row="${key}"]`)).not.toBeNull();
    }
    expect(container.querySelector('[data-role="capabilities-no-kind"]')).toBeNull();
  });

  /*
   * 组件层（@since task_254_01 R2）：模型绑定的事实已经**接到真屏幕上** ——
   * 角色屏组件（character-screen.ts 的 renderCapabilitiesTab）把 focus.model 传进模板，
   * 于是能力 tab 顶部那一行显示的是**该角色档案里真实的模型**，
   * 而不是模板层没接线时的「未接入」，也不是把「没绑」冒充成别的值。
   * （模板层「调用方没接线 ⇒ 未接入」那条用例保留不动：它钉的是模板函数本身的三态。）
   */
  test('组件层已接线：真屏幕的能力 tab 显示该角色绑定的模型', async () => {
    const port = new FakeManifestPort();
    const bound: CharacterView = { ...CHARACTERS[0]!, model: 'minimax/MiniMax-M4' };
    const harness = mountScreen({
      port,
      state: { characters: [bound, ...CHARACTERS.slice(1)] },
    });

    clickTab(harness.screen, 'capabilities');
    await settle();
    port.resolveNext([manifest()]);
    await settle();

    const line = textOf(harness.screen, '[data-tab-body="capabilities"] [data-role="capabilities-model"]');
    expect(line).toBe('模型：minimax/MiniMax-M4');
    expect(line).not.toContain('未接入');
    // 能力表本身照常出表（模型行没挤掉既有内容）。
    expect(harness.screen.shadowRoot?.querySelector('[data-cap-row="harness"]')).not.toBeNull();

    harness.unmount();
  });

  test('组件层已接线：老档案（没绑模型）的能力 tab 显示「模型：默认」', async () => {
    const port = new FakeManifestPort();
    // CHARACTERS[0] 是老档案形状：字段缺省 = 未绑定（core 不替它编默认值）。
    const harness = mountScreen({ port });

    clickTab(harness.screen, 'capabilities');
    await settle();
    port.resolveNext([manifest()]);
    await settle();

    const line = textOf(harness.screen, '[data-tab-body="capabilities"] [data-role="capabilities-model"]');
    expect(line).toBe('模型：默认');
    expect(line).not.toContain('未接入');
    // 能力表本身照常出表。
    expect(harness.screen.shadowRoot?.querySelector('[data-cap-row="harness"]')).not.toBeNull();

    harness.unmount();
  });
});

/* ------------------------------------------------------------------
 * R4（@since task_254_01）：超长模型名不许被面板右边缘**硬切**。
 *
 * 父会话 UI-AB-REVIEW 真实浏览器 A/B 发现：绑定 / 未绑定两种常规值都对，
 * 唯一的实质问题是**超长模型名**——它既不换行也不带省略号，单行顶到右边缘被切掉，
 * 而被切掉的模型名是一份被藏起来的事实。
 *
 * jsdom 量不了真实折行（没有布局引擎），所以这里钉的是**折行规则的来源**
 * （样式表里那条规则不许被顺手删掉）+ **模板层不许截断**；
 * 真实浏览器里的折行表现由父会话重新 A/B 取证。
 * ------------------------------------------------------------------ */
describe('角色屏 · 能力 tab · 模型行折行（task_254_01 R4）', () => {
  beforeEach(() => { document.body.innerHTML = ''; });
  afterEach(() => { document.body.innerHTML = ''; });

  test('样式来源钉住：模型行有专属的「长词折行」规则（含 overflow-wrap: anywhere）', () => {
    // 只作用于模型行（选择器必须限定 data-role="capabilities-model"），否则会波及 .summary 的其他使用处。
    const rule = /\[data-role="capabilities-model"\]\s*\{([^}]*)\}/.exec(CHARACTER_SCREEN_CHROME);
    expect(rule).not.toBeNull();
    expect(rule![1]).toContain('overflow-wrap: anywhere');
    // 老内核兜底：overflow-wrap 不生效时 word-break: break-word 接住。
    expect(rule![1]).toContain('word-break: break-word');
    // 截断会把模型名藏起来 —— 本单要的是「完整可见」，故不得出现 ellipsis / 隐藏溢出。
    expect(rule![1]).not.toContain('ellipsis');
    expect(rule![1]).not.toContain('overflow: hidden');
  });

  test('波及面钉住：`.summary` 那条规则仍只有颜色与字号（其他使用处样式不变）', () => {
    const matches = [...CHARACTER_SCREEN_CHROME.matchAll(/\.summary\s*\{([^}]*)\}/g)];
    expect(matches).toHaveLength(1);
    const body = matches[0]![1]!;
    expect(body).toContain('color: var(--srf-text-muted)');
    expect(body).toContain('font-size: var(--srf-font-size-sm)');
    // 折行 / 截断属性一律不许落在这条共用规则上（否则 8 处 .summary 使用处被波及）。
    expect(body).not.toContain('overflow-wrap');
    expect(body).not.toContain('word-break');
    expect(body).not.toContain('text-overflow');
  });

  test('模板层：超长模型名（120 码点）完整渲染，模板层不截断', () => {
    const long = 'm'.repeat(120);
    const html = renderCharacterCapabilitiesTab({ ...capsBase, model: long });
    const container = document.createElement('div');
    container.innerHTML = html;
    const line = container.querySelector('[data-role="capabilities-model"]');
    expect(line).not.toBeNull();
    expect(line!.textContent).toBe(`模型：${long}`);
    expect(line!.textContent!.length).toBe('模型：'.length + 120);
    expect(line!.textContent).not.toContain('…');
    expect(line!.textContent).not.toContain('...');
  });
});
