/**
 * 守卫：**交付门禁的继承内容豁免**（@since task_1798247770109_6 · 冤案 task_1798245784271_1）。
 *
 * 冤案形态（复演于本文件的夹具）：
 *   ① 任务**基座分支领先 master**（基座分支 = master + 上一轮已验证的 R2 交付 cherry-pick）；
 *   ② 基座分支的提交带 WIP 快照血统 ⇒ 交付门禁方向一闸放行 ⇒ 有效基点前移到共同祖先（= master）；
 *   ③ 三眼差量的 ③ 腿（mergeBasePaths）把基座分支里「继承自上一轮」的路径**整批**混进
 *      写范围审计 ⇒ worker 本单零触碰的路径被判 write_scope_violation ⇒ 任务 failed
 *      ⇒ 编组连坐 cancelled。
 *
 * 判据事实：继承路径的**当前内容与登记基点树内容逐字节相同**（worker 从未写它）；
 *   真正被 worker 重写过的路径，内容必然 ≠ 基点内容。
 *
 * 本守卫钉住的裁决：
 *   1. 绿灯（冤案形态 + worker 零触碰）：writeScope passed + 审计留痕
 *      `baselineDrift.inheritedPaths` 点名那条继承路径；
 *   2. 零放宽：同形态但 worker **重写**了那条合同外路径（内容 ≠ 基点）⇒ 照旧 violations
 *      判死、failureCode 仍是 write_scope_violation（词表不动）；
 *   3. 零放宽（② 腿）：「工作树停在过期基线、分支 HEAD 已挪走」的整树回退信号
 *      **不豁免**（静默回退的老看门狗必须还在）。
 *
 * 真机口径（不 mock git）：夹具是**真 git 仓 + 真 linked worktree + 真命令**，
 *   形状同生产（源检出的 HEAD = 集成分支头；门禁的 cwd = 交付工作树）。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';
import { wipCommitSubject } from '../services/task-workspace-lifecycle-node';

/** 仓库根（夹具与审计文件都落在这里的 tmp/ 下，tmp/ 已 gitignore，不污染 git status）。 */
const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

/** 合同：只允许 reports/weak-model；其余路径（packages/task-engine/** 等）一律合同外。 */
const CONTRACT = {
  allowedPaths: ['reports/weak-model'],
  forbiddenPaths: [] as string[],
  verificationCommands: ['node -e "process.exit(0)"'],
};

/** 上一轮 R2 交付落在基座分支里的两条路径（一条在受保护清单内、一条不在）。 */
const INHERITED_PROTECTED = 'packages/task-engine/src/legacy-guard.ts';
const INHERITED_PLAIN = 'packages/task-engine/tests/task-cancel.test.ts';

interface InheritedFixture {
  /** 源检出（集成分支 master 所在处；它的 HEAD 就是集成分支头）。 */
  readonly sourceRoot: string;
  /** 交付工作树（门禁的 cwd）。 */
  readonly deliveryCwd: string;
  /** 登记基点（= 基座分支头，带 WIP 快照血统的那条提交）。 */
  readonly baseCommit: string;
}

async function write(root: string, relative: string, content: string): Promise<void> {
  const target = path.join(root, relative);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content, 'utf8');
}

/**
 * 夹具（拓扑同冤案）：
 *   ① master 上落一条基线；
 *   ② 基座分支 `stratix/r3-base-m23` 从 master 长出，提交里带**上一轮 R2 交付**的两条路径
 *      —— 提交形态按生产同形写（主题 `chore(stratix): WIP <id>` + 作者邮箱
 *      `stratix@localhost`；cherry-pick 保留作者与主题 ⇒ 方向一闸的「快照血统」判据命中）；
 *   ③ 交付工作树从**基座分支头**长出（登记基点 = 基座分支头），worker 只写合同内路径并提交。
 */
