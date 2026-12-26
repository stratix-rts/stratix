#!/usr/bin/env node
/**
 * 合并前快门：只跑「与本次改动相关」的 jest 套件
 * ---------------------------------------------------------------------------
 *  why 存在（SPEC mission_1797665376201_11「测试/类型检查增量基建」第 2 项）：
 *   全量 jest 是合并终门（**不得移除或替换**），但它要几十秒到几分钟；
 *   开发者更想要一条「几十秒级」的快门 —— 只跑与本次改动相关的套件，
 *   红了就地打回，不必等全量跑完才知道有没有回归。本脚本是那条快门。
 *
 * 做什么：把 jest 的两套现成机制包成一条命令 + 落盘日志 + 打摘要：
 *   ① --changedSince <ref>（默认路径）：jest 自己用 git 算改动文件
 *      （`git diff <ref>...HEAD` ∪ 暂存区 ∪ `git ls-files --other --modified`）
 *      ⇒ **未跟踪的新文件也算改动**（新建一个必红用例能被快门逮到）；
 *      再反查「哪些测试依赖这些文件」⇒ 只跑相关套件。
 *   ② --findRelatedTests <路径…>（--files 模式）：已知改动文件时，直接反查依赖它的套件。
 *      why 单独留这条路：--changedSince 与 --findRelatedTests 同时给时，jest 的 onlyChanged
 *      分支优先（@jest/core SearchSource._getTestPaths），--findRelatedTests 会被忽略。
 *
 * 用法：
 *   node scripts/jest-changed-since.mjs [选项] [-- <传给 jest 的参数…>]
 *
 * 选项（详见 scripts/lib/jest-changed-since-args.ts 的 usage()）：
 *   --base / --files / --log-dir / --log-file / --json / --stream / --jest-bin / --heap-mb
 *   --no-default-ignores / --dry-run / -h, --help
 *
 * 行为约定：
 *   · **退出码原样透传 jest**（绿=0，红=1）；脚本自身错误另给：基线 ref 不存在=2、找不到 jest 入口=127；
 *   · 给 jest 子进程加 --max-old-space-size（默认 4096MB，与**全量门禁同一套**策略 ——
 *     实现见 scripts/lib/jest-child-env.ts，两条链共用同一份事实源）：
 *   · jest 的完整 stdout/stderr **不截断**落盘到 <时间戳>_jest-changed-since.log；
 *   · 跑完从日志里抽 FAIL 行与汇总行 —— 复用 scripts/lib/jest-log-parse.ts 的**纯函数**
 *     （它已在 master ac0dfe20，与 scripts/jest-full-logged.mjs 同一份实现，不另起炉灶）；
 *   · 默认追加与仓内标准门禁一致的 3 条 ignorePatterns（全是结构性排除）；默认加 --passWithNoTests
 *     （「没牵动任何套件」判绿，而不是 jest 默认的 No tests found ⇒ 退出码 1 假红）。
 *
 * 边界：本脚本**不替代**全量门禁；绿了也不代表全量绿，只是「这次改动牵动的那部分没红」。
 */

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';

import { parseJestLog, formatJestSummary } from './lib/jest-log-parse.ts';
import { buildChildEnv, DEFAULT_JEST_HEAP_MB } from './lib/jest-child-env.ts';
import {
  DEFAULT_BASE,
  parseArgs,
  buildJestArgs,
  usage,
} from './lib/jest-changed-since-args.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * 快门额外关注的目录（仓内 jest.config.js 的 roots 之外）。
 *
 * why：jest 算「改动文件」时按 roots 过滤（jest-changed-files 的 includePaths）
 *   ⇒ 改动落在 roots 之外的文件**根本不会进 jest 的改动清单** ⇒ 快门看不见它 ⇒ 假绿。
 *   实测（2026-12-19）：改了 scripts/lib/jest-log-parse.ts（tests/jest-full-logged.test.ts
 *   直接 import 它），快门只跑了 1 个套件 —— 因为 scripts/ 不在 roots 里。
 *   这三条目录里**没有任何 *.test.ts**（实测计数：scripts 91 个文件 / 0 个用例；
 *   packages/task-engine/src 21/0；packages/contracts/src 10/0）⇒ 加进 roots 不会多发现任何用例，
 *   只会让「改动清单」看得见这些目录。
 *
 * why 不改 jest.config.js 的 roots：全量 jest 是合并终门，它的 roots 属于终门口径，
 *   本单不得改变它的行为（SPEC：全量门禁命令与调用点零变化）⇒ 只在快门这次调用里用 --roots 覆盖。
 */
