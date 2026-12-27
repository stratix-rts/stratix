/**
 * 文件职责：架构扫描器共用的「仓内模块解析 + re-export 追踪」工具（@since task_1797562177964_12，M1-a R5 返修）。
 *
 *   背景（M1-a 契约包抽离）：`src/core/types.ts` 与 `src/core/bus.ts` 现在是 `@stratix/contracts` 的
 *   **再导出 shim** —— 契约声明物理上搬进了 `packages/contracts/src/`。任何「只读契约文件本体」的扫描器
 *   都会因此读空：命令名取不到（命令对等矩阵）、契约名集合取不到（架构铁律 LAW-5）。
 *
 *   本模块提供两件事（**只取数、不裁决**）：
 *     ① 仓内模块解析：把 import/export 的模块规格解析成**仓库相对**文件路径。
 *        额外认两个仓内包别名（`@stratix/contracts` / `@stratix-rts/task-engine`）——
 *        口径与 `scripts/design/contracts-symbol-check.mjs` 一致（按仓内相对路径找契约包，
 *        不依赖 node_modules 布局，也不读 dist 构建产物）。
 *     ② re-export 追踪：沿 `export * from` / `export { X } from` 链，找到某个导出名的**真实声明文件**。
 *
 *   禁止事项：
 *     1. 在这里做裁决（豁免 / 放行 / 跳过）—— 本模块只回答「这个符号在哪定义」；
 *     2. 解析不出来就静默当「没有」—— 解析失败一律返回 null，由调用方决定怎么报错；
 *     3. 读 dist 构建产物 —— 一律读仓内**源码**（dist 是构建产物，可能过期）。
 */
import * as fs from 'fs';
import * as path from 'path';

import * as ts from 'typescript';

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

/**
 * 仓内包别名 → 包源码根（仓库相对 posix）。
 * why 按**源码根**而不是包目录：契约包的主入口是 `packages/contracts/src/index.ts`，
 *   源码口径与 jest 的 moduleNameMapper / vite 的 alias 一致（同 @stratix-rts/task-engine 先例）。
 */
export const PACKAGE_SOURCE_ROOTS: ReadonlyMap<string, string> = new Map([
  ['@stratix/contracts', 'packages/contracts/src'],
  ['@stratix-rts/task-engine', 'packages/task-engine/src'],
]);

/** 源码树根（仓内相对 posix）—— 契约包按它的相对层级同构拷贝。 */
export const SOURCE_ROOT = 'src';

/* ------------------------------------------------------------------ *
 * 基础工具
 * ------------------------------------------------------------------ */

/** 仓库相对路径，统一成 posix 分隔（Windows 上 path.sep 是反斜杠）。 */
export function toRepoRelative(repoRoot: string, absolute: string): string {
  return path.relative(repoRoot, absolute).split(path.sep).join('/');
}

/** 去掉源码扩展名（.ts / .tsx）。 */
function stripSourceExtension(relPath: string): string {
  return relPath.replace(/\.(tsx?|jsx?)$/, '');
}

/**
 * 仓内模块规格 → 仓库相对文件路径；解析不出来返回 null（外部依赖 / 资源 / 无法解析）。
 * 认的规格：相对路径、`@/`、`@stratix-core/`、两个仓内包别名。
 */
