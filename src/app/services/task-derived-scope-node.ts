/**
 * 文件职责：**合同派生写范围的 node 实现**（@since task_1798164140171_10 ·
 * mission_1798122373512_138）—— 把「改动集 × import 图」现算成派生写范围，
 * 并把每次派生放行写进**审计台账**（append-only JSONL）。
 *
 * 与纯判定面的分工：
 *   - `./task-derived-scope.ts` = 纯函数（零 fs / 零子进程）：派生规则、说明符解析、
 *     生效写范围合并；本文件只做 IO（读改动文件、落台账）。
 *
 * 读盘量有界（性能硬约束）：
 *   - 只读**改动集内**的源码文件（派生只在改动集内发生 ⇒ 改动集外的文件一律不读）；
 *   - 单文件超过 {@link DERIVED_SCOPE_MAX_FILE_BYTES} 跳过（超大文件不当 import 面）；
 *   - 改动集文件数超过 {@link DERIVED_SCOPE_MAX_SCANNED_FILES} 截断（按路径升序取前 N），
 *     截断事实如实记进结果（`truncated`）—— 认不全就说认不全，不假装全认了。
 *
 * 失败语义（fail-open）：读文件失败（ENOENT / 权限 / 编码）⇒ 跳过该文件，
 *   派生面小一点但门禁照旧判（判不出 ≠ 判没了）。
 */

import { execFile } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { promisify } from 'util';

import {
  deriveImportSurfaceScope,
  extractImportSpecifiers,
  matchRepoPathCandidate,
  normalizeScopePrefix,
  resolveImportTargetInRepo,
  scopePrefixCovers,
  type TaskDerivedScopeEntry,
  type TaskDerivedScopeReport,
  type TaskImportEdge,
} from './task-derived-scope';

/** 单次扫读的改动文件数上限（超出按路径升序截断）。 */
export const DERIVED_SCOPE_MAX_SCANNED_FILES = 200;
/** 单个改动文件的读盘上限（超出不当 import 面）。 */
export const DERIVED_SCOPE_MAX_FILE_BYTES = 1024 * 1024;
/** 单个文件抽出的说明符条数上限（超出截断 —— 说明符风暴的形态不常见）。 */
export const DERIVED_SCOPE_MAX_SPECIFIERS = 200;
/** 读基点文件树的一次 git 调用超时。 */
export const DERIVED_SCOPE_GIT_TIMEOUT_MS = 10_000;

/** 台账文件名（与交付审计同目录：`<task-artifacts>/<taskId>/`）。 */
export const DERIVED_SCOPE_LEDGER_FILE_NAME = 'derived-scope.jsonl';

/** git 调用的 promisify 包装（一次调用读基点文件树）。 */
const execFileAsync = promisify(execFile);

/** 会被当成 import 面的改动文件扩展名。 */
const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

/** 派生求解结果（纯判定面 + 扫描事实）。 */
export interface ResolvedDerivedScope extends TaskDerivedScopeReport {
  /** 实际读过的改动文件数。 */
  readonly scannedFiles: number;
  /** 改动集内部的 import 边条数。 */
  readonly edgeCount: number;
  /** true = 改动集过大 / 说明符过多，扫读被截断（认不全，如实记）。 */
  readonly truncated: boolean;
  /**
   * 「基点已存在」这道过滤的状态。
   *
   * - `applied`：基点文件树读到了 ⇒ 派生目标必须基点就在仓里；
   * - `unreadable`：给了基点但读不出来 ⇒ 派生面**一条都不放行**（判不出 ≠ 判没了：
   *   放行是「往外开面」，判不出就不能开）—— 调用方据此如实记日志；
   * - `not_requested`：没给基点 ⇒ 不做这道过滤（这道闸归调用方）。
   */
  readonly baseTreeStatus: 'applied' | 'unreadable' | 'not_requested';
}

