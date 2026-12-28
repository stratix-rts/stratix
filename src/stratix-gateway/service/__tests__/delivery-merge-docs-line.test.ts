/**
 * 文件职责：`stratix_delivery_merge` 落盘侧（service/delivery-merge-node.ts）**docs 线交付路由**
 *   守卫套件（@since task_1798415991026_31 · target_repo 派单面支持 docs 线承接）。
 *
 * 钉住六件事：
 *   1. **识别靠 git 事实**：交付分叉点（信封 baseCommit）在 origin/docs/product-atlas 血统上且不在
 *      origin/master 血统上 ⇒ 这条交付按文档线处置，**绝不在主根里 merge**（文档线的整条分叉并进
 *      master = 落错仓的事故本身：master HEAD 一动不动、全仓提交数不变）；
 *   2. **配了 docs 检出且其 HEAD 在 docs/product-atlas 上 ⇒ 在该检出里跑同一套 no-ff 合并流**：
 *      outcome=merged、docs 检出 HEAD 变成合并提交（第二父 = 交付头）、回执 scene 写实际合并根；
 *   3. **没配 docs 检出**：真未并回 ⇒ failed，死因写明 STRATIX_DOCS_PATH 与人工并回指引；
 *      已在 docs/product-atlas 血统上 ⇒ already_merged（幂等识别，不重跑 merge）；
 *   4. **docs 检出不在 docs/product-atlas 上 ⇒ failed，不并**（不猜意图）；
 *   5. **master 系交付零回退**：分叉点在 origin/master 血统上 ⇒ 照旧在主根并回 master，docs 检出一字不动；
 *   6. **识别探针判不了 ⇒ 按普通交付落回既有路径**（没有 origin/docs/product-atlas 引用的仓，
 *      master 系交付照旧并回 master —— 判不了不猜，不误路由）。
 *
 * 夹具纪律（与 delivery-merge-guards.test.ts 同款）：不打桩 git，判据必须真跑一遍；全部在 mkdtemp
 *   临时仓里造（主仓 + `git worktree add` 出的 docs 检出 = 主仓名下 `.git/worktrees/` 注册，正是
 *   真机 `/home/hotjp/Work/stratix-docs` 的形态），每个用例跑完即 `rm -rf`（含 worktree 元数据），
 *   不碰本仓、不碰真机 docs 检出（合同：真机只许只读探测）。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDeliveryMergeNode } from '../delivery-merge-node';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

const DOCS_BRANCH = 'docs/product-atlas';
const DOCS_REMOTE_REF = 'refs/remotes/origin/docs/product-atlas';
const MAIN_REMOTE_REF = 'refs/remotes/origin/master';

interface DocsLineFixture {
  /** 主根（HEAD 在 master 上 = 既有合并流的主根）。 */
  readonly main: string;
  /** docs 检出（主仓的 linked worktree，HEAD 在 docs/product-atlas 上）。 */
  readonly docs: string;
  /** master 的提交（origin/master）。 */
  readonly masterBase: string;
  /** docs/product-atlas 的 tip（origin/docs/product-atlas）= docs 线交付的分叉点。 */
  readonly docsBase: string;
  /** docs 线交付分支 stratix/task_docs_1 的 head。 */
  readonly docsHead: string;
  /** master 系交付分支 stratix/task_main_1 的 head（分叉自 masterBase）。 */
  readonly mainHead: string;
}

/**
 * 临时仓布局：
 *   master（A）                                  ← origin/master = A
 *     └── docs/product-atlas（C · docs/c.md）     ← origin/docs/product-atlas = C
 *           └── stratix/task_docs_1（D · docs/d.md）   ← docs 线交付（分叉点 C）
 *     └── stratix/task_main_1（B · b.md）        ← master 系交付（分叉点 A）
 *   docs 检出 = `git worktree add <docs> docs/product-atlas`（HEAD 在 docs/product-atlas 上）。
 */
