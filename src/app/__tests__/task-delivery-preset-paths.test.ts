/**
 * 预置目录（presetPaths）交付排除（@since task_1798177939438_15）。
 *
 * 复演场景（任务原文的使命）：`.kling-home` 凭据目录由父会话预复制进任务 worktree
 * （运行时依赖），任务期间必然写动 —— G2 交付枚举把整目录差量卷进 changes
 * ⇒ 越界误伤/体积误判，且预置目录会跟着交付流进 master。
 * 修复口径：合同 `presetPaths` 显式登记，两层闸门强制排除——
 *   闸① 枚举点：tracked+untracked 合并成 changes 后剔除命中条目，审计留痕
 *        `presetPathExclusions`（确有排除才写键，形状不变纪律）；
 *   闸② 合并面：integration-pipeline 用 `--no-commit` 两段式把 merge 带入的
 *        命中条目从集成分支剔除（见 integration-pipeline 侧测试）。
 *
 * 本文件只证 G2 交付面（task-delivery-node）的枚举点判定与留痕：
 *   1) 未声明 presetPaths ⇒ 全形状不变（审计不含 presetPathExclusions 键）；
 *   2) 声明 + 预置目录写动（tracked 修改 + untracked 新增两腿）⇒ changes 不含、
 *      判定照旧 passed、审计留痕；
 *   3) 声明但零写动 ⇒ 键不出现（形状逐字节）；
 *   4) 预置目录内深层路径命中（段前缀语义，不误伤同名兄弟目录）。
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
  baseCommit: string;
}

async function makeFixtureRepo(): Promise<FixtureRepo> {
  // 与 task-delivery-whitespace-exempt.test.ts 的 makeFixtureRepo 同款：夹具落在仓库
  // 树下（tmp/ 在 .gitignore 内），node_modules 软链指回仓库（node 合同命令不需要依赖
  // 树，但保持同构）。
  const parent = path.join(REPO_ROOT, 'tmp');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'task-delivery-preset-paths-'));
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

/** 合同：allowedPaths 里显式带上预置目录（派单面会把 presetPaths 自动并入 allowedPaths，
 * 本夹具直接按派单后的生效形态构造，聚焦闸①枚举点本体）。 */
function contractWith(options: {
  readonly presetPaths?: readonly string[];
  readonly verificationCommands?: readonly string[];
}) {
  return {
    allowedPaths: ['src/app/services', ...(options.presetPaths ?? [])],
    forbiddenPaths: [] as string[],
    verificationCommands: options.verificationCommands ?? ['node -e "process.exit(0)"'],
    ...(options.presetPaths !== undefined ? { presetPaths: options.presetPaths } : {}),
  };
}

async function runReview(
  fixture: FixtureRepo,
  contract: ReturnType<typeof contractWith>,
  taskId: string,
): Promise<Awaited<ReturnType<ReturnType<typeof createNodeTaskDeliveryReviewer>>>> {
  // 审计文件写在工作区外（仓库 dataDir 布局 task-artifacts/<taskId>/gates/），
  // 与 task-delivery-node.test.ts 同款 —— 否则审计文件本身触发 write_scope_violation。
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
  readonly presetPathExclusions?: readonly string[];
}

