import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  prepareWorktreeIgnoredFiles,
  WORKTREE_NODE_MODULES_ABSENT_NOTICE,
  WORKTREE_NODE_MODULES_SYMLINK_NOTICE,
} from '../services/task-workspace-lifecycle-node';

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
    // name 带 @stratix/ 前缀：必需集合按 packages/*/package.json 的 name 字段动态推导
    // （同 scripts/start-gateway-verified.mjs 门⑤口径，@since task_1797579133238_3）。
    await fs.writeFile(path.join(enginePackage, 'package.json'), '{"name":"@stratix-rts/task-engine"}\n', 'utf8');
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
      .resolves.toBe('{"name":"@stratix-rts/task-engine"}\n');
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

  it('链已指向别处（主检出）⇒ 纠正回本 worktree 自己的引擎，别家包不受影响', async () => {
    const { sourceRoot, directory } = await makeTrees();
    const foreignPackage = await tempDir('stratix-engine-link-foreign-');
    await fs.writeFile(path.join(foreignPackage, 'package.json'), '{"name":"foreign-engine"}\n', 'utf8');
    await fs.mkdir(path.join(directory, 'src', 'node_modules', '@stratix'), { recursive: true });
    await fs.symlink(foreignPackage, engineLink(directory), 'dir');
    const logs: string[] = [];

    await prepareWorktreeIgnoredFiles(sourceRoot, directory, (line) => logs.push(line));

    await expect(fs.realpath(engineLink(directory))).resolves.toBe(
      await fs.realpath(path.join(directory, 'packages', 'task-engine')),
    );
    await expect(fs.readlink(engineLink(directory))).resolves.toBe('../../../packages/task-engine');
    // 纠正只摘链本身，不动它原来指向的目录。
    await expect(fs.readFile(path.join(foreignPackage, 'package.json'), 'utf8'))
      .resolves.toBe('{"name":"foreign-engine"}\n');
    expect(logs.some((line) => line.includes('已纠正') && line.includes('工作区自有引擎'))).toBe(true);
  });

  it('新工作区的 @stratix-rts/task-engine 解析落在本 worktree 包内（tsc/node 同口径）', async () => {
    const { sourceRoot, directory } = await makeTrees();

    await prepareWorktreeIgnoredFiles(sourceRoot, directory);

    // node/tsc 的 node_modules 解析：从 src/** 下的导入者出发逐级向上找 node_modules/@stratix-rts/task-engine。
    const resolved = require.resolve('@stratix-rts/task-engine/package.json', {
      paths: [path.join(directory, 'src')],
    });
    expect(resolved).toBe(path.join(directory, 'packages', 'task-engine', 'package.json'));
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

describe('prepareWorktreeIgnoredFiles 的 package-lock 软链闸', () => {
  it('两侧 lockfile 字节一致时建立软链并报告 symlink', async () => {
    const { sourceRoot, directory } = await makeTrees({ engine: false });
    await fs.writeFile(path.join(sourceRoot, 'package-lock.json'), '{"lockfileVersion":3}\n');
    await fs.writeFile(path.join(directory, 'package-lock.json'), '{"lockfileVersion":3}\n');
    const dependencies: string[] = [];
    const notices: string[] = [];

    await prepareWorktreeIgnoredFiles(sourceRoot, directory, () => undefined, (value, notice) => {
      dependencies.push(value);
      if (notice) notices.push(notice);
    });

    expect((await fs.lstat(path.join(directory, 'node_modules'))).isSymbolicLink()).toBe(true);
    expect(dependencies).toEqual(['symlink']);
    expect(notices).toEqual([WORKTREE_NODE_MODULES_SYMLINK_NOTICE]);
    expect(notices[0]).toContain('禁止在本工作区执行 npm ci、npm install');
    expect(notices[0]).toContain('隔离副本');
    expect(notices[0]).not.toContain('exempt_real');
  });

  it('lockfile 字节不一致时不建 node_modules，报告 exempt_real', async () => {
    const { sourceRoot, directory } = await makeTrees({ engine: false });
    await fs.writeFile(path.join(sourceRoot, 'package-lock.json'), '{"lockfileVersion":3}\n');
    await fs.writeFile(path.join(directory, 'package-lock.json'), '{"lockfileVersion":2}\n');
    const dependencies: string[] = [];
    const notices: string[] = [];
    const logs: string[] = [];

    await prepareWorktreeIgnoredFiles(sourceRoot, directory, (line) => logs.push(line), (value, notice) => {
      dependencies.push(value);
      if (notice) notices.push(notice);
    });

    await expect(fs.lstat(path.join(directory, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(dependencies).toEqual(['exempt_real']);
    expect(notices).toEqual([WORKTREE_NODE_MODULES_ABSENT_NOTICE]);
    expect(notices[0]).toContain('absent');
    expect(notices[0]).toContain('npm ci');
    expect(notices[0]).toContain('real_directory');
    expect(notices[0]).toContain('exempt_real');
    expect(notices[0]).not.toContain('依赖软链告知');
    expect(logs).toContain(`[task-workspace] ${notices[0]}`);
  });

  it('sourceRoot 缺 lockfile 时维持旧软链行为', async () => {
    const { sourceRoot, directory } = await makeTrees({ engine: false });
    await fs.writeFile(path.join(directory, 'package-lock.json'), '{"lockfileVersion":3}\n');
    const dependencies: string[] = [];

    await prepareWorktreeIgnoredFiles(sourceRoot, directory, () => undefined, (value) => dependencies.push(value));

    expect((await fs.lstat(path.join(directory, 'node_modules'))).isSymbolicLink()).toBe(true);
    expect(dependencies).toEqual(['symlink']);
  });

  it('目标 node_modules 已存在时保持原对象且不伪造软链登记', async () => {
    const { sourceRoot, directory } = await makeTrees({ engine: false });
    const target = path.join(directory, 'node_modules');
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'local.txt'), 'local\n');
    const before = await fs.lstat(target);
    const dependencies: string[] = [];

    await prepareWorktreeIgnoredFiles(sourceRoot, directory, () => undefined, (value) => dependencies.push(value));

    expect((await fs.lstat(target)).ino).toBe(before.ino);
    await expect(fs.readFile(path.join(target, 'local.txt'), 'utf8')).resolves.toBe('local\n');
    expect(dependencies).toEqual([]);
  });

  it('lockfile 读取失败按不一致处理、留日志且不中断准备', async () => {
    const { sourceRoot, directory } = await makeTrees({ engine: false });
    await fs.mkdir(path.join(sourceRoot, 'package-lock.json'));
    await fs.writeFile(path.join(directory, 'package-lock.json'), '{"lockfileVersion":3}\n');
    const logs: string[] = [];
    const dependencies: string[] = [];

    await expect(prepareWorktreeIgnoredFiles(
      sourceRoot,
      directory,
      (line) => logs.push(line),
      (value) => dependencies.push(value),
    )).resolves.toBeUndefined();

    expect(logs.some((line) => line.includes('读取失败，按不一致处理'))).toBe(true);
    expect(dependencies).toEqual(['exempt_real']);
    await expect(fs.lstat(path.join(directory, 'node_modules'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