/** 求解入参。 */
export interface ResolveDerivedScopeInput {
  /** 工作区目录（改动文件按仓内相对路径读）。 */
  readonly cwd: string;
  /** worker 的改动集（仓内相对路径）。 */
  readonly changedPaths: readonly string[];
  /** 合同的人工白名单。 */
  readonly allowedPaths: readonly string[];
  /** 合同的禁止清单（压制优先）。 */
  readonly forbiddenPaths: readonly string[];
  /**
   * 派单基点提交（可选）：给了就要求派生目标**在基点就已经存在**
   * （worker 不能靠一条自己写的 import 把「凭空造出来的新文件」塞进交付）。
   * 不给 ⇒ 不做这道过滤（调用方自己负责那道闸）。
   */
  readonly baseCommit?: string;
}

function normalizeRepoPath(raw: string): string | null {
  const value = raw.trim().split('\\').join('/').replace(/^\.\//u, '');
  if (value.length === 0 || value.startsWith('/')) return null;
  const segments = value.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return null;
  }
  return segments.join('/');
}

/** 改动集内部的 import 边（读盘 → 抽说明符 → 解析 → 落改动集内的那几条边）。 */
async function readImportEdges(
  cwd: string,
  changedPaths: readonly string[],
  knownPaths: ReadonlySet<string>,
  options: {
    readonly maxFiles: number;
    readonly maxFileBytes: number;
    readonly maxSpecifiers: number;
    /** 排序权重：数字小的先读（合同内的种子文件优先 —— 边都从种子出发）。 */
    readonly weightOf?: (file: string) => number;
  },
): Promise<{ readonly edges: TaskImportEdge[]; readonly scanned: number; readonly truncated: boolean }> {
  const weightOf = options.weightOf ?? ((): number => 0);
  const sources = changedPaths
    .filter((file) => SOURCE_EXTENSIONS.has(path.extname(file)))
    // 种子（合同内的改动文件）优先读：import 边都从种子出发，先读种子才能把贯通面认全
    // （改动集被截断时，认全种子比认全外围文件重要）。
    .sort((left, right) => weightOf(left) - weightOf(right) || left.localeCompare(right));
  const selected = sources.slice(0, options.maxFiles);
  const truncated = sources.length > selected.length;
  const edges: TaskImportEdge[] = [];
  let scanned = 0;
  for (const file of selected) {
    let source: string;
    try {
      const stat = await fs.stat(path.join(cwd, file));
      if (stat.size > options.maxFileBytes) continue;
      source = await fs.readFile(path.join(cwd, file), 'utf8');
    } catch {
      continue; // 读不到（已删除 / 权限 / 编码）⇒ 跳过该文件，派生面小一点，门禁照旧
    }
    scanned += 1;
    const specifiers = extractImportSpecifiers(source).slice(0, options.maxSpecifiers);
    for (const specifier of specifiers) {
      const candidate = resolveImportTargetInRepo(file, specifier);
      if (candidate === null) continue;
      const target = matchRepoPathCandidate(candidate, knownPaths);
      if (target === null) continue; // 目标不在改动集内 ⇒ 不在派生面
      edges.push({ importer: file, target, specifier });
    }
  }
  return { edges, scanned, truncated };
}

/**
 * 读基点提交的文件树（仓内相对路径集合）。
 *
 * 判据用途：派生目标必须**在基点就存在** —— worker 不能靠一条自己写的 import
 * 把「凭空造出来的新文件」塞进交付（写范围门是治理闸，不是沙箱：它能挡的是
 * 「越界改动进了交付」，不是「越界改动写在了盘上」）。
 * 读不出来 ⇒ 返回 null ⇒ 调用方按「判不出」处理（不放行）。
 */
async function readBaseTreePaths(
  cwd: string,
  baseCommit: string | undefined,
): Promise<ReadonlySet<string> | null> {
  if (!baseCommit) return null;
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['-c', 'core.quotePath=off', 'ls-tree', '-r', '--name-only', baseCommit],
      { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: DERIVED_SCOPE_GIT_TIMEOUT_MS },
    );
    return new Set(
      stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0),
    );
  } catch {
    return null;
  }
}

