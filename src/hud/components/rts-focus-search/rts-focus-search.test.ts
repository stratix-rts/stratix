/**
 * @jest-environment jsdom
 */

import type { CharacterView, WorldState } from '../../../core/types';
import {
  filterRtsFocusSearchResults,
  mountRtsFocusSearch,
  renderRtsFocusSearch,
  rtsFocusSearchResults,
  type RtsFocusSearchProject,
  type RtsFocusSearchTarget,
} from './rts-focus-search';

function project(instanceId: string, partial: Partial<RtsFocusSearchProject> = {}): RtsFocusSearchProject {
  return {
    instanceId,
    projectName: `项目 ${instanceId}`,
    current: false,
    archived: false,
    active: null,
    activeTaskCount: null,
    hasAnomaly: null,
    directoryMissing: false,
    ...partial,
  };
}

function character(id: string, name: string): CharacterView {
  return { id, name, persona: '', level: 1, experience: 0, agentKind: 'kimi', instanceId: 'wsp_a' };
}

function state(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    activeInstanceId: 'wsp_a',
    ...partial,
  };
}

function harness(initial = state(), projects: RtsFocusSearchProject[] = [project('wsp_a', { current: true })]) {
  const host = document.createElement('div');
  host.innerHTML = renderRtsFocusSearch();
  document.body.appendChild(host);
  let current = initial;
  const listeners = new Set<(next: WorldState) => void>();
  const navigations: RtsFocusSearchTarget[] = [];
  const handle = mountRtsFocusSearch({
    host,
    getState: () => current,
    subscribeState: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    projectOverview: () => projects,
    onNavigate: (target) => { navigations.push(target); },
  });
  const input = host.querySelector<HTMLInputElement>('[data-role="focus-search-input"]')!;
  return {
    host,
    input,
    handle,
    navigations,
    listeners,
    patch(next: WorldState) {
      current = next;
      listeners.forEach((listener) => listener(next));
    },
    unmount() {
      handle.unmount();
      host.remove();
    },
  };
}

afterEach(() => { document.body.innerHTML = ''; });

test('空查询显示真实项目实例与提示；归档/目录丢失禁用，未知摘要不写成 0', () => {
  const h = harness(state(), [
    project('wsp_a', { current: true, active: true, activeTaskCount: 2, hasAnomaly: false }),
    project('wsp_archived', { archived: true }),
    project('wsp_missing', { directoryMissing: true }),
  ]);
  h.input.dispatchEvent(new FocusEvent('focus'));
  const options = Array.from(h.host.querySelectorAll<HTMLElement>('[data-role="focus-search-option"]'));
  expect(options).toHaveLength(3);
  expect(options[0].textContent).toContain('当前项目实例');
  expect(options[1].getAttribute('aria-disabled')).toBe('true');
  expect(options[1].textContent).toContain('已归档 · 不可进入');
  expect(options[2].getAttribute('aria-disabled')).toBe('true');
  expect(options[2].textContent).toContain('目录丢失 · 不可进入');
  expect(options[2].textContent).toContain('在办 未知');
  expect(options[2].textContent).not.toContain('在办 0');
  expect(h.host.querySelector('[data-role="focus-search-hint"]')?.textContent).toContain('输入以搜索 Agent 和任务');
  expect(h.input.getAttribute('aria-expanded')).toBe('true');
  h.unmount();
});

test('无结果明确提示；大小写、中英文、角色关联与任务状态均可过滤', () => {
  const initial = state({
    characters: [character('chr_neo', '衡镜')],
    units: [{
      id: 'u_neo', name: 'Neo', status: 'busy', missionId: null, power: 1,
      characterId: 'chr_neo', instanceId: 'wsp_a',
    }],
    tasks: [{
      id: 'task_1', characterId: 'chr_neo', prompt: '修复中文焦点导航', status: 'running',
      createdAt: 1, startedAt: 1, endedAt: null, output: '', instanceId: 'wsp_a',
    }],
  });
  const results = rtsFocusSearchResults(initial, [project('wsp_a')]);
  expect(filterRtsFocusSearchResults(results, 'neo').map((item) => item.id)).toEqual(['unit:wsp_a:u_neo']);
  expect(filterRtsFocusSearchResults(results, 'KIMI').map((item) => item.id)).toEqual(['unit:wsp_a:u_neo']);
  expect(filterRtsFocusSearchResults(results, '中文').map((item) => item.id)).toEqual(['task:wsp_a:task_1']);
  expect(filterRtsFocusSearchResults(results, '进行中').map((item) => item.id)).toEqual(['task:wsp_a:task_1']);
  expect(results.find((item) => item.id === 'unit:wsp_a:u_neo')?.meta).toContain('角色 衡镜 · kimi');

  const h = harness(initial);
  h.input.value = '不存在的实体';
  h.input.dispatchEvent(new Event('input', { bubbles: true }));
  expect(h.host.querySelector('[data-role="focus-search-results"]')?.textContent).toContain('无匹配结果');
  expect(h.input.getAttribute('aria-expanded')).toBe('true');
  h.unmount();
});

