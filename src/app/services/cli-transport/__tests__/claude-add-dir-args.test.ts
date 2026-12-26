/**
 * 单测：**CC 通道附加可写仓的工具权限面接线**（@since task_1798285010139_126）。
 *
 * 断链事实（本文件存在的理由）：合同的 `workspace.extraRwPaths`（→ SpawnOptions.extraWritableDirs）
 *   此前只走到两层 FS 沙箱与审计留痕（bwrap `--bind` 白名单 + G2 extra-repo-audit），**CC 的
 *   argv 从来没拿到** `--add-dir` ⇒ bwrap 给了文件系统洞、CC 自己的许可门仍把 working 目录
 *   之外的落点全拦（真机实证 task_1798277139428_99 §7.1：三次连报
 *   PERMISSION_CONFIRMATION_UNAVAILABLE，extra-rw 落点一个都写不了）。
 *
 * 修法（与 dsh 通道 task_1797964724440_7 同一范式）：prepare 过滤（唯一 IO 口子）、buildArgs
 *   纯渲染 N 对 `--add-dir <dir>`（claude help 原文 `--add-dir <directories...>  More directories
 *   Claude can access`，2.1.348 fixtures 实读 + 2.1.358 本机实采同文，可重复）。效果面真机证据：
 *   adapters/__fixtures__/task-1797914438765_3 的 claude 2.1.354 init 信封带
 *   `additional_directories` 字段（CC 认得这个概念，本接线只是把它从合同送到 argv）。
 *
 * 覆盖四层（与 dsh-add-dir-args.test.ts / sandbox-extra-writable-paths.test.ts 口径对齐）：
 *   ① 字段级：非法 / 不存在 / 非目录路径在 prepare 被滤掉 ⇒ 不给 `--add-dir`；
 *   ② 装配级：createClaudeAdapter + `extraWritableDirs`（模拟 runtime 通路）⇒ argv 含对应对；
 *   ③ argv 级：N 个 dir ⇒ N 对，位置在旗标区流尾、顺序与给定一致；
 *   ④ 回归级：**不带字段（undefined / 空数组 / 全被滤掉）⇒ argv 与接线前逐字相同**；
 *   ⑤ 两层联动：同一落点既进 bwrap bind 清单（第一层）又进 CC `--add-dir`（工具权限面）
 *      —— 断链修复的「两层都通」主断言（函数级；真 bwrap 冒烟在 sandbox-extra-writable-paths.test.ts）。
 *
 * 边界：只用临时目录 —— **绝不写真检出、绝不写真实附加仓**。
 */

import fs from 'fs';
import path from 'path';

import { createClaudeAdapter } from '../adapters/claude';
import { buildPidNamespaceInvocation } from '../pid-namespace-command';
import { buildSandboxWhitelist } from '../sandbox-whitelist';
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
 * claude adapter 实现了它；这里断言存在再调用，避免到处写非空断言）。
 */
async function prepared(
  adapter: ReturnType<typeof createClaudeAdapter>,
  options: SpawnOptions = {},
): Promise<SpawnOptions> {
  expect(adapter.prepare).toBeDefined();
  return (await adapter.prepare?.(options)) ?? options;
}

/** 成对的 `--add-dir` 值清单（flag 与值交替出现 ⇒ 隔一位取值）。 */
function addDirValues(args: readonly string[]): string[] {
  const values: string[] = [];
  args.forEach((arg, index) => {
    if (arg === '--add-dir' && index + 1 < args.length) values.push(args[index + 1]);
  });
  return values;
}

afterEach(() => {
  for (const dir of roots.splice(0).reverse()) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('① 字段级：prepare 过滤非法 / 不存在 / 非目录路径 ⇒ 不给 --add-dir', () => {
  test('相对路径 / ".." / ".git" 段 / 根 / "/proc" 之下 ⇒ 全被滤掉，argv 不含 --add-dir', async () => {
    const adapter = createClaudeAdapter();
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
    expect(args).toEqual(createClaudeAdapter().buildArgs('回复 pong'));
  });

  test('不存在的路径 / 指向文件的路径 ⇒ 滤掉（宁可少给一个洞，不让许可门收到坏根）', async () => {
    const root = tempDir('cc-add-dir-');
    const filePath = path.join(root, 'just-a-file');
    fs.writeFileSync(filePath, 'not a dir');
    const adapter = createClaudeAdapter();
    const effective = await prepared(adapter, {
      extraWritableDirs: ['/nonexistent/stratix-nope-1798285010139_126', filePath],
    });
    expect(adapter.buildArgs('go', effective)).not.toContain('--add-dir');
  });
});

describe('② 装配级：runtime 通路（createClaudeAdapter + extraWritableDirs）', () => {
  test('spawnOptions 带字段 ⇒ prepare 后 argv 含 N 对 `--add-dir <dir>`（runtime 传的是同一份）', async () => {
    const world = tempDir('cc-add-dir-world-');
    const docs = tempDir('cc-add-dir-docs-');
    const adapter = createClaudeAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [world, docs] });
    const args = adapter.buildArgs('go', effective);
    expect(addDirValues(args)).toEqual([world, docs]);
  });

  test('mcp-config 接线共存 ⇒ 两类旗标同屏（--add-dir 追加在流尾，不挤掉 --mcp-config）', async () => {
    const world = tempDir('cc-add-dir-mcp-');
    const adapter = createClaudeAdapter({
      claudeMcpClient: { serverName: 'stratix', command: 'node', args: ['server.js'] },
      claudeMcpConfigDir: tempDir('cc-add-dir-cfg-'),
    });
    const effective = await prepared(adapter, { extraWritableDirs: [world] });
    const args = adapter.buildArgs('go', effective);
    expect(args).toContain('--mcp-config');
    expect(addDirValues(args)).toEqual([world]);
    // --add-dir 的对出现在 --mcp-config 段之后（流尾追加 ⇒ 既有段一字不动）。
    expect(args.indexOf('--add-dir')).toBeGreaterThan(args.indexOf('--mcp-config'));
  });
});