export const EXTRA_ROOTS = ['scripts', 'packages/task-engine/src', 'packages/contracts/src'];

/**
 * 读仓内 jest.config.js 的 roots（读不到就退回 tests/ + src/ 两个常见值）。
 *
 * why 读配置而不是写死：写死会与 jest.config.js 漂移（改了一边忘了另一边 ⇒ 快门静默漏覆盖）。
 */
function readConfiguredRoots() {
  try {
    const require = createRequire(import.meta.url);
    const cfg = require(path.join(REPO_ROOT, 'jest.config.js'));
    const roots = Array.isArray(cfg?.roots) ? cfg.roots : [];
    if (roots.length === 0) throw new Error('jest.config.js 没有 roots');
    return roots.map((r) =>
      path.resolve(REPO_ROOT, String(r).replace('<rootDir>', REPO_ROOT)),
    );
  } catch {
    return [path.join(REPO_ROOT, 'tests'), path.join(REPO_ROOT, 'src')];
  }
}

/** 快门这次调用要用的 roots 清单（仓内 roots + 额外关注目录）。 */
export function buildGateRoots() {
  const all = readConfiguredRoots();
  for (const extra of EXTRA_ROOTS) {
    const abs = path.join(REPO_ROOT, extra);
    if (!all.includes(abs)) all.push(abs);
  }
  return all;
}

/** 本地时间戳 `20261219-144500`（本地时间比 UTC 更贴近「这轮是几点跑的」）。 */
function localTimestamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/**
 * 用 git 算「相对基线改了哪些文件」（与 jest 的 changedSince 同口径：committed ∪ 暂存 ∪ 未跟踪/已修改）。
 *
 * why 自己算一遍：只为**给人看**（快门的 stdout 要说清这轮盯的是哪些文件），
 * 跑测试仍然用 jest 自己的解析（--changedSince），两边口径一致但互不依赖。
 *
 * @param {string} base - 基线 ref
 * @param {string} cwd - 仓库根
 * @returns {string[]} 相对仓库根的文件路径（已去重、已排序）
 */
export function collectChangedFiles(base, cwd = REPO_ROOT) {
  const run = (args) => {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8' })
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      return [];
    }
  };
  const files = new Set([
    ...run(['diff', '--name-only', `${base}...HEAD`, '--']),
    ...run(['diff', '--cached', '--name-only', '--']),
    ...run(['ls-files', '--other', '--modified', '--exclude-standard', '--']),
  ]);
  return [...files].sort();
}

/**
 * 基线 ref 是否存在（不存在就别把 jest 放出去跑 —— 否则 jest 自己抛 git 错误，错误信息难读）。
 *
 * @param {string} base
 * @param {string} cwd
 */
