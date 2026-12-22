/**
 * G2 内置空白检查的检查域修复（@since task_1797978455168_13 · 误杀案 task_1797974053482_23）。
 *
 * 复演场景：continue-from 返修单把集成分支（master）并进任务分支后，`base..HEAD` 两点域
 * 会把 master 上的**存量**空白（前序单落在集成分支里的历史改动）逐行判罚 ⇒ 健康交付被
 * 误判 verification_failed。修复口径：
 *   1) 含 merge 的分支 ⇒ 改用 `merge-base(集成分支头, HEAD)..HEAD` 三点域，只看本单自己的
 *      差量 —— master 存量空白不再判罚，本单新增空白照判（红线零放宽）；
 *   2) 本单自己新增的尾随空白 ⇒ 照旧 verification_failed（域收窄 ≠ 判罚放宽）；
 *   3) 不含 merge 的普通分支 ⇒ 域与命令字符串逐字不变（`git diff --check base..HEAD`）。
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
  // 与 task-delivery-whitespace-exempt.test.ts 的 makeFixtureRepo 同款：夹具落在仓库树下
  // （tmp/ 在 .gitignore 内），node_modules 软链指回仓库，保持同构。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-whitespace-domain-'));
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

/** 提交一个带尾随空白的样例文件（真机捕获样例的仓库形态）。 */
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

/**
 * ① 的场景：模拟「master 在本单基点之后吸收了带存量空白的前序单，本单 continue-from 把
 * master 并进任务分支」—— 本单任务分支自身只加干净文件，不带任何空白。
 */
async function makeMergedMasterFixture(): Promise<FixtureRepo> {
  const fixture = await makeFixtureRepo();
  // master 支线：在集成分支（master）上落一份带尾随空白的存量文件（前序单的历史改动）。
  git(fixture.root, ['checkout', '-b', 'master']);
  await commitTrailingWhitespaceSample(fixture, 'masterfile.txt', 2);
  // 任务支线：从**登记基点**拉出，只加干净文件（本单自己的改动零空白）。
  git(fixture.root, ['checkout', '-b', 'task-branch', fixture.baseCommit]);
  await fs.writeFile(path.join(fixture.root, 'task-clean.txt'), 'clean line\n', 'utf8');
  git(fixture.root, ['add', '-A']);
  git(fixture.root, ['commit', '-m', 'task change: clean file']);
  // continue-from：把 master 并进任务分支（分叉历史 ⇒ 真 merge 提交）。
  git(fixture.root, ['merge', 'master', '-m', 'merge master into task-branch']);
  return fixture;
}

async function runReview(
  fixture: FixtureRepo,
  allowedPaths: readonly string[],
  taskId: string,
): Promise<Awaited<ReturnType<ReturnType<typeof createNodeTaskDeliveryReviewer>>>> {
  // 审计文件写在工作区外（仓库 dataDir 布局 task-artifacts/<taskId>/gates/），
  // 与 task-delivery-whitespace-exempt.test.ts 同款 —— 否则审计文件本身触发 write_scope_violation。
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 30_000 })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: [...allowedPaths],
      forbiddenPaths: [],
      verificationCommands: ['node -e "process.exit(0)"'],
    },
    auditPath,
    // 与真实 G2 交付门禁链路同口径（task-workspace-lifecycle-node 收尾环同传 false）：
    // base-stale 复核只重跑合同命令、不含内置空白检查（task-delivery-base-stale-node.ts
    // 头注明说），开着会把本文件要证的空白判定整个绕过去 —— 本文件只证检查域本身。
    baseStaleRecheck: false,
  });
}

interface WhitespaceRecord {
  readonly kind?: string;
  readonly command?: string;
  readonly exitCode?: number;
  readonly locations?: readonly string[];
}

function builtinRecordOf(review: Awaited<ReturnType<ReturnType<typeof createNodeTaskDeliveryReviewer>>>): WhitespaceRecord {
  return review.audit.verification.find((record) => (record as WhitespaceRecord).kind === 'builtin-whitespace') as WhitespaceRecord;
}

describe('G2 内置空白检查的检查域（含 merge 分支收窄为三点域）', () => {
  it('① continue-from 并 master + master 存量空白 ⇒ 三点域不再误判，本单干净改动照常 passed', async () => {
    const fixture = await makeMergedMasterFixture();
    try {
      const review = await runReview(
        fixture,
        ['src/app/services', 'task-clean.txt', 'masterfile.txt'],
        'task_whitespace_domain_merged_master',
      );

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      const record = builtinRecordOf(review);
      expect(record.kind).toBe('builtin-whitespace');
      expect(record.exitCode).toBe(0);
      // 检查域收窄：命令不再是 base..HEAD，而是 merge-base(集成分支头, HEAD)..HEAD。
      const mergeBase = git(fixture.root, ['merge-base', 'refs/heads/master', 'HEAD']);
      expect(record.command).toBe(`git diff --check ${mergeBase}..HEAD`);
      // master 的存量空白判罚行（`masterfile.txt:N`）不出现在判罚集合里。
      expect(record.locations ?? []).toEqual([]);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('② 本单自己新增尾随空白 ⇒ 三点域照判（红线零放宽），照旧 verification_failed', async () => {
    const fixture = await makeMergedMasterFixture();
    try {
      // 本单任务分支在并 master **之后**再加一份带尾随空白的新文件。
      await commitTrailingWhitespaceSample(fixture, 'task-dirty.txt', 1);

      const review = await runReview(
        fixture,
        ['src/app/services', 'task-clean.txt', 'task-dirty.txt', 'masterfile.txt'],
        'task_whitespace_domain_own_whitespace',
      );

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      const record = builtinRecordOf(review);
      expect(record.exitCode).not.toBe(0);
      // 判罚集合只含本单新增的判罚行 —— master 存量空白不混入。
      expect(record.locations).toEqual(['task-dirty.txt:1']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('③ 普通分支（无 merge）⇒ 域与命令字符串逐字不变：git diff --check base..HEAD', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await commitTrailingWhitespaceSample(fixture, 'task-dirty.txt', 1);

      const review = await runReview(fixture, ['src/app/services', 'task-dirty.txt'], 'task_whitespace_domain_no_merge');

      // 与既有用例同一判定口径：无 merge ⇒ 行为不变，存量判罚照抓。
      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      const record = builtinRecordOf(review);
      expect(record).toMatchObject({
        kind: 'builtin-whitespace',
        command: `git diff --check ${fixture.baseCommit}..HEAD`,
        locations: ['task-dirty.txt:1'],
      });
      expect(record.exitCode).not.toBe(0);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});
