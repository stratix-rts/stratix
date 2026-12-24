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
 *
 * 用法：
 *   node scripts/repo-split/npm-publish-verify.mjs                 # 两张脸全验（默认）
 *   node scripts/repo-split/npm-publish-verify.mjs --face root     # 只验直发面
 *   node scripts/repo-split/npm-publish-verify.mjs --face ci       # 只验 CI 面
 *   node scripts/repo-split/npm-publish-verify.mjs --manifest-root <dir>  # 清单层改指别处（夹具用）
 *   node scripts/repo-split/npm-publish-verify.mjs --json           # 机器可读汇总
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

function checkRootArtifact() {
  const section = '直发面（仓根 npm publish）· 产物层';
  const entryArtifact = path.join(manifestRoot, 'dist/stratix-gateway/index.js');
  if (!fs.existsSync(entryArtifact)) {
    skip(section, 'npm pack 实测清单', '缺后端产物（dist/stratix-gateway/index.js）⇒ 产物层未跑；发布流水线 CI 是先 build:backend 再核对，那条路上产物层一定跑');
    return;
  }

  const res = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: manifestRoot,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
  });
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
  for (const name of ['@stratix/task-engine', '@stratix/contracts']) {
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
 * 3. CI 面（pack-server --public）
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
 * 4. 跑起来
 * ------------------------------------------------------------------ */
if (face === 'both' || face === 'root') {
  checkRootManifest();
  checkRootArtifact();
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