/**
 * 求解合同派生写范围（node 实现）。
 *
 * 判据全在纯判定面（`deriveImportSurfaceScope`）—— 本函数只负责把仓内 import 图喂进去。
 */
export async function resolveDerivedScope(
  input: ResolveDerivedScopeInput,
): Promise<ResolvedDerivedScope> {
  const changedPaths = (input.changedPaths ?? [])
    .map(normalizeRepoPath)
    .filter((file): file is string => file !== null);
  const knownPaths = new Set(changedPaths);
  const allowedPrefixes = (input.allowedPaths ?? [])
    .map(normalizeScopePrefix)
    .filter((prefix): prefix is string => prefix !== null);
  const { edges, scanned, truncated } = await readImportEdges(
    input.cwd,
    changedPaths,
    knownPaths,
    {
      maxFiles: DERIVED_SCOPE_MAX_SCANNED_FILES,
      maxFileBytes: DERIVED_SCOPE_MAX_FILE_BYTES,
      maxSpecifiers: DERIVED_SCOPE_MAX_SPECIFIERS,
      // 合同内的种子文件先读（种子优先 ⇒ 贯通面认得全）。
      weightOf: (file) => (
        allowedPrefixes.some((prefix) => scopePrefixCovers(prefix, file)) ? 0 : 1
      ),
    },
  );
  // 「基点已存在」过滤：派生目标必须基点就在仓里（不给基点 ⇒ 不做这道过滤；
  //   给了但读不出来 ⇒ 一条都不放行 —— 判不出 ≠ 判没了）。
  const baseTreeRequested = typeof input.baseCommit === 'string' && input.baseCommit.length > 0;
  const baseTree = baseTreeRequested
    ? await readBaseTreePaths(input.cwd, input.baseCommit)
    : null;
  const baseTreeStatus: ResolvedDerivedScope['baseTreeStatus'] = !baseTreeRequested
    ? 'not_requested'
    : (baseTree === null ? 'unreadable' : 'applied');
  const usableEdges = baseTreeStatus === 'not_requested'
    ? edges
    : (baseTree === null ? [] : edges.filter((edge) => baseTree.has(edge.target)));
  const report = deriveImportSurfaceScope({
    changedPaths,
    edges: usableEdges,
    allowedPaths: input.allowedPaths,
    forbiddenPaths: input.forbiddenPaths,
  });
  return {
    ...report,
    scannedFiles: scanned,
    edgeCount: usableEdges.length,
    truncated,
    baseTreeStatus,
  };
}

/** 台账一行（派生放行的可审计留痕）。 */
export interface TaskDerivedScopeLedgerRecord {
  readonly taskId: string;
  /** 受理时刻（epoch ms）。 */
  readonly at: number;
  /** 派生放行的路径与依据。 */
  readonly entries: readonly TaskDerivedScopeEntry[];
  /** 生效写范围（人工白名单 ∪ 派生路径）。 */
  readonly effectiveAllowedPaths: readonly string[];
}

/** 台账路径（与交付审计同目录）。 */
export function derivedScopeLedgerPath(auditPath: string): string {
  return path.join(path.dirname(auditPath), DERIVED_SCOPE_LEDGER_FILE_NAME);
}

/**
 * 追加一行派生台账（append-only）。
 *
 * why 落台账而不是只写审计 JSON：审计 JSON 是**本次判定**的快照（补授权复验会覆盖写），
 * 台账是**历次派生放行的流水**（谁在什么时候因为哪条 import 边放行了哪条路径）。
 * 落盘失败不影响判定结果（与 steer 审计同一条口径：审计落盘失败不改变门禁结论）。
 */
export async function appendDerivedScopeLedger(
  auditPath: string,
  record: TaskDerivedScopeLedgerRecord,
): Promise<void> {
  const target = derivedScopeLedgerPath(auditPath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.appendFile(
    target,
    `${JSON.stringify({
      version: 1,
      kind: 'derived_scope',
      taskId: record.taskId,
      at: record.at,
      entries: record.entries,
      effectiveAllowedPaths: record.effectiveAllowedPaths,
    })}\n`,
    'utf8',
  );
}
