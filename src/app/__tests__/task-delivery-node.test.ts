import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';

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
}, taskId: string, timeoutMs: number) {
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
    },
    auditPath,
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

  it('干净提交照常 passed，未跟踪文件 skip 可见，合同显式 diff --check 原样保留', async () => {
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

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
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
      await fs.writeFile(path.join(fixture.root, 'outside.txt'), 'outside\n');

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
});
