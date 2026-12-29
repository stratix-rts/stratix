/**
 * 文件职责：stratix_unmerged_deliveries 的**收敛与收编辅助判定**工具级单测
 *   （@since task_1797970009553_8）——
 *   钉住四条口径：
 *   ① 同 mission 链：R1 在 R2 完成后 verdict=superseded、superseded_by=R2，**默认视图不列**
 *      （include_superseded=true 才列）；
 *   ② 没有收编证据的历史记录**保持 unmerged**（不误标）；
 *   ③ 收编强证据（cherry-pick 等价）⇒ 默认视图不列，include_adopted=true 才列；
 *   ④ 计数与账本状态如实报出（superseded_count / adopted_excluded_count /
 *      mission_binding_ledger_state）。
 *
 * ③ 用**真 git 临时仓**（不是替身）：收编判定的要害就是「补丁等价」这件事本身 ——
 *   替身只能证明代码接线对，证明不了判据对。
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import type { TaskResultEnvelope, TaskResultListFilter, TaskResultService } from '../../../app/services/task-result';
import { createStore, type CoreStore } from '../../../core/store';
import type { CharacterTask } from '../../../core/types';
import { unmergedDeliveriesTool } from '../tools/governance';
import { DELIVERY_MISSION_BINDINGS_FILE_NAME } from '../tools/delivery-convergence';
import type { McpHost, ToolSpec } from '../types';

interface UnmergedData {
  readonly items: ReadonlyArray<{
    readonly task_id: string;
    readonly verdict: 'unmerged' | 'superseded' | 'adopted';
    readonly superseded_by?: string;
    readonly adoption: { readonly verdict: string; readonly signals: ReadonlyArray<{ readonly kind: string }> };
  }>;
  readonly unmerged_count: number;
  readonly superseded_count: number;
  readonly adopted_excluded_count: number;
  readonly mission_binding_ledger_state: string;
  readonly adoption_checked_count: number;
  readonly adoption_unchecked_count: number;
}

function characterTask(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    id,
    characterId: 'character-a',
    prompt: '实现并验证',
    status: 'running',
    createdAt: 100,
    startedAt: 1000,
    endedAt: null,
    output: '',
    instanceId: 'project-a',
    ...patch,
  };
}

function delivered(id: string, patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: id,
    characterId: 'character-a',
    instanceId: 'project-a',
    driver: null,
    status: 'completed',
    failureCode: null,
    workspace: {
      path: `/tmp/ws/${id}`,
      branch: `stratix/${id}`,
      baseCommit: `base-${id}`,
      headCommit: `head-${id}`,
      wipCommit: null,
    },
    changes: { files: [], untracked: [] },
    verification: { command: null, exitCode: null, passed: null, failed: null, skipped: null, logPath: null },
    artifacts: { reportPath: null, rescueDir: null, diffPath: null, sessionLogPath: null },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    timing: { queuedAt: 0, startedAt: 0, completedAt: 1_700_000_000_000, durationMs: 0 },
    goalTitle: `修门槛（${id}）`,
    ...patch,
  };
}

/** 一个只按「head 不是基线祖先」回答的血统探针替身（默认全部判**未并回**）。 */
function probeOf(merged: ReadonlySet<string> = new Set<string>()) {
  return (head: string, base: string): boolean | null => merged.has(`${head}→${base}`);
}

function hostWith(results: readonly TaskResultEnvelope[], extra: Partial<McpHost> = {}): McpHost {
  const store: CoreStore = createStore({ activeInstanceId: 'project-a' });
  const taskResults: TaskResultService = {
    get: async (taskId) => results.find((item) => item.taskId === taskId) ?? null,
    list: async (filter: TaskResultListFilter) => {
      const view = filter.view === 'done' ? 'completed' : filter.view === 'failed' ? 'failed' : null;
      const tasks = view
        ? results.filter((item) => item.status === view).slice(0, filter.limit ?? 100)
        : [];
      return { tasks, nextCursor: null };
    },
    wait: async () => null,
  };
  return {
    getWorldState: () => store.getState(),
    dispatchCommand: () => {},
    taskResults,
    deliveryLineage: probeOf(),
    ...extra,
  };
}

