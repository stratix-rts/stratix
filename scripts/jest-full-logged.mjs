#!/usr/bin/env node
/**
 * jest 全量跑 + 完整日志落盘 + FAIL 行自动摘要
 * ---------------------------------------------------------------------------
 *  why 存在：flaky 用例排查第一版只截了 tail 4 行 ⇒ 红的时候**套件名都没捕到**，
 *  只能靠人肉复现。本脚本把「跑全量 + 留全量日志 + 抽 FAIL 行」固化成一条命令。
 *
 * 用法：
 *   node scripts/jest-full-logged.mjs [选项] [-- <传给 jest 的参数…>]
 *
 * 选项：
 *   --log-dir <目录>        日志目录（默认 /tmp）
 *   --log-file <路径>       日志完整路径（给了就忽略 --log-dir 与默认命名）
 *   --json <路径>           把解析结果（JSON）写到指定路径
 *   --stream                同时把 jest 的原始输出打到 stdout（默认只落盘、只打摘要）
 *   --no-default-ignores    不追加默认的 3 条 testPathIgnorePatterns（默认追加）
 *   --jest-bin <路径>       指定 jest 入口（默认 <repo>/node_modules/jest/bin/jest.js）
 *   --heap-mb <MB>          jest worker 堆上限（默认 4096；传 0 = 不加）
 *   --no-clear-cache        沿用共享 jest 缓存（调试/迭代用）；**验收门禁不得用此档**，
 *                           因为共享缓存命中时 ts-jest 不重编，套件级编译错可能不暴露（假绿）
 *   -h, --help              打用法
 *
 * 冷缓存门禁（@since task_1797799314065_22，默认开）：
 *   why：2026-12-20「观察态+心跳」合并后，breaker-assign-precheck.test.ts 带套件级编译错
 *   （TS2322 对不上新类型）却在 shard 复跑里被当成绿的 —— 全量 jest 曾是唯一抓到它的防线。
 *   ts-jest 29.4.6 的变换缓存键虽掺了「直接+一层嵌套依赖」的 mtime（node_modules/ts-jest/
 *   dist/legacy/ts-jest-transformer.js 的 getCacheKey），但仍有源码可证的洞：≥2 跳依赖、
 *   tsconfig 解析不了的 import（如 pixelfx 别名）、tsconfig 文件内容本身都不进缓存键 ⇒
 *   「任何跑法都必重编编译错」这个保证**不成立**。修法（取舍与实测见 reports/design/
 *   ts-jest-cache-false-green-task_1797799314065_22.md）：验收跑前统一冷缓存 ——
 *   每次给 jest 一个全新 --cacheDirectory（跑完即删），变换缓存不可能命中 ⇒
 *   套件编译错必重编必暴露。不用字面 `jest --clearCache` 的原因：那会清掉**全机共享**的
 *   暖缓存（本机 TMPDIR 下已积 20GB），拖慢所有其它跑法的下一跑；全新目录等效冷且零破坏。
 *   代价：全量门禁每跑多付一次全仓重编（实测数字见同一份报告）。
 *
 * 行为约定：
 *   · jest 的完整 stdout/stderr **不截断**落盘到 <时间戳>_jest-full.log；
 *   · 跑完从日志里抽：全部 FAIL 行、失败用例名（套件名 + 用例名）、Test Suites/Tests 汇总行；
 *   · 摘要打 stdout；**退出码原样透传 jest**（jest 绿=0，红=1，跑不起来=非 0）。
 *
 * 默认追加的 3 条 ignorePatterns 与仓内标准门禁三连（见 docs 与 CLAUDE.md）一致 ——
 * 这 3 条**全是结构性排除**（与红绿无关）：`/node_modules/`、`/dist/`（非测试产物目录），
 * `/tests/texture-management/`（那只文件是 Playwright 用例，jest(node env) 跑不了）。
 *
 * 曾经还带 `mcp/__tests__/character-edit` 与 `sandbox-whitelist`，注释写「在任务工作区里恒假红」——
 * 2026-12-26 在任务 worktree 里实测两条**已全绿**（sandbox-whitelist 15/15、character-edit 18/18）
 * ⇒ 那两条排除项已陈旧，留着会**遮住真回归**（假阴性）⇒ 已移除。
 * 要真·全量（一条不落）用 --no-default-ignores。
 *
 * 默认给子进程加 `--max-old-space-size=4096`（why：jest worker 用机器默认堆上限跑全量时，
 * 堆打满 → worker abort → jest 报成「worker 被 SIGTERM 杀掉 / Test suite failed to run」，
 * **红在哪个套件是随机的**（死在谁身上就红谁）—— 那是堆上限问题不是回归。本机实测：
 * 首轮全量 6 个套件这样假红，日志里是 `FATAL ERROR: ... heap out of memory`，
 * 加大堆后同批套件全绿。不改全局配置，只给这次子进程加环境变量；已带堆上限则不重复加。
 *
 * 解析逻辑在 scripts/lib/jest-log-parse.ts（纯函数），本文件只管跑 + 落盘 + 渲染。
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { StringDecoder } from 'node:string_decoder';

import { parseJestLog, formatJestSummary } from './lib/jest-log-parse.ts';
import { buildChildEnv, DEFAULT_JEST_HEAP_MB } from './lib/jest-child-env.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

/**
 * 与仓内标准门禁一致的 testPathIgnorePatterns（**3 条，全部是结构性排除**，与红绿无关）。
 *
 * why 这 3 条：仓内 jest.config.js 自身也带同样这 3 条，而 CLI 的 --testPathIgnorePatterns
 *   会**整体覆盖** config 里的那份 ⇒ 这里必须把 config 那份也带上，否则 dist / texture-management
 *   会被放回全量门禁。
 * why 不再带 character-edit / sandbox-whitelist：这两条曾以「任务工作区里恒假红」为由排除，
 *   2026-12-26 在任务 worktree 里实测已全绿（sandbox-whitelist 15/15、character-edit 18/18）
 *   ⇒ 排除项陈旧，留着会遮住真回归（假阴性）⇒ 移除。
 */
