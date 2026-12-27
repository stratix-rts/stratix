#!/usr/bin/env node
// 静态 import 图权重探针（只读：仅读取仓库源码文件；无网络、无子进程、无写入）。
//
// 从入口 src/stratix-gateway/index.ts 出发，解析静态 import / export-from /
// 动态 import() / require() 的模块说明符，统计：
//   1) 可达 TS/JSON 模块总数与源码字节总量（本仓 src/** + packages/task-engine/src/**）
//   2) 按目录的模块数 / 字节分布
//   3) 每个模块的可达子树大小（SCC 缩点后按拓扑序精确计算）top10
//   4) 扇入最高的共享模块 top10
//   5) 外部 npm 依赖：去重计数 + 被引用文件数 top15
//
// 解析口径：
//   - 值导入计入权重；`import type` / `export type` 单列（tsx/esbuild 转译后消除，不占运行时内存）
//   - 别名：`@/*` → src/*；`@stratix-core/*` → src/stratix-core/*（tsconfig.json paths）
//   - `@stratix-rts/task-engine` → packages/task-engine/src/**（源码口径；运行时 tsx 经包入口加载 dist，
//     模块数量级一致，字节口径差异在报告里注明）
//   - 裸说明符 → 外部依赖（node_modules，不展开内部）
//   - node: 前缀内置模块单列，不占模块总数
//
// 用法：node scripts/perf/import-graph.mjs [入口，默认 src/stratix-gateway/index.ts]
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const ENTRY = process.argv[2] || 'src/stratix-gateway/index.ts';
const SRC = path.join(ROOT, 'src');
const PKG_TE = path.join(ROOT, 'packages', 'task-engine');

const entryAbs = path.join(ROOT, ENTRY);
if (!fs.existsSync(entryAbs)) {
  console.error(`entry not found: ${entryAbs}`);
  process.exit(1);
}

// ---- 说明符解析 ----
function tryCandidates(base) {
  const cands = [];
  if (/\.(ts|tsx|json|js)$/.test(base)) {
    cands.push(base);
    if (base.endsWith('.js')) cands.push(base.replace(/\.js$/, '.ts'));
  }
  cands.push(
    base + '.ts', base + '.tsx', base + '.json',
    path.join(base, 'index.ts'), path.join(base, 'index.tsx'),
  );
  for (const c of cands) {
    try { if (fs.statSync(c).isFile()) return c; } catch { /* miss */ }
  }
  return null;
}

function resolveSpec(spec, fromFile) {
  if (spec.startsWith('node:')) return { kind: 'builtin', name: spec };
  if (spec.startsWith('.')) {
    const f = tryCandidates(path.resolve(path.dirname(fromFile), spec));
    return f ? { kind: 'file', file: f } : { kind: 'unresolved', spec };
  }
  if (spec.startsWith('@/')) {
    const f = tryCandidates(path.join(SRC, spec.slice(2)));
    return f ? { kind: 'file', file: f } : { kind: 'unresolved', spec };
  }
  if (spec.startsWith('@stratix-core/')) {
    const f = tryCandidates(path.join(SRC, 'stratix-core', spec.slice('@stratix-core/'.length)));
    return f ? { kind: 'file', file: f } : { kind: 'unresolved', spec };
  }
  if (spec === '@stratix-rts/task-engine' || spec.startsWith('@stratix-rts/task-engine/')) {
    const sub = spec === '@stratix-rts/task-engine'
      ? 'index'
      : spec.slice('@stratix-rts/task-engine/'.length).replace(/\.(js|cjs|mjs)$/, '');
    const f = tryCandidates(path.join(PKG_TE, 'src', sub));
    return f
      ? { kind: 'file', file: f }
      : { kind: 'unresolved', spec };
  }
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return { kind: 'external', name };
}

// ---- import 提取 ----
function extractSpecs(content) {
  const value = new Set();
  const typeOnly = new Set();
  const lineStarts = []; // 每行行首偏移，用于定位 match 所在行
  {
    let off = 0;
    for (const line of content.split('\n')) { lineStarts.push(off); off += line.length + 1; }
  }
  const lineOf = (idx) => {
    let lo = 0, hi = lineStarts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= idx) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const patterns = [
    /from\s+['"]([^'"]+)['"]/g,
    /import\s+['"]([^'"]+)['"]/g,
    /import\(\s*['"]([^'"]+)['"]\s*\)/g,
    /require\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of content.matchAll(re)) {
      const spec = m[1];
      const li = lineOf(m.index);
      const line = content.slice(lineStarts[li], content.indexOf('\n', lineStarts[li]));
      const before = content.slice(Math.max(0, m.index - 300), m.index);
      const isType = /^\s*(?:import|export)\s+type\b/.test(line)
        || /(?:^|\n)\s*(?:import|export)\s+type\b[^\n;]*$/.test(before);
      (isType ? typeOnly : value).add(spec);
    }
  }
  return { value: [...value], typeOnly: [...typeOnly] };
}

