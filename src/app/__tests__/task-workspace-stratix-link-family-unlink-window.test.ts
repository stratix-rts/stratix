/**
 * @stratix 软链族：**并发摘链窗口**下的收尾核对（@since task_1797974053482_23）。
 *
 * 守的是并发契约的后半截：
 * - 摘链与建链**不是原子的**（`placeRelativeLink` 先 unlink 再 symlink）⇒ 同伴供给在
 *   「自己核完」与「收尾核对」之间把链摘走，是真机上会发生的竞态；
 * - 旧实现的收尾核对是**裸 `fs.realpath`** ⇒ 读到 ENOENT 就抛「软链指向异常」，
 *   把**别人的摘链**算成自己的失败（实测把「并发供给不互踩」用例打成 2%~4% 的随机红）。
 *
 * 本套件把那个窗口**确定性地**造出来：核对那一刻读出「链不在」，
 * 断言供给**不抛**且末态仍是**相对链**指向本检出。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { ensureStratixLinkFamily } from '../services/task-workspace-stratix-links-node';

const temps: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

/** 一个最小检出：packages 下两个 @stratix/ 包。 */
async function makeCheckout(prefix: string): Promise<string> {
  const root = await tempDir(prefix);
  for (const shortName of ['task-engine', 'contracts']) {
    const packageDirectory = path.join(root, 'packages', shortName);
    await fs.mkdir(packageDirectory, { recursive: true });
    await fs.writeFile(
      path.join(packageDirectory, 'package.json'),
      `${JSON.stringify({ name: `@stratix/${shortName}`, version: '0.1.0' })}\n`,
      'utf8',
    );
  }
  return root;
}

function scopeLink(root: string, shortName: string): string {
  return path.join(root, 'node_modules', '@stratix', shortName);
}

/** 造一个 ENOENT（与 fs 的 errno 形状一致：调用方按 `code` 判「链不在」）。 */
function enoentError(target: string): NodeJS.ErrnoException {
  const error = new Error(`ENOENT: no such file or directory, realpath '${target}'`) as NodeJS.ErrnoException;
  error.code = 'ENOENT';
  error.errno = -2;
  error.syscall = 'realpath';
  error.path = target;
  return error;
}

type RealpathFn = (target: unknown, options?: unknown) => Promise<string>;

interface RealpathProbe {
  /** 撤掉探针（还原原始 realpath）。 */
  restore(): void;
  /** 实际读出「链不在」的次数（用来证明模拟确实生效，避免假绿）。 */
  misses(): number;
}

/**
 * 给某一条链的**实链核对**装一个探针：在指定次数上读出「链不在」（ENOENT）。
 *
 * why 需要探针：这个竞态窗口只有几毫秒宽，靠真并发去撞是概率性的（用例会随机红）；
 * 把「核对那一刻链正好被摘走」这一瞬间**确定性地**造出来，用例才是可复现的门禁。
 *
 * @param options.target            只对这条链生效（别的链照常核对）。
 * @param options.misses            最多连续读出多少次「链不在」。
 * @param options.afterFirstSuccess 是否**等这条链第一次核对成功之后**才开始读「链不在」
 *                                  （模拟「链刚被建好就被同伴摘走」；不设则从头就读）。
 */
function probeRealpath(options: {
  target: string;
  misses: number;
  afterFirstSuccess?: boolean;
}): RealpathProbe {
  const holder = fs as unknown as { realpath: RealpathFn };
  const original = holder.realpath;
  let budget = options.afterFirstSuccess ? 0 : options.misses;
  let successSeen = false;
  let missCount = 0;

  holder.realpath = async (target: unknown, realpathOptions?: unknown): Promise<string> => {
    if (target !== options.target) {
      return original.call(fs, target, realpathOptions);
    }
    if (budget > 0) {
      budget -= 1;
      missCount += 1;
      throw enoentError(String(target));
    }
    const resolved = await original.call(fs, target, realpathOptions);
    if (!successSeen) {
      successSeen = true;
      // 这条链第一次核对成功 ⇒ 之后进入「刚建好就被同伴摘走」的窗口。
      if (options.afterFirstSuccess) budget = options.misses;
    }
    return resolved;
  };

  return {
    restore: () => { holder.realpath = original; },
    misses: () => missCount,
  };
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })
  ));
});

