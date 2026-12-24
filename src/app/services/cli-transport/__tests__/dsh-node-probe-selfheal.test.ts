/**
 * 单测：**dsh local 运行器的 spawn 前版本探针 + node 运行时自愈**（@since task_1798078110915_12）。
 *
 * ============ 为什么要有这一层（真机事故链）============
 * 2026-12-24 实证（探针 task_1798058897080_1 秒死 exit=0 存活 80ms 零事件；本机对照已闭环）：
 *   PATH 上第一颗 node < 24 ⇒ dsh 的入口（lib/bin.js 用 `import.meta.main` 当入口）**整段跳过**
 *   ⇒ `dsh --version` **exit 0 且零输出** ⇒ 真跑那一轮秒死、零事件、零 message。
 * 本单的对策：**spawn 之前先探一次版本**；探到「exit 0 且零输出」就按候选序换 node 重探，
 *   取首个通过者 spawn（argv 一个字节都不动）；全候选失败 ⇒ error 事件带结构化死因（不许静默）。
 *
 * ============ 覆盖四分支（派单点名的回归面）============
 *   ① 首探通过      —— 现行 PATH spawn 不变（env 里没有 PATH 键）；
 *   ② 静默自愈      —— 首探 exit 0 零输出 ⇒ 换候选 node 重探 ⇒ 通过者垫到 PATH 最前（落到真 spawn 上）；
 *   ③ 全败          —— prepare 抛错 ⇒ runtime 产 error{code:'spawn_failed'} + 结构化死因（压根没起来）；
 *   ④ 既有行为零回退 —— npx 形态压根不探（探针零调用）+ argv 与既有断言逐字相同。
 *
 * 探针是**注入的假探针**（不真跑 dsh）；node 候选目录是临时目录里造的「含 node 的 bin 目录」
 *   （探针只看目录里有没有 node，不执行它）⇒ 单测不碰真机、不依赖本机 mise 布局。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  classifyVersionProbe,
  createDshAdapter,
  resolveNodeBinDir,
  resolveNodeCandidateSpecs,
  DSH_NODE_BIN_ENV_VAR,
  type DshVersionProbe,
  type DshVersionProbeInput,
  type DshVersionProbeResult,
} from '../adapters/dsh';
import { createCliTransport } from '../runtime';
import { collect, createFakeProcessFactory } from '../../../__tests__/helpers/fake-process';

// —— 探针结论的三个固定形状（真机实测形状）——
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
/** 非 0 退出 + stderr ⇒ dsh 自己有话要说（不是「静默」那一档）。 */
const PROBE_BROKEN: DshVersionProbeResult = {
  exitCode: 1,
  stdout: '',
  stderr: 'dsh: MISSING_CREDENTIAL: no API key\n',
  timedOut: false,
};

/** 假探针（记录每次调用的入参 ⇒ 可断言「探了几次」「探的是哪份 PATH」）。 */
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

/** 造一个「含 node 的 bin 目录」（探针只看目录里有没有 node，不执行它）。 */
function makeNodeBinDir(root: string, name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return fs.realpathSync(dir);
}

