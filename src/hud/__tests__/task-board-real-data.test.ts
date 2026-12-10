/**
 * task_185 真实数据验收：真实 SQLite、git worktree、task_182 HTTP API 与看板组件。
 * 使用 node 环境让 SQL.js 走 Node/WASM 文件路径；数据库初始化后再挂 JSDOM。
 * @jest-environment node
 */

import { execFileSync } from 'child_process';
import express from 'express';
import { mkdtemp, rm, writeFile } from 'fs/promises';
import http from 'http';
import { JSDOM } from 'jsdom';
import os from 'os';
import path from 'path';

import { createTaskBoardClient } from '../../app/services/task-board-client';
import { createNodeTaskArtifactRescue } from '../../app/services/task-artifact-rescue-node';
import { createNodeTaskResultService } from '../../app/services/task-result-node';
import { createNodeTaskWorkspaceLifecycle } from '../../app/services/task-workspace-lifecycle-node';
import {
  ensureCharacterTasksTable,
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../app/services/persistence/task-record-dao';
import { createStore } from '../../core/store';
import type { CharacterTask } from '../../core/types';
import { Database } from '@/stratix-database/sqlite-adapter';
import { createTaskResultRoutes } from '../../stratix-gateway/api/routes/tasks';
import {
  mountTaskBoard,
  TASK_BOARD_TAG,
  type StratTaskBoardElement,
} from '../panels/task-board';

const temps: string[] = [];
async function temp(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix));
  temps.push(directory);
  return directory;
}
function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
}
function persisted(id: string, status: PersistedTaskRecord['status'], patch: Partial<PersistedTaskRecord> = {}): PersistedTaskRecord {
  return {
    id, characterId: 'ch_neo', prompt: `真实目标 ${id}`, status, output: '',
    createdAt: 100, startedAt: null, endedAt: null, instanceId: 'wsp_alpha', ...patch,
  };
}
function coreTask(record: PersistedTaskRecord): CharacterTask {
  return {
    id: record.id, characterId: record.characterId, prompt: record.prompt, status: record.status,
    createdAt: record.createdAt, startedAt: record.startedAt, endedAt: record.endedAt,
    output: record.output, instanceId: record.instanceId,
  };
}

