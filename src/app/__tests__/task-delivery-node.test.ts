import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';
import { wipCommitSubject } from '../services/task-workspace-lifecycle-node';

/** 与 lifecycle 收尾环逐字同形的快照作者邮箱（判别读口在 task-delivery-node.ts 本地常量）。 */
const WIP_SNAPSHOT_AUTHOR_EMAIL = 'stratix@localhost';

/**
 * 复演场景（mission_1797113821059_71 · G2 类型耦合扫）：
 * worker 把共享类型 `src/app/services/delivery-ping.ts` 的字段必填化并提交，
 * 合同内验证命令（typecheck 代位 `node -e`）全绿 —— 但两个**构造夹具**仍按旧形状构造
 * `DeliveryPing`，ts-jest 编译期就红。本测试证明：
 *   1) 耦合扫选中两个陈旧夹具套件（相对路径 + `@/` 别名两式样）；
 *   2) 聚合命令 `npx jest <suites> --silent` 退出非零 ⇒ G2 红，记录带 kind: 'type-coupling-sweep'；
 *   3) 合同命令失败 ⇒ 不追加耦合扫（合同记录无 kind，内置空白记录仍有 kind）；
 *   4) 空选择 ⇒ 审计不出现 typeCouplingSweep 字段（内置空白检查仍独立留痕）。
 */

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface FixtureRepo {
  readonly root: string;
  readonly baseCommit: string;
}

async function makeFixtureRepo(): Promise<FixtureRepo> {
  // 夹具必须落在仓库树下：聚合命令 `npx jest` 依赖向上找到仓库 node_modules（否则 npx 会尝试联网安装）。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-coupling-sweep-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  const write = async (relative: string, content: string): Promise<void> => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  };
  // 基线：类型字段可选，夹具与之一致 ⇒ 全绿。
  await write('src/app/services/delivery-ping.ts', 'export interface DeliveryPing { note?: string }\n');
  await write('src/app/__tests__/stale-alpha.test.ts', [
    "import { DeliveryPing } from '../services/delivery-ping';",
    "it('alpha 构造旧形状', () => { const ping: DeliveryPing = {}; expect(ping).toEqual({}); });",
    '',
  ].join('\n'));
  await write('src/app/__tests__/stale-beta.test.ts', [
    "import { DeliveryPing } from '@/app/services/delivery-ping';",
    "it('beta 构造旧形状', () => { const ping: DeliveryPing = {}; expect(ping).toEqual({}); });",
    '',
  ].join('\n'));
  await write('tsconfig.json', `${JSON.stringify({
    compilerOptions: {
      target: 'ES2020',
      module: 'commonjs',
      moduleResolution: 'node',
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      baseUrl: '.',
      paths: { '@/*': ['src/*'] },
    },
    include: ['src/**/*'],
  }, null, 2)}\n`);
  await write('jest.config.js', [
    "module.exports = {",
    "  testEnvironment: 'node',",
    "  roots: ['<rootDir>/src'],",
    "  transform: { '^.+\\\\.ts$': 'ts-jest' },",
    "  moduleNameMapper: { '^@/(.*)$': '<rootDir>/src/$1' },",
    "};",
    '',
  ].join('\n'));
  // npx/jest 的二进制解析：mkdtemp 落在仓库 tmp/ 下（.gitignore 第 83 行 `tmp/`，不会污染 git status），
  // Node 与 npx 都会沿目录树向上找到仓库 node_modules。
  await fs.symlink(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  const baseCommit = git(root, ['rev-parse', 'HEAD']);
  return { root, baseCommit };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

async function runReview(fixture: FixtureRepo, contract: {
  readonly verificationCommands: readonly string[];
  readonly allowedPaths: readonly string[];
  readonly forbiddenPaths?: readonly string[];
  /** 交付合同自带的依赖形态豁免登记（@since task_1797274250204_3）。 */
  readonly nodeModulesDependency?: 'symlink' | 'exempt_real';
}, taskId: string, timeoutMs: number, reviewInput?: {
  /** 工作区登记处登记的依赖形态（既有口径）。 */
  readonly nodeModulesDependency?: 'symlink' | 'exempt_real';
}) {
  // 审计文件与 G2 现场同构：写在工作区**外**（仓库 dataDir 布局 task-artifacts/<taskId>/gates/），
  // 否则 untracked 的审计文件本身会触发 write_scope_violation（与 task-post-mortem 夹具同一做法）。
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths ?? [],
      verificationCommands: contract.verificationCommands,
      ...(contract.nodeModulesDependency !== undefined
        ? { nodeModulesDependency: contract.nodeModulesDependency }
        : {}),
    },
    auditPath,
    ...(reviewInput?.nodeModulesDependency !== undefined
      ? { nodeModulesDependency: reviewInput.nodeModulesDependency }
      : {}),
  });
}

