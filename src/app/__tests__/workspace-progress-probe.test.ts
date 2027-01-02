/**
 * 单测：**工作区进展探针**（@since task_1798415958456_27 · R2 返修 · 需求①；
 * 口径收紧 @since task_1798880927734_4 · 事故 task_1798869883100_9）。
 *
 * 覆盖口径：
 *   ① HEAD 变化 ⇒ 有进展（首拍建立基线不算进展）；
 *   ② 脏状态签名变化 ⇒ 有进展；mtime 前移 ⇒ 有进展；
 *   ③ **活跃子进程 > 0 不算进展**（进程还在 ≠ 它在产出；子进程数只作诊断留证）；
 *   ④ 无变化 ⇒ 无进展（不编造）；
 *   ⑤ git 探测失败 ⇒ 按没证据处理，与「干净」不可区分但永不误报；
 *   ⑥ 无工作区挂载 ⇒ 基线不更新，**活子进程也不算进展**；
 *   ⑦ 基线台账有界（LRU）；
 *   ⑧ 三拍相同 git 快照 + 一路活子进程 ⇒ 每一拍都无进展（不许续命）。
 *
 * git / 子进程计数全部注入替身（不碰真仓、不读真 /proc）；mtime 那条用真文件 +
 * 真 stat（不注入）。
 */

import { mkdtempSync, statSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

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

  it('③ 活跃子进程 > 0 **不算**进展（git 无证据时更不算）', () => {
    let children = 0;
    const tracker = createWorkspaceProgressTracker({
      gitRunner: () => ({ status: null, stdout: '' }),
      countChildren: () => children,
    });
    tracker.probe('t1', '/tmp/wsp/t3/worktree', 4242);
    children = 2;
    const second = tracker.probe('t1', '/tmp/wsp/t3/worktree', 4242);
    // 「进程还在」只是诊断信息，不是进展证据（事故 task_1798869883100_9：
    //   靠 1 只活子进程把零产出、零工作区改动的运行一路续命）。
    expect(second.progressed).toBe(false);
    expect(second.detail).toContain('活子进程');
    expect(second.detail).toContain('不作为进展证据');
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

  it('⑥ 无工作区挂载 ⇒ 基线不更新；活子进程**也不**算进展', () => {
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
    expect(second.progressed).toBe(false);
    expect(second.detail).toContain('无工作区挂载');
    expect(second.detail).toContain('不作为进展证据');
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

  it('⑧ 三拍相同 git 快照 + 一路活子进程 ⇒ 每一拍都无进展（不许续命）', () => {
    const git = (args: readonly string[]): WorkspaceGitRunResult =>
      args[0] === 'rev-parse'
        ? { status: 0, stdout: 'aaaa' }
        : { status: 0, stdout: ' M src/a.ts' };
    const tracker = createWorkspaceProgressTracker({
      gitRunner: git,
      countChildren: () => 1, // 工具子进程一直在（事故那一拍的形状）
    });
    const readings = [1, 2, 3].map((beat) =>
      tracker.probe('t8', '/tmp/wsp/t8/worktree', 4242 + beat)
    );
    expect(readings.map((reading) => reading.progressed)).toEqual([false, false, false]);
    // 子进程数仍在留证里（诊断信息，不冒充进展）。
    expect(readings[2]?.detail).toContain('1 只活子进程');
  });

  it('⑨ 脏文件 mtime 前移 ⇒ 有进展（真文件 + 真 stat）', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'wsp-mtime-'));
    const file = join(workspace, 'a.txt');
    writeFileSync(file, 'x', 'utf8');
    const git = (args: readonly string[]): WorkspaceGitRunResult =>
      args[0] === 'rev-parse'
        ? { status: 0, stdout: 'aaaa' }
        : { status: 0, stdout: ' M a.txt' };
    const tracker = createWorkspaceProgressTracker({ gitRunner: git, countChildren: () => null });
    tracker.probe('t9', workspace, null);
    // 把 mtime 推到未来 ⇒ 脏文件 mtime 前移（脏状态签名不变 ⇒ 只可能由 mtime 判出）。
    const future = new Date(Date.now() + 60_000);
    utimesSync(file, future, future);
    expect(statSync(file).mtimeMs).toBeGreaterThan(0);
    const second = tracker.probe('t9', workspace, null);
    expect(second.progressed).toBe(true);
    expect(second.detail).toContain('脏文件 mtime 前移');
  });
});
