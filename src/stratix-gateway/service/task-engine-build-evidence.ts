/**
 * task_238：task-engine 构建指纹的运行期证据。
 *
 * 事故（4c093207 发布）：自动驾驶切 commit 后直接 tsx 启动，`@stratix-rts/task-engine`
 * 的 exports 指向 dist，dist 仍是旧构建 → 「health 新 commit + 运行包旧代码」，
 * 且 post-release 审计 ok=true 完全没有察觉。本模块在服务启动时定位**本进程真实加载**的
 * task-engine 包目录（require.resolve 走 realpath，不信任 cwd 与自述），
 * 重算其 src 的确定性内容指纹，与 dist/build-manifest.json 里构建期写下的指纹对比：
 *
 * - fresh=true   —— dist 与当前源码一致，才允许通过发布核实门；
 * - fresh=false  —— stale（旧 dist + 新 src），事故形态本身；
 * - fresh=null   —— 无法核实（缺 manifest / 损坏 / 无源码 / 源码不可读 / 包未定位），
 *                   如实呈现，**不得把「无法检查」冒充 fresh**；核实门按 fresh!==true 拒绝。
 *
 * 指纹算法与构建期写入器 `packages/task-engine/scripts/write-dist-manifest.mjs`
 * 保持一致（跨实现一致性由测试用真实子进程 + 真实临时文件锁定）：
 * 遍历 src/ 全部常规文件，按 posix 相对路径排序，逐文件 sha256(content)，
 * 再对 `path\0hash\1` 序列整体 sha256。只用内容，不 mtime、不 git、不自述。
 */

import { createHash } from 'crypto';
import { existsSync, readFileSync, readdirSync } from 'fs';
import path from 'path';

export const TASK_ENGINE_PACKAGE_NAME = '@stratix-rts/task-engine';
export const TASK_ENGINE_MANIFEST_ALGORITHM = 'task-engine-src-sha256-v1';
export const TASK_ENGINE_MANIFEST_FILENAME = 'build-manifest.json';

export type TaskEngineBuildStatus =
  | 'fresh'
  | 'stale'
  | 'dist-manifest-missing'
  | 'dist-manifest-unreadable'
  | 'source-missing'
  | 'source-unreadable'
  | 'package-unresolved';

export interface TaskEngineBuildEvidence {
  readonly packageName: typeof TASK_ENGINE_PACKAGE_NAME;
  readonly status: TaskEngineBuildStatus;
  /** true=已核实一致；false=stale；null=无法核实（缺证据/无源码）。 */
  readonly fresh: boolean | null;
  readonly sourceFingerprint: string | null;
  readonly distFingerprint: string | null;
  /** 实际参与核对的包目录（require.resolve 的 realpath）；定位失败时为 null。 */
  readonly packageDir: string | null;
  readonly detail: string;
}

export interface CaptureTaskEngineBuildEvidenceOptions {
  /** 直接指定包目录（测试 fixture / 多检出版本运维）。提供时跳过自动定位。 */
  readonly packageDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  /**
   * 覆盖默认定位器（测试用）。
   * 返回 null 表示**无法定位**（→ package-unresolved / fresh=null），不会回落默认定位器；
   * 不提供该选项（undefined）时才使用默认定位器。
   */
  readonly resolvePackageDir?: () => string | null;
}

interface SourceEntry {
  readonly path: string;
  readonly hash: string;
}

