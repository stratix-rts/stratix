#!/usr/bin/env node
/**
 * 常驻进程 RSS / CPU 采样器（dev/prod 性能基线专用）。
 *
 * 为什么自己写（而不是 ps 一把梭）：
 *   1. ps 的 %CPU 是**进程生命周期平均**（CPU 时间 / 启动至今），不是区间瞬时值 ⇒
 *      拿它做"常驻服务的稳态 CPU"会失真（刚起 5 秒的进程 %CPU 可能三位数）；
 *   2. 本采样器按**区间**算 CPU%：两次采样之间 /proc/<pid>/stat 的 utime+stime 增量
 *      ÷ 区间墙钟 ⇒ 得到的是"这 4 秒里该进程实际吃掉了多少核"，可复算；
 *   3. RSS 直接读 /proc/<pid>/status 的 VmRSS（kB）⇒ 换算 MB（1 MB = 1024 kB）；
 *   4. 进程树自动发现（/proc/<pid>/stat 的 ppid）⇒ 包装进程（tsx loader / esbuild service /
 *      vite）逐个列出，不会只看到顶层那一个。
 *
 * 只读观测：不发任何 HTTP 请求、不写被测进程的数据目录；只读 /proc + 写本脚本自己的输出文件。
 *
 * 用法：
 *   node scripts/perf/sample-rss-cpu.mjs --label dev --root-pid 12345 \
 *     --duration-s 90 --interval-s 4 --out reports/perf/data/dev-rss-cpu.csv
 */

import fs from 'node:fs';
import path from 'node:path';

const HZ = 100; // Linux 常规口径 USER_HZ = 100（clk_tck）

function parseArgs(argv) {
  const out = {
    label: 'sample', rootPids: [], durationS: 90, intervalS: 4,
    out: '', treeOut: '', summaryOut: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--label') out.label = next();
    else if (arg === '--root-pid') out.rootPids = next().split(',').map((v) => Number.parseInt(v.trim(), 10)).filter((v) => Number.isFinite(v));
    else if (arg === '--duration-s') out.durationS = Number.parseFloat(next());
    else if (arg === '--interval-s') out.intervalS = Number.parseFloat(next());
    else if (arg === '--out') out.out = next();
    else if (arg === '--tree-out') out.treeOut = next();
    else if (arg === '--summary-out') out.summaryOut = next();
    else if (arg === '--help' || arg === '-h') {
      console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
      process.exit(0);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.rootPids || args.rootPids.length === 0 || !args.out) {
  console.error('用法: node scripts/perf/sample-rss-cpu.mjs --root-pid <pid[,pid...]> --out <csv> [--label dev] [--duration-s 90] [--interval-s 4]');
  process.exit(2);
}

function listPids() {
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number);
}

/** 读 /proc/<pid>/stat：ppid（字段 4）、utime（14）、stime（15）、comm（字段 2）。 */
function readStat(pid) {
  try {
    const raw = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const open = raw.indexOf('(');
    const close = raw.lastIndexOf(')');
    if (open < 0 || close < 0) return null;
    const comm = raw.slice(open + 1, close);
    const rest = raw.slice(close + 2).trim().split(/\s+/);
    // rest[0] = state（字段 3）⇒ 字段 N 对应 rest[N - 3]
    const ppid = Number.parseInt(rest[1], 10);
    const utime = Number.parseInt(rest[11], 10);
    const stime = Number.parseInt(rest[12], 10);
    if (!Number.isFinite(ppid) || !Number.isFinite(utime) || !Number.isFinite(stime)) return null;
    return { pid, ppid, comm, cpuTicks: utime + stime };
  } catch {
    return null;
  }
}

/** 读 /proc/<pid>/status 的 VmRSS（kB）。 */
function readRssKb(pid) {
  try {
    const raw = fs.readFileSync('/proc/' + pid + '/status', 'utf8');
    const m = raw.match(/^VmRSS:\s+(\d+)\s+kB/m);
    return m ? Number.parseInt(m[1], 10) : null;
  } catch {
    return null;
  }
}

function readCmdline(pid) {
  try {
    const raw = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8');
    const text = raw.split('\0').filter(Boolean).join(' ').trim();
    return text || '[' + pid + ']';
  } catch {
    return '[' + pid + ']';
  }
}

/** 以 rootPid 为根展开进程树（逐层按 ppid 展开，含孙子）。 */
function discoverTree(rootPids) {
  const stats = new Map();
  for (const pid of listPids()) {
    const stat = readStat(pid);
    if (stat) stats.set(pid, stat);
  }
  const childrenOf = new Map();
  for (const stat of stats.values()) {
    if (!childrenOf.has(stat.ppid)) childrenOf.set(stat.ppid, []);
    childrenOf.get(stat.ppid).push(stat.pid);
  }
  const tree = [];
  const queue = [...rootPids];
  const seen = new Set();
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const stat = stats.get(pid);
    if (!stat) continue;
    tree.push(stat);
    for (const child of childrenOf.get(pid) || []) queue.push(child);
  }
  return tree;
}