describe('③ argv 级：N 个 dir ⇒ N 对，顺序与给定一致', () => {
  test('三条目录 ⇒ 三对旗标，逐条成对、顺序保持（不排序、不去重 —— 与白名单面各管各的清单同口径）', async () => {
    const a = tempDir('cc-add-dir-a-');
    const b = tempDir('cc-add-dir-b-');
    const c = tempDir('cc-add-dir-c-');
    const adapter = createClaudeAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [b, a, c] });
    const args = adapter.buildArgs('go', effective);
    expect(args.filter((arg) => arg === '--add-dir')).toHaveLength(3);
    expect(addDirValues(args)).toEqual([b, a, c]);
  });
});

describe('④ 回归级：不带字段 ⇒ argv 与接线前逐字相同', () => {
  const baseline = createClaudeAdapter().buildArgs('实现功能 X');

  test('undefined / 空数组 / 未过 prepare 直接 buildArgs ⇒ 三者彼此相同且等于基线', () => {
    const adapter = createClaudeAdapter();
    expect(adapter.buildArgs('实现功能 X')).toEqual(baseline);
    expect(adapter.buildArgs('实现功能 X', { extraWritableDirs: [] })).toEqual(baseline);
    // 未经 prepare 的 adapter 实例（闭包列表恒空）也逐字等于基线 —— 渲染只认过滤结果。
    expect(createClaudeAdapter().buildArgs('实现功能 X', { extraWritableDirs: ['/tmp'] })).toEqual(baseline);
  });

  test('prepare 给了 undefined / 空数组 ⇒ argv 逐字等于基线', async () => {
    const adapter = createClaudeAdapter();
    const undefinedCase = await prepared(adapter, {});
    expect(adapter.buildArgs('实现功能 X', undefinedCase)).toEqual(baseline);
    const emptyCase = await prepared(createClaudeAdapter(), { extraWritableDirs: [] });
    expect(createClaudeAdapter().buildArgs('实现功能 X', emptyCase)).toEqual(baseline);
  });
});

describe('⑤ 两层联动：同一落点既进 bwrap bind 清单又进 CC --add-dir', () => {
  test('extraWritableDirs ⇒ 白名单多一条可写洞 + CC argv 含同一路径的 --add-dir 对', async () => {
    const layout = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'cc-two-layer-'));
    roots.push(layout);
    const worktree = path.join(layout, 'task-workspaces', 't1', 'worktree');
    const dataDir = path.join(layout, 'task-workspaces', 't1', 'execution', 'data');
    const logDir = path.join(layout, 'task-workspaces', 't1', 'execution', 'logs');
    const world = path.join(layout, 'stratix-world');
    fs.mkdirSync(worktree, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(logDir, { recursive: true });
    fs.mkdirSync(world, { recursive: true });

    const base = {
      workspacePath: worktree,
      executionDirs: [dataDir, logDir],
      env: {},
      homeDir: tempDir('cc-two-layer-home-'),
    };
    const without = buildSandboxWhitelist(base);
    const withWorld = buildSandboxWhitelist({ ...base, extraWritableDirs: [world] });
    // 第一层：白名单只多一条，就在末尾（既有条目逐字不动）。
    expect(withWorld).toEqual([...without, world]);

    // 工具权限面：同一落点成对进 CC argv。
    const adapter = createClaudeAdapter();
    const effective = await prepared(adapter, { extraWritableDirs: [world] });
    expect(addDirValues(adapter.buildArgs('go', effective))).toEqual([world]);

    // bwrap argv 级联动：白名单清单里的 world 以 --bind <world> <world> 成对出现。
    const invocation = buildPidNamespaceInvocation('bash', ['-lc', 'true'], 'pid:[1]', {
      roRoot: true,
      writableDirs: withWorld,
    });
    const worldIndex = invocation.args.indexOf(world);
    expect(worldIndex).toBeGreaterThan(0);
    expect(invocation.args[worldIndex - 1]).toBe('--bind');
    expect(invocation.args[worldIndex + 1]).toBe(world);
  });
});
