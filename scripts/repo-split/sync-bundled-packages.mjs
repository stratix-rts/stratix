#!/usr/bin/env node
/**
 * 文件职责：把仓内包（file: 依赖 ∧ bundleDependencies 收录的那些，以及它们的仓内运行依赖）
 * 以**真实目录副本**（vendored copy）形态同步进根 `node_modules/`。
 *
 * 背景（task_1798137952658_4，0.1.3 R3）：
 *   npm 发布 B 方案（root `bundleDependencies` + file: 依赖）产物级核对全绿，但消费端
 *   `npm i <tarball>` 后 `@stratix` 作用域内嵌半残 ⇒ MODULE_NOT_FOUND。clean-room 实证
 *   根因：**开发形态下 `node_modules/@stratix/*` 是符号链接**（npm workspaces / 手工链），
 *   `npm pack` 沿链接 realpath 取内容，产出 129 条 `package/../../..` 逃逸条目；
 *   npm 解包按安全策略丢弃越界成员 ⇒ 317 条内嵌只剩 188 条，严格解包器全剥。
 *   修法：发布前把内嵌面换成**真实目录副本**——pack 不再走链接，tarball 不再有 `..`。
 *
 * 形态自适应（同一脚本，两种运行形态都幂等）：
 *   · **真实目录形态**（npm ci 后的发布检出）：删旧副本 → 暂存目录重建 → 原子改名落位，
 *     副本内剔除 *.map 与 __tests__（与仓内包自身 files 白名单同口径）；
 *   · **dev 符号链接形态**（本仓开发工作树：`node_modules` 整体是符号链接，沙箱只读）：
 *     不改共享面（也改不动），如实记录链接指向；发布真相由核对器的 clean-room
 *     staging（从 `packages/*` 现搭真实副本再打包）承担，不依赖本地 node_modules 形态。
 *
 * 幂等性：每次全量重建（rm + 重建），重跑收敛到同一内容；无状态文件、无残留暂存目录
 * （暂存目录 `.<name>.sync-tmp` 结束时要么改名落位要么清掉）。
 *
 * 用法：
 *   node scripts/repo-split/sync-bundled-packages.mjs                     # 仓根
 *   node scripts/repo-split/sync-bundled-packages.mjs --manifest-root <dir>  # staging 用
 *   node scripts/repo-split/sync-bundled-packages.mjs --json               # 机器可读
 *
 * 退出码：0 = 同步完成（含 dev 符号链接形态的如实记录）；1 = 同步失败。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);

function argValue(flag, fallback) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const manifestRoot = path.resolve(argValue('--manifest-root', scriptRoot));
const jsonOut = args.includes('--json');
const notes = [];

/* 内嵌名单 = 根 manifest 的 file: 依赖 ∧ bundleDependencies 收录，再沿仓内运行依赖补齐闭包。 */
const pkg = JSON.parse(fs.readFileSync(path.join(manifestRoot, 'package.json'), 'utf8'));
const fileDeps = Object.entries(pkg.dependencies ?? {})
  .filter(([, spec]) => String(spec).startsWith('file:'))
  .map(([name, spec]) => ({ name, sourceDir: path.resolve(manifestRoot, String(spec).slice('file:'.length)) }));
const bundleList = Array.isArray(pkg.bundleDependencies) ? pkg.bundleDependencies : [];
const targets = fileDeps.filter((dep) => bundleList.includes(dep.name));
const packagesDir = path.join(manifestRoot, 'packages');
const localPackages = new Map();
if (fs.existsSync(packagesDir)) {
  for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const sourceDir = path.join(packagesDir, entry.name);
    const manifestPath = path.join(sourceDir, 'package.json');
    if (!fs.existsSync(manifestPath)) continue;
    const local = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    localPackages.set(local.name, { name: local.name, sourceDir });
  }
}
for (let index = 0; index < targets.length; index += 1) {
  const sourceManifest = JSON.parse(fs.readFileSync(path.join(targets[index].sourceDir, 'package.json'), 'utf8'));
  for (const name of Object.keys(sourceManifest.dependencies ?? {})) {
    const local = localPackages.get(name);
    if (local && !targets.some((target) => target.name === name)) targets.push(local);
  }
}

/** 与仓内包自身 files 白名单同口径：副本内不允许 *.map / __tests__（第二道防线，pack 侧还有第一道）。 */
function isExcluded(relative) {
  return relative.endsWith('.map') || relative.split(path.sep).includes('__tests__');
}

/** 递归复制（剔除规则见上），返回复制文件数。 */
function copyTree(from, to) {
  let count = 0;
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    const relative = path.relative(from, source);
    if (isExcluded(relative)) continue;
    if (entry.isDirectory()) {
      count += copyTree(source, target);
    } else if (entry.isFile()) {
      fs.copyFileSync(source, target);
      count += 1;
    }
  }
  return count;
}

