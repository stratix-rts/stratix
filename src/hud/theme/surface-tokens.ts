import { blendOver } from '../../core/theme/visual-spec';

export type SrfColor = readonly [r: number, g: number, b: number, a: number];
export type SrfRgb = readonly [r: number, g: number, b: number];

function channel(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function alpha(value: string | undefined): number {
  if (value === undefined) return 1;
  const parsed = value.trim().endsWith('%')
    ? Number.parseFloat(value) / 100
    : Number.parseFloat(value);
  if (!Number.isFinite(parsed)) throw new Error(`无法解析 CSS alpha：${value}`);
  return Math.max(0, Math.min(1, parsed));
}

export function parseCssColor(value: string): SrfColor {
  const input = value.trim();
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(input);
  if (hex) {
    const rgb = hex[1]!.match(/.{2}/g)!.map((part) => Number.parseInt(part, 16)) as unknown as SrfRgb;
    return [...rgb, hex[2] ? Number.parseInt(hex[2], 16) / 255 : 1];
  }

  const rgb = /^rgba?\((.*)\)$/i.exec(input);
  if (rgb) {
    const [channels, slashAlpha] = rgb[1]!.split('/');
    const parts = channels!.trim().split(/[\s,]+/).filter(Boolean);
    if (parts.length < 3) throw new Error(`无法解析 CSS 颜色：${value}`);
    const values = parts.slice(0, 3).map((part) => {
      const number = Number.parseFloat(part);
      return part.trim().endsWith('%') ? number * 2.55 : number;
    });
    if (values.some((number) => !Number.isFinite(number))) throw new Error(`无法解析 CSS 颜色：${value}`);
    return [
      channel(values[0]!),
      channel(values[1]!),
      channel(values[2]!),
      alpha(slashAlpha ?? parts[3]),
    ];
  }

  const srgb = /^color\(srgb\s+(.*)\)$/i.exec(input);
  if (srgb) {
    const parts = srgb[1]!.trim().split(/[\s/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some((number) => !Number.isFinite(number))) {
      throw new Error(`无法解析 CSS 颜色：${value}`);
    }
    return [
      channel(parts[0]! * 255),
      channel(parts[1]! * 255),
      channel(parts[2]! * 255),
      parts.length > 3 ? Math.max(0, Math.min(1, parts[3]!)) : 1,
    ];
  }

  const oklab = /^oklab\((.*)\)$/i.exec(input);
  if (oklab) {
    const parts = oklab[1]!.trim().split(/[\s/]+/).filter(Boolean).map(Number);
    if (parts.length < 3 || parts.some((number) => !Number.isFinite(number))) {
      throw new Error(`无法解析 CSS 颜色：${value}`);
    }
    const [lightness, a, b] = parts;
    const l = (lightness! + 0.3963377774 * a! + 0.2158037573 * b!) ** 3;
    const m = (lightness! - 0.1055613458 * a! - 0.0638541728 * b!) ** 3;
    const s = (lightness! - 0.0894841775 * a! - 1.291485548 * b!) ** 3;
    const linear = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    const gamma = (component: number): number => component <= 0.0031308
      ? 12.92 * component
      : 1.055 * component ** (1 / 2.4) - 0.055;
    return [
      channel(gamma(linear[0]!) * 255),
      channel(gamma(linear[1]!) * 255),
      channel(gamma(linear[2]!) * 255),
      parts.length > 3 ? Math.max(0, Math.min(1, parts[3]!)) : 1,
    ];
  }

  if (input === 'transparent') return [0, 0, 0, 0];
  throw new Error(`无法解析 CSS 颜色：${value}`);
}

export function srfColorToHex(color: SrfColor | SrfRgb): string {
  return `#${color.slice(0, 3).map((part) => channel(part).toString(16).padStart(2, '0')).join('')}`;
}

export function resolveSrfToken(name: string, anchor?: ParentNode): SrfColor {
  if (typeof document === 'undefined') return [0, 0, 0, 0];
  const target = anchor ?? document.documentElement;
  const probe = document.createElement('span');
  probe.style.background = `var(${name})`;
  target.append(probe);
  try {
    const computed = getComputedStyle(probe).backgroundColor;
    return computed ? parseCssColor(computed) : [0, 0, 0, 0];
  } finally {
    probe.remove();
  }
}

export function tintSolid(base: SrfColor | SrfRgb, tint: SrfColor): string {
  return blendOver(srfColorToHex(tint), srfColorToHex(base), tint[3]);
}
