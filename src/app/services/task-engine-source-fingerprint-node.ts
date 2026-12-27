/**
 * 工作区侧的 task-engine 构建滞后核对（@since task_1797792191637_7）。
 *
 * 背景：工作区类型门禁曾把 node_modules 软链穿透出的**旧 dist** 当成类型面真源
 * （事故单 task_1797766150949_56 的 TS2322/TS2305 假红）。根治靠根 tsconfig paths 把
 * `@stratix-rts/task-engine` 钉死到本工区 src（类型面永远吃本工区源码）；本模块是**只读告警**腿：
 * prepare 时对比工区 src 实算指纹与 dist/build-manifest.json 的指纹，滞后 ⇒ 提示，不改任何链。
 *
 * 算法口径与 `src/stratix-gateway/service/task-engine-build-evidence.ts` 及构建期写入器
 * `packages/task-engine/scripts/write-dist-manifest.mjs` 完全一致（跨实现一致性由测试锁定）：
 * 遍历 src/ 全部常规文件，按 posix 相对路径排序，逐文件 sha256(content)，
 * 再对 `path\0hash\1` 序列整体 sha256。只用内容，不 mtime、不 git、不自述。
 * why 不直接 import gateway 模块：gateway 是组合根方向，app 不新增对它的运行时依赖。
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'fs';
import path from 'path';

export const TASK_ENGINE_MANIFEST_ALGORITHM = 'task-engine-src-sha256-v1';
export const TASK_ENGINE_MANIFEST_FILENAME = 'build-manifest.json';

export type TaskEngineStalenessStatus =
  | 'fresh'
  | 'stale'
  | 'dist-manifest-missing'
  | 'dist-manifest-unreadable'
  | 'source-missing'
  | 'source-unreadable'
  /**
   * dist 正在重建（构建清单不是这次构建的最后一步）⇒ **判不了**，不是「滞后」。
   *
   * why 单列一档（@since task_1797822442958_5）：构建链 `tsc → tsc → 写清单` 里
   *   **清单是最后一步** ⇒ 清单比 dist 里的产物旧 = 构建还没落定 ⇒ 此时的指纹不一致
   *   是**半成品**造成的，不是「源码变了没人重建」。把它折成 stale 就是在并发窗口里
   *   报假警（事故形态：全量 jest 里 browser-node-build-gate 套件并发重建 dist，
   *   指纹套件读到半成品 ⇒ 判 stale ⇒ 门禁假红）。
   */
  | 'dist-rebuild-in-progress';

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
  const snapshot = readDistManifestSnapshot(manifestPath);
  if (snapshot.kind === 'missing') {
    return {
      status: 'dist-manifest-missing',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `缺构建清单：${manifestPath}`,
    };
  }
  if (snapshot.kind === 'unreadable') {
    return {
      status: 'dist-manifest-unreadable',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `构建清单不可读：${snapshot.detail}`,
    };
  }
  return compareFingerprints({
    sourceFingerprint,
    distFingerprint: snapshot.fingerprint,
    distDir: path.join(packageDir, 'dist'),
    manifestMtimeMs: snapshot.mtimeMs,
    staleDetail: `dist 指纹 ${snapshot.fingerprint} ≠ 本工区源码指纹 ${sourceFingerprint}。`,
    freshDetail: 'dist 构建清单与本工区源码指纹一致。',
  });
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
  const snapshot = readDistManifestSnapshot(manifestPath);
  if (snapshot.kind === 'missing') {
    return {
      status: 'dist-manifest-missing',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `软链目标缺构建清单：${manifestPath}`,
    };
  }
  if (snapshot.kind === 'unreadable') {
    return {
      status: 'dist-manifest-unreadable',
      fresh: null,
      sourceFingerprint,
      distFingerprint: null,
      detail: `软链目标构建清单不可读：${snapshot.detail}`,
    };
  }
  return compareFingerprints({
    sourceFingerprint,
    distFingerprint: snapshot.fingerprint,
    distDir: path.join(mainPackageDir, 'dist'),
    manifestMtimeMs: snapshot.mtimeMs,
    staleDetail: `软链目标 dist 指纹 ${snapshot.fingerprint} ≠ 本工区源码指纹 ${sourceFingerprint}。`,
    freshDetail: '软链目标 dist 构建清单与本工区源码指纹一致。',
  });
}

