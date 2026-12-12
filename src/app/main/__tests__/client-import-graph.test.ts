import { existsSync, readFileSync } from 'fs';
import { builtinModules } from 'module';
import path from 'path';

interface ImportEdge {
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
}

interface BuiltinViolation extends ImportEdge {
  readonly chain: readonly string[];
}

const sourceRoot = path.resolve(__dirname, '../../..');
const repositoryRoot = path.resolve(sourceRoot, '..');
const clientEntry = path.join(__dirname, '../main-entry.ts');
const nodeBuiltins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else if (specifier.startsWith('@/')) {
    base = path.join(sourceRoot, specifier.slice(2));
  } else if (specifier.startsWith('@stratix-core/')) {
    base = path.join(sourceRoot, 'stratix-core', specifier.slice(14));
  } else if (specifier === '@stratix/task-engine') {
    base = path.join(repositoryRoot, 'packages/task-engine/src/index');
  } else {
    return null;
  }
  base = base.replace(/\?.*$/, '');
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.js'),
  ];
  return candidates.find((candidate) => existsSync(candidate) && /\.(?:ts|tsx|js|mjs)$/.test(candidate)) ?? null;
}

function sourceWithoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (comment) => ' '.repeat(comment.length));
}

function chainTo(file: string, parents: ReadonlyMap<string, ImportEdge | null>): readonly string[] {
  const chain = [file];
  let current = file;
  while (current !== clientEntry) {
    const parent = parents.get(current);
    if (!parent) break;
    chain.unshift(parent.file);
    current = parent.file;
  }
  return chain;
}

function findRuntimeBuiltinImports(entry: string): { readonly visited: ReadonlySet<string>; readonly violations: readonly BuiltinViolation[] } {
  const parents = new Map<string, ImportEdge | null>([[entry, null]]);
  const queue = [entry];
  const violations: BuiltinViolation[] = [];
  const staticImport = /\b(import|export)\s+(type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;

  while (queue.length > 0) {
    const file = queue.shift()!;
    const source = sourceWithoutComments(readFileSync(file, 'utf8'));
    for (const match of source.matchAll(staticImport)) {
      const specifier = match[3] ?? match[4];
      const typeOnly = match[2] !== undefined;
      const line = source.slice(0, match.index).split('\n').length;
      if (nodeBuiltins.has(specifier)) {
        if (!typeOnly) violations.push({ file, line, specifier, chain: chainTo(file, parents) });
        continue;
      }
      if (typeOnly) continue;
      const resolved = resolveLocalModule(file, specifier);
      if (resolved && !parents.has(resolved)) {
        parents.set(resolved, { file, line, specifier });
        queue.push(resolved);
      }
    }
  }
  return { visited: new Set(parents.keys()), violations };
}

function formatViolation(violation: BuiltinViolation): string {
  const location = `${path.relative(repositoryRoot, violation.file)}:${violation.line}`;
  const chain = violation.chain.map((file) => path.relative(repositoryRoot, file)).join(' -> ');
  return `${location} imports ${violation.specifier}\n${chain}`;
}

test('client entry static import graph has no runtime Node builtin imports', () => {
  const { visited, violations } = findRuntimeBuiltinImports(clientEntry);
  expect(visited.has(path.join(sourceRoot, 'app/services/task-service.ts'))).toBe(true);
  expect(violations.map(formatViolation)).toEqual([]);
});