/** 断言：目录树里没有 *.map / __tests__（重建后的复核，不信任复制过程的静默剔除）。 */
function assertClean(dir) {
  const bad = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const child = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '__tests__') bad.push(path.relative(dir, child));
        else walk(child);
      } else if (entry.name.endsWith('.map')) {
        bad.push(path.relative(dir, child));
      }
    }
  };
  walk(dir);
  return bad;
}

const results = [];
let failed = false;

for (const dep of targets) {
  const { name, sourceDir } = dep;
  const targetDir = path.join(manifestRoot, 'node_modules', ...name.split('/'));
  const entry = { name, mode: 'copy', files: 0 };

  if (!fs.existsSync(path.join(sourceDir, 'package.json'))) {
    entry.error = `源包目录读不到 package.json：${sourceDir}`;
    results.push(entry);
    failed = true;
    continue;
  }

  /* dev 符号链接形态探测：node_modules 或包作用域祖先是符号链接 ⇒ 开发解析面，不动共享面 */
  const nodeModules = path.join(manifestRoot, 'node_modules');
  const scopeDir = path.dirname(targetDir);
  const ancestorSymlink = (() => {
    for (const dir of [nodeModules, scopeDir]) {
      try {
        if (fs.lstatSync(dir).isSymbolicLink()) return dir;
      } catch {
        /* 不存在不算符号链接 */
      }
    }
    return null;
  })();
  const targetIsSymlink = (() => {
    try {
      return fs.lstatSync(targetDir).isSymbolicLink();
    } catch {
      return false;
    }
  })();

  if (ancestorSymlink || targetIsSymlink) {
    entry.mode = 'dev-symlink';
    try {
      entry.linkTarget = fs.realpathSync(targetDir);
    } catch {
      entry.linkTarget = null;
    }
    const linkPointsIntoThisRepo = entry.linkTarget !== null && entry.linkTarget === fs.realpathSync(sourceDir);
    entry.note = linkPointsIntoThisRepo
      ? 'dev 符号链接形态（仓内解析面），发布真相由 clean-room staging 承担'
      : `dev 符号链接形态，但链接指向非本仓包目录（${entry.linkTarget ?? '悬空'}）——不改共享面，发布走 clean-room`;
    notes.push(`${name}：${entry.note}`);
    results.push(entry);
    continue;
  }

  /* 真实目录形态：暂存目录重建 → 原子落位（幂等：每次全量重建） */
  const staging = `${targetDir}.sync-tmp`;
  try {
    fs.rmSync(staging, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(staging), { recursive: true });
    fs.mkdirSync(staging, { recursive: true });
    for (const file of ['package.json', 'README.md', 'LICENSE']) {
      const source = path.join(sourceDir, file);
      if (!fs.existsSync(source)) continue;
      fs.copyFileSync(source, path.join(staging, file));
      entry.files += 1;
    }
    if (fs.existsSync(path.join(sourceDir, 'dist'))) {
      entry.files += copyTree(path.join(sourceDir, 'dist'), path.join(staging, 'dist'));
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
    fs.renameSync(staging, targetDir);
  } catch (error) {
    entry.error = `同步失败：${error.message}`;
    results.push(entry);
    failed = true;
    continue;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }

  /* 断言：落位的是真实目录（不是符号链接）；解析合同成立；副本干净 */
  const lstat = fs.lstatSync(targetDir);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    entry.error = `落位后不是真实目录（lstat：${lstat.isSymbolicLink() ? 'symbolic link' : String(lstat.isFile())}）`;
    results.push(entry);
    failed = true;
    continue;
  }
  const sub = JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8'));
  const mainRelative = sub.main ?? 'index.js';
  if (!fs.existsSync(path.join(targetDir, mainRelative))) {
    entry.error = `解析合同不成立：main=${mainRelative} 在副本里不存在`;
    results.push(entry);
    failed = true;
    continue;
  }
  const dirty = assertClean(targetDir);
  if (dirty.length > 0) {
    entry.error = `副本不干净（*.map / __tests__）：${dirty.slice(0, 3).join(', ')}`;
    results.push(entry);
    failed = true;
    continue;
  }
  results.push(entry);
}

const summary = { ok: !failed, manifestRoot, results, notes };
if (jsonOut) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  for (const entry of results) {
    const head = entry.error ? `FAIL` : entry.mode === 'dev-symlink' ? 'link' : ' ok ';
    console.log(`[${head}] ${entry.name}（${entry.mode}）${entry.files ? ` ${entry.files} 个文件` : ''}${entry.error ? ` —— ${entry.error}` : ''}${entry.note ? ` —— ${entry.note}` : ''}`);
  }
  console.log(`结论：${summary.ok ? '同步完成' : '同步失败'}（${results.length} 个内嵌包）`);
}
process.exit(failed ? 1 : 0);
