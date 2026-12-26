#!/usr/bin/env node
/**
 * 前端生产形态两腿的中位 / 离散汇总器（只读：只读 reports/perf/data/ 下的采样产物）。
 *
 * 为什么单独一个汇总器（不塞进采样器）：
 *   · 采样器 sample-rss-cpu.mjs 只管单轮的时间序列；"≥3 轮取中位与离散"是**跨轮**口径，
 *     放在采样器里就得让采样器知道全局有哪些轮次 ⇒ 职责混了。
 *   · 口径与 baseline-2026-12-26.md §2 严格同源：
 *       RSS = smaps_rollup 的 Rss（kB÷1024 → MB）· PSS = 同文件 Pss
 *       CPU% = 区间差分（sample-rss-cpu.mjs 口径）
 *
 * 用法：
 *   node scripts/perf/summarize-frontend-prod.mjs [--data-dir reports/perf/data]
 *       [--leg static|electron] [--out-md <path>] [--out-json <path>]
 */
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const out = { dataDir: 'reports/perf/data', leg: '', outMd: '', outJson: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir') out.dataDir = argv[++i] ?? '';
    else if (arg === '--leg') out.leg = argv[++i] ?? '';
    else if (arg === '--out-md') out.outMd = argv[++i] ?? '';
    else if (arg === '--out-json') out.outJson = argv[++i] ?? '';
  }
  return out;
}

const args = parseArgs(argv0());
function argv0() { return process.argv.slice(2); }

const dataDir = path.resolve(args.dataDir);

/** 进程角色分类（按 cmdline 判 electron 的 --type=* 家族）。 */
function roleOf(cmdline) {
  const c = cmdline || '';
  if (c.includes('--type=renderer')) return '渲染进程（--type=renderer）';
  if (c.includes('--type=gpu-process')) return 'GPU 进程（--type=gpu-process）';
  if (c.includes('--type=utility')) return 'utility 进程（--type=utility）';
  if (c.includes('--type=zygote')) return 'zygote（--type=zygote）';
  if (c.includes('--type=crashpad-handler')) return 'crashpad（--type=crashpad-handler）';
  if (c.includes('--type=')) return '其它 electron 子进程';
  if (c.includes('dist/electron/electron/main.js') || c.includes('dist/electron')) return 'electron 主进程';
  if (c.includes('dist/stratix-gateway/index.js')) return 'prod 网关主进程';
  return '主进程';
}

function median(values) {
  const xs = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (xs.length === 0) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 === 1 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}
function mad(values) {
  const m = median(values);
  if (m === null) return null;
  return median(values.map((v) => Math.abs(v - m)));
}
function fmt(v, digits = 2) {
  return v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(digits);
}
function spread(values) {
  const xs = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (xs.length === 0) return null;
  return { min: Math.min(...xs), max: Math.max(...xs), median: median(xs), mad: mad(xs), n: xs.length };
}

/** 解析 proc-sample.tsv → 按 tick 分组（同一 tick 内 pid 不重复）。 */
function parseProcSample(file) {
  const text = fs.readFileSync(file, 'utf8');
  const ticks = [];
  let current = [];
  const seen = new Set();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith('#')) continue;
    if (line.startsWith('label\t')) continue;
    const cols = line.split('\t');
    if (cols.length < 12) continue;
    const row = {
      pid: Number(cols[1]),
      ppid: Number(cols[2]),
      comm: cols[3],
      rssKb: Number(cols[4]),
      pssKb: Number(cols[5]),
      rssAnonKb: Number(cols[6]),
      rssFileKb: Number(cols[7]),
      threads: Number(cols[10]),
      cpuPct: Number(cols[11]),
    };
    if (!Number.isFinite(row.rssKb)) continue;
    if (seen.has(row.pid)) { ticks.push(current); current = []; seen.clear(); }
    seen.add(row.pid);
    current.push(row);
  }
  if (current.length) ticks.push(current);
  return ticks;
}

