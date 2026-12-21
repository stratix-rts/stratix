/**
 * 文件职责：**附加可写仓（extra_rw_paths）的改动审计语义**（@since task_1797886639168_12 · m4）。
 *
 * 背景（2026-12-22 发版探针 task_1797884483745_5 实证）：`workspace.extra_rw_paths`
 *   点名的附加仓（world 仓 / LPC 素材仓）在 worker 沙箱里**真可写**（bwrap --bind rw），
 *   但交付面完全看不见它：探针在 world 仓 touch/ls/rm 全程，交付信封（`delivery.json`）
 *   仍是 `changes: []`、`workspace.diff` 空 —— 附加仓的改动**完全不进**写域审计与交付快照。
 *   后果二选一：素材类任务合法改世界仓 ⇒ **交付失明**（素材丢了没人知道）；
 *   乱改 ⇒ **越界失察**（没人拦）。
 *
 * 本文件给那半边补上「**纯语义**」：
 *   - 附加仓**基线**（派单时采的现场：HEAD + 当时已脏的路径）；
 *   - 附加仓**交付时现场**（HEAD + 脏路径 + 基线..当前之间提交动过的路径）；
 *   - 两者的**差量**（本任务在附加仓里到底改了什么 —— 存量脏文件不算本单的）；
 *   - 差量对**合同声明**的判定（仓内允许改动的子路径 ⇒ 越界/合法）与**审计留痕形状**。
 *
 * 分层纪律（与 core 其余模块同款）：
 *   - 本文件**零 IO**：git 输出格式的解析与判定都是纯函数；
 *     真正跑 git 的那一面在 service 层（`src/stratix-gateway/service/extra-repo-audit.ts`）；
 *   - 本文件**不改写范围审计**（G2 仍按 `delivery.allowedPaths` 判任务工作区内的越界，
 *     词表与失败码一字不动）—— 附加仓审计是**另一把尺**，只加不减。
 *
 * 口径（为什么必须先采基线，不能直接看 `git status`）：
 *   附加仓是**共享检出**（world 仓不是本任务的私有工作区），它本来就带着存量脏文件
 *   （实证：world 仓长期挂着 `src/spike/planet-lod/*` 两条未跟踪项）。
 *   直接把 `git status` 的结果算成本单的改动 ⇒ **存量脏账记到本单头上**（误伤），
 *   而且 worker 把改动**提交**进附加仓时（`git switch -c` + `commit`，m119 的用法）
 *   `git status` 反而是**干净**的 ⇒ **本单的改动一个字都看不见**（失明）。
 *   ⇒ 判定一律走「派单时基线 vs 交付时现场」的**差量**：
 *     ① 新提交动过的路径（`基线HEAD..当前HEAD` 的提交面）；
 *     ② 新出现的脏路径（当前脏路径 − 基线脏路径）。
 *
 * 禁止事项：
 *   1. 在本文件里跑 git / 读盘 —— IO 在 service 层，本文件只判语义；
 *   2. 把存量脏路径算成本单的改动 —— 那会让 world 仓的长期存量每次都记到新任务头上；
 *   3. 用附加仓审计去**放宽**任务工作区的写范围判定 —— 两把尺互不干涉。
 */

/** 附加仓扫描结果的口径：扫到了 / 判不了（探针坏掉、不在、不是 git 仓）。 */
export type ExtraRepoScanState = 'scanned' | 'unavailable';

/**
 * 附加仓**基线**（派单时采的现场）。
 *
 * why 是「派单时」而不是「交付时」：附加仓是共享检出，交付时才知道的脏文件分不清
 *   是本单留下的还是别人早就在的 —— 只有派单时的快照能当归属的分界线。
 */
export interface ExtraRepoBaseline {
  /** 附加仓绝对路径（合同 `workspace.extra_rw_paths` 的那一条）。 */
  readonly repo: string;
  /** 派单时该仓的 HEAD 提交号；null = 派单时就判不出来（后续差量判不了）。 */
  readonly headCommit: string | null;
  /** 派单时该仓已脏的路径（仓内相对路径；存量，不算本单的改动）。 */
  readonly dirtyPaths: readonly string[];
}

