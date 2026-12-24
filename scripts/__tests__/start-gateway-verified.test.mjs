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

/**
 * 跨 node 版本健壮的删除（R2 返修根因）。
 *
 * node 23 与 node 24 对「软链」的 rm 语义不同（2026-12-18 在 v24.22.1 与 v23.11.1 上实测）：
 *   · rmSync(软链→实目录, { force: true })：node 24 删掉；node 23 抛 ERR_FS_EISDIR
 *     （node 23 把它判成「目录」而不是链接）⇒ R1 的「坏软链算缺失」用例在 node 23 上直接崩。
 *   · rmSync(软链→不存在目录, { force: true })：node 24 删掉；node 23 **静默不删**
 *     （链接原样留着，调用方却以为已经删掉了）—— 换版本后才会暴露的隐形坑。
 *   · rmSync(软链, { force: true, recursive: true })：两版本都只删链接本身（安全）。
 *   · lstatSync 分流（软链 ⇒ unlinkSync）：两版本都只删链接本身，且坏链也删得掉。
 *
 * 统一口径：一律先 lstatSync 分流 —— 软链 ⇒ unlinkSync（只摘链接，不动它的目标）；
 * 其余（实目录 / 普通文件）⇒ rmSync recursive+force；不存在 ⇒ 什么都不做。
 */
function removePath(target) {
  let stat;
  try {
    stat = lstatSync(target);
  } catch {
    return; // 不存在：无事可做（等价于 force）
  }
  if (stat.isSymbolicLink()) {
    try {
      unlinkSync(target);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error; // 并发删掉了不算失败
    }
    return;
  }
  rmSync(target, { recursive: true, force: true });
}

/** 被测启动器源码原文（本测试只读文件、不 import —— import 它会真的跑七道门）。 */
const SCRIPT_SOURCE = readFileSync(
  new URL('../start-gateway-verified.mjs', import.meta.url),
  'utf8'
);
/** 仓库里真实的 src 树产物守卫（复制进沙箱执行，逻辑零拷贝零漂移）。 */
const REAL_SRC_ARTIFACT_GUARD = new URL(
  '../check-no-src-artifacts.mjs',
  import.meta.url
);
/** 仓库里真实的指纹门实现（复制进沙箱执行，逻辑零拷贝零漂移）。 */
const REAL_MANIFEST_SCRIPT = new URL(
  '../../packages/task-engine/scripts/write-dist-manifest.mjs',
  import.meta.url
);

/** 内存余量门（CLAUDE.md 硬件保护）：可用内存 < 2 GiB 时跳过真 spawn 用例，只跑静态断言。 */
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
 * 构造最小「仓库替身」：真启动器源码（import 行换 require、root 指向沙箱）+
 * 门禁步骤替身 + 网关 src/dist 对（可控 mtime）+ @stratix 软链族 + 可选的 gateway dist 入口探针。
 * 门① npm.sh / 门③ check-python-selftests.mjs 恒 0；门② 由用例决定装「恒 0 替身」
 * 还是「真实指纹门」（复制仓库实现，对沙箱 src 算真指纹）。
 *
 * 时间口径（门④ 新鲜度对账靠它，必须确定性）：
 *   源码 src/stratix-gateway/**  mtime = now - 120s
 *   产物 dist/stratix-gateway/**  mtime = now -  60s   ⇒ 默认「dist 新鲜」
 *   srcNewerThanDist = true 时，源码 mtime = now ⇒ 「dist stale」
 *   src/stratix-gateway/boot.test.ts 的 mtime 永远取「将来」——它被门④按 tsconfig
 *   exclude 口径排除，若没排除，fresh 用例会误判 stale 而红。
 */
