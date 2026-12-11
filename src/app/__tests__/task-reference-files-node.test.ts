/**
 * 单测：**参考图（referenceFiles）派单前校验**的 node 侧实现 ——
 *   绝对路径 → realpath → 允许目录包含 → 普通文件 → 扩展名 → 单文件体积 → 合计体积。
 *
 * 输入：一份临时数据目录（dataDir）下的真文件 / 真软链 / 真大文件（稀疏）。
 * 输出：jest 断言（每条断言都对应一个拒收理由或一次放行）。
 * 禁止事项：
 *   1. 不打桩 fs —— 这层的全部价值就是「真的读盘判真伪」；
 *   2. 不用真实的 Stratix 数据目录 —— 只在临时目录里造夹具（不碰运行中实例的数据目录）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createNodeTaskReferenceFileProbe,
  REFERENCE_FILE_EXTENSIONS,
} from '../services/task-reference-files-node';
import {
  MAX_REFERENCE_FILES,
  MAX_REFERENCE_FILE_BYTES,
  MAX_REFERENCE_FILES_TOTAL_BYTES,
} from '../../stratix-gateway/mcp/tools/task';

let dataDir: string;

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-ref-'));
  fs.mkdirSync(path.join(dataDir, 'task-artifacts'));
  fs.mkdirSync(path.join(dataDir, 'textures'));
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/** 造一张「像图片」的文件（内容不校验魔数 —— 这一层只判扩展名）。 */
function writeImage(dir: string, name: string, bytes = 8): string {
  const target = path.join(dir, name);
  fs.writeFileSync(target, Buffer.alloc(bytes, 1));
  return target;
}

/** 造一个大文件（稀疏 —— stat 报真实大小，但不真占磁盘）。 */
function writeLarge(dir: string, name: string, bytes: number): string {
  const target = path.join(dir, name);
  fs.writeFileSync(target, '');
  fs.truncateSync(target, bytes);
  return target;
}

function probe() {
  return createNodeTaskReferenceFileProbe({
    dataDir,
    maxFileBytes: MAX_REFERENCE_FILE_BYTES,
    maxTotalBytes: MAX_REFERENCE_FILES_TOTAL_BYTES,
  }).probe;
}

describe('参考图校验（node）：放行合法路径', () => {
  it('允许目录里的现存图片放行，并回归一后的绝对路径（realpath 之后）', () => {
    const target = writeImage(path.join(dataDir, 'task-artifacts'), 'a.png');
    const result = probe()([target]);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.resolved).toEqual([fs.realpathSync(target)]);
  });

  it('两个允许目录都认（task-artifacts/ 与 textures/）', () => {
    const first = writeImage(path.join(dataDir, 'task-artifacts'), 'a.png');
    const second = writeImage(path.join(dataDir, 'textures'), 'b.webp');
    const result = probe()([first, second]);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error(result.reason);
    expect(result.resolved).toEqual([fs.realpathSync(first), fs.realpathSync(second)]);
  });

  it('四种扩展名都在白名单里', () => {
    expect([...REFERENCE_FILE_EXTENSIONS].sort()).toEqual(['.jpeg', '.jpg', '.png', '.webp']);
    const dir = path.join(dataDir, 'textures');
    const files = ['a.png', 'b.jpg', 'c.jpeg', 'd.webp'].map((name) => writeImage(dir, name));
    const result = probe()(files);
    expect(result.ok).toBe(true);
  });
});

describe('参考图校验（node）：非法一律整批拒', () => {
  it('相对路径 → 拒（绝对路径是唯一安全口径）', () => {
    const result = probe()(['task-artifacts/a.png']);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('绝对路径');
  });

  it('不存在的文件 → 拒', () => {
    const result = probe()([path.join(dataDir, 'task-artifacts', 'nope.png')]);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('不存在');
  });

  it('允许目录之外的文件 → 拒（不开放任意绝对路径）', () => {
    const outside = path.join(dataDir, 'outside.png');
    fs.writeFileSync(outside, Buffer.alloc(8, 1));
    const result = probe()([outside]);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('不在允许目录内');
  });

  it('软链逃逸（允许目录里指向目录外的软链）→ 拒', () => {
    const outside = path.join(dataDir, 'outside.png');
    fs.writeFileSync(outside, Buffer.alloc(8, 1));
    const link = path.join(dataDir, 'textures', 'link.png');
    fs.symlinkSync(outside, link);

    const result = probe()([link]);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('符号链接');
  });

  it('非图片扩展名 → 拒', () => {
    const target = writeImage(path.join(dataDir, 'textures'), 'note.txt');
    const result = probe()([target]);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('不是支持的图片格式');
  });

  it('允许目录里的子目录 → 拒（不是普通文件）', () => {
    const nested = path.join(dataDir, 'textures', 'sub');
    fs.mkdirSync(nested);
    const result = probe()([nested]);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('不是普通文件');
  });

  it('允许目录本身 → 拒（它不是文件）', () => {
    const result = probe()([path.join(dataDir, 'textures')]);
    expect(result.ok).toBe(false);
  });

  it('单文件超体积 → 拒', () => {
    const target = writeLarge(
      path.join(dataDir, 'textures'),
      'big.png',
      MAX_REFERENCE_FILE_BYTES + 1,
    );
    const result = probe()([target]);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('单文件体积上限');
  });

  it('合计超体积 → 拒（每张都在单文件上限内）', () => {
    const dir = path.join(dataDir, 'textures');
    // 每张都在单文件上限（10 MB）之内，但 6 张合计 54 MB > 合计上限（50 MB）。
    const per = 9 * 1024 * 1024;
    const files = Array.from({ length: 6 }, (_, i) => writeLarge(dir, `f${i}.png`, per));
    const result = probe()(files);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('合计体积超过上限');
  });

  it('空数组 → 拒', () => {
    const result = probe()([]);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('应当拒收');
    expect(result.reason).toContain('空数组');
  });

  it('一条不合法就整批拒（部分通过 = 调用方以为图都带上了）', () => {
    const good = writeImage(path.join(dataDir, 'textures'), 'good.png');
    const bad = writeImage(path.join(dataDir, 'textures'), 'bad.txt');
    const result = probe()([good, bad]);
    expect(result.ok).toBe(false);
  });
});

describe('参考图校验（node）：上限值是单一来源', () => {
  it('条数 / 单文件 / 合计三条上限与派单工具那份一致', () => {
    expect(MAX_REFERENCE_FILES).toBe(8);
    expect(MAX_REFERENCE_FILE_BYTES).toBe(10 * 1024 * 1024);
    expect(MAX_REFERENCE_FILES_TOTAL_BYTES).toBe(50 * 1024 * 1024);
  });

  it('合计上限严格小于 mcode 的硬上限（20 个 / 100 MB）—— 报错留给我们的守门，不留给 CLI', () => {
    expect(MAX_REFERENCE_FILES_TOTAL_BYTES).toBeLessThan(100 * 1024 * 1024);
  });
});
