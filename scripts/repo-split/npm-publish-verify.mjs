#!/usr/bin/env node
/**
 * 文件职责：**发布面统一核对入口**（npm 直发面 + CI pack-server 面，两张脸一起验）。
 *
 * 背景（@since task_1798118563979_64，issue #225 engines 放宽 / #226 内嵌依赖）：
 *   发布流水线有**两张脸** ——
 *     · **直发面**：仓根 `npm publish`，用的是根 package.json（files 白名单 + bundleDependencies）；
 *     · **CI 面**：`.github/workflows/publish.yml` 走 `pack-server.mjs --public` 产 tarball，
 *       用的是 pack-server 自己派生的 manifest。
 *   两张脸**不是同一份 manifest**：engines / files / bin / 依赖各由不同地方决定。
 *   此前只有一个核对器（`scripts/npm-publish-verify.mjs`，只管 CI 面 tarball），
 *   直发面（真正 `npm publish` 用的那份 manifest）**没有任何门禁** ⇒
 *   #225 的 engines 放宽改了根 manifest，CI 面靠 pack-server 跟读才同步；
 *   #226 的 bundleDependencies 只落在根 manifest 上，没有产物级核对。
 *   本脚本把两张脸收进**一个入口**：谁要发布，先跑这一个。
 *
 * 核对分层（每层都报覆盖范围，不做「假绿」）：
 *   · **清单层**（manifest 级，纯读文件）：file: 依赖必须被 bundleDependencies 收录；
 *     engines 必须存在且当前 node/npm 满足；files 白名单不得含 dist/frontend；
 *     不得有 preinstall/postinstall；bundleDependencies 指向的包目录真实存在、
 *     其自身 files 白名单排除 *.map 与 __tests__。
 *   · **产物层**（artifact 级，npm pack 实测清单）：仓内包真被内嵌进 node_modules/@stratix/*；
 *     包内无 dist/frontend、无 __tests__、无自有产物 *.map；bin/LICENSE/README 在清单里。
 *     —— 产物层需要后端产物（dist/stratix-gateway/index.js）；没有就**显式跳过并报覆盖范围**，
 *     不静默当通过（发布流水线 CI 是先 build:backend 再核对，那条路上产物层一定跑）。
 *   · **CI 面**：pack-server --public 真打包 → tarball 交给既有核对器
 *     （`scripts/npm-publish-verify.mjs --tarball`，规则单一事实源，本脚本不复制规则）；
 *     再核对**两张脸一致**（engines 逐字相等、version 相等、
 *     doctor 的 engines 对账依赖面 `scripts/lib/engines-range.mjs` 必须随包走）。
 *   · **clean-room 消费端**（@since task_1798140367284_12）：清单层 / 产物层都证明不了
 *     「装出来真能 require」。dev 形态下 `node_modules/@stratix/*` 是符号链接，
 *     `npm pack` 沿 realpath 取内容会产出 `../` 逃逸条目（R1 实测 129 条），
 *     npm 解包按安全策略丢弃越界成员 ⇒ 消费端 MODULE_NOT_FOUND。
 *     本层**自建 staging 根**（真实目录副本，不是软链）：装配 → 跑真实 prepack
 *     （sync-bundled-packages）→ `npm pack` 真打包 → tarball 真装进临时消费者
 *     → `require.resolve('@stratix-rts/task-engine')` / `require.resolve('@stratix/contracts')`
 *     必须成功**且解析路径落在消费者 node_modules 内**（防沿祖先链逃逸兜底的假绿）。
 *     gating：只在「非 jest、未用 --manifest-root 指夹具、且 --face 不是 ci」时真跑 —— jest 夹具
 *     （unified-gate）有 120s 超时预算且没有 prepack 钩子依赖的脚本，装不下真包；
 *     clean-room 归 `publish-prep` / 裸调核对这条发布路径，跳过时显式报覆盖范围。
 *
 * 用法：
 *   node scripts/repo-split/npm-publish-verify.mjs                 # 两张脸全验 + clean-room（默认）
 *   node scripts/repo-split/npm-publish-verify.mjs --face root     # 只验直发面
 *   node scripts/repo-split/npm-publish-verify.mjs --face ci       # 只验 CI 面
 *   node scripts/repo-split/npm-publish-verify.mjs --manifest-root <dir>  # 清单层改指别处（夹具用；clean-room 会跳过）
 *   node scripts/repo-split/npm-publish-verify.mjs --json           # 机器可读汇总
 *
 * 环境变量：`STRATIX_CLEANROOM_TMPDIR` 可把 clean-room 的工作目录钉到指定处
 *   （默认 os.tmpdir()；沙箱类环境 /tmp 每命令独立时，钉到仓内 .stratix-scratch 便于留证）。
 *
 * 退出码：0 = 全部通过（跳过项会打印覆盖范围）；1 = 有核对项不成立；2 = 用法/环境错误。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { versionSatisfies } from '../lib/engines-range.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/* ------------------------------------------------------------------ *
 * 参数
 * ------------------------------------------------------------------ */