export function resolveModuleFile(repoRoot: string, fromRelPath: string, spec: string): string | null {
  let base: string | null = null;
  if (spec.startsWith('.')) {
    base = path.posix.join(path.posix.dirname(fromRelPath), spec);
  } else if (spec.startsWith('@/')) {
    base = path.posix.join(SOURCE_ROOT, spec.slice(2));
  } else if (spec.startsWith('@stratix-core/')) {
    base = path.posix.join(SOURCE_ROOT, 'stratix-core', spec.slice('@stratix-core/'.length));
  } else {
    for (const [pkg, root] of PACKAGE_SOURCE_ROOTS) {
      if (spec === pkg) {
        base = path.posix.join(root, 'index');
        break;
      }
      if (spec.startsWith(`${pkg}/`)) {
        base = path.posix.join(root, spec.slice(pkg.length + 1));
        break;
      }
    }
  }
  if (base === null) return null;

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    path.posix.join(base, 'index.ts'),
    path.posix.join(base, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    const absolute = path.join(repoRoot, candidate);
    try {
      if (fs.existsSync(absolute) && fs.statSync(absolute).isFile()) return candidate;
    } catch {
      /* 忽略：读不到就当解析不出来 */
    }
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 源码解析（带缓存）
 * ------------------------------------------------------------------ */

/** 一个文件的解析结果。 */
interface ParsedSource {
  readonly relPath: string;
  readonly text: string;
  readonly sf: ts.SourceFile;
}

/** 仓内源码索引：解析缓存 + 模块解析 + re-export 追踪。 */
export class SourceIndex {
  private readonly cache = new Map<string, ParsedSource | null>();

  constructor(readonly repoRoot: string) {}

  /** 取（并缓存）一个文件的解析结果；文件不存在返回 null。 */
  parse(relPath: string): ParsedSource | null {
    if (this.cache.has(relPath)) return this.cache.get(relPath) ?? null;
    const absolute = path.join(this.repoRoot, relPath);
    let parsed: ParsedSource | null = null;
    if (fs.existsSync(absolute)) {
      const text = fs.readFileSync(absolute, 'utf8');
      parsed = { relPath, text, sf: ts.createSourceFile(absolute, text, ts.ScriptTarget.Latest, true) };
    }
    this.cache.set(relPath, parsed);
    return parsed;
  }

  /** 模块规格 → 仓库相对文件路径。 */
  resolve(fromRelPath: string, spec: string): string | null {
    return resolveModuleFile(this.repoRoot, fromRelPath, spec);
  }
}

/* ------------------------------------------------------------------ *
 * 顶层导出声明
 * ------------------------------------------------------------------ */

/** 一个顶层导出声明。 */
export interface TopLevelDeclaration {
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly kind: 'interface' | 'type' | 'class' | 'enum' | 'const' | 'function';
}

/**
 * 收集一个文件里的**本地**顶层导出声明（interface / type / class / enum / const / function）。
 * why 只收本地的：`export { X } from '…'` 是**转发**，声明在别的文件里 —— 转发不是第二事实源。
 */
export function collectTopLevelDeclarations(index: SourceIndex, relPath: string): TopLevelDeclaration[] {
  const parsed = index.parse(relPath);
  if (!parsed) return [];
  const out: TopLevelDeclaration[] = [];
  for (const stmt of parsed.sf.statements) {
    const modifiers = ts.canHaveModifiers(stmt) ? ts.getModifiers(stmt) ?? [] : [];
    if (!modifiers.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
    const { line } = parsed.sf.getLineAndCharacterOfPosition(stmt.getStart(parsed.sf));
    if (ts.isInterfaceDeclaration(stmt)) {
      out.push({ name: stmt.name.text, file: relPath, line: line + 1, kind: 'interface' });
    } else if (ts.isTypeAliasDeclaration(stmt)) {
      out.push({ name: stmt.name.text, file: relPath, line: line + 1, kind: 'type' });
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      out.push({ name: stmt.name.text, file: relPath, line: line + 1, kind: 'class' });
    } else if (ts.isEnumDeclaration(stmt) && stmt.name) {
      out.push({ name: stmt.name.text, file: relPath, line: line + 1, kind: 'enum' });
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      out.push({ name: stmt.name.text, file: relPath, line: line + 1, kind: 'function' });
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          out.push({ name: decl.name.text, file: relPath, line: line + 1, kind: 'const' });
        }
      }
    }
  }
  return out;
}

/** 文件里本地声明的导出名集合。 */
export function localDeclarationNames(index: SourceIndex, relPath: string): ReadonlySet<string> {
  return new Set(collectTopLevelDeclarations(index, relPath).map((d) => d.name));
}

/* ------------------------------------------------------------------ *
 * re-export 追踪
 * ------------------------------------------------------------------ */

/** 一条 re-export 边。 */
export interface ReExportEdge {
  /** 目标文件（仓库相对 posix）。 */
  readonly target: string;
  /**
   * 导出名 → 目标文件里的原名；null = `export *`（全部名字都算）。
   */
  readonly names: ReadonlyMap<string, string> | null;
}

/** 文件里的全部 re-export 边（`export … from '…'`；不含无 from 的本地再导出）。 */
export function reExportEdges(index: SourceIndex, relPath: string): ReExportEdge[] {
  const parsed = index.parse(relPath);
  if (!parsed) return [];
  const edges: ReExportEdge[] = [];
  for (const stmt of parsed.sf.statements) {
    if (!ts.isExportDeclaration(stmt) || !stmt.moduleSpecifier) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const target = index.resolve(relPath, stmt.moduleSpecifier.text);
    if (target === null) continue;
    const clause = stmt.exportClause;
    if (clause === undefined) {
      // `export * from '…'`（含 `export * as ns from '…'`）
      edges.push({ target, names: null });
      continue;
    }
    if (!ts.isNamedExports(clause)) continue;
    const names = new Map<string, string>();
    for (const element of clause.elements) {
      names.set(element.name.text, (element.propertyName ?? element.name).text);
    }
    edges.push({ target, names });
  }
  return edges;
}

/** 文件里 `import { X as Y } from '…'` 的本地名 → 目标文件里的原名 + 目标文件。 */
export function localImportOrigins(
  index: SourceIndex,
  relPath: string
): ReadonlyMap<string, { readonly target: string; readonly original: string }> {
  const parsed = index.parse(relPath);
  if (!parsed) return new Map();
  const out = new Map<string, { target: string; original: string }>();
  for (const stmt of parsed.sf.statements) {
    if (!ts.isImportDeclaration(stmt) || !stmt.importClause) continue;
    if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
    const target = index.resolve(relPath, stmt.moduleSpecifier.text);
    if (target === null) continue;
    const bindings = stmt.importClause.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      out.set(element.name.text, { target, original: (element.propertyName ?? element.name).text });
    }
  }
  return out;
}

