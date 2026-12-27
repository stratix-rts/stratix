/**
 * 发布面统一核对入口门禁（@since task_1798118563979_64；issue #225 engines 放宽 / #226 内嵌依赖）。
 *
 * 钉的语义（四条）：
 *   ① **统一入口在合同授权的路径上** —— `scripts/repo-split/npm-publish-verify.mjs`
 *      （R2 的验收脚本 `verify-mission82-r2.sh` 就是 `node scripts/repo-split/npm-publish-verify.mjs`
 *      无参调用它；入口路径写错 ⇒ 验收脚本直接 MODULE_NOT_FOUND）。
 *   ② **入口无参可跑** —— 两张脸一起验，退出码 0/1 可判。
 *   ③ **入口有鉴别力** —— 清单层被破坏时必须判红（不是「跑得通就算过」的假绿）：
 *      file: 依赖漏进 bundleDependencies / engines 抬到当前 node 满足不了 / files 白名单混进
 *      dist/frontend，三种破坏各判一次红。
 *   ④ **两张脸的口径差异被显式判红** —— CI 面（pack-server --public 派生 manifest）的 engines
 *      必须与根 manifest 逐字相等：不等就说明 #225 的放宽只落在了一张脸上。
 *
 * why 走夹具 + 子进程（不直接 import）：入口是 .mjs（ESM），jest 的 moduleFileExtensions
 *   只有 ['ts','js','json']；且入口内部要 spawn npm / pack-server，import 进来测不到真实行为。
 * why 用 `--manifest-root` 指向夹具：入口支持把「清单层」改指别处 ⇒ 破坏式用例不必改仓内文件，
 *   夹具也不需要 dist 产物（产物层在无 dist 时显式 skip，不误判红）。
 */
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const root = path.resolve(__dirname, '../../..');
const ENTRY = path.join(root, 'scripts/repo-split/npm-publish-verify.mjs');

interface RootManifest {
  name: string;
  version: string;
  dependencies?: Record<string, string>;
  bundleDependencies?: string[];
  files?: string[];
  engines?: Record<string, string>;
}

interface VerifyResult {
  ok: boolean;
  face: string;
  checks: Array<{ section: string; name: string; ok: boolean | null; detail: string }>;
  notes: string[];
}

function readRootManifest(): RootManifest {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as RootManifest;
}

/** 跑统一入口（--json ⇒ 机器可读）。入口判红时退出码为 1，属被断言行为，不是执行失败。 */
async function runEntry(args: string[]): Promise<{ status: number; result: VerifyResult }> {
  try {
    const { stdout } = await execFileAsync(process.execPath, [ENTRY, '--json', ...args], {
      cwd: root,
      maxBuffer: 32 * 1024 * 1024,
      timeout: 120_000,
    });
    return { status: 0, result: JSON.parse(stdout) as VerifyResult };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string };
    return { status: failure.code ?? 1, result: JSON.parse(failure.stdout ?? '{}') as VerifyResult };
  }
}

/**
 * 造「发布面」夹具：根 manifest + **已安装形态**的 node_modules（bundleDependencies 从这里取内容）
 * + 两个仓内包目录 + 门面文件。
 * why 必须摆「已安装形态」：npm 的 bundleDependencies 是从 node_modules 取内容打包的；
 *   夹具里只摆 packages/ 而不摆 node_modules/@stratix/* ⇒ npm 一个仓内包都不内嵌
 *   ⇒ 「仓内包真被内嵌」那几条会假红（实测踩过）。
 * why 要真 manifest：入口核对「内嵌包目录存在、名字对得上、其自身白名单排除 map 与 __tests__」，
 *   夹具里放假的就测不到那几条。
 */