const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const face = argValue('--face', 'both');
const manifestRoot = path.resolve(argValue('--manifest-root', root));
const tarballArg = argValue('--tarball', '');
const jsonOut = args.includes('--json');
const cleanRoomExplicitSkip = args.includes('--skip-clean-room');
/* 工作根：CLI 参数 > 环境变量 > 进程 cwd（cwd 兜底已被实测：跑完 finally rmSync 自清理，git 零残留）。 */
const cleanRoomTmpRoot = path.resolve(
  argValue('--clean-room-tmpdir', '') || process.env.STRATIX_CLEANROOM_TMPDIR || '',
);

/* clean-room gating（选型理由见文件头注释）：
 * - `--manifest-root` 被显式指到别处 ⇒ 调用方在验夹具，不是验「真发布形态」，clean-room 无意义；
 * - jest worker 里跑 ⇒ unified-gate 用例 120s 超时装不下真构建+真安装；
 * - `--skip-clean-room` 给流水线留显式跳过口子。
 * 裸调 / `npm run publish-prep`（发布路径）= 真跑。 */
const underJest = Boolean(process.env.JEST_WORKER_ID);
const manifestRootOverridden = manifestRoot !== root;
const cleanRoomActive =
  !cleanRoomExplicitSkip && !underJest && !manifestRootOverridden && face !== 'ci';

if (!['both', 'root', 'ci'].includes(face)) {
  console.error(`[publish-verify] --face 只能是 both / root / ci，实为 ${face}`);
  process.exit(2);
}

/* ------------------------------------------------------------------ *
 * 核对结果收集
 * ------------------------------------------------------------------ */
const checks = [];
const notes = [];

function record(section, name, ok, detail) {
  checks.push({ section, name, ok: Boolean(ok), detail: detail ?? '' });
}
function skip(section, name, reason) {
  checks.push({ section, name, ok: null, detail: reason });
}

function readManifest(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
}

