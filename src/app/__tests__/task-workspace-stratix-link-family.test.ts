/**
 * task worktree 的 @stratix 软链族供给（@since task_1797579133238_3）。
 *
 * 守的是四条口径：
 * ① 必需集合按 packages 下各包 package.json 的 name 字段动态推导（@stratix/ 前缀，同门⑤）；
 * ② 链一律**相对本检出**（根级 scope `../../packages/<目录>`；worktree src 级 `../../../packages/<目录>`）；
 * ③ 绝对链 / 坏链 / 指向别处的链在供给时**自愈**；
 * ④ 链位置上若是**实目录**则原样保留（不删别人的东西）。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { prepareWorktreeIgnoredFiles } from '../services/task-workspace-lifecycle-node';
import {
  ensureStratixLinkFamily,
  listStratixScopePackages,
} from '../services/task-workspace-stratix-links-node';

const temps: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

async function writePackage(root: string, directory: string, name: string): Promise<string> {
  const packageDirectory = path.join(root, 'packages', directory);
  await fs.mkdir(packageDirectory, { recursive: true });
  await fs.writeFile(
    path.join(packageDirectory, 'package.json'),
    `${JSON.stringify({ name, version: '0.1.0' })}\n`,
    'utf8',
  );
  return packageDirectory;
}

/** 一个最小检出：packages 下两个 @stratix/ 包 + 一个不带前缀的包。 */
async function makeCheckout(prefix: string): Promise<string> {
  const root = await tempDir(prefix);
  await writePackage(root, 'task-engine', '@stratix/task-engine');
  await writePackage(root, 'contracts', '@stratix/contracts');
  await writePackage(root, 'not-scoped', 'plain-helper');
  return root;
}

function scopeLink(root: string, scope: 'root' | 'src', shortName: string): string {
  const base = scope === 'root'
    ? path.join(root, 'node_modules', '@stratix')
    : path.join(root, 'src', 'node_modules', '@stratix');
  return path.join(base, shortName);
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })
  ));
});

describe('@stratix 软链族：必需集合动态推导', () => {
  it('只取 packages/*/package.json 里 @stratix/ 前缀的包，目录名与短名分别取各自出处', async () => {
    const root = await makeCheckout('stratix-family-derive-');

    const packages = await listStratixScopePackages(root);

    expect(packages.map((item) => item.name)).toEqual(['@stratix/contracts', '@stratix/task-engine']);
    expect(packages.map((item) => item.shortName)).toEqual(['contracts', 'task-engine']);
    expect(packages.map((item) => item.packageDir)).toEqual(['contracts', 'task-engine']);
  });

  it('后加的 @stratix/ 包下一次供给即装齐（集合不是写死的清单）', async () => {
    const root = await makeCheckout('stratix-family-dynamic-');
    await writePackage(root, 'extra', '@stratix/extra');

    await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      scopeLabel: '共享',
      linkNoun: '链',
    });

    await expect(fs.lstat(scopeLink(root, 'root', 'extra'))).resolves.toBeTruthy();
    await expect(fs.readlink(scopeLink(root, 'root', 'extra')))
      .resolves.toBe('../../packages/extra');
    // 不带前缀的包不进族
    await expect(fs.lstat(scopeLink(root, 'root', 'not-scoped'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('@stratix 软链族：相对链接形态', () => {
  it('共享检出侧建相对链（../../packages/<目录>），解析落回本检出', async () => {
    const root = await makeCheckout('stratix-family-relative-');

    await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      scopeLabel: '共享',
      linkNoun: '链',
    });

    for (const shortName of ['task-engine', 'contracts']) {
      const link = scopeLink(root, 'root', shortName);
      expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
      await expect(fs.readlink(link)).resolves.toBe(`../../packages/${shortName}`);
      await expect(fs.realpath(link)).resolves.toBe(
        await fs.realpath(path.join(root, 'packages', shortName)),
      );
    }
  });

  it('worktree 内建相对链（../../../packages/<目录>），解析落回 worktree 自己的包', async () => {
    const sourceRoot = await makeCheckout('stratix-family-worktree-source-');
    const directory = await makeCheckout('stratix-family-worktree-');
    await fs.mkdir(path.join(sourceRoot, 'node_modules'), { recursive: true });
    await fs.writeFile(path.join(sourceRoot, 'node_modules', 'marker.txt'), 'shared\n', 'utf8');

    await prepareWorktreeIgnoredFiles(sourceRoot, directory);

    for (const shortName of ['task-engine', 'contracts']) {
      const link = scopeLink(directory, 'src', shortName);
      expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
      await expect(fs.readlink(link)).resolves.toBe(`../../../packages/${shortName}`);
      await expect(fs.realpath(link)).resolves.toBe(
        await fs.realpath(path.join(directory, 'packages', shortName)),
      );
    }
    // worktree 内解析到的是 **worktree 自己**的包（不是共享检出的）。
    const resolved = require.resolve('@stratix/task-engine/package.json', {
      paths: [path.join(directory, 'src')],
    });
    expect(resolved).toBe(path.join(directory, 'packages', 'task-engine', 'package.json'));
  });
});

describe('@stratix 软链族：绝对链 / 坏链自愈', () => {
  it('绝对链重建为相对链（只摘链本身，不删它原来指向的目录）', async () => {
    const root = await makeCheckout('stratix-family-heal-absolute-');
    const foreign = await tempDir('stratix-family-heal-foreign-');
    await fs.writeFile(path.join(foreign, 'marker.txt'), 'foreign\n', 'utf8');
    await fs.mkdir(path.join(root, 'node_modules', '@stratix'), { recursive: true });
    await fs.symlink(foreign, scopeLink(root, 'root', 'task-engine'), 'dir');
    const logs: string[] = [];

    await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      logger: (line) => logs.push(line),
      scopeLabel: '共享',
      linkNoun: '链',
    });

    await expect(fs.readlink(scopeLink(root, 'root', 'task-engine')))
      .resolves.toBe('../../packages/task-engine');
    await expect(fs.realpath(scopeLink(root, 'root', 'task-engine'))).resolves.toBe(
      await fs.realpath(path.join(root, 'packages', 'task-engine')),
    );
    // 原来指向的目录不受影响（只摘链本身）
    await expect(fs.readFile(path.join(foreign, 'marker.txt'), 'utf8')).resolves.toBe('foreign\n');
    expect(logs.some((line) => line.includes('链已纠正') && line.includes(foreign))).toBe(true);
  });

  it('坏链（目标已删）重建为相对链', async () => {
    const root = await makeCheckout('stratix-family-heal-broken-');
    await fs.mkdir(path.join(root, 'node_modules', '@stratix'), { recursive: true });
    await fs.symlink('../../packages/removed-package', scopeLink(root, 'root', 'task-engine'), 'dir');

    await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      scopeLabel: '共享',
      linkNoun: '链',
    });

    await expect(fs.readlink(scopeLink(root, 'root', 'task-engine')))
      .resolves.toBe('../../packages/task-engine');
    await expect(fs.realpath(scopeLink(root, 'root', 'task-engine'))).resolves.toBe(
      await fs.realpath(path.join(root, 'packages', 'task-engine')),
    );
  });

  it('相对链指向别处（别的检出）⇒ 重建为指向本检出的相对链', async () => {
    const root = await makeCheckout('stratix-family-heal-foreign-relative-');
    const other = await makeCheckout('stratix-family-heal-other-');
    await fs.mkdir(path.join(root, 'node_modules', '@stratix'), { recursive: true });
    await fs.symlink(
      path.relative(
        path.join(root, 'node_modules', '@stratix'),
        path.join(other, 'packages', 'task-engine'),
      ),
      scopeLink(root, 'root', 'task-engine'),
      'dir',
    );

    await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      scopeLabel: '共享',
      linkNoun: '链',
    });

    await expect(fs.readlink(scopeLink(root, 'root', 'task-engine')))
      .resolves.toBe('../../packages/task-engine');
    await expect(fs.realpath(scopeLink(root, 'root', 'task-engine'))).resolves.toBe(
      await fs.realpath(path.join(root, 'packages', 'task-engine')),
    );
  });

  it('已是相对链且指向自家包 ⇒ 零变更（不重写、不记纠正日志）', async () => {
    const root = await makeCheckout('stratix-family-keep-');
    await fs.mkdir(path.join(root, 'node_modules', '@stratix'), { recursive: true });
    await fs.symlink('../../packages/task-engine', scopeLink(root, 'root', 'task-engine'), 'dir');
    const before = await fs.lstat(scopeLink(root, 'root', 'task-engine'));
    const logs: string[] = [];

    await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      logger: (line) => logs.push(line),
      scopeLabel: '共享',
      linkNoun: '链',
    });

    expect((await fs.lstat(scopeLink(root, 'root', 'task-engine'))).ino).toBe(before.ino);
    expect(logs.filter((line) => line.includes('链已纠正'))).toEqual([]);
  });
});

