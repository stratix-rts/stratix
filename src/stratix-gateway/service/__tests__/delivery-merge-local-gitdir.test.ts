/**
 * 文件职责：`stratix_delivery_merge` 落盘侧**分支引用缺席窄门**（@since task_1798577558521_1 ·
 *   mission_1798572043428_48）的守卫套件 —— 交付 worktree 是**自含 git 仓**（`.git` 是目录，
 *   交付分支 ref 落在工作区自己的 git 目录里）时，合并根里没有 `refs/heads/<branch>`，
 *   旧口径让 `git merge` 撞 "not something we can merge" 甩通用死因 ⇒ 调用方无从机读处置。
 *
 * 钉住六件事：
 *   1. **窄门拦截**：自含仓交付分支 + 合并根没有该引用 ⇒ failed + errorCode='branch_ref_not_in_merge_root'
 *      + detail 带搬 ref 指引（`git fetch '<worktree目录>' <branch>`）+ scene=合并根；**不产提交**
 *      （合并根提交数不变）、**不改引用**（refs/heads 不动 —— 落盘侧绝不自动搬 ref）；
 *   2. **形态是资格条件**：钩子给的目录是 linked worktree（`.git` 是 gitdir 指针文件）⇒ 不拦
 *      （通用死因照旧）—— 形态判不出自含就绝不拦正路；
 *   3. **钩子缺席降级**：没配 resolveBranchWorktree ⇒ 引用缺席时照旧让 git merge 自己报通用死因
 *      （行为与引入前逐字一致，errorCode 键整体缺席）；
 *   4. **钩子异常降级**：返回 null / 抛错 / 目录不存在 ⇒ 一律不猜，降级通用死因；
 *   5. **守卫序**：幂等门在窄门之前 —— 交付头树与合并根 HEAD 同树 ⇒ already_merged 照回；
 *   6. **对照正路**：引用在合并根里的正常分支 ⇒ merged 路 receipt 无 errorCode（成功形状零变）。
 *
 * 输入：mkdtemp 临时仓（真 git，全 plumbing 不 checkout；`git init` 到子目录 + commit-tree 造自含仓、
 *   `git worktree add` 造 linked 对照）。
 * 输出：jest 断言。
 * 禁止事项：不打桩 git；不在测试里自动搬 ref（与产品同一条边界）。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  DELIVERY_MERGE_ERROR_BRANCH_REF_NOT_IN_MERGE_ROOT,
  createDeliveryMergeNode,
  type MergeDeliveryNodeOptions,
} from '../delivery-merge-node';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

/** 主检出（合并根）布局：master 一个提交，HEAD 在 master 上，working tree 干净。 */
function makeMergeRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-root-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  return dir;
}

/**
 * 自含交付仓（真实布局 · 不 checkout）：git init 到指定目录，在自己的对象库里造
 * 「master 基提交（README.md）+ 交付分支（基提交 + extra.txt）」—— 与合并根历史**无共同对象**
 * （merge-base 判不了 / 无祖先 ⇒ 门二放行），树与合并根 HEAD **不同**（门三放行）。
 */
function makeSelfContainedDeliveryRepo(
  deliveryDir: string,
  taskId: string,
): { readonly branch: string; readonly head: string } {
  fs.mkdirSync(deliveryDir, { recursive: true });
  git(deliveryDir, ['init', '-q', '-b', 'master']);
  git(deliveryDir, ['config', 'user.email', 'stratix@example.invalid']);
  git(deliveryDir, ['config', 'user.name', 'Stratix Test']);
  const base = git(deliveryDir, ['commit-tree', makeTree(deliveryDir, []), '-m', 'delivery base']);
  const head = git(deliveryDir, ['commit-tree', makeTree(deliveryDir, ['extra.txt']), '-p', base, '-m', `delivery ${taskId}`]);
  const branch = `stratix/${taskId}`;
  git(deliveryDir, ['update-ref', `refs/heads/${branch}`, head]);
  return { branch, head };
}

/** 在**指定仓**的对象库里拼树（entries 为空 = 空树；每项 = 文件名）。 */
function makeTree(cwd: string, fileNames: readonly string[]): string {
  const lines = fileNames
    .map((name) => {
      const blob = execFileSync(
        'git',
        ['hash-object', '-w', '--stdin'],
        { cwd, encoding: 'utf8', input: `content of ${name}\n` },
      ).trim();
      return `100644 blob ${blob}\t${name}\n`;
    })
    .join('');
  return execFileSync('git', ['mktree'], { cwd, encoding: 'utf8', input: lines }).trim();
}

/**
 * linked worktree（对照形态）：`git worktree add` 造 —— `.git` 是 gitdir 指针**文件**，
 * 分支引用在主检出里（本仓 prepare 的正常产物形态）。
 */
function makeLinkedWorktree(mergeRoot: string, name: string, branch: string): string {
  git(mergeRoot, ['worktree', 'add', '-b', branch, path.join(mergeRoot, name)]);
  return path.join(mergeRoot, name);
}

