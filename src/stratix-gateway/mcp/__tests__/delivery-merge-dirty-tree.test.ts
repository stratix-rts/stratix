/**
 * 文件职责：`stratix_delivery_merge` 落盘侧（service/delivery-merge-node.ts）dirty_tree 口径的
 *   守卫套件（task_1797487274042_3 · dirty_tree 口径修复）。
 * 钉住四件事：
 *   1. **新口径**：`git status --porcelain` 输出里**只有非 `??` 行**（tracked 修改 / 删除 / 暂存）
 *      算 dirty；scene 仅有 `??` 未跟踪文件（verify:python-selftests 写进仓库树的运行产物那一类）
 *      不停手，合并路径走通 —— merge 真要覆盖未跟踪文件时 git 自然报错走 failed，无需预掩码；
 *   2. **旧守卫不回归**：scene 有 tracked `M` 行 ⇒ 仍 dirty_tree 停手；`M` + `??` 混合同判
 *      （非 `??` 行存在即算）；
 *   3. **红线行为不回归**：绝不 stash / checkout / reset —— 停手现场原样（HEAD / 分支 / 文件
 *      内容 / stash 栈全不动），放行路径也不清洗未跟踪产物；
 *   4. **判不了 ≠ 判没了**：git 探测跑不成（status null）⇒ failed、scene=null，不被新口径吞掉。
 * 禁止事项：不打桩 git —— 判据（porcelain 行分类）必须真跑一遍；fixture 全在 mkdtemp 临时仓里造，
 *   且**全程 plumbing**（hash-object / read-tree / commit-tree / update-ref + 临时索引
 *   GIT_INDEX_FILE）—— 测试自身也不 checkout / reset / stash 任何树（连临时仓都不碰红线），
 *   不碰本仓。
 *
 * @since task_1797487274042_3
 */

import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDeliveryMergeNode } from '../../service/delivery-merge-node';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

interface RepoFixture {
  readonly dir: string;
  /** master 的分叉点（base）。 */
  readonly base: string;
  /** 交付分支 autopilot/task_1 的 head。 */
  readonly head: string;
}

/**
 * 临时仓布局（当前检出停在 master = 合并落点，working tree 干净）：
 *   master（A · README.md）── autopilot/task_1（B · base 树 + delivered.txt）
 * 交付分支用**临时索引**（GIT_INDEX_FILE）+ commit-tree 造：delivered.txt 只存在于该分支的树里，
 *   不落盘、不污染主索引，因此不需要任何 checkout。
 */
function makeRepo(): RepoFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-dirtytree-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: dir,
    encoding: 'utf8',
    input: 'delivered\n',
  }).trim();
  const fixtureIndex = path.join(dir, '.git', 'fixture-index');
  const withIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: fixtureIndex },
    }).trim();
  withIndex(['read-tree', base]);
  withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, 'delivered.txt']);
  const tree = withIndex(['write-tree']);
  const head = git(dir, ['commit-tree', tree, '-p', base, '-m', 'delivery']);
  git(dir, ['update-ref', 'refs/heads/autopilot/task_1', head]);
  return { dir, base, head };
}

