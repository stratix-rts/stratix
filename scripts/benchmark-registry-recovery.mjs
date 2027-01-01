#!/usr/bin/env node
/**
 * 文件职责：**registry 72MiB 恢复基准**（独立 Node 进程对照 · R5）
 *
 * what：拿一个**真实约 72MiB 的 registry.json**，在**三个互相独立的 Node 子进程**里各跑一条恢复路径，
 *   输出机器可读对照数字（byte 数 / 墙钟 / RSS / 堆 / 恢复事实摘要）：
 *   (1) old-full-parse        —— 旧口径：整档 readFile + JSON.parse + assemble；
 *   (2) new-bounded-full-scan —— 新口径：**真实 createTaskService 缺省恢复链**（不复制 scanner）+ 真实名册；
 *   (3) new-missing-target    —— 同 (2)，但名册目标**不在**登记处 ⇒ 恢复表必须为空。
 *
 * why 独立子进程：三种口径的**峰值内存与墙钟**只有在互不影响的进程里才可比（同一进程连测，上一模式
 *   的堆残留会污染下一模式）。故每模式一个子进程，父进程只做编排与判定。
 *
 * why (2) 必须穿真实服务：readExtraRepoDeliveryFactsFromRegistry 是**模块私有**函数，外部拿不到；复刻
 *   一份 scanner 就是在测「副本」而不是测「生产口径」。故 (2) 走 createTaskService 的缺省恢复链
 *   （**不注入** extraRepoDeliveryFacts 端口 ⇒ 落回默认读口），并用真实观测口
 *   onExtraRepoDeliveryFactsRecovered 取回恢复事实。
 *
 * why (3) 要 bytesRead == 全长：base 版本为保住「重复 taskId / 目标后损坏 JSON」与旧 JSON.parse 逐字
 *   一致，**取消了目标早停** ⇒ 找不到目标也必须读到文件尾。(3) 就是这条不变量的证据（空表 + 读满全长）。
 *
 * 判定口径（**只**看这三样，**不设时间/RSS 阈值**）：子进程退出码、两种口径的恢复事实一致、字段完整。
 *   墙钟与 RSS 只作**记录**，不作门禁。
 *
 * 字节口径（**两条路径不同源，故分开测，不相加**）：
 *   - 旧口径 fs.promises.readFile：走 Node 内部实现，**不经** FileHandle.prototype.read ⇒ 探针挂不上；
 *     改测**读出载荷的字节数**（Buffer.byteLength），并与文件大小对账（实测两者相等）。
 *   - 新口径恢复读口：正是 256KiB 分块 handle.read ⇒ 探针挂在 FileHandle.prototype.read 上可数。
 *     探针**在模块 import 之后**才装 ⇒ 计数里不含 tsx 编译源码的读。
 *
 * 内存口径：maxRSS 取子进程 resourceUsage 的进程级高点；heapUsed 是操作结束时的真实快照。
 *   interval 只能给出 sampledPeak（采样高点，不保证捕获瞬时峰值）：旧口径的 JSON.parse 是**同步**的，
 *   会阻塞事件循环 ⇒ 旧口径另在 parse 之后立刻取 heapAfterParse，避免只留 GC 后低值。
 *
 * 用法：
 *   node scripts/benchmark-registry-recovery.mjs [--json] [--output-dir <dir>]
 *   --json        stdout 输出机器可读 JSON（诊断信息一律走 stderr）。
 *   --output-dir  临时目录（缺省 /tmp/stratix-registry-recovery-benchmark）—— 夹具落在
 *                 <dir>/data/task-workspaces/registry.json（真实恢复读口的读口路径），不进 git；
 *                 临时大文件**留**在 /tmp 供父复核。
 *
 * 夹具：确定性生成（固定 LCG 种子）⇒ 重复运行**复用**同一份（按 sha256 校验）或**确定性重建**。
 *   目标条目**放在文件尾**（扫描必须读满全程才命中）⇒ 天然证明「无早停」；目标条目内含
 *   **跨块 Unicode**（3 字节字符被 256KiB 块边界劈开）与**跨块转义**（反斜杠落在块尾）。
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const DEFAULT_OUTPUT_DIR = '/tmp/stratix-registry-recovery-benchmark';

/** 目标总字节数（72MiB —— 本单基准规模；STRATIX_BENCH_FIXTURE_BYTES 可缩小，仅供冒烟）。 */
const TARGET_TOTAL_BYTES = Number(process.env.STRATIX_BENCH_FIXTURE_BYTES ?? 72 * 1024 * 1024);
/** 真实恢复读口的分块大小（与 task-service 的 REGISTRY_SCAN_CHUNK_BYTES 同值）。 */
const CHUNK_BYTES = 256 * 1024;
/** filler 条目数（条目短、payload 长 ⇒ 走量不涨条目数）。 */
const FILLER_COUNT = 256;
/** 目标条目里跨块 Unicode 路径的字符数（每个 3 字节）。 */
const SNOW_COUNT = 120_000;
/** 目标条目里跨块转义路径的转义序列数（每个 2 字节：反斜杠 + n）。 */
const ESCAPE_COUNT = 120_000;
/** 名册目标 (1)(2) 用（登记处里有）。 */
const TARGET_TASK_ID = 'task-registry-bench-target-01';
/** 名册目标 (3) 用（登记处里**没有**）。 */
const MISSING_TASK_ID = 'task-registry-bench-missing-02';
const MISSION_ID = 'mission-registry-bench-72mib';
const MODES = ['old-full-parse', 'new-bounded-full-scan', 'new-missing-target'];
/** 夹具版本号（生成口径变了就 +1 ⇒ 旧缓存自动重建）。 */
const FIXTURE_VERSION = 4;
/** 子进程超时（毫秒）—— 逐字符扫 72MiB 是重活，给足但有界。 */
const CHILD_TIMEOUT_MS = 900_000;