const legs = {};
const summaryFiles = fs.readdirSync(dataDir).filter((f) => /^feprod-.*-summary\.json$/.test(f)).sort();
for (const file of summaryFiles) {
  const base = file.replace(/-summary\.json$/, '');
  const match = /^feprod-(static|prodctl|electron)-r(\d+)$/.exec(base);
  if (!match) continue;
  const leg = match[1];
  const round = Number(match[2]);
  if (args.leg && args.leg !== leg) continue;
  const summary = JSON.parse(fs.readFileSync(path.join(dataDir, file), 'utf8'));
  const tsvPath = path.join(dataDir, base + '-proc-sample.tsv');
  const ticks = fs.existsSync(tsvPath) ? parseProcSample(tsvPath) : [];
  const cmdlineByPid = new Map((summary.per_process || []).map((p) => [p.pid, p.cmdline]));

  // 逐角色聚合
  const byRole = new Map();
  const roleTickSums = new Map();   // role → [{rss, pss, n}]（每拍一次 ⇒ 可求"该角色合计"中位）
  const treeRss = [], treePss = [], treeCount = [], treeCpu = [];
  for (const tick of ticks) {
    let rss = 0, pss = 0;
    const tickRole = new Map();
    for (const row of tick) {
      rss += row.rssKb; pss += row.pssKb;
      const role = roleOf(cmdlineByPid.get(row.pid));
      if (!byRole.has(role)) byRole.set(role, []);
      byRole.get(role).push(row);
      if (!tickRole.has(role)) tickRole.set(role, { rss: 0, pss: 0, n: 0 });
      const acc = tickRole.get(role);
      acc.rss += row.rssKb; acc.pss += row.pssKb; acc.n += 1;
    }
    for (const [role, acc] of tickRole) {
      if (!roleTickSums.has(role)) roleTickSums.set(role, []);
      roleTickSums.get(role).push(acc);
    }
    treeRss.push(rss / 1024); treePss.push(pss / 1024); treeCount.push(tick.length);
  }
  for (const p of summary.per_process || []) {
    const role = roleOf(p.cmdline);
    if (!byRole.has(role)) byRole.set(role, []);
  }
  // CPU% 用采样器的区间差分口径（per_process）
  const cpuByRole = new Map();
  for (const p of summary.per_process || []) {
    const role = roleOf(p.cmdline);
    if (!cpuByRole.has(role)) cpuByRole.set(role, []);
    cpuByRole.get(role).push(p);
  }

  const roles = [];
  for (const [role, rows] of byRole) {
    const cpuEntries = cpuByRole.get(role) || [];
    roles.push({
      role,
      rssMedian: median(rows.map((r) => r.rssKb / 1024)),
      rssMax: rows.length ? Math.max(...rows.map((r) => r.rssKb / 1024)) : null,
      pssMedian: median(rows.map((r) => r.pssKb / 1024)),
      threadsMedian: median(rows.map((r) => r.threads)),
      cpuAvg: cpuEntries.length ? median(cpuEntries.map((p) => p.cpu_pct_avg).filter((v) => v !== null)) : null,
      cpuMax: cpuEntries.length ? Math.max(...cpuEntries.map((p) => p.cpu_pct_max ?? 0)) : null,
      rssSumMedian: median((roleTickSums.get(role) || []).map((a) => a.rss / 1024)),
      pssSumMedian: median((roleTickSums.get(role) || []).map((a) => a.pss / 1024)),
      procCount: median((roleTickSums.get(role) || []).map((a) => a.n)),
      pids: Array.from(new Set(rows.map((r) => r.pid))).sort((a, b) => a - b),
    });
  }
  legs[leg] = legs[leg] || { leg, rounds: [] };
  legs[leg].rounds.push({
    round,
    run_id: summary.run_id || null,
    started_at: summary.started_at,
    samples: summary.samples,
    duration_s: summary.duration_s,
    interval_s: summary.interval_s,
    tickCount: ticks.length,
    roles,
    tree: {
      rssMedian: median(treeRss),
      pssMedian: median(treePss),
      procCountMedian: median(treeCount),
      cpuAvg: summary.tree_total ? summary.tree_total.cpu_pct_avg : null,
      cpuMax: summary.tree_total ? summary.tree_total.cpu_pct_max : null,
    },
  });
}