describe('delivery_merge dirty_tree 口径（task_1797487274042_3 · 只有非 `??` 行算 dirty）', () => {
  const dirs: string[] = [];
  const makeFixture = (): RepoFixture => {
    const fixture = makeRepo();
    dirs.push(fixture.dir);
    return fixture;
  };
  const makeNode = (cwd: string) => createDeliveryMergeNode({ cwd, timeoutMs: 15_000 });

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('① scene 仅有 `??` 未跟踪文件 ⇒ 不停手，合并路径走通（merged）', async () => {
    const repo = makeFixture();
    // 复刻实证形状：运行产物写进仓库树（reports/release-acceptance/），porcelain 全是 `??` 行。
    const scratchDir = path.join(repo.dir, 'reports', 'release-acceptance');
    fs.mkdirSync(scratchDir, { recursive: true });
    const scratch = path.join(scratchDir, 'python-selftests-run.json');
    fs.writeFileSync(scratch, '{"ok":true}\n', 'utf8');
    const porcelainLines = git(repo.dir, ['status', '--porcelain']).split('\n').filter((line) => line.length > 0);
    expect(porcelainLines.length).toBeGreaterThan(0);
    expect(porcelainLines.every((line) => line.startsWith('??'))).toBe(true);

    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.mergeCommit).toBe(git(repo.dir, ['rev-parse', 'HEAD']));
    // 合并真的走通：交付内容落进当前分支；未跟踪产物原样（不清洗现场）。
    expect(fs.readFileSync(path.join(repo.dir, 'delivered.txt'), 'utf8')).toBe('delivered\n');
    expect(fs.readFileSync(scratch, 'utf8')).toBe('{"ok":true}\n');
  });

  test('② scene 有 tracked `M` 行 ⇒ 仍 dirty_tree 停手（旧守卫不回归）', async () => {
    const repo = makeFixture();
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'dirty\n', 'utf8');
    const headBefore = git(repo.dir, ['rev-parse', 'HEAD']);
    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('dirty_tree');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.scene).toBe(repo.dir);
    expect(receipt.detail).toContain('tracked');
    // 没动手：HEAD 不变。
    expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(headBefore);
  });

  test('③ tracked `M` + `??` 混合 ⇒ 仍 dirty_tree（非 `??` 行存在即算）', async () => {
    const repo = makeFixture();
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'dirty\n', 'utf8');
    fs.writeFileSync(path.join(repo.dir, 'scratch.log'), 'run\n', 'utf8');
    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('dirty_tree');
    expect(receipt.mergeCommit).toBeNull();
  });

  test('④ 红线：绝不 stash / checkout / reset —— 停手现场原样、放行路径不清洗未跟踪产物', async () => {
    // 停手路径：tracked `M` ⇒ dirty_tree，HEAD / 分支 / 文件内容 / stash 栈全不动。
    const repo = makeFixture();
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'dirty\n', 'utf8');
    const headBefore = git(repo.dir, ['rev-parse', 'HEAD']);
    const branchBefore = git(repo.dir, ['symbolic-ref', '--short', 'HEAD']);
    await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(git(repo.dir, ['symbolic-ref', '--short', 'HEAD'])).toBe(branchBefore);
    expect(git(repo.dir, ['stash', 'list'])).toBe('');
    expect(fs.readFileSync(path.join(repo.dir, 'README.md'), 'utf8')).toBe('dirty\n');
    // 放行路径：全新临时仓只放 `??` 文件 ⇒ merged，未跟踪产物存活、stash 栈仍空。
    const clean = makeFixture();
    const scratch = path.join(clean.dir, 'scratch.log');
    fs.writeFileSync(scratch, 'run-output\n', 'utf8');
    const receipt = await makeNode(clean.dir).merge({ branch: 'autopilot/task_1', baseCommit: clean.base });
    expect(receipt.outcome).toBe('merged');
    expect(fs.readFileSync(scratch, 'utf8')).toBe('run-output\n');
    expect(git(clean.dir, ['stash', 'list'])).toBe('');
  });

  test('⑥ 放行 `??` 的安全网：merge 真要覆盖未跟踪文件 ⇒ 自然 failed，文件原样保留', async () => {
    const repo = makeFixture();
    // 未跟踪文件与交付分支里的 delivered.txt 同路径 ⇒ git merge 拒绝覆盖（aborting，现场不动）。
    const colliding = path.join(repo.dir, 'delivered.txt');
    fs.writeFileSync(colliding, 'untracked-run-output\n', 'utf8');
    const headBefore = git(repo.dir, ['rev-parse', 'HEAD']);
    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.scene).toBe(repo.dir);
    expect(receipt.detail).toContain('delivered.txt');
    // failed_is_truth：HEAD 不动，未跟踪文件原样保留（不清洗现场）。
    expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(headBefore);
    expect(fs.readFileSync(colliding, 'utf8')).toBe('untracked-run-output\n');
  });

  test('⑤ 探测判不了（runner 报 spawn 错）⇒ failed、scene=null（判不了 ≠ 判没了，不猜）', async () => {
    const repo = makeFixture();
    const node = createDeliveryMergeNode({
      cwd: repo.dir,
      timeoutMs: 15_000,
      runner: (() => ({
        status: null,
        stdout: '',
        stderr: '',
        error: new Error('spawn git ENOENT'),
      })) as unknown as typeof spawnSync,
    });
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.scene).toBeNull();
    expect(receipt.detail).toContain('ENOENT');
  });
});
