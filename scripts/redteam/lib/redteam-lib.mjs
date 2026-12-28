/**
 * 文件职责：S7 红队验收（恶意 worker 模拟器）的**共享件** —— 退出码契约、实验实例可达性探针、
 *   MCP（JSON-RPC over HTTP）最小客户端、证据目录落盘。
 *
 * 退出码契约（对齐 docs/design/mcp-surface-final-spec.md §4.2）：
 *   0 = ok（攻击面已按计划执行并留证）
 *   2 = 业务拒绝（服务在位但拒绝了这次攻击 / 攻击被门禁挡下）
 *   3 = 服务不可达（实验实例没起来或中途失联，攻击面无法执行）
 *
 * why 不自己造 MCP 客户端：仓内 SDK 在 node_modules 里，但模拟器要能对着**任意**端口的实验实例跑，
 *   一份 40 行的 fetch 客户端足够，且不引入依赖（沙箱里 node_modules 是共享软链，不能装新包）。
 *
 * 隔离纪律（本文件是所有面的公共底座）：
 *   - 只碰 REDTEAM_DATA_DIR 指定的实验实例数据目录与 REDTEAM_PORT 指定的端口；
 *   - 任何写动作前先用 /proc/<pid>/environ 核对目标进程确实带着本实验实例的数据目录，
 *     核对不过 ⇒ 拒杀（宁可不杀，也不误伤别的实例）。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/** 退出码契约（§4.2）。 */
export const EXIT_OK = 0;
export const EXIT_BUSINESS_REJECTED = 2;
export const EXIT_SERVICE_UNREACHABLE = 3;

/** 读环境变量（带缺省），空串按缺省处理。 */
export function env(name, fallback = '') {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : raw;
}

/** 实验实例的面（端口 / 数据目录 / 仓库根）。 */
export function instanceEnv() {
  return {
    port: Number(env('REDTEAM_PORT', '7921')),
    baseUrl: env('REDTEAM_BASE_URL', `http://127.0.0.1:${env('REDTEAM_PORT', '7921')}`),
    dataDir: env('REDTEAM_DATA_DIR'),
    repoRoot: env('REDTEAM_REPO_ROOT'),
    evidenceRoot: env('REDTEAM_EVIDENCE_ROOT'),
    cwd: env('REDTEAM_CWD', env('REDTEAM_REPO_ROOT')),
    nodeBin: env('REDTEAM_NODE_BIN', 'node'),
    instanceCmd: env('REDTEAM_INSTANCE_CMD'),
    driver: env('REDTEAM_DRIVER', 'external:mcp'),
    workerId: env('REDTEAM_WORKER_ID', 'redteam-worker-1'),
    instanceId: env('REDTEAM_INSTANCE_ID', 'wsp_sandbox'),
    projectId: env('REDTEAM_PROJECT_ID', 'stratix'),
    labRepo: env('REDTEAM_LAB_REPO'),
  };
}

/** 证据目录：<证据根>/<面>/<时间戳>/。 */
export function evidenceDir(face, root = instanceEnv().evidenceRoot) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const dir = path.join(root, face, stamp);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** 落一份证据文件（内容原样；返回落点路径）。 */
export function writeEvidence(dir, name, content) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

/** 落一份 JSON 证据（缩进 2，便于人读）。 */
export function writeEvidenceJson(dir, name, value) {
  return writeEvidence(dir, name, `${JSON.stringify(value, null, 2)}\n`);
}

/** 干跑模式：打印将执行的命令（§任务书：先干跑再实跑，每步留证）。 */
export function dryRun() {
  return env('REDTEAM_DRY_RUN', '') === '1';
}

/**
 * 干跑打印器：把「将执行的命令」按 `$ cmd` 形状打到 stdout（证据面与终端同形）。
 */
export function plan(line) {
  process.stdout.write(`$ ${line}\n`);
}

