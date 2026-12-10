/**
 * 文件职责：**最小 PNG 解码器** —— 给「双路由像素一致性测试」与「LPC 真素材合成验证」用。
 *
 * why 需要它：烘焙产物是 PNG（vendor/pixelfx 的 encodePNG 写出的 RGBA8），
 *   要逐像素对比就得把 PNG 读回像素缓冲。仓内只有编码器（上游没给解码器），
 *   又不许引入 npm 依赖 —— 于是用 node:zlib 手写一个最小解码器（无依赖）。
 *
 * ★ 两个入口，**口径不同**（别混用）：
 *   1. `decodePng(buffer)` —— **只认 RGBA8 / 非隔行**。给 fx 双路由一致性测试用：
 *      那条链的编码器是自家 vendor 里的 encodePNG（固定 RGBA8、无隔行），
 *      遇到别的格式（隔行 / 调色板 / 16bit）**直接报错** ——
 *      静默按错的格式解出来的图，比报错难查得多（而且会让一致性测试假绿）。
 *   2. `decodePngRgba(buffer)` —— **认 LPC 真素材实际在用的那些格式**
 *      （2026-12-06 实测 30.4 万张 LPC PNG 的分布：
 *        调色板 indexed（色型 3，位深 1/2/4/8）20.1 万张、RGBA8（色型 6）10.0 万张、
 *        灰度8（色型 0）1,682 张、灰度+透明（色型 4）1,519 张；**全部非隔行**）。
 *      没有它，LPC 的调色板 PNG 一张都读不出来 —— 「真素材 × 真合成器」的验证就成了空话。
 *
 * 输入：一个 PNG 文件的字节（`Buffer`）。
 * 输出：`DecodedPng`（width / height / `data: Uint8Array`，长度 = width × height × 4，行优先，RGBA8 像素）。
 *   格式不符时**抛错**（不静默按错的格式解）：签名不匹配 / 缺 IHDR 段 / 隔行 /
 *   调色板 PNG 缺 PLTE / 缺 IDAT 段 / 未知过滤器。
 *
 * 禁止事项：
 *   1. 引入 npm 依赖（pngjs 之类）—— 本仓的测试零新增依赖是硬约束；
 *   2. 让 `decodePng` 悄悄放宽口径 —— fx 一致性测试依赖它的严格性。
 */

import { inflateSync } from 'node:zlib';

/** 解出来的 PNG 像素。 */
export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  /** RGBA8 像素（长度 = width × height × 4，行优先）。 */
  readonly data: Uint8Array;
}

/** PNG 文件头（8 字节签名）。 */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 每像素字节数（RGBA8）。 */
const BYTES_PER_PIXEL = 4;

/** 解析出来的 PNG 段。 */
interface PngChunks {
  readonly header: {
    width: number;
    height: number;
    depth: number;
    color: number;
    interlace: number;
  };
  readonly palette: Buffer | null;
  readonly transparency: Buffer | null;
  readonly idat: readonly Buffer[];
}

/** 拆段（IHDR / PLTE / tRNS / IDAT）。 */
function readChunks(buffer: Buffer): PngChunks {
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (buffer[i] !== PNG_SIGNATURE[i]) {
      throw new Error('[png] 不是 PNG 文件（签名不匹配）');
    }
  }

  let offset = 8;
  let header: PngChunks['header'] | null = null;
  let palette: Buffer | null = null;
  let transparency: Buffer | null = null;
  const idat: Buffer[] = [];

  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      header = {
        width: data.readUInt32BE(0),
        height: data.readUInt32BE(4),
        depth: data[8] ?? 0,
        color: data[9] ?? 0,
        interlace: data[12] ?? 0,
      };
    } else if (type === 'PLTE') {
      palette = Buffer.from(data);
    } else if (type === 'tRNS') {
      transparency = Buffer.from(data);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }

  if (!header) throw new Error('[png] 缺 IHDR 段');
  if (header.interlace !== 0) throw new Error('[png] 不支持隔行（interlace≠0）');
  if (idat.length === 0) throw new Error('[png] 缺 IDAT 段');

  return { header, palette, transparency, idat };
}

/**
 * 解一张 PNG（只支持 RGBA8 / 非隔行 —— 够用且不会静默解错）。
 *
 * @param buffer PNG 文件字节。
 * @returns 像素缓冲。
 */