async function call<T>(tool: ToolSpec, host: McpHost, args: Record<string, unknown>): Promise<T> {
  const result = await tool.handler(args, host);
  const envelope = result.structuredContent as { ok: boolean; data: T };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

/** 造一个「feature 分支的补丁被 cherry-pick 进 master」的临时仓 —— 收编强证据的真样本。
 *  @since task_1798585993122_3：建出来的仓根登记进 CHERRY_PICKED_REPO_ROOTS，afterEach 统一删 ——
 *  此前每跑一轮就在 os.tmpdir() 留一棵 stratix-adoption-repo-*（tmpfs inode 只出不进）。 */
const CHERRY_PICKED_REPO_ROOTS: string[] = [];

function makeCherryPickedRepo(): { readonly repoRoot: string; readonly head: string; readonly base: string } {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-adoption-repo-'));
  CHERRY_PICKED_REPO_ROOTS.push(repoRoot);
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'master');
  git('config', 'user.email', 'worker@example.test');
  git('config', 'user.name', 'worker');
  fs.writeFileSync(path.join(repoRoot, 'f.txt'), 'v1\n', 'utf8');
  git('add', '.');
  git('commit', '-qm', 'one');
  const base = git('rev-parse', 'HEAD');
  git('checkout', '-qb', 'feature');
  fs.writeFileSync(path.join(repoRoot, 'f.txt'), 'v2\n', 'utf8');
  git('commit', '-qam', 'two');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'master');
  git('cherry-pick', '-x', head);
  // 造出远端跟踪引用（探针对着 origin/master 判）。
  git('update-ref', 'refs/remotes/origin/master', git('rev-parse', 'master'));
  return { repoRoot, head, base };
}

