/**
 * 文件职责：**mcode（minimax）通道的 node 两腿统一守卫**
 *   （@since task_1797724261162_19，2026-12-20）。
 *
 * ============ 为什么要有这个守卫（真机病灶）============
 *   minimax 的 spawn 命令是
 *     `mise exec node@26.14.0 -- npx -y -p @minimax-ai/code@0.8.3 mcode exec …`
 *   这条命令里**活着两颗 node**（实证见 reports/ops/preflight-probe-vs-exec-node.md §二
 *   与 reports/ops/minimax-node-legs-unified.md 的真机复核段）：
 *     - **mise 钉版腿**：mise exec 层解析的 node@26.14.0（ABI 147）；
 *     - **mcode bin 腿**：`mcode` 是 `#!/usr/bin/env node` shebang ⇒ 沿**子进程 PATH**
 *       逐目录扫描第一个 `node` ⇒ 本机解析到 openclaw 的 node-v24.22.1（ABI 137）。
 *   两腿共用同一份 npx 缓存里的 better-sqlite3 原生产物，而**单一 .node 不可能同时满足两个 ABI**
 *   ⇒ rebuild 一腿覆盖另一腿 ⇒ mcode 车道（试墨）自 12-19 起不可用
 *   （三次真机 spawn_failed：task_1797723486884_5 / _1797723693788_10 / _1797723753507_13）。
 *
 * ============ 守卫钉的五件事 ============
 *   ① **PATH 次序**：adapter 构造 spawn env 时，PATH **首位**必须是 mise 钉版腿的 node bin 目录；
 *      且 **MISE_ACTIVATE_AGGRESSIVE=1** 必须一起注入 —— mise 会改写子进程 PATH
 *      （真机实测：只垫 PATH 首位时，内层 PATH 与没垫时逐字节相同 ⇒ shebang 腿仍落外来 node）；
 *   ② **两腿解析同一颗 node**：用**生产同款**解析算法（native-preflight 的
 *      `resolveExecutableInPath` = `#!/usr/bin/env node` 的扫描口径）解 PATH 腿，
 *      与 mise 钉版腿（安装目录里的那颗 node）必须是**同一个绝对路径** ⇒ 同一版本 / 同一 ABI；
 *   ③ **不钉版本时零行为变更**（nodeVersion 为空 = 直接跑 npx = 只有一条腿 ⇒ PATH 逐字不动）；
 *   ④ **幂等**：PATH 首位已经是该 bin 目录 ⇒ 不重复垫；
 *   ⑤ **定位不到 mise 数据目录就抛**（不静默放行一个连「该钉哪」都不知道的 spawn）——
 *      文案要带可执行修复指引。
 *
 * 边界：本文件只造**临时目录里的假 node**（不 spawn 真进程、不碰真 mise 安装、不写任何真实数据）——
 *   真机两腿的版本 / ABI 实测在 reports/ops/minimax-node-legs-unified.md 的真机复核段。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';
import { createCliTransport } from '../runtime';
import { resolveExecutableInPath } from '../native-preflight';
import {
  createMinimaxAdapter,
  resolveMinimaxNodeBinDir,
  MISE_ACTIVATE_AGGRESSIVE_ENV_VAR,
  MINIMAX_NODE_VERSION,
} from '../adapters/minimax';

/** 本文件造过的临时根（afterEach 统一清）。 */
const roots: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  while (roots.length > 0) {
    const dir = roots.pop() as string;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 造一颗「假的 node」（可执行文件；内容不参与解析 —— 只测 PATH 解析口径）。
 * 返回它的绝对路径。
 */
function fakeNodeBinary(binDir: string): string {
  fs.mkdirSync(binDir, { recursive: true });
  const binary = path.join(binDir, 'node');
  fs.writeFileSync(binary, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  fs.chmodSync(binary, 0o755);
  return binary;
}

/** PATH 的第一段。 */
function firstPathSegment(pathValue: string): string {
  return pathValue.split(path.delimiter)[0] ?? '';
}

describe('minimax 通道：node 两腿统一（task_1797724261162_19）', () => {
  test('① spawn env 的 PATH 首位 = mise 钉版腿的 node bin 目录', async () => {
    const binDir = path.join(tempDir('stratix-pinned-node-'), 'bin');
    fakeNodeBinary(binDir);
    const fake = createFakeProcessFactory();
    const adapter = createMinimaxAdapter({ resolveNodeBinDir: () => binDir });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    await collect(transport.spawn('回复 pong'));

    const captured = fake.spawnOptions[0]?.env?.PATH;
    expect(typeof captured).toBe('string');
    expect(firstPathSegment(captured as string)).toBe(binDir);
    // 钉版腿的命令行逐字不变（改 env 不许动 argv）。
    expect(fake.calls[0]?.command).toBe('mise');
    expect(fake.calls[0]?.args[1]).toBe(`node@${MINIMAX_NODE_VERSION}`);
  });

  test('①附：mise 的内层 PATH 也要让 node 打头（MISE_ACTIVATE_AGGRESSIVE=1）', async () => {
    // why 这条也是钉子：mise 会**改写子进程 PATH**（把「自己管的 node 目录」摘掉再按自己的
    //   次序插回去）⇒ 光垫 PATH 首位不够，shebang 腿仍会落到更靠前的外来 node 上
    //   （真机实测见 reports/ops/minimax-node-legs-unified.md）。
    const binDir = path.join(tempDir('stratix-pinned-node-'), 'bin');
    fakeNodeBinary(binDir);
    const fake = createFakeProcessFactory();
    const adapter = createMinimaxAdapter({ resolveNodeBinDir: () => binDir });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    await collect(transport.spawn('回复 pong'));

    const env = fake.spawnOptions[0]?.env ?? {};
    expect(env[MISE_ACTIVATE_AGGRESSIVE_ENV_VAR]).toBe('1');
  });

  test('② 两腿解析同一颗 node：PATH 扫描腿 = mise 钉版腿（同绝对路径 ⇒ 同版本同 ABI）', async () => {
    const binDir = path.join(tempDir('stratix-pinned-node-'), 'bin');
    const nodeBinary = fakeNodeBinary(binDir);
    // 另造一颗「外来 node」（模拟本机 PATH 第 8 位的 openclaw node-v24.22.1）——
    //   放在 PATH 靠前位置 ⇒ 不钉版的话 shebang 腿就会解析到它（ABI 137）。
    const foreignBinDir = path.join(tempDir('stratix-foreign-node-'), 'bin');
    const foreignNode = fakeNodeBinary(foreignBinDir);

    const fake = createFakeProcessFactory();
    const adapter = createMinimaxAdapter({ resolveNodeBinDir: () => binDir });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    // 外来 node 在 PATH 前面 —— 钉版若失效，shebang 腿就会撞上它。
    await collect(
      transport.spawn('回复 pong', {
        env: { PATH: `${foreignBinDir}${path.delimiter}${process.env.PATH ?? ''}` },
      })
    );

    const capturedPath = fake.spawnOptions[0]?.env?.PATH as string;
    // 生产同款解析算法（= `#!/usr/bin/env node` 的扫描口径）。
    const pathLeg = resolveExecutableInPath('node', { PATH: capturedPath });
    expect(pathLeg).toBe(nodeBinary);
    expect(pathLeg).not.toBe(foreignNode);
    // mise 钉版腿 = 安装目录里的那颗 node（mise exec node@<版本> 用的就是它）。
    expect(nodeBinary).toBe(path.join(binDir, 'node'));
  });

  test('③ 不钉版本（nodeVersion 空）⇒ 只有一条腿 ⇒ PATH 逐字不动（既有行为零变更）', async () => {
    const inherited = '/usr/bin:/bin';
    const fake = createFakeProcessFactory();
    const adapter = createMinimaxAdapter({ nodeVersion: '' });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    await collect(transport.spawn('回复 pong', { env: { PATH: inherited } }));

    expect(fake.spawnOptions[0]?.env?.PATH).toBe(inherited);
    expect(fake.spawnOptions[0]?.env?.[MISE_ACTIVATE_AGGRESSIVE_ENV_VAR]).toBeUndefined();
    expect(fake.calls[0]?.command).toBe('npx');
  });

  test('④ PATH 首位已经是该 bin 目录 ⇒ 幂等（不重复垫）', async () => {
    const binDir = path.join(tempDir('stratix-pinned-node-'), 'bin');
    fakeNodeBinary(binDir);
    const fake = createFakeProcessFactory();
    const adapter = createMinimaxAdapter({ resolveNodeBinDir: () => binDir });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    await collect(transport.spawn('回复 pong', { env: { PATH: `${binDir}${path.delimiter}/usr/bin` } }));

    const captured = fake.spawnOptions[0]?.env?.PATH as string;
    expect(captured).toBe(`${binDir}${path.delimiter}/usr/bin`);
  });

  test('⑤ 定位不到 mise 数据目录 ⇒ prepare 抛可读原因（不静默放行）', async () => {
    // 真实解析口 + 一个空环境（三个定位变量都没有）⇒ 定位必然失败。
    const adapter = createMinimaxAdapter({
      resolveNodeBinDir: (version) => resolveMinimaxNodeBinDir(version, { env: {} }),
    });
    const fake = createFakeProcessFactory();
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const events = await collect(transport.spawn('回复 pong'));

    const failure = events.find((event) => event.type === 'error');
    expect(failure).toBeDefined();
    expect(failure).toMatchObject({ type: 'error', code: 'spawn_failed' });
    const message = failure && failure.type === 'error' ? failure.message : '';
    expect(message).toContain('node 两腿无法统一');
    // 可执行修复指引（在不在本机都得说清下一步）。
    expect(message).toContain('mise install node@26.14.0');
    // 进程压根没起来（假工厂没被调用）。
    expect(fake.calls).toHaveLength(0);
  });
});

describe('minimax 通道：mise 钉版腿的 node bin 目录解析（纯路径计算）', () => {
  test('MISE_DATA_DIR 优先', () => {
    expect(
      resolveMinimaxNodeBinDir('26.14.0', { env: { MISE_DATA_DIR: '/tmp/fake-mise' } })
    ).toBe('/tmp/fake-mise/installs/node/26.14.0/bin');
  });

  test('XDG_DATA_HOME 次之', () => {
    expect(resolveMinimaxNodeBinDir('26.14.0', { env: { XDG_DATA_HOME: '/tmp/xdg' } })).toBe(
      '/tmp/xdg/mise/installs/node/26.14.0/bin'
    );
  });

  test('HOME 兜底（mise 的默认数据目录布局）', () => {
    expect(resolveMinimaxNodeBinDir('26.14.0', { env: { HOME: '/tmp/home' } })).toBe(
      '/tmp/home/.local/share/mise/installs/node/26.14.0/bin'
    );
  });

  test('三个定位变量都没有 ⇒ 抛，且文案带修复指引', () => {
    expect(() => resolveMinimaxNodeBinDir('26.14.0', { env: {} })).toThrow(
      /mise install node@26\.14\.0/
    );
  });
});
