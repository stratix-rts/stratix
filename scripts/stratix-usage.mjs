#!/usr/bin/env node
/**
 * 人工救场 CLI：usage 事件读口（SAC L2 交付三）。
 *
 * 用法：
 *   node scripts/stratix-usage.mjs list [--date YYYY-MM-DD]      列某天的用量事件（缺省 = 今天，本地时区）
 *   node scripts/stratix-usage.mjs summary [--by model|day] [--date YYYY-MM-DD]
 *                                                                聚合摘要（缺省 = 全量；--by 开分组）
 * 全局选项：--data-dir <目录>（缺省 = resolveRuntimePaths 的 dataDir，即引擎同一份）。
 *
 * 纪律（合同 L2-usage-events.md）：
 *   - **零 token 红线**：本脚本是本地进程，只读 `<dataDir>/usage/*.jsonl`，
 *     任何读写不经模型、不是 agent 工具；
 *   - 只读：usage 账是引擎侧的派生账，CLI 不写不删不改；
 *   - 聚合口径复用 core 纯模块 usage-extract.ts（node 23 类型剥离直载）——
 *     与引擎读口同一份 summarizeUsage，不另抄第二份逻辑；坏行由读回 coerce 跳过（读口不炸）。
 *
 * 输出形态（快照可断言）：
 *   list    ：一行头（`<date> events: N`）+ 每事件一行紧凑 JSON（按键序稳定）；
 *   summary ：一行总计 + 每组一行（`cachedRatio` 固定 4 位小数，float 输出不抖）。
 *
 * 退出码：0 = 正常；2 = 用法错误。
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

// node 23.11 类型剥离：以下 TS 模块均为零相对依赖（或纯 node 内置依赖），可被 .mjs 直接 import。
import { resolveRuntimePaths } from '../src/app/services/runtime-paths.ts';
import {
  USAGE_UNGROUPED_KEY,
  coerceUsageEvent,
  summarizeUsage,
  usageDayKey,
} from '../src/core/usage/usage-extract.ts';

const USAGE_RE = /^\d{4}-\d{2}-\d{2}$/;

function fail(message, code = 2) {
  process.stderr.write(`[stratix-usage] ${message}\n`);
  process.exit(code);
}

function usage() {
  fail(
    '用法：node scripts/stratix-usage.mjs list [--date YYYY-MM-DD] | ' +
      'summary [--by model|day] [--date YYYY-MM-DD] [--data-dir <目录>]',
    2
  );
}

function parseArgs(argv) {
  const args = { _: [], date: null, by: null, dataDir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--date') {
      const value = argv[i + 1];
      if (value === undefined) usage();
      args.date = value;
      i += 1;
    } else if (arg === '--by') {
      const value = argv[i + 1];
      if (value === undefined) usage();
      args.by = value;
      i += 1;
    } else if (arg === '--data-dir') {
      const value = argv[i + 1];
      if (value === undefined) usage();
      args.dataDir = value;
      i += 1;
    } else if (arg.startsWith('--')) {
      usage();
    } else {
      args._.push(arg);
    }
  }
  return args;
}

// ============================================================================
// IO（只读）
// ============================================================================

/** 列某天的账目文件 → 事件数组（文件不存在 ⇒ 空数组；坏行跳过 —— 与引擎读口同一份 coerce）。 */
function readDay(dataDir, day) {
  const file = path.join(dataDir, 'usage', `${day}.jsonl`);
  let body;
  try {
    body = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const events = [];
  for (const line of body.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      const event = coerceUsageEvent(JSON.parse(trimmed));
      if (event !== null) events.push(event);
    } catch {
      // 坏行跳过（读口不炸）。
    }
  }
  return events;
}

/** 全量事件（usage 目录下所有 `YYYY-MM-DD.jsonl`，按文件名升序 = 时间升序）。 */
function readAll(dataDir) {
  const dir = path.join(dataDir, 'usage');
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const days = entries
    .map((name) => (/^(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1] ?? null))
    .filter((day) => day !== null)
    .sort();
  const events = [];
  for (const day of days) events.push(...readDay(dataDir, day));
  return events;
}

/** cachedRatio 的展示形态（固定 4 位小数 —— float 直接串会抖，快照没法断言）。 */
function ratioText(ratio) {
  return ratio.toFixed(4);
}

function groupLine(group, displayKey) {
  return [
    `  ${group.kind}=${displayKey}`,
    `count=${group.count}`,
    `input=${group.totalInput}`,
    `cached=${group.totalCached}`,
    `output=${group.totalOutput}`,
    `cachedRatio=${ratioText(group.cachedRatio)}`,
  ].join(' ');
}

// ============================================================================
// 子命令
// ============================================================================

function cmdList(args, dataDir) {
  const day = args.date ?? usageDayKey(Date.now());
  if (!USAGE_RE.test(day)) fail(`--date 要 YYYY-MM-DD，收到「${day}」`);
  const events = readDay(dataDir, day).sort((a, b) => a.at - b.at || (a.taskId < b.taskId ? -1 : 1));
  process.stdout.write(`${day} events: ${events.length}\n`);
  for (const event of events) process.stdout.write(`${JSON.stringify(event)}\n`);
}

function cmdSummary(args, dataDir) {
  if (args.by !== null && args.by !== 'model' && args.by !== 'day') {
    fail(`--by 只认 model | day，收到「${args.by}」`);
  }
  if (args.date !== null && !USAGE_RE.test(args.date)) {
    fail(`--date 要 YYYY-MM-DD，收到「${args.date}」`);
  }
  const events = args.date !== null ? readDay(dataDir, args.date) : readAll(dataDir);
  const summary = summarizeUsage(events, {
    ...(args.by === 'model' ? { byModel: true } : {}),
    ...(args.by === 'day' ? { byDay: true } : {}),
  });
  const scope = args.date !== null ? `day=${args.date}` : 'all-days';
  process.stdout.write(
    `usage summary (${scope}) count=${summary.count} input=${summary.totalInput} ` +
      `cached=${summary.totalCached} output=${summary.totalOutput} ` +
      `cachedRatio=${ratioText(summary.cachedRatio)}\n`
  );
  for (const group of summary.groups) {
    // 没带 model / pool 的事件聚进占位键 —— CLI 口径与引擎一致（不丢数也不编名）。
    const displayKey = group.key === USAGE_UNGROUPED_KEY ? `${USAGE_UNGROUPED_KEY}（无 model/pool 字段）` : group.key;
    process.stdout.write(`${groupLine(group, displayKey)}\n`);
  }
}

// ============================================================================
// 入口
// ============================================================================

const args = parseArgs(process.argv.slice(2));
const command = args._[0] ?? null;
if (command !== 'list' && command !== 'summary') usage();
const dataDir = args.dataDir ?? resolveRuntimePaths().dataDir;
if (command === 'list') cmdList(args, dataDir);
else cmdSummary(args, dataDir);
