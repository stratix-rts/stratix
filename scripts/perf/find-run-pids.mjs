#!/usr/bin/env node
/**
 * 按**环境变量标记**找本次测量自己起的进程（只读 /proc）。
 *
 * 为什么不用 pgrep -f 匹配命令行：命令行（如 tsx src/stratix-gateway/index.ts）
 * 在本机可能与 owner 的 dev 实例**逐字相同** ⇒ 按命令行匹配会误伤别人的实例。
 * 环境变量标记（STRATIX_PERF_RUN_ID=...）只有本次测量起的进程带 ⇒ 认领精确、收尾不越界。
 *
 * 用法：
 *   node scripts/perf/find-run-pids.mjs --marker <RUN_ID>            # 每行: pid\tpgid\tsid\tcmdline
 *   node scripts/perf/find-run-pids.mjs --marker <RUN_ID> --leaders  # 只列会话首进程（pid == pgid）
 *   node scripts/perf/find-run-pids.mjs --marker <RUN_ID> --groups   # 只列去重后的进程组 id
 */

import fs from 'node:fs';

function parseArgs(argv) {
  const out = { marker: '', leaders: false, groups: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--marker') out.marker = argv[++i] ?? '';
    else if (arg === '--leaders') out.leaders = true;
    else if (arg === '--groups') out.groups = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.marker) {
  console.error('用法: node scripts/perf/find-run-pids.mjs --marker <RUN_ID> [--leaders|--groups]');
  process.exit(2);
}

const needle = 'STRATIX_PERF_RUN_ID=' + args.marker;
const rows = [];
for (const name of fs.readdirSync('/proc')) {
  if (!/^\d+$/.test(name)) continue;
  const pid = Number(name);
  try {
    const env = fs.readFileSync('/proc/' + pid + '/environ', 'utf8');
    if (!env.split('\0').includes(needle)) continue;
    const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8');
    const close = stat.lastIndexOf(')');
    const rest = stat.slice(close + 2).trim().split(/\s+/);
    const ppid = Number.parseInt(rest[1], 10);
    const pgid = Number.parseInt(rest[2], 10);
    const sid = Number.parseInt(rest[3], 10);
    // cmdline 里的换行要压平：这脚本的输出是**逐行表格**（下游按行 cut -f1 取 pid），
    //   CLI 的命令行里带换行（派单 prompt 全文就在 argv 里）时，不压平会把一行拆成两行
    //   ⇒ 下游拿到半行 pid（实测 2026-12-26 带载腿：出现 "--pid /" 的坏行）。
    const cmdline = fs.readFileSync('/proc/' + pid + '/cmdline', 'utf8')
      .split('\0').filter(Boolean).join(' ').replace(/\s*\n\s*/g, ' ').trim();
    rows.push({ pid, ppid, pgid, sid, cmdline: cmdline || '[' + pid + ']' });
  } catch {
    /* 进程已退出 */
  }
}
rows.sort((a, b) => a.pid - b.pid);

if (args.groups) {
  const groups = Array.from(new Set(rows.map((row) => row.pgid)));
  console.log(groups.join('\n'));
  process.exit(0);
}
const selected = args.leaders ? rows.filter((row) => row.pid === row.pgid) : rows;
for (const row of selected) {
  console.log([row.pid, row.pgid, row.sid, row.cmdline].join('\t'));
}