function csvCell(value) {
  const text = String(value === undefined || value === null ? '' : value);
  return /[",\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

const outPath = path.resolve(args.out);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
const outStream = fs.createWriteStream(outPath, { flags: 'w' });
const treeStream = args.treeOut ? fs.createWriteStream(path.resolve(args.treeOut), { flags: 'w' }) : null;
if (treeStream) treeStream.write('timestamp_iso,process_count,total_rss_mb,total_cpu_pct\n');
outStream.write('timestamp_iso,pid,ppid,process_name,rss_mb,cpu_pct_interval,cpu_ticks_total,cmdline\n');

const perPid = new Map();
const treeRows = [];
const startedAt = new Date();
const previousCpu = new Map();
let previousAt = process.hrtime.bigint();

function recordRow(stat, cpuPct) {
  const rssKb = readRssKb(stat.pid);
  const cmdline = readCmdline(stat.pid);
  const ts = new Date().toISOString();
  const rssMb = rssKb === null ? '' : (rssKb / 1024).toFixed(2);
  outStream.write([
    ts, stat.pid, stat.ppid, csvCell(stat.comm), rssMb,
    cpuPct === null ? '' : cpuPct.toFixed(2), stat.cpuTicks, csvCell(cmdline),
  ].join(',') + '\n');

  let agg = perPid.get(stat.pid);
  if (!agg) {
    agg = {
      pid: stat.pid, ppid: stat.ppid, name: stat.comm, cmdline,
      samples: 0, rssSum: 0, rssMin: null, rssMax: null, cpuSum: 0, cpuMax: null, cpuTicksTotal: 0,
    };
    perPid.set(stat.pid, agg);
  }
  agg.samples += 1;
  if (cmdline) agg.cmdline = cmdline;
  if (rssKb !== null) {
    const mb = rssKb / 1024;
    agg.rssSum += mb;
    agg.rssMin = agg.rssMin === null ? mb : Math.min(agg.rssMin, mb);
    agg.rssMax = agg.rssMax === null ? mb : Math.max(agg.rssMax, mb);
  }
  if (cpuPct !== null) {
    agg.cpuSum += cpuPct;
    agg.cpuMax = agg.cpuMax === null ? cpuPct : Math.max(agg.cpuMax, cpuPct);
  }
  agg.cpuTicksTotal = stat.cpuTicks;
  return { rssKb, cpuPct };
}

function takeSample() {
  const tree = discoverTree(args.rootPids);
  const now = process.hrtime.bigint();
  const elapsedS = Number(now - previousAt) / 1e9;

  let totalRssKb = 0;
  let rssSeen = 0;
  let totalCpu = 0;
  const alive = new Set();

  for (const stat of tree) {
    alive.add(stat.pid);
    const prevTicks = previousCpu.get(stat.pid);
    let cpuPct = null;
    if (prevTicks !== undefined && elapsedS > 0) {
      const deltaTicks = stat.cpuTicks - prevTicks;
      if (deltaTicks >= 0) cpuPct = (deltaTicks / HZ) / elapsedS * 100;
    }
    previousCpu.set(stat.pid, stat.cpuTicks);
    const row = recordRow(stat, cpuPct);
    if (row.rssKb !== null) { totalRssKb += row.rssKb; rssSeen += 1; }
    if (row.cpuPct !== null) totalCpu += row.cpuPct;
  }
  for (const pid of Array.from(previousCpu.keys())) {
    if (!alive.has(pid)) previousCpu.delete(pid);
  }

  const ts = new Date().toISOString();
  const treeRow = {
    timestamp: ts,
    processCount: tree.length,
    totalRssMb: rssSeen === 0 ? null : (totalRssKb / 1024),
    totalCpuPct: totalCpu,
  };
  treeRows.push(treeRow);
  if (treeStream) {
    treeStream.write([
      ts, tree.length,
      treeRow.totalRssMb === null ? '' : treeRow.totalRssMb.toFixed(2),
      treeRow.totalCpuPct.toFixed(2),
    ].join(',') + '\n');
  }

  previousAt = now;
  const elapsedTotalS = (Date.now() - startedAt.getTime()) / 1000;
  console.log(
    '[' + args.label + '] t+' + elapsedTotalS.toFixed(0) + 's procs=' + tree.length +
    ' tree_rss=' + (treeRow.totalRssMb === null ? 'n/a' : treeRow.totalRssMb.toFixed(1) + 'MB') +
    ' tree_cpu=' + treeRow.totalCpuPct.toFixed(1) + '%',
  );
  if (elapsedTotalS >= args.durationS) { finish(0); return; }
  const spentMs = Number(process.hrtime.bigint() - now) / 1e6;
  const delayMs = Math.max(200, Math.round(args.intervalS * 1000 - spentMs));
  setTimeout(takeSample, delayMs);
}

let finished = false;
function finish(code) {
  if (finished) return;
  finished = true;
  const endedAt = new Date();
  const pids = Array.from(perPid.values()).map((agg) => ({
    pid: agg.pid,
    ppid: agg.ppid,
    process_name: agg.name,
    cmdline: agg.cmdline,
    samples: agg.samples,
    rss_mb_min: agg.rssMin === null ? null : Number(agg.rssMin.toFixed(2)),
    rss_mb_avg: agg.rssSum === 0 ? null : Number((agg.rssSum / agg.samples).toFixed(2)),
    rss_mb_max: agg.rssMax === null ? null : Number(agg.rssMax.toFixed(2)),
    cpu_pct_avg: agg.cpuSum === 0 ? null : Number((agg.cpuSum / agg.samples).toFixed(2)),
    cpu_pct_max: agg.cpuMax === null ? null : Number(agg.cpuMax.toFixed(2)),
    cpu_ticks_total: agg.cpuTicksTotal,
  }));
  const treeRss = treeRows.map((row) => row.totalRssMb).filter((v) => v !== null);
  const treeCpu = treeRows.map((row) => row.totalCpuPct);
  const summary = {
    label: args.label,
    root_pids: args.rootPids,
    started_at: startedAt.toISOString(),
    ended_at: endedAt.toISOString(),
    duration_s: Number(((endedAt.getTime() - startedAt.getTime()) / 1000).toFixed(1)),
    interval_s: args.intervalS,
    samples: treeRows.length,
    clock_ticks_per_s: HZ,
    per_process: pids,
    tree_total: {
      rss_mb_avg: treeRss.length === 0 ? null : Number((treeRss.reduce((a, b) => a + b, 0) / treeRss.length).toFixed(2)),
      rss_mb_max: treeRss.length === 0 ? null : Number(Math.max.apply(null, treeRss).toFixed(2)),
      cpu_pct_avg: treeCpu.length === 0 ? null : Number((treeCpu.reduce((a, b) => a + b, 0) / treeCpu.length).toFixed(2)),
      cpu_pct_max: treeCpu.length === 0 ? null : Number(Math.max.apply(null, treeCpu).toFixed(2)),
    },
    sampler_command: 'node scripts/perf/sample-rss-cpu.mjs --label ' + args.label + ' --root-pid ' + args.rootPids.join(',') +
      ' --duration-s ' + args.durationS + ' --interval-s ' + args.intervalS + ' --out ' + args.out,
  };
  if (args.summaryOut) {
    fs.mkdirSync(path.dirname(path.resolve(args.summaryOut)), { recursive: true });
    fs.writeFileSync(path.resolve(args.summaryOut), JSON.stringify(summary, null, 2) + '\n');
  }
  outStream.end(() => { if (treeStream) treeStream.end(); });
  console.log('[' + args.label + '] 采样结束：' + summary.samples + ' 次 / ' + summary.duration_s + 's → ' + args.out);
  process.exit(code);
}

process.on('SIGINT', () => finish(130));
process.on('SIGTERM', () => finish(143));

takeSample();