/* ------------------------------------------------------------------ *
 * 并发重建窗口的识别（@since task_1797822442958_5）
 * ------------------------------------------------------------------ */

/** 读到的构建清单（稳定读：写入中的半成品会重试）。 */
interface DistManifestSnapshot {
  readonly kind: 'ok' | 'missing' | 'unreadable';
  /** kind='ok' 时的清单指纹。 */
  readonly fingerprint: string;
  /** 清单的 mtime（毫秒）—— 判定「dist 里还有更新的产物」用。 */
  readonly mtimeMs: number;
  /** kind='unreadable' 时的原因。 */
  readonly detail: string;
}

/**
 * 读构建清单的尝试次数。
 * why 重试：构建期写入器 `writeFileSync` 是「截断 → 写入」两步 ⇒ 并发读者可能读到
 *   空/半截文件（撕裂读）。重试几次就能等到写完 ⇒ 结论回到 fresh，而不是「不可读」。
 */
const MANIFEST_READ_ATTEMPTS = 5;

/**
 * 稳定读构建清单：撕裂读（写入中）重试；稳定损坏 ⇒ unreadable。
 * no-throw：读不到 / 解析失败都折成 kind。
 */
function readDistManifestSnapshot(manifestPath: string): DistManifestSnapshot {
  let lastDetail = '未知原因';
  for (let attempt = 0; attempt < MANIFEST_READ_ATTEMPTS; attempt += 1) {
    let raw: string;
    let mtimeMs: number;
    try {
      const stat = statSync(manifestPath);
      mtimeMs = stat.mtimeMs;
      raw = readFileSync(manifestPath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { kind: 'missing', fingerprint: '', mtimeMs: 0, detail: '清单不存在' };
      }
      return {
        kind: 'unreadable',
        fingerprint: '',
        mtimeMs: 0,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    let parsed: { algorithm?: unknown; fingerprint?: unknown };
    try {
      parsed = JSON.parse(raw) as { algorithm?: unknown; fingerprint?: unknown };
    } catch (error) {
      // 撕裂读（写入中）⇒ 重试；一直解析不了 ⇒ 稳定损坏 ⇒ unreadable。
      lastDetail = error instanceof Error ? error.message : String(error);
      continue;
    }
    const fingerprint = typeof parsed.fingerprint === 'string' ? parsed.fingerprint : null;
    if (
      parsed.algorithm !== TASK_ENGINE_MANIFEST_ALGORITHM ||
      fingerprint === null ||
      !/^[0-9a-f]{64}$/.test(fingerprint)
    ) {
      return {
        kind: 'unreadable',
        fingerprint: '',
        mtimeMs,
        detail: `缺少合法的 algorithm=${TASK_ENGINE_MANIFEST_ALGORITHM} 与 64 位 hex fingerprint`,
      };
    }
    return { kind: 'ok', fingerprint, mtimeMs, detail: '' };
  }
  return { kind: 'unreadable', fingerprint: '', mtimeMs: 0, detail: lastDetail };
}

/** dist 产物扫描的深度/条目预算（构建产物树很浅，够用且防跑飞）。 */
const DIST_SCAN_MAX_DEPTH = 8;
const DIST_SCAN_MAX_ENTRIES = 5000;

/**
 * dist 里是否存在**比构建清单更新**的产物 ⇒ 构建还没落定（清单是构建的最后一步）。
 *
 * why 这是「并发重建」的正面证据：构建链是 `tsc → tsc → 写清单` ⇒ 正常落定后
 *   清单必然是 dist 里最新的文件；清单比产物旧 ⇒ 有人正在重建（或上次构建半途而废）。
 *   此时指纹不一致**不能**判成 stale（那是半成品，不是「源码变了没人重建」）。
 */
function isDistRebuildInFlight(distDir: string, manifestMtimeMs: number): boolean {
  let budget = DIST_SCAN_MAX_ENTRIES;
  const stack: { readonly directory: string; readonly depth: number }[] = [
    { directory: distDir, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop()!;
    let entries: Dirent[];
    try {
      entries = readdirSync(current.directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      budget -= 1;
      if (budget < 0) return false;
      const absolute = path.join(current.directory, entry.name);
      if (entry.isDirectory()) {
        if (current.depth >= DIST_SCAN_MAX_DEPTH) continue;
        stack.push({ directory: absolute, depth: current.depth + 1 });
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        if (statSync(absolute).mtimeMs > manifestMtimeMs) return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

/** 指纹一致/不一致的裁决（两个 compare 共用同一把尺）。 */
function compareFingerprints(input: {
  readonly sourceFingerprint: string;
  readonly distFingerprint: string;
  readonly distDir: string;
  readonly manifestMtimeMs: number;
  readonly staleDetail: string;
  readonly freshDetail: string;
}): TaskEngineStaleness {
  const { sourceFingerprint, distFingerprint } = input;
  if (distFingerprint === sourceFingerprint) {
    return {
      status: 'fresh',
      fresh: true,
      sourceFingerprint,
      distFingerprint,
      detail: input.freshDetail,
    };
  }
  if (isDistRebuildInFlight(input.distDir, input.manifestMtimeMs)) {
    return {
      status: 'dist-rebuild-in-progress',
      fresh: null,
      sourceFingerprint,
      distFingerprint,
      detail:
        `dist 指纹 ${distFingerprint} ≠ 源码指纹 ${sourceFingerprint}，但 dist 里有比构建清单更新的产物`
        + '（构建清单是构建的最后一步）⇒ 构建进行中，判不了是不是滞后。',
    };
  }
  return {
    status: 'stale',
    fresh: false,
    sourceFingerprint,
    distFingerprint,
    detail: input.staleDetail,
  };
}

/* ------------------------------------------------------------------ *
 * 等待「构建落定」（@since task_1797822442958_5）
 * ------------------------------------------------------------------ */

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等构建落定的判据参数。 */
export interface TaskEngineStalenessSettleOptions {
  /** 总预算（毫秒）—— 到了就按当前结论返回。 */
  readonly timeoutMs?: number;
  /** 轮询间隔（毫秒）。 */
  readonly pollIntervalMs?: number;
  /**
   * 「滞后」结论的宽限窗口（毫秒）：判 stale 之后还会再核一次，
   * 免得把「构建刚起、清单还没重写」的半成品窗口当成真滞后。
   */
  readonly staleGraceMs?: number;
}

/**
 * 等「构建落定」再给结论（并发重建窗口内不因半成品下结论）。
 *
 * why 需要等：构建是**别的进程**在跑（例：全量 jest 里 browser-node-build-gate 套件
 *   并发跑 `npm run build:task-engine`）⇒ 本进程读到的是重建过程中的中间态。
 *   判 stale = 假警；判「不可读」= 惊扰。只有等落定后的结论才算数。
 *
 * no-throw：探针抛异常一律折成 unreadable 结论返回（调用方不得因此崩）。
 */
export async function settleTaskEngineDistStaleness(
  probe: () => TaskEngineStaleness,
  options: TaskEngineStalenessSettleOptions = {},
): Promise<TaskEngineStaleness> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  const pollIntervalMs = options.pollIntervalMs ?? 200;
  const staleGraceMs = options.staleGraceMs ?? 1_000;
  const deadline = Date.now() + timeoutMs;
  let verdict: TaskEngineStaleness;
  try {
    verdict = probe();
  } catch (error) {
    return {
      status: 'dist-manifest-unreadable',
      fresh: null,
      sourceFingerprint: null,
      distFingerprint: null,
      detail: `指纹核对异常：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  // 各档的「等多久」：重建中 ⇒ 等到构建落定（长）；撕裂读/滞后 ⇒ 短宽限（写完即恢复）。
  const startedAt = Date.now();
  while (Date.now() < deadline) {
    const waited = Date.now() - startedAt;
    if (verdict.status === 'dist-rebuild-in-progress') {
      // 显式的「构建进行中」⇒ 一直等到落定（或预算耗尽）。
    } else if (verdict.status === 'dist-manifest-unreadable') {
      if (waited >= staleGraceMs) return verdict;
    } else if (verdict.status === 'stale') {
      if (waited >= staleGraceMs) return verdict;
    } else {
      return verdict;
    }
    await delay(pollIntervalMs);
    try {
      verdict = probe();
    } catch {
      // 探针炸了：保留上一轮结论，等下一轮。
    }
  }
  return verdict;
}