test('不为无实体快照的其他项目实例制造 Agent 或任务', () => {
  const results = rtsFocusSearchResults(state(), [project('wsp_a'), project('wsp_b')]);
  expect(results.map((result) => result.target.kind)).toEqual(['project', 'project']);
});

test('长名称保留完整 title；32 个项目实例全部键盘可达且 DOM 有界于一个滚动列表', () => {
  const longName = '超长项目实例名称 '.repeat(12);
  const projects = Array.from({ length: 32 }, (_value, index) =>
    project(`wsp_${index}`, { projectName: index === 0 ? longName : `项目 ${index}` }));
  const h = harness(state(), projects);
  h.input.dispatchEvent(new FocusEvent('focus'));
  const options = Array.from(h.host.querySelectorAll<HTMLElement>('[data-role="focus-search-option"]'));
  expect(options).toHaveLength(32);
  expect(options[0].querySelector('.hud-focus-search-option-label')?.getAttribute('title')).toBe(longName);
  expect(h.host.querySelectorAll('[role="listbox"]')).toHaveLength(1);
  for (let index = 0; index < 31; index += 1) {
    h.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  }
  expect(h.input.getAttribute('aria-activedescendant')).toBe('rts-focus-search-option-31');
  h.unmount();
});

test('↑/↓、Enter 选择真实目标；点击外部与 Esc 关闭，Esc 不穿透到下层', () => {
  const h = harness(state(), [project('wsp_a'), project('wsp_b')]);
  const lower = jest.fn();
  document.addEventListener('keydown', lower);
  h.input.dispatchEvent(new FocusEvent('focus'));
  h.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  h.input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  expect(h.navigations).toEqual([{ kind: 'project', instanceId: 'wsp_b' }]);

  h.input.dispatchEvent(new FocusEvent('focus'));
  lower.mockClear();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(h.input.getAttribute('aria-expanded')).toBe('false');
  expect(lower).not.toHaveBeenCalled();

  h.input.dispatchEvent(new FocusEvent('focus'));
  document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  expect(h.host.querySelector<HTMLElement>('[data-role="focus-search-popover"]')?.hidden).toBe(true);
  document.removeEventListener('keydown', lower);
  h.unmount();
});

test('等待期间反馈可见，进入失败保留真实原因', async () => {
  const host = document.createElement('div');
  host.innerHTML = renderRtsFocusSearch();
  document.body.appendChild(host);
  let rejectNavigation: (error: Error) => void = () => undefined;
  const handle = mountRtsFocusSearch({
    host,
    getState: () => state(),
    subscribeState: () => () => undefined,
    projectOverview: () => [project('wsp_b')],
    onNavigate: () => new Promise<void>((_resolve, reject) => { rejectNavigation = reject; }),
  });
  const input = host.querySelector<HTMLInputElement>('[data-role="focus-search-input"]')!;
  input.dispatchEvent(new FocusEvent('focus'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const status = host.querySelector<HTMLElement>('[data-role="focus-search-status"]')!;
  expect(status.hidden).toBe(false);
  expect(status.textContent).toContain('正在统一焦点');
  rejectNavigation(new Error('进入项目实例超时'));
  await Promise.resolve();
  expect(status.hidden).toBe(false);
  expect(status.dataset.tone).toBe('error');
  expect(status.textContent).toContain('进入项目实例超时');
  handle.unmount();
  host.remove();
});

test('unmount 退订并移除文档监听，重复挂载不重复导航', () => {
  const h = harness();
  h.unmount();
  expect(h.listeners.size).toBe(0);
  const second = harness();
  second.input.dispatchEvent(new FocusEvent('focus'));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(second.input.getAttribute('aria-expanded')).toBe('false');
  second.unmount();
});


test('Esc 关闭在途搜索会主动取消统一焦点等待', () => {
  const host = document.createElement('div');
  host.innerHTML = renderRtsFocusSearch();
  document.body.appendChild(host);
  const cancel = jest.fn();
  const handle = mountRtsFocusSearch({
    host,
    getState: () => state(),
    subscribeState: () => () => undefined,
    projectOverview: () => [project('wsp_b')],
    onNavigate: () => new Promise<void>(() => undefined),
    onCancelNavigate: cancel,
  });
  const input = host.querySelector<HTMLInputElement>('[data-role="focus-search-input"]')!;
  input.dispatchEvent(new FocusEvent('focus'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(cancel).toHaveBeenCalledTimes(1);
  handle.unmount();
  expect(cancel).toHaveBeenCalledTimes(1);
  host.remove();
});