describe('@stratix 软链族：并发摘链窗口下的收尾核对', () => {
  it('自愈路径：链刚被建好就被同伴摘走 ⇒ 收尾核对不抛，末态是相对链指向本检出', async () => {
    const root = await makeCheckout('stratix-family-unlink-heal-');
    const link = scopeLink(root, 'task-engine');
    await fs.mkdir(path.dirname(link), { recursive: true });
    // 坏链 ⇒ 供给必然走「摘链 + 建链」（并发窗口最大）。
    await fs.symlink('../../packages/gone-task-engine', link, 'dir');

    const probe = probeRealpath({ target: link, misses: 4, afterFirstSuccess: true });
    let report;
    try {
      report = await ensureStratixLinkFamily({
        scopeDir: path.join(root, 'node_modules', '@stratix'),
        packagesRoot: root,
        scopeLabel: '共享',
        linkNoun: '链',
      });
    } finally {
      probe.restore();
    }

    // 模拟确实生效（否则这条用例会因为「没造出窗口」而假绿）。
    expect(probe.misses()).toBeGreaterThan(0);

    const entry = report.entries.find((item) => item.shortName === 'task-engine');
    expect(entry?.action).toBe('healed');
    expect(entry?.target).toBe('../../packages/task-engine');
    expect(entry?.previous).toBe('../../packages/gone-task-engine');
    await expect(fs.readlink(link)).resolves.toBe('../../packages/task-engine');
    await expect(fs.realpath(link)).resolves.toBe(
      await fs.realpath(path.join(root, 'packages', 'task-engine')),
    );
  });

  it('新建路径：链刚被建好就被同伴摘走 ⇒ 收尾核对不抛，末态是相对链指向本检出', async () => {
    const root = await makeCheckout('stratix-family-unlink-create-');
    const link = scopeLink(root, 'task-engine');

    const probe = probeRealpath({ target: link, misses: 4, afterFirstSuccess: true });
    let report;
    try {
      report = await ensureStratixLinkFamily({
        scopeDir: path.join(root, 'node_modules', '@stratix'),
        packagesRoot: root,
        scopeLabel: '共享',
        linkNoun: '链',
      });
    } finally {
      probe.restore();
    }

    expect(probe.misses()).toBeGreaterThan(0);

    const entry = report.entries.find((item) => item.shortName === 'task-engine');
    expect(entry?.action).toBe('created');
    expect(entry?.target).toBe('../../packages/task-engine');
    await expect(fs.readlink(link)).resolves.toBe('../../packages/task-engine');
    await expect(fs.realpath(link)).resolves.toBe(
      await fs.realpath(path.join(root, 'packages', 'task-engine')),
    );
  });

  it('零变更核对：核对那一刻链被同伴摘走又放回 ⇒ 认得链仍在（kept），不触发自愈', async () => {
    const root = await makeCheckout('stratix-family-unlink-keep-');
    const link = scopeLink(root, 'task-engine');
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink('../../packages/task-engine', link, 'dir');
    const before = await fs.lstat(link);

    const probe = probeRealpath({ target: link, misses: 1 });
    let report;
    try {
      report = await ensureStratixLinkFamily({
        scopeDir: path.join(root, 'node_modules', '@stratix'),
        packagesRoot: root,
        scopeLabel: '共享',
        linkNoun: '链',
      });
    } finally {
      probe.restore();
    }

    expect(probe.misses()).toBeGreaterThan(0);

    const entry = report.entries.find((item) => item.shortName === 'task-engine');
    expect(entry?.action).toBe('kept');
    // 链没被重写（自愈会换 inode ⇒ 动作也会变成 healed）。
    expect((await fs.lstat(link)).ino).toBe(before.ino);
    await expect(fs.readlink(link)).resolves.toBe('../../packages/task-engine');
  });
});