/**
 * 某个导出名的**真实声明文件**：从 `fromRelPath` 出发，沿 re-export 链找。
 *
 * 链路规则：
 *   - 本地声明了这个名字 → 就是它；
 *   - `export * from 'X'` → 到 X 里继续找；
 *   - `export { A as B } from 'X'` → 到 X 里找 A；
 *   - `export { B }`（本地再导出，B 是 import 进来的）→ 到 B 的来源模块里继续找。
 *
 * 找不到返回 null（不是「一定没有」，是「解析不到」—— 由调用方决定怎么报错）。
 */
export function declarationSite(index: SourceIndex, fromRelPath: string, name: string): string | null {
  const seen = new Set<string>();
  const queue: { readonly file: string; readonly name: string }[] = [{ file: fromRelPath, name }];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    const { file, name: wanted } = current;
    if (seen.has(`${file}|${wanted}`)) continue;
    seen.add(`${file}|${wanted}`);
    if (localDeclarationNames(index, file).has(wanted)) return file;

    for (const edge of reExportEdges(index, file)) {
      if (edge.names === null) {
        queue.push({ file: edge.target, name: wanted });
        continue;
      }
      const original = edge.names.get(wanted);
      if (original !== undefined) queue.push({ file: edge.target, name: original });
    }

    // 本地再导出：`export { B }` —— B 是从别的文件 import 进来的
    const origins = localImportOrigins(index, file);
    const origin = origins.get(wanted);
    if (origin !== undefined) queue.push({ file: origin.target, name: origin.original });
  }
  return null;
}

/* ------------------------------------------------------------------ *
 * 契约面（shim → 真实声明文件）
 * ------------------------------------------------------------------ */

/**
 * 契约面文件（`src/core/types.ts` 这类 shim）的**真实声明文件**。
 *
 * why 需要这一步：M1-a 之后契约声明物理上在 `packages/contracts/src/core/types.ts`，
 *   `src/core/types.ts` 只是再导出 shim。扫描器若只读 shim 本体，契约名集合会读空 ——
 *   LAW-5（契约单一事实源）就静默失效了。
 *
 * 解析规则（**同尾**）：沿 shim 的 re-export 链可达的模块里，取仓内路径与 shim **同尾**的那个。
 *   why 同尾可用：契约包按 `src/` 的相对层级**同构拷贝**（见 `scripts/repo-split/cross-repo-check.mjs`
 *   的「契约包源码」段：`dest = CONTRACTS_SRC + entry.path.replace(/^src\//, '')`），
 *   所以 `src/core/types.ts` 的对应物恒是 `packages/contracts/src/core/types.ts`。
 *   why 必须挑出「同尾」而不是把整桶都算进来：桶文件 `packages/contracts/src/index.ts` 会把
 *   core/types、core/bus、world-sync/protocol、rest-dto/* 全导出来 ——
 *   那些是**别的**契约面（REST DTO 归 app 层），算进 core 的契约面会把「app 侧另有实现」
 *   误判成 core 契约漂移。
 *
 * 兜底：shim 本体有本地导出声明 → 它自己就是契约面；同尾候选不唯一 → 取链上唯一有本地声明的模块；
 * 都不成立 → 返回 shim 本体（由调用方按「没解析到」报错，绝不静默当空集合）。
 */
export function resolveContractHome(index: SourceIndex, contractRelPath: string): string {
  if (localDeclarationNames(index, contractRelPath).size > 0) return contractRelPath;

  // 沿 re-export 链可达的模块（广度优先，去重）。
  const reachable: string[] = [];
  const seen = new Set<string>();
  const queue: string[] = [contractRelPath];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) break;
    if (seen.has(current)) continue;
    seen.add(current);
    if (current !== contractRelPath) reachable.push(current);
    for (const edge of reExportEdges(index, current)) queue.push(edge.target);
  }

  // 同尾候选：仓内路径（去扩展名）以 shim 在 src/ 下的相对层级结尾。
  const tail = stripSourceExtension(
    contractRelPath.startsWith(`${SOURCE_ROOT}/`) ? contractRelPath.slice(SOURCE_ROOT.length + 1) : contractRelPath,
  );
  const sameTail = reachable.filter((candidate) => {
    const stripped = stripSourceExtension(candidate);
    return stripped === tail || stripped.endsWith(`/${tail}`);
  });
  if (sameTail.length === 1) return sameTail[0];

  const withDeclarations = reachable.filter((candidate) => localDeclarationNames(index, candidate).size > 0);
  if (withDeclarations.length === 1) return withDeclarations[0];
  return contractRelPath;
}