const log = (...parts) => { console.error(...parts); };

/* ── 参数 ─────────────────────────────────────────────────────────────────── */

function requireString(argv, index, flag) {
  const value = argv[index];
  if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) {
    throw new Error(flag + ' 缺参数');
  }
  return value;
}

function parseArgs(argv) {
  const out = { json: false, outputDir: DEFAULT_OUTPUT_DIR, worker: null, dataDir: null, targetId: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') out.json = true;
    else if (arg === '--output-dir') out.outputDir = path.resolve(requireString(argv, ++index, '--output-dir'));
    else if (arg === '--worker') out.worker = requireString(argv, ++index, '--worker');
    else if (arg === '--data-dir') out.dataDir = path.resolve(requireString(argv, ++index, '--data-dir'));
    else if (arg === '--target-id') out.targetId = requireString(argv, ++index, '--target-id');
    else throw new Error('未知参数：' + arg);
  }
  // worker 模式名同时进 out.mode：runWorker 靠它分派口径（原先只有 out.worker ⇒ 分派恒假 ⇒
  //   三个模式实际跑的都是新口径，「旧 vs 新事实一致」那条判定会空转）。
  out.mode = out.worker;
  return out;
}

/* ── 夹具（确定性生成） ───────────────────────────────────────────────────── */

/** 安全字母表：不含引号/反斜杠 ⇒ payload 可直接进 JSON 字符串。 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,;:-_=+*&^%$#@!~()*[]{}<>?/|' + String.fromCharCode(39);

/** 确定性 LCG 填充（固定种子 ⇒ 每次重建字节一致）。 */
function fillDeterministic(buffer, seed) {
  let state = seed >>> 0;
  for (let index = 0; index < buffer.length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    buffer[index] = ALPHABET.charCodeAt(state % ALPHABET.length);
  }
  return buffer;
}

const FIXTURE_HEAD = '{"tasks":[';
const FIXTURE_TAIL = ']}';

function fillerEntryPrefix(index) {
  return Buffer.from('{"taskId":"filler-' + String(index).padStart(3, '0') + '","payload":"', 'utf8');
}
const FILLER_ENTRY_SUFFIX = Buffer.from('"}', 'utf8');

