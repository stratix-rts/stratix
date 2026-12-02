#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { findPrivateRegistryUrls } from './check-lockfile.mjs';
import { runtimePaths } from './runtime-paths.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const strict = process.argv.includes('--strict');
const results = [];
const record = (level, name, detail) => results.push({ level, name, detail });
const pass = (name, detail = '') => record('pass', name, detail);
const warn = (name, detail) => record('warn', name, detail);
const fail = (name, detail) => record('fail', name, detail);

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (nodeMajor === 23 && nodeMinor >= 11) pass('Node.js', process.version);
else fail('Node.js', `${process.version}; install Node 23.11+ (nvm use or mise install)`);

const npm = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['--version'], { encoding: 'utf8' });
if (npm.status === 0) {
  const [major, minor] = npm.stdout.trim().split('.').map(Number);
  if (major === 10 && minor >= 9) pass('npm', npm.stdout.trim());
  else fail('npm', `${npm.stdout.trim()}; npm 10.9+ is required`);
} else fail('npm', 'npm is not available on PATH');

for (const file of ['package.json', 'package-lock.json', 'index.html', 'src/stratix-gateway/index.ts', 'vendor/pixelfx/src/core/index.js']) {
  if (fs.existsSync(path.join(root, file))) pass('Required file', file);
  else fail('Required file', `${file} is missing`);
}

for (const dependency of ['express', 'sql.js', 'vite', 'tsx', 'electron']) {
  try {
    require.resolve(dependency, { paths: [root] });
    pass('Dependency', dependency);
  } catch {
    fail('Dependency', `${dependency} is missing; run npm ci`);
  }
}

const registryProblems = findPrivateRegistryUrls();
if (registryProblems.length === 0) pass('Lockfile registry', 'public npm URLs only');
else fail('Lockfile registry', `${registryProblems.length} private/non-public URL(s); run npm run check:lockfile`);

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