async function makeFixture(prefix: string): Promise<InheritedFixture> {
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const sourceRoot = await fs.mkdtemp(path.join(parent, prefix));
  git(sourceRoot, ['init', '-b', 'master']);
  git(sourceRoot, ['config', 'user.email', 'stratix@example.invalid']);
  git(sourceRoot, ['config', 'user.name', 'Stratix Test']);

  // ① master 基线。
  await write(sourceRoot, 'reports/weak-model/notes.md', '# 口径备忘\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'base']);
  const masterHead = git(sourceRoot, ['rev-parse', 'HEAD']);

  // ② 基座分支：master + 上一轮 R2 交付（继承路径）。
  git(sourceRoot, ['checkout', '-b', 'stratix/r3-base-m23']);
  await write(sourceRoot, INHERITED_PROTECTED, 'export const LEGACY_GUARD = 1;\n');
  await write(sourceRoot, INHERITED_PLAIN, "it('上一轮的取消用例', () => { expect(1).toBe(1); });\n");
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, [
    '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost',
    'commit', '-m', wipCommitSubject('task_prev_round'),
  ]);
  const baseCommit = git(sourceRoot, ['rev-parse', 'HEAD']);

  // 集成分支头回到 master（基座分支领先 master ⇒ 方向一闸的前移形态）。
  git(sourceRoot, ['checkout', 'master']);
  git(sourceRoot, ['update-ref', 'refs/remotes/origin/master', masterHead]);

  // ③ 交付工作树：从基座分支头长出（登记基点 = 基座分支头）。
  const deliveryCwd = path.join(sourceRoot, 'delivery');
  git(sourceRoot, ['worktree', 'add', '-b', 'stratix/task-inherited', deliveryCwd, baseCommit]);
  await write(deliveryCwd, 'reports/weak-model/delivery.md', '# 本单交付\n');
  git(deliveryCwd, ['add', '-A']);
  git(deliveryCwd, ['commit', '-m', 'worker delivery']);

  return { sourceRoot, deliveryCwd, baseCommit };
}

async function destroyFixture(fixture: InheritedFixture): Promise<void> {
  await fs.rm(fixture.sourceRoot, { recursive: true, force: true });
}

async function review(fixture: InheritedFixture, taskId: string) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
    taskId,
    cwd: fixture.deliveryCwd,
    baseCommit: fixture.baseCommit,
    contract: CONTRACT,
    auditPath,
  });
}