describe('stratix_unmerged_deliveries · 收敛与收编辅助判定', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-unmerged-convergence-'));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    // @since task_1798585993122_3：夹具仓用完即清（成功/失败路径都走 afterEach）。
    for (const repoRoot of CHERRY_PICKED_REPO_ROOTS.splice(0)) {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  it('同 mission 链：R1 被 R2 接替 ⇒ verdict=superseded + superseded_by=R2，默认视图不列', async () => {
    fs.writeFileSync(
      path.join(dataDir, DELIVERY_MISSION_BINDINGS_FILE_NAME),
      [
        JSON.stringify({ kind: 'delivery_mission_binding', at: 1, taskId: 'task-r1', missionId: 'mission-a' }),
        JSON.stringify({ kind: 'delivery_mission_binding', at: 1, taskId: 'task-r2', missionId: 'mission-a' }),
      ].join('\n'),
      'utf8',
    );
    const host = hostWith([
      delivered('task-r1', {
        timing: { queuedAt: 0, startedAt: 0, completedAt: 1_700_000_000_000, durationMs: 0 },
      }),
      delivered('task-r2', {
        timing: { queuedAt: 0, startedAt: 0, completedAt: 1_700_000_100_000, durationMs: 0 },
      }),
    ], { dataDir });

    const visible = await call<UnmergedData>(unmergedDeliveriesTool, host, { instance_id: 'project-a' });
    // 默认视图：只留真悬空（R1 已被接替 ⇒ 不列；R2 是链尾 ⇒ 列）。
    expect(visible.items.map((item) => item.task_id)).toEqual(['task-r2']);
    expect(visible.items[0]?.verdict).toBe('unmerged');
    expect(visible.superseded_count).toBe(1);
    expect(visible.unmerged_count).toBe(1);
    expect(visible.mission_binding_ledger_state).toBe('ok');

    const withSuperseded = await call<UnmergedData>(unmergedDeliveriesTool, host, {
      instance_id: 'project-a',
      include_superseded: true,
    });
    const r1 = withSuperseded.items.find((item) => item.task_id === 'task-r1');
    expect(r1?.verdict).toBe('superseded');
    expect(r1?.superseded_by).toBe('task-r2');
    expect(r1?.adoption.verdict).toBe('likely_adopted');
    expect(r1?.adoption.signals.map((signal) => signal.kind)).toContain('same_mission_superseded');
    // 计数口径（@since task_1797973188431_16 续作修正）：unmerged_count 只数真悬空那档 ——
    //   打开 include_superseded 后清单里混进了 superseded 条，但它**不是**未并回交付；
    //   照「清单条数」报会让收割核对以为还有 2 条要裁决，实际只有 1 条。
    expect(withSuperseded.items).toHaveLength(2);
    expect(withSuperseded.unmerged_count).toBe(1);
  });

  it('没有收编证据的历史记录保持 unmerged（不误标）：无归属台账 ⇒ 同链判不出来', async () => {
    const host = hostWith([delivered('task-old')], { dataDir });
    const data = await call<UnmergedData>(unmergedDeliveriesTool, host, { instance_id: 'project-a' });
    expect(data.items.map((item) => item.task_id)).toEqual(['task-old']);
    expect(data.items[0]?.verdict).toBe('unmerged');
    expect(data.items[0]?.superseded_by).toBeUndefined();
    expect(data.superseded_count).toBe(0);
    expect(data.adopted_excluded_count).toBe(0);
    expect(data.mission_binding_ledger_state).toBe('missing');
    // 判不了就说判不了：没有 git 探针可问 ⇒ adoption=unknown（不猜）。
    expect(data.items[0]?.adoption.verdict).toBe('unknown');
    // 探针缺口的计数口径（@since task_1797973188431_16 续作修正）：该探却没探成的条
    //   （这里 = 登记处没有这条任务的仓根）**要**计入 unchecked —— 否则「没探到的都报数」
    //   这句口径与实际计数对不上（漏报），调用方会以为探过了。
    expect(data.adoption_checked_count).toBe(0);
    expect(data.adoption_unchecked_count).toBe(1);
  });

  it('收编强证据（cherry-pick 等价）⇒ 默认视图不列，include_adopted=true 才列', async () => {
    const repo = makeCherryPickedRepo();
    fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
    fs.writeFileSync(
      path.join(dataDir, 'task-workspaces', 'registry.json'),
      JSON.stringify({ version: 1, tasks: [{ taskId: 'task-cherry', sourceRoot: repo.repoRoot }] }),
      'utf8',
    );
    const host = hostWith([
      delivered('task-cherry', {
        workspace: {
          path: '/tmp/ws/task-cherry',
          branch: 'stratix/task-cherry',
          baseCommit: repo.base,
          headCommit: repo.head,
          wipCommit: null,
        },
        changes: { files: [{ path: 'f.txt', added: 1, removed: 1 }], untracked: [] },
      }),
    ], { dataDir });

    const visible = await call<UnmergedData>(unmergedDeliveriesTool, host, { instance_id: 'project-a' });
    expect(visible.items).toHaveLength(0);
    expect(visible.adopted_excluded_count).toBe(1);
    expect(visible.adoption_checked_count).toBe(1);

    const withAdopted = await call<UnmergedData>(unmergedDeliveriesTool, host, {
      instance_id: 'project-a',
      include_adopted: true,
    });
    expect(withAdopted.items.map((item) => item.task_id)).toEqual(['task-cherry']);
    expect(withAdopted.items[0]?.verdict).toBe('adopted');
    expect(withAdopted.items[0]?.adoption.verdict).toBe('adopted');
    expect(withAdopted.items[0]?.adoption.signals.map((signal) => signal.kind)).toContain('patch_equivalent');
  });
});
