import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

/** 被测启动器源码原文（本测试只读文件、不 import —— import 它会真的跑三道门）。 */
const SCRIPT_SOURCE = readFileSync(
  new URL('../start-gateway-verified.mjs', import.meta.url),
  'utf8'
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
 * 构造最小「仓库替身」：真启动器源码（import 行换 CJS require、root 指向沙箱）+
 * 三个门禁步骤替身 + 可选的 gateway dist 入口探针。
 * 门① npm.sh / 门③ check-python-selftests.mjs 恒 0；门② 由用例决定装「恒 0 替身」
 * 还是「真实指纹门」（复制仓库实现，对沙箱 src 算真指纹）。
 */
function makeSandboxRepo({ entryExists = true, realFingerprintGate = false } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'sgv-guard-'));
  const scriptsDir = path.join(root, 'scripts');
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(path.join(root, 'dist', 'stratix-gateway'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'scripts'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'src'), { recursive: true });

  // 门① 替身：npm.sh 收到 build:task-engine 调用即 0（不走真 npm/tsc）。
  writeFileSync(path.join(root, 'npm.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  // 门③ 替身：python 自测门恒 0。
  writeFileSync(path.join(scriptsDir, 'check-python-selftests.mjs'), 'process.exit(0);\n');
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

  // gateway dist 入口探针：被 spawn 即打印标记 —— 证明链路真跑到了 dist。
  if (entryExists) {
    writeFileSync(
      path.join(root, 'dist', 'stratix-gateway', 'index.js'),
      'console.log("spawn-target-probe");\n'
    );
  }

  // 真启动器源码 → 沙箱可执行副本：import 行换 require（node 以 .cjs 跑），
  // root 常量改指沙箱；其余逻辑一字不动（被测的就是真实源码，不是复刻品）。
  const requires = [
    "const { spawn, spawnSync } = require('node:child_process');",
    "const { existsSync } = require('node:fs');",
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
      rmSync(root, { recursive: true, force: true });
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
      rmSync(root, { recursive: true, force: true });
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
      rmSync(root, { recursive: true, force: true });
    }
  }
);
