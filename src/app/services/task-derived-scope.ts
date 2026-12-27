/**
 * 文件职责：**合同派生写范围**（import 贯通面派生）—— 派单合同的人工白名单之外，
 * 凡属「worker 改动集内 import 贯通面」的路径，按本文件的派生规则并进**生效写范围**，
 * 并给每条派生路径留一条可审计的派生依据（哪个文件引出了哪条派生路径）。
 *
 * 背景（_82 R1 实证死穴）：派单合同 allowedPaths 全靠人肉枚举，worker 实际必改的
 * **import 贯通面**（改了 A，A import 的 B 也必须跟着改：签名、类型、导出面）常常
 * 不在合同里 ⇒ 交付审计判 write_scope_violation ⇒ 好交付被冤杀，整轮白烧
 * （实证：_82 R1 的 scripts 三件套）。人工枚举不可能穷举「改了谁就必须改谁」，
 * 那张表只能由**改动集 × import 图**现算。
 *
 * 派生规则（四条，逐条可审计）：
 *   ① **种子**：改动集 ∩ 人工白名单（且不在禁止清单内）的文件 —— 只有合同内的改动
 *      才有资格「引出」别的路径；
 *   ② **贯通**：沿 import 边（改动集内部的「A import B」关系）从种子出发广度优先，
 *      可传递（A→B→C 都算）；到达的文件若**在改动集内**、**不在人工白名单**、
 *      **不在禁止清单** ⇒ 派生放行；
 *   ③ **禁止清单压制优先**：forbidden 盖住的路径一条都不派生（补进去会让合同自相矛盾）；
 *   ④ **只开改动集内的面**：派生路径必定是 worker 真改过的文件 —— 不凭空开面、
 *      不改「没碰过就不在范围外」这一层含义。
 *
 * 边界（本文件的硬纪律）：
 *   - **只补白名单**：不动 forbidden 判定、不动 G2 的越界裁决函数
 *     （`auditTaskWriteScope` 一字不改；本文件只算出「该并进白名单的那几条」）；
 *   - **幂等**：人工白名单已盖住的路径不重复派生；
 *   - **纯函数**：零 fs、零子进程、零 IO —— 仓内 import 图由宿主端口喂进来
 *     （node 实现在 `./task-derived-scope-node.ts`）。
 *
 * @since task_1798164140171_10 · mission_1798122373512_138
 */

/* ------------------------------------------------------------------ *
 * 形状
 * ------------------------------------------------------------------ */

/** 改动集内部的一条 import 边：A（改动文件）import 了 B（改动文件）。 */
export interface TaskImportEdge {
  /** 边的起点（改动文件的仓内相对路径）。 */
  readonly importer: string;
  /** 边的终点（改动文件的仓内相对路径）。 */
  readonly target: string;
  /** 派生依据：import 说明符原文（台账里逐字留痕）。 */
  readonly specifier: string;
}

/** 一条派生放行路径 + 它的派生依据（审计台账的最小单元）。 */
export interface TaskDerivedScopeEntry {
  /** 被派生放行的路径（仓内相对路径）。 */
  readonly path: string;
  /** 派生依据：哪个改动文件引出了这条路径。 */
  readonly importedBy: string;
  /** 派生依据：那条 import 说明符原文。 */
  readonly specifier: string;
  /** 派生依据链：从合同内的种子文件一路到本条的传递路径（含首尾）。 */
  readonly chain: readonly string[];
}

/** 派生结果（纯判定面）。 */
export interface TaskDerivedScopeReport {
  /** 派生放行的路径与依据（按路径升序）。 */
  readonly entries: readonly TaskDerivedScopeEntry[];
  /** 生效写范围 = 人工白名单 ∪ 派生路径（人工白名单保序在前）。 */
  readonly effectiveAllowedPaths: readonly string[];
}

/** 单单派生路径条数上限（防一份改动集撑爆合同）。 */
export const MAX_DERIVED_SCOPE_PATHS = 50;

/* ------------------------------------------------------------------ *
 * 路径归一与前缀判定（与合同归一同一把尺：`dir/**` 折成 `dir`）
 * ------------------------------------------------------------------ */

/** 一条写范围条目归一后的路径前缀；非法条目（绝对路径 / 反斜杠 / `.` `..` 段 / 空）⇒ null。 */
export function normalizeScopePrefix(raw: string): string | null {
  let value = raw.trim();
  if (value.endsWith('/**')) value = value.slice(0, -3);
  value = value.replace(/\/+$/u, '');
  if (value.length === 0) return null;
  if (value.startsWith('/') || value.includes('\\')) return null;
  const segments = value.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return null;
  }
  return value;
}

