/**
 * 工作区侧的 task-engine 构建滞后核对（@since task_1797792191637_7）。
 *
 * 背景：工作区类型门禁曾把 node_modules 软链穿透出的**旧 dist** 当成类型面真源
 * （事故单 task_1797766150949_56 的 TS2322/TS2305 假红）。根治靠根 tsconfig paths 把
 * `@stratix/task-engine` 钉死到本工区 src（类型面永远吃本工区源码）；本模块是**只读告警**腿：
 * prepare 时对比工区 src 实算指纹与 dist/build-manifest.json 的指纹，滞后 ⇒ 提示，不改任何链。
 *
 * 算法口径与 `src/stratix-gateway/service/task-engine-build-evidence.ts` 及构建期写入器
 * `packages/task-engine/scripts/write-dist-manifest.mjs` 完全一致（跨实现一致性由测试锁定）：
 * 遍历 src/ 全部常规文件，按 posix 相对路径排序，逐文件 sha256(content)，
 * 再对 `path\0hash\1` 序列整体 sha256。只用内容，不 mtime、不 git、不自述。
 * why 不直接 import gateway 模块：gateway 是组合根方向，app 不新增对它的运行时依赖。
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync, readdirSync } from 'fs';
import path from 'path';

export const TASK_ENGINE_MANIFEST_ALGORITHM = 'task-engine-src-sha256-v1';
export const TASK_ENGINE_MANIFEST_FILENAME = 'build-manifest.json';

export type TaskEngineStalenessStatus =
  | 'fresh'
  | 'stale'
  | 'dist-manifest-missing'
  | 'dist-manifest-unreadable'
  | 'source-missing'
  | 'source-unreadable';

export interface TaskEngineStaleness {
  readonly status: TaskEngineStalenessStatus;
  /** true=已核实一致；false=stale（旧 dist + 新源码）；null=无法核实（缺证据）。 */
  readonly fresh: boolean | null;
  readonly sourceFingerprint: string | null;
  readonly distFingerprint: string | null;
  readonly detail: string;
}

interface SourceEntry {
  readonly path: string;
  readonly hash: string;
}

