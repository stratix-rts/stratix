/**
 * 文件职责：**spike 的拼图与像素采样**（task_1797584415990_20 spike；不进生产路径）。
 *
 * 做的是哪一段：把 A/B 两侧的画布（Phaser 适配器侧 / ply2d core 侧）裁成内容面板、
 *   左右拼成一张 PNG，并按**同一像素坐标**取样、算明度与像素差。
 *
 * 口径纪律：
 *   1. **不缩放取样**：采样只在原始像素上做，坐标以「哪张画布的哪个像素」原样报出；
 *   2. **明度用 Rec.709 亮度**（0.2126R + 0.7152G + 0.0722B，0..255）——
 *      不用「三通道平均」：人眼对绿色敏感得多，平均会把绿叶算得过亮；
 *   3. **像素差优先于几何推算**：剪影区域用「两张图逐像素比对出的差异集合」确定，
 *      而不是靠手推的层坐标 —— 手推会错，实测差异集合不会。
 */

/** 一块待拼的面板。 */
export interface SpikePanel {
  /** 面板标题（拼图上方的标题行）。 */
  readonly title: string;
  /** 面板副标题（口径注记）。 */
  readonly note: string;
  /** 源画布。 */
  readonly canvas: HTMLCanvasElement;
  /** 只取源画布的这块区域（Phaser 画布按落位切带；core 画布取整张）。 */
  readonly region?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** 一次像素取样的结果。 */
export interface SpikeSample {
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  /** Rec.709 亮度（0..255）。 */
  readonly luminance: number;
}

/** Rec.709 亮度。 */
export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** 读出画布某点的像素（越界或透明返回 null）。 */
export function readPixel(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
): SpikeSample | null {
  if (x < 0 || y < 0 || x >= ctx.canvas.width || y >= ctx.canvas.height) return null;
  const data = ctx.getImageData(x, y, 1, 1).data;
  if (data[3] === 0) return null;
  return {
    x,
    y,
    r: data[0],
    g: data[1],
    b: data[2],
    a: data[3],
    luminance: luminance(data[0], data[1], data[2]),
  };
}

/** 把源画布的指定区域裁到内容包围盒，返回一张新画布（不缩放）。 */
export function cropToContent(
  canvas: HTMLCanvasElement,
  region?: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
): { canvas: HTMLCanvasElement; bbox: { x0: number; y0: number; x1: number; y1: number } } {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[spike] canvas 2d context unavailable');
  const rx = region ? region.x : 0;
  const ry = region ? region.y : 0;
  const rw = region ? region.w : canvas.width;
  const rh = region ? region.h : canvas.height;
  const data = ctx.getImageData(rx, ry, rw, rh).data;
  let x0 = rw;
  let y0 = rh;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < rh; y += 1) {
    for (let x = 0; x < rw; x += 1) {
      if (data[(y * rw + x) * 4 + 3] === 0) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) {
    x0 = 0;
    y0 = 0;
    x1 = rw - 1;
    y1 = rh - 1;
  }
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  const octx = out.getContext('2d');
  if (!octx) throw new Error('[spike] canvas 2d context unavailable');
  octx.imageSmoothingEnabled = false;
  octx.drawImage(canvas, rx + x0, ry + y0, out.width, out.height, 0, 0, out.width, out.height);
  return { canvas: out, bbox: { x0: rx + x0, y0: ry + y0, x1: rx + x1, y1: ry + y1 } };
}

/** 拼图选项。 */
export interface ComposeOptions {
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly titleHeight: number;
  readonly background: string;
}

/**
 * 把若干面板左右拼成一张 PNG（每格：标题 + 底部对齐的画面）。
 * 画面按「等比缩放到格宽」放置（像素风格用最近邻，保持硬边）。
 */
export function composePanels(panels: readonly SpikePanel[], options: ComposeOptions): string {
  const { cellWidth, cellHeight, titleHeight, background } = options;
  const out = document.createElement('canvas');
  out.width = cellWidth * panels.length;
  out.height = cellHeight + titleHeight;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('[spike] canvas 2d context unavailable');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.imageSmoothingEnabled = false;
  ctx.font = '13px monospace';
  ctx.textBaseline = 'top';

  panels.forEach((panel, index) => {
    const ox = index * cellWidth;
    const cropped = cropToContent(panel.canvas, panel.region);
    const scale = Math.min(
      (cellWidth - 16) / cropped.canvas.width,
      (cellHeight - 16) / cropped.canvas.height,
    );
    const w = Math.max(1, Math.round(cropped.canvas.width * scale));
    const h = Math.max(1, Math.round(cropped.canvas.height * scale));
    const dx = ox + Math.round((cellWidth - w) / 2);
    const dy = titleHeight + cellHeight - 8 - h;
    ctx.drawImage(cropped.canvas, 0, 0, cropped.canvas.width, cropped.canvas.height, dx, dy, w, h);
    ctx.strokeStyle = '#3a4557';
    ctx.strokeRect(ox + 0.5, titleHeight + 0.5, cellWidth - 1, cellHeight - 1);
    ctx.fillStyle = '#e8f1ff';
    ctx.fillText(panel.title, ox + 8, 8);
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(panel.note, ox + 8, 24);
  });

  return out.toDataURL('image/png');
}

/** 逐像素比对两张同尺寸画布，返回差异像素集合的统计。 */
export interface SpikeDiffResult {
  /** 差异像素数。 */
  readonly count: number;
  /** 差异像素的包围盒（相对第一张画布）。 */
  readonly bbox: { x0: number; y0: number; x1: number; y1: number } | null;
  /** 差异像素的明度统计。 */
  readonly beforeMeanLuminance: number;
  readonly afterMeanLuminance: number;
  /** 明度比（after / before）的均值。 */
  readonly luminanceRatioMean: number;
  /** 若干个具体采样点（坐标 + 两侧 RGB + 两侧明度）。 */
  readonly points: readonly {
    readonly x: number;
    readonly y: number;
    readonly before: SpikeSample;
    readonly after: SpikeSample;
  }[];
}

/** 逐像素比对两张同尺寸画布。 */
export function diffCanvases(before: HTMLCanvasElement, after: HTMLCanvasElement): SpikeDiffResult {
  const a = before.getContext('2d');
  const b = after.getContext('2d');
  if (!a || !b) throw new Error('[spike] canvas 2d context unavailable');
  if (before.width !== after.width || before.height !== after.height) {
    throw new Error('[spike] diff requires same-size canvases');
  }
  const da = a.getImageData(0, 0, before.width, before.height).data;
  const db = b.getImageData(0, 0, after.width, after.height).data;
  let count = 0;
  let x0 = before.width;
  let y0 = before.height;
  let x1 = -1;
  let y1 = -1;
  let beforeSum = 0;
  let afterSum = 0;
  let ratioSum = 0;
  const points: {
    x: number;
    y: number;
    before: SpikeSample;
    after: SpikeSample;
  }[] = [];

  for (let y = 0; y < before.height; y += 1) {
    for (let x = 0; x < before.width; x += 1) {
      const i = (y * before.width + x) * 4;
      if (da[i + 3] === 0 && db[i + 3] === 0) continue;
      if (da[i] === db[i] && da[i + 1] === db[i + 1] && da[i + 2] === db[i + 2] && da[i + 3] === db[i + 3]) {
        continue;
      }
      count += 1;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      const lb = luminance(da[i], da[i + 1], da[i + 2]);
      const la = luminance(db[i], db[i + 1], db[i + 2]);
      beforeSum += lb;
      afterSum += la;
      if (lb > 0) ratioSum += la / lb;
    }
  }

  // 取 5 个分散的差异点（网格抽样，保证落在差异集合里）
  if (count > 0) {
    const stepY = Math.max(1, Math.floor((y1 - y0 + 1) / 5));
    const stepX = Math.max(1, Math.floor((x1 - x0 + 1) / 5));
    for (let gy = 0; gy < 5; gy += 1) {
      for (let gx = 0; gx < 5; gx += 1) {
        const x = x0 + gx * stepX;
        const y = y0 + gy * stepY;
        if (x > x1 || y > y1) continue;
        const i = (y * before.width + x) * 4;
        if (da[i] === db[i] && da[i + 1] === db[i + 1] && da[i + 2] === db[i + 2]) continue;
        points.push({
          x,
          y,
          before: {
            x,
            y,
            r: da[i],
            g: da[i + 1],
            b: da[i + 2],
            a: da[i + 3],
            luminance: luminance(da[i], da[i + 1], da[i + 2]),
          },
          after: {
            x,
            y,
            r: db[i],
            g: db[i + 1],
            b: db[i + 2],
            a: db[i + 3],
            luminance: luminance(db[i], db[i + 1], db[i + 2]),
          },
        });
        if (points.length >= 8) break;
      }
      if (points.length >= 8) break;
    }
  }

  return {
    count,
    bbox: count > 0 ? { x0, y0, x1, y1 } : null,
    beforeMeanLuminance: count > 0 ? beforeSum / count : 0,
    afterMeanLuminance: count > 0 ? afterSum / count : 0,
    luminanceRatioMean: count > 0 ? ratioSum / count : 0,
    points,
  };
}

/** 在一张画布的给定坐标上取样（返回 null 表示该点透明/越界）。 */
export function samplePoints(
  canvas: HTMLCanvasElement,
  points: readonly { x: number; y: number }[],
): (SpikeSample | null)[] {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[spike] canvas 2d context unavailable');
  return points.map((p) => readPixel(ctx, p.x, p.y));
}

/** 区域内的平均明度与平均 RGB（跳过透明像素）。 */
export function regionStats(
  canvas: HTMLCanvasElement,
  region: { x: number; y: number; w: number; h: number },
): { count: number; r: number; g: number; b: number; luminance: number } {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('[spike] canvas 2d context unavailable');
  const data = ctx.getImageData(region.x, region.y, region.w, region.h).data;
  let count = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let l = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    count += 1;
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    l += luminance(data[i], data[i + 1], data[i + 2]);
  }
  if (count === 0) return { count: 0, r: 0, g: 0, b: 0, luminance: 0 };
  return {
    count,
    r: Math.round(r / count),
    g: Math.round(g / count),
    b: Math.round(b / count),
    luminance: Math.round((l / count) * 100) / 100,
  };
}