/**
 * 目标条目文本（含两条超长路径）：
 *   - src/ + 雪×N       ⇒ 多字节字符，**跨块**时被块边界劈开（UTF-8 解码跨块拼接）；
 *   - src/ + (\n)×N     ⇒ JSON 转义序列，**跨块**时反斜杠落在块尾、下一块续上。
 * 目标条目**放文件尾** ⇒ 扫描必须读满全程才命中它（本身即「无早停」的证据）。
 */
function buildTargetText() {
  const snow = '雪'.repeat(SNOW_COUNT);
  const escapes = '\\n'.repeat(ESCAPE_COUNT);
  return '{"taskId":"' + TARGET_TASK_ID + '","deliveryAudit":{"extraRwChanges":[{"repo":"/tmp/stratix-registry-recovery-benchmark/extra-repo",'
    + '"headCommitFrom":"aaaaaaa1","headCommitTo":"bbbbbbb2",'
    + '"committedPaths":["src/' + snow + '.ts","src/' + escapes + '.ts","src/quote\\".ts"],'
    + '"dirtyPaths":[],"known":true,"attributable":true}]}}';
}

/** 块边界（真实读口从 0 顺序读 ⇒ 边界即 CHUNK_BYTES 的倍数）。 */
function chunkBoundaries(limit) {
  const out = [];
  for (let boundary = CHUNK_BYTES; boundary < limit + CHUNK_BYTES; boundary += CHUNK_BYTES) out.push(boundary);
  return out;
}

/**
 * 评估某个对齐偏移下，跨块 Unicode / 跨块转义是否真的各有一例：
 *   - Unicode 跨块：某块边界落在一个 3 字节字符**内部**；
 *   - 转义跨块：某块边界**紧跟**一个反斜杠之后（反斜杠在块尾、转义字符在下一块）。
 */
function evaluateAlignment(boundaries, snowStart, escapeStart) {
  let unicodeSplit = false;
  for (const boundary of boundaries) {
    if (boundary > snowStart && boundary < snowStart + 3 * SNOW_COUNT && ((boundary - snowStart) % 3) !== 0) {
      unicodeSplit = true;
      break;
    }
  }
  let escapeSplit = false;
  for (const boundary of boundaries) {
    const at = boundary - 1;
    if (at >= escapeStart && at < escapeStart + 2 * ESCAPE_COUNT && ((at - escapeStart) % 2) === 0) {
      escapeSplit = true;
      break;
    }
  }
  return { unicodeSplit, escapeSplit };
}

