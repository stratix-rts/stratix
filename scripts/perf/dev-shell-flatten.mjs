#!/usr/bin/env node
/**
 * 文件职责：dev 后端启动壳层压平（tsx CLI → node --import tsx）前后 RSS 对照采样器。
 *
 * 口径（task_1798336221036_12 / perf-baseline.md §5 建议 2+5）：
 *   每轮 = spawn 一条 dev 后端启动链 → 轮询 /health 200 → 稳态热身后按 interval
 *   采样 N 次进程树 RSS（/proc/<pid>/status VmRSS，1 MiB = 1024 kB）→ SIGTERM
 *   收整棵树（组信号 + SIGKILL 兜底）→ 残留核查 → 记一轮。轮内取**中位数**，
 *   轮间默认 3 轮，对照表取 3 轮中位数的**中位数**。
 *
 * 三层口径（每层单独出数，主表用 backend-chain）：
 *   · full-tree      ：rootPid 整棵子树（npm 链 = npm 壳全量；dev.mjs 链含 vite）。
 *   · backend-chain  ：gateway 节点向上爬到 npm 壳为止的子树——npm 链 = nodemon→tsx→gateway
 *                      （剥离 npm 壳本身），dev.mjs 链 = tsx CLI→gateway（改后 = gateway 单点）。
 *                      这是「dev 后端树」的主口径（对应 perf-baseline dev-watch 构成表里
 *                      nodemon 73.3 + tsx 237.9 那段）。
 *   · gateway-subtree：cmdline 含 stratix-gateway 的节点及其全部后代（壳层税的直接对照面）。
 *
 * vite 排除：dev.mjs 链会顺手拉起 vite（编排面），其子树不计入 backend-chain /
 * gateway-subtree（full-tree 里保留原样并单列 vite 子树一行，便于核对）。
 *
 * 隔离（只读观测 + 不碰真实数据面）：
 *   DATA_DIR / STRATIX_LOG_DIR / XDG_{DATA,CACHE,STATE,CONFIG}_HOME 全部落
 *   os.tmpdir() 的 mkdtemp 暂存目录；PORT/WS_PORT 由调用方显式给（避开 7524/7525）。
 *   本脚本只读 /proc，不写被测进程的数据目录。
 *
 * 用法：
 *   node scripts/perf/dev-shell-flatten.mjs --chain npm-run-dev-backend \
 *     --phase before --rounds 3 --samples 6 --interval-s 2 \
 *     --port 17524 --ws-port 17525 --out reports/perf/dev-shell-flatten
 *
 * chain 取值：
 *   npm-run-dev-backend : spawn `npm run dev:backend`（nodemon 原链）
 *   dev-mjs-backend     : spawn `node scripts/dev.mjs`（前台管理器链）
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const HZ = 100; // 常规 USER_HZ（与 sample-rss-cpu.mjs 同口径；本脚本 CPU 侧未用，保留语义注释）
const MB = 1024; // VmRSS kB → MiB

function parseArgs(argv) {
  const out = {
    chain: 'npm-run-dev-backend', phase: 'before', rounds: 3,
    samples: 6, intervalS: 2, warmupS: 6, port: 17524, wsPort: 17525,
    out: 'reports/perf/dev-shell-flatten', readyTimeoutS: 60,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--chain') out.chain = next();
    else if (arg === '--phase') out.phase = next();
    else if (arg === '--rounds') out.rounds = Number.parseInt(next(), 10);
    else if (arg === '--samples') out.samples = Number.parseInt(next(), 10);
    else if (arg === '--interval-s') out.intervalS = Number.parseFloat(next());
    else if (arg === '--warmup-s') out.warmupS = Number.parseFloat(next());
    else if (arg === '--port') out.port = Number.parseInt(next(), 10);
    else if (arg === '--ws-port') out.wsPort = Number.parseInt(next(), 10);
    else if (arg === '--ready-timeout-s') out.readyTimeoutS = Number.parseInt(next(), 10);
    else if (arg === '--out') out.out = next();
    else if (arg === '--help' || arg === '-h') {
      console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0]);
      process.exit(0);
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const CHAINS = new Set(['npm-run-dev-backend', 'dev-mjs-backend']);
if (!CHAINS.has(args.chain) || !Number.isFinite(args.rounds) || args.rounds < 1) {
  console.error('用法: dev-shell-flatten.mjs --chain npm-run-dev-backend|dev-mjs-backend --phase before|after --out <dir>');
  process.exit(2);
}

const root = path.resolve(new URL('../../', import.meta.url).pathname);
const rawDir = path.join(args.out, 'raw');
fs.mkdirSync(rawDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const logPath = path.join(rawDir, `${args.chain}.${args.phase}.${stamp}.log`);
const csvPath = path.join(rawDir, `${args.chain}.${args.phase}.${stamp}.csv`);
const logStream = fs.createWriteStream(logPath, { flags: 'a' });
const say = (line) => {
  console.log(line);
  if (!logStream.writableEnded) logStream.write(line + '\n');
};

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

// ---------- /proc 观测 ----------

function listPids() {
  return fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name)).map(Number);
}

function readStat(pid) {
  try {
    const raw = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const open = raw.indexOf('(');
    const close = raw.lastIndexOf(')');
    if (open < 0 || close < 0) return null;
    const comm = raw.slice(open + 1, close);
    const rest = raw.slice(close + 2).trim().split(/\s+/);
    // rest[0] = state（字段 3）⇒ 字段 N 对应 rest[N-3]：ppid=rest[1]
    const ppid = Number.parseInt(rest[1], 10);
    return Number.isFinite(ppid) ? { pid, ppid, comm } : null;
  } catch { return null; }
}

function readRssKb(pid) {
  try {
    const m = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)\s+kB/m);
    return m ? Number.parseInt(m[1], 10) : null;
  } catch { return null; }
}

function readCmdline(pid) {
  try {
    const text = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean).join(' ').trim();
    return text || `[${pid}]`;
  } catch { return ''; }
}

/** rootPid 整棵子树（含孙子）。节点：{ pid, ppid, comm, rssKb, cmd }。 */
function snapshotTree(rootPid) {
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
  const nodes = [];
  const queue = [rootPid];
  const seen = new Set();
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const stat = stats.get(pid);
    if (!stat) continue;
    nodes.push({
      pid, ppid: stat.ppid, comm: stat.comm,
      rssKb: readRssKb(pid),
      cmd: readCmdline(pid).slice(0, 600),
    });
    for (const child of childrenOf.get(pid) || []) queue.push(child);
  }
  return nodes;
}

