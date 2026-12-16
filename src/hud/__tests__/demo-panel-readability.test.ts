/**
 * 演示面板可读性守门（@since task_1797438685619_1 · P2 打磨）。
 *
 * 守三件事（都是「看得见」的事实，不是口味）：
 *   ① **辅助文字的对比度**：面板里所有正文色对「面板底色」都要 ≥ 4.5:1（WCAG AA 正文线）。
 *      why 是数值而不是「看着顺眼」：面板底色是半透明叠在战场上的 ⇒ 底色随背景漂；
 *      只有把 8 套皮肤的 token 都算一遍，才能证明「哪种皮都不至于读不动」。
 *      why 不许用 --srf-text-disabled：那是禁用态的色（深色面板上 2.8:1），
 *      说明文字不是禁用态，借用禁用色 = 拿「禁用」的语气讲正经事。
 *   ② **面板分区**：输入行 / 候选 / 队伍 / 流程 / 控制条各有各的分区，
 *      次要信息（队伍 / 流程）折起来 —— 事实一条不少，只是不占满一屏。
 *   ③ **战报卡的明细**：验证路径收进可展开明细；角色行用显示名，查不到就如实标 id。
 *
 * @jest-environment jsdom
 */

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

import { contrastRatio } from '../../core/theme/visual-spec';
import { mountDemoPlayback, type DemoPlaybackModePort, type StratDemoPlaybackElement } from '../components/demo-mode/demo-playback';
import type { DemoTaskReplayData } from '../components/demo-mode/demo-task-replay';

const THEME_DIR = join(__dirname, '..', 'theme');
/** WCAG AA 正文对比度下限。 */
const AA_BODY = 4.5;
/** WCAG 非正文（大字 / 图形）对比度下限。 */
const AA_NON_TEXT = 3;

interface Rgb { readonly r: number; readonly g: number; readonly b: number }

function parseColor(raw: string): { rgb: Rgb; alpha: number } | null {
  const value = raw.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const digits = hex[1].length === 3
      ? hex[1].split('').map((c) => c + c).join('')
      : hex[1];
    return {
      rgb: {
        r: Number.parseInt(digits.slice(0, 2), 16),
        g: Number.parseInt(digits.slice(2, 4), 16),
        b: Number.parseInt(digits.slice(4, 6), 16),
      },
      alpha: 1,
    };
  }
  const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value);
  if (rgba) {
    return {
      rgb: { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]) },
      alpha: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  return null;
}