function installDom(dom: JSDOM): () => void {
  const values: Record<string, unknown> = {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    customElements: dom.window.customElements,
    MouseEvent: dom.window.MouseEvent,
  };
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  return () => {
    for (const key of Object.keys(values)) {
      const descriptor = previous.get(key);
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

test('真实任务渲染四列，卡片字段与 GET /result 一致，展开可读原始输出', async () => {
  const repo = await temp('stratix-board-repo-');
  const dataDir = await temp('stratix-board-data-');
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'board@example.invalid');
  git(repo, 'config', 'user.name', 'Board Test');
  await writeFile(path.join(repo, 'tracked.txt'), 'old\n', 'utf8');
  git(repo, 'add', 'tracked.txt');
  git(repo, 'commit', '-m', 'base');

  const db = new Database(path.join(dataDir, 'tasks.sqlite'));
  await db.initialize(); // 必须先于 JSDOM：SQL.js 据此选择 Node 文件加载 WASM。
  ensureCharacterTasksTable(db);
  const lifecycle = createNodeTaskWorkspaceLifecycle({
    dataDir,
    rescueTaskArtifacts: createNodeTaskArtifactRescue({ dataDir }),
  });
  const lease = await lifecycle.prepare({ taskId: 'task_done', sourceCwd: repo, workspace: { retain: true } });
  await writeFile(path.join(lease.cwd, 'tracked.txt'), 'new\nsecond\n', 'utf8');
  await writeFile(path.join(lease.cwd, 'new.txt'), 'created\n', 'utf8');
  await lease.settle({ outcome: 'completed', sessionLog: '{"type":"completed"}\n' });
  const records = [
    persisted('task_queued', 'queued', { createdAt: 500 }),
    persisted('task_running', 'running', { createdAt: 400, startedAt: 450 }),
    persisted('task_approval', 'awaiting_approval', { createdAt: 300, startedAt: 350 }),
    persisted('task_done', 'completed', {
      createdAt: 200, startedAt: 201, endedAt: 202,
      output: 'implemented\nTests: 2 passed, 1 skipped\n',
    }),
    persisted('task_failed', 'failed', { createdAt: 100, startedAt: 101, endedAt: 102, output: '空闲超时：没有输出' }),
  ];
  records.forEach((record) => upsertTask(db, record));
  const results = createNodeTaskResultService({ db, dataDir, store: createStore() });
  const app = express();
  app.use('/api/tasks', createTaskResultRoutes(results));
  app.get('/api/storage/tasks/:id/output', (req, res) => {
    res.json({ success: true, data: { taskId: req.params.id, output: loadTaskById(db, req.params.id)?.output ?? null } });
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as { port: number };
  const client = createTaskBoardClient({ baseUrl: `http://127.0.0.1:${address.port}` });
  const dom = new JSDOM('<!doctype html><div id="host"></div>', { url: 'http://localhost' });
  const restoreDom = installDom(dom);
  let unmount: (() => void) | null = null;
  try {
    const fetched = await client.list('done');
    const done = await results.get('task_done');
    // task_267：批量视图与单条信封逐项一致 —— 唯一差别是需求全文只在单条读口带。
    expect(fetched.tasks).toHaveLength(1);
    const listed = fetched.tasks[0]!;
    expect('goalPrompt' in listed).toBe(false);
    const { goalPrompt: _listedGoalPrompt, ...listedRest } = listed;
    const { goalPrompt: _doneGoalPrompt, ...doneRest } = done!;
    expect(listedRest).toEqual(doneRest);
    // 单条信封带得出需求全文与目标标题（WorldState 快照之外也读得到）。
    expect(done!.goalPrompt).toBe(records[3]!.prompt);
    expect(typeof done!.goalTitle).toBe('string');
    expect(done!.goalTitle!.length).toBeGreaterThan(0);

    const host = dom.window.document.querySelector<HTMLElement>('#host')!;
    unmount = mountTaskBoard({
      port: client,
      dispatch: () => {},
      subscribe: (handler) => {
        handler({
          units: [], missions: [], selection: { unitIds: [], previewUnitIds: [], revision: 0 },
          characters: [{ id: 'ch_neo', name: 'Neo', persona: '', level: 1, experience: 0 }],
          notices: [], links: [], messages: [], tasks: records.map(coreTask),
          projectInstances: [{
            instanceId: 'wsp_alpha', projectId: 'spx_alpha', path: repo, title: 'Alpha',
            lastOpenedAt: 1, pinned: false, archived: false, status: 'active',
          }],
        });
        return () => {};
      },
    }, host);
    const panel = host.querySelector(TASK_BOARD_TAG) as StratTaskBoardElement;
    await panel.refresh();
    expect(panel.model.columns.queued.count).toBe(1);
    expect(panel.model.columns.running.count).toBe(2);
    expect(panel.model.columns.completed.count).toBe(1);
    expect(panel.model.columns.failed.count).toBe(1);
    const front = panel.shadowRoot?.querySelector('[data-task-card="task_done"] [data-role="card-front"]');
    // 「已完成」列默认紧凑行：正面只有状态 / 标题 / 验证 / 时间四个事实位。
    expect(panel.shadowRoot?.querySelector('[data-task-card="task_done"]')?.classList.contains('card--row')).toBe(true);
    const frontRoles = Array.from(front?.querySelectorAll('[data-role]') ?? [])
      .map((node) => node.getAttribute('data-role'))
      .sort();
    expect(frontRoles).toEqual(['goal', 'status', 'time', 'verification']);
    expect(front?.querySelector('[data-role="status"]')?.textContent).toBe('已完成');
    expect(front?.querySelector('[data-role="verification"]')?.textContent).toContain('2 passed / 0 failed · 1 skipped');
    expect(front?.querySelector('[data-role="time"]')?.textContent).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    // 两行式：验证与时间同属第二行的 meta 包裹层（正面仍是同四个事实位）。
    const verification = front?.querySelector('[data-role="verification"]');
    const time = front?.querySelector('[data-role="time"]');
    expect(verification?.parentElement).toBe(time?.parentElement);
    expect(verification?.parentElement?.classList.contains('row-meta')).toBe(true);

    const card = panel.shadowRoot?.querySelector<HTMLDetailsElement>('[data-task-card="task_done"]')!;
    card.querySelector('summary')?.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
    let detail: HTMLElement | null = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      detail = panel.shadowRoot?.querySelector<HTMLElement>('[data-task-card="task_done"] [data-role="detail"]') ?? null;
      if (detail?.querySelector('[data-role="test-output"]')) break;
    }
    expect(detail?.querySelector('[data-role="test-output"]')?.textContent).toBe(records[3]!.output);
    expect(detail?.querySelector('[data-role="diff-link"]')?.getAttribute('title')).toBe(done!.artifacts.diffPath);
    expect(detail?.querySelector('[data-role="diff-files"]')?.textContent).toContain('tracked.txt');
    expect(detail?.querySelector('[data-role="diff-files"]')?.textContent).toContain('new.txt');
    // 改动量与交付链接迁到展开后的事实段（紧凑行正面不再铺这些字段）。
    const facts = detail?.querySelector('[data-role="detail-facts"]');
    expect(facts?.querySelector('[data-role="fact-changes"]')?.textContent).toContain(`+${done!.changes.files.reduce((sum, file) => sum + (file.added ?? 0), 0)}/-${done!.changes.files.reduce((sum, file) => sum + (file.removed ?? 0), 0)}`);
    expect(facts?.querySelector('[data-role="branch-link"]')?.textContent).toBe(done!.workspace!.branch);
    expect(facts?.querySelector('[data-role="commit-link"]')?.getAttribute('title')).toBe(done!.workspace!.headCommit);
    expect(facts?.querySelector('[data-role="site-link"]')?.getAttribute('title')).toBe(done!.workspace!.path);
    // 标识段与需求全文只在详情里出现。
    expect(detail?.querySelector('[data-role="detail-identity"] [data-role="task-id"]')?.textContent).toBe('task_done');
    expect(detail?.querySelector('[data-role="prompt-text"]')?.textContent).toBe(records[3]!.prompt);
  } finally {
    unmount?.();
    restoreDom();
    dom.window.close();
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    db.close();
  }
});