interface DistManifest {
  readonly algorithm: unknown;
  readonly fingerprint: unknown;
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

/** 供测试与运维复算源码指纹（不读 dist）。 */
export function computeTaskEngineSourceFingerprint(srcDir: string): string {
  return fingerprintOf(listSourceEntries(srcDir));
}

type ManifestRead =
  | { kind: 'missing'; manifestPath: string }
  | { kind: 'unreadable'; manifestPath: string; detail: string }
  | { kind: 'ok'; manifestPath: string; manifest: DistManifest };

function readDistManifest(packageDir: string): ManifestRead {
  const manifestPath = path.join(packageDir, 'dist', TASK_ENGINE_MANIFEST_FILENAME);
  if (!existsSync(manifestPath)) {
    return { kind: 'missing', manifestPath };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    return {
      kind: 'unreadable',
      manifestPath,
      detail: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`,
    };
  }
  const manifest = parsed as DistManifest | null;
  const valid =
    manifest !== null &&
    typeof manifest === 'object' &&
    !Array.isArray(manifest) &&
    manifest.algorithm === TASK_ENGINE_MANIFEST_ALGORITHM &&
    typeof manifest.fingerprint === 'string' &&
    /^[0-9a-f]{64}$/.test(manifest.fingerprint);
  if (!valid) {
    return {
      kind: 'unreadable',
      manifestPath,
      detail: `缺少合法的 algorithm=${TASK_ENGINE_MANIFEST_ALGORITHM} 与 64 位 hex fingerprint`,
    };
  }
  return { kind: 'ok', manifestPath, manifest };
}

/**
 * 默认定位器：找出本进程真实加载的 task-engine 包目录。
 * ① 环境变量 STRATIX_TASK_ENGINE_DIR（运维显式指定检出版本）；
 * ② require.resolve('@stratix-rts/task-engine/package.json')（包 exports 暴露了 ./package.json）；
 * ③ require.resolve('@stratix-rts/task-engine') → dist/cjs/index.js → 上溯两级（兼容旧 exports）。
 * Node 默认把 require.resolve 的结果 realpath 化 —— 拿到的就是磁盘上真实参与加载的那一份，
 * 不会隔着 node_modules 软链误报。三者皆失败 → null（如实报 package-unresolved）。
 */
export function resolveTaskEnginePackageDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.STRATIX_TASK_ENGINE_DIR;
  if (typeof override === 'string' && override.trim().length > 0 && existsSync(override)) {
    return path.resolve(override);
  }
  if (typeof require !== 'function') {
    return null;
  }
  const candidates: Array<() => string> = [
    () => path.dirname(require.resolve(`${TASK_ENGINE_PACKAGE_NAME}/package.json`)),
    () => path.resolve(path.dirname(require.resolve(TASK_ENGINE_PACKAGE_NAME)), '..', '..'),
  ];
  for (const candidate of candidates) {
    try {
      const packageDir = candidate();
      const packageJson = path.join(packageDir, 'package.json');
      if (!existsSync(packageJson)) continue;
      const parsed = JSON.parse(readFileSync(packageJson, 'utf8')) as { name?: unknown };
      if (parsed?.name === TASK_ENGINE_PACKAGE_NAME) return packageDir;
    } catch {
      // 尝试下一个候选；全部失败按未定位处理。
    }
  }
  return null;
}

/** 启动期一次性核对（与 captureRuntimeIdentity 同语义：证据 = 进程启动时见到的磁盘状态）。 */
export function captureTaskEngineBuildEvidence(
  options: CaptureTaskEngineBuildEvidenceOptions = {}
): TaskEngineBuildEvidence {
  const env = options.env ?? process.env;
  let packageDir: string | null;
  try {
    // 定位契约（task_242）：显式 null 与「未提供」是两种语义，不得用 ?? 混为一谈。
    //   packageDir 显式给出   → 以它为准；
    //   resolvePackageDir 提供 → 用它的返回值（null = 无法定位 = package-unresolved），
    //                            **不得**回落默认定位器，否则本机可解析包时会把「未定位」洗成 fresh；
    //   未提供注入解析器（undefined）→ 走默认定位器。
    if (options.packageDir !== undefined) {
      packageDir = options.packageDir;
    } else if (options.resolvePackageDir !== undefined) {
      packageDir = options.resolvePackageDir() ?? null;
    } else {
      packageDir = resolveTaskEnginePackageDir(env);
    }
  } catch {
    packageDir = null;
  }
  const base: Omit<TaskEngineBuildEvidence, 'status' | 'packageDir' | 'detail'> = {
    packageName: TASK_ENGINE_PACKAGE_NAME,
    fresh: null,
    sourceFingerprint: null,
    distFingerprint: null,
  };
  if (packageDir === null) {
    return {
      ...base,
      status: 'package-unresolved',
      packageDir: null,
      detail:
        '无法定位 @stratix-rts/task-engine 包目录（未构建或未安装）；' +
        '可用 STRATIX_TASK_ENGINE_DIR 显式指定检出版本',
    };
  }
  const srcDir = path.join(packageDir, 'src');
  if (!existsSync(srcDir)) {
    return {
      ...base,
      status: 'source-missing',
      packageDir,
      detail: `无源码目录（${srcDir}）：无源码拓扑无法核实构建新鲜度，不得视为 fresh`,
    };
  }
  let sourceFingerprint: string;
  try {
    sourceFingerprint = computeTaskEngineSourceFingerprint(srcDir);
  } catch (error) {
    return {
      ...base,
      status: 'source-unreadable',
      packageDir,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
  const manifestRead = readDistManifest(packageDir);
  if (manifestRead.kind === 'missing') {
    return {
      ...base,
      sourceFingerprint,
      status: 'dist-manifest-missing',
      packageDir,
      detail: `${manifestRead.manifestPath} 缺失：dist 早于指纹门禁构建，或未走标准构建链`,
    };
  }
  if (manifestRead.kind === 'unreadable') {
    return {
      ...base,
      sourceFingerprint,
      status: 'dist-manifest-unreadable',
      packageDir,
      detail: `${manifestRead.manifestPath} 不可读/不合法：${manifestRead.detail}`,
    };
  }
  const distFingerprint = manifestRead.manifest.fingerprint as string;
  if (distFingerprint === sourceFingerprint) {
    return {
      packageName: TASK_ENGINE_PACKAGE_NAME,
      status: 'fresh',
      fresh: true,
      sourceFingerprint,
      distFingerprint,
      packageDir,
      detail: `dist 指纹与源码指纹一致：${sourceFingerprint}`,
    };
  }
  return {
    packageName: TASK_ENGINE_PACKAGE_NAME,
    status: 'stale',
    fresh: false,
    sourceFingerprint,
    distFingerprint,
    packageDir,
    detail: `dist 指纹 ${distFingerprint} 与源码指纹 ${sourceFingerprint} 不一致：旧 dist + 新 src，必须重新构建`,
  };
}

/** health 投影：只增量添加 build.taskEngine，保留全部旧字段（commit/startedAt 等不动）。 */
export function withTaskEngineBuildEvidence<T extends object>(
  health: T,
  evidence: TaskEngineBuildEvidence
): T & { build: { taskEngine: TaskEngineBuildEvidence } } {
  return { ...health, build: { taskEngine: evidence } };
}