// ---- BFS 建 图 ----
const nodes = new Map(); // file -> { imports:Set<file>, externals:Set<name>, bytes, typeImports }
const externals = new Map(); // name -> Set<importer>
const builtins = new Map();
const unresolved = [];
const queue = [entryAbs];
const seen = new Set([entryAbs]);
while (queue.length) {
  const file = queue.shift();
  let content;
  try { content = fs.readFileSync(file, 'utf8'); } catch { continue; }
  const { value, typeOnly } = extractSpecs(content);
  const rec = { imports: new Set(), externals: new Set(), bytes: Buffer.byteLength(content), typeImports: typeOnly.length };
  for (const spec of value) {
    const r = resolveSpec(spec, file);
    if (r.kind === 'file') {
      rec.imports.add(r.file);
      if (!seen.has(r.file)) { seen.add(r.file); queue.push(r.file); }
    } else if (r.kind === 'external') {
      rec.externals.add(r.name);
      if (!externals.has(r.name)) externals.set(r.name, new Set());
      externals.get(r.name).add(file);
    } else if (r.kind === 'builtin') {
      builtins.set(r.name, (builtins.get(r.name) || 0) + 1);
    } else {
      unresolved.push(`${path.relative(ROOT, file)} -> ${r.spec}`);
    }
  }
  nodes.set(file, rec);
}

// ---- Tarjan SCC（迭代版）----
const ids = new Map(); const low = new Map(); const onstk = new Set();
const stack = []; const comps = []; let counter = 0;
const fileArr = [...nodes.keys()];
const idxOf = new Map(fileArr.map((f, i) => [f, i]));
const sccComp = new Array(fileArr.length).fill(-1);
const tarjanIndex = new Array(fileArr.length).fill(-1);
const tarjanLow = new Array(fileArr.length).fill(0);
const calls = []; const iter = new Array(fileArr.length).fill(0);
for (let i = 0; i < fileArr.length; i++) {
  if (tarjanIndex[i] !== -1) continue;
  calls.length = 0; calls.push(i);
  while (calls.length) {
    const v = calls[calls.length - 1];
    if (iter[v] === 0) { tarjanIndex[v] = tarjanLow[v] = counter++; stack.push(v); onstk.add(v); }
    let advanced = false;
    const imports = nodes.get(fileArr[v]).imports;
    const targets = [...imports].map(f => idxOf.get(f)).filter(x => x !== undefined);
    while (iter[v] < targets.length) {
      const w = targets[iter[v]++];
      if (tarjanIndex[w] === -1) { calls.push(w); advanced = true; break; }
      if (onstk.has(w)) tarjanLow[v] = Math.min(tarjanLow[v], tarjanIndex[w]);
    }
    if (!advanced) {
      if (tarjanLow[v] === tarjanIndex[v]) {
        const comp = [];
        for (;;) { const w = stack.pop(); onstk.delete(w); comp.push(w); if (w === v) break; }
        comps.push(comp);
      }
      const parent = calls[calls.length - 2];
      if (parent !== undefined) tarjanLow[parent] = Math.min(tarjanLow[parent], tarjanLow[v]);
      calls.pop();
    }
  }
}
comps.forEach((comp, ci) => comp.forEach(v => { sccComp[v] = ci; }));
const subtreeSize = new Array(fileArr.length).fill(0n);
const subtreeBytes = new Array(fileArr.length).fill(0n);
// 子树 = 可达闭包（含自身，SCC 合并计数）。逐 comp 显式 BFS，天然去重；
// 依赖 comp（ci 更小，Tarjan 完成序在前）先算完；用时间戳数组代替每轮清 visited。
{
  const compDeps = comps.map((members, ci) => {
    const s = new Set();
    for (const v of members) {
      for (const f of nodes.get(fileArr[v]).imports) {
        const w = idxOf.get(f);
        if (w !== undefined && sccComp[w] !== ci) s.add(sccComp[w]);
      }
    }
    return s;
  });
  const ownSize = comps.map(m => BigInt(m.length));
  const ownBytes = comps.map(m => m.reduce((a, v) => a + nodes.get(fileArr[v]).bytes, 0));
  const compSizeAcc = new Array(comps.length).fill(0n);
  const compBytesAcc = new Array(comps.length).fill(0n);
  const mark = new Array(comps.length).fill(0);
  let stamp = 0;
  for (let ci = 0; ci < comps.length; ci++) {
    // 闭包 = 从 ci 的直接依赖出发 BFS 收集全部可达 comp，每个只计一次自身大小
    const stack = [...compDeps[ci]];
    let n = 0n, b = 0n;
    while (stack.length) {
      const d = stack.pop();
      if (mark[d] === stamp + 1) continue;
      mark[d] = stamp + 1;
      n += ownSize[d]; b += BigInt(ownBytes[d]);
      for (const dd of compDeps[d]) if (mark[dd] !== stamp + 1) stack.push(dd);
    }
    stamp++;
    compSizeAcc[ci] = ownSize[ci] + n;
    compBytesAcc[ci] = BigInt(ownBytes[ci]) + b;
    for (const v of comps[ci]) { subtreeSize[v] = compSizeAcc[ci]; subtreeBytes[v] = compBytesAcc[ci]; }
  }
}

