import * as fs from 'fs';
import * as path from 'path';

import { expect, test, type Locator, type Page } from '@playwright/test';

import { parseCssColor, type SrfColor } from '../surface-tokens';
import { parseTokenCss, readTokenCss } from './css-token-parser';
import {
  SURFACE_ORACLE,
  SURFACE_RATIOS,
  SURFACE_SEMANTICS,
  SURFACE_SKINS,
  type SurfaceSemantic,
  type SurfaceSkin,
} from './surface-token-cases';

function expectColor(actualValue: string, expectedValue: string): void {
  const actual = parseCssColor(actualValue);
  const expected = parseCssColor(expectedValue);
  for (let index = 0; index < 3; index += 1) {
    expect(Math.abs(actual[index]! - expected[index]!)).toBeLessThanOrEqual(1);
  }
  expect(Math.abs(actual[3] - expected[3])).toBeLessThanOrEqual(0.005);
}

function token(skin: SurfaceSkin, name: string): string {
  const value = parseTokenCss(readTokenCss(`tokens-${skin}.css`)).get(`--srf-${name}`);
  if (!value) throw new Error(`${skin} 缺少 --srf-${name}`);
  return value;
}

function mixedOverlay(skin: SurfaceSkin, semantic: SurfaceSemantic): SrfColor {
  const ratios: Partial<Record<SurfaceSemantic, number>> = {
    hover: SURFACE_RATIOS[skin][0] / 100,
    'hover-strong': SURFACE_RATIOS[skin][1] / 100,
    selected: SURFACE_RATIOS[skin][2] / 100,
    tint: 0.1,
  };
  const ratio = ratios[semantic];
  if (ratio === undefined) throw new Error(`${semantic} 不需要 overlay 孪生`);
  const sourceName = semantic === 'hover' || skin === 'pixel' && semantic !== 'tint'
    ? 'border-strong'
    : 'accent';
  const source = parseCssColor(token(skin, sourceName));
  const base = parseCssColor(token(skin, 'panel-overlay'));
  const resultAlpha = source[3] * ratio + base[3] * (1 - ratio);
  const mixChannel = (foreground: number, background: number): number => Math.round(
    (foreground * source[3] * ratio + background * base[3] * (1 - ratio)) / resultAlpha,
  );
  return [
    mixChannel(source[0], base[0]),
    mixChannel(source[1], base[1]),
    mixChannel(source[2], base[2]),
    resultAlpha,
  ];
}

async function mountPanel(page: Page, skin: SurfaceSkin): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: readTokenCss(`tokens-${skin}.css`) });
  await page.evaluate(async () => {
    const modulePath = '/src/hud/panels/command-panel.ts';
    const { mountCommandPanel } = await import(modulePath) as typeof import('../../panels/command-panel');
    const host = document.createElement('div');
    host.id = 'surface-token-test';
    host.style.cssText = 'position:fixed;left:0;top:0;width:420px;z-index:100000';
    document.body.appendChild(host);
    mountCommandPanel({ dispatch: () => undefined, subscribe: () => () => undefined }, host);
  });
}

async function resolvedTokens(page: Page, names: readonly string[]): Promise<Record<string, string>> {
  return page.evaluate(async (tokenNames) => {
    const modulePath = '/src/hud/theme/surface-tokens.ts';
    const { resolveSrfToken } = await import(modulePath) as typeof import('../surface-tokens');
    const rgb = (color: readonly number[]): string => `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${color[3]})`;
    return Object.fromEntries(tokenNames.map((name) => {
      const color = resolveSrfToken(name);
      return [name, rgb(color)] as const;
    }));
  }, names);
}

async function computed(locator: Locator): Promise<Record<string, string>> {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      backgroundColor: style.backgroundColor,
      borderTopColor: style.borderTopColor,
      borderRightColor: style.borderRightColor,
      borderBottomColor: style.borderBottomColor,
      borderLeftColor: style.borderLeftColor,
      borderTopWidth: style.borderTopWidth,
      color: style.color,
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
      boxShadow: style.boxShadow,
    };
  });
}

