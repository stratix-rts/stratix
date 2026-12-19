#!/usr/bin/env node
/**
 * 性能基线测量轮（task_1797688935198_40 · 试锋 · dsh 通道）
 *
 * dev 与生产两模式的进程级 RSS/CPU 对照测量驱动。只读 /proc 采样 + 组件进程树管理；
 * 不改任何业务源码，运行时产物全部落 tmp/（.gitignore 豁免）与 reports/perf/raw/（证据文本）。
 *
 * 四个测量口径（flavor，同机同负载可复跑）：
 *   dev       dev.mjs 三合一等价树：backend(tsx 直跑) + vite dev + electron(连 vite)
 *   dev-watch nodemon + tsx watch 链（npm run dev:backend 原样）
 *   prod      生产网关(node dist) + STRATIX_SERVE_FRONTEND=1 + electron(loadFile dist/frontend)
 *   prod-cli  worker CLI 壳：node bin/stratix.js start（其 gateway 子进程一并入树采样）
 *
 * dsh 沙箱口径（实测约束，脚本按此设计）：
 *   - 每条命令独立 bwrap + PID namespace：后台进程跨命令不存活 ⇒ 单命令内闭环（启→测→收）。
 *   - 写白名单仅 worktree：node_modules 只读 ⇒ vite cacheDir 覆写到 tmp/；
 *     electron XDG 家目录、DATA_DIR、日志全部落 tmp/。
 *   - cgroup memory.max=3GiB：全程单 CPU 密集任务、串行构建。
 *
 * 用法：
 *   node scripts/perf/perf-baseline.mjs --mode dev --build [--samples 6] [--interval 10]
 *   node scripts/perf/perf-baseline.mjs --mode dev-watch|prod|prod-cli
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..', '..');
const require = createRequire(path.join(root, 'package.json'));

// ---------- 参数 ----------
const argv = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
}
const MODE = argValue('--mode', '');
const DO_BUILD = argv.includes('--build');
const SAMPLES = Number(argValue('--samples', '6'));
const INTERVAL = Number(argValue('--interval', '10'));
const OUT_DIR = path.resolve(root, argValue('--out', 'reports/perf/raw'));
const VITE_PORT = Number(argValue('--vite-port', '7523'));
const GW_PORT = Number(argValue('--gw-port', '7524'));
const WS_PORT = GW_PORT + 1;
const CDP_PORT = Number(argValue('--cdp-port', '9222'));
const VALID_MODES = new Set(['dev', 'dev-watch', 'prod', 'prod-cli']);
if (!VALID_MODES.has(MODE)) {
  console.error(`[perf-baseline] --mode 必填，可选：${[...VALID_MODES].join(' | ')}`);
  process.exit(2);
}

const CLK_TCK = (() => {
  const r = spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' });
  return r.status === 0 ? Number(r.stdout.trim()) || 100 : 100;
})();

const hb = (msg) => console.log(`[HB] ${new Date().toISOString()} ${msg}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 运行时目录（全部落 tmp/，git 豁免） ----------
const RUN_ID = `perf-baseline-${MODE}-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`;
const stateRoot = path.join(root, 'tmp', 'perf-task40', RUN_ID);
for (const d of ['data', 'logs', 'cache', 'config', 'xdgstate', 'electron-profile', 'vite-cache']) {
  fs.mkdirSync(path.join(stateRoot, d), { recursive: true });
}
const runOutDir = path.join(OUT_DIR, RUN_ID);
fs.mkdirSync(runOutDir, { recursive: true });
const csvPath = path.join(runOutDir, `samples-${MODE}.csv`);
const evidencePath = path.join(runOutDir, `evidence-proclist-${MODE}.txt`);
const envTxtPath = path.join(runOutDir, 'env.txt');
const summaryPath = path.join(runOutDir, `summary-${MODE}.json`);
const csv = fs.createWriteStream(csvPath, { flags: 'w' });
csv.write(`point\tt_offset_s\troot\tpid\tppid\tcomm\trss_kb\tpss_kb\trss_anon_kb\trss_file_kb\tthreads\tcpu_ticks\tetime_s\n`);

// ---------- /proc 只读采样 ----------
function listPids() {
  const out = [];
  for (const name of fs.readdirSync('/proc')) {
    if (/^\d+$/.test(name)) out.push(Number(name));
  }
  return out;
}
function readStatus(pid) {
  try {
    const text = fs.readFileSync(`/proc/${pid}/status`, 'utf8');
    const get = (key) => {
      const m = text.match(new RegExp(`^${key}:\\s*(\\S+)`, 'm'));
      return m ? m[1] : '';
    };
    return {
      ppid: Number(get('PPid')) || 0,
      comm: get('Name'),
      threads: Number(get('Threads')) || 0,
      rssAnon: Number(get('RssAnon')) || 0,
      rssFile: Number(get('RssFile')) || 0,
    };
  } catch { return null; }
}
function readMem(pid) {
  // smaps_rollup：Rss / Pss（kB）
  try {
    const text = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
    const get = (key) => {
      const m = text.match(new RegExp(`^${key}:\\s*(\\d+)`, 'm'));
      return m ? Number(m[1]) : null;
    };
    return { rss: get('Rss'), pss: get('Pss') };
  } catch { return { rss: null, pss: null }; }
}
function readStat(pid) {
  try {
    const text = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const rest = text.slice(text.lastIndexOf(')') + 2);
    const f = rest.split(' ');
    // rest[0]=state 对应 stat 第3字段；utime=第14(索引11)，stime=第15(12)，starttime=第22(19)
    return { cpuTicks: Number(f[11]) + Number(f[12]), startTimeTicks: Number(f[19]) };
  } catch { return null; }
}
function readUptimeS() {
  try {
    return Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]);
  } catch { return 0; }
}
function cmdlineOf(pid) {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' ').trim().slice(0, 240);
  } catch { return ''; }
}
/** 从 roots 做 BFS，返回 Map<pid, rootLabel>（含 roots 自身）。 */
function descendantMap(roots) {
  const byPpid = new Map();
  const pids = listPids();
  for (const p of pids) {
    const st = readStatus(p);
    if (!st) continue;
    if (!byPpid.has(st.ppid)) byPpid.set(st.ppid, []);
    byPpid.get(st.ppid).push(p);
  }
  const map = new Map();
  let frontier = roots.map((r) => r.pid);
  for (const r of roots) map.set(r.pid, r.label);
  for (let depth = 0; depth < 12 && frontier.length; depth++) {
    const next = [];
    for (const p of frontier) {
      for (const kid of byPpid.get(p) ?? []) {
        if (!map.has(kid)) { map.set(kid, map.get(p)); next.push(kid); }
      }
    }
    frontier = next;
  }
  return map;
}
function samplePoint(point, roots, t0) {
  const now = Date.now();
  const offsetS = ((now - t0) / 1000).toFixed(1);
  const uptimeS = readUptimeS();
  const tree = descendantMap(roots);
  const rows = [];
  for (const [pid, label] of tree) {
    const st = readStatus(pid);
    const mem = readMem(pid);
    const stat = readStat(pid);
    if (!st || !stat) continue;
    rows.push({
      point, tOffsetS: offsetS, root: label, pid, ppid: st.ppid, comm: st.comm,
      rssKb: mem.rss, pssKb: mem.pss, rssAnonKb: st.rssAnon, rssFileKb: st.rssFile,
      threads: st.threads, cpuTicks: stat.cpuTicks,
      etimeS: Math.max(0, uptimeS - stat.startTimeTicks / CLK_TCK),
    });
    csv.write(`${point}\t${offsetS}\t${label}\t${pid}\t${st.ppid}\t${st.comm}\t${mem.rss ?? 'NA'}\t${mem.pss ?? 'NA'}\t${st.rssAnon}\t${st.rssFile}\t${st.threads}\t${stat.cpuTicks}\t${rows.at(-1).etimeS.toFixed(1)}\n`);
  }
  return rows;
}
function writeProcListEvidence(roots, note) {
  const tree = descendantMap(roots);
  const lines = [];
  lines.push(`# 生产模式进程清单实证（dsh 通道 PID namespace 内全量 /proc 枚举）`);
  lines.push(`# 时刻: ${new Date().toISOString()}  模式: ${MODE}  note: ${note}`);
  lines.push(`# namespace 内全部进程（pid ppid comm cmdline）：`);
  for (const p of listPids().sort((a, b) => a - b)) {
    const st = readStatus(p);
    if (!st) continue;
    lines.push(`${p}\t${st.ppid}\t${st.comm}\t${cmdlineOf(p)}`);
  }
  lines.push(`# ---- 测量进程树（root 归属）----`);
  for (const [pid, label] of tree) {
    const st = readStatus(pid);
    lines.push(`[tree:${label}] ${pid}\t${st ? st.ppid : '?'}\t${st ? st.comm : '?'}\t${cmdlineOf(pid)}`);
  }
  const suspicious = [...tree.values()] && [...tree.keys()]
    .filter((p) => /vite|tsx|nodemon/i.test(cmdlineOf(p)))
    .map((p) => `${p} ${cmdlineOf(p)}`);
  const verdict = MODE.startsWith('prod')
    ? (suspicious.length === 0
      ? 'ASSERT PASS：生产模式测量树内无 vite / tsx / nodemon 常驻进程'
      : `ASSERT FAIL：发现 watch 链进程残留：\n${suspicious.join('\n')}`)
    : 'INFO：dev 模式允许 watch 链（本断言仅用于 prod 模式）';
  lines.push(`# ---- 断言 ----`);
  lines.push(verdict);
  fs.writeFileSync(evidencePath, lines.join('\n') + '\n');
  hb(`evidence 已写：${path.relative(root, evidencePath)}；${verdict.split('\n')[0]}`);
  return suspicious.length === 0;
}

