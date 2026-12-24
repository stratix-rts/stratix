/**
 * 单测：**dsh 绕 mise shim 直启**（@since task_1798133227938_40）。
 *
 * ============ 这一单要钉死的事（2026-12-24 真机实证）============
 *   任务 worktree 的仓根 `.mise.toml` 钉着 `node = "23.11.1"` ⇒ 在该 cwd 下 `mise which node`
 *   给的是 23.11.1。而 PATH 上的 `dsh` 是 mise 的 **lazy shim**（`shims/dsh` → `/usr/bin/mise`）
 *   ⇒ **shim 按 cwd 自解析 node**，把 cwd 钉版那颗注进执行 env ⇒ 我们垫到 PATH 前面的候选
 *   （26.14.0）**被架空** ⇒ dsh 的入口（`lib/bin.js` 用 `import.meta.main` 当入口判据，
 *   node < 24 下恒 undefined ⇒ 入口段整段跳过）⇒ `dsh --version` **exit 0 且零输出**。
 *
 *   ⇒ 对策：**候选解析升级为「绕 shim 直启」** —— 不用 PATH 找 dsh，而是解析出 dsh 的
 *   **真实入口**（lib/bin.js），再用**候选 node 的绝对路径**直接 exec 它（不经 PATH 解析 ⇒
 *   架空不到我们；dsh 侧 argv 语义**一个字节都不变**）。
 *
 * ============ 覆盖的面 ============
 *   ① 入口解析 —— **shim 指向**腿（读 PATH 上 dsh 的 shim 脚本里 exec 的那个路径）；
 *   ② 入口解析 —— **包布局**腿（PATH 上没有脚本型 shim ⇒ 按 package.json 的 bin 字段找）；
 *   ③ **直启胜出**（本单的核心夹具）：cwd 钉版 node 架空候选 ⇒ 垫 PATH 那条腿必然全败，
 *      直启那条腿胜出 ⇒ binary = 那颗 node 的绝对路径、argv 头一位 = 入口、dsh 侧 argv 不变；
 *   ④ spawn_trace **增记解析方式（shim/直启）与最终 node 路径**；
 *   ⑤ 全候选失败（含直启腿）⇒ error 事件带**结构化死因**（既有语义，不许静默）；
 *   ⑥ **零回退**：shim 形态那一档（首探就过 / 垫 PATH 自愈）逐字不变。
 *
 * ============ 夹具说明（不碰真机）============
 *   假 shim 是 **aube-bin-shim v2 形态**（本机 mise 装的 dsh 就是这个形态）：
 *     `exec node "$basedir/../.mise/<pkg>@<ver>/node_modules/@deepseek-ai/dsh/lib/bin.js" "$@"`
 *   假 node 只是**含 node 的 bin 目录**（探针是注入的假探针 ⇒ 不执行它）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  createDshAdapter,
  type DshVersionProbe,
  type DshVersionProbeInput,
  type DshVersionProbeResult,
} from '../adapters/dsh';
import { resolveDshEntry } from '../dsh-entry';
import { createCliTransport } from '../runtime';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

/** dsh 自报版本（stdout 非空）⇒ 运行时可用。 */
const PROBE_OK: DshVersionProbeResult = {
  exitCode: 0,
  stdout: '0.3.0-rc.4\n',
  stderr: '',
  timedOut: false,
};
/** exit 0 且双路零输出 ⇒ dsh 入口整段跳过（node 运行时解析失效的那一档）。 */
const PROBE_SILENT: DshVersionProbeResult = {
  exitCode: 0,
  stdout: '',
  stderr: '',
  timedOut: false,
};

/** 假探针（记录每次调用的入参 ⇒ 可断言「探的是哪条腿」）。 */
function fakeProbe(
  decide: (input: DshVersionProbeInput) => DshVersionProbeResult,
): { readonly probe: DshVersionProbe; readonly calls: DshVersionProbeInput[] } {
  const calls: DshVersionProbeInput[] = [];
  const probe: DshVersionProbe = async (input) => {
    calls.push(input);
    return decide(input);
  };
  return { probe, calls };
}

