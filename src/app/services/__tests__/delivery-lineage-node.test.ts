/**
 * 文件职责：**交付血统探针 Node 实现**（app/services/delivery-lineage-node.ts）的真 git 单测
 *   （口径修正 task_1797202141806_16，R3 复刻 task_1797205767669_33）。
 * 钉住三件事：
 *   1. **判据方向**：判「已并回」= 交付 head 是不是**当前基线**（origin/master）的祖先 ——
 *      与同库先例 app/services/task-service.ts 的 createGitDeliveryLineageProbe 同款。
 *      R1 旧口径拿信封 workspace.baseCommit（交付时的分叉点）当基线 ⇒ 交付分支从分叉点长出，
 *      head 恒是分叉点的后代 ⇒ `--is-ancestor <head> <baseCommit>` 恒假 ⇒ 已并回的交付全被误报「未并回」。
 *      本单用真 git 复现该恒假场景并钉住修复（见「旧口径恒假 ⇒ 新口径判已并回」那条）。
 *   2. **三态**：已并回 ⇒ true（⇒ core 落 merged）、真未并回 ⇒ false（⇒ unmerged）、
 *      探针判不了（提交不可达 / git 不可用）⇒ null（⇒ unknown，不猜）。
 *   3. **正结论缓存**：已并回的结论单调有效（当前基线只往前走）⇒ 缓存命中不重复跑 git；
 *      「未并回」不缓存（父会话合并之后结论会翻）⇒ 每次重判。
 *   4. **docs 线血统**（@since task_1798415991026_31）：基线从单条变基线表 —— 主基线 origin/master
 *      上不是祖先时再问 origin/docs/product-atlas；文档交付并回那条线 ⇒ true（旧探针恒判未并回，
 *      m15 实证）；这台机器没有那条线（引用解不出）⇒ 不参与、不告警、只问一次；次基线判不了 ⇒ null。
 * 禁止事项：不打桩 git —— 判据（祖先关系）必须真跑一遍；只在临时仓里造数据，不碰本仓。
 *      （只有「调用次数 / 判不了分档」这类钉子用替身 runner 数调用。）
 */

import { execFile } from 'child_process';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';

import {
  createGitDeliveryLineageProbeNode,
  DELIVERY_LINEAGE_BASELINE_REF,
  DELIVERY_LINEAGE_GIT_TIMEOUT_MS,
} from '../delivery-lineage-node';
import { DOCS_LINE_BRANCH, DOCS_LINE_LINEAGE_REF } from '../../../core/dispatch/target-repo';

function git(cwd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', [...args], { cwd, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/** git 的退出码（is-ancestor 问句靠退出码说话：0 = 是祖先 / 1 = 不是 / 其它 = 判不了）。 */
function gitExitCode(cwd: string, args: readonly string[]): Promise<number> {
  return new Promise((resolve) => {
    execFile('git', [...args], { cwd, windowsHide: true, encoding: 'utf8' }, (error) => {
      resolve(error ? (typeof error.code === 'number' ? error.code : 128) : 0);
    });
  });
}

/**
 * 临时仓布局：
 *   master（A）── feature（B）      feature 分叉自 A，A 是 master 的祖先
 *   feature（B）不并回 master ⇒ B 不是 origin/master 的祖先
 *   refs/remotes/origin/master 指向 master（A）⇒ 「当前基线」= A
 */
async function makeRepo(): Promise<{ dir: string; base: string; head: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stratix-lineage-node-'));
  await git(dir, ['init', '-q', '-b', 'master']);
  await git(dir, ['config', 'user.name', 'Stratix']);
  await git(dir, ['config', 'user.email', 'stratix@localhost']);
  await writeFile(path.join(dir, 'a.txt'), 'a\n', 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'A']);
  const base = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  await git(dir, ['checkout', '-q', '-b', 'feature']);
  await writeFile(path.join(dir, 'b.txt'), 'b\n', 'utf8');
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '-m', 'B']);
  const head = (await git(dir, ['rev-parse', 'HEAD'])).trim();
  // 「当前基线」：与生产同款地钉在 origin/master（临时仓没有远端 ⇒ 手写这条引用）。
  await git(dir, ['update-ref', 'refs/remotes/origin/master', base]);
  return { dir, base, head };
}