function subtreeSum(nodes, rootPid) {
  const byParent = new Map();
  for (const node of nodes) {
    if (!byParent.has(node.ppid)) byParent.set(node.ppid, []);
    byParent.get(node.ppid).push(node);
  }
  let total = 0;
  const queue = [rootPid];
  const seen = new Set();
  while (queue.length > 0) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const node = nodes.find((n) => n.pid === pid);
    if (!node) continue;
    if (node.rssKb != null) total += node.rssKb;
    for (const child of byParent.get(pid) || []) queue.push(child.pid);
  }
  return total;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * backend-chain 根节点：gateway 节点向上爬，停在 npm 壳之前。
 * npm 链：gateway → sh → nodemon → npm(=rootPid 子) ⇒ 返回 nodemon。
 * dev.mjs 链：gateway（或改前 tsx CLI）= rootPid 直子 ⇒ 返回它本身。
 * vite 子树不在 gateway 祖先链上，天然不入选。
 */
function backendChainRoot(nodes) {
  const gateway = findGatewayNode(nodes);
  if (!gateway) return null;
  const byPid = new Map(nodes.map((n) => [n.pid, n]));
  let current = gateway;
  while (true) {
    const parent = byPid.get(current.ppid);
    if (!parent || parent.pid === rootPidForChain) break;
    if (parent.cmd.includes('npm exec') || parent.cmd.includes('npm run') || /(^|\/)npm(\s|$)/.test(parent.cmd)) break;
    current = parent;
  }
  return current.pid;
}