describe('分支引用缺席窄门（自含 git 仓交付）', () => {
  let mergeRoot: string;
  let deliveryDir: string;
  let branch: string;
  let head: string;
  let baseCommit: string;

  beforeEach(() => {
    mergeRoot = makeMergeRoot();
    baseCommit = git(mergeRoot, ['rev-parse', 'HEAD']);
    deliveryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-delivery-local-'));
    const made = makeSelfContainedDeliveryRepo(deliveryDir, 'task_gitdir_local');
    branch = made.branch;
    head = made.head;
    void head;
  });

  afterEach(() => {
    fs.rmSync(mergeRoot, { recursive: true, force: true });
    fs.rmSync(deliveryDir, { recursive: true, force: true });
  });

  it('① 自含仓交付分支：failed + errorCode + 搬 ref 指引 + scene=合并根，零提交零引用变化', async () => {
    const commitsBefore = git(mergeRoot, ['rev-list', '--count', 'HEAD']);
    const refsBefore = git(mergeRoot, ['for-each-ref', 'refs/heads']);
    const node = createDeliveryMergeNode({
      cwd: mergeRoot,
      resolveBranchWorktree: () => deliveryDir,
    });

    const receipt = await node.merge({ branch, baseCommit });

    expect(receipt.outcome).toBe('failed');
    expect(receipt.errorCode).toBe(DELIVERY_MERGE_ERROR_BRANCH_REF_NOT_IN_MERGE_ROOT);
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.scene).toBe(mergeRoot);
    expect(receipt.detail).toContain(`refs/heads/${branch}`);
    expect(receipt.detail).toContain(deliveryDir);
    expect(receipt.detail).toContain('git fetch');
    expect(receipt.detail).toContain('stratix_delivery_merge');
    // 零提交、零引用变化（落盘侧绝不自动搬 ref）。
    expect(git(mergeRoot, ['rev-list', '--count', 'HEAD'])).toBe(commitsBefore);
    expect(git(mergeRoot, ['for-each-ref', 'refs/heads'])).toBe(refsBefore);
  });

  it('② 形态是资格条件：钩子给的是 linked worktree ⇒ 不拦（落回通用死因），errorCode 缺席', async () => {
    const linked = makeLinkedWorktree(mergeRoot, 'linked-ws', 'stratix/linked_ws_other');
    const node = createDeliveryMergeNode({
      cwd: mergeRoot,
      resolveBranchWorktree: (input) => (input.branch === branch ? linked : null),
    });

    const receipt = await node.merge({ branch, baseCommit });

    // linked 的分支引用在合并根里也找不到（这条分支只长在自含仓）⇒ 窄门不拦 ⇒ git merge
    //   自己报通用死因（与引入前逐字一致）——errorCode 键整体缺席。（git 输出随本地化，
    //   断言语言无关：死因里点名分支 + 不带窄门码。）
    expect(receipt.outcome).toBe('failed');
    expect(receipt.errorCode).toBeUndefined();
    expect(receipt.detail).toContain(branch);
    expect(receipt.detail).not.toContain(DELIVERY_MERGE_ERROR_BRANCH_REF_NOT_IN_MERGE_ROOT);
  });

  it('③ 钩子缺席：引用缺席 ⇒ 通用死因（行为与引入前逐字一致）', async () => {
    const node = createDeliveryMergeNode({ cwd: mergeRoot });

    const receipt = await node.merge({ branch, baseCommit });

    expect(receipt.outcome).toBe('failed');
    expect(receipt.errorCode).toBeUndefined();
    // git merge 的通用死因（语言无关断言：死因里点名分支）。
    expect(receipt.detail).toContain(branch);
    expect(receipt.detail).not.toContain(DELIVERY_MERGE_ERROR_BRANCH_REF_NOT_IN_MERGE_ROOT);
  });

  it('④ 钩子返回 null / 抛错 / 目录不存在：一律降级通用死因（不猜）', async () => {
    const nullReceipt = await createDeliveryMergeNode({
      cwd: mergeRoot,
      resolveBranchWorktree: () => null,
    }).merge({ branch, baseCommit });
    expect(nullReceipt.outcome).toBe('failed');
    expect(nullReceipt.errorCode).toBeUndefined();

    const throwReceipt = await createDeliveryMergeNode({
      cwd: mergeRoot,
      resolveBranchWorktree: () => {
        throw new Error('registry unavailable');
      },
    }).merge({ branch, baseCommit });
    expect(throwReceipt.outcome).toBe('failed');
    expect(throwReceipt.errorCode).toBeUndefined();

    const missingReceipt = await createDeliveryMergeNode({
      cwd: mergeRoot,
      resolveBranchWorktree: () => '/nonexistent/dir',
    }).merge({ branch, baseCommit });
    expect(missingReceipt.outcome).toBe('failed');
    expect(missingReceipt.errorCode).toBeUndefined();
  });

  it('⑤ 幂等门在窄门之前：同树交付头 ⇒ already_merged（窄门不截胡幂等）', async () => {
    const node = createDeliveryMergeNode({
      cwd: mergeRoot,
      resolveBranchWorktree: () => deliveryDir,
    });

    // 交付头 = 合并根 HEAD（同树）⇒ 先判 already_merged，窄门轮不到。
    const receipt = await node.merge({
      branch,
      baseCommit,
      headCommit: git(mergeRoot, ['rev-parse', 'HEAD']),
    });

    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.errorCode).toBeUndefined();
  });

  it('⑥ 对照正路：引用在合并根里的分支 ⇒ merged 路 receipt 无 errorCode（成功形状零变）', async () => {
    // 同一份交付树挂在**合并根自己**的 refs/heads 下 ⇒ 引用在，走真 merge 正路。
    const deliveryTree = makeTree(mergeRoot, ['extra.txt']);
    const normalBranch = 'stratix/normal_path';
    const commit = git(mergeRoot, [
      'commit-tree', deliveryTree, '-p', baseCommit, '-m', 'delivery normal',
    ]);
    git(mergeRoot, ['update-ref', `refs/heads/${normalBranch}`, commit]);
    const node = createDeliveryMergeNode({ cwd: mergeRoot });

    const receipt = await node.merge({ branch: normalBranch, baseCommit });

    expect(receipt.outcome).toBe('merged');
    expect(receipt.errorCode).toBeUndefined();
    expect(receipt.mergeCommit).not.toBeNull();
  });
});