/** 附加仓**交付时现场**（扫描面产出）。 */
export interface ExtraRepoFact {
  /** 附加仓绝对路径。 */
  readonly repo: string;
  /** 扫到了 / 判不了。 */
  readonly state: ExtraRepoScanState;
  /** 交付时该仓的 HEAD 提交号；null = 读不出来。 */
  readonly headCommit: string | null;
  /** 交付时该仓脏的路径（仓内相对路径；含存量）。 */
  readonly dirtyPaths: readonly string[];
  /** 基线 HEAD..交付时 HEAD 之间**提交动过**的路径（仓内相对路径）。 */
  readonly committedPaths: readonly string[];
  /** state='unavailable' 时的原因（人话）。 */
  readonly detail?: string;
}

/** 附加仓的**写域声明**（合同面）：该仓内允许改动的子路径。 */
export interface ExtraRepoScopeDeclaration {
  /** 附加仓绝对路径。 */
  readonly repo: string;
  /** 仓内允许改动的子路径前缀（仓内相对 POSIX 路径；空数组 = 整仓合法）。 */
  readonly allowedPaths: readonly string[];
}

/** 判定口径：整仓合法（未声明子路径） / 按声明判（声明了子路径）。 */
export type ExtraRepoScopeMode = 'repo_wide' | 'declared';

/** 一个附加仓的审计留痕条目。 */
export interface ExtraRepoAuditEntry {
  /** 附加仓绝对路径。 */
  readonly repo: string;
  /**
   * 该仓的实况：干净（零改动）/ 有改动 / **判不了**。
   *
   * 'unavailable' 有两种成因（`detail` 里说清是哪一种）：
   *   - 现场判不了（不是 git 仓 / git 不可用 / 超时）；
   *   - **改动不可归属**（派单时没有基线）—— 此时既不说零也不说改动。
   */
  readonly state: 'clean' | 'changed' | 'unavailable';
  /** 判定口径。 */
  readonly scope: ExtraRepoScopeMode;
  /** 声明的允许子路径（scope='repo_wide' 时为空数组）。 */
  readonly allowedPaths: readonly string[];
  /** 本单在该仓**新提交**动过的路径（已排序）。 */
  readonly committedPaths: readonly string[];
  /** 本单在该仓**新弄脏**的路径（已排序；存量脏文件不在其中）。 */
  readonly dirtyPaths: readonly string[];
  /** 改动路径总数（committed + dirty 去重）。 */
  readonly changedCount: number;
  /** 落在合同声明之外的路径（仓内相对路径；已排序）。 */
  readonly violations: readonly string[];
  /**
   * 该仓的判定是否**完整**（提交面与脏污面都判得出来）。
   *
   * false ⇒ 有半边判不了（如基线提交不可达 ⇒ 提交面看不见）：
   *   那半边**不判越界**，但也**不能说「没改」** —— 整体结论按「判不了」走
   *   （见 service 层的整体结论口径：任一仓判不完整 ⇒ `status='unknown'`）。
   */
  readonly known: boolean;
  /**
   * 明细是否**封顶过**（条数超过 `EXTRA_REPO_AUDIT_PATH_CAP`）——
   * 计数（`changedCount`）照实，明细只留前 N 条。
   */
  readonly truncated?: boolean;
  /** 判不了时的原因。 */
  readonly detail?: string;
}

/** 附加仓改动审计的整体结论。 */
export interface ExtraRepoAudit {
  /** 结论：passed = 无越界；failed = 有越界（判不了不判失败，见下）。 */
  readonly status: 'passed' | 'failed';
  /** 各附加仓的留痕条目（与声明顺序一致）。 */
  readonly repos: readonly ExtraRepoAuditEntry[];
  /** 越界清单（形如 `<repo>::<仓内相对路径>`；已排序）。 */
  readonly violations: readonly string[];
  /** 有改动的附加仓数。 */
  readonly changedRepoCount: number;
  /** 改动路径总数（跨仓合计）。 */
  readonly changedPathCount: number;
}