function toHex(rgb: Rgb): string {
  const part = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${part(rgb.r)}${part(rgb.g)}${part(rgb.b)}`;
}

/** 读一份皮肤 token 表（解 `var(--x)` 引用）。 */
function readTokens(file: string): Map<string, string> {
  const css = readFileSync(file, 'utf8');
  const raw = new Map<string, string>();
  const re = /(--srf-[a-z0-9-]+)\s*:\s*([^;]+);/g;
  let match = re.exec(css);
  while (match !== null) {
    raw.set(match[1], match[2].trim());
    match = re.exec(css);
  }
  const resolve = (name: string, seen = new Set<string>()): string | null => {
    if (seen.has(name)) return null;
    seen.add(name);
    const value = raw.get(name);
    if (value === undefined) return null;
    const ref = /^var\(\s*(--srf-[a-z0-9-]+)\s*\)$/.exec(value);
    if (ref) return resolve(ref[1], seen);
    return value;
  };
  const resolved = new Map<string, string>();
  for (const name of raw.keys()) {
    const value = resolve(name);
    if (value !== null) resolved.set(name, value);
  }
  return resolved;
}

/** 面板底色：半透明 overlay 叠在皮肤自己的底色上；取**最亮**的那层（正文对比度的最坏情况）。 */
function panelBackgrounds(tokens: Map<string, string>): string[] {
  const overlay = parseColor(tokens.get('--srf-panel-overlay') ?? '');
  const bases = ['--srf-panel', '--srf-bg']
    .map((name) => parseColor(tokens.get(name) ?? ''))
    .filter((value): value is { rgb: Rgb; alpha: number } => value !== null);
  if (!overlay) return bases.map((base) => toHex(base.rgb));
  return bases.map((base) => toHex({
    r: overlay.rgb.r * overlay.alpha + base.rgb.r * (1 - overlay.alpha),
    g: overlay.rgb.g * overlay.alpha + base.rgb.g * (1 - overlay.alpha),
    b: overlay.rgb.b * overlay.alpha + base.rgb.b * (1 - overlay.alpha),
  }));
}

describe('演示面板 · 辅助文字对比度', () => {
  const skins = readdirSync(THEME_DIR).filter((name) => /^tokens-.*\.css$/.test(name));

  test('皮肤表读到了（守卫不是空跑）', () => {
    expect(skins.length).toBeGreaterThanOrEqual(6);
  });

  test.each(skins)('%s：面板正文色对最坏底色的对比度 ≥ 4.5:1', (skin) => {
    const tokens = readTokens(join(THEME_DIR, skin));
    const backgrounds = panelBackgrounds(tokens);
    expect(backgrounds.length).toBeGreaterThan(0);
    // 面板里用到的正文色（标题/状态色是强调色，另有一档口径）。
    for (const token of ['--srf-text', '--srf-text-muted']) {
      const color = parseColor(tokens.get(token) ?? '');
      expect(color).not.toBeNull();
      for (const background of backgrounds) {
        const ratio = contrastRatio(toHex(color!.rgb), background);
        expect({ skin, token, background, ratio: Number(ratio.toFixed(2)) }).toEqual(
          expect.objectContaining({ ratio: expect.any(Number) }),
        );
        expect(ratio).toBeGreaterThanOrEqual(AA_BODY);
      }
    }
  });

  test.each(skins)('%s：强调 / 状态色对最坏底色的对比度 ≥ 3:1（WCAG 非正文下限）', (skin) => {
    const tokens = readTokens(join(THEME_DIR, skin));
    const backgrounds = panelBackgrounds(tokens);
    // 这四个色在面板里只做大字（标题 / 阶段名 / 只读徽标）、告警符号或描边 ——
    // 不是正文 ⇒ 按 WCAG 的非正文下限 3:1 判。
    // why 不是 4.5：像素皮的 --srf-danger 在面板底色上只有 3.75:1，
    //   那是**皮肤层**的债（面板改不了 token）；面板的对策是把正文留在 --srf-text、
    //   只拿告警色画符号（见 STYLE 的 .status 注释）。
    for (const token of ['--srf-accent', '--srf-success', '--srf-warn', '--srf-danger']) {
      const color = parseColor(tokens.get(token) ?? '');
      expect(color).not.toBeNull();
      for (const background of backgrounds) {
        expect(contrastRatio(toHex(color!.rgb), background)).toBeGreaterThanOrEqual(AA_NON_TEXT);
      }
    }
  });

  test('告警正文不借用告警色（消息本身用正文色，符号才用告警色）', async () => {
    const css = await panelStylesheet();
    const errorRule = ruleBody(css, '.status[data-tone="error"]');
    expect(errorRule).toContain('var(--srf-text)');
    expect(errorRule).not.toContain('color: var(--srf-danger)');
    const warningRule = ruleBody(css, '.status[data-tone="warning"]');
    expect(warningRule).toContain('var(--srf-text)');
  });

  test('面板样式不借用「禁用色」讲正经事（禁用色在深底上不达 AA）', async () => {
    const css = await panelStylesheet();
    // 辅助文字的规则里不许出现 --srf-text-disabled。
    for (const selector of ['.scenario-label', '.scenario-value[data-empty="true"]', '.report-id']) {
      const rule = ruleBody(css, selector);
      expect(rule).not.toBe('');
      expect(rule).not.toContain('--srf-text-disabled');
    }
    // 并且「禁用色确实不达标」是前提（否则这条守卫的前提就没了）。
    const tokens = readTokens(join(THEME_DIR, 'tokens-default.css'));
    const disabled = parseColor(tokens.get('--srf-text-disabled') ?? '');
    const backgrounds = panelBackgrounds(tokens);
    for (const background of backgrounds) {
      expect(contrastRatio(toHex(disabled!.rgb), background)).toBeLessThan(AA_BODY);
    }
  });
});

/** 取面板里那条 <style> 的文本（Shadow DOM 里唯一的样式来源）。 */
async function panelStylesheet(): Promise<string> {
  const { element } = await mountPanel();
  const css = element.shadowRoot?.querySelector('style')?.textContent ?? '';
  element.remove();
  return css;
}

/** 取某条选择器的规则体（取第一条命中）。 */
function ruleBody(css: string, selector: string): string {
  for (const chunk of css.split('}')) {
    const brace = chunk.indexOf('{');
    if (brace < 0) continue;
    if (chunk.slice(0, brace).includes(selector)) return chunk.slice(brace + 1);
  }
  return '';
}

const replayData: DemoTaskReplayData = {
  result: {
    taskId: 'task_read', characterId: 'ch_read', instanceId: 'wsp_read', status: 'completed', failureCode: null,
    workspace: { path: '/work/read', branch: 'feat/read', baseCommit: 'a', headCommit: 'b', wipCommit: null },
    changes: { files: [{ path: 'a.ts', added: 2, removed: 1 }], untracked: [] },
    verification: {
      command: 'npx jest src/hud/__tests__/one.test.ts src/hud/__tests__/two.test.ts src/hud/__tests__/three.test.ts',
      exitCode: 0, passed: 3, failed: 0, skipped: null, logPath: null,
    },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [], blockedBy: null, segments: [],
  },
  entries: [
    { at: 1000, kind: 'spawn', characterId: 'ch_read', taskId: 'task_read', label: '真实任务', sessionId: 's' },
    { at: 2000, kind: 'done', characterId: 'ch_read', taskId: 'task_read', label: '完成', sessionId: 's' },
  ],
};

async function mountPanel(options: { characterName?: (id: string) => string | null } = {}) {
  let enabled = true;
  const listeners = new Set<(value: boolean) => void>();
  const demo: DemoPlaybackModePort = {
    get enabled() { return enabled; },
    subscribe: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    set: (value) => { enabled = value; listeners.forEach((listener) => listener(value)); },
  };
  const host = document.createElement('div');
  document.body.appendChild(host);
  const mounted = mountDemoPlayback(host, {
    demo,
    port: { load: jest.fn(async () => replayData) },
    emitBeat: jest.fn(),
    enterInstance: jest.fn(async () => undefined),
    characterName: options.characterName ?? (() => '阅景'),
  });
  const element = mounted.element as StratDemoPlaybackElement;
  await element.load('task_read');
  element.controller?.seek(element.controller.state.steps.length - 1);
  return {
    element,
    cleanup: () => { mounted.unmount(); host.remove(); },
    role: <T extends HTMLElement>(name: string): T | null =>
      element.shadowRoot?.querySelector<T>(`[data-role="${name}"]`) ?? null,
  };
}

describe('演示面板 · 分区与战报卡明细', () => {
  test('输入行 / 候选 / 队伍 / 流程 / 控制条各有分区；次要信息折起来', async () => {
    const harness = await mountPanel();
    try {
      expect(harness.role('sec-source')).not.toBeNull();
      expect(harness.role('sec-controls')).not.toBeNull();
      const details = harness.role<HTMLDetailsElement>('scenario-details');
      expect(details).not.toBeNull();
      // 队伍与流程都在折叠区里（事实一条不少，只是不占满一屏）。
      expect(details!.querySelector('[data-role="team"]')).not.toBeNull();
      expect(details!.querySelector('[data-role="flow"]')).not.toBeNull();
      // 折叠区默认收起。
      expect(details!.open).toBe(false);
      // 候选任务留在外层（观众第一眼要看到「演的是哪条」）。
      expect(harness.role('sec-source')?.querySelector('[data-role="candidate"]')).not.toBeNull();
    } finally {
      harness.cleanup();
    }
  });

  test('上一条 / 下一条有 title 提示（说清是「上一拍」而不是「上一条任务」）', async () => {
    const harness = await mountPanel();
    try {
      const previous = harness.role<HTMLButtonElement>('previous')!;
      const next = harness.role<HTMLButtonElement>('next')!;
      expect(previous.getAttribute('title')).toContain('上一拍');
      expect(next.getAttribute('title')).toContain('下一拍');
      expect(previous.getAttribute('title')).toContain('第');
    } finally {
      harness.cleanup();
    }
  });

  test('验证路径收进可展开明细；摘要行只放结论', async () => {
    const harness = await mountPanel();
    try {
      const summary = harness.role('report-verification')!;
      const command = harness.role('report-verification-command')!;
      expect(summary.textContent).toContain('exit 0');
      expect(summary.textContent).toContain('通过 3');
      // 命令原文只在明细里，不在摘要行里。
      expect(summary.textContent).not.toContain('npx jest');
      expect(command.textContent).toContain('npx jest');
      const details = harness.role<HTMLDetailsElement>('report-verification-details')!;
      expect(details.open).toBe(false);
    } finally {
      harness.cleanup();
    }
  });

  test('角色行用显示名；查不到就如实标 id（不把 id 打两遍）', async () => {
    const known = await mountPanel();
    try {
      const cell = known.role('report-character')!;
      expect(cell.textContent).toContain('阅景');
      expect(cell.textContent).toContain('ch_read');
      expect(cell.dataset.nameState).toBe('known');
    } finally {
      known.cleanup();
    }

    const unknown = await mountPanel({ characterName: () => null });
    try {
      const cell = unknown.role('report-character')!;
      expect(cell.dataset.nameState).toBe('unknown');
      expect(cell.textContent).toContain('ch_read');
      expect(cell.textContent).toContain('显示名未记录');
      // id 只出现一次（原来会出现「ch_read · ch_read」）。
      expect(cell.textContent?.match(/ch_read/g)?.length).toBe(1);
    } finally {
      unknown.cleanup();
    }
  });
});
