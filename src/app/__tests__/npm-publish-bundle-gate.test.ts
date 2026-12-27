/**
 * npm 发布面门禁（@since task_1798115759948_49；issue #226 bundleDependencies 口径）。
 *
 * 钉的语义（四条）：
 *   ① **file: 依赖必须被 bundleDependencies 收录** —— 仓内两个包（@stratix-rts/task-engine /
 *      @stratix/contracts）以 `file:packages/*` 挂在根 manifest 上；不打进 tarball 的话，
 *      装出来就是「指向不存在目录的 file: 依赖」⇒ 服务起不来。
 *   ② 发布产物**不含 dist/frontend/**（owner 2026-12-24 20:22 拍板：npm 只发服务端面）。
 *   ③ 发布产物**不含 *.map**（source map 不进包；0.1.2 的包里就混进过 map）。
 *   ④ 发布产物**不含 __tests__/**（用例不随包走）。
 *   —— ②③④ 对**仓内包的内嵌副本**同样成立：bundleDependencies 带进去的是「仓内包的
 *      发布面」，不是它的整个目录 ⇒ 仓内包自己的 files 白名单也要钉住。
 *
 * why 走夹具 + `npm pack --dry-run`（不靠猜）：本仓工作树通常没有 dist 产物，
 *   直接 pack 检不出东西；夹具里按根 manifest 的白名单摆出「该进的 / 该挡的」产物，
 *   再看 npm 实际吐出的清单 ⇒ 门禁断言的是 npm 的真实行为。
 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '../../..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

interface RootManifest {
  name: string;
  version: string;
  main?: string;
  dependencies?: Record<string, string>;
  bundleDependencies?: string[];
  files?: string[];
}

function readRootManifest(): RootManifest {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as RootManifest;
}

/** 从 npm pack 的 stdout 里抠出 JSON 数组（npm 会先打人类可读行）。 */
function parsePackJson(stdout: string): Array<{ files?: Array<{ path: string }> }> {
  const start = stdout.indexOf('[');
  if (start < 0) throw new Error(`npm pack --dry-run --json 输出里找不到 JSON 数组：${stdout.slice(0, 400)}`);
  return JSON.parse(stdout.slice(start)) as Array<{ files?: Array<{ path: string }> }>;
}

async function packDryRun(cwd: string): Promise<string[]> {
  const { stdout } = await execFileAsync(npm, ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd,
    env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
  });
  const files = parsePackJson(stdout)[0]?.files ?? [];
  return files.map((file) => file.path);
}

/**
 * 造夹具：根 manifest 原样 + 「该进的 / 该挡的」产物各摆一份。
 * why 内嵌副本里也摆 map 与 __tests__：bundleDependencies 带进去的是**仓内包的发布面**
 *   （该包自己 files 白名单说了算），不是整目录 —— 这一层不钉住，map 会从内嵌副本溜进来。
 */
function makeFixture(): string {
  const manifest = readRootManifest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-bundle-fixture-'));
  const write = (relative: string, content: string): void => {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };

  // 服务端产物（该进）+ 该挡的三类（frontend / map / __tests__）
  write('dist/stratix-gateway/index.js', '// 夹具：CLI 入口产物\n');
  write('dist/stratix-gateway/index.js.map', '{}\n');
  write('dist/stratix-gateway/__tests__/index.test.js', '// 夹具：用例不该随包走\n');
  write('dist/frontend/index.html', '<!doctype html>\n');
  write('dist/app/main/onboarding-host.js', '// 夹具：服务端产物\n');
  write('packages/task-engine/dist/cjs/index.js', '// 夹具：仓内包产物\n');
  write('packages/task-engine/dist/cjs/index.js.map', '{}\n');
  write('packages/task-engine/package.json', fs.readFileSync(path.join(root, 'packages/task-engine/package.json'), 'utf8'));
  write('packages/contracts/dist/cjs/index.js', '// 夹具：仓内包产物\n');
  write('packages/contracts/package.json', fs.readFileSync(path.join(root, 'packages/contracts/package.json'), 'utf8'));

  // 已安装形态的仓内包（bundleDependencies 从这里取内容；files 白名单用各自的真 manifest）
  write('node_modules/@stratix-rts/task-engine/package.json', fs.readFileSync(path.join(root, 'packages/task-engine/package.json'), 'utf8'));
  write('node_modules/@stratix-rts/task-engine/dist/cjs/index.js', '// 夹具：内嵌的仓内包产物\n');
  write('node_modules/@stratix-rts/task-engine/dist/cjs/index.js.map', '{}\n');
  write('node_modules/@stratix-rts/task-engine/dist/cjs/__tests__/index.test.js', '// 夹具：内嵌副本里的用例\n');
  write('node_modules/@stratix/contracts/package.json', fs.readFileSync(path.join(root, 'packages/contracts/package.json'), 'utf8'));
  write('node_modules/@stratix/contracts/dist/cjs/index.js', '// 夹具：内嵌的仓内包产物\n');
  write('node_modules/@stratix/contracts/dist/cjs/index.js.map', '{}\n');

  write('package.json', `${JSON.stringify(manifest, null, 2)}\n`);
  return dir;
}

describe('npm 发布面：内嵌依赖 + 产物洁净度', () => {
  const manifest = readRootManifest();

  it('全部 file: 依赖都被 bundleDependencies 收录', () => {
    const fileDeps = Object.entries(manifest.dependencies ?? {})
      .filter(([, spec]) => String(spec).startsWith('file:'))
      .map(([name]) => name);

    // 12-27 发包后引擎独立分发：仅 contracts 仍 file: 内嵌；引擎走 registry 依赖（不进 bundle）。
    expect(fileDeps.sort()).toEqual(['@stratix/contracts']);
    for (const dep of fileDeps) {
      expect(manifest.bundleDependencies ?? []).toContain(dep);
    }
    expect(manifest.dependencies?.['@stratix-rts/task-engine']).toMatch(/^\^0\.1\.0/);
    expect(manifest.bundleDependencies ?? []).not.toContain('@stratix-rts/task-engine');
  });

  it('根 files 白名单不含 dist/frontend（npm 只发服务端面）', () => {
    const frontend = (manifest.files ?? []).filter((entry) => entry.replace(/^!/, '').startsWith('dist/frontend'));
    expect(frontend).toEqual([]);
  });

  it('发布产物：无 dist/frontend、无 *.map、无 __tests__', async () => {
    const dir = makeFixture();
    try {
      const files = await packDryRun(dir);

      expect(files.filter((file) => file.includes('dist/frontend'))).toEqual([]);
      expect(files.filter((file) => file.endsWith('.map'))).toEqual([]);
      expect(files.filter((file) => file.includes('__tests__'))).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('发布产物：仓内包真被内嵌进 node_modules（bundleDependencies 生效，不是空跑）', async () => {
    const dir = makeFixture();
    try {
      const files = await packDryRun(dir);

      expect(files).toContain('node_modules/@stratix-rts/task-engine/package.json');
      expect(files).toContain('node_modules/@stratix-rts/task-engine/dist/cjs/index.js');
      expect(files).toContain('node_modules/@stratix/contracts/package.json');
      expect(files).toContain('node_modules/@stratix/contracts/dist/cjs/index.js');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('发布产物：服务端产物确实在包里（上面的「0 条」不是「什么都没装」）', async () => {
    const dir = makeFixture();
    try {
      const files = await packDryRun(dir);

      expect(files).toContain('dist/stratix-gateway/index.js');
      expect(files).toContain('dist/app/main/onboarding-host.js');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