// ── git porcelain 解析（纯函数 · `--porcelain -z` 输出格式）───────────────────────────

/** porcelain 条目：两字母状态码 + 路径。 */
export interface GitPorcelainEntry {
  /** 两字母状态码（`??` 未跟踪 / `!!` 已忽略 / 其它为已跟踪改动）。 */
  readonly status: string;
  /** 仓内相对路径。 */
  readonly path: string;
}

/**
 * 解析 `git status --porcelain -z` 的输出 → 条目清单。
 *
 * why 用 `-z`：NUL 分隔的路径不走 core.quotePath 的转义（非 ASCII 文件名原样出来，
 *   人能直接看懂是哪几个文件）。改名 / 复制条目（状态码含 R / C）在 `-z` 下多跟一个
 *   NUL 结尾的**原路径**，这里成对吃掉，只留新路径。
 *
 * @param stdout `git status --porcelain -z` 的原始输出
 * @returns 条目清单（顺序 = git 给的顺序）
 */
export function parseGitPorcelainEntries(stdout: string): readonly GitPorcelainEntry[] {
  const tokens = stdout.split('\0').filter((token) => token.length > 0);
  const entries: GitPorcelainEntry[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    // 条目形状：XY<空格><路径>；路径从第 3 个字符起。
    const status = token.slice(0, 2);
    const path = token.slice(3).trim();
    if (path.length > 0) entries.push({ status, path });
    // 改名 / 复制：下一个 token 是原路径（`-z` 下 NUL 分隔），成对吃掉。
    if (status.includes('R') || status.includes('C')) index += 1;
  }
  return entries;
}

/** porcelain 条目里的未跟踪标记（`??`）。 */
export const GIT_PORCELAIN_UNTRACKED = '??';

/** porcelain 条目里的已忽略标记（`!!`；`--porcelain` 默认不吐，这里兜一层）。 */
export const GIT_PORCELAIN_IGNORED = '!!';

/** 条目是否未跟踪（`??`）。 */
export function isUntrackedPorcelainEntry(entry: GitPorcelainEntry): boolean {
  return entry.status === GIT_PORCELAIN_UNTRACKED;
}

/** 条目是否已忽略（`!!`）—— 已忽略的文件不算改动（git 自己都不管它）。 */
export function isIgnoredPorcelainEntry(entry: GitPorcelainEntry): boolean {
  return entry.status === GIT_PORCELAIN_IGNORED;
}

// ── 差量（纯函数）────────────────────────────────────────────────────────────────────

/** 本单在某个附加仓里的改动差量。 */
export interface ExtraRepoDelta {
  /** 附加仓绝对路径。 */
  readonly repo: string;
  /** 新提交动过的路径（已排序）。 */
  readonly committedPaths: readonly string[];
  /** 新弄脏的路径（已排序；存量脏文件不在其中）。 */
  readonly dirtyPaths: readonly string[];
}

/**
 * 差量：派单时基线 → 交付时现场，本单在附加仓里**新产生**的改动。
 *
 * 两条腿（why 是这两条腿而不是「直接看 git status」）：
 *   ① 提交面（`committedPaths`）：worker 把改动提交进附加仓（m119 的正常用法）
 *      ⇒ 交付时工作树是干净的，不看提交面就**一个字都看不见**（失明）；
 *   ② 脏污面（`dirtyPaths`）：worker 改了但没提交 ⇒ 交付时工作树脏。
 *      只记「新出现的脏路径」⇒ 附加仓的**存量脏文件**不会被记到本单头上（误伤）。
 *
 * 判不了的口径（不猜）：
 *   - 现场判不了（state='unavailable'）⇒ 差量判不了（两条腿都空，`known=false`）；
 *   - **基线没有**（派单时没采到这条仓的基线 —— 老任务 / 采基线失败）⇒
 *     **改动无法归属**（`attributable=false`）：脏污面与提交面都算不出来
 *     （当前那点脏文件分不清是本单留的还是别人早就在的；worker 提交过的面更是无从算起）。
 *     此时**不说零、也不说改动** —— 只说「判不了」（理由记在 `detail` 里）。
 *     why 不再退化成「只认新出现的脏路径」：没有基线就没有「基线脏路径」可减，
 *     减不出来的脏文件清单**就是**存量脏文件（world 仓长期挂着 `src/spike/planet-lod/*`），
 *     把它记成本单的改动 = **存量脏账记到本单头上**（本文件禁止事项②）。
 *   - 基线在、但基线或当前的 HEAD 读不出来 ⇒ 脏污面**可归属**（基线脏路径已知），
 *     提交面判不了 ⇒ `known=false`（提交面那条腿不据此判越界，脏污面那条腿照判）。
 */