describe('@stratix 软链族：非链形态与检出外 scope', () => {
  it('链位置上若是实目录则原样保留（不删别人的实装）', async () => {
    const root = await makeCheckout('stratix-family-real-dir-');
    const realDirectory = path.join(root, 'node_modules', '@stratix', 'task-engine');
    await fs.mkdir(realDirectory, { recursive: true });
    await fs.writeFile(path.join(realDirectory, 'marker.txt'), 'local\n', 'utf8');

    const report = await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      scopeLabel: '共享',
      linkNoun: '链',
    });

    expect(report.entries.find((item) => item.shortName === 'task-engine')?.action).toBe('skipped');
    expect(report.entries.find((item) => item.shortName === 'task-engine')?.reason).toBe('real_directory');
    await expect(fs.readFile(path.join(realDirectory, 'marker.txt'), 'utf8')).resolves.toBe('local\n');
  });

  it('scope 落在本检出外（node_modules 本身是别家检出的软链）⇒ 跳过，不改别人的检出', async () => {
    const root = await makeCheckout('stratix-family-scope-outside-');
    const other = await makeCheckout('stratix-family-scope-other-');
    await fs.mkdir(path.join(other, 'node_modules'), { recursive: true });
    await fs.symlink(path.join(other, 'node_modules'), path.join(root, 'node_modules'), 'dir');
    const logs: string[] = [];

    const report = await ensureStratixLinkFamily({
      scopeDir: path.join(root, 'node_modules', '@stratix'),
      packagesRoot: root,
      logger: (line) => logs.push(line),
      scopeLabel: '共享',
      linkNoun: '链',
    });

    expect(report.entries.every((item) => item.action === 'skipped')).toBe(true);
    expect(report.entries.every((item) => item.reason === 'scope_outside_checkout')).toBe(true);
    expect(logs.some((line) => line.includes('落在本检出外'))).toBe(true);
    // 别人的检出里没有被写进任何链
    await expect(fs.lstat(path.join(other, 'node_modules', '@stratix'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});
