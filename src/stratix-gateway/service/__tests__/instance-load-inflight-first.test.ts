/**
 * 文件职责：副本装载「在办优先 + 历史公平」（task_1796769725970_1）的 **service 接线**单测 ——
 *   补齐上一单（task_1796767995938_7）真机验收没走通的那一段（真实重启路径）：
 *   名册 12 个角色、各有 20 条终态任务，给**名册最后一个角色**种一条在档的 queued 行 ⇒
 *   `project.enter` 把它装载进世界态（旧装载下前 5 个角色就占满 MAX_TASKS，它一条都进不来）
 *   ⇒ `requeueOnBoot` 交还任务泵 ⇒ 执行一次、库行 queued → completed、
 *   journal 式 logger 出现「开机重新入队 1 条排队任务」。
 * 夹具：抄 boot-requeue-on-boot.test.ts（真 SQLite + 真 world-snapshot.json + 真 bootStratixService
 *   + 真 storage + 只记 prompt 的假 transport；不 mock 库 / boot / storage，不调真 CLI）。
 */

import * as fs from 'fs';
import * as path from 'path';

import type { TransportEvent } from '../../../app/services/cli-transport/transport';
import {
  ensureGameSaveTables,
  type SqliteDatabaseLike,
} from '../../../app/services/persistence/game-save-dao';
import { createInMemoryInstanceRegistry } from '../../../app/services/persistence/instance-loader';
import {
  loadTaskById,
  upsertTask,
  type PersistedTaskRecord,
} from '../../../app/services/persistence/task-record-dao';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore, type CoreStore } from '../../../core/store';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';

import { destroyDatabase, getDatabase } from '../../../stratix-database';

import { bootStratixService } from '../boot';
import { createServiceStorage, type ServiceStorage } from '../storage';

// ============================================================================
// 夹具
// ============================================================================

const T0 = 1_700_000_000_000;

/** 临时根落在真正的系统 `/tmp`，不用 `os.tmpdir()`（理由见 default-sandbox-boot.test.ts 的 task_243 R5 注）。 */
const SYSTEM_TMP_ROOT = '/tmp';

/** 名册规模（照真机：名册前 5 个角色各 20 条就把 MAX_TASKS = 100 占满）。 */
const ROSTER_SIZE = 12;
/** 每个角色的终态任务条数（= 缺省历史窗口）。 */
const TERMINAL_PER_CHARACTER = 20;

const pad = (n: number): string => String(n).padStart(2, '0');
const charId = (n: number): string => `ch-${pad(n)}`;

const noopLogger = (): void => { /* 测试里不往控制台喷 */ };

/** 一条任务行（character_tasks 表 —— service 专用拓扑里真实有写入的那张表）。 */
function taskRow(patch: Partial<PersistedTaskRecord> & { id: string }): PersistedTaskRecord {
  return {
    characterId: 'ch-a',
    prompt: '把基地东侧的补给线修好',
    status: 'completed',
    output: '补给线已修复。',
    createdAt: T0 + 1_000,
    startedAt: T0 + 2_000,
    endedAt: T0 + 60_000,
    ...patch,
  };
}