// ---- 跨轮中位与离散 ----
const result = { generated_by: 'scripts/perf/summarize-frontend-prod.mjs', legs: {} };
for (const [leg, info] of Object.entries(legs)) {
  info.rounds.sort((a, b) => a.round - b.round);
  const roleNames = Array.from(new Set(info.rounds.flatMap((r) => r.roles.map((x) => x.role))));
  const roles = roleNames.map((role) => {
    const perRound = info.rounds.map((r) => r.roles.find((x) => x.role === role)).filter(Boolean);
    return {
      role,
      rounds: perRound.length,
      rss: spread(perRound.map((p) => p.rssMedian)),
      rssMaxObserved: perRound.length ? Math.max(...perRound.map((p) => p.rssMax)) : null,
      pss: spread(perRound.map((p) => p.pssMedian)),
      threads: spread(perRound.map((p) => p.threadsMedian)),
      cpuAvg: spread(perRound.map((p) => p.cpuAvg)),
      cpuMax: spread(perRound.map((p) => p.cpuMax)),
      rssSum: spread(perRound.map((p) => p.rssSumMedian)),
      pssSum: spread(perRound.map((p) => p.pssSumMedian)),
      procCount: spread(perRound.map((p) => p.procCount)),
    };
  });
  result.legs[leg] = {
    rounds: info.rounds.length,
    roundDetail: info.rounds.map((r) => ({ round: r.round, samples: r.samples, duration_s: r.duration_s, tickCount: r.tickCount })),
    roles,
    tree: {
      rss: spread(info.rounds.map((r) => r.tree.rssMedian)),
      pss: spread(info.rounds.map((r) => r.tree.pssMedian)),
      procCount: spread(info.rounds.map((r) => r.tree.procCountMedian)),
      cpuAvg: spread(info.rounds.map((r) => r.tree.cpuAvg)),
    },
  };
}

// ---- Markdown ----
const lines = [];
lines.push('| 腿 | 角色 | 进程数中位 | 轮数 | 角色合计 RSS 中位 (MB) | RSS 离散 (min–max) | 角色合计 PSS 中位 (MB) | PSS 离散 (min–max) | 单进程 RSS 中位 (MB) | 线程中位 | CPU% 均值中位 | CPU% 峰值中位 |');
lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const [leg, info] of Object.entries(result.legs)) {
  for (const r of info.roles) {
    lines.push([
      leg,
      r.role,
      fmt(r.procCount ? r.procCount.median : null, 0),
      r.rounds,
      fmt(r.rssSum ? r.rssSum.median : null),
      r.rssSum && r.rssSum.min !== null ? fmt(r.rssSum.min) + '–' + fmt(r.rssSum.max) : '—',
      fmt(r.pssSum ? r.pssSum.median : null),
      r.pssSum && r.pssSum.min !== null ? fmt(r.pssSum.min) + '–' + fmt(r.pssSum.max) : '—',
      fmt(r.rss.median),
      fmt(r.threads.median, 0),
      fmt(r.cpuAvg ? r.cpuAvg.median : null),
      fmt(r.cpuMax ? r.cpuMax.median : null),
    ].join(' | '));
  }
}
lines.push('');
lines.push('| 腿 | 树合计 | 轮数 | RSS 中位 (MB) | RSS 离散 | PSS 中位 (MB) | PSS 离散 | 进程数中位 | CPU% 均值中位 |');
lines.push('|---|---|---|---|---|---|---|---|---|');
for (const [leg, info] of Object.entries(result.legs)) {
  const t = info.tree;
  lines.push([
    leg, '全树', info.rounds,
    fmt(t.rss.median),
    t.rss.min === null ? '—' : fmt(t.rss.min) + '–' + fmt(t.rss.max),
    fmt(t.pss.median),
    t.pss.min === null ? '—' : fmt(t.pss.min) + '–' + fmt(t.pss.max),
    fmt(t.procCount.median, 0),
    fmt(t.cpuAvg ? t.cpuAvg.median : null),
  ].join(' | '));
}
const md = lines.join('\n') + '\n';

if (args.outJson) {
  fs.writeFileSync(args.outJson, JSON.stringify(result, null, 2) + '\n');
  console.log('[summarize] JSON → ' + args.outJson);
}
if (args.outMd) {
  fs.writeFileSync(args.outMd, md);
  console.log('[summarize] Markdown → ' + args.outMd);
}
console.log(md);
