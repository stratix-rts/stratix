#!/usr/bin/env node
/**
 * task_238：@stratix-rts/task-engine 的 dist 构建指纹（源码确定性摘要）。
 *
 * 事故背景（4c093207 发布）：自动驾驶切 commit 后直接 tsx 启动，包 exports 指向 dist，
 * dist 仍是旧构建 → 「health 新 commit + 运行包旧代码」。本脚本把**源码内容**的
 * sha256 摘要写进 dist/build-manifest.json，运行期/门禁据此对比当前源码，识别旧 dist。
 *
 * 指纹口径（与 src/stratix-gateway/service/task-engine-build-evidence.ts 保持一致，
 * 由跨实现一致性测试锁定）：遍历 src/ 全部常规文件，按 posix 相对路径排序，
 * 逐文件 sha256(content)，再对 `path\0hash\1` 序列整体 sha256。
 * 只用内容、不 mtime、不 git —— 同一源码重复构建得到字节级相同的清单。
 *
 * 用法：
 *   node scripts/write-dist-manifest.mjs                 # 构建后写清单（默认本包）
 *   node scripts/write-dist-manifest.mjs --check         # 只校验：fresh 退出 0，否则非零
 *   node scripts/write-dist-manifest.mjs --package-dir <目录>
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MANIFEST_ALGORITHM = 'task-engine-src-sha256-v1';
export const MANIFEST_FILENAME = 'build-manifest.json';
export const PACKAGE_NAME = '@stratix-rts/task-engine';

const DEFAULT_PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex');
}

/**
 * 遍历 src/ 下全部常规文件，产出按路径排序的 [{path, hash}]。
 * path 是 posix 分隔的相对路径（跨平台稳定）；hash 是文件内容的 sha256。
 */