export function decodePng(buffer: Buffer): DecodedPng {
  const { header, idat } = readChunks(buffer);
  if (header.depth !== 8 || header.color !== 6) {
    throw new Error(`[png] 只支持 RGBA8（当前 depth=${header.depth} color=${header.color}）`);
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = header.width * BYTES_PER_PIXEL;
  const out = new Uint8Array(stride * header.height);
  unfilter(raw, out, header.width, header.height, BYTES_PER_PIXEL);

  return { width: header.width, height: header.height, data: out };
}

/**
 * 解一张 PNG 成 RGBA8 —— 认 LPC 真素材实际在用的格式（调色板 / 灰度 / 灰度+透明 / RGB / RGBA）。
 *
 * why 需要它：LPC 素材里 2/3 是**调色板 PNG**（色型 3，位深 1/2/4/8），
 *   只认 RGBA8 的解码器读不出一张 —— 而本仓要验的正是「真 PNG 能不能被合成器读到」。
 *
 * @param buffer PNG 文件字节。
 * @returns 像素缓冲（RGBA8）。
 */
export function decodePngRgba(buffer: Buffer): DecodedPng {
  const { header, palette, transparency, idat } = readChunks(buffer);
  const { width, height, depth, color } = header;

  if (depth !== 8 && !(color === 3 && depth <= 8)) {
    throw new Error(`[png] 不支持的位深（depth=${depth} color=${color}）`);
  }

  const raw = inflateSync(Buffer.concat(idat));

  // 每像素的字节数（过滤用的 bpp）：调色板且位深 < 8 时按 1 字节算。
  const channels = color === 0 ? 1 : color === 2 ? 3 : color === 3 ? 1 : color === 4 ? 2 : 4;
  const bitsPerPixel = channels * depth;
  const filterBpp = Math.max(1, Math.floor(bitsPerPixel / 8));
  const rowBytes = Math.ceil((width * bitsPerPixel) / 8);

  const out = new Uint8Array(rowBytes * height);
  unfilter(raw, out, width, height, filterBpp, rowBytes);

  const data = new Uint8Array(width * height * 4);

  if (color === 3) {
    if (!palette) throw new Error('[png] 调色板 PNG 缺 PLTE 段');
    const paletteEntries = Math.floor(palette.length / 3);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const index = readIndexedSample(out, rowBytes, y, x, depth);
        const dst = (y * width + x) * 4;
        if (index >= paletteEntries) {
          throw new Error(`[png] 调色板索引越界（${index}）`);
        }
        data[dst] = palette[index * 3] ?? 0;
        data[dst + 1] = palette[index * 3 + 1] ?? 0;
        data[dst + 2] = palette[index * 3 + 2] ?? 0;
        data[dst + 3] = transparency && index < transparency.length ? transparency[index] ?? 0 : 255;
      }
    }
  } else if (color === 0) {
    // 灰度（tRNS 里给的是「哪个灰度值算透明」）。
    const transparentGray = transparency && transparency.length >= 2 ? transparency.readUInt16BE(0) : -1;
    for (let i = 0; i < width * height; i += 1) {
      const gray = out[i] ?? 0;
      const dst = i * 4;
      data[dst] = gray;
      data[dst + 1] = gray;
      data[dst + 2] = gray;
      data[dst + 3] = gray === transparentGray ? 0 : 255;
    }
  } else if (color === 2) {
    for (let i = 0; i < width * height; i += 1) {
      const src = i * 3;
      const dst = i * 4;
      data[dst] = out[src] ?? 0;
      data[dst + 1] = out[src + 1] ?? 0;
      data[dst + 2] = out[src + 2] ?? 0;
      data[dst + 3] = 255;
    }
  } else if (color === 4) {
    for (let i = 0; i < width * height; i += 1) {
      const src = i * 2;
      const dst = i * 4;
      const gray = out[src] ?? 0;
      data[dst] = gray;
      data[dst + 1] = gray;
      data[dst + 2] = gray;
      data[dst + 3] = out[src + 1] ?? 255;
    }
  } else {
    for (let i = 0; i < width * height * 4; i += 1) {
      data[i] = out[i] ?? 0;
    }
  }

  return { width, height, data };
}

/** 取调色板 PNG 的一个采样值（位深 1/2/4/8，按行内位序 MSB 优先）。 */
function readIndexedSample(
  out: Uint8Array,
  rowBytes: number,
  y: number,
  x: number,
  depth: number
): number {
  const rowStart = y * rowBytes;
  if (depth === 8) return out[rowStart + x] ?? 0;
  const perByte = 8 / depth;
  const byteIndex = rowStart + Math.floor(x / perByte);
  const shift = 8 - depth * ((x % perByte) + 1);
  const mask = (1 << depth) - 1;
  return ((out[byteIndex] ?? 0) >> shift) & mask;
}

/**
 * 反滤波（PNG 的五种过滤器）。
 *
 * @param raw 解压后的数据（每行前置一个过滤器字节）。
 * @param out 输出缓冲（行优先，每行 rowBytes 字节）。
 * @param width 宽（像素）。
 * @param height 高（像素）。
 * @param bpp 过滤用的每像素字节数。
 * @param rowBytes 每行的字节数（缺省 = width × bpp）。
 */
function unfilter(
  raw: Buffer,
  out: Uint8Array,
  width: number,
  height: number,
  bpp: number,
  rowBytes?: number
): void {
  const stride = rowBytes ?? width * bpp;
  let position = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = raw[position] ?? 0;
    position += 1;
    const line = raw.subarray(position, position + stride);
    position += stride;
    for (let x = 0; x < stride; x += 1) {
      const left = x >= bpp ? out[y * stride + x - bpp] ?? 0 : 0;
      const up = y > 0 ? out[(y - 1) * stride + x] ?? 0 : 0;
      const upLeft = y > 0 && x >= bpp ? out[(y - 1) * stride + x - bpp] ?? 0 : 0;
      const value = line[x] ?? 0;
      let restored: number;
      if (filter === 0) restored = value;
      else if (filter === 1) restored = value + left;
      else if (filter === 2) restored = value + up;
      else if (filter === 3) restored = value + ((left + up) >> 1);
      else if (filter === 4) restored = value + paeth(left, up, upLeft);
      else throw new Error(`[png] 未知过滤器 ${filter}`);
      out[y * stride + x] = restored & 255;
    }
  }
}

/** PNG 的 Paeth 预测器（过滤器 4）。 */
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}