export function refExists(base, cwd = REPO_ROOT) {
  try {
    execFileSync('git', ['rev-parse', '--verify', `${base}^{commit}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return true;
  } catch {
    return false;
  }
}

function resolveJestBin(explicit) {
  if (explicit) return explicit;
  const local = path.join(REPO_ROOT, 'node_modules', 'jest', 'bin', 'jest.js');
  if (fs.existsSync(local)) return local;
  return null;
}

function main() {
  const opts = parseArgs(process.argv.slice(2), { heapMb: DEFAULT_JEST_HEAP_MB });
  if (opts.help) {
    process.stdout.write(usage() + '\n');
    return 0;
  }

  if (!refExists(opts.base)) {
    process.stderr.write(
      `[jest-changed-since] 基线 ref 不存在：${opts.base}（先 git fetch，或用 --base 指定别的 ref）\n`,
    );
    return 2;
  }

  const jestBin = resolveJestBin(opts.jestBin);
  if (!jestBin) {
    process.stderr.write(
      '[jest-changed-since] 找不到 jest 入口（node_modules/jest/bin/jest.js），先 npm ci\n',
    );
    return 127;
  }

  const changedFiles = collectChangedFiles(opts.base);
  const roots = buildGateRoots();
  const jestArgs = buildJestArgs({
    base: opts.base,
    files: opts.files,
    jestArgs: opts.jestArgs,
    defaultIgnores: opts.defaultIgnores,
    roots,
  });

  const logPath =
    opts.logFile ?? path.join(opts.logDir, `${localTimestamp()}_jest-changed-since.log`);

  process.stderr.write(
    `[jest-changed-since] 基线：${opts.base}\n` +
      `[jest-changed-since] 改动文件：${changedFiles.length} 个` +
      (changedFiles.length > 0
        ? `（${changedFiles.slice(0, 20).join(', ')}${changedFiles.length > 20 ? ' …' : ''}）`
        : '') +
      '\n' +
      `[jest-changed-since] 模式：${opts.files.length > 0 ? '--findRelatedTests' : `--changedSince ${opts.base}`}\n` +
      `[jest-changed-since] roots：${roots.map((r) => path.relative(REPO_ROOT, r)).join(' ')}\n` +
      `[jest-changed-since] jest 参数：${jestArgs.join(' ')}\n` +
      `[jest-changed-since] worker 堆上限：${opts.heapMb > 0 ? `${opts.heapMb}MB` : '（沿用环境默认）'}\n` +
      `[jest-changed-since] 日志：${logPath}\n`,
  );

  if (opts.dryRun) {
    process.stdout.write(usage() + '\n');
    return 0;
  }

  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const logStream = fs.createWriteStream(logPath, { flags: 'w' });
  const decoder = new StringDecoder('utf8');
  const startedAt = Date.now();

  const child = spawn(process.execPath, [jestBin, ...jestArgs], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    // 堆上限与全量门禁**同一套**策略（scripts/lib/jest-child-env.ts 单一事实源）：
    //   why 快门也要给：node 23.11.1 默认堆上限约 1048MB，而本仓最重的单个套件
    //   在全新 worker 里跑完就有 698MB heapUsed ⇒ 只剩 350MB 余量
    //   ⇒ 快门挑中一个稍重的相关套件就可能把 worker 堆打满 ⇒ worker abort
    //   ⇒ jest 报成「Test suite failed to run」的假红 ⇒ 快门把环境问题当成回归打回。
    env: buildChildEnv(process.env, opts.heapMb),
  });

  const onChunk = (chunk) => {
    const text = decoder.write(chunk);
    if (text) {
      logStream.write(text);
      if (opts.stream) process.stdout.write(text);
    }
  };
  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);

  const finish = (exitCode) => {
    const tail = decoder.end();
    if (tail) {
      logStream.write(tail);
      if (opts.stream) process.stdout.write(tail);
    }
    logStream.end(() => {
      let text = '';
      try {
        text = fs.readFileSync(logPath, 'utf8');
      } catch (err) {
        process.stderr.write(`[jest-changed-since] 读日志失败：${err.message}\n`);
      }
      const summary = parseJestLog(text);
      const durationMs = Date.now() - startedAt;
      process.stdout.write(
        formatJestSummary(summary, {
          title: 'jest 增量快门摘要',
          logPath,
          exitCode,
          durationMs,
          jestArgs,
        }) + '\n',
      );
      if (opts.jsonPath) {
        fs.mkdirSync(path.dirname(path.resolve(opts.jsonPath)), { recursive: true });
        fs.writeFileSync(
          opts.jsonPath,
          JSON.stringify(
            { logPath, exitCode, durationMs, base: opts.base, changedFiles, jestArgs, summary },
            null,
            2,
          ) + '\n',
        );
      }
      process.exit(exitCode);
    });
  };

  child.on('error', (err) => {
    process.stderr.write(`[jest-changed-since] 启动 jest 失败：${err.message}\n`);
    logStream.end(() => process.exit(127));
  });
  child.on('close', (code, signal) => {
    if (signal) {
      process.stderr.write(`[jest-changed-since] jest 被信号 ${signal} 杀掉\n`);
      finish(1);
      return;
    }
    finish(code === null ? 1 : code);
  });

  return undefined;
}

// 只在「直接当脚本跑」时执行；被 import 时不跑（导出纯函数供复用/直测）。
// why 区分「早退码」与「继续跑」：main() 返回数字 = 这条路径已经收工（--help / 脚本自身错误），
//   直接用那个码退出；返回 undefined = jest 已经放出去跑了，退出码由 finish() 透传 jest 的。
const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const rc = main();
  if (typeof rc === 'number') process.exit(rc);
}
