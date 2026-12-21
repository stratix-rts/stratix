'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const label = process.argv[2] || 'baseline';
const outDir = path.join(__dirname, label);
const stateDir = path.join(root, 'tmp', 'memory-profile-task53', label);
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(stateDir, { recursive: true });
const log = fs.createWriteStream(path.join(outDir, 'gateway.log'));
const child = spawn(process.execPath, [
  '--require', path.join(__dirname, 'profile-preload.cjs'),
  path.join(root, 'dist/stratix-gateway/index.js'),
], {
  cwd: root,
  env: {
    ...process.env,
    PORT: '17724',
    WS_PORT: '17725',
    BIND_ADDRESS: '127.0.0.1',
    STRATIX_DATA_DIR: path.join(stateDir, 'data'),
    STRATIX_LOG_DIR: path.join(stateDir, 'logs'),
    XDG_STATE_HOME: path.join(stateDir, 'xdg-state'),
    XDG_CACHE_HOME: path.join(stateDir, 'cache'),
    XDG_CONFIG_HOME: path.join(stateDir, 'config'),
    STRATIX_MEMORY_PROFILE_OUT: outDir,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.pipe(log);
child.stderr.pipe(log);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function healthy() {
  try { return (await fetch('http://127.0.0.1:17724/api/health', { signal: AbortSignal.timeout(1000) })).ok; }
  catch { return false; }
}
async function main() {
  const deadline = Date.now() + 60000;
  while (!(await healthy())) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('gateway did not become healthy');
    await sleep(200);
  }
  await sleep(10000);
  for (const name of ['status', 'smaps_rollup', 'smaps', 'maps']) {
    try { fs.writeFileSync(path.join(outDir, `proc-${name}.txt`), fs.readFileSync(`/proc/${child.pid}/${name}`)); } catch { /* restricted procfs */ }
  }
  child.kill('SIGUSR2');
  while (!fs.existsSync(path.join(outDir, 'profile-complete.json'))) {
    if (Date.now() > deadline + 60000 || child.exitCode !== null) throw new Error('heap capture did not finish');
    await sleep(250);
  }
  const complete = JSON.parse(fs.readFileSync(path.join(outDir, 'profile-complete.json'), 'utf8'));
  if (!complete.ok) throw new Error(complete.error);
  if (!(await healthy())) throw new Error('gateway unhealthy after heap capture');
  console.log(`PROFILE OK node=${process.version} pid=${child.pid} out=${path.relative(root, outDir)}`);
}
main().then(async () => {
  child.kill('SIGTERM');
  await sleep(1000);
  if (child.exitCode === null) child.kill('SIGKILL');
  log.end();
}).catch(async (error) => {
  console.error(error);
  child.kill('SIGKILL');
  log.end();
  process.exitCode = 1;
});
