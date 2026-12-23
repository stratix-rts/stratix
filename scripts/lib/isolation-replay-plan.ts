/**
 * 隔离复跑口径的**纯计划器**（@since task_1797854254594_12）
 * -------------------------------------------------------------------------------------------
 * 干什么：把「隔离复跑 ×2」这件事的口径**钉成一份可核对的计划**（跑哪些命令、按什么顺序、
 *   判据引用哪一节），让「文档里的口径」与「脚本真跑的」逐字同源、不得漂移。
 *
 * 判据的权威出处：docs/MISSION-GOVERNANCE.md § 负载伪红定性判据（隔离复跑 ×2）。
 *
 * 零相对 import（与 scripts/lib/jest-log-parse.ts、scripts/lib/jest-child-env.ts 同纪律）：
 *   本模块被两侧消费 —— ① node 的类型剥离（scripts/isolate-replay-check.mjs 以 .ts 后缀相对 import）；
 *   ② ts-jest（src/app/__tests__/load-false-red-isolation-protocol.test.ts 以无后缀相对 import）。
 *   类型剥离只吃「可擦除语法」⇒ 本模块必须自洽、不能拖别的源文件进来。
 *   （若本模块去相对 import 别的 .ts，tsc 那侧会报 TS5097 —— 没开 allowImportingTsExtensions。）
 */

/** 判据小节标题（文档里必须逐字出现这一行 —— 契约测试据此钉住）。 */
export const ISOLATION_REPLAY_SECTION_HEADING = '## 负载伪红定性判据（隔离复跑 ×2）';

/** 权威口径命令（文档里必须逐字出现这一行 —— 契约测试据此钉住「文档 ⇄ 脚本不漂移」）。 */
export const ISOLATION_REPLAY_CANONICAL_COMMAND = 'node scripts/isolate-replay-check.mjs --rounds 2';

/** 目标套件（仓内相对路径）：指纹套件。
 *  battlefield e2e 套件 @since task_1798026126645_10 已随迁移段二归 stratix-world
 *  （move-manifest.md:445 裁定，主仓文件级删除）⇒ 从本名单除名；其隔离复跑归 world 仓口径。 */
export const ISOLATION_REPLAY_TARGET_SUITES: readonly string[] = [
  'src/app/__tests__/task-engine-source-resolution.test.ts',
];

/**
 * 共享可变路径（复跑期间被**别的进程**改写 ⇒ 那轮结果判不了）。
 *
 * why 是这三条：
 *   · packages/task-engine/dist —— `npm run build:task-engine` 的产物（构建清单是最后一步写的）；
 *     全量 jest 里 browser-node-build-gate 套件会并发重建它 ⇒ 指纹套件读到半成品。
 *   · src/{hud,world,electron} —— dev 回退的**物化副本**（scripts/sync-dev-fallback.mjs）；
 *     任何 `npm run typecheck` / `npm test` 的 pre 钩子都会整树重写它 ⇒ e2e 套件读到半个文件。
 */
export const ISOLATION_REPLAY_SHARED_MUTABLE_PATHS: readonly string[] = [
  'packages/task-engine/dist',
  'src/hud',
  'src/world',
  'src/electron',
];

/** 三条硬条件的标记（文档里必须逐字出现 —— 契约测试据此钉住「判据没被删干净」）。 */
export const ISOLATION_REPLAY_CRITERIA_MARKERS: readonly string[] = [
  '硬条件 ①',
  '硬条件 ②',
  '硬条件 ③',
];

/** 判定三态（负载伪红 / 真红 / 判不了）的词条 —— 术语表与文档共用这一份。 */
export const ISOLATION_REPLAY_VERDICT_TERMS: readonly string[] = [
  '负载伪红',
  '真红',
  '判不了',
];

/** jest 入口（相对仓根；执行时用 process.execPath 起它，避免 npx 的解析开销与网络检查）。 */
export const ISOLATION_REPLAY_JEST_ENTRY = 'node_modules/jest/bin/jest.js';

export interface IsolationReplayOptions {
  /** 复跑轮次（缺省 2 —— 判据要求「×2」）。 */
  readonly rounds?: number;
  /** jest 并发上限（缺省 2；本仓硬约束 ≤2）。 */
  readonly maxWorkers?: number;
  /** 目标套件（缺省 ISOLATION_REPLAY_TARGET_SUITES）。 */
  readonly suites?: readonly string[];
}

/** 一次复跑里的一条命令。 */
export interface IsolationReplayStep {
  /** single = 单套件隔离跑；combined = 两套件合跑。 */
  readonly kind: 'single' | 'combined';
  /** 人话标签（打印用）。 */
  readonly label: string;
  /** 这条命令覆盖的套件。 */
  readonly suites: readonly string[];
  /** 实际 argv（不含解释器 —— 由执行器用 process.execPath 起）。 */
  readonly argv: readonly string[];
  /** 打印出来的命令（原样可跑）。 */
  readonly command: string;
}

/** 一份复跑计划。 */
export interface IsolationReplayPlan {
  readonly rounds: number;
  readonly maxWorkers: number;
  readonly suites: readonly string[];
  readonly steps: readonly IsolationReplayStep[];
  readonly canonicalCommand: string;
}

/** 把 argv 渲染成一行命令（可复制粘贴）。 */
export function formatCommand(argv: readonly string[]): string {
  return argv.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ');
}

function makeStep(
  kind: 'single' | 'combined',
  label: string,
  suites: readonly string[],
  maxWorkers: number,
): IsolationReplayStep {
  const argv = [ISOLATION_REPLAY_JEST_ENTRY, ...suites, `--maxWorkers=${maxWorkers}`];
  return { kind, label, suites, argv, command: formatCommand(argv) };
}

/**
 * 生成复跑计划：每轮 = 「各套件单独跑（隔离）」+「全部套件合跑」。
 *
 * why 单套件先跑：隔离复跑的**定义**就是把目标套件从并发载荷里摘出来；
 *   合跑那一步是**补充证据**（两个套件共享进程时是否互相干扰）。
 */
export function buildIsolationReplayPlan(options: IsolationReplayOptions = {}): IsolationReplayPlan {
  const rounds = Math.max(1, Math.floor(options.rounds ?? 2));
  const maxWorkers = Math.max(1, Math.min(2, Math.floor(options.maxWorkers ?? 2)));
  const suites = options.suites && options.suites.length > 0
    ? [...options.suites]
    : [...ISOLATION_REPLAY_TARGET_SUITES];
  const steps: IsolationReplayStep[] = [];
  for (let round = 0; round < rounds; round += 1) {
    for (const suite of suites) {
      steps.push(makeStep('single', `第 ${round + 1} 轮 · 隔离：${suite}`, [suite], maxWorkers));
    }
    steps.push(makeStep('combined', `第 ${round + 1} 轮 · 合跑：${suites.length} 套件`, suites, maxWorkers));
  }
  return { rounds, maxWorkers, suites, steps, canonicalCommand: ISOLATION_REPLAY_CANONICAL_COMMAND };
}
