/**
 * 文件职责：`stratix_delivery_merge` 落盘侧（service/delivery-merge-node.ts）两处守卫 +
 *   同树幂等 + 门零幂等先走 / 拒收信封修复线索的守卫套件（task_1797523891956_9 · detached
 *   HEAD 拒绝合并 + 同树 already_merged；task_1798154863587_1 · 幂等门先走 + 修复线索）。
 * 钉住六件事：
 *   1. **detached HEAD 拒绝合并** —— HEAD 不在任何分支上（游离头）⇒ failed，死因写明
 *      「HEAD 不在分支上（detached at <sha>），现场不清洗」；**不产提交**（全仓提交数不变）、
 *      HEAD 不动、没有任何引用指向新提交（实证 2026-12-18 00:07：发版部署把项目根置于
 *      detached HEAD，旧口径照常 `git merge --no-ff` 落在游离头上 ⇒ 回执 outcome=merged、
 *      审计记 merged，而 master/origin 一动不动 —— 照回执当「已并回」就静默丢交付）；
 *   2. **同树幂等** —— 交付头提交（信封 workspace.headCommit；缺省退回分支自身）的树与
 *      当前 HEAD 树完全一致 ⇒ already_merged，不产同树的空合并提交、HEAD 不动
 *      （实证里那份交付内容早已由另一个 commit 上了 master，交付分支本身不是基线祖先，
 *      merge-base --is-ancestor 判不出来）；
 *   3. **既有行为零回退** —— merged / dirty_tree / 探针失败三条老路原样；
 *   4. **判定顺序** —— detached 守卫在 dirty 守卫**之前**（游离头 + tracked 改动 ⇒ 死因写
 *      detached）；同树判定在 dirty 守卫**之后**（同树 + tracked 改动 ⇒ dirty_tree）；
 *   5. **判不了 ≠ 判没了** —— 探针崩了（status null）⇒ failed、scene=null，不猜。
 *   6. **幂等门先走 + 拒收信封带修复线索**（task_1798154863587_1）—— 主根 detached +
 *      未配回落根时先问幂等再拒：已并回（merge-base 祖先 / 同树）⇒ already_merged
 *      （门零不再拦在幂等门前面，completed 交付收割死锁就此解除）；真未并回 ⇒ failed
 *      死因写明 STRATIX_DELIVERY_MERGE_DEV_CHECKOUT 与一行修复指引；
 *      **配了回落根的正路不受影响**（⑦⑧⑨⑩⑪⑫ 照旧，守卫语义一条不松）。
 * 禁止事项：不打桩 git —— 判据必须真跑一遍；fixture 全在 mkdtemp 临时仓里造，且全程
 *   plumbing（hash-object / read-tree / commit-tree / update-ref + 临时索引 GIT_INDEX_FILE）——
 *   测试自身不 checkout / reset / stash 任何树（游离头用直写 .git/HEAD 造，**不碰任何 ref**），
 *   不碰本仓。
 *
 * @since task_1797523891956_9
 * @since task_1798154863587_1 · 门零幂等先走 + 拒收信封带回落根变量名与修复线索
 */

import { execFileSync, spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDeliveryMergeNode, DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE } from '../delivery-merge-node';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

interface RepoFixture {
  readonly dir: string;
  /** master 的提交（当前 HEAD）。 */
  readonly base: string;
  /** 交付分支 autopilot/task_1 的 head（树与 base **不同** —— 真有新内容）。 */
  readonly deliveryHead: string;
  /** 交付分支 autopilot/same 的 head（树与 base **完全相同**，提交历史不同）。 */
  readonly sameTreeHead: string;
}

/**
 * 临时仓布局（当前检出停在 master = 合并落点，working tree 干净）：
 *   master（A · README.md）
 *     ├── autopilot/task_1（B · base 树 + delivered.txt）—— 真交付
 *     └── autopilot/same（C · base 树，**同树**）—— 内容早就在基线里，只是提交不同
 * 两个交付分支都用**临时索引**（GIT_INDEX_FILE）+ commit-tree 造：delivered.txt 只存在于
 * 该分支的树里，不落盘、不污染主索引，因此不需要任何 checkout。
 */
function makeRepo(): RepoFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-guards-'));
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
  const deliveryHead = git(dir, ['commit-tree', tree, '-p', base, '-m', 'delivery']);
  git(dir, ['update-ref', 'refs/heads/autopilot/task_1', deliveryHead]);
  // 同树提交：树 = base 的树，父 = base ⇒ 内容早就在基线里，但**不是** base 的祖先。
  const baseTree = git(dir, ['rev-parse', `${base}^{tree}`]);
  const sameTreeHead = git(dir, ['commit-tree', baseTree, '-p', base, '-m', 'delivery (same tree)']);
  git(dir, ['update-ref', 'refs/heads/autopilot/same', sameTreeHead]);
  return { dir, base, deliveryHead, sameTreeHead };
}

/** 全仓提交数（所有 ref 可达的 commit 数）—— 用来钉「没产新提交」。 */
function commitCount(dir: string): number {
  return Number(git(dir, ['rev-list', '--all', '--count']));
}

interface FallbackFixture {
  /** 主根（makeRepo 的原仓），测前已直写 .git/HEAD ⇒ detached（发版部署的有意行为）。 */
  readonly main: string;
  /** 开发检出（`git worktree add` 出的同一仓另一个 worktree，HEAD 在 master 上）。 */
  readonly dev: string;
  /** master 的提交（两仓共享的基线）。 */
  readonly base: string;
  /** 交付分支 autopilot/task_1 的 head（树与 base 不同 —— 真有新内容）。 */
  readonly deliveryHead: string;
}