export interface ExtraRepoDeltaResult extends ExtraRepoDelta {
  /** 差量是否**可信**（提交面与脏污面都判得出来）。false ⇒ 只留痕，不据此判越界。 */
  readonly known: boolean;
  /**
   * 差量**能不能归属到本单**（有没有基线可减）。
   * false ⇒ 一条路径都不算本单的改动（连「零改动」都不能说 —— 那是另一种判不了）。
   */
  readonly attributable: boolean;
  /** 差量判不出来时的原因（人话）。 */
  readonly detail?: string;
}

/**
 * 算差量（纯函数）。
 *
 * @param baseline 派单时采的基线（可为 undefined —— 派单时没采到）
 * @param fact 交付时采到的现场
 */
export function diffExtraRepoChanges(
  baseline: ExtraRepoBaseline | undefined,
  fact: ExtraRepoFact,
): ExtraRepoDeltaResult {
  if (fact.state === 'unavailable') {
    return {
      repo: fact.repo,
      committedPaths: [],
      dirtyPaths: [],
      known: false,
      attributable: false,
      ...(fact.detail ? { detail: fact.detail } : {}),
    };
  }
  if (!baseline) {
    // 没有基线 ⇒ 什么都不可归属（存量脏文件与本单的新改动分不开）。
    return {
      repo: fact.repo,
      committedPaths: [],
      dirtyPaths: [],
      known: false,
      attributable: false,
      detail:
        `派单时没有这条附加仓的基线快照 ⇒ 改动无法归属（当前该仓有 ${fact.dirtyPaths.length} 条脏路径，`
        + '分不清是本单留的还是存量）',
    };
  }
  const baselineDirty = new Set(baseline.dirtyPaths);
  const dirtyPaths = [...new Set(fact.dirtyPaths.filter((path) => !baselineDirty.has(path)))].sort();
  if (baseline.headCommit === null || fact.headCommit === null) {
    return {
      repo: fact.repo,
      committedPaths: [],
      dirtyPaths,
      known: false,
      attributable: true,
      detail: '基线或当前的 HEAD 读不出来 ⇒ 提交面判不了（脏污面可归属，照判）'
        + (fact.detail ? `；现场原因：${fact.detail}` : ''),
    };
  }
  return {
    repo: fact.repo,
    committedPaths: [...new Set(fact.committedPaths)].sort(),
    dirtyPaths,
    known: true,
    attributable: true,
  };
}

// ── 合同声明的归一（纯函数）──────────────────────────────────────────────────────────

/** 声明归一的失败原因（派单面据此零副作用拒收）。 */
export type ExtraRepoScopeRejection =
  | 'not-an-array'
  | 'entry-not-an-object'
  | 'repo-not-a-string'
  | 'repo-not-absolute'
  | 'repo-illegal-segment'
  | 'repo-is-git-segment'
  | 'allowed-paths-not-an-array'
  | 'allowed-path-not-a-string'
  | 'allowed-path-not-relative'
  | 'allowed-path-illegal-segment'
  | 'allowed-path-empty'
  | 'allowed-path-wildcard';