/**
 * 真 gateway 树根节点（改前 = tsx CLI 壳进程，改后 = node --import tsx 直跑进程）。
 * 为什么不能只 includes('stratix-gateway')：npm 链里 nodemon/sh/tsx CLI 的 cmdline
 * 都带着 `src/stratix-gateway/index.ts` 文本（--exec 参数、CLI 位置参数）⇒ 按形态分流：
 *   · tsx 壳根（改前两链都有）：cmdline 命中入口串 且 /(\.bin\/tsx|tsx\/dist\/cli\.mjs)/
 *     ——它是「tsx 直跑树」的根（perf-baseline 口径 237.9 MiB 那棵），子树覆盖 loader；
 *   · 直跑 gateway（改后）：命中入口串 且 不含上述壳层特征（nodemon/sh -c/cli.mjs/
 *     loader.mjs/preflight/.bin\/tsx/dev.mjs/vite/esbuild）⇒ `node --import tsx …` 单点。
 * 优先取壳根（改前），否则取直跑点（改后）。
 */
function findGatewayNode(nodes) {
  const entry = 'src/stratix-gateway/index.ts';
  const shellNoise = /nodemon|sh -c|cli\.mjs|loader\.mjs|preflight|\.bin\/tsx|scripts\/dev\.mjs|vite|esbuild/;
  const tsxShellRoot = nodes.find((n) => n.cmd.includes(entry) && /\.bin\/tsx|tsx\/dist\/cli\.mjs/.test(n.cmd));
  if (tsxShellRoot) return tsxShellRoot;
  return nodes.find((n) => n.cmd.includes(entry) && !shellNoise.test(n.cmd)) || null;
}

let rootPidForChain = 0;

// ---------- 启动链 ----------

function buildLaunch() {
  const env = {
    ...process.env,
    PORT: String(args.port),
    WS_PORT: String(args.wsPort),
    BIND_ADDRESS: '127.0.0.1',
    DATA_DIR: path.join(stateRoot, 'data'),
    STRATIX_DATA_DIR: path.join(stateRoot, 'data'),
    STRATIX_LOG_DIR: path.join(stateRoot, 'logs'),
    XDG_DATA_HOME: path.join(stateRoot, 'xdgdata'),
    XDG_CACHE_HOME: path.join(stateRoot, 'cache'),
    XDG_STATE_HOME: path.join(stateRoot, 'xdgstate'),
    XDG_CONFIG_HOME: path.join(stateRoot, 'xdgconfig'),
  };
  if (args.chain === 'npm-run-dev-backend') {
    return { command: 'npm', cmdArgs: ['run', 'dev:backend'], env, label: 'npm run dev:backend' };
  }
  return { command: process.execPath, cmdArgs: ['scripts/dev.mjs'], env, label: 'node scripts/dev.mjs' };
}

const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-shell-flatten-'));

function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function healthOk() {
  try {
    const resp = await fetch(`http://127.0.0.1:${args.port}/health`, { signal: AbortSignal.timeout(1500) });
    return resp.ok;
  } catch { return false; }
}

async function waitReady(rootPid) {
  const deadline = Date.now() + args.readyTimeoutS * 1000;
  let ticks = 0;
  while (Date.now() < deadline) {
    if (await healthOk()) return (Date.now() - t0Round) / 1000;
    // 根进程若已退出，别傻等满超时
    if (!readStat(rootPid) && ticks > 4) break;
    ticks += 1;
    await sleep(250);
  }
  return null;
}

async function killTree(rootPid) {
  try { process.kill(-rootPid, 'SIGTERM'); } catch { /* 组已散 */ }
  try { process.kill(rootPid, 'SIGTERM'); } catch { /* 已退 */ }
  const deadline = Date.now() + 6000;
  while (Date.now() < deadline) {
    const alive = snapshotTree(rootPid).filter((n) => n.pid !== rootPid);
    if (alive.length === 0) break;
    await sleep(200);
  }
  const alive = snapshotTree(rootPid);
  if (alive.length > 0) {
    try { process.kill(-rootPid, 'SIGKILL'); } catch { /* 已退 */ }
    await sleep(500);
  }
  const residue = snapshotTree(rootPid);
  return residue.map((n) => `${n.pid}:${n.comm}`);
}

let t0Round = 0;

