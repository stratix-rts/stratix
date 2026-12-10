/**
 * 探针：**dsh 模型端点接线的真机往返**（@since task_219）。
 *
 * 用法：
 *   npx tsx scripts/dsh-endpoint-smoke.ts
 *
 * ============ 验的是接线，不是模型能力 ============
 * 上游是本脚本自己起的**本机 OpenAI 兼容桩**（127.0.0.1 临时端口）—— 桩回固定文本，或回一个
 *   `write` 工具调用。所以这个探针证明的是「**端点配置 → 覆盖层 → dsh → 桩上游**」这条链路真的通了：
 *   凭据按**变量名**解析、模型 id 落到请求体、事件流成形状、缺凭据如实失败、取消杀得干净、
 *   工具回路真的落文件、会话能恢复 —— **不是**模型能力（真模型一个字都没跑）。
 *
 * ============ 诚实口径 ============
 *   - 桩上游 ⇒ 不是真实模型；真实模型的问答质量不在本探针的验收面里；
 *   - 凭据是**假值**（给本机桩用的假 token）：脚本**不打印它**，只打印「是否匹配」；
 *   - 任一项失败 ⇒ 进程退出码非 0；`dsh` 不在 PATH 上 ⇒ 退出码 3
 *     （前置条件不满足，**不是**通过）。
 *
 * ============ 上游限流（@since mission_1796622577507_9）============
 *   第 8 项检查把桩切到 **429 模式**（`STUB_STATUS=429`；也可在启动时用同名环境变量直接指定）：
 *   `POST /v1/chat/completions` 一律回 HTTP 429 + 「Token Plan 用量上限 (2056)」错误信封
 *   ⇒ 真实 dsh + 真实 adapter / runtime 必须把它归一成 `error{rate_limited, quota_exhausted}`
 *   （没有 done、进程退出）。这一轮的 dsh stdout 原始行与 stderr 尾巴会原样打印出来供誊夹具
 *   （桩是假的、凭据是假值 ⇒ 打印物里不含任何密钥）。
 *
 * ============ 用的是本单的真实代码 ============
 *   parseDshModelEndpoint → createDshAdapter → createCliTransport → createNodeProcessFactory，
 *   真实 dsh 二进制（PATH 上的 `dsh`，本机 0.2.2-rc.5），隔离的 DSH_HOME 与临时工作目录。
 */

