/**
 * 已知副产物豁免路径（sideEffectExemptPaths）G2 交付枚举（@since task_1798322048567_1）。
 *
 * 复演场景（task_1798310733147_64 的使命）：验收链 pretypecheck→sync:dev-fallback
 * 自动改写 scripts/repo-split/dev-fallback-manifest.json（不在合同写范围）⇒
 * G2 交付枚举把它卷进 changes ⇒ 越界误伤，worker 只能发 blocking 提问停机等裁决。
 * 修复口径：合同 `sideEffectExemptPaths` 显式登记已知副产物，G2 枚举点在写范围审计
 * **之前**把命中条目剔除出 changes，审计留痕 `sideEffectExclusions`
 * （确有排除才写键，形状不变纪律）；收尾快照面由 task-workspace-lifecycle 恢复基点形态。
 *
 * 本文件只证 G2 交付面（task-delivery-node）的枚举点判定与留痕：
 *   1) 未声明 + tracked 范围外文件被改写 ⇒ 既有行为：write_scope_violation（基线钉子）；
 *   2) 声明 + tracked 副产物改写 + 合同内交付 ⇒ 副产物剔除出 changes、判定 passed、留痕；
 *   3) 声明但零写动 ⇒ 键不出现（形状逐字节）；
 *   4) 深层路径命中（段前缀语义），同名兄弟目录不误伤。
 */
import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';

import { createNodeTaskDeliveryReviewer } from '../services/task-delivery-node';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');

const SIDE_EFFECT_PATH = 'scripts/repo-split/dev-fallback-manifest.json';

function git(workspace: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: workspace, encoding: 'utf8' }).trim();
}

interface FixtureRepo {
  readonly root: string;
  baseCommit: string;
}

