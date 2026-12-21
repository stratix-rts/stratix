/**
 * 文件职责：**未裁决合同提问 · 读口四态**（@since task_1797841297758_5）——
 *   worker 在执行中问「合同漏了」的盘面通道（工作区 `.stratix-scratch/contract-question.json`）
 *   必须能被派单方**实时看见**：`stratix_task_status` 的 `pending_questions` 恒有键（空数组兜底）、
 *   结果信封 `pendingQuestions` 与它**同源同形**（同一读口同一现场）。
 *
 * 四态（读口不炸原则 —— 一切异常折叠成空数组 + warning，查询本身绝不炸）：
 *   ① 好提问在场 ⇒ status 与信封都带出提问（asked_at/askedAt = 文件 mtime 毫秒）；
 *   ② 裁决后（改名 `.answered` 归档）⇒ 两侧空数组（键恒在）；
 *   ③ 无文件 / registry 缺失 / 工作区已回收 ⇒ 空数组（键恒在，无 warning）；
 *   ④ 坏文件（非 JSON / task_id 不匹配 / 超限）⇒ status 空数组 + 一行 warning；
 *      信封侧只空数组（warning 细目只走 status 工具，信封不带）。
 *
 * 夹具：真 reader（createPendingContractQuestionReader，生产同款）+ 真 SQLite + 真
 *   task-result 投影（taskStatusTool 真链路；status 的 data 恒有 pending_questions 键）。
 *   任务行手工 upsert（queue/运行环不参与）—— 钉的是读口与投影，不是派单链。
 *
 * 禁止事项：不调真 CLI、不碰运行实例、不 mock 数据库；读口与投影**零写盘**（场景①顺带钉住：
 *   读前读后盘面指纹逐字不变）。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  CONTRACT_QUESTION_ARCHIVED_FILE,
  CONTRACT_QUESTION_FILE,
} from '../../../../app/services/dispatch-contract-question';
import {
  createPendingContractQuestionReader,
} from '../../../../app/services/dispatch-contract-question-node';
import { ensureGameSaveTables, type SqliteDatabaseLike } from '../../../../app/services/persistence/game-save-dao';
import {
  ensureCharacterTasksTable,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../../app/services/persistence/task-record-dao';
import { createNodeTaskResultService } from '../../../../app/services/task-result-node';
import { createStore, type CoreStore } from '../../../../core/store';
import { destroyDatabase, getDatabase, initializeDatabase } from '../../../../stratix-database';

import { createCoreMcpHost } from '../../context';
import type { McpHost } from '../../types';
import { taskStatusTool } from '../task';

const T0 = Date.now();
const SYSTEM_TMP_ROOT = '/tmp';
const TASK_ID = 'task_pending_questions_probe';
const SCRATCH_DIR = '.stratix-scratch';

interface ToolEnvelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message?: string };
}

interface PendingQuestionView {
  readonly question: string;
  readonly blocking: boolean;
  readonly asked_at: number | null;
  readonly requested_paths: readonly string[];
  readonly assumption?: string;
}

/** 工具 handler 的回执（envelope）；工具抛错时由调用方兜住。 */
async function callStatus(host: McpHost, args: Record<string, unknown>): Promise<ToolEnvelope> {
  try {
    const result = (await taskStatusTool.handler(args, host)) as {
      structuredContent?: ToolEnvelope;
    };
    return result.structuredContent ?? { ok: false };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'unknown';
    return { ok: false, error: { code } };
  }
}

/** worker 写提问文件的现场（mkdirp + 写 JSON）—— 与 DSH 落盘同形状。 */
function writeQuestion(workspaceDir: string, payload: unknown): void {
  fs.mkdirSync(path.join(workspaceDir, SCRATCH_DIR), { recursive: true });
  fs.writeFileSync(
    path.join(workspaceDir, SCRATCH_DIR, CONTRACT_QUESTION_FILE),
    JSON.stringify(payload, null, 2),
    'utf8',
  );
}

