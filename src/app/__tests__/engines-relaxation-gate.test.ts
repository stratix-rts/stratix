/**
 * engines 放宽门禁（issue #225，@since task_1798115759948_49）。
 *
 * 钉的语义（三条）：
 *   ① 根 package.json 的 engines = `{node: ">=22", npm: ">=9"}` ——
 *      不再带 `<24` / `<11` 上限（node 22 用户被挡在门外是本条要修的事）。
 *   ② `scripts/doctor.mjs` 的版本对账**以 engines 为唯一事实源**（不再硬编版本号）——
 *      否则改 engines 时自检脚本必有一边漂移：自检说「绿」而 npm 装不上。
 *   ③ 门禁自身**有鉴别力**：node 22.5.0 + npm 9.0.0 必须过（旧的硬编口径 23.11+/10.9+
 *      会把它们判红 ⇒ 换口径前后结果确实变了）；node 21.0.0 必须不过。
 *
 * why 走子进程（不直接 import）：`scripts/lib/engines-range.mjs` 与 `scripts/doctor.mjs`
 *   都是 .mjs —— jest 的 moduleFileExtensions 只有 ['ts','js','json']，.mjs 只能靠
 *   子进程跑（用 import 断言 ESM 语义才是真口径）。
 */
import { execFile, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '../../..');

interface RootManifest {
  name: string;
  version: string;
  engines?: Record<string, string>;
  dependencies?: Record<string, string>;
  bundleDependencies?: string[];
  files?: string[];
}

function readRootManifest(): RootManifest {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as RootManifest;
}

/**
 * 造 doctor.mjs 的运行环境：
 *   · 假 npm（打印指定版本）—— 挡住本机 npm 10.9 的影响，让断言只跟夹具版本有关；
 *   · 假 node 版本（--import 预载改写 process.version）—— 断言不同 node 版本下 doctor 的判决。
 */
function makeDoctorEnv(nodeVersion: string, npmVersion: string): { cwd: string; env: NodeJS.ProcessEnv } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-engines-'));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const fakeNpm = path.join(binDir, 'npm');
  fs.writeFileSync(fakeNpm, `#!/bin/sh\necho "${npmVersion}"\n`);
  fs.chmodSync(fakeNpm, 0o755);

  const preload = path.join(dir, 'fake-node-version.mjs');
  fs.writeFileSync(
    preload,
    [
      '// 把 process.version / process.versions.node 改写成夹具版本（doctor 只读这两个）。',
      `Object.defineProperty(process, 'version', { value: 'v${nodeVersion}', configurable: true, enumerable: true });`,
      `Object.defineProperty(process.versions, 'node', { value: '${nodeVersion}', configurable: true, enumerable: true });`,
      '',
    ].join('\n'),
  );

  return {
    cwd: dir,
    env: {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      NODE_OPTIONS: `--import ${preload}`,
    },
  };
}

async function runDoctor(nodeVersion: string, npmVersion: string): Promise<string> {
  const { cwd, env } = makeDoctorEnv(nodeVersion, npmVersion);
  try {
    // why 不用 execFile：doctor 判红时 exit code = 1（那是**被断言的行为**，不是执行失败）
    //   ⇒ 必须把非零退出也当正常结果收下。
    const result = await new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(root, 'scripts/doctor.mjs')], { cwd, env });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk) => { stdout += String(chunk); });
      child.stderr.on('data', (chunk) => { stderr += String(chunk); });
      child.on('error', reject);
      child.on('close', () => resolve({ stdout, stderr }));
    });
    return `${result.stdout}\n${result.stderr}`;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

/** 直接跑共享比较器（.mjs ⇒ 子进程 import）。 */
async function versionSatisfies(version: string, range: string): Promise<boolean> {
  const script = [
    `import { versionSatisfies } from ${JSON.stringify(path.join(root, 'scripts/lib/engines-range.mjs'))};`,
    `process.stdout.write(String(versionSatisfies(${JSON.stringify(version)}, ${JSON.stringify(range)})));`,
  ].join('\n');
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 60_000,
  });
  return stdout.trim() === 'true';
}

describe('engines 放宽（issue #225）', () => {
  const manifest = readRootManifest();

  it('根 engines = node >=22 / npm >=9（不再带上限）', () => {
    expect(manifest.engines).toEqual({ node: '>=22', npm: '>=9' });
  });

  it('doctor.mjs 的版本对账读 engines（源码里没有硬编版本号）', () => {
    const source = fs.readFileSync(path.join(root, 'scripts/doctor.mjs'), 'utf8');
    expect(source).toContain('readEnginesRange');
    expect(source).toContain('versionSatisfies');
    // 旧的硬编口径（node 23.11+ / npm 10.9+）不许再出现。
    expect(source).not.toMatch(/nodeMajor\s*===\s*23/);
    expect(source).not.toMatch(/minor\s*>=\s*9/);
  });

  it('node 22.5.0 + npm 9.0.0 通过 doctor 对账（旧硬编口径会判红 ⇒ 门禁有鉴别力）', async () => {
    const output = await runDoctor('22.5.0', '9.0.0');

    expect(output).toContain('✓ Node.js');
    expect(output).toContain('22.5.0');
    expect(output).toContain('✓ npm');
    expect(output).toContain('9.0.0');
    expect(output).not.toContain('✗ Node.js');
    expect(output).not.toContain('✗ npm');
  }, 120_000);

  it('node 21.0.0 被 doctor 判红（放宽不等于无门槛）', async () => {
    const output = await runDoctor('21.0.0', '9.0.0');

    expect(output).toContain('✗ Node.js');
    expect(output).not.toContain('✓ Node.js');
  }, 120_000);

  it('npm 8.0.0 被 doctor 判红', async () => {
    const output = await runDoctor('22.5.0', '8.0.0');

    expect(output).toContain('✗ npm');
    expect(output).not.toContain('✓ npm');
  }, 120_000);

  it('共享比较器：边界口径（>=22 收 22.0.0，>22 不收 22.0.0）', async () => {
    expect(await versionSatisfies('22.0.0', '>=22')).toBe(true);
    expect(await versionSatisfies('21.9.9', '>=22')).toBe(false);
    expect(await versionSatisfies('22.0.0', '>22')).toBe(false);
    expect(await versionSatisfies('v23.11.1', '>=22')).toBe(true);
    expect(await versionSatisfies('22.0.0', '>=22 <24')).toBe(true);
    expect(await versionSatisfies('24.0.0', '>=22 <24')).toBe(false);
  }, 60_000);
});
