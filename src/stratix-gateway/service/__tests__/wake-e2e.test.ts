/**
 * 文件职责：真唤醒 → 认领 → 交付的端到端闭环（SAC B05b · F-01 / F-07）——
 *   走生产同一条组合根接线：createStratixService（真 TaskService + 真 dispatchPump +
 *   STRATIX_DISPATCH_WAKE=1 的真 wake adapter）+ 同一枚凭据服务实例挂上真 MCP server 的中央守门。
 *   泵签票 → wake adapter 按 B06a exec 形态起 worker（进程工厂注入假 shim：只记录、不跑真二进制）
 *   → shim 从开工 prompt 里取出票密钥（凭据投递即唤醒）→ worker 用它走 tools/call
 *   stratix_task_claim 认领（拿回 scope_token）→ 带 scope_token 入参 stratix_task_complete 交付放行；
 *   伪令牌被守门拒（task_scope_violation）、任务不受影响。显式 STRATIX_DISPATCH_WAKE=0 ⇒ 零进程、
 *   事件环与旧行为逐字一致（FIX4b · R3-01 起缺省=开，所以「关」必须显式注入）。
 * 输入：真临时数据目录 + 真登记表 / 策略落盘 + 假 shim 进程工厂 + 真 MCP 协议路径（schema 门 + 信封）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 起真进程 —— shim 是测试替身：openclaw 二进制在本文件里一次都没被调用；
 *   2. 绕过协议 —— claim / complete 都经 server.handlePayload 走完整分发路径（与 HTTP / stdio 同一条路）；
 *   3. 把票密钥断言进日志 —— prompt 里可以有（凭据投递），logger 收到的行里不许有。
 */

import fs from 'fs';
import path from 'path';

import { resetBus } from '../../../core/bus';
import { parseCapabilityRecord } from '../../../core/capability';
import type { DispatchPumpEvent, PumpTuning } from '../../../core/dispatch';
import { defaultPolicy, type DispatchPolicy } from '../../../core/dispatch-policy';
import { createStore } from '../../../core/store';
import type { IssuedWakeTicket } from '../../../core/task';
import { PULL_TASK_UNASSIGNED_CHARACTER_ID } from '../../../core/types';
import { createDispatchPolicyService } from '../../../app/services/dispatch-policy-service';
import { DISPATCH_WAKE_ENV_VAR } from '../../../app/services/dispatch-pump-service';
import { createNodeCapabilityStore } from '../../../app/services/persistence/capability-store';
import { createNodeTaskClaimCredentialService, type TaskClaimCredentialService } from '../../../app/services/task-claim-credential';
import type { TaskTransportFactory } from '../../../app/services/task-service';
import type { ProcessFactory, CliProcessHandle } from '../../../app/services/cli-transport/transport';

import { createCoreMcpHost } from '../../mcp/context';
import { createDefaultMcpServer, type McpServer } from '../../mcp/server';
import type { ToolCallResult } from '../../mcp/types';

import { createStratixService } from '../stratix-service';
import { createNodeProcessFactory } from '../../../app/services/cli-transport/node-process';

/** 临时根落在真正的系统 `/tmp`（同 dispatch-pump-wiring.test.ts：TMPDIR 可能被指进别的 git 工作区）。 */
const SYSTEM_TMP_ROOT = '/tmp';
/** 一个很大的节拍：测试里只手动 tick，不等定时器。 */
const NEVER_MS = 1_000_000_000;
/** 启动确认窗口：shim 永不退出 ⇒ 每次唤醒等满一个窗口再回成功，窗口要小。 */
const WINDOW_MS = 200;

/** 拉取式任务不走旧的出队环；真被调到就是夹具被破坏了。 */
const idleTransport: TaskTransportFactory = () => {
  throw new Error('夹具前置不成立：B05b e2e 里不该有人走旧 transport');
};

function tempDir(): string {
  return fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-wake-e2e-'));
}

