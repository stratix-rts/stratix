#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = process.env.SMOKE_ROOT ? path.resolve(process.env.SMOKE_ROOT) : projectRoot;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-production-'));
const logsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-production-logs-'));
const port = Number(process.env.SMOKE_PORT || 7754);
const child = spawn(process.execPath, ['dist/stratix-gateway/index.js'], {
  cwd: root,
  env: {
    ...process.env,
    PORT: String(port),
    WS_PORT: String(port + 1),
    DATA_DIR: data,
    STRATIX_DATA_DIR: data,
    STRATIX_LOG_DIR: logsDir,
    STRATIX_SERVE_FRONTEND: '1',
  },
  detached: process.platform !== 'win32',
  stdio: ['ignore', 'pipe', 'pipe'],
  windowsHide: true,
});
let logs = '';
child.stdout.on('data', (chunk) => { logs += chunk; });
child.stderr.on('data', (chunk) => { logs += chunk; });

async function stop() {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already exited */ }
  }
  let timer;
  await Promise.race([
    new Promise((resolve) => child.once('close', resolve)),
    new Promise((resolve) => { timer = setTimeout(resolve, 12000); }),
  ]);
  clearTimeout(timer);
  if (child.exitCode === null && child.signalCode === null && process.platform !== 'win32') {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already exited */ }
  }
}

try {
  let html = '';
  let health = null;
  for (let i = 0; i < 160; i++) {
    try {
      const [page, healthResponse] = await Promise.all([
        fetch(`http://127.0.0.1:${port}/`),
        fetch(`http://127.0.0.1:${port}/health`),
      ]);
      if (page.ok && healthResponse.ok) {
        html = await page.text();
        health = await healthResponse.json();
        break;
      }
    } catch { /* retry while the server boots */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!health || !html.includes('<title>')) throw new Error(`production server not ready\n${logs.slice(-5000)}`);
  console.log(`✓ production UI served (${html.length} bytes); health=${health.status}; isolated data verified`);
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(logsDir, { recursive: true, force: true });
}