export function listSourceEntries(srcDir) {
  const entries = [];
  const visit = (directory, prefix) => {
    let dirents;
    try {
      dirents = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      throw new Error(`源码目录不可读：${directory}：${error instanceof Error ? error.message : String(error)}`);
    }
    for (const dirent of dirents) {
      const relative = prefix ? `${prefix}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        visit(path.join(directory, dirent.name), relative);
        continue;
      }
      if (dirent.isFile()) {
        entries.push({ path: relative, hash: sha256Hex(readFileSync(path.join(directory, dirent.name))) });
      }
    }
  };
  visit(srcDir, '');
  if (entries.length === 0) {
    throw new Error(`源码目录为空：${srcDir}`);
  }
  entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return entries;
}

/** 对排序后的 [{path, hash}] 计算整体指纹（64 位 hex）。 */
export function fingerprintOf(entries) {
  const hash = createHash('sha256');
  for (const entry of entries) {
    hash.update(`${entry.path}\u0000${entry.hash}\u0001`, 'utf8');
  }
  return hash.digest('hex');
}

function manifestPathOf(packageDir) {
  return path.join(packageDir, 'dist', MANIFEST_FILENAME);
}

/**
 * 读取并校验 dist 清单。返回 {kind:'ok'|'missing'|'unreadable', ...}；
 * unreadable 覆盖：JSON 损坏、algorithm 不符、fingerprint 不是 64 位 hex。
 */
export function readDistManifest(packageDir) {
  const manifestPath = manifestPathOf(packageDir);
  if (!existsSync(manifestPath)) {
    return { kind: 'missing', manifestPath };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return {
      kind: 'unreadable',
      manifestPath,
      detail: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const valid =
    parsed !== null &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    parsed.algorithm === MANIFEST_ALGORITHM &&
    typeof parsed.fingerprint === 'string' &&
    /^[0-9a-f]{64}$/.test(parsed.fingerprint);
  if (!valid) {
    return {
      kind: 'unreadable',
      manifestPath,
      detail: `缺少合法的 algorithm=${MANIFEST_ALGORITHM} 与 64 位 hex fingerprint`,
    };
  }
  return { kind: 'ok', manifestPath, manifest: parsed };
}

/**
 * 核对一个包目录的 dist 是否与当前源码一致（fresh）。
 * 返回 {status, fresh, sourceFingerprint, distFingerprint, detail}：
 *   fresh=true                      dist 与源码一致
 *   fresh=false                     stale：旧 dist + 新 src
 *   fresh=null                      无法核实（缺 manifest / 损坏 / 无源码 / 源码不可读）
 */
export function verifyPackageDist(packageDir) {
  const result = {
    packageDir,
    status: null,
    fresh: null,
    sourceFingerprint: null,
    distFingerprint: null,
    detail: '',
  };
  const srcDir = path.join(packageDir, 'src');
  if (!existsSync(srcDir)) {
    result.status = 'source-missing';
    result.detail = `无源码目录（${srcDir}）：无源码拓扑无法核实构建新鲜度，不得视为 fresh`;
    return result;
  }
  let entries;
  try {
    entries = listSourceEntries(srcDir);
  } catch (error) {
    result.status = 'source-unreadable';
    result.detail = error instanceof Error ? error.message : String(error);
    return result;
  }
  result.sourceFingerprint = fingerprintOf(entries);
  const manifestRead = readDistManifest(packageDir);
  if (manifestRead.kind === 'missing') {
    result.status = 'dist-manifest-missing';
    result.detail = `${manifestRead.manifestPath} 缺失：dist 早于指纹门禁构建，或未走标准构建链`;
    return result;
  }
  if (manifestRead.kind === 'unreadable') {
    result.status = 'dist-manifest-unreadable';
    result.detail = `${manifestRead.manifestPath} 不可读/不合法：${manifestRead.detail}`;
    return result;
  }
  result.distFingerprint = manifestRead.manifest.fingerprint;
  if (manifestRead.manifest.fingerprint === result.sourceFingerprint) {
    result.status = 'fresh';
    result.fresh = true;
    result.detail = `dist 指纹与源码指纹一致：${result.sourceFingerprint}（${entries.length} 个源文件）`;
  } else {
    result.status = 'stale';
    result.fresh = false;
    result.detail =
      `dist 指纹 ${manifestRead.manifest.fingerprint} 与源码指纹 ${result.sourceFingerprint} 不一致：` +
      '旧 dist + 新 src，必须重新构建后才能发布';
  }
  return result;
}

/** 构建产物侧动作：计算当前源码指纹并把清单写进 dist/。同一源码重复写入字节相同。 */
export function writeDistManifest(packageDir) {
  const entries = listSourceEntries(path.join(packageDir, 'src'));
  const fingerprint = fingerprintOf(entries);
  const manifest = {
    packageName: PACKAGE_NAME,
    algorithm: MANIFEST_ALGORITHM,
    fingerprint,
    fileCount: entries.length,
    files: entries,
  };
  const distDir = path.join(packageDir, 'dist');
  mkdirSync(distDir, { recursive: true });
  const manifestPath = manifestPathOf(packageDir);
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { manifestPath, fingerprint, fileCount: entries.length };
}

function parseArgs(argv) {
  let check = false;
  let packageDir = DEFAULT_PACKAGE_DIR;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--check') {
      check = true;
      continue;
    }
    if (flag === '--package-dir') {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) throw new Error('--package-dir 缺少值');
      packageDir = path.resolve(value);
      index += 1;
      continue;
    }
    throw new Error(`未知参数：${flag}`);
  }
  return { check, packageDir };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`用法错误：${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
    return;
  }
  try {
    if (options.check) {
      const verdict = verifyPackageDist(options.packageDir);
      console.log(
        `[task-engine dist] status=${verdict.status} fresh=${verdict.fresh} ` +
          `source=${verdict.sourceFingerprint ?? 'n/a'} dist=${verdict.distFingerprint ?? 'n/a'}`
      );
      console.log(`[task-engine dist] ${verdict.detail}`);
      if (verdict.fresh !== true) process.exit(1);
      return;
    }
    const written = writeDistManifest(options.packageDir);
    console.log(
      `[task-engine dist] 清单已写入 ${written.manifestPath} ` +
        `fingerprint=${written.fingerprint} files=${written.fileCount}`
    );
  } catch (error) {
    console.error(`[task-engine dist] 失败：${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