function makeFixture(options: { readonly withDocsLine?: boolean; readonly withDocsCheckout?: boolean } = {}): DocsLineFixture {
  const main = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-docsline-'));
  git(main, ['init', '-q', '-b', 'master']);
  git(main, ['config', 'user.email', 'stratix@example.invalid']);
  git(main, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(main, 'README.md'), 'base\n', 'utf8');
  git(main, ['add', 'README.md']);
  git(main, ['commit', '-q', '-m', 'A']);
  const masterBase = git(main, ['rev-parse', 'HEAD']);
  git(main, ['update-ref', MAIN_REMOTE_REF, masterBase]);
  // master 系交付分支（分叉自 A）：用临时索引造提交，不动主根工作区。
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: main,
    encoding: 'utf8',
    input: 'b\n',
  }).trim();
  const fixtureIndex = path.join(main, '.git', 'fixture-index');
  const withIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], { cwd: main, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: fixtureIndex } }).trim();
  withIndex(['read-tree', masterBase]);
  withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, 'b.md']);
  const mainTree = withIndex(['write-tree']);
  const mainHead = git(main, ['commit-tree', mainTree, '-p', masterBase, '-m', 'B main-line delivery']);
  git(main, ['update-ref', 'refs/heads/stratix/task_main_1', mainHead]);
  // 主根工作区恢复干净（read-tree 用的是临时索引，主索引只认 A）。
  fs.rmSync(fixtureIndex, { force: true });

  const withDocsLine = options.withDocsLine ?? true;
  if (!withDocsLine) {
    return { main, docs: '', masterBase, docsBase: '', docsHead: '', mainHead };
  }
  // docs 线：C（docs/product-atlas）← D（交付分支）。用 commit-tree 造，不动主根工作区。
  const docsBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: main,
    encoding: 'utf8',
    input: 'c\n',
  }).trim();
  const docsIndex = path.join(main, '.git', 'docs-index');
  const withDocsIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], { cwd: main, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: docsIndex } }).trim();
  withDocsIndex(['read-tree', masterBase]);
  withDocsIndex(['update-index', '--add', '--cacheinfo', '100644', docsBlob, 'docs/c.md']);
  const docsTree = withDocsIndex(['write-tree']);
  const docsBase = git(main, ['commit-tree', docsTree, '-p', masterBase, '-m', 'C on docs line']);
  git(main, ['update-ref', `refs/heads/${DOCS_BRANCH}`, docsBase]);
  git(main, ['update-ref', DOCS_REMOTE_REF, docsBase]);
  const dBlob = execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: main,
    encoding: 'utf8',
    input: 'd\n',
  }).trim();
  withDocsIndex(['update-index', '--add', '--cacheinfo', '100644', dBlob, 'docs/d.md']);
  const dTree = withDocsIndex(['write-tree']);
  const docsHead = git(main, ['commit-tree', dTree, '-p', docsBase, '-m', 'D docs-line delivery']);
  git(main, ['update-ref', 'refs/heads/stratix/task_docs_1', docsHead]);
  fs.rmSync(docsIndex, { force: true });

  let docs = '';
  if (options.withDocsCheckout ?? true) {
    // docs 检出 = 主仓的 linked worktree（真机形态：.git/worktrees/<name> 注册）。
    docs = `${main}-docs`;
    git(main, ['worktree', 'add', '-q', docs, DOCS_BRANCH]);
  }
  return { main, docs, masterBase, docsBase, docsHead, mainHead };
}

function commitCount(dir: string): number {
  return Number(git(dir, ['rev-list', '--all', '--count']));
}

