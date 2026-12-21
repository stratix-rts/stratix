/**
 * 文件职责：**发版漂移只读探针**（service 层）的契约测试（@since task_1797886721654_14）——
 *   钉四件事：
 *     ① **git 命令纪律** —— 探针只发只读命令（rev-parse / merge-base --is-ancestor / log），
 *        **绝不 fetch / push / merge / checkout / reset**（fetch 会改远端追踪引用 ⇒ 越界）；
 *     ② **就新者胜** —— 本地 master 比 origin/master 新时，基线取 refs/heads/master 并如实标注来源；
 *     ③ **有上限** —— 落后合并清单最多 20 条（超出裁近 20 条 + truncated=true），计数仍是全量真数；
 *     ④ **不造默认值** —— 实例提交不可知 / 仓库没有基线引用 / 实例提交不在本仓 / git 失败
 *        ⇒ 一律 ok:false 如实报死因，绝不回「清单为空 + 计数 0」冒充同步。
 *
 * 输入：假 git 执行器（注入面）—— 契约测试不真跑 git（仓库当前状态会随别的 agent 前移，
 *   夹具态不能依赖它）；探针的其余逻辑（引用解析 / 就新者胜 / 清单解析 / 截断）走真实现。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不在真仓里跑探针（origin/master 会动 ⇒ 断言会飘）；
 *   2. 不打桩清单解析（parseMerges 的形态判定是真逻辑，要真跑）。
 */

import {
  createReleaseDriftNode,
  RELEASE_DRIFT_MERGE_LIMIT,
  type ReleaseDriftGitRunner,
} from '../release-drift-node';

const RUNTIME_SHA = '1111111111111111111111111111111111111111';
const ORIGIN_SHA = '2222222222222222222222222222222222222222';
const MASTER_SHA = '3333333333333333333333333333333333333333';
const NEWER_SHA = '4444444444444444444444444444444444444444';

interface FakeGitState {
  /** 实例运行提交的全量 sha（null ⇒ 本仓解析不出）。 */
  readonly runtimeSha: string | null;
  /** refs/remotes/origin/master 的头（null ⇒ 该引用不存在）。 */
  readonly originSha: string | null;
  /** refs/heads/master 的头（null ⇒ 该引用不存在）。 */
  readonly masterSha: string | null;
  /** git log 的输出（落后合并清单；空串 = 没有落后合并）。 */
  readonly merges: string;
  /** 祖先关系白名单（[older, newer]）—— 供 merge-base --is-ancestor 判真假。 */
  readonly ancestry?: readonly (readonly [string, string])[];
  /** git log 的退出码（缺省 0）。 */
  readonly logStatus?: number;
  /** git log 的 stderr（缺省空）。 */
  readonly logStderr?: string;
}

/** 假 git 执行器 + 录下的调用（命令纪律守卫读它）。 */
function fakeGit(state: FakeGitState): { runner: ReleaseDriftGitRunner; calls: string[][] } {
  const calls: string[][] = [];
  const runner: ReleaseDriftGitRunner = async (args) => {
    calls.push([...args]);
    const sub = args[0] ?? '';
    if (sub === 'rev-parse') {
      const revision = args[args.length - 1] ?? '';
      let sha: string | null = null;
      if (revision.startsWith('refs/remotes/origin/master')) sha = state.originSha;
      else if (revision.startsWith('refs/heads/master')) sha = state.masterSha;
      else sha = state.runtimeSha;
      return sha === null
        ? { status: 1, stdout: '', stderr: 'fatal: unknown revision' }
        : { status: 0, stdout: `${sha}\n`, stderr: '' };
    }
    if (sub === 'merge-base') {
      const ancestor = args[2] ?? '';
      const descendant = args[3] ?? '';
      const ok = (state.ancestry ?? []).some(([older, newer]) => older === ancestor && newer === descendant);
      return { status: ok ? 0 : 1, stdout: '', stderr: '' };
    }
    if (sub === 'log') {
      return { status: state.logStatus ?? 0, stdout: state.merges, stderr: state.logStderr ?? '' };
    }
    throw new Error(`假执行器收到未预期的 git 子命令：${sub}`);
  };
  return { runner, calls };
}

