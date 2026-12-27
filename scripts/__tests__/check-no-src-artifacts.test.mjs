import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * 门⑥ src 树产物守卫（task_1797602999508_1）测试。
 *
 * 风格参照 start-gateway-verified.test.mjs：守卫脚本**只 import 判定函数**（该模块被
 * import 时零副作用 —— main 只在直接执行时跑），沙箱临时树全落 /tmp，用例结束必清理。
 * 端到端用例用 process.execPath 直接跑仓库里的真实守卫（--repo 语义等价于沙箱树），
 * 红/绿与 stderr 点名断言都对着真实退出码与真实输出。
 */

const GUARD_URL = new URL('../check-no-src-artifacts.mjs', import.meta.url);
const GUARD_PATH = fileURLToPath(GUARD_URL);

/** 跨版本删除（参照 start-gateway-verified.test.mjs 的 removePath）。 */
function removePath(target) {
  let stat;
  try {
    stat = lstatSync(target);
  } catch {
    return; // 不存在：无事可做
  }
  if (stat.isSymbolicLink()) {
    try {
      unlinkSync(target);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    return;
  }
  rmSync(target, { recursive: true, force: true });
}

/** 复刻守卫的 EXEMPT_SRC_ARTIFACTS 排序（rel 升序），供豁免断言比对。 */
function sortedExemptPaths() {
  const source = readFileSync(GUARD_PATH, 'utf8');
  const block = /export const EXEMPT_SRC_ARTIFACTS = \[([\s\S]*?)\n\];/.exec(source)?.[1] ?? '';
  const paths = [...block.matchAll(/path:\s*'([^']+)'/g)].map((match) => match[1]);
  return paths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * 构造最小沙箱树：src/ 与 packages/<包>/src/ 的源文件齐备（守卫绿基线），
 * 供各用例按需追加产物文件。
 */
function makeSandboxTree() {
  const root = mkdtempSync(path.join(tmpdir(), 'cnsa-guard-'));
  mkdirSync(path.join(root, 'src', 'stratix-gateway'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'contracts', 'src', 'core'), { recursive: true });
  writeFileSync(path.join(root, 'src', 'stratix-gateway', 'index.ts'), 'export const x = 1;\n');
  writeFileSync(
    path.join(root, 'packages', 'contracts', 'src', 'core', 'bus.ts'),
    'export const emitCommand = true;\n'
  );
  return { root, guardPath: GUARD_PATH };
}

function runGuard(guardPath, args = []) {
  return spawnSync(process.execPath, [guardPath, ...args], { encoding: 'utf8', timeout: 30_000 });
}

test('守卫正例：干净临时树（src + packages/*/src 皆无产物）⇒ exit 0', () => {
  const { root } = makeSandboxTree();
  try {
    // 守卫按自身位置向上一级解析仓根 —— 复制进沙箱同深度（<root>/scripts/）后正对沙箱树。
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    const sandboxGuard = path.join(root, 'scripts', 'check-no-src-artifacts.mjs');
    copyFileSync(GUARD_PATH, sandboxGuard);
    const result = runGuard(sandboxGuard);
    assert.equal(result.status, 0, `干净树应 exit 0；stderr=${result.stderr}`);
    assert.match(result.stdout, /无 \*\.js \/ \*\.d\.ts 构建产物混入/, '绿行要点明扫描结论');
    assert.match(result.stdout, /豁免清单命中 0 处/, '干净树豁免命中应为 0');
    assert.match(result.stdout, /2 个 src 树/, '扫描的 src 树应为 src 与 packages/contracts/src 两个');
  } finally {
    removePath(root);
  }
});

test('gitignore 感知：忽略命中的物化副本放行，未忽略产物仍判红', () => {
  const { root } = makeSandboxTree();
  try {
    const init = spawnSync('git', ['init', '--quiet', root], { encoding: 'utf8', timeout: 30_000 });
    assert.equal(init.status, 0, `沙箱 git 初始化失败；stderr=${init.stderr}`);
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    const sandboxGuard = path.join(root, 'scripts', 'check-no-src-artifacts.mjs');
    copyFileSync(GUARD_PATH, sandboxGuard);
    writeFileSync(path.join(root, '.gitignore'), '/src/spike/carve-stack/\n');
    mkdirSync(path.join(root, 'src', 'spike', 'carve-stack'), { recursive: true });
    writeFileSync(
      path.join(root, 'src', 'spike', 'carve-stack', 'assets.d.ts'),
      "declare module '*.png';\n"
    );
    writeFileSync(path.join(root, 'src', 'spike', 'carve-stack', 'stale.js'), '// ignored\n');

    let result = runGuard(sandboxGuard);
    assert.equal(result.status, 0, `gitignored 物化副本必须放行；stderr=${result.stderr}`);
    assert.doesNotMatch(result.stderr, /src\/spike\/carve-stack/, '忽略路径不得出现在红名单');

    mkdirSync(path.join(root, 'src', 'unignored'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'unignored', 'foo.d.ts'), 'export declare const foo: number;\n');
    result = runGuard(sandboxGuard);
    assert.notEqual(result.status, 0, '未被 gitignore 命中的产物仍必须判红');
    assert.match(result.stderr, /src\/unignored\/foo\.d\.ts/, 'stderr 必须点名未忽略产物');
    assert.doesNotMatch(result.stderr, /src\/spike\/carve-stack/, '忽略路径不得混入红名单');
  } finally {
    removePath(root);
  }
});

test('守卫反例（无 .git 回退）：src/x/foo.js 与 foo.d.ts ⇒ exit 非 0，stderr 逐条点名两个文件', () => {
  const { root } = makeSandboxTree();
  try {
    mkdirSync(path.join(root, 'src', 'x'), { recursive: true });
    writeFileSync(path.join(root, 'src', 'x', 'foo.js'), 'console.log("stale artifact");\n');
    writeFileSync(path.join(root, 'src', 'x', 'foo.d.ts'), 'export declare const foo: number;\n');
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    const sandboxGuard = path.join(root, 'scripts', 'check-no-src-artifacts.mjs');
    copyFileSync(GUARD_PATH, sandboxGuard);
    const result = runGuard(sandboxGuard);
    assert.notEqual(result.status, 0, 'src 树混入产物必须非零退出');
    assert.match(result.stderr, /src\/x\/foo\.js/, 'stderr 必须点名 foo.js');
    assert.match(result.stderr, /src\/x\/foo\.d\.ts/, 'stderr 必须点名 foo.d.ts');
    assert.match(result.stderr, /修法/, '红输出要给修法');
    assert.match(result.stderr, /git clean -f/, '修法要给出可执行的清除命令示例');
  } finally {
    removePath(root);
  }
});

test('守卫反例：packages/*/src 混入产物（同名 .js 与 .ts 并存形态）⇒ 非 0 且点名包内路径', () => {
  const { root } = makeSandboxTree();
  try {
    // 事故原始形态：tsc outDir 误指 src ⇒ bus.js 与 bus.ts 并存。
    writeFileSync(
      path.join(root, 'packages', 'contracts', 'src', 'core', 'bus.js'),
      '// stale compiled artifact without emitCommand\n'
    );
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    const sandboxGuard = path.join(root, 'scripts', 'check-no-src-artifacts.mjs');
    copyFileSync(GUARD_PATH, sandboxGuard);
    const result = runGuard(sandboxGuard);
    assert.notEqual(result.status, 0, '同名 .js/.ts 并存必须判红');
    assert.match(result.stderr, /packages\/contracts\/src\/core\/bus\.js/, 'stderr 点名包内产物路径');
    assert.match(result.stderr, /同名 \.ts\/\.tsx 并存/, '点名要说明判定口径');
  } finally {
    removePath(root);
  }
});

test('判定口径：纯 JS 源 .js 无同名 .ts 缺位 ⇒ 也算产物（孤立 .js 默认不信任）', () => {
  const { root } = makeSandboxTree();
  try {
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    const sandboxGuard = path.join(root, 'scripts', 'check-no-src-artifacts.mjs');
    copyFileSync(GUARD_PATH, sandboxGuard);
    writeFileSync(path.join(root, 'src', 'orphan.js'), 'export const orphan = 1;\n');
    const result = runGuard(sandboxGuard);
    assert.notEqual(result.status, 0, '孤立 .js（同名 .ts 缺位）必须判红');
    assert.match(result.stderr, /src\/orphan\.js/, 'stderr 点名孤立 .js');
    assert.match(result.stderr, /缺位/, '点名要说明缺位口径');
  } finally {
    removePath(root);
  }
});

test('豁免清单防腐：清单路径都真实存在、无条目对应孤儿路径，且真仓对本守卫保持绿', () => {
  const repoRoot = path.resolve(path.dirname(GUARD_PATH), '..');
  const exemptPaths = sortedExemptPaths();
  assert.equal(exemptPaths.length, 10, '当前仓豁免清单应恰有 10 条');
  assert.equal(
    new Set(exemptPaths).size,
    exemptPaths.length,
    '豁免清单路径必须唯一，确保条目与实文件一一对应'
  );
  for (const rel of exemptPaths) {
    assert.ok(
      existsSync(path.join(repoRoot, rel)),
      `豁免条目指向真实存在的文件：${rel}（文件删了条目必须同删）`
    );
  }
  const result = runGuard(GUARD_PATH);
  assert.equal(result.status, 0, `真仓 src 树必须保持绿；stderr=${result.stderr}`);
  assert.match(result.stdout, /豁免清单命中 10 处/, '真仓绿行要留豁免命中留痕');
});

test('豁免生效钉住：把豁免文件复制进沙箱 src ⇒ 不判红且计入豁免命中', () => {
  const { root } = makeSandboxTree();
  try {
    mkdirSync(path.join(root, 'scripts'), { recursive: true });
    const sandboxGuard = path.join(root, 'scripts', 'check-no-src-artifacts.mjs');
    copyFileSync(GUARD_PATH, sandboxGuard);
    const repoRoot = path.resolve(path.dirname(GUARD_PATH), '..');
    const rel = 'src/hud/global.d.ts';
    mkdirSync(path.join(root, 'src', 'hud'), { recursive: true });
    copyFileSync(path.join(repoRoot, rel), path.join(root, rel));
    const result = runGuard(sandboxGuard);
    assert.equal(result.status, 0, `豁免清单里的手写 .d.ts 必须放行；stderr=${result.stderr}`);
    assert.match(result.stdout, /豁免清单命中 1 处/, '豁免命中要留痕（钉住豁免真的生效）');
    assert.ok(!/src\/hud\/global\.d\.ts/.test(result.stderr), '豁免文件不得出现在红名单');
  } finally {
    removePath(root);
  }
});

test('端到端：start:verified 门⑥ 在门⑤之后、spawn 之前（真源码静态断言）', () => {
  const launcherSource = readFileSync(
    new URL('../start-gateway-verified.mjs', import.meta.url),
    'utf8'
  );
  const spawnIndex = launcherSource.indexOf('const child = spawn(');
  const gate5Index = launcherSource.indexOf("'⑤ @stratix 软链族'");
  const gate6Index = launcherSource.indexOf("'⑥ src 树产物守卫'");
  assert.ok(gate6Index > -1, '启动器必须接线门⑥（src 树产物守卫）');
  assert.ok(gate5Index > -1 && spawnIndex > -1, '启动器必须保留门⑤与 spawn');
  assert.ok(gate5Index < gate6Index, '门⑥必须排在门⑤之后');
  assert.ok(gate6Index < spawnIndex, '门⑥必须排在 spawn 之前');
  const code = launcherSource
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.match(
    code,
    /check-no-src-artifacts\.mjs/,
    '门⑥ 必须真实调用守卫脚本（不是只在注释里提）'
  );
  assert.match(launcherSource, /七道门总序/, '头注释门清单要同步为七道门');
});

test(
  '端到端：门⑥红 ⇒ start:verified 拒启、不 spawn、stderr 点名产物与失败门名',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo();
    try {
      // 事故原始形态：packages/contracts/src 混入陈旧 bus.js（同名 .ts 并存）。
      const artifact = path.join(root, 'packages', 'contracts', 'src', 'core', 'bus.js');
      writeFileSync(artifact, '// stale compiled artifact without emitCommand\n');
      const old = new Date(Date.now() - 120_000);
      utimesSync(artifact, old, old);
      const result = runLauncher(launcherPath);
      assert.notEqual(result.status, 0, '门⑥红必须拒启（非零退出）');
      assert.doesNotMatch(result.stdout, /spawn-target-probe/, '门⑥红时绝不能 spawn 出服务进程');
      assert.match(result.stderr, /⑥ src 树产物守卫 失败/, '拒启报错必须点名失败的是门⑥');
      assert.match(result.stderr, /packages\/contracts\/src\/core\/bus\.js/, 'stderr 必须透传守卫点名');
      assert.match(result.stderr, /src 树混入构建产物/, '守卫自身的红行要可见');
    } finally {
      removePath(root);
    }
  }
);

test(
  '端到端：门⑥绿 ⇒ 留痕通过行并走到 spawn（探针被执行）',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo();
    try {
      const result = runLauncher(launcherPath);
      assert.equal(result.status, 0, `门⑥绿时启动器应走到 spawn（退出 0）；stderr=${result.stderr}`);
      assert.match(result.stdout, /⑥ src 树产物守卫 通过/, '门⑥ 绿要有通过行留痕');
      assert.match(result.stdout, /spawn-target-probe/, '放行后应走到 spawn（探针被执行）');
    } finally {
      removePath(root);
    }
  }
);

