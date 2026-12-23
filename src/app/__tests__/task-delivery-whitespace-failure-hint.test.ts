/**
 * 内置空白门禁（`kind: 'builtin-whitespace'`）判红 ⇒ 交付失败文案补 EOF 提示
 * （@since task_1797995120832_14 · mission_1797993515024_19）。
 *
 * 事故形状（m6 两连败根因）：交付报告末尾多一个换行 ⇒ `git diff --check` 判
 *   「new blank line at EOF」⇒ G2 内置空白检查判红 ⇒ 整单 verification_failed ⇒
 *   编组任务连坐 cancelled（task_1797991377519_5 failed → task_1797992696814_8 返修才过）。
 *   失败文案此前只有一句「交付验证失败：git diff --check <base>..HEAD (exit=2, timedOut=false)」
 *   —— **零 EOF 提示** ⇒ worker 读不出「文件末尾多了一个空行」这层人话，只能自己翻审计。
 *
 * 本文件钉三件事：
 *   ① 真跑一次 G2 复核器（真 git 提交 + 真 `git diff --check`）⇒ 失败文案看得见 EOF 提示；
 *   ② 只在**内置空白门禁**判红时补 —— 合同命令红（别的失败）文案一字不变；
 *   ③ 门禁判定零漂移：失败分类码仍是 verification_failed，内置记录 kind 仍是 builtin-whitespace。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';
import type { TaskDeliveryVerificationRecord } from '../services/task-delivery';
import {
  BUILTIN_WHITESPACE_FAILURE_HINT,
  formatBuiltinWhitespaceFailureHint,
  taskDeliveryFailureTextWithHints,
} from '../services/task-delivery-whitespace';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface FixtureRepo {
  readonly root: string;
  readonly baseCommit: string;
}

async function makeFixtureRepo(): Promise<FixtureRepo> {
  // 夹具落在仓库树下的 tmp/（.gitignore 已忽略 ⇒ 不污染交付差量）。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-whitespace-hint-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  await fs.writeFile(path.join(root, 'report.md'), '# 交付报告\n', 'utf8');
  // 与既有 G2 夹具同形：node_modules 软链先落进基线提交 ⇒ 不算本单差量。
  await fs.symlink(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  return { root, baseCommit: git(root, ['rev-parse', 'HEAD']) };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

async function runReview(
  fixture: FixtureRepo,
  taskId: string,
  verificationCommands: readonly string[],
) {
  // 审计文件写在工作区**外**（仓库 dataDir 布局 task-artifacts/<taskId>/gates/），
  // 否则审计文件自身会触发写范围越界（与既有 G2 夹具同一做法）。
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 30_000 })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: ['report.md'],
      forbiddenPaths: [],
      verificationCommands,
    },
    auditPath,
  });
}

function verificationRecord(
  exitCode: number,
  kind?: string,
): TaskDeliveryVerificationRecord & { readonly kind?: string } {
  return {
    command: 'git diff --check base..HEAD',
    cwd: '/tmp/fixture',
    exitCode,
    timedOut: false,
    durationMs: 1,
    stdout: '',
    stderr: '',
    ...(kind ? { kind } : {}),
  };
}

describe('内置空白门禁判红 ⇒ 交付失败文案补 EOF 提示', () => {
  it('真提交一个「末尾多一个空行」的文件 ⇒ 内置空白检查判红 ⇒ 失败文案带 EOF 提示', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // m6 两连败的同款现场：文件末尾多一个换行（…\n\n）。
      await fs.writeFile(path.join(fixture.root, 'report.md'), '# 交付报告\n\n', 'utf8');
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'add trailing blank line']);

      const review = await runReview(fixture, 'task_whitespace_eof_hint', ['node -e "process.exit(0)"']);

      // ③ 判定零漂移：仍是 verification_failed，内置记录仍带 kind: 'builtin-whitespace'。
      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      const builtin = review.audit.verification.find(
        (record) => (record as { kind?: string }).kind === 'builtin-whitespace',
      );
      expect(builtin).toBeDefined();
      expect(builtin?.exitCode).not.toBe(0);
      // 真 git 的原话就在审计里（提示不是我们编的措辞）。
      expect(builtin?.stdout).toContain('new blank line at EOF');

      // ① 人读文案：既有失败前缀逐字不变，后面多一句 EOF 提示。
      const text = taskDeliveryFailureTextWithHints(review);
      expect(text).toContain('交付验证失败：');
      expect(text).toContain('git diff --check');
      expect(text).toContain('new blank line at EOF');
      expect(text).toContain(BUILTIN_WHITESPACE_FAILURE_HINT);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('合同命令红（不是内置空白门禁）⇒ 失败文案一字不变，不补 EOF 提示', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(path.join(fixture.root, 'report.md'), '# 交付报告（干净）\n', 'utf8');
      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'clean change']);

      const review = await runReview(fixture, 'task_contract_command_red', ['node -e "process.exit(3)"']);

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('verification_failed');
      const text = taskDeliveryFailureTextWithHints(review);
      expect(text).toContain('交付验证失败：');
      expect(text).not.toContain('new blank line at EOF');
      expect(text).not.toContain(BUILTIN_WHITESPACE_FAILURE_HINT);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('提示只认「带 builtin-whitespace 标签且判红」的记录：绿的内置记录 / 没标签的合同记录都不提示', () => {
    // 绿的内置记录 ⇒ 不提示（门禁没红，没资格解释红在哪）。
    expect(formatBuiltinWhitespaceFailureHint([
      verificationRecord(0, 'builtin-whitespace'),
    ])).toBeNull();
    // 没标签的合同命令红 ⇒ 不提示（那是别的失败，提示会指错方向）。
    expect(formatBuiltinWhitespaceFailureHint([
      verificationRecord(1),
    ])).toBeNull();
    // 带标签且判红 ⇒ 提示，且逐字含 SPEC 点名的措辞。
    const hint = formatBuiltinWhitespaceFailureHint([
      verificationRecord(2, 'builtin-whitespace'),
    ]);
    expect(hint).toBe(BUILTIN_WHITESPACE_FAILURE_HINT);
    expect(hint).toContain('交付文件末尾不留空行');
    expect(hint).toContain('new blank line at EOF');
  });
});
