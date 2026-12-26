/**
 * 合并前快门（scripts/jest-changed-since.mjs）的参数契约层
 * ---------------------------------------------------------------------------
 * 为什么要单独拆一个 .ts：快门的**行为契约**（--base 走 changedSince、--files 走
 *   findRelatedTests、默认 ignorePatterns、--passWithNoTests、退出码透传）必须能被
 *   单测直接钉住 ⇒ 纯函数得能被 tests/*.test.ts import。
 *   而 scripts/jest-changed-since.mjs 是 .mjs —— 若让用例直接 import 它，
 *   ts-jest 会把这个 .mjs 拉进 TS 程序，而它 import 的是 './lib/jest-log-parse.ts'
 *   （带 .ts 后缀的相对 import）⇒ TS5097（tsconfig 没开 allowImportingTsExtensions）
 *   ⇒ typecheck:tests 直接红。拆出本文件后：用例 import 的是纯 .ts，.mjs 不进 TS 程序。
 *
 * why 零相对 import：本文件被两条链路消费 ——
 *   ① scripts/jest-changed-since.mjs 用 node 23 的类型剥离直接 import（.ts 后缀相对 import）；
 *   ② tests/jest-changed-since.test.ts 用 ts-jest 编译后 import。
 *   类型剥离只吃「可擦除语法」，本模块必须自洽。
 *
 * 边界：这里只放「算参数 / 查 git」；跑进程、落盘日志、打摘要都在 .mjs 里。
 */

/** 默认基线 ref：与 SPEC 写的一致（合并前对比 master）。 */
export const DEFAULT_BASE = 'origin/master';

/**
 * 与仓内标准门禁一致的 testPathIgnorePatterns（**3 条，全部是结构性排除**，与红绿无关）。
 *
 * why 3 条：仓内 jest.config.js 自身也带同样这 3 条，而 CLI 的 --testPathIgnorePatterns
 *   会**整体覆盖** config 里的那份 ⇒ 这里必须把 config 那份也带上。
 * why 不再带 character-edit / sandbox-whitelist：这两条曾以「任务工作区里恒假红」为由排除，
 *   2026-12-26 在任务 worktree 里实测已全绿（sandbox-whitelist 15/15、character-edit 18/18）
 *   ⇒ 排除项陈旧，留着会遮住真回归（假阴性）⇒ 移除。
 *
 * 与 scripts/jest-full-logged.mjs 同源（两边必须逐字一致）。
 */
export const DEFAULT_IGNORE_PATTERNS = [
  '/node_modules/',
  '/dist/',
  '/tests/texture-management/',
];

/** 快门的命令行选项解析结果。 */
export interface ChangedSinceOptions {
  /** 基线 ref（--base）。 */
  base: string;
  /** 显式指定的改动文件（--files）；非空时走 --findRelatedTests。 */
  files: string[];
  /** 日志目录（--log-dir）。 */
  logDir: string;
  /** 日志完整路径（--log-file）。 */
  logFile: string | null;
  /** 解析结果 JSON 落盘路径（--json）。 */
  jsonPath: string | null;
  /** 是否把 jest 原始输出同时打到 stdout（--stream）。 */
  stream: boolean;
  /** 是否追加默认的 3 条 ignorePatterns（--no-default-ignores 关掉）。 */
  defaultIgnores: boolean;
  /** jest 入口（--jest-bin）。 */
  jestBin: string | null;
  /**
   * jest 子进程的堆上限（MB）（--heap-mb）；<= 0 表示沿用环境默认。
   *
   * why 快门也要给堆上限（@since task_1797670138093_1）：与全量门禁**同一套**策略
   *   （实现见 scripts/lib/jest-child-env.ts，两条链共用同一份事实源）。
   *   本仓实测最重的单个套件在全新 worker 里跑完 heapUsed 就有 698 MB，
   *   而 node 23.11.1 的默认堆上限约 1048 MB ⇒ 只剩 350 MB 余量
   *   ⇒ 快门挑中一个稍重的「相关套件」就可能把 worker 堆打满 ⇒ worker abort
   *   ⇒ jest 报成「Test suite failed to run」的假红 ⇒ 快门把**环境问题**当成回归打回。
   */
  heapMb: number;
  /** 只打印不跑（--dry-run）。 */
  dryRun: boolean;
  /** 打用法（-h/--help）。 */
  help: boolean;
  /** 其余原样转交 jest 的参数。 */
  jestArgs: string[];
}

/** 打用法（CLI 的 --help 输出）。 */
export function usage(): string {
  return [
    '用法：node scripts/jest-changed-since.mjs [选项] [-- <jest 参数…>]',
    '',
    '选项：',
    '  --base <ref>          基线 ref（默认 origin/master）⇒ 走 jest --changedSince',
    '  --files <路径…>       显式指定改动文件 ⇒ 走 jest --findRelatedTests',
    '  --log-dir <目录>      日志目录（默认 /tmp）',
    '  --log-file <路径>     日志完整路径（覆盖默认命名）',
    '  --json <路径>         解析结果写 JSON',
    '  --stream              同时把 jest 的原始输出打到 stdout',
    '  --jest-bin <路径>     指定 jest 入口',
    '  --heap-mb <MB>        jest worker 堆上限（默认 4096；传 0 = 不加，与全量门禁同策略）',
    '  --no-default-ignores  不追加默认的 3 条 testPathIgnorePatterns',
    '  --dry-run             只打印将要执行的 jest 参数与改动文件清单，不跑',
    '  -h, --help            打用法',
  ].join('\n');
}

