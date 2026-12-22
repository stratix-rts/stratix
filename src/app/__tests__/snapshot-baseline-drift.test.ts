import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

  import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';
  import { wipCommitSubject } from '../services/task-workspace-lifecycle-node';

/**
 * 守卫：**快照交付基线漂移**（落基线检测）—— 事故 task_1797381283775_12（M0）与
 *   task_1797381363436_13（m4new）两次 WIP 快照交付，master 修复提交 1a52e42a（只读参考）。
 *
 * 事故形状（复演于本文件的夹具）：
 *   ① 任务基线 A 派出，交付分支从 A 长出；
 *   ② 在途期间集成分支落地了同仓增量 B（合同外路径：池容量守卫等）；
 *   ③ 交付分支的 HEAD 被挪到 B，而**工作树内容仍停在过期基线 A**（整树落盘的来源）；
 *   ④ 快照收尾把工作树整树落盘 ⇒ 交付相对集成分支**回退**了合同外路径。
 *
 * 为什么旧口径看不见：G2 写范围审计此前只看**基点相对差异**
 *   （`git diff --name-only baseCommit --`）—— 过期基线与工作树内容一致 ⇒
 *   被回退的合同外路径在基点两侧**都不出现** ⇒ 差异表里空空如也 ⇒ 全绿放行。
 *   真正能看见它的是**工作树相对分支 HEAD 的差异**（`git diff --name-only HEAD --`）
 *   与**交付树相对共同祖先的差异**（`git diff --name-only <mergeBase> --`）。
 *
 * 本守卫钉住的裁决：
 *   1. 红灯（② 口径）：M0 形态（工作树停在过期基线、分支 HEAD 在集成分支新提交）⇒ G2 **拒收**
 *      （failureCode = write_scope_violation，既有失败码词汇表不新增码），
 *      且审计的 baselineDrift 点名被整树回退的合同外路径；
 *   2. 红灯可复现：同一形态下，基点相对差异（audit.changes）**确实看不见**那条路径
 *      （证明盲区是真实的，不是断言写歪）；
 *   3. 红灯（③ 口径）：过期内容已被**提交**进分支历史（工作树 == 分支 HEAD）⇒ ② 看不见、
 *      ③ 看得见 ⇒ 同样拒收；
 *   4. 绿灯不误伤：集成分支推进、但交付分支没被挪位（工作树 = 分支 HEAD + 合同内改动）⇒
 *      G2 照常放行，审计里**不出现** baselineDrift 键（形状不变纪律：空则不写）；
 *   5. 既有判定不放宽：合同外改动（工作树直接改）照旧判 write_scope_violation。
 */

/** 仓库根（审计文件落在仓库的 tmp/ 下，不污染 git status）。 */
const REPO_ROOT = path.join(__dirname, '..', '..', '..');

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface DriftFixture {
  /** 源检出（集成分支所在处；它的 HEAD 就是集成分支头）。 */
  readonly sourceRoot: string;
  /** 交付工作树（任务 worktree；G2 审计的 cwd）。 */
  readonly deliveryCwd: string;
  /** 任务登记的基线（过期基线）。 */
  readonly baseCommit: string;
  /** 集成分支头（在途期间落地的同仓增量）。 */
  readonly integrationCommit: string;
}

/**
 * 夹具（拓扑同生产）：源检出（HEAD = 集成分支）+ 一条交付工作树（linked worktree）。
 * 交付分支默认停在基线上（正常形态）；调用方按用例推进它。
 */
async function makeFixture(prefix: string): Promise<DriftFixture> {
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

  // 基线 A：合同内的任务面 + 一条合同外的老文件（交付分支不许碰）。
  await write('reports/perf/measure.md', '# 测量口径\n');
  await write('src/app/services/pool-guard.ts', 'export const POOL_GUARD_V0 = 1;\n');
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'base']);
  const baseCommit = git(sourceRoot, ['rev-parse', 'HEAD']);

  // 集成分支增量 B：在途期间落地的同仓增量（合同外路径）。
  await write('src/app/services/pool-guard.ts', 'export const POOL_GUARD_V1 = 2;\n');
  await write('src/app/__tests__/pool-guard.test.ts', "it('池容量守卫', () => { expect(1).toBe(1); });\n");
  git(sourceRoot, ['add', '-A']);
  git(sourceRoot, ['commit', '-m', 'integration increment']);
  const integrationCommit = git(sourceRoot, ['rev-parse', 'HEAD']);

  // 交付工作树：**从基线长出**（HEAD 停在基线上 = 正常形态）。
  const deliveryCwd = path.join(sourceRoot, 'delivery');
  git(sourceRoot, ['worktree', 'add', '-b', 'stratix/task-drift', deliveryCwd, baseCommit]);
  return { sourceRoot, deliveryCwd, baseCommit, integrationCommit };
}

