'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../../..');
const cases = ['bare', 'express', 'sqljs', 'express-sqljs'];
function source(mode) {
  return `
const mode = ${JSON.stringify(mode)};
async function load() {
  if (mode.includes('express')) { const express = require('express'); global.app = express(); }
  if (mode.includes('sqljs')) {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs({ locateFile: (file) => file.endsWith('.wasm') ? require.resolve('sql.js/dist/' + file) : file });
    global.db = new SQL.Database();
  }
}
load().then(() => {
  global.gc();
  console.log('READY');
  setTimeout(() => { global.gc(); console.log('METRICS ' + JSON.stringify(process.memoryUsage())); }, 2000);
}).catch((error) => { console.error(error); process.exit(1); });
setInterval(() => {}, 1000);
`;
}
function run(mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--expose-gc', '-e', source(mode)], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${mode} timeout`)); }, 20000);
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (!stdout.includes('METRICS ')) return;
      clearTimeout(timer);
      const metrics = JSON.parse(stdout.match(/METRICS (\{[^\n]+\})/)[1]);
      const status = fs.readFileSync(`/proc/${child.pid}/status`, 'utf8');
      const rollup = fs.readFileSync(`/proc/${child.pid}/smaps_rollup`, 'utf8');
      const value = (text, key) => Number(text.match(new RegExp(`^${key}:\\s*(\\d+)`, 'm'))?.[1] ?? 0);
      child.kill('SIGTERM');
      resolve({
        mode,
        node: process.version,
        vmRssKb: value(status, 'VmRSS'),
        rssKb: value(rollup, 'Rss'),
        pssKb: value(rollup, 'Pss'),
        rssAnonKb: value(status, 'RssAnon'),
        rssFileKb: value(status, 'RssFile'),
        memoryUsage: metrics,
      });
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code && !stdout.includes('METRICS ')) { clearTimeout(timer); reject(new Error(`${mode} exit=${code}: ${stderr}`)); }
    });
  });
}
(async () => {
  const results = [];
  for (const mode of cases) {
    const result = await run(mode);
    results.push(result);
    console.log(`${mode}: RSS=${(result.rssKb / 1024).toFixed(1)} MiB heapUsed=${(result.memoryUsage.heapUsed / 1048576).toFixed(1)} MiB external=${(result.memoryUsage.external / 1048576).toFixed(1)} MiB`);
  }
  fs.writeFileSync(path.join(__dirname, 'runtime-floors.json'), `${JSON.stringify(results, null, 2)}\n`);
})().catch((error) => { console.error(error); process.exitCode = 1; });