describe('G2 预置目录交付排除（presetPaths）', () => {
  it('未声明 presetPaths ⇒ 无预置豁免：审计不含排除键，未提交越界照常判死', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 未登记 ⇒ 工作树里的预置目录改动照旧进 changes（既有行为：按合同写范围判）。
      await fs.mkdir(path.join(fixture.root, '.kling-home'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, '.kling-home', 'token.json'), 'v1\n', 'utf8');

      const review = await runReview(fixture, contractWith({}), 'task_preset_no_declaration');
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      expect(persisted.changes).toContain('.kling-home/token.json');
      expect('presetPathExclusions' in persisted).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('声明 + 预置目录写动（tracked 修改 + untracked 新增两腿）⇒ 剔除出 changes、判定照旧、审计留痕', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 基线里先带一个已跟踪的预置目录文件（父会话预复制的仓库形态），任务期改它（tracked 腿）。
      await fs.mkdir(path.join(fixture.root, '.kling-home'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, '.kling-home', 'token.json'), 'v1\n', 'utf8');
      git(fixture.root, ['add', '.kling-home/token.json']);
      git(fixture.root, ['commit', '-m', 'parent seeds .kling-home']);
      fixture.baseCommit = git(fixture.root, ['rev-parse', 'HEAD']);
      // 任务期动作：tracked 腿（改 token）+ untracked 腿（新文件）+ 合同内交付（改动交付文件）。
      await fs.writeFile(path.join(fixture.root, '.kling-home', 'token.json'), 'v2 (runtime)\n', 'utf8');
      await fs.writeFile(path.join(fixture.root, '.kling-home', 'session.json'), 'wip\n', 'utf8');
      await fs.writeFile(path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note: string }\n', 'utf8');

      const review = await runReview(
        fixture, contractWith({ presetPaths: ['.kling-home'] }), 'task_preset_hit',
      );
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      expect(review.status).toBe('passed');
      // 两腿都从 changes 剔除（永不属交付物）。
      expect(persisted.changes).not.toContain('.kling-home/token.json');
      expect(persisted.changes).not.toContain('.kling-home/session.json');
      // 合同内交付照常在 changes（枚举点只剔除预置目录，不吞业务改动）。
      expect(persisted.changes).toContain('src/app/services/delivery-ping.ts');
      // 留痕：确有排除才写键，且两腿齐全。
      expect(persisted.presetPathExclusions).toEqual(['.kling-home/session.json', '.kling-home/token.json']);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('声明但预置目录零写动 ⇒ 审计不写 presetPathExclusions 键（形状逐字节不变）', async () => {
    const fixture = await makeFixtureRepo();
    try {
      await fs.writeFile(path.join(fixture.root, 'src/app/services/delivery-ping.ts'),
        'export interface DeliveryPing { note: string }\n', 'utf8');

      const review = await runReview(
        fixture, contractWith({ presetPaths: ['.kling-home'] }), 'task_preset_clean',
      );
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      expect(review.status).toBe('passed');
      expect(persisted.changes).toEqual(['src/app/services/delivery-ping.ts']);
      expect('presetPathExclusions' in persisted).toBe(false);
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);

  it('预置目录深层路径命中（段前缀语义），同名兄弟目录不误伤', async () => {
    const fixture = await makeFixtureRepo();
    try {
      // 深层路径（预置目录的子目录内）+ 同名兄弟目录（.kling-home-backup）各写一个文件。
      await fs.mkdir(path.join(fixture.root, '.kling-home', 'sub'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, '.kling-home', 'sub', 'creds'), 'deep\n', 'utf8');
      await fs.mkdir(path.join(fixture.root, '.kling-home-backup'), { recursive: true });
      await fs.writeFile(path.join(fixture.root, '.kling-home-backup', 'creds'), 'sibling\n', 'utf8');

      const review = await runReview(
        fixture, contractWith({ presetPaths: ['.kling-home'] }), 'task_preset_deep',
      );
      const persisted = JSON.parse(await fs.readFile(review.auditPath, 'utf8')) as PersistedAudit;

      expect(review.status).toBe('failed');
      expect(review.failureCode).toBe('write_scope_violation');
      // 深层命中被剔除；兄弟目录不在登记前缀内 —— 未登记 ⇒ 不剔除，
      // allowedPaths 未放行它且文件未提交 ⇒ 写范围判死。
      expect(persisted.changes).not.toContain('.kling-home/sub/creds');
      expect(persisted.presetPathExclusions).toEqual(['.kling-home/sub/creds']);
      expect(persisted.changes).toContain('.kling-home-backup/creds');
    } finally {
      await destroyFixtureRepo(fixture.root);
    }
  }, 60_000);
});
