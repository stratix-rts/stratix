import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { taskDeliveryFailureText } from '../services/task-delivery';
import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';
import type { TaskDeliveryAuditWithProtectedPathHits } from '../services/task-delivery-node';

/**
 * 写范围×受保护路径语义冲突修复守卫（task_1797456478581_3 · 事故 task_1797451913016_14）。
 *
 * 背景：受保护路径（DEFAULT_PROTECTED_PATHS，如 docs/rubric）的语义是「风险升档」，
 * 但 G2 写范围审计把同一批路径硬判 write_scope_violation ⇒ 守仓内惯例
 * （自评报告落 docs/rubric/agent_*.md）而合同未放行 docs/** 的 worker 被判违规。
 * 修复后（消费层方案 C）：受保护路径命中不再计入 writeScope.violations，
 * 改在审计留 protectedPathHits，升档语义仍由 G1 门禁层双写 high risk 兜住。
 *
 * 本文件钉三条行为：
 *   1) docs/rubric 命中且合同未放行 ⇒ 不再失败，审计带 protectedPathHits（升档证据）；
 *   2) 清单外的普通路径越界（src/foo.ts）⇒ 照旧失败，失败码 write_scope_violation 不变；
 *   3) 审计留痕存在：writeScope 块 + protectedPathHits 落进持久化审计文件。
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
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-protected-path-'));
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.email', 'stratix@example.invalid']);
  git(root, ['config', 'user.name', 'Stratix Test']);
  await fs.mkdir(path.join(root, 'src/app/services'), { recursive: true });
  await fs.writeFile(path.join(root, 'src/app/services/keep.ts'), 'export const keep = true;\n', 'utf8');
  // npx/jest 的二进制解析：夹具落在仓库 tmp/ 下（.gitignore 覆盖，不污染 git status），
  // node_modules 沿目录树向上软链到仓库依赖（正常形态，不触发 node_modules 门禁）。
  await fs.symlink(path.join(REPO_ROOT, 'node_modules'), path.join(root, 'node_modules'), 'dir');
  git(root, ['add', '-A']);
  git(root, ['commit', '-m', 'base']);
  const baseCommit = git(root, ['rev-parse', 'HEAD']);
  return { root, baseCommit };
}

async function destroyFixtureRepo(root: string): Promise<void> {
  await fs.rm(root, { recursive: true, force: true });
}

async function deliver(
  fixture: FixtureRepo,
  taskId: string,
  contract: {
    readonly allowedPaths: readonly string[];
    readonly forbiddenPaths?: readonly string[];
  },
) {
  // 审计文件写在工作区外（与 G2 现场同构），否则 untracked 的审计文件本身会触发越界判定。
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 30_000 })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract: {
      allowedPaths: contract.allowedPaths,
      forbiddenPaths: contract.forbiddenPaths ?? [],
      verificationCommands: ['node -e "process.exit(0)"'],
    },
    auditPath,
  });
}

describe('受保护路径命中走升档不硬拒（task_1797456478581_3）', () => {
  it('守卫1：docs/rubric 命中且合同未放行 ⇒ 不再失败，审计带 protectedPathHits（升档证据）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const report = path.join(fixture.root, 'docs/rubric/agent_fix_repro.md');
      await fs.mkdir(path.dirname(report), { recursive: true });
      await fs.writeFile(report, '# 自评报告\n', 'utf8');

      const review = await deliver(fixture, 'task_protected_path_escalate', {
        allowedPaths: ['src/app/services'],
      });

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.writeScope.status).toBe('passed');
      expect(review.audit.writeScope.violations).toEqual([]);
      expect((review.audit as TaskDeliveryAuditWithProtectedPathHits).protectedPathHits)
        .toEqual(['docs/rubric/agent_fix_repro.md']);
      expect(review.audit.changes).toContain('docs/rubric/agent_fix_repro.md');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('守卫2：清单外的普通路径越界（src/foo.ts）⇒ 照旧拒绝，失败码 write_scope_violation 不变', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.mkdir(path.join(fixture.root, 'src'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'src/foo.ts'), 'export const foo = 1;\n', 'utf8');
      // committed 腿守护普通路径越界；untracked 越界由 scope-failure 套件守护。
      git(fixture.root, ['add', 'src/foo.ts']);
      git(fixture.root, ['commit', '-m', 'worker committed out of scope']);

      const review = await deliver(fixture, 'task_plain_path_still_rejected', {
        allowedPaths: ['src/app/services'],
      });

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(review.audit.writeScope.status).toBe('failed');
      expect(review.audit.writeScope.violations).toEqual(['src/foo.ts']);
      expect((review.audit as TaskDeliveryAuditWithProtectedPathHits).protectedPathHits)
        .toBeUndefined();
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('守卫3：审计留痕存在（writeScope + protectedPathHits 落进持久化审计文件）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const report = path.join(fixture.root, 'docs/rubric/agent_fix_trace.md');
      await fs.mkdir(path.dirname(report), { recursive: true });
      await fs.writeFile(report, '# 自评报告\n', 'utf8');
      const taskId = 'task_protected_path_audit_trace';
      const review = await deliver(fixture, taskId, { allowedPaths: ['src/app/services'] });

      const audit = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as {
        taskId: string;
        status: string;
        writeScope: { status: string; violations: readonly string[] };
        protectedPathHits?: readonly string[];
        verification: readonly unknown[];
      };
      expect(audit.taskId).toBe(taskId);
      expect(audit.status).toBe('passed');
      expect(audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
      expect(audit.protectedPathHits).toEqual(['docs/rubric/agent_fix_trace.md']);
      // 留痕不只 protectedPathHits 一处：验证记录（含内置空白检查）也齐。
      expect(audit.verification.length).toBeGreaterThanOrEqual(1);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('边界1：docs/rubric 已被合同放行 ⇒ 不产生 protectedPathHits（合同授权优先，升档口径不变）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const report = path.join(fixture.root, 'docs/rubric/agent_fix_allowed.md');
      await fs.mkdir(path.dirname(report), { recursive: true });
      await fs.writeFile(report, '# 报告\n', 'utf8');
      git(fixture.root, ['add', 'docs/rubric/agent_fix_allowed.md']);
      git(fixture.root, ['commit', '-m', 'worker committed allowed report']);

      const review = await deliver(fixture, 'task_protected_path_contract_allowed', {
        allowedPaths: ['src/app/services', 'docs/rubric'],
      });

      expect(review.status).toBe('passed');
      expect((review.audit as TaskDeliveryAuditWithProtectedPathHits).protectedPathHits)
        .toBeUndefined();
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('边界2：受保护路径命中与普通越界并存 ⇒ 只拒普通越界，protectedPathHits 照记', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const report = path.join(fixture.root, 'docs/rubric/agent_fix_mixed.md');
      await fs.mkdir(path.dirname(report), { recursive: true });
      await fs.writeFile(report, '# 自评报告\n', 'utf8');
      await fs.writeFile(path.join(fixture.root, 'src/foo.ts'), 'export const foo = 1;\n', 'utf8');
      // 普通越界走 committed 腿；docs/rubric 保持 untracked，守护 protectedPathHits 升档留痕。
      git(fixture.root, ['add', 'src/foo.ts']);
      git(fixture.root, ['commit', '-m', 'worker committed out of scope']);

      const review = await deliver(fixture, 'task_protected_path_mixed', {
        allowedPaths: ['src/app/services'],
      });

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(review.audit.writeScope.violations).toEqual(['src/foo.ts']);
      expect((review.audit as TaskDeliveryAuditWithProtectedPathHits).protectedPathHits)
        .toEqual(['docs/rubric/agent_fix_mixed.md']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});


/**
 * 三链路守卫：自评（docs/rubric/agent_*.md）纳入交付证据链（task_1797477898078_3）。
 *
 * 三条链路各钉一例 —— 自评从「约定俗成的旁门」变成「交付证据链的一环」后，
 * 三处口径必须同时成立：
 *   ① 合同面：派单合同缺省放行 docs/rubric/**（scripts/stratix-dispatch.py）⇒
 *      合规交付（自评写入 + 正常改动）照旧放行 passed；
 *   ② 越界面：清单外的路径照旧硬拒 write_scope_violation —— 失败码与词表逐字不变；
 *   ③ 升档面：合同未放行却写了 docs/rubric ⇒ 命中 protectedPathHits 留痕、
 *      status 重分类 passed（升档证据交给门禁层双写 high risk，不硬拒）。
 *
 * 本文件只补钉子：生产行为（gate-table.ts / task-delivery-node.ts）逐字不动。
 */
