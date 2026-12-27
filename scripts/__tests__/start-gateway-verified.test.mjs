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
/**
 * 仓库里真实的 engines 范围判定（门⓪ 的唯一事实源，task_1798115759948_49）。复制进沙箱供
 * `require('./lib/engines-range.mjs')` 用（node 23 起 require(esm) 免旗标）。
 * 为什么要复制：启动器自 67679866 起 `import { versionSatisfies } from './lib/engines-range.mjs'`，
 * 而本夹具只把 import 头替换到 `from 'node:url'` 为止 —— 残留的 import 让沙箱 .cjs 第一行就
 * SyntaxError，HEAD 上本文件 15 个实跑用例全红（2026-12-27 基线实测）。修法：import 头替换覆盖
 * 到 engines-range 那行为止，真文件复制进沙箱（不抄实现，零漂移），并加「不得残留 import 行」守卫。
 */
const REAL_ENGINES_RANGE = new URL('../lib/engines-range.mjs', import.meta.url);

/**
 * 起服务前防漂移（task_1798329199353_1）的 git **进程内 mock**：经源码替换接到
 * warnIfCheckoutDrift(git) 的注入点 —— 不 spawn 真 git、绝不连网。
 *   · 场景 = 环境变量 SGV_DRIFT_GIT（缺省 in-sync）：behind / ahead / diverged / count-fail /
 *     fetch-fail / fetch-timeout / git-missing / rev-parse-fail / throw / not-a-checkout / bare-repo /
 *     nested-in-other-repo；
 *     不在表里的名字按「hash 不一致且计数 0\t0」处理（方向未知）。
 *   · 归属探测（git rev-parse --is-inside-work-tree --show-prefix，两行输出）缺省回 `true` + 空行
 *     （沙箱 root 即检出根）；nested-in-other-repo 回 `true` + `deploy/`（部署目录嵌在别的仓里 /
 *     检出内子目录）；bare-repo 回 `false` + 空行；not-a-checkout 回 exit 128（非 git 目录）。
 *     形态取自 git 2.56 真实输出（本文件的真 git 用例钉住）。
 *   · 调用过的 argv 逐条追加到 SGV_DRIFT_GIT_LOG（JSON 行），用例据此断言「只发过哪些 git 命令」。
 *   · 两个 hash 取自事故现场（autopilot 检出 reflog：05:51 那次漂移的两侧）。
 * 注意：这段源码经函数替换注入沙箱启动器（`$` 不敏感）；写法保持 ES5 风格，沙箱 .cjs 直跑。
 */
const DRIFT_MOCK_HEAD = '9a4a54030aa38882d1f237cfc9a1666e5f8a9fef';
const DRIFT_MOCK_UPSTREAM = '7f0ca64ea7a5b0b5db2a92c678c7b7e50d2538de';
const DRIFT_GIT_MOCK = [
  '// 起服务前防漂移的 git 进程内 mock（task_1798329199353_1 用例注入）：不 spawn 真 git、不连网。',
  'function __sgvDriftGit(args) {',
  "  var scenario = process.env.SGV_DRIFT_GIT || 'in-sync';",
  '  var logPath = process.env.SGV_DRIFT_GIT_LOG;',
  "  if (logPath) { try { require('node:fs').appendFileSync(logPath, JSON.stringify(args) + '\\n'); } catch (error) {} }",
  "  if (scenario === 'git-missing') {",
  "    var enoent = new Error('spawnSync git ENOENT'); enoent.code = 'ENOENT';",
  "    return { status: null, stdout: '', stderr: '', error: enoent };",
  '  }',
  "  if (scenario === 'throw') { throw new Error('drift mock: git exploded'); }",
  "  if (args[0] === 'fetch') {",
  "    if (scenario === 'fetch-fail') {",
  "      return { status: 128, stdout: '', stderr: \"fatal: unable to access 'https://github.com/stratix-rts/stratix.git/': Could not resolve host: github.com\\n\" };",
  '    }',
  "    if (scenario === 'fetch-timeout') {",
  "      var timedOut = new Error('spawnSync git ETIMEDOUT'); timedOut.code = 'ETIMEDOUT';",
  "      return { status: null, stdout: '', stderr: '', error: timedOut };",
  '    }',
  "    return { status: 0, stdout: '', stderr: '' };",
  '  }',
  "  if (args[0] === 'rev-parse' && args[1] === '--is-inside-work-tree' && args[2] === '--show-prefix') {",
  "    if (scenario === 'not-a-checkout') { return { status: 128, stdout: '', stderr: 'fatal: not a git repository (or any of the parent directories): .git\\n' }; }",
  "    if (scenario === 'bare-repo') { return { status: 0, stdout: 'false\\n\\n', stderr: '' }; }",
  "    if (scenario === 'nested-in-other-repo') { return { status: 0, stdout: 'true\\ndeploy/\\n', stderr: '' }; }",
  "    return { status: 0, stdout: 'true\\n\\n', stderr: '' };",,,
  '  }',
  "  if (args[0] === 'rev-parse') {",
  "    if (scenario === 'rev-parse-fail') {",
  "      return { status: 128, stdout: '', stderr: \"fatal: ambiguous argument 'origin/master': unknown revision or path not in the working tree.\\n\" };",
  '    }',
  "    var upstream = scenario === 'in-sync' ? '" + DRIFT_MOCK_HEAD + "' : '" + DRIFT_MOCK_UPSTREAM + "';",
  "    return { status: 0, stdout: '" + DRIFT_MOCK_HEAD + "' + '\\n' + upstream + '\\n', stderr: '' };",
  '  }',
  "  if (args[0] === 'rev-list') {",
  "    if (scenario === 'count-fail') { return { status: 128, stdout: '', stderr: 'fatal: bad revision\\n' }; }",
  "    var counts = { behind: '0\\t12', ahead: '3\\t0', diverged: '2\\t5' };",
  "    var count = Object.prototype.hasOwnProperty.call(counts, scenario) ? counts[scenario] : '0\\t0';",
  "    return { status: 0, stdout: count + '\\n', stderr: '' };",
  '  }',
  "  return { status: 1, stdout: '', stderr: 'unexpected git command in drift mock: ' + args.join(' ') };",
  '}',
].join('\n');