// ---- 扇入 ----
const fanin = new Map();
for (const [f, rec] of nodes) for (const t of rec.imports) fanin.set(t, (fanin.get(t) || 0) + 1);

// ---- 目录分布 ----
function bucket(rel) {
  if (rel.startsWith('src/stratix-gateway/')) return 'src/stratix-gateway';
  if (rel.startsWith('src/app/services/persistence/')) return 'src/app/services/persistence';
  if (rel.startsWith('src/app/services/')) return 'src/app/services(其余)';
  if (rel.startsWith('src/app/')) return 'src/app(非services)';
  if (rel.startsWith('src/stratix-core/')) return 'src/stratix-core';
  if (rel.startsWith('packages/task-engine/src/')) return 'packages/task-engine/src';
  if (rel.startsWith('src/')) return 'src/其他';
  return '其他';
}
const byBucket = new Map();
for (const [f, rec] of nodes) {
  const b = bucket(path.relative(ROOT, f));
  if (!byBucket.has(b)) byBucket.set(b, { count: 0, bytes: 0 });
  const e = byBucket.get(b); e.count += 1; e.bytes += rec.bytes;
}

// ---- 输出 ----
const totalBytes = [...nodes.values()].reduce((a, r) => a + r.bytes, 0);
const typeImports = [...nodes.values()].reduce((a, r) => a + r.typeImports, 0);
const rel = (f) => path.relative(ROOT, f);
console.log(`entry: ${ENTRY}`);
console.log(`reachable_modules: ${nodes.size}`);
console.log(`source_bytes: ${totalBytes} (${(totalBytes / 1048576).toFixed(2)} MiB)`);
console.log(`type_only_imports(elided_at_runtime): ${typeImports}`);
console.log(`unresolved_specs: ${unresolved.length}`);
console.log(`external_deps: ${externals.size}  builtins: ${builtins.size}`);
console.log('');
console.log('== 目录分布 ==');
console.log('bucket\tmodules\tbytes');
for (const [b, e] of [...byBucket.entries()].sort((a, x) => x[1].bytes - a[1].bytes)) {
  console.log(`${b}\t${e.count}\t${e.bytes}`);
}
console.log('');
console.log('== 子树权重 top10（可达模块数，含自身；SCC 精确） ==');
console.log('rank\tsubtree_modules\tsubtree_bytes\tself_fanin\tfile');
const bySubtree = fileArr.map((f, i) => ({ f, i, size: subtreeSize[i], bytes: subtreeBytes[i] }))
  .sort((a, b) => (b.size !== a.size) ? Number(b.size - a.size) : Number(b.bytes - a.bytes));
bySubtree.slice(0, 10).forEach((r, i) => {
  console.log(`${i + 1}\t${r.size}\t${r.bytes}\t${fanin.get(r.f) || 0}\t${rel(r.f)}`);
});
console.log('');
console.log('== 扇入 top10（被多少模块直接引用） ==');
console.log('rank\tfanin\tfile');
[...fanin.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
  .forEach(([f, n], i) => console.log(`${i + 1}\t${n}\t${rel(f)}`));
console.log('');
console.log('== 外部依赖 top15（按引用它的文件数） ==');
console.log('rank\timporters\tdep');
[...externals.entries()].map(([n, s]) => [n, s.size]).sort((a, b) => b[1] - a[1]).slice(0, 15)
  .forEach(([n, c], i) => console.log(`${i + 1}\t${c}\t${n}`));
if (unresolved.length) {
  console.log('');
  console.log('== 未解析说明符（前20） ==');
  unresolved.slice(0, 20).forEach(u => console.log(u));
}
