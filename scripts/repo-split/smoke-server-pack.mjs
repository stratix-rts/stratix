#!/usr/bin/env node
/**
 * 服务端 dev 包的隔离安装 + smoke（拆仓 M2 准备①）。
 *
 * 三步：
 *   1. 在**新建的隔离目录**里 `npm install <tarball>`（真安装：npm 解包 + 装依赖 + 建 .bin 软链）；
 *   2. require 烟测：装完之后能 require 核心面（契约面 + gateway 入口模块图）且**不**起服务；
 *   3. 起服务烟测：用装好的 `.bin/stratix-service` 在**独立端口 + 独立 /tmp dataDir** 起服务，
 *      探 `/api/health`，然后杀干净（报告要贴 ps 证据）。
 *
 * 用法：
 *   node scripts/repo-split/smoke-server-pack.mjs --tarball /tmp/m2-pack/xxx.tgz --work-dir /tmp/m2-smoke
 */

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

/**
 * --tarball 入参守卫（task_1797652260041_3）。
 * why：缺参时 `path.resolve('')` 落到 CWD —— CWD 作为目录必然存在，旧 existsSync 检查
 * 恒过，脚本会带着 `file:<CWD>` 继续跑隔离安装及后续步骤（2026-12-19 实测：缺参时
 * 把 CWD 整个打包当依赖装，装包语义含糊、有假通过风险）。三种坏入参（缺参 / 解析后
 * 不存在 / 后缀非 .tgz）都立即 exit 非零，打印一行用法与实际收到的值；正例行为零变化。
 */
const USAGE_LINE = '用法：node scripts/repo-split/smoke-server-pack.mjs --tarball <pack.tgz> [--work-dir <dir>] [--port <n>] [--ws-port <n>] [--data-dir <dir>]';
function tarballGuardReject(reason, received) {
  console.error(`[smoke] ${USAGE_LINE}`);
  console.error(`[smoke] --tarball 参数守卫：${reason}（实际收到：${received}）`);
  process.exit(2);
}

const tarballArg = argValue('--tarball', '');
if (!tarballArg) {
  tarballGuardReject('缺参（--tarball 未提供或值为空）', '(空)');
}
const tarball = path.resolve(tarballArg);
if (!fs.existsSync(tarball)) {
  tarballGuardReject('解析后路径不存在', tarball);
}
if (!tarball.endsWith('.tgz')) {
  tarballGuardReject('后缀非 .tgz', tarball);
}

const workDir = path.resolve(argValue('--work-dir', '/tmp/stratix-server-smoke'));
const port = Number(argValue('--port', '7833'));
const wsPort = Number(argValue('--ws-port', '7834'));
const dataDir = path.resolve(argValue('--data-dir', path.join(workDir, 'data')));

fs.rmSync(workDir, { recursive: true, force: true });
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });

const report = { tarball, workDir, port, wsPort, dataDir, steps: [] };

/* ------------------------------------------------------------------ *
 * 步骤 1：隔离安装
 * ------------------------------------------------------------------ */
fs.writeFileSync(
  path.join(workDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'stratix-server-pack-smoke',
      version: '0.0.0',
      private: true,
      description: '隔离安装烟测用的一次性消费方',
      dependencies: { '@stratix/service': `file:${tarball}` },
    },
    null,
    2,
  )}\n`,
);

console.log(`[smoke] 步骤1：隔离安装 ${tarball} → ${workDir}`);
const install = spawnSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts'], {
  cwd: workDir,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe'],
  timeout: 600_000,
  env: { ...process.env, npm_config_update_notifier: 'false' },
});
report.steps.push({ step: 'install', exitCode: install.status, tail: (install.stdout || install.stderr || '').trim().split('\n').slice(-12).join('\n') });
if (install.status !== 0) {
  console.error(install.stdout);
  console.error(install.stderr);
  console.log(JSON.stringify(report, null, 2));
  process.exit(3);
}
const installedRoot = path.join(workDir, 'node_modules', '@stratix', 'service');
report.installedRoot = installedRoot;
report.binLink = fs.existsSync(path.join(workDir, 'node_modules', '.bin', 'stratix-service'));

/* ------------------------------------------------------------------ *
 * 步骤 2：require 烟测（不起服务）
 * ------------------------------------------------------------------ */
console.log('[smoke] 步骤2：require 核心面（不起服务）');
const requireProbe = spawnSync(
  process.execPath,
  [
    '-e',
    `const path = require('path');