async function makeFixtureRepo(): Promise<FixtureRepo> {
  // 与 task-delivery-preset-paths.test.ts 的 makeFixtureRepo 同款：夹具落在仓库树下
  // （tmp/ 在 .gitignore 内），node_modules 软链指回仓库（保持同构）。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-side-effect-'));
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

/** 合同：副产物路径**不**进 allowedPaths —— 它是任务期必然产生但不属交付的副产物，
 * 豁免语义正是「不进写范围也不进交付枚举」（与 presetPaths 并入 allowedPaths 的形态相反）。 */
function contractWith(options: {
  readonly sideEffectExemptPaths?: readonly string[];
  readonly verificationCommands?: readonly string[];
}) {
  return {
    allowedPaths: ['src/app/services'],
    forbiddenPaths: [] as string[],
    verificationCommands: options.verificationCommands ?? ['node -e "process.exit(0)"'],
    ...(options.sideEffectExemptPaths !== undefined
      ? { sideEffectExemptPaths: options.sideEffectExemptPaths }
      : {}),
  };
}

async function runReview(
  fixture: FixtureRepo,
  contract: ReturnType<typeof contractWith>,
  taskId: string,
): Promise<Awaited<ReturnType<ReturnType<typeof createNodeTaskDeliveryReviewer>>>> {
  // 审计文件写在工作区外（仓库 dataDir 布局 task-artifacts/<taskId>/gates/），
  // 与 preset-paths 模板同款 —— 否则审计文件本身触发 write_scope_violation。
  const auditPath = path.join(REPO_ROOT, 'tmp', 'task-artifacts', taskId, 'gates', 'delivery.json');
  return createNodeTaskDeliveryReviewer({ timeoutMs: 30_000 })({
    taskId,
    cwd: fixture.root,
    baseCommit: fixture.baseCommit,
    contract,
    auditPath,
  });
}

interface PersistedAudit {
  readonly changes: readonly string[];
  readonly sideEffectExclusions?: readonly string[];
}

describe('G2 已知副产物豁免路径（sideEffectExemptPaths）', () => {
  it('未声明 + tracked 范围外文件被改写 ⇒ 既有行为：write_scope_violation（基线钉子）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 基线带已跟踪的副产物文件（真实形态：dev-fallback-manifest 本来就在仓库里）。
      await fs.mkdir(path.join(fixture.root, 'scripts', 'repo-split'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, SIDE_EFFECT_PATH), 'base\n', 'utf8');
      git(fixture.root, ['add', SIDE_EFFECT_PATH]);
      git(fixture.root, ['commit', '-m', 'parent seeds dev-fallback-manifest']);
      fixture.baseCommit = git(fixture.root, ['rev-parse', 'HEAD']);
      // 任务期动作：验收链改写副产物（tracked、不在写范围）。
      await fs.writeFile(path.join(fixture.root, SIDE_EFFECT_PATH),
        '{"worldRoot":"../world"}\n', 'utf8');
      await fs.writeFile(path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note: string }\n', 'utf8');

      const review = await runReview(fixture, contractWith({}), 'task_se_g2_no_declaration');
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      // 未声明豁免 ⇒ 改写照旧卷进 changes ⇒ 越界判死（task_64 停机根因，逐字保留）。
      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(persisted.changes).toContain(SIDE_EFFECT_PATH);
      expect('sideEffectExclusions' in persisted).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('声明 + tracked 副产物改写 + 合同内交付 ⇒ 剔除出 changes、判定 passed、审计留痕', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.mkdir(path.join(fixture.root, 'scripts', 'repo-split'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, SIDE_EFFECT_PATH), 'base\n', 'utf8');
      git(fixture.root, ['add', SIDE_EFFECT_PATH]);
      git(fixture.root, ['commit', '-m', 'parent seeds dev-fallback-manifest']);
      fixture.baseCommit = git(fixture.root, ['rev-parse', 'HEAD']);
      // 任务期动作：副产物被验收链改写（范围外、登记豁免）+ 合同内交付照常。
      await fs.writeFile(path.join(fixture.root, SIDE_EFFECT_PATH),
        '{"worldRoot":"../world"}\n', 'utf8');
      await fs.writeFile(path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note: string }\n', 'utf8');

      const review = await runReview(
        fixture, contractWith({ sideEffectExemptPaths: [SIDE_EFFECT_PATH] }), 'task_se_g2_hit',
      );
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      // 副产物不再触发越界误伤，判定照旧 passed（先于写范围审计剔除）。
      expect(review.status).toBe('passed');
      expect(persisted.changes).not.toContain(SIDE_EFFECT_PATH);
      // 合同内交付照常在 changes（枚举点只剔除豁免命中，不吞业务改动）。
      expect(persisted.changes).toContain('src/app/services/delivery-ping.ts');
      // 留痕：确有排除才写键。
      expect(persisted.sideEffectExclusions).toEqual([SIDE_EFFECT_PATH]);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('声明但副产物零写动 ⇒ 审计不写 sideEffectExclusions 键（形状逐字节不变）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note: string }\n', 'utf8');

      const review = await runReview(
        fixture, contractWith({ sideEffectExemptPaths: [SIDE_EFFECT_PATH] }), 'task_se_g2_clean',
      );
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      expect(review.status).toBe('passed');
      expect(persisted.changes).toEqual(['src/app/services/delivery-ping.ts']);
      expect('sideEffectExclusions' in persisted).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('深层路径命中（段前缀语义），同名兄弟目录不误伤', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 深层路径（scripts/ 前缀覆盖）+ 兄弟路径（scripts2/ 不被段前缀吞）各写一个。
      await fs.mkdir(path.join(fixture.root, 'scripts', 'repo-split'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'scripts', 'repo-split', 'other.json'), 'deep\n', 'utf8');
      await fs.mkdir(path.join(fixture.root, 'scripts2'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, 'scripts2', 'sibling.json'), 'sibling\n', 'utf8');

      const review = await runReview(
        fixture, contractWith({ sideEffectExemptPaths: ['scripts'] }), 'task_se_g2_deep',
      );
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      expect(review.status).toBe('passed');
      expect(persisted.changes).not.toContain('scripts/repo-split/other.json');
      expect(persisted.sideEffectExclusions).toEqual(['scripts/repo-split/other.json']);
      // 兄弟目录不在登记前缀内 ⇒ 不剔除（交由写范围判定；本夹具只断言枚举面）。
      expect(persisted.changes).toContain('scripts2/sibling.json');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});
