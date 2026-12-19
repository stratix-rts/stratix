#!/usr/bin/env node
/**
 * M1-a 验收脚本：核对 repo-split PLAN §「共享类型与独立发包策略」的 129 个共享符号
 * 是否全部被 @stratix/contracts 导出面覆盖。
 *
 * 数据源（都是 git 对象 / 仓内产物，不查运行进程）：
 *   - 符号清单：git show origin/master:reports/design/repo-split/PLAN.md 的 ```text 代码块；
 *   - 导出面：packages/contracts/dist/cjs 下的全部 .d.ts（npm --prefix packages/contracts run build 的产物）。
 *
 * 用法：node scripts/design/contracts-symbol-check.mjs [--report <path>]
 * 退出码：0 = 全覆盖；1 = 有缺失（缺失清单写入 stderr 与报告）。
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const rev = process.env.SYMBOL_REV || 'origin/master';
const planPath = 'reports/design/repo-split/PLAN.md';

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** 从 PLAN.md 的 ```text 块提取共享符号清单（逗号分隔，允许换行）。 */
function extractPlanSymbols() {
  const plan = sh('git', ['show', `${rev}:${planPath}`]);
  const blocks = [...plan.matchAll(/```text\n([\s\S]*?)```/g)].map((m) => m[1]);
  const block = blocks.find((b) => b.includes('AGENT_KINDS') && b.includes('taskTimelineDay'));
  if (!block) throw new Error('PLAN.md 中未找到共享符号 ```text 块');
  const symbols = block
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return symbols;
}

/** 递归收集 .d.ts 文件。 */
function collectDts(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...collectDts(p));
    else if (name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

/**
 * 从 d.ts 文本解析顶层导出名。识别：
 *   export { a, b } [from ...] / export declare const/type/interface/class/enum/function X
 *   export * from — 不贡献名字。
 */
function parseExportNames(dtsText) {
  const names = new Set();
  const noComments = dtsText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // export { ... }
  for (const m of noComments.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const item of m[1].split(',')) {
      const name = item.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.add(name);
    }
  }
  // export type { ... } [from ...] / export type X = ...（re-export 或本地类型别名）
  for (const m of noComments.matchAll(/export\s+type\s*\{([^}]*)\}/g)) {
    for (const item of m[1].split(',')) {
      const name = item.trim().split(/\s+as\s+/)[0].trim();
      if (name) names.add(name);
    }
  }
  // export declare ... X（顶层名跟在 declare 关键字串后）
  for (const m of noComments.matchAll(
    /export\s+(?:declare\s+)?(?:const|var|let|type|interface|class|enum|function|async\s+function)\s+([A-Za-z_$][\w$]*)/g
  )) {
    names.add(m[1]);
  }
  return names;
}

const symbols = extractPlanSymbols();
const dtsFiles = collectDts('packages/contracts/dist/cjs');
const exportNames = new Set();
for (const f of dtsFiles) for (const n of parseExportNames(readFileSync(f, 'utf8'))) exportNames.add(n);

const missing = symbols.filter((s) => !exportNames.has(s));
const report = {
  rev,
  planPath,
  planSymbolCount: symbols.length,
  planSymbols: symbols,
  contractsExportCount: exportNames.size,
  covered: symbols.length - missing.length,
  missing,
  result: missing.length === 0 ? 'COVERED' : 'MISSING',
  generatedAt: new Date().toISOString(),
};

if (process.argv.includes('--report')) {
  const out = process.argv[process.argv.indexOf('--report') + 1];
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  console.log(`报告已写入 ${out}`);
}
console.log(
  `PLAN 共享符号：${symbols.length} 个；contracts 导出面覆盖 ${symbols.length - missing.length}/${symbols.length}`
);
if (missing.length > 0) {
  console.error(`缺失 ${missing.length} 个：${missing.join(', ')}`);
  process.exit(1);
}
console.log('129 共享符号零遗漏 ✓');
