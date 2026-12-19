#!/usr/bin/env node
/**
 * 文件职责：move manifest 零漂移核验器（npm 发包准备单，G2 重生成后的验收工具）。
 *
 *   核验口径（三条独立事实源互证）：
 *     A. 磁盘面   —— 递归扫描 src/（跳过符号链接，与生成器同口径）；
 *     B. git 索引 —— `git ls-files src`（生成器覆盖率自断言用的同一事实源）；
 *     C. manifest —— `scripts/repo-split/manifest.json` 本身。
 *
 *   零漂移判据（任一不成立即非零退出并逐条报出）：
 *     1. A 与 C 完全相等（盘面每个文件都在 manifest，manifest 没有盘面已不存在的路径）；
 *     2. B ⊆ C（git 跟踪的 src 文件逐条在 manifest；符号链接不在扫描面，跳过）；
 *     3. counts 与 files 重算一致；files 按路径字典序严格递增（稳定排序未破坏）。
 *
 *   用法：
 *     node scripts/repo-split/verify-move-manifest.mjs
 */

import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');
const SRC_DIR = join(REPO_ROOT, 'src');
const MANIFEST_PATH = join(REPO_ROOT, 'scripts/repo-split/manifest.json');

const toPosix = (p) => p.split('\\').join('/');
const relPath = (abs) => toPosix(relative(REPO_ROOT, abs));

function collectSrcFiles(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) collectSrcFiles(abs, acc);
    else if (entry.isFile()) acc.push(relPath(abs));
  }
  return acc;
}

function gitTrackedSrcFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--', 'src/'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  return out.split('\0').filter(Boolean).sort();
}

function isSymlinkPath(relFilePath) {
  try {
    return lstatSync(join(REPO_ROOT, relFilePath)).isSymbolicLink();
  } catch {
    return false;
  }
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const manifestPaths = manifest.files.map((f) => f.path);
const manifestSet = new Set(manifestPaths);

const diskFiles = collectSrcFiles(SRC_DIR).sort();
const diskSet = new Set(diskFiles);
const tracked = gitTrackedSrcFiles().filter((f) => !isSymlinkPath(f));

const problems = [];

// 1. 盘面 vs manifest
const onDiskNotInManifest = diskFiles.filter((f) => !manifestSet.has(f));
const inManifestNotOnDisk = manifestPaths.filter((f) => !diskSet.has(f));
for (const f of onDiskNotInManifest) problems.push(`盘面有而 manifest 无：${f}`);
for (const f of inManifestNotOnDisk) problems.push(`manifest 有而盘面无：${f}`);

// 2. git 索引 ⊆ manifest
const trackedNotInManifest = tracked.filter((f) => !manifestSet.has(f));
for (const f of trackedNotInManifest) problems.push(`git 跟踪而 manifest 无：${f}`);

// 3. counts 与 files 重算一致
const recounted = { server: 0, 'stratix-world': 0, contracts: 0 };
for (const item of manifest.files) {
  if (!(item.ownership in recounted)) problems.push(`归属值非法：${item.path} -> ${item.ownership}`);
  else recounted[item.ownership] += 1;
}
if (manifest.counts.total !== manifest.files.length) {
  problems.push(`counts.total=${manifest.counts.total} 与 files.length=${manifest.files.length} 不一致`);
}
for (const key of ['server', 'stratix-world', 'contracts']) {
  if (manifest.counts[key] !== recounted[key]) {
    problems.push(`counts.${key}=${manifest.counts[key]} 与重算 ${recounted[key]} 不一致`);
  }
}

// 4. 稳定排序（字典序严格递增 ⇒ 零重复）
for (let i = 1; i < manifestPaths.length; i += 1) {
  if (!(manifestPaths[i - 1] < manifestPaths[i])) {
    problems.push(`排序破坏或重复：${manifestPaths[i - 1]} 与 ${manifestPaths[i]}`);
  }
}

if (problems.length > 0) {
  console.error(`move manifest 漂移核验失败（${problems.length} 项）：`);
  for (const problem of problems.slice(0, 40)) console.error(`  - ${problem}`);
  if (problems.length > 40) console.error(`  …（其余 ${problems.length - 40} 项略）`);
  process.exit(1);
}

console.log(
  `move manifest 零漂移核验通过：盘面 ${diskFiles.length} = manifest ${manifest.files.length}` +
  `；git 索引 ${tracked.length} 全覆盖（符号链接除外）`,
);
console.log(
  `counts: contracts=${recounted.contracts} server=${recounted.server} stratix-world=${recounted['stratix-world']}`,
);