import { execFile, execFileSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';

import { createDshAdapter } from '../src/app/services/cli-transport/adapters/dsh';
import {
  parseDshModelEndpoint,
  renderDshModelEndpointPatch,
  type DshModelEndpoint,
} from '../src/app/services/cli-transport/dsh-endpoint';
import { ensureDshEndpointPatch } from '../src/app/services/cli-transport/dsh-endpoint-patch-node';
import { createNodeProcessFactory } from '../src/app/services/cli-transport/node-process';
import { createCliTransport } from '../src/app/services/cli-transport/runtime';
import type {
  ProcessFactory,
  SpawnOptions,
  TransportEvent,
} from '../src/app/services/cli-transport/transport';

// ============================================================================
// 常量
// ============================================================================

/** 凭据**环境变量名**（值是假 token；脚本不打印它）。 */
const CRED_ENV = 'STRATIX_DSH_SMOKE_KEY';
/** 凭据**假值**（只用来与桩收到的 Authorization 比对 ⇒ 只打印「是否匹配」）。 */
const CRED_VALUE = 'stratix-smoke-dummy';
/** 桩回给普通轮次的文本。 */
const STUB_TEXT = 'STUB_TEXT_OK';
/** 桩在工具回路第二轮回的文本。 */
const STUB_TOOL_DONE_TEXT = 'STUB_WRITE_DONE';
/** 工具回路里桩让 dsh 写的文件名与内容。 */
const STUB_FILE_NAME = 'stub-proof.txt';
const STUB_FILE_CONTENT = 'stub-proof-content-from-tool-call';

/**
 * 桩的应答状态（@since mission_1796622577507_9）：`200` = 正常 SSE；`429` = 上游限流
 * （`POST /v1/chat/completions` 一律回 HTTP 429 + 配额耗尽信封，其余路径照旧）。
 * 初值取自环境变量 `STUB_STATUS`（缺省 200）；第 8 项检查跑到自己时把桩切到 429。
 */
type StubStatus = 200 | 429;

/**
 * 桩在 429 模式下回的错误信封 —— OpenAI 兼容网关 → MiniMax Token Plan 的真实事故文案
 * （2026-12-07 13:46，任务 task_1796622352956_1 的失败原因原文；厂商码 2056 在括号里）。
 */
const STUB_429_BODY = {
  error: {
    message: '已达到 Token Plan 用量上限：请升级 Token Plan 套餐或购买积分补充用量。 (2056)',
    type: 'rate_limit_error',
    param: '',
    code: null,
  },
};

// ============================================================================
// 本机 OpenAI 兼容桩
// ============================================================================

/** 桩收到的一次请求的摘要（**不含** Authorization 的值 —— 只记「有没有」与「匹不匹配」）。 */
interface StubRequestRecord {
  readonly method: string;
  readonly path: string;
  readonly model: string;
  readonly stream: boolean;
  readonly authPresent: boolean;
  readonly authMatches: boolean;
  /** 桩给这次请求回的 HTTP 状态（200 = 正常 SSE；429 = 上游限流，@since mission_1796622577507_9）。 */
  readonly status: number;
}

/** 从请求体里刨出「用户任务文本」（桩据此决定回什么）。 */
function extractTaskText(body: unknown): string {
  const messages = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(messages)) return '';
  const parts: string[] = [];
  for (const message of messages) {
    const record = message as { role?: unknown; content?: unknown };
    if (record.role !== 'user') continue;
    if (typeof record.content === 'string') parts.push(record.content);
    else if (Array.isArray(record.content)) {
      for (const piece of record.content) {
        const text = (piece as { text?: unknown })?.text;
        if (typeof text === 'string') parts.push(text);
      }
    }
  }
  return parts.join('\n');
}

