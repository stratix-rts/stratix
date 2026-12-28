#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runtimePaths } from './runtime-paths.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const paths = runtimePaths(process.env, root);
const pidFile = path.join(paths.stateDir, 'dev-processes.json');
const children = [];
let stopping = false;
let demoDir = null;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';

async function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

async function showPorts() {
  for (const port of [7523, 7524, 7525, 9222]) {
    console.log(`${await portFree(port) ? '✓ free' : '! occupied'}  ${port}`);
  }
  console.log('No process was signalled. Use npm run dev:stop for processes started by this project.');
}

function commandLine(pid) {
  if (process.platform === 'linux') {
    try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' '); } catch { return ''; }
  }
  if (process.platform === 'win32') {
    const result = spawnSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: 'utf8' });
    return result.status === 0 ? result.stdout : '';
  }
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  return result.status === 0 ? result.stdout : '';
}

function signalOwnedPid(pid, signal = 'SIGTERM', group = true) {
  const command = commandLine(pid);
  if (!command || !command.includes(root)) return false;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', ...(signal === 'SIGKILL' ? ['/F'] : [])], { stdio: 'ignore' });
    } else process.kill(group ? -pid : pid, signal);
    return true;
  } catch {
    return false;
  }
}

async function stopRecorded() {
  if (!fs.existsSync(pidFile)) {
    console.log('No Stratix development instance is registered.');
    return;
  }
  let state;
  try { state = JSON.parse(fs.readFileSync(pidFile, 'utf8')); } catch { state = null; }
  if (!state || state.root !== root || !Array.isArray(state.processes)) {
    throw new Error(`Refusing to use an invalid or foreign PID file: ${pidFile}`);
  }
  for (const item of state.processes) {
    if (!Number.isInteger(item.pid)) continue;
    const stopped = signalOwnedPid(item.pid, 'SIGTERM', item.name !== 'electron');
    console.log(`${stopped ? '✓ stop requested' : '- not running or not owned'}  ${item.name} (pid ${item.pid})`);
  }
  const deadline = Date.now() + 5000;
  for (const item of state.processes) {
    if (!Number.isInteger(item.pid)) continue;
    while (commandLine(item.pid).includes(root) && Date.now() < deadline) await delay(100);
    if (commandLine(item.pid).includes(root)) signalOwnedPid(item.pid, 'SIGKILL');
  }
  fs.rmSync(pidFile, { force: true });
}

function writePidFile() {
  fs.mkdirSync(paths.stateDir, { recursive: true });
  fs.writeFileSync(pidFile, JSON.stringify({
    root,
    startedAt: new Date().toISOString(),
    processes: children.map(({ name, child }) => ({ name, pid: child.pid })),
  }), { mode: 0o600 });
}

function killChildTree(child, signal) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', ...(signal === 'SIGKILL' ? ['/F'] : [])], { stdio: 'ignore' });
    } else process.kill(-child.pid, signal);
  } catch { /* already exited */ }
}

async function shutdown(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  clearInterval(keepAlive);
  for (const { child, name } of [...children].reverse()) {
    if (name === 'electron' && process.platform !== 'win32' && child.pid) {
      // Let Electron's main process gracefully reap GPU/zygote children; signalling the whole
      // group at once turns a normal quit into Chromium's "GPU process isn't usable" fatal.
      try { process.kill(child.pid, 'SIGTERM'); } catch { /* already exited */ }
    } else killChildTree(child, name === 'frontend' ? 'SIGINT' : 'SIGTERM');
  }
  await Promise.race([
    Promise.all(children.map(({ child }) => child.exitCode === null && child.signalCode === null
      ? new Promise((resolve) => child.once('close', resolve)) : Promise.resolve())),
    delay(5000),
  ]);
  for (const { child } of [...children].reverse()) killChildTree(child, 'SIGKILL');
  fs.rmSync(pidFile, { force: true });
  if (demoDir) console.log(`Demo data remains isolated at ${demoDir}`);
  process.exitCode = exitCode;
}

function attachOutput(name, child, logFile) {
  const stream = fs.createWriteStream(logFile, { flags: 'a' });
  const forward = (chunk) => {
    stream.write(chunk);
    const text = chunk.toString().trimEnd();
    if (text) console.log(text.split('\n').map((line) => `[${name}] ${line}`).join('\n'));
  };
  child.stdout?.on('data', forward);
  child.stderr?.on('data', forward);
  child.on('close', () => stream.end());
  child.on('exit', (code, signal) => {
    if (!stopping) {
      const gracefulSignal = signal === 'SIGTERM' || signal === 'SIGINT';
      const failed = code !== 0 && !gracefulSignal;
      console.log(`[${name}] exited (${code ?? signal}); stopping the remaining processes.`);
      void shutdown(failed ? 1 : 0);
    }
  });
}

