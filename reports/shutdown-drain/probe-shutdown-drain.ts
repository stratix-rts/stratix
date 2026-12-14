/**
 * 真机探针：服务关停的受控收尾（task_1797229384641_22 · R2 返修）。
 *
 * why 是探针不是单测：单测跑的是**脚本化 transport**，证明的是控制流；
 *   这里跑的是**真子进程**（node）+ 真 transport + 真文件落盘，证明的是**后果**：
 *   ① 在跑的任务被 stop() 走受控停止 ⇒ AbortSignal ⇒ killTree ⇒ **真子进程真的退出**（pid 不再存在）；
 *   ② 终态落在既有六态的 failed，失败原因带「已中断：」与关停原因，failureCode 仍是 aborted；
 *   ③ 排队中的任务**不被收**（留 queued —— 开机由 requeueOnBoot 交还任务泵）；
 *   ④ 待批准的挂单**不被收**（留 awaiting_approval —— task_249 契约：挂单跨重启可续办）；
 *   ⑤ 关停路径有界：stop() 立刻返回，收尾在后台有界地收完。
 *
 * 边界（照抄 task-stop-real-process.test.ts 的纪律）：
 *   1. 不用 pkill / 按进程名杀 —— 只认本探针自己写下的 pid，绝不碰别人的进程；
 *   2. 不直接 kill 进程冒充产品实现 —— 被测的是**产品的关停入口**（TaskService.stop()）；
 *   3. 独立 dataDir（mkdtemp）—— 不碰本机任何在跑实例的数据目录。
 *
 * 跑法（仓库钉住的运行时 node 23.11.1）：
 *   cd <worktree> && env PATH="$(mise where node@23.11.1)/bin:$PATH" \
 *     npx tsx reports/shutdown-drain/probe-shutdown-drain.ts
 */

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { resetBus } from '../../src/core/bus';
import { createStore } from '../../src/core/store';
import { createTaskManager } from '../../src/core/task';
import type { CharacterView } from '../../src/core/types';
import { createCliTransport } from '../../src/app/services/cli-transport/runtime';
import { createNodeProcessFactory } from '../../src/app/services/cli-transport/node-process';
import type { CliAdapter, TransportEvent } from '../../src/app/services/cli-transport/transport';
import {
  SERVICE_STOP_STOP_REASON,
  createTaskService,
  type TaskPersistRecord,
} from '../../src/app/services/task-service';
import { taskFailureCode } from '../../src/app/services/task-result';

// ============================================================================
// 小工具
// ============================================================================

