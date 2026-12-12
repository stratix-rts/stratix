import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { prepareWorktreeIgnoredFiles } from '../services/task-workspace-lifecycle-node';

const temps: string[] = [];

async function tempDir(prefix: string): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}

async function makeTrees(options: {
  readonly engine?: boolean;
  readonly sourceModules?: boolean;
} = {}): Promise<{ readonly sourceRoot: string; readonly directory: string }> {
  const sourceRoot = await tempDir('stratix-engine-link-source-');
  const directory = await tempDir('stratix-engine-link-worktree-');
  if (options.sourceModules ?? true) {
    await fs.mkdir(path.join(sourceRoot, 'node_modules'));
    await fs.writeFile(path.join(sourceRoot, 'node_modules', 'marker.txt'), 'shared\n', 'utf8');
  }
  if (options.engine ?? true) {
    const enginePackage = path.join(directory, 'packages', 'task-engine');
    await fs.mkdir(enginePackage, { recursive: true });
    await fs.writeFile(path.join(enginePackage, 'package.json'), '{"name":"workspace-engine"}\n', 'utf8');
  }
  return { sourceRoot, directory };
}

function engineLink(directory: string): string {
  return path.join(directory, 'src', 'node_modules', '@stratix', 'task-engine');
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) =>
    fs.rm(directory, { recursive: true, force: true })
  ));
});

describe('prepareWorktreeIgnoredFiles 的 task-engine 解析软链', () => {
  it('创建相对软链，realpath 指向本 worktree 的引擎且保留根级依赖整链', async () => {
    const { sourceRoot, directory } = await makeTrees();

    await prepareWorktreeIgnoredFiles(sourceRoot, directory);

    const link = engineLink(directory);
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    await expect(fs.readlink(link)).resolves.toBe('../../../packages/task-engine');
    await expect(fs.realpath(link)).resolves.toBe(
      await fs.realpath(path.join(directory, 'packages', 'task-engine')),
    );
    await expect(fs.readFile(path.join(link, 'package.json'), 'utf8'))
      .resolves.toBe('{"name":"workspace-engine"}\n');
    expect((await fs.lstat(path.join(directory, 'node_modules'))).isSymbolicLink()).toBe(true);
    await expect(fs.readFile(path.join(directory, 'node_modules', 'marker.txt'), 'utf8'))
      .resolves.toBe('shared\n');
  });

  it('worktree 无 packages/task-engine 时不建链、不报错', async () => {
    const { sourceRoot, directory } = await makeTrees({ engine: false });

    await expect(prepareWorktreeIgnoredFiles(sourceRoot, directory)).resolves.toBeUndefined();

    await expect(fs.lstat(engineLink(directory))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await fs.lstat(path.join(directory, 'node_modules'))).isSymbolicLink()).toBe(true);
  });

  it('连跑两次保留同一条软链并重复复制 .worktreeinclude，结果一致', async () => {
    const { sourceRoot, directory } = await makeTrees();
    await fs.writeFile(path.join(sourceRoot, '.worktreeinclude'), '.env\n', 'utf8');
    await fs.writeFile(path.join(sourceRoot, '.env'), 'TOKEN=workspace\n', 'utf8');

    await prepareWorktreeIgnoredFiles(sourceRoot, directory);
    const first = await fs.lstat(engineLink(directory));
    const firstTarget = await fs.readlink(engineLink(directory));
    await prepareWorktreeIgnoredFiles(sourceRoot, directory);
    const second = await fs.lstat(engineLink(directory));

    expect(second.ino).toBe(first.ino);
    await expect(fs.readlink(engineLink(directory))).resolves.toBe(firstTarget);
    await expect(fs.readdir(path.dirname(engineLink(directory)))).resolves.toEqual(['task-engine']);
    await expect(fs.readFile(path.join(directory, '.env'), 'utf8')).resolves.toBe('TOKEN=workspace\n');
  });

  it('sourceRoot 无 node_modules 时仍不建根级整链，.worktreeinclude 复制不变', async () => {
    const { sourceRoot, directory } = await makeTrees({ engine: false, sourceModules: false });
    await fs.writeFile(path.join(sourceRoot, '.worktreeinclude'), 'config/local.txt\n', 'utf8');
    await fs.mkdir(path.join(sourceRoot, 'config'));
    await fs.writeFile(path.join(sourceRoot, 'config', 'local.txt'), 'included\n', 'utf8');

    await expect(prepareWorktreeIgnoredFiles(sourceRoot, directory)).resolves.toBeUndefined();

    await expect(fs.lstat(path.join(directory, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.readFile(path.join(directory, 'config', 'local.txt'), 'utf8'))
      .resolves.toBe('included\n');
  });
});
