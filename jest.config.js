/** @type {import('jest').Config} */

// ── pixelfx 库根候选链（拆仓段三b）───────────────────────────────────────────────
// 正本在 stratix-world 检出（STRATIX_WORLD_PATH 优先），仓内 vendor/pixelfx 降级为快照兜底。
// why 在 config 里内联候选链而不是 import scripts/lib/pixelfx-root.ts：本文件是纯 CJS 配置，
//   不能 import TS 文件；链序与判据（<根>/src/core/index.js）同构于该文件，别处漂移靠对齐注释盯。
const { existsSync } = require('node:fs');
const path = require('node:path');

function resolvePixelfxSourceForJest() {
  const hasCore = (candidate) => existsSync(path.join(candidate, 'src', 'core', 'index.js'));
  const repoRoot = path.resolve(__dirname);
  const worldPath = process.env.STRATIX_WORLD_PATH;
  if (worldPath) {
    const candidate = path.resolve(worldPath, 'vendor', 'pixelfx');
    if (!hasCore(candidate)) {
      // 设了 = 意图 ⇒ 硬报错不静默回退（与 scripts/lib/pixelfx-root.ts 同一语义）。
      throw new Error(
        `[jest] STRATIX_WORLD_PATH=${worldPath} 下找不到 vendor/pixelfx` +
          '（判据 <根>/src/core/index.js 不在位）。请指向 stratix-world 检出根，或 unset 该变量。',
      );
    }
    console.log(`[jest] pixelfx 源 = ${candidate}（来源：STRATIX_WORLD_PATH）`);
    return candidate;
  }
  const inRepo = path.join(repoRoot, 'vendor', 'pixelfx');
  const sibling = path.resolve(repoRoot, '..', 'stratix-world', 'vendor', 'pixelfx');
  const source = hasCore(inRepo) ? inRepo : sibling;
  if (!hasCore(source)) {
    throw new Error(
      `[jest] 找不到 pixelfx 库根（已试 ${inRepo} 与 ${sibling}）。` +
        '请设 STRATIX_WORLD_PATH=<stratix-world 检出根>。',
    );
  }
  console.log(
    `[jest] pixelfx 源 = ${source}` +
      (source === inRepo ? '（来源：仓内 vendor/pixelfx 快照兜底）' : '（来源：<本仓父目录>/stratix-world）'),
  );
  return source;
}
const PIXELFX_JEST_ROOT = resolvePixelfxSourceForJest();

