/**
 * 集成测试：追加指令审计的 Node 落盘（app/services/persistence/task-steer-audit-node.ts）。
 * 姿势照缺口账本（gap-ledger-node.test.ts）：假数据目录 + 真文件读回。
 * 覆盖两个面：
 *   1. 落盘件本身：一条 entry 一行 JSON，字段齐（who / instruction / at / mode）；
 *   2. 端到端：steer 受理后磁盘上能读回完整 entry —— resume 与 restart 各一条。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import type { AgentKind, CharacterView, DetectedAgent } from '../../../core/types';
import type { SpawnOptions, TransportEvent } from '../../services/cli-transport/transport';
import {
  createNodeTaskSteerAudit,
  TASK_STEER_AUDIT_FILE_NAME,
} from '../../services/persistence/task-steer-audit-node';
import { createTaskService, type TaskTransportFactory } from '../../services/task-service';

const character: CharacterView = {
  id: 'ch-1',
  name: '阿尔法',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

const detectedClaude: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/local/bin/claude',
};

function makeDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** 等微任务跑几拍（fire-and-forget 的执行环只能靠微任务推进）。 */
async function flush(times = 24): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}

let idSeq = 0;
const stops: Array<() => void> = [];

beforeEach(() => {
  idSeq = 0;
  resetBus();
  stops.length = 0;
});

afterEach(() => {
  stops.forEach((stop) => stop());
});

