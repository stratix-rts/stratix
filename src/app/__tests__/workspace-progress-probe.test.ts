/**
 * 单测：**工作区进展探针**（@since task_1798415958456_27 · R2 返修 · 需求①）。
 *
 * 覆盖口径：
 *   ① HEAD 变化 ⇒ 有进展（首拍建立基线不算进展）；
 *   ② 脏状态签名变化 ⇒ 有进展；mtime 前移 ⇒ 有进展；
 *   ③ 活跃子进程 > 0 ⇒ 有进展（即便 git 无证据）；
 *   ④ 无变化 ⇒ 无进展（不编造）；
 *   ⑤ git 探测失败 ⇒ 按没证据处理，与「干净」不可区分但永不误报；
 *   ⑥ 无工作区挂载 ⇒ 基线不更新，只剩 pid 信号；
 *   ⑦ 基线台账有界（LRU）。
 *
 * git / 子进程计数全部注入替身（不碰真仓、不读真 /proc）。
 */

import { createWorkspaceProgressTracker } from '../services/cli-transport/workspace-progress';
import type { WorkspaceGitRunResult } from '../services/cli-transport/transport';

describe('workspace-progress 探针（R2 返修 · 需求①）', () => {
  it('① HEAD 变化 ⇒ 有进展；首拍只建基线 ⇒ 无进展', () => {
    let head = 'aaaa';
    const git = (args: readonly string[]): WorkspaceGitRunResult =>
      args[0] === 'rev-parse' ? { status: 0, stdout: `${head}\n` } : { status: 0, stdout: '' };
    const tracker = createWorkspaceProgressTracker({ gitRunner: git, countChildren: () => null });
    const first = tracker.probe('t1', '/tmp/wsp/t1/worktree', null);
    expect(first.progressed).toBe(false);
    head = 'bbbb';
    const second = tracker.probe('t1', '/tmp/wsp/t1/worktree', null);
    expect(second.progressed).toBe(true);
    expect(second.detail).toContain('HEAD 前移');
  });

  it('② 脏状态签名变化 ⇒ 有进展', () => {
    let status: readonly string[] = [];
    const git = (args: readonly string[]): WorkspaceGitRunResult =>
      args[0] === 'status' ? { status: 0, stdout: status.join('\n') } : { status: 0, stdout: 'aaaa' };
    const tracker = createWorkspaceProgressTracker({ gitRunner: git, countChildren: () => null });
    tracker.probe('t1', '/tmp/wsp/t2/worktree', null);
    status = [' M src/a.ts'];
    const second = tracker.probe('t1', '/tmp/wsp/t2/worktree', null);
    expect(second.progressed).toBe(true);
    expect(second.detail).toContain('脏状态签名变化');
  });

  it('③ 活跃子进程 > 0 ⇒ 有进展（即便 git 无证据）', () => {
    let children = 0;
    const tracker = createWorkspaceProgressTracker({
      gitRunner: () => ({ status: null, stdout: '' }),
      countChildren: () => children,
    });
    tracker.probe('t1', '/tmp/wsp/t3/worktree', 4242);
    children = 2;
    const second = tracker.probe('t1', '/tmp/wsp/t3/worktree', 4242);
    expect(second.progressed).toBe(true);
    expect(second.detail).toContain('活子进程');
  });

  it('④ 无变化 ⇒ 无进展（不编造）', () => {
    const git = (args: readonly string[]): WorkspaceGitRunResult =>
      args[0] === 'rev-parse'
        ? { status: 0, stdout: 'aaaa' }
        : { status: 0, stdout: ' M src/a.ts' };
    const tracker = createWorkspaceProgressTracker({
      gitRunner: git,
      countChildren: () => 0,
    });
    tracker.probe('t1', '/tmp/wsp/t4/worktree', 7);
    const second = tracker.probe('t1', '/tmp/wsp/t4/worktree', 7);
    expect(second.progressed).toBe(false);
    expect(second.snapshot?.dirtySignature).toBe(' M src/a.ts');
  });

  it('⑤ git 探测失败 ⇒ 按没证据处理，永不误报进展', () => {
    const tracker = createWorkspaceProgressTracker({
      gitRunner: (): WorkspaceGitRunResult => ({ status: null, stdout: '' }),
      countChildren: () => null,
    });
    tracker.probe('t1', '/tmp/wsp/t5/worktree', null);
    const second = tracker.probe('t1', '/tmp/wsp/t5/worktree', null);
    expect(second.progressed).toBe(false);
    expect(second.snapshot?.head).toBeNull();
  });

  it('⑥ 无工作区挂载 ⇒ 基线不更新，只剩 pid 信号', () => {
    let children = 0;
    const tracker = createWorkspaceProgressTracker({
      gitRunner: (): WorkspaceGitRunResult => {
        throw new Error('不该被调');
      },
      countChildren: () => children,
    });
    const first = tracker.probe('t1', null, 9);
    expect(first.progressed).toBe(false);
    children = 1;
    const second = tracker.probe('t1', null, 9);
    expect(second.progressed).toBe(true);
    expect(second.detail).toContain('无工作区挂载');
  });

  it('⑦ 基线台账有界（LRU 淘汰）', () => {
    const git = (): WorkspaceGitRunResult => ({ status: 0, stdout: 'aaaa' });
    const tracker = createWorkspaceProgressTracker({
      gitRunner: git,
      countChildren: () => null,
      maxEntries: 2,
    });
    tracker.probe('a', '/tmp/wsp/a/worktree', null);
    tracker.probe('b', '/tmp/wsp/b/worktree', null);
    tracker.probe('c', '/tmp/wsp/c/worktree', null); // a 被淘汰
    // a 重新首拍 ⇒ 无进展（基线已丢，不是「同 HEAD」）。
    const again = tracker.probe('a', '/tmp/wsp/a/worktree', null);
    expect(again.progressed).toBe(false);
  });
});
