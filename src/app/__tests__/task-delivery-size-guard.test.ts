import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES,
  DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES,
  taskDeliveryFailureText,
  type TaskDeliveryAuditWithSizeGuard,
} from '../services/task-delivery';
import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';

/**
 * 复演场景（task_1797390045006_1 · G2 交付体积守卫 · 事故 GH001）：
 * worker 把运行时目录倾倒进交付（单文件 180.34MB 被 GitHub pre-receive GH001 拒推、
 * 通道被迫 squash 重建历史二次 push）。本测试证明：
 *   1) 单文件超阈值 ⇒ 拒收 size_limit_exceeded，审计 sizeGuard 逐文件带字节数与阈值；
 *   2) 合同 `allowLargeFiles: true` ⇒ 豁免放行，审计留 `exempted: true` + 完整超限清单（豁免不静默）；
 *   3) 全小交付 ⇒ passed 且审计不出现 sizeGuard 键（形状不变纪律，同 typeCouplingSweep）；
 *   4) 阈值以 reviewer 入参注入（缺省常量仅作缺省），测试用 10 bytes 小阈值，不造真 50MB 文件。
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
  // 夹具必须落在仓库树下（REPO_ROOT/tmp，.gitignore 内）：与 task-delivery-node.test.ts 同一做法。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-size-guard-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  await fs.writeFile(path.join(root, 'README.md'), 'base\n', 'utf8');
  // node_modules 软链：G2 枚举对软链依赖有既有豁免口径，夹具与真实工作区同构。
  await fs.symlink(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  const baseCommit = git(root, ['rev-parse', 'HEAD']);
  return { root, baseCommit };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

async function runReview(fixture: FixtureRepo, taskId: string, contract: {
  readonly allowedPaths: readonly string[];
  readonly allowLargeFiles?: boolean;
}, reviewerOptions: { readonly fileSizeLimitBytes: number; readonly totalSizeLimitBytes: number }) {
  // 审计文件写在工作区外（仓库 tmp 下 task-artifacts 布局，与 G2 现场同构）：
  // 否则 untracked 的审计文件本身会进 changes 干扰守卫读数。
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({
    timeoutMs: 60_000,
    fileSizeLimitBytes: reviewerOptions.fileSizeLimitBytes,
    totalSizeLimitBytes: reviewerOptions.totalSizeLimitBytes,
  })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: [],
      verificationCommands: ['node -e "process.exit(0)"'],
      ...(contract.allowLargeFiles !== undefined ? { allowLargeFiles: contract.allowLargeFiles } : {}),
    },
    auditPath,
  });
}

describe('G2 交付体积守卫（task-delivery-node 接线）', () => {
  it('单文件超阈值 ⇒ 拒收 size_limit_exceeded，回执逐文件带字节数与阈值', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // worker 交付：超阈值的未跟踪大文件（11 bytes > 注入阈值 10 bytes）。
      await fs.mkdir(path.join(fixture.root, 'reports/weak-model'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'reports/weak-model/dump.bin'), 'x'.repeat(11), 'utf8');

      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'worker delivery']);
      const review = await runReview(fixture, 'task_1797390045006_1_sg_reject', {
        allowedPaths: ['reports/weak-model'],
      }, { fileSizeLimitBytes: 10, totalSizeLimitBytes: 1000 });

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('size_limit_exceeded');
      expect(review.audit.status).toBe('failed');
      const sizeGuard = (review.audit as TaskDeliveryAuditWithSizeGuard).sizeGuard;
      expect(sizeGuard).toEqual({
        status: 'failed',
        fileLimitBytes: 10,
        totalLimitBytes: 1000,
        totalBytes: 11,
        violations: [{ path: 'reports/weak-model/dump.bin', bytes: 11, limitBytes: 10 }],
      });
      const text = taskDeliveryFailureText(review);
      expect(text).toContain('交付体积超限：');
      expect(text).toContain('reports/weak-model/dump.bin (11 bytes > 10 bytes 阈值)');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });

  it('合同 allowLargeFiles: true ⇒ 豁免放行，审计留 exempted 与完整超限清单（豁免不静默）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.mkdir(path.join(fixture.root, 'reports/weak-model'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'reports/weak-model/dump.bin'), 'x'.repeat(11), 'utf8');

      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'worker delivery']);
      const review = await runReview(fixture, 'task_1797390045006_1_sg_exempt', {
        allowedPaths: ['reports/weak-model'],
        allowLargeFiles: true,
      }, { fileSizeLimitBytes: 10, totalSizeLimitBytes: 1000 });

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      const sizeGuard = (review.audit as TaskDeliveryAuditWithSizeGuard).sizeGuard;
      expect(sizeGuard).toEqual({
        status: 'exempted',
        fileLimitBytes: 10,
        totalLimitBytes: 1000,
        totalBytes: 11,
        violations: [{ path: 'reports/weak-model/dump.bin', bytes: 11, limitBytes: 10 }],
        exempted: true,
      });
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });

  it('全小交付 ⇒ passed 且审计不出现 sizeGuard 键；缺省阈值走 50MB/200MB 常量', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.mkdir(path.join(fixture.root, 'reports/weak-model'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'reports/weak-model/note.txt'), 'ok\n', 'utf8');

      git(fixture.root, ['add', '-A']);
      git(fixture.root, ['commit', '-m', 'worker delivery']);
      const review = await runReview(fixture, 'task_1797390045006_1_sg_small', {
        allowedPaths: ['reports/weak-model'],
      }, { fileSizeLimitBytes: 10, totalSizeLimitBytes: 1000 });

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(Object.keys(review.audit).some((key) => key === 'sizeGuard')).toBe(false);
      expect(review.audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  });

  it('缺省阈值常量就是 50MB / 200MB（依据见 delivery-gates.ts 注释）', () => {
    expect(DEFAULT_DELIVERY_FILE_SIZE_LIMIT_BYTES).toBe(50 * 1024 * 1024);
    expect(DEFAULT_DELIVERY_TOTAL_SIZE_LIMIT_BYTES).toBe(200 * 1024 * 1024);
  });
});