for (const skin of SURFACE_SKINS) {
  test(`${skin}：六语义真实读回，输入/焦点/按钮/组合态消费`, async ({ page }) => {
    await mountPanel(page, skin);
    const names = SURFACE_SEMANTICS.map((semantic) => `--srf-${semantic}`);
    const actual = await resolvedTokens(page, names);
    for (const semantic of SURFACE_SEMANTICS) {
      expectColor(actual[`--srf-${semantic}`]!, SURFACE_ORACLE[skin][semantic]);
    }

    const composer = page.locator('#surface-token-test strat-command-panel textarea.composer');
    await expect(composer).toBeVisible();
    expectColor((await computed(composer)).backgroundColor!, SURFACE_ORACLE[skin].field);
    await composer.focus();
    const focused = await computed(composer);
    expectColor(focused.outlineColor!, SURFACE_ORACLE[skin].ring);
    expect(Number.parseFloat(focused.outlineOffset!)).not.toBe(0);

    const button = page.locator('#surface-token-test strat-command-panel button.command:not(:disabled)').first();
    await button.hover();
    expectColor((await computed(button)).backgroundColor!, SURFACE_ORACLE[skin].hover);
    await button.evaluate((element) => element.setAttribute('data-selected', 'true'));
    await page.mouse.move(500, 20);
    const selected = await computed(button);
    expectColor(selected.backgroundColor!, SURFACE_ORACLE[skin].selected);
    expectColor(selected.borderTopColor!, token(skin, 'accent'));

    await button.hover();
    const selectedHover = await computed(button);
    expectColor(selectedHover.backgroundColor!, SURFACE_ORACLE[skin].selected);
    expectColor(selectedHover.borderTopColor!, token(skin, 'accent-hover'));
    await page.mouse.down();
    const selectedPressed = await computed(button);
    expectColor(selectedPressed.backgroundColor!, SURFACE_ORACLE[skin].selected);
    expectColor(selectedPressed.borderTopColor!, token(skin, 'accent-hover'));
    await page.mouse.up();

    if (skin === 'pixel') {
      expect(Number.parseFloat(selected.borderTopWidth!)).toBeGreaterThanOrEqual(2);
      expectColor((await computed(button.locator('.cmd-hint'))).color!, '#ffffff');
      await page.mouse.move(500, 20);
      const violations = await page.evaluate(({ selectedColor, accentColor }) => {
        const failures: string[] = [];
        const visit = (root: Document | ShadowRoot): void => {
          for (const element of root.querySelectorAll<HTMLElement>('*')) {
            const style = getComputedStyle(element);
            if (style.backgroundColor === selectedColor) {
              const borders = [style.borderTopColor, style.borderRightColor, style.borderBottomColor, style.borderLeftColor]
                .every((color) => color === accentColor);
              const widths = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth]
                .every((width) => Number.parseFloat(width) >= 2);
              const shadow = style.boxShadow.includes(accentColor)
                && style.boxShadow.includes('inset')
                && /2px/.test(style.boxShadow);
            if (!(borders && widths) && !shadow) failures.push(element.outerHTML.slice(0, 160));
            }
            if (element.shadowRoot) visit(element.shadowRoot);
          }
        };
        visit(document);
        return failures;
      }, { selectedColor: selected.backgroundColor, accentColor: selected.borderTopColor });
      expect(violations).toEqual([]);
    }

    const twins = skin === 'pixel'
      ? ['selected', 'hover', 'hover-strong', 'tint'] as const
      : ['selected', 'hover', 'hover-strong'] as const;
    const overlay = await page.evaluate(async (semanticNames) => {
      const modulePath = '/src/hud/theme/surface-tokens.ts';
      const { resolveSrfToken } = await import(modulePath) as typeof import('../surface-tokens');
      const anchor = document.createElement('div');
      anchor.className = 'hud-surface';
      anchor.style.setProperty('--srf-panel', 'var(--srf-panel-overlay)');
      anchor.style.setProperty('--srf-panel-elevated', 'var(--srf-panel-elevated-overlay)');
      document.body.appendChild(anchor);
      try {
        return Object.fromEntries(semanticNames.map((semantic) => {
          const color = resolveSrfToken(`--srf-${semantic}`, anchor);
          return [semantic, `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${color[3]})`];
        }));
      } finally {
        anchor.remove();
      }
    }, twins);
    for (const semantic of twins) {
      const expected = mixedOverlay(skin, semantic);
      expectColor(overlay[semantic]!, `rgba(${expected.join(', ')})`);
    }
  });
}


const EVIDENCE_DIR = path.resolve(__dirname, '../../../../reports/ui-evidence/hud-surface-tokens');

test('当前页面生成 1440/640 改后物证，窄屏无横向溢出或浏览器异常', async ({ page }) => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/', { waitUntil: 'networkidle' });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'after-1440.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 640, height: 900 });
  await page.screenshot({ path: path.join(EVIDENCE_DIR, 'after-640.png'), animations: 'disabled' });
  const narrow = await page.evaluate(() => ({
    width: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'interaction-evidence.json'), `${JSON.stringify({
    source: 'task_1797287014854_12 Chromium', errors, narrow, pass: errors.length === 0 && narrow.scrollWidth === 640,
  }, null, 2)}\n`);
  expect(errors).toEqual([]);
  expect(narrow).toEqual({ width: 640, scrollWidth: 640 });
});

