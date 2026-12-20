/**
 * 守卫测试：**车道预热降级放行两层 opt-in 的组合根接线**
 *   （@since task_1797807603173_21 · mission_1797807517607_21）。
 *
 * ============ 钉住的（验收 §1）============
 *   ① **两层缺省 ⇒ 拒派**：dispatch-policy.json 里没有 `preheat` 段、env 没开
 *      ⇒ 预热探针如实报败 ⇒ 任务落 failed（注明车道名与失败原因）；
 *   ② **dispatch-policy 配置层开 ⇒ 放行**：文件里有 `preheat.degradeAllowed = true`
 *      ⇒ 预热失败仍派正式活；
 *   ③ **派单参数层开 ⇒ 放行**：env `STRATIX_PREHEAT_DEGRADE_ALLOWED=1`
 *      ⇒ 预热失败仍派正式活。
 *
 * 为什么在这里（src/app/__tests__）：验的是**组合根**（gateway 的
 * `createServiceTaskExecution`）有没有把两层真接上 —— 端口声明了却没人接线，
 * 等于配置层是个死开关（仓内已吃过这种亏）。
 *
 * 手法：真临时目录（策略文件真落盘）+ 假 transport + 真 store / 真 task manager。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { resetBus } from '../../core/bus';
import { defaultPolicy } from '../../core/dispatch-policy';
import { createStore } from '../../core/store';
import { createTaskManager } from '../../core/task';
import type { AgentKind, CharacterView, DetectedAgent } from '../../core/types';
import type { SpawnOptions, TransportEvent } from '../services/cli-transport/transport';
import { DISPATCH_POLICY_FILE_NAME } from '../services/dispatch-policy-service';
import type { TaskTransportFactory } from '../services/task-service';
import {
  PREHEAT_DEGRADE_ALLOWED_ENV_VAR,
  createServiceTaskExecution,
  parsePreheatDegradeAllowed,
} from '../../stratix-gateway/service/task-execution';

const qimo: CharacterView = {
  id: 'ch-qimo',
  name: '砌墨',
  persona: '像素美术。',
  level: 1,
  experience: 0,
  agentKind: 'openclaw',
  model: 'newapi/qwen4-35b-a3b',
  skinId: null,
  externalSessionId: null,
};

const detectedOpenclaw: DetectedAgent = {
  kind: 'openclaw',
  tier: 'T1',
  installed: true,
  status: 'installed',
  version: '2026.12.1',
  path: '/usr/local/bin/openclaw',
};

const DONE: TransportEvent = { type: 'done', exitCode: 0, text: 'ok', sessionId: null };

/** 预热 ping 如实报败（CLI 答了一句失败）。 */
const PING_FAILED: TransportEvent = {
  type: 'error',
  message: '端点挂载失败：连接被拒绝',
  code: 'cli_error',
};

interface SpawnRecord {
  readonly prompt: string;
  readonly kind: AgentKind;
  readonly options?: SpawnOptions;
}