function launch(name, command, commandArgs, env) {
  fs.mkdirSync(paths.logDir, { recursive: true });
  const child = spawn(command, commandArgs, {
    cwd: root,
    env,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  children.push({ name, child });
  attachOutput(name, child, path.join(paths.logDir, `${name}.log`));
  writePidFile();
  console.log(`[launcher] ${name} pid=${child.pid}; log=${path.join(paths.logDir, `${name}.log`)}`);
  return child;
}

async function waitFor(name, probe, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not ready';
  while (Date.now() < deadline && !stopping) {
    try {
      if (await probe()) {
        console.log(`✓ ${name} is ready`);
        return;
      }
    } catch (error) { lastError = error instanceof Error ? error.message : String(error); }
    await delay(250);
  }
  throw new Error(`${name} did not become ready within ${timeoutMs / 1000}s (${lastError})`);
}

async function httpOk(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
  return response.ok;
}

/**
 * 物理出树之后，主仓不再跟踪 src/{electron,hud,world}。
 * 渲染侧组合根（src/app/main/main-entry.ts 等）用相对路径 import World 模块
 * ⇒ 开发期必须先把对端仓（stratix-world）的 World 面物化回工作树，否则 vite/tsc 直接红。
 * 物化的副本不进 git（本地 info/exclude 排除），生产包里也不会出现。
 */
function syncDevFallback() {
  const script = path.join(root, 'scripts/sync-dev-fallback.mjs');
  if (!fs.existsSync(script)) return;
  const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8' });
  const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
  if (output) console.log(output.split('\n').map((line) => `[sync] ${line}`).join('\n'));
  if (result.status !== 0) {
    throw new Error('World 面（stratix-world 仓）物化失败，开发链无法启动。请确认对端仓可用（npm run sync:dev-fallback）。');
  }
}

/**
 * vite 编排面正本已随拆仓迁 world 检出（拆仓段三a · task_1798031639802_1）：
 * dev server 的 root/configFile 必须指 world 检出（委托化的同一口径），主仓的
 * vite.config.ts 是零删除红线下的过渡件（还 import 物化副本，不再作 dev 正本）。
 * world 路径解析与 sync-dev-fallback / run-world-build 同一条候选链；world 缺失
 * 直接报错停机——静默用主仓过渡件起 dev 等于把委托化悄悄退回去。
 */
function resolveWorldRootForDev() {
  // why：vite CLI 的 project root 是**位置参数**（无旗标名），只能用 `vite [root]`。
  // world 根可能以任意字符开头（`-`/`+` 开头会被 vite 当旗标误读），统一走绝对路径，
  // 而 POSIX 绝对路径以 `/` 开头 ⇒ 无歧义，直接传即可。
  const candidates = [];
  // [订阅契约 docs/design/world-subscription-contract.md §6/§7] env 那条是**契约消费点**（开发者显式 export，
  //   或服务从 world manifest 解出后经 env 交过来；服务侧不读此键）；两条目录候选只是**本机开发兜底**，
  //   不是服务 reach-in —— 是否改读 .stratix/world-manifest.json 归 world 侧执行单裁决（§7）。
  if (process.env.STRATIX_WORLD_PATH) candidates.push(path.resolve(process.env.STRATIX_WORLD_PATH));
  candidates.push(path.join(root, 'stratix-world'));
  candidates.push(path.join(root, '..', 'stratix-world'));
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'src', 'hud'))) return candidate;
  }
  return null;
}