/** 前缀盖住：条目等于目标，或目标是条目的路径段后继（`src/a` 盖住 `src/a/b`，不盖住 `src/ab`）。 */
export function scopePrefixCovers(prefix: string, target: string): boolean {
  return prefix === target || target.startsWith(`${prefix}/`);
}

/** 仓内相对路径归一（POSIX 分隔；非法条目 ⇒ null）。 */
function normalizeRepoPath(raw: string): string | null {
  const value = raw.trim().split('\\').join('/').replace(/^\.\//u, '');
  if (value.length === 0 || value.startsWith('/')) return null;
  const segments = value.split('/');
  if (segments.some((segment) => segment.length === 0 || segment === '.' || segment === '..')) {
    return null;
  }
  return segments.join('/');
}

/* ------------------------------------------------------------------ *
 * import 说明符 → 仓内候选路径
 * ------------------------------------------------------------------ */

/**
 * 从一份源码文本里抽出所有静态/动态 import 说明符。
 *
 * 四式样（单/双引号、`import … from 'x'` / `import('x')` / `export … from 'x'` /
 * `require('x')`）—— 与类型耦合扫同款口径（同一处事实源，见 `./task-delivery-coupling.ts`
 * 的再导出）。
 */
export function extractImportSpecifiers(sourceText: string): readonly string[] {
  const specifiers: string[] = [];
  const pattern =
    /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s*)['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(sourceText)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

/**
 * 说明符 → 仓内路径映射（依据 tsconfig paths + jest moduleNameMapper 同口径）：
 *   - `@/*` → `src/*`；
 *   - `@stratix-core/*` → `src/stratix-core/*`；
 *   - `@stratix-rts/task-engine` → `packages/task-engine/src/index.ts`；
 *   - 相对说明符（`./` `../`）原样返回（由调用方按 importer 目录拼）；
 *   - 裸包名（npm 包 / `node:` 前缀）→ null（不可能指向仓内文件）。
 */
export function resolveImportSpecifierToRepoPath(specifier: string): string | null {
  const value = specifier.trim();
  if (value.length === 0) return null;
  if (value.startsWith('@/')) return `src/${value.slice(2)}`;
  if (value.startsWith('@stratix-core/')) {
    return `src/stratix-core/${value.slice('@stratix-core/'.length)}`;
  }
  if (value === '@stratix-rts/task-engine') return 'packages/task-engine/src/index.ts';
  if (value.startsWith('./') || value.startsWith('../')) return value;
  return null;
}

/** POSIX 路径拼接（`..` 段吃掉前一段；越出仓根 ⇒ null）。 */
function joinRepoPath(directory: string, relative: string): string | null {
  const segments = [
    ...directory.split('/').filter((segment) => segment.length > 0 && segment !== '.'),
    ...relative.split('/').filter((segment) => segment.length > 0 && segment !== '.'),
  ];
  const stack: string[] = [];
  for (const segment of segments) {
    if (segment === '..') {
      if (stack.length === 0) return null; // 越出仓根 ⇒ 不在仓内
      stack.pop();
      continue;
    }
    stack.push(segment);
  }
  return stack.join('/');
}

/**
 * 说明符 → 以 importer 为基准的仓内候选路径（**未带扩展名**）。
 *
 * 相对说明符按 importer 所在目录拼；别名说明符走仓内路径映射；
 * 裸包名 / 越出仓根 ⇒ null（不硬造：认不准就不派生）。
 */
export function resolveImportTargetInRepo(
  importerPath: string,
  specifier: string,
): string | null {
  const value = specifier.trim();
  if (value.length === 0) return null;
  if (value.startsWith('./') || value.startsWith('../')) {
    const directory = importerPath.split('/').slice(0, -1).join('/');
    const joined = joinRepoPath(directory, value);
    return joined === null || joined.length === 0 ? null : joined;
  }
  const mapped = resolveImportSpecifierToRepoPath(value);
  return mapped === null ? null : normalizeRepoPath(mapped);
}

/**
 * 候选路径 → 改动集里真实存在的那条路径（扩展名 / index 形状逐个试）。
 *
 * why 要试多种形状：import 说明符到磁盘实体可以带也可以不带扩展名（ts 约定 `.ts`/`.tsx`
 * 与目录 `/index.ts` 省略），而改动集清单永远带全名。
 */
export function matchRepoPathCandidate(
  candidate: string,
  knownPaths: ReadonlySet<string>,
): string | null {
  const shapes = [
    candidate,
    `${candidate}.ts`,
    `${candidate}.tsx`,
    `${candidate}.js`,
    `${candidate}.jsx`,
    `${candidate}.mjs`,
    `${candidate}.cjs`,
    `${candidate}.json`,
    `${candidate}/index.ts`,
    `${candidate}/index.tsx`,
    `${candidate}/index.js`,
  ];
  for (const shape of shapes) {
    if (knownPaths.has(shape)) return shape;
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 派生判定（主入口）
 * ------------------------------------------------------------------ */

/**
 * 合同派生写范围（纯函数）。
 *
 * @param changedPaths worker 的改动集（仓内相对路径；tracked diff ∪ untracked）
 * @param edges 改动集内部的 import 边
 * @param allowedPaths 人工白名单（合同的 allowedPaths）
 * @param forbiddenPaths 禁止清单（合同的 forbiddenPaths）
 */
export function deriveImportSurfaceScope(input: {
  readonly changedPaths: readonly string[];
  readonly edges: readonly TaskImportEdge[];
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths: readonly string[];
}): TaskDerivedScopeReport {
  const changed = new Set<string>();
  for (const raw of input.changedPaths ?? []) {
    const normalized = normalizeRepoPath(raw);
    if (normalized !== null) changed.add(normalized);
  }
  const explicitPrefixes = (input.allowedPaths ?? [])
    .map(normalizeScopePrefix)
    .filter((prefix): prefix is string => prefix !== null);
  const forbiddenPrefixes = (input.forbiddenPaths ?? [])
    .map(normalizeScopePrefix)
    .filter((prefix): prefix is string => prefix !== null);

  const isExplicitlyAllowed = (candidate: string): boolean =>
    explicitPrefixes.some((prefix) => scopePrefixCovers(prefix, candidate));
  const isForbidden = (candidate: string): boolean =>
    forbiddenPrefixes.some((prefix) => scopePrefixCovers(prefix, candidate));

  // 种子：改动集 ∩ 人工白名单（forbidden 压制优先 —— 被禁的文件没有资格引出别的路径）。
  const seeds: string[] = [];
  for (const candidate of [...changed].sort()) {
    if (!isExplicitlyAllowed(candidate)) continue;
    if (isForbidden(candidate)) continue;
    seeds.push(candidate);
  }

  // 邻接表：importer → 它引出的改动集内目标。
  const adjacency = new Map<string, TaskImportEdge[]>();
  for (const edge of input.edges ?? []) {
    const importer = normalizeRepoPath(edge.importer);
    const target = normalizeRepoPath(edge.target);
    if (importer === null || target === null) continue;
    if (!changed.has(importer) || !changed.has(target)) continue;
    const bucket = adjacency.get(importer);
    if (bucket) bucket.push(edge);
    else adjacency.set(importer, [edge]);
  }

  const derived = new Map<string, TaskDerivedScopeEntry>();
  const chainOf = new Map<string, string[]>();
  const queue: string[] = [...seeds];
  for (const seed of seeds) chainOf.set(seed, [seed]);

  while (queue.length > 0) {
    const importer = queue.shift() as string;
    const importerChain = chainOf.get(importer) ?? [importer];
    for (const edge of adjacency.get(importer) ?? []) {
      if (derived.size >= MAX_DERIVED_SCOPE_PATHS) break;
      const target = normalizeRepoPath(edge.target);
      if (target === null) continue;
      if (!changed.has(target)) continue; // ④ 只开改动集内的面
      if (isExplicitlyAllowed(target)) continue; // 幂等：人工白名单已盖住
      if (isForbidden(target)) continue; // ③ 禁止清单压制优先
      if (derived.has(target)) continue;
      const chain = [...importerChain, target];
      derived.set(target, {
        path: target,
        importedBy: importer,
        specifier: edge.specifier,
        chain,
      });
      chainOf.set(target, chain);
      queue.push(target);
    }
  }

  const entries = [...derived.values()].sort((left, right) => left.path.localeCompare(right.path));
  const effectiveAllowedPaths = [
    ...(input.allowedPaths ?? []),
    ...entries.map((entry) => entry.path),
  ];
  return { entries, effectiveAllowedPaths };
}