/** SSE chunk（OpenAI Chat Completions 的流式形状）。 */
function sseChunk(model: string, delta: unknown, finishReason: string | null): string {
  return `data: ${JSON.stringify({
    id: 'chatcmpl-stub',
    object: 'chat.completion.chunk',
    created: 0,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

/** 桩服务器（127.0.0.1 临时端口）。 */
interface StubServer {
  readonly port: number;
  readonly requests: StubRequestRecord[];
  /** 切换应答状态（@since mission_1796622577507_9；第 8 项检查用）。 */
  setStatus(status: StubStatus): void;
  close(): Promise<void>;
}

/**
 * 解析桩的初始应答状态：未设置 / `200` ⇒ 200；`429` ⇒ 429；其它值 ⇒ 抛错（**不静默降级**）。
 * why 抛而不忽略：`STUB_STATUS` 写错时若默默当成 200，第 8 项之前的那几项会在 200 下照常通过，
 *   让人误以为跑过 429 模式 —— 前置条件不满足就当场说出来。
 */
function parseStubStatus(raw: string | undefined): StubStatus {
  const text = (raw ?? '').trim();
  if (text.length === 0 || text === '200') return 200;
  if (text === '429') return 429;
  throw new Error('STUB_STATUS 只支持 429 / 200（缺省 200）');
}

async function startStub(): Promise<StubServer> {
  const requests: StubRequestRecord[] = [];
  let status: StubStatus = parseStubStatus(process.env.STUB_STATUS);
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    req.on('end', () => {
      let body: unknown = {};
      try {
        body = JSON.parse(raw);
      } catch {
        body = {};
      }
      const model = typeof (body as { model?: unknown })?.model === 'string'
        ? ((body as { model: string }).model)
        : '';
      const authorization = req.headers['authorization'];
      const authValue = typeof authorization === 'string' ? authorization : '';
      // 桩只对 chat/completions 这一个端点回 429（其余路径照旧 —— 探针只打这一个端点，口径写死便于核对）。
      const isChatCompletions =
        req.method === 'POST' && (req.url ?? '').split('?')[0] === '/v1/chat/completions';

      requests.push({
        method: req.method ?? '',
        path: req.url ?? '',
        model,
        stream: (body as { stream?: unknown })?.stream === true,
        authPresent: authValue.length > 0,
        authMatches: authValue === `Bearer ${CRED_VALUE}`,
        status: status === 429 && isChatCompletions ? 429 : 200,
      });

      // —— 429 模式（@since mission_1796622577507_9）：chat/completions 一律回上游限流 ——
      if (status === 429 && isChatCompletions) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(STUB_429_BODY));
        return;
      }

      const taskText = extractTaskText(body);
      const messages = (body as { messages?: unknown })?.messages;
      const hasToolResult =
        Array.isArray(messages) &&
        messages.some((message) => (message as { role?: unknown })?.role === 'tool');

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      // —— 挂起轮：只发首个 chunk 就不结束（验取消路径）——
      if (taskText.includes('SMOKE_STUB_HANG')) {
        res.write(sseChunk(model, { role: 'assistant', content: 'STUB_HANG' }, null));
        req.on('close', () => {
          /* 客户端断开了：连接自然收掉 */
        });
        return;
      }

      // —— 工具轮：第一轮回 write 工具调用；第二轮（已有 role:'tool' 消息）回文本 ——
      if (taskText.includes('STUB_WRITE') && !hasToolResult) {
        const args = JSON.stringify({ file_path: STUB_FILE_NAME, content: STUB_FILE_CONTENT });
        res.write(
          sseChunk(
            model,
            {
              role: 'assistant',
              tool_calls: [
                {
                  index: 0,
                  id: 'call-stub-1',
                  type: 'function',
                  function: { name: 'write', arguments: args },
                },
              ],
            },
            null
          )
        );
        res.write(sseChunk(model, {}, 'tool_calls'));
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const text = taskText.includes('STUB_WRITE') ? STUB_TOOL_DONE_TEXT : STUB_TEXT;
      res.write(sseChunk(model, { role: 'assistant', content: text }, null));
      res.write(sseChunk(model, {}, 'stop'));
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : 0;
  return {
    port,
    requests,
    setStatus: (next: StubStatus): void => {
      status = next;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

/**
 * `ps -eo args` 里含指定片段的进程行（「杀树干净 / 进程已退出」的证据）。
 * ps 自身失败 ⇒ 没有残留行（与第 5 项的既有口径一致：这里只数得出残留，数不出「ps 坏了」）。
 */
function processesMatching(fragment: string): string[] {
  let psOutput = '';
  try {
    psOutput = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  } catch (error) {
    psOutput = `（ps 失败：${error instanceof Error ? error.message : String(error)}）`;
  }
  return psOutput.split('\n').filter((line) => line.includes(fragment));
}

// ============================================================================
// 小工具
// ============================================================================

/** 等一会儿（ms）。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 收完整条事件流。 */
async function collectEvents(
  transport: ReturnType<typeof createCliTransport>,
  prompt: string,
  options?: SpawnOptions
): Promise<TransportEvent[]> {
  const events: TransportEvent[] = [];
  for await (const event of transport.spawn(prompt, options)) events.push(event);
  return events;
}

/** 事件的类型序列（打印用）。 */
function typeSequence(events: readonly TransportEvent[]): string {
  return events.map((event) => event.type).join(' → ');
}

/** 找出 message 事件的文本。 */
function messageTexts(events: readonly TransportEvent[]): string[] {
  return events
    .filter((event): event is Extract<TransportEvent, { readonly type: 'message' }> => event.type === 'message')
    .map((event) => event.text);
}

/** 找出 error 事件的文案。 */
function errorMessages(events: readonly TransportEvent[]): string[] {
  return events
    .filter((event): event is Extract<TransportEvent, { readonly type: 'error' }> => event.type === 'error')
    .map((event) => event.message);
}

/** 检查结果（一行一項）。 */
interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly evidence: string;
}

const checks: CheckResult[] = [];

/** 记一条检查结果。 */
function record(name: string, ok: boolean, evidence: string): void {
  checks.push({ name, ok, evidence });
  const mark = ok ? 'PASS' : 'FAIL';
  console.log(`[${mark}] ${name} —— ${evidence}`);
}

// ============================================================================
// 主流程
// ============================================================================

async function main(): Promise<number> {
  // —— 前置条件：dsh 在 PATH 上 ——
  let dshVersion = '';
  try {
    dshVersion = execFileSync('dsh', ['--version'], { encoding: 'utf8' }).trim();
  } catch {
    console.error('前置条件不满足：PATH 上找不到 dsh（退出码 3；这不是通过）');
    console.error('  装法：mise install @deepseek-ai/dsh  或  npm i -g @deepseek-ai/dsh');
    return 3;
  }
  console.log(`dsh 版本：${dshVersion}`);

  // —— 临时目录（DSH_HOME / 工作目录 / 覆盖层落点）——
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'stratix-dsh-smoke-'));
  const dshHome = path.join(tmpRoot, 'dsh-home');
  const workspace = path.join(tmpRoot, 'workspace');
  const patchDir = path.join(tmpRoot, 'patch');
  mkdirSync(dshHome, { recursive: true });
  mkdirSync(workspace, { recursive: true });

  const stub = await startStub();
  console.log(`桩上游：http://127.0.0.1:${stub.port}/v1（临时端口）`);

  // —— 端点配置（走**本单的真实解析器**）——
  const parsed = parseDshModelEndpoint(
    JSON.stringify({
      provider: 'openai-gateway',
      displayName: 'smoke stub gateway',
      api: 'openai-completions',
      baseURL: `http://127.0.0.1:${stub.port}/v1`,
      model: 'stub-model-1',
      apiKeyEnv: CRED_ENV,
      contextWindow: 200000,
      maxTokens: 32000,
    })
  );
  if (!parsed.ok) {
    console.error(`端点配置解析失败：${parsed.error}`);
    await stub.close();
    return 1;
  }
  const endpoint: DshModelEndpoint = parsed.endpoint;

  // —— adapter / transport（**本单的真实接线**）——
  const adapter = createDshAdapter({
    dshRunner: 'local',
    dshModelEndpoint: endpoint,
    dshPatchDir: patchDir,
  });
  /**
   * 真实工厂（pidNamespace: true）。
   * 外层套一个 tee：**只为把原始行留下来誊夹具**（传输层只给公共事件，不给原始行）；
   * stdout 的 NDJSON 行是 task_219 的夹具来源，stderr 行是第 8 项（上游 429，
   * @since mission_1796622577507_9）的夹具来源。底层仍是真实的
   * `createNodeProcessFactory({ pidNamespace: true })` —— 进程生命周期零变化。
   */
  const baseFactory = createNodeProcessFactory({ pidNamespace: true });
  const capturedRawLines: string[] = [];
  const capturedStderrLines: string[] = [];
  const factory: ProcessFactory = (command, args, options) => {
    const handle = baseFactory(command, args, options);
    /** 同一个 tee：留一行、传一行（读的节奏仍由传输层决定）。 */
    const tee = (lines: AsyncIterable<string>, sink: string[]): AsyncGenerator<string> =>
      (async function* (): AsyncGenerator<string> {
        for await (const line of lines) {
          sink.push(line);
          yield line;
        }
      })();
    return {
      ...handle,
      stdout: tee(handle.stdout, capturedRawLines),
      stderr: tee(handle.stderr, capturedStderrLines),
    };
  };
  const transport = createCliTransport(adapter, { factory });

  const spawnEnv: Record<string, string> = { DSH_HOME: dshHome };
  const spawnOptions: SpawnOptions = { env: spawnEnv, cwd: workspace };

  // 凭据：设进**本进程**环境 ⇒ 子进程继承（Stratix 自己不读它的值）。
  process.env[CRED_ENV] = CRED_VALUE;

  try {
    // ======================================================================
    // 1. argv + 覆盖层文件
    // ======================================================================
    const args = adapter.buildArgs('SMOKE_TEXT');
    const expectedArgs = [
      '--profile',
      'headless',
      '--patch',
      path.join(patchDir, 'model-endpoint.patch.yml'),
      '--json',
      'SMOKE_TEXT',
    ];
    const argvOk = JSON.stringify(args) === JSON.stringify(expectedArgs);
    const patchPath = await ensureDshEndpointPatch({ patchDir, endpoint });
    const patchExists = existsSync(patchPath);
    const patchContent = patchExists ? readFileSync(patchPath, 'utf-8') : '';
    const patchOk = patchContent === renderDshModelEndpointPatch(endpoint);
    record(
      '1. argv 与覆盖层文件',
      argvOk && patchExists && patchOk,
      `argv=${JSON.stringify(args)}；覆盖层存在=${patchExists}、内容等于渲染结果=${patchOk}`
    );

    // ======================================================================
    // 2 + 3. 凭据按变量名 + 事件流
    // ======================================================================
    const requestsBefore = stub.requests.length;
    const rawBefore = capturedRawLines.length;
    const startedAt = Date.now();
    const events = await collectEvents(transport, 'SMOKE_TEXT', spawnOptions);
    const elapsedMs = Date.now() - startedAt;
    const roundRequests = stub.requests.slice(requestsBefore);
    const rawRound = capturedRawLines.slice(rawBefore);
    const firstRequest = roundRequests[0];

    const credentialOk =
      firstRequest !== undefined &&
      firstRequest.authPresent &&
      firstRequest.authMatches &&
      firstRequest.method === 'POST' &&
      firstRequest.path === '/v1/chat/completions' &&
      firstRequest.model === endpoint.model &&
      firstRequest.stream === true;
    record(
      '2. 凭据按变量名解析',
      credentialOk,
      firstRequest === undefined
        ? '桩没收到请求'
        : `桩收到 ${firstRequest.method} ${firstRequest.path}；model 与配置一致=${firstRequest.model === endpoint.model}；stream=${firstRequest.stream}；Authorization 存在=${firstRequest.authPresent}；与变量值一致=${firstRequest.authMatches}（值不打印）`
    );

    const sessionEvent = events.find((event) => event.type === 'session');
    const doneEvent = events.find((event) => event.type === 'done');
    const texts = messageTexts(events);
    const eventOk =
      sessionEvent !== undefined &&
      sessionEvent.type === 'session' &&
      sessionEvent.sessionId.length > 0 &&
      doneEvent !== undefined &&
      doneEvent.type === 'done' &&
      doneEvent.exitCode === 0 &&
      texts.length > 0 &&
      texts[texts.length - 1] === STUB_TEXT;
    record(
      '3. 事件流（session / done / message）',
      eventOk,
      `事件序列=${typeSequence(events)}；sessionId 非空=${sessionEvent?.type === 'session' && sessionEvent.sessionId.length > 0}；done.exitCode=${doneEvent?.type === 'done' ? doneEvent.exitCode : '无'}；最后一条 message=${JSON.stringify(texts[texts.length - 1] ?? null)}；耗时=${elapsedMs}ms`
    );
    const sessionId = sessionEvent?.type === 'session' ? sessionEvent.sessionId : undefined;

    // ======================================================================
    // 4. 缺凭据 ⇒ 如实失败
    // ======================================================================
    const savedCredential = process.env[CRED_ENV];
    delete process.env[CRED_ENV];
    const missingEvents = await collectEvents(transport, 'SMOKE_TEXT', spawnOptions);
    if (savedCredential !== undefined) process.env[CRED_ENV] = savedCredential;
    const missingErrors = errorMessages(missingEvents);
    const hasDone = missingEvents.some((event) => event.type === 'done');
    const missingCredentialSeen = missingErrors.some((message) =>
      message.includes('MISSING_CREDENTIAL')
    );
    record(
      '4. 缺凭据如实失败（不假成功）',
      !hasDone && missingErrors.length > 0 && missingCredentialSeen,
      `事件序列=${typeSequence(missingEvents)}；有 done=${hasDone}；stderr/错误尾巴含 MISSING_CREDENTIAL=${missingCredentialSeen}；错误文案=${JSON.stringify(missingErrors.map((message) => message.slice(0, 200)))}`
    );

    // ======================================================================
    // 5. 取消 ⇒ aborted + 杀树干净
    // ======================================================================
    const controller = new AbortController();
    const pending = collectEvents(transport, 'SMOKE_STUB_HANG', {
      ...spawnOptions,
      signal: controller.signal,
    });
    await delay(2000);
    controller.abort();
    const abortedEvents = await pending;
    const abortedOk = abortedEvents.some(
      (event) => event.type === 'error' && event.code === 'aborted'
    );
    await delay(1000);
    const leftover = processesMatching(patchDir);
    record(
      '5. 取消（aborted + 杀树干净）',
      abortedOk && leftover.length === 0,
      `事件序列=${typeSequence(abortedEvents)}；aborted=${abortedOk}；1 秒后仍带覆盖层路径的进程数=${leftover.length}${leftover.length > 0 ? `（${leftover[0]?.slice(0, 120)}）` : ''}`
    );

    // ======================================================================
    // 6. 工具回路（write 真落文件）
    // ======================================================================
    const toolEvents = await collectEvents(transport, 'STUB_WRITE ...', spawnOptions);
    const toolUse = toolEvents.find((event) => event.type === 'tool_use');
    const toolResult = toolEvents.find((event) => event.type === 'tool_result');
    const proofPath = path.join(workspace, STUB_FILE_NAME);
    const proofExists = existsSync(proofPath);
    const proofContent = proofExists ? readFileSync(proofPath, 'utf-8') : '';
    const toolOk =
      toolUse !== undefined &&
      toolUse.type === 'tool_use' &&
      toolUse.tool === 'write' &&
      toolResult !== undefined &&
      toolResult.type === 'tool_result' &&
      proofExists &&
      proofContent === STUB_FILE_CONTENT;
    record(
      '6. 工具回路（tool_use / tool_result / 文件真落盘）',
      toolOk,
      `事件序列=${typeSequence(toolEvents)}；tool_use.tool=${toolUse?.type === 'tool_use' ? toolUse.tool : '无'}；tool_result=${toolResult?.type === 'tool_result' ? '有' : '无'}；${STUB_FILE_NAME} 落盘=${proofExists}、内容匹配=${proofContent === STUB_FILE_CONTENT}`
    );

    // ======================================================================
    // 7. 会话恢复（turn: 2）
    // ======================================================================
    let turnEvidence = '（没拿到 sessionId，跳过）';
    let turnOk = false;
    if (sessionId) {
      const handle = factory(
        'dsh',
        adapter.buildArgs('SMOKE_TEXT', { sessionId }),
        { cwd: workspace, env: spawnEnv }
      );
      const rawLines: string[] = [];
      for await (const line of handle.stdout) rawLines.push(line);
      const exitCode = await handle.exit;
      const turnStart = rawLines.find((line) => line.includes('"phase":"turn_start"'));
      turnOk = turnStart !== undefined && /"turn":2/.test(turnStart);
      turnEvidence = `复用 sessionId 续跑（exit=${exitCode}）；turn_start 原始行=${JSON.stringify(turnStart?.slice(0, 200) ?? null)}`;
    }
    record('7. 会话恢复（turn: 2）', turnOk, turnEvidence);

    // ======================================================================
    // 8. 上游 429 ⇒ 归一成限流（@since mission_1796622577507_9）
    // ======================================================================
    // 桩切到 429 模式：chat/completions 一律回「Token Plan 用量上限 (2056)」。
    // 事故（2026-12-07 13:46）：同一句话以前被 dsh adapter 归成 cli_error ⇒ 不进熔断。
    stub.setStatus(429);
    const rateRequestsBefore = stub.requests.length;
    const rateRawBefore = capturedRawLines.length;
    const rateStderrBefore = capturedStderrLines.length;
    const rateStartedAt = Date.now();
    const rateEvents = await collectEvents(transport, 'SMOKE_TEXT', spawnOptions);
    const rateElapsedMs = Date.now() - rateStartedAt;
    const rateRequests = stub.requests.slice(rateRequestsBefore);
    const rateRaw = capturedRawLines.slice(rateRawBefore);
    const rateStderr = capturedStderrLines.slice(rateStderrBefore);
    stub.setStatus(200);
    const rateLimitError = rateEvents.find(
      (event): event is Extract<TransportEvent, { readonly type: 'error' }> =>
        event.type === 'error' && event.code === 'rate_limited'
    );
    const rateHasDone = rateEvents.some((event) => event.type === 'done');
    const rateEvidence = rateLimitError?.evidence ?? '';
    const rateKind = rateLimitError?.rateLimitKind;
    await delay(1000);
    const rateLeftover = processesMatching(patchDir);
    const rateRequests429 = rateRequests.filter((request) => request.status === 429).length;
    const rateOk =
      rateRequests429 > 0 &&
      rateRequests429 === rateRequests.length &&
      rateLimitError !== undefined &&
      rateKind === 'quota_exhausted' &&
      rateEvidence.includes('2056') &&
      !rateHasDone &&
      rateLeftover.length === 0;
    record(
      '8. 上游 429 归一成限流',
      rateOk,
      `桩收到 ${rateRequests.length} 个请求、其中回 429 的=${rateRequests429}；事件序列=${typeSequence(rateEvents)}；有 rate_limited=${rateLimitError !== undefined}；rateLimitKind=${rateKind ?? '无'}；evidence 含 2056=${rateEvidence.includes('2056')}；有 done=${rateHasDone}；1 秒后仍带覆盖层路径的进程数=${rateLeftover.length}；耗时=${rateElapsedMs}ms`
    );

    // —— 第 8 项那轮的 dsh 原始输出（供誊夹具；桩是假的、凭据是假值 ⇒ 不含任何密钥）——
    console.log('--- 第 8 步那轮的 dsh stdout 原始行（NDJSON 原文，供夹具誊写）---');
    for (const line of rateRaw) console.log(line);
    console.log('--- 第 8 步那轮的 dsh stderr 尾巴（原文，供夹具誊写）---');
    for (const line of rateStderr) console.log(line);
    console.log(`--- 第 8 步那轮：stdout ${rateRaw.length} 行、stderr ${rateStderr.length} 行 ---`);

    // —— 桩的请求摘要 + 原始 NDJSON（供夹具誊写；**不含** Authorization 的值）——
    console.log('--- 第 3 步那轮的桩请求摘要（method / path / model / stream / authPresent / authMatches / status）---');
    console.log(JSON.stringify(roundRequests, null, 2));
    console.log('--- 第 3 步那轮的原始 NDJSON（stdout 原文，供夹具誊写）---');
    for (const line of rawRound) console.log(line);
    console.log('--- 全部轮次的桩请求摘要 ---');
    console.log(JSON.stringify(stub.requests, null, 2));
  } finally {
    await stub.close();
  }

  const failed = checks.filter((check) => !check.ok);
  console.log('');
  console.log('=== 汇总 ===');
  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} | ${check.name} | ${check.evidence}`);
  }
  console.log(`共 ${checks.length} 项，失败 ${failed.length} 项。`);
  return failed.length === 0 ? 0 : 1;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error('探针自身异常：', error);
    process.exitCode = 1;
  }
);