describe('三链路守卫：自评纳入交付证据链（task_1797477898078_3）', () => {
  it('链路① 合规交付放行：自评目录已获授权 ⇒ passed，不记升档留痕', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 合同放行自评目录 = 派单合同缺省放行 docs/rubric/** 的效果。
      await fs.writeFile(
        path.join(fixture.root, 'src/app/services/keep.ts'),
        'export const keep = true;\nexport const extra = 1;\n',
        'utf8',
      );
      const report = path.join(fixture.root, 'docs/rubric/agent_task_chain1.md');
      await fs.mkdir(path.dirname(report), { recursive: true });
      await fs.writeFile(report, '# 自评报告\n', 'utf8');
      git(fixture.root, ['add', 'src/app/services/keep.ts', 'docs/rubric/agent_task_chain1.md']);
      git(fixture.root, ['commit', '-m', 'worker committed allowed delivery']);

      const review = await deliver(fixture, 'task_chain1_contract_allowed', {
        allowedPaths: ['src/app/services', 'docs/rubric'],
      });

      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.writeScope.status).toBe('passed');
      expect(review.audit.writeScope.violations).toEqual([]);
      // 合同授权 ⇒ 不记升档留痕（升档口径不变：只记「没授权却碰了」的命中）。
      expect((review.audit as TaskDeliveryAuditWithProtectedPathHits).protectedPathHits)
        .toBeUndefined();
      expect(review.audit.changes).toContain('docs/rubric/agent_task_chain1.md');
      expect(review.audit.changes).toContain('src/app/services/keep.ts');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('链路② 清单外越界硬拒：失败码与 violations 词表逐字不变', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.mkdir(path.join(fixture.root, 'src'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'src/foo.ts'), 'export const foo = 1;\n', 'utf8');
      await fs.mkdir(path.join(fixture.root, 'docs/notes'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'docs/notes/plan.md'), '# 计划\n', 'utf8');
      // 两条普通越界都走 committed 腿；violation 词表与失败文案逐字断言保持不动。
      git(fixture.root, ['add', 'src/foo.ts', 'docs/notes/plan.md']);
      git(fixture.root, ['commit', '-m', 'worker committed out of scope']);

      const review = await deliver(fixture, 'task_chain2_out_of_scope', {
        allowedPaths: ['src/app/services'],
      });

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(review.audit.writeScope.status).toBe('failed');
      // 词表逐字不变：清单外路径逐条点名、排序不变（自评目录不在其中）。
      expect(review.audit.writeScope.violations).toEqual(['docs/notes/plan.md', 'src/foo.ts']);
      expect((review.audit as TaskDeliveryAuditWithProtectedPathHits).protectedPathHits)
        .toBeUndefined();
      // 失败文案逐字不变：写范围越界 + 逐条清单 + 审计路径。
      expect(taskDeliveryFailureText(review)).toContain(
        '写范围越界：docs/notes/plan.md, src/foo.ts；审计：',
      );
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('链路③ docs/rubric 自评写入：命中 protectedPathHits 留痕且 status 重分类 passed', async () => {
    const fixture = await makeFixtureRepo();
    try {
      const report = path.join(fixture.root, 'docs/rubric/agent_task_chain3.md');
      await fs.mkdir(path.dirname(report), { recursive: true });
      await fs.writeFile(report, '# 自评报告\n', 'utf8');

      const review = await deliver(fixture, 'task_chain3_rubric_escalated', {
        allowedPaths: ['src/app/services'],
      });

      // 合同没放行自评目录 ⇒ 放行来自「重分类」，不是合同授权。
      expect(review.audit.writeScope.allowedPaths).not.toContain('docs/rubric');
      // status 重分类为 passed：摘空 violations 后 writeScope.status 翻绿（下游只看 status）。
      expect(review.status).toBe('passed');
      expect(review.failureCode).toBeNull();
      expect(review.audit.writeScope.status).toBe('passed');
      expect(review.audit.writeScope.violations).toEqual([]);
      // 命中留痕：protectedPathHits 逐条点名（升档证据，交给门禁层双写 high risk）。
      expect((review.audit as TaskDeliveryAuditWithProtectedPathHits).protectedPathHits)
        .toEqual(['docs/rubric/agent_task_chain3.md']);

      // 留痕落盘：审计文件里同样带 protectedPathHits 与 passed（事后可复算）。
      const audit = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as {
        status: string;
        writeScope: { status: string; violations: readonly string[] };
        protectedPathHits?: readonly string[];
      };
      expect(audit.status).toBe('passed');
      expect(audit.writeScope).toMatchObject({ status: 'passed', violations: [] });
      expect(audit.protectedPathHits).toEqual(['docs/rubric/agent_task_chain3.md']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});