describe('G2 类型耦合扫（task-delivery-node 接线）', () => {
  it('共享类型必填化 + 两个陈旧夹具套件：耦合扫选中两个套件，聚合命令红 ⇒ G2 红，kind 可区分', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // worker 的改动：字段必填化并提交（陈旧夹具不更新 ⇒ ts-jest 编译红）。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string; required: string }\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'make field required']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_1797114243802_63_repro', 180_000);

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      expect(review.audit.verification).toHaveLength(3);
      const [contractRecord, whitespaceRecord, sweepRecord] = review.audit.verification;
      expect(contractRecord?.exitCode).toBe(0);
      expect('kind' in contractRecord ? contractRecord.kind : undefined).toBeUndefined();
      expect(whitespaceRecord && 'kind' in whitespaceRecord ? whitespaceRecord.kind : undefined).toBe('builtin-whitespace');
      expect(whitespaceRecord?.exitCode).toBe(0);
      expect(sweepRecord && 'kind' in sweepRecord ? sweepRecord.kind : undefined).toBe('type-coupling-sweep');
      expect(sweepRecord?.exitCode).not.toBe(0);
      const sweep = (review.audit as { typeCouplingSweep?: { status: string; suites: readonly string[]; truncated: boolean } }).typeCouplingSweep;
      expect(sweep?.status).toBe('appended');
      expect(sweep?.suites).toEqual([
        'src/app/__tests__/stale-alpha.test.ts',
        'src/app/__tests__/stale-beta.test.ts',
      ]);
      expect(sweep?.truncated).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 300_000);

  it('合同命令失败 ⇒ 不追加耦合扫：合同记录不带 kind，内置记录独立留痕', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string; required: string }\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'make field required']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(3)"'],
      }, 'task_1797114243802_63_contract_fail', 30_000);

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      expect(review.audit.verification).toHaveLength(2);
      const [contractRecord, whitespaceRecord] = review.audit.verification;
      expect('kind' in contractRecord ? contractRecord.kind : undefined).toBeUndefined();
      expect(whitespaceRecord && 'kind' in whitespaceRecord ? whitespaceRecord.kind : undefined).toBe('builtin-whitespace');
      expect(Object.keys(review.audit).some((key) => key === 'typeCouplingSweep')).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('空选择（改动文件不被任何套件引用）⇒ 不追加耦合扫字段，G2 照常 passed', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/standalone.ts'),
        'export const standalone = 1;\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'add standalone module']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_1797114243802_63_empty_selection', 30_000);

      expect(review.status).toBe('passed');
      expect(review.audit.verification).toHaveLength(2);
      expect(Object.keys(review.audit).some((key) => key === 'typeCouplingSweep')).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('改动仅落在测试文件 ⇒ 不追加：无扫描入口，审计无耦合扫字段', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(
        path.join(fixture.root, 'src/app/__tests__/stale-alpha.test.ts'),
        [
          "import { DeliveryPing } from '../services/delivery-ping';",
          "it('alpha 改动自身但仍是旧形状', () => { const ping: DeliveryPing = {}; expect(ping).toEqual({}); });",
          '',
        ].join('\n'),
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'test-only change']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/__tests__'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_1797114243802_63_test_only', 30_000);

      expect(review.status).toBe('passed');
      expect(review.audit.verification).toHaveLength(2);
      expect(Object.keys(review.audit).some((key) => key === 'typeCouplingSweep')).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('追加集全绿 ⇒ G2 passed，追加记录带 kind: type-coupling-sweep 且 exitCode 0', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 改动是纯增量（不破坏任何构造形状）：引用它的套件编译且断言都过。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string }\nexport const pingVersion = 2;\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fixture.root, 'src/app/__tests__/fresh.test.ts'),
        [
          "import { pingVersion } from '../services/delivery-ping';",
          "it('引用增量改动', () => { expect(pingVersion).toBe(2); });",
          '',
        ].join('\n'),
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'appenditive change']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services', 'src/app/__tests__'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_1797114243802_63_green_append', 180_000);

      expect(review.status).toBe('passed');
      expect(review.audit.verification).toHaveLength(3);
      const sweepRecord = review.audit.verification[2];
      expect(sweepRecord && 'kind' in sweepRecord ? sweepRecord.kind : undefined).toBe('type-coupling-sweep');
      expect(sweepRecord?.exitCode).toBe(0);
      const sweep = (review.audit as { typeCouplingSweep?: { status: string; suites: readonly string[] } }).typeCouplingSweep;
      expect(sweep?.status).toBe('appended');
      expect(sweep?.suites).toEqual([
        'src/app/__tests__/fresh.test.ts',
        'src/app/__tests__/stale-alpha.test.ts',
        'src/app/__tests__/stale-beta.test.ts',
      ]);
      expect(sweep?.suites).toContain('src/app/__tests__/fresh.test.ts');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 300_000);
});

describe('G2 内置提交空白检查', () => {
  it('提交内行尾空格 ⇒ verification_failed，内置记录点名文件:行并写入 delivery.json', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string } \n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'commit trailing whitespace']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_builtin_whitespace_failed', 30_000);

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      expect(review.audit.verification).toHaveLength(2);
      const record = review.audit.verification[1] as typeof review.audit.verification[number] & {
        kind?: string;
        locations?: readonly string[];
      };
      expect(record).toMatchObject({
        kind: 'builtin-whitespace',
        command: `git diff --check ${fixture.baseCommit}..HEAD`,
        locations: ['src/app/services/delivery-ping.ts:1'],
      });
      expect(record.exitCode).not.toBe(0);
      expect(record.stdout).toContain('src/app/services/delivery-ping.ts:1: trailing whitespace.');
      expect(record.stdout).toContain('未跟踪文件：skip');

      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as {
        verification: Array<{ kind?: string; command: string; locations?: readonly string[] }>;
      };
      expect(persisted.verification[0]?.kind).toBeUndefined();
      expect(persisted.verification[1]).toMatchObject({
        kind: 'builtin-whitespace',
        command: `git diff --check ${fixture.baseCommit}..HEAD`,
        locations: ['src/app/services/delivery-ping.ts:1'],
      });
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('干净提交的内置检查仍绿，合同内未跟踪另判未提交，显式 diff --check 原样保留', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/standalone.ts'),
        'export const standalone = 1;\n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'clean committed change']);
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/untracked.txt'),
        'not committed \n',
        'utf8',
      );

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['git diff --check'],
      }, 'task_builtin_whitespace_clean', 30_000);

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('untracked_not_committed');
      expect(review.audit.untrackedNotCommitted).toEqual(['src/app/services/untracked.txt']);
      expect(review.audit.verification).toHaveLength(2);
      const [contractRecord, builtinRecord] = review.audit.verification as Array<
        typeof review.audit.verification[number] & { kind?: string; locations?: readonly string[] }
      >;
      expect(contractRecord).toMatchObject({ command: 'git diff --check', exitCode: 0 });
      expect(contractRecord.kind).toBeUndefined();
      expect(builtinRecord).toMatchObject({
        kind: 'builtin-whitespace',
        command: `git diff --check ${fixture.baseCommit}..HEAD`,
        exitCode: 0,
        locations: [],
      });
      expect(builtinRecord.stdout).toContain('未跟踪文件：skip');
      expect(builtinRecord.stdout).toContain('不执行 git add -N');
      expect(builtinRecord.stdout).not.toContain('untracked.txt:1');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});

