/**
 * 文件职责：`stratix_delivery_merge` 落盘侧 **交付线识别修正 + 声明优先** 守卫套件
 *   （@since task_1798427409286_5 · docs 线交付路由健壮性）。
 *
 * 钉住八件事：
 *   1. **钉子（误判复现 → 修正）**：派单基点钉在 docs 线上另一条任务分支头（领先于
 *      origin/docs/product-atlas）时，旧的单向 is-ancestor 判「基点不是 docs 基线的祖先」
 *      ⇒ 误判 main ⇒ 主根合并尝试（2026-12-28 上午 docs 冒烟 task_1798423056591_25 实证）；
 *      merge-base 语义修正后必须判 docs —— 在 docs 检出里 no-ff 并回，master 一字不动；
 *   2. **声明优先（压过探测 main）**：派单声明 target_repo=docs、git 事实探测判 main
 *      ⇒ 以声明为准走 docs 路由，冲突 console.warn 留痕 + 回执 detail 点明（不静默）；
 *   3. **声明优先（填补探测 unknown）**：仓里没有 origin/docs/product-atlas 引用（探测判不了）、
 *      组合根钩子声明 docs ⇒ 照文档线处置（声明通道：options.declaredTargetRepo）；
 *   4. **无声明 + 探测 unknown ⇒ 既有主线路径零回退**（判不了按「不是 docs 线」落回，与
 *      task_1798415991026_31 引入时逐字同行为）；
 *   5. **声明 server 与探测 docs 冲突 ⇒ 照主线路径 + 留痕**（声明赢过探测，warn 点名
 *      declared/probe，请人工核对派仓）；
 *   6. **主根 detached 护栏保持**：docs 线交付 + 主根游离头 + 没配 docs 检出 ⇒ 走 docs 路由的
 *      幂等识别后明确拒收（STRATIX_DOCS_PATH），**不是** detached 门零文案 —— docs 路由先于
 *      门零的次序不变，护栏一条不松；
 *   7. **词表外声明不算声明**：target_repo 传了词表外的值 ⇒ 留痕一行后照无声明走 git 事实
 *      （声明通道不引入第二把尺子）；
 *   8. **master 血统交付零回退**：基点在 origin/master 血统上 ⇒ 照旧主根并回（探针一先行，
 *      没配 docs 线的部署少一次无用探测）。
 *
 * 夹具纪律（与 delivery-merge-docs-line.test.ts 同款）：不打桩 git，判据必须真跑一遍；全部在
 *   mkdtemp 临时仓里造（主仓 + `git worktree add` 出的 docs 检出 = 主仓名下 `.git/worktrees/`
 *   注册，正是真机 `/home/hotjp/Work/stratix-docs` 的形态），每个用例跑完即 `rm -rf`
 *   （含 worktree 元数据），不碰本仓、不碰真机 docs 检出、不碰 7724/7725 运行实例。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { createDeliveryMergeNode } from '../delivery-merge-node';
import type { TargetRepo } from '../../../core/dispatch/target-repo';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

const DOCS_BRANCH = 'docs/product-atlas';
const DOCS_REMOTE_REF = 'refs/remotes/origin/docs/product-atlas';
const MAIN_REMOTE_REF = 'refs/remotes/origin/master';

interface RoutingFixture {
  /** 主根（HEAD 在 master 上 = 既有合并流的主根）。 */
  readonly main: string;
  /** docs 检出（主仓的 linked worktree，HEAD 在 docs/product-atlas 上）。 */
  readonly docs: string;
  /** master 的提交（origin/master = A）。 */
  readonly masterBase: string;
  /** docs/product-atlas 的本地 tip（C）。 */
  readonly docsBase: string;
  /** docs 线上**另一条任务分支** stratix/task_docs_0 的头（E，钉头派单的基点）。 */
  readonly docsTaskBase: string;
  /** 交付分支 stratix/task_docs_1 的头（F）。 */
  readonly docsHead: string;
  /** master 系交付分支 stratix/task_main_1 的头（B，分叉自 A）。 */
  readonly mainHead: string;
}