/** 声明归一的裁决结果。 */
export type ExtraRepoScopeNormalization =
  | { readonly ok: true; readonly declaration: ExtraRepoScopeDeclaration }
  | { readonly ok: false; readonly reason: ExtraRepoScopeRejection; readonly detail: string };

/**
 * 归一一个仓内相对路径前缀（`dir/**` 折成 `dir`；其余写法逐字保留）。
 *
 * why 返回**判别联合**而不是「字符串或错误码」：错误码本身也是字符串 ——
 *   用 `typeof !== 'string'` 区分会把「非法条目」当成「归一后的路径」放过去
 *   （实证：绝对路径 `/abs` 被当成合法前缀收了）。
 */
function normalizeExtraRepoRelativePrefix(
  raw: string,
): { readonly ok: true; readonly value: string } | { readonly ok: false; readonly reason: ExtraRepoScopeRejection } {
  const value = raw.trim();
  if (value.length === 0) return { ok: false, reason: 'allowed-path-empty' };
  if (value.startsWith('/')) return { ok: false, reason: 'allowed-path-not-relative' };
  if (value.includes('\\')) return { ok: false, reason: 'allowed-path-illegal-segment' };
  if (value.includes('*') || value.includes('?')) {
    // 只允许结尾的 `/**` 折成目录前缀（与写范围合同同一把尺：packages/task-engine 的
    // normalizeTaskContractPath 逐字同款口径）。
    if (value.endsWith('/**')) {
      const prefix = value.slice(0, -3);
      if (!prefix.includes('*') && !prefix.includes('?')) return normalizeExtraRepoRelativePrefix(prefix);
    }
    return { ok: false, reason: 'allowed-path-wildcard' };
  }
  const segments = value.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return { ok: false, reason: 'allowed-path-illegal-segment' };
  }
  return { ok: true, value };
}

/**
 * 归一**一条**附加仓写域声明（纯函数）。
 *
 * why 自己归一而不复用 app 层的合同归一：附加仓的路径是**仓内相对**的（不是任务工作区
 *   相对），两把尺的基准不同；且本模块在 core 层（不许 import app 层）。
 *
 * @param raw 声明的原始形状：`{ repo: string, scope_paths: string[] }`（派单入参口径；
 *   程序内调用可给驼峰 `allowedPaths`）
 */
export function normalizeExtraRepoScopeDeclaration(raw: unknown): ExtraRepoScopeNormalization {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'entry-not-an-object', detail: '附加仓写域声明必须是对象' };
  }
  const record = raw as Record<string, unknown>;
  const repoRaw = record.repo ?? record.repoPath;
  if (typeof repoRaw !== 'string') {
    return { ok: false, reason: 'repo-not-a-string', detail: '附加仓写域声明缺 repo 字段' };
  }
  const repo = repoRaw.trim();
  if (repo.length === 0) {
    return { ok: false, reason: 'repo-not-a-string', detail: '附加仓写域声明的 repo 是空串' };
  }
  if (!repo.startsWith('/')) {
    return { ok: false, reason: 'repo-not-absolute', detail: `附加仓路径必须是绝对路径：${repo}` };
  }
  const repoSegments = repo.split('/').filter((segment) => segment.length > 0);
  if (repoSegments.some((segment) => segment === '.' || segment === '..')) {
    return { ok: false, reason: 'repo-illegal-segment', detail: `附加仓路径不能含 . 或 .. 段：${repo}` };
  }
  if (repoSegments.includes('.git')) {
    return { ok: false, reason: 'repo-is-git-segment', detail: `附加仓路径不能含 .git 段：${repo}` };
  }
  // 两种拼写都收：派单面是下划线口径（`scope_paths`），程序内调用是驼峰口径（`allowedPaths`）。
  //   why 不收 `allowed_paths`：那个驼峰化后与**顶层** `allowedPaths`（派单合同那把尺）撞名 ——
  //   方言层的键映射是全工具一张表，撞名会把顶层键误转译（实证：allowedPaths 必须是非空…）。
  const allowedRaw = record.scope_paths ?? record.allowedPaths;
  if (!Array.isArray(allowedRaw)) {
    return { ok: false, reason: 'allowed-paths-not-an-array', detail: `附加仓写域声明缺 scope_paths 数组：${repo}` };
  }
  const allowedPaths: string[] = [];
  for (const [index, candidate] of allowedRaw.entries()) {
    if (typeof candidate !== 'string') {
      return {
        ok: false,
        reason: 'allowed-path-not-a-string',
        detail: `附加仓写域声明的 allowed_paths[${index}] 不是字符串：${repo}`,
      };
    }
    const normalized = normalizeExtraRepoRelativePrefix(candidate);
    if (!normalized.ok) {
      return {
        ok: false,
        reason: normalized.reason,
        detail: `附加仓写域声明的 scope_paths[${index}] 非法（${normalized.reason}）：${repo}`,
      };
    }
    if (!allowedPaths.includes(normalized.value)) allowedPaths.push(normalized.value);
  }
  return { ok: true, declaration: { repo, allowedPaths } };
}