// ---------- 组件 spawn ----------
const children = []; // { label, child }
const bootSeconds = {};
function launch(label, command, args, env) {
  const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const logPath = path.join(stateRoot, 'logs', `${label}.log`);
  const stream = fs.createWriteStream(logPath, { flags: 'a' });
  const fwd = (chunk) => { stream.write(chunk); };
  child.stdout?.on('data', fwd);
  child.stderr?.on('data', fwd);
  child.on('exit', (code, signal) => hb(`[exit] ${label} pid=${child.pid} code=${code} signal=${signal}`));
  children.push({ label, child });
  hb(`[launch] ${label} pid=${child.pid} log=${path.relative(root, logPath)}`);
  return child;
}
function baseEnv(extra = {}) {
  return {
    ...process.env,
    PORT: String(GW_PORT),
    WS_PORT: String(WS_PORT),
    BIND_ADDRESS: '127.0.0.1',
    DATA_DIR: path.join(stateRoot, 'data'),
    STRATIX_DATA_DIR: path.join(stateRoot, 'data'),
    STRATIX_LOG_DIR: path.join(stateRoot, 'logs'),
    XDG_STATE_HOME: path.join(stateRoot, 'xdgstate'),
    XDG_CACHE_HOME: path.join(stateRoot, 'cache'),
    XDG_CONFIG_HOME: path.join(stateRoot, 'config'),
    ...extra,
  };
}
async function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}
async function httpOk(url, timeoutMs = 2000) {
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return resp.ok;
  } catch { return false; }
}
async function waitReady(name, probe, timeoutMs) {
  const t0 = Date.now();
  for (let elapsed = 0; elapsed < timeoutMs; elapsed = Date.now() - t0) {
    if (await probe()) {
      bootSeconds[name] = Number((elapsed / 1000).toFixed(1));
      hb(`✓ ${name} ready in ${bootSeconds[name]}s`);
      return true;
    }
    await sleep(250);
  }
  throw new Error(`${name} 未在 ${timeoutMs / 1000}s 内就绪`);
}
const healthProbe = () => httpOk(`http://127.0.0.1:${GW_PORT}/health`);
const viteProbe = () => httpOk(`http://127.0.0.1:${VITE_PORT}/`);
const cdpProbe = async () => {
  try {
    const resp = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`, { signal: AbortSignal.timeout(2000) });
    if (!resp.ok) return false;
    const pages = await resp.json();
    return pages.some((p) => p.type === 'page' && p.webSocketDebuggerUrl);
  } catch { return false; }
};

// ---------- 构建（--build 时） ----------
function runBuild(name) {
  hb(`build start: ${name}`);
  const r = spawnSync('npm', ['run', name], { cwd: root, stdio: 'inherit' });
  if (r.status !== 0) {
    console.error(`[perf-baseline] build 失败：${name} exit=${r.status}`);
    process.exit(r.status ?? 1);
  }
  hb(`build done: ${name}`);
}

// ---------- 退出清理 ----------
let stopping = false;
async function teardown() {
  if (stopping) return;
  stopping = true;
  hb(`teardown start（SIGTERM → 宽限 8s → SIGKILL）`);
  for (const { child } of [...children].reverse()) {
    try { child.kill('SIGTERM'); } catch { /* already exited */ }
  }
  const deadline = Date.now() + 8000;
  for (const { child } of [...children].reverse()) {
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) await sleep(150);
  }
  // 兜底：按 PPid 链找残余并 SIGKILL
  const roots = children.filter((c) => c.child.pid).map((c) => ({ pid: c.child.pid, label: c.label }));
  const tree = descendantMap(roots);
  let killed = 0;
  for (const pid of tree.keys()) {
    try { process.kill(pid, 'SIGKILL'); killed++; } catch { /* gone */ }
  }
  await sleep(500);
  const residue = [...descendantMap(roots).keys()].filter((p) => {
    try { process.kill(p, 0); return true; } catch { return false; }
  });
  hb(`teardown done：SIGKILL 兜底 ${killed} 个；残留 ${residue.length === 0 ? '0（干净）' : residue.join(',')}`);
}
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { void teardown().then(() => process.exit(0)); });
process.on('unhandledRejection', (e) => { console.error('[perf-baseline] unhandledRejection:', e); void teardown().then(() => process.exit(3)); });

// ---------- 主流程 ----------
async function main() {
  hb(`mode=${MODE} samples=${SAMPLES} interval=${INTERVAL}s CLK_TCK=${CLK_TCK}`);
  hb(`repo=${root} runId=${RUN_ID}`);

  // 端口占用预检（被占即拒，绝不抢别人的端口）
  const requiredPorts = [GW_PORT, WS_PORT, CDP_PORT, ...(MODE === 'dev' ? [VITE_PORT] : [])];
  for (const port of requiredPorts) {
    if (!await portFree(port)) throw new Error(`端口 ${port} 被占用；先 npm run dev:stop 或换 --gw-port/--vite-port/--cdp-port`);
  }
  hb(`端口预检通过：${requiredPorts.join(', ')}`);

  if (DO_BUILD) {
    runBuild('build:backend');    // task-engine + contracts + 网关 tsc
    runBuild('build:electron');   // tsc + tsc-alias + fix-electron-require + esbuild bundle
  } else {
    for (const f of ['dist/stratix-gateway/index.js', 'dist/electron/electron/main.js']) {
      if (!fs.existsSync(path.join(root, f))) throw new Error(`缺产物 ${f}；先跑 --build`);
    }
  }

  const env = baseEnv();
  const roots = [];
  const wantElectron = MODE === 'dev' || MODE === 'prod';

  // ① 后端
  if (MODE === 'dev') {
    launch('backend-tsx', process.execPath, [path.join(root, 'node_modules/tsx/dist/cli.mjs'), 'src/stratix-gateway/index.ts'], env);
  } else if (MODE === 'dev-watch') {
    launch('backend-nodemon', 'npm', ['run', 'dev:backend'], env);
  } else if (MODE === 'prod') {
    launch('gateway-dist', process.execPath, [path.join(root, 'dist/stratix-gateway/index.js')], baseEnv({ STRATIX_SERVE_FRONTEND: '1' }));
  } else if (MODE === 'prod-cli') {
    launch('worker-cli', process.execPath, [path.join(root, 'bin/stratix.js'), 'start'], env);
  }
  roots.push({ pid: children[0].child.pid, label: children[0].label });
  await waitReady(children[0].label, healthProbe, 90000);

  // ② vite（仅 dev）
  if (MODE === 'dev') {
    launch('frontend-vite', process.execPath, [path.join(scriptDir, 'vite-server.mjs')], baseEnv({
      PERF_VITE_CACHE_DIR: path.join(stateRoot, 'vite-cache'),
      PERF_VITE_PORT: String(VITE_PORT),
    }));
    roots.push({ pid: children.at(-1).child.pid, label: 'frontend-vite' });
    await waitReady('frontend-vite', viteProbe, 90000);
  }

  // ③ electron（dev 连 vite；prod loadFile dist/frontend）
  if (wantElectron) {
    const electronBinary = require('electron');
    const electronExtra = MODE === 'dev'
      ? { STRATIX_DEV_SERVER_URL: `http://127.0.0.1:${VITE_PORT}/` }
      : {};
    launch('electron', electronBinary, [
      '.',
      '--ozone-platform=wayland',
      '--no-sandbox',
      `--user-data-dir=${path.join(stateRoot, 'electron-profile')}`,
      `--remote-debugging-port=${CDP_PORT}`,
    ], baseEnv(electronExtra));
    roots.push({ pid: children.at(-1).child.pid, label: 'electron' });
    await waitReady('electron', cdpProbe, 60000);
  }

  // ④ 预热（同负载口径：入口 + health 各两轮 + 静置）
  hb(`预热开始（同负载口径）`);
  for (const url of [`http://127.0.0.1:${GW_PORT}/`, `http://127.0.0.1:${GW_PORT}/health`]) {
    await httpOk(url);
  }
  if (MODE === 'dev') {
    await httpOk(`http://127.0.0.1:${VITE_PORT}/`);
    await httpOk(`http://127.0.0.1:${VITE_PORT}/`);
  }
  const settleS = wantElectron ? 15 : 8;
  hb(`静置 ${settleS}s 吸收启动抖动`);
  await sleep(settleS * 1000);

  // ⑤ 多点采样
  const t0 = Date.now();
  let lastRows = [];
  let prodAssert = null;
  for (let point = 0; point < SAMPLES; point++) {
    hb(`采样点 ${point + 1}/${SAMPLES} 开始`);
    lastRows = samplePoint(point, roots, t0);
    const rssSum = lastRows.reduce((acc, r) => acc + (r.rssKb ?? 0), 0);
    const pssSum = lastRows.reduce((acc, r) => acc + (r.pssKb ?? 0), 0);
    hb(`采样点 ${point + 1} 完成：进程 ${lastRows.length} 个，树 RSS 合计 ${(rssSum / 1024).toFixed(1)} MiB / PSS ${(pssSum / 1024).toFixed(1)} MiB`);
    if (point === Math.floor(SAMPLES / 2) && MODE.startsWith('prod')) {
      prodAssert = writeProcListEvidence(roots, `采样点 ${point + 1} 时点快照`);
    } else if (point === Math.floor(SAMPLES / 2)) {
      writeProcListEvidence(roots, `采样点 ${point + 1} 时点快照（dev 参考件）`);
    }
    if (point < SAMPLES - 1) await sleep(INTERVAL * 1000);
  }

  // ⑥ 末点差分采样（进 CSV，point=SAMPLES；量化窗口 CPU%，并落原始 ticks 证据）
  hb(`末点差分采样（间隔 ${INTERVAL}s）量化窗口 CPU%`);
  await sleep(INTERVAL * 1000);
  const diffRows = samplePoint(SAMPLES, roots, t0);
  const ticksAt = new Map();
  for (const r of lastRows) ticksAt.set(r.pid, r.cpuTicks);
  const byRoot = new Map();
  for (const r of lastRows) {
    if (!byRoot.has(r.root)) byRoot.set(r.root, new Map());
    byRoot.get(r.root).set(r.pid, r);
  }
  const components = {};
  for (const [label, pidMap] of byRoot) {
    const rows = [...pidMap.values()];
    components[label] = {
      pids: rows.map((r) => r.pid),
      rssKb: {
        min: Math.min(...rows.map((r) => r.rssKb ?? Infinity)),
        med: rows.map((r) => r.rssKb).sort((a, b) => a - b)[Math.floor(rows.length / 2)],
        max: Math.max(...rows.map((r) => r.rssKb ?? 0)),
      },
      pssKb: {
        min: Math.min(...rows.map((r) => r.pssKb ?? Infinity)),
        med: rows.map((r) => r.pssKb).sort((a, b) => a - b)[Math.floor(rows.length / 2)],
        max: Math.max(...rows.map((r) => r.pssKb ?? 0)),
      },
      threadsMax: Math.max(...rows.map((r) => r.threads)),
      pidCount: rows.length,
    };
  }
  for (const r of diffRows) {
    const pidMap = byRoot.get(r.root);
    if (!pidMap || !pidMap.has(r.pid)) continue;
    const dTicks = r.cpuTicks - (ticksAt.get(r.pid) ?? r.cpuTicks);
    const cpuPct = Number(((dTicks / (INTERVAL * CLK_TCK)) * 100).toFixed(2));
    ((components[r.root].cpuPctWindow) ??= { perPid: [], sum: 0 });
    components[r.root].cpuPctWindow.perPid.push({ pid: r.pid, cpuPct });
    components[r.root].cpuPctWindow.sum = Number((components[r.root].cpuPctWindow.sum + cpuPct).toFixed(2));
  }
  csv.end();
  await new Promise((r) => csv.close ? csv.close(r) : r());

  const summary = {
    runId: RUN_ID, mode: MODE,
    startedAt: new Date(t0 - (bootSeconds[children[0].label] ?? 0) * 1000).toISOString(),
    samples: SAMPLES, intervalS: INTERVAL,
    bootSeconds,
    components,
    prodProcessAssert: prodAssert,
    env: {
      node: process.version, electron: require('electron/package.json').version,
      platform: `${os.type()} ${os.release()}`, cpus: os.cpus().length, loadavg: os.loadavg(),
      memTotalKb: Math.round(os.totalmem() / 1024),
      memAvailKb: (() => { try { return Number(fs.readFileSync('/proc/meminfo', 'utf8').match(/^MemAvailable:\s*(\d+)/m)?.[1]) * 1024 ?? null; } catch { return null; } })(),
      cgroup: (() => {
        try {
          const cg = fs.readFileSync('/proc/self/cgroup', 'utf8').split('\n').find((l) => l.startsWith('0::'))?.slice(3);
          const rd = (f) => { try { return fs.readFileSync(`/sys/fs/cgroup${cg}/${f}`, 'utf8').trim(); } catch { return null; } };
          return { path: cg, memoryMax: rd('memory.max'), memoryHigh: rd('memory.high'), memoryCurrent: rd('memory.current') };
        } catch { return null; }
      })(),
      head: spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout?.trim(),
      branch: spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout?.trim(),
      CLK_TCK,
    },
  };
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(envTxtPath, JSON.stringify(summary.env, null, 2) + '\n');
  hb(`summary → ${path.relative(root, summaryPath)}`);
  hb(`csv → ${path.relative(root, csvPath)}`);
  hb(`测量完成（${MODE}）`);
  await teardown();
  process.exit(prodAssert === false ? 4 : 0);
}

main().catch(async (err) => {
  console.error('[perf-baseline] 失败:', err?.stack ?? err);
  await teardown();
  process.exit(3);
});