/** 把交付分支的 HEAD 挪到集成分支增量上，工作树内容仍留在过期基线（M0 形态的来源）。 */
function moveDeliveryHeadToIntegration(fixture: DriftFixture): void {
  // `reset --soft` 挪分支指针：索引与工作树原样留在过期基线的内容上。
  git(fixture.deliveryCwd, ['reset', '--soft', fixture.integrationCommit]);
}

/** 在工作树里写下合同内的交付物（未提交）。 */
async function writeDeliveryArtifact(root: string): Promise<void> {
  await fs.writeFile(path.join(root, 'reports/perf/measure.md'), '# 测量口径（本次交付）\n', 'utf8');
}

async function destroyFixture(fixture: DriftFixture): Promise<void> {
  await fs.rm(fixture.sourceRoot, { recursive: true, force: true });
}

/** 合同：只允许 reports/perf 这一个目录；池容量守卫等路径一律合同外。 */
const CONTRACT = {
  allowedPaths: ['reports/perf'],
  forbiddenPaths: [] as string[],
  verificationCommands: ['node -e "process.exit(0)"'],
};

async function review(fixture: DriftFixture, taskId: string) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
    taskId,
    cwd: fixture.deliveryCwd,
    baseCommit: fixture.baseCommit,
    contract: CONTRACT,
    auditPath,
  });
}

/** 同 review，但登记基点由调用方给定（快照合并提交等不在 fixture.baseCommit 上的形态）。 */
function reviewAt(fixture: DriftFixture, baseCommit: string, taskId: string) {
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 60_000 })({
    taskId,
    cwd: fixture.deliveryCwd,
    baseCommit,
    contract: CONTRACT,
    auditPath,
  });
}

