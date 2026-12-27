/**
 * 开机对账落账带 reconciled_after_restart 标记（task_1797093090600_11 · S1）。
 *
 * 覆盖五条：
 *   1. 对账把 running 行落 failed ⇒ 失败分类码 = reconciled_after_restart（**分类码，不是相位词**）；
 *   2. 现场保存把 notice 追加在末尾 ⇒ 头部前缀仍在 ⇒ 分类码仍是 reconciled_after_restart；
 *   3. 幂等复跑不改写终态（output / endedAt 都不动）；
 *   4. 人工停止的「已中断：」⇒ 仍是 aborted（防回归钉子）；
 *   5. 中断时刻（endedAt）非空且早于对账完成时刻，且结果信封把 failureCode 与 endedAt 一起带出。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { taskFailureCode } from '@stratix-rts/task-engine';

import { Database } from '@/stratix-database/sqlite-adapter';

import { createStore } from '../../../core/store';
import type { TaskArtifactRescue } from '../../services/task-artifact-rescue';
import {
  ORPHAN_TASK_INTERRUPT_REASON,
  reconcileOrphanedTasks,
} from '../../services/persistence/instance-loader-node';
import {
  ensureCharacterTasksTable,
  loadRecentTasks,
  upsertTask,
  type PersistedTaskRecord,
} from '../../services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../../services/task-result-node';

/** 对账时刻（注入固定值）：远早于真实的「对账完成时刻」，便于断言时序。 */
const RECONCILED_AT = 1_700_000_100_000;

function task(patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id: 'task-running',
    characterId: 'ch-1',
    prompt: '修改工作区',
    status: 'running',
    output: '',
    createdAt: 1_700_000_000_000,
    startedAt: 1_700_000_000_100,
    endedAt: null,
    ...patch,
  };
}

describe('开机对账落账带 reconciled_after_restart 标记（S1）', () => {
  let root: string;
  let db: Database;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-restart-interrupted-'));
    db = new Database(path.join(root, 'recovery.sqlite'));
    await db.initialize();
    ensureCharacterTasksTable(db);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  test('对账把 running 行落 failed：分类码 = reconciled_after_restart，中断时刻非空且早于对账完成时刻', async () => {
    upsertTask(db, task());

    const result = await reconcileOrphanedTasks(db, { now: () => RECONCILED_AT });

    expect(result.reconciled).toBe(1);
    const record = loadRecentTasks(db, 'ch-1')[0];
    // 相位词没变：仍是既有 failed（不新增状态词）。
    expect(record?.status).toBe('failed');
    expect(record?.output).toContain(ORPHAN_TASK_INTERRUPT_REASON);
    expect(record?.output.startsWith('重启对账判死：')).toBe(true);
    // 失败分类码（不是相位）：下游据此把「重启中断」与「其它失败」分流。
    expect(taskFailureCode({ status: 'failed', output: record?.output ?? '' }))
      .toBe('reconciled_after_restart');
    // 中断时刻：非空，且早于对账完成时刻。
    expect(record?.endedAt).toBe(RECONCILED_AT);
    expect(record?.endedAt).not.toBeNull();
    expect(record!.endedAt!).toBeLessThan(Date.now());
  });

  test('现场保存把 notice 追加在末尾：前缀仍在头部 ⇒ 分类码仍是 reconciled_after_restart', async () => {
    upsertTask(db, task());
    const cwd = path.join(root, 'repo');
    fs.mkdirSync(cwd);
    const rescue = jest.fn<ReturnType<TaskArtifactRescue>, Parameters<TaskArtifactRescue>>(
      async () => ({ directory: path.join(root, 'artifacts', 'task-running'), changes: 2 })
    );

    await reconcileOrphanedTasks(db, {
      now: () => RECONCILED_AT,
      resolveCwd: () => cwd,
      rescueTaskArtifacts: rescue,
    });

    expect(rescue).toHaveBeenCalledTimes(1);
    const record = loadRecentTasks(db, 'ch-1')[0];
    // 追加在尾部（既有 appendTaskArtifactNotice 口径：原失败文本一个字不改）。
    expect(record?.output.startsWith('重启对账判死：')).toBe(true);
    expect(record?.output).toContain(`工作区 ${cwd} 有 2 处未提交改动`);
    // 头部前缀没被破坏 ⇒ 分类码不变。
    expect(taskFailureCode({ status: 'failed', output: record?.output ?? '' }))
      .toBe('reconciled_after_restart');
    expect(record?.endedAt).toBe(RECONCILED_AT);
  });

  test('幂等复跑不再改写终态：output 与 endedAt 都保持对账落下的那一版', async () => {
    upsertTask(db, task());

    await reconcileOrphanedTasks(db, { now: () => RECONCILED_AT });
    const first = loadRecentTasks(db, 'ch-1')[0];

    // 复跑：库里已无 running 行 ⇒ 空转，终态一个字都不改。
    const second = await reconcileOrphanedTasks(db, { now: () => RECONCILED_AT + 5_000 });
    expect(second.reconciled).toBe(0);
    expect(second.taskIds).toEqual([]);

    const after = loadRecentTasks(db, 'ch-1')[0];
    expect(after?.status).toBe('failed');
    expect(after?.output).toBe(first?.output);
    expect(after?.endedAt).toBe(first?.endedAt);
    expect(after?.endedAt).toBe(RECONCILED_AT);
  });

  test('防回归钉子：人工停止的「已中断：」仍是 aborted，不被重启中断的前缀抢走', async () => {
    // 人工停止是既有口径（task-service 的 stopTask 路径），本单不动。
    upsertTask(db, task({
      id: 'task-stopped',
      status: 'failed',
      output: '已中断：任务已被受控停止（调用被取消，已终止进程）',
      endedAt: RECONCILED_AT,
    }));

    const record = loadRecentTasks(db, 'ch-1')[0];
    expect(taskFailureCode({ status: 'failed', output: record?.output ?? '' })).toBe('aborted');

    // 再跑一次对账：终态行一个不碰（不把它改写成重启中断）。
    const result = await reconcileOrphanedTasks(db, { now: () => RECONCILED_AT });
    expect(result.reconciled).toBe(0);
    expect(loadRecentTasks(db, 'ch-1')[0]?.output).toContain('已中断：');
  });

  test('结果信封把 failureCode 与 endedAt 一起带出（读口现成 ⇒ 零改动，只钉住行为）', async () => {
    upsertTask(db, task());
    await reconcileOrphanedTasks(db, { now: () => RECONCILED_AT });

    const service = createNodeTaskResultService({ db, dataDir: root, store: createStore() });
    const envelope = await service.get('task-running');

    expect(envelope).toMatchObject({
      taskId: 'task-running',
      status: 'failed',
      failureCode: 'reconciled_after_restart',
      endedAt: RECONCILED_AT,
    });
    // 信封里的 endedAt 非空且早于对账完成时刻。
    expect(envelope?.endedAt).not.toBeNull();
    expect(envelope!.endedAt!).toBeLessThan(Date.now());
  });
});
