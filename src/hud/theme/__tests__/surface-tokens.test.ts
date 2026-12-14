import * as fs from 'fs';
import * as path from 'path';

import { blendOver, contrastRatio } from '../../../core/theme/visual-spec';
import { parseCssColor, srfColorToHex, tintSolid, type SrfColor } from '../surface-tokens';
import { parseTokenCss, readTokenCss } from './css-token-parser';
import {
  SURFACE_ORACLE,
  SURFACE_RATIOS,
  SURFACE_SEMANTICS,
  SURFACE_SKINS,
  type SurfaceSkin,
} from './surface-token-cases';

const tokenFile = (skin: SurfaceSkin): string => `tokens-${skin}.css`;
const hex = (value: string): string => srfColorToHex(parseCssColor(value));

function baseColor(skin: SurfaceSkin, name: string): string {
  const value = parseTokenCss(readTokenCss(tokenFile(skin))).get(`--srf-${name}`);
  if (!value) throw new Error(`${skin} 缺少 --srf-${name}`);
  return hex(value);
}

function tintOver(skin: SurfaceSkin, base: string, status = 'accent'): string {
  const tint = parseCssColor(baseColor(skin, status));
  return tintSolid(parseCssColor(baseColor(skin, base)), [tint[0], tint[1], tint[2], 0.1]);
}

function ruleBlock(css: string, selector: string): string {
  const match = css.match(new RegExp(`(?:^|\\n)${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`));
  if (!match) throw new Error(`缺少 ${selector} 规则`);
  return match[1]!;
}