async function buildFixture(outputDir) {
  const dataDir = path.join(outputDir, 'data');
  const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
  const manifestPath = path.join(outputDir, 'fixture-manifest.json');

  // (1) 复用：清单在 + 文件在 + 版本对 + sha256 对得上 ⇒ 直接复用（省一次 72MiB 生成）。
  if (fs.existsSync(manifestPath) && fs.existsSync(registryPath)) {
    try {
      const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8'));
      const stat = await fsp.stat(registryPath);
      if (manifest.fixtureVersion === FIXTURE_VERSION && manifest.bytes === stat.size) {
        const digest = await sha256File(registryPath);
        if (digest === manifest.sha256) {
          log('[benchmark] 复用夹具：' + registryPath + '（' + stat.size + ' 字节）');
          return { registryPath, dataDir, bytes: stat.size, sha256: digest, reused: true, crossChunk: manifest.crossChunk };
        }
      }
    } catch (error) {
      log('[benchmark] 复用校验失败（重建）：' + describe(error));
    }
  }

  // (2) 确定性重建。
  const targetText = buildTargetText();
  const targetBytes = Buffer.from(targetText, 'utf8');
  const snowWithin = targetBytes.indexOf(Buffer.from('雪', 'utf8'));
  const escapeWithin = targetBytes.indexOf(Buffer.from('\\n', 'utf8'));
  const prefixLength = fillerEntryPrefix(0).length;
  const perEntryFixed = prefixLength + FILLER_ENTRY_SUFFIX.length + 1; // 逗号也算一份
  const fixedBytes = FIXTURE_HEAD.length + FIXTURE_TAIL.length + FILLER_COUNT * perEntryFixed + targetBytes.length;
  const blobLength = Math.max(1024, Math.floor((TARGET_TOTAL_BYTES - fixedBytes) / FILLER_COUNT));
  const baseBeforeTarget = FIXTURE_HEAD.length + FILLER_COUNT * (prefixLength + FILLER_ENTRY_SUFFIX.length + 1)
    + FILLER_COUNT * blobLength;

  // 对齐：找一个 delta，让「跨块 Unicode」与「跨块转义」**同时**成立。
  const boundaries = chunkBoundaries(TARGET_TOTAL_BYTES);
  let delta = 0;
  let alignment = evaluateAlignment(boundaries, baseBeforeTarget + snowWithin, baseBeforeTarget + escapeWithin);
  for (let candidate = 1; candidate < 4096 && !(alignment.unicodeSplit && alignment.escapeSplit); candidate += 1) {
    delta = candidate;
    alignment = evaluateAlignment(boundaries, baseBeforeTarget + delta + snowWithin, baseBeforeTarget + delta + escapeWithin);
  }

  await fsp.mkdir(path.dirname(registryPath), { recursive: true });
  const stream = fs.createWriteStream(registryPath);
  const write = (chunk) => new Promise((resolve, reject) => {
    stream.write(chunk, (error) => { if (error) reject(error); else resolve(); });
  });
  await write(Buffer.from(FIXTURE_HEAD, 'utf8'));
  for (let index = 0; index < FILLER_COUNT; index += 1) {
    const isLast = index === FILLER_COUNT - 1;
    const length = isLast ? blobLength + delta : blobLength;
    await write(fillerEntryPrefix(index));
    await write(fillDeterministic(Buffer.allocUnsafe(length), 0x51a7e123 + index));
    await write(FILLER_ENTRY_SUFFIX);
    await write(Buffer.from(','));
  }
  await write(targetBytes);
  await write(Buffer.from(FIXTURE_TAIL, 'utf8'));
  await new Promise((resolve, reject) => { stream.end((error) => { if (error) reject(error); else resolve(); }); });

  const stat = await fsp.stat(registryPath);
  const digest = await sha256File(registryPath);
  const crossChunk = { unicodeSplit: alignment.unicodeSplit, escapeSplit: alignment.escapeSplit };
  await fsp.writeFile(manifestPath, JSON.stringify({
    fixtureVersion: FIXTURE_VERSION,
    bytes: stat.size,
    sha256: digest,
    targetTaskId: TARGET_TASK_ID,
    missingTaskId: MISSING_TASK_ID,
    crossChunk,
    alignmentDelta: delta,
  }, null, 2), 'utf8');
  log('[benchmark] 夹具已重建：' + registryPath + '（' + stat.size + ' 字节，跨块 Unicode=' + crossChunk.unicodeSplit
    + '，跨块转义=' + crossChunk.escapeSplit + '）');
  return { registryPath, dataDir, bytes: stat.size, sha256: digest, reused: false, crossChunk };
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest('hex');
}

function describe(error) {
  return error instanceof Error ? error.name + ': ' + error.message : String(error);
}

/* ── 恢复事实规范化（两种口径可比） ───────────────────────────────────────── */

function digestOf(text) {
  return createHash('sha256').update(text).digest('hex');
}

function normalizeFacts(facts) {
  if (facts === null || facts === undefined) {
    return { missions: 0, deliveries: 0, summary: 'null', sha256: digestOf('null') };
  }
  const missionIds = [...facts.keys()].sort();
  const canonical = missionIds.map((missionId) => ({
    missionId,
    deliveries: [...facts.get(missionId)].map((delivery) => ({
      taskId: delivery.taskId,
      repo: delivery.repo,
      headCommitFrom: delivery.headCommitFrom,
      headCommitTo: delivery.headCommitTo,
      known: delivery.known,
      attributable: delivery.attributable,
      committedPathsCount: delivery.committedPaths.length,
      committedPathsSha256: digestOf(JSON.stringify(delivery.committedPaths)),
    })).sort((left, right) => (left.taskId < right.taskId ? -1 : left.taskId > right.taskId ? 1 : 0)),
  }));
  const summary = JSON.stringify(canonical);
  return {
    missions: canonical.length,
    deliveries: canonical.reduce((total, item) => total + item.deliveries.length, 0),
    summary,
    sha256: digestOf(summary),
  };
}

