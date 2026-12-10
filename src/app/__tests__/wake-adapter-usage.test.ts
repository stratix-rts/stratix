/**
 * 文件职责：wake-adapter 班次 usage 挂接（SAC L2）的单测 ——
 *   信封 stdout ⇒ 排干后 onShiftUsage 收到一份抽取好的 UsageEvent（含 pool / model / round）；
 *   信封没带 usage ⇒ 不上报（取不到不编造）；上报口抛错只进日志不绑架 wake；
 *   usage 计量不随 STRATIX_SESSION_REUSE 开关（off 也照采）。
 * 输入：注入的假进程工厂（记录 spawn 并回可结算的句柄）+ 系统 /tmp 下的临时数据目录 + 任务夹具。
 * 输出：jest 断言。
 * 禁止事项：起真进程（工厂是假的）。
 */

import fs from 'fs';
import path from 'path';

import type { WakePlan } from '../../core/dispatch';
import type { IssuedWakeTicket } from '../../core/task';
import type { CharacterTask } from '../../core/types';
import type { UsageEvent } from '../../core/usage/usage-extract';
import type { CliProcessHandle } from '../services/cli-transport/transport';
import { createWakeAdapter } from '../services/wake-adapter';

/** 临时根落在真正的系统 `/tmp`（同 wake-adapter.test.ts：os.tmpdir() 可能被指进别的 git 工作区）。 */
const SYSTEM_TMP_ROOT = '/tmp';
const WINDOW_MS = 150;

function tempDir(): string {
  return fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-wake-usage-'));
}

function task(id: string): CharacterTask {
  return {
    id,
    characterId: 'ch_unassigned',
    prompt: `# 标题 ${id}\n\n正文`,
    status: 'running',
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    pipeline: { stage: 'running', attempts: 3 },
  } as unknown as CharacterTask;
}

const TICKET: IssuedWakeTicket = {
  id: 'wake_usage1',
  secret: 'deadbeef'.repeat(8),
  expiresAt: 9_000_000_000,
};

function plan(taskId: string, capabilityKey = 'openclaw+mini'): WakePlan {
  return {
    taskId,
    alternatives: [],
    hints: [taskId],
    worker: { id: `${capabilityKey}#0`, capabilityKey, pool: 'mini' },
    probe: false,
    requireReview: false,
    score: 1,
  };
}

/** exec 信封行（真机布局：payloads 带 {大括号} → usage 块（cost 嵌套）→ model → sessionId）。 */
function envelopeLines(sessionId = 'run_u1'): string[] {
  const doc = {
    ok: 'ok',
    status: 'ok',
    final: 'done {含大括号的文本}',
    payloads: [{ text: 'done' }],
    usage: {
      input: 1200,
      output: 340,
      cacheRead: 5600,
      cacheWrite: 700,
      totalTokens: 7840,
      cost: { input: 0.01, output: 0.02, cacheRead: 0.003, cacheWrite: 0.001, total: 0.034 },
    },
    model: 'minimax/MiniMax-M3.1-Flash',
    provider: 'minimax',
    sessionId,
  };
  return JSON.stringify(doc, null, 2).split('\n');
}

/** 可结算的假句柄（同 wake-adapter.test.ts 的形态：exit 手动结算，stdout 排队吐）。 */
interface FakeHandle extends CliProcessHandle {
  readonly exitWith: (code: number) => void;
  readonly writeOut: (line: string) => void;
}

interface SpawnRecord {
  readonly handle: FakeHandle;
}

function fakeFactory(): {
  readonly spawns: SpawnRecord[];
  readonly factory: Parameters<typeof createWakeAdapter>[0]['factory'];
} {
  const spawns: SpawnRecord[] = [];
  const factory: Parameters<typeof createWakeAdapter>[0]['factory'] = (_command, _args, _options) => {
    let exitWith!: (code: number) => void;
    const exit = new Promise<number>((resolve) => {
      exitWith = resolve;
    });
    const outLines: string[] = [];
    let exitSettled = false;
    const handle: FakeHandle = {
      stdout: (async function* () {
        while (!exitSettled || outLines.length > 0) {
          if (outLines.length === 0) {
            await new Promise((resolve) => setTimeout(resolve, 2).unref?.());
            continue;
          }
          yield outLines.shift() as string;
        }
      })(),
      stderr: (async function* () {
        // 本文件用不到 stderr。
      })(),
      exit,
      killTree: () => {
        /* 测试里不用 */
      },
      exitWith: (code) => {
        exitSettled = true;
        exitWith(code);
      },
      writeOut: (line) => outLines.push(line),
    };
    spawns.push({ handle });
    return handle;
  };
  return { spawns, factory };
}

