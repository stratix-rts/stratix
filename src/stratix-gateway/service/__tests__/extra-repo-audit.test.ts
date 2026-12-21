/**
 * 文件职责：**附加可写仓改动审计**的 service 面契约守卫（@since task_1797886639168_12 · m4）。
 *
 * 钉住派单要求的两条验收线：
 *   ① **世界仓有改动 ⇒ 审计可见**：计数 + 明细路径进审计留痕
 *      （`task-artifacts/<taskId>/extra-rw-audit.json`）；
 *   ② **无改动 ⇒ 形状不变零回归**：零改动如实记零，但**回执不因为「查过了、什么都没有」
 *      而多一个键**（交付回执形状与本单引入前逐字不变）。
 *
 * why 用注入的 git 替身而不是真仓：真仓的存量脏文件（world 仓长期挂着老未跟踪项）
 *   会让「有改动 / 无改动」两档随机器状态漂移 —— 夹具必须钉死。
 *   真实 git 通路另有 bwrap / 沙箱那几层守卫覆盖。
 *
 * 覆盖的口径：
 *   - 基线 sidecar 落 `task-extra-rw/<taskId>.json`（**不是**证据目录 ——
 *     证据目录非空会让回收器误判「证据已落盘」，基线不是交付证据）；
 *   - 探针坏掉（git 退出码非 0）⇒ status='unknown'，**不判越界**（判不了 ≠ 判没了）。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  createExtraRepoAuditNode,
  createExtraRepoBaselineNode,
  extraRepoAuditPath,
  extraRepoBaselinePath,
  type ExtraRepoGitResult,
  type ExtraRepoGitRunner,
} from '../extra-repo-audit';

const WORLD = '/home/hotjp/Work/stratix-world';
const TASK_ID = 'task_1797886639168_12';

/** 一条 git 调用的应答（按 args 首词分派）。 */
interface FakeGit {
  readonly head?: string;
  readonly status?: string;
  readonly diff?: string;
  readonly fail?: boolean;
}

function fakeRunner(script: Record<string, FakeGit>): ExtraRepoGitRunner {
  return (args: readonly string[]): ExtraRepoGitResult => {
    const head = args[0] ?? '';
    const entry = script[head];
    if (!entry) return { status: 128, stdout: '', stderr: `unexpected: ${args.join(' ')}` };
    if (entry.fail) return { status: 128, stdout: '', stderr: 'git failed' };
    if (head === 'rev-parse') return { status: 0, stdout: `${entry.head ?? 'head000'}\n`, stderr: '' };
    if (head === 'status') return { status: 0, stdout: entry.status ?? '', stderr: '' };
    if (head === 'diff') return { status: 0, stdout: entry.diff ?? '', stderr: '' };
    return { status: 0, stdout: '', stderr: '' };
  };
}

async function tempDataDir(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), 'extra-repo-audit-'));
}