/** 临时根目录（用例自持：不留残渣）。 */
function tempRoot(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-direct-${tag}-`));
}

/** 造一个「含 node 的 bin 目录」（探针只看目录里有没有 node，不执行它）。 */
function makeNodeBinDir(root: string, name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return fs.realpathSync(dir);
}

/**
 * 造一个**假 dsh 包**（package.json 的 bin 字段 + lib/bin.js）。
 * @param packageRoot 包根目录（= `<…>/node_modules/@deepseek-ai/dsh`）
 */
function makeFakeDshPackage(packageRoot: string): { readonly packageRoot: string; readonly entry: string } {
  fs.mkdirSync(path.join(packageRoot, 'lib'), { recursive: true });
  fs.writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({
      name: '@deepseek-ai/dsh',
      version: '0.0.0-fake',
      type: 'module',
      bin: { dsh: 'lib/bin.js' },
    }),
  );
  const entryFile = path.join(packageRoot, 'lib', 'bin.js');
  fs.writeFileSync(entryFile, '#!/usr/bin/env node\nconsole.log("fake dsh");\n', { mode: 0o755 });
  return { packageRoot, entry: fs.realpathSync(entryFile) };
}

/**
 * 造一个 **aube-bin-shim v2 形态**的假 shim（exec node "$basedir/<rel>"）。
 * @param binDir shim 所在目录（= `<…>/node_modules/.bin`）
 * @param relEntry 相对 binDir 的入口路径
 */
function makeFakeShim(binDir: string, relEntry: string): string {
  fs.mkdirSync(binDir, { recursive: true });
  const shimPath = path.join(binDir, 'dsh');
  fs.writeFileSync(
    shimPath,
    [
      '#!/bin/sh',
      '# aube-bin-shim v2 target=' + relEntry,
      'link="$0"',
      'hops=0',
      'basedir=$(dirname "$link")',
      'export NODE_PATH="$basedir/..:$basedir/../.mise/node_modules"',
      'if [ -x "$basedir/node" ]; then',
      '  exec "$basedir/node" "$basedir/' + relEntry + '" "$@"',
      'else',
      '  exec node "$basedir/' + relEntry + '" "$@"',
      'fi',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return fs.realpathSync(shimPath);
}

interface DirectLaunchFixture {
  /** 含 .mise.toml 的任务 worktree cwd（钉版 node 的那一份）。 */
  readonly worktree: string;
  /** PATH 上的假 shim 目录。 */
  readonly shimBinDir: string;
  /** dsh 真实入口（假）。 */
  readonly entry: string;
  /** 候选 node 的 bin 目录。 */
  readonly candidateBinDir: string;
  /** **空的** mise 数据目录（隔离本机真 mise ⇒ 用例不依赖真机布局）。 */
  readonly miseDataDir: string;
}

/**
 * 本单的核心夹具：**cwd 钉版 node 架空候选**。
 *
 *   - worktree cwd 里放 `.mise.toml`（node = "23.11.1"）⇒ 这就是 mise shim 按 cwd 自解析 node 的那一份；
 *   - PATH 上是**假 shim**（aube 形态）⇒ 垫 PATH 换 node 那条腿对它**无效**；
 *   - 候选 node 是另一份（当作 26.14.0 那颗）。
 */
function makeDirectLaunchFixture(tag: string): DirectLaunchFixture {
  const root = tempRoot(tag);
  // ① 任务 worktree cwd（含钉版 node 的 .mise.toml）。
  const worktree = path.join(root, 'worktree');
  fs.mkdirSync(worktree, { recursive: true });
  fs.writeFileSync(path.join(worktree, '.mise.toml'), '[tools]\nnode = "23.11.1"\n');
  // ② 假 shim + 假 dsh 包（本机 mise 的 aube 布局：.bin/dsh → .mise/<pkg>@<ver>/node_modules/<pkg>）。
  const installDir = path.join(root, 'install');
  const shimBinDir = path.join(installDir, 'node_modules', '.bin');
  const relEntry =
    '../.mise/@deepseek-ai+dsh@0.3.0-rc.4_fake/node_modules/@deepseek-ai/dsh/lib/bin.js';
  const { entry } = makeFakeDshPackage(
    path.join(
      installDir,
      'node_modules',
      '.mise',
      '@deepseek-ai+dsh@0.3.0-rc.4_fake',
      'node_modules',
      '@deepseek-ai',
      'dsh',
    ),
  );
  makeFakeShim(shimBinDir, relEntry);
  // ③ 候选 node（另一份 ⇒ 垫 PATH 时它本该胜出，但假 shim 架空它）。
  const candidateBinDir = makeNodeBinDir(root, 'candidate-node');
  // ④ 空的 mise 数据目录（隔离本机真 mise 的 installs 布局 ⇒ 用例不依赖真机布局）。
  const miseDataDir = path.join(root, 'empty-mise');
  fs.mkdirSync(miseDataDir, { recursive: true });
  return { worktree, shimBinDir, entry, candidateBinDir, miseDataDir };
}

/** 用例 env（PATH 指向夹具的假 shim + MISE_DATA_DIR 指向空目录 ⇒ 不碰本机真 mise）。 */
function fixtureEnv(fixture: DirectLaunchFixture): Record<string, string> {
  return { PATH: fixture.shimBinDir, MISE_DATA_DIR: fixture.miseDataDir };
}

describe('dsh 入口解析：① shim 指向腿', () => {
  test('PATH 上的 dsh 是脚本型 shim ⇒ 解析出它 exec 的那个真实入口', () => {
    const root = tempRoot('shim-leg');
    const binDir = path.join(root, 'node_modules', '.bin');
    const relEntry = '../.mise/@deepseek-ai+dsh@0.3.0-rc.4_fake/node_modules/@deepseek-ai/dsh/lib/bin.js';
    const { entry } = makeFakeDshPackage(
      path.join(
        root,
        'node_modules',
        '.mise',
        '@deepseek-ai+dsh@0.3.0-rc.4_fake',
        'node_modules',
        '@deepseek-ai',
        'dsh',
      ),
    );
    makeFakeShim(binDir, relEntry);

    const resolution = resolveDshEntry({ PATH: binDir });

    expect(resolution).not.toBeNull();
    expect(resolution?.entry).toBe(entry);
    expect(resolution?.source).toContain('PATH shim 脚本');
  });

  test('PATH 上没有可执行文件 ⇒ 解析不出入口（null，不编造）', () => {
    const root = tempRoot('no-dsh');
    // MISE_DATA_DIR 指向空目录 ⇒ mise installs 那条腿也找不到东西（用例不依赖本机真 dsh）。
    expect(resolveDshEntry({ PATH: root, MISE_DATA_DIR: path.join(root, 'empty-mise') })).toBeNull();
  });
});

describe('dsh 入口解析：② 包布局腿', () => {
  test('PATH 上的 dsh 不是脚本 ⇒ 按 package.json 的 bin 字段找包根', () => {
    const root = tempRoot('pkg-leg');
    const installDir = path.join(root, 'install');
    const binDir = path.join(installDir, 'node_modules', '.bin');
    fs.mkdirSync(binDir, { recursive: true });
    // 包直接落在 <install>/node_modules/@deepseek-ai/dsh（npm 的 .bin 布局）。
    const { entry } = makeFakeDshPackage(path.join(installDir, 'node_modules', '@deepseek-ai', 'dsh'));

    const resolution = resolveDshEntry({ PATH: binDir });

    expect(resolution).not.toBeNull();
    expect(resolution?.entry).toBe(entry);
    expect(resolution?.source).toContain('包布局');
  });
});

describe('dsh 直启：③ cwd 钉版 node 架空候选 ⇒ 直启胜出', () => {
  test('垫 PATH 那条腿全败（shim 按 cwd 架空候选）⇒ 直启腿胜出', async () => {
    const fixture = makeDirectLaunchFixture('direct-wins');
    const { probe, calls } = fakeProbe((input) =>
      // binary 是 'dsh' ⇒ 走 PATH 上的 shim（cwd 钉版 node ⇒ 静默）；
      // binary 是绝对路径的 node ⇒ 直启（不经 PATH 解析 ⇒ 正常）。
      input.binary === 'dsh' ? PROBE_SILENT : PROBE_OK,
    );
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });

    await adapter.prepare?.({ cwd: fixture.worktree, env: fixtureEnv(fixture) });

    // 探针确实是在**任务 worktree cwd** 下探的 ⇒ 假 shim 才有「按 cwd 钉版」这件事。
    expect(calls[0].cwd).toBe(fixture.worktree);
    // 垫 PATH 那条腿探过（binary 仍是 dsh）⇒ 它必然静默。
    expect(calls.some((call) => call.binary === 'dsh')).toBe(true);
    // 直启那条腿探过（binary = 候选 node 的绝对路径）。
    const directCall = calls.find((call) => call.binary !== 'dsh');
    expect(directCall).toBeDefined();
    expect(directCall?.binary).toBe(path.join(fixture.candidateBinDir, 'node'));
    expect(directCall?.args[0]).toBe(fixture.entry);

    // binary = 那颗 node 的**绝对路径**（不再是 'dsh' ⇒ shim 被绕开了）。
    expect(adapter.binary).toBe(path.join(fixture.candidateBinDir, 'node'));
    // argv：入口进头一位；**dsh 侧的 argv 语义逐字不变**。
    expect(adapter.buildArgs('回复 pong')).toEqual([
      fixture.entry,
      '--profile',
      'headless',
      '--json',
      '回复 pong',
    ]);
    expect(adapter.buildArgs('回复 pong').slice(1)).toEqual([
      '--profile',
      'headless',
      '--json',
      '回复 pong',
    ]);
  });

  test('直启真的落到 spawn 上（跑的是那颗 node + 那个入口）', async () => {
    const fixture = makeDirectLaunchFixture('direct-spawn');
    const { probe } = fakeProbe((input) => (input.binary === 'dsh' ? PROBE_SILENT : PROBE_OK));
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    await collect(transport.spawn('列目录', { cwd: fixture.worktree, env: fixtureEnv(fixture) }));

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].command).toBe(path.join(fixture.candidateBinDir, 'node'));
    expect(fake.calls[0].args[0]).toBe(fixture.entry);
    expect(fake.calls[0].args.slice(1)).toEqual(['--profile', 'headless', '--json', '列目录']);
  });

  test('describeSpawn 报出「直启 + 最终 node 路径」（不是 PATH 上第一颗）', async () => {
    const fixture = makeDirectLaunchFixture('direct-facts');
    const { probe } = fakeProbe((input) => (input.binary === 'dsh' ? PROBE_SILENT : PROBE_OK));
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });

    await adapter.prepare?.({ cwd: fixture.worktree, env: fixtureEnv(fixture) });

    expect(adapter.describeSpawn?.()).toEqual({
      nodeBin: fixture.candidateBinDir,
      launchMode: 'direct',
      nodePath: path.join(fixture.candidateBinDir, 'node'),
    });
  });
});

describe('dsh 直启：④ spawn_trace 增记解析方式与最终 node 路径', () => {
  test('直启轮 ⇒ spawn_trace 行带 launchMode=direct 与 nodePath=<绝对路径>', async () => {
    const fixture = makeDirectLaunchFixture('direct-trace');
    const { probe } = fakeProbe((input) => (input.binary === 'dsh' ? PROBE_SILENT : PROBE_OK));
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });
    const lines: string[] = [];
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, {
      factory: fake.factory,
      logger: (line) => lines.push(line),
    });

    await collect(transport.spawn('列目录', { cwd: fixture.worktree, env: fixtureEnv(fixture) }));

    const traces = lines.filter((line) => line.includes('spawn_trace'));
    expect(traces).toHaveLength(1);
    expect(traces[0]).toContain('launchMode=direct');
    expect(traces[0]).toContain(`nodePath=${path.join(fixture.candidateBinDir, 'node')}`);
  });

  test('shim 形态 ⇒ spawn_trace 行带 launchMode=shim（直启那档不误标）', async () => {
    const fixture = makeDirectLaunchFixture('shim-trace');
    const { probe } = fakeProbe(() => PROBE_OK);
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });
    const lines: string[] = [];
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, {
      factory: fake.factory,
      logger: (line) => lines.push(line),
    });

    await collect(transport.spawn('列目录', { cwd: fixture.worktree, env: fixtureEnv(fixture) }));

    const traces = lines.filter((line) => line.includes('spawn_trace'));
    expect(traces).toHaveLength(1);
    expect(traces[0]).toContain('launchMode=shim');
    expect(traces[0]).not.toContain('launchMode=direct');
  });
});

describe('dsh 直启：⑤ 全候选失败（含直启腿）⇒ 结构化死因', () => {
  test('垫 PATH 与直启两条腿都败 ⇒ error{spawn_failed} + 死因文案点名直启尝试', async () => {
    const fixture = makeDirectLaunchFixture('direct-allfail');
    const { probe } = fakeProbe(() => PROBE_SILENT);
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const events = await collect(
      transport.spawn('列目录', { cwd: fixture.worktree, env: fixtureEnv(fixture) }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'spawn_failed' });
    const message = (events[0] as { message: string }).message;
    expect(message).toContain('dsh 版本探针全败');
    expect(message).toContain('exit=0 且零输出');
    // 直启那条腿的失败也要在死因里（不许只说「垫 PATH 那一腿败了」）。
    expect(message).toContain('直启');
    expect(message).toContain(fixture.entry);
    // 绝不假成功：压根没起来。
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });

  test('入口解析不出来 ⇒ 死因里如实说「入口解析失败」（不编造路径）', async () => {
    const root = tempRoot('no-entry');
    const candidateBinDir = makeNodeBinDir(root, 'candidate');
    const { probe } = fakeProbe(() => PROBE_SILENT);
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [candidateBinDir],
      // 注入一个解析不出入口的假解析器（模拟「PATH 上既没有脚本 shim，包布局也找不到」）。
      resolveDshEntry: () => null,
    });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    expect(events[0]).toMatchObject({ type: 'error', code: 'spawn_failed' });
    expect((events[0] as { message: string }).message).toContain('入口解析失败');
  });
});

describe('dsh 直启：⑥ 零回退（shim 形态那一档逐字不变）', () => {
  test('首探就过 ⇒ 不走直启：binary 仍是 dsh、argv 不带入口', async () => {
    const fixture = makeDirectLaunchFixture('shim-nowrap');
    const { probe, calls } = fakeProbe(() => PROBE_OK);
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });

    await adapter.prepare?.({ cwd: fixture.worktree, env: { PATH: fixture.shimBinDir } });

    expect(calls).toHaveLength(1);
    expect(adapter.binary).toBe('dsh');
    expect(adapter.buildArgs('回复 pong')).toEqual(['--profile', 'headless', '--json', '回复 pong']);
    expect(adapter.describeSpawn?.()?.launchMode).toBe('shim');
  });

  test('垫 PATH 自愈那一档仍逐字不变（垫 PATH 的腿胜出 ⇒ 仍走 shim）', async () => {
    const fixture = makeDirectLaunchFixture('shim-heal');
    const { probe } = fakeProbe((input) =>
      (input.env.PATH ?? '').startsWith(fixture.candidateBinDir) ? PROBE_OK : PROBE_SILENT,
    );
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [fixture.candidateBinDir],
    });

    await adapter.prepare?.({ cwd: fixture.worktree, env: { PATH: fixture.shimBinDir } });

    expect(adapter.binary).toBe('dsh');
    expect(adapter.buildArgs('回复 pong')).toEqual(['--profile', 'headless', '--json', '回复 pong']);
    expect(adapter.describeSpawn?.()?.launchMode).toBe('shim');
  });
});