module.exports = {
  testEnvironment: 'node',
  roots: ['<rootDir>/tests', '<rootDir>/src', '<rootDir>/packages/task-engine/tests', '<rootDir>/packages/contracts/tests'],
  setupFiles: ['<rootDir>/tests/jest.setup.ts'],
  // Only run Jest unit tests (not Playwright tests)
  testMatch: [
    '**/*.test.ts'
  ],
  // Exclude Playwright test files and tests requiring browser/Phaser
  // why 只剩三条（task_017）：原先排除的 app/api/rts/diagnose spec、design-system、migration、
  // UnifiedOpenClawConnectionManager 测试，其被测源码已随 legacy 删除，忽略项一起清掉（留着就是假覆盖）。
  testPathIgnorePatterns: [
    '/node_modules/',
    '/dist/',
    // 纹理管理测试需要 Phaser/浏览器全局，jest(node env) 跑不了
    '/tests/texture-management/'
  ],
  moduleFileExtensions: ['ts', 'js', 'json'],
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.d.ts',
    '!src/**/index.ts',
    '!src/**/*.test.ts',
    '!src/**/*.spec.ts',
    // why 排除 electron/：主进程只在 electron 运行时里跑，jest(node env) 覆盖它没有意义
    '!src/electron/**',
    'src/stratix-core/state/StratixStateStore.ts',
    'src/stratix-core/retry/RetryPolicyEngine.ts',
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov', 'html'],
  verbose: true,
  // Limit workers: avoid eating all CPU cores (CI=50%, local=2)
  maxWorkers: process.env.CI ? '50%' : 2,
  // worker 内存上限（@since task_1797670138093_1，SPEC mission_1797670120517_4 第 4 项）。
  //
  // 这个数怎么来的（实测依据见 reports/ops/test-infra-20261219.md）：
  //   指标口径 = worker 跑完一个套件后报的 process.memoryUsage().heapUsed
  //   （jest-worker processChild.js 的 PARENT_MESSAGE_MEM_USAGE；jest-runner 把这个值
  //   交给 ChildProcessWorker.checkMemoryUsage —— **不是 RSS，是 JS 堆**）。
  //   实测（--logHeapUsage 全量 973 套件）：
  //     · 全新 worker 跑任意单个套件后 = **678~698 MB**（框架 + ts-jest 预热基线）；
  //       其中最重的三个套件单跑也只有 698 / 684 / 679 MB ⇒ **单套件自身增量只有 ~20 MB**；
  //     · 不设上限时全量跑峰值 = **3054 MB**，末段套件单调爬升（2520→2864 MB，约 +20 MB/套件）
  //       ⇒ 峰值里 **~2.3 GB 是跨套件累积的基线**，不是某个套件吃内存；
  //     · V8 堆上限（jest-full-logged.mjs 给 worker 的 --max-old-space-size=4096）= 4096 MB
  //       ⇒ 无上限时离「worker 堆打满 → abort → jest 报成『套件 failed to run』的假红」只剩 1042 MB。
  // why 取 2 GiB：
  //   · 判据是**套件之间**的空闲检查 ⇒ 峰值 = 上限 + 单套件增量(≈50MB) ≈ 2.1 GB
  //     ⇒ 离 4096 MB 的 abort 线把余量从 1042 MB 拉回到 ~2 GB（这正是「堆打满伪装成假红」的根治点）；
  //   · 回收节奏 = (2048-680)/20 ≈ 68 套件一轮 ⇒ 973 套件 / 2 worker ≈ 每 worker 7 次、全程 ~14 次
  //     ⇒ 代价是每次 ~2 s 的 worker 重启（约 +30 s / 全量），换来堆峰值腰斩；
  //   · 取 2 GiB 而非 3 GiB：3 GiB 只比现状(3054)低一点 ⇒ 仍是「余量 1 GB」的同一档风险；
  //     取 1 GiB：回收太频繁（每 ~16 套件一次）⇒ 白白烧重启时间。
  //   · 用字节数而非 '50%'：百分比随机器总内存漂移（同一条命令在不同机器上行为不同），
  //     字节数让「2 GiB」这件事在任何机器上都是同一件事。
  // 副作用（已知、接受）：jest 在**设了内存上限**时不再走「小规模就 run in band」的快路径
  //   （@jest/core testSchedulerHelper.shouldRunInBand）⇒ 少量套件的快门也会起 worker。
  workerIdleMemoryLimit: 2147483648, // 2 GiB
  testTimeout: 15000,
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@stratix-rts/task-engine$': '<rootDir>/packages/task-engine/src/index.ts',
    // why M1-a：contracts 走源码口径（同 task-engine 先例），jest 不依赖 dist 构建产物。
    '^@stratix/contracts$': '<rootDir>/packages/contracts/src/index.ts',
    '^@stratix-core/(.*)$': '<rootDir>/src/stratix-core/$1',
    // pixelfx 运行时别名 —— 与 vite.config.ts 同一套口径（拆仓段三b 起库根走上面
    //   resolvePixelfxSourceForJest 候选链：world 正本优先，仓内 vendor 快照兜底）。
    // why 要在 jest 里也映射：测试得 import 真实的 pixelfx 源码（ESM），
    //   才能对「代码路由现算帧」与「烘焙帧」做真对比（AP-03）。
    '^pixelfx$': `${PIXELFX_JEST_ROOT}/src/core/index.js`,
    '^pixelfx/fx/(.*)$': `${PIXELFX_JEST_ROOT}/src/fx/$1`
  },
  transformIgnorePatterns: [
    'node_modules/(?!(lowdb)/)',
  ],
  transform: {
    // why 连 .js 一起编译：pixelfx 是**源码进仓的 ESM**（vendor/pixelfx，task_191 / AP-01），
    //   而双路由像素一致性测试要直接 import 它 —— 代码路由的像素就是它算出来的，
    //   不 import 就只能靠 mock 复刻一遍（那等于没测）。
    //   jest(node) 不原生跑 ESM，故让 ts-jest 一并编译 .js（tsconfig.test.json 开了 allowJs）。
    '^.+\\.[tj]s$': ['ts-jest', {
      tsconfig: 'tsconfig.test.json',
      useESM: false
    }]
  }
};
