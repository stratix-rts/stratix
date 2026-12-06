#!/usr/bin/env node

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  killTree,
  launch,
  portFree,
} from '../../../../e2e-tests/lib/service-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const A_COMMIT = '54a38870c7a2b62d2c337b316be13da9f4ca6cc4';
const B_COMMIT = '2e5c517a7460953f0b4466c233eb712f576291de';
const CHROMIUM = process.env.TASK_211_CHROMIUM_EXECUTABLE ?? '/usr/bin/chromium';
const STITCH = '/home/hotjp/Work/stratix-docs/scripts/ab-stitch.py';
const VERSIONS = {
  A: { commit: A_COMMIT, appPort: 17681, servicePort: 17881, statusWsPort: 17883 },
  B: { commit: B_COMMIT, appPort: 17682, servicePort: 17882, statusWsPort: 17884 },
};
const SCENARIOS = ['empty', 'preview', 'long-goal', 'service-failure', 'large-roster'];
const metadata = {
  task: 'task_211_02_01',
  startedAt: new Date().toISOString(),
  root: ROOT,
  versions: VERSIONS,
  chromium: CHROMIUM,
  stitch: STITCH,
  node: process.version,
  commands: [],
  runs: [],
  status: 'running',
};

function writeMetadata() {
  fs.writeFileSync(path.join(HERE, 'run-metadata.json'), `${JSON.stringify(metadata, null, 2)}\n`);
}

function commandText(command, args, env = {}) {
  const envText = Object.entries(env).map(([key, value]) => `${key}=${value}`).join(' ');
  return `${envText}${envText ? ' ' : ''}${command} ${args.join(' ')}`;
}

async function waitHttp(label, url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  let detail = 'not attempted';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      detail = `HTTP ${response.status}`;
      if (response.ok) return;
    } catch (error) {
      detail = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${label} 未就绪：${url}；${detail}`);
}

async function runChild(command, args, options = {}) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd ?? ROOT,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} 失败：code=${code} signal=${signal}`));
    });
  });
}

async function captureVersion(version, root, sandbox) {
  const config = VERSIONS[version];
  const output = path.join(HERE, version);
  fs.mkdirSync(output, { recursive: true });
  const dataDir = path.join(sandbox, 'data');
  const home = path.join(sandbox, 'home');
  const logDir = path.join(sandbox, 'logs');
  const fakeBin = path.join(sandbox, 'fake-bin');
  const fakeGate = path.join(sandbox, 'fake-cli-ready');
  const toolBin = path.join(sandbox, 'tool-bin');
  for (const directory of [dataDir, home, logDir, fakeBin, toolBin]) fs.mkdirSync(directory, { recursive: true });
  for (const name of ['claude', 'codex']) {
    const target = path.join(fakeBin, name);
    fs.copyFileSync(path.join(ROOT, 'e2e-tests/demo-flow/fake-claude.mjs'), target);
    fs.chmodSync(target, 0o755);
  }
  for (const [name, target] of [['node', process.execPath], ['git', '/usr/bin/git']]) {
    fs.symlinkSync(target, path.join(toolBin, name));
  }
  const whichPath = path.join(toolBin, 'which');
  fs.writeFileSync(whichPath, `#!/usr/bin/env node
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const target = process.argv[2];
if ((target === 'claude' || target === 'codex') && !fs.existsSync(${JSON.stringify(fakeGate)})) {
  const buffer = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + 8500;
  while (!fs.existsSync(${JSON.stringify(fakeGate)}) && Date.now() < deadline) Atomics.wait(buffer, 0, 0, 50);
}
execFileSync('/usr/bin/which', [target], { stdio: ['ignore', 'inherit', 'inherit'] });
`);
  fs.chmodSync(whichPath, 0o755);

  const tsx = path.join(ROOT, 'node_modules/.bin/tsx');
  const commonEnv = {
    HOME: home,
    PATH: `${fakeBin}:${toolBin}`,
    STRATIX_DATA_DIR: dataDir,
    DATA_DIR: dataDir,
    STRATIX_LOG_DIR: logDir,
    XDG_CACHE_HOME: path.join(sandbox, 'cache'),
    XDG_STATE_HOME: path.join(sandbox, 'state'),
    NOCO_ENABLED: 'false',
    BIND_ADDRESS: '127.0.0.1',
  };
  const gatewayArgs = ['--tsconfig', path.join(root, 'tsconfig.json'), path.join(root, 'src/stratix-gateway/index.ts')];
  const gatewayEnv = {
    ...commonEnv,
    PORT: String(config.servicePort),
    WS_PORT: String(config.statusWsPort),
  };
  const viteArgs = ['--tsconfig', path.join(root, 'tsconfig.json'), path.join(root, 'e2e-tests/qa-full-flow/vite-server.ts')];
  const viteEnv = {
    ...commonEnv,
    SX_QA_VITE_PORT: String(config.appPort),
    SX_QA_SERVICE_PORT: String(config.servicePort),
  };
  metadata.commands.push({
    version,
    step: 'start-gateway',
    cwd: sandbox,
    command: commandText(tsx, gatewayArgs, gatewayEnv),
  });
  metadata.commands.push({
    version,
    step: 'start-vite',
    cwd: root,
    command: commandText(tsx, viteArgs, viteEnv),
  });

  const records = [];
  const run = {
    version,
    commit: config.commit,
    root,
    dataDir,
    appUrl: `http://127.0.0.1:${config.appPort}/`,
    worldSyncUrl: `ws://127.0.0.1:${config.servicePort}/ws/world-sync`,
    status: 'starting',
  };
  metadata.runs.push(run);
  writeMetadata();
  try {
    records.push(launch(`${version}-gateway`, tsx, gatewayArgs, { cwd: sandbox, env: gatewayEnv }));
    await waitHttp(`${version} gateway`, `http://127.0.0.1:${config.servicePort}/health`).catch((error) => {
      throw new Error(`${error.message}\n${records[0].output.join('\n')}`);
    });
    records.push(launch(`${version}-vite`, tsx, viteArgs, { cwd: root, env: viteEnv }));
    await waitHttp(`${version} Vite`, run.appUrl).catch((error) => {
      throw new Error(`${error.message}\n${records[1]?.output.join('\n')}`);
    });

    const captureEnv = {
      TASK_211_VERSION: version,
      TASK_211_COMMIT: config.commit,
      TASK_211_APP_URL: run.appUrl,
      TASK_211_WORLD_SYNC_URL: run.worldSyncUrl,
      TASK_211_OUTPUT_DIR: output,
      TASK_211_CHROMIUM_EXECUTABLE: CHROMIUM,
      TASK_211_FAKE_GATE: fakeGate,
    };
    metadata.commands.push({
      version,
      step: 'capture',
      cwd: ROOT,
      command: commandText(process.execPath, [path.join(HERE, 'capture.mjs')], captureEnv),
    });
    writeMetadata();
    await runChild(process.execPath, [path.join(HERE, 'capture.mjs')], { env: captureEnv });
    run.status = 'captured';
  } finally {
    for (const record of [...records].reverse()) {
      await killTree(record.pid, { label: record.label });
      const logPath = path.join(HERE, `${record.label}.log`);
      fs.writeFileSync(logPath, `${record.output.join('\n')}\n`);
      metadata.commands.push({
        version,
        step: `stop-${record.label}`,
        cwd: ROOT,
        command: `killTree(${record.pid}) # only this run's recorded PID and descendants`,
      });
    }
    run.stopped = true;
    writeMetadata();
  }
}