// 关键：STANDALONE_MODE 是「独立模式自动起服务」开关（dist/stratix-gateway/index.js 的
// standalone 分支判它是 'true'）。探针要「只 require 不起服务」⇒ 显式置 'false'
// （顺带压掉宿主环境里可能已有的 STANDALONE_MODE=true：模块被 require 时 module.parent
// 非空，两条判据都为假 ⇒ 不自动起服务）。
process.env.STANDALONE_MODE = 'false';
const svcRoot = ${JSON.stringify(installedRoot)};
const contracts = require(path.join(svcRoot, 'dist/core/types.js'));
const symbols = Object.keys(contracts);
const gateway = require(path.join(svcRoot, 'dist/stratix-gateway/index.js'));
const pkg = require(path.join(svcRoot, 'package.json'));
console.log(JSON.stringify({
  packageName: pkg.name,
  packageVersion: pkg.version,
  contractExports: symbols.length,
  sampleExports: symbols.slice(0, 8),
  gatewayExports: Object.keys(gateway).sort(),
}));
// why 显式 exit：模块加载后进程里可能挂着 watcher/定时器（模块级副作用）⇒ 不 exit 的话
// 事件循环不空转、进程不退出，探针会挂死（第一版实测踩过）。
process.exit(0);`,
  ],
  { cwd: workDir, encoding: 'utf8', timeout: 120_000 },
);
report.steps.push({ step: 'require', exitCode: requireProbe.status, stdout: (requireProbe.stdout || '').trim(), stderr: (requireProbe.stderr || '').trim().slice(0, 800) });
if (requireProbe.status !== 0) {
  console.log(JSON.stringify(report, null, 2));
  process.exit(4);
}

/* ------------------------------------------------------------------ *
 * 步骤 3：起服务烟测（独立端口 + 独立 dataDir）
 * ------------------------------------------------------------------ */
console.log(`[smoke] 步骤3：起装好的服务（PORT=${port} WS_PORT=${wsPort} DATA_DIR=${dataDir}）`);
const binPath = path.join(workDir, 'node_modules', '.bin', 'stratix-service');
const child = spawn(binPath, [], {
  cwd: workDir,
  env: {
    ...process.env,
    PORT: String(port),
    WS_PORT: String(wsPort),
    STRATIX_DATA_DIR: dataDir,
    STRATIX_LOG_DIR: path.join(dataDir, 'logs'),
  },
  detached: true,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serviceLog = '';
child.stdout.on('data', (chunk) => { serviceLog += chunk.toString(); });
child.stderr.on('data', (chunk) => { serviceLog += chunk.toString(); });

function getHealth() {
  return new Promise((resolve) => {
    const request = http.get({ host: '127.0.0.1', port, path: '/api/health', timeout: 2000 }, (response) => {
      let body = '';
      response.on('data', (chunk) => { body += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body }));
    });
    request.on('error', () => resolve(null));
    request.on('timeout', () => { request.destroy(); resolve(null); });
  });
}

let health = null;
const deadline = Date.now() + 90_000;
while (Date.now() < deadline) {
  health = await getHealth();
  if (health) break;
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
report.steps.push({ step: 'serve', health, logTail: serviceLog.trim().split('\n').slice(-15).join('\n') });

/* 杀干净：整组杀（setsid/detached ⇒ 负 pid = 进程组） */
try {
  process.kill(-child.pid, 'SIGTERM');
} catch {
  try { child.kill('SIGTERM'); } catch { /* 已退出 */ }
}
await new Promise((resolve) => setTimeout(resolve, 3000));
let stillRunning = false;
try { process.kill(-child.pid, 0); stillRunning = true; } catch { /* 已退出 */ }
report.steps.push({ step: 'shutdown', stillRunning });

const portCheck = spawnSync('bash', ['-lc', `ss -ltn 2>/dev/null | grep -c ":${port} " || true`], { encoding: 'utf8' });
report.steps.push({ step: 'port-released', listeners: (portCheck.stdout || '').trim() });

console.log(JSON.stringify(report, null, 2));
process.exit(health ? 0 : 5);