/** 归一**一批**附加仓写域声明（纯函数）：任一条不合法 ⇒ 整批不合法（不留半截）。 */
export function normalizeExtraRepoScopeDeclarations(
  raw: unknown,
): { readonly ok: true; readonly declarations: readonly ExtraRepoScopeDeclaration[] }
  | { readonly ok: false; readonly reason: ExtraRepoScopeRejection; readonly detail: string } {
  if (!Array.isArray(raw)) {
    return { ok: false, reason: 'not-an-array', detail: '附加仓写域声明必须是数组' };
  }
  const declarations: ExtraRepoScopeDeclaration[] = [];
  for (const entry of raw) {
    const normalized = normalizeExtraRepoScopeDeclaration(entry);
    if (!normalized.ok) return normalized;
    if (!declarations.some((item) => item.repo === normalized.declaration.repo)) {
      declarations.push(normalized.declaration);
    }
  }
  return { ok: true, declarations };
}

// ── 判定（纯函数）────────────────────────────────────────────────────────────────────

/** 前缀盖住：条目等于目标，或目标是条目的路径段后继（`src/a` 盖住 `src/a/b`，不盖住 `src/ab`）。 */
function scopePrefixCovers(prefix: string, target: string): boolean {
  return prefix === target || target.startsWith(`${prefix}/`);
}

/** 一条附加仓的判定输入。 */
export interface ExtraRepoAuditInput {
  /** 派单时采的基线（可为 undefined）。 */
  readonly baseline?: ExtraRepoBaseline;
  /** 交付时采到的现场。 */
  readonly fact: ExtraRepoFact;
  /** 该仓的写域声明（没有 ⇒ 整仓合法）。 */
  readonly declaration?: ExtraRepoScopeDeclaration;
}

/**
 * 单个仓里**明细路径**的条数上限（留痕封顶用）。
 *
 * why 封顶：**计数照实，明细封顶** —— worker 在附加仓里造出上万个文件时，
 *   留痕不能跟着涨（`docs/PERFORMANCE_GUIDELINES.md`：数据不会无限增长）；
 *   但计数必须是真的（封顶的是「列出来的那些条」，不是「有多少条」）。
 */
export const EXTRA_REPO_AUDIT_PATH_CAP = 200;

/**
 * 判定**一个**附加仓：本单改了什么、哪些越界（纯函数）。
 *
 * 判定口径：
 *   - 声明了允许子路径（`scope='declared'`）⇒ 改动必须落在声明的前缀内，否则越界；
 *   - 没声明（`scope='repo_wide'`）⇒ **整仓合法**（只留痕，不判越界）——
 *     派单方点名了这个仓就是让它能写；没点名子路径时把仓内改动判死是**误伤**
 *     （m119 既有用法：只声明 extra_rw_paths、不声明子路径）；
 *   - **改动不可归属**（`attributable=false` —— 没有基线）⇒ 记「判不了」：
 *     **不说零、也不说改动**（存量脏账记到本单头上是误伤；说零是撒谎），
 *     也不判越界（判不了 ≠ 判没了），只留痕 + 记原因；
 *   - 提交面判不出来（`known=false`，基线在但 HEAD 读不出）⇒ 提交面那条腿不判越界，
 *     脏污面那条腿（可归属）照判。
 */
