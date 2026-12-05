/**
 * 文件职责：**最小 PNG 编码器**（RGBA8 / 非隔行）—— 与 `png-decode.ts` 成对。
 *
 * why 需要它（task_213 R2 修）：
 *   node 侧的画布替身（scripts/lib/lpc-node-canvas.ts）原先的 `toDataURL` 返回的是
 *   **一个假的空 data URL**（`'data:image/png;base64,'` 后面什么都没有）——
 *   那是「用 mock 冒充真实现」：谁拿它当缩略图存盘，得到的就是一张坏文件，
 *   而调用方看到的是一个**看起来合法**的 data URL ⇒ 静悄悄地产出假证据。
 *   现在 `toDataURL` 编的是**真 PNG**（本仓的 encodePngRgba，零新增依赖）。
 *
 * why 不复用 vendor/pixelfx/tools/lib/png.mjs：
 *   那是 **.mjs**（ESM），jest 的 moduleFileExtensions 不含 mjs ⇒ 测试里 import 不了；
 *   且它是 tools 目录的私有实现，不是仓内公共 API。本文件是 scripts/lib 下的
 *   **公共编码器**，node 侧画布与任何脚本都能用。
 *
 * 输入：宽 / 高 / RGBA8 像素（行优先，长度 = width × height × 4）。
 * 输出：PNG 文件字节（Buffer）。
 *
 * 禁止事项：
 *   1. 引入 npm 依赖 —— 本仓的测试零新增依赖是硬约束；
 *   2. 支持本仓用不到的格式（隔行 / 16bit / 调色板）—— 只写 RGBA8，别的直接报错。
 */

import { deflateSync } from 'node:zlib';

/** PNG 文件头（8 字节签名）。 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

/** CRC-32（PNG 段用）。 */
function crc32(buffer: Buffer): number {
  let c = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 255]! ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

/** 组一个 PNG 段（长度 + 类型 + 数据 + CRC）。 */
function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/**
 * 把 RGBA8 像素编成 PNG（色型 6 / 位深 8 / 非隔行 / 每行 filter 0）。
 *
 * @param width 宽（像素）。
 * @param height 高（像素）。
 * @param rgba RGBA8 像素（行优先，长度必须 = width × height × 4）。
 * @returns PNG 文件字节。
 */
export function encodePngRgba(
  width: number,
  height: number,
  rgba: Uint8Array | Uint8ClampedArray
): Buffer {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`[png] 尺寸非法：${width}×${height}`);
  }
  const stride = width * 4;
  const expected = stride * height;
  if (rgba.byteLength < expected) {
    throw new Error(`[png] 像素不足：需要 ${expected} 字节，实得 ${rgba.byteLength}`);
  }

  // 每行前置一个 filter 字节（0 = None；本仓只求正确，不追压缩率）。
  const raw = Buffer.alloc((stride + 1) * height);
  const source = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  for (let y = 0; y < height; y += 1) {
    const offset = y * (stride + 1);
    raw[offset] = 0;
    source.copy(raw, offset + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 6; // 色型 6 = RGBA
  ihdr[10] = 0; // 压缩方法
  ihdr[11] = 0; // 过滤方法
  ihdr[12] = 0; // 非隔行

  return Buffer.concat([
    PNG_SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