describe('stratix_delivery_merge 落盘侧 · docs 线交付路由（@since task_1798415991026_31）', () => {
  let fixture: DocsLineFixture;
  const created: string[] = [];

  beforeEach(() => {
    fixture = makeFixture();
    created.push(fixture.main);
    // docs 检出是主仓外的一个独立目录（linked worktree）—— 主仓目录 rm 掉只带走 .git/worktrees 元数据，
    //   检出目录本身要单独清（跑完即清，不留残留）。
    if (fixture.docs !== '') created.push(fixture.docs);
  });

  afterEach(() => {
    while (created.length > 0) {
      const dir = created.pop() as string;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('配了 docs 检出（HEAD 在 docs/product-atlas 上）⇒ 在 docs 检出里 no-ff 并回；master 一动不动', async () => {
    const node = createDeliveryMergeNode({ cwd: fixture.main, docsCwd: fixture.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fixture.docsBase,
      headCommit: fixture.docsHead,
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.mergeCommit).not.toBeNull();
    expect(receipt.scene).toBe(fixture.docs);
    expect(receipt.detail).toContain('并回 docs 检出');
    // docs 检出 HEAD = 合并提交，父 = (C, D)。
    const parents = git(fixture.docs, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ');
    expect(parents.slice(1)).toEqual([fixture.docsBase, fixture.docsHead]);
    // 主根 master 一字不动（文档线分叉绝不禁进 master）。
    expect(git(fixture.main, ['rev-parse', 'master'])).toBe(fixture.masterBase);
    expect(git(fixture.main, ['status', '--porcelain'])).toBe('');
  });

  test('没配 docs 检出 + 真未并回 ⇒ failed 带 STRATIX_DOCS_PATH 指引；不并 master、不产提交', async () => {
    const before = commitCount(fixture.main);
    const node = createDeliveryMergeNode({ cwd: fixture.main, docsCwd: null });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fixture.docsBase,
      headCommit: fixture.docsHead,
    });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.mergeCommit).toBeNull();
    expect(receipt.detail).toContain('STRATIX_DOCS_PATH');
    expect(receipt.detail).toContain('不并回 master');
    expect(receipt.detail).toContain('git merge --no-ff stratix/task_docs_1');
    expect(git(fixture.main, ['rev-parse', 'master'])).toBe(fixture.masterBase);
    expect(commitCount(fixture.main)).toBe(before);
  });

  test('没配 docs 检出 + 交付已在 docs/product-atlas 血统上 ⇒ already_merged（幂等识别，不重跑 merge）', async () => {
    // 父会话已在 docs 检出里并回（真 merge --no-ff）。
    git(fixture.docs, ['merge', '-q', '--no-ff', 'stratix/task_docs_1', '-m', 'merge docs delivery']);
    const docsTipBefore = git(fixture.docs, ['rev-parse', 'HEAD']);
    const node = createDeliveryMergeNode({ cwd: fixture.main, docsCwd: null });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fixture.docsBase,
      headCommit: fixture.docsHead,
    });
    expect(receipt.outcome).toBe('already_merged');
    expect(receipt.detail).toContain('docs/product-atlas 血统');
    // 幂等：docs 检出 HEAD 不动、master 不动。
    expect(git(fixture.docs, ['rev-parse', 'HEAD'])).toBe(docsTipBefore);
    expect(git(fixture.main, ['rev-parse', 'master'])).toBe(fixture.masterBase);
  });

  test('配了 docs 检出但它不在 docs/product-atlas 上 ⇒ failed，不并（不猜意图）', async () => {
    const before = commitCount(fixture.main);
    git(fixture.docs, ['checkout', '-q', '-b', 'docs/other-line']);
    const node = createDeliveryMergeNode({ cwd: fixture.main, docsCwd: fixture.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fixture.docsBase,
      headCommit: fixture.docsHead,
    });
    expect(receipt.outcome).toBe('failed');
    expect(receipt.detail).toContain('docs/other-line');
    expect(receipt.detail).toContain(DOCS_BRANCH);
    expect(commitCount(fixture.main)).toBe(before);
    expect(git(fixture.main, ['rev-parse', 'master'])).toBe(fixture.masterBase);
  });

  test('master 系交付零回退：分叉点在 origin/master 上 ⇒ 照旧在主根并回 master，docs 检出一字不动', async () => {
    const docsTipBefore = git(fixture.docs, ['rev-parse', 'HEAD']);
    const node = createDeliveryMergeNode({ cwd: fixture.main, docsCwd: fixture.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_main_1',
      baseCommit: fixture.masterBase,
      headCommit: fixture.mainHead,
    });
    expect(receipt.outcome).toBe('merged');
    expect(git(fixture.main, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe('master');
    const parents = git(fixture.main, ['rev-list', '--parents', '-n', '1', 'master']).split(' ');
    expect(parents.slice(1)).toEqual([fixture.masterBase, fixture.mainHead]);
    expect(receipt.detail).toBeNull();
    expect(git(fixture.docs, ['rev-parse', 'HEAD'])).toBe(docsTipBefore);
  });

  test('识别探针判不了（仓里没有 origin/docs/product-atlas 引用）⇒ 按普通交付落回既有路径（master 系照旧并回）', async () => {
    const plain = makeFixture({ withDocsLine: false, withDocsCheckout: false });
    created.push(plain.main);
    const node = createDeliveryMergeNode({ cwd: plain.main, docsCwd: '/nonexistent/docs-checkout' });
    const receipt = await node.merge({
      branch: 'stratix/task_main_1',
      baseCommit: plain.masterBase,
      headCommit: plain.mainHead,
    });
    expect(receipt.outcome).toBe('merged');
    const parents = git(plain.main, ['rev-list', '--parents', '-n', '1', 'master']).split(' ');
    expect(parents.slice(1)).toEqual([plain.masterBase, plain.mainHead]);
  });
});
