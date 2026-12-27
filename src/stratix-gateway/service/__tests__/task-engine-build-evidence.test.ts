import { spawnSync, type SpawnSyncReturns } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  captureTaskEngineBuildEvidence,
  computeTaskEngineSourceFingerprint,
  withTaskEngineBuildEvidence,
  type TaskEngineBuildEvidence,
} from '../task-engine-build-evidence';

/**
 * task_238 负向行为测试：全部用真实临时文件 + 真实构建期写入器子进程，
 * 复刻事故形态「旧 dist + 新 src」并逐态验证运行期检测，不只测静态字符串。
 */

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const WRITER = path.join(REPO_ROOT, 'packages', 'task-engine', 'scripts', 'write-dist-manifest.mjs');

interface Fixture {
  directory: string;
  srcDir: string;
  distDir: string;
}

async function makeFixture(): Promise<Fixture> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-task-engine-build-'));
  const srcDir = path.join(directory, 'src');
  const distDir = path.join(directory, 'dist');
  await fs.mkdir(path.join(srcDir, 'nested'), { recursive: true });
  await fs.mkdir(path.join(distDir, 'cjs'), { recursive: true });
  await fs.writeFile(path.join(srcDir, 'index.ts'), 'export * from "./machine";\n', 'utf8');
  await fs.writeFile(
    path.join(srcDir, 'machine.ts'),
    'export const step = (n: number): number => n + 1;\n',
    'utf8'
  );
  await fs.writeFile(path.join(srcDir, 'nested', 'deep.ts'), 'export const deep = true;\n', 'utf8');
  // dist 里放一份「旧产物」，模拟真实包的输出目录结构。
  await fs.writeFile(path.join(distDir, 'cjs', 'index.js'), 'exports.step = (n) => n + 1;\n', 'utf8');
  return { directory, srcDir, distDir };
}

function runWriter(fixture: Fixture, extraArgs: readonly string[] = []): SpawnSyncReturns<string> {
  return spawnSync(
    process.execPath,
    [WRITER, '--package-dir', fixture.directory, ...extraArgs],
    { encoding: 'utf8' }
  );
}

function expectHex(value: unknown): string {
  expect(typeof value).toBe('string');
  expect(value as string).toMatch(/^[0-9a-f]{64}$/);
  return value as string;
}