function makeSandboxRepo({
  entryExists = true,
  realFingerprintGate = false,
  srcNewerThanDist = false,
  missingScopeLinks = [],
  engines,
  appSrcNewerThanDist = false,
  packageSrcNewerThanDist = false,
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'sgv-guard-'));
  const scriptsDir = path.join(root, 'scripts');
  const srcDir = path.join(root, 'src', 'stratix-gateway');
  const distDir = path.join(root, 'dist', 'stratix-gateway');
  const scopeDir = path.join(root, 'node_modules', '@stratix');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(path.join(srcDir, 'service'), { recursive: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'scripts'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'src'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'contracts'), { recursive: true });
  mkdirSync(scopeDir, { recursive: true });

  // 门⓪ 的对账真源：根 package.json engines.node。缺省按**当前运行 node**动态生成
  // （如 >=26.14.0），保证这套件在仓库钉定的 23 与宿主更新的 node 下都绿 ——
  // 门⓪ 的正反用例另用显式 engines 钉死，不依赖宿主版本。
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'sgv-guard-sandbox',
      engines: engines ?? { node: `>=${process.version.slice(1)}` },
    }) + '\n'
  );

  // 门① 替身：npm.sh 收到调用即 0（不走真 npm/tsc）。每次调用留痕 npm-calls.log，
  //   门④ 自愈/熔断用例据此断言「自动重编到底试了几次」。沙箱里若有 heal-on-build 标记，
  //   则 build:backend 调用会把 dist 子树 mtime 刷到 now —— 模拟「重编真的救回了 dist」。
  writeFileSync(
    path.join(root, 'npm.sh'),
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${JSON.stringify(path.join(root, 'npm-calls.log'))}`,
      'if [ -f ' + JSON.stringify(path.join(root, 'heal-on-build')) + ' ]; then',
      '  case "$*" in',
      '    *build:backend*) find ' + JSON.stringify(path.join(root, 'dist')) + ' -type f -exec touch {} + 2>/dev/null;',
      '      find ' + JSON.stringify(path.join(root, 'packages')) + ' -path ' + JSON.stringify('*/dist/*') + ' -type f -exec touch {} + 2>/dev/null ;;',
      '  esac',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 }
  );
  // 门③ 替身：python 自测门恒 0。
  writeFileSync(path.join(scriptsDir, 'check-python-selftests.mjs'), 'process.exit(0);\n');
  // 门⑥ 守卫：复制仓库实现进沙箱 scripts/（相对 root 解析 ⇒ 正对沙箱树判定，逻辑零拷贝零漂移；
  //   沙箱 src 树全是 .ts 源、无产物 ⇒ 门⑥ 绿，正例方能走到 spawn）。缺它门⑥必红 —— 那是
  //   门⑥对「守卫脚本缺失」的诚实反应，不是误伤。
  copyFileSync(
    REAL_SRC_ARTIFACT_GUARD,
    path.join(scriptsDir, 'check-no-src-artifacts.mjs')
  );
  // 沙箱 src：真实指纹门要算指纹，至少得有一个源文件。
  writeFileSync(
    path.join(root, 'packages', 'task-engine', 'src', 'index.ts'),
    'export const sandboxMarker = "sgv-guard";\n'
  );

  if (realFingerprintGate) {
    // 真实指纹门（复制仓库实现；DEFAULT_PACKAGE_DIR 相对自身位置解析 ⇒ 正对沙箱包）。
    copyFileSync(REAL_MANIFEST_SCRIPT, path.join(root, 'packages', 'task-engine', 'scripts', 'write-dist-manifest.mjs'));
  } else {
    // 门② 恒 0 替身。
    writeFileSync(
      path.join(root, 'packages', 'task-engine', 'scripts', 'write-dist-manifest.mjs'),
      'process.exit(0);\n'
    );
  }

  // 门⑤ 的必需集合来源：packages/*/package.json 的 name 字段（@stratix/ 开头者）。
  writeFileSync(
    path.join(root, 'packages', 'task-engine', 'package.json'),
    JSON.stringify({ name: '@stratix/task-engine', version: '0.0.0' }, null, 2) + '\n'
  );
  writeFileSync(
    path.join(root, 'packages', 'contracts', 'package.json'),
    JSON.stringify({ name: '@stratix/contracts', version: '0.0.0' }, null, 2) + '\n'
  );
  // 软链族：默认齐全（相对链接，指向沙箱内 packages/）。
  for (const shortName of ['contracts', 'task-engine']) {
    if (missingScopeLinks.includes(shortName)) continue;
    symlinkSync(`../../packages/${shortName}`, path.join(scopeDir, shortName), 'dir');
  }

  // 门④ 对账的一对目录：src 子树 + dist 子树（dist 恒有一个非入口文件 ⇒ dist.count ≥ 1）。
  const now = Date.now();
  const srcTime = new Date(srcNewerThanDist ? now : now - 120_000);
  const distTime = new Date(now - 60_000);
  const srcFiles = [
    path.join(srcDir, 'index.ts'),
    path.join(srcDir, 'service', 'boot.ts'),
  ];
  for (const file of srcFiles) {
    writeFileSync(file, 'export const gatewayMarker = "sgv-guard";\n');
    utimesSync(file, srcTime, srcTime);
  }
  // 测试文件：mtime 取「将来」，用来证明门④按 tsconfig exclude 口径排掉 *.test.ts。
  const testFile = path.join(srcDir, 'boot.test.ts');
  writeFileSync(testFile, 'export const ignoredByGate = true;\n');
  const future = new Date(now + 600_000);
  utimesSync(testFile, future, future);

  const markerFile = path.join(distDir, 'runtime-marker.js');
  writeFileSync(markerFile, 'module.exports = { marker: "sgv-guard" };\n');
  utimesSync(markerFile, distTime, distTime);
  // gateway dist 入口探针：被 spawn 即打印标记 —— 证明链路真跑到了 dist。
  if (entryExists) {
    const entryFile = path.join(distDir, 'index.js');
    writeFileSync(entryFile, 'console.log("spawn-target-probe");\n');
    utimesSync(entryFile, distTime, distTime);
  }

  // ---- 门④ 对账集合扩容后的其余两类编译树（task_1798080502228_28）----
  // ① src/app ↔ dist/app：默认 fresh（src 比 dist 旧 60s）；appSrcNewerThanDist ⇒ 造 stale。
  //    测试文件（*.test.ts）取「将来」mtime —— 证明门④ 按 exclude 口径排掉测试文件、不误判。
  const appSrcFile = path.join(root, 'src', 'app', 'services', 'app-service.ts');
  const appDistFile = path.join(root, 'dist', 'app', 'services', 'app-service.js');
  mkdirSync(path.dirname(appSrcFile), { recursive: true });
  mkdirSync(path.dirname(appDistFile), { recursive: true });
  writeFileSync(appSrcFile, 'export const appMarker = "sgv-guard";\n');
  const appSrcTime = appSrcNewerThanDist ? new Date(now) : new Date(now - 120_000);
  utimesSync(appSrcFile, appSrcTime, appSrcTime);
  writeFileSync(appDistFile, 'module.exports = { marker: "sgv-guard" };\n');
  utimesSync(appDistFile, distTime, distTime);
  const appTestFile = path.join(root, 'src', 'app', 'services', 'app-service.test.ts');
  writeFileSync(appTestFile, 'export const ignoredByGate = true;\n');
  utimesSync(appTestFile, future, future);

  // ② packages/<pkg>/src ↔ packages/<pkg>/dist：task-engine 与 contracts 各一对。
  //    包 src 侧取 srcTime（比 dist 旧 60s ⇒ fresh）；packageSrcNewerThanDist ⇒ 造 stale。
  const packageSrcTime = packageSrcNewerThanDist ? new Date(now) : new Date(now - 120_000);
  // task-engine 的 src/index.ts 早先为真实指纹门而建（内容参与指纹），此处补 mtime。
  utimesSync(
    path.join(root, 'packages', 'task-engine', 'src', 'index.ts'),
    packageSrcTime,
    packageSrcTime
  );
  for (const pkg of ['task-engine', 'contracts']) {
    const pkgSrcDir = path.join(root, 'packages', pkg, 'src');
    const pkgDistFile = path.join(root, 'packages', pkg, 'dist', 'cjs', 'index.js');
    mkdirSync(pkgSrcDir, { recursive: true });
    mkdirSync(path.dirname(pkgDistFile), { recursive: true });
    writeFileSync(path.join(pkgSrcDir, 'index.ts'), 'export const pkgMarker = "sgv-guard";\n');
    utimesSync(path.join(pkgSrcDir, 'index.ts'), packageSrcTime, packageSrcTime);
    writeFileSync(pkgDistFile, 'module.exports = { marker: "sgv-guard" };\n');
    utimesSync(pkgDistFile, distTime, distTime);
  }
  // 包侧的测试文件同样取「将来」mtime（排除口径对包树一样生效）。
  const pkgTestFile = path.join(root, 'packages', 'task-engine', 'src', 'index.test.ts');
  writeFileSync(pkgTestFile, 'export const ignoredByGate = true;\n');
  utimesSync(pkgTestFile, future, future);

  // 真启动器源码 → 沙箱可执行副本：import 行换 require（node 以 .cjs 跑），
  // root 常量改指沙箱；其余逻辑一字不动（被测的就是真实源码，不是复刻品）。
  const requires = [
    "const { spawn, spawnSync } = require('node:child_process');",
    "const { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
  ].join('\n');
  const source = SCRIPT_SOURCE.replace(
    /^import[\s\S]*?from 'node:url';$/m,
    requires
  )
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

/** 剥掉块注释与整行注释：守卫断言看的是代码接没接 tsx，不是文档里提没提它。 */
function codeWithoutComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('spawn 目标是 dist：源码静态断言 —— 无 tsx / esbuild，spawn 的是 dist 入口', () => {
  const code = codeWithoutComments(SCRIPT_SOURCE);
  assert.match(
    code,
    /spawn\(process\.execPath,\s*\[gatewayDistEntry,/,
    '启动器必须以 process.execPath 直跑 gatewayDistEntry（无 tsx loader）'
  );
  assert.match(
    code,
    /['"]dist['"],\s*['"]stratix-gateway['"],\s*['"]index\.js['"]/,
    'spawn 目标路径口径必须是 dist/stratix-gateway/index.js'
  );
  assert.ok(!/tsx/.test(code), '启动器代码不得再接线 tsx');
  assert.ok(!/esbuild/.test(code), '启动器代码不得再接线 esbuild service');
});

test(
  'spawn 目标是 dist：沙箱实跑，被执行的子进程就是 dist/stratix-gateway/index.js',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    try {
      const result = runLauncher(launcherPath);
      assert.equal(result.status, 0, `启动器应退出 0；stderr=${result.stderr}`);
      assert.match(result.stdout, /spawn-target-probe/, '替身入口被执行 ⇒ spawn 的就是 dist/index.js');
      assert.match(result.stdout, /gateway dist 入口在位/, '启动器应先核实 dist 入口在位再 spawn');
      assert.ok(!/tsx|esbuild/.test(result.stdout + result.stderr), '实跑全程不得出现 tsx / esbuild');
    } finally {
      removePath(root);
    }
  }
);

test(
  '指纹不符拒启：真实指纹门 + 篡改清单指纹一字节 ⇒ 非零退出且不起服务',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true, realFingerprintGate: true });
    try {
      const pkgDir = path.join(root, 'packages', 'task-engine');
      const manifestPath = path.join(pkgDir, 'dist', 'build-manifest.json');
      // 先让真实实现写一份 fresh 清单（与沙箱 src 指纹一致）。
      const write = spawnSync(
        process.execPath,
        [path.join(pkgDir, 'scripts', 'write-dist-manifest.mjs')],
        { encoding: 'utf8' }
      );
      assert.equal(write.status, 0, `基线清单写入应成功；stderr=${write.stderr}`);
      assert.ok(existsSync(manifestPath), '清单应在沙箱 dist 落盘');

      // 正对照：指纹一致 ⇒ 门②放行，服务照常起（探针标记出现）。
      const pass = runLauncher(launcherPath);
      assert.equal(pass.status, 0, `指纹一致时启动器应退出 0；stderr=${pass.stderr}`);
      assert.match(pass.stdout, /spawn-target-probe/, '指纹一致时照常 spawn');

      // 负路径：篡改清单指纹一字节（模拟旧 dist / 构建链漂移）。
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      const flipped = manifest.fingerprint[0] === '0' ? '1' : '0';
      manifest.fingerprint = flipped + manifest.fingerprint.slice(1);
      writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

      const reject = runLauncher(launcherPath);
      assert.notEqual(reject.status, 0, '指纹不符必须拒启（非零退出）');
      assert.doesNotMatch(reject.stdout, /spawn-target-probe/, '拒启时绝不能 spawn 出服务进程');
      assert.match(reject.stderr, /② dist stale 检查 失败/, '拒启报错必须点名失败的是哪道门');
      assert.match(reject.stdout + reject.stderr, /不一致|stale/, '报错要说清是指纹不一致');
    } finally {
      removePath(root);
    }
  }
);

test(
  'dist 入口缺失拒启：无 dist/stratix-gateway/index.js ⇒ 非零退出、报错清晰',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: false });
    try {
      const result = runLauncher(launcherPath);
      assert.notEqual(result.status, 0, 'dist 入口缺失必须拒启');
      assert.match(result.stderr, /gateway dist 入口缺失/, '报错要说清缺的是 gateway dist 入口');
      assert.match(result.stderr, /build:backend/, '报错要给出去哪条构建命令');
    } finally {
      removePath(root);
    }
  }
);

test('门④/门⑤ 排在 spawn 之前：源码静态断言 —— 两道新门在 spawn 调用之前', () => {
  // 用**带引号的代码标记**定位（头注释里的同名词条不带引号，不会误匹配）。
  const spawnIndex = SCRIPT_SOURCE.indexOf('const child = spawn(');
  const gateDistIndex = SCRIPT_SOURCE.indexOf("'④ 网关 dist 新鲜度'");
  const gateScopeIndex = SCRIPT_SOURCE.indexOf("'⑤ @stratix 软链族'");
  assert.ok(spawnIndex > -1, '启动器必须有 spawn 调用');
  assert.ok(gateDistIndex > -1, '启动器必须有门④（网关 dist 新鲜度）');
  assert.ok(gateScopeIndex > -1, '启动器必须有门⑤（@stratix 软链族）');
  assert.ok(gateDistIndex < spawnIndex, '门④必须排在 spawn 之前');
  assert.ok(gateScopeIndex < spawnIndex, '门⑤必须排在 spawn 之前');
  // 两道新门之间也要有序（④ 在 ⑤ 之前）。
  assert.ok(gateDistIndex < gateScopeIndex, '门④必须排在门⑤之前');
});

test(
  '门④ 自愈正例：stale ⇒ 自动 build:backend 重编 ⇒ 复检新鲜 ⇒ 放行并 spawn',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({
      entryExists: true,
      srcNewerThanDist: true,
    });
    try {
      // heal-on-build 标记：npm.sh 收到 build:backend 就把 dist mtime 刷到 now
      //（模拟「重编真的救回了 dist」，2026-12-18 部署事故里手工救回的那一步）。
      writeFileSync(path.join(root, 'heal-on-build'), '1\n');
      const result = runLauncher(launcherPath);
      assert.equal(result.status, 0, `自愈成功后应照常启动（退出 0）；stderr=${result.stderr}`);
      // 自愈动作与结果各留一行日志（stdout 可见）。
      assert.match(result.stdout, /自愈：自动重编 npm run build:backend/, '自愈动作必须留一行日志');
      assert.match(result.stdout, /自愈成功：build:backend 后复检 dist 新鲜/, '自愈结果必须留一行日志');
      assert.match(result.stdout, /spawn-target-probe/, '自愈成功后应走到 spawn（探针被执行）');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门④ 永久 stale 反例：连续 3 次自愈无效后熔断 —— 第 4 次不再自动重编、给手动修法',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    // 不放 heal-on-build 标记 ⇒ npm.sh 对 build:backend 空转（exit 0 但 dist 仍 stale）
    // ⇒ 每轮「stale→自愈→复检仍 stale」，正好复刻「部署链漏了 build 且重编救不回」的死局。
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true, srcNewerThanDist: true });
    const callsLog = path.join(root, 'npm-calls.log');
    const buildBackendAttempts = () =>
      readFileSync(callsLog, 'utf8').split('\n').filter((line) => line.includes('build:backend')).length;
    try {
      // 第 1-3 轮：每轮自愈无效即拒启，计数累加（1/3 → 2/3 → 3/3）。
      for (let round = 1; round <= 3; round += 1) {
        const result = runLauncher(launcherPath);
        assert.notEqual(result.status, 0, `第 ${round} 轮自愈无效必须拒启（非零退出）`);
        assert.doesNotMatch(result.stdout, /spawn-target-probe/, '自愈无效时绝不能 spawn 出服务进程');
        assert.match(result.stderr, /自愈无效：重编后复检仍 stale/, `第 ${round} 轮要点名自愈无效`);
        assert.match(result.stderr, new RegExp(`连续失败 ${round}/3`), `第 ${round} 轮要留护栏计数`);
        assert.match(
          result.stderr,
          /手动 npm run build:backend 后再 systemctl --user restart stratix-autopilot/,
          '拒启文案必须给出手动修法（build:backend + systemctl restart）'
        );
      }
      assert.equal(buildBackendAttempts(), 3, '前三轮每轮应各有一次自动重编尝试');

      // 第 4 轮：熔断 —— 不再自动重编（不再烧 CPU），直接拒启。
      const fourth = runLauncher(launcherPath);
      assert.notEqual(fourth.status, 0, '熔断后必须继续拒启（非零退出）');
      assert.doesNotMatch(fourth.stdout, /spawn-target-probe/, '熔断轮同样绝不能 spawn 服务');
      assert.match(fourth.stderr, /熔断：连续 3 次/, '熔断轮必须点名熔断与次数');
      assert.match(fourth.stderr, /本轮不再自动重编/, '熔断轮必须说明不再自动重编');
      assert.match(
        fourth.stderr,
        /手动 npm run build:backend 后再 systemctl --user restart stratix-autopilot/,
        '熔断文案必须给手动修法'
      );
      assert.equal(buildBackendAttempts(), 3, '熔断轮不得再尝试自动重编（防 systemd 重启循环烧 CPU）');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门④ 熔断解除：门④ 绿即清零护栏 —— 手动修好后启动成功，再 stale 从 1/3 重数',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true, srcNewerThanDist: true });
    const srcIndex = path.join(root, 'src', 'stratix-gateway', 'index.ts');
    const distDir = path.join(root, 'dist', 'stratix-gateway');
    try {
      // 先把护栏烧到熔断位（3 轮自愈无效 + 第 4 轮熔断拒启）。
      for (let round = 0; round < 4; round += 1) {
        assert.notEqual(runLauncher(launcherPath).status, 0, `预热第 ${round + 1} 轮应拒启`);
      }
      // 模拟人工跑过 npm run build:backend：dist 变新鲜 ⇒ 门④ 首验即绿，护栏清零。
      const now = new Date();
      for (const name of ['runtime-marker.js', 'index.js']) {
        utimesSync(path.join(distDir, name), now, now);
      }
      const healed = runLauncher(launcherPath);
      assert.equal(healed.status, 0, `dist 修新鲜后应照常启动；stderr=${healed.stderr}`);
      assert.match(healed.stdout, /④ 网关 dist 新鲜度 通过/, '手动修好后门④ 应放行');
      // 再弄 stale：护栏必须从 0 重数（第 1/3 轮），证明绿真的把熔断清了零。
      const later = new Date(Date.now() + 1000);
      utimesSync(srcIndex, later, later);
      const again = runLauncher(launcherPath);
      assert.notEqual(again.status, 0, '重新 stale 仍要拒启');
      assert.match(again.stdout, /护栏 第 1\/3 轮/, '熔断清零后再 stale 应从第 1 轮重数（自愈动作行留痕）');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门④ --gates-only 取证模式：只判不动手 —— stale 拒启、不触发自动重编',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true, srcNewerThanDist: true });
    try {
      writeFileSync(path.join(root, 'heal-on-build'), '1\n'); // 即便重编能救回，取证模式也不许动手
      const result = runLauncher(launcherPath, ['--gates-only']);
      assert.notEqual(result.status, 0, '--gates-only 下 stale 仍必须拒启');
      assert.doesNotMatch(result.stdout, /spawn-target-probe/, '取证模式同样绝不能 spawn 服务');
      assert.match(result.stderr, /④ 网关 dist 新鲜度 失败/, '报错必须点名失败的是哪道门');
      assert.match(result.stderr, /只判不动手/, '报错必须说明取证模式不自愈');
      const calls = readFileSync(path.join(root, 'npm-calls.log'), 'utf8');
      assert.ok(!calls.includes('build:backend'), '--gates-only 不得触发自动重编（不改写 dist）');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门⑤ @stratix 软链族：缺软链 ⇒ 拒启（逐条给出 ln -sfn 修法、绝不 spawn）',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({
      entryExists: true,
      missingScopeLinks: ['contracts'],
    });
    try {
      const result = runLauncher(launcherPath);
      assert.notEqual(result.status, 0, '软链族缺失必须拒启（非零退出）');
      assert.doesNotMatch(result.stdout, /spawn-target-probe/, '软链族缺失时绝不能 spawn 出服务进程');
      assert.match(result.stderr, /⑤ @stratix 软链族 失败/, '报错必须点名失败的是哪道门');
      assert.match(result.stderr, /@stratix\/contracts/, '报错要点名缺的是哪个包');
      assert.match(
        result.stderr,
        /ln -sfn \.\.\/\.\.\/packages\/contracts node_modules\/@stratix\/contracts/,
        '报错必须逐条给出 ln -sfn 修法（相对链接优先）'
      );
    } finally {
      removePath(root);
    }
  }
);

test(
  '门④/门⑤ 正例：dist 新鲜 + 软链族齐全 ⇒ 两门放行、走到 spawn',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    try {
      const result = runLauncher(launcherPath);
      assert.equal(result.status, 0, `dist 新鲜 + 软链齐全时启动器应退出 0；stderr=${result.stderr}`);
      assert.match(result.stdout, /④ 网关 dist 新鲜度 通过/, '门④ 应放行');
      assert.match(result.stdout, /⑤ @stratix 软链族 通过/, '门⑤ 应放行');
      assert.match(result.stdout, /spawn-target-probe/, '放行后应走到 spawn（探针被执行）');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门⑤ 坏软链算缺失：软链指向不存在的目录 ⇒ 拒启并给修法',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    try {
      // 把 task-engine 软链换成指向不存在目录的坏链（existsSync 会跟随软链 ⇒ 判定缺失）。
      const brokenLink = path.join(root, 'node_modules', '@stratix', 'task-engine');
      removePath(brokenLink);
      symlinkSync('../../packages/__missing__', brokenLink, 'dir');

      const result = runLauncher(launcherPath);
      assert.notEqual(result.status, 0, '坏软链必须按缺失处理并拒启');
      assert.doesNotMatch(result.stdout, /spawn-target-probe/, '坏软链时绝不能 spawn 出服务进程');
      assert.match(result.stderr, /⑤ @stratix 软链族 失败/, '报错必须点名失败的是哪道门');
      assert.match(
        result.stderr,
        /ln -sfn \.\.\/\.\.\/packages\/task-engine node_modules\/@stratix\/task-engine/,
        '报错必须给出坏软链的修法'
      );
    } finally {
      removePath(root);
    }
  }
);

test('R2 返修：跨版本删除语义 —— 软链→实目录与软链→坏链都摘得掉，且不误删目标', () => {
  // 钉住 node 23 与 node 24 的两处差异（详见 removePath 的注释）：
  //   · 软链→实目录：node 23 上 rmSync(软链,{force:true}) 抛 ERR_FS_EISDIR。
  //   · 软链→坏链  ：node 23 上 rmSync(软链,{force:true}) **静默不删**（链接还在）。
  // 这条用例在 node 23 下跑才有意义 —— 它保证服务同款 node 上清理动作不会炸、也不会假删。
  const root = mkdtempSync(path.join(tmpdir(), 'sgv-rm-'));
  try {
    const realDir = path.join(root, 'packages', 'task-engine');
    mkdirSync(realDir, { recursive: true });
    const linkToDir = path.join(root, 'link-to-dir');
    symlinkSync('./packages/task-engine', linkToDir, 'dir');
    const brokenLink = path.join(root, 'link-broken');
    symlinkSync('./packages/__missing__', brokenLink, 'dir');

    removePath(linkToDir);
    removePath(brokenLink);

    // 链接本身必须真没了（lstat 不跟随软链 ⇒ 坏链在也在，不会被 existsSync 掩盖）。
    const stillThere = (target) => {
      try {
        lstatSync(target);
        return true;
      } catch {
        return false;
      }
    };
    assert.equal(stillThere(linkToDir), false, '指向实目录的软链必须被摘掉');
    assert.equal(stillThere(brokenLink), false, '坏软链必须被摘掉');
    assert.equal(existsSync(realDir), true, '软链的目标目录不许被误删');
  } finally {
    removePath(root);
  }
});

test(
  '门⓪ node 版本对账：engines 满足 ⇒ 留痕 + --version-check-only 干跑不带后续门',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    try {
      const result = runLauncher(launcherPath, ['--version-check-only']);
      assert.equal(result.status, 0, `engines 满足时对账应通过；stderr=${result.stderr}`);
      assert.match(
        result.stdout,
        /node 版本对账： v\d+\.\d+\.\d+ ✓ engines/,
        '必须按契约格式留痕：[start:verified] node 版本对账： vX.Y.Z ✓ engines'
      );
      assert.match(result.stdout, /--version-check-only：node 版本对账完成/, '干跑出口要留痕');
      assert.ok(!/① 构建/.test(result.stdout), '干跑不得带后续门禁（门① 不许出现）');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门⓪ node 版本对账：engines 越界 ⇒ 拒启（干跑与全量跑都不触门①）',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    // engines 钉一个必然不含当前运行 node 的范围 ⇒ 门⓪ 必红（与宿主版本无关的确定性负例）。
    const current = process.version.slice(1);
    const outOfRange = current.startsWith('23.') ? '>=22.0.0 <23' : '>=23.11.0 <24';
    for (const args of [['--version-check-only'], []]) {
      const { root, launcherPath } = makeSandboxRepo({ entryExists: true, engines: { node: outOfRange } });
      try {
        const result = runLauncher(launcherPath, args);
        assert.notEqual(result.status, 0, `越界版本必须拒启（args=${args.join(' ') || '(无)'})`);
        assert.match(result.stderr, /⓪ node 版本对账 失败/, '报错必须点名门⓪');
        assert.match(result.stderr, /不满足 engines\.node/, '报错要给出期望范围与实际版本的冲突');
        assert.match(result.stderr, new RegExp(outOfRange.replace(/[<>=.]/g, '\\$&')), '报错要含期望范围');
        assert.match(result.stderr, /运行时 node /, '报错要含实际版本');
        assert.ok(!/① 构建/.test(result.stdout), '拒启必须发生在门① 之前（不许白跑构建）');
        assert.doesNotMatch(result.stdout, /spawn-target-probe/, '绝不能 spawn 出服务进程');
      } finally {
        removePath(root);
      }
    }
  }
);

test('门⓪ 排在门① 之前：源码静态断言 —— 版本对账先于一切构建/门禁步骤', () => {
  const versionGateIndex = SCRIPT_SOURCE.indexOf('const versionOutcome = checkNodeVersion(');
  const buildStepIndex = SCRIPT_SOURCE.indexOf("runStep('① 构建 task-engine'");
  assert.ok(versionGateIndex > -1, '启动器必须有门⓪（node 版本对账）');
  assert.ok(buildStepIndex > -1, '启动器必须保留门①（构建 task-engine）');
  assert.ok(versionGateIndex < buildStepIndex, '门⓪ 必须排在门① 之前');
});

// ---------------------------------------------------------------------------
// 门④ 对账集合扩容（task_1798080502228_28）：src/app + packages/<pkg>/src 两类编译树
// 纳入 dist 新鲜度对账，与 src/stratix-gateway 同口径。既有断言零删零弱化，以下三条为新增钉。
// ---------------------------------------------------------------------------

test(
  '门④ 扩容钉①：src/app 比 dist/app 新 ⇒ 判 stale（拒启、不 spawn、自愈一次后仍 stale 即拒）',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    // 事故形状（2026-12-24）：检出只动 src/app ⇒ 旧口径门④全绿放行，运行期却在吃旧 dist/app。
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true, appSrcNewerThanDist: true });
    try {
      const result = runLauncher(launcherPath);
      assert.notEqual(result.status, 0, 'src/app 比 dist/app 新必须判 stale 并拒启');
      assert.doesNotMatch(result.stdout, /spawn-target-probe/, 'stale 时绝不能 spawn 出服务进程');
      // 报错必须点名是哪棵树 stale（否则运维看不出该重编什么）。
      assert.match(result.stdout + result.stderr, /src\/app/, '门④ 报错必须点名 stale 的对账树是 src/app');
      assert.match(result.stdout, /stale/, '门④ 必须留 stale 判定痕迹');
      // 既有处置不动：stale ⇒ 自动 build:backend 重编一次 ⇒ 复检仍 stale ⇒ 拒启。
      assert.match(result.stdout, /自愈：自动重编 npm run build:backend/, 'stale 必须走既有自愈（重编一次）');
      assert.match(result.stderr, /自愈无效：重编后复检仍 stale/, '重编救不回必须拒启（复检仍 stale）');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门④ 扩容钉②：三类编译树全 fresh ⇒ 放行（门④ 那行必须点名扩后的对账集合）',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    try {
      const result = runLauncher(launcherPath);
      assert.equal(result.status, 0, `全树 fresh 必须放行；stderr=${result.stderr}`);
      assert.match(result.stdout, /④ 网关 dist 新鲜度 通过/, '门④ 应放行');
      // 证据：门④ 那行既要保留原口径文字，也要点名扩后的三类编译树。
      assert.match(
        result.stdout,
        /src\/stratix-gateway ↔ dist\/stratix-gateway（mtime 对账，排除 \*\.test\.ts 与 \*\.spec\.ts）/,
        '门④ 既有行的原口径文字必须逐字保留'
      );
      assert.match(result.stdout, /src\/app ↔ dist\/app/, '门④ 那行必须点名 src/app 这一对');
      assert.match(
        result.stdout,
        /packages\/task-engine\/src ↔ packages\/task-engine\/dist/,
        '门④ 那行必须点名 packages 的 src↔dist 对'
      );
      assert.match(result.stdout, /spawn-target-probe/, '放行后应走到 spawn');
    } finally {
      removePath(root);
    }
  }
);

test(
  '门④ 扩容钉③：排除测试文件不误判（src/app 与包树的 *.test.ts 取将来 mtime 仍判 fresh）',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    // 夹具已把 src/app/services/app-service.test.ts 与 packages/task-engine/src/index.test.ts
    // 的 mtime 取成「将来」—— 若门④ 没排掉测试文件，这两棵树必被判 stale（误判 ⇒ 误拒启）。
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    try {
      const result = runLauncher(launcherPath);
      assert.equal(result.status, 0, `测试文件不得造成误判；stderr=${result.stderr}`);
      assert.match(result.stdout, /④ 网关 dist 新鲜度 通过/, '门④ 应放行');
      // 三棵树逐棵点名 fresh（排除口径对三类树一致生效）。
      assert.match(result.stdout, /对账树「src\/app ↔ dist\/app」dist 新鲜/, 'src/app 树应判 fresh');
      assert.match(
        result.stdout,
        /对账树「packages\/task-engine\/src ↔ packages\/task-engine\/dist」dist 新鲜/,
        '包树应判 fresh'
      );
    } finally {
      removePath(root);
    }
  }
);
