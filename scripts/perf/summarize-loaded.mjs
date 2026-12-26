#!/usr/bin/env node
/**
 * 把一条腿的采样证据（sample-rss-cpu.mjs 的 summary.json + rss-cpu.csv）汇成 Markdown 对照表。
 *
 * 为什么单独写：报告里的表必须**可复算** —— 读者拿同一份 summary.json 重跑本脚本，
 * 应得到逐字相同的表。口径全部取自 summary.json，本脚本不自己算第二套数。
 *
 * 用法：
 *   node scripts/perf/summarize-loaded.mjs --summary reports/perf/data/loaded-summary.json \
 *     --csv reports/perf/data/loaded-rss-cpu.csv [--gateway-pattern 'dist/stratix-gateway/index.js']
 */

import fs from 'node:fs';

function parseArgs(argv) {
  const out = { summary: '', csv: '', gatewayPattern: 'dist/stratix-gateway/index.js' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--summary') out.summary = next();
    else if (arg === '--csv') out.csv = next();
    else if (arg === '--gateway-pattern') out.gatewayPattern = next();
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.summary) {
  console.error('用法: node scripts/perf/summarize-loaded.mjs --summary <summary.json> [--csv <rss-cpu.csv>]');
  process.exit(2);
}

const summary = JSON.parse(fs.readFileSync(args.summary, 'utf8'));
const gatewayPattern = args.gatewayPattern;

const rows = summary.per_process
  .map((proc) => ({
    pid: proc.pid,
    name: proc.process_name,
    cmdline: proc.cmdline || '',
    samples: proc.samples,
    rssAvg: proc.rss_mb_avg,
    rssMax: proc.rss_mb_max,
    cpuAvg: proc.cpu_pct_avg,
    cpuMax: proc.cpu_pct_max,
    isGateway: (proc.cmdline || '').includes(gatewayPattern),
  }))
  .sort((a, b) => (b.rssMax || 0) - (a.rssMax || 0));

function cell(value, digits = 2) {
  return value === null || value === undefined ? '-' : Number(value).toFixed(digits);
}

console.log(`| 角色 | PID | 进程名 | 采样拍数 | RSS 均值 (MB) | RSS 峰值 (MB) | CPU% 均值 | CPU% 峰值 |`);
console.log(`|------|-----|--------|----------|----------------|----------------|----------|----------|`);
for (const row of rows) {
  const role = row.isGateway ? '**网关本体**' : (row.cmdline.includes('bwrap') ? 'bwrap 沙箱' : '载荷子进程');
  console.log(`| ${role} | ${row.pid} | ${row.name} | ${row.samples} | ${cell(row.rssAvg)} | ${cell(row.rssMax)} | ${cell(row.cpuAvg)} | ${cell(row.cpuMax)} |`);
}

const tree = summary.tree_total || {};
console.log('');
console.log(`- 采样：${summary.samples} 拍 × ${summary.interval_s}s = ${summary.duration_s}s（root_pids=${(summary.root_pids || []).join(',')}）`);
console.log(`- 树合计 RSS：均值 ${cell(tree.rss_mb_avg)} MB / 峰值 ${cell(tree.rss_mb_max)} MB`);
console.log(`- 树合计 CPU%：均值 ${cell(tree.cpu_pct_avg)} / 峰值 ${cell(tree.cpu_pct_max)}`);

const gateway = rows.find((row) => row.isGateway);
if (gateway) {
  console.log(`- 网关本体 RSS：均值 ${cell(gateway.rssAvg)} MB / 峰值 ${cell(gateway.rssMax)} MB；CPU% 均值 ${cell(gateway.cpuAvg)} / 峰值 ${cell(gateway.cpuMax)}`);
}

if (args.csv && fs.existsSync(args.csv)) {
  // CSV 里的 cmdline 可能含逗号与引号 ⇒ 必须按 RFC4180 规则切分，不能 split(',')。
  const lines = fs.readFileSync(args.csv, 'utf8').split('\n');
  const parseRow = (line) => {
    const cells = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      if (quoted) {
        if (char === '"') {
          if (line[i + 1] === '"') { current += '"'; i += 1; } else { quoted = false; }
        } else { current += char; }
      } else if (char === '"') {
        quoted = true;
      } else if (char === ',') {
        cells.push(current); current = '';
      } else {
        current += char;
      }
    }
    cells.push(current);
    return cells;
  };
  const header = parseRow(lines[0]);
  const pidIndex = header.indexOf('pid');
  const tsIndex = header.indexOf('timestamp_iso');
  const perTick = new Map();
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const cells = parseRow(line);
    const ts = cells[tsIndex];
    const pid = cells[pidIndex];
    if (!ts || !pid) continue;
    if (!perTick.has(ts)) perTick.set(ts, new Set());
    perTick.get(ts).add(pid);
  }
  const counts = Array.from(perTick.values()).map((set) => set.size);
  console.log(`- 每拍进程数：最大 ${Math.max(...counts)} / 最小 ${Math.min(...counts)}（含载荷子进程）`);
}