/**
 * 兜底堆上限（MB）。
 *
 * why 真值不在这里：权威默认在 scripts/lib/jest-child-env.ts 的 DEFAULT_JEST_HEAP_MB
 *   （全量门禁与增量快门共用的**单一事实源**）。
 *   而**本文件不能相对 import 那个 lib** —— 本文件同时被两条链路消费：
 *     ① scripts/jest-changed-since.mjs 用 node 23 的类型剥离直接 import
 *        （node 要求相对 import 带 .ts 后缀）；
 *     ② tests/jest-changed-since.test.ts 用 ts-jest 编译后 import
 *        （TS 侧不允许 .ts 后缀的相对 import，除非开 allowImportingTsExtensions）。
 *   两个要求互相矛盾 ⇒ 本文件必须零相对 import ⇒ 默认值由调用方（.mjs）注入，
 *   这里只留一个兜底常量（调用方没注入时才用）。
 */
export const FALLBACK_JEST_HEAP_MB = 4096;

/**
 * 解析命令行。
 *
 * @param argv - 形参（不含 node 与脚本路径）
 * @param defaults - 调用方注入的默认值（堆上限的真值来自 scripts/lib/jest-child-env.ts）
 */
export function parseArgs(
  argv: string[],
  defaults: { heapMb?: number } = {},
): ChangedSinceOptions {
  const opts: ChangedSinceOptions = {
    base: DEFAULT_BASE,
    files: [],
    logDir: '/tmp',
    logFile: null,
    jsonPath: null,
    stream: false,
    defaultIgnores: true,
    jestBin: null,
    heapMb: defaults.heapMb ?? FALLBACK_JEST_HEAP_MB,
    dryRun: false,
    help: false,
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
      case '--base':
        opts.base = argv[++i];
        break;
      case '--files': {
        // 吃后面所有「不以 - 开头」的参数当路径（--files a b c），直到下一个选项。
        i += 1;
        while (i < argv.length && !argv[i].startsWith('-')) {
          opts.files.push(argv[i]);
          i += 1;
        }
        continue;
      }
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
      case '--stream':
        opts.stream = true;
        break;
      case '--no-default-ignores':
        opts.defaultIgnores = false;
        break;
      case '--dry-run':
        opts.dryRun = true;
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

/** 组装传给 jest 的参数。 */
export interface BuildJestArgsOptions {
  base?: string;
  files?: string[];
  jestArgs?: string[];
  defaultIgnores?: boolean;
  passWithNoTests?: boolean;
  /**
   * 传给 jest 的 --roots（绝对路径列表）。
   *
   * why 要给：jest 算「改动文件」时用 roots 过滤（jest-changed-files 的 includePaths）
   * ⇒ 改动落在 roots 之外的文件**根本不会进 jest 的改动清单** ⇒ 快门看不见它。
   * 仓内 jest.config.js 的 roots 只有 tests/ + src/ + 两个包的 tests/，
   * 而 scripts/ 与两个包的 src/ 里有实打实的逻辑（脚本改动照样能引发回归）⇒ 快门补上这几条。
   */
  roots?: string[];
}

/**
 * 组装传给 jest 的参数。
 *
 * why 这条是纯函数：参数形状就是快门的行为契约，必须能被单测直接钉住。
 *   ① --files 非空 ⇒ ['--findRelatedTests', ...files]（jest 的约定：开关 + 位置参数）；
 *      否则 ⇒ ['--changedSince', base]。
 *      why 不同时给两个：--changedSince 会让 jest 走 onlyChanged 分支，
 *      --findRelatedTests 被忽略（@jest/core SearchSource._getTestPaths）。
 *   ② --passWithNoTests：改动没牵动任何套件 ⇒ 「无事可跑」应判绿，
 *      而不是 jest 默认的「No tests found ⇒ 退出码 1」把快门变成假红。
 *   ③ 默认追加 3 条 ignorePatterns：**全是结构性排除**（非测试产物 / 非 jest 用例），与红绿无关
 *      ⇒ 不影响「红 = 真回归」。曾经以「任务工作区里恒假红」为由排除的 character-edit /
 *      sandbox-whitelist 已于 2026-12-26 实测全绿 ⇒ 移除（留着会遮住真回归）。
 */
export function buildJestArgs(opts: BuildJestArgsOptions = {}): string[] {
  const base = opts.base ?? DEFAULT_BASE;
  const files = opts.files ?? [];
  const jestArgs = opts.jestArgs ?? [];
  const defaultIgnores = opts.defaultIgnores !== false;
  const passWithNoTests = opts.passWithNoTests !== false;
  const roots = opts.roots ?? [];

  const out: string[] = [];
  if (files.length > 0) {
    out.push('--findRelatedTests', ...files);
  } else {
    out.push('--changedSince', base);
  }
  if (passWithNoTests) out.push('--passWithNoTests');
  if (roots.length > 0) out.push('--roots', ...roots);
  if (defaultIgnores) out.push('--testPathIgnorePatterns', ...DEFAULT_IGNORE_PATTERNS);
  out.push(...jestArgs);
  return out;
}
