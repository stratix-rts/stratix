/**
 * npm 发布面「Electron 壳残留」门禁（@since task_1797916618951_15，R3 返修）。
 *
 * 钉的语义（两条，独立断言）：
 *   ① npm 恒打包 package.json「main」指向的文件 —— npm-packlist 的 strict 规则里有
 *      `!/${main}`（npm/node_modules/npm-packlist/lib/index.js 的 processPackage()），
 *      该规则**压过** files 白名单 ⇒ 只要 main 指到 dist/electron/**，
 *      `npm pack` 的清单里就一定带出 dist/electron/electron/main.js（6.1MB 的 Electron 壳）。
 *      ⇒ 根 package.json#main 必须指向 **CLI 真实入口**（bin/stratix.js 派发的
 *      dist/stratix-gateway/index.js），且不得指到 dist/electron/**。
 *   ② Electron 桌面壳的入口由 electron-builder 的 **extraMetadata.main** 独立钉住
 *      （electron.config.json）—— electron-builder 打包时用 `info.metadata.main` 当应用入口
 *      （app-builder-lib/out/platformPackager.js: mainFile = this.info.metadata.main），
 *      而 extraMetadata 会 deepAssign 进 metadata（app-builder-lib/out/packager.js），
 *      ⇒ 桌面打包面与 npm 发布面彻底解耦，根 main 改 CLI 入口不影响 electron:build。
 *
 * 干检口径（本仓工作树通常没有 dist/ 产物 ⇒ 直接 `npm pack --dry-run` 检不出东西）：
 *   在 **夹具目录** 里用「根 package.json 的 main/types/bin/files 真实取值」造一个等价包，
 *   放进 dist/electron/electron/main.js 这个**假 Electron 产物**，跑 `npm pack --dry-run --json`，
 *   断言清单里 **0 条 dist/electron/**。
 *   另跑一个**阳性对照**（同一夹具，main 改指 dist/electron/electron/main.js）：
 *   断言清单里**确实带出** dist/electron/electron/main.js ——
 *   证明这条干检不是空跑（门禁自身有鉴别力），而是真的钉住了 npm 恒打包 main 这条事实。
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
  types?: string;
  bin?: Record<string, string>;
  files?: string[];
}

interface ElectronBuilderConfig {
  extraMetadata?: { main?: string };
}

/** 根 package.json（npm 发布面唯一事实源）。 */
function readRootManifest(): RootManifest {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as RootManifest;
}

/** electron.config.json（electron-builder 配置）。 */
function readElectronConfig(): ElectronBuilderConfig {
  return JSON.parse(fs.readFileSync(path.join(root, 'electron.config.json'), 'utf8')) as ElectronBuilderConfig;
}

/**
 * npm-packlist 的「恒打包」口径：main / browser / bin 三类无条件进包（strict 规则压过 files 白名单）。
 * 这里只需要 main 与 bin（browser 字段本仓没有）。
 */
function npmAlwaysIncluded(manifest: RootManifest): string[] {
  const always: string[] = [];
  if (manifest.main) always.push(manifest.main);
  for (const binPath of Object.values(manifest.bin ?? {})) always.push(binPath);
  return always;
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
 * 造一个与根 package.json 同口径的夹具包：main/types/bin/files 全部取根 manifest 的真实取值，
 * 并放入**假 Electron 产物** dist/electron/electron/main.js（模拟父侧主检出里「含 dist/electron 产物」的场景）。
 */
function makeFixture(mainOverride?: string): string {
  const manifest = readRootManifest();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-pack-fixture-'));
  const write = (relative: string, content: string): void => {
    const target = path.join(dir, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };

  write('dist/electron/electron/main.js', '// 假 Electron 产物（夹具用）\n');
  write('dist/stratix-gateway/index.js', '// 假 CLI 入口产物（夹具用）\n');
  write('dist/stratix-gateway/index.d.ts', 'export {};\n');
  write('bin/stratix.js', '#!/usr/bin/env node\n');

  const fixtureManifest = {
    name: manifest.name,
    version: manifest.version,
    main: mainOverride ?? manifest.main,
    types: manifest.types,
    bin: manifest.bin,
    files: manifest.files,
  };
  write('package.json', `${JSON.stringify(fixtureManifest, null, 2)}\n`);
  return dir;
}

describe('npm 发布面：Electron 壳不得随包发布', () => {
  const manifest = readRootManifest();

  it('根 package.json#main 指向 CLI 真实入口，不指 dist/electron/**', () => {
    // bin/stratix.js 的 start 子命令 require 的就是这个文件（bin/stratix.js:91 取路径、:97 require(entry)）。
    expect(manifest.main).toBe('dist/stratix-gateway/index.js');
    expect(manifest.main ?? '').not.toMatch(/^dist\/electron\//);
  });

  it('根 package.json#types 与 main 同口径（真实产出、随包发布）', () => {
    expect(manifest.types).toBe('dist/stratix-gateway/index.d.ts');
    // 同口径：types 与 main 同目录 ⇒ 声明文件与入口同属 dist/stratix-gateway/ 白名单目录。
    expect(path.dirname(manifest.types ?? '')).toBe(path.dirname(manifest.main ?? ''));
  });

  it('files 白名单不含 dist/electron/**（Electron 壳结构性不入发布面）', () => {
    const leaked = (manifest.files ?? []).filter((entry) => entry.replace(/^!/, '').startsWith('dist/electron'));
    expect(leaked).toEqual([]);
  });

  it('npm 恒打包的那几个路径（main/bin）都不在 dist/electron/** 下', () => {
    for (const always of npmAlwaysIncluded(manifest)) {
      expect(always).not.toMatch(/^dist\/electron\//);
    }
  });

  it('electron-builder 配置用 extraMetadata.main 显式钉住 Electron 入口', () => {
    const config = readElectronConfig();
    // 桌面打包面与 npm 发布面解耦：根 main 指 CLI，Electron 入口只由 electron-builder 配置说了算。
    expect(config.extraMetadata?.main).toBe('dist/electron/electron/main.js');
    expect(config.extraMetadata?.main).not.toBe(manifest.main);
  });

  it('干检：含 dist/electron 产物时，npm pack 清单 0 条 dist/electron/**', async () => {
    const dir = makeFixture();
    try {
      const files = await packDryRun(dir);
      expect(files.filter((file) => file.startsWith('dist/electron'))).toEqual([]);
      // 对照：CLI 入口与声明文件确实随包发布（说明白名单本身是通的，检出的 0 条不是「什么都没装」）。
      expect(files).toContain('dist/stratix-gateway/index.js');
      expect(files).toContain('dist/stratix-gateway/index.d.ts');
      expect(files).toContain('bin/stratix.js');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('阳性对照：main 改指 Electron 产物时，npm pack 清单确实带出它（门禁有鉴别力）', async () => {
    const dir = makeFixture('dist/electron/electron/main.js');
    try {
      const files = await packDryRun(dir);
      expect(files).toContain('dist/electron/electron/main.js');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