function sha256Hex(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

/** 与构建期写入器同口径：遍历 src/ 全部常规文件，按 posix 相对路径排序。 */
function listSourceEntries(srcDir: string): SourceEntry[] {
  const entries: SourceEntry[] = [];
  const visit = (directory: string, prefix: string): void => {
    let dirents;
    try {
      dirents = readdirSync(directory, { withFileTypes: true });
    } catch (error) {
      throw new Error(
        `源码目录不可读：${directory}：${error instanceof Error ? error.message : String(error)}`
      );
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

function fingerprintOf(entries: readonly SourceEntry[]): string {
  const hash = createHash('sha256');
  for (const entry of entries) {
    hash.update(`${entry.path}\u0000${entry.hash}\u0001`, 'utf8');
  }
  return hash.digest('hex');
}

/** 供测试复算源码指纹（与 gateway 权威实现同口径）。 */
export function computeTaskEngineSourceFingerprint(srcDir: string): string {
  return fingerprintOf(listSourceEntries(srcDir));
}

/** 工区内的 task-engine 包目录（不存在 ⇒ null —— 老夹具/无引擎仓库如实报缺）。 */
export function resolveTaskEnginePackageDirUnder(worktreeRoot: string): string | null {
  const candidate = path.join(worktreeRoot, 'packages', 'task-engine');
  return existsSync(candidate) ? candidate : null;
}

/**
 * 只读对比：包目录 src 的实算指纹 vs dist/build-manifest.json 构建期写下的指纹。
 * no-throw：任何缺证据/不可读都折成状态返回，调用方决定告警口径。
 */
export function compareTaskEngineDistStaleness(packageDir: string): TaskEngineStaleness {
  const srcDir = path.join(packageDir, 'src');
  const manifestPath = path.join(packageDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME);
  let sourceFingerprint: string;
  try {
    sourceFingerprint = fingerprintOf(listSourceEntries(srcDir));
  } catch (error) {
    return {
      status: existsSync(srcDir) ? 'source-unreadable' : 'source-missing',
      fresh: null,
      sourceFingerprint: null,
      distFingerprint: null,
      detail: `源码指纹不可算：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!existsSync(manifestPath)) {
    return {
      status: 'dist-manifest-missing',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `缺构建清单：${manifestPath}`,
    };
  }
  let distFingerprint: string;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { algorithm?: unknown; fingerprint?: unknown };
    const fingerprint = typeof parsed.fingerprint === 'string' ? parsed.fingerprint : null;
    if (parsed.algorithm !== TASK_ENGINE_MANIFEST_ALGORITHM || fingerprint === null || !/^[0-9a-f]{64}$/.test(fingerprint)) {
      throw new Error(`缺少合法的 algorithm=${TASK_ENGINE_MANIFEST_ALGORITHM} 与 64 位 hex fingerprint`);
    }
    distFingerprint = fingerprint;
  } catch (error) {
    return {
      status: 'dist-manifest-unreadable',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `构建清单不可读：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (distFingerprint === sourceFingerprint) {
    return {
      status: 'fresh',
      fresh: true,
      sourceFingerprint,
      distFingerprint,
      detail: 'dist 构建清单与本工区源码指纹一致。',
    };
  }
  return {
    status: 'stale',
    fresh: false,
    sourceFingerprint,
    distFingerprint,
    detail: `dist 指纹 ${distFingerprint} ≠ 本工区源码指纹 ${sourceFingerprint}。`,
  };
}

/**
 * 跨检出版：软链目标（主检出）的 dist 构建清单 vs **本工区** src 实算指纹。
 *
 * why 不是同一包目录的自比：工区 dist 是构建产物、不进 git，检出后通常不存在；
 *   运行时经 node_modules 软链真正吃到的是**主检出**的 dist —— 事故形态正是
 *   「主检出（部署检出）的 dist 落后于工区源码」。清单缺失 ⇒ 静默（无正向证据不惊扰）；
 *   清单存在但不可读 ⇒ 存疑；指纹不一致 ⇒ stale。
 */
export function compareTaskEngineDistToWorkspaceSource(
  mainPackageDir: string,
  workspacePackageDir: string,
): TaskEngineStaleness {
  const workspaceSrcDir = path.join(workspacePackageDir, 'src');
  let sourceFingerprint: string;
  try {
    sourceFingerprint = fingerprintOf(listSourceEntries(workspaceSrcDir));
  } catch (error) {
    return {
      status: existsSync(workspaceSrcDir) ? 'source-unreadable' : 'source-missing',
      fresh: null,
      sourceFingerprint: null,
      distFingerprint: null,
      detail: `本工区源码指纹不可算：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const manifestPath = path.join(mainPackageDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    return {
      status: 'dist-manifest-missing',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `软链目标缺构建清单：${manifestPath}`,
    };
  }
  let distFingerprint: string;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { algorithm?: unknown; fingerprint?: unknown };
    const fingerprint = typeof parsed.fingerprint === 'string' ? parsed.fingerprint : null;
    if (parsed.algorithm !== TASK_ENGINE_MANIFEST_ALGORITHM || fingerprint === null || !/^[0-9a-f]{64}$/.test(fingerprint)) {
      throw new Error(`缺少合法的 algorithm=${TASK_ENGINE_MANIFEST_ALGORITHM} 与 64 位 hex fingerprint`);
    }
    distFingerprint = fingerprint;
  } catch (error) {
    return {
      status: 'dist-manifest-unreadable',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `软链目标构建清单不可读：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (distFingerprint === sourceFingerprint) {
    return {
      status: 'fresh',
      fresh: true,
      sourceFingerprint,
      distFingerprint,
      detail: '软链目标 dist 构建清单与本工区源码指纹一致。',
    };
  }
  return {
    status: 'stale',
    fresh: false,
    sourceFingerprint,
    distFingerprint,
    detail: `软链目标 dist 指纹 ${distFingerprint} ≠ 本工区源码指纹 ${sourceFingerprint}。`,
  };
}