/** 轮询等异步链路落地（执行环 fire-and-forget；`project.enter` 是异步链）。 */
async function waitFor(check: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待条件超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 假 transport 工厂：只记每次 spawn 的 prompt，立刻正常收尾（不调真 CLI）。 */
function makeRecordingTransport(): { createTransport: TaskTransportFactory; prompts: string[] } {
  const prompts: string[] = [];
  const createTransport: TaskTransportFactory = () => ({
    spawn: (prompt: string): AsyncIterable<TransportEvent> => {
      prompts.push(prompt);
      return {
        [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
          yield { type: 'message', text: 'ok' };
          yield { type: 'done', exitCode: 0, text: 'ok', sessionId: null };
        },
      };
    },
  });
  return { createTransport, prompts };
}

/** 「claude-code 已装」的检出记录（生产由开机探测写入；这里显式写，走真实写入口）。 */
const CLAUDE_DETECTED = {
  kind: 'claude-code' as const,
  tier: 'T1' as const,
  installed: true,
  status: 'installed' as const,
  version: null,
  path: null,
};

// ============================================================================
// 真实重启路径：开机（大厅态）→ 进副本装载 → 交还任务泵
// ============================================================================

describe('service 副本装载：名册最后一个角色的 queued 任务也装得进世界态（task_1796769725970_1）', () => {
  let root: string;
  let storage: ServiceStorage;
  let snapshotPath: string;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-load-inflight-'));
    // 真存储件（开库 + 任务相位落库）—— 与生产入口 gateway/index.ts 同一口径：任务收尾真的写库。
    storage = await createServiceStorage({ dataDir: root, logger: noopLogger });
    ensureGameSaveTables(getDatabase().getDatabase());
    // 快照档：12 个角色（角色跨重启只认这份档）⇒ 「在档」的那条 queued 行归名册最后一位。
    snapshotPath = path.join(root, 'world-snapshot.json');
    fs.writeFileSync(
      snapshotPath,
      JSON.stringify({
        version: 1,
        savedAt: T0,
        missions: [],
        characters: Array.from({ length: ROSTER_SIZE }, (_, index) => ({
          id: charId(index + 1),
          name: `角色${index + 1}`,
          agentKind: 'claude-code',
          persona: '干活的',
          level: 2,
          exp: 30,
          appearanceJson: null,
          bodyType: null,
          skinId: 'skin-default',
          externalSessionId: null,
          contextEnabled: true,
          createdAt: T0,
        })),
      }),
      'utf8'
    );
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  afterEach(() => {
    resetBus();
  });

  const dbHandle = (): SqliteDatabaseLike =>
    getDatabase().getDatabase() as unknown as SqliteDatabaseLike;

  function boot(
    store: CoreStore,
    createTransport: TaskTransportFactory,
    logger: (line: string) => void = noopLogger,
  ): ReturnType<typeof bootStratixService> {
    return bootStratixService({
      store,
      db: getDatabase().getDatabase(),
      storage,
      snapshotPath,
      dataDir: root,
      detectAgents: false,
      logger,
      instanceRegistry: createInMemoryInstanceRegistry([
        {
          instanceId: DEFAULT_INSTANCE_ID,
          projectId: 'spx_sandbox',
          path: root,
          title: '默认沙盒',
          lastOpenedAt: T0,
          pinned: false,
          archived: false,
          status: 'idle',
          sandbox: true,
        },
      ]),
      createTransport,
    });
  }

  test('名册第 12 位角色的在档 queued 行：project.enter 之后被执行一次，库行 queued → completed，journal 出现「开机重新入队 1 条排队任务」', async () => {
    const db = dbHandle();
    // 照真机形状：每个角色 20 条已收尾的历史（12 × 20 = 240 条，名额只有 100）。
    for (let n = 1; n <= ROSTER_SIZE; n += 1) {
      for (let k = 0; k < TERMINAL_PER_CHARACTER; k += 1) {
        const createdAt = T0 + n * 1000 + k;
        upsertTask(
          db,
          taskRow({
            id: `task-hist-${pad(n)}-${pad(k)}`,
            characterId: charId(n),
            prompt: `历史任务 ${n}-${k}`,
            createdAt,
            startedAt: createdAt + 1,
            endedAt: createdAt + 2,
          }),
        );
      }
    }
    const TAIL_TASK_ID = 'task-tail-queued';
    upsertTask(
      db,
      taskRow({
        id: TAIL_TASK_ID,
        characterId: charId(ROSTER_SIZE),
        prompt: '名册最后一位排在队列里的活',
        status: 'queued',
        output: '',
        createdAt: T0 + 999_000,
        startedAt: null,
        endedAt: null,
      }),
    );

    const store = createStore();
    store.setDetectedAgents([CLAUDE_DETECTED]);
    const transport = makeRecordingTransport();
    const lines: string[] = [];
    const booted = boot(store, transport.createTransport, (line) => lines.push(line));
    const statusOf = (taskId: string): string | undefined =>
      store.getState().tasks?.find((task) => task.id === taskId)?.status;

    try {
      // 开机是大厅态：任务不进内存态，这一拍没有东西可交还。
      expect(statusOf(TAIL_TASK_ID)).toBeUndefined();
      expect(transport.prompts).toHaveLength(0);
      expect(lines.some((line) => line.includes('开机重新入队'))).toBe(false);

      emitCommand({ type: 'project.enter', instanceId: DEFAULT_INSTANCE_ID });
      await waitFor(() => store.getState().activeInstanceId === DEFAULT_INSTANCE_ID, '进入默认沙盒');

      // 装载：名册 12 个角色每个都有任务进了世界态（旧装载只有前 5 个角色有）。
      const loaded = store.getState().tasks ?? [];
      for (let n = 1; n <= ROSTER_SIZE; n += 1) {
        expect(loaded.some((task) => task.characterId === charId(n))).toBe(true);
      }

      // 交还任务泵 ⇒ 执行一次、正常收尾、相位落库。
      await waitFor(() => statusOf(TAIL_TASK_ID) === 'completed', '名册最后一位的 queued 任务收尾');
      await new Promise((resolve) => setImmediate(resolve));
      expect(transport.prompts).toHaveLength(1);
      expect(transport.prompts[0]).toContain('名册最后一位排在队列里的活');
      expect(loadTaskById(db, TAIL_TASK_ID)?.status).toBe('completed');

      // 审计：经 service 的 logger 出来的恰好一行，只出现任务 id。
      expect(lines.filter((line) => line.includes('开机重新入队'))).toEqual([
        `[task-service] 开机重新入队 1 条排队任务：${TAIL_TASK_ID}`,
      ]);
    } finally {
      booted.stop();
    }
  });
});