describe('附加可写仓改动审计（service 面）', () => {
  it('世界仓有改动 ⇒ 审计可见：计数 + 明细路径进留痕', async () => {
    const dataDir = await tempDataDir();
    const baseline = createExtraRepoBaselineNode({
      dataDir: () => dataDir,
      gitRunner: fakeRunner({
        'rev-parse': { head: 'base000' },
        status: { status: '?? src/spike/planet-lod/VERDICT.md\0' },
      }),
    });
    await baseline({ taskId: TASK_ID, repos: [WORLD] });

    // 基线 sidecar 落 task-extra-rw/（**不是**证据目录：基线不是交付证据）。
    await expect(fs.readFile(extraRepoBaselinePath(dataDir, TASK_ID), 'utf8'))
      .resolves.toContain('base000');
    await expect(fs.access(path.join(dataDir, 'task-artifacts', TASK_ID))).rejects.toBeTruthy();

    // 交付时：worker 提交了一笔改动（提交面）+ 留了个新文件（脏污面）。
    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => [WORLD],
      gitRunner: fakeRunner({
        'rev-parse': { head: 'commit999' },
        status: { status: '?? src/spike/planet-lod/VERDICT.md\0?? assets/new.png\0' },
        diff: { diff: 'assets/lpc/banner.png\0' },
      }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    expect(outcome.declared).toBe(true);
    expect(outcome.status).toBe('passed');
    expect(outcome.audit?.changedRepoCount).toBe(1);
    expect(outcome.audit?.changedPathCount).toBe(2);
    const entry = outcome.audit?.repos[0];
    expect(entry?.committedPaths).toEqual(['assets/lpc/banner.png']);
    expect(entry?.dirtyPaths).toEqual(['assets/new.png']);
    // 存量脏文件不算本单的改动。
    expect(entry?.dirtyPaths).not.toContain('src/spike/planet-lod/VERDICT.md');

    // 留痕落证据目录。
    const artifact = JSON.parse(await fs.readFile(extraRepoAuditPath(dataDir, TASK_ID), 'utf8')) as {
      status: string;
      changedPathCount: number;
      repos: { repo: string; committedPaths: string[]; dirtyPaths: string[] }[];
    };
    expect(artifact.status).toBe('passed');
    expect(artifact.changedPathCount).toBe(2);
    expect(artifact.repos[0]?.repo).toBe(WORLD);
    expect(artifact.repos[0]?.committedPaths).toEqual(['assets/lpc/banner.png']);
  });

  it('无改动 ⇒ 留痕如实记零，回执形状不变（无改动就没有可说的事）', async () => {
    const dataDir = await tempDataDir();
    const baseline = createExtraRepoBaselineNode({
      dataDir: () => dataDir,
      gitRunner: fakeRunner({
        'rev-parse': { head: 'base000' },
        status: { status: '?? src/spike/planet-lod/VERDICT.md\0' },
      }),
    });
    await baseline({ taskId: TASK_ID, repos: [WORLD] });

    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => [WORLD],
      gitRunner: fakeRunner({
        'rev-parse': { head: 'base000' },
        status: { status: '?? src/spike/planet-lod/VERDICT.md\0' },
      }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    expect(outcome.status).toBe('passed');
    expect(outcome.audit?.changedPathCount).toBe(0);
    expect(outcome.audit?.repos[0]?.state).toBe('clean');
    // 零改动**如实记零**：留痕里有这个仓，计数是 0。
    const artifact = JSON.parse(await fs.readFile(extraRepoAuditPath(dataDir, TASK_ID), 'utf8')) as {
      repos: { repo: string; changedCount: number }[];
      changedPathCount: number;
    };
    expect(artifact.repos).toHaveLength(1);
    expect(artifact.repos[0]?.repo).toBe(WORLD);
    expect(artifact.repos[0]?.changedCount).toBe(0);
    expect(artifact.changedPathCount).toBe(0);
  });

  it('没声明附加仓 ⇒ 整个审计缺席（不落留痕、不改形状）', async () => {
    const dataDir = await tempDataDir();
    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => undefined,
      gitRunner: fakeRunner({ 'rev-parse': { head: 'base000' } }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    expect(outcome.declared).toBe(false);
    expect(outcome.audit).toBeNull();
    expect(outcome.auditPath).toBeNull();
    await expect(fs.access(extraRepoAuditPath(dataDir, TASK_ID))).rejects.toBeTruthy();
  });

  it('探针坏掉 ⇒ status=unknown，不判越界（判不了 ≠ 判没了）', async () => {
    const dataDir = await tempDataDir();
    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => [WORLD],
      gitRunner: fakeRunner({ 'rev-parse': { fail: true } }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    expect(outcome.status).toBe('unknown');
    expect(outcome.ok).toBe(false);
    expect(outcome.audit?.violations).toEqual([]);
  });

  it('派单时没有基线（老任务 / 采基线失败）⇒ 改动无法归属：不说零、不说改动', async () => {
    const dataDir = await tempDataDir();
    // 不采基线 ⇒ 侧车不存在（模拟本单上线前派出去的老任务）。
    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => [WORLD],
      gitRunner: fakeRunner({
        'rev-parse': { head: 'head111' },
        // world 仓的存量脏文件：分不清是本单留的还是别人早就在的。
        status: { status: '?? src/spike/planet-lod/VERDICT.md\0?? assets/new.png\0' },
      }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    // 判不了 ⇒ status='unknown'，**不判越界**、**不把存量脏账记到本单头上**。
    expect(outcome.status).toBe('unknown');
    expect(outcome.ok).toBe(false);
    expect(outcome.audit?.violations).toEqual([]);
    expect(outcome.audit?.changedPathCount).toBe(0);
    expect(outcome.audit?.repos[0]?.state).toBe('unavailable');
    expect(outcome.audit?.repos[0]?.dirtyPaths).toEqual([]);
  });

  it('时间预算用尽 ⇒ 剩下的仓记「判不了」（不把交付口拖成十几分钟）', async () => {
    const dataDir = await tempDataDir();
    // 先采基线（否则两个仓都是「改动不可归属」而不是「预算用尽」）。
    const baseline = createExtraRepoBaselineNode({
      dataDir: () => dataDir,
      gitRunner: fakeRunner({ 'rev-parse': { head: 'head111' }, status: { status: '' } }),
    });
    await baseline({ taskId: TASK_ID, repos: [WORLD, '/home/hotjp/Work/other-world'] });
    // 时钟：起步 t0、第一个仓 t0、第二个仓 t0+60s（预算 20s 用尽）、留痕时刻 t0+60s。
    const ticks = [0, 0, 60_000, 60_000];
    let tick = 0;
    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => [WORLD, '/home/hotjp/Work/other-world'],
      now: () => new Date(1_700_000_000_000 + (ticks[tick++] ?? 60_000)),
      gitRunner: fakeRunner({ 'rev-parse': { head: 'head111' }, status: { status: '' } }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    // 第一个仓照扫；第二个仓预算用尽 ⇒ 判不了（不猜、不静默跳过）。
    expect(outcome.audit?.repos[0]?.state).toBe('clean');
    expect(outcome.audit?.repos[1]?.state).toBe('unavailable');
    expect(outcome.audit?.repos[1]?.detail).toContain('预算');
    expect(outcome.status).toBe('unknown');
  });

  it('提交面 diff 失败（基线不可达）⇒ 判不了，不把「看不见」说成「没改」', async () => {
    const dataDir = await tempDataDir();
    const baseline = createExtraRepoBaselineNode({
      dataDir: () => dataDir,
      gitRunner: fakeRunner({ 'rev-parse': { head: 'base000' }, status: { status: '' } }),
    });
    await baseline({ taskId: TASK_ID, repos: [WORLD] });

    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => [WORLD],
      gitRunner: fakeRunner({
        'rev-parse': { head: 'commit999' },
        status: { status: '?? assets/new.png\0' },
        // 提交面判不出来（基线提交不可达 / 仓库被重写）。
        diff: { fail: true },
      }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    // 提交面判不了 ⇒ 不判越界、不说「没改」；脏污面那条腿照旧可归属。
    expect(outcome.audit?.violations).toEqual([]);
    expect(outcome.status).toBe('unknown');
    expect(outcome.audit?.repos[0]?.state).toBe('changed');
    expect(outcome.audit?.repos[0]?.dirtyPaths).toEqual(['assets/new.png']);
    expect(outcome.audit?.repos[0]?.detail).toContain('提交面判不了');
  });

  it('声明了仓内允许子路径 ⇒ 落在声明之外判越界并留痕', async () => {
    const dataDir = await tempDataDir();
    const baseline = createExtraRepoBaselineNode({
      dataDir: () => dataDir,
      gitRunner: fakeRunner({ 'rev-parse': { head: 'base000' }, status: { status: '' } }),
    });
    await baseline({
      taskId: TASK_ID,
      repos: [WORLD],
      declarations: [{ repo: WORLD, allowedPaths: ['assets'] }],
    });

    const audit = createExtraRepoAuditNode({
      dataDir: () => dataDir,
      resolveExtraRwPaths: () => [WORLD],
      gitRunner: fakeRunner({
        'rev-parse': { head: 'base000' },
        status: { status: '?? src/rogue.ts\0' },
      }),
    });
    const outcome = await audit({ taskId: TASK_ID });

    expect(outcome.status).toBe('failed');
    expect(outcome.audit?.violations).toEqual([`${WORLD}::src/rogue.ts`]);
    const artifact = JSON.parse(await fs.readFile(extraRepoAuditPath(dataDir, TASK_ID), 'utf8')) as {
      violations: string[];
    };
    expect(artifact.violations).toEqual([`${WORLD}::src/rogue.ts`]);
  });
});
