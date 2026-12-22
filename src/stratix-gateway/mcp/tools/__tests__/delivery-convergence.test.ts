/**
 * 文件职责：**交付收敛与跨链收编辅助判定**的判据单测
 *   （@since task_1797970009553_8）——
 *   钉住三组口径：① 同 mission 链的 superseded 判定（含不误标的三条边界）；
 *   ② 跨链收编的辅助判定（cherry-pick 等价 / 非等价 / 判不了）；
 *   ③ 归属台账的读写（坏行跳过、缺文件 = missing、读不动 = degraded）。
 *
 * 判据是纯函数 —— 这里**不碰真仓**：git 那一半用注入的 runGit 替身（单测纪律：
 * 测试替身要能证伪判据，不是把判据绕过去）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  appendMissionBinding,
  computeAdoptionEvidence,
  computeSupersededBy,
  createGitAdoptionProbe,
  type DeliveryConvergenceRecord,
  DELIVERY_MISSION_BINDINGS_FILE_NAME,
  hasDeliverySnapshot,
  readMissionBindingLedger,
  readWorkspaceSourceRoots,
} from '../delivery-convergence';

function record(patch: Partial<DeliveryConvergenceRecord> & { readonly taskId: string }): DeliveryConvergenceRecord {
  return {
    missionId: null,
    headCommit: `head-${patch.taskId}`,
    baseCommit: `base-${patch.taskId}`,
    status: 'completed',
    completedAt: 1_700_000_000_000,
    ...patch,
  };
}

describe('同 mission 链的收敛判据（computeSupersededBy）', () => {
  it('同链里更晚完成、且留有交付快照的那条接替前面的 ⇒ 旧记录 superseded_by=新任务号', () => {
    const records = [
      record({ taskId: 'task-r1', missionId: 'mission-a', completedAt: 1_000 }),
      record({ taskId: 'task-r2', missionId: 'mission-a', completedAt: 2_000 }),
    ];
    const superseded = computeSupersededBy(records);
    expect(superseded.get('task-r1')).toBe('task-r2');
    // 链尾不被接替（没有更晚的完成交付）。
    expect(superseded.has('task-r2')).toBe(false);
  });

  it('不同链不互相接替（跨链不误标）', () => {
    const records = [
      record({ taskId: 'task-a', missionId: 'mission-a', completedAt: 1_000 }),
      record({ taskId: 'task-b', missionId: 'mission-b', completedAt: 2_000 }),
    ];
    expect(computeSupersededBy(records).size).toBe(0);
  });

  it('历史记录（没有编组归属）保持 unmerged —— 判不出同链就不判', () => {
    const records = [
      record({ taskId: 'task-old', missionId: null, completedAt: 1_000 }),
      record({ taskId: 'task-new', missionId: null, completedAt: 2_000 }),
    ];
    expect(computeSupersededBy(records).size).toBe(0);
  });

  it('失败的交付**不能**接替别人（没完成就不接替），但**可以**被后来的完成交付接替', () => {
    const records = [
      record({ taskId: 'task-r1', missionId: 'mission-a', completedAt: 1_000 }),
      record({ taskId: 'task-failed', missionId: 'mission-a', status: 'failed', completedAt: 2_000 }),
      record({ taskId: 'task-r2', missionId: 'mission-a', completedAt: 3_000 }),
    ];
    const superseded = computeSupersededBy(records);
    expect(superseded.get('task-r1')).toBe('task-r2');
    expect(superseded.get('task-failed')).toBe('task-r2');
    expect(superseded.has('task-r2')).toBe(false);
  });

  it('接替者自己没留下交付快照（head === base）⇒ 不接替', () => {
    const records = [
      record({ taskId: 'task-r1', missionId: 'mission-a', completedAt: 1_000 }),
      record({
        taskId: 'task-empty',
        missionId: 'mission-a',
        completedAt: 2_000,
        headCommit: 'base-empty',
        baseCommit: 'base-empty',
      }),
    ];
    expect(computeSupersededBy(records).size).toBe(0);
  });

  it('判不出先后（完成时间缺失 / 相同）⇒ 不判（不猜）', () => {
    const withoutTime = [
      record({ taskId: 'task-a', missionId: 'mission-a', completedAt: null }),
      record({ taskId: 'task-b', missionId: 'mission-a', completedAt: 2_000 }),
    ];
    expect(computeSupersededBy(withoutTime).size).toBe(0);
    const sameTime = [
      record({ taskId: 'task-a', missionId: 'mission-a', completedAt: 1_000 }),
      record({ taskId: 'task-b', missionId: 'mission-a', completedAt: 1_000 }),
    ];
    expect(computeSupersededBy(sameTime).size).toBe(0);
  });

  it('交付快照的资格门：head / base 都可判定且 head ≠ base', () => {
    expect(hasDeliverySnapshot(record({ taskId: 'x' }))).toBe(true);
    expect(hasDeliverySnapshot(record({ taskId: 'x', headCommit: null }))).toBe(false);
    expect(hasDeliverySnapshot(record({ taskId: 'x', headCommit: 'null' }))).toBe(false);
    expect(hasDeliverySnapshot(record({ taskId: 'x', headCommit: '  ' }))).toBe(false);
    expect(hasDeliverySnapshot(record({ taskId: 'x', headCommit: 'same', baseCommit: 'same' }))).toBe(false);
  });
});

describe('跨链收编的辅助判定（computeAdoptionEvidence）', () => {
  it('cherry-pick 等价（补丁全等价）⇒ 强证据 adopted', () => {
    const evidence = computeAdoptionEvidence({
      git: {
        patchEquivalent: true,
        contentAdopted: false,
        partial: false,
        detail: '交付的每个提交在基线里都有等价补丁',
        checkedFiles: 2,
      },
    });
    expect(evidence.verdict).toBe('adopted');
    expect(evidence.signals.map((signal) => signal.kind)).toContain('patch_equivalent');
  });

  it('内容级收编（文件版本进过主线）⇒ 强证据 adopted', () => {
    const evidence = computeAdoptionEvidence({
      git: {
        patchEquivalent: false,
        contentAdopted: true,
        partial: false,
        detail: '交付改过的每个文件都在基线该文件的历史里',
        checkedFiles: 3,
      },
    });
    expect(evidence.verdict).toBe('adopted');
    expect(evidence.signals.map((signal) => signal.kind)).toContain('content_in_baseline');
  });

  it('不等价（补丁与内容都没进基线）⇒ no_evidence（**不是**「没被收编」的断言）', () => {
    const evidence = computeAdoptionEvidence({
      git: {
        patchEquivalent: false,
        contentAdopted: false,
        partial: false,
        detail: '交付的提交在基线里没有等价补丁',
        checkedFiles: 2,
      },
    });
    expect(evidence.verdict).toBe('no_evidence');
    expect(evidence.signals).toHaveLength(0);
  });

  it('部分收编 ⇒ partially_adopted（还要人看，不当强证据）', () => {
    const evidence = computeAdoptionEvidence({
      git: {
        patchEquivalent: false,
        contentAdopted: false,
        partial: true,
        detail: '部分文件的内容在基线里（1/2）',
        checkedFiles: 2,
      },
    });
    expect(evidence.verdict).toBe('partially_adopted');
    expect(evidence.signals.map((signal) => signal.kind)).toContain('partial_content');
  });

  it('同链接替 / 兄弟已并回 / 台账记过 ⇒ likely_adopted（链级证据，不是内容级证明）', () => {
    const superseded = computeAdoptionEvidence({ supersededBy: 'task-r2' });
    expect(superseded.verdict).toBe('likely_adopted');
    expect(superseded.signals.map((signal) => signal.kind)).toEqual(['same_mission_superseded']);

    const sibling = computeAdoptionEvidence({ mergedSiblingTaskIds: new Set(['task-x']) });
    expect(sibling.verdict).toBe('likely_adopted');

    const ledger = computeAdoptionEvidence({ mergeLedgerTaskIds: new Set(['task-y']) });
    expect(ledger.verdict).toBe('likely_adopted');
    expect(ledger.signals.map((signal) => signal.kind)).toEqual(['merge_ledger']);
  });

  it('判不了（没有 git 探针、没有其它证据）⇒ unknown（不猜）', () => {
    expect(computeAdoptionEvidence({}).verdict).toBe('unknown');
    expect(computeAdoptionEvidence({ git: null }).verdict).toBe('unknown');
  });
});

describe('收编探针（createGitAdoptionProbe · 注入 git 替身）', () => {
  const probe = createGitAdoptionProbe({
    runGit: (args) => {
      const command = args.join(' ');
      if (command.startsWith('cherry')) {
        return { code: 0, stdout: '- abc123\n- def456\n', stderr: '' };
      }
      if (command.startsWith('ls-tree head-1')) {
        return { code: 0, stdout: '100644 blob aaa\tfile-a.ts\n', stderr: '' };
      }
      if (command.startsWith('ls-tree origin/master')) {
        return { code: 0, stdout: '100644 blob bbb\tfile-a.ts\n', stderr: '' };
      }
      if (command.startsWith('log --raw')) {
        return { code: 0, stdout: ':100644 100644 aaa bbb M\tfile-a.ts\n', stderr: '' };
      }
      return { code: 1, stdout: '', stderr: 'unknown command' };
    },
  });

  it('补丁全等价 ⇒ 强证据成立，且**内容级早停**（冗余取证不重复做）', () => {
    const evidence = probe({
      repoRoot: '/repo',
      headCommit: 'head-1',
      baseCommit: 'base-1',
      files: ['file-a.ts'],
    });
    expect(evidence?.patchEquivalent).toBe(true);
    // 早停：内容级判据没再跑（它是最贵的一步）⇒ contentAdopted 判不了、checkedFiles = 0。
    //   why 判不了而不是「false」：没做过的检查不能报成「查过了、没有」（那是不猜的反面）。
    expect(evidence?.contentAdopted).toBeNull();
    expect(evidence?.checkedFiles).toBe(0);
    expect(evidence?.partial).toBe(false);
  });

  it('补丁不等价 ⇒ 内容级照跑，能独立成立强证据（同功能重做的形态）', () => {
    const noPatch = createGitAdoptionProbe({
      runGit: (args) => {
        const command = args.join(' ');
        if (command.startsWith('cherry')) {
          return { code: 0, stdout: '+ abc123\n', stderr: '' };
        }
        if (command.startsWith('ls-tree head-1')) {
          return { code: 0, stdout: '100644 blob aaa\tfile-a.ts\n', stderr: '' };
        }
        if (command.startsWith('ls-tree origin/master')) {
          return { code: 0, stdout: '100644 blob bbb\tfile-a.ts\n', stderr: '' };
        }
        if (command.startsWith('log --raw')) {
          return { code: 0, stdout: ':100644 100644 aaa bbb M\tfile-a.ts\n', stderr: '' };
        }
        return { code: 1, stdout: '', stderr: 'unknown command' };
      },
    });
    const evidence = noPatch({
      repoRoot: '/repo',
      headCommit: 'head-1',
      baseCommit: 'base-1',
      files: ['file-a.ts'],
    });
    expect(evidence?.patchEquivalent).toBe(false);
    expect(evidence?.contentAdopted).toBe(true);
    expect(evidence?.checkedFiles).toBe(1);
  });

  it('git 跑不通 ⇒ 判不了（null / null），不当成「没被收编」', () => {
    const broken = createGitAdoptionProbe({
      runGit: () => ({ code: null, stdout: '', stderr: 'git 不在' }),
    });
    const evidence = broken({
      repoRoot: '/repo',
      headCommit: 'head-1',
      baseCommit: 'base-1',
      files: ['file-a.ts'],
    });
    expect(evidence?.patchEquivalent).toBeNull();
    expect(evidence?.contentAdopted).toBeNull();
  });

  it('交付没有改动清单 ⇒ 内容级判不了（不猜）', () => {
    const evidence = probe({
      repoRoot: '/repo',
      headCommit: 'head-1',
      baseCommit: 'base-1',
      files: [],
    });
    expect(evidence?.contentAdopted).toBeNull();
    expect(evidence?.checkedFiles).toBe(0);
  });
});

describe('归属台账（任务 → 编组）', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-mission-binding-'));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('缺文件 = missing（没记过归属 = 不排除谁）', async () => {
    const view = await readMissionBindingLedger(dataDir);
    expect(view.state).toBe('missing');
    expect(view.bindings.size).toBe(0);
  });

  it('追加后能读回来（同任务多行取最新的一条）', async () => {
    await appendMissionBinding(dataDir, { taskId: 'task-a', missionId: 'mission-1', at: 1_000 });
    await appendMissionBinding(dataDir, { taskId: 'task-a', missionId: 'mission-2', at: 2_000 });
    await appendMissionBinding(dataDir, { taskId: 'task-b', missionId: 'mission-1', at: 1_500 });
    const view = await readMissionBindingLedger(dataDir);
    expect(view.state).toBe('ok');
    expect(view.bindings.get('task-a')).toBe('mission-2');
    expect(view.bindings.get('task-b')).toBe('mission-1');
  });

  it('坏行跳过并计数；整档没有一行有效 ⇒ degraded（不拿空账冒充「没记过」）', async () => {
    fs.writeFileSync(
      path.join(dataDir, DELIVERY_MISSION_BINDINGS_FILE_NAME),
      ['{ 这不是 json', JSON.stringify({ kind: 'delivery_mission_binding', taskId: 't', missionId: 'm', at: 'x' })].join('\n'),
      'utf8'
    );
    const view = await readMissionBindingLedger(dataDir);
    expect(view.state).toBe('degraded');
    expect(view.ignoredLines).toBe(2);
    expect(view.bindings.size).toBe(0);
  });
});

describe('工作区登记处（仓库根）', () => {
  it('读不到 / 结构不对 ⇒ 空集（调用方据此判「判不了」）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-registry-'));
    try {
      expect((await readWorkspaceSourceRoots(dataDir)).size).toBe(0);
      fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
      fs.writeFileSync(path.join(dataDir, 'task-workspaces', 'registry.json'), '{ 坏 json', 'utf8');
      expect((await readWorkspaceSourceRoots(dataDir)).size).toBe(0);
      fs.writeFileSync(
        path.join(dataDir, 'task-workspaces', 'registry.json'),
        JSON.stringify({ version: 1, tasks: [{ taskId: 'task-a', sourceRoot: '/repo' }] }),
        'utf8'
      );
      const roots = await readWorkspaceSourceRoots(dataDir);
      expect(roots.get('task-a')).toBe('/repo');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('紧凑排版（整份一行）也认得出 —— 认的是键，不是排版', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-registry-compact-'));
    try {
      fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
      fs.writeFileSync(
        path.join(dataDir, 'task-workspaces', 'registry.json'),
        JSON.stringify({
          version: 1,
          tasks: [
            { taskId: 'task-a', sourceRoot: '/repo-a', branch: 'x' },
            { taskId: 'task-b', sourceRoot: '/repo-b', branch: 'y' },
          ],
        }),
        'utf8'
      );
      const roots = await readWorkspaceSourceRoots(dataDir);
      expect(roots.get('task-a')).toBe('/repo-a');
      expect(roots.get('task-b')).toBe('/repo-b');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('跨读块边界的条目也认得出（流式扫描不许在块边界上丢条目）', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-registry-big-'));
    try {
      fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
      // 造一份超过一个读块（256 KiB）的登记处：条目均匀铺开 ⇒ 必有条目骑在块边界上。
      const tasks = Array.from({ length: 4000 }, (_, index) => ({
        taskId: `task-${index}`,
        sourceRoot: `/repo/${index}`,
        directory: `/data/task-workspaces/task-${index}/worktree`,
      }));
      fs.writeFileSync(
        path.join(dataDir, 'task-workspaces', 'registry.json'),
        `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`,
        'utf8'
      );
      const roots = await readWorkspaceSourceRoots(dataDir);
      expect(roots.size).toBe(4000);
      expect(roots.get('task-0')).toBe('/repo/0');
      expect(roots.get('task-3999')).toBe('/repo/3999');
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('给了 wanted（只关心那几条）⇒ 早停：只回要的那些条，不把整份登记处拖进来', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-registry-wanted-'));
    try {
      fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
      const tasks = Array.from({ length: 4000 }, (_, index) => ({
        taskId: `task-${index}`,
        sourceRoot: `/repo/${index}`,
        directory: `/data/task-workspaces/task-${index}/worktree`,
      }));
      fs.writeFileSync(
        path.join(dataDir, 'task-workspaces', 'registry.json'),
        `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`,
        'utf8'
      );
      const roots = await readWorkspaceSourceRoots(dataDir, new Set(['task-7']));
      expect(roots.get('task-7')).toBe('/repo/7');
      // 早停 ⇒ 后面那些条没被收进来（这正是「不整份拖进来」的形状）。
      expect(roots.has('task-3999')).toBe(false);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