const DEFAULT_IGNORE_PATTERNS = [
  '/node_modules/',
  '/dist/',
  '/tests/texture-management/',
];

/** 本地时间戳 `20261219-144500`（本地时间比 UTC 更贴近「这轮是几点跑的」）。 */
function localTimestamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

function usage() {
  return [
    '用法：node scripts/jest-full-logged.mjs [选项] [-- <jest 参数…>]',
    '',
    '选项：',
    '  --log-dir <目录>        日志目录（默认 /tmp）',
    '  --log-file <路径>       日志完整路径（覆盖默认命名）',
    '  --json <路径>           解析结果写 JSON',
    '  --stream                同时把 jest 原始输出打到 stdout',
    '  --no-default-ignores    不追加默认的 3 条 testPathIgnorePatterns',
    '  --jest-bin <路径>       指定 jest 入口',
    '  --heap-mb <MB>          jest worker 堆上限（默认 4096；传 0 = 不加）',
    '  --no-clear-cache        沿用共享 jest 缓存（调试用；验收门禁不得用，见文件头「冷缓存门禁」）',
    '  -h, --help              打用法',
  ].join('\n');
}

function parseArgs(argv) {
  const opts = {
    logDir: '/tmp',
    logFile: null,
    jsonPath: null,
    stream: false,
    defaultIgnores: true,
    jestBin: null,
    heapMb: DEFAULT_JEST_HEAP_MB,
    clearCache: true,
    jestArgs: [],
  };
  let i = 0;
  while (i < argv.length) {
    const arg = argv[i];
    if (arg === '--') {
      opts.jestArgs.push(...argv.slice(i + 1));
      break;
    }
    switch (arg) {
      case '--log-dir':
        opts.logDir = argv[++i];
        break;
      case '--log-file':
        opts.logFile = argv[++i];
        break;
      case '--json':
        opts.jsonPath = argv[++i];
        break;
      case '--jest-bin':
        opts.jestBin = argv[++i];
        break;
      case '--heap-mb':
        opts.heapMb = Number(argv[++i]);
        break;
      case '--no-clear-cache':
        opts.clearCache = false;
        break;
      case '--stream':
        opts.stream = true;
        break;
      case '--no-default-ignores':
        opts.defaultIgnores = false;
        break;
      case '-h':
      case '--help':
        opts.help = true;
        break;
      default:
        // 其余原样交给 jest（例如 --runInBand / -t 名字 / --silent）。
        opts.jestArgs.push(arg);
    }
    i++;
  }
  return opts;
}

function resolveJestBin(explicit) {
  if (explicit) return explicit;
  const local = path.join(REPO_ROOT, 'node_modules', 'jest', 'bin', 'jest.js');
  if (fs.existsSync(local)) return local;
  return null;
}

/**
 * 给子进程算 NODE_OPTIONS：默认把 jest worker 的堆上限抬到 4096MB。
 *
 * why：worker 用机器默认堆上限跑全量时，堆打满 → worker abort → jest 报成
 * 「worker 被 SIGTERM 杀掉 / Test suite failed to run」，红在哪个套件**随机**
 * （死在谁身上就红谁）—— 那是堆上限问题，不是回归（本机首轮实测 6 个套件这样假红）。
 *
 * 只动**这次子进程**的环境变量，不改全局配置；已带 max-old-space-size 的不重复加。
 *
 * @since task_1797670138093_1：实现搬到 scripts/lib/jest-child-env.ts ——
 *   增量快门（scripts/jest-changed-since.mjs）也要用**同一套**堆上限策略，
 *   两边各写一份必然漂移 ⇒ 漂移的后果是「快门假红 / 全量绿」的割裂。
 *   本文件保留 re-export，向后兼容既有引用。
 */