/**
 * 回落场景的临时布局（**同仓双 worktree** 模拟发版部署的真实形态，task_1797783090699_42）：
 *   - `main` = 主根（makeRepo 的原仓），测前把 .git/HEAD 直写成提交号 ⇒ detached；
 *   - `dev`  = **开发检出**（`git worktree add` 出的同一仓另一个 worktree，HEAD 在 master 上）——
 *     why 同仓而不是 clone：交付分支是部署根仓的 ref（任务工作区 = 部署根 `git worktree add`
 *     出来的检出），只有同仓检出才天然看得到交付分支；clone 看不到本地分支（只有
 *     remote-tracking），回落合并会扑空 —— 不是本特性要模拟的形态。
 * worktree add 是 fixture 物化（同 clone 的待遇）：只建新目录与 .git/worktrees 元数据，
 * 不改任何 ref、不动主根的工作区与索引；游离头照旧直写 .git/HEAD，零 stash。
 */
function makeFallbackFixture(dirs: string[]): FallbackFixture {
  const source = makeRepo();
  const dev = `${source.dir}-dev`;
  // 顺序敏感：**先**把主根直写成游离头，master 分支才腾得出来给开发检出
  // （同一分支不能同时被两个 worktree 检出 —— 恰好就是发版部署的真实形态）。
  fs.writeFileSync(path.join(source.dir, '.git', 'HEAD'), `${source.base}\n`);
  git(source.dir, ['worktree', 'add', '-q', dev, 'master']);
  dirs.push(source.dir, dev);
  return { main: source.dir, dev, base: source.base, deliveryHead: source.deliveryHead };
}

/* ══════════════ 登记头 ↔ 分支 tip 一致性闸（@since task_1798616313701_50） ══════════════ */

interface DivergedFixture {
  readonly dir: string;
  /** master 的提交（基线）。 */
  readonly base: string;
  /** 交付分支的**登记头**（worker 登记的那份，停在 WIP）。 */
  readonly registeredHead: string;
  /** 同分支的 **tip**（worker 后续补的正式交付 —— 实证 task_1798598851410_1 的形状）。 */
  readonly tip: string;
}

/**
 * 分叉形状的临时仓（复刻实证 task_1798598851410_1：登记 head=0a334e6a、分支 tip=63e5abc2，
 * tip 独含正式报告与 L0/L3 原始产物）：
 *   master（A · README.md）
 *     └── autopilot/task_diverged（W · wip.txt ← 登记头 / T · report.md ← tip 独有）
 * 全部用**临时索引** + commit-tree 造（W / T 的文件只在分支树里，不落盘、不碰主索引 ⇒
 * 测试自身不 checkout / reset / stash 任何树，不碰本仓）。
 */
function makeDivergedRepo(): DivergedFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-headtip-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  const index = path.join(dir, '.git', 'headtip-index');
  const withIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_INDEX_FILE: index },
    }).trim();
  const commitOn = (parent: string, file: string, content: string, message: string): string => {
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
      cwd: dir,
      encoding: 'utf8',
      input: content,
    }).trim();
    withIndex(['read-tree', parent]);
    withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
    const tree = withIndex(['write-tree']);
    return execFileSync('git', ['commit-tree', tree, '-p', parent, '-m', message], {
      cwd: dir,
      encoding: 'utf8',
    }).trim();
  };
  const registeredHead = commitOn(base, 'wip.txt', 'wip\n', 'W wip');
  const tip = commitOn(registeredHead, 'report.md', 'report\n', 'T final report');
  git(dir, ['update-ref', 'refs/heads/autopilot/task_diverged', tip]);
  fs.rmSync(index, { force: true });
  return { dir, base, registeredHead, tip };
}