describe('交付血统探针（Node 实现）：判据方向 + 三态', () => {
  let repo: { dir: string; base: string; head: string };

  beforeEach(async () => {
    repo = await makeRepo();
  });

  afterEach(async () => {
    await rm(repo.dir, { recursive: true, force: true });
  });

  test('已并回 ⇒ true（head 是当前基线 origin/master 的祖先）', async () => {
    // 把 feature 并回 master（真 merge ⇒ B 进 master 的血统），当前基线跟着前进到并回后的 master。
    await git(repo.dir, ['checkout', '-q', 'master']);
    await git(repo.dir, ['merge', '-q', '--no-ff', 'feature', '-m', 'merge feature']);
    await git(repo.dir, ['update-ref', 'refs/remotes/origin/master', 'master']);

    const probe = createGitDeliveryLineageProbeNode({ cwd: () => repo.dir });
    expect(probe(repo.head, repo.base)).toBe(true);
  });

  test('真未并回 ⇒ false（feature 未并回 master，head 不是当前基线的祖先）', async () => {
    const probe = createGitDeliveryLineageProbeNode({ cwd: () => repo.dir });
    expect(probe(repo.head, repo.base)).toBe(false);
  });

  test('探针判不了 ⇒ null（提交不可达 / git 不可用，不猜）', async () => {
    const probe = createGitDeliveryLineageProbeNode({ cwd: () => repo.dir });
    // 提交不存在 ⇒ git 退出码 128（判不了），不是「未并回」。
    expect(probe('0'.repeat(40), repo.base)).toBeNull();
    // 目录不是 git 仓 ⇒ git 判不了 ⇒ null。
    const outside = await mkdtemp(path.join(os.tmpdir(), 'stratix-lineage-nogit-'));
    try {
      const outsideProbe = createGitDeliveryLineageProbeNode({ cwd: () => outside });
      expect(outsideProbe(repo.head, repo.base)).toBeNull();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  test('旧口径恒假 ⇒ 新口径判已并回（回归钉：交付分支从 base 长出，head 恒是 base 的后代）', async () => {
    // 旧口径的命令：is-ancestor <head> <信封 baseCommit> ⇒ 交付分支从 base 长出 ⇒ 恒 exit 1（恒假）。
    expect(await gitExitCode(repo.dir, ['merge-base', '--is-ancestor', repo.head, repo.base])).toBe(1);

    // 新口径：head 并回 master 后 ⇒ 是当前基线的祖先 ⇒ 已并回。
    await git(repo.dir, ['checkout', '-q', 'master']);
    await git(repo.dir, ['merge', '-q', '--no-ff', 'feature', '-m', 'merge feature']);
    await git(repo.dir, ['update-ref', 'refs/remotes/origin/master', 'master']);

    const probe = createGitDeliveryLineageProbeNode({ cwd: () => repo.dir });
    expect(probe(repo.head, repo.base)).toBe(true);
  });

  test('正结论缓存命中（已并回只判一次）；换个 head 才重问', async () => {
    const calls: string[][] = [];
    const probe = createGitDeliveryLineageProbeNode({
      cwd: () => repo.dir,
      runGit: (args) => {
        calls.push([...args]);
        return { status: 0, stderr: '' };
      },
    });
    // 替身恒判「已并回」⇒ 第二次问同一个 head 应命中缓存，不再跑 git。
    expect(probe('head-1', 'base-1')).toBe(true);
    expect(calls).toHaveLength(1);
    expect(probe('head-1', 'base-1')).toBe(true);
    expect(calls).toHaveLength(1);
    // 换个 head ⇒ 重新问。
    expect(probe('head-2', 'base-1')).toBe(true);
    expect(calls).toHaveLength(2);
  });

  test('未并回不缓存：探针每次都重问（父会话合并后结论会翻）', async () => {
    const calls: string[][] = [];
    let status = 1; // 未并回
    const probe = createGitDeliveryLineageProbeNode({
      cwd: () => repo.dir,
      runGit: (args) => {
        calls.push([...args]);
        return { status, stderr: '' };
      },
    });
    expect(probe('head-1', 'base-1')).toBe(false);
    expect(probe('head-1', 'base-1')).toBe(false);
    // 未并回不缓存：两次 merge-base 各一问；外加**一次** rev-parse（探 docs 线基线在不在 —— 替身答
    //   「解不出」⇒ 记为这台机器没有那条线，之后不再问）。@since task_1798415991026_31。
    expect(calls).toHaveLength(3);
    expect(calls.filter((args) => args[0] === 'rev-parse')).toHaveLength(1);
    // 父会话合并之后 ⇒ 同一个 head 翻成已并回（正结论此时才进缓存）。
    status = 0;
    expect(probe('head-1', 'base-1')).toBe(true);
    expect(calls).toHaveLength(4);
  });

  // ── docs 线血统（@since task_1798415991026_31）──────────────────────────────────

  test('docs 线交付并回 docs/product-atlas ⇒ true（不在 origin/master 血统上也算已并回；旧探针恒判未并回）', async () => {
    // 临时仓布局：master（A）── docs/product-atlas（C）── 交付分支（D）
    //   A 是 origin/master；C 是 origin/docs/product-atlas（D 未并回时）。
    await git(repo.dir, ['checkout', '-q', '-b', DOCS_LINE_BRANCH, 'master']);
    await writeFile(path.join(repo.dir, 'c.md'), 'c\n', 'utf8');
    await git(repo.dir, ['add', '-A']);
    await git(repo.dir, ['commit', '-q', '-m', 'C on docs line']);
    const docsBase = (await git(repo.dir, ['rev-parse', 'HEAD'])).trim();
    await git(repo.dir, ['checkout', '-q', '-b', 'stratix/task_docs_1']);
    await writeFile(path.join(repo.dir, 'd.md'), 'd\n', 'utf8');
    await git(repo.dir, ['add', '-A']);
    await git(repo.dir, ['commit', '-q', '-m', 'D docs delivery']);
    const docsHead = (await git(repo.dir, ['rev-parse', 'HEAD'])).trim();
    await git(repo.dir, ['update-ref', `refs/remotes/${DOCS_LINE_LINEAGE_REF}`, docsBase]);

    const probe = createGitDeliveryLineageProbeNode({ cwd: () => repo.dir });
    // 未并回 docs 线 ⇒ false（两条基线都不是祖先）。
    expect(probe(docsHead, docsBase)).toBe(false);
    // 单基线口径（extraBaselineRefs: []）下它恒为 false —— 这正是旧探针对文档交付的误报形态。
    expect(createGitDeliveryLineageProbeNode({ cwd: () => repo.dir, extraBaselineRefs: [] })(docsHead, docsBase)).toBe(false);

    // 并回 docs 线（父会话在 docs 检出里 merge）并推上远端基线 ⇒ true。
    await git(repo.dir, ['checkout', '-q', DOCS_LINE_BRANCH]);
    await git(repo.dir, ['merge', '-q', '--no-ff', 'stratix/task_docs_1', '-m', 'merge docs delivery']);
    await git(repo.dir, ['update-ref', `refs/remotes/${DOCS_LINE_LINEAGE_REF}`, DOCS_LINE_BRANCH]);
    // 事实核对：D 仍不在 origin/master 血统上（文档线按设计不并回 master）。
    expect(await gitExitCode(repo.dir, ['merge-base', '--is-ancestor', docsHead, DELIVERY_LINEAGE_BASELINE_REF])).toBe(1);
    expect(probe(docsHead, docsBase)).toBe(true);
  });

  test('主基线命中即返回：第一次 merge-base 就命中 ⇒ 不问 docs 线（调用形状钉，master 系交付零额外开销）', () => {
    const calls: string[][] = [];
    const probe = createGitDeliveryLineageProbeNode({
      cwd: () => repo.dir,
      runGit: (args, cwd) => {
        calls.push([...args]);
        return { status: 0, stderr: '' };
      },
    });
    expect(probe('head-m', 'base-m')).toBe(true);
    expect(calls).toEqual([['merge-base', '--is-ancestor', 'head-m', DELIVERY_LINEAGE_BASELINE_REF]]);
  });

  test('次基线探针判不了（超时 / git 不可用）⇒ null（判不了不猜，不当成「两条线都不是」）', () => {
    const probe = createGitDeliveryLineageProbeNode({
      cwd: () => '/repo',
      runGit: (args) => {
        if (args[0] === 'rev-parse') return { status: 0, stderr: '' };
        if (args[3] === DOCS_LINE_LINEAGE_REF) return { status: null, stderr: 'spawn ETIMEDOUT' };
        return { status: 1, stderr: '' };
      },
      logger: () => {},
    });
    expect(probe('head-x', 'base-x')).toBeNull();
  });

  test('git 命令形如 merge-base --is-ancestor <head> origin/master（判据对着当前基线，不对着信封分叉点）', async () => {
    const calls: string[][] = [];
    const probe = createGitDeliveryLineageProbeNode({
      cwd: () => repo.dir,
      runGit: (args) => {
        calls.push([...args]);
        return { status: 0, stderr: '' };
      },
    });
    probe('head-xyz', 'base-fork-point');
    expect(calls[0]).toEqual(['merge-base', '--is-ancestor', 'head-xyz', DELIVERY_LINEAGE_BASELINE_REF]);
    expect(calls[0]).not.toContain('base-fork-point'); // 不拿信封的分叉点当基线
  });

  test('缺省基线与 task-service 同款 = origin/master；超时上限 5000ms', () => {
    expect(DELIVERY_LINEAGE_BASELINE_REF).toBe('origin/master');
    expect(DELIVERY_LINEAGE_GIT_TIMEOUT_MS).toBe(5_000);
  });
});