/** 等条件成立（真实进程链路只能靠轮询推进）。 */
async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 20000,
): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) throw new Error(`等待超时：${label}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** 进程还活着吗（EPERM 也算活着 —— 那是别人的进程，我们不该碰）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// ============================================================================
// 真子进程脚本（写在子进程里跑）
// ============================================================================

/** 挂住不走的 CLI：写下自己的 pid，然后永远挂着（模拟卡住的 CLI 进程）。 */
const HANGING_SOURCE = `
const fs = require('fs');
fs.writeFileSync(process.argv[1], String(process.pid));
process.stdout.write('开工了\\n');
setInterval(() => {}, 1000);
`;

/** 走审批门的 CLI：吐一份计划 + PLAN_WAIT，然后正常退出（真实进程，非脚本化 transport）。 */
const PLAN_SOURCE = `
process.stdout.write('一、摸底。\\n二、动手。\\nPLAN_WAIT\\n');
process.exit(0);
`;

// ============================================================================
// 夹具
// ============================================================================

const worker: CharacterView = {
  id: 'ch-drain',
  name: '筑衡',
  persona: '冷静的战术分析师。',
  level: 1,
  experience: 0,
  agentKind: 'claude-code',
  skinId: null,
  externalSessionId: null,
};

/** plan-first 人设（persona 带 RULES 词 ⇒ 派发会追加 PLAN_WAIT 指令、挂起走审批门）。 */
const planner: CharacterView = {
  ...worker,
  id: 'ch-plan',
  name: '参谋长',
  persona: '严谨的参谋长。\n# 行为规则 RULES\n- 先出计划，经批准后再执行',
};

interface Probe {
  readonly dataDir: string;
  readonly service: ReturnType<typeof createTaskService>;
  readonly manager: ReturnType<typeof createTaskManager>;
  readonly store: ReturnType<typeof createStore>;
  readonly logs: string[];
  readonly persisted: TaskPersistRecord[];
  /** 关停入口：service.start() 返回的那个闭包（= 产品的关停口）。 */
  readonly stop: () => void;
  statusOf(taskId: string): string | undefined;
  outputOf(taskId: string): string | undefined;
}

/** 起一个真执行环（真 transport + 真子进程），落库口写真实文件。 */
function startService(options: {
  readonly dataDir: string;
  readonly characters: CharacterView[];
  readonly source: string;
  readonly argvExtra?: readonly string[];
  readonly parseLine?: (line: string) => TransportEvent[];
}): Probe {
  resetBus();
  const store = createStore();
  store.setState((state) => ({
    ...state,
    characters: options.characters,
    detectedAgents: [
      { kind: 'claude-code', tier: 'T1', installed: true, status: 'installed', version: null, path: null },
    ],
    units: [],
  }));
  let idSeq = 0;
  const manager = createTaskManager({
    store,
    now: () => 1234,
    createId: (prefix) => `${prefix}_${++idSeq}`,
  });
  const adapter: CliAdapter = {
    kind: 'claude-code',
    binary: process.execPath, // node 自己 —— 绝对路径，不依赖宿主 PATH
    outputMode: 'text',
    buildArgs: () => ['-e', options.source, ...(options.argvExtra ?? [])],
    parseLine: options.parseLine ?? ((): TransportEvent[] => []),
  };
  const logs: string[] = [];
  const persisted: TaskPersistRecord[] = [];
  const recordsPath = path.join(options.dataDir, 'task-records.jsonl');
  const service = createTaskService({
    getState: () => store.getState(),
    taskManager: manager,
    createTransport: () =>
      createCliTransport(adapter, { factory: createNodeProcessFactory() }),
    logger: (line) => {
      logs.push(line);
      fs.appendFileSync(path.join(options.dataDir, 'service.log'), `${line}\n`);
    },
    // 落库口：**写真实文件**（每条终态快照一行 JSON）—— 关停收尾的证据要能从磁盘读出来。
    persistTask: (record) => {
      persisted.push(record);
      fs.appendFileSync(recordsPath, `${JSON.stringify(record)}\n`);
    },
    onTaskSettled: () => { /* 回流口本探针不关心 */ },
  });
  const stop = service.start();
  return {
    dataDir: options.dataDir,
    service,
    manager,
    store,
    logs,
    persisted,
    stop,
    statusOf: (taskId) => store.getState().tasks?.find((item) => item.id === taskId)?.status,
    outputOf: (taskId) => store.getState().tasks?.find((item) => item.id === taskId)?.output,
  };
}

// ============================================================================
// 探针主体
// ============================================================================

interface Evidence {
  readonly dataDir: string;
  readonly checks: Array<{ readonly name: string; readonly ok: boolean; readonly detail: string }>;
  readonly snapshots: Record<string, unknown>;
  readonly logs: string[];
}

const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
const snapshots: Record<string, unknown> = {};

function check(name: string, ok: boolean, detail: string): void {
  checks.push({ name, ok, detail });
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} · ${name} —— ${detail}\n`);
}