async function oneRound(roundIndex) {
  const launch = buildLaunch();
  const child = spawn(launch.command, launch.cmdArgs, {
    cwd: root, env: launch.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const fwd = (chunk) => logStream.write(chunk);
  child.stdout?.on('data', fwd);
  child.stderr?.on('data', fwd);
  const rootPid = child.pid;
  rootPidForChain = rootPid;
  t0Round = Date.now();
  say(`[round ${roundIndex}] ${launch.label} rootPid=${rootPid}`);

  const readyS = await waitReady(rootPid);
  if (readyS == null) {
    const residue = await killTree(rootPid);
    say(`[round ${roundIndex}] ✗ /health 未就绪（${args.readyTimeoutS}s 超时或进程早退）；残留=${JSON.stringify(residue)}`);
    return null;
  }
  say(`[round ${roundIndex}] ✓ /health 200 in ${readyS.toFixed(1)}s`);

  await sleep(args.warmupS * 1000);

  const csvRows = ['tick,epoch_s,layer,rss_mib,node_count'];
  const layerSeries = { 'full-tree': [], 'backend-chain': [], 'gateway-subtree': [] };
  const viteSeries = [];
  for (let tick = 0; tick < args.samples; tick += 1) {
    const nodes = snapshotTree(rootPid);
    const byPid = new Map(nodes.map((n) => [n.pid, n]));
    const chainRoot = backendChainRoot(nodes);
    const gateway = findGatewayNode(nodes);
    if (tick === 0) {
      // tick-0 全树 dump（取证：每轮进程构成就地可核，数字不悬空）
      say(`[round ${roundIndex}] tree dump (pid ppid rssMiB comm | cmd):`);
      for (const n of nodes) {
        say(`  ${n.pid} ${n.ppid} ${n.rssKb != null ? (n.rssKb / MB).toFixed(1) : '?'} ${n.comm} | ${n.cmd}`);
      }
    }

    const chainNodes = new Set();
    if (chainRoot != null) {
      const byParent = new Map();
      for (const n of nodes) {
        if (!byParent.has(n.ppid)) byParent.set(n.ppid, []);
        byParent.get(n.ppid).push(n);
      }
      const queue = [chainRoot];
      while (queue.length > 0) {
        const pid = queue.shift();
        if (chainNodes.has(pid)) continue;
        chainNodes.add(pid);
        for (const c of byParent.get(pid) || []) queue.push(c.pid);
      }
    }
    const gatewayNodes = new Set();
    if (gateway) {
      const byParent = new Map();
      for (const n of nodes) {
        if (!byParent.has(n.ppid)) byParent.set(n.ppid, []);
        byParent.get(n.ppid).push(n);
      }
      const queue = [gateway.pid];
      while (queue.length > 0) {
        const pid = queue.shift();
        if (gatewayNodes.has(pid)) continue;
        gatewayNodes.add(pid);
        for (const c of byParent.get(pid) || []) queue.push(c.pid);
      }
    }
    const viteRoots = nodes.filter((n) => /vite/.test(n.cmd) && !chainNodes.has(n.pid) && !gatewayNodes.has(n.pid));
    const vitePids = new Set();
    {
      const byParent = new Map();
      for (const n of nodes) {
        if (!byParent.has(n.ppid)) byParent.set(n.ppid, []);
        byParent.get(n.ppid).push(n);
      }
      for (const v of viteRoots) {
        const queue = [v.pid];
        while (queue.length > 0) {
          const pid = queue.shift();
          if (vitePids.has(pid)) continue;
          vitePids.add(pid);
          for (const c of byParent.get(pid) || []) queue.push(c.pid);
        }
      }
    }

    const fullKb = nodes.reduce((acc, n) => acc + (n.rssKb || 0), 0);
    const chainKb = [...chainNodes].reduce((acc, pid) => {
      const n = byPid.get(pid);
      return acc + (n?.rssKb || 0);
    }, 0);
    const gwKb = [...gatewayNodes].reduce((acc, pid) => {
      const n = byPid.get(pid);
      return acc + (n?.rssKb || 0);
    }, 0);
    const viteKb = [...vitePids].reduce((acc, pid) => {
      const n = byPid.get(pid);
      return acc + (n?.rssKb || 0);
    }, 0);

    const epoch = ((Date.now() - t0Round) / 1000).toFixed(1);
    const rows = [
      ['full-tree', fullKb, nodes.length],
      ['backend-chain', chainKb, chainNodes.size],
      ['gateway-subtree', gwKb, gatewayNodes.size],
      ['vite-subtree', viteKb, vitePids.size],
    ];
    for (const [layer, kb, count] of rows) {
      const mib = kb / MB;
      csvRows.push(`${tick},${epoch},${layer},${mib.toFixed(1)},${count}`);
      if (layer === 'vite-subtree') viteSeries.push(mib);
      else layerSeries[layer].push(mib);
    }
    if (tick === 0) {
      const chainRootCmd = chainRoot != null ? (byPid.get(chainRoot)?.cmd || '') : '(none)';
      say(`[round ${roundIndex}] chainRoot=${chainRoot != null ? chainRoot : '(none)'} cmd=${chainRootCmd.slice(0, 120)}`);
      if (gateway) say(`[round ${roundIndex}] gatewayPid=${gateway.pid}`);
    }
    await sleep(args.intervalS * 1000);
  }

  fs.appendFileSync(csvPath, `# round ${roundIndex} rootPid=${rootPid} readyS=${readyS.toFixed(1)}\n${csvRows.join('\n')}\n`);

  const meds = {};
  for (const [layer, series] of Object.entries(layerSeries)) {
    if (series.length > 0) meds[layer] = median(series);
  }
  const viteMed = viteSeries.length > 0 ? median(viteSeries) : null;

  const residue = await killTree(rootPid);
  say(`[round ${roundIndex}] 收树完成；残留=${residue.length === 0 ? '0（干净）' : JSON.stringify(residue)}`);
  say(`[round ${roundIndex}] 中位数 MiB：full-tree=${meds['full-tree']?.toFixed(1)} backend-chain=${meds['backend-chain']?.toFixed(1)} gateway-subtree=${meds['gateway-subtree']?.toFixed(1)}${viteMed != null ? ` vite-subtree=${viteMed.toFixed(1)}` : ''}`);
  return { round: roundIndex, rootPid, readyS, ...meds, 'vite-subtree': viteMed, residue };
}

// ---------- 主流程 ----------

for (const port of [args.port, args.wsPort]) {
  if (!await portFree(port)) {
    console.error(`端口 ${port} 被占，换 --port/--ws-port 再跑。`);
    process.exit(2);
  }
}

say(`# dev-shell-flatten 采样  chain=${args.chain} phase=${args.phase} rounds=${args.rounds} samples=${args.samples} interval=${args.intervalS}s`);
say(`# node ${(process.version)} root=${root} stateRoot=${stateRoot}`);
const rounds = [];
for (let i = 1; i <= args.rounds; i += 1) {
  const result = await oneRound(i);
  if (result) rounds.push(result);
  await sleep(1500);
}

const summary = {
  chain: args.chain,
  phase: args.phase,
  node: process.version,
  rounds: rounds.length,
  samplesPerRound: args.samples,
  intervalS: args.intervalS,
  warmupS: args.warmupS,
  readyMedianS: rounds.length ? median(rounds.map((r) => r.readyS)) : null,
  medianOfMedians: {},
  perRound: rounds.map(({ residue, ...rest }) => ({ ...rest, residueCount: residue.length })),
};
for (const layer of ['full-tree', 'backend-chain', 'gateway-subtree', 'vite-subtree']) {
  const series = rounds.map((r) => r[layer]).filter((v) => v != null);
  if (series.length > 0) summary.medianOfMedians[layer] = Number(median(series).toFixed(1));
}
const summaryPath = path.join(rawDir, `${args.chain}.${args.phase}.${stamp}.summary.json`);
fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
say(`# 汇总 ${JSON.stringify(summary.medianOfMedians)} ready中位=${summary.readyMedianS?.toFixed(1)}s → ${path.relative(root, summaryPath)}`);
logStream.end();
fs.rmSync(stateRoot, { recursive: true, force: true });