interface ShimSpawn {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

/** 假 shim 工厂：记下每次 spawn，回一个永不退出的句柄（唤醒的启动确认靠窗口超时回成功）。 */
function shimFactory(): { readonly spawns: ShimSpawn[]; readonly factory: ProcessFactory } {
  const spawns: ShimSpawn[] = [];
  const factory: ProcessFactory = (command, args, options) => {
    spawns.push({ command, args, cwd: options.cwd, env: options.env });
    const handle: CliProcessHandle = {
      stdout: (async function* () {
        /* shim 不往 stdout 写 */
      })(),
      stderr: (async function* () {
        /* shim 不往 stderr 写 */
      })(),
      exit: new Promise<number>(() => {
        /* 永不退出：窗口过后 adapter 即视为唤醒成功 */
      }),
      killTree: () => {
        /* 测试里不用 */
      },
    };
    return handle;
  };
  return { spawns, factory };
}

interface Rig {
  readonly root: string;
  readonly service: ReturnType<typeof createStratixService>;
  readonly spawns: readonly ShimSpawn[];
  readonly events: DispatchPumpEvent[];
  readonly lines: readonly string[];
  readonly server: McpServer;
}

/** 给数据目录接上「登记表里有一个 openclaw+mini 池 + 池的优先级」（两条用例共用的前置）。 */
function seedPool(root: string): void {
  createNodeCapabilityStore({ dataDir: root }).save({
    records: [
      parseCapabilityRecord({
        key: 'openclaw+mini',
        runtime: 'openclaw',
        model: 'mini',
        competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
        pool: 'mini',
      }) ?? (() => { throw new Error('夹具记录不合法'); })(),
    ],
  });
  const policy: DispatchPolicy = {
    ...defaultPolicy(),
    pools: { mini: { modelFamilies: ['mini'], concurrency: 1 } },
    priority: { default: ['mini'], byKind: {} },
  };
  createDispatchPolicyService({ dataDir: root }).set(policy, { actor: 'test', reason: '接一个池' });
}

/**
 * 生产同款接线：真 TaskService + 真 pump（wakeEnabled：true/false = 显式注入 1/0、undefined = 不注入走
 * process.env 即缺省；realWorkerExit = 起一个**真** node 子进程当 worker —— 只验退出闭环，argv 合同
 * 不在这条用例里）+ shim 工厂 + 真 MCP server 挂同一枚凭据实例（中央守门用的就是它）。
 */
function rig(
  wakeEnabled: boolean | undefined,
  patch: { readonly realWorkerExit?: boolean; readonly tuning?: Partial<PumpTuning> } = {}
): Rig {
  const root = tempDir();
  const { spawns, factory } = shimFactory();
  const spawnFactory: ProcessFactory = patch.realWorkerExit
    ? (command, args, options) => {
        // 真 spawn：node -e「睡 300ms、吐一行 stdout、exit 0」—— 命令与 argv 合同不验（别处验），只验退出闭环。
        spawns.push({ command, args, cwd: options.cwd, env: options.env });
        return createNodeProcessFactory({})(
          process.execPath,
          ['-e', `setTimeout(() => { console.log('worker 干了一半就退出'); process.exit(0); }, 300);`],
          options
        );
      }
    : factory;
  const events: DispatchPumpEvent[] = [];
  const lines: string[] = [];
  // 凭据服务全进程一枚（生产同款）：执行环在认领成功处签发，MCP 守门拿同一实例校验。
  const taskClaimCredentials: TaskClaimCredentialService = createNodeTaskClaimCredentialService({ dataDir: root });
  const service = createStratixService({
    store: createStore(),
    taskExecution: { createTransport: idleTransport, dataDir: root, taskClaimCredentials },
    logger: (line) => lines.push(line),
    dispatchPump: {
      intervalMs: NEVER_MS,
      // 显式注入 1 / 0；不注入时泵读 process.env（R3-01 起缺省=开）——用例自行清干净环境变量。
      ...(wakeEnabled === undefined ? {} : { env: { [DISPATCH_WAKE_ENV_VAR]: wakeEnabled ? '1' : '0' } }),
      // 缺省池唤醒间隔 = 节拍的九成（NEVER_MS 的九成 = 永远节流）；要连着两拍的要例给 0。
      ...(patch.tuning ? { tuning: patch.tuning } : {}),
      wakeProcessFactory: spawnFactory,
      wakeStartupConfirmMs: WINDOW_MS,
      onEvent: (event) => events.push(event),
    },
  });
  const taskService = service.taskService;
  const pump = service.dispatchPump;
  if (taskService === null || pump === null) throw new Error('夹具前置不成立：执行环或泵没起来');
  // 与组合根同一口径的 MCP host：认领 / 续租 / 结局三件全部指向同一个 taskService 实例。
  const server = createDefaultMcpServer(
    createCoreMcpHost({
      store: service.store,
      claimPullTask: (request) => taskService.claimPullTask(request),
      heartbeatPullTask: (taskId) => taskService.heartbeatPullTask(taskId),
      completePullTask: (request) => taskService.completePullTask(request),
      failPullTask: (request) => taskService.failPullTask(request),
      askPullTaskQuestion: (request) => taskService.askPullTaskQuestion(request),
      taskClaimCredentials,
    })
  );
  return { root, service, spawns, events, lines, server };
}

interface Envelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message: string };
}