describe('HUD 表面语义：48 格 oracle 与单一公式来源', () => {
  test.each(SURFACE_SKINS)('%s 的六语义存在，公式读回逐格等于 oracle', (skin) => {
    const tokens = parseTokenCss(readTokenCss(tokenFile(skin)));
    const [hover, strong, selected] = SURFACE_RATIOS[skin];
    const source = skin === 'pixel' ? 'border-strong' : 'accent';
    const formulas: Record<string, string> = {
      field: 'var(--srf-bg)',
      ring: 'var(--srf-accent)',
      hover: `color-mix(in srgb, var(--srf-border-strong) ${hover}%, var(--srf-panel))`,
      'hover-strong': `color-mix(in srgb, var(--srf-${source}) ${strong}%, var(--srf-panel))`,
      selected: `color-mix(in srgb, var(--srf-${source}) ${selected}%, var(--srf-panel))`,
      tint: skin === 'pixel'
        ? 'color-mix(in srgb, var(--srf-accent) 10%, var(--srf-panel))'
        : 'color-mix(in srgb, var(--srf-accent) 10%, transparent)',
    };
    const resolved = {
      field: baseColor(skin, 'bg'),
      ring: baseColor(skin, 'accent'),
      hover: blendOver(baseColor(skin, 'border-strong'), baseColor(skin, 'panel'), hover / 100),
      'hover-strong': blendOver(baseColor(skin, source), baseColor(skin, 'panel'), strong / 100),
      selected: blendOver(baseColor(skin, source), baseColor(skin, 'panel'), selected / 100),
      tint: skin === 'pixel'
        ? blendOver(baseColor(skin, 'accent'), baseColor(skin, 'panel'), 0.1)
        : `rgba(${parseCssColor(baseColor(skin, 'accent')).slice(0, 3).join(', ')}, 0.10)`,
    };

    expect(Object.keys(formulas)).toEqual(expect.arrayContaining(SURFACE_SEMANTICS));
    for (const semantic of SURFACE_SEMANTICS) {
      expect(tokens.get(`--srf-${semantic}`)).toBe(formulas[semantic]);
      expect(formulas[semantic]).not.toMatch(/#[0-9a-f]{3,8}/i);
      expect(resolved[semantic]).toBe(SURFACE_ORACLE[skin][semantic]);
    }
  });

  test('pixel 的六个读回值全部不透明，mono 全灰阶', () => {
    for (const semantic of SURFACE_SEMANTICS) {
      expect(parseCssColor(SURFACE_ORACLE.pixel[semantic])[3]).toBe(1);
      const [r, g, b] = parseCssColor(SURFACE_ORACLE.mono[semantic]);
      expect(r).toBe(g);
      expect(g).toBe(b);
    }
  });

  test('七款现代皮显式包含三项中文 UI 字体回退', () => {
    for (const skin of SURFACE_SKINS.filter((item) => item !== 'pixel')) {
      const font = parseTokenCss(readTokenCss(tokenFile(skin))).get('--srf-font-ui') ?? '';
      expect(font).toContain('"PingFang SC", "Noto Sans CJK SC", "Source Han Sans SC", sans-serif');
    }
  });
});

describe('HUD 表面语义：正文、次要文字与 ring 邻接面对比度', () => {
  test.each(SURFACE_SKINS)('%s 正文与七皮次要文字在新表面上达到 4.5:1', (skin) => {
    const surfaces = ['field', 'hover', 'hover-strong', 'selected'].map((name) =>
      hex(SURFACE_ORACLE[skin][name as keyof typeof SURFACE_ORACLE.default]));
    const bases = ['bg', 'panel', 'panel-elevated'];
    surfaces.push(...bases.map((base) => tintOver(skin, base)));
    for (const surface of surfaces) {
      expect(contrastRatio(baseColor(skin, 'text'), surface)).toBeGreaterThanOrEqual(4.5);
      if (skin !== 'pixel') {
        expect(contrastRatio(baseColor(skin, 'text-muted'), surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test.each(SURFACE_SKINS)('%s ring 对所有静态邻接面达到 3:1', (skin) => {
    const ring = hex(SURFACE_ORACLE[skin].ring);
    const bases = ['bg', 'panel', 'panel-elevated'];
    const surfaces = [
      ...bases.map((base) => baseColor(skin, base)),
      ...['field', 'hover', 'hover-strong', 'selected'].map((name) =>
        hex(SURFACE_ORACLE[skin][name as keyof typeof SURFACE_ORACLE.default])),
    ];
    for (const base of bases) {
      surfaces.push(tintOver(skin, base));
      for (const status of ['success', 'warn', 'danger']) surfaces.push(tintOver(skin, base, status));
    }
    for (const surface of surfaces) expect(contrastRatio(ring, surface)).toBeGreaterThanOrEqual(3);
  });
});

describe('T9 / T12：焦点 offset 与 overlay 孪生', () => {
  test.each(SURFACE_SKINS)('%s overlay 原样重声明派生公式', (skin) => {
    const css = readTokenCss(tokenFile(skin));
    const root = parseTokenCss(ruleBlock(css, ':root'));
    const overlay = parseTokenCss(ruleBlock(css, '.hud-surface'));
    const twins = skin === 'pixel'
      ? ['--srf-selected', '--srf-hover', '--srf-hover-strong', '--srf-tint']
      : ['--srf-selected', '--srf-hover', '--srf-hover-strong'];
    expect([...overlay.keys()].sort()).toEqual([...twins].sort());
    for (const name of twins) expect(overlay.get(name)).toBe(root.get(name));
  });

  test('34 条既有焦点规则与 1 条 composer 试点全部保留非零 outline-offset', () => {
    const hudDir = path.join(__dirname, '..', '..');
    const files: string[] = [];
    const visit = (directory: string): void => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
        const target = path.join(directory, entry.name);
        if (entry.isDirectory()) visit(target);
        else if (/\.(?:ts|css)$/.test(entry.name)) files.push(target);
      }
    };
    visit(hudDir);
    const offsets: string[] = [];
    for (const file of files) {
      const css = fs.readFileSync(file, 'utf-8').replace(/\/\*[\s\S]*?\*\//g, '');
      for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        const selector = match[1]!;
        const body = match[2]!;
        const hasFocus = selector.includes(':focus-visible') || /:focus(?!-)/.test(selector);
        if (!hasFocus || !/outline\s*:[^;]*var\(--srf-(?:accent|ring)/.test(body)) continue;
        const offset = /outline-offset\s*:\s*([^;]+);/.exec(body)?.[1]?.trim();
        expect({ file, offset }).toEqual({ file, offset: expect.any(String) });
        expect(offset).not.toMatch(/^0(?:px)?$/);
        offsets.push(offset!);
      }
    }
    expect(offsets).toHaveLength(35);
  });
});

describe('统一取色与合成函数', () => {
  test('解析 rgb/rgba、color(srgb)、oklab 与 8 位 hex，并按 core 口径合成', () => {
    expect(parseCssColor('rgba(110, 168, 255, 0.10)')).toEqual([110, 168, 255, 0.1]);
    expect(parseCssColor('color(srgb 0.431372549 0.658823529 1 / 0.1)')).toEqual([110, 168, 255, 0.1]);
    expect(parseCssColor('oklab(0.288592 -0.00205948 -0.0227868)')).toEqual([37, 43, 55, 1]);
    expect(parseCssColor('#474f6cff')).toEqual([71, 79, 108, 1]);
    const base = parseCssColor('#181c25');
    const tint: SrfColor = [110, 168, 255, 0.1];
    expect(tintSolid(base, tint)).toBe('#212a3b');
    expect(tintSolid(base, [71, 79, 108, 1])).toBe('#474f6c');
  });
});
