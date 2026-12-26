/**
 * 单测：**dsh 第二层沙箱 `--add-dir` 接线**（@since task_1797964724440_7）。
 *
 * 事故背景（task_1797962440376_1 · extra_rw 发版验收单真机复发）：Stratix 侧沙箱层
 *   （node-process → bwrap）按 `SpawnOptions.extraWritableDirs` 给附加仓开了可写洞，但
 *   dsh runner **自带第二层文件沙箱**（dsh-sandbox-local → dsh-util-bwrap + sandbox-policy）
 *   按自己的 `additionalWritableRoots` 独立收口 —— 合同点名仓不在其中 ⇒ worker 在
 *   stratix-docs 里 mkdir 撞 EROFS、write 重试撞 `FS_SANDBOX_DENIED`（dsh 策略层拒绝），
 *   交付落不下，任务 failed（verification_failed）。
 *
 * 修法：dsh headless 的启动器旗标 `--add-dir <path>`（可重复；help 原文「allow an additional
 *   physical absolute directory under workspace-write」）经 dsh-headless 的 startup 服务解析进
 *   `additionalWritableRoots` ⇒ 本 adapter 把 `extraWritableDirs` 渲染成 N 对 `--add-dir <dir>`；
 *   过滤（checkExtraWritablePath + isDirectory）在 prepare —— 不存在/非目录的路径会让 dsh 的
 *   bwrap 抛 SandboxInvalidRootError **整单起不来**，按白名单「宁少给洞」口径剔掉。
 *
 * 覆盖四层（与 sandbox-extra-writable-paths.test.ts 的口径对齐）：
 *   ① 字段级：非法路径（相对 / `..` / `.git` / `/` / `/proc`）在 prepare 被滤掉 ⇒ 不给 `--add-dir`；
 *   ② 装配级：createDshAdapter + `extraWritableDirs`（模拟 runtime buildOptions 通路）⇒ argv 含对应对；
 *   ③ argv 级：N 个 dir ⇒ N 对，位置在 patch 层之后、`--json` 之前（启动器旗标区）；
 *   ④ 回归级：**不带字段 ⇒ argv 与本单之前逐字相同**（含 --patch 层 / --json / --session-id / prompt 顺序）。
 *
 * 边界：只用临时目录 —— **绝不写真检出、绝不写真实附加仓**。
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDshAdapter } from '../adapters/dsh';
import type { DshModelEndpoint } from '../dsh-endpoint';
import type { SpawnOptions } from '../transport';

/** 临时根落在真正的系统 `/tmp`（prepare 的 statSync 要打真盘）。 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, prefix));
  roots.push(dir);
  return dir;
}

/**
 * 跑 prepare 并拿回 runtime 会用的那份 options（`CliAdapter.prepare` 在类型上是可选的 ——
 * dsh adapter 实现了它；这里断言存在再调用，避免到处写非空断言）。
 */
async function prepared(adapter: ReturnType<typeof createDshAdapter>, options: SpawnOptions = {}): Promise<SpawnOptions> {
  expect(adapter.prepare).toBeDefined();
  return (await adapter.prepare?.(options)) ?? options;
}

afterEach(() => {
  for (const dir of roots.splice(0).reverse()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 最小合法端点（走 patch 层，供③的位置断言用）。 */
const ENDPOINT: DshModelEndpoint = {
  provider: 'stratix-newapi',
  api: 'openai-completions',
  baseURL: 'https://newapi.example.internal/v1',
  model: 'glm-5.3-flash',
  apiKeyEnv: 'STRATIX_NEWAPI_KEY',
};

describe('① 字段级：prepare 过滤非法路径 ⇒ 不给 --add-dir', () => {
  test('相对路径 / ".." / ".git" 段 / 根 / "/proc" 之下 ⇒ 全被滤掉，argv 不含 --add-dir', async () => {
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, {
      extraWritableDirs: [
        'home/hotjp/Work/stratix-world', // 相对路径
        '/home/hotjp/Work/../Work/stratix-world', // ".." 路径段
        '/home/hotjp/Work/stratix-world/.git', // ".git" 路径段
        '/', // 整根
        '/proc/self', // /proc 之下
      ],
    });
    const args = adapter.buildArgs('回复 pong', effective);
    expect(args).not.toContain('--add-dir');
    // 回归锚：全滤掉后 argv 与不带字段时逐字相同。
    expect(args).toEqual(createDshAdapter().buildArgs('回复 pong'));
  });

  test('不存在的路径 / 指向文件的路径 ⇒ 滤掉（dsh bwrap 对坏根抛 SandboxInvalidRootError 整单起不来）', async () => {
    const root = tempDir('dsh-add-dir-');
    const filePath = path.join(root, 'just-a-file');
    fs.writeFileSync(filePath, 'not a dir');
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, {
      extraWritableDirs: ['/nonexistent/stratix-nope-1797964724440_7', filePath],
    });
    expect(adapter.buildArgs('go', effective)).not.toContain('--add-dir');
  });

  test('重复条目逐条渲染（对重复根 dsh 侧 own 去重：startup 服务合并 requested roots）', async () => {
    const dir = tempDir('dsh-add-dir-');
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [`${dir}/`, dir] });
    const args = adapter.buildArgs('go', effective);
    // 尾斜杠两条会逐条渲染成两对 —— 重复根由 dsh 自己的 startup 服务合并
    // （dsh-headless lib/index.js 校验 requested roots ⊆ policy.additionalWritableRoots 时按
    // 归一根集合处理），adapter 不私自裁清单（与白名单面各管各的清单同口径）。
    expect(args.filter((arg) => arg === '--add-dir')).toHaveLength(2);
    // 每一条的值都落在归一后的目录上（尾斜杠被剥掉）。
    for (let i = args.indexOf('--add-dir') + 1; i < args.length; i += 2) {
      if (args[i - 1] !== '--add-dir') break;
      expect(args[i]).toBe(dir);
    }
  });
});