/** 读前的盘面指纹（registry + 工作区目录递归）—— 只读面不许写盘的钉子。 */
function snapshotTree(rootPath: string): string[] {
  const lines: string[] = [];
  const walk = (dir: string): void => {
    if (!fs.existsSync(dir)) return;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        lines.push(`${full}/`);
        walk(full);
      } else {
        lines.push(`${full}:${fs.statSync(full).size}`);
      }
    }
  };
  walk(rootPath);
  return lines.sort();
}

/**
 * 本读口**守护的面**的指纹：registry.json + 工作区目录（提问文件就在这里）。
 * why 不指纹整个 dataDir：结果信封 get() 自带 envelope-read.json 读数标记（既有旁路，
 *   每读一次计数 +1）—— 那不是本读口的写面；「只读面不留痕」钉的是提问文件与登记处。
 */
describe('stratix_task_status / 结果信封 · pendingQuestions 四态（task_1797841297758_5）', () => {
  let root: string;
  let dataDir: string;
  let workspaceDir: string;

  /**
   * 本读口**守护的面**的指纹：registry.json + 工作区目录（提问文件就在这里）。
   * why 不指纹整个 dataDir：结果信封 get() 自带 envelope-read.json 读数标记（既有旁路，
   *   每读一次计数 +1）—— 那不是本读口的写面；「只读面不留痕」钉的是提问文件与登记处。
   */
  function snapshotGuardedFaces(): string[] {
    return [
      ...snapshotTree(path.join(dataDir, 'task-workspaces')),
      ...snapshotTree(workspaceDir),
    ];
  }

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-pending-questions-'));
    dataDir = path.join(root, 'data');
    workspaceDir = path.join(root, 'ws');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'task-workspaces'), { recursive: true });
    await initializeDatabase({ dataDir: root });
    ensureGameSaveTables(getDatabase().getDatabase());
    ensureCharacterTasksTable(getDatabase().getDatabase());
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const dbHandle = (): SqliteDatabaseLike =>
    getDatabase().getDatabase() as unknown as SqliteDatabaseLike;

  /** 真库行（completed 终态 ⇒ task-result 投影可用）；工作区登记与提问文件是本文件自管的面。 */
  function upsertProbeTask(id: string): void {
    const row: PersistedTaskRecord = {
      id,
      characterId: 'ch_probe',
      prompt: '合同提问读口探针',
      status: 'completed',
      output: '探针任务，无实际交付',
      createdAt: T0 + 1_000,
      startedAt: T0 + 2_000,
      endedAt: T0 + 3_000,
    };
    upsertTask(dbHandle(), row);
  }

  /** 真 reader（生产同款）+ 真 host（status 工具真链路）。 */
  function makeHost(store: CoreStore): McpHost {
    return createCoreMcpHost({
      store,
      taskResults: createNodeTaskResultService({ db: dbHandle(), dataDir, store }),
      pendingContractQuestions: createPendingContractQuestionReader({ dataDir }),
    });
  }

  /** 信封读口（task-result 投影真链路 —— 与 status 工具同源同现场）。 */
  async function readEnvelope(taskId: string): Promise<Record<string, unknown>> {
    const service = createNodeTaskResultService({
      db: dbHandle(),
      dataDir,
      store: createStore(),
    });
    const envelope = await service.get(taskId);
    expect(envelope).not.toBeNull();
    return envelope as unknown as Record<string, unknown>;
  }

  /** registry.json 直写（生产形状 {version:1, tasks:[…]}；只填 reader/投影实际读的键）。 */
  function writeRegistryEntry(id: string, directory: string, state: string): void {
    const registryPath = path.join(dataDir, 'task-workspaces', 'registry.json');
    fs.mkdirSync(path.dirname(registryPath), { recursive: true });
    const previous = fs.existsSync(registryPath)
      ? (JSON.parse(fs.readFileSync(registryPath, 'utf8')) as {
          version?: number;
          tasks: Array<Record<string, unknown> & { taskId?: string }>;
        })
      : { version: 1, tasks: [] as Array<Record<string, unknown> & { taskId?: string }> };
    previous.tasks = previous.tasks.filter((item) => item.taskId !== id);
    previous.tasks.push({
      taskId: id,
      sourceRoot: root,
      directory,
      branch: `stratix/${id}`,
      baseRef: 'HEAD',
      baseCommit: 'f'.repeat(40),
      retainRequested: true,
      state,
      createdAt: new Date(T0).toISOString(),
    });
    fs.writeFileSync(registryPath, JSON.stringify(previous, null, 2), 'utf8');
  }

  async function statusData(host: McpHost, taskId: string): Promise<Record<string, unknown>> {
    const envelope = await callStatus(host, { task_id: taskId });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toBeDefined();
    return envelope.data as Record<string, unknown>;
  }

  it('① 好提问在场 ⇒ status 与信封都带出提问（asked_at = mtime 毫秒；零写盘）', async () => {
    upsertProbeTask(TASK_ID);
    writeRegistryEntry(TASK_ID, workspaceDir, 'active');
    writeQuestion(workspaceDir, {
      task_id: TASK_ID,
      question: '合同 allowed_paths 漏列了 scripts/tool.py，我需要写它才能完成验证命令',
      blocking: true,
      requested_paths: ['scripts/tool.py'],
      assumption: '若被拒，脚本逻辑内联进 npm test 已覆盖的文件。',
    });
    const before = snapshotGuardedFaces();
    const host = makeHost(createStore());
    const data = await statusData(host, TASK_ID);

    const questions = data.pending_questions as PendingQuestionView[];
    expect(Array.isArray(data.pending_questions)).toBe(true);
    expect(questions).toHaveLength(1);
    expect(questions[0].question).toContain('scripts/tool.py');
    expect(questions[0].blocking).toBe(true);
    expect(typeof questions[0].asked_at).toBe('number');
    expect(questions[0].requested_paths).toEqual(['scripts/tool.py']);
    expect(questions[0].assumption).toContain('内联');
    expect(data.pending_questions_warning).toBeUndefined();

    const envelope = await readEnvelope(TASK_ID);
    const envelopeQuestions = envelope.pendingQuestions as Array<Record<string, unknown>>;
    expect(Array.isArray(envelope.pendingQuestions)).toBe(true);
    expect(envelopeQuestions).toHaveLength(1);
    // 信封与 status 同源同形（同一现场）—— 驼峰 vs 蛇形是唯一差异。
    expect(envelopeQuestions[0]).toEqual({
      question: questions[0].question,
      blocking: questions[0].blocking,
      askedAt: questions[0].asked_at,
      requestedPaths: questions[0].requested_paths,
      assumption: questions[0].assumption,
    });

    // 只读面不留痕：读前读后盘面指纹逐字不变（读一次 status 不该在盘上多出东西）。
    expect(snapshotGuardedFaces()).toEqual(before);
  });

  it('② 裁决后（改名 .answered 归档）⇒ 两侧空数组，键恒在', async () => {
    fs.renameSync(
      path.join(workspaceDir, SCRATCH_DIR, CONTRACT_QUESTION_FILE),
      path.join(workspaceDir, SCRATCH_DIR, CONTRACT_QUESTION_ARCHIVED_FILE),
    );
    const afterRename = snapshotGuardedFaces();
    const host = makeHost(createStore());
    const data = await statusData(host, TASK_ID);
    expect(Array.isArray(data.pending_questions)).toBe(true);
    expect(data.pending_questions).toEqual([]);
    expect(data.pending_questions_warning).toBeUndefined();
    const envelope = await readEnvelope(TASK_ID);
    expect(Array.isArray(envelope.pendingQuestions)).toBe(true);
    expect(envelope.pendingQuestions).toEqual([]);
    expect(snapshotGuardedFaces()).toEqual(afterRename);
  });

  it('③ 无文件 / registry 缺失 / 工作区已回收 ⇒ 空数组（键恒在，无 warning）', async () => {
    const host = makeHost(createStore());

    // ③a 工作区登记在、提问文件不在（常态：worker 没问过）。
    let data = await statusData(host, TASK_ID);
    expect(Array.isArray(data.pending_questions)).toBe(true);
    expect(data.pending_questions).toEqual([]);
    expect(data.pending_questions_warning).toBeUndefined();

    // ③b registry.json 整个不在（回收面已清理）⇒ reader 返回 null ⇒ 工具按空数组兜底。
    fs.rmSync(path.join(dataDir, 'task-workspaces', 'registry.json'));
    data = await statusData(host, TASK_ID);
    expect(Array.isArray(data.pending_questions)).toBe(true);
    expect((data.pending_questions as unknown[]).length).toBe(0);
    expect(data.pending_questions_warning).toBeUndefined();

    // ③c entry state=recycled ⇒ 空数组（工作区已回收 ⇒ 必然无未决提问）。
    writeRegistryEntry(TASK_ID, workspaceDir, 'recycled');
    data = await statusData(host, TASK_ID);
    expect(Array.isArray(data.pending_questions)).toBe(true);
    expect((data.pending_questions as unknown[]).length).toBe(0);
    expect(data.pending_questions_warning).toBeUndefined();
  });

  it('④ 坏文件 ⇒ status 空数组 + 一行 warning；信封侧只空数组（warning 不进信封）', async () => {
    // ④a 非 JSON（registry 回到 active —— 回收态会短路，读不到坏文件）。
    writeRegistryEntry(TASK_ID, workspaceDir, 'active');
    fs.mkdirSync(path.join(workspaceDir, SCRATCH_DIR), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, SCRATCH_DIR, CONTRACT_QUESTION_FILE),
      'not json at all {{{',
      'utf8',
    );
    const host = makeHost(createStore());
    let data = await statusData(host, TASK_ID);
    expect(Array.isArray(data.pending_questions)).toBe(true);
    expect((data.pending_questions as unknown[]).length).toBe(0);
    expect(typeof data.pending_questions_warning).toBe('string');
    expect(String(data.pending_questions_warning)).toContain(TASK_ID);
    let envelope = await readEnvelope(TASK_ID);
    expect(Array.isArray(envelope.pendingQuestions)).toBe(true);
    expect((envelope.pendingQuestions as unknown[]).length).toBe(0);
    expect(envelope).not.toHaveProperty('pendingQuestionsWarning');

    // ④b task_id 不匹配（别的任务的号）⇒ 拒收（不回显内容）⇒ 空数组 + warning。
    writeQuestion(workspaceDir, {
      task_id: 'task_someone_else',
      question: '别家任务的问题文件放到本工作区',
      blocking: false,
      requested_paths: [],
    });
    data = await statusData(host, TASK_ID);
    expect((data.pending_questions as unknown[]).length).toBe(0);
    expect(typeof data.pending_questions_warning).toBe('string');
    expect(String(data.pending_questions_warning)).toContain(TASK_ID);

    // ④c 超限（>64KB）⇒ 空数组 + warning。
    fs.writeFileSync(
      path.join(workspaceDir, SCRATCH_DIR, CONTRACT_QUESTION_FILE),
      'x'.repeat(70_000),
      'utf8',
    );
    data = await statusData(host, TASK_ID);
    expect((data.pending_questions as unknown[]).length).toBe(0);
    expect(typeof data.pending_questions_warning).toBe('string');
  });

  it('⑤ 信封读口对「无提问」也**恒写键**（键不缺席，消费方不用判 undefined）', async () => {
    // 沿用场景④的现场：registry 指回 recycled —— 信封仍带空数组键。
    writeRegistryEntry(TASK_ID, workspaceDir, 'recycled');
    const envelope = await readEnvelope(TASK_ID);
    expect(envelope).toHaveProperty('pendingQuestions');
    expect(Array.isArray(envelope.pendingQuestions)).toBe(true);
    expect((envelope.pendingQuestions as unknown[]).length).toBe(0);
  });
});