/** 打桩 transport 工厂：第一次 spawn 是预热 ping（报败），之后是正式活。 */
function makeFactory(): { factory: TaskTransportFactory; calls: SpawnRecord[] } {
  const calls: SpawnRecord[] = [];
  const factory: TaskTransportFactory = (kind: AgentKind) => ({
    spawn: (prompt: string, options?: SpawnOptions): AsyncIterable<TransportEvent> => ({
      [Symbol.asyncIterator]: async function* run(): AsyncGenerator<TransportEvent> {
        calls.push({ prompt, kind, options });
        if (calls.length === 1) {
          yield PING_FAILED;
          return;
        }
        yield DONE;
      },
    }),
  });
  return { factory, calls };
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

const temporaryDirectories: string[] = [];
let dataDir: string;
let calls: SpawnRecord[];

function freshDataDir(): string {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-preheat-wiring-'));
  temporaryDirectories.push(created);
  return created;
}

/** 在策略文件里写上 app 自有段（core 的策略面照 defaultPolicy 落一份合法内容）。 */
function writePolicyWithPreheat(allowed: boolean): void {
  fs.writeFileSync(
    path.join(dataDir, DISPATCH_POLICY_FILE_NAME),
    `${JSON.stringify(
      { ...defaultPolicy(), preheat: { degradeAllowed: allowed } },
      null,
      2
    )}\n`,
    'utf8'
  );
}

/** 起一套真执行环（组合根），返回派一条活的结果。 */
async function dispatchOne(prompt: string): Promise<{ status: string | undefined; output: string | undefined }> {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: [qimo],
    detectedAgents: [detectedOpenclaw],
    units: [],
  }));
  const manager = createTaskManager({ store, now: () => 0 });
  const factory = makeFactory();
  calls = factory.calls;
  const ring = createServiceTaskExecution({
    store,
    taskManager: manager,
    dataDir,
    createTransport: factory.factory,
  });
  const stop = ring.start();
  try {
    const task = manager.assignTask({ characterId: 'ch-qimo', prompt });
    if (!task) throw new Error('派发失败');
    await waitFor(
      () => {
        const status = store.getState().tasks?.find((item) => item.id === task.id)?.status;
        return status === 'failed' || status === 'completed' || status === 'cancelled';
      },
      '任务落终态'
    );
    const settled = store.getState().tasks?.find((item) => item.id === task.id);
    return { status: settled?.status, output: settled?.output };
  } finally {
    stop();
    resetBus();
  }
}

beforeEach(() => {
  dataDir = freshDataDir();
  delete process.env[PREHEAT_DEGRADE_ALLOWED_ENV_VAR];
});

afterEach(() => {
  delete process.env[PREHEAT_DEGRADE_ALLOWED_ENV_VAR];
  temporaryDirectories.splice(0).forEach((created) => {
    fs.rmSync(created, { recursive: true, force: true });
  });
  resetBus();
});

describe('组合根：车道预热降级放行的两层 opt-in（task_1797807603173_21）', () => {
  test('① 两层缺省 ⇒ 拒派（任务 failed，注明车道名与失败原因）', async () => {
    // 策略文件里没有 preheat 段（也没写 env）⇒ 两层都关。
    const result = await dispatchOne('正式活');
    expect(result.status).toBe('failed');
    expect(result.output ?? '').toContain('车道预热失败');
    expect(result.output ?? '').toContain('qwen');
    // 正式活根本没发出去（只发了预热 ping）。
    expect(calls).toHaveLength(1);
  });

  test('② dispatch-policy 配置层开 ⇒ 放行', async () => {
    writePolicyWithPreheat(true);
    const result = await dispatchOne('正式活');
    expect(result.status).toBe('completed');
    expect(calls).toHaveLength(2);
    expect(calls[1]?.prompt).toContain('正式活');
  });

  test('③ 派单参数层开（env）⇒ 放行', async () => {
    process.env[PREHEAT_DEGRADE_ALLOWED_ENV_VAR] = '1';
    const result = await dispatchOne('正式活');
    expect(result.status).toBe('completed');
    expect(calls).toHaveLength(2);
  });

  test('④ 派单参数层的 env 解析：只认 1，其它取值当没开', () => {
    expect(parsePreheatDegradeAllowed(undefined)).toBe(false);
    expect(parsePreheatDegradeAllowed('')).toBe(false);
    expect(parsePreheatDegradeAllowed('   ')).toBe(false);
    expect(parsePreheatDegradeAllowed('1')).toBe(true);
    expect(parsePreheatDegradeAllowed(' 1 ')).toBe(true);
    expect(parsePreheatDegradeAllowed('true')).toBe(false);
    expect(parsePreheatDegradeAllowed('yes')).toBe(false);
    expect(parsePreheatDegradeAllowed('0')).toBe(false);
  });
});