test('战报三皮三态生成真实 Canvas PNG 并逐点采样', async ({ page }) => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const evidence: unknown[] = [];
  for (const skin of ['default', 'pixel', 'mono'] as const) {
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.addStyleTag({ content: readTokenCss(`tokens-${skin}.css`) });
    for (const status of ['completed', 'cancelled', 'failed'] as const) {
      const result = await page.evaluate(async (reportStatus) => {
        const modulePath = '/src/hud/components/demo-mode/battle-report.ts';
        const { drawBattleReport } = await import(modulePath) as typeof import('../../components/demo-mode/battle-report');
        const canvas = document.createElement('canvas');
        drawBattleReport(canvas, {
          taskId: 'task_1797287014854_12', title: 'HUD 表面语义 token 补齐', status: reportStatus,
          characterId: 'hengjing', characterName: '衡镜', instanceId: 'wsp_sandbox', filesChanged: 18,
          added: 486, removed: 52, untracked: 5, verificationCommand: 'npx jest src/hud src/core/theme',
          verificationExitCode: reportStatus === 'failed' ? 1 : 0, verificationPassed: 2327,
          verificationFailed: reportStatus === 'failed' ? 1 : 0, verificationSkipped: 0,
          branch: 'stratix/task_1797287014854_12', durationMs: 60_500,
          failureCode: reportStatus === 'failed' ? 'E_SURFACE_TOKEN' : null,
        });
        const context = canvas.getContext('2d')!;
        const colorAt = (x: number, y: number): string => {
          const [r, g, b] = context.getImageData(x, y, 1, 1).data;
          return `#${[r, g, b].map((value) => value!.toString(16).padStart(2, '0')).join('')}`;
        };
        const countColor = (left: number, top: number, right: number, bottom: number, hex: string): number => {
          const target = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
          const pixels = context.getImageData(left, top, right - left, bottom - top).data;
          let count = 0;
          for (let index = 0; index < pixels.length; index += 4) {
            if (target.every((value, channel) => pixels[index + channel] === value)) count += 1;
          }
          return count;
        };
        const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
        let grayscale = true;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index] !== pixels[index + 1] || pixels[index] !== pixels[index + 2]) {
            grayscale = false;
            break;
          }
        }
        const accent = colorAt(28, 270);
        return {
          dataUrl: canvas.toDataURL('image/png'),
          samples: {
            bg: colorAt(0, 0), panel: colorAt(100, 110), border: colorAt(28, 270),
            corner: colorAt(32, 32), divider: colorAt(400, 95), gridA: colorAt(48, 486), gridB: colorAt(904, 54),
          },
          titleAccent: countColor(56, 50, 700, 80, accent),
          statusAccent: countColor(740, 50, 900, 80, accent),
          grayscale,
          smallText: reportStatus === 'failed' ? {
            failureCode: { danger: countColor(460, 380, 700, 412, accent), white: countColor(460, 380, 700, 412, '#ffffff') },
            footer: { danger: countColor(56, 478, 650, 498, accent), white: countColor(56, 478, 650, 498, '#ffffff') },
          } : null,
        };
      }, status);
      const name = `battle-report-${skin}-${status}.png`;
      fs.writeFileSync(path.join(EVIDENCE_DIR, name), Buffer.from(result.dataUrl.split(',')[1]!, 'base64'));
      const accentToken = status === 'completed' ? 'success' : status === 'cancelled' ? 'text-muted' : 'danger';
      expectColor(result.samples.bg, token(skin, 'bg'));
      expectColor(result.samples.panel, token(skin, 'panel'));
      expectColor(result.samples.border, token(skin, accentToken));
      expectColor(result.samples.corner, token(skin, accentToken));
      expectColor(result.samples.divider, token(skin, accentToken));
      const grid = skin === 'default' ? '#212a3b' : skin === 'pixel' ? '#474f6c' : '#2a2a2a';
      expectColor(result.samples.gridA, grid);
      expectColor(result.samples.gridB, grid);
      expect(result.titleAccent).toBeGreaterThan(0);
      expect(result.statusAccent).toBeGreaterThan(0);
      if (skin === 'mono') expect(result.grayscale).toBe(true);
      if (skin === 'pixel' && status === 'failed') {
        expect(result.smallText?.failureCode.danger).toBe(0);
        expect(result.smallText?.failureCode.white).toBeGreaterThan(0);
        expect(result.smallText?.footer.danger).toBe(0);
        expect(result.smallText?.footer.white).toBeGreaterThan(0);
      }
      evidence.push({
        name, samples: result.samples, titleAccent: result.titleAccent, statusAccent: result.statusAccent,
        grayscale: skin === 'mono' ? result.grayscale : null, smallText: skin === 'pixel' ? result.smallText : null,
        pass: true,
      });
    }
  }
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'battle-report-samples.json'), `${JSON.stringify(evidence, null, 2)}\n`);
});