describe('② 装配级：runtime buildOptions 通路（createDshAdapter + extraWritableDirs）', () => {
  test('spawnOptions 带字段 ⇒ prepare 后 argv 含 N 对 `--add-dir <dir>`（runtime 传的是同一份）', async () => {
    const docs = tempDir('dsh-add-dir-docs-');
    const world = tempDir('dsh-add-dir-world-');
    const adapter = createDshAdapter();
    const spawnOptions = { extraWritableDirs: [docs, world] };
    // 模拟 runtime.ts 的真实顺序：prepare 返回 effective（extraWritableDirs 原样保留），
    // 随后 buildArgs 吃的就是这份 effective。
    const effective = await prepared(adapter, spawnOptions);
    const args = adapter.buildArgs('做活', effective);
    expect(args.filter((arg) => arg === '--add-dir')).toHaveLength(2);
    expect(args.indexOf('--add-dir') + 1 === args.indexOf(docs)
      || args.indexOf('--add-dir') + 1 === args.indexOf(world)).toBe(true);
    expect(args).toContain(docs);
    expect(args).toContain(world);
  });

  test('工厂配置不掺入：只有 spawnOptions.extraWritableDirs 才开口（工厂级泄漏 = 越权）', async () => {
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [tempDir('dsh-add-dir-only-')] });
    const withField = adapter.buildArgs('go', effective);
    expect(withField).toContain('--add-dir');
    // 另一个 adapter（同工厂配置形状、没跑过带字段的 prepare）必须一张白卷。
    expect(createDshAdapter().buildArgs('go', { extraWritableDirs: [] })).not.toContain('--add-dir');
  });
});

describe('③ argv 级：位置与形状', () => {
  test('N 个 dir ⇒ N 对 `--add-dir <dir>`，成对相邻且按输入顺序', async () => {
    const a = tempDir('dsh-add-dir-a-');
    const b = tempDir('dsh-add-dir-b-');
    const c = tempDir('dsh-add-dir-c-');
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [a, b, c] });
    const args = adapter.buildArgs('go', effective);
    const pairs: Readonly<readonly string[]>[] = [];
    for (let i = 0; i < args.length - 1; i += 1) {
      if (args[i] === '--add-dir') pairs.push(args.slice(i + 1, i + 2));
    }
    expect(pairs).toEqual([[a], [b], [c]]);
  });

  test('位置：在 patch 层之后、`--json` 之前（任务文本仍是最后一个位置参数）', async () => {
    const dir = tempDir('dsh-add-dir-pos-');
    const adapter = createDshAdapter({ dshModelEndpoint: ENDPOINT, dshPatchDir: dir });
    const effective = await prepared(adapter, { extraWritableDirs: [dir] });
    const args = adapter.buildArgs('做活', effective);
    expect(args.indexOf('--add-dir')).toBeGreaterThan(args.lastIndexOf('--patch'));
    expect(args.indexOf('--add-dir')).toBeLessThan(args.indexOf('--json'));
    expect(args[args.length - 1]).toBe('做活');
  });

  test('与 --session-id 同区共存：session-id 仍在 add-dir 之后、prompt 之前', async () => {
    const dir = tempDir('dsh-add-dir-sid-');
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [dir], sessionId: 'session-abc' });
    const args = adapter.buildArgs('继续', effective);
    expect(args.indexOf('--session-id')).toBeGreaterThan(args.indexOf('--add-dir'));
    expect(args[args.length - 1]).toBe('继续');
  });
});