async function stitch() {
  for (const scenario of SCENARIOS) {
    for (const width of [1440, 640]) {
      const name = `${scenario}-${width}x900.png`;
      const args = [
        STITCH,
        path.join(HERE, 'A', name),
        path.join(HERE, 'B', name),
        path.join(HERE, `${scenario}-${width}x900.png`),
        'A 54a38870 baseline - no TeamPlan preview',
        'B 2e5c517a candidate',
      ];
      metadata.commands.push({ step: 'stitch', cwd: ROOT, command: commandText('python3', args) });
      await runChild('python3', args);
    }
  }
}

let runtime;
let aWorktree;
try {
  const actualB = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  if (actualB !== B_COMMIT) throw new Error(`B worktree HEAD 必须精确为 ${B_COMMIT}，实际 ${actualB}`);
  for (const config of Object.values(VERSIONS)) {
    for (const port of [config.appPort, config.servicePort, config.statusWsPort]) {
      if (!await portFree(port)) throw new Error(`端口 ${port} 已占用；不会触碰既有进程`);
    }
  }
  runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-task-211-02-01-ab-'));
  metadata.runtimeDir = runtime;
  aWorktree = path.join(runtime, 'A-worktree');
  const worktreeArgs = ['worktree', 'add', '--detach', aWorktree, A_COMMIT];
  metadata.commands.push({ step: 'create-a-worktree', cwd: ROOT, command: commandText('git', worktreeArgs) });
  execFileSync('git', worktreeArgs, { cwd: ROOT, stdio: 'inherit' });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(aWorktree, 'node_modules'), 'dir');
  const actualA = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: aWorktree, encoding: 'utf8' }).trim();
  if (actualA !== A_COMMIT) throw new Error(`A worktree HEAD 不符：${actualA}`);

  await captureVersion('A', aWorktree, path.join(runtime, 'A'));
  await captureVersion('B', ROOT, path.join(runtime, 'B'));
  await stitch();
  metadata.status = 'captured';
} catch (error) {
  metadata.status = 'failed';
  metadata.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
  console.error(metadata.error);
} finally {
  if (aWorktree && fs.existsSync(aWorktree)) {
    const args = ['worktree', 'remove', '--force', aWorktree];
    metadata.commands.push({ step: 'remove-a-worktree', cwd: ROOT, command: commandText('git', args) });
    try {
      execFileSync('git', args, { cwd: ROOT, stdio: 'inherit' });
      metadata.aWorktreeRemoved = true;
    } catch (error) {
      metadata.aWorktreeRemoved = false;
      metadata.cleanupError = error instanceof Error ? error.message : String(error);
      process.exitCode = 1;
    }
  }
  if (runtime && fs.existsSync(runtime)) {
    fs.rmSync(runtime, { recursive: true, force: true });
    metadata.runtimeRemoved = true;
  }
  metadata.completedAt = new Date().toISOString();
  writeMetadata();
}