async function untilSpawns(spawns: readonly SpawnRecord[], count: number): Promise<void> {
  const start = Date.now();
  while (spawns.length < count) {
    if (Date.now() - start > 2_000) throw new Error(`等待 spawn 超时（期望第 ${count} 次）`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(check: () => boolean, what: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 2_000) throw new Error(`等待超时：${what}`);
    await sleep(2);
  }
}

describe('班次 usage 挂接（SAC L2 · wake-adapter）', () => {
  const rigRoots: string[] = [];

  afterEach(() => {
    for (const dir of rigRoots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  function rig(patch: { readonly env?: Readonly<Record<string, string | undefined>> } = {}) {
    const dataDir = tempDir();
    rigRoots.push(dataDir);
    const { spawns, factory } = fakeFactory();
    const tasks = new Map<string, CharacterTask>([['task_u', task('task_u')]]);
    const logLines: string[] = [];
    const events: UsageEvent[] = [];
    let reportError: Error | null = null;
    const wake = createWakeAdapter({
      dataDir,
      factory,
      getTask: (taskId) => tasks.get(taskId),
      startupConfirmMs: WINDOW_MS,
      logger: (line) => logLines.push(line),
      env: patch.env ?? { STRATIX_SANDBOX_RO: '0' },
      onShiftUsage: (event) => {
        if (reportError !== null) throw reportError;
        events.push(event);
      },
    });
    return { dataDir, spawns, wake, logLines, events, setReportError: (e: Error | null) => { reportError = e; } };
  }

  test('干净退出 + 信封带 usage ⇒ 排干后上报一份事件（pool / model / round 取现场）', async () => {
    const rigU = rig();
    const pending = rigU.wake(plan('task_u'), TICKET);
    await untilSpawns(rigU.spawns, 1);
    for (const line of envelopeLines()) rigU.spawns[0].handle.writeOut(line);
    await sleep(5);
    rigU.spawns[0].handle.exitWith(0);
    await pending;
    await until(() => rigU.events.length === 1, 'usage 事件上报');
    expect(rigU.events[0]).toEqual({
      taskId: 'task_u',
      round: 3, // 任务夹具 pipeline.attempts = 3（起跑过的轮次）
      model: 'minimax/MiniMax-M3.1-Flash',
      pool: 'mini',
      inputTokens: 1200,
      cachedTokens: 5600,
      outputTokens: 340,
      at: expect.any(Number),
    });
  });

  test('stdout 没有信封（没吐 usage）⇒ 不上报（取不到不编造）', async () => {
    const rigN = rig();
    const pending = rigN.wake(plan('task_u'), TICKET);
    await untilSpawns(rigN.spawns, 1);
    rigN.spawns[0].handle.writeOut('普通文本输出，不是信封');
    await sleep(5);
    rigN.spawns[0].handle.exitWith(0);
    await pending;
    await sleep(30);
    expect(rigN.events).toHaveLength(0);
  });

  test('上报口抛错只进日志，wake 本身不受牵连', async () => {
    const rigE = rig();
    rigE.setReportError(new Error('账盘满了'));
    const pending = rigE.wake(plan('task_u'), TICKET);
    await untilSpawns(rigE.spawns, 1);
    for (const line of envelopeLines()) rigE.spawns[0].handle.writeOut(line);
    await sleep(5);
    rigE.spawns[0].handle.exitWith(0);
    await pending;
    await until(
      () => rigE.logLines.some((line) => line.includes('usage 落账上报失败') && line.includes('账盘满了')),
      '落账失败日志'
    );
    await until(() => rigE.logLines.some((line) => line.includes('已起 worker')), 'wake 正常完成');
  });

  test('STRATIX_SESSION_REUSE=0（全链路冷启动）usage 照采 —— 计量不随会话复用开关', async () => {
    const rigO = rig({ env: { STRATIX_SANDBOX_RO: '0', STRATIX_SESSION_REUSE: '0' } });
    const pending = rigO.wake(plan('task_u'), TICKET);
    await untilSpawns(rigO.spawns, 1);
    for (const line of envelopeLines()) rigO.spawns[0].handle.writeOut(line);
    await sleep(5);
    rigO.spawns[0].handle.exitWith(0);
    await pending;
    await until(() => rigO.events.length === 1, 'usage 事件上报（开关 off）');
    expect(rigO.events[0]?.inputTokens).toBe(1200);
  });

  test('异常退出（exit 3）但信封完整 ⇒ usage 照收（班次结束就记账，不看退出码）', async () => {
    const rigX = rig();
    const pending = rigX.wake(plan('task_u'), TICKET);
    await untilSpawns(rigX.spawns, 1);
    // 先等启动确认窗口过去（窗口内非 0 退出是泵的重试路，会再起一单 —— 不是这里的场景）。
    await sleep(WINDOW_MS + 80);
    for (const line of envelopeLines()) rigX.spawns[0].handle.writeOut(line);
    await sleep(5);
    rigX.spawns[0].handle.exitWith(3);
    await pending;
    await until(() => rigX.events.length === 1, 'usage 事件上报（异常退出）');
    expect(rigX.events[0]?.outputTokens).toBe(340);
  });
});