describe('④ 回归级：不带字段 ⇒ argv 就是规范形态（附加根不插任何东西）', () => {
  test('缺省 spawnOptions：规范形态八段（`-y --package <包> dsh --profile headless --json <prompt>`）', async () => {
    const adapter = createDshAdapter();
    await prepared(adapter);
    expect(adapter.buildArgs('回复 pong')).toEqual([
      '-y',
      '--package',
      '@deepseek-ai/dsh',
      'dsh',
      '--profile',
      'headless',
      '--json',
      '回复 pong',
    ]);
  });

  test('带 sessionId：`--session-id` 形状与顺序逐字不变', async () => {
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, { sessionId: 'session-abc-123' });
    expect(adapter.buildArgs('继续', effective)).toEqual([
      '-y',
      '--package',
      '@deepseek-ai/dsh',
      'dsh',
      '--profile',
      'headless',
      '--json',
      '--session-id',
      'session-abc-123',
      '继续',
    ]);
  });

  test('空数组 / 全非法字段 ⇒ 与完全不带时逐字相同（过滤不产生残渣）', async () => {
    const bare = createDshAdapter().buildArgs('go');
    const empty = createDshAdapter();
    await prepared(empty, { extraWritableDirs: [] });
    const illegal = createDshAdapter();
    await prepared(illegal, { extraWritableDirs: ['relative/path', '/', '/proc/x'] });
    expect(empty.buildArgs('go')).toEqual(bare);
    expect(illegal.buildArgs('go')).toEqual(bare);
  });

  test('带 patch 层时同样逐字不变：`--patch <file>` 仍在 `--profile` 之后（无 add-dir 插入）', async () => {
    const patchDir = tempDir('dsh-add-dir-patch-');
    const expected = ['-y', '--package', '@deepseek-ai/dsh', 'dsh', '--profile', 'headless', '--patch', path.join(patchDir, 'model-endpoint.patch.yml'), '--json', 'go'];
    const adapter = createDshAdapter({ dshModelEndpoint: ENDPOINT, dshPatchDir: patchDir });
    await prepared(adapter);
    expect(adapter.buildArgs('go')).toEqual(expected);
  });
});

// ============================================================================
// ⑤ 链接 worktree 的 git 目录（task_1798293693153_11 · R4 · mission_35）
// ============================================================================

describe('⑤ 链接 worktree：点名的附加仓本身是 worktree ⇒ --add-dir 连带 gitdir + 公共 gitdir', () => {
  /** 造一个链接 worktree（`.git` 是文件，gitdir 落在主检出 `.git/worktrees/wt`）。 */
  function makeLinkedWorktree(prefix: string): { readonly repo: string; readonly worktree: string } {
    const repo = tempDir(prefix);
    const git = (args: readonly string[]): void => {
      const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf-8' });
      if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${result.stderr}`);
    };
    git(['init', '-q', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'base\n', 'utf8');
    git(['add', 'README.md']);
    git(['-c', 'user.email=probe@example.com', '-c', 'user.name=probe', 'commit', '-q', '-m', 'init']);
    const worktree = path.join(repo, 'worktrees', 'wt');
    git(['worktree', 'add', '-q', '-b', 'probe', worktree]);
    return { repo, worktree };
  }

  test('链接 worktree ⇒ 三对 --add-dir：worktree、gitdir、公共 gitdir（顺序紧跟点名目录）', async () => {
    const { repo, worktree } = makeLinkedWorktree('dsh-add-dir-wt-');
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [worktree] });
    const args = adapter.buildArgs('go', effective);
    const values: string[] = [];
    args.forEach((arg, index) => {
      if (arg === '--add-dir' && index + 1 < args.length) values.push(args[index + 1]);
    });
    expect(values).toEqual([
      worktree,
      path.join(repo, '.git', 'worktrees', 'wt'),
      path.join(repo, '.git'),
    ]);
  });

  test('普通仓（.git 是目录）⇒ 仍只有一对（零回归）；主检出本身不进 --add-dir', async () => {
    const repo = tempDir('dsh-add-dir-plain-');
    spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
    const adapter = createDshAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [repo] });
    const args = adapter.buildArgs('go', effective);
    expect(args.filter((arg) => arg === '--add-dir')).toHaveLength(1);
    expect(args).toContain(repo);
    expect(args).not.toContain(path.join(repo, '.git'));
  });
});
