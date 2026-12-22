/**
 * G2 内置空白检查合同级豁免（@since task_1797919170023_24 · 误杀案 task_1797916649390_17）。
 *
 * 复演场景：真机捕获样例（Windows 环境落库的行尾差异）在已提交内容里带合法尾随空白，
 * G2 内置检查（`git diff --check base..HEAD`）逐行判罚 ⇒ 整单被误判 verification_failed。
 * 修复口径：合同 `whitespaceExemptPaths` 显式登记确定性路径前缀，G2 把命中的判罚行从
 * 判罚集合摘出（其余路径照旧判罚，红线零放宽）；命中留痕 audit.whitespaceCheck.exempted。
 *
 * 本文件只证 G2 交付面（task-delivery-node）的判定与留痕：
 *   1) 豁免命中 ⇒ passed + 内置记录 exit 0 + 留痕含 `文件:行`；
 *   2) 未豁免路径的尾随空白 ⇒ 照旧 verification_failed（红线零放宽）；
 *   3) 无豁免声明 ⇒ 行为逐字不变（含「无声明 ⇒ 不写 whitespaceCheck 键」的形状纪律）；
 *   4) 条目含 `:` ⇒ invalidEntries 留痕不静默吞，判定照旧 failed。
 */
import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface FixtureRepo {
  readonly root: string;
  readonly baseCommit: string;
}

