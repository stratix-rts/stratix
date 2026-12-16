/**
 * 集成测试：一句话建队②（M2 · task_1797429771733_1）—— 指挥台输入链的真组件路径。
 *
 * 走真组件（真 Shadow DOM、真事件链、真命令构造），替身只有 adapter 两个方法 ——
 * 断言打在「派发出了什么命令」与「面板回执说了什么」上（DOM 断言即真机证据）。
 *
 * @jest-environment jsdom
 */

import type { HudCommand, WorldState } from '../../core/types';
import {
  COMMAND_PALETTE_TAG,
  mountCommandPalette,
  type StratCommandPaletteElement,
} from '../components/command-palette/command-palette';
import { TEAM_BUILDER_OPEN_EVENT } from '../lib/command-registry';
import type { CommandPanelDeps } from '../panels/command-panel';
import {
  COMMAND_PANEL_TAG,
  mountCommandPanel,
  type StratCommandPanelElement,
} from '../panels/command-panel';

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

interface Harness {
  readonly commands: HudCommand[];
  emit(state: WorldState): void;
  unmount(): void;
}

function mountPanel(): { panel: StratCommandPanelElement; harness: Harness } {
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
  const unmountPanel = mountCommandPanel(deps, host);
  const panel = host.querySelector(COMMAND_PANEL_TAG) as StratCommandPanelElement;
  if (!panel?.shadowRoot) throw new Error('命令面板未 upgrade（shadowRoot 为空）');

  return {
    panel,
    harness: {
      commands,
      emit: (state) => { subs.forEach((handler) => handler(state)); },
      unmount: () => { unmountPanel(); host.remove(); },
    },
  };
}

function setQuery(panel: StratCommandPanelElement, query: string): void {
  const input = panel.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="query"]');
  if (!input) throw new Error('命令编辑区未渲染');
  input.value = query;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function pressInComposer(panel: StratCommandPanelElement, init: { key: string }): KeyboardEvent {
  const el = panel.shadowRoot?.querySelector<HTMLTextAreaElement>('[data-role="query"]');
  if (!el) throw new Error('命令编辑区未渲染');
  const ev = new KeyboardEvent('keydown', {
    key: init.key,
    bubbles: true,
    cancelable: true,
  });
  el.dispatchEvent(ev);
  return ev;
}

const outputText = (panel: StratCommandPanelElement): string =>
  panel.shadowRoot?.querySelector('[data-role="output"]')?.textContent ?? '';

let mounted: Array<() => void> = [];

afterEach(() => {
  mounted.forEach((dispose) => dispose());
  mounted = [];
  document.body.innerHTML = '';
});

describe('指挥台 · 一句话建队', () => {
  test('输入一句话 ⇒ 派发出对应人数的 character.create 命令（队伍在基地可见）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    setQuery(panel, '帮我建一个三人开发队，负责前端');
    pressInComposer(panel, { key: 'Enter' });

    const creates = harness.commands.filter((command) => command.type === 'character.create');
    expect(creates).toHaveLength(3);
    // 既有 core 命令，不是新造的命令类型。
    for (const command of creates) {
      expect(command.type).toBe('character.create');
      if (command.type !== 'character.create') continue;
      expect(typeof command.name).toBe('string');
      expect(command.name.length).toBeGreaterThan(0);
      expect(command.agentKind).toBeTruthy();
      expect(command.skinId.length).toBeGreaterThan(0);
    }
    expect(outputText(panel)).toContain('已建队 3 人');
  });

  test('解析不出来 ⇒ 如实回提示，**不派任何命令**（不瞎建）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    setQuery(panel, '帮我建个队');
    pressInComposer(panel, { key: 'Enter' });

    expect(harness.commands).toHaveLength(0);
    expect(outputText(panel)).toContain('没建队');
  });

  test('名册里已有同名成员 ⇒ 换名再建（core 会拒重名，HUD 事前躲开）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);
    // 名册里已经有「前端一号」。
    harness.emit(makeState({
      characters: [{
        id: 'c-1', name: '前端一号', persona: '', level: 1, experience: 0, agentKind: 'claude-code',
      }],
    }));

    setQuery(panel, '帮我建一个三人开发队，负责前端');
    pressInComposer(panel, { key: 'Enter' });

    const creates = harness.commands.filter(
      (command): command is Extract<HudCommand, { type: 'character.create' }> => command.type === 'character.create',
    );
    expect(creates).toHaveLength(3);
    expect(creates.map((command) => command.name)).not.toContain('前端一号');
    expect(new Set(creates.map((command) => command.name)).size).toBe(3);
  });

  test('⌘K 面板的「一句话建队」⇒ 指挥台接管下一句（面板 ⇄ 指挥台整链）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const unmount = mountCommandPalette(
      { dispatch: () => undefined, subscribe: () => () => undefined },
      host,
    );
    mounted.push(() => { unmount(); host.remove(); });

    const palette = host.querySelector(COMMAND_PALETTE_TAG) as StratCommandPaletteElement;
    // 先唤起 ⌘K（面板要先开着，列表才渲染 / 才吃 Enter）。
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    const input = palette.shadowRoot?.querySelector<HTMLInputElement>('[data-role="search"]');
    if (!input) throw new Error('⌘K 搜索框未渲染');
    input.value = '建队';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

    // 指挥台进了建队模式（回执里出现引导文案）。
    expect(outputText(panel)).toContain('一句话建队');

    // 下一句按建队解析 ⇒ 派命令。
    setQuery(panel, '三人队，负责前端');
    pressInComposer(panel, { key: 'Enter' });
    const creates = harness.commands.filter((command) => command.type === 'character.create');
    expect(creates).toHaveLength(3);
  });

  test('⌘K 的「一句话建队」⇒ 下一句按建队解析（不带「建」字也认）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);

    document.dispatchEvent(new CustomEvent(TEAM_BUILDER_OPEN_EVENT, { bubbles: true, composed: true }));
    expect(outputText(panel)).toContain('一句话建队');

    setQuery(panel, '三人队，负责前端');
    pressInComposer(panel, { key: 'Enter' });

    const creates = harness.commands.filter((command) => command.type === 'character.create');
    expect(creates).toHaveLength(3);
    expect(outputText(panel)).toContain('已建队 3 人');
  });

  test('普通提示词不受影响（仍走既有直发通路，不被建队劫持）', () => {
    const { panel, harness } = mountPanel();
    mounted.push(harness.unmount);
    harness.emit(makeState({
      characters: [{
        id: 'c-neo', name: 'Neo', persona: '', level: 1, experience: 0, agentKind: 'claude-code',
      }],
      units: [{ id: 'unit_c-neo', name: 'Neo', status: 'idle', missionId: null, power: 1, characterId: 'c-neo' }],
    }));

    setQuery(panel, '帮我重构总线');
    pressInComposer(panel, { key: 'Enter' });

    expect(harness.commands.some((command) => command.type === 'character.create')).toBe(false);
    expect(harness.commands.length).toBeGreaterThan(0);
  });
});