export function auditExtraRepo(input: ExtraRepoAuditInput): ExtraRepoAuditEntry {
  const delta = diffExtraRepoChanges(input.baseline, input.fact);
  const declaration = input.declaration;
  const scope: ExtraRepoScopeMode = declaration ? 'declared' : 'repo_wide';
  const allowedPaths = declaration?.allowedPaths ?? [];
  const changed = [...new Set([...delta.committedPaths, ...delta.dirtyPaths])].sort();
  const violationAll = scope === 'declared' && delta.attributable
    ? changed.filter((path) => !allowedPaths.some((prefix) => scopePrefixCovers(prefix, path)))
    : [];
  // 计数照实、明细封顶（封的是「列出来的条数」，不是「有多少条」）。
  const committedPaths = delta.committedPaths.slice(0, EXTRA_REPO_AUDIT_PATH_CAP);
  const dirtyPaths = delta.dirtyPaths.slice(0, EXTRA_REPO_AUDIT_PATH_CAP);
  const violations = violationAll.slice(0, EXTRA_REPO_AUDIT_PATH_CAP);
  const truncated = changed.length > committedPaths.length + dirtyPaths.length
    || violationAll.length > violations.length;
  const state: ExtraRepoAuditEntry['state'] = input.fact.state === 'unavailable'
    ? 'unavailable'
    : !delta.attributable
      ? 'unavailable'
      : changed.length > 0
        ? 'changed'
        : 'clean';
  return {
    repo: input.fact.repo,
    state,
    scope,
    allowedPaths,
    committedPaths,
    dirtyPaths,
    changedCount: changed.length,
    violations,
    known: delta.known,
    ...(truncated ? { truncated: true } : {}),
    ...(delta.detail ? { detail: delta.detail } : {}),
  };
}

/**
 * 判定**一批**附加仓（纯函数）：出整体结论 + 越界清单 + 留痕条目。
 *
 * @param inputs 各仓的判定输入（顺序 = 声明/合同里点名的顺序）
 */
export function auditExtraRepos(
  inputs: readonly ExtraRepoAuditInput[],
): ExtraRepoAudit {
  const repos = inputs.map(auditExtraRepo);
  const violations = repos
    .flatMap((entry) => entry.violations.map((path) => `${entry.repo}::${path}`))
    .sort();
  const changedRepoCount = repos.filter((entry) => entry.state === 'changed').length;
  const changedPathCount = repos.reduce((sum, entry) => sum + entry.changedCount, 0);
  return {
    status: violations.length === 0 ? 'passed' : 'failed',
    repos,
    violations,
    changedRepoCount,
    changedPathCount,
  };
}

/**
 * 人话摘要（回执 / 审计行用；纯函数）。
 *
 * why 要人话：审计条目是给**父会话复核**看的 —— 「附加仓 world 改了 3 个文件」比
 *   一串 JSON 路径更能一眼看出交付有没有带上素材。
 */
export function describeExtraRepoAudit(audit: ExtraRepoAudit): string {
  if (audit.repos.length === 0) return '未声明附加可写仓';
  const parts = audit.repos.map((entry) => {
    if (entry.state === 'unavailable') {
      return `${entry.repo}：判不了（${entry.detail ?? '探针不可用'}）`;
    }
    if (entry.state === 'clean') return `${entry.repo}：零改动`;
    const detail = entry.violations.length > 0
      ? `，其中 ${entry.violations.length} 个越界`
      : '';
    return `${entry.repo}：${entry.changedCount} 个改动${detail}`;
  });
  const summary = `附加可写仓 ${parts.join('；')}`;
  return audit.violations.length > 0 ? `${summary}（越界清单见审计）` : summary;
}