/** 真 git 用例的隔离环境：全局 / 系统配置不读（宿主的 gpgsign / hooksPath / 代理设置都不得影响），身份用环境变量。 */
const GIT_HERMETIC_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'sgv-guard',
  GIT_AUTHOR_EMAIL: 'sgv-guard@example.invalid',
  GIT_COMMITTER_NAME: 'sgv-guard',
  GIT_COMMITTER_EMAIL: 'sgv-guard@example.invalid',
};

function gitAvailable() {
  return spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
}

function runGit(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', env: GIT_HERMETIC_ENV, timeout: 30_000 });
  assert.equal(result.status, 0, `git ${args.join(' ')} 应成功；stderr=${result.stderr}`);
  return result.stdout.trim();
}

/**
 * 真 git 沙箱（零联网）：origin 是本地裸仓（文件协议）。沙箱检出先取到 c0，再让 origin 前进
 * `behind` 个提交 —— 启动器里的真 gitQuery 会 fetch 到新 tip，于是 HEAD 落后 origin/master。
 * 返回两侧完整 sha（用例据此断言警告行里的短 hash 是真的）。
 */
function makeRealGitSandbox({ behind = 2 } = {}) {
  const { root, launcherPath } = makeSandboxRepo({ entryExists: true, realGit: true });
  const originDir = mkdtempSync(path.join(tmpdir(), 'sgv-origin-'));
  const seedDir = mkdtempSync(path.join(tmpdir(), 'sgv-seed-'));
  const cleanup = () => {
    removePath(root);
    removePath(originDir);
    removePath(seedDir);
  };
  try {
    runGit(originDir, ['init', '--bare', '-q']);
    runGit(originDir, ['symbolic-ref', 'HEAD', 'refs/heads/master']);
    runGit(seedDir, ['init', '-q']);
    runGit(seedDir, ['symbolic-ref', 'HEAD', 'refs/heads/master']);
    const commit = (message) => {
      writeFileSync(path.join(seedDir, 'history.txt'), `${message}\n`);
      runGit(seedDir, ['add', 'history.txt']);
      runGit(seedDir, ['commit', '-q', '-m', message]);
    };
    commit('c0');
    runGit(seedDir, ['remote', 'add', 'origin', originDir]);
    runGit(seedDir, ['push', '-q', 'origin', 'master']);
    // 沙箱检出 = 落后的克隆：停在 c0；随后 origin 前进 behind 个提交。
    runGit(root, ['init', '-q']);
    runGit(root, ['remote', 'add', 'origin', originDir]);
    runGit(root, ['fetch', '-q', 'origin', 'master']);
    runGit(root, ['checkout', '-q', '-B', 'master', 'origin/master']);
    const headSha = runGit(root, ['rev-parse', 'HEAD']);
    for (let index = 1; index <= behind; index += 1) commit(`c${index}`);
    runGit(seedDir, ['push', '-q', 'origin', 'master']);
    const upstreamSha = runGit(seedDir, ['rev-parse', 'HEAD']);
    return { root, launcherPath, cleanup, headSha, upstreamSha };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/**
 * 「外层无关仓」替身（R2 归属收紧用例，task_1798330374565_4）：一个自带 origin（本地裸仓，零联网）
 * 的普通检出；部署目录（沙箱）建在它的子目录 deploy/ 下且自身没有 .git —— git 向上走查会摸到它。
 * 它从未 fetch 过 ⇒ refs/remotes/ 下空空如也：启动器若对**别人的 origin** 发了 fetch，
 * refs/remotes/origin/master 与 .git/FETCH_HEAD 就会凭空出现（用例据此断言「没动别人的仓」）。
 */
function makeUnrelatedParentRepo() {
  const parent = mkdtempSync(path.join(tmpdir(), 'sgv-parent-'));
  const originDir = mkdtempSync(path.join(tmpdir(), 'sgv-parent-origin-'));
  const cleanup = () => {
    removePath(parent);
    removePath(originDir);
  };
  try {
    runGit(originDir, ['init', '--bare', '-q']);
    runGit(originDir, ['symbolic-ref', 'HEAD', 'refs/heads/master']);
    runGit(parent, ['init', '-q']);
    runGit(parent, ['symbolic-ref', 'HEAD', 'refs/heads/master']);
    writeFileSync(path.join(parent, 'README.txt'), 'unrelated parent repo\n');
    runGit(parent, ['add', 'README.txt']);
    runGit(parent, ['commit', '-q', '-m', 'parent c0']);
    runGit(parent, ['remote', 'add', 'origin', originDir]);
    return { parent, originDir, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

/** 进程内 mock 的调用账本（SGV_DRIFT_GIT_LOG）：read() 返回逐条 argv。 */
function driftGitCalls(root) {
  const logPath = path.join(root, 'drift-git-calls.log');
  return {
    logPath,
    read: () =>
      existsSync(logPath)
        ? readFileSync(logPath, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        : [],
  };
}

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
 * parentDir 给定时：沙箱不新建临时目录，而是建在 parentDir/deploy/ 下（「部署目录嵌在别的仓里」
 * 的替身：沙箱自身没有 .git，git 向上走查会摸到外层仓）；返回的 root 仍是沙箱根（调用方负责清理）。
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
  realGit = false,
  parentDir = null,
} = {}) {
  const root = parentDir ? path.join(parentDir, 'deploy') : mkdtempSync(path.join(tmpdir(), 'sgv-guard-'));
  const scriptsDir = path.join(root, 'scripts');
  const srcDir = path.join(root, 'src', 'stratix-gateway');
  const distDir = path.join(root, 'dist', 'stratix-gateway');
  // 12-27 发包改名后两 scope 并存：contracts=@stratix、task-engine=@stratix-rts（真实安装形态）。
  const scopeDirs = {
    contracts: path.join(root, 'node_modules', '@stratix'),
    'task-engine': path.join(root, 'node_modules', '@stratix-rts'),
  };
  mkdirSync(scriptsDir, { recursive: true });
  mkdirSync(path.join(srcDir, 'service'), { recursive: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'scripts'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'task-engine', 'src'), { recursive: true });
  mkdirSync(path.join(root, 'packages', 'contracts'), { recursive: true });
  for (const dir of Object.values(scopeDirs)) mkdirSync(dir, { recursive: true });
  // 门⓪ 的 engines 范围判定真源：真文件复制进沙箱 scripts/lib/（启动器源码里 require 它）。
  mkdirSync(path.join(scriptsDir, 'lib'), { recursive: true });
  copyFileSync(REAL_ENGINES_RANGE, path.join(scriptsDir, 'lib', 'engines-range.mjs'));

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
    JSON.stringify({ name: '@stratix-rts/task-engine', version: '0.0.0' }, null, 2) + '\n'
  );
  writeFileSync(
    path.join(root, 'packages', 'contracts', 'package.json'),
    JSON.stringify({ name: '@stratix/contracts', version: '0.0.0' }, null, 2) + '\n'
  );
  // 软链族：默认齐全（相对链接，指向沙箱内 packages/；各包落自己的真 scope）。
  for (const shortName of ['contracts', 'task-engine']) {
    if (missingScopeLinks.includes(shortName)) continue;
    symlinkSync(`../../packages/${shortName}`, path.join(scopeDirs[shortName], shortName), 'dir');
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

  // 真启动器源码 → 沙箱可执行副本：import 头换 require（node 以 .cjs 跑），
  // root 常量改指沙箱；其余逻辑一字不动（被测的就是真实源码，不是复刻品）。
  const requires = [
    "const { spawn, spawnSync } = require('node:child_process');",
    "const { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } = require('node:fs');",
    "const os = require('node:os');",
    "const path = require('node:path');",
    "const { versionSatisfies } = require('./lib/engines-range.mjs');",
  ].join('\n');
  // 起服务前防漂移的 git 调用口换成进程内 mock（真 git 用例除外：realGit ⇒ 保留真 gitQuery，
  //   对本地裸仓 origin 发真 fetch，零联网）。注入锚 = 启动器里唯一的那行顶层调用
  //   `warnIfCheckoutDrift();` —— 它不在，本套件立刻红（防「锚被改掉后 mock 静默失效、用例
  //   实际在跑真 git」的假绿）。
  const requiresWithMock = [
    requires,
    realGit ? '' : DRIFT_GIT_MOCK,
  ].join('\n');
  let source = SCRIPT_SOURCE.replace(
    // import 头一直替换到 engines-range 那行为止（含 67679866 新增的相对 import）。
    /^import[\s\S]*?from '\.\/lib\/engines-range\.mjs';$/m,
    () => requiresWithMock
  )
    .replace(/const root = .*;/, `const root = ${JSON.stringify(root)};`)
    .replace(
      /const npmBin = .*;/,
      `const npmBin = ${JSON.stringify(path.join(root, 'npm.sh'))};`
    );
  // 守卫：替换后不得残留任何 import 行 —— 残留 = 启动器源码新增了 import 而夹具没跟上，
  // 沙箱 .cjs 会在第一行 SyntaxError（2026-12-27 HEAD 基线 15 红的那种），必须显式报出来。
  assert.doesNotMatch(
    source,
    /^import\s/m,
    '夹具 import→require 替换有残留：启动器新增了 import 行，请同步本夹具的 requires 与替换正则'
  );
  if (!realGit) {
    assert.match(
      source,
      /^warnIfCheckoutDrift\(\);$/m,
      '启动器必须有起服务前防漂移的顶层调用点 warnIfCheckoutDrift();（本套件 mock 注入锚）'
    );
    source = source.replace(/^warnIfCheckoutDrift\(\);$/m, () => 'warnIfCheckoutDrift(__sgvDriftGit);');
  }
  const launcherPath = path.join(scriptsDir, 'start-gateway-verified.cjs');
  writeFileSync(launcherPath, source);
  return { root, launcherPath };
}

function runLauncher(launcherPath, args = [], { env = process.env } = {}) {
  return spawnSync(process.execPath, [launcherPath, ...args], {
    cwd: path.dirname(path.dirname(launcherPath)),
    encoding: 'utf8',
    timeout: 60_000,
    env,
  });
}

/** stdout/stderr 合并成一条**有序**流（2>&1）：钉跨流顺序，如「警告行在『启动 gateway…』之前」。 */
function runLauncherMerged(launcherPath, args = [], { env = process.env } = {}) {
  return spawnSync('sh', ['-c', 'exec "$0" "$@" 2>&1', process.execPath, launcherPath, ...args], {
    cwd: path.dirname(path.dirname(launcherPath)),
    encoding: 'utf8',
    timeout: 60_000,
    env,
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
      // 真链在 @stratix-rts scope（12-27 改名后）。
      const brokenLink = path.join(root, 'node_modules', '@stratix-rts', 'task-engine');
      removePath(brokenLink);
      symlinkSync('../../packages/__missing__', brokenLink, 'dir');

      const result = runLauncher(launcherPath);
      assert.notEqual(result.status, 0, '坏软链必须按缺失处理并拒启');
      assert.doesNotMatch(result.stdout, /spawn-target-probe/, '坏软链时绝不能 spawn 出服务进程');
      assert.match(result.stderr, /⑤ @stratix 软链族 失败/, '报错必须点名失败的是哪道门');
      assert.match(
        result.stderr,
        /ln -sfn \.\.\/\.\.\/packages\/task-engine node_modules\/@stratix-rts\/task-engine/,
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

// ---------------------------------------------------------------------------
// 起服务前防漂移（task_1798329199353_1）：warn-and-continue，不是门。三形状 + 方向变体 + 静态钉 +
// 取证模式 + 真 git 本地裸仓。既有断言零删零弱化，以下为新增钉。
// git 调用全部走进程内 mock（DRIFT_GIT_MOCK），绝不真连网；真 git 用例的 origin 是本地裸仓。
// R2 重收（task_1798330374565_4）：仓库归属收紧 —— `git rev-parse --is-inside-work-tree --show-prefix`
// 答「在工作区内」且「相对仓库顶层的路径为空」才算本检出根；嵌在别的仓里 / 检出内子目录 / 裸仓 /
// 非 git 目录一律静默、连 fetch 都不发（不碰别人的 origin）。
// ---------------------------------------------------------------------------

test(
  '防漂移形状①：HEAD == origin/master ⇒ 零警告、零新增输出，照常 spawn（git 只发 探测 + fetch + rev-parse）',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    const calls = driftGitCalls(root);
    try {
      const result = runLauncher(launcherPath, [], {
        env: { ...process.env, SGV_DRIFT_GIT: 'in-sync', SGV_DRIFT_GIT_LOG: calls.logPath },
      });
      assert.equal(result.status, 0, `一致时照常启动（退出 0）；stderr=${result.stderr}`);
      assert.match(result.stdout, /spawn-target-probe/, '一致时照常 spawn');
      assert.equal(result.stderr, '', '一致 ⇒ stderr 必须为空（零新增输出）');
      assert.doesNotMatch(result.stdout, /漂移/, '一致 ⇒ stdout 不得出现任何漂移字样（零新增输出）');
      assert.match(result.stdout, /src 树产物守卫通过，启动 gateway…/, '既有总览行零回归');
      assert.deepEqual(
        calls.read(),
        [
          ['rev-parse', '--is-inside-work-tree', '--show-prefix'],
          ['fetch', 'origin', 'master'],
          ['rev-parse', 'HEAD', 'origin/master'],
        ],
        '一致 ⇒ 只发 探测 + fetch + rev-parse（不一致才查计数）'
      );
    } finally {
      removePath(root);
    }
  }
);

test(
  '防漂移形状②：检出落后 origin/master ⇒ stderr 警告行含两侧短 hash + 方向 + 后果 + 修法，退出 0 照常 spawn',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    const calls = driftGitCalls(root);
    const env = { ...process.env, SGV_DRIFT_GIT: 'behind', SGV_DRIFT_GIT_LOG: calls.logPath };
    try {
      const result = runLauncher(launcherPath, [], { env });
      assert.equal(result.status, 0, `警告不拒起：退出码必须仍是 0；stderr=${result.stderr}`);
      assert.match(result.stdout, /spawn-target-probe/, '警告后照常 spawn（warn-and-continue）');
      assert.doesNotMatch(result.stdout, /无法对账/, '落后是已对账的事实，不得降级成「无法对账」提示');
      const warningLines = result.stderr.split('\n').filter((line) => line.includes('起服务前防漂移警告'));
      assert.equal(warningLines.length, 1, '警告必须恰好一行（journal 里可 grep 的单行）');
      const [line] = warningLines;
      // 事故形状（2026-12-27 05:51）：检出 9a4a5403 vs master 7f0ca64e。
      assert.match(line, /^\[start:verified\] ⚠ 起服务前防漂移警告：/, '警告行前缀固定，便于 journal grep');
      assert.match(line, /检出 HEAD 9a4a5403 ≠ origin\/master 7f0ca64e/, '警告行必须含两侧短 hash（各 8 位）');
      assert.match(line, /（落后 12 提交）/, '警告行必须含方向与计数');
      assert.match(line, /服务将以非最新 master 代码运行；5.1 要求重启到最新 master/, '警告行必须含后果说明');
      assert.match(line, /本警告不拒起/, '警告行必须声明不拒起');
      assert.match(
        result.stderr,
        /\[start:verified\]   修法：git fetch origin master 后把检出切到 origin\/master/,
        '修法行要先 fetch 再切检出'
      );
      assert.match(result.stderr, /git checkout --detach origin\/master/, '修法行要点明 autopilot 检出是 detached');
      assert.match(result.stderr, /systemctl --user restart stratix-autopilot/, '修法行要给重启命令');
      assert.deepEqual(
        calls.read(),
        [
          ['rev-parse', '--is-inside-work-tree', '--show-prefix'],
          ['fetch', 'origin', 'master'],
          ['rev-parse', 'HEAD', 'origin/master'],
          ['rev-list', '--left-right', '--count', 'HEAD...origin/master'],
        ],
        '只发 探测 + fetch + 三条只读查询；绝不 pull / checkout / reset'
      );
      // 跨流顺序（stdout/stderr 合并成一条有序流）：警告行必须在「启动 gateway…」之前 ——
      // 读 journal 的人先看到「即将起的服务不是最新 master」，再看到起服务。
      const merged = runLauncherMerged(launcherPath, [], { env });
      assert.equal(merged.status, 0, `合并流实跑应退出 0；output=${merged.stdout}`);
      const warningAt = merged.stdout.indexOf('⚠ 起服务前防漂移警告');
      const startAt = merged.stdout.indexOf('通过，启动 gateway…');
      const spawnAt = merged.stdout.indexOf('spawn-target-probe');
      assert.ok(warningAt > -1 && startAt > -1 && spawnAt > -1, '合并流里警告行 / 启动行 / spawn 探针都要在');
      assert.ok(warningAt < startAt && startAt < spawnAt, '顺序必须是：警告 → 「启动 gateway…」→ spawn');
    } finally {
      removePath(root);
    }
  }
);

test(
  '防漂移形状②变体：超前 / 分叉 / 方向取不到 —— 方向措辞各自正确，仍照常 spawn',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    // count-fail = rev-list 红了；zero-count = 计数 0\t0（不成形）—— 两者都是「hash 已证实不一致、
    // 方向取不到」，必须照旧出警告（不得静默），方向写「未知」而不瞎猜。
    const cases = [
      { scenario: 'ahead', expect: /（超前 3 提交）/, forbid: /落后/ },
      { scenario: 'diverged', expect: /（分叉：落后 5 \/ 超前 2 提交）/ },
      { scenario: 'count-fail', expect: /（方向未知（git rev-list 计数取不到））/ },
      { scenario: 'zero-count', expect: /（方向未知（git rev-list 计数取不到））/ },
    ];
    for (const { scenario, expect, forbid } of cases) {
      const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
      try {
        const result = runLauncher(launcherPath, [], {
          env: { ...process.env, SGV_DRIFT_GIT: scenario },
        });
        assert.equal(result.status, 0, `[${scenario}] 警告不拒起；stderr=${result.stderr}`);
        assert.match(result.stdout, /spawn-target-probe/, `[${scenario}] 照常 spawn`);
        assert.match(result.stderr, expect, `[${scenario}] 方向措辞`);
        assert.match(result.stderr, /9a4a5403 ≠ origin\/master 7f0ca64e/, `[${scenario}] 两侧短 hash`);
        if (forbid) assert.doesNotMatch(result.stderr, forbid, `[${scenario}] 不得混入其它方向`);
      } finally {
        removePath(root);
      }
    }
  }
);

test(
  '防漂移形状③：取不到 origin ⇒ fail-open —— fetch 失败 / 超时 / git 缺失 / rev-parse 失败 / 对账抛异常 都不拒起、不误报漂移警告',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    // 探测（rev-parse --is-inside-work-tree --show-prefix）先于 fetch：是本检出根但取不到 origin 才提示。
    const cases = [
      {
        scenario: 'fetch-fail',
        note: /git fetch origin master：fatal: unable to access .*Could not resolve host: github\.com/,
        gitCalls: 2,
      },
      { scenario: 'fetch-timeout', note: /git fetch origin master：spawnSync git ETIMEDOUT/, gitCalls: 2 },
      {
        scenario: 'git-missing',
        note: /git rev-parse --is-inside-work-tree --show-prefix：spawnSync git ENOENT/,
        gitCalls: 1,
      },
      {
        scenario: 'rev-parse-fail',
        note: /git rev-parse HEAD origin\/master：fatal: ambiguous argument 'origin\/master'/,
        gitCalls: 3,
      },
      { scenario: 'throw', note: /对账异常：drift mock: git exploded/, gitCalls: 1 },
    ];
    for (const { scenario, note, gitCalls } of cases) {
      const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
      const calls = driftGitCalls(root);
      try {
        const result = runLauncher(launcherPath, [], {
          env: { ...process.env, SGV_DRIFT_GIT: scenario, SGV_DRIFT_GIT_LOG: calls.logPath },
        });
        assert.equal(result.status, 0, `[${scenario}] fail-open：退出码必须仍是 0；stderr=${result.stderr}`);
        assert.match(result.stdout, /spawn-target-probe/, `[${scenario}] fail-open：照常 spawn`);
        assert.doesNotMatch(
          result.stderr,
          /漂移警告|修法/,
          `[${scenario}] 取不到 origin ≠ 检出落后：不得误报漂移警告`
        );
        assert.match(
          result.stdout,
          /\[start:verified\] 起服务前防漂移：无法对账 origin\/master（/,
          `[${scenario}] 必须留一行「无法对账」提示（提示而非静默：让零警告只等于已对账一致）`
        );
        assert.match(result.stdout, note, `[${scenario}] 提示要点名失败的那条 git 命令与原因首行`);
        assert.match(result.stdout, /跳过漂移比对，不拒起。/, `[${scenario}] 提示要声明不拒起`);
        assert.equal(calls.read().length, gitCalls, `[${scenario}] git 调用次数（失败在那一步就停）`);
        assert.ok(!calls.read().some((args) => args[0] === 'rev-list'), `[${scenario}] 取不到就不查计数`);
      } finally {
        removePath(root);
      }
    }
  }
);

test(
  '防漂移仓库归属 ⇒ 非本检出根静默：裸文件部署 / 解包目录 / 裸仓 / 嵌在别的仓里的目录 不提示、不警告、不发 fetch，照常 spawn',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    // 先例 maybe_warn_stale_source_version 对非 git 目录的口径是静默跳过：这种目录没有 origin 可对账，
    // 每次启动刷一行「无法对账」是噪音。注意与「git 坏了」区分（git-missing 仍要提示，见形状③）。
    //
    // R2 收紧（task_1798330374565_4）：归属判定从「只看 --is-inside-work-tree」收紧成「在工作区内 且
    // --show-prefix 为空（root 自己就是仓库顶层）」。
    // 嵌在别的仓里的目录（nested-in-other-repo）git 向上走查也答「在检出内」，R1 那版会把它当成检出：
    // 对**别人的 origin** 发 fetch、拿别人的 HEAD 来比（假警告 / 假一致）。先例 R1→R2 收紧
    // （task_1797622832672_7）踩过同一个坑；本机 worker 的 TMPDIR 正好落在 workspace 仓内，取证实跑复现。
    for (const scenario of ['not-a-checkout', 'bare-repo', 'nested-in-other-repo']) {
      const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
      const calls = driftGitCalls(root);
      try {
        const result = runLauncher(launcherPath, [], {
          env: { ...process.env, SGV_DRIFT_GIT: scenario, SGV_DRIFT_GIT_LOG: calls.logPath },
        });
        assert.equal(result.status, 0, `[${scenario}] 照常启动；stderr=${result.stderr}`);
        assert.match(result.stdout, /spawn-target-probe/, `[${scenario}] 照常 spawn`);
        assert.doesNotMatch(result.stdout + result.stderr, /漂移|无法对账/, `[${scenario}] 非本检出根必须静默`);
        assert.deepEqual(
          calls.read(),
          [['rev-parse', '--is-inside-work-tree', '--show-prefix']],
          `[${scenario}] 只发一次探测，连 fetch 都不发（不得动别人的 origin）`
        );
      } finally {
        removePath(root);
      }
    }
  }
);

test('防漂移静态钉：调用在门⑥之后、「启动 gateway…」与 spawn 之前；函数体内无 process.exit；git 子命令只有 fetch + 三条只读查询；归属探测 = --is-inside-work-tree + --show-prefix 两行一起判', () => {
  const callAt = SCRIPT_SOURCE.indexOf('\nwarnIfCheckoutDrift();');
  const gate6At = SCRIPT_SOURCE.indexOf("'⑥ src 树产物守卫'");
  const startLineAt = SCRIPT_SOURCE.indexOf('通过，启动 gateway…');
  const spawnAt = SCRIPT_SOURCE.indexOf('const child = spawn(');
  const versionOnlyExitAt = SCRIPT_SOURCE.indexOf('if (versionCheckOnly) {');
  for (const [label, index] of [
    ['防漂移顶层调用', callAt],
    ['门⑥', gate6At],
    ['「启动 gateway…」总览行', startLineAt],
    ['spawn', spawnAt],
    ['--version-check-only 出口', versionOnlyExitAt],
  ]) {
    assert.ok(index > -1, `启动器必须保留：${label}`);
  }
  assert.ok(gate6At < callAt, '防漂移必须排在门⑥之后');
  assert.ok(callAt < startLineAt, '防漂移必须排在「启动 gateway…」总览行之前（警告紧挨启动行）');
  assert.ok(callAt < spawnAt, '防漂移必须排在 spawn 之前');
  assert.ok(versionOnlyExitAt < callAt, '--version-check-only 在门⓪后即退出 ⇒ 不带防漂移（取证不混入其它门噪音）');

  const sectionStart = SCRIPT_SOURCE.indexOf('function gitQuery(');
  const sectionEnd = SCRIPT_SOURCE.indexOf('// ⓪ node 版本对账门');
  assert.ok(sectionStart > -1 && sectionEnd > sectionStart, '启动器必须有防漂移函数区');
  const section = SCRIPT_SOURCE.slice(sectionStart, sectionEnd);
  for (const name of ['gitQuery', 'isFullSha', 'gitFailureNote', 'resolveCheckoutDrift', 'describeDriftDirection', 'warnIfCheckoutDrift']) {
    const body = new RegExp(`^function ${name}\\([\\s\\S]*?^\\}`, 'm').exec(section)?.[0];
    assert.ok(body, `必须有函数 ${name}`);
    assert.doesNotMatch(body, /process\.exit/, `${name} 不得 process.exit（warn-only：不拒起、不改退出码）`);
  }
  // git 子命令白名单：探测 + fetch（刷新 remote-tracking ref）+ rev-parse / rev-list（只读）。
  const subcommands = [...section.matchAll(/git\(\[\s*'([a-z-]+)'/g)].map((match) => match[1]);
  assert.deepEqual(
    subcommands,
    ['rev-parse', 'fetch', 'rev-parse', 'rev-list'],
    '防漂移只许 探测 + fetch + rev-parse + rev-list（绝不 pull / checkout / reset / push）；探测必须排在 fetch 之前'
  );
  // 归属探测（R2 收紧，task_1798330374565_4）：必须「--is-inside-work-tree --show-prefix」两行一起判
  //（只看 inside：嵌在别的仓里的目录也答 true ⇒ 拿别人的 HEAD / origin 来比；只看 prefix：裸仓里也是
  // 空行 ⇒ 误当检出根）；且必须排在 fetch 之前 —— 不是本检出根就连 fetch 都不发。
  assert.match(
    section,
    /git\(\['rev-parse', '--is-inside-work-tree', '--show-prefix'\]\)/,
    '归属探测必须一次问全 --is-inside-work-tree 与 --show-prefix'
  );
  const probeAt = section.indexOf("git(['rev-parse', '--is-inside-work-tree', '--show-prefix'])");
  const fetchAt = section.indexOf("git(['fetch', 'origin', 'master'])");
  assert.ok(probeAt > -1 && fetchAt > probeAt, '归属探测必须排在 fetch 之前');
  // 两个答案都要参与判定（少看一个就会把「非本检出根」放行到 fetch）。
  assert.match(
    codeWithoutComments(section),
    /inside !== 'true' \|\| prefix !== ''/,
    '归属判定必须同时看 inside 与 prefix'
  );
  // git 调用必须只有 gitQuery 这一个 spawnSync 点（测试才能整口换成进程内 mock）。
  const gitQueryBody = /^function gitQuery\([\s\S]*?^\}/m.exec(section)?.[0] ?? '';
  const gitSpawnSites = [...SCRIPT_SOURCE.matchAll(/spawnSync\(\s*['"]git['"]/g)];
  assert.equal(gitSpawnSites.length, 1, '整个启动器只许有一个 spawnSync(git) 点');
  assert.ok(gitQueryBody.includes("spawnSync('git'"), '唯一的 spawnSync(git) 点必须在 gitQuery 里');
  // gitQuery 的防挂死护栏不得被删：超时 + 禁凭据交互 + stdin 关闭。
  assert.match(gitQueryBody, /timeout: DRIFT_GIT_TIMEOUT_MS/, 'git 调用必须带超时（挂起的 fetch 不得拖住启动）');
  assert.match(gitQueryBody, /GIT_TERMINAL_PROMPT: '0'/, 'git 调用必须禁终端凭据交互');
  assert.match(gitQueryBody, /stdio: \['ignore', 'pipe', 'pipe'\]/, 'git 调用必须关 stdin、输出全管道');
});

test(
  '防漂移取证模式：--gates-only 落后仍出警告（发版前自检可见）、退出 0、不 spawn；--version-check-only 不带本步',
  { skip: memoryHeadroomOk() ? false : '内存余量不足（<2GiB），降级为静态断言' },
  () => {
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true });
    const calls = driftGitCalls(root);
    try {
      const gatesOnly = runLauncher(launcherPath, ['--gates-only'], {
        env: { ...process.env, SGV_DRIFT_GIT: 'behind', SGV_DRIFT_GIT_LOG: calls.logPath },
      });
      assert.equal(gatesOnly.status, 0, `--gates-only 警告不拒起：退出 0；stderr=${gatesOnly.stderr}`);
      assert.doesNotMatch(gatesOnly.stdout, /spawn-target-probe/, '--gates-only 照旧不 spawn');
      assert.match(gatesOnly.stderr, /⚠ 起服务前防漂移警告：检出 HEAD 9a4a5403 ≠ origin\/master 7f0ca64e（落后 12 提交）/, '--gates-only 必须看到同一条漂移警告');

      const versionOnly = runLauncher(launcherPath, ['--version-check-only'], {
        env: { ...process.env, SGV_DRIFT_GIT: 'behind', SGV_DRIFT_GIT_LOG: calls.logPath },
      });
      assert.equal(versionOnly.status, 0, `--version-check-only 照旧退出 0；stderr=${versionOnly.stderr}`);
      assert.doesNotMatch(versionOnly.stdout + versionOnly.stderr, /漂移/, '--version-check-only 不带防漂移（证据不混入）');
      // 两次跑合计：gates-only 发了 4 条（探测 + fetch + rev-parse + rev-list），version-check-only 一条都不许发。
      assert.equal(calls.read().length, 4, '--version-check-only 不得发任何 git 调用');
    } finally {
      removePath(root);
    }
  }
);

test(
  '防漂移真 git 本地裸仓（零联网）：fetch 刷新 origin/master、rev-parse 两行 hash、rev-list「超前\\t落后」—— 落后 2 提交警告行含真短 hash',
  {
    skip: gitAvailable() && memoryHeadroomOk() ? false : 'git 不可用或内存余量不足（<2GiB），降级为进程内 mock 用例',
  },
  () => {
    // 进程内 mock 只能证明「解析逻辑对得上我假设的 git 输出」；这条用真 git 钉住假设本身：
    // 三条查询的 argv 与输出形态（含 rev-list 左侧=超前 / 右侧=落后）在真 git 上成立。
    const sandbox = makeRealGitSandbox({ behind: 2 });
    try {
      const behind = runLauncher(sandbox.launcherPath, [], { env: GIT_HERMETIC_ENV });
      assert.equal(behind.status, 0, `落后 ⇒ 警告不拒起；stderr=${behind.stderr}`);
      assert.match(behind.stdout, /spawn-target-probe/, '落后 ⇒ 照常 spawn');
      assert.match(
        behind.stderr,
        new RegExp(
          `⚠ 起服务前防漂移警告：检出 HEAD ${sandbox.headSha.slice(0, 8)} ≠ origin/master ` +
            `${sandbox.upstreamSha.slice(0, 8)}（落后 2 提交）`
        ),
        '警告行两侧短 hash 必须是真 git 算出来的，方向与计数必须对得上 rev-list'
      );
      // 对齐真实运维动作：人工把检出切到 origin/master（autopilot 就是 detached）再起 ⇒ 零漂移输出。
      runGit(sandbox.root, ['checkout', '-q', '--detach', 'origin/master']);
      const synced = runLauncher(sandbox.launcherPath, [], { env: GIT_HERMETIC_ENV });
      assert.equal(synced.status, 0, `切到 origin/master 后照常启动；stderr=${synced.stderr}`);
      assert.equal(synced.stderr, '', '一致 ⇒ stderr 为空');
      assert.doesNotMatch(synced.stdout, /漂移/, '一致 ⇒ 零新增输出');
      assert.match(synced.stdout, /spawn-target-probe/, '一致 ⇒ 照常 spawn');
    } finally {
      sandbox.cleanup();
    }
  }
);

test(
  '防漂移仓库归属（真 git，零联网）：部署目录嵌在别的仓里 ⇒ 静默、不对别人的 origin 发 fetch、照常 spawn',
  {
    skip: gitAvailable() && memoryHeadroomOk() ? false : 'git 不可用或内存余量不足（<2GiB），降级为进程内 mock 用例',
  },
  () => {
    // 进程内 mock 只能证明「启动器按两行输出判归属」；这条用真 git 钉住 git 的真实行为：
    // 嵌在别的仓里的目录，git rev-parse --is-inside-work-tree --show-prefix 回 `true` + 非空路径
    //（相对**外层仓**根的路径，不是本目录）。
    // R1 那版（--is-inside-work-tree）在这条上必红：外层仓被 fetch、stdout 出「无法对账」。
    const unrelated = makeUnrelatedParentRepo();
    const { root, launcherPath } = makeSandboxRepo({
      entryExists: true,
      realGit: true,
      parentDir: unrelated.parent,
    });
    try {
      const result = runLauncher(launcherPath, [], { env: GIT_HERMETIC_ENV });
      assert.equal(result.status, 0, `嵌在别的仓里 ⇒ 照常启动（退出 0）；stderr=${result.stderr}`);
      assert.match(result.stdout, /spawn-target-probe/, '照常 spawn');
      assert.doesNotMatch(result.stdout + result.stderr, /漂移|无法对账/, '非本检出根必须静默（既不警告也不提示）');
      // 别人的仓一个字节都不许动：外层仓从未 fetch，远端跟踪引用与 FETCH_HEAD 都不得凭空出现。
      assert.equal(
        runGit(unrelated.parent, ['for-each-ref', '--format=%(refname)', 'refs/remotes/']),
        '',
        '不得对外层仓的 origin 发 fetch（refs/remotes 必须仍为空）'
      );
      assert.equal(
        existsSync(path.join(unrelated.parent, '.git', 'FETCH_HEAD')),
        false,
        '外层仓不得留下 FETCH_HEAD'
      );
    } finally {
      unrelated.cleanup(); // root 在 parent 之内，一并清掉
    }
  }
);

test(
  '防漂移仓库归属（真 git，零联网）：裸仓目录 ⇒ 静默（git 答 inside=false + 空行），不发 fetch，照常 spawn',
  {
    skip: gitAvailable() && memoryHeadroomOk() ? false : 'git 不可用或内存余量不足（<2GiB），降级为进程内 mock 用例',
  },
  () => {
    // 钉住 git 对裸仓的真实输出：--is-inside-work-tree 答 false、--show-prefix 是空行、exit 0 ——
    // 只看 prefix 会把裸仓误当检出根（空行），必须两个答案一起判。
    const { root, launcherPath } = makeSandboxRepo({ entryExists: true, realGit: true });
    try {
      runGit(root, ['init', '-q', '--bare']);
      const raw = spawnSync(
        'git',
        ['rev-parse', '--is-inside-work-tree', '--show-prefix'],
        { cwd: root, encoding: 'utf8', env: GIT_HERMETIC_ENV }
      );
      assert.equal(
        raw.stdout,
        'false\n\n',
        '前置：git 对裸仓的真实输出是 false + 空行（前提不成立时显式报出来，别让后面的静默断言假绿）'
      );
      const result = runLauncher(launcherPath, [], { env: GIT_HERMETIC_ENV });
      assert.equal(result.status, 0, `裸仓目录 ⇒ 照常启动（退出 0）；stderr=${result.stderr}`);
      assert.match(result.stdout, /spawn-target-probe/, '照常 spawn');
      assert.doesNotMatch(result.stdout + result.stderr, /漂移|无法对账/, '非本检出根必须静默');
      assert.equal(existsSync(path.join(root, 'FETCH_HEAD')), false, '裸仓里不得留下 fetch 痕迹');
    } finally {
      removePath(root);
    }
  }
);