describe('G2 交付审计 · 快照交付基线漂移（落基线检测）', () => {
  it('M0 形态：工作树停在过期基线、分支 HEAD 在集成分支新提交 ⇒ G2 拒收并点名被整树回退的合同外路径', async () => {
    const fixture = await makeFixture('snapshot-baseline-drift-red-');
    try {
      // M0 形态：分支 HEAD 挪到集成分支增量，工作树内容仍停在过期基线。
      moveDeliveryHeadToIntegration(fixture);
      // 合同内的交付物写在工作树里（未提交）——快照收尾会把它一起落盘。
      await writeDeliveryArtifact(fixture.deliveryCwd);

      const result = await review(fixture, 'snapshot_drift_red');

      // 红灯：G2 拒收（既有失败码，不新增码）。
      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      // 被整树回退的合同外路径点名列在写范围违例里。
      expect(result.audit.writeScope.violations).toContain('src/app/services/pool-guard.ts');
      expect(result.audit.writeScope.violations).toContain('src/app/__tests__/pool-guard.test.ts');
      // 落基线留痕：基点 / 分支 HEAD / 共同祖先 / 落差路径都在。
      expect(result.audit.baselineDrift).toBeDefined();
      expect(result.audit.baselineDrift?.baseCommit).toBe(fixture.baseCommit);
      expect(result.audit.baselineDrift?.mergeBase).toBe(fixture.integrationCommit);
      expect(result.audit.baselineDrift?.hiddenPaths).toContain('src/app/services/pool-guard.ts');
      expect(result.audit.baselineDrift?.rolledBackPaths).toContain('src/app/services/pool-guard.ts');
      // 红灯可复现：基点相对差异（audit.changes）**看不见**那条被回退的路径 ——
      // 这正是旧口径漏放行的盲区本身（断言钉的是「基点两侧都没有它」这个事实）。
      expect(result.audit.changes).not.toContain('src/app/services/pool-guard.ts');
      expect(result.audit.changes).toContain('reports/perf/measure.md');
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('过期内容已被提交进分支历史（工作树 == 分支 HEAD）⇒ 共同祖先口径照样拒收', async () => {
    const fixture = await makeFixture('snapshot-baseline-drift-committed-');
    try {
      // 分支 HEAD 挪到集成分支增量，随后把过期基线的内容**提交**进去（② 口径此时看不见）。
      moveDeliveryHeadToIntegration(fixture);
      git(fixture.deliveryCwd, ['add', '-A']);
      git(fixture.deliveryCwd, ['commit', '-m', 'stale tree landed']);
      await writeDeliveryArtifact(fixture.deliveryCwd);

      const result = await review(fixture, 'snapshot_drift_committed');

      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/pool-guard.ts');
      expect(result.audit.baselineDrift?.mergeBasePaths).toContain('src/app/services/pool-guard.ts');
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('共同祖先口径用不上（集成分支头与登记基点无祖先关系）⇒ 工作树口径照样拒收', async () => {
    const fixture = await makeFixture('snapshot-baseline-drift-fallback-');
    try {
      // 源检出的 HEAD 停在**登记基点本身**（主检出落在陈旧分支上的形态）：
      // 共同祖先 = 登记基点 ⇒ 共同祖先口径按闸跳过（它与基点相对差异同解，不重复判）。
      git(fixture.sourceRoot, ['checkout', '-b', 'stale-line', fixture.baseCommit]);
      // M0 形态照旧：分支 HEAD 挪到集成分支增量，工作树内容停在过期基线。
      moveDeliveryHeadToIntegration(fixture);
      await writeDeliveryArtifact(fixture.deliveryCwd);

      const result = await review(fixture, 'snapshot_drift_fallback');

      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/pool-guard.ts');
      // 共同祖先口径被闸跳过（mergeBase 为空），拒收来自工作树口径。
      expect(result.audit.baselineDrift?.mergeBase).toBeNull();
      expect(result.audit.baselineDrift?.hiddenPaths).toContain('src/app/services/pool-guard.ts');
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('集成分支推进但交付分支未挪位（工作树 = 分支 HEAD + 合同内改动）⇒ G2 照常放行且不留 baselineDrift 键', async () => {
    const fixture = await makeFixture('snapshot-baseline-drift-green-');
    try {
      // 集成分支已推进（集成分支头 ≠ 基线），但交付分支 HEAD 仍在基线上、工作树只有合同内改动。
      await writeDeliveryArtifact(fixture.deliveryCwd);

      const result = await review(fixture, 'snapshot_drift_green');

      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      expect(result.audit.writeScope.status).toBe('passed');
      // 形状不变纪律：没有漂移证据就不写这个键。
      expect(result.audit.baselineDrift).toBeUndefined();
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('既有判定不放宽：合同外改动（工作树直接改）照旧判 write_scope_violation', async () => {
    const fixture = await makeFixture('snapshot-baseline-drift-outofscope-');
    try {
      await fs.writeFile(
        path.join(fixture.deliveryCwd, 'src/app/services/pool-guard.ts'),
        'export const POOL_GUARD_DRIFTED = 3;\n',
        'utf8',
      );

      const result = await review(fixture, 'snapshot_drift_out_of_scope');

      expect(result.status).toBe('failed');
      expect(result.failureCode).toBe('write_scope_violation');
      expect(result.audit.writeScope.violations).toContain('src/app/services/pool-guard.ts');
    } finally {
      await destroyFixture(fixture);
    }
  });

  it('R2 落后形态：登记基点是快照合并提交、集成线其后又推进 ⇒ 方向一闸关、保守方向二放行（不冤枉父线改动）', async () => {
    const fixture = await makeFixture('snapshot-baseline-drift-r2-behind-');
    try {
      // 线形（复演冤案 task_1797924912724_7 的拓扑）：
      //   ① 交付分支从集成分支头长出，先落一笔生产同形的 WIP 快照提交；父线自带
      //      的**合同外**文件（docs/AGENT-COMPAT.md —— 冤案 task_1797924912724_7 被
      //      误判的原文路径）随该提交进 M1 第一父；
      //   ② 再并集成分支头 ⇒ 登记基点成为**快照合并提交 M1**（闸 b 第一父链命中放行）；
      //   ③ 集成线其后**又独立推进**（集成分支头越过 M1 的第二父）；
      //   ④ worker 在 M1 之后只改合同内文件（工作树未提交 = 快照交付形态）。
      // ① 先写合同内快照存档（与 ④ 的交付物内容不同，保证工作树有实差），再落
      //   生产同形的 WIP 快照提交（`-c` 覆写位置与 commitWipSnapshot 逐字同形）。
      await fs.writeFile(
        path.join(fixture.deliveryCwd, 'reports/perf/measure.md'),
        '# 测量口径（快照存档）\n',
        'utf8',
      );
      // 父线自带的合同外文件（冤案本体）：它属于基点血统，不是本次 worker 的改动 ——
      // 旧闸下它会随 mergeBasePaths 混进判罚（正是 docs/AGENT-COMPAT.md 冤案机理）。
      await fs.mkdir(path.join(fixture.deliveryCwd, 'docs'), { recursive: true });
      await fs.writeFile(
        path.join(fixture.deliveryCwd, 'docs/AGENT-COMPAT.md'),
        '# Agent 兼容备忘（父线自带）\n',
        'utf8',
      );
      git(fixture.deliveryCwd, ['add', '-A']);
      git(fixture.deliveryCwd, [
        '-c', 'user.name=Stratix', '-c', 'user.email=stratix@localhost',
        'commit', '-m', wipCommitSubject('task_r2_behind_prev'),
      ]);
      git(fixture.deliveryCwd, ['merge', '--no-edit', fixture.integrationCommit]);
      const registeredBase = git(fixture.deliveryCwd, ['rev-parse', 'HEAD']);
      // ③ 集成线在 M1 之后继续推进（合同外增量：只进集成分支，不进交付分支）。
      await fs.writeFile(
        path.join(fixture.sourceRoot, 'src/app/services/pool-guard.ts'),
        'export const POOL_GUARD_V2 = 3;\n',
        'utf8',
      );
      await fs.writeFile(
        path.join(fixture.sourceRoot, 'src/app/__tests__/pool-guard.test.ts'),
        "it('池容量守卫 v2', () => { expect(1).toBe(1); });\n",
        'utf8',
      );
      git(fixture.sourceRoot, ['add', '-A']);
      git(fixture.sourceRoot, ['commit', '-m', 'integration increment after snapshot merge']);
      // ④ worker 从 M1 长出，只改合同内文件（快照存档 ⇒ 本次交付物，工作树实差仅此一条）。
      await writeDeliveryArtifact(fixture.deliveryCwd);

      const result = await reviewAt(fixture, registeredBase, 'snapshot_drift_r2_behind');

      // 落后形态不冤枉：共同祖先落后于集成头 ⇒ 方向一闸关 ⇒ mergeBase 口径不启动，
      // M1 第一父自带的快照存档改动不得混进判罚（旧闸在此误放行 ⇒ 假阳）；
      // 唯一的工作树实差（交付物）落在基点相对差异里 ⇒ hiddenPaths 亦空 ⇒
      // 按形状不变纪律（空则不写）整个 baselineDrift 键都不落 —— 键缺席即「闸关」
      // 的确定性探针：闸若误开，mergeBasePaths 会立刻吃进集成分支未吸收的增量并爆红。
      expect(result.audit.baselineDrift).toBeUndefined();
      expect(result.audit.writeScope.violations).toEqual([]);
      // 绿灯：父线自带的合同外文件虽在基点相对差异里可见（它属于基点血统），
      // 但它不是 worker 的改动 —— 修复后不进判罚（旧闸在此判 write_scope_violation，
      // violations 含 docs/AGENT-COMPAT.md ⇒ 冤案）。
      expect(result.status).toBe('passed');
      expect(result.failureCode).toBeNull();
      expect(result.audit.changes).toEqual(['reports/perf/measure.md']);
    } finally {
      await destroyFixture(fixture);
    }
  });
});
