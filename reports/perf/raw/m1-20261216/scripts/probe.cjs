'use strict';
/**
 * 内存归因探针（M1）：以 --require 预加载进被测进程，采集
 *  ① 每个被编译模块的「编译进 V8 的源码字节数」（Module.prototype._compile 拦截）
 *  ② 每 30s 的 RSS / heapTotal / heapUsed / external / arrayBuffers + v8 堆空间明细
 * 输出：${PROBE_OUT}.<pid>.jsonl（时序）+ ${PROBE_OUT}.<pid>.modules.json（模块清单）
 * 零仓库写入（路径全部在 /tmp）。
 */
const fs = require('fs');
const v8 = require('v8');
const Module = require('module');

const base = process.env.PROBE_OUT || '/tmp/m1/probe';
const pid = process.pid;
const jsonl = `${base}.${pid}.jsonl`;
const modsFile = `${base}.${pid}.modules.json`;

const compiled = new Map(); // filename -> 编译进 V8 的源码字节数
const builtins = new Set();

const origCompile = Module.prototype._compile;
Module.prototype._compile = function (content, filename) {
  try {
    if (typeof filename === 'string' && !filename.startsWith('node:')) {
      compiled.set(filename, content.length);
    }
  } catch (e) { /* ignore */ }
  return origCompile.call(this, content, filename);
};

const origLoad = Module._load;
Module._load = function (request) {
  try {
    if (typeof request === 'string' && Module.builtinModules && Module.builtinModules.includes(request)) {
      builtins.add(request);
    }
  } catch (e) { /* ignore */ }
  return origLoad.apply(this, arguments);
};

function v8stats() {
  const s = v8.getHeapStatistics();
  const spaces = {};
  for (const sp of v8.getHeapSpaceStatistics()) spaces[sp.space_name] = sp.space_used_size;
  return {
    total_heap_size: s.total_heap_size,
    used_heap_size: s.used_heap_size,
    total_available_size: s.total_available_size,
    external_memory: s.external_memory,
    spaces,
  };
}

function compiledBytes() {
  let n = 0;
  for (const v of compiled.values()) n += v;
  return n;
}

function sample(label) {
  const mu = process.memoryUsage();
  const rec = {
    label,
    ts: new Date().toISOString(),
    pid,
    uptime_s: Math.round(process.uptime()),
    rss: mu.rss,
    heapTotal: mu.heapTotal,
    heapUsed: mu.heapUsed,
    external: mu.external,
    arrayBuffers: mu.arrayBuffers,
    modulesCompiled: compiled.size,
    compiledBytes: compiledBytes(),
    v8: v8stats(),
  };
  try { fs.appendFileSync(jsonl, JSON.stringify(rec) + '\n'); } catch (e) { /* ignore */ }
}

sample('boot');

const timer = setInterval(() => sample('tick'), 30000);
if (timer.unref) timer.unref();

function dumpModules() {
  const files = [...compiled.entries()].map(([f, b]) => ({ file: f, bytes: b }));
  let bytes = 0;
  for (const f of files) bytes += f.bytes;
  const payload = {
    pid,
    ts: new Date().toISOString(),
    argv: process.argv,
    execArgv: process.execArgv,
    nodeOptions: process.env.NODE_OPTIONS || '',
    moduleCount: files.length,
    compiledBytes: bytes,
    builtins: [...builtins].sort(),
    files,
  };
  try { fs.writeFileSync(modsFile, JSON.stringify(payload, null, 2)); } catch (e) { /* ignore */ }
}
process.on('exit', dumpModules);
