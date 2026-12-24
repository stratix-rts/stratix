#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { findPrivateRegistryUrls } from './check-lockfile.mjs';
import { readEnginesRange, versionSatisfies } from './lib/engines-range.mjs';
import { runtimePaths } from './runtime-paths.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.argv.includes('--strict');
// 打包安装态（npm i -g <tgz> 出来的布局）：没有 src/ 源码树，必查面换成「可运行面」。
// why：包按 files 白名单不含 src/ 与 vendor/（发包合同），源码仓口径的必查文件在装出来的
// 包里必然缺失；doctor 的职责是「这个安装能不能跑」，不是「是不是完整源码仓」。
const packagedInstall = !fs.existsSync(path.join(root, 'src'));
const results = [];
const record = (level, name, detail) => results.push({ level, name, detail });
const pass = (name, detail = '') => record('pass', name, detail);
const warn = (name, detail) => record('warn', name, detail);
const fail = (name, detail) => record('fail', name, detail);

// node / npm 版本对账（@since task_1798115759948_49）：**口径 = 根 package.json 的 engines**。
// why 不再硬编版本号：engines 是发布面声明的事实源（issue #225：node 22 用户被挡在门外），
//   自检脚本若另抄一份阈值，改 engines 时必有一边漂移 ⇒ 自检说「绿」而 npm 装不上。
//   比较器与起服务门⓪同源（scripts/lib/engines-range.mjs）。
const nodeRange = readEnginesRange(root, 'node');
if (!nodeRange) {
  fail('Node.js', '根 package.json 没有 engines.node（或读不动）：无法对账');
} else if (versionSatisfies(process.version, nodeRange)) {
  pass('Node.js', `${process.version} ✓ engines.node（${nodeRange}）`);
} else {
  fail('Node.js', `${process.version} 不满足 engines.node（${nodeRange}）；装一个满足该范围的 node（nvm use / mise install）`);
}

const npmRange = readEnginesRange(root, 'npm');
const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version'], { encoding: 'utf8' });
if (npm.status !== 0) {
  fail('npm', 'npm is not available on PATH');
} else if (!npmRange) {
  fail('npm', '根 package.json 没有 engines.npm（或读不动）：无法对账');
} else if (versionSatisfies(npm.stdout.trim(), npmRange)) {
  pass('npm', `${npm.stdout.trim()} ✓ engines.npm（${npmRange}）`);
} else {
  fail('npm', `${npm.stdout.trim()} 不满足 engines.npm（${npmRange}）`);
}

const requiredFiles = packagedInstall
  ? ['package.json', 'index.html', 'dist/stratix-gateway/index.js']
  : ['package.json', 'package-lock.json', 'index.html', 'src/stratix-gateway/index.ts', 'vendor/pixelfx/src/core/index.js'];
for (const file of requiredFiles) {
  if (fs.existsSync(path.join(root, file))) pass('Required file', file);
  else fail('Required file', `${file} is missing`);
}

const requiredDependencies = packagedInstall
  ? ['express', 'sql.js']
  : ['express', 'sql.js', 'vite', 'tsx', 'electron'];
// why 打包态不查 vite/tsx/electron：全局安装只装 dependencies，构建期工具（devDependencies）
// 不随装 —— 服务运行面不需要它们（能起服务就是证据），查了就是拿构建口径误报运行态。
for (const dependency of requiredDependencies) {
  try {
    require.resolve(dependency, { paths: [root] });
    pass('Dependency', dependency);
  } catch {
    fail('Dependency', `${dependency} is missing; run npm ci`);
  }
}

if (!fs.existsSync(path.join(root, 'package-lock.json'))) {
  warn('Lockfile registry', 'packaged install: lockfile is not shipped in the tarball');
} else {
  const registryProblems = findPrivateRegistryUrls();
  if (registryProblems.length === 0) pass('Lockfile registry', 'public npm URLs only');
  else fail('Lockfile registry', `${registryProblems.length} private/non-public URL(s); run npm run check:lockfile`);
}

const templateIndex = path.join(root, 'src/stratix-data/agency-agents.json');
let templateCount = 0;
try { templateCount = JSON.parse(fs.readFileSync(templateIndex, 'utf8')).totalAgents ?? 0; } catch { /* handled below */ }
if (templateCount > 0) pass('Optional agent templates', `${templateCount} templates`);
else warn('Optional agent templates', 'none installed; the app works without them. See DEV.md for the optional vendor source.');

const agents = ['claude', 'codex', 'opencode', 'kimi', 'openclaw'];
const availableAgents = agents.filter((agent) => spawnSync(process.platform === 'win32' ? 'where' : 'which', [agent], { stdio: 'ignore' }).status === 0);
if (availableAgents.length > 0) pass('Optional agent CLIs', availableAgents.join(', '));
else warn('Optional agent CLIs', 'none found; use npm run demo for a credential-free local demonstration');

const docker = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['docker'], { stdio: 'ignore' });
if (docker.status === 0) pass('Optional Docker CLI', 'installed (doctor does not require a running daemon)');
else warn('Optional Docker CLI', 'not found; source-based development is unaffected');

async function portFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}
for (const port of [7523, 7524, 7525, 9222]) {
  if (await portFree(port)) pass('Port', `${port} is available`);
  else warn('Port', `${port} is occupied; inspect with npm run dev:ports (nothing is killed automatically)`);
}

const paths = runtimePaths(process.env, root);
pass('Data directory', paths.dataDir);
pass('Cache directory', paths.cacheDir);
pass('Log directory', paths.logDir);

for (const result of results) {
  const icon = result.level === 'pass' ? '✓' : result.level === 'warn' ? '!' : '✗';
  console.log(`${icon} ${result.name}: ${result.detail}`);
}
const failures = results.filter((item) => item.level === 'fail' || (strict && item.level === 'warn'));
console.log(`\n${results.length - failures.length} checks passed; ${failures.length} problem(s)${strict ? ' (strict mode)' : ''}.`);
if (failures.length > 0) process.exitCode = 1;
