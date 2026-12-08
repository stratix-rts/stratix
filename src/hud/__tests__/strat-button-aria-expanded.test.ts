/**
 * 单测：strat-button 的 aria-expanded 透传（task_226 / S6-2a）—— 宿主写 aria-expanded，
 * 内部 <button> 原样带上（真正拿到焦点的是内部按钮，展开态必须落在它身上）；不写就不编造。
 * @jest-environment jsdom
 */

import { defineStratButton, STRAT_BUTTON_TAG } from '../widgets/strat-button';

function mount(attrs: Readonly<Record<string, string>>): HTMLElement {
  const host = document.createElement(STRAT_BUTTON_TAG);
  for (const [name, value] of Object.entries(attrs)) host.setAttribute(name, value);
  document.body.appendChild(host);
  return host;
}

describe('strat-button：aria-expanded 透传（task_226 / S6-2a）', () => {
  beforeAll(() => {
    defineStratButton();
  });

  it('宿主写 aria-expanded ⇒ 内部 button 原样带上', () => {
    const host = mount({ 'aria-label': '项目管理', 'aria-expanded': 'true' });
    const inner = host.shadowRoot?.querySelector('button');
    expect(inner?.getAttribute('aria-expanded')).toBe('true');
    host.remove();
  });

  it('不写 ⇒ 内部 button 没有这个属性（不编造 false）', () => {
    const host = mount({ label: '普通按钮' });
    const inner = host.shadowRoot?.querySelector('button');
    expect(inner?.hasAttribute('aria-expanded')).toBe(false);
    host.remove();
  });

  it('属性变化 ⇒ 重渲染跟上（true → false）', () => {
    const host = mount({ 'aria-expanded': 'true' });
    host.setAttribute('aria-expanded', 'false');
    expect(host.shadowRoot?.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
    host.remove();
  });

  it('展开态有可见样式：aria-expanded="true" ⇒ 强调色描边 + 抬升面板底 + 图标变色（task_226 / S10 强模型看图应修 3）', () => {
    const host = mount({ 'aria-label': '项目管理', 'aria-expanded': 'true' });
    const css = host.shadowRoot?.querySelector('style')?.textContent ?? '';
    const selector = ':host([aria-expanded="true"]) button {';
    const start = css.indexOf(selector);
    expect(start).toBeGreaterThan(0);
    const rule = css.slice(start, css.indexOf('}', start));
    expect(rule).toContain('border-color: var(--srf-accent);');
    expect(rule).toContain('background: var(--srf-panel-elevated);');
    expect(rule).toContain('color: var(--srf-accent);');
    // 展开态排在 hover / active 之后：展开期间不被 hover 的描边色盖回去。
    expect(css.indexOf(selector)).toBeGreaterThan(css.indexOf('button:hover:not(:disabled) {'));
    expect(css.indexOf(selector)).toBeGreaterThan(css.indexOf('button:active:not(:disabled) {'));
    host.remove();
  });
});
