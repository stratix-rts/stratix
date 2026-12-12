import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'src/app/main/main-entry.ts');
const builtins = new Set(builtinModules.flatMap((name) => [name, `node:${name}`]));
const parents = new Map([[entry, null]]);
const queue = [entry];
const violations = [];

function sourceLines(file) {
  return readFileSync(file, 'utf8').split('\n');
}

function lineOf(source, offset) {
  return source.slice(0, offset).split('\n').length;
}

function resolveLocal(fromFile, specifier) {
  let base;
  if (specifier.startsWith('.')) base = path.resolve(path.dirname(fromFile), specifier);
  else if (specifier.startsWith('@/')) base = path.join(root, 'src', specifier.slice(2));
  else if (specifier.startsWith('@stratix-core/')) base = path.join(root, 'src/stratix-core', specifier.slice(14));
  else return null;
  base = base.replace(/\?.*$/, '');
  const candidates = [base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, path.join(base, 'index.ts'), path.join(base, 'index.js')];
  return candidates.find((candidate) => existsSync(candidate) && /\.(?:ts|tsx|js|mjs)$/.test(candidate)) ?? null;
}

while (queue.length > 0) {
  const file = queue.shift();
  const source = readFileSync(file, 'utf8');
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, (comment) => ' '.repeat(comment.length));
  const importPattern = /\b(import|export)\s+(type\s+)?[^'";]*?\bfrom\s*['"]([^'"]+)['"]|\bimport\s*['"]([^'"]+)['"]/g;
  for (const match of withoutComments.matchAll(importPattern)) {
    const specifier = match[3] ?? match[4];
    const typeOnly = match[2] !== undefined;
    const line = lineOf(withoutComments, match.index ?? 0);
    if (builtins.has(specifier)) {
      if (!typeOnly) violations.push({ file, line, specifier });
      continue;
    }
    if (typeOnly || match[1] === 'export') {
      if (typeOnly) continue;
    }
    const resolved = resolveLocal(file, specifier);
    if (resolved && !parents.has(resolved)) {
      parents.set(resolved, { file, line, specifier });
      queue.push(resolved);
    }
  }
}

function chainTo(target) {
  const chain = [];
  let current = target;
  while (current !== null) {
    const parent = parents.get(current);
    chain.push({ file: current, via: parent });
    current = parent?.file ?? null;
  }
  return chain.reverse();
}

console.log(`entry=${path.relative(root, entry)}`);
console.log(`reachableLocalModules=${parents.size}`);
console.log(`runtimeBuiltinImports=${violations.length}`);
for (const violation of violations) {
  console.log(`\n${path.relative(root, violation.file)}:${violation.line} imports ${violation.specifier}`);
  for (const item of chainTo(violation.file)) {
    const via = item.via ? ` (from ${path.relative(root, item.via.file)}:${item.via.line} ${item.via.specifier})` : '';
    console.log(`  ${path.relative(root, item.file)}${via}`);
  }
}