function prepareDemo(env) {
  demoDir = path.join(paths.stateDir, 'demo');
  const binDir = path.join(demoDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const source = path.join(root, 'e2e-tests/demo-flow/fake-claude.mjs');
  const fakeCli = path.join(binDir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
  if (process.platform === 'win32') {
    fs.writeFileSync(fakeCli, `@echo off\r\n"${process.execPath}" "${source}" %*\r\n`);
  } else {
    fs.copyFileSync(source, fakeCli);
    fs.chmodSync(fakeCli, 0o755);
  }
  env.PATH = `${binDir}${path.delimiter}${env.PATH || ''}`;
  env.STRATIX_DEMO = '1';
  env.STRATIX_DEMO_CLI = fakeCli;
  env.DATA_DIR = path.join(demoDir, 'data');
  for (const key of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'DEEPSEEK_API_KEY', 'DASHSCOPE_API_KEY', 'MOONSHOT_API_KEY', 'STRATIX_CLI_ENV']) delete env[key];
  console.log('[demo] Offline CLI enabled: no API key or real model call is used. Demo data is isolated from normal data.');
}

async function run() {
  const electron = args.has('--electron');
  const demo = args.has('--demo');
  const smoke = args.has('--smoke');
  const requiredPorts = [7523, 7524, 7525, ...(electron ? [9222] : [])];
  for (const port of requiredPorts) {
    if (!await portFree(port)) {
      throw new Error(`Port ${port} is occupied. Stop the other service or inspect with npm run dev:ports; Stratix will not kill it.`);
    }
  }

  syncDevFallback();

  const env = { ...process.env, PORT: '7524', WS_PORT: '7525', BIND_ADDRESS: '127.0.0.1', DATA_DIR: paths.dataDir, STRATIX_LOG_DIR: paths.logDir };
  if (demo) prepareDemo(env);
  console.log(`[launcher] data=${env.DATA_DIR}`);
  console.log(`[launcher] logs=${paths.logDir}`);

  launch('backend', process.execPath, ['--import', 'tsx', 'src/stratix-gateway/index.ts'], env);
  const worldRoot = resolveWorldRootForDev();
  if (!worldRoot) {
    throw new Error('找不到 stratix-world 检出，vite dev server 无处起（正本在 world 仓）。请检出到本仓父目录，或 export STRATIX_WORLD_PATH=/path/to/stratix-world。');
  }
  console.log(`[launcher] vite dev server = world 检出 ${worldRoot}`);
  // why 主仓 vite 二进制 + root 位置参数 + --config 指 world 正本：
  //   root 必须是 world 检出（编排面正本在 world：root/configFile/entry/publicDir 全是它的）；
  //   --config 显式钉死 world 的 vite.config.ts（防 vite 自行探测到别处）；
  //   二进制仍用主仓 node_modules 的 vite（依赖面禁动，主仓与 world 的 vite 同为 7.x）。
  //   dev 覆写（端口等）走 CLI 参数，不需要 world config 感知主仓存在。
  launch('frontend', process.execPath, [
    path.join(root, 'node_modules/vite/bin/vite.js'),
    worldRoot,
    '--config', path.join(worldRoot, 'vite.config.ts'),
    '--host', '127.0.0.1', '--port', '7523', '--strictPort',
  ], env);

  await Promise.all([
    waitFor('backend http://127.0.0.1:7524/health', () => httpOk('http://127.0.0.1:7524/health')),
    waitFor('frontend http://127.0.0.1:7523/', () => httpOk('http://127.0.0.1:7523/')),
    waitFor('status websocket port 7525', async () => !await portFree(7525)),
  ]);

  if (electron) {
    const build = spawn(npmCommand, ['run', 'build:electron'], { cwd: root, env, stdio: 'inherit', windowsHide: true });
    const buildCode = await new Promise((resolve) => build.once('close', resolve));
    if (buildCode !== 0) throw new Error(`Electron build failed with exit code ${buildCode}`);
    const electronBinary = require('electron');
    launch('electron', electronBinary, [
      '.',
      '--config', 'electron.config.json',
      '--remote-debugging-port=9222',
      ...(demo ? [`--user-data-dir=${path.join(demoDir, 'electron')}`] : []),
    ], {
      ...env,
      STRATIX_DEV_SERVER_URL: 'http://127.0.0.1:7523/',
    });
    await waitFor('Electron window/CDP http://127.0.0.1:9222', async () => {
      const response = await fetch('http://127.0.0.1:9222/json/list', { signal: AbortSignal.timeout(2000) });
      if (!response.ok) return false;
      const pages = await response.json();
      return pages.some((page) => page.type === 'page' && page.url.startsWith('http://127.0.0.1:7523'));
    }, 45000);
  }

  console.log(`\nStratix is ready: http://127.0.0.1:7523/${electron ? ' (Electron + browser)' : ''}`);
  console.log('Press Ctrl+C to stop only the processes started by this launcher.');
  if (smoke) {
    console.log('✓ startup smoke test passed');
    await shutdown(0);
  }
}

const keepAlive = setInterval(() => {}, 1 << 30);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void shutdown(0); });

try {
  if (args.has('--ports')) await showPorts();
  else if (args.has('--stop')) await stopRecorded();
  else await run();
} catch (error) {
  console.error(`[launcher] ${error instanceof Error ? error.message : String(error)}`);
  await shutdown(1);
} finally {
  if (args.has('--ports') || args.has('--stop')) {
    clearInterval(keepAlive);
    fs.rmSync(pidFile, { force: true });
  }
}
