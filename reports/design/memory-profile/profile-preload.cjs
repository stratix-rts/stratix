'use strict';

const fs = require('node:fs');
const path = require('node:path');
const v8 = require('node:v8');

const outDir = process.env.STRATIX_MEMORY_PROFILE_OUT;
if (!outDir) throw new Error('STRATIX_MEMORY_PROFILE_OUT is required');
fs.mkdirSync(outDir, { recursive: true });

function read(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function moduleGroup(file) {
  const marker = `${path.sep}node_modules${path.sep}`;
  const at = file.lastIndexOf(marker);
  if (at >= 0) {
    const rest = file.slice(at + marker.length).split(path.sep);
    const name = rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
    return `node_modules/${name}`;
  }
  const normalized = file.split(path.sep).join('/');
  const dist = normalized.lastIndexOf('/dist/');
  if (dist >= 0) return `dist/${normalized.slice(dist + 6).split('/')[0]}`;
  return 'other';
}

function worldStateSummary() {
  for (const file of Object.keys(require.cache)) {
    if (!file.split(path.sep).join('/').endsWith('/dist/core/store.js')) continue;
    try {
      const state = require.cache[file].exports.worldStore.getState();
      const fields = {};
      for (const [key, value] of Object.entries(state)) {
        let serializedBytes = null;
        try { serializedBytes = Buffer.byteLength(JSON.stringify(value) ?? ''); } catch { /* Map etc. */ }
        fields[key] = {
          kind: Array.isArray(value) ? 'array' : value instanceof Map ? 'Map' : typeof value,
          entries: Array.isArray(value) || value instanceof Map ? value.length ?? value.size : null,
          serializedBytes,
        };
      }
      return { fields, serializedBytes: Buffer.byteLength(JSON.stringify(state)) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }
  return null;
}

let capturing = false;
process.on('SIGUSR2', () => {
  if (capturing) return;
  capturing = true;
  const modules = Object.keys(require.cache).filter((file) => !file.endsWith('.node')).sort();
  const groups = {};
  for (const file of modules) {
    const group = moduleGroup(file);
    const bucket = (groups[group] ??= { modules: 0, sourceBytes: 0 });
    bucket.modules += 1;
    try { bucket.sourceBytes += fs.statSync(file).size; } catch { /* deleted during capture */ }
  }
  const metrics = {
    capturedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}/${process.arch}`,
    pid: process.pid,
    execArgv: process.execArgv,
    memoryUsage: process.memoryUsage(),
    heapStatistics: v8.getHeapStatistics(),
    heapSpaceStatistics: v8.getHeapSpaceStatistics(),
    moduleCount: modules.length,
    moduleGroups: groups,
    worldState: worldStateSummary(),
  };
  fs.writeFileSync(path.join(outDir, 'runtime-metrics.json'), `${JSON.stringify(metrics, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'loaded-modules.txt'), `${modules.join('\n')}\n`);
  const output = fs.createWriteStream(path.join(outDir, 'gateway.heapsnapshot'));
  const snapshot = v8.getHeapSnapshot();
  snapshot.pipe(output);
  output.on('finish', () => {
    fs.writeFileSync(path.join(outDir, 'profile-complete.json'), `${JSON.stringify({ ok: true, pid: process.pid, capturedAt: metrics.capturedAt }, null, 2)}\n`);
  });
  output.on('error', (error) => {
    fs.writeFileSync(path.join(outDir, 'profile-complete.json'), `${JSON.stringify({ ok: false, error: error.message }, null, 2)}\n`);
  });
});