/** 临时根目录（用例自持：不留残渣）。 */
function tempRoot(tag: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dsh-probe-${tag}-`));
}

describe('dsh 版本探针：结论三态判定（纯函数）', () => {
  test('stdout 非空 ⇒ ok（运行时可用）', () => {
    expect(classifyVersionProbe(PROBE_OK)).toBe('ok');
  });

  test('exit 0 且双路零输出 ⇒ silent（要换 node 那一档）', () => {
    expect(classifyVersionProbe(PROBE_SILENT)).toBe('silent');
  });

  test('非 0 退出 / 超时 / 压根没起来 ⇒ broken（不是静默那一档）', () => {
    expect(classifyVersionProbe(PROBE_BROKEN)).toBe('broken');
    expect(classifyVersionProbe({ exitCode: 0, stdout: '', stderr: '', timedOut: true })).toBe('broken');
    expect(
      classifyVersionProbe({ exitCode: null, stdout: '', stderr: '', timedOut: false, launchError: 'ENOENT' }),
    ).toBe('broken');
  });

  test('exit 0 但只有 stderr ⇒ broken（dsh 自己有话说 ⇒ 换 node 治不好）', () => {
    expect(
      classifyVersionProbe({ exitCode: 0, stdout: '', stderr: 'dsh: boom\n', timedOut: false }),
    ).toBe('broken');
  });
});

describe('dsh 版本探针：候选序与候选解析', () => {
  test('缺省候选序：显式钉排第一，其后 mise latest / global', () => {
    const specs = resolveNodeCandidateSpecs({ MISE_DATA_DIR: '/tmp/mise-root' }, '/opt/node/bin');
    expect(specs.map((spec) => spec.label)).toEqual([
      `显式钉 ${DSH_NODE_BIN_ENV_VAR}`,
      'mise installs/node/latest',
      'mise installs/node/global',
    ]);
    expect(specs[0].spec).toBe('/opt/node/bin');
    expect(specs[1].spec).toBe(path.join('/tmp/mise-root', 'installs', 'node', 'latest'));
    expect(specs[2].spec).toBe(path.join('/tmp/mise-root', 'installs', 'node', 'global'));
  });

  test('没钉 ⇒ 候选序只有 mise latest / global', () => {
    const specs = resolveNodeCandidateSpecs({ MISE_DATA_DIR: '/tmp/mise-root' });
    expect(specs.map((spec) => spec.label)).toEqual([
      'mise installs/node/latest',
      'mise installs/node/global',
    ]);
  });

  test('取值解析：bin 目录 / 版本目录 / 可执行文件都认，取值不在位 ⇒ null（不编造）', () => {
    const root = tempRoot('resolve');
    const binDir = makeNodeBinDir(root, 'bin');
    const versionDir = path.join(root, '26.14.0');
    fs.mkdirSync(path.join(versionDir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(versionDir, 'bin', 'node'), '', { mode: 0o755 });
    expect(resolveNodeBinDir(binDir)).toBe(binDir);
    expect(resolveNodeBinDir(versionDir)).toBe(fs.realpathSync(path.join(versionDir, 'bin')));
    expect(resolveNodeBinDir(path.join(binDir, 'node'))).toBe(binDir);
    expect(resolveNodeBinDir(path.join(root, 'nope'))).toBeNull();
  });
});

describe('dsh local 运行器：① 首探通过 ⇒ 现行 PATH spawn 不变', () => {
  test('探针只探一次（dsh --version），env 里没有 PATH 键，argv 逐字不变', async () => {
    const { probe, calls } = fakeProbe(() => PROBE_OK);
    const adapter = createDshAdapter({ dshRunner: 'local', probeVersion: probe });

    const effective = await adapter.prepare?.({});

    expect(calls).toHaveLength(1);
    expect(calls[0].binary).toBe('dsh');
    expect(calls[0].args).toEqual(['--version']);
    // 现行 PATH 不变：prepare 不往 env 里塞 PATH（env 整体为空 ⇒ 原样返回）。
    expect(effective?.env?.PATH).toBeUndefined();
    expect(adapter.buildArgs('回复 pong')).toEqual(['--profile', 'headless', '--json', '回复 pong']);
  });

  test('探针失败（非静默那一档）⇒ 按实况放行：不换 node、不抛错', async () => {
    const { probe, calls } = fakeProbe(() => PROBE_BROKEN);
    const adapter = createDshAdapter({ dshRunner: 'local', probeVersion: probe });

    const effective = await adapter.prepare?.({});

    expect(calls).toHaveLength(1);
    expect(effective?.env?.PATH).toBeUndefined();
  });
});

describe('dsh local 运行器：② 静默自愈 ⇒ 换 node 重探，通过者垫到 PATH 最前', () => {
  test('首探 exit 0 零输出 ⇒ 逐候选重探 ⇒ 首个通过者上 PATH 最前（落到真正的 spawn 上）', async () => {
    const root = tempRoot('heal');
    const goodDir = makeNodeBinDir(root, 'good');
    const { probe, calls } = fakeProbe((input) =>
      (input.env.PATH ?? '').startsWith(goodDir) ? PROBE_OK : PROBE_SILENT,
    );
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [goodDir],
    });

    const effective = await adapter.prepare?.({ env: { FOO: 'bar' } });

    // 首探（现行 PATH）+ 一次重探（候选 node）= 两次。
    expect(calls).toHaveLength(2);
    expect(calls[0].env.PATH ?? '').not.toContain(goodDir);
    expect(calls[1].env.PATH?.startsWith(goodDir)).toBe(true);
    // 自愈落到真 spawn 的 env 上（不是只停在探针里）。
    expect(effective?.env?.PATH?.startsWith(goodDir)).toBe(true);
    expect(effective?.env?.FOO).toBe('bar');
    // argv 语义不变（自愈只换 PATH 里的 node）。
    expect(adapter.buildArgs('回复 pong')).toEqual(['--profile', 'headless', '--json', '回复 pong']);
  });

  test('候选序：第一个通过的候选胜出（后面的候选不再探）', async () => {
    const root = tempRoot('order');
    const first = makeNodeBinDir(root, 'first');
    const second = makeNodeBinDir(root, 'second');
    const { probe, calls } = fakeProbe((input) =>
      (input.env.PATH ?? '').startsWith(second) ? PROBE_OK : PROBE_SILENT,
    );
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [first, second],
    });

    const effective = await adapter.prepare?.({});

    // 首探 + first + second = 三次；first 静默、second 通过 ⇒ 停在 second。
    expect(calls).toHaveLength(3);
    expect(effective?.env?.PATH?.startsWith(second)).toBe(true);
  });

  test('自愈经真传输层落到子进程：spawn 拿到的 PATH 就是那颗 node', async () => {
    const root = tempRoot('e2e');
    const goodDir = makeNodeBinDir(root, 'good');
    const { probe } = fakeProbe((input) =>
      (input.env.PATH ?? '').startsWith(goodDir) ? PROBE_OK : PROBE_SILENT,
    );
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [goodDir],
    });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    await collect(transport.spawn('列目录'));

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].command).toBe('dsh');
    expect(fake.calls[0].args).toEqual(['--profile', 'headless', '--json', '列目录']);
    expect(fake.spawnOptions[0].env?.PATH?.startsWith(goodDir)).toBe(true);
  });
});

describe('dsh local 运行器：③ 全候选失败 ⇒ error 事件带结构化死因（不许静默）', () => {
  test('prepare 抛错 ⇒ runtime 产 error{spawn_failed} + 死因文案（点名 exit 0 零输出与各候选）', async () => {
    const root = tempRoot('allfail');
    const badDir = makeNodeBinDir(root, 'bad');
    const { probe } = fakeProbe(() => PROBE_SILENT);
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [badDir],
    });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'spawn_failed' });
    const message = (events[0] as { message: string }).message;
    expect(message).toContain('dsh 版本探针全败');
    expect(message).toContain('exit=0 且零输出');
    expect(message).toContain(badDir);
    // 绝��假成功：没有 done，进程压根没起来。
    expect(events.some((event) => event.type === 'done')).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });

  test('死因两件套都在事件面上：结构化类别（deathChain cat=spawn_failed）+ 人话死因（message）', async () => {
    const root = tempRoot('chain');
    const badDir = makeNodeBinDir(root, 'bad');
    const { probe } = fakeProbe(() => PROBE_SILENT);
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [badDir],
    });
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, { factory: fake.factory });

    const events = await collect(transport.spawn('列目录'));

    // 结构化那一半：死亡来源链里「压根没起来」这一档（cat=spawn_failed）。
    const deathChain = (events[0] as { deathChain?: unknown }).deathChain;
    expect(deathChain).toBeDefined();
    expect(String(deathChain)).toContain('"cat":"spawn_failed"');
    // 人话那一半：为什么没起来（探针全败 + 各候选逐条）。
    expect((events[0] as { message: string }).message).toContain('dsh 版本探针全败');
  });
});

describe('dsh local 运行器：④ 既有行为零回退', () => {
  test('npx 形态：压根不探（探针零调用）+ argv 与既有断言逐字相同', async () => {
    const { probe, calls } = fakeProbe(() => PROBE_OK);
    const adapter = createDshAdapter({ probeVersion: probe });

    const effective = await adapter.prepare?.({});

    expect(calls).toHaveLength(0);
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
    expect(effective?.env).toBeUndefined();
  });

  test('local 形态 argv 与 npx 形态各自逐字不变（自愈不碰 argv）', async () => {
    const root = tempRoot('argv');
    const goodDir = makeNodeBinDir(root, 'good');
    const { probe } = fakeProbe((input) =>
      (input.env.PATH ?? '').startsWith(goodDir) ? PROBE_OK : PROBE_SILENT,
    );
    const baseline = createDshAdapter({ dshRunner: 'local' }).buildArgs('回复 pong');
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [goodDir],
    });

    await adapter.prepare?.({});

    expect(adapter.buildArgs('回复 pong')).toEqual(baseline);
    expect(baseline).toEqual(['--profile', 'headless', '--json', '回复 pong']);
  });
});

describe('dsh local 运行器：nodeBin 留痕（canonical 的 spawn_trace 行）', () => {
  test('自愈后的死亡轮 ⇒ spawn_trace 行带上 nodeBin=<bin 目录>', async () => {
    const root = tempRoot('trace');
    const goodDir = makeNodeBinDir(root, 'good');
    const { probe } = fakeProbe((input) =>
      (input.env.PATH ?? '').startsWith(goodDir) ? PROBE_OK : PROBE_SILENT,
    );
    const adapter = createDshAdapter({
      dshRunner: 'local',
      probeVersion: probe,
      nodeBinCandidates: [goodDir],
    });
    const lines: string[] = [];
    // 零 stdout + exit 0 ⇒ 「一个运行事件都没产出」那一档 ⇒ runtime 打一行 spawn_trace。
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(adapter, {
      factory: fake.factory,
      logger: (line) => lines.push(line),
    });

    await collect(transport.spawn('列目录'));

    const traces = lines.filter((line) => line.includes('spawn_trace'));
    expect(traces).toHaveLength(1);
    expect(traces[0]).toContain('nodeBin=');
    expect(traces[0]).toContain(goodDir);
  });

  test('npx 形态 ⇒ spawn_trace 行**不追加** nodeBin 字段（既有形状逐字不变）', async () => {
    const lines: string[] = [];
    const fake = createFakeProcessFactory({ stdout: [] });
    const transport = createCliTransport(createDshAdapter(), {
      factory: fake.factory,
      logger: (line) => lines.push(line),
    });

    await collect(transport.spawn('列目录'));

    const traces = lines.filter((line) => line.includes('spawn_trace'));
    expect(traces).toHaveLength(1);
    expect(traces[0]).not.toContain('nodeBin');
  });
});