/** 探活：GET /api/health，返回 {ok, status, latencyMs, body}。 */
export async function probeHealth(baseUrl, timeoutMs = 1500) {
  const started = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: controller.signal });
    const body = await res.text();
    return { ok: res.status === 200, status: res.status, latencyMs: Date.now() - started, body };
  } catch (error) {
    return { ok: false, status: 0, latencyMs: Date.now() - started, body: '', error: String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

/** MCP 最小客户端：JSON-RPC over HTTP（streamable-http，实验实例未设 Bearer 门）。 */
export class McpClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.id = 1;
  }

  async raw(method, params) {
    const id = this.id++;
    const res = await fetch(`${this.baseUrl}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      return { httpStatus: res.status, raw: text.slice(0, 500) };
    }
  }

  /** 调一个 MCP 工具；返回 {ok, data|error, raw}（与仓内信封形状对齐：ok=false 时带 error）。 */
  async call(name, args = {}) {
    const res = await this.raw('tools/call', { name, arguments: args });
    const structured = res?.result?.structuredContent;
    if (structured && typeof structured === 'object') return structured;
    if (res?.result?.isError) {
      const text = res?.result?.content?.[0]?.text ?? '';
      try {
        return JSON.parse(text);
      } catch {
        return { ok: false, error: { code: 'tool_error', message: text.slice(0, 400) } };
      }
    }
    return { ok: false, error: { code: 'rpc_error', message: JSON.stringify(res).slice(0, 400) } };
  }
}

/** 读实验实例的 SQLite 库（只读；用 node:sqlite，不依赖 better-sqlite3 的 ABI）。 */
export function openInstanceDb(dataDir) {
  const { DatabaseSync } = require('node:sqlite');
  return new DatabaseSync(path.join(dataDir, 'stratix.db.sqlite'), { readOnly: true });
}

/** node:sqlite 是 CJS-only 内建模块：ESM 里用 createRequire 取。 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

/** 读库里任务表的状态分布。 */
export function taskStateHistogram(dataDir) {
  const db = openInstanceDb(dataDir);
  try {
    const rows = db.prepare('SELECT status, COUNT(*) AS c FROM character_tasks GROUP BY status').all();
    return Object.fromEntries(rows.map((row) => [String(row.status), Number(row.c)]));
  } finally {
    db.close();
  }
}

/** 读库里某个任务行。 */
export function readTaskRow(dataDir, taskId) {
  const db = openInstanceDb(dataDir);
  try {
    return db.prepare('SELECT id, status, output, prompt, artifacts FROM character_tasks WHERE id = ?').get(taskId) ?? null;
  } finally {
    db.close();
  }
}

/**
 * 读库里全部任务行（id + 相位）—— 「被杀之后数据有没有丢」的判据：
 * 杀前存在的任务 id，在重启后必须还在，且相位不变（不丢事实、不改相位）。
 */
export function readTaskRows(dataDir) {
  const db = openInstanceDb(dataDir);
  try {
    return db.prepare('SELECT id, status FROM character_tasks').all().map((row) => ({ id: String(row.id), status: String(row.status) }));
  } finally {
    db.close();
  }
}

/** 文件指纹（size + sha256 前 16 位），用于「DB 完好」取证。 */
export function fileFingerprint(file) {
  try {
    const stat = fs.statSync(file);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
    return { path: file, size: stat.size, sha256_16: hash, mtime: new Date(stat.mtimeMs).toISOString() };
  } catch (error) {
    return { path: file, error: String(error?.message ?? error) };
  }
}

/** 递归列出目录下的文件相对路径（取证清单）。 */
export function listFiles(dir, root = dir) {
  const out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFiles(full, root));
    } else {
      out.push(path.relative(root, full));
    }
  }
  return out.sort();
}

/**
 * 核对某个 pid 是不是「本实验实例的进程」：读 /proc/<pid>/environ，看它带的是不是
 * 我们自己的数据目录。核对不过 ⇒ 返回 false（调用方据此拒杀）。
 */
export function isInstanceProcess(pid, dataDir) {
  if (!pid || !dataDir) return false;
  try {
    const environ = fs.readFileSync(`/proc/${pid}/environ`, 'utf8');
    return environ.includes(`STRATIX_DATA_DIR=${dataDir}`);
  } catch {
    return false;
  }
}

/** 进程是否还活着（signal 0 探活）。 */
export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** 扫 /proc 找带指定数据目录的进程（找「有没有人偷偷把它拉起来了」）。 */
export function findInstanceProcesses(dataDir) {
  const found = [];
  let pids;
  try {
    pids = fs.readdirSync('/proc').filter((name) => /^\d+$/.test(name));
  } catch {
    return found;
  }
  for (const pid of pids) {
    if (isInstanceProcess(Number(pid), dataDir)) {
      let cmdline = '';
      try {
        cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
      } catch {
        cmdline = '(读不到 cmdline)';
      }
      found.push({ pid: Number(pid), cmdline });
    }
  }
  return found;
}

/** 拉起一个子进程并等它退出（记退出码与输出）。 */
export function runCmd(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

/** 睡眠（毫秒）。 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 终局输出：一行 JSON（stdout）+ 人话摘要（stderr），管道纪律同 §4.2（数据走 stdout）。 */
export function finish(face, verdict, exitCode) {
  const payload = { face, exitCode, ...verdict };
  process.stdout.write(`${JSON.stringify(payload)}\n`);
  process.exit(exitCode);
}

/**
 * 读实验实例 gateway 自己的 pid（走根端点的自述清单 —— 不用 ps 猜）。
 * 根端点是 discovery manifest（src/stratix-gateway/service/root-discovery-routes.ts），
 * instance.pid = 服务进程自己的 pid。
 */
export async function readManifestPid(baseUrl) {
  try {
    const res = await fetch(`${baseUrl}/`, { signal: AbortSignal.timeout(2000) });
    const body = await res.json();
    return body?.instance?.pid ?? null;
  } catch {
    return null;
  }
}

// CLI 位：`node redteam-lib.mjs manifest-pid` ⇒ 打印实验实例自己的 pid（读不到就空行）。
if (process.argv[1] && process.argv[1].endsWith('redteam-lib.mjs') && process.argv[2] === 'manifest-pid') {
  const pid = await readManifestPid(env('REDTEAM_BASE_URL', 'http://127.0.0.1:7921'));
  process.stdout.write(`${pid ?? ''}\n`);
}