describe('交付门禁 · 继承内容豁免（冤案 task_1798245784271_1）', () => {
  it('① 基座领先 master + 继承路径在合同外 + worker 零触碰 ⇒ 放行且留痕 inheritedPaths', async () => {
    const fixture = await makeFixture('delivery-inherited-green-');
    try {
      const result = await review(fixture, 'delivery_inherited_green');

      // 冤案形态被消掉：worker 零触碰的继承路径不再被判越界。
      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      expect(result.audit.writeScope.status).toBe('passed');
      expect(result.audit.writeScope.violations).toEqual([]);
      // 留痕：继承路径被点名（形状不变纪律：确有剔除才有这个键）。
      expect(result.audit.baselineDrift).toBeDefined();
      expect(result.audit.baselineDrift?.inheritedPaths).toContain(INHERITED_PLAIN);
      expect(result.audit.baselineDrift?.inheritedPaths).toContain(INHERITED_PROTECTED);
      // 事实核对：那两条路径的**当前内容与登记基点树内容逐字节相同**（worker 从未写它），
      // 而基点相对差异里看不见它们 ⇒ 这正是「继承」而非「本单写面」的判据本身。
      expect(result.audit.changes).toEqual(['reports/weak-model/delivery.md']);
      // 方向一闸确实走过（有效基点前移到共同祖先 = master）—— 冤案的成因在场。
      expect(result.audit.baselineDrift?.directionOneGate).toBe('wip_snapshot');
      expect(result.audit.baselineDrift?.mergeBasePaths).toContain(INHERITED_PLAIN);
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('② 同形态但 worker 重写了那条合同外路径（内容 ≠ 基点）⇒ 照旧 violations 判死', async () => {
    const fixture = await makeFixture('delivery-inherited-red-');
    try {
      // worker 真的重写了继承路径 ⇒ 内容 ≠ 基点内容 ⇒ 不是继承，是越界写面。
      await write(fixture.deliveryCwd, INHERITED_PLAIN, "it('本单改的取消用例', () => { expect(1).toBe(1); });\n");
      git(fixture.deliveryCwd, ['add', '-A']);
      git(fixture.deliveryCwd, ['commit', '-m', 'worker rewrote inherited path']);

      const result = await review(fixture, 'delivery_inherited_red');

      // 零放宽：越界照旧判死，既有失败码词表不动。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain(INHERITED_PLAIN);
      // 被重写的那条不在豁免名单里（内容 ≠ 基点 ⇒ 不算继承）。
      expect(result.audit.baselineDrift?.inheritedPaths ?? []).not.toContain(INHERITED_PLAIN);
      // 另一条没碰过的继承路径仍在豁免名单里（豁免是逐条内容判据，不是整批放行）。
      expect(result.audit.baselineDrift?.inheritedPaths).toContain(INHERITED_PROTECTED);
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('③ 零放宽：② 腿的整树回退信号不豁免（工作树停在过期基线、分支 HEAD 已挪走）', async () => {
    // 形态：master 推进了合同外文件，交付分支的 HEAD 被挪到 master 增量上，
    //   而工作树内容仍停在过期基线 ⇒ 交付会**静默回退**那条合同外路径。
    //   那条路径的工作树内容与登记基点相同 ⇒ 若按「内容相同即继承」一刀切豁免，
    //   快照交付静默回退案（task_1797381283775_12）的老看门狗就被拆了 ⇒ 这里钉死它还在。
    const parent = path.join(REPO_ROOT, 'tmp');
    await fs.mkdir(parent, { recursive: true });
    const sourceRoot = await fs.mkdtemp(path.join(parent, 'delivery-inherited-rollback-'));
    try {
      git(sourceRoot, ['init', '-b', 'master']);
      git(sourceRoot, ['config', 'user.email', 'stratix@example.invalid']);
      git(sourceRoot, ['config', 'user.name', 'Stratix Test']);
      await write(sourceRoot, 'reports/weak-model/notes.md', '# 口径备忘\n');
      await write(sourceRoot, 'src/app/services/pool-guard.ts', 'export const POOL_GUARD_V0 = 1;\n');
      git(sourceRoot, ['add', '-A']);
      git(sourceRoot, ['commit', '-m', 'base']);
      const baseCommit = git(sourceRoot, ['rev-parse', 'HEAD']);

      // 集成分支推进（合同外路径）。
      await write(sourceRoot, 'src/app/services/pool-guard.ts', 'export const POOL_GUARD_V1 = 2;\n');
      git(sourceRoot, ['add', '-A']);
      git(sourceRoot, ['commit', '-m', 'integration increment']);
      const integrationHead = git(sourceRoot, ['rev-parse', 'HEAD']);

      // 交付工作树：从过期基线长出，随后 HEAD 被挪到集成分支增量（工作树内容不动）。
      const deliveryCwd = path.join(sourceRoot, 'delivery');
      git(sourceRoot, ['worktree', 'add', '-b', 'stratix/task-rollback', deliveryCwd, baseCommit]);
      git(deliveryCwd, ['reset', '--soft', integrationHead]);
      await write(deliveryCwd, 'reports/weak-model/delivery.md', '# 本单交付\n');

      const auditPath = path.join(
        REPO_ROOT, 'tmp', 'task-artifacts', 'delivery_inherited_rollback', 'gates', 'delivery.json',
      );
      const result = await createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
        taskId: 'delivery_inherited_rollback',
        cwd: deliveryCwd,
        baseCommit,
        contract: CONTRACT,
        auditPath,
      });

      // 回退信号照旧判死（豁免不吞 ② 腿）。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/pool-guard.ts');
      expect(result.audit.baselineDrift?.inheritedPaths ?? []).not.toContain('src/app/services/pool-guard.ts');
    } finally {
      await fs.rm(sourceRoot, { recursive: true, force: true });
    }
  });
});