async function main(): Promise<void> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-shutdown-drain-'));
  process.stdout.write(`[probe] 独立 dataDir：${dataDir}\n`);

  // —— ① 在跑的任务 + 排队的任务 ——
  const pidFile = path.join(dataDir, 'pid.txt');
  const p1 = startService({
    dataDir,
    characters: [worker],
    source: HANGING_SOURCE,
    argvExtra: [pidFile],
    parseLine: (line) => (line.trim() ? [{ type: 'message', text: line }] : []),
  });

  const running = p1.manager.assignTask({ characterId: 'ch-drain', prompt: '跑很久的活' });
  if (!running) throw new Error('派发失败');
  await waitFor(() => fs.existsSync(pidFile), '真子进程起来并写下 pid');
  await waitFor(() => p1.statusOf(running.id) === 'running', '任务进入 running');
  const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  check('真子进程起来了', Number.isFinite(pid) && isAlive(pid), `pid=${pid} 活着=${isAlive(pid)}`);

  const queued = p1.manager.assignTask({ characterId: 'ch-drain', prompt: '排队的活' });
  if (!queued) throw new Error('派发失败');
  await waitFor(() => p1.statusOf(queued.id) === 'queued', '第二条排队');
  check('第二条在排队', p1.statusOf(queued.id) === 'queued', `status=${p1.statusOf(queued.id)}`);

  // —— 触发关停：走产品的 stop()（唯一权威入口）——
  const t0 = Date.now();
  p1.stop();
  const stopReturnedMs = Date.now() - t0;
  check('stop() 立刻返回（不卡退出）', stopReturnedMs < 1000, `${stopReturnedMs}ms`);

  // 在跑的任务：真子进程被 killTree 杀掉 ⇒ pid 不再存在
  await waitFor(() => !isAlive(pid), '真子进程被终止');
  check('在跑任务的真子进程真的死了（killTree）', !isAlive(pid), `pid=${pid} 活着=${isAlive(pid)}`);

  await waitFor(() => p1.statusOf(running.id) === 'failed', '任务收尾为 failed');
  const runningOutput = p1.outputOf(running.id) ?? '';
  check(
    '终态是既有六态的 failed',
    p1.statusOf(running.id) === 'failed',
    `status=${p1.statusOf(running.id)}`,
  );
  check(
    '失败原因带「已中断：」与关停原因',
    runningOutput.includes('已中断：') && runningOutput.includes(SERVICE_STOP_STOP_REASON),
    runningOutput.slice(0, 120),
  );
  check(
    'failureCode 仍是 aborted（不新造码）',
    taskFailureCode({ status: 'failed', output: runningOutput }) === 'aborted',
    `failureCode=${taskFailureCode({ status: 'failed', output: runningOutput })}`,
  );
  check(
    '终态落库一次（真实文件）',
    p1.persisted.filter((r) => r.id === running.id && r.status === 'failed').length === 1,
    `落库 ${p1.persisted.filter((r) => r.id === running.id && r.status === 'failed').length} 次`,
  );

  // 排队中的任务不被收
  await sleep(200);
  check(
    '排队任务**不收**（留 queued，开机由 requeueOnBoot 交还任务泵）',
    p1.statusOf(queued.id) === 'queued',
    `status=${p1.statusOf(queued.id)}`,
  );
  check(
    '排队任务没有 cancelled 落库',
    p1.persisted.filter((r) => r.id === queued.id && r.status === 'cancelled').length === 0,
    `cancelled 落库 ${p1.persisted.filter((r) => r.id === queued.id && r.status === 'cancelled').length} 次`,
  );

  snapshots['phase1'] = {
    runningTaskId: running.id,
    queuedTaskId: queued.id,
    childPid: pid,
    childAliveAfterStop: isAlive(pid),
    runningStatus: p1.statusOf(running.id),
    runningOutput,
    queuedStatus: p1.statusOf(queued.id),
    stopReturnedMs,
    recordsFile: path.join(dataDir, 'task-records.jsonl'),
  };

  // —— ② 待批准的挂单（真子进程：吐计划 + PLAN_WAIT 后正常退出）——
  const p2 = startService({
    dataDir,
    characters: [planner],
    source: PLAN_SOURCE,
    parseLine: (line) => (line.trim() ? [{ type: 'message', text: line }] : []),
  });
  const awaiting = p2.manager.assignTask({ characterId: 'ch-plan', prompt: '重构登录模块' });
  if (!awaiting) throw new Error('派发失败');
  await waitFor(() => p2.statusOf(awaiting.id) === 'awaiting_approval', '计划轮挂起');
  check('挂起来了', p2.statusOf(awaiting.id) === 'awaiting_approval', `status=${p2.statusOf(awaiting.id)}`);

  p2.stop();
  await sleep(400);
  check(
    '待批准的挂单**不收**（留 awaiting_approval —— task_249 契约：挂单跨重启可续办）',
    p2.statusOf(awaiting.id) === 'awaiting_approval',
    `status=${p2.statusOf(awaiting.id)}`,
  );
  check(
    '挂单没有 failed 落库',
    p2.persisted.filter((r) => r.id === awaiting.id && r.status === 'failed').length === 0,
    `failed 落库 ${p2.persisted.filter((r) => r.id === awaiting.id && r.status === 'failed').length} 次`,
  );
  check('挂单仍占着角色（审批占位没被释放）', p2.service.isBusy('ch-plan') === true, `isBusy=${p2.service.isBusy('ch-plan')}`);

  snapshots['phase2'] = {
    awaitingTaskId: awaiting.id,
    awaitingStatus: p2.statusOf(awaiting.id),
    awaitingOutput: p2.outputOf(awaiting.id) ?? '',
    isBusy: p2.service.isBusy('ch-plan'),
  };

  // —— 证据落盘 ——
  const evidence: Evidence = {
    dataDir,
    checks,
    snapshots,
    logs: [...p1.logs, ...p2.logs],
  };
  const outDir = path.resolve(__dirname);
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(
    path.join(outDir, 'evidence-task_1797229384641_22.json'),
    `${JSON.stringify(evidence, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(outDir, 'service-log-task_1797229384641_22.txt'),
    evidence.logs.join('\n') + '\n',
    'utf8',
  );
  const failed = checks.filter((c) => !c.ok);
  process.stdout.write(
    `\n[probe] 检查 ${checks.length} 项，通过 ${checks.length - failed.length}，失败 ${failed.length}\n`,
  );
  process.stdout.write(`[probe] 证据：${path.join(outDir, 'evidence-task_1797229384641_22.json')}\n`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`[probe] 炸了：${String(error)}\n`);
  process.exitCode = 1;
});
