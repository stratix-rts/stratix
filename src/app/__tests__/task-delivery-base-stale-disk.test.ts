import {
  BASE_STALE_FALLBACK_ROOT_ENV,
  DISK_PRECHECK_DEFAULT_SAFETY_MULTIPLIER,
  describeDiskShort,
  decideDiskPrecheck,
} from '../services/task-delivery-base-stale-disk';

/**
 * 契约测试：**基线漂移复核落点的磁盘预检判据与 ENOSPC 失败归类**（@since task_1797859118148_32）。
 *
 * 为什么纯注入（不真塞盘）：预检判据是纯函数（落点读数由 `statFreeKb` 注入），
 * 用假读数钉住四条判定路径 —— 不需要把真磁盘塞满（那会伤到这台机器）。
 *
 * 钉住的判定路径（与事故 task_1797854261305_14 对齐）：
 *   ① 缺省落点（tmpdir）装得下 ⇒ use-default（历史行为不变）；
 *  ②  缺省落点装不下、换盘落点装得下 ⇒ use-fallback（换持久盘）；
 *  ③  所有落点都装不下 ⇒ reject（明确拒绝 + 逐落点读数）；
 *  ④  读数探不到 ⇒ 不瞎拒（维持历史行为，失败由 worktree add 的 stderr 归类兜住）。
 */

describe('基线漂移复核落点的磁盘预检判据', () => {
  it('缺省落点装得下 ⇒ use-default（历史行为不变）', async () => {
    const decision = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp', '/var/tmp'],
      statFreeKb: async (root) => (root === '/tmp' ? 9999 : 1),
    });
    expect(decision).toEqual({ verdict: 'use-default', root: '/tmp', availableKb: 9999 });
  });

  it('缺省落点装不下、换盘落点装得下 ⇒ use-fallback，并带上缺省落点的余量对照', async () => {
    const decision = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp', '/mnt/persist'],
      statFreeKb: async (root) => (root === '/tmp' ? 100 : 5000),
    });
    expect(decision.verdict).toBe('use-fallback');
    if (decision.verdict === 'use-fallback') {
      expect(decision.root).toBe('/mnt/persist');
      expect(decision.availableKb).toBe(5000);
      expect(decision.defaultAvailableKb).toBe(100);
    }
  });

  it('所有落点都装不下 ⇒ reject，附逐落点读数', async () => {
    const decision = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp', '/mnt/persist'],
      statFreeKb: async () => 10,
    });
    expect(decision.verdict).toBe('reject');
    if (decision.verdict === 'reject') {
      expect(decision.requiredKb).toBe(1500); // 缺省安全倍率 1.5
      expect(decision.candidates).toEqual([
        { root: '/tmp', availableKb: 10 },
        { root: '/mnt/persist', availableKb: 10 },
      ]);
    }
  });

  it('安全倍率可配：requiredKb × multiplier 全都计入判定', async () => {
    const fits = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp'],
      safetyMultiplier: 2,
      statFreeKb: async () => 2000, // 2000 ≥ 1000×2 ⇒ 恰好装得下
    });
    expect(fits.verdict).toBe('use-default');
    const short = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp'],
      safetyMultiplier: 2,
      statFreeKb: async () => 1999, // 差 1KB ⇒ 判不足
    });
    expect(short.verdict).toBe('reject');
  });

  it('读数探不到的落点跳过换下一个；全都探不到 ⇒ 维持历史行为（不瞎拒）', async () => {
    const skipped = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp', '/mnt/persist'],
      statFreeKb: async (root) => (root === '/tmp' ? null : 5000),
    });
    expect(skipped.verdict).toBe('use-fallback');

    const allDark = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp'],
      statFreeKb: async () => null,
    });
    expect(allDark.verdict).toBe('use-default');
    if (allDark.verdict === 'use-default') expect(allDark.root).toBe('/tmp');

    // statFreeKb 抛错与返回 null 同罪（探测器自己的异常不该打死复核）。
    const throwing = await decideDiskPrecheck({
      requiredKb: 1000,
      roots: ['/tmp'],
      statFreeKb: async () => {
        throw new Error('df 炸了');
      },
    });
    expect(throwing.verdict).toBe('use-default');
  });

  it('缺省安全倍率常量是 1.5（报告引用同一常量，不复制第二份）', () => {
    expect(DISK_PRECHECK_DEFAULT_SAFETY_MULTIPLIER).toBe(1.5);
  });
});

describe('磁盘满失败的人话归类（ENOSPC 词表命中）', () => {
  const reading = {
    requiredKb: 3000,
    candidates: [
      { root: '/tmp', availableKb: 500 },
      { root: '/mnt/persist', availableKb: null },
    ],
  };

  it('命中 No space left on device ⇒ 人话（磁盘满 + 余量读数 + 建议清理对象）', () => {
    const line = describeDiskShort(
      'fatal: unable to write file scripts/foo.ts: No space left on device',
      reading,
    );
    expect(line).not.toBeNull();
    expect(line).toContain('磁盘满');
    expect(line).toContain('/tmp 可用 500KB');
    expect(line).toContain('/mnt/persist 可用 读不到');
    expect(line).toContain('建议清理对象');
    expect(line).toContain('约需 2.9MB');
  });

  it('命中 ENOSPC 与中文形态（设备上没有空间）也算磁盘满', () => {
    expect(describeDiskShort('写文件失败: ENOSPC', reading)).not.toBeNull();
    expect(describeDiskShort('fatal: 设备上没有空间', reading)).not.toBeNull();
  });

  it('清理线索提示的换盘环境变量名与实现读的是同一个名字（运维照人话配，配了就生效）', () => {
    const line = describeDiskShort('fatal: No space left on device', reading);
    expect(line).toContain(`${BASE_STALE_FALLBACK_ROOT_ENV}=<持久盘路径>`);
  });

  it('未命中词表 ⇒ null（不把别的失败误标成磁盘满）', () => {
    expect(describeDiskShort("fatal: not a git repository: '/x'", reading)).toBeNull();
    expect(describeDiskShort('', reading)).toBeNull();
  });
});
