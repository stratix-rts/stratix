import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';

/**
 * 复演场景（task_1797915196904_11 · 方向一误伤非主干血统基点，实证 task_1797914927142_8）：
 * 交付基点落在**长驻分支自有历史**上（事故里是 `--base-ref docs/product-atlas`，74 个
 * 提交未并 master），worker 未及写盘即被判 write_scope_violation，violations = 该分支
 * 相对 master 的全部差量面 —— 没有一条是 worker 的改动。
 *
 * 根因：纯 git 拓扑分不清「WIP 快照链基点」与「分支自有历史基点」（都是「分叉点的
 * 后代」），m12 锚点闸对 anchor == candidate 恒真 ⇒ 方向一放行 ⇒ effectiveBase 前移到
 * 分叉点 ⇒ 整条分支历史被当 worker 越界。修法：方向一闸收紧为三选一放行
 * （集成血统 / WIP 快照双特征 / 既有锚点闸保留），其余一律跳过方向一、维持保守方向二
 * （有效基点 = 登记基点 ⇒ 差量只见 worker 自身提交）。
 *
 * 本套件钉「docs 血统基点」两形态（干净放行 + 越界照判死不陪葬）与闸的留痕形状
 * （没走方向一 ⇒ baselineDrift 不出现，形状不变纪律：空则不写）。
 */

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim();
}

interface DocsLineageFixture {
  readonly sourceRoot: string;
  /** docs 长驻分支头（事故形态：登记基点落在长驻分支自有历史上，不在集成血统）。 */
  readonly docsBranchHead: string;
  /** 集成分支头（master 线）。 */
  readonly integrationHead: string;
}

/**
 * 夹具（docs 血统形态）：
 *   C0 root（合同内报告 + 合同外服务文件）
 *   ├─ docs/product-atlas 分支：两笔 docs 自有提交（分支历史，未并 master）
 *   └─ integration：master increment（pool-guard 改写 + integration 自有文件）
 * 交付分支从 docs 分支头长出 ⇒ 基点与集成分支只在 C0 相交。
 */
async function makeDocsLineageFixture(prefix: string): Promise<DocsLineageFixture> {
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
  // 根提交：合同内的一份报告 + 合同外的老服务文件（master 历史面）。
  await write('reports/perf/measure.md', '# 测量口径\n');
  await write('src/app/services/pool-guard.ts', 'export const POOL_GUARD_V0 = 1;\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'root']);
  // docs 长驻分支：从根提交分叉，落两笔分支自有提交（模拟 74 提交未并的 docs 血统）。
  git(sourceRoot, ['checkout', '-b', 'docs/product-atlas']);
  await write('docs/product-atlas/index.md', '# 产品图册（docs 分支自有）\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'docs: atlas index']);
  await write('docs/repo-split/move-manifest.md', '# 拆仓清单（docs 分支自有）\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'docs: move manifest']);
  const docsBranchHead = git(sourceRoot, ['rev-parse', 'HEAD']);
  // 集成分支继续前进：master 自己的增量（事故里被误判进判罚的正是这类路径）。
  git(sourceRoot, ['checkout', 'integration']);
  await write('src/app/services/pool-guard.ts', 'export const POOL_GUARD_V1 = 2;\n');
  await write('docs/integration-notes/plan.md', '# 集成侧计划（master 自有）\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'master increment']);
  const integrationHead = git(sourceRoot, ['rev-parse', 'HEAD']);
  return { sourceRoot, docsBranchHead, integrationHead };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

/** 交付合同：只允许 reports/perf；docs 血统差量、服务文件全在合同外。 */
const DOCS_LINEAGE_CONTRACT = {
  allowedPaths: ['reports/perf'],
  forbiddenPaths: [] as string[],
  verificationCommands: ['node -e "process.exit(0)"'],
};

async function reviewDocsLineage(
  deliveryCwd: string,
  baseCommit: string,
  taskId: string,
): Promise<Awaited<ReturnType<ReturnType<typeof createNodeTaskDeliveryReviewer>>>> {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
    taskId,
    cwd: deliveryCwd,
    baseCommit,
    contract: DOCS_LINEAGE_CONTRACT,
    auditPath,
  });
}

describe('G2 写范围判官 · 方向一闸收紧（非主干血统基点不误伤 · task_1797915196904_11）', () => {
  it('docs 长驻分支基点 + worker 未写盘 ⇒ 不走方向一，干净交付放行（事故形态复演）', async () => {
    const fixture = await makeDocsLineageFixture('write-scope-docs-lineage-clean-');
    try {
      // 交付工作树直接从 docs 分支头长出：HEAD == 基点、无任何 worker 改动
      // （事故里 worker 未及写盘就被判死）。
      const deliveryCwd = path.join(fixture.sourceRoot, 'delivery');
      git(fixture.sourceRoot, ['worktree', 'add', '-b', 'stratix/task-docs-clean', deliveryCwd, fixture.docsBranchHead]);

      const result = await reviewDocsLineage(deliveryCwd, fixture.docsBranchHead, 'write_scope_docs_lineage_clean');

      // 干净交付照常放行：docs 分支 74 提交的历史差量不再被当 worker 越界。
      expect(result.status).toBe('passed');
      expect(result.audit.writeScope.violations).toEqual([]);
      // 闸留痕（形状不变纪律：没走方向一 ⇒ baselineDrift 整键不出现）。
      expect(result.audit.baselineDrift).toBeUndefined();
      // 有效基点留在登记基点（保守方向二）。
      expect(result.audit.changes).toEqual([]);
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);

  it('docs 长驻分支基点 + worker 越界 ⇒ 越界照判死，docs 分支历史差量不陪葬', async () => {
    const fixture = await makeDocsLineageFixture('write-scope-docs-lineage-violation-');
    try {
      const deliveryCwd = path.join(fixture.sourceRoot, 'delivery');
      git(fixture.sourceRoot, ['worktree', 'add', '-b', 'stratix/task-docs-violation', deliveryCwd, fixture.docsBranchHead]);
      // worker 自己的合同外改动（必须照判）。
      await fs.writeFile(
        path.join(deliveryCwd, 'src/app/services/worker-guard.ts'),
        'export const WORKER_GUARD = 1;\n',
        'utf8',
      );
      git(deliveryCwd, ['add', '-A']);
      git(deliveryCwd, ['commit', '-m', 'worker delivery']);

      const result = await reviewDocsLineage(deliveryCwd, fixture.docsBranchHead, 'write_scope_docs_lineage_violation');

      // 真越界照判死（既有失败码词汇表不动）。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/worker-guard.ts');
      // docs 分支自有历史与 master 自有增量都不陪葬（violations 只含 worker 自身文件）。
      expect(result.audit.writeScope.violations).toEqual(['src/app/services/worker-guard.ts']);
      // 闸留痕：没走方向一 ⇒ baselineDrift 不出现（与干净形态同一形状）。
      expect(result.audit.baselineDrift).toBeUndefined();
    } finally {
      await destroyFixtureRepo(fixture.sourceRoot);
    }
  }, 60_000);
});