describe('G2 node_modules 实目录门禁', () => {
  it('实目录且无豁免 ⇒ failed / node_modules_real_directory，审计点名路径', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.rm(path.join(fixture.root, 'node_modules'));
      await fs.mkdir(path.join(fixture.root, 'node_modules'));

      const review = await runReview(fixture, {
        allowedPaths: ['src/app', 'node_modules'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_node_modules_real_rejected', 30_000);

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('node_modules_real_directory');
      expect(review.audit.nodeModules).toEqual({
        status: 'real_directory',
        path: path.join(fixture.root, 'node_modules'),
        exemption: null,
      });
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('实目录与写范围越界同时存在时，既有 write_scope_violation 优先', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.rm(path.join(fixture.root, 'node_modules'));
      await fs.mkdir(path.join(fixture.root, 'node_modules'));
      // 越界文件必须走 committed 腿：untracked 合同外文件已改单列留痕（R2 修面），
      // 不再触发 write_scope_violation；本测试守护的是「优先级」语义本身。
      await fs.writeFile(path.join(fixture.root, 'outside.txt'), 'outside\n');
      git(fixture.root, ['add', '--', 'outside.txt']);
      git(fixture.root, ['commit', '-m', 'out of scope']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app', 'node_modules'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_node_modules_scope_priority', 30_000);

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(review.audit.writeScope.violations).toEqual(['outside.txt']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('node_modules 不存在时维持 passed', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.rm(path.join(fixture.root, 'node_modules'));

      const review = await runReview(fixture, {
        allowedPaths: ['src/app', 'node_modules'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_node_modules_missing_passed', 30_000);

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.nodeModules).toBeUndefined();
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('实目录 + 交付合同自带豁免登记 ⇒ 放行（合同即豁免登记）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.rm(path.join(fixture.root, 'node_modules'));
      await fs.mkdir(path.join(fixture.root, 'node_modules'));

      const review = await runReview(fixture, {
        allowedPaths: ['src/app', 'node_modules'],
        verificationCommands: ['node -e "process.exit(0)"'],
        nodeModulesDependency: 'exempt_real',
      }, 'task_node_modules_contract_exempt', 30_000);

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.nodeModules).toEqual({
        status: 'real_directory',
        path: path.join(fixture.root, 'node_modules'),
        exemption: 'exempt_real',
      });
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('实目录 + 工作区登记处豁免 ⇒ 放行（既有口径不变）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.rm(path.join(fixture.root, 'node_modules'));
      await fs.mkdir(path.join(fixture.root, 'node_modules'));

      const review = await runReview(fixture, {
        allowedPaths: ['src/app', 'node_modules'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_node_modules_registry_exempt', 30_000, { nodeModulesDependency: 'exempt_real' });

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.nodeModules?.exemption).toBe('exempt_real');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('正常软链形态 ⇒ 审计不出现 node_modules 字段，行为逐字不变', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 夹具默认把 node_modules 软链到仓库依赖（正常形态）。
      expect((await fs.lstat(path.join(fixture.root, 'node_modules'))).isSymbolicLink()).toBe(true);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app', 'node_modules'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_node_modules_symlink_unchanged', 30_000);

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.nodeModules).toBeUndefined();
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});

/**
 * 门禁失败归因（mission_1796730330096_11 · P2）：
 *   1) stdout 被 64KB 截断时，failureSummary 仍含失败套件 / 用例 / 汇总行（提取自**完整**输出）；
 *   2) 合同命令失败 ⇒ 同环境自动复跑一次：复跑绿 ⇒ 任务照常 completed，但两次结果都留档；
 *   3) 复跑仍红 ⇒ failed，且 rerun 在审计里；
 *   4) 确定性命令（内置空白检查 / 写范围判定）不参与复跑。
 */

interface AuditRecordWithExtras {
  readonly kind?: string;
  readonly locations?: readonly string[];
  readonly exitCode?: number;
  readonly timedOut?: boolean;
  readonly stdout?: string;
  readonly stderr?: string;
  readonly stdoutTruncated?: boolean;
  readonly stderrTruncated?: boolean;
  readonly failureSummary?: {
    readonly format: string;
    readonly failedSuites: readonly string[];
    readonly failedTests: readonly string[];
    readonly summaryLines: readonly string[];
    readonly tailLines: readonly string[];
    readonly stderrTailLines: readonly string[];
  };
  readonly rerun?: {
    readonly exitCode: number;
    readonly timedOut: boolean;
    readonly stdout: string;
    readonly stderr: string;
    readonly failureSummary?: { readonly format: string };
  };
}

async function runReviewWithOptions(
  fixture: FixtureRepo,
  contract: {
    readonly verificationCommands: readonly string[];
    readonly allowedPaths: readonly string[];
    readonly forbiddenPaths?: readonly string[];
  },
  taskId: string,
  options: { readonly timeoutMs: number; readonly maxOutputChars?: number },
) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({
    timeoutMs: options.timeoutMs,
    ...(options.maxOutputChars ? { maxOutputChars: options.maxOutputChars } : {}),
  })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths ?? [],
      verificationCommands: contract.verificationCommands,
    },
    auditPath,
  });
}

/** 生成一条 jest 形态的假输出命令（`FAIL` 行 / `✕` 用例行 / `Tests`·`Test Suites` 汇总）。 */
function fakeJestCommand(output: string, exitCode: number): string {
  const code = `console.log(${JSON.stringify(output)});process.exit(${exitCode})`;
  return `node -e ${JSON.stringify(code)}`;
}

/**
 * 偶发红夹具命令：每次执行往计数器文件追加一个字节；
 * 第 1 次退出 `firstExitCode`（红），第 2 次起退出 0（绿）。
 */
function flakyCommand(counterPath: string, firstExitCode: number): string {
  const counter = JSON.stringify(counterPath);
  const code = [
    "const fs=require('fs');",
    `fs.appendFileSync(${counter},'x');`,
    `const n=fs.readFileSync(${counter},'utf8').length;`,
    `process.exit(n>1?0:${firstExitCode});`,
  ].join('');
  return `node -e ${JSON.stringify(code)}`;
}

/** 恒红夹具命令：每次执行都往计数器追加一个字节并退出 `exitCode`。 */
function alwaysRedCommand(counterPath: string, exitCode: number): string {
  const counter = JSON.stringify(counterPath);
  const code = [
    "const fs=require('fs');",
    `fs.appendFileSync(${counter},'x');`,
    `process.exit(${exitCode});`,
  ].join('');
  return `node -e ${JSON.stringify(code)}`;
}

async function readCounter(counterPath: string): Promise<number> {
  try {
    return (await fs.readFile(counterPath, 'utf8')).length;
  } catch {
    return 0;
  }
}

describe('门禁失败归因：结构化摘要 + 偶发红复跑留证', () => {
  it('stdout 被截断时 failureSummary 仍含失败套件、用例清单与 Tests/Test Suites 汇总行', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const jestOutput = [
        'x'.repeat(2000),
        'FAIL src/app/__tests__/alpha.test.ts',
        '  ✕ alpha 用例名 (3 ms)',
        'FAIL src/app/__tests__/beta.test.ts',
        '  ✕ beta 用例名 (1 ms)',
        'Tests:       2 failed, 1 passed, 3 total',
        'Test Suites: 2 failed, 1 passed, 3 total',
      ].join('\n');

      const review = await runReviewWithOptions(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: [fakeJestCommand(jestOutput, 1)],
      }, 'task_failure_summary_truncated', { timeoutMs: 30_000, maxOutputChars: 800 });

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      const contractRecord = review.audit.verification[0] as AuditRecordWithExtras;
      // 原样 stdout 字段确实被截断：FAIL 行与汇总行都被吃掉。
      expect(contractRecord.stdoutTruncated).toBe(true);
      expect(contractRecord.stdout).not.toContain('Test Suites:');
      expect(contractRecord.stdout).not.toContain('alpha.test.ts');
      // 但结构化摘要从**完整**输出里提取，仍带全套归因。
      expect(contractRecord.failureSummary?.format).toBe('jest');
      expect(contractRecord.failureSummary?.failedSuites).toEqual([
        'src/app/__tests__/alpha.test.ts',
        'src/app/__tests__/beta.test.ts',
      ]);
      expect(contractRecord.failureSummary?.failedTests).toEqual([
        '✕ alpha 用例名 (3 ms)',
        '✕ beta 用例名 (1 ms)',
      ]);
      expect(contractRecord.failureSummary?.summaryLines).toEqual([
        'Tests:       2 failed, 1 passed, 3 total',
        'Test Suites: 2 failed, 1 passed, 3 total',
      ]);
      // 摘要也随审计落盘（父会话读得到）。
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as {
        verification: AuditRecordWithExtras[];
      };
      expect(persisted.verification[0]?.failureSummary?.summaryLines).toContain(
        'Test Suites: 2 failed, 1 passed, 3 total',
      );
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('合同命令偶发红 ⇒ 自动复跑一次；复跑绿 ⇒ 任务照常 completed，两次结果都留档', async () => {
    const fixture = await makeFixtureRepo();
    const counterDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-flaky-counter-'));
    const counterPath = path.join(counterDir, 'counter');
    try {
      const review = await runReviewWithOptions(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: [flakyCommand(counterPath, 1)],
      }, 'task_flaky_rerun_green', { timeoutMs: 30_000 });

      // 复跑绿 ⇒ 门禁放行（任务照常 completed）。
      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      // 复跑最多一次：命令总共跑了 2 次，不是无限重试。
      expect(await readCounter(counterPath)).toBe(2);

      const contractRecord = review.audit.verification[0] as AuditRecordWithExtras;
      // 首跑红了（留证据），判定取第二次。
      expect(contractRecord.exitCode).toBe(1);
      expect(contractRecord.failureSummary).toBeDefined();
      expect(contractRecord.rerun?.exitCode).toBe(0);
      expect(contractRecord.rerun?.timedOut).toBe(false);

      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as {
        verification: AuditRecordWithExtras[];
      };
      expect(persisted.verification[0]?.rerun?.exitCode).toBe(0);
    } finally {
      await fs.rm(counterDir, { recursive: true, force: true });
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('复跑仍红 ⇒ failed，且 rerun 在审计里（两次都红都留证据）', async () => {
    const fixture = await makeFixtureRepo();
    const counterDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-flaky-counter-'));
    const counterPath = path.join(counterDir, 'counter');
    try {
      const review = await runReviewWithOptions(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: [alwaysRedCommand(counterPath, 1)],
      }, 'task_flaky_rerun_red', { timeoutMs: 30_000 });

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      expect(await readCounter(counterPath)).toBe(2);

      const contractRecord = review.audit.verification[0] as AuditRecordWithExtras;
      expect(contractRecord.exitCode).toBe(1);
      expect(contractRecord.rerun?.exitCode).toBe(1);
      expect(contractRecord.rerun?.failureSummary).toBeDefined();

      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as {
        verification: AuditRecordWithExtras[];
      };
      expect(persisted.verification[0]?.rerun?.exitCode).toBe(1);
    } finally {
      await fs.rm(counterDir, { recursive: true, force: true });
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('确定性命令不参与复跑：内置空白检查红了也不复跑，通过的合同命令也不复跑', async () => {
    const fixture = await makeFixtureRepo();
    const counterDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-flaky-counter-'));
    const counterPath = path.join(counterDir, 'counter');
    try {
      // 提交内行尾空格 ⇒ 内置空白检查（确定性命令）红。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string } \n',
        'utf8',
      );
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'commit trailing whitespace']);

      const review = await runReviewWithOptions(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: [flakyCommand(counterPath, 0)],
      }, 'task_deterministic_no_rerun', { timeoutMs: 30_000 });

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      // 合同命令本身绿 ⇒ 只跑了一次（没有复跑）。
      expect(await readCounter(counterPath)).toBe(1);
      const [contractRecord, builtinRecord] = review.audit.verification as readonly AuditRecordWithExtras[];
      expect(contractRecord.rerun).toBeUndefined();
      // 内置空白检查是确定性命令 ⇒ 红了也不复跑（但仍有失败摘要可读）。
      expect(builtinRecord?.kind).toBe('builtin-whitespace');
      expect(builtinRecord?.exitCode).not.toBe(0);
      expect(builtinRecord?.rerun).toBeUndefined();
      expect(builtinRecord?.failureSummary?.tailLines.join('\n')).toContain('trailing whitespace');
    } finally {
      await fs.rm(counterDir, { recursive: true, force: true });
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});

/**
 * 通道工具产物目录排除（.git-shadow 误伤案 · mission_1797264638403_134）：
 * 枚举机理（task_1797258412245_52 取证 + 本地 git 实测复验）：`git ls-files --others` 对普通目录
 * 逐文件枚举，对内嵌 `.git` 的目录折叠成单条「名/」带尾斜杠条目。dsh 通道快照机制留下的
 * `.git-shadow/`（内嵌一个真 `.git`）恰好落进这个折叠形状，被写范围审计判成「可疑提交」冤死干净交付。
 * 守卫口径：
 *   ① 内嵌 .git 的工具产物目录折叠条目不计入 changes、不触发判罚（审计留痕 toolArtifactExclusions）；
 *   ② 同名模式不误伤：业务目录里无 .git 的同名普通子目录照旧逐文件枚举、越界照旧判罚；
 *   ③ 写范围外的普通业务文件越界语义不变（既有 failureCode 全保留）。
 */
describe('通道工具产物目录排除（.git-shadow 误伤案）', () => {
  it('内嵌 .git 的工具产物目录折叠条目 ⇒ 不计入 changes、不触发判罚，审计留痕排除清单', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 模拟 dsh 通道工具产物：worktree 里出现内嵌**真仓库**的 .git-shadow 目录。
      // why 真 git init：git 只对「内嵌合法仓库」的目录折叠成单条「名/」条目；
      // 手搓的假 .git（只有 HEAD 文件）不构成仓库，git 会照常逐文件枚举其内部（语义是普通文件）。
      git(fixture.root, ['init', '-q', '--', '.git-shadow']);
      await fs.writeFile(path.join(fixture.root, '.git-shadow', 'workspace.json'), '{}\n', 'utf8');

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_tool_artifact_shadow_excluded', 30_000);

      // git 确实把它折叠成单条「名/」条目（枚举机理成立，排除才有意义）。
      expect(git(fixture.root, ['ls-files', '--others', '--exclude-standard'])).toContain('.git-shadow/');
      // 干净交付放行：折叠条目被排除，不判 write_scope_violation。
      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.writeScope.status).toBe('passed');
      expect(review.audit.changes).toEqual([]);
      // 排除必须留痕（父会话复核时看得见豁免了什么）。
      expect((review.audit as { toolArtifactExclusions?: readonly string[] }).toolArtifactExclusions)
        .toEqual(['.git-shadow/']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('同名模式不误伤：业务目录里无 .git 的同名普通子目录照旧逐文件枚举、越界照旧判罚', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 无 .git 的同名普通目录：git 逐文件枚举它内部的文件（不会折叠成「名/」）。
      await fs.mkdir(path.join(fixture.root, '.git-shadow'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, '.git-shadow', 'notes.md'), 'plain dir\n', 'utf8');
      // 写范围外再放一个普通业务文件，确认越界判定语义没有被排除逻辑放松。
      await fs.writeFile(path.join(fixture.root, 'outside.txt'), 'outside\n', 'utf8');
      // outside.txt 走 committed 腿，notes.md 保持 untracked；两腿都越界判死，
      // 逐文件枚举探针仍经 observed_untracked 对照（不折叠、排除逻辑不碰它）。
      git(fixture.root, ['add', '--', 'outside.txt']);
      git(fixture.root, ['commit', '-m', 'out of scope plain shadow']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_tool_artifact_plain_shadow_caught', 30_000);

      // 无 .git ⇒ 不折叠 ⇒ 枚举出逐文件条目，排除逻辑不碰它（探针与生产枚举同一条命令，无 --directory）。
      expect(git(fixture.root, ['ls-files', '--others', '--exclude-standard']))
        .toContain('.git-shadow/notes.md');
      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      // committed 与 untracked 两腿都判死；observed_untracked 只含未提交的 notes.md。
      expect(review.audit.writeScope.violations).toEqual(['.git-shadow/notes.md', 'outside.txt']);
      expect(review.audit.observed_untracked).toEqual(['.git-shadow/notes.md']);
      // 确有排除才写字段：这次零排除 ⇒ 审计不出现 toolArtifactExclusions（形状不变）。
      expect(Object.keys(review.audit).some((key) => key === 'toolArtifactExclusions')).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('排除判据以「内嵌 .git」为准而非目录名：任意名字的内嵌仓库目录都被排除，业务交付不受影响', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 反向守卫：内嵌真仓库的目录即使不叫 .git-shadow 也排除（识别特征是内嵌 .git，不是名字）。
      git(fixture.root, ['init', '-q', '--', 'snapshots']);
      await fs.writeFile(path.join(fixture.root, 'snapshots', 'payload.json'), '{}\n', 'utf8');
      // 写范围内放一个普通业务改动，确认正常交付不受排除逻辑影响。
      // why 显式路径提交：git add -A 会试图把无提交的内嵌仓库当 gitlink 索引而报错，
      // 真实 worker 提交的也是具名文件，与生产形态一致。
      await fs.writeFile(path.join(fixture.root, 'src/app/services/standalone.ts'), 'export const ok = 1;\n', 'utf8');
      git(fixture.root, ['add', '--', 'src/app/services/standalone.ts']);
      git(fixture.root, ['commit', '-m', 'business change']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_tool_artifact_any_name_embedded_git', 30_000);

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.changes).toEqual(['src/app/services/standalone.ts']);
      expect((review.audit as { toolArtifactExclusions?: readonly string[] }).toolArtifactExclusions)
        .toEqual(['snapshots/']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});

/**
 * 写范围判官的**有效基点**（事故 task_1797507513286_35 · 合法前移基点被误判越界）。
 *
 * 事故形状：worker 合法把分支建到比**登记基点更新**的集成分支提交上（把 master 的新提交
 *   并进自己的分支），登记基点还停在更旧的提交 ⇒ 基点相对差异（①）里混进 master 自己的
 *   历史增量（事故现场：M0-2 的 3 个 repo-split 文件被判 write_scope_violation），
 *   而共同祖先口径（③）算出来的「只见 worker 自身提交」那批差量**没被判定采用**。
 *
 * 本守卫钉住的裁决：
 *   1) 方向一（共同祖先领先 = worker 合法前移基点）⇒ 以共同祖先为**有效基点**重算差量：
 *      worker 自己的越界照判、master 自己的历史增量不误伤；
 *   2) 方向一里 worker 全部合规 ⇒ 干净交付照常放行（master 增量不再把交付判死）；
 *   3) 方向二（共同祖先不比登记基点更新）⇒ 维持现闸：③ 跳过、有效基点仍是登记基点，
 *      master 增量照旧判越界（保守：判不了 ≠ 判没了）；
 *   4) 证据口径不变：`audit.changes` 仍是**登记基点相对差异**（master 增量照旧在列）。
 */

interface EffectiveBaselineFixture {
  /** 源检出（集成分支所在处；它的 HEAD 就是集成分支头）。 */
  readonly sourceRoot: string;
  /** 根提交（比登记基点更旧；用来构造「共同祖先更旧」的形态）。 */
  readonly rootCommit: string;
  /** 登记基点（合同 baseCommit，比集成分支头旧）。 */
  readonly registeredBase: string;
  /** 集成分支头（master 自己的增量所在）。 */
  readonly integrationHead: string;
}

/** 夹具：根提交 C0 → 登记基点 A（合同外老文件）→ 集成分支头 B（合同外 master 增量）。 */
async function makeEffectiveBaselineFixture(prefix: string): Promise<EffectiveBaselineFixture> {
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const sourceRoot = await fs.mkdtemp(path.join(parent, prefix));
  git(sourceRoot, ['init', '-b', 'integration']);
  git(sourceRoot, ['config', 'user.email', 'stratix@example.invalid']);
  git(sourceRoot, ['config', 'user.name', 'Stratix Test']);
  const write = async (relative: string, content: string): Promise<void> => {
    const target = path.join(sourceRoot, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  };
  // 根提交：合同内的一份报告。
  await write('reports/perf/measure.md', '# 测量口径\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'root']);
  const rootCommit = git(sourceRoot, ['rev-parse', 'HEAD']);
  // 登记基点：合同外的老文件（master 的历史面）。
  await write('src/app/services/pool-guard.ts', 'export const POOL_GUARD_V0 = 1;\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'registered base']);
  const registeredBase = git(sourceRoot, ['rev-parse', 'HEAD']);
  // 集成分支头：master 自己的增量（合同外；事故里就是 M0-2 的 repo-split 文件那类路径）——
  // 一条新增、一条改写，两种形态都进得去「基点相对差异」里。
  await write('src/app/services/pool-guard.ts', 'export const POOL_GUARD_V1 = 2;\n');
  await write('docs/repo-split/move-manifest.md', '# 拆仓清单\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'master increment']);
  const integrationHead = git(sourceRoot, ['rev-parse', 'HEAD']);
  return { sourceRoot, rootCommit, registeredBase, integrationHead };
}

/** 从给定提交长出一条交付工作树（linked worktree；源检出的 HEAD 留在集成分支头上）。 */
function addDeliveryWorktree(fixture: EffectiveBaselineFixture, branch: string, from: string): string {
  const deliveryCwd = path.join(fixture.sourceRoot, 'delivery');
  git(fixture.sourceRoot, ['worktree', 'add', '-b', branch, deliveryCwd, from]);
  return deliveryCwd;
}

/**
 * 在交付工作树里落一个**与生产逐字同形**的 WIP 快照提交（收尾环同款双特征）：
 * 主题 = `chore(stratix): WIP <taskId>`、作者邮箱 = `stratix@localhost`。
 * 快照基点链上溯套件的既有用例原本用裸 `snapshot wip` 主题造「快照」，那是
 * 非生产形状；本单给方向一闸加了快照基点判别（b 闸）后，夹具必须同步成真形状，
 * 否则测的是「闸把非快照提交误当快照」的反向世界。taskId 取套件内常量即可 ——
 * 判别函数认格式前缀 + 作者邮箱，不认具体 id（快照可能来自任一前序任务）。
 */
function commitWipSnapshot(deliveryCwd: string, taskId: string): string {
  git(deliveryCwd, [
    '-c', 'user.name=Stratix', '-c', `user.email=${WIP_SNAPSHOT_AUTHOR_EMAIL}`,
    'commit', '-m', wipCommitSubject(taskId),
  ]);
  return git(deliveryCwd, ['rev-parse', 'HEAD']);
}

/** 合同：只允许 reports/perf；其余路径（含 master 自己的增量）一律合同外。 */
const EFFECTIVE_BASELINE_CONTRACT = {
  allowedPaths: ['reports/perf'],
  forbiddenPaths: [] as string[],
  verificationCommands: ['node -e "process.exit(0)"'],
};

async function reviewEffectiveBaseline(deliveryCwd: string, baseCommit: string, taskId: string) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
    taskId,
    cwd: deliveryCwd,
    baseCommit,
    contract: EFFECTIVE_BASELINE_CONTRACT,
    auditPath,
  });
}

describe('G2 写范围判官 · 有效基点两向语义（合法前移基点不误伤）', () => {
  it('共同祖先领先（worker 合法前移基点）⇒ 以共同祖先为有效基点：worker 越界照判、master 增量不误伤', async () => {
    const fixture = await makeEffectiveBaselineFixture('write-scope-effective-base-forward-');
    try {
      // 交付分支建在**比登记基点更新**的集成分支头上（worker 合法前移基点）。
      const deliveryCwd = addDeliveryWorktree(fixture, 'stratix/task-forward', fixture.integrationHead);
      await fs.writeFile(
        path.join(deliveryCwd, 'reports/perf/measure.md'),
        '# 测量口径（本次交付）\n',
        'utf8',
      );
      // worker 自己的合同外改动（必须照判）。
      await fs.writeFile(
        path.join(deliveryCwd, 'src/app/services/worker-guard.ts'),
        'export const WORKER_GUARD = 1;\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'worker delivery']);

      const result = await reviewEffectiveBaseline(
        deliveryCwd,
        fixture.registeredBase,
        'write_scope_effective_base_forward',
      );

      // worker 自己的越界照判（既有失败码词汇表不动）。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/worker-guard.ts');
      // master 自己的历史增量不误伤（事故里被误判的正是这类路径）。
      expect(result.audit.writeScope.violations).not.toContain('docs/repo-split/move-manifest.md');
      // 留痕：共同祖先 = 有效基点（判定按共同祖先口径走）。
      expect(result.audit.baselineDrift?.mergeBase).toBe(fixture.integrationHead);
      expect(result.audit.baselineDrift?.effectiveBase).toBe(fixture.integrationHead);
      // 证据口径不变：audit.changes 仍是登记基点相对差异（master 增量照旧在列）。
      expect(result.audit.changes).toContain('docs/repo-split/move-manifest.md');
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);

  it('共同祖先领先 + worker 全部合规 ⇒ 干净交付照常放行（master 增量不再把交付判死）', async () => {
    const fixture = await makeEffectiveBaselineFixture('write-scope-effective-base-clean-');
    try {
      const deliveryCwd = addDeliveryWorktree(fixture, 'stratix/task-clean', fixture.integrationHead);
      await fs.writeFile(
        path.join(deliveryCwd, 'reports/perf/measure.md'),
        '# 测量口径（本次交付）\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'worker delivery']);

      const result = await reviewEffectiveBaseline(
        deliveryCwd,
        fixture.registeredBase,
        'write_scope_effective_base_clean',
      );

      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      expect(result.audit.writeScope.status).toBe('passed');
      expect(result.audit.writeScope.violations).toEqual([]);
      // 证据口径不变：登记基点相对差异里仍有 master 的增量（但它不参与判罚）。
      expect(result.audit.changes).toContain('docs/repo-split/move-manifest.md');
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);

  it('共同祖先比登记基点更旧 ⇒ 维持现闸（③ 跳过、有效基点仍是登记基点），master 增量照旧判越界', async () => {
    const fixture = await makeEffectiveBaselineFixture('write-scope-effective-base-stale-');
    try {
      // 交付分支从**更旧**的根提交长出 ⇒ 共同祖先 = 根提交（比登记基点更旧）。
      const deliveryCwd = addDeliveryWorktree(fixture, 'stratix/task-stale', fixture.rootCommit);
      await fs.writeFile(
        path.join(deliveryCwd, 'reports/perf/measure.md'),
        '# 测量口径（本次交付）\n',
        'utf8',
      );
      // 这条分支从根提交长出，src/app/services 目录还不存在（要先建）。
      await fs.mkdir(path.join(deliveryCwd, 'src/app/services'), { recursive: true });
      await fs.writeFile(
        path.join(deliveryCwd, 'src/app/services/worker-guard.ts'),
        'export const WORKER_GUARD = 1;\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'worker delivery on stale base']);

      const result = await reviewEffectiveBaseline(
        deliveryCwd,
        fixture.registeredBase,
        'write_scope_effective_base_stale',
      );

      // 保守方向行为不变：有效基点没有前移 ⇒ 登记基点相对差异照旧进审计，
      // 登记基点时代的老文件（master 后来改写过的那条）照旧判越界。
      // 若有效基点误前移到共同祖先（根提交），这条就不会进审计 —— 这条断言正是
      // 「方向二没被新口径顺手放过」的判别式证据。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/pool-guard.ts');
      // worker 自己的越界照判。
      expect(result.audit.writeScope.violations).toContain('src/app/services/worker-guard.ts');
      // 共同祖先口径按闸跳过（没有共同祖先留痕）。
      expect(result.audit.baselineDrift?.mergeBase ?? null).toBeNull();
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);
});

// ── 快照基点链上溯（@since task_1797871583165_73 · t22/t62 两连实证）────────────────────
// 登记基点是快照/WIP 提交（不在集成分支祖先链上）时，方向一旧闸（共同祖先是登记基点的
// 后代）永不成立 ⇒ 一律落保守方向二 ⇒ 快照续跑单合法并 master 后，merge 带入的集成分支
// 历史增量被误判 write_scope_violation。m12 放宽：沿登记基点第一父链上溯找锚点（快照链的
// master 侧父），方向一闸改为「共同祖先是锚点的后代」。R2 定稿（task_1797917754811_20）：
// 三选一放行（集成血统 / WIP 快照血统 / 锚点闸保留原语义）；m12 的「anchor 严格先于
// candidate」收紧整体回退 —— 它误杀形态④（快照合并提交基点）⇒ 集成增量假阳回归，
// 该形态的隔离改由闸 b 的第一父链快照血统判别兜住（docs 血统基点第一父链无快照特征提交）。
// 快照基点（含快照合并提交）走闸 b 放行。四态钉死：
//   ① 快照基点 + 并 master ⇒ merge 增量假阳消失（闸 b 放行），真越界照判死；
//   ② 合法前移基点（登记基点在链上 ⇒ 锚点就是它自己）⇒ 与旧闸逐字等价（零回归）；
//   ③ 登记基点与集成分支无公共祖先 ⇒ 锚点 null ⇒ 保守方向二（现状不变）；
//   ④ 登记基点是快照合并提交（锚点 == 共同祖先）且其后混入越界提交 ⇒ merge 增量
//     假阳消失（不误伤）、越界提交仍从 ② 与基点差量两条腿照判死（不放过）；
//     留痕：anchor == mergeBase == 集成分支头、directionOneGate = wip_snapshot。
describe('G2 写范围判官 · 快照基点链上溯（快照基点 + 并 master 不误伤）', () => {
  it('① 快照基点 + 合法并 master ⇒ merge 增量假阳消失、worker 真越界照判死', async () => {
    const fixture = await makeEffectiveBaselineFixture('write-scope-snapshot-anchor-');
    try {
      // 快照链：交付分支从登记基点长出，先落一个快照提交 S1（此后登记基点不再在
      // 集成分支祖先链上——集成分支头 B 与 S1 平行），再并集成分支头 ⇒ t62 形态。
      // 登记基点传**快照提交 S1**（不在链上）：旧闸（共同祖先是登记基点的后代）在此
      // 形态永不成立 ⇒ 落保守方向二 ⇒ merge 增量被误判（正是 t22/t62 的假阳）。
      const deliveryCwd = addDeliveryWorktree(fixture, 'stratix/task-snapshot', fixture.registeredBase);
      await fs.writeFile(
        path.join(deliveryCwd, 'reports/perf/measure.md'),
        '# 测量口径（快照存档）\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      // 与生产逐字同形的 WIP 快照提交（WIP 主题 + Stratix 作者邮箱）—— b 闸判别的真形状。
      const snapshotCommit = commitWipSnapshot(deliveryCwd, 'task_snapshot_prev');
      git(deliveryCwd, ['merge', '--no-edit', fixture.integrationHead]);
      // worker 在并完 master 的分支上落本次交付（真越界照判）。
      await fs.writeFile(
        path.join(deliveryCwd, 'src/app/services/worker-guard.ts'),
        'export const WORKER_GUARD = 1;\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'worker delivery']);

      const result = await reviewEffectiveBaseline(
        deliveryCwd,
        snapshotCommit,
        'write_scope_snapshot_anchor',
      );

      // 快照基点 + 合法并 master ⇒ 审计只判 worker 自身文件：merge 带入的
      // master 增量不再混进判罚（t22/t62 的假阳消失）。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/worker-guard.ts');
      expect(result.audit.writeScope.violations).not.toContain('src/app/services/pool-guard.ts');
      expect(result.audit.writeScope.violations).not.toContain('docs/repo-split/move-manifest.md');
      // 留痕：锚点 = 快照提交沿第一父链上溯到的 master 侧父（= 登记基点的父 A），
      // 有效基点前移到共同祖先（集成分支头）；放行依据 = 闸 b（WIP 快照双特征）。
      expect(result.audit.baselineDrift?.anchorCommit).toBe(fixture.registeredBase);
      expect(result.audit.baselineDrift?.mergeBase).toBe(fixture.integrationHead);
      expect(result.audit.baselineDrift?.effectiveBase).toBe(fixture.integrationHead);
      expect(result.audit.baselineDrift?.directionOneGate).toBe('wip_snapshot');
      // 共同祖先差量只剩 worker 自身提交，不含 master 增量（留痕语义自洽）。
      expect(result.audit.baselineDrift?.mergeBasePaths).toContain('src/app/services/worker-guard.ts');
      expect(result.audit.baselineDrift?.mergeBasePaths).not.toContain('docs/repo-split/move-manifest.md');
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);

  it('② 登记基点在集成分支祖先链上 ⇒ 锚点就是登记基点（与旧闸逐字等价）', async () => {
    const fixture = await makeEffectiveBaselineFixture('write-scope-anchor-normal-');
    try {
      // 既有「合法前移基点」用例的同一拓扑（共同祖先领先 ⇒ 方向一成立），这里只钉
      // 锚点留痕：登记基点在链上 ⇒ 锚点 == 登记基点 ⇒ 判定与旧闸逐字等价。
      const deliveryCwd = addDeliveryWorktree(fixture, 'stratix/task-anchor-normal', fixture.integrationHead);
      await fs.writeFile(
        path.join(deliveryCwd, 'src/app/services/worker-guard.ts'),
        'export const WORKER_GUARD = 1;\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'worker delivery']);

      const result = await reviewEffectiveBaseline(
        deliveryCwd,
        fixture.registeredBase,
        'write_scope_anchor_normal',
      );

      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/worker-guard.ts');
      expect(result.audit.baselineDrift?.anchorCommit).toBe(fixture.registeredBase);
      expect(result.audit.baselineDrift?.mergeBase).toBe(fixture.integrationHead);
      expect(result.audit.baselineDrift?.effectiveBase).toBe(fixture.integrationHead);
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);

  it('③ 登记基点与集成分支无公共祖先 ⇒ 锚点 null ⇒ 保守方向二（现状不变）', async () => {
    const fixture = await makeEffectiveBaselineFixture('write-scope-anchor-orphan-');
    try {
      // 孤儿基点：不共享任何历史的独立根提交（`--orphan` 检出后提交 ⇒ 与集成分支
      // 无公共祖先 ⇒ 锚点解析为空 ⇒ 闸不放行）。
      const orphanRoot = path.join(fixture.sourceRoot, 'orphan');
      await fs.mkdir(orphanRoot, { recursive: true });
      git(fixture.sourceRoot, ['worktree', 'add', '--detach', orphanRoot, fixture.integrationHead]);
      git(orphanRoot, ['checkout', '--orphan', 'orphan-base']);
      await fs.rm(path.join(orphanRoot, 'reports'), { recursive: true, force: true });
      await fs.rm(path.join(orphanRoot, 'src'), { recursive: true, force: true });
      await fs.writeFile(path.join(orphanRoot, 'orphan.txt'), 'orphan root\n', 'utf8');
      git(orphanRoot, ['add', '-A']);
      git(orphanRoot, ['commit', '-m', 'orphan root']);
      const orphanBase = git(orphanRoot, ['rev-parse', 'HEAD']);
      git(fixture.sourceRoot, ['worktree', 'remove', orphanRoot]);

      // 交付分支并孤儿基点 ⇒ 登记基点与集成分支头无公共祖先 ⇒ 锚点为空 ⇒
      // 方向一闸不放行，落保守方向二。
      const deliveryCwd = addDeliveryWorktree(fixture, 'stratix/task-orphan', fixture.integrationHead);
      git(deliveryCwd, ['merge', '--no-edit', '--allow-unrelated-histories', orphanBase]);
      await fs.writeFile(
        path.join(deliveryCwd, 'reports/perf/measure.md'),
        '# 测量口径（本次交付）\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'worker delivery on orphan base']);

      const result = await reviewEffectiveBaseline(
        deliveryCwd,
        orphanBase,
        'write_scope_anchor_orphan',
      );

      // 保守方向行为不变（判别式）：有效基点 = 孤儿登记基点 ⇒ 相对差异是整棵并进来的
      // 正常树（master 增量照旧进判罚）；若方向一闸被错误放行，有效基点会前移到共同
      // 祖先（集成分支头），差量只剩 orphan.txt ⇒ 反而放行。判死正是「锚点 null ⇒
      // 闸不放行」的证据；无漂移证据留痕（hiddenPaths / mergeBasePaths 皆空 ⇒ 无键）。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/pool-guard.ts');
      expect(result.audit.baselineDrift ?? null).toBeNull();
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);

  it('④ 登记基点为快照合并提交（锚点 == 共同祖先）且其后混入越界提交 ⇒ 不误伤且越界照判死', async () => {
    const fixture = await makeEffectiveBaselineFixture('write-scope-anchor-foreign-');
    try {
      // 快照合并提交 M1（双父：快照 S1 + 集成分支头 B）⇒ 锚点 = merge-base(B, M1) = B。
      // 分支与集成分支的共同祖先同样由 HEAD 血统算出 = B ⇒ candidate == anchor。
      // 旧闸在此形态判 is-ancestor(M1, B) 假 ⇒ 落保守方向二 ⇒ M1 并 master 带入的
      // 集成分支增量被误判（误伤形态）；放宽后方向一成立 ⇒ 假阳消失，且 M1 之后
      // 混入的越界提交仍从 ②（工作树 vs 分支 HEAD）与基点相对差量两条腿进判罚。
      const deliveryCwd = addDeliveryWorktree(fixture, 'stratix/task-anchor-foreign', fixture.registeredBase);
      await fs.writeFile(
        path.join(deliveryCwd, 'reports/perf/measure.md'),
        '# 测量口径（快照存档）\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      // 与生产逐字同形的 WIP 快照提交（WIP 主题 + Stratix 作者邮箱）—— b 闸判别的真形状。
      commitWipSnapshot(deliveryCwd, 'task_anchor_foreign_prev');
      git(deliveryCwd, ['merge', '--no-edit', fixture.integrationHead]);
      const snapshotMerge = git(deliveryCwd, ['rev-parse', 'HEAD']);
      // M1 之后混入的「他人」越界提交（审计必须照判，不得因锚点 == 候选而放过）。
      await fs.writeFile(
        path.join(deliveryCwd, 'src/app/services/worker-guard.ts'),
        'export const WORKER_GUARD = 1;\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'foreign out-of-scope commit']);

      const result = await reviewEffectiveBaseline(
        deliveryCwd,
        snapshotMerge,
        'write_scope_anchor_foreign',
      );

      // 假阳不误伤：M1 并 master 带入的集成分支增量不进判罚（放宽闸的价值面）。
      expect(result.audit.writeScope.violations).not.toContain('src/app/services/pool-guard.ts');
      expect(result.audit.writeScope.violations).not.toContain('docs/repo-split/move-manifest.md');
      // 真越界照判死：越界提交在分支 HEAD 与工作树两腿都可见，不得因闸收紧而放过。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/worker-guard.ts');
      // violations 只含 worker 自身文件（夹具无其它改动 ⇒ 恰一条）。
      expect(result.audit.writeScope.violations).toEqual(['src/app/services/worker-guard.ts']);
      // 留痕（m12 语义保留 · R2 回退半成品收紧）：闸 b 的第一父链快照血统判定放行方向一，
      // 锚点 == 候选 == 集成分支头；有效基点前移到共同祖先（集成分支头）。
      expect(result.audit.baselineDrift?.anchorCommit).toBe(fixture.integrationHead);
      expect(result.audit.baselineDrift?.mergeBase).toBe(fixture.integrationHead);
      expect(result.audit.baselineDrift?.effectiveBase).toBe(fixture.integrationHead);
      expect(result.audit.baselineDrift?.directionOneGate).toBe('wip_snapshot');
      // 共同祖先差量 = M1 之后相对集成分支头的实差：S1 快照存档改写的 measure.md
      // （合同内）+ worker 越界文件；pool-guard / move-manifest（master 增量）不在其中。
      expect(result.audit.baselineDrift?.mergeBasePaths).toEqual([
        'reports/perf/measure.md',
        'src/app/services/worker-guard.ts',
      ]);
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);
});

describe('G2 写域外未跟踪文件（不得形成空壳交付）', () => {
  it('untracked 合同外 ⇒ 写范围判死：violations 与 observed_untracked 都逐文件点名', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 合同内新文件 + 合同外 untracked 新文件（都不 add）；越界失败码优先。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note?: string; version?: number }\n',
        'utf8',
      );
      await fs.writeFile(path.join(fixture.root, 'handoff-only.md'), 'handoff\n', 'utf8');

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_untracked_handoff_executor', 30_000);

      // 合同外 untracked 保留写范围违规；文件清单同时单列，不吞证据。
      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(review.audit.writeScope.status).toBe('failed');
      expect(review.audit.writeScope.violations).toEqual(['handoff-only.md']);
      // 单列留痕：明细在手，父会话复核看得见留下了什么。
      expect(review.audit.observed_untracked).toEqual(['handoff-only.md']);
      // changes 仍含该文件（送审集合语义不动：文件仍可见、仍进 evidence）。
      expect(review.audit.changes).toContain('handoff-only.md');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('committed 合同外 ⇒ 照旧判死：write_scope_violation，审计不出现 observed_untracked 键', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 同一文件走 committed 腿（显式 add + commit，非 add -A）⇒ 走基点差量腿，判定不变。
      await fs.writeFile(path.join(fixture.root, 'handoff-only.md'), 'handoff\n', 'utf8');
      git(fixture.root, ['add', '--', 'handoff-only.md']);
      git(fixture.root, ['commit', '-m', 'out of scope handoff']);

      const review = await runReview(fixture, {
        allowedPaths: ['src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_untracked_handoff_committed_executor', 30_000);

      // 越界照判：committed 腿判定逐字不变，零放宽。
      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(review.audit.writeScope.status).toBe('failed');
      expect(review.audit.writeScope.violations).toEqual(['handoff-only.md']);
      // 只有 untracked 腿才单列：这条审计不出现 observed_untracked（形状不变纪律）。
      expect(Object.keys(review.audit).some((key) => key === 'observed_untracked')).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});