describe('追加指令审计 Node 落盘', () => {
  it('一条 entry 一行 JSON，字段齐（who / instruction / at / mode）', () => {
    const dir = makeDir('task-steer-audit-node-');
    try {
      const audit = createNodeTaskSteerAudit({ dataDir: dir });
      audit.append({
        taskId: 'task_1',
        characterId: 'ch-1',
        who: 'xunji',
        instruction: '改成往东',
        at: 1_700_000_000_000,
        mode: 'resume',
      });

      const file = audit.filePathOf('task_1');
      expect(file).toBe(path.join(dir, 'task-artifacts', 'task_1', TASK_STEER_AUDIT_FILE_NAME));
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0);
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]!)).toEqual({
        taskId: 'task_1',
        characterId: 'ch-1',
        who: 'xunji',
        instruction: '改成往东',
        at: 1_700_000_000_000,
        mode: 'resume',
      });
      expect(audit.lastWriteError()).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('只追加：同一任务两条（resume + restart）⇒ 磁盘两行；不同任务各写各的文件', () => {
    const dir = makeDir('task-steer-audit-node-');
    try {
      const audit = createNodeTaskSteerAudit({ dataDir: dir });
      audit.append({ taskId: 'task_1', characterId: 'ch-1', who: 'xunji', instruction: '第一条', at: 1, mode: 'resume' });
      audit.append({ taskId: 'task_1', characterId: 'ch-1', who: 'xunji', instruction: '第二条', at: 2, mode: 'restart' });
      audit.append({ taskId: 'task_2', characterId: 'ch-2', who: 'zhenwu', instruction: '第三条', at: 3, mode: 'restart' });

      const first = fs
        .readFileSync(path.join(dir, 'task-artifacts', 'task_1', TASK_STEER_AUDIT_FILE_NAME), 'utf8')
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => JSON.parse(line) as { mode: string; instruction: string });
      expect(first.map((entry) => entry.mode)).toEqual(['resume', 'restart']);
      expect(first.map((entry) => entry.instruction)).toEqual(['第一条', '第二条']);

      const second = fs
        .readFileSync(path.join(dir, 'task-artifacts', 'task_2', TASK_STEER_AUDIT_FILE_NAME), 'utf8')
        .split('\n')
        .filter((line) => line.length > 0);
      expect(second).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('写失败不抛：目录不可写时如实记下错误，任务主流程不受影响', () => {
    const dir = makeDir('task-steer-audit-node-');
    const warns: string[] = [];
    try {
      // 把 task-artifacts 做成一个**文件** ⇒ mkdirSync 必然失败（目录建不出来）。
      fs.writeFileSync(path.join(dir, 'task-artifacts'), 'not-a-dir', 'utf8');
      const audit = createNodeTaskSteerAudit({ dataDir: dir, warn: (message) => warns.push(message) });

      expect(() =>
        audit.append({ taskId: 'task_1', characterId: 'ch-1', who: 'xunji', instruction: 'x', at: 1, mode: 'resume' }),
      ).not.toThrow();
      expect(audit.lastWriteError()).toContain('写追加指令审计失败');
      expect(warns).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('追加指令审计（端到端）：steer 受理后磁盘上能读回完整 entry', () => {
  /** 起一条真任务、跑一轮、被 steer 中止、续轮跑完；审计经 audit node 落盘。 */
  async function steerOnce(options: { dataDir: string; withSession: boolean }): Promise<{
    readonly taskId: string;
    readonly mode: string;
  }> {
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [character],
      detectedAgents: [detectedClaude],
    }));
    const manager = createTaskManager({ store, createId: (prefix) => `${prefix}_${++idSeq}` });
    const audit = createNodeTaskSteerAudit({ dataDir: options.dataDir });

    let round = 0;
    let releaseFirst: () => void = () => { /* 占位，spawn 后替换 */ };
    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const factory: TaskTransportFactory = (_kind: AgentKind) => ({
      spawn: (_prompt: string, _options?: SpawnOptions): AsyncIterable<TransportEvent> => {
        round += 1;
        const current = round;
        const run = async function* (): AsyncGenerator<TransportEvent> {
          if (current === 1) {
            if (options.withSession) yield { type: 'session', sessionId: 'sess-audit-1' };
            yield { type: 'message', text: '第一轮做到一半' };
            await firstReleased;
            yield { type: 'error', code: 'aborted', message: 'aborted' };
            return;
          }
          yield { type: 'message', text: '续轮做完了' };
          yield { type: 'done', exitCode: 0, text: '续轮做完了', sessionId: null };
        };
        return { [Symbol.asyncIterator]: () => run() };
      },
    });

    const service = createTaskService({
      getState: () => store.getState(),
      taskManager: manager,
      createTransport: factory,
      onTaskSteer: (entry) => audit.append(entry),
    });
    stops.push(service.start());

    const task = manager.assignTask({ characterId: 'ch-1', prompt: '原始任务' });
    expect(task).not.toBeNull();
    await flush();

    const outcome = await service.steerTask(task!.id, '改成往东', 'xunji');
    expect(outcome).toMatchObject({ ok: true });
    if (!outcome.ok) throw new Error(`steer 未受理：${outcome.code}`);
    releaseFirst();
    await flush();

    return { taskId: task!.id, mode: outcome.mode };
  }

  it('resume（有会话 id）：steer.jsonl 里读回完整 entry', async () => {
    const dir = makeDir('task-steer-audit-e2e-');
    try {
      const before = Date.now();
      const { taskId, mode } = await steerOnce({ dataDir: dir, withSession: true });
      expect(mode).toBe('resume');

      const file = path.join(dir, 'task-artifacts', taskId, TASK_STEER_AUDIT_FILE_NAME);
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0);
      expect(lines).toHaveLength(1);
      const entry = JSON.parse(lines[0]!) as {
        taskId: string;
        characterId: string;
        who: string;
        instruction: string;
        at: number;
        mode: string;
      };
      expect(entry).toMatchObject({
        taskId,
        characterId: 'ch-1',
        who: 'xunji',
        instruction: '改成往东',
        mode: 'resume',
      });
      expect(typeof entry.at).toBe('number');
      expect(entry.at).toBeGreaterThanOrEqual(before);
      expect(entry.at).toBeLessThanOrEqual(Date.now());
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('restart（没有会话 id）：steer.jsonl 里读回完整 entry', async () => {
    const dir = makeDir('task-steer-audit-e2e-');
    try {
      const { taskId, mode } = await steerOnce({ dataDir: dir, withSession: false });
      expect(mode).toBe('restart');

      const file = path.join(dir, 'task-artifacts', taskId, TASK_STEER_AUDIT_FILE_NAME);
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.length > 0);
      expect(lines).toHaveLength(1);
      const entry = JSON.parse(lines[0]!) as { who: string; instruction: string; at: number; mode: string };
      expect(entry).toMatchObject({ who: 'xunji', instruction: '改成往东', mode: 'restart' });
      expect(typeof entry.at).toBe('number');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
