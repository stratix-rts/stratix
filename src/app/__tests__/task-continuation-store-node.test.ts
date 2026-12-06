/**
 * 审批续段持久记录 · Node 落盘实现验收（task_249 / AGENT-AUTOLOOP P0-1）。
 *
 * 覆盖四个面：
 *   1. **原子读写**：save 落 <dataDir>/task-continuations/<taskId>.json，读回同一条；
 *      目录里不留临时文件残留（半截 JSON = "损坏记录" ⇒ 任务诚实失败，不是常态）。
 *   2. **损坏可诊断**：坏 JSON / 未知版本 / 缺字段 / 非法 kind / taskId 打架 /
 *      租约引用指向别的任务 —— 一律读成 invalid + **可读原因**，不吞掉。
 *   3. **路径安全**：taskId 带 `..` / `/` 一律拒（不能把文件写到目录外）。
 *   4. **消费语义**：remove 删掉记录；删不存在的记录不抛（收尾路径不能被清理动作打断）。
 */

import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'fs/promises';
import os from 'os';
import path from 'path';

import {
  createNodeTaskContinuationStore,
  TASK_CONTINUATION_DIRNAME,
} from '../services/persistence/task-continuation-store-node';
import {
  TASK_CONTINUATION_VERSION,
  type TaskContinuationRecord,
} from '../services/task-continuation-store';

const temps: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'stratix-continuation-store-'));
  temps.push(dir);
  return dir;
}

function record(overrides: Partial<TaskContinuationRecord> = {}): TaskContinuationRecord {
  return {
    version: TASK_CONTINUATION_VERSION,
    taskId: 'task_1',
    characterId: 'ch-1',
    kind: 'claude-code',
    sessionId: 'sess-1',
    referenceBlock: '<引用会话 摘要>',
    prompt: '重构登录模块',
    plan: '一、摸底。\n二、动手。',
    workspaceLeaseRef: {
      taskId: 'task_1',
      directory: '/tmp/wt/task_1/worktree',
      branch: 'stratix/task_1',
      baseCommit: 'abc123',
      executionEnvironment: { dataDir: '/tmp/wt/task_1/data', logDir: '/tmp/wt/task_1/logs' },
    },
    state: 'awaiting_approval',
    createdAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

test('save 原子落盘：文件落在约定目录、读回同一条、目录不留临时文件', async () => {
  const dataDir = await tempDir();
  const store = createNodeTaskContinuationStore({ dataDir });
  const original = record();

  store.save(original);

  const directory = path.join(dataDir, TASK_CONTINUATION_DIRNAME);
  const names = await readdir(directory);
  expect(names).toEqual(['task_1.json']); // 临时文件已 rename 掉，没留残留

  const raw = JSON.parse(await readFile(path.join(directory, 'task_1.json'), 'utf8')) as TaskContinuationRecord;
  expect(raw).toEqual(original);

  const entry = store.get('task_1');
  expect(entry).toEqual({ status: 'ok', taskId: 'task_1', record: original });
  expect(store.list()).toEqual([{ status: 'ok', taskId: 'task_1', record: original }]);
});

test('remove 消费记录：删掉后再读是 null；删不存在的记录不抛（收尾不能被清理打断）', async () => {
  const dataDir = await tempDir();
  const store = createNodeTaskContinuationStore({ dataDir });
  store.save(record());

  store.remove('task_1');

  expect(store.get('task_1')).toBeNull();
  expect(store.list()).toEqual([]);
  expect(() => store.remove('task_1')).not.toThrow();
  expect(() => store.remove('never-existed')).not.toThrow();
});

test('路径安全：taskId 带目录穿越 / 斜杠一律拒，目录外不落文件', async () => {
  const dataDir = await tempDir();
  const store = createNodeTaskContinuationStore({ dataDir });

  expect(() => store.save(record({ taskId: '../escape' }))).toThrow(/非法 taskId/);
  expect(() => store.save(record({ taskId: 'a/b' }))).toThrow(/非法 taskId/);
  expect(() => store.save(record({ taskId: '..' }))).toThrow(/非法 taskId/);

  // 目录外没有落任何文件（穿越没成功）。
  const parent = path.dirname(dataDir);
  const siblings = await readdir(parent);
  expect(siblings.filter((name) => name.startsWith('escape'))).toEqual([]);
});

test('损坏 JSON：读成 invalid 且带可读原因（不是"看不见的丢单"）', async () => {
  const dataDir = await tempDir();
  const store = createNodeTaskContinuationStore({ dataDir });
  const directory = path.join(dataDir, TASK_CONTINUATION_DIRNAME);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, 'task_broken.json'), '{ 这不是 JSON', 'utf8');

  const entry = store.get('task_broken');
  expect(entry?.status).toBe('invalid');
  if (entry?.status === 'invalid') {
    expect(entry.taskId).toBe('task_broken'); // 文件名兜底：坏 JSON 也知道属于哪条
    expect(entry.reason).toContain('不是合法 JSON');
  }
  const listed = store.list();
  expect(listed).toHaveLength(1);
  expect(listed[0].status).toBe('invalid');
});

test('未知版本 / 缺字段 / 非法 kind / taskId 打架 / 租约指向别的任务：一律 invalid + 可读原因', async () => {
  const dataDir = await tempDir();
  const store = createNodeTaskContinuationStore({ dataDir });
  const directory = path.join(dataDir, TASK_CONTINUATION_DIRNAME);
  await mkdir(directory, { recursive: true });

  const write = async (name: string, payload: unknown): Promise<void> => {
    await writeFile(path.join(directory, `${name}.json`), JSON.stringify(payload), 'utf8');
  };

  await write('task_version', { ...record({ taskId: 'task_version' }), version: 99 });
  await write('task_missing', { ...record({ taskId: 'task_missing' }), kind: undefined });
  await write('task_badkind', record({ taskId: 'task_badkind', kind: 'not-a-real-agent' as never }));
  await write('task_mismatch', record({ taskId: 'other-task' }));
  await write(
    'task_lease',
    record({
      taskId: 'task_lease',
      workspaceLeaseRef: {
        taskId: 'someone-else',
        directory: '/tmp/wt/x',
        branch: 'b',
        baseCommit: 'c',
        executionEnvironment: {},
      },
    })
  );

  const reasons = new Map<string, string>();
  for (const entry of store.list()) {
    expect(entry.status).toBe('invalid');
    if (entry.status === 'invalid') reasons.set(entry.taskId, entry.reason);
  }
  expect(reasons.get('task_version')).toContain('未知版本');
  expect(reasons.get('task_missing')).toContain('缺少字段：kind');
  expect(reasons.get('task_badkind')).toContain('不是合法的 agent 种类');
  expect(reasons.get('task_mismatch')).toContain('与文件名不一致');
  expect(reasons.get('task_lease')).toContain('workspaceLeaseRef 的 taskId 与记录不一致');
});

test('合法记录（含合法 custom agent 种类）读回是 ok', async () => {
  const dataDir = await tempDir();
  const store = createNodeTaskContinuationStore({ dataDir });
  const custom = record({
    taskId: 'task_custom',
    kind: 'custom:my-agent',
    workspaceLeaseRef: {
      taskId: 'task_custom',
      directory: '/tmp/wt/task_custom/worktree',
      branch: 'stratix/task_custom',
      baseCommit: 'abc123',
      executionEnvironment: {},
    },
  });

  store.save(custom);

  const entry = store.get('task_custom');
  expect(entry?.status).toBe('ok');
  if (entry?.status === 'ok') expect(entry.record.kind).toBe('custom:my-agent');
});
