#!/usr/bin/env node
/**
 * vite 生产静态面的字节清单（只读：只读构建产物目录 + 只写自己的证据文件）。
 *
 * 为什么单独量字节面：
 *   · 12-26 baseline §8 第 3 条要的前端生产静态面这一腿，**两个维度**：
 *       ① 静态面自身的字节体量（生产产物有多大、传输面多大）；
 *       ② 承载它的常驻进程的 RSS/PSS（由 measure-frontend-prod.sh 腿 A 采）。
 *     只报 ② 会漏掉"prod 前端到底比 dev 轻多少"的核心对比。
 *   · dev 腿的对应物是 vite dev server 的**按需模块图**（不落盘）⇒ 字节面只有 prod 腿有，
 *     因此本文件是 prod 腿的专属证据，dev 侧对照写在报告里（不硬造数字）。
 *
 * 用法：node scripts/perf/static-surface-inventory.mjs <dist/frontend 目录> [--out-tsv ...] [--out-json ...]
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const argv = process.argv.slice(2);
const dir = path.resolve(argv[0] || '');
const outTsv = argv.includes('--out-tsv') ? argv[argv.indexOf('--out-tsv') + 1] : '';
const outJson = argv.includes('--out-json') ? argv[argv.indexOf('--out-json') + 1] : '';

if (!dir || !fs.existsSync(dir)) {
  console.error('用法: node scripts/perf/static-surface-inventory.mjs <dist/frontend> [--out-tsv <p>] [--out-json <p>]');
  process.exit(2);
}

/** 递归收集文件（不走 node_modules，产物目录里没有，但保险）。 */
function walk(root, acc = []) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) walk(full, acc);
    else if (entry.isFile()) acc.push(full);
  }
  return acc;
}

const files = walk(dir).sort();
const rows = [];
for (const file of files) {
  const buf = fs.readFileSync(file);
  const rel = path.relative(dir, file);
  const ext = path.extname(file) || '(无扩展名)';
  rows.push({
    path: rel,
    bytes: buf.length,
    ext,
    gzip_bytes: zlib.gzipSync(buf, { level: 6 }).length,
  });
}

const byExt = new Map();
for (const row of rows) {
  if (!byExt.has(row.ext)) byExt.set(row.ext, { count: 0, bytes: 0, gzip_bytes: 0 });
  const agg = byExt.get(row.ext);
  agg.count += 1; agg.bytes += row.bytes; agg.gzip_bytes += row.gzip_bytes;
}

const totalBytes = rows.reduce((a, r) => a + r.bytes, 0);
const totalGzip = rows.reduce((a, r) => a + r.gzip_bytes, 0);
const largest = rows.slice().sort((a, b) => b.bytes - a.bytes).slice(0, 12);
const entryHtml = rows.find((r) => r.path === 'index.html') || null;

// 入口 HTML 实际引用的资源（相对引用规则，file:// 与 http 同一条）
let entryRefs = [];
if (entryHtml) {
  const html = fs.readFileSync(path.join(dir, entryHtml.path), 'utf8');
  const re = /(?:src|href)="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) entryRefs.push(m[1]);
}
const entryRefBytes = entryRefs.reduce((sum, ref) => {
  const clean = ref.replace(/^\.\//, '').split('?')[0];
  const hit = rows.find((r) => r.path === clean);
  return sum + (hit ? hit.bytes : 0);
}, 0);

const summary = {
  frontend_dir: dir,
  file_count: rows.length,
  total_bytes: totalBytes,
  total_gzip_bytes: totalGzip,
  gzip_ratio: totalBytes ? Number((totalGzip / totalBytes).toFixed(4)) : null,
  entry_html_bytes: entryHtml ? entryHtml.bytes : null,
  entry_ref_count: entryRefs.length,
  entry_ref_bytes: entryRefBytes,
  by_ext: Array.from(byExt.entries())
    .map(([ext, v]) => ({ ext, ...v }))
    .sort((a, b) => b.bytes - a.bytes),
  largest_files: largest,
};

if (outTsv) {
  const lines = ['path\tbytes\tgzip_bytes\text'];
  for (const row of rows.slice().sort((a, b) => b.bytes - a.bytes)) {
    lines.push([row.path, row.bytes, row.gzip_bytes, row.ext].join('\t'));
  }
  fs.mkdirSync(path.dirname(path.resolve(outTsv)), { recursive: true });
  fs.writeFileSync(outTsv, lines.join('\n') + '\n');
  console.log('[static-surface] TSV → ' + outTsv);
}
if (outJson) {
  fs.mkdirSync(path.dirname(path.resolve(outJson)), { recursive: true });
  fs.writeFileSync(outJson, JSON.stringify(summary, null, 2) + '\n');
  console.log('[static-surface] JSON → ' + outJson);
}
console.log(JSON.stringify({
  file_count: summary.file_count,
  total_bytes: summary.total_bytes,
  total_gzip_bytes: summary.total_gzip_bytes,
  entry_ref_bytes: summary.entry_ref_bytes,
  top5: largest.slice(0, 5).map((r) => r.path + ' ' + r.bytes),
}, null, 2));
