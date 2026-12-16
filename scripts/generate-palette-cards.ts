/**
 * 文件职责：**GBA 画风色卡生成脚本**（@since task_1797423991219_21，mission_1797422138564_15）。
 *   从唯一事实源（src/core/theme/visual-spec.ts）读主盘与场景子盘，
 *   在 reports/design/palette-cards/ 下生成色卡 SVG（每张标注子盘名与色值十六进制）。
 *
 * why 脚本生成而不是手画：色卡是主盘的**投影**，手画一次就会与代码漂移；
 *   脚本生成的卡与常量同源 —— 改了主盘，重跑本脚本即更新。
 *
 * 用法：`npx tsx scripts/generate-palette-cards.ts`
 * 禁止事项：
 *   1. 在脚本里硬写色值 —— 色值只从 core 事实源取；
 *   2. 写到 reports/design/ 以外的目录 —— 交付面只有色卡目录。
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  GBA_MASTER_PALETTE,
  SCENE_SUB_PALETTES,
  SCENE_SUB_PALETTE_HEX,
  TILE_SPEC,
  FRAME_SPEC,
  type SceneSubPaletteKey,
} from '../src/core/theme/visual-spec';

const OUTPUT_DIR = join(__dirname, '..', 'reports', 'design', 'palette-cards');

/** 一枚色卡格子的尺寸（px）。 */
const CELL_W = 104;
const CELL_H = 72;
const PAD = 24;
const LABEL_H = 34;

/** 场景子盘的中文名与一句话说明（写在卡上）。 */
const SUB_PALETTE_TITLES: Readonly<Record<SceneSubPaletteKey, { title: string; note: string }>> = {
  building: { title: '建筑子盘', note: '墙面 / 屋顶 / 窗框 / 阴影 —— 立起来的那层' },
  vegetation: { title: '植被子盘', note: '树干 / 树冠 / 草 / 花 —— 长着的那层' },
  ground: { title: '地面子盘', note: '土 / 石 / 苔 / 高光 —— 躺着的那层' },
};

/** XML 文本转义（色名里可能出现 & 之类）。 */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 相对亮度（WCAG 口径）—— 决定色块上的文字用深色还是浅色。 */
function luminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** 一格色块（色块 + 色值 + 名字 + 角色）。 */
function cell(
  x: number,
  y: number,
  swatch: { hex: string; name: string; role: string },
  index: number
): string {
  const ink = luminance(swatch.hex) > 0.35 ? '#1b1d34' : '#fcfcfc';
  return [
    `<g transform="translate(${x},${y})">`,
    `<rect x="0" y="0" width="${CELL_W}" height="${CELL_H}" fill="${swatch.hex}" stroke="#1b1d34" stroke-width="1"/>`,
    `<text x="8" y="${CELL_H - 10}" font-family="monospace" font-size="12" fill="${ink}">${escapeXml(swatch.hex)}</text>`,
    `<text x="8" y="18" font-family="sans-serif" font-size="13" fill="${ink}">${escapeXml(swatch.name)}</text>`,
    `<text x="${CELL_W - 8}" y="18" text-anchor="end" font-family="sans-serif" font-size="10" fill="${ink}" opacity="0.8">${escapeXml(swatch.role)}</text>`,
    `<text x="${CELL_W - 8}" y="${CELL_H - 10}" text-anchor="end" font-family="monospace" font-size="10" fill="${ink}" opacity="0.8">#${index + 1}</text>`,
    '</g>',
  ].join('');
}

/** 生成一张色卡 SVG。 */
function renderCard(
  title: string,
  note: string,
  swatches: readonly { hex: string; name: string; role: string }[],
  footer: string,
  columns: number
): string {
  const rows = Math.ceil(swatches.length / columns);
  const width = PAD * 2 + columns * CELL_W + (columns - 1) * 8;
  const headerH = 76;
  const height = headerH + rows * (CELL_H + LABEL_H) + PAD;
  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#f4f1ea"/>`,
    `<text x="${PAD}" y="34" font-family="sans-serif" font-size="20" font-weight="bold" fill="#1b1d34">${escapeXml(title)}</text>`,
    `<text x="${PAD}" y="56" font-family="sans-serif" font-size="12" fill="#4e4a4e">${escapeXml(note)}</text>`
  );
  swatches.forEach((swatch, index) => {
    const col = index % columns;
    const row = Math.floor(index / columns);
    parts.push(
      cell(
        PAD + col * (CELL_W + 8),
        headerH + row * (CELL_H + LABEL_H),
        swatch,
        index
      )
    );
  });
  parts.push(
    `<text x="${PAD}" y="${height - 10}" font-family="monospace" font-size="11" fill="#4e4a4e">${escapeXml(footer)}</text>`,
    '</svg>'
  );
  return `${parts.join('\n')}\n`;
}