function readManifestFile(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function npmVersion() {
  const res = spawnSync('npm', ['--version'], { encoding: 'utf8' });
  return res.status === 0 ? res.stdout.trim() : null;
}

/* ------------------------------------------------------------------ *
 * clean-room 消费端断言 · 公共 helper
 * ------------------------------------------------------------------ */
/** 从命令 stdout 里抠 JSON（npm pack 等命令会先打人类可读行——逐个 '[' 试，找能整体解析成数组的起点）。 */
function parseJsonArrayFromOutput(stdout, what) {
  const positions = [];
  for (let index = stdout.indexOf('['); index >= 0; index = stdout.indexOf('[', index + 1)) {
    positions.push(index);
  }
  for (const position of positions) {
    try {
      const parsed = JSON.parse(stdout.slice(position));
      if (Array.isArray(parsed)) return parsed;
    } catch {
      /* 不是 JSON 数组起点，继续试下一个 '[' */
    }
  }
  throw new Error(`${what} 输出里找不到 JSON 数组`);
}

/** 判定目录是否为符号链接（dev 形态 node_modules/@stratix/* 是软链 ⇒ 必须换真实副本再打包）。 */
function isSymlinkDir(dir) {
  try {
    return fs.lstatSync(dir).isSymbolicLink();
  } catch {
    return false;
  }
}

/** 递归复制真实目录副本（不跟符号链接；源是软链时先 realpath 再拷）。 */
function copyRealDir(source, target) {
  const real = fs.realpathSync(source);
  fs.cpSync(real, target, { recursive: true, dereference: false, force: true });
}

/**
 * 构建一个仓内包（cjs + esm 双产物），镜像包自身 build 脚本（npm --prefix 会在
 * 共享检出里跑 npm ⇒ 直调 tsc，与夹具/jest 预算解耦）。返回 tail 输出（用于诊断）。
 */
function buildPackage(packageDir, packageRoot, log) {
  const tsc = path.join(packageRoot, 'node_modules/typescript/bin/tsc');
  const steps = [
    ['cjs', 'tsconfig.json'],
    ['esm', 'tsconfig.esm.json'],
  ];
  const tails = [];
  for (const [flavor, config] of steps) {
    const res = spawnSync(process.execPath, [tsc, '-p', config], { cwd: packageDir, encoding: 'utf8' });
    tails.push(`tsc ${flavor} exit=${res.status}`);
    if (res.status !== 0) tails.push((res.stderr || res.stdout || '').trim().split('\n').slice(-4).join(' | '));
  }
  fs.writeFileSync(path.join(packageDir, 'dist/esm/package.json'), '{"type":"module"}\n');
  const manifestScript = path.join(packageDir, 'scripts/write-dist-manifest.mjs');
  if (fs.existsSync(manifestScript)) {
    const res = spawnSync(process.execPath, [manifestScript], { cwd: packageDir, encoding: 'utf8' });
    tails.push(`write-dist-manifest exit=${res.status}`);
  }
  log?.push(...tails);
  return tails.every((line) => !line.startsWith('tsc') || line.endsWith('exit=0'));
}

/** 在指定目录跑真 `npm pack`（显式 --cache：沙箱只读 HOME 下默认 cacache 会 EROFS）。 */
function spawnNpmPack(cwd, cacheDir, dryRun) {
  const args = dryRun
    ? ['pack', '--dry-run', '--json', '--ignore-scripts']
    : ['pack', '--json', '--cache', cacheDir, '--no-audit', '--no-fund'];
  return spawnSync('npm', args, { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
}

/** 从 `npm pack --json` 输出里抠 tarball 文件名（人类可读行混在前面，逐个 '[' 试）。 */
function tarballFilenameFromPackOutput(stdout) {
  const parsed = parseJsonArrayFromOutput(stdout, 'npm pack');
  const filename = parsed?.[0]?.filename;
  if (!filename) throw new Error(`npm pack 输出里没有 filename：${stdout.slice(0, 200)}`);
  return filename;
}

/* ------------------------------------------------------------------ *
 * 1. 直发面 · 清单层
 * ------------------------------------------------------------------ */
function checkRootManifest() {
  const section = '直发面（仓根 npm publish）· 清单层';
  let pkg;
  try {
    pkg = readManifest(manifestRoot);
  } catch (error) {
    record(section, '读得到根 package.json', false, `读不到 ${path.join(manifestRoot, 'package.json')}：${error.message}`);
    return null;
  }
  record(section, '读得到根 package.json', true, `${pkg.name}@${pkg.version}`);

  /* ① file: 依赖必须被 bundleDependencies 收录（#226 的核心不变量） */
  const fileDeps = Object.entries(pkg.dependencies ?? {}).filter(([, spec]) => String(spec).startsWith('file:'));
  const bundleList = Array.isArray(pkg.bundleDependencies) ? pkg.bundleDependencies : [];
  const missingBundle = fileDeps.map(([name]) => name).filter((name) => !bundleList.includes(name));
  record(
    section,
    'file: 依赖全被 bundleDependencies 收录',
    missingBundle.length === 0,
    missingBundle.length === 0
      ? `${fileDeps.length} 个 file: 依赖已收录`
      : `未收录：${missingBundle.join(', ')}`,
  );

  /* ② bundleDependencies 指向的包真实存在、名字对得上、其自身白名单排除 map 与 __tests__ */
  for (const [name, spec] of fileDeps) {
    const pkgDir = path.resolve(manifestRoot, String(spec).slice('file:'.length));
    if (!fs.existsSync(path.join(pkgDir, 'package.json'))) {
      record(section, `内嵌包目录存在：${name}`, false, `找不到 ${pkgDir}/package.json`);
      continue;
    }
    const sub = readManifest(pkgDir);
    const files = Array.isArray(sub.files) ? sub.files : [];
    const excludesMap = files.some((entry) => entry.replace(/^!/, '').includes('.map'));
    const excludesTests = files.some((entry) => entry.replace(/^!/, '').includes('__tests__'));
    record(
      section,
      `内嵌包目录存在且名字对得上：${name}`,
      sub.name === name,
      `目录 ${path.relative(manifestRoot, pkgDir) || '.'}，包名 ${sub.name}`,
    );
    record(
      section,
      `内嵌包自身白名单排除 *.map 与 __tests__：${name}`,
      excludesMap && excludesTests,
      `files=${JSON.stringify(files)}`,
    );
  }

  /* ③ engines 存在且当前 node / npm 满足（比较器与 doctor 同源） */
  const engines = pkg.engines ?? {};
  const nodeRange = engines.node;
  const npmRange = engines.npm;
  record(section, 'engines.node / engines.npm 都在', Boolean(nodeRange && npmRange), `engines=${JSON.stringify(engines)}`);
  if (nodeRange) {
    record(
      section,
      '当前 node 满足 engines.node',
      versionSatisfies(process.version, nodeRange),
      `node ${process.version} vs ${nodeRange}`,
    );
  }
  if (npmRange) {
    const currentNpm = npmVersion();
    record(
      section,
      '当前 npm 满足 engines.npm',
      currentNpm ? versionSatisfies(currentNpm, npmRange) : false,
      currentNpm ? `npm ${currentNpm} vs ${npmRange}` : '读不到 npm 版本',
    );
  }

  /* ④ files 白名单不得含 dist/frontend（npm 只发服务端面） */
  const frontendEntries = (pkg.files ?? [])
    .map((entry) => entry.replace(/^!/, ''))
    .filter((entry) => entry.startsWith('dist/frontend'));
  record(section, 'files 白名单不含 dist/frontend', frontendEntries.length === 0, frontendEntries.join(', ') || '无');

  /* ⑤ 供应链面：无 preinstall / postinstall（与 CI 面核对器同口径） */
  const hooks = ['preinstall', 'postinstall'].filter((hook) => pkg.scripts?.[hook]);
  record(section, '无 preinstall / postinstall', hooks.length === 0, hooks.join(', ') || '无');
}

/* ------------------------------------------------------------------ *
 * 2. 直发面 · 产物层（npm pack 实测清单）
 * ------------------------------------------------------------------ */

/** 从 npm pack 的 stdout 里抠出 JSON 数组（prepare 钩子会先打人类可读行）。 */
function parsePackJson(stdout) {
  const positions = [];
  for (let index = stdout.indexOf('['); index >= 0; index = stdout.indexOf('[', index + 1)) {
    positions.push(index);
  }
  for (const position of positions) {
    try {
      const parsed = JSON.parse(stdout.slice(position));
      if (Array.isArray(parsed) && parsed[0]?.files) return parsed;
    } catch {
      /* 不是 JSON 数组起点，继续试下一个 '[' */
    }
  }
  throw new Error('npm pack --dry-run --json 输出里找不到 JSON 数组');
}

function stageRootArtifactForSymlinks() {
  const names = ['@stratix-rts/task-engine', '@stratix/contracts'];
  const hasSymlink = names.some((name) => isSymlinkDir(path.join(manifestRoot, 'node_modules', ...name.split('/'))));
  if (!hasSymlink) return null;

  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-root-artifact-'));
  const copy = (source, target, dereference = true) => {
    if (!fs.existsSync(source)) return;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.cpSync(source, target, { recursive: true, dereference });
  };
  for (const entry of ['package.json', 'README.md', 'LICENSE', 'index.html', 'bin', 'dist', 'packages', 'scripts']) {
    copy(path.join(manifestRoot, entry), path.join(stage, entry));
  }
  const stagedManifestPath = path.join(stage, 'package.json');
  const stagedManifest = readManifestFile(stagedManifestPath);
  /* 本层显式忽略生命周期；prepare 也不能在裁剪后的临时副本里执行。 */
  stagedManifest.scripts = {};
  fs.writeFileSync(stagedManifestPath, `${JSON.stringify(stagedManifest, null, 2)}\n`);
  for (const name of names) {
    const source = path.join(manifestRoot, 'node_modules', ...name.split('/'));
    if (fs.existsSync(source)) copy(fs.realpathSync(source), path.join(stage, 'node_modules', ...name.split('/')), false);
  }
  copy(path.join(manifestRoot, 'node_modules/mitt'), path.join(stage, 'node_modules/mitt'), false);
  return stage;
}

function checkRootArtifact() {
  const section = '直发面（仓根 npm publish）· 产物层';
  const entryArtifact = path.join(manifestRoot, 'dist/stratix-gateway/index.js');
  if (!fs.existsSync(entryArtifact)) {
    skip(section, 'npm pack 实测清单', '缺后端产物（dist/stratix-gateway/index.js）⇒ 产物层未跑；发布流水线 CI 是先 build:backend 再核对，那条路上产物层一定跑');
    return;
  }

  /* dev 软链不能沿 realpath 直接 pack；临时真实副本复现发布检出的目录形态，不改共享依赖。 */
  const packStage = stageRootArtifactForSymlinks();
  const res = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: packStage ?? manifestRoot,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
  if (packStage) fs.rmSync(packStage, { recursive: true, force: true });
  if (res.status !== 0) {
    record(section, 'npm pack --dry-run 跑得通', false, (res.stderr || '').trim().slice(0, 400));
    return;
  }
  record(section, 'npm pack --dry-run 跑得通', true, '清单已取');

  let files;
  try {
    files = parsePackJson(res.stdout)[0].files.map((file) => file.path);
  } catch (error) {
    record(section, 'npm pack 输出可解析', false, error.message);
    return;
  }

  const frontend = files.filter((file) => file.startsWith('dist/frontend/'));
  record(section, '产物不含 dist/frontend', frontend.length === 0, frontend.slice(0, 5).join(', ') || '0 条');

  const tests = files.filter((file) => file.includes('/__tests__/'));
  record(section, '产物不含 __tests__', tests.length === 0, tests.slice(0, 5).join(', ') || '0 条');

  /* 自有产物不得带 map；第三方内嵌依赖（node_modules/**）的 map 单独计数，不判失败 */
  const ownMaps = files.filter((file) => (file.startsWith('dist/') || file.startsWith('packages/')) && file.endsWith('.map'));
  const thirdPartyMaps = files.filter((file) => file.startsWith('node_modules/') && file.endsWith('.map'));
  record(section, '自有产物不含 *.map', ownMaps.length === 0, ownMaps.slice(0, 5).join(', ') || '0 条');
  if (thirdPartyMaps.length > 0) {
    notes.push(`第三方内嵌依赖自带 ${thirdPartyMaps.length} 个 *.map（node_modules/…）：${thirdPartyMaps.join(', ')} —— npm 内嵌第三方包时按它自己的 files 白名单带进来，本仓管不到`);
  }

  /* 仓内包必须真被内嵌（bundleDependencies 不是空跑） */
  for (const name of ['@stratix-rts/task-engine', '@stratix/contracts']) {
    const manifestHit = `node_modules/${name}/package.json`;
    const entryHit = `node_modules/${name}/dist/cjs/index.js`;
    record(
      section,
      `仓内包真被内嵌：${name}`,
      files.includes(manifestHit) && files.includes(entryHit),
      `清单里有 ${files.includes(manifestHit) ? 'package.json' : '（无 package.json）'} / ${files.includes(entryHit) ? 'dist/cjs/index.js' : '（无入口）'}`,
    );
  }

  /* 发布面的门面文件必须在清单里 */
  for (const required of ['bin/stratix.js', 'LICENSE', 'README.md']) {
    record(section, `清单含 ${required}`, files.includes(required), files.includes(required) ? '在' : '缺');
  }
}

/* ------------------------------------------------------------------ *
 * 3. clean-room 消费端（真 staging 根 + 真打包 + 真安装 + require.resolve 探针）
 * ------------------------------------------------------------------ */
function checkCleanRoomConsumer() {
  const section = 'clean-room 消费端（真实目录副本 → 真打包 → 真安装 → require.resolve）';
  const log = [];
  const workRoot = fs.mkdtempSync(path.join(cleanRoomTmpRoot, 'stratix-cleanroom-'));
  try {
    /* ① staging 根：包源码副本 + 门面 + scripts 面（prepack 钩子要跑 sync 脚本） */
    const stage = path.join(workRoot, 'stage');
    fs.mkdirSync(stage, { recursive: true });
    const rootPkg = readManifest(root);
    const rootScripts = rootPkg.scripts ?? {};
    const minimalScripts = {};
    if (Object.prototype.hasOwnProperty.call(rootScripts, 'prepack')) {
      minimalScripts.prepack = rootScripts.prepack;
    }
    if (Object.prototype.hasOwnProperty.call(rootScripts, 'sync:bundled-packages')) {
      minimalScripts['sync:bundled-packages'] = rootScripts['sync:bundled-packages'];
    }
    const stagedManifest = {
      name: rootPkg.name,
      version: rootPkg.version,
      license: rootPkg.license,
      files: rootPkg.files,
      bundleDependencies: rootPkg.bundleDependencies,
      dependencies: rootPkg.dependencies,
      engines: rootPkg.engines,
      bin: rootPkg.bin,
      scripts: minimalScripts,
    };
    fs.writeFileSync(path.join(stage, 'package.json'), `${JSON.stringify(stagedManifest, null, 2)}\n`);
    for (const entry of ['README.md', 'LICENSE', 'index.html']) {
      const source = path.join(root, entry);
      if (fs.existsSync(source)) fs.copyFileSync(source, path.join(stage, entry));
    }
    if (fs.existsSync(path.join(root, 'bin'))) copyRealDir(path.join(root, 'bin'), path.join(stage, 'bin'));
    copyRealDir(path.join(root, 'scripts/repo-split'), path.join(stage, 'scripts/repo-split'));
    for (const name of ['task-engine', 'contracts']) {
      copyRealDir(path.join(root, `packages/${name}`), path.join(stage, `packages/${name}`));
    }

    /* ② 构建两包产物（夹具源码副本里没有 dist ⇒ mirror 包自身 build 口径补出来） */
    for (const name of ['task-engine', 'contracts']) {
      const ok = buildPackage(path.join(stage, `packages/${name}`), root, log);
      record(section, `夹具构建仓内包：${name}`, ok, log.join(' | ').slice(-240));
    }

    /* ③ 装配真实目录副本（dev 形态是软链，sync 在软链形态会如实跳过 ⇒ staging 里手工装） */
    fs.mkdirSync(path.join(stage, 'node_modules/@stratix'), { recursive: true });
    copyRealDir(path.join(root, 'node_modules/mitt'), path.join(stage, 'node_modules/mitt'));
    for (const name of ['task-engine', 'contracts']) {
      const packageDir = path.join(stage, `packages/${name}`);
      const installedName = readManifest(packageDir).name;
      copyRealDir(packageDir, path.join(stage, 'node_modules', ...installedName.split('/')));
    }

    /* ④ 真打包（不 --ignore-scripts ⇒ prepack 挂线真实走 sync-bundled-packages） */
    const packRes = spawnNpmPack(stage, path.join(workRoot, 'npm-cache'), false);
    const tarballName = packRes.status === 0 ? safeTarballName(packRes.stdout) : null;
    record(
      section,
      'staging 根 npm pack 跑得通（真实 prepack 挂线）',
      packRes.status === 0,
      packRes.status === 0
        ? `tarball ${tarballName}`
        : (packRes.stderr || packRes.stdout || '').trim().split('\n').slice(-4).join(' | ').slice(0, 400),
    );
    if (packRes.status !== 0 || !tarballName) return;

    const tarball = path.join(stage, tarballName);

    /* ⑤ tar 产物审计：无 `..` 逃逸条目（R1 根因的直接回归断言），内嵌文件数与真实副本对账 */
    const entries = tarEntries(tarball);
    if (!entries) {
      skip(section, 'tarball 无 `..` 逃逸条目', '系统 tar 不可用 ⇒ 产物审计未跑（require.resolve 探针仍是硬门）');
      skip(section, '内嵌文件数与真实副本一致', '系统 tar 不可用 ⇒ 产物审计未跑');
    } else {
      const escaped = entries.filter((entry) => entry.includes('..'));
      record(section, 'tarball 无 `..` 逃逸条目', escaped.length === 0, escaped.length === 0 ? `${entries.length} 条全干净` : escaped.slice(0, 5).join(', '));
      for (const name of ['task-engine', 'contracts']) {
        /* 内嵌副本经过 npm 的子包 files 白名单；基线也跑真实子包 pack，不能拿含源码的开发目录计数。 */
        const packageDir = path.join(stage, `packages/${name}`);
        const installedName = readManifest(packageDir).name;
        const prefix = `package/node_modules/${installedName}/`;
        const embedded = entries
          .filter((entry) => !entry.endsWith('/') && entry.startsWith(prefix))
          .map((entry) => entry.slice(prefix.length))
          .sort();
        const packagePack = spawnNpmPack(packageDir, path.join(workRoot, 'npm-cache-package'), true);
        const expected = packagePack.status === 0
          ? parseJsonArrayFromOutput(packagePack.stdout, `${name} npm pack`)[0].files.map((file) => file.path).sort()
          : [];
        const missing = expected.filter((file) => !embedded.includes(file));
        const extra = embedded.filter((file) => !expected.includes(file));
        record(
          section,
          `内嵌文件数与真实副本一致：${name}`,
          packagePack.status === 0 && embedded.length > 0 && missing.length === 0 && extra.length === 0,
          `tarball 内嵌 ${embedded.length} 个文件 / 子包发布清单 ${expected.length} 个` +
            (missing.length || extra.length ? `；缺 ${missing.slice(0, 3).join(', ') || '无'}；多 ${extra.slice(0, 3).join(', ') || '无'}` : ''),
        );
      }
    }

    /* ⑥ 消费者：tarball 真安装（联网装齐注册表运行时依赖，不用 --offline） */
    const consumer = path.join(workRoot, 'consumer');
    fs.mkdirSync(consumer, { recursive: true });
    fs.writeFileSync(path.join(consumer, 'package.json'), `${JSON.stringify({ name: 'cleanroom-consumer', version: '1.0.0', private: true }, null, 2)}\n`);
    const installRes = spawnSync('npm', ['install', tarball, '--no-audit', '--no-fund', '--cache', path.join(workRoot, 'npm-cache-consumer')], {
      cwd: consumer,
      encoding: 'utf8',
      maxBuffer: 128 * 1024 * 1024,
    });
    record(
      section,
      'tarball 真安装进临时消费者',
      installRes.status === 0,
      installRes.status === 0 ? 'npm install 退出码 0' : (installRes.stderr || installRes.stdout || '').trim().split('\n').slice(-4).join(' | ').slice(0, 400),
    );
    if (installRes.status !== 0) return;

    /* ⑦ require.resolve 探针（cwd 锁死在装好的 stratix 包目录内）：必须解析成功**且落在消费者里**。
     * why 锁 cwd：bundleDependencies 的内容装在 `node_modules/stratix/node_modules/@stratix/*`
     *   或 `@stratix-rts/*`（嵌套子树）；从消费者根裸 resolve 只沿祖先链爬，够不到包子树，
     *   会一路兜底到开发机的共享检出（实测假绿：inside=false）。cwd 钉进包子树才复现消费端真相。 */
    const probe = [
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      'const consumerDir = fs.realpathSync(process.cwd());',
      'const names = ["@stratix-rts/task-engine", "@stratix/contracts"];',
      'let bad = 0;',
      'for (const name of names) {',
      '  try {',
      '    const resolved = require.resolve(name);',
      '    const inside = resolved.startsWith(consumerDir + path.sep);',
      '    console.log(`RESOLVE ${name} ${resolved} inside=${inside}`);',
      '    if (!inside) { bad = 1; } else { require(name); }',
      '  } catch (error) {',
      '    console.log(`RESOLVE ${name} ERROR ${error.code ?? error.message}`);',
      '    bad = 1;',
      '  }',
      '}',
      'process.exit(bad);',
    ].join('\n');
    const probeCwd = path.join(consumer, 'node_modules', 'stratix');
    const probeRes = spawnSync(process.execPath, ['-e', probe], { cwd: probeCwd, encoding: 'utf8' });
    const lines = (probeRes.stdout || '').trim().split('\n').filter(Boolean);
    for (const name of ['@stratix-rts/task-engine', '@stratix/contracts']) {
      const line = lines.find((entry) => entry.includes(name));
      const inside = line ? line.includes('inside=true') : false;
      record(
        section,
        `消费者 require.resolve：${name}`,
        probeRes.status === 0 && inside,
        line ? line.slice(0, 200) : (probeRes.stderr || '').trim().split('\n').slice(-3).join(' | ').slice(0, 200),
      );
    }
    notes.push(`clean-room 摘要：${lines.join(' / ') || '（探针无输出）'}`);
  } finally {
    fs.rmSync(workRoot, { recursive: true, force: true });
  }
}

/** `npm pack --json` 输出 → tarball 文件名（人类可读行混排时逐个 '[' 试）。 */
function safeTarballName(stdout) {
  try {
    return tarballFilenameFromPackOutput(stdout);
  } catch {
    const match = stdout.match(/([\w.@/-]+\.tgz)/);
    return match ? match[1] : null;
  }
}

/** tar 列表（系统 tar `-tf`）。tar 不可用时返回 null（调用方显式跳过对账，解析探针仍是硬门）。 */
function tarEntries(tarball) {
  const res = spawnSync('tar', ['-tf', tarball], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (res.status !== 0) return null;
  return res.stdout.split('\n').map((line) => line.trim()).filter(Boolean);
}

/* ------------------------------------------------------------------ *
 * 4. CI 面（pack-server --public）
 * ------------------------------------------------------------------ */
function checkCiFace() {
  const section = 'CI 面（pack-server --public）';
  const hasBackend = fs.existsSync(path.join(root, 'dist/stratix-gateway/index.js'));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-publish-verify-'));
  const packArgs = [
    path.join(root, 'scripts/repo-split/pack-server.mjs'),
    '--public',
    '--out-dir',
    outDir,
    ...(hasBackend ? [] : ['--skip-pack']),
  ];
  const res = spawnSync(process.execPath, packArgs, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

  const stagedManifest = path.join(outDir, 'stage/package.json');
  if (res.status !== 0 || !fs.existsSync(stagedManifest)) {
    record(section, 'pack-server --public 跑得通', false, (res.stderr || res.stdout || '').trim().slice(0, 400));
    fs.rmSync(outDir, { recursive: true, force: true });
    return;
  }
  record(section, 'pack-server --public 跑得通', true, hasBackend ? '含产物打包' : '无后端产物 ⇒ 只派生 manifest（--skip-pack）');

  const staged = readManifestFile(stagedManifest);
  const rootPkg = readManifest(root);

  /* ① 两张脸一致：engines 逐字相等（#225 的单一事实源就在根 manifest） */
  const sameEngines = JSON.stringify(staged.engines ?? null) === JSON.stringify(rootPkg.engines ?? null);
  record(
    section,
    'CI 面 engines 与根 manifest 逐字相等',
    sameEngines,
    `CI=${JSON.stringify(staged.engines)} / 根=${JSON.stringify(rootPkg.engines)}`,
  );

  /* ② 两张脸一致：version 相等 */
  record(section, 'CI 面 version 与根 manifest 相等', staged.version === rootPkg.version, `CI=${staged.version} / 根=${rootPkg.version}`);

  /* ③ 公开包元数据（与既有 tarball 核对器同口径） */
  record(section, '公开包包名为 stratix', staged.name === 'stratix', `实为 ${staged.name}`);
  record(section, '公开包非 private', staged.private !== true, `private=${JSON.stringify(staged.private)}`);
  record(section, '公开包 license 为 MIT', staged.license === 'MIT', `实为 ${JSON.stringify(staged.license)}`);
  record(section, '公开包有 repository', Boolean(staged.repository), JSON.stringify(staged.repository));
  record(section, '公开包 bin.stratix = bin/stratix.js', staged.bin?.stratix === 'bin/stratix.js', JSON.stringify(staged.bin));

  /* ④ doctor 的 engines 对账依赖面必须随包走（装出来的 stratix doctor 才跑得起来） */
  const stagedFiles = staged.files ?? [];
  for (const required of ['scripts/lib/engines-range.mjs', 'scripts/doctor.mjs']) {
    record(section, `CI 面 files 白名单含 ${required}`, stagedFiles.includes(required), stagedFiles.join(', '));
  }

  /* ⑤ tarball 核对（规则沿用既有核对器，单一事实源） */
  const tarball = tarballArg
    ? path.resolve(tarballArg)
    : (() => {
        const name = fs.readdirSync(outDir).find((entry) => entry.endsWith('.tgz'));
        return name ? path.join(outDir, name) : null;
      })();
  if (!tarball) {
    skip(section, 'tarball 逐项核对', '本次没产出 tarball（缺后端产物 ⇒ pack-server --skip-pack）');
    fs.rmSync(outDir, { recursive: true, force: true });
    return;
  }
  const verify = spawnSync(process.execPath, [path.join(root, 'scripts/npm-publish-verify.mjs'), '--tarball', tarball], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  record(
    section,
    'tarball 逐项核对（既有核对器：必含/禁含/执行位/manifest 字段）',
    verify.status === 0,
    verify.status === 0
      ? `通过（${path.basename(tarball)}）`
      : (verify.stderr || verify.stdout || '').trim().split('\n').slice(-6).join(' | '),
  );

  fs.rmSync(outDir, { recursive: true, force: true });
}

/* ------------------------------------------------------------------ *
 * 5. 跑起来
 * ------------------------------------------------------------------ */
if (face === 'both' || face === 'root') {
  checkRootManifest();
  checkRootArtifact();
}
if (cleanRoomActive) {
  checkCleanRoomConsumer();
} else {
  const why = cleanRoomExplicitSkip
    ? '调用方显式 --skip-clean-room'
    : underJest
      ? 'jest worker 内（unified-gate 120s 预算装不下真构建+真安装）；clean-room 归 publish-prep / 裸调核对这条发布路径'
      : manifestRootOverridden
        ? '--manifest-root 被指到夹具 ⇒ 本次验的是夹具形态，clean-room 只对真发布形态有意义'
        : '--face ci ⇒ 本调用只验 CI 面，消费端归直发路径';
  const scope = face === 'ci' ? '本调用只验 CI 面' : '直发面清单层 + 产物层已跑，消费端可解析性由本层兜底';
  skip('clean-room 消费端（真实目录副本 → 真打包 → 真安装 → require.resolve）', 'clean-room 消费端探针', `跳过：${why}；${scope}`);
}
if (face === 'both' || face === 'ci') {
  checkCiFace();
}

const failures = checks.filter((check) => check.ok === false);
const skipped = checks.filter((check) => check.ok === null);

if (jsonOut) {
  console.log(JSON.stringify({
    ok: failures.length === 0,
    face,
    manifestRoot,
    checks,
    notes,
  }, null, 2));
} else {
  console.log('='.repeat(72));
  console.log('发布面统一核对（直发面 + CI 面）');
  console.log('='.repeat(72));
  let currentSection = '';
  for (const check of checks) {
    if (check.section !== currentSection) {
      currentSection = check.section;
      console.log(`\n【${currentSection}】`);
    }
    const mark = check.ok === null ? 'skip' : check.ok ? ' ok ' : 'FAIL';
    console.log(`  [${mark}] ${check.name}${check.detail ? ` —— ${check.detail}` : ''}`);
  }
  if (notes.length > 0) {
    console.log('\n【说明】');
    for (const note of notes) console.log(`  · ${note}`);
  }
  console.log(
    `\n结论：${failures.length === 0 ? '全部通过' : `${failures.length} 项不成立`}` +
      `（核对 ${checks.length} 项，跳过 ${skipped.length} 项 —— 跳过项已在上方标注覆盖范围）`,
  );
}

process.exit(failures.length === 0 ? 0 : 1);