describe('发版漂移只读探针（task_1797886721654_14）', () => {
  it('落后两合并：计数 2、清单两条（短 sha + subject）、in_sync=false、清单未截断', async () => {
    const { runner } = fakeGit({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      merges: 'aaaa1111\tmerge(m78-R2.1): 并入 m78 返修\nbbbb2222\tmerge(m45): 并入 m45 入口\n',
    });
    const node = createReleaseDriftNode({ runtimeCommit: RUNTIME_SHA, runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot).toEqual({
      runtime_commit: RUNTIME_SHA,
      origin_master_commit: ORIGIN_SHA,
      origin_master_source: 'refs/remotes/origin/master',
      behind_merge_count: 2,
      behind_merges: [
        { sha: 'aaaa1111', subject: 'merge(m78-R2.1): 并入 m78 返修' },
        { sha: 'bbbb2222', subject: 'merge(m45): 并入 m45 入口' },
      ],
      behind_merges_truncated: false,
      in_sync: false,
    });
  });

  it('完全同步：清单空数组、计数 0、in_sync=true（七键形状与落后态逐字同构）', async () => {
    const { runner } = fakeGit({
      runtimeSha: ORIGIN_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      merges: '',
    });
    const node = createReleaseDriftNode({ runtimeCommit: ORIGIN_SHA, runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot).toEqual({
      runtime_commit: ORIGIN_SHA,
      origin_master_commit: ORIGIN_SHA,
      origin_master_source: 'refs/remotes/origin/master',
      behind_merge_count: 0,
      behind_merges: [],
      behind_merges_truncated: false,
      in_sync: true,
    });
  });

  it('git 命令纪律：只发 rev-parse / merge-base / log（绝不 fetch / push / checkout）', async () => {
    const { runner, calls } = fakeGit({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: NEWER_SHA,
      ancestry: [[ORIGIN_SHA, NEWER_SHA]],
      merges: 'aaaa1111\tmerge(x)\n',
    });
    const node = createReleaseDriftNode({ runtimeCommit: RUNTIME_SHA, runGit: runner });
    await node.drift();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(['rev-parse', 'merge-base', 'log']).toContain(call[0]);
      // 写面命令一个都不许出现（fetch 会改远端追踪引用 ⇒ 越界）。
      for (const forbidden of ['fetch', 'push', 'pull', 'checkout', 'reset', 'commit', 'worktree', 'gc']) {
        expect(call).not.toContain(forbidden);
      }
    }
    // 落后清单走的是 log --first-parent --merges（master 并了谁 = 发版漂移的计数单位）。
    const logCall = calls.find((call) => call[0] === 'log');
    expect(logCall).toBeDefined();
    expect(logCall).toContain('--first-parent');
    expect(logCall).toContain('--merges');
  });

  it('就新者胜：本地 master 更新时基线取 refs/heads/master，并如实标注来源', async () => {
    const { runner, calls } = fakeGit({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: NEWER_SHA,
      ancestry: [[ORIGIN_SHA, NEWER_SHA]],
      merges: '',
    });
    const node = createReleaseDriftNode({ runtimeCommit: RUNTIME_SHA, runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.origin_master_source).toBe('refs/heads/master');
    expect(outcome.snapshot.origin_master_commit).toBe(NEWER_SHA);
    // 就新者胜靠 merge-base --is-ancestor 判定（只读命令）。
    expect(calls.some((call) => call[0] === 'merge-base' && call[1] === '--is-ancestor')).toBe(true);
  });

  it('有上限：落后 25 条合并 ⇒ 清单裁到 20 条 + truncated=true，计数仍是全量 25', async () => {
    const lines = Array.from({ length: 25 }, (_, index) => `${String(index).padStart(7, '0')}aaaa\tmerge(#${index})`);
    const { runner } = fakeGit({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      merges: `${lines.join('\n')}\n`,
    });
    const node = createReleaseDriftNode({ runtimeCommit: RUNTIME_SHA, runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.snapshot.behind_merge_count).toBe(25);
    expect(outcome.snapshot.behind_merges).toHaveLength(RELEASE_DRIFT_MERGE_LIMIT);
    expect(outcome.snapshot.behind_merges_truncated).toBe(true);
    // 裁的是最旧的（近的在前）。
    expect(outcome.snapshot.behind_merges[0]?.subject).toBe('merge(#0)');
  });

  it('不造默认值：实例提交不可知 ⇒ 如实报 runtime_commit_unknown（不回空清单）', async () => {
    const { runner } = fakeGit({
      runtimeSha: null,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      merges: '',
    });
    const node = createReleaseDriftNode({ runtimeCommit: null, runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('runtime_commit_unknown');
  });

  it('不造默认值：仓库没有 master 引用 ⇒ 如实报 baseline_ref_missing', async () => {
    const { runner } = fakeGit({
      runtimeSha: RUNTIME_SHA,
      originSha: null,
      masterSha: null,
      merges: '',
    });
    const node = createReleaseDriftNode({ runtimeCommit: RUNTIME_SHA, runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('baseline_ref_missing');
  });

  it('不造默认值：实例提交不在本仓 ⇒ 如实报 runtime_commit_not_in_repo', async () => {
    const { runner } = fakeGit({
      runtimeSha: null,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      merges: '',
    });
    const node = createReleaseDriftNode({ runtimeCommit: 'deadbeef', runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('runtime_commit_not_in_repo');
  });

  it('git log 失败 ⇒ 如实报 git_probe_failed（不猜清单）', async () => {
    const { runner } = fakeGit({
      runtimeSha: RUNTIME_SHA,
      originSha: ORIGIN_SHA,
      masterSha: ORIGIN_SHA,
      merges: '',
      logStatus: 128,
      logStderr: 'fatal: bad revision',
    });
    const node = createReleaseDriftNode({ runtimeCommit: RUNTIME_SHA, runGit: runner });
    const outcome = await node.drift();
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('git_probe_failed');
    expect(outcome.message).toContain('fatal: bad revision');
  });
});