/* ── 内存采样 ─────────────────────────────────────────────────────────────── */

function snapshotMemory() {
  const usage = process.memoryUsage();
  return {
    heapUsedMiB: usage.heapUsed / (1024 * 1024),
    heapTotalMiB: usage.heapTotal / (1024 * 1024),
    rssMiB: usage.rss / (1024 * 1024),
    // maxRSS 是**进程级高点**（含导入期基线）⇒ 必须与基线一并给出才能归因到本次恢复。
    maxRssMiB: process.resourceUsage().maxRSS / 1024,
  };
}

/**
 * 操作期间的内存采样器：只报告 sampledPeak（定时采样高点），不冒充严格峰值。
 *   旧口径的 JSON.parse 是**同步**的 ⇒ 采样器看不见它（事件循环被占住），故旧口径另在 parse 之后
 *   立刻取一次 heapAfterParse。
 * 基线取在**操作开始前**（导入已完成）⇒ 峰值与基线之差才是本次恢复的增量。
 */
function startMemorySampler(intervalMs = 10) {
  const baseline = snapshotMemory();
  const peak = { heapUsedMiB: baseline.heapUsedMiB, rssMiB: baseline.rssMiB };
  const timer = setInterval(() => {
    const usage = process.memoryUsage();
    const heap = usage.heapUsed / (1024 * 1024);
    const rss = usage.rss / (1024 * 1024);
    if (heap > peak.heapUsedMiB) peak.heapUsedMiB = heap;
    if (rss > peak.rssMiB) peak.rssMiB = rss;
  }, intervalMs);
  timer.unref?.();
  return {
    baseline,
    stop: () => {
      clearInterval(timer);
      const final = snapshotMemory();
      return {
        heapUsedMiB: final.heapUsedMiB,
        heapTotalMiB: final.heapTotalMiB,
        rssMiB: final.rssMiB,
        maxRssMiB: final.maxRssMiB,
        sampledPeakHeapUsedMiB: peak.heapUsedMiB,
        sampledPeakRssMiB: peak.rssMiB,
        sampledHeapDeltaMiB: peak.heapUsedMiB - baseline.heapUsedMiB,
        sampledRssDeltaMiB: peak.rssMiB - baseline.rssMiB,
        baselineHeapUsedMiB: baseline.heapUsedMiB,
        baselineRssMiB: baseline.rssMiB,
        baselineMaxRssMiB: baseline.maxRssMiB,
      };
    },
  };
}

/* ── worker（旧口径 / 新口径） ─────────────────────────────────────────────── */

async function runOldFullParse(options) {
  const registryPath = path.join(options.dataDir, 'task-workspaces', 'registry.json');
  const require = createRequire(import.meta.url);
  const fspCjs = require('node:fs/promises');
  const { assembleExtraRepoDeliveryFacts } = await import(
    path.join(REPO_ROOT, 'src/app/services/task-service.ts')
  );

  const roster = new Map([[options.targetId, MISSION_ID]]);
  // 基线取在**操作开始前**（导入已完成）⇒ 峰值与基线之差才是本次恢复的增量。
  const sampler = startMemorySampler();
  const started = performance.now();
  const raw = await fspCjs.readFile(registryPath, 'utf8');
  const readDone = performance.now();
  const registry = JSON.parse(raw);
  const parseDone = performance.now();
  // parse 后即时取堆：整档 parse 出来的整棵树还在堆上，避免事后 GC 只留几十 MiB。
  const heapAfterParse = process.memoryUsage().heapUsed / (1024 * 1024);
  const tasks = Array.isArray(registry.tasks) ? registry.tasks : [];
  const entries = tasks
    .filter((item) => typeof item?.taskId === 'string')
    .map((item) => ({ taskId: item.taskId, deliveryAudit: item.deliveryAudit }));
  const facts = assembleExtraRepoDeliveryFacts(entries, roster);
  const finished = performance.now();
  const memory = sampler.stop();
  const fileBytes = (await fsp.stat(registryPath)).size;
  const bytesRead = Buffer.byteLength(raw, 'utf8');
  return {
    mode: 'old-full-parse',
    fileBytes,
    // 旧口径字节口径 = 整档 readFile **读出载荷**的字节数（fs.promises.readFile 走 Node 内部实现，
    //   不经 FileHandle.prototype.read ⇒ 探针挂不上；用载荷字节数等价实测，并与 fileBytes 对账）。
    bytesRead,
    bytesReadSource: 'fs-readFile-payload-bytes',
    readCount: 1,
    wallMs: finished - started,
    ioWallMs: readDone - started,
    parseMs: parseDone - readDone,
    heapAfterParseMiB: heapAfterParse,
    ...memory,
    facts: normalizeFacts(facts),
    nodeVersion: process.version,
    platform: process.platform + '-' + process.arch,
  };
}

