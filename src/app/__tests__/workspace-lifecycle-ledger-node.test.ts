/** SAC W2 交付一/交付四：落账适配的行为（账本形状、三类钩子、no-throw 纪律、有界轨迹）。 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  ledgerWorkspaceArchived,
  ledgerWorkspaceClaimed,
  ledgerWorkspaceDestroyed,
  readWorkspaceLedger,
  workspaceLedgerPath,
  WORKSPACE_LEDGER_VERSION,
} from '../services/workspace-lifecycle-ledger-node';

let dataDir: string;
let lines: string[];

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'w2-ledger-'));
  lines = [];
});

afterEach(async () => {
  await fs.rm(dataDir, { recursive: true, force: true });
});

const logger = (line: string): void => {
  lines.push(line);
};

async function readRaw(): Promise<unknown> {
  return JSON.parse(await fs.readFile(workspaceLedgerPath(dataDir), 'utf8'));
}

describe('workspace 落账适配', () => {
  it('认领建账：无记录 ⇒ 造 active 初始记录（含全部五个合同字段）', async () => {
    const created = await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_a', path: '/ws/task_a/worktree', branch: 'stratix/task_a', baseCommit: 'abc' },
      logger,
    );
    expect(created).not.toBeNull();
    expect(created).toMatchObject({
      taskId: 'task_a', path: '/ws/task_a/worktree', branch: 'stratix/task_a',
      baseCommit: 'abc', state: 'active',
    });
    expect(typeof created?.updatedAt).toBe('number');
    const raw = (await readRaw()) as { version: number; records: unknown[] };
    expect(raw.version).toBe(WORKSPACE_LEDGER_VERSION);
    expect(raw.records).toHaveLength(1);
    // 轨迹记了「认领建账」这一行。
    expect((created?.history ?? []).join('\n')).toContain('active（认领建账）');
  });

  it('返修重开：archived 记录上认领 ⇒ 合法迁移 restored，落点换成新一轮路径', async () => {
    await ledgerWorkspaceArchived(
      dataDir,
      { taskId: 'task_b', path: '/ws/task_b/worktree-r1', branch: 'stratix/task_b', baseCommit: 'head1' },
      logger,
    );
    const reopened = await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_b', path: '/ws/task_b/worktree', branch: 'stratix/task_b-r2', baseCommit: 'head1' },
      logger,
    );
    expect(reopened?.state).toBe('restored');
    expect(reopened?.path).toBe('/ws/task_b/worktree');
    expect(reopened?.branch).toBe('stratix/task_b-r2');
    expect((reopened?.history ?? []).join('\n')).toContain('restored（返修重开');
  });

  it('stale 记录上认领（上轮 active）⇒ 强制重开 active，历史留痕不静默丢', async () => {
    await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_c', path: '/ws/task_c/worktree', branch: 'stratix/task_c', baseCommit: 'abc' },
      logger,
    );
    const restarted = await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_c', path: '/ws/task_c/worktree', branch: 'stratix/task_c', baseCommit: 'def' },
      logger,
    );
    expect(restarted?.state).toBe('active');
    expect(restarted?.baseCommit).toBe('def');
    const history = (restarted?.history ?? []).join('\n');
    expect(history).toContain('强制重开');
    expect(history).toContain('active→active');
  });

  it('归档：active 记录 ⇒ archived；再销毁走 archived → destroyed 合法链', async () => {
    await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_d', path: '/ws/task_d/worktree', branch: 'stratix/task_d', baseCommit: 'abc' },
      logger,
    );
    const archived = await ledgerWorkspaceArchived(
      dataDir,
      { taskId: 'task_d', path: '/ws/task_d/worktree-r1', branch: 'stratix/task_d', baseCommit: 'abc' },
      logger,
    );
    expect(archived?.state).toBe('archived');
    expect(archived?.path).toBe('/ws/task_d/worktree-r1');
    const destroyed = await ledgerWorkspaceDestroyed(dataDir, 'task_d', logger);
    expect(destroyed?.state).toBe('destroyed');
  });

  it('存量归档补账：登记处无记录的存量工作区被归档 ⇒ 建 archived 初始记录', async () => {
    const archived = await ledgerWorkspaceArchived(
      dataDir,
      { taskId: 'task_legacy', path: '/ws/task_legacy/worktree-r1', branch: 'stratix/task_legacy', baseCommit: 'abc' },
      logger,
    );
    expect(archived?.state).toBe('archived');
    const all = await readWorkspaceLedger(dataDir);
    expect(all).toHaveLength(1);
  });

  it('销毁：无记录 ⇒ 如实不动（返回 null，不造账）；restored → destroyed 非法 ⇒ 拒绝并留日志', async () => {
    expect(await ledgerWorkspaceDestroyed(dataDir, 'task_none', logger)).toBeNull();
    expect(await readWorkspaceLedger(dataDir)).toHaveLength(0);

    await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_e', path: '/ws/task_e/worktree', branch: 'stratix/task_e', baseCommit: 'abc' },
      logger,
    );
    await ledgerWorkspaceArchived(
      dataDir,
      { taskId: 'task_e', path: '/ws/task_e/worktree-r1', branch: 'stratix/task_e', baseCommit: 'abc' },
      logger,
    );
    await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_e', path: '/ws/task_e/worktree', branch: 'stratix/task_e-r2', baseCommit: 'abc' },
      logger,
    );
    expect(await ledgerWorkspaceDestroyed(dataDir, 'task_e', logger)).toBeNull();
    // 记录如实停在 restored，没有伪造 destroyed。
    const all = await readWorkspaceLedger(dataDir);
    expect(all[0]?.state).toBe('restored');
    expect(lines.join('\n')).toContain('迁移非法');
  });

  it('no-throw 纪律：账本文件损坏 ⇒ 返回 null + 日志，绝不抛错绑架调用路径', async () => {
    await fs.mkdir(path.join(dataDir, 'workspaces'), { recursive: true });
    await fs.writeFile(workspaceLedgerPath(dataDir), '{ 这不是 JSON', 'utf8');
    expect(
      await ledgerWorkspaceClaimed(
        dataDir,
        { taskId: 'task_f', path: '/ws/task_f/worktree', branch: 'stratix/task_f', baseCommit: 'abc' },
        logger
      )
    ).toBeNull();
    expect(
      await ledgerWorkspaceArchived(
        dataDir,
        { taskId: 'task_f', path: '/ws/task_f/worktree-r1', branch: 'stratix/task_f', baseCommit: 'abc' },
        logger
      )
    ).toBeNull();
    expect(await ledgerWorkspaceDestroyed(dataDir, 'task_f', logger)).toBeNull();
    expect(lines.join('\n')).toContain('[workspace-ledger]');
    // 坏文件没有被静默覆盖成空账（诚实失败：留给人裁决）。
    await expect(fs.readFile(workspaceLedgerPath(dataDir), 'utf8')).resolves.toContain('这不是 JSON');
  });

  it('readWorkspaceLedger：缺席 = 空账本；形状非法抛错（不静默当空）', async () => {
    expect(await readWorkspaceLedger(dataDir)).toEqual([]);
    await fs.mkdir(path.join(dataDir, 'workspaces'), { recursive: true });
    await fs.writeFile(workspaceLedgerPath(dataDir), JSON.stringify({ version: 2, records: [] }), 'utf8');
    await expect(readWorkspaceLedger(dataDir)).rejects.toThrow('形状非法');
  });

  it('轨迹有界：同一任务反复强制重开 15 次，history 封顶不无限增长', async () => {
    for (let round = 0; round < 15; round++) {
      await ledgerWorkspaceClaimed(
        dataDir,
        {
          taskId: 'task_g', path: `/ws/task_g/worktree-${round}`,
          branch: `stratix/task_g-${round}`, baseCommit: `c${round}`,
        },
        logger,
      );
    }
    const all = await readWorkspaceLedger(dataDir);
    expect(all).toHaveLength(1);
    expect(all[0]?.history?.length ?? 0).toBeLessThanOrEqual(10);
  });

  it('原子写：落账后不留临时文件', async () => {
    await ledgerWorkspaceClaimed(
      dataDir,
      { taskId: 'task_h', path: '/ws/task_h/worktree', branch: 'stratix/task_h', baseCommit: 'abc' },
      logger,
    );
    const dirEntries = await fs.readdir(path.join(dataDir, 'workspaces'));
    expect(dirEntries).toEqual(['state.json']);
  });
});