/** 内存余量门（参照 start-gateway-verified.test.mjs）：可用内存 < 2 GiB 时跳过真 spawn 用例。 */
function memoryHeadroomOk() {
  try {
    const meminfo = readFileSync('/proc/meminfo', 'utf8');
    const availableKb = Number(/MemAvailable:\s+(\d+) kB/.exec(meminfo)?.[1] ?? '0');
    return availableKb > 2 * 1024 * 1024;
  } catch {
    return false;
  }
}

/**
 * 最小「仓库替身」（风格参照 start-gateway-verified.test.mjs 的 makeSandboxRepo）：
 * 真启动器源码（import 行换 require、root 指向沙箱）+ 门禁步骤替身 + @stratix 软链族 +
 * 网关 src/dist 对（dist 新鲜）+ 可 spawn 的 dist 入口探针。门①②③ 恒 0；
 * 门⑥ 用真守卫（复制进沙箱 scripts/，正对沙箱树判定）。
 */
function makeSandboxRepo() {
  const root = mkdtempSync(path.join(tmpdir(), 'cnsa-sgv-'));
  const scriptsDir = path.join(root, 'scripts');
  const srcDir = path.join(root, 'src', 'stratix-gateway');
  const distDir = path.join(root, 'dist', 'stratix-gateway');
  // 12-27 发包改名后两 scope 并存：contracts=@stratix、task-engine=@stratix-rts（真实安装形态）。
  const scopeDirs = {
    contracts: path.join(root, 'node_modules', '@stratix'),
    'task-engine': path.join(root, 'node_modules', '@stratix-rts'),
  };
  mkdirSync(path.join(scriptsDir, 'lib'), { recursive: true });
  mkdirSync(path.join(srcDir, 'service'), { recursive: true });
  mkdirSync(path.join(distDir), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'scripts'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'src'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'contracts', 'src', 'core'), { recursive: true });
  for (const dir of Object.values(scopeDirs)) mkdirSync(dir, { recursive: true });

  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'cnsa-sgv-sandbox',
      engines: { node: `>=${process.version.slice(1)}` },
    }) + '\n'
  );

  // 门① 替身：npm.sh 收到调用即 0。
  writeFileSync(
    path.join(root, 'npm.sh'),
    ['#!/bin/sh', 'exit 0', ''].join('\n'),
    { mode: 0o755 }
  );
  // 门③ 替身：python 自测门恒 0。
  writeFileSync(path.join(scriptsDir, 'check-python-selftests.mjs'), 'process.exit(0);\n');
  // 沙箱 src：真实指纹门要算指纹，至少得有一个源文件。
  writeFileSync(
    path.join(root, 'packages', 'task-engine', 'src', 'index.ts'),
    'export const sandboxMarker = "cnsa-sgv";\n'
  );
  // 门② 恒 0 替身。
  writeFileSync(
    path.join(root, 'packages', 'task-engine', 'scripts', 'write-dist-manifest.mjs'),
    'process.exit(0);\n'
  );

  // 门⑤ 的必需集合来源：packages/*/package.json 的 name 字段（@stratix/ 开头者）。
  writeFileSync(
    path.join(root, 'packages', 'task-engine', 'package.json'),
    JSON.stringify({ name: '@stratix-rts/task-engine', version: '0.0.0' }, null, 2) + '\n'
  );
  writeFileSync(
    path.join(root, 'packages', 'contracts', 'package.json'),
    JSON.stringify({ name: '@stratix/contracts', version: '0.0.0' }, null, 2) + '\n'
  );
  // 软链族：默认齐全（相对链接，指向沙箱内 packages/；各包落自己的真 scope）。
  for (const shortName of ['contracts', 'task-engine']) {
    symlinkSync(`../../packages/${shortName}`, path.join(scopeDirs[shortName], shortName), 'dir');
  }

  // 门④ 对账的一对目录：src 子树（now-120s）+ dist 子树（now-60s）⇒ dist 新鲜。
  const now = Date.now();
  const srcTime = new Date(now - 120_000);
  const distTime = new Date(now - 60_000);
  for (const file of [path.join(srcDir, 'index.ts'), path.join(srcDir, 'service', 'boot.ts')]) {
    writeFileSync(file, 'export const gatewayMarker = "cnsa-sgv";\n');
    utimesSync(file, srcTime, srcTime);
  }
  // 测试文件 mtime 取将来（钉住门④按 exclude 口径排掉 *.test.ts，套件从既有测试继承的口径）。
  const testFile = path.join(srcDir, 'boot.test.ts');
  writeFileSync(testFile, 'export const ignoredByGate = true;\n');
  const future = new Date(now + 600_000);
  utimesSync(testFile, future, future);

  const markerFile = path.join(distDir, 'runtime-marker.js');
  writeFileSync(markerFile, 'module.exports = { marker: "cnsa-sgv" };\n');
  utimesSync(markerFile, distTime, distTime);
  const entryFile = path.join(distDir, 'index.js');
  writeFileSync(entryFile, 'console.log("spawn-target-probe");\n');
  utimesSync(entryFile, distTime, distTime);

  // 门④当前还对其余两类编译树对账：src/app 与 packages/<pkg>/src 均须有成对的新鲜 dist。
  const appSrcFile = path.join(root, 'src', 'app', 'services', 'app-service.ts');
  const appDistFile = path.join(root, 'dist', 'app', 'services', 'app-service.js');
  mkdirSync(path.dirname(appSrcFile), { recursive: true });
  mkdirSync(path.dirname(appDistFile), { recursive: true });
  writeFileSync(appSrcFile, 'export const appMarker = "cnsa-sgv";\n');
  utimesSync(appSrcFile, srcTime, srcTime);
  writeFileSync(appDistFile, 'module.exports = { marker: "cnsa-sgv" };\n');
  utimesSync(appDistFile, distTime, distTime);
  utimesSync(path.join(root, 'packages', 'task-engine', 'src', 'index.ts'), srcTime, srcTime);
  const contractsSrcFile = path.join(root, 'packages', 'contracts', 'src', 'core', 'bus.ts');
  writeFileSync(contractsSrcFile, 'export const emitCommand = true;\n');
  utimesSync(contractsSrcFile, srcTime, srcTime);
  for (const pkg of ['task-engine', 'contracts']) {
    const pkgDistFile = path.join(root, 'packages', pkg, 'dist', 'cjs', 'index.js');
    mkdirSync(path.dirname(pkgDistFile), { recursive: true });
    writeFileSync(pkgDistFile, 'module.exports = { marker: "cnsa-sgv" };\n');
    utimesSync(pkgDistFile, distTime, distTime);
  }

  // 真守卫复制进沙箱 scripts/（相对 root 解析 ⇒ 正对沙箱树判定，逻辑零拷贝零漂移）。
  copyFileSync(GUARD_PATH, path.join(scriptsDir, 'check-no-src-artifacts.mjs'));
  copyFileSync(
    new URL('../lib/engines-range.mjs', import.meta.url),
    path.join(scriptsDir, 'lib', 'engines-range.mjs')
  );

  // 真启动器源码 → 沙箱可执行副本：import 行换 require（node 以 .cjs 跑），root 指沙箱。
  const requires = [
    "const { spawn, spawnSync } = require('node:child_process');",
    "const { versionSatisfies } = require('./lib/engines-range.mjs');",
    "const { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
  ].join('\n');
  const launcherSource = readFileSync(
    new URL('../start-gateway-verified.mjs', import.meta.url),
    'utf8'
  );
  const source = launcherSource
    .replace(/^import[\s\S]*?from 'node:url';$/m, requires)
    .replace(/^import \{ versionSatisfies \} from '\.\/lib\/engines-range\.mjs';$/m, '')
    .replace(/const root = .*;/, `const root = ${JSON.stringify(root)};`)
    .replace(
      /const npmBin = .*;/,
      `const npmBin = ${JSON.stringify(path.join(root, 'npm.sh'))};`
    );
  const launcherPath = path.join(scriptsDir, 'start-gateway-verified.cjs');
  writeFileSync(launcherPath, source);
  return { root, launcherPath };
}

function runLauncher(launcherPath, args = []) {
  return spawnSync(process.execPath, [launcherPath, ...args], {
    cwd: path.dirname(path.dirname(launcherPath)),
    encoding: 'utf8',
    timeout: 60_000,
  });
}
