/**
 * 基线预检 tmpfs inode 余量探测 —— 纯判据 + 真读数（@since task_1798585993122_3 · mission_1798580513017_12）。
 * 钉住三件事：① short 只在「读到了且低于阈值」时下；② 读不到 / 文件系统不上报 ⇒ unknown 不拦；
 *    ③ 真实现对 os.tmpdir() 的读数与 df -i 同源（files / ffree 两列）。
 */
import fs from 'fs';
import os from 'os';
import {
  BASELINE_PREFLIGHT_MIN_FREE_INODES,
  describeTmpfsInodeShort,
  judgeTmpfsInodeHeadroom,
  readTmpfsInodeReading,
  TMPFS_INODE_SHORT_CODE,
  tmpfsInodeCleanupHint,
  type TmpfsInodeReading,
} from '../services/baseline-preflight-inode-headroom';

const reading = (freeInodes: number, totalInodes: number | null = 1_048_576): TmpfsInodeReading =>
  ({ root: '/tmp', freeInodes, totalInodes });

describe('judgeTmpfsInodeHeadroom · 阈值判据', () => {
  it('可用 inode 低于阈值 ⇒ short，带原读数', async () => {
    const verdict = await judgeTmpfsInodeHeadroom({
      root: '/tmp',
      statFreeInodes: async () => reading(5_532),
    });
    expect(verdict.verdict).toBe('short');
    expect(verdict).toMatchObject({ reading: { freeInodes: 5_532, totalInodes: 1_048_576 } });
  });

  it('可用 inode 恰等于阈值 ⇒ ok（判据是 < 不是 <=）', async () => {
    const verdict = await judgeTmpfsInodeHeadroom({
      root: '/tmp',
      statFreeInodes: async () => reading(BASELINE_PREFLIGHT_MIN_FREE_INODES),
    });
    expect(verdict.verdict).toBe('ok');
  });

  it('阈值可注入：minFreeInodes=100 时 99 short / 100 ok', async () => {
    await expect(judgeTmpfsInodeHeadroom({ root: '/tmp', minFreeInodes: 100, statFreeInodes: async () => reading(99) }))
      .resolves.toMatchObject({ verdict: 'short' });
    await expect(judgeTmpfsInodeHeadroom({ root: '/tmp', minFreeInodes: 100, statFreeInodes: async () => reading(100) }))
      .resolves.toMatchObject({ verdict: 'ok' });
  });

  it('探测返回 null ⇒ unknown（不拦），绝不因探测失败判 short', async () => {
    const verdict = await judgeTmpfsInodeHeadroom({ root: '/nonexistent', statFreeInodes: async () => null });
    expect(verdict.verdict).toBe('unknown');
    expect(verdict).toMatchObject({ cause: expect.stringContaining('/nonexistent') });
  });

  it('读数不是有限数（NaN）⇒ unknown', async () => {
    const verdict = await judgeTmpfsInodeHeadroom({
      root: '/tmp',
      statFreeInodes: async () => ({ root: '/tmp', freeInodes: Number.NaN, totalInodes: 1 }),
    });
    expect(verdict.verdict).toBe('unknown');
  });

  it('缺省阈值 = 20,000（SPEC 建议值），分类码固定', () => {
    expect(BASELINE_PREFLIGHT_MIN_FREE_INODES).toBe(20_000);
    expect(TMPFS_INODE_SHORT_CODE).toBe('tmpfs_inode_short');
  });
});

describe('readTmpfsInodeReading · 真读数', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('对 /tmp 真读：与 statfs 原值逐字对账（files=上限、ffree=可用），不上报 inode 总数的文件系统 ⇒ null', async () => {
    const raw = await fs.promises.statfs('/tmp');
    const real = await readTmpfsInodeReading('/tmp');
    if (raw.files <= 0) {
      // 文件系统不上报 inode 总数（实测：btrfs 子卷报 files=0）⇒ 读数不可信，必须 null。
      expect(real).toBeNull();
      return;
    }
    expect(real).toEqual({ root: '/tmp', freeInodes: raw.ffree, totalInodes: raw.files });
    expect(real!.freeInodes).toBeLessThanOrEqual(real!.totalInodes!);
  });

  it('os.tmpdir() 落在不上报 inode 总数的文件系统（本机 exec 环境 btrfs 实测 files=0）⇒ unknown 不拦', async () => {
    const raw = await fs.promises.statfs(os.tmpdir());
    if (raw.files > 0) return; // 该环境上报 inode 总数 ⇒ 本用例前提不成立，真读已由上一条覆盖
    await expect(readTmpfsInodeReading(os.tmpdir())).resolves.toBeNull();
    await expect(judgeTmpfsInodeHeadroom({ root: os.tmpdir() })).resolves.toMatchObject({
      verdict: 'unknown',
      cause: expect.stringContaining(os.tmpdir()),
    });
  });

  it('fs.statfs 抛错 ⇒ null（落点不存在 / 权限）', async () => {
    jest.spyOn(fs.promises, 'statfs').mockRejectedValue(new Error('EACCES'));
    await expect(readTmpfsInodeReading('/tmp')).resolves.toBeNull();
  });

  it('文件系统不上报 inode 总数（files=0）⇒ null，不拿 0 当真', async () => {
    jest.spyOn(fs.promises, 'statfs').mockResolvedValue({
      type: 0, bsize: 4096, blocks: 0, bfree: 0, bavail: 0, files: 0, ffree: 0,
    } as unknown as Awaited<ReturnType<typeof fs.promises.statfs>>);
    await expect(readTmpfsInodeReading('/tmp')).resolves.toBeNull();
  });

  it('ffree 照抄 statfs 读数（不换算、不加权）', async () => {
    jest.spyOn(fs.promises, 'statfs').mockResolvedValue({
      type: 0x1021994, bsize: 4096, blocks: 0, bfree: 0, bavail: 0, files: 1_048_576, ffree: 242_297,
    } as unknown as Awaited<ReturnType<typeof fs.promises.statfs>>);
    await expect(readTmpfsInodeReading('/tmp')).resolves.toEqual({
      root: '/tmp', freeInodes: 242_297, totalInodes: 1_048_576,
    });
  });
});

describe('人话与清理指引', () => {
  it('describeTmpfsInodeShort：哪里 / 剩多少 / 上限 / 阈值 / 为什么半途 ENOSPC', () => {
    const text = describeTmpfsInodeShort(reading(5_532), 20_000);
    expect(text).toContain('/tmp');
    expect(text).toContain('5,532');
    expect(text).toContain('1,048,576');
    expect(text).toContain('20,000');
    expect(text).toContain('ENOSPC');
    expect(describeTmpfsInodeShort(reading(1, null), 20_000)).toContain('总数未知');
  });

  it('tmpfsInodeCleanupHint：先 df -i 复核、只清确认归属的、不替人删', () => {
    const hint = tmpfsInodeCleanupHint(reading(1));
    expect(hint).toContain('df -i /tmp');
    expect(hint).toContain('归属不明的目录不要删');
    expect(hint).toContain('stratix-*');
  });
});
