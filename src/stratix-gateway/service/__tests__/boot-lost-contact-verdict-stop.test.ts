/**
 * 单测：**组合根接线 —— 失联判死 ⇒ 落 failed 之后停执行体并留痕**（@since task_1798442887934_48 ·
 *   R3 返修 · 需求②「判死后进程真停 + 留痕」的验收钉子③，boot 接线面）。
 *
 * 节点本体的时序与措辞由 verdict-execution-stopper.test.ts 钉；WIP 快照以最终工作区为准由
 *   src/app/services/__tests__/task-verdict-stop-final-wip.test.ts 钉。这里钉的是**中间那一层**：
 *   boot 的 failTask 包装层真的把「终态落地 → 受理中止 → 等退出 → 留痕」接在了 timeout 处置节点上 ——
 *   把 `stopExecutionAfterVerdict(taskId, reason)` 那一行删掉，这组就红。
 *
 * 夹具：真 bootStratixService（dataDir = 临时目录）+ 假 transport（吐一条消息后卡住，收到 abort
 *   才以 error{aborted} 收尾）+ 手动 sweep（sweepIntervalMs 0：不起定时器，判定拍由用例拨）。
 * 禁止事项：不调真 CLI；不 mock boot / 处置节点 / 执行环（验的就是这条链）。
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type { SpawnOptions, TransportEvent } from '../../../app/services/cli-transport/transport';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import { emitCommand, resetBus } from '../../../core/bus';
import { createStore } from '../../../core/store';
import type { DetectedAgent } from '../../../core/types';

import { bootStratixService } from '../boot';
import type { LostContactEvent } from '../probe-dispatch';
import { VERDICT_STOP_LOG_PREFIX } from '../process-death-watchdog';

const CHARACTER_ID = 'ch-boot-verdict-stop';

const CLAUDE_DETECTED: DetectedAgent = {
  kind: 'claude-code',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2.1.0',
  path: '/usr/bin/claude',
};

async function delay(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitFor(what: string, predicate: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`等待超时：${what}`);
    await delay(10);
  }
}

describe('组合根：失联判死 ⇒ 落 failed 之后停执行体并留痕（需求② · 验收③ · 接线面）', () => {
  let dataDir: string;

  beforeEach(() => {
    resetBus();
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-boot-verdict-stop-'));
  });

  afterEach(() => {
    resetBus();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('timeout 判定 ⇒ 任务 failed（空闲超时前缀）⇒ 执行体被中止（error{aborted}）⇒ [lost-contact-verdict] 留痕，且留痕时终态已落', async () => {
    const store = createStore();
    store.setState((state) => ({
      ...state,
      characters: [{
        id: CHARACTER_ID,
        name: '照野',
        persona: '先量再画。',
        level: 6,
        experience: 1570,
        agentKind: 'claude-code',
        skinId: null,
        externalSessionId: null,
      }],
      units: [],
    }));
    // 执行环的出队守门看本机检测结果（生产由开机探测写入）。
    store.setDetectedAgents([CLAUDE_DETECTED]);

    const lines: string[] = [];
    const delivered: LostContactEvent[] = [];
    /** 假执行体的拉起 / 中止回执（「进程真被停」的证据 = abort 送达 + error{aborted} 终局）。 */
    let spawnCount = 0;
    let abortedCount = 0;
    const createTransport: TaskTransportFactory = () => ({
      spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => {
        if (prompt === 'HEARTBEAT') {
          const probeRun = async function* (): AsyncGenerator<TransportEvent> {
            yield { type: 'done', exitCode: 0, text: 'ok', sessionId: 'probe' };
          };
          return { [Symbol.asyncIterator]: () => probeRun() };
        }
        spawnCount += 1;
        const signal = options?.signal ?? null;
        const run = async function* (): AsyncGenerator<TransportEvent> {
          yield { type: 'message', text: '干活中' };
          await new Promise<void>((resolve) => {
            signal?.addEventListener('abort', () => resolve(), { once: true });
          });
          abortedCount += 1;
          yield { type: 'error', code: 'aborted', message: '已被中止' };
        };
        return { [Symbol.asyncIterator]: () => run() };
      },
    });

    /** 留痕那一拍的任务相位（时序铁律：终态先落、后停进程）。 */
    let statusAtTrace: string | null | undefined;
    const booted = bootStratixService({
      store,
      dataDir,
      detectAgents: false,
      createTransport,
      logger: (line) => {
        lines.push(line);
        if (line.startsWith(VERDICT_STOP_LOG_PREFIX) && statusAtTrace === undefined) {
          statusAtTrace = store.getState().tasks?.[0]?.status ?? null;
        }
      },
      lostContactProbe: {
        enabled: true,
        sweepIntervalMs: 0, // 不起定时器：判定拍由本用例手动拨。
        inactivityTimeoutMs: 1, // 阈值压到 1ms：第二拍必判 timeout（无输出、无台账喂食）。
        deliver: (event) => delivered.push(event),
      },
    });

    try {
      expect(booted.lostContactProbe).not.toBeNull();
      emitCommand({ type: 'task.assign', characterId: CHARACTER_ID, prompt: '跑到被判死' });

      await waitFor('任务 running', () =>
        (store.getState().tasks ?? []).some((task) => task.status === 'running'));
      await waitFor('执行体拉起', () => spawnCount === 1);
      const taskId = (store.getState().tasks ?? []).find((task) => task.status === 'running')!.id;

      // 拍 1：基线拍（只登记观测值，不出事件）。
      expect(await booted.lostContactProbe!.sweep()).toBe(0);
      expect(delivered).toHaveLength(0);

      // 拍 2：判定拍 ⇒ timeout 直投 ⇒ 处置节点落 failed ⇒ failTask 包装层受理停执行体。
      await delay(5);
      expect(await booted.lostContactProbe!.sweep()).toBe(1);
      expect(delivered.map((event) => event.type)).toEqual(['timeout']);
      expect(delivered[0]!.task_id).toBe(taskId);

      // 终态已落：idle_timeout 分类码判据前缀 + 判定证据随失败原因带下去。
      const task = store.getState().tasks!.find((item) => item.id === taskId)!;
      expect(task.status).toBe('failed');
      expect(task.output?.startsWith('空闲超时：')).toBe(true);
      expect(task.output).toContain('失联探测判定 timeout');

      // 执行体真被停：abort 送达假执行体 ⇒ error{aborted} 终局。
      await waitFor('执行体收到中止', () => abortedCount === 1);

      // 留痕：[lost-contact-verdict] 一行，指名任务、带 pid（假执行体没观测到 pid ⇒ null）与
      //   「不伪造已停」措辞；且留痕那一拍任务已经是 failed（终态先落、后停进程）。
      await waitFor('判死收尾留痕', () => lines.some((line) => line.startsWith(VERDICT_STOP_LOG_PREFIX)));
      const trace = lines.find((line) => line.startsWith(VERDICT_STOP_LOG_PREFIX))!;
      expect(trace.startsWith(`${VERDICT_STOP_LOG_PREFIX} 任务 ${taskId}：`)).toBe(true);
      expect(trace).toContain('判死停执行体（pid=null）');
      expect(trace).toContain('不伪造已停');
      expect(statusAtTrace).toBe('failed');

      // 通知面与处置面并存：直投事件与处置日志各一条（处置节点自己也留了一行）。
      expect(lines.some((line) => line.startsWith('[probe-disposition] 失联处置'))).toBe(true);
    } finally {
      booted.stop();
    }
  });
});