export { buildChildEnv };

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(usage() + '\n');
    return 0;
  }

  const jestBin = resolveJestBin(opts.jestBin);
  if (!jestBin) {
    process.stderr.write('[jest-full-logged] 找不到 jest 入口（node_modules/jest/bin/jest.js），先 npm ci\n');
    return 127;
  }

  const logPath =
    opts.logFile ?? path.join(opts.logDir, `${localTimestamp()}_jest-full.log`);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });

  const jestArgs = [...opts.jestArgs];
  if (opts.defaultIgnores) {
    jestArgs.push('--testPathIgnorePatterns', ...DEFAULT_IGNORE_PATTERNS);
  }

  // 冷缓存门禁（默认开，why 见文件头）：每次跑用全新 --cacheDirectory，跑完即删。
  // 调用方自己显式给了 --cacheDirectory 时尊重之（不另加、也不删调用方的目录）。
  const hasExplicitCacheDir =
    jestArgs.includes('--cacheDirectory') || jestArgs.includes('--cache-directory');
  let freshCacheDir = null;
  if (opts.clearCache && !hasExplicitCacheDir) {
    freshCacheDir = path.join(
      fs.realpathSync(os.tmpdir()),
      `jest-gate-cold-${localTimestamp()}-${process.pid}`,
    );
    jestArgs.push('--cacheDirectory', freshCacheDir);
  }

  process.stderr.write(
    `[jest-full-logged] 日志：${logPath}\n` +
      `[jest-full-logged] jest 参数：${jestArgs.join(' ')}\n` +
      `[jest-full-logged] worker 堆上限：${opts.heapMb > 0 ? `${opts.heapMb}MB` : '（沿用环境默认）'}\n` +
      (freshCacheDir
        ? `[jest-full-logged] 缓存：冷缓存模式（全新目录 ${freshCacheDir}，跑完即删）⇒ 变换缓存不可能命中，套件编译错必重编暴露\n`
        : opts.clearCache
          ? `[jest-full-logged] 缓存：调用方显式指定了 --cacheDirectory，沿用之（冷/暖由调用方保证）\n`
          : '[jest-full-logged] ⚠ --no-clear-cache：沿用共享缓存，本次跑**不保证**冷缓存（ts-jest 缓存命中不重编 ⇒ 套件编译错可能假绿）；验收门禁不得用此档\n'),
  );

  /** 冷缓存目录跑完即删（best effort：删不掉只告警，不影响 jest 退出码透传）。 */
  const cleanupFreshCache = () => {
    if (!freshCacheDir) return;
    try {
      fs.rmSync(freshCacheDir, { recursive: true, force: true });
    } catch (err) {
      process.stderr.write(`[jest-full-logged] 冷缓存目录清理失败（不影响判定）：${err.message}\n`);
    }
  };

  const logStream = fs.createWriteStream(logPath, { flags: 'w' });
  const decoder = new StringDecoder('utf8');
  const startedAt = Date.now();

  const childEnv = buildChildEnv(process.env, opts.heapMb);
  const child = spawn(process.execPath, [jestBin, ...jestArgs], {
    cwd: REPO_ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: childEnv,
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
        process.stderr.write(`[jest-full-logged] 读日志失败：${err.message}\n`);
      }
      const summary = parseJestLog(text);
      const durationMs = Date.now() - startedAt;
      process.stdout.write(
        formatJestSummary(summary, {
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
          JSON.stringify({ logPath, exitCode, durationMs, jestArgs, summary }, null, 2) + '\n',
        );
      }
      cleanupFreshCache();
      process.exit(exitCode);
    });
  };

  child.on('error', (err) => {
    process.stderr.write(`[jest-full-logged] 启动 jest 失败：${err.message}\n`);
    logStream.end(() => {
      cleanupFreshCache();
      process.exit(127);
    });
  });
  child.on('close', (code, signal) => {
    if (signal) {
      process.stderr.write(`[jest-full-logged] jest 被信号 ${signal} 杀掉\n`);
      finish(1);
      return;
    }
    finish(code === null ? 1 : code);
  });

  return undefined;
}

// 只在「直接当脚本跑」时执行；被 import 时不跑（导出纯函数供复用/直测）。
const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main();