/** 走完整分发路径（协议层 → 中央守门 → schema 门 → handler），与 HTTP / stdio 同一条路。 */
async function call(server: McpServer, name: string, args: Record<string, unknown>): Promise<Envelope & { isError?: boolean }> {
  const response = await server.handlePayload({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  });
  if (response === null || 'error' in response) {
    throw new Error(`工具 ${name} 应回业务信封，却回了协议级失败：${JSON.stringify(response)}`);
  }
  const result = response.result as ToolCallResult;
  return { ...(result.structuredContent as Envelope), isError: result.isError === true };
}

/** 轮询等条件成立（spawn 前有 mkdir 等异步步，不是同步的）。 */
async function until(check: () => boolean, what: string): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > 2_000) throw new Error(`等待超时：${what}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

async function successData(server: McpServer, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const envelope = await call(server, name, args);
  if (!envelope.ok || envelope.data === undefined) {
    throw new Error(`工具 ${name} 应当成功，却回了失败信封：${JSON.stringify(envelope.error)}`);
  }
  return envelope.data;
}

/** 入队一条拉取式任务（A1 的入队口：source = pull ⇒ 进待领池）。 */
function enqueuePullTask(rigR: Rig): { readonly id: string } {
  const queued = rigR.service.task.assignTask({
    characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
    prompt: '# 拉取式任务\n\n正文',
    source: 'pull',
    labels: { kind: 'code' },
  });
  if (queued === null) throw new Error('夹具前置不成立：入队被拒');
  return queued;
}

/** 从开工 prompt 里取出票密钥（凭据只经 prompt 投递；日志行里不许出现）。 */
function promptSecret(spawn: ShimSpawn): string {
  const prompt = spawn.args[spawn.args.length - 1];
  const match = /（密钥 ([^）]+)）/.exec(prompt);
  if (match === null) throw new Error('夹具前置不成立：prompt 里没有票密钥段');
  return match[1];
}

describe('真唤醒 → 认领 → 交付 端到端（SAC B05b）', () => {
  let rigR: Rig;
  let previousSandboxRo: string | undefined;

  beforeEach(() => {
    // 本组用例盯的是**旧形态**唤醒 argv（协议链闭环，不是沙箱形状）⇒ 把沙箱开关钉在关。
    // 沙箱形态由 app 层 wake-adapter 的专门用例覆盖（SAC B06b）。
    previousSandboxRo = process.env.STRATIX_SANDBOX_RO;
    process.env.STRATIX_SANDBOX_RO = '0';
  });

  afterEach(() => {
    resetBus();
    rigR.service.stop();
    fs.rmSync(rigR.root, { recursive: true, force: true });
    if (previousSandboxRo === undefined) delete process.env.STRATIX_SANDBOX_RO;
    else process.env.STRATIX_SANDBOX_RO = previousSandboxRo;
  });

  test('泵签票 → shim 收到开工 prompt → 票密钥经 MCP 认领换 scope_token → 入参令牌交付放行；伪令牌被守门拒', async () => {
    rigR = rig(true);
    const { root, service, spawns, events, lines, server } = rigR;
    seedPool(root);
    const queued = enqueuePullTask(rigR);

    // 泵一拍：签票 → 真 wake adapter 起 shim worker（恒 exec 形态、--cwd 钉确定性 worktree）。
    const pump = service.dispatchPump;
    if (pump === null) throw new Error('夹具前置不成立：泵没起来');
    const report = await pump.tick();
    if (report === null) throw new Error('夹具前置不成立：这一拍被跳过了');
    expect(report.plans.map((entry) => entry.plan.taskId)).toEqual([queued.id]);
    expect(spawns).toHaveLength(1);
    const spawn = spawns[0];
    expect(spawn.command).toBe('openclaw');
    expect(spawn.args[0]).toBe('agent');
    expect(spawn.args[1]).toBe('exec');
    const worktreePath = path.join(root, 'task-workspaces', queued.id, 'worktree');
    expect(spawn.cwd).toBe(worktreePath);
    expect(fs.existsSync(worktreePath)).toBe(true);
    expect(spawn.env).toEqual({ TMPDIR: path.join(root, 'tmp') });
    const cwdFlag = spawn.args.indexOf('--cwd');
    expect(spawn.args[cwdFlag + 1]).toBe(worktreePath);
    // 泵记了 wake_spawned（channel 来自 adapter 的回执）。
    const spawnedEvent = events.find(
      (event): event is Extract<DispatchPumpEvent, { type: 'task.wake_spawned' }> => event.type === 'task.wake_spawned'
    );
    expect(spawnedEvent).toMatchObject({ taskId: queued.id, workerId: 'openclaw+mini#0', channel: 'openclaw' });

    // 凭据投递即唤醒：shim 的 prompt 里有票密钥、任务 id 与标题、worktree、交付协议；密钥不进任何日志行。
    const prompt = spawn.args[spawn.args.length - 1];
    const match = /（密钥 ([^）]+)）/.exec(prompt);
    if (match === null) throw new Error('夹具前置不成立：prompt 里没有票密钥段');
    const ticketSecret = match[1];
    expect(prompt).toContain(queued.id);
    expect(prompt).toContain('拉取式任务');
    expect(prompt).toContain(worktreePath);
    expect(prompt).toContain('stratix_task_claim');
    expect(prompt).toContain('scope_token');
    // 令牌投递闭环（FIX4b · R3-03）：开工 prompt 明确说了「报结局只带 scope_token 就能收尾」。
    expect(prompt).toContain('报结局只带 scope_token 就能收尾');
    expect(prompt).toContain('stratix_task_complete');
    for (const line of lines) expect(line).not.toContain(ticketSecret);

    // worker 侧第一步：拿票密钥走真协议认领（没有 Authorization 头 —— 无头 worker 的常态）。
    const claim = await successData(server, 'stratix_task_claim', { wake_ticket: ticketSecret, claim: true });
    expect(claim.task_id).toBe(queued.id);
    expect(claim.worker_id).toBe('openclaw+mini#0');
    const scopeToken = claim.scope_token;
    expect(typeof scopeToken).toBe('string');
    expect(String(scopeToken).startsWith('st_')).toBe(true);
    expect(service.store.getState().tasks?.find((item) => item.id === queued.id)).toMatchObject({ status: 'running' });

    // 令牌投递闭环（FIX4b · R3-03）：结局工具**只带令牌**也能收尾 —— 非阻塞提问（第二件结局工具），
    // 没带 wake_ticket / worker_id / Authorization 头，凭 scope_token 入参认身份；任务继续在办。
    const asked = await successData(server, 'stratix_task_question', {
      task_id: queued.id,
      question: '拿不准错误码放哪个段，先按相对位置钉住继续干',
      blocking: false,
      scope_token: scopeToken,
    });
    expect(asked).toMatchObject({
      task_id: queued.id,
      status: 'running',
      stage: 'implementing',
      blocking: false,
    });

    // 伪令牌在守门就被拒（task_scope_violation、isError 信封），任务不受影响。
    const forged = await call(server, 'stratix_task_complete', {
      task_id: queued.id,
      summary: '伪造令牌想蒙混交付',
      scope_token: `${String(scopeToken)}x`,
    });
    expect(forged.ok).toBe(false);
    expect(forged.isError).toBe(true);
    expect(forged.error?.code).toBe('task_scope_violation');
    expect(service.store.getState().tasks?.find((item) => item.id === queued.id)).toMatchObject({ status: 'running' });

    // worker 侧最后一步：真令牌以入参交付（没有头载体 —— 第二种载体放行），任务收尾成 completed。
    const summary = '改完了，测试全绿';
    await successData(server, 'stratix_task_complete', { task_id: queued.id, summary, scope_token: scopeToken });
    expect(service.store.getState().tasks?.find((item) => item.id === queued.id)).toMatchObject({
      status: 'completed',
      output: summary,
    });
  });

  test('开关显式关（STRATIX_DISPATCH_WAKE=0）⇒ 泵照常签票排计划，但 shim 零调用、无 wake_spawned 事件、日志行逐字旧格式', async () => {
    rigR = rig(false);
    const { root, service, spawns, events, lines } = rigR;
    seedPool(root);
    const queued = enqueuePullTask(rigR);
    const pump = service.dispatchPump;
    if (pump === null) throw new Error('夹具前置不成立：泵没起来');
    const report = await pump.tick();
    if (report === null) throw new Error('夹具前置不成立：这一拍被跳过了');
    expect(report.plans.map((entry) => entry.plan.taskId)).toEqual([queued.id]);
    // 日志实现照旧：零进程、无两个新事件（task.wake_planned 是既有行为，签票就记）；日志行逐字旧格式。
    expect(spawns).toHaveLength(0);
    expect(events.map((event) => event.type)).toEqual(['task.wake_planned']);
    expect(lines.filter((line) => line.startsWith('[dispatch-pump] 唤醒 worker='))).toEqual([
      `[dispatch-pump] 唤醒 worker=openclaw+mini#0 任务=${queued.id}（备选 无）`,
    ]);
  });

  test('开关缺省（进程环境未设）⇒ 组合根走真唤醒（FIX4b · R3-01）：起 shim → 票认领 → scope_token 交付', async () => {
    const previous = process.env[DISPATCH_WAKE_ENV_VAR];
    delete process.env[DISPATCH_WAKE_ENV_VAR];
    try {
      rigR = rig(undefined);
      const { root, service, spawns, events, server } = rigR;
      seedPool(root);
      const queued = enqueuePullTask(rigR);
      const pump = service.dispatchPump;
      if (pump === null) throw new Error('夹具前置不成立：泵没起来');
      const report = await pump.tick();
      if (report === null) throw new Error('夹具前置不成立：这一拍被跳过了');
      // 缺省 = 真 adapter：一拍就起 shim worker（与显式 1 同一条路径），日志实现彻底退役。
      expect(report.plans.map((entry) => entry.plan.taskId)).toEqual([queued.id]);
      await until(() => spawns.length > 0, '等 shim 被 spawn');
      expect(spawns).toHaveLength(1);
      expect(spawns[0].command).toBe('openclaw');
      expect(events.some((event) => event.type === 'task.wake_spawned')).toBe(true);

      // 走完闭环：票密钥认领 → 真 scope_token 入参交付（缺省路径与显式 1 的协议面完全一致）。
      const prompt = spawns[0].args[spawns[0].args.length - 1];
      const match = /（密钥 ([^）]+)）/.exec(prompt);
      if (match === null) throw new Error('夹具前置不成立：prompt 里没有票密钥段');
      const claim = await successData(server, 'stratix_task_claim', { wake_ticket: match[1], claim: true });
      const scopeToken = claim.scope_token;
      if (typeof scopeToken !== 'string') throw new Error('夹具前置不成立：认领回执没带 scope_token');
      await successData(server, 'stratix_task_complete', {
        task_id: queued.id,
        summary: '缺省开关下的令牌交付',
        scope_token: scopeToken,
      });
      expect(service.store.getState().tasks?.find((item) => item.id === queued.id)).toMatchObject({ status: 'completed' });
    } finally {
      if (previous === undefined) delete process.env[DISPATCH_WAKE_ENV_VAR];
      else process.env[DISPATCH_WAKE_ENV_VAR] = previous;
    }
  });

  test('worker 进程真退出没报结局 ⇒ 任务收尾 failed + worker_exited_without_result + attempts+1（FIX4b · R3-02）', async () => {
    rigR = rig(true, { realWorkerExit: true });
    const { root, service, spawns, lines, server } = rigR;
    seedPool(root);
    const queued = enqueuePullTask(rigR);
    const pump = service.dispatchPump;
    if (pump === null) throw new Error('夹具前置不成立：泵没起来');
    const report = await pump.tick();
    if (report === null) throw new Error('夹具前置不成立：这一拍被跳过了');
    expect(spawns).toHaveLength(1);
    // 真进程在跑（窗口 200ms < 300ms 的子进程寿命 ⇒ 唤醒已成功返回，退出在后面发生）。
    const prompt = spawns[0].args[spawns[0].args.length - 1];
    const match = /（密钥 ([^）]+)）/.exec(prompt);
    if (match === null) throw new Error('夹具前置不成立：prompt 里没有票密钥段');
    // worker 先认领（真实次序：开工前先认领），然后进程自己退出（没调 complete / fail）。
    const claim = await successData(server, 'stratix_task_claim', { wake_ticket: match[1], claim: true });
    expect(service.store.getState().tasks?.find((item) => item.id === queued.id)).toMatchObject({
      status: 'running',
      pipeline: { attempts: 1 },
    });
    const claimEpoch = claim.claim_epoch;
    if (typeof claimEpoch !== 'number') throw new Error('夹具前置不成立：认领回执没带 claim_epoch');
    // 等 300ms 的子进程退出 + 泵的退出上报落地（fire-and-forget，要轮询）。
    await until(() => service.store.getState().tasks?.find((item) => item.id === queued.id)?.status === 'failed', '等退出收尾');
    const failed = service.store.getState().tasks?.find((item) => item.id === queued.id);
    expect(failed).toMatchObject({ status: 'failed', pipeline: { attempts: claimEpoch + 1 } });
    expect(String(failed?.output)).toContain('worker_exited_without_result');
    expect(String(failed?.output)).toContain('worker 干了一半就退出');
    // 泵把这次收尾记进了自己的日志（worker 进程退出 … 收尾=failed）。
    expect(lines.some((line) => line.includes('worker 进程退出') && line.includes('收尾=failed'))).toBe(true);
  });

  test('旧任务占位反例（SAC FIX5 · R4-01）：等副驾的在办不占槽位 —— 第二张票认领回的是新任务，不是旧任务的回执', async () => {
    rigR = rig(true, { tuning: { poolWakeIntervalMs: 0 } });
    const { root, service, spawns, server } = rigR;
    seedPool(root);
    const first = enqueuePullTask(rigR);
    const pump = service.dispatchPump;
    if (pump === null) throw new Error('夹具前置不成立：泵没起来');

    // 第一拍：唤醒 → worker 认领 → 阻塞提问（needs_copilot：仍 running、认领还在，泵的槽位已为它腾出）
    await pump.tick();
    await until(() => spawns.length > 0, '等第一次唤醒');
    const claim1 = await successData(server, 'stratix_task_claim', { wake_ticket: promptSecret(spawns[0]), claim: true });
    expect(claim1.task_id).toBe(first.id);
    const scopeToken1 = claim1.scope_token;
    if (typeof scopeToken1 !== 'string') throw new Error('夹具前置不成立：认领回执没带 scope_token');
    await successData(server, 'stratix_task_question', {
      task_id: first.id,
      question: '等副驾拍板基点分支',
      blocking: true,
      scope_token: scopeToken1,
    });
    expect(service.store.getState().tasks?.find((item) => item.id === first.id)).toMatchObject({
      status: 'running',
      pipeline: { stage: 'needs_copilot' },
    });

    // 泵腾了槽位：入队新任务，第二拍叫醒同一个 worker（票绑定新任务）
    const second = enqueuePullTask(rigR);
    await pump.tick();
    await until(() => spawns.length > 1, '等第二次唤醒');
    const secret2 = promptSecret(spawns[1]);

    // 反例断言（评审 §3.1 验收）：带第二张票认领 ⇒ 回执是新任务；旧任务的回执顶不掉它。
    // 修前的病：认领入口把 needs_copilot 算在办 ⇒ 短路回旧任务回执，新任务永远领不到。
    const claim2 = await successData(server, 'stratix_task_claim', { wake_ticket: secret2, claim: true });
    expect(claim2.task_id).toBe(second.id);
    // 旧任务原样：仍在 needs_copilot 等回答，没被第二张票碰过
    expect(service.store.getState().tasks?.find((item) => item.id === first.id)).toMatchObject({
      status: 'running',
      pipeline: { stage: 'needs_copilot' },
    });
  });
});

/** 票形状留痕：wake 端口与 adapter 的合同类型（本文件经 shim 与 prompt 间接消费它）。 */
export type { IssuedWakeTicket };