async function runNewBoundedFullScan(options) {
  const registryPath = path.join(options.dataDir, 'task-workspaces', 'registry.json');
  const { createTaskService } = await import(path.join(REPO_ROOT, 'src/app/services/task-service.ts'));
  const { createStore } = await import(path.join(REPO_ROOT, 'src/core/store.ts'));
  const { createTaskManager } = await import(path.join(REPO_ROOT, 'src/core/task/index.ts'));

  // 探针**在 import 之后**才装 ⇒ 计数里只有恢复读口的读（不含 tsx 编译源码的读）。
  const probe = await installFsProbe();

  const rosterTasks = [{ id: options.targetId, missionId: MISSION_ID }];
  const taskManager = createTaskManager({ store: createStore() });

  let resolveRecovered;
  const recovered = new Promise((resolve) => { resolveRecovered = resolve; });
  const sampler = startMemorySampler();
  const started = performance.now();
  createTaskService({
    getState: () => ({ characters: [], detectedAgents: [], tasks: rosterTasks, units: [], missions: [] }),
    createTransport: () => ({ spawn: async function* spawn() {} }),
    taskManager,
    // 真实观测口：恢复读口把结果交回来（不注入 extraRepoDeliveryFacts ⇒ 落回缺省读口）。
    onExtraRepoDeliveryFactsRecovered: (facts) => resolveRecovered(facts),
  });
  const facts = await recovered;
  const finished = performance.now();
  const memory = sampler.stop();
  return {
    mode: options.mode,
    fileBytes: (await fsp.stat(registryPath)).size,
    // 新口径字节口径 = 恢复读口 256KiB 分块读的**实测**字节（探针挂在 FileHandle.prototype.read）。
    bytesRead: probe.chunkBytes,
    bytesReadSource: 'fs-handle-read-probe',
    readCount: probe.chunkReads,
    wallMs: finished - started,
    ioWallMs: probe.firstReadAt > 0 ? probe.lastReadAt - probe.firstReadAt : 0,
    ...memory,
    facts: normalizeFacts(facts),
    probeAttached: probe.chunkReads > 0,
    nodeVersion: process.version,
    platform: process.platform + '-' + process.arch,
  };
}

/**
 * fs 层窄探针：挂在 **FileHandle.prototype.read** 上 ⇒ 真实恢复读口的 256KiB 分块读可数。
 *   挂在原型上 ⇒ 与「谁 import 了 node:fs/promises、何时建 ESM 命名空间」无关 ⇒ 必定生效。
 */
async function installFsProbe() {
  const require = createRequire(import.meta.url);
  const fspCjs = require('node:fs/promises');
  const state = { chunkReads: 0, chunkBytes: 0, firstReadAt: 0, lastReadAt: 0 };
  const probeHandle = await fspCjs.open(SCRIPT_PATH, 'r');
  const prototype = Object.getPrototypeOf(probeHandle);
  const originalRead = prototype.read;
  prototype.read = function patchedRead(...args) {
    const started = performance.now();
    return originalRead.apply(this, args).then((result) => {
      state.chunkReads += 1;
      state.chunkBytes += result.bytesRead;
      state.lastReadAt = performance.now();
      if (state.firstReadAt === 0) state.firstReadAt = started;
      return result;
    });
  };
  await probeHandle.close();
  return state;
}