function main(): void {
  mkdirSync(OUTPUT_DIR, { recursive: true });

  // ① 主盘卡：32 色，8 列 4 行。
  const masterSvg = renderCard(
    'GBA 画风主盘（32 色）',
    '宝石系自然色 · 画面上的一切颜色只能出自这里（子盘 ⊆ 主盘）',
    GBA_MASTER_PALETTE.map((swatch) => ({
      hex: swatch.hex,
      name: swatch.name,
      role: swatch.role,
    })),
    '来源：AxulArt 32 色 GBA 系社区盘（CC BY 4.0）· 借鉴与许可见 docs/PIXEL-PALETTE.md',
    8
  );
  writeFileSync(join(OUTPUT_DIR, 'master-32.svg'), masterSvg, 'utf8');

  // ② 三张场景子盘卡：色值 + 名字 + 角色（色值取自主盘查表，不是另抄一份）。
  for (const paletteKey of Object.keys(SCENE_SUB_PALETTES) as SceneSubPaletteKey[]) {
    const meta = SUB_PALETTE_TITLES[paletteKey];
    const hexes = SCENE_SUB_PALETTE_HEX[paletteKey];
    const swatches = hexes.map((hex) => {
      const swatch = GBA_MASTER_PALETTE.find((entry) => entry.hex === hex);
      if (!swatch) throw new Error(`[palette-cards] 子盘色不在主盘内: ${hex}`);
      return { hex: swatch.hex, name: swatch.name, role: swatch.role };
    });
    const svg = renderCard(
      `${meta.title}（${hexes.length} 色）`,
      `${meta.note} · 子盘 ⊆ 主盘`,
      swatches,
      `主盘色键：${SCENE_SUB_PALETTES[paletteKey].join(', ')}`,
      5
    );
    writeFileSync(join(OUTPUT_DIR, `sub-${paletteKey}.svg`), svg, 'utf8');
  }

  // ③ 规格卡：图块与帧的定数（画风五纪律里可机检的那部分）。
  const specLines = [
    `构图基础格：${TILE_SPEC.baseTilePx}px（细分 ${TILE_SPEC.subTilePx}px）`,
    `autotile 图集：${TILE_SPEC.autotileSheetPx}px`,
    `建筑占位档：${Object.entries(TILE_SPEC.buildingFootprintTiles)
      .map(([name, footprint]) => `${name} ${footprint.width}×${footprint.height}`)
      .join(' / ')}`,
    `帧规格：待机 ${FRAME_SPEC.idle.frames}帧@${FRAME_SPEC.idle.fps}fps · 行走 ${FRAME_SPEC.walk.frames}帧@${FRAME_SPEC.walk.fps}fps · 施工 ${FRAME_SPEC.work.frames}帧@${FRAME_SPEC.work.fps}fps · 完工 ${FRAME_SPEC.celebrate.frames}帧@${FRAME_SPEC.celebrate.fps}fps`,
    `单动作帧数上限：${FRAME_SPEC.maxFramesPerAction} 帧`,
  ];
  const specWidth = 720;
  const specHeight = 96 + specLines.length * 22;
  const specSvg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${specWidth}" height="${specHeight}" viewBox="0 0 ${specWidth} ${specHeight}">`,
    `<rect width="${specWidth}" height="${specHeight}" fill="#f4f1ea"/>`,
    `<text x="24" y="34" font-family="sans-serif" font-size="20" font-weight="bold" fill="#1b1d34">图块规格与帧规格</text>`,
    ...specLines.map(
      (line, index) =>
        `<text x="24" y="${66 + index * 22}" font-family="monospace" font-size="12" fill="#4e4a4e">${escapeXml(line)}</text>`
    ),
    '</svg>',
  ].join('\n');
  writeFileSync(join(OUTPUT_DIR, 'tile-and-frame-spec.svg'), `${specSvg}\n`, 'utf8');

  const written = [
    'master-32.svg',
    ...(Object.keys(SCENE_SUB_PALETTES) as SceneSubPaletteKey[]).map(
      (key) => `sub-${key}.svg`
    ),
    'tile-and-frame-spec.svg',
  ];
  process.stdout.write(`[palette-cards] 已生成 ${written.length} 张：${written.join(', ')}\n`);
}

main();