describe('task-engine build evidence（构建指纹运行期检测）', () => {
  let fixtures: Fixture[] = [];

  async function newFixture(): Promise<Fixture> {
    const fixture = await makeFixture();
    fixtures.push(fixture);
    return fixture;
  }

  afterEach(async () => {
    await Promise.all(
      fixtures.map((fixture) => fs.rm(fixture.directory, { recursive: true, force: true }))
    );
    fixtures = [];
  });

  it('写入清单后判定 fresh，且 TS 侧指纹与构建期写入器跨实现一致', async () => {
    const fixture = await newFixture();
    const written = runWriter(fixture);
    expect(written.status).toBe(0);

    const evidence = captureTaskEngineBuildEvidence({ packageDir: fixture.directory });

    expect(evidence.status).toBe('fresh');
    expect(evidence.fresh).toBe(true);
    const sourceFingerprint = expectHex(evidence.sourceFingerprint);
    expect(evidence.distFingerprint).toBe(sourceFingerprint);
    expect(evidence.packageName).toBe('@stratix-rts/task-engine');
    expect(evidence.packageDir).toBe(fixture.directory);
    // 跨实现一致：TS 运行期复算 == 清单里写下的指纹 == 手工重算。
    const manifest = JSON.parse(
      await fs.readFile(path.join(fixture.distDir, 'build-manifest.json'), 'utf8')
    ) as { fingerprint: string; fileCount: number; files: Array<{ path: string }> };
    expect(manifest.fingerprint).toBe(sourceFingerprint);
    expect(manifest.fileCount).toBe(3);
    expect(manifest.files.map((file) => file.path)).toEqual([
      'index.ts',
      'machine.ts',
      'nested/deep.ts',
    ]);
    expect(computeTaskEngineSourceFingerprint(fixture.srcDir)).toBe(sourceFingerprint);
  });

  it('同一源码重复构建得到字节级相同的清单（确定性摘要，不含 mtime/时间戳）', async () => {
    const fixture = await newFixture();
    runWriter(fixture);
    const first = await fs.readFile(path.join(fixture.distDir, 'build-manifest.json'), 'utf8');
    runWriter(fixture);
    const second = await fs.readFile(path.join(fixture.distDir, 'build-manifest.json'), 'utf8');
    expect(second).toBe(first);
    expect(second).not.toMatch(/time|mtime|date/i);
  });

  it('事故形态「旧 dist + 新 src」：改源码后判 stale，重建后恢复 fresh 且指纹改变', async () => {
    const fixture = await newFixture();
    runWriter(fixture);
    expect(captureTaskEngineBuildEvidence({ packageDir: fixture.directory }).fresh).toBe(true);
    const oldFingerprint = expectHex(
      captureTaskEngineBuildEvidence({ packageDir: fixture.directory }).distFingerprint
    );

    // 真实修改源文件内容（正是事故里「checkout 切了新 commit」的那一步）。
    await fs.writeFile(
      path.join(fixture.srcDir, 'machine.ts'),
      'export const step = (n: number): number => n + 2;\n',
      'utf8'
    );

    const stale = captureTaskEngineBuildEvidence({ packageDir: fixture.directory });
    expect(stale.status).toBe('stale');
    expect(stale.fresh).toBe(false);
    const newSourceFingerprint = expectHex(stale.sourceFingerprint);
    expect(newSourceFingerprint).not.toBe(oldFingerprint);
    expect(stale.distFingerprint).toBe(oldFingerprint);
    expect(stale.detail).toMatch(/不一致|旧 dist/);

    // 重新构建（写入匹配指纹）后恢复通过 —— 且指纹已是新源码的。
    const rebuilt = runWriter(fixture);
    expect(rebuilt.status).toBe(0);
    const freshAgain = captureTaskEngineBuildEvidence({ packageDir: fixture.directory });
    expect(freshAgain.status).toBe('fresh');
    expect(freshAgain.fresh).toBe(true);
    expect(freshAgain.sourceFingerprint).toBe(newSourceFingerprint);
    expect(freshAgain.distFingerprint).toBe(newSourceFingerprint);
  });

  it('缺 dist manifest：如实报 dist-manifest-missing，fresh=null，不冒充 fresh', async () => {
    const fixture = await newFixture();

    const evidence = captureTaskEngineBuildEvidence({ packageDir: fixture.directory });

    expect(evidence.status).toBe('dist-manifest-missing');
    expect(evidence.fresh).toBeNull();
    expectHex(evidence.sourceFingerprint);
    expect(evidence.distFingerprint).toBeNull();
    expect(evidence.detail).toMatch(/build-manifest\.json/);
  });

  it('manifest 损坏或算法不符：如实报 dist-manifest-unreadable', async () => {
    const fixture = await newFixture();
    runWriter(fixture);
    await fs.writeFile(path.join(fixture.distDir, 'build-manifest.json'), '{broken json', 'utf8');
    expect(captureTaskEngineBuildEvidence({ packageDir: fixture.directory })).toMatchObject({
      status: 'dist-manifest-unreadable',
      fresh: null,
    });

    await fs.writeFile(
      path.join(fixture.distDir, 'build-manifest.json'),
      JSON.stringify({ algorithm: 'mtime-v0', fingerprint: 'a'.repeat(64) }),
      'utf8'
    );
    const wrongAlgorithm = captureTaskEngineBuildEvidence({ packageDir: fixture.directory });
    expect(wrongAlgorithm.status).toBe('dist-manifest-unreadable');
    expect(wrongAlgorithm.fresh).toBeNull();

    await fs.writeFile(
      path.join(fixture.distDir, 'build-manifest.json'),
      JSON.stringify({ algorithm: 'task-engine-src-sha256-v1', fingerprint: 'not-hex' }),
      'utf8'
    );
    expect(captureTaskEngineBuildEvidence({ packageDir: fixture.directory }).status).toBe(
      'dist-manifest-unreadable'
    );
  });

  it('无源码目录：如实报 source-missing（无源码拓扑不得视为 fresh）', async () => {
    const fixture = await newFixture();
    runWriter(fixture);
    await fs.rm(fixture.srcDir, { recursive: true, force: true });

    const evidence = captureTaskEngineBuildEvidence({ packageDir: fixture.directory });

    expect(evidence.status).toBe('source-missing');
    expect(evidence.fresh).toBeNull();
    expect(evidence.sourceFingerprint).toBeNull();
    // 无源码时连 dist 清单都不作部分采信 —— 整体处于「无法核实」，不给出可被误读的半份证据。
    expect(evidence.distFingerprint).toBeNull();
    expect(evidence.detail).toMatch(/不得视为 fresh/);
  });

  it('源码目录不可读：如实报 source-unreadable', async () => {
    const fixture = await newFixture();
    runWriter(fixture);
    // src 变成普通文件：existsSync 为真但 readdirSync 抛 ENOTDIR。
    await fs.rm(fixture.srcDir, { recursive: true, force: true });
    await fs.writeFile(fixture.srcDir, 'not a directory', 'utf8');

    const evidence = captureTaskEngineBuildEvidence({ packageDir: fixture.directory });

    expect(evidence.status).toBe('source-unreadable');
    expect(evidence.fresh).toBeNull();
    expect(evidence.detail).toMatch(/源码目录不可读/);
  });

  it('STRATIX_TASK_ENGINE_DIR 显式指定包目录时以它为准', async () => {
    const fixture = await newFixture();
    runWriter(fixture);
    const other = await newFixture();
    runWriter(other);
    await fs.writeFile(path.join(other.srcDir, 'machine.ts'), 'export const step = 9;\n', 'utf8');

    const evidence = captureTaskEngineBuildEvidence({
      env: { STRATIX_TASK_ENGINE_DIR: other.directory },
    });

    expect(evidence.packageDir).toBe(other.directory);
    // 指向的是改过源码的 other —— 必须如实报 stale，而不是默认目录的 fresh。
    expect(evidence.status).toBe('stale');
    expect(evidence.fresh).toBe(false);
  });

  it('包目录无法定位：报 package-unresolved', () => {
    const evidence = captureTaskEngineBuildEvidence({ resolvePackageDir: () => null });
    expect(evidence.status).toBe('package-unresolved');
    expect(evidence.fresh).toBeNull();
    expect(evidence.packageDir).toBeNull();
  });

  it('注入解析器显式返回 null：即使默认定位可用也不回落（不得把未定位洗成 fresh）', async () => {
    const fixture = await newFixture();
    runWriter(fixture);
    // 默认定位器此时**能**解析出一个真实的、指纹一致的包目录（= fresh），
    // 若实现用 ?? 把 null 回落默认定位器，本例就会错报 fresh —— 正是 task_242 的复验缺口。
    const evidence = captureTaskEngineBuildEvidence({
      env: { STRATIX_TASK_ENGINE_DIR: fixture.directory },
      resolvePackageDir: () => null,
    });

    expect(evidence.status).toBe('package-unresolved');
    expect(evidence.fresh).toBeNull();
    expect(evidence.packageDir).toBeNull();
    expect(evidence.sourceFingerprint).toBeNull();
    expect(evidence.distFingerprint).toBeNull();
  });

  it('未提供注入解析器（undefined）：保留默认包定位', async () => {
    const fixture = await newFixture();
    runWriter(fixture);

    const evidence = captureTaskEngineBuildEvidence({
      env: { STRATIX_TASK_ENGINE_DIR: fixture.directory },
    });

    expect(evidence.packageDir).toBe(fixture.directory);
    expect(evidence.status).toBe('fresh');
    expect(evidence.fresh).toBe(true);
  });

  it('check CLI：fresh 退出 0；stale / 缺 manifest 退出非零并说明原因', async () => {
    const freshFixture = await newFixture();
    runWriter(freshFixture);
    expect(runWriter(freshFixture, ['--check']).status).toBe(0);

    // 旧 dist + 新 src → --check 拒绝。
    await fs.writeFile(
      path.join(freshFixture.srcDir, 'machine.ts'),
      'export const step = (n: number): number => n * 3;\n',
      'utf8'
    );
    const staleCheck = runWriter(freshFixture, ['--check']);
    expect(staleCheck.status).toBe(1);
    expect(staleCheck.stdout).toMatch(/status=stale fresh=false/);

    const missingFixture = await newFixture();
    const missingCheck = runWriter(missingFixture, ['--check']);
    expect(missingCheck.status).toBe(1);
    expect(missingCheck.stdout).toMatch(/status=dist-manifest-missing fresh=null/);
  });

  it('health 投影只增量添加 build.taskEngine，保留全部旧字段', () => {
    const oldHealth = {
      status: 'ok',
      timestamp: 999,
      commit: 'a'.repeat(40),
      startedAt: 1234,
      mode: 'standalone',
    };
    const evidence: TaskEngineBuildEvidence = {
      packageName: '@stratix-rts/task-engine',
      status: 'fresh',
      fresh: true,
      sourceFingerprint: 'f'.repeat(64),
      distFingerprint: 'f'.repeat(64),
      packageDir: '/repo/packages/task-engine',
      detail: 'dist 指纹与源码指纹一致',
    };

    expect(withTaskEngineBuildEvidence(oldHealth, evidence)).toEqual({
      ...oldHealth,
      build: { taskEngine: evidence },
    });
  });
});