async function runWorker(options) {
  const result = options.mode === 'old-full-parse'
    ? await runOldFullParse(options)
    : await runNewBoundedFullScan(options);
  // 回报**实际执行的口径**（父进程据此核对「要哪个跑哪个」，防止分派错位后判定空转）。
  result.actualMode = options.mode === 'old-full-parse' ? 'old-full-parse' : 'new-bounded-full-scan';
  await new Promise((resolve, reject) => {
    process.stdout.write(JSON.stringify(result) + '\n', (error) => { if (error) reject(error); else resolve(); });
  });
  process.exit(0);
}

/* ── 父进程（编排 + 判定） ───────────────────────────────────────────────── */

function spawnChild(mode, dataDir, targetId) {
  const args = ['--import', 'tsx', SCRIPT_PATH, '--worker', mode, '--data-dir', dataDir, '--target-id', targetId];
  const command = ['node', ...args].join(' ');
  const child = spawn(process.execPath, args, {
    cwd: REPO_ROOT,
    env: { ...process.env, STRATIX_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const state = { mode, command, child, stdout: '', stderr: '', exitCode: null, signal: null, timedOut: false };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  const timer = setTimeout(() => {
    state.timedOut = true;
    child.kill('SIGKILL');
  }, CHILD_TIMEOUT_MS);
  const done = new Promise((resolve) => {
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      state.exitCode = code;
      state.signal = signal;
      resolve(state);
    });
  });
  return { state, done };
}

async function runParent(options) {
  const outputDir = options.outputDir;
  await fsp.mkdir(outputDir, { recursive: true });
  const fixture = await buildFixture(outputDir);

  const modes = {};
  for (const mode of MODES) {
    const targetId = mode === 'new-missing-target' ? MISSING_TASK_ID : TARGET_TASK_ID;
    log('[benchmark] 跑模式 ' + mode + ' …');
    const { state, done } = spawnChild(mode, fixture.dataDir, targetId);
    const result = await done;
    if (result.stderr) log('[' + mode + '] ' + result.stderr.trimEnd());
    let parsed = null;
    try {
      const lines = result.stdout.trim().split('\n').filter((line) => line.length > 0);
      parsed = JSON.parse(lines[lines.length - 1] ?? 'null');
    } catch (error) {
      parsed = null;
      log('[' + mode + '] 子进程输出不可解析：' + describe(error));
    }
    modes[mode] = {
      ...(parsed ?? {}),
      mode,
      // actualMode：子进程自报它实际跑了哪条口径（分派错位时与 mode 不符 ⇒ 判定必须红）。
      actualMode: parsed?.actualMode ?? null,
      command: result.command,
      exitCode: result.exitCode,
      signal: result.signal,
      timedOut: result.timedOut,
      nodeVersion: parsed?.nodeVersion ?? process.version,
      platform: parsed?.platform ?? (process.platform + '-' + process.arch),
    };
    if (result.exitCode !== 0) log('[' + mode + '] 子进程退出码 ' + result.exitCode);
  }

  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok, detail }); return ok; };

  // 跨块 Unicode / 跨块转义是「无早停 + 分块拼接正确」的形状证据：夹具对齐搜索若两例同时成立，
  //   这里必须断言（小夹具与全量同样适用）；不成立 ⇒ 红，不假装覆盖。
  check(
    '夹具跨块 Unicode 与跨块转义均成立（块边界证据）',
    Boolean(fixture.crossChunk && fixture.crossChunk.unicodeSplit && fixture.crossChunk.escapeSplit),
    'unicodeSplit=' + String(fixture.crossChunk?.unicodeSplit) + ' escapeSplit=' + String(fixture.crossChunk?.escapeSplit),
  );

  for (const mode of MODES) {
    const record = modes[mode];
    check(mode + ' 子进程退出码为 0', record.exitCode === 0, 'exitCode=' + record.exitCode);
    // 子进程自报口径必须与期望一致：分派错位时（旧 vs 新其实跑了同一条）这条会红。
    const expectedActual = mode === 'old-full-parse' ? 'old-full-parse' : 'new-bounded-full-scan';
    check(
      mode + ' 子进程实际跑的是预期口径',
      record.actualMode === expectedActual,
      'actualMode=' + String(record.actualMode) + ' 期望=' + expectedActual,
    );
    const required = ['fileBytes', 'bytesRead', 'wallMs', 'maxRssMiB', 'heapUsedMiB', 'nodeVersion', 'platform'];
    const missing = required.filter((key) => record[key] === undefined || record[key] === null);
    check(mode + ' 字段完整', missing.length === 0, missing.length === 0 ? '齐备' : '缺 ' + missing.join(','));
  }

  const oldFacts = modes['old-full-parse'].facts;
  const newFacts = modes['new-bounded-full-scan'].facts;
  check(
    '旧整档 parse 与新有界全扫的恢复事实一致',
    Boolean(oldFacts && newFacts && oldFacts.summary === newFacts.summary),
    'old=' + (oldFacts?.sha256 ?? 'n/a') + ' new=' + (newFacts?.sha256 ?? 'n/a'),
  );
  check(
    '新有界全扫确实命中了目标（恢复事实非空）',
    Boolean(newFacts && newFacts.deliveries > 0),
    'deliveries=' + (newFacts?.deliveries ?? 'n/a'),
  );

  const missingMode = modes['new-missing-target'];
  check('目标缺失时恢复表为空', Boolean(missingMode?.facts && missingMode.facts.missions === 0),
    'missions=' + (missingMode?.facts?.missions ?? 'n/a'));
  check(
    '目标缺失时 bytesRead == 文件全长（当前版本无早停）',
    Boolean(missingMode && missingMode.bytesRead === missingMode.fileBytes && missingMode.fileBytes > 0),
    'bytesRead=' + (missingMode?.bytesRead ?? 'n/a') + ' fileBytes=' + (missingMode?.fileBytes ?? 'n/a'),
  );
  check(
    '有界全扫模式 bytesRead == 文件全长（读到文件尾）',
    modes['new-bounded-full-scan'].bytesRead === modes['new-bounded-full-scan'].fileBytes,
    'bytesRead=' + modes['new-bounded-full-scan'].bytesRead + ' fileBytes=' + modes['new-bounded-full-scan'].fileBytes,
  );
  check(
    '旧整档 parse 的 bytesRead == 文件全长',
    modes['old-full-parse'].bytesRead === modes['old-full-parse'].fileBytes,
    'bytesRead=' + modes['old-full-parse'].bytesRead + ' fileBytes=' + modes['old-full-parse'].fileBytes,
  );

  const report = {
    benchmark: 'registry-recovery-72MiB',
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform + '-' + process.arch,
    repoRoot: REPO_ROOT,
    fixture: {
      path: fixture.registryPath,
      bytes: fixture.bytes,
      sha256: fixture.sha256,
      reused: fixture.reused,
      crossChunk: fixture.crossChunk,
      targetTaskId: TARGET_TASK_ID,
      missingTaskId: MISSING_TASK_ID,
    },
    modes,
    checks,
    verdict: checks.every((item) => item.ok) ? 'pass' : 'fail',
  };

  if (options.json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } else {
    log('');
    log('模式对照：');
    for (const mode of MODES) {
      const record = modes[mode];
      log('  ' + mode.padEnd(22) + ' bytesRead=' + record.bytesRead + ' fileBytes=' + record.fileBytes
        + ' wallMs=' + Math.round(record.wallMs ?? 0) + ' maxRssMiB=' + Math.round(record.maxRssMiB ?? 0)
        + ' heapUsedMiB=' + Math.round(record.heapUsedMiB ?? 0) + ' deliveries=' + (record.facts?.deliveries ?? 'n/a'));
    }
    log('');
    for (const item of checks) log('  [' + (item.ok ? 'OK' : 'FAIL') + '] ' + item.name + (item.detail ? ' —— ' + item.detail : ''));
    log('');
    log('裁决：' + report.verdict);
  }
  process.exit(report.verdict === 'pass' ? 0 : 1);
}

/* ── 入口 ─────────────────────────────────────────────────────────────────── */

const options = parseArgs(process.argv.slice(2));
if (options.worker) {
  await runWorker(options);
} else {
  await runParent(options);
}