describe('交付登记头 ↔ 分支 tip 一致性闸（@since task_1798616313701_50）', () => {
  const dirs: string[] = [];
  const makeFixture = (): DivergedFixture => {
    const fixture = makeDivergedRepo();
    dirs.push(fixture.dir);
    return fixture;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('① 分叉 ⇒ diverged + 阻断：两个完整 sha、独有提交数、改动文件清单齐备', () => {
    const fx = makeFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const verdict = node.checkHeadTip({
      branch: 'autopilot/task_diverged',
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(verdict.kind).toBe('diverged');
    expect(verdict.blocking).toBe(true);
    expect(verdict.registeredHead).toBe(fx.registeredHead);
    expect(verdict.branchTip).toBe(fx.tip);
    expect(verdict.uniqueCommitCount).toBe(1);
    expect(verdict.changedFiles).toEqual(['report.md']);
    // 拒绝文案逐字带两个完整 sha（父会话据此核对分支与登记头）。
    expect(verdict.why).toContain(fx.registeredHead);
    expect(verdict.why).toContain(fx.tip);
  });

  test('② 零副作用：checkHeadTip 只读 —— HEAD / 引用 / 提交数 / 工作树一律不动', () => {
    const fx = makeFixture();
    const commitsBefore = commitCount(fx.dir);
    const refsBefore = git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    node.checkHeadTip({
      branch: 'autopilot/task_diverged',
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(commitCount(fx.dir)).toBe(commitsBefore);
    expect(git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refsBefore);
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.base);
    expect(git(fx.dir, ['status', '--porcelain'])).toBe('');
    expect(git(fx.dir, ['stash', 'list'])).toBe('');
  });

  test('③ 登记头 == tip ⇒ consistent（既有形态不变：不阻断）', () => {
    const fx = makeFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const verdict = node.checkHeadTip({
      branch: 'autopilot/task_diverged',
      baseCommit: fx.base,
      headCommit: fx.tip,
    });
    expect(verdict.kind).toBe('consistent');
    expect(verdict.blocking).toBe(false);
  });

  test('④ 判不了 ≠ 判没了：分支引用不在合并根 / 信封缺登记头 ⇒ unknown 且不阻断', () => {
    const fx = makeFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const absent = node.checkHeadTip({
      branch: 'autopilot/absent',
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(absent.kind).toBe('unknown');
    expect(absent.blocking).toBe(false);
    const noHead = node.checkHeadTip({
      branch: 'autopilot/task_diverged',
      baseCommit: fx.base,
      headCommit: null,
    });
    expect(noHead.kind).toBe('unknown');
    expect(noHead.blocking).toBe(false);
  });

  test('⑤ 真合并入口：登记头停在 WIP 而 tip 独含正式交付 ⇒ 拒绝并回，零 git 副作用', async () => {
    const fx = makeFixture();
    const commitsBefore = commitCount(fx.dir);
    const refsBefore = git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const receipt = await node.merge({
      branch: 'autopilot/task_diverged',
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.errorCode).toBe(DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE);
    expect(receipt.detail).toContain(fx.registeredHead);
    expect(receipt.detail).toContain(fx.tip);
    // 零副作用：不产提交、不改引用、HEAD 不动、工作树干净、不 stash。
    expect(commitCount(fx.dir)).toBe(commitsBefore);
    expect(git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refsBefore);
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.base);
    expect(git(fx.dir, ['status', '--porcelain'])).toBe('');
    expect(git(fx.dir, ['stash', 'list'])).toBe('');
  });

  test('⑥ 反向钉：登记头 == tip ⇒ 真合并照旧（闸不误伤正常交付）', async () => {
    const fx = makeFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const receipt = await node.merge({
      branch: 'autopilot/task_diverged',
      baseCommit: fx.base,
      headCommit: fx.tip,
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.mergeCommit).toBe(git(fx.dir, ['rev-parse', 'HEAD']));
  });
});

/* ══════════════ 已并回形态（R2 · task_1798618741865_69） ══════════════ */

const HEAD_TIP_R2_BRANCH = 'autopilot/task_merged';

interface HeadTipRepoFixture {
  readonly dir: string;
  /** 信封里的**原始分叉点**（workspace.baseCommit 那一枚）—— 合并真正落点不是它。 */
  readonly base: string;
  /** 登记头 W（worker 登记的那份，停在 wip）。 */
  readonly registeredHead: string;
  /** 分支 tip T（worker 后续补的正式交付）。 */
  readonly tip: string;
  /** 并回落点当前 HEAD（合并真正落点）。 */
  readonly head: string;
}

/** `git merge-base --is-ancestor` 的退出码口径（真跑 git，不打桩）。 */
function isAncestor(dir: string, ancestor: string, descendant: string): boolean {
  const result = spawnSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
    cwd: dir,
    encoding: 'utf8',
  });
  return result.status === 0;
}

/**
 * 父会话 R2 的现场（**真临时 git 仓**，真实 merge —— 不是 plumbing 造的假形状）：
 *   master（A · README.md）
 *     └── autopilot/task_merged（W · wip.txt ← 登记头 / T · report.md ← tip）
 * 两种变体只差**一条 merge**：
 *   merged=true  ：master **no-ff 并回 T**（交付已在主线上），随后主线**再前进一个独立提交**
 *                 （next.txt）⇒ tip 是并回落点 HEAD 的祖先，却**不是**原始分叉点 A 的祖先
 *                 —— 这就是 R1 口径「已并回」判不出来的根因现场；
 *   merged=false ：master 停在 A（**未并回**）⇒ 未并回分叉的对照组。
 *
 * why 用真 merge 而不是 commit-tree 造：no-ff 合并提交的**双亲**结构（base + tip）
 *   正是「tip 已进主线血统、但基线已前进」这件事的 git 事实本身 —— plumbing 造不出同一个拓扑。
 */
function makeHeadTipRepo(options: { readonly merged: boolean }): HeadTipRepoFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-headtip-r2-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  // 交付分支：W（登记头 · wip.txt）→ T（tip · report.md）。
  git(dir, ['checkout', '-q', '-b', HEAD_TIP_R2_BRANCH]);
  fs.writeFileSync(path.join(dir, 'wip.txt'), 'wip\n', 'utf8');
  git(dir, ['add', 'wip.txt']);
  git(dir, ['commit', '-q', '-m', 'W wip']);
  const registeredHead = git(dir, ['rev-parse', 'HEAD']);
  fs.writeFileSync(path.join(dir, 'report.md'), 'report\n', 'utf8');
  git(dir, ['add', 'report.md']);
  git(dir, ['commit', '-q', '-m', 'T final report']);
  const tip = git(dir, ['rev-parse', 'HEAD']);
  git(dir, ['checkout', '-q', 'master']);
  if (options.merged) {
    // master **no-ff 并回 T** —— 交付已经在主线上（父会话 R2 的现场）。
    git(dir, ['merge', '--no-ff', '--no-edit', HEAD_TIP_R2_BRANCH]);
    // 主线随后**又前进一个独立提交**（并回之后 master 不是停在合并提交上）。
    fs.writeFileSync(path.join(dir, 'next.txt'), 'next\n', 'utf8');
    git(dir, ['add', 'next.txt']);
    git(dir, ['commit', '-q', '-m', 'master advances']);
  }
  const head = git(dir, ['rev-parse', 'HEAD']);
  return { dir, base, registeredHead, tip, head };
}

describe('登记头 ↔ 分支 tip 一致性闸 · 已并回形态（R2 · task_1798618741865_69）', () => {
  const dirs: string[] = [];
  const makeFixture = (merged: boolean): HeadTipRepoFixture => {
    const fixture = makeHeadTipRepo({ merged });
    dirs.push(fixture.dir);
    return fixture;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('① 已并回形态：tip 是并回落点 HEAD 的祖先（却不是原始分叉点的祖先）⇒ diverged 但**不阻断**', () => {
    const fx = makeFixture(true);
    // 现场前提（父会话 R2 的复现形态）：tip 已被 master no-ff 并回，主线随后又前进一个独立提交。
    expect(isAncestor(fx.dir, fx.tip, fx.head)).toBe(true);
    // 旧口径的比较对象（信封里的原始分叉点）判不出「已并回」—— 这正是 R1 误判的根因。
    expect(isAncestor(fx.dir, fx.tip, fx.base)).toBe(false);

    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const verdict = node.checkHeadTip({
      branch: HEAD_TIP_R2_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    // 分叉事实照旧如实透出（父会话看得见登记头与 tip 不一致）。
    expect(verdict.kind).toBe('diverged');
    expect(verdict.registeredHead).toBe(fx.registeredHead);
    expect(verdict.branchTip).toBe(fx.tip);
    expect(verdict.uniqueCommitCount).toBe(1);
    expect(verdict.changedFiles).toEqual(['report.md']);
    // 但**不阻断**（「已并回不阻断」）：并回是空动作。
    expect(verdict.blocking).toBe(false);
    expect(verdict.why).toContain('已在基线血统上');
  });

  test('② 已并回形态：真合并走既有幂等路（already_merged），HEAD / 引用 / 提交数 / 工作树一律不变', async () => {
    const fx = makeFixture(true);
    const commitsBefore = commitCount(fx.dir);
    const refsBefore = git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const receipt = await node.merge({
      branch: HEAD_TIP_R2_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.errorCode).toBeUndefined();
    // 零副作用：不产提交、不改引用、HEAD 不动、工作树干净、不 stash。
    expect(commitCount(fx.dir)).toBe(commitsBefore);
    expect(git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refsBefore);
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.head);
    expect(git(fx.dir, ['status', '--porcelain'])).toBe('');
    expect(git(fx.dir, ['stash', 'list'])).toBe('');
  });

  test('③ 反向钉：未并回的同一形状（master 没并回）⇒ 仍 blocking=true，真合并零副作用拒绝', async () => {
    const fx = makeFixture(false);
    // 现场前提：tip 不在并回落点 HEAD 的血统上（master 停在原始分叉点）。
    expect(isAncestor(fx.dir, fx.tip, fx.head)).toBe(false);
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const verdict = node.checkHeadTip({
      branch: HEAD_TIP_R2_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(verdict.kind).toBe('diverged');
    expect(verdict.blocking).toBe(true);

    const commitsBefore = commitCount(fx.dir);
    const refsBefore = git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const receipt = await node.merge({
      branch: HEAD_TIP_R2_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.errorCode).toBe(DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE);
    expect(receipt.detail).toContain(fx.registeredHead);
    expect(receipt.detail).toContain(fx.tip);
    // 零副作用：不产提交、不改引用、HEAD 不动、工作树干净、不 stash。
    expect(commitCount(fx.dir)).toBe(commitsBefore);
    expect(git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refsBefore);
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.head);
    expect(git(fx.dir, ['status', '--porcelain'])).toBe('');
    expect(git(fx.dir, ['stash', 'list'])).toBe('');
  });
});

/* ══════════════ rebase 重写链的窄豁免（R3 · task_1798621012056_77） ══════════════ */

const HEAD_TIP_R3_BRANCH = 'autopilot/task_rebase';

interface RebaseChainRepoFixture {
  readonly dir: string;
  /** 信封里的原始分叉点（workspace.baseCommit）。 */
  readonly base: string;
  /** rebase **前**的登记头（worker 登记的那份 sha）。 */
  readonly registeredHead: string;
  /** rebase **后**的重写链末端（= 分支 tip）。 */
  readonly rebasedTip: string;
  /** 并回落点当前 HEAD（master 前进到的那一笔）。 */
  readonly head: string;
}

/**
 * **真 rebase** 的重写现场（真临时 git 仓，不是 plumbing 造的假形状）：
 *   master(A · README.md) → 交付分支(W · src/core/foo.ts ← 登记头)
 *     → master 前进(U · README.md) → 交付分支 **rebase 到 master**（W' 重写链）
 * ⇒ 登记头 = W、分支 tip = W'：**同一份改动**（逐提交 patch-id 相同）、sha 不同。
 *
 * `extraCommit=true` 时在重写链**末端**再追一笔**没复核过**的提交（实证 task_1798598851410_1
 *   的形状）⇒ tip 侧多出一枚没复核过的提交 ⇒ 窄豁免**不成立** ⇒ 照旧拒。
 *
 * why 用真 rebase：重写链的 patch 等价性只有真 git 的 diff 才证得出来（plumbing 造的提交
 *   未必落在重写链的语义里）。
 */
function makeRebaseChainRepo(options: { readonly extraCommit?: boolean } = {}): RebaseChainRepoFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-headtip-r3-'));
  git(dir, ['init', '-q', '-b', 'master']);
  git(dir, ['config', 'user.email', 'stratix@example.invalid']);
  git(dir, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'base']);
  const base = git(dir, ['rev-parse', 'HEAD']);
  // 交付分支：一条提交 W（= 登记头）。
  git(dir, ['checkout', '-q', '-b', HEAD_TIP_R3_BRANCH]);
  fs.mkdirSync(path.join(dir, 'src', 'core'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'src', 'core', 'foo.ts'), 'export const FOO = 1;\n', 'utf8');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'W delivery']);
  const registeredHead = git(dir, ['rev-parse', 'HEAD']);
  // master 往前走一笔 ⇒ rebase 会重写交付链（sha 变、内容不变）。
  git(dir, ['checkout', '-q', 'master']);
  fs.writeFileSync(path.join(dir, 'README.md'), 'base + upstream\n', 'utf8');
  git(dir, ['add', 'README.md']);
  git(dir, ['commit', '-q', '-m', 'master advances']);
  git(dir, ['checkout', '-q', HEAD_TIP_R3_BRANCH]);
  git(dir, ['rebase', 'master']);
  let rebasedTip = git(dir, ['rev-parse', 'HEAD']);
  if (options.extraCommit === true) {
    // 重写链末端**再追一笔**没复核过的提交。
    fs.writeFileSync(path.join(dir, 'report.md'), 'unreviewed\n', 'utf8');
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'extra unreviewed']);
    rebasedTip = git(dir, ['rev-parse', 'HEAD']);
  }
  git(dir, ['checkout', '-q', 'master']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  return { dir, base, registeredHead, rebasedTip, head };
}

describe('登记头 ↔ 分支 tip 一致性闸 · rebase 重写链（R3 · task_1798621012056_77）', () => {
  const dirs: string[] = [];
  const makeFixture = (options: { readonly extraCommit?: boolean } = {}): RebaseChainRepoFixture => {
    const fixture = makeRebaseChainRepo(options);
    dirs.push(fixture.dir);
    return fixture;
  };

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('① patch 等价正例（真 rebase）：diverged 但**不阻断**（逐提交 patch 等价、tip 侧无额外提交）', () => {
    const fx = makeFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const verdict = node.checkHeadTip({
      branch: HEAD_TIP_R3_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    // 分叉事实照旧如实透出（登记头 ≠ tip）。
    expect(verdict.kind).toBe('diverged');
    expect(verdict.registeredHead).toBe(fx.registeredHead);
    expect(verdict.branchTip).toBe(fx.rebasedTip);
    // 但**不阻断**：并回不引入新内容。
    expect(verdict.blocking).toBe(false);
    expect(verdict.rebasedChain).toEqual({
      equivalent: true,
      registeredCommitCount: 1,
      tipCommitCount: 1,
    });
  });

  test('② patch 等价正例：真合并**不拒**、并得上（并回的正是重写链末端）', async () => {
    const fx = makeFixture();
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const receipt = await node.merge({
      branch: HEAD_TIP_R3_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.mergeCommit).toBe(git(fx.dir, ['rev-parse', 'HEAD']));
    expect(receipt.errorCode).toBeUndefined();
    // 并回的是**重写后的链**（合并提交的第二父 = rebasedTip）⇒ 台账 / 血统证据能对上实物。
    expect(git(fx.dir, ['rev-parse', `${receipt.mergeCommit ?? ''}^2`])).toBe(fx.rebasedTip);
  });

  test('③ tip 端多一枚未复核提交 ⇒ 窄豁免**不成立** ⇒ 照旧拒，零 git 副作用', async () => {
    const fx = makeFixture({ extraCommit: true });
    const node = createDeliveryMergeNode({ cwd: fx.dir, timeoutMs: 15_000 });
    const verdict = node.checkHeadTip({
      branch: HEAD_TIP_R3_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(verdict.kind).toBe('diverged');
    expect(verdict.blocking).toBe(true);
    expect(verdict.rebasedChain).toEqual({
      equivalent: false,
      registeredCommitCount: 1,
      tipCommitCount: 2,
    });

    const commitsBefore = commitCount(fx.dir);
    const refsBefore = git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)']);
    const receipt = await node.merge({
      branch: HEAD_TIP_R3_BRANCH,
      baseCommit: fx.base,
      headCommit: fx.registeredHead,
    });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.errorCode).toBe(DELIVERY_HEAD_TIP_DIVERGED_ERROR_CODE);
    expect(receipt.detail).toContain(fx.registeredHead);
    expect(receipt.detail).toContain(fx.rebasedTip);
    // 零副作用：不产提交、不改引用、HEAD 不动、工作树干净、不 stash。
    expect(commitCount(fx.dir)).toBe(commitsBefore);
    expect(git(fx.dir, ['for-each-ref', '--format=%(refname) %(objectname)'])).toBe(refsBefore);
    expect(git(fx.dir, ['rev-parse', 'HEAD'])).toBe(fx.head);
    expect(git(fx.dir, ['status', '--porcelain'])).toBe('');
    expect(git(fx.dir, ['stash', 'list'])).toBe('');
  });
});

describe('delivery_merge 两处守卫 + 同树幂等（task_1797523891956_9）', () => {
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

  test('① detached HEAD + 待并分支 ⇒ failed（死因写明 detached），零提交、HEAD 不动、无引用指向', async () => {
    const repo = makeFixture();
    const commitsBefore = commitCount(repo.dir);
    const refsBefore = git(repo.dir, ['for-each-ref', '--format=%(refname)']);
    // 造游离头：直写 .git/HEAD（git 自身也是这么存的）—— **不碰任何 ref**、不动工作树。
    fs.writeFileSync(path.join(repo.dir, '.git', 'HEAD'), `${repo.base}\n`);
    expect(git(repo.dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('HEAD');

    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toContain('detached');
    expect(receipt.detail).toContain(repo.base);
    expect(receipt.detail).toContain('不在分支上');
    // 现场不清洗：现场目录给出来（人接手用），仓里的东西一个没动。
    expect(receipt.scene).toBe(repo.dir);
    // 零提交、零引用变化：不会留下「merged 但无引用指向」的孤儿提交。
    expect(commitCount(repo.dir)).toBe(commitsBefore);
    expect(git(repo.dir, ['for-each-ref', '--format=%(refname)'])).toBe(refsBefore);
    expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(repo.base);
    // 红线：不 stash / 不 checkout / 不 reset。
    expect(git(repo.dir, ['stash', 'list'])).toBe('');
  });

  test('② 同树交付分支（信封 headCommit 的树 == 当前 HEAD 树）⇒ already_merged，HEAD 不动、零提交', async () => {
    const repo = makeFixture();
    const commitsBefore = commitCount(repo.dir);
    const receipt = await makeNode(repo.dir).merge({
      branch: 'autopilot/same',
      baseCommit: repo.base,
      headCommit: repo.sameTreeHead,
    });
    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toContain('同树');
    // HEAD 不动、没产新提交：同树的空合并提交不再发生。
    expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(repo.base);
    expect(commitCount(repo.dir)).toBe(commitsBefore);
  });

  test('②b 同树判定：信封没带 headCommit ⇒ 退回分支自身（分支 tip 的树同样判同树）', async () => {
    const repo = makeFixture();
    const commitsBefore = commitCount(repo.dir);
    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/same', baseCommit: repo.base });
    expect(receipt.outcome).toBe('already_merged');
    expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(repo.base);
    expect(commitCount(repo.dir)).toBe(commitsBefore);
  });

  test('③ 既有行为零回退：真交付（树不同）⇒ merged，合并提交落在当前分支上', async () => {
    const repo = makeFixture();
    const receipt = await makeNode(repo.dir).merge({
      branch: 'autopilot/task_1',
      baseCommit: repo.base,
      headCommit: repo.deliveryHead,
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.mergeCommit).toBe(git(repo.dir, ['rev-parse', 'HEAD']));
    // 合并真的落在**分支**上（master 前进，不是游离头）。
    expect(git(repo.dir, ['symbolic-ref', '--short', 'HEAD'])).toBe('master');
    expect(git(repo.dir, ['rev-parse', 'master'])).toBe(receipt.mergeCommit);
    expect(fs.readFileSync(path.join(repo.dir, 'delivered.txt'), 'utf8')).toBe('delivered\n');
  });

  test('③b 既有行为零回退：tracked 改动 ⇒ dirty_tree 停手（HEAD 不动）', async () => {
    const repo = makeFixture();
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'dirty\n', 'utf8');
    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('dirty_tree');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.scene).toBe(repo.dir);
    expect(git(repo.dir, ['rev-parse', 'HEAD'])).toBe(repo.base);
  });

  test('④ 判定顺序：detached 守卫在 dirty 之前（游离头 + tracked 改动 ⇒ 死因写 detached）', async () => {
    const repo = makeFixture();
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'dirty\n', 'utf8');
    fs.writeFileSync(path.join(repo.dir, '.git', 'HEAD'), `${repo.base}\n`);
    const receipt = await makeNode(repo.dir).merge({ branch: 'autopilot/task_1', baseCommit: repo.base });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.detail).toContain('detached');
    expect(receipt.detail).not.toContain('tracked');
  });

  test('⑤ 判定顺序：同树判定在 dirty 之后（同树 + tracked 改动 ⇒ dirty_tree，不报 already_merged）', async () => {
    const repo = makeFixture();
    fs.writeFileSync(path.join(repo.dir, 'README.md'), 'dirty\n', 'utf8');
    const receipt = await makeNode(repo.dir).merge({
      branch: 'autopilot/same',
      baseCommit: repo.base,
      headCommit: repo.sameTreeHead,
    });
    expect(receipt.outcome).toBe('dirty_tree');
  });

  test('⑥ 判不了 ≠ 判没了：探针崩了（status null）⇒ failed、scene=null、不猜', async () => {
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
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.scene).toBeNull();
    expect(receipt.detail).toContain('ENOENT');
  });

  /* ════════ 开发检出的回落根（@since task_1797783090699_42 · mission_1797782119156_51） ════════ */

  test('⑦ 回落正门：主根 detached + 配回落根 ⇒ 合并落开发检出，回执 scene=开发检出、detail 写回落路径', async () => {
    const fx = makeFallbackFixture(dirs);
    const mainRefsBefore = git(fx.main, ['for-each-ref', '--format=%(refname)']);
    const node = createDeliveryMergeNode({ cwd: fx.main, fallbackCwd: fx.dev, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: fx.base, headCommit: fx.deliveryHead });
    // 合并真的落在了开发检出：merged + delivered.txt 出现在 dev 的工作树里。
    expect(receipt.outcome).toBe('merged');
    expect(receipt.mergeCommit).toBe(git(fx.dev, ['rev-parse', 'HEAD']));
    expect(git(fx.dev, ['symbolic-ref', '--short', 'HEAD'])).toBe('master');
    expect(fs.readFileSync(path.join(fx.dev, 'delivered.txt'), 'utf8')).toBe('delivered\n');
    // 回执口径：scene = 实际合并根（开发检出）；detail 写明「主根 detached at <sha> → 回落 <开发检出>」。
    expect(receipt.scene).toBe(fx.dev);
    expect(receipt.detail).toContain('主根 detached at');
    expect(receipt.detail).toContain(fx.base);
    expect(receipt.detail).toContain(fx.dev);
    // 主根零污染：HEAD 不动、零引用变化、零提交（孤儿合并提交照旧不产）。
    expect(git(fx.main, ['rev-parse', 'HEAD'])).toBe(fx.base);
    expect(git(fx.main, ['for-each-ref', '--format=%(refname)'])).toBe(mainRefsBefore);
    // 红线：不 stash / 不 checkout / 不 reset（主根与开发检出都查一遍）。
    expect(git(fx.main, ['stash', 'list'])).toBe('');
    expect(git(fx.dev, ['stash', 'list'])).toBe('');
  });

  test('⑧ 没配回落根 ⇒ 照旧拒收：死因还是「不在分支上」，行为与既有守卫逐字一致', async () => {
    const fx = makeFallbackFixture(dirs);
    const node = createDeliveryMergeNode({ cwd: fx.main, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: fx.base, headCommit: fx.deliveryHead });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toContain('不在分支上');
    expect(receipt.detail).toContain('detached');
    // 开发检出没被动过：交付内容没有落进去。
    expect(fs.existsSync(path.join(fx.dev, 'delivered.txt'))).toBe(false);
    expect(git(fx.dev, ['rev-parse', 'HEAD'])).toBe(fx.base);
  });

  test('⑨ 回落根显式空串 = 没配（getter 返回空白也照旧拒收，不猜路径）', async () => {
    const fx = makeFallbackFixture(dirs);
    const node = createDeliveryMergeNode({ cwd: fx.main, fallbackCwd: '   ', timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: fx.base });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.detail).toContain('不在分支上');
    expect(fs.existsSync(path.join(fx.dev, 'delivered.txt'))).toBe(false);
  });

  test('⑩ 回落检出自己也在分支上但 tracked 脏 ⇒ dirty_tree，scene=开发检出（同一套守卫）', async () => {
    const fx = makeFallbackFixture(dirs);
    fs.writeFileSync(path.join(fx.dev, 'README.md'), 'dirty\n', 'utf8');
    const node = createDeliveryMergeNode({ cwd: fx.main, fallbackCwd: fx.dev, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: fx.base, headCommit: fx.deliveryHead });
    expect(receipt.outcome).toBe('dirty_tree');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.scene).toBe(fx.dev);
    expect(receipt.detail).toContain('主根 detached at');
    expect(receipt.detail).toContain('tracked');
    expect(git(fx.dev, ['rev-parse', 'HEAD'])).toBe(fx.base);
  });

  test('⑪ 回落检出自己也 detached ⇒ 不回落：failed + 死因写明「回落检出也不在分支上」', async () => {
    const fx = makeFallbackFixture(dirs);
    // 开发检出也造游离头：linked worktree 的 HEAD 落在 .git/worktrees/<name>/HEAD，
    // 这里按 fixture 纪律直写 gitfile（.git 文件内容 = gitdir 指针）指过去太绕，
    // 改用 git -C <dev> checkout --detach（fixture 物化同 clone 待遇，不动 ref、不 stash）。
    git(fx.dev, ['checkout', '--detach']);
    const node = createDeliveryMergeNode({ cwd: fx.main, fallbackCwd: fx.dev, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: fx.base, headCommit: fx.deliveryHead });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toContain('回落检出也不在分支上');
    expect(receipt.detail).toContain('detached');
    expect(receipt.scene).toBe(fx.main);
    expect(fs.existsSync(path.join(fx.dev, 'delivered.txt'))).toBe(false);
  });

  test('⑫ 回落检出同树幂等照样生效：交付内容已在开发检出基线 ⇒ already_merged，detail 仍写回落路径', async () => {
    const fx = makeFallbackFixture(dirs);
    // dev 的 HEAD 树与交付分支（autopilot/same）的树同树 ⇒ 同树幂等在回落根里判定。
    const node = createDeliveryMergeNode({ cwd: fx.main, fallbackCwd: fx.dev, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/same', baseCommit: fx.base });
    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toContain('主根 detached at');
    expect(receipt.detail).toContain(fx.dev);
    expect(git(fx.dev, ['rev-parse', 'HEAD'])).toBe(fx.base);
  });

  /* ══ 幂等门先走 + 拒收信封带修复线索（@since task_1798154863587_1 · 死锁缺口单） ══ */

  test('⑬ 幂等门先走：主根 detached + 未配回落根，交付内容已上基线（主根 ff 后同树）⇒ already_merged（不再被门零拦死）', async () => {
    const fx = makeFallbackFixture(dirs);
    // 现场复刻 mission_1798150263573_30 死锁形态：交付早已并回 master（dev 上手工 no-ff 合并），
    // 主检出 ff 到新 master（发版部署照旧把主根留在 detached HEAD）—— 台账里这条 completed
    // 交付重发 stratix_delivery_merge，旧口径死在门零，幂等门（门三同树）走不到。
    git(fx.dev, ['merge', '--no-ff', '--no-edit', 'autopilot/task_1']);
    const newMaster = git(fx.dev, ['rev-parse', 'master']);
    fs.writeFileSync(path.join(fx.main, '.git', 'HEAD'), `${newMaster}\n`); // 主检出 ff（直写，零 stash）
    const refsBefore = git(fx.main, ['for-each-ref', '--format=%(refname)']);
    const node = createDeliveryMergeNode({ cwd: fx.main, timeoutMs: 15_000 }); // 不配 fallbackCwd
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: fx.base, headCommit: fx.deliveryHead });
    // 幂等门先走：交付头树 == 主根 HEAD 树 ⇒ already_merged（门零拒收不再拦在幂等门前面）。
    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.mergeCommit).toBeNull();
    // 主根零污染：HEAD 不动、零引用变化（幂等判定零副作用）。
    expect(git(fx.main, ['rev-parse', 'HEAD'])).toBe(newMaster);
    expect(git(fx.main, ['for-each-ref', '--format=%(refname)'])).toBe(refsBefore);
    expect(git(fx.main, ['stash', 'list'])).toBe('');
  });

  test('⑬b 幂等门先走（门二形状）：主根 detached + 未配回落根，交付分支 tip 就是基线 ⇒ merge-base 祖先先走', async () => {
    const fx = makeFallbackFixture(dirs);
    // 无新提交的交付（分支 tip == baseCommit）：merge-base --is-ancestor 判祖先 ⇒ already_merged。
    git(fx.main, ['update-ref', 'refs/heads/autopilot/noop', fx.base]);
    const refsBefore = git(fx.main, ['for-each-ref', '--format=%(refname)']);
    const node = createDeliveryMergeNode({ cwd: fx.main, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/noop', baseCommit: fx.base });
    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toBeNull(); // 门二形状：幂等回执不带同树 detail（与 mergeIn 门二同款）
    expect(git(fx.main, ['rev-parse', 'HEAD'])).toBe(fx.base);
    expect(git(fx.main, ['for-each-ref', '--format=%(refname)'])).toBe(refsBefore);
  });

  test('⑬c 幂等门先走（同树变体）：主根 detached + 未配回落根，交付分支树 == 主根 HEAD 树 ⇒ already_merged', async () => {
    const fx = makeFallbackFixture(dirs);
    // 主根 detached 停在 base；交付分支 autopilot/same 的树与 base 树同树（信封不带 headCommit
    // ⇒ 探针退回分支自身，与 ②b 同口径）⇒ 门三同尺先走。
    const node = createDeliveryMergeNode({ cwd: fx.main, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/same', baseCommit: fx.base });
    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toContain('同树');
    expect(git(fx.main, ['rev-parse', 'HEAD'])).toBe(fx.base);
    expect(fs.existsSync(path.join(fx.dev, 'delivered.txt'))).toBe(false);
  });

  test('⑭ 拒收信封带修复线索：主根 detached + 未配回落根 + 真未并回 ⇒ failed，死因写明变量名与修复指引', async () => {
    const fx = makeFallbackFixture(dirs);
    const commitsBefore = commitCount(fx.main);
    const refsBefore = git(fx.main, ['for-each-ref', '--format=%(refname)']);
    const node = createDeliveryMergeNode({ cwd: fx.main, timeoutMs: 15_000 });
    const receipt = await node.merge({ branch: 'autopilot/task_1', baseCommit: fx.base, headCommit: fx.deliveryHead });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    // 死因既写 detached（守卫语义不变），也写回落根变量名与一行修复指引（不再只甩 detached）。
    expect(receipt.detail).toContain('detached');
    expect(receipt.detail).toContain('不在分支上');
    expect(receipt.detail).toContain('STRATIX_DELIVERY_MERGE_DEV_CHECKOUT');
    expect(receipt.detail).toContain('回落根未配置');
    expect(receipt.detail).toContain('重启');
    // 现场不清洗：主根 HEAD 不动、零提交、零引用变化。
    expect(receipt.scene).toBe(fx.main);
    expect(git(fx.main, ['rev-parse', 'HEAD'])).toBe(fx.base);
    expect(commitCount(fx.main)).toBe(commitsBefore);
    expect(git(fx.main, ['for-each-ref', '--format=%(refname)'])).toBe(refsBefore);
    expect(git(fx.main, ['stash', 'list'])).toBe('');
    // 反向钉：同场景配了回落根走正门 —— 守卫语义没有被幂等先走放宽。
    const okNode = createDeliveryMergeNode({ cwd: fx.main, fallbackCwd: fx.dev, timeoutMs: 15_000 });
    const okReceipt = await okNode.merge({ branch: 'autopilot/task_1', baseCommit: fx.base, headCommit: fx.deliveryHead });
    expect(okReceipt.outcome).toBe('merged');
    expect(okReceipt.scene).toBe(fx.dev);
  });

  test('⑮ supersede 快速放行道（@since task_1798560169407_3）：supersede=true ⇒ 零 git 动作，直接回 outcome=superseded 的结构化回执', async () => {
    const fx = makeFallbackFixture(dirs);
    // runner 被碰即炸：证明放行道**一次 git 都不跑**（连读探针都不跑 —— 放行只认调用方裁决）。
    const node = createDeliveryMergeNode({
      cwd: fx.main,
      timeoutMs: 15_000,
      runner: () => { throw new Error('supersede 放行道不许碰 git（零 git 动作红线）'); },
    });
    const receipt = await node.merge({
      branch: 'autopilot/task_1',
      baseCommit: fx.base,
      headCommit: fx.deliveryHead,
      supersede: true,
    });
    expect(receipt.outcome).toBe('superseded');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.scene).toBeNull();
    expect(receipt.detail).toContain('supersede');
    // 缺省（不给 supersede）⇒ 既有合并行为逐字不变（runner 正常时真跑合并 ——
    //   fixture 主根有意 detached，照 ⑭ 反向钉同款配回落根走正门）。
    const normal = createDeliveryMergeNode({ cwd: fx.main, fallbackCwd: fx.dev, timeoutMs: 15_000 });
    expect((await normal.merge({
      branch: 'autopilot/task_1',
      baseCommit: fx.base,
      headCommit: fx.deliveryHead,
    })).outcome).toBe('merged');
  });
});