/**
 * 在 parent 上造一个单文件提交（临时索引 + hash-object + commit-tree，不动主根工作区）。
 */
function makeCommit(main: string, parent: string, file: string, content: string, message: string): string {
  const index = path.join(main, '.git', `routing-idx-${Math.random().toString(36).slice(2)}`);
  const withIndex = (args: readonly string[]): string =>
    execFileSync('git', [...args], { cwd: main, encoding: 'utf8', env: { ...process.env, GIT_INDEX_FILE: index } }).trim();
  try {
    withIndex(['read-tree', parent]);
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: main, encoding: 'utf8', input: content }).trim();
    withIndex(['update-index', '--add', '--cacheinfo', '100644', blob, file]);
    const tree = withIndex(['write-tree']);
    return execFileSync('git', ['commit-tree', tree, '-p', parent, '-m', message], { cwd: main, encoding: 'utf8' }).trim();
  } finally {
    fs.rmSync(index, { force: true });
  }
}

/**
 * 临时仓布局（withDocsRemoteRef=false 时省去 origin/docs/product-atlas 引用，docs 探针判不了）：
 *   master（A）                                          ← origin/master = A
 *     └── docs/product-atlas（C · docs/c.md）            ← 本地分支；origin/docs/product-atlas = C（可选）
 *           └── stratix/task_docs_0（E · docs/e.md）     ← docs 线上另一条任务分支（钉头派单的基点）
 *                 └── stratix/task_docs_1（F · docs/f.md）   ← 交付分支
 *     └── stratix/task_main_1（B · b.md）                ← master 系交付（分叉点 A）
 *   docs 检出 = `git worktree add <docs> docs/product-atlas`（HEAD 在 docs/product-atlas 上）。
 */
function makeFixture(options: { readonly withDocsRemoteRef?: boolean } = {}): RoutingFixture {
  const main = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-merge-routing-'));
  git(main, ['init', '-q', '-b', 'master']);
  git(main, ['config', 'user.email', 'stratix@example.invalid']);
  git(main, ['config', 'user.name', 'Stratix Test']);
  fs.writeFileSync(path.join(main, 'README.md'), 'base\n', 'utf8');
  git(main, ['add', 'README.md']);
  git(main, ['commit', '-q', '-m', 'A']);
  const masterBase = git(main, ['rev-parse', 'HEAD']);
  git(main, ['update-ref', MAIN_REMOTE_REF, masterBase]);
  const mainHead = makeCommit(main, masterBase, 'b.md', 'b\n', 'B main-line delivery');
  git(main, ['update-ref', 'refs/heads/stratix/task_main_1', mainHead]);
  const docsBase = makeCommit(main, masterBase, 'docs/c.md', 'c\n', 'C on docs line');
  git(main, ['update-ref', `refs/heads/${DOCS_BRANCH}`, docsBase]);
  if (options.withDocsRemoteRef ?? true) {
    git(main, ['update-ref', DOCS_REMOTE_REF, docsBase]);
  }
  const docsTaskBase = makeCommit(main, docsBase, 'docs/e.md', 'e\n', 'E on docs-line task branch');
  git(main, ['update-ref', 'refs/heads/stratix/task_docs_0', docsTaskBase]);
  const docsHead = makeCommit(main, docsTaskBase, 'docs/f.md', 'f\n', 'F docs-line delivery');
  git(main, ['update-ref', 'refs/heads/stratix/task_docs_1', docsHead]);
  const docs = `${main}-docs`;
  git(main, ['worktree', 'add', '-q', docs, DOCS_BRANCH]);
  return { main, docs, masterBase, docsBase, docsTaskBase, docsHead, mainHead };
}

