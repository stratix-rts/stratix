/**
 * 文件职责：**建筑精灵的 PNG 编码器**（RGBA8 / 非隔行）—— 管线的「文件态」产物出处。
 *   方案来源：mission_98 任务书「sprite 产物（内存/文件两态，文件态仅用于样例证据）」。
 * 输入：宽 / 高 / RGBA8 像素（行优先）。
 * 输出：PNG 文件字节（Uint8Array；可直接落盘，也可 base64 化）。
 * 禁止事项：
 *   1. 引入 npm 依赖 —— 本仓零新增依赖是硬约束；本文件是**纯 TS**（不碰 node:zlib），
 *      故浏览器侧也能编（管线在 world 层，world 不许有 node 依赖）；
 *   2. 支持本仓用不到的格式（隔行 / 16bit / 调色板）—— 只写 RGBA8 非隔行；
 *   3. 在本文件写色值 —— 这里只搬运像素，不决定颜色。
 *
 * ★ 为什么用「stored（不压缩）deflate 块」而不是真压缩：
 *   PNG 的 IDAT 只要求是 **zlib 流**；zlib 流里的 deflate 块可以是 stored（BTYPE=00，
 *   原样存放）。取舍：压缩率换实现复杂度与确定性风险 ——
 *   本仓已有 node 侧的压缩编码器（scripts/lib/png-encode.ts，走 node:zlib），
 *   但那是 **node 专用**（world 层不能 import scripts/）。本文件是 world 侧可用的
 *   零依赖实现：字节流完全确定（同像素 ⇒ 同 PNG 字节），够样例证据与浏览器落盘用。
 *
 * ★ 与 node 侧编码器的分工（别混）：
 *   - 本文件（src/world/appearance/）：**浏览器可用**的纯 TS 编码器，管线产物出口；
 *   - scripts/lib/png-encode.ts：**node 专用**（node:zlib 压缩），给脚本/测试用。
 *   两者都写合法的 RGBA8 PNG；本仓不存在「PNG 格式的唯一事实源」这种东西需要合并
 *   （PNG 是外部标准，不是本仓的真相），但**同一份像素在两处编出的字节不必相同**
 *   （压缩方式不同）—— 所以确定性的断言只落在**像素缓冲**上，不落在 PNG 字节上。
 */

/** PNG 文件头（8 字节签名）。 */
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 每像素字节数（RGBA8）。 */
const BYTES_PER_PIXEL = 4;

/** stored deflate 块的最大载荷（65535 字节，格式上限）。 */
const MAX_STORED_BLOCK = 65535;

/** CRC-32 查表（PNG 段校验用）。 */
const CRC_TABLE = ((): Int32Array => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

/**
 * 把 RGBA8 像素编成 PNG（色型 6 / 位深 8 / 非隔行 / 每行 filter 0）。
 *
 * @param width 宽（像素）。
 * @param height 高（像素）。
 * @param rgba RGBA8 像素（行优先，长度必须 ≥ width × height × 4）。
 * @returns PNG 文件字节。
 */
export function encodeBuildingSpritePng(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray
): Uint8Array {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`[building-png] 尺寸非法：${width}×${height}`);
  }
  const stride = width * BYTES_PER_PIXEL;
  const expected = stride * height;
  if (rgba.byteLength < expected) {
    throw new Error(`[building-png] 像素不足：需要 ${expected} 字节，实得 ${rgba.byteLength}`);
  }

  // 每行前置一个 filter 字节（0 = None）。
  const raw = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const target = y * (stride + 1);
    raw[target] = 0;
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), target + 1);
  }

  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // 色型 6 = RGBA
  ihdr[10] = 0; // 压缩方法
  ihdr[11] = 0; // 过滤方法
  ihdr[12] = 0; // 非隔行

  const chunks = [
    new Uint8Array(PNG_SIGNATURE),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlibStored(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ];
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

/** 组一个 PNG 段（长度 + 类型 + 数据 + CRC）。 */
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new Uint8Array(type.length);
  for (let index = 0; index < type.length; index += 1) {
    typeBytes[index] = type.charCodeAt(index);
  }
  const body = new Uint8Array(typeBytes.length + data.length);
  body.set(typeBytes, 0);
  body.set(data, typeBytes.length);

  const chunk = new Uint8Array(4 + body.length + 4);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length);
  chunk.set(body, 4);
  view.setUint32(4 + body.length, crc32(body));
  return chunk;
}

/** CRC-32（PNG 段用）。 */
function crc32(bytes: Uint8Array): number {
  let c = -1;
  for (let index = 0; index < bytes.length; index += 1) {
    c = CRC_TABLE[(c ^ bytes[index]) & 255]! ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

/**
 * zlib 流（stored deflate 块，不压缩）。
 *
 * @param raw 未压缩的原始数据（PNG 的 filter 后的字节流）。
 */
function zlibStored(raw: Uint8Array): Uint8Array {
  const blockCount = Math.max(1, Math.ceil(raw.length / MAX_STORED_BLOCK));
  const size = 2 + blockCount * 5 + raw.length + 4;
  const out = new Uint8Array(size);
  let offset = 0;
  // zlib 头：CM=8（deflate）、CINFO=7（32K 窗口）、FLG 使 (CMF<<8|FLG) % 31 === 0。
  out[offset] = 0x78;
  out[offset + 1] = 0x01;
  offset += 2;
  for (let block = 0; block < blockCount; block += 1) {
    const start = block * MAX_STORED_BLOCK;
    const length = Math.min(MAX_STORED_BLOCK, raw.length - start);
    out[offset] = block === blockCount - 1 ? 0x01 : 0x00; // BFINAL + BTYPE=00（stored）
    out[offset + 1] = length & 0xff;
    out[offset + 2] = (length >>> 8) & 0xff;
    out[offset + 3] = ~length & 0xff;
    out[offset + 4] = (~length >>> 8) & 0xff;
    offset += 5;
    out.set(raw.subarray(start, start + length), offset);
    offset += length;
  }
  const adler = adler32(raw);
  new DataView(out.buffer).setUint32(offset, adler);
  return out;
}

/** Adler-32（zlib 校验）。 */
function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    a = (a + bytes[index]!) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}