function makeFixture(mutate: (manifest: RootManifest) => void, opts: { withBackend?: boolean; withMitt?: boolean } = {}): string {
  const manifest = readRootManifest();
  mutate(manifest);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-publish-fixture-'));
  const write = (relative: string, content: string): void => {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  write('package.json', `${JSON.stringify(manifest, null, 2)}\n`);
  for (const name of ['contracts', 'task-engine']) {
    const source = path.join(root, 'packages', name, 'package.json');
    const content = fs.readFileSync(source, 'utf8');
    write(`packages/${name}/package.json`, content);
    // 已安装形态：bundleDependencies 从 node_modules 取内容打包。
    // scope 按各包真名摆（12-27 改名后 contracts=@stratix、task-engine=@stratix-rts，不再同 scope）。
    const installedName = (JSON.parse(content) as { name: string }).name;
    write(`node_modules/${installedName}/package.json`, content);
    write(`node_modules/${installedName}/dist/cjs/index.js`, '// 夹具：内嵌的仓内包产物\n');
  }
  // 门面文件（根 files 白名单点名要带的）
  write('bin/stratix.js', '#!/usr/bin/env node\n// 夹具：CLI 薄壳\n');
  write('LICENSE', 'MIT\n');
  write('README.md', '# stratix\n');
  // 产物层只在有后端产物时才跑（入口按 dist/stratix-gateway/index.js 判定）
  if (opts.withBackend) {
    write('dist/stratix-gateway/index.js', '// 夹具：后端入口产物\n');
  }
  // 真实安装形态下 mitt 也在 node_modules（它是 @stratix/contracts 的依赖 ⇒ 被一起内嵌）
  if (opts.withMitt) {
    fs.cpSync(path.join(root, 'node_modules/mitt'), path.join(dir, 'node_modules/mitt'), { recursive: true });
  }
  return dir;
}

function failedCheckNames(result: VerifyResult): string[] {
  return result.checks.filter((check) => check.ok === false).map((check) => check.name);
}

describe('发布面统一核对入口', () => {
  it('入口在合同授权的路径上（scripts/repo-split/npm-publish-verify.mjs）', () => {
    expect(fs.existsSync(ENTRY)).toBe(true);
  });

  it('无参可跑：两张脸都验，且全部核对项通过', async () => {
    const { status, result } = await runEntry([]);
    expect(status).toBe(0);
    expect(result.ok).toBe(true);
    expect(result.checks.length).toBeGreaterThan(0);
    expect(result.checks.filter((check) => check.ok === false)).toEqual([]);
    // 两张脸都真的验了（不是只跑一半）
    expect(result.checks.some((check) => check.section.includes('直发面'))).toBe(true);
    expect(result.checks.some((check) => check.section.includes('CI 面'))).toBe(true);
  }, 120_000);

  it('清单层完好 ⇒ 清单层全部判绿', async () => {
    const dir = makeFixture(() => {});
    try {
      const { status, result } = await runEntry(['--face', 'root', '--manifest-root', dir]);
      expect(failedCheckNames(result)).toEqual([]);
      expect(status).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('file: 依赖漏进 bundleDependencies ⇒ 判红', async () => {
    const dir = makeFixture((manifest) => {
      manifest.bundleDependencies = [];
    });
    try {
      const { status, result } = await runEntry(['--face', 'root', '--manifest-root', dir]);
      expect(status).toBe(1);
      expect(failedCheckNames(result)).toContain('file: 依赖全被 bundleDependencies 收录');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('engines 抬到当前 node 满足不了 ⇒ 判红', async () => {
    const dir = makeFixture((manifest) => {
      manifest.engines = { node: '>=999', npm: '>=9' };
    });
    try {
      const { status, result } = await runEntry(['--face', 'root', '--manifest-root', dir]);
      expect(status).toBe(1);
      expect(failedCheckNames(result)).toContain('当前 node 满足 engines.node');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('files 白名单混进 dist/frontend ⇒ 判红', async () => {
    const dir = makeFixture((manifest) => {
      manifest.files = [...(manifest.files ?? []), 'dist/frontend/'];
    });
    try {
      const { status, result } = await runEntry(['--face', 'root', '--manifest-root', dir]);
      expect(status).toBe(1);
      expect(failedCheckNames(result)).toContain('files 白名单不含 dist/frontend');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('两张脸的 engines 一致：CI 面跟读根 manifest（#225 的放宽不能只落一张脸）', async () => {
    // why 这里断言的是**绿**，且它的红是真的能发生的：
    //   入口那条「CI 面 engines 与根 manifest 逐字相等」比较的是 pack-server 派生出来的
    //   staged manifest 与根 manifest。若有人把 pack-server 的 engines 改回模板里的旧口径
    //   （node<24 / npm<11），两边立刻不等 ⇒ 这条判红 ⇒ 本用例随之失败。
    //   即：本用例是「CI 面跟读根 manifest」这条事实的回归钉，红不是构造出来的假象。
    const manifest = readRootManifest();
    expect(manifest.engines).toEqual({ node: '>=22', npm: '>=9' });
    const { status, result } = await runEntry(['--face', 'ci']);
    expect(failedCheckNames(result)).not.toContain('CI 面 engines 与根 manifest 逐字相等');
    expect(status).toBe(0);
  }, 120_000);

  it('自有产物带 *.map ⇒ 判红（source map 不进包）', async () => {
    // why 要把 files 白名单里的 `!dist/**/*.map` 排除规则**去掉**：
    //   那条否定规则是 map 不进包的第一道防线（npm 侧），白名单在 ⇒ map 根本不会出现在产物清单里
    //   （实测：去掉否定规则前，本用例的 map 被 npm 挡在包外，入口压根看不到它 ⇒ 测不到兜底那条）。
    //   本用例要测的是**第二道防线**（入口按产物清单核对）：第一道被人动过之后，第二道必须抓住。
    const dir = makeFixture(
      (manifest) => {
        manifest.files = (manifest.files ?? []).filter((entry) => entry.replace(/^!/, '') !== 'dist/**/*.map');
      },
      { withBackend: true },
    );
    try {
      fs.mkdirSync(path.join(dir, 'dist/stratix-gateway'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'dist/stratix-gateway/index.js.map'), '{}\n');
      const { status, result } = await runEntry(['--face', 'root', '--manifest-root', dir]);
      expect(status).toBe(1);
      expect(failedCheckNames(result)).toContain('自有产物不含 *.map');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('第三方内嵌依赖自带的 *.map ⇒ 不判红，但要在说明里点名（不能默默放过）', async () => {
    // why 单独钉这一条：mitt 是 @stratix/contracts 的依赖 ⇒ 随仓内包一起被内嵌进 tarball，
    //   它自己的 dist/*.map 一并进来（实测 3 条）。这是**第三方包自己的发布面**，
    //   本仓的 files 白名单管不到 ⇒ 判红是冤杀；但也不能默默吞掉 ⇒ 必须出现在说明里。
    const dir = makeFixture(() => {}, { withBackend: true, withMitt: true });
    try {
      const { status, result } = await runEntry(['--face', 'root', '--manifest-root', dir]);
      expect(failedCheckNames(result)).not.toContain('自有产物不含 *.map');
      expect(result.notes.some((note) => note.includes('*.map'))).toBe(true);
      expect(status).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
