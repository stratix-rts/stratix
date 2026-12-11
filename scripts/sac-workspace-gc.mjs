#!/usr/bin/env node
/**
 * 人工救场 CLI：工作区孤儿回收（SAC W2 交付三，PLATFORM-DESIGN §5.3）。
 *
 * 用法：
 *   node scripts/sac-workspace-gc.mjs gc [--dry-run] [--data-dir <目录>]
 *
 * 扫描两份事实：落账 `<dataDir>/workspaces/state.json` + 磁盘 `<dataDir>/task-workspaces/`，
 * 两类孤儿都处理：
 *   ① 账本记录 destroyed 但目录还在 → 删盘（--dry-run 只列）；
 *   ② 磁盘有工作区目录但无账本记录 且 对应任务已终态（completed/failed/cancelled）→ 删
 *      （--dry-run 只列；实际删逐条确认日志）。任务查不到 / 库不在 ⇒ 无法确证终态，只列不删。
 *
 * 纪律（合同 W2-workspace-lifecycle.md）：
 *   - **零 token 红线**：本地进程，任何读写不经模型；
 *   - 删盘只动 `<dataDir>/task-workspaces/<taskId>/worktree*` 形状的目录：账本给的路径先验
 *     「在扫描根之内 + 形状匹配」才允许 rm —— 账本损坏也不得删根外任何东西；
 *   - execution/ 数据目录、登记处 registry.json、保留中的工作区（有账本记录且非 destroyed）
 *     一律不碰；软链接只删链接本身，从不穿透（du 估算同样不穿透）；
 *   - 账本有界：顺手修剪「destroyed 且目录确已不在」的记录（真实跑才修剪，--dry-run 只报数）。
 *
 * 统计输出：两类各删几个、释放多少磁盘（逐目录求和的 du 估算，字节精确）。
 * 退出码：0 = 正常；1 = IO 失败 / 账本损坏；2 = 用法错误。
 */

import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

// node 23.11 类型剥离：以下 TS 模块均为零相对依赖（或纯 node 内置依赖），可被 .mjs 直接 import。
import { resolveRuntimePaths } from '../src/app/services/runtime-paths.ts';
import { WORKSPACE_TRANSITIONS } from '../src/core/workspace/workspace-lifecycle.ts';

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'cancelled']);
/** 磁盘上的工作区目录形状（登记处 prepare 的 directory 与归档 `-r<N>` 变体）。 */
const WORKSPACE_DIR_SHAPE = /^worktree(-r\d+)?$/;
/** taskId 的路径安全形状（登记处 safeTaskId 同一把尺）。 */
const SAFE_TASK_ID = /^[A-Za-z0-9_-]+$/;

function usage() {
  return [
    '用法：node scripts/sac-workspace-gc.mjs gc [--dry-run] [--data-dir <目录>]',
    '',
    '  gc          扫描落账 + 磁盘，回收两类孤儿（①destroyed 残留目录 ②无记录且任务终态的工作区目录）',
    '  --dry-run   只列不删（两类都不删；账本也不修剪）',
    '  --data-dir  数据目录（缺省 = resolveRuntimePaths 的 dataDir，即引擎同一份）',
  ].join('\n');
}

function fail(message, code = 1) {
  process.stderr.write(`[sac-workspace-gc] ${message}\n`);
  process.exit(code);
}

function isoOf(ms) {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? String(ms) : date.toISOString();
}

function humanBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '?';
  const units = ['B', 'KiB', 'MiB', 'GiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

/** 递归求目录字节数（du 估算）：lstat 不穿透软链接 —— 链接只算链接自身大小。 */
async function sizeOf(target) {
  let stat;
  try {
    stat = await fs.promises.lstat(target);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  let children;
  try {
    children = await fs.promises.readdir(target, { withFileTypes: true });
  } catch {
    return total;
  }
  for (const child of children) {
    total += await sizeOf(path.join(target, child.name));
  }
  return total;
}

/** 账本读取（形状宽容：坏文件如实报错退出，绝不静默当空账删盘）。 */
async function readLedger(filePath) {
  let raw;
  try {
    raw = await fs.promises.readFile(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const parsed = JSON.parse(raw);
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.records)) {
    throw new Error(`账本形状非法（version/records）：${filePath}`);
  }
  return parsed.records.filter(
    (item) => item && typeof item.taskId === 'string' && typeof item.state === 'string'
  );
}

// ============================================================================
// 只读开库（stratix-ledger.mjs 同款：sql.js 加载整库快照跑 SELECT，永不落盘）
// ============================================================================

const require = createRequire(import.meta.url);
let sqlJsReady = null;

function sqlJs() {
  if (!sqlJsReady) {
    const initSqlJs = require('sql.js');
    sqlJsReady = initSqlJs({
      locateFile: (file) => {
        if (file.endsWith('.wasm')) {
          try {
            return require.resolve(`sql.js/dist/${file}`);
          } catch {
            return file;
          }
        }
        return file;
      },
    });
  }
  return sqlJsReady;
}

/** 任务状态表：taskId → status（一次全量 SELECT；CLI 一次性读入，量级 = 任务数）。 */
async function loadTaskStatuses(dbPath) {
  if (!fs.existsSync(dbPath)) return null;
  const SQL = await sqlJs();
  const conn = new SQL.Database(fs.readFileSync(dbPath));
  const statuses = new Map();
  try {
    const stmt = conn.prepare('SELECT id, status FROM character_tasks');
    try {
      while (stmt.step()) {
        const row = stmt.getAsObject();
        if (typeof row.id === 'string') statuses.set(row.id, String(row.status ?? ''));
      }
    } finally {
      stmt.free();
    }
  } finally {
    conn.close();
  }
  return statuses;
}

// ============================================================================
// 扫描与裁决
// ============================================================================

function isInsideRoot(target, root) {
  const relative = path.relative(root, target);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/** 磁盘实况：taskId → [{ name, dir }]（只收 SAFE_TASK_ID 的任务目录下的 worktree* 目录）。 */
async function scanDisk(root) {
  const disk = new Map();
  let taskDirs;
  try {
    taskDirs = await fs.promises.readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return { disk, skippedRootNames: [] };
    throw error;
  }
  const skippedRootNames = [];
  for (const entry of taskDirs) {
    if (!entry.isDirectory()) continue;
    if (!SAFE_TASK_ID.test(entry.name)) {
      skippedRootNames.push(entry.name);
      continue;
    }
    const taskDir = path.join(root, entry.name);
    let children;
    try {
      children = await fs.promises.readdir(taskDir, { withFileTypes: true });
    } catch {
      continue;
    }
    const workspaces = [];
    for (const child of children) {
      if (!WORKSPACE_DIR_SHAPE.test(child.name)) continue;
      workspaces.push({ name: child.name, isSymbolicLink: child.isSymbolicLink(), dir: path.join(taskDir, child.name) });
    }
    if (workspaces.length > 0) disk.set(entry.name, workspaces);
  }
  return { disk, skippedRootNames };
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] !== 'gc') {
    process.stderr.write(`${usage()}\n`);
    process.exit(2);
  }
  const dryRun = args.includes('--dry-run');
  const dataDirFlag = args.indexOf('--data-dir');
  const dataDirValue = dataDirFlag >= 0 ? args[dataDirFlag + 1] : undefined;
  if (dataDirFlag >= 0 && (!dataDirValue || dataDirValue.startsWith('--'))) {
    process.stderr.write(`${usage()}\n`);
    process.exit(2);
  }
  const dataDir = dataDirValue ? path.resolve(dataDirValue) : resolveRuntimePaths().dataDir;
  // 逐个认参数：--dry-run / --data-dir（含值）之外都是用法错误。
  for (let index = 1; index < args.length; index++) {
    const item = args[index];
    if (item === '--data-dir') {
      index += 1;
      continue;
    }
    if (item === '--dry-run') continue;
    process.stderr.write(`未知参数：${item}\n${usage()}\n`);
    process.exit(2);
  }

  const ledgerPath = path.join(dataDir, 'workspaces', 'state.json');
  const root = path.join(dataDir, 'task-workspaces');
  const dbPath = path.join(dataDir, 'stratix.db.sqlite');

  let records;
  try {
    records = await readLedger(ledgerPath);
  } catch (error) {
    fail(`账本读取失败（不删任何东西）：${error instanceof Error ? error.message : String(error)}`);
  }
  const { disk, skippedRootNames } = await scanDisk(root);
  let statuses;
  try {
    statuses = await loadTaskStatuses(dbPath);
  } catch (error) {
    process.stderr.write(
      `[sac-workspace-gc] 任务库读取失败（②类只列不删）：${error instanceof Error ? error.message : String(error)}\n`
    );
    statuses = null;
  }

  const recordedPaths = new Set(
    records.filter((item) => typeof item.path === 'string').map((item) => path.resolve(item.path))
  );
  const deletions = { classOne: [], classTwo: [], skipped: [] };
  let bytesOne = 0;
  let bytesTwo = 0;

  // ---- ① 账本 destroyed 但目录还在 → 删盘。 ----
  for (const record of records) {
    if (record.state !== 'destroyed') continue;
    if (typeof record.path !== 'string' || record.path.length === 0) continue;
    const target = path.resolve(record.path);
    let exists = true;
    try {
      exists = fs.existsSync(target);
    } catch {
      exists = false;
    }
    if (!exists) continue;
    // 删盘防线：账本给的路径必须落在扫描根之内且是 worktree* 形状（账本损坏也不得删根外目录）。
    const shapeOk =
      isInsideRoot(target, root) && WORKSPACE_DIR_SHAPE.test(path.basename(target));
    if (!shapeOk) {
      deletions.skipped.push(`① ${target}（路径不在 ${root} 之内或形状不符，拒绝删）`);
      continue;
    }
    const bytes = await sizeOf(target);
    deletions.classOne.push({ target, taskId: record.taskId, bytes, why: '账本 destroyed，目录残留' });
    bytesOne += bytes;
  }

  // ---- ② 磁盘有工作区目录但无账本记录 且 任务已终态 → 删。 ----
  for (const [taskId, workspaces] of disk) {
    for (const workspace of workspaces) {
      if (recordedPaths.has(path.resolve(workspace.dir))) continue;
      const status = statuses?.get(taskId);
      if (statuses === null || statuses === undefined) {
        deletions.skipped.push(`② ${workspace.dir}（任务库不可用，无法确证任务终态）`);
        continue;
      }
      if (status === undefined) {
        deletions.skipped.push(`② ${workspace.dir}（任务 ${taskId} 不在库中，无法确证终态）`);
        continue;
      }
      if (!TERMINAL_STATUSES.has(status)) {
        deletions.skipped.push(`② ${workspace.dir}（任务 ${taskId} 状态 ${status}，未终态 —— 可能是返修中的归档现场）`);
        continue;
      }
      const bytes = await sizeOf(workspace.dir);
      deletions.classTwo.push({ target: workspace.dir, taskId, status, bytes });
      bytesTwo += bytes;
    }
  }

  // ---- 输出清单。 ----
  const lines = [];
  lines.push(`数据目录：${dataDir}`);
  lines.push(`账本：${ledgerPath}（${records.length} 条记录）`);
  lines.push(
    `磁盘：${root}（${disk.size} 个任务目录有工作区；${records.filter((item) => WORKSPACE_TRANSITIONS[item.state] === undefined).length} 条记录状态词表外）`
  );
  for (const name of skippedRootNames) {
    lines.push(`跳过（任务目录名不安全，不碰）：${name}`);
  }
  lines.push('');
  lines.push(`① destroyed 残留目录：${deletions.classOne.length} 个 / ≈${humanBytes(bytesOne)}`);
  for (const item of deletions.classOne) {
    lines.push(`   ${dryRun ? '[dry-run 将删]' : '[删]'} ${item.target}（${item.taskId}，${item.why}）≈${humanBytes(item.bytes)}`);
  }
  lines.push(`② 无记录且任务终态：${deletions.classTwo.length} 个 / ≈${humanBytes(bytesTwo)}`);
  for (const item of deletions.classTwo) {
    lines.push(`   ${dryRun ? '[dry-run 将删]' : '[删]'} ${item.target}（任务 ${item.taskId} 状态 ${item.status}，无账本记录）≈${humanBytes(item.bytes)}`);
  }
  if (deletions.skipped.length > 0) {
    lines.push(`跳过（不动）：${deletions.skipped.length} 条`);
    for (const row of deletions.skipped) lines.push(`   - ${row}`);
  }

  if (dryRun) {
    lines.push('');
    lines.push('--dry-run：以上只是清单，没有删任何东西，账本未改。');
    process.stdout.write(`${lines.join('\n')}\n`);
    return;
  }

  // ---- 真删（逐条确认日志）+ 修剪账本。 ----
  let deletedOne = 0;
  let deletedTwo = 0;
  for (const item of deletions.classOne) {
    try {
      await fs.promises.rm(item.target, { recursive: true, force: true });
      deletedOne += 1;
      process.stdout.write(
        `[gc] 确认删除 ① ${item.target}（${item.taskId}，${item.why}，释放 ≈${humanBytes(item.bytes)}）\n`
      );
    } catch (error) {
      process.stderr.write(
        `[gc] 删除失败 ① ${item.target}：${error instanceof Error ? error.message : String(error)}\n`
      );
    }
  }
  for (const item of deletions.classTwo) {
    try {
      await fs.promises.rm(item.target, { recursive: true, force: true });
      deletedTwo += 1;
      process.stdout.write(
        `[gc] 确认删除 ② ${item.target}（任务 ${item.taskId} 状态 ${item.status}，无账本记录，释放 ≈${humanBytes(item.bytes)}）\n`
      );
    } catch (error) {
      process.stderr.write(
        `[gc] 删除失败 ② ${item.target}：${error instanceof Error ? error.message : String(error)}\n`
      );
    }
  }

  // 账本修剪：destroyed 且目录确已不在的记录整条移除（有界账本；①类刚删完即满足）。
  const prunable = records.filter((item) => {
    if (item.state !== 'destroyed' || typeof item.path !== 'string' || item.path.length === 0) return false;
    const target = path.resolve(item.path);
    const shapeOk = isInsideRoot(target, root) && WORKSPACE_DIR_SHAPE.test(path.basename(target));
    return shapeOk && !fs.existsSync(target);
  });
  let pruned = 0;
  if (prunable.length > 0) {
    const prunableKeys = new Set(prunable.map((item) => `${item.taskId}@${path.resolve(item.path)}`));
    const remaining = records.filter(
      (item) => !prunableKeys.has(`${item.taskId}@${path.resolve(item.path ?? '')}`)
    );
    try {
      await fs.promises.mkdir(path.dirname(ledgerPath), { recursive: true });
      const temporary = `${ledgerPath}.${process.pid}.tmp`;
      await fs.promises.writeFile(
        temporary,
        `${JSON.stringify({ version: 1, records: remaining }, null, 2)}\n`,
        'utf8'
      );
      await fs.promises.rename(temporary, ledgerPath);
      pruned = prunable.length;
    } catch (error) {
      process.stderr.write(
        `[gc] 账本修剪失败（不影响已删目录）：${error instanceof Error ? error.message : String(error)}\n`
      );
    }
  }

  lines.push('');
  lines.push(
    `完成：① 删 ${deletedOne}/${deletions.classOne.length}（≈${humanBytes(bytesOne)}）；`
      + `② 删 ${deletedTwo}/${deletions.classTwo.length}（≈${humanBytes(bytesTwo)}）；`
      + `合计释放 ≈${humanBytes(bytesOne + bytesTwo)}；账本修剪 ${pruned} 条（剩 ${records.length - pruned} 条）`
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}

main().catch((error) => {
  fail(`执行失败：${error instanceof Error ? error.message : String(error)}`);
});