async function makeFixtureRepo(): Promise<FixtureRepo> {
  // 与 task-delivery-node.test.ts 的 makeFixtureRepo 同款：夹具落在仓库树下（tmp/ 在
  // .gitignore 内），node_modules 软链指回仓库 —— node 合同命令不需要依赖树，但保持同构。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-whitespace-exempt-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  const write = async (relative: string, content: string): Promise<void> => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, 'utf8');
  };
  await write('src/app/services/delivery-ping.ts', 'export interface DeliveryPing { note?: string }\n');
  await fs.symlink(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  const baseCommit = git(root, ['rev-parse', 'HEAD']);
  return { root, baseCommit };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

/** 提交一个带尾随空白的样例文件（真机捕获样例的仓库形态），返回判罚行的 `文件:行`。 */
async function commitTrailingWhitespaceSample(
  fixture: FixtureRepo,
  relative: string,
  lineCount: number,
): Promise<void> {
  const lines = Array.from({ length: lineCount }, (_unused, index) => `sample line ${index + 1} `);
  const target = path.join(fixture.root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${lines.join('\n')}\n`, 'utf8');
  git(fixture.root, ['add', '-A']);
  git(fixture.root, ['commit', '-m', `commit capture sample ${relative}`]);
}

async function runReview(
  fixture: FixtureRepo,
  contract: {
    readonly verificationCommands: readonly string[];
    readonly allowedPaths: readonly string[];
    readonly forbiddenPaths?: readonly string[];
    /** G2 内置空白检查的豁免登记（@since task_1797919170023_24）。 */
    readonly whitespaceExemptPaths?: readonly string[];
  },
  taskId: string,
): Promise<Awaited<ReturnType<ReturnType<typeof createNodeTaskDeliveryReviewer>>>> {
  // 审计文件写在工作区外（仓库 dataDir 布局 task-artifacts/<taskId>/gates/），
  // 与 task-delivery-node.test.ts 同款 —— 否则审计文件本身触发 write_scope_violation。
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 30_000 })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths ?? [],
      verificationCommands: contract.verificationCommands,
      ...(contract.whitespaceExemptPaths !== undefined
        ? { whitespaceExemptPaths: contract.whitespaceExemptPaths }
        : {}),
    },
    auditPath,
  });
}

interface WhitespaceRecord {
  readonly kind?: string;
  readonly command?: string;
  readonly exitCode?: number;
  readonly locations?: readonly string[];
  readonly stdout?: string;
}

function builtinRecordOf(review: Awaited<ReturnType<ReturnType<typeof createNodeTaskDeliveryReviewer>>>): WhitespaceRecord {
  return review.audit.verification[1] as WhitespaceRecord;
}

interface PersistedAudit {
  readonly verification: readonly WhitespaceRecord[];
  readonly whitespaceCheck?: {
    readonly exempted?: readonly string[];
    readonly invalidEntries?: readonly string[];
  };
}

describe('G2 内置空白检查合同级豁免（whitespaceExemptPaths）', () => {
  it('豁免命中 ⇒ passed，内置记录判罚撤掉（exit 0），留痕 exempted 含 文件:行', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await commitTrailingWhitespaceSample(fixture, 'tests/fixtures/capture-20261217.txt', 6);

      const review = await runReview(fixture, {
        allowedPaths: ['tests/fixtures'],
        verificationCommands: ['node -e "process.exit(0)"'],
        whitespaceExemptPaths: ['tests/fixtures/capture-20261217.txt'],
      }, 'task_whitespace_exempt_hit');

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      const record = builtinRecordOf(review);
      expect(record.kind).toBe('builtin-whitespace');
      expect(record.exitCode).toBe(0);
      // stdout/stderr 原文不动（git diff --check 的判罚证据仍留档）。
      expect(record.stdout).toContain('tests/fixtures/capture-20261217.txt:1: trailing whitespace.');
      // 判罚集合摘干净 ⇒ locations 清空（误杀形态已豁免）。
      expect(record.locations).toEqual([]);
      // 留痕：命中的完整 `文件:行`（保序去重）。
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;
      expect(persisted.whitespaceCheck).toEqual({
        exempted: [
          'tests/fixtures/capture-20261217.txt:1',
          'tests/fixtures/capture-20261217.txt:2',
          'tests/fixtures/capture-20261217.txt:3',
          'tests/fixtures/capture-20261217.txt:4',
          'tests/fixtures/capture-20261217.txt:5',
          'tests/fixtures/capture-20261217.txt:6',
        ],
        invalidEntries: [],
      });
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('未豁免路径的尾随空白 ⇒ 照旧 verification_failed（红线零放宽），命中留痕不受影响', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await commitTrailingWhitespaceSample(fixture, 'tests/fixtures/capture-20261217.txt', 2);
      await commitTrailingWhitespaceSample(fixture, 'src/app/services/delivery-ping.ts', 1);

      const review = await runReview(fixture, {
        allowedPaths: ['tests/fixtures', 'src/app/services'],
        verificationCommands: ['node -e "process.exit(0)"'],
        whitespaceExemptPaths: ['tests/fixtures/capture-20261217.txt'],
      }, 'task_whitespace_exempt_partial');

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      const record = builtinRecordOf(review);
      expect(record.kind).toBe('builtin-whitespace');
      expect(record.exitCode).not.toBe(0);
      // 判罚集合只剩未豁免的判罚行 —— 豁免路径的行已被摘出。
      expect(record.locations).toEqual(['src/app/services/delivery-ping.ts:1']);
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;
      expect(persisted.whitespaceCheck?.exempted).toEqual([
        'tests/fixtures/capture-20261217.txt:1',
        'tests/fixtures/capture-20261217.txt:2',
      ]);
      expect(persisted.whitespaceCheck?.invalidEntries).toEqual([]);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('无豁免声明 ⇒ 行为逐字不变：照旧 failed，审计不写 whitespaceCheck 键', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await commitTrailingWhitespaceSample(fixture, 'tests/fixtures/capture-20261217.txt', 1);

      const review = await runReview(fixture, {
        allowedPaths: ['tests/fixtures'],
        verificationCommands: ['node -e "process.exit(0)"'],
      }, 'task_whitespace_no_declaration');

      // 与既有 failed 用例（task-delivery-node.test.ts「提交内行尾空格」）同一判定口径。
      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      expect(review.audit.verification).toHaveLength(2);
      const record = builtinRecordOf(review);
      expect(record).toMatchObject({
        kind: 'builtin-whitespace',
        command: `git diff --check ${fixture.baseCommit}..HEAD`,
        locations: ['tests/fixtures/capture-20261217.txt:1'],
      });
      expect(record.exitCode).not.toBe(0);
      // 形状不变纪律：无豁免声明 ⇒ 留痕键永不出现（含 persisted 全文）。
      expect(review.audit).not.toHaveProperty('whitespaceCheck');
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as Record<string, unknown>;
      expect(persisted).not.toHaveProperty('whitespaceCheck');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('豁免条目含 ":" ⇒ invalidEntries 留痕不静默吞，判定照旧 failed', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await commitTrailingWhitespaceSample(fixture, 'tests/fixtures/capture-20261217.txt', 2);

      const review = await runReview(fixture, {
        allowedPaths: ['tests/fixtures'],
        verificationCommands: ['node -e "process.exit(0)"'],
        whitespaceExemptPaths: ['tests/fixtures/capture-20261217.txt:3'],
      }, 'task_whitespace_invalid_entry');

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      const record = builtinRecordOf(review);
      expect(record.exitCode).not.toBe(0);
      // 含 `:` 的条目无法判定 ⇒ 判罚集合原样保留（按未豁免口径走）。
      expect(record.locations).toEqual([
        'tests/fixtures/capture-20261217.txt:1',
        'tests/fixtures/capture-20261217.txt:2',
      ]);
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;
      expect(persisted.whitespaceCheck).toEqual({
        exempted: [],
        invalidEntries: ['tests/fixtures/capture-20261217.txt:3'],
      });
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});