describe('stratix_delivery_merge 落盘侧 · 交付线识别修正 + 声明优先（@since task_1798427409286_5）', () => {
  let created: string[] = [];
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    created = [];
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    warnSpy.mockRestore();
    while (created.length > 0) {
      const dir = created.pop() as string;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function freshFixture(options: { readonly withDocsRemoteRef?: boolean } = {}): RoutingFixture {
    const fixture = makeFixture(options);
    created.push(fixture.main);
    created.push(fixture.docs);
    return fixture;
  }

  test('① 钉子：派单基点钉在 docs 线任务分支头（领先 docs 基线）⇒ 判 docs，在 docs 检出里并回，master 一字不动', async () => {
    const fx = freshFixture();
    const node = createDeliveryMergeNode({ cwd: fx.main, docsCwd: fx.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fx.docsTaskBase, // E：领先于 origin/docs/product-atlas（C）—— 旧判定在这里误判 main
      headCommit: fx.docsHead,
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.scene).toBe(fx.docs);
    expect(receipt.detail).toContain('并回 docs 检出');
    // docs 检出 HEAD = 合并提交，父 = (C, F)。
    const parents = git(fx.docs, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ');
    expect(parents.slice(1)).toEqual([fx.docsBase, fx.docsHead]);
    // 主根 master 一字不动（误判 main 的主根合并尝试不再发生）。
    expect(git(fx.main, ['rev-parse', 'master'])).toBe(fx.masterBase);
    expect(git(fx.main, ['status', '--porcelain'])).toBe('');
    // 没有声明 ⇒ 无冲突留痕。
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test('② 声明优先：声明 target_repo=docs、探测判 main ⇒ 以声明为准走 docs 路由，冲突留痕 + detail 点明', async () => {
    const fx = freshFixture();
    const node = createDeliveryMergeNode({ cwd: fx.main, docsCwd: fx.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fx.masterBase, // A 在 origin/master 血统上 ⇒ 探测判 main
      headCommit: fx.docsHead,
      targetRepo: 'docs', // 声明赢过探测
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.scene).toBe(fx.docs);
    expect(receipt.detail).toContain('派单声明 target_repo=docs');
    expect(receipt.detail).toContain('冲突以声明为准');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('以声明为准');
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('declared=docs probe=main');
    expect(git(fx.main, ['rev-parse', 'master'])).toBe(fx.masterBase);
    const parents = git(fx.docs, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ');
    expect(parents.slice(1)).toEqual([fx.docsBase, fx.docsHead]);
  });

  test('③ 声明填补探测 unknown：仓里没有 origin/docs 引用 + 钩子声明 docs ⇒ 照文档线处置（钩子通道）', async () => {
    const fx = freshFixture({ withDocsRemoteRef: false });
    const node = createDeliveryMergeNode({
      cwd: fx.main,
      docsCwd: fx.docs,
      declaredTargetRepo: () => 'docs', // 组合根钩子通道（入参没带 targetRepo）
    });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fx.docsBase,
      headCommit: fx.docsHead,
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.scene).toBe(fx.docs);
    expect(receipt.detail).toContain('判不了，以声明为准');
    // 探测判不了不算冲突 ⇒ 不打冲突 warn（声明词表外那一条也没走）。
    expect(warnSpy).not.toHaveBeenCalled();
    expect(git(fx.main, ['rev-parse', 'master'])).toBe(fx.masterBase);
    const parents = git(fx.docs, ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ');
    expect(parents.slice(1)).toEqual([fx.docsBase, fx.docsHead]);
  });

  test('④ 零回退：无声明 + 探测 unknown ⇒ 既有主线路径（判不了按「不是 docs 线」落回）', async () => {
    const fx = freshFixture({ withDocsRemoteRef: false });
    const node = createDeliveryMergeNode({ cwd: fx.main, docsCwd: '/nonexistent/docs-checkout' });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fx.docsBase,
      headCommit: fx.docsHead,
    });
    expect(receipt.outcome).toBe('merged');
    // 主根 master 照旧并回（既有路径逐字保留 —— 声明通道是唯一新增入口）。
    const parents = git(fx.main, ['rev-list', '--parents', '-n', '1', 'master']).split(' ');
    expect(parents.slice(1)).toEqual([fx.masterBase, fx.docsHead]);
    // docs 检出一字不动。
    expect(git(fx.docs, ['rev-parse', DOCS_BRANCH])).toBe(fx.docsBase);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  test('⑤ 声明 server 与探测 docs 冲突 ⇒ 照主线路径并回 + warn 点名 declared/probe', async () => {
    const fx = freshFixture();
    const node = createDeliveryMergeNode({ cwd: fx.main, docsCwd: fx.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fx.docsBase, // 探测判 docs
      headCommit: fx.docsHead,
      targetRepo: 'server', // 声明赢过探测
    });
    expect(receipt.outcome).toBe('merged');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const warnText = String(warnSpy.mock.calls[0]?.[0]);
    expect(warnText).toContain('declared=server probe=docs');
    expect(warnText).toContain('以声明为准');
    // 照主线路径：master 移动，docs 检出一字不动。
    const parents = git(fx.main, ['rev-list', '--parents', '-n', '1', 'master']).split(' ');
    expect(parents.slice(1)).toEqual([fx.masterBase, fx.docsHead]);
    expect(git(fx.docs, ['rev-parse', DOCS_BRANCH])).toBe(fx.docsBase);
  });

  test('⑥ 护栏保持：docs 线交付 + 主根 detached + 没配 docs 检出 ⇒ docs 路由先于门零，拒收写 STRATIX_DOCS_PATH', async () => {
    const fx = freshFixture();
    git(fx.main, ['checkout', '-q', '--detach', fx.masterBase]); // 主根游离头
    const node = createDeliveryMergeNode({ cwd: fx.main, docsCwd: null });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fx.docsBase,
      headCommit: fx.docsHead,
    });
    expect(receipt.outcome).toBe('failed');
    // 死因是 docs 路由的指引，不是门零的 detached 文案（路由次序不变，护栏一条不松）。
    expect(receipt.detail).toContain('STRATIX_DOCS_PATH');
    expect(receipt.detail).toContain('不并回 master');
    expect(receipt.detail).not.toContain('HEAD 不在分支上');
    // master 引用与游离现场原样保留（绝不清洗现场）。
    expect(git(fx.main, ['rev-parse', 'master'])).toBe(fx.masterBase);
    expect(git(fx.main, ['rev-parse', 'HEAD'])).toBe(fx.masterBase);
    expect(git(fx.docs, ['rev-parse', DOCS_BRANCH])).toBe(fx.docsBase);
  });

  test('⑦ 词表外声明不算声明 ⇒ 留痕一行后照 git 事实走（声明通道不引入第二把尺子）', async () => {
    const fx = freshFixture();
    const node = createDeliveryMergeNode({ cwd: fx.main, docsCwd: fx.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_docs_1',
      baseCommit: fx.docsTaskBase,
      headCommit: fx.docsHead,
      targetRepo: 'galaxy' as TargetRepo, // 词表外的值：运行时护栏（类型上不该出现）
    });
    expect(receipt.outcome).toBe('merged');
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('词表外');
    // 照 git 事实（merge-base 语义）判 docs 并回 docs 检出。
    expect(receipt.scene).toBe(fx.docs);
    expect(git(fx.main, ['rev-parse', 'master'])).toBe(fx.masterBase);
  });

  test('⑧ master 血统交付零回退：基点在 origin/master 上 ⇒ 照旧主根并回（探针一先行）', async () => {
    const fx = freshFixture();
    const node = createDeliveryMergeNode({ cwd: fx.main, docsCwd: fx.docs });
    const receipt = await node.merge({
      branch: 'stratix/task_main_1',
      baseCommit: fx.masterBase,
      headCommit: fx.mainHead,
    });
    expect(receipt.outcome).toBe('merged');
    expect(receipt.detail).toBeNull();
    const parents = git(fx.main, ['rev-list', '--parents', '-n', '1', 'master']).split(' ');
    expect(parents.slice(1)).toEqual([fx.masterBase, fx.mainHead]);
    expect(git(fx.docs, ['rev-parse', DOCS_BRANCH])).toBe(fx.docsBase);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
