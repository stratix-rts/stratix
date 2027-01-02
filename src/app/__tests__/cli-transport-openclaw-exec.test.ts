/**
 * 单测：openclaw 通道的**嵌入式 exec 形态**（SAC B06a，开关 `STRATIX_OPENCLAW_EXEC` 缺省关）。
 *
 * 背景：缺省（网关路径）下 `openclaw agent --message … --json` 的本地进程只是网关的客户端，真正干活的
 *   agent run 在网关那边 —— worker 落不进 Stratix 给这次 spawn 建的 bwrap，取消之后还得显式 chat.abort。
 *   开关打开后改走 `openclaw agent exec`：agent 循环就在这个 CLI 进程里，它起的 shell 是它的子进程。
 *
 * 覆盖：
 *   1. argv（exec 形态）—— 逐项、`--cwd` 与派单 cwd 同源、prompt 走位置参数（`--` 之后原样一项）；
 *   2. `--config-override` 的内容 —— 与合同逐项一致、每次调用给新对象；
 *   3. 信封解析 —— usage / costUsd / error / 超时归类 / 不上送 session；
 *   4. 退出码 2 ⇒ 超时；
 *   5. **开关关 ⇒ argv 与现状逐项相同**；gateway 的 agentMeta 用量 / 实跑 model 进入事件；
 *   6. runtime（内存替身）—— TMPDIR / TSX_DISABLE_CACHE 钉死、不挂中止钩子、用量带到 done 与日志；
 *   7. `parseExitCode` 钩子的 runtime 契约（与具体 CLI 无关）；
 *   8. runtime（真进程：真实 child_process + 磁盘上的假 openclaw）—— 子进程**实际**拿到的 cwd / TMPDIR。
 *
 * 禁止事项：
 *   1. 真拉 openclaw —— 真机门禁是 scripts/sac-openclaw-exec-gate.sh（由父会话跑）；本文件的「真进程」
 *      跑的是磁盘上的假脚本；
 *   2. 读宿主 process.env 的开关 —— 本文件一律显式注入 adapter 参数；少数优先级用例会临时改
 *      STRATIX_CLI_ENV / OPENCLAW_CONFIG_PATH，都在 finally 里还原。
 */

import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  createCliTransport,
  createNodeProcessFactory,
  createOpenclawAdapter,
  buildPidNamespaceInvocation,
  readHostPidNamespace,
  type CliAdapter,
  type ProcessFactory,
  type TransportEvent,
} from '../services/cli-transport';
import {
  OPENCLAW_EXEC_DENIED_TOOLS,
  OPENCLAW_EXEC_EXIT_TIMEOUT,
  OPENCLAW_EXEC_TIMEOUT_MESSAGE,
  buildOpenclawExecArgs,
  openclawExecConfigOverride,
  openclawExecExitEvent,
  parseOpenclawExecOutput,
  parseOpenclawExecUsage,
  parseOpenclawOutput,
} from '../services/cli-transport/adapters/openclaw';
import { CLI_ENV_JSON_VAR } from '../services/cli-transport/spawn-env';
import { MAX_STDERR_TAIL, getRemoteStopHooks, type SpawnOptions } from '../services/cli-transport/transport';

import { collect, createFakeProcessFactory } from './helpers/fake-process';

// ============================================================================
// 夹具
// ============================================================================

/** 任务 worktree（派单 cwd）。 */
const WORKTREE = '/data/task-workspaces/task-1';
/** 角色绑定的模型（原样透传，不解释）。 */
const MODEL = 'provider/role-model-1';
/** 合同里 `--config-override` 的 JSON 串（与 openclawExecConfigOverride() 的序列化逐字相同）。 */
const OVERRIDE_JSON = JSON.stringify(openclawExecConfigOverride());
/** 未显式覆盖时，argv 应使用进程环境配置；连它也没有才回退到当前用户 home。 */
const DEFAULT_CONFIG_PATH =
  process.env.OPENCLAW_CONFIG_PATH ?? path.join(os.homedir(), '.openclaw', 'openclaw.json');

/** 成功信封里的可见回复。 */
const TEXT = '做完了：README 已改成中文';
/** 成功信封里的用量。 */
const USAGE = { input: 120, output: 30, total: 150 };
/**
 * 信封自报的**实跑模型**（@since task_1797910368377_15）——
 *   exec 信封顶层那个 `model` 字段会随事件上送（模型事实面的「实跑」来源）。
 *   why 另起一个常量（不复用上面那个 MODEL）：上面那个是**请求的**（名义），
 *   这个是**回执自报的**（实跑）—— 两个角色不能共用一个名字（否则读代码的人分不清）。
 */
const ENVELOPE_MODEL = 'provider/envelope-actual-model';

/**
 * 造一份 exec 信封（字段形状照上游 classifyAgentExecResult：文本在顶层 `final`、用量在顶层
 * `usage` / `costUsd`）。`overrides` 里给 undefined 的键 JSON.stringify 会直接丢掉 —— 用来测「没给」。
 */
function execEnvelope(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    status: 'ok',
    final: TEXT,
    payloads: [{ type: 'text', text: TEXT }],
    usage: { input: 120, output: 30, total: 150 },
    costUsd: 0.0012,
    model: ENVELOPE_MODEL,
    provider: 'stub',
    sessionId: 'sess-once-1',
    ...overrides,
  });
}

/**
 * 失败信封：`final` 为空、没有可见 payload（上游失败时的常态），带 `error: {message, kind}`。
 * 状态缺省 `error`（超时的那条由调用方覆盖成 `timeout`）。
 */
function errorEnvelope(
  error: Record<string, unknown>,
  overrides: Record<string, unknown> = {}
): string {
  return execEnvelope({ status: 'error', final: '', payloads: [], error, ...overrides });
}

const GATEWAY_AGENT_META = {
  sessionId: 'sess-gateway-1',
  provider: 'newapi',
  model: 'glm-5.3-flash',
  usage: { input: 42_436, output: 1_105, cacheRead: 65_408, cacheWrite: 0, total: 108_949 },
  costUsd: 0,
};

function gatewayEnvelope(
  options: {
    readonly agentMeta?: Record<string, unknown> | null;
    readonly payloads?: readonly Record<string, unknown>[];
    readonly aborted?: boolean;
    readonly error?: Record<string, unknown>;
  } = {}
): string {
  const agentMeta = options.agentMeta === undefined ? GATEWAY_AGENT_META : options.agentMeta;
  return JSON.stringify({
    runId: 'run-gateway-1',
    status: 'ok',
    summary: 'completed',
    result: {
      payloads: options.payloads ?? [{ text: TEXT }],
      meta: {
        durationMs: 17,
        ...(agentMeta === null ? {} : { agentMeta }),
        aborted: options.aborted ?? false,
      },
      ...(options.error === undefined ? {} : { error: options.error }),
    },
  });
}

/** 轮询直到条件成立（超时抛错）。 */
async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('等待条件超时');
}

/** 流里只该有一条 error，取出它。 */
function onlyError(events: readonly TransportEvent[]): Extract<TransportEvent, { readonly type: 'error' }> {
  expect(events).toHaveLength(1);
  const event = events[0];
  if (event === undefined || event.type !== 'error') throw new Error('应当恰好是一条 error 事件');
  return event;
}

/** argv 里某个旗标的下一个元素（没有那个旗标 ⇒ undefined）。 */
function flagValue(args: readonly string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

// ============================================================================
// 1. exec 形态：argv
// ============================================================================

describe('exec 形态：argv（纯函数）', () => {
  test('完整形状：agent exec --cwd <派单 cwd> --model <角色模型> --config <环境配置> --config-override <json> --json -- <prompt>', () => {
    expect(buildOpenclawExecArgs('把 README 改成中文', { cwd: WORKTREE, model: MODEL })).toEqual([
      'agent',
      'exec',
      '--cwd',
      WORKTREE,
      '--model',
      MODEL,
      '--config',
      DEFAULT_CONFIG_PATH,
      '--config-override',
      OVERRIDE_JSON,
      '--json',
      '--',
      '把 README 改成中文',
    ]);
  });

  test('没给 cwd / 模型（含 null）⇒ 不带 --cwd / --model（不造空值）', () => {
    expect(buildOpenclawExecArgs('你好')).toEqual([
      'agent',
      'exec',
      '--config',
      DEFAULT_CONFIG_PATH,
      '--config-override',
      OVERRIDE_JSON,
      '--json',
      '--',
      '你好',
    ]);
    expect(buildOpenclawExecArgs('你好', { model: null })).toEqual(buildOpenclawExecArgs('你好'));
    expect(buildOpenclawExecArgs('你好', { cwd: WORKTREE, model: null })).toEqual([
      'agent',
      'exec',
      '--cwd',
      WORKTREE,
      '--config',
      DEFAULT_CONFIG_PATH,
      '--config-override',
      OVERRIDE_JSON,
      '--json',
      '--',
      '你好',
    ]);
  });

  test('prompt 是最后一个元素、原样一个 argv 项：多行 / 引号 / 以 - 开头都不拆、不转义、不丢', () => {
    const prompts = [
      '--model 别的模型',
      '-p "x"',
      '{"a":1}\n第二行\n\n第四行',
      `单引号 ' 双引号 " 反斜杠 \\ 结尾是空格 `,
      '--',
    ];
    for (const prompt of prompts) {
      const args = buildOpenclawExecArgs(prompt, { cwd: WORKTREE });
      // agent exec --cwd <W> --config <path> --config-override <json> --json -- <prompt>
      expect(args).toHaveLength(11);
      expect(args[args.length - 2]).toBe('--');
      expect(args[args.length - 1]).toBe(prompt);
    }
  });

  test('不带网关路径的任何旗标：--local / --agent / --session-id / --message 一个都没有', () => {
    const args = createOpenclawAdapter({
      exec: true,
      local: true,
      agentId: 'ops',
      stopAgentId: 'worker',
    }).buildArgs('你好', { cwd: WORKTREE, model: MODEL, sessionId: '0f-uuid' });
    expect(args).toEqual(buildOpenclawExecArgs('你好', { cwd: WORKTREE, model: MODEL }));
    for (const flag of ['--local', '--agent', '--session-id', '--message']) {
      expect(args).not.toContain(flag);
    }
  });

  test('adapter 层：开了 exec 才走这套 argv；binary / 输出模式不变', () => {
    const exec = createOpenclawAdapter({ exec: true });
    expect(exec.binary).toBe('openclaw');
    expect(exec.outputMode).toBe('json');
    expect(exec.buildArgs('你好', { cwd: WORKTREE, model: MODEL })).toEqual(
      buildOpenclawExecArgs('你好', { cwd: WORKTREE, model: MODEL })
    );
    // 开关关着（缺省）：同一份入参走的是网关路径的 argv。
    expect(createOpenclawAdapter().buildArgs('你好', { cwd: WORKTREE, model: MODEL })).toEqual([
      'agent',
      '--model',
      MODEL,
      '--message',
      '你好',
      '--json',
    ]);
  });
});

// ============================================================================
// 1b. R2：配置路径与每轮独立 bootstrap
// ============================================================================

describe('R2：exec 配置路径与独立 bootstrap', () => {
  let sandbox = '';

  beforeEach(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ocexec-r2-'));
  });

  afterEach(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  test('--config 与 prepare 的 OPENCLAW_CONFIG_PATH 同源，位于 --model 后、--config-override 前', async () => {
    const configPath = path.join(sandbox, 'explicit config.json');
    const adapter = createOpenclawAdapter({
      exec: true,
      env: { OPENCLAW_CONFIG_PATH: path.join(sandbox, 'channel.json') },
    });
    const prepared = (await adapter.prepare?.({
      model: MODEL,
      env: { OPENCLAW_CONFIG_PATH: configPath },
    })) ?? {};
    const args = adapter.buildArgs('你好', prepared);

    expect(flagValue(args, '--config')).toBe(configPath);
    expect(prepared.env?.OPENCLAW_CONFIG_PATH).toBe(configPath);
    expect(args.indexOf('--model')).toBeLessThan(args.indexOf('--config'));
    expect(args.indexOf('--config')).toBeLessThan(args.indexOf('--config-override'));
    for (const flag of ['--isolated', '--local', '--state-dir']) expect(args).not.toContain(flag);
  });

  test('配置优先级：逐次 env > 通道 env > 进程 env > os.homedir() 默认路径', async () => {
    const processConfig = path.join(sandbox, 'process.json');
    const channelConfig = path.join(sandbox, 'channel.json');
    const perCallConfig = path.join(sandbox, 'per-call.json');
    const previous = process.env.OPENCLAW_CONFIG_PATH;
    process.env.OPENCLAW_CONFIG_PATH = processConfig;
    try {
      expect(flagValue(buildOpenclawExecArgs('你好'), '--config')).toBe(processConfig);
      const channel = createOpenclawAdapter({ exec: true, env: { OPENCLAW_CONFIG_PATH: channelConfig } });
      expect(flagValue(channel.buildArgs('你好'), '--config')).toBe(channelConfig);
      expect(flagValue(channel.buildArgs('你好', { env: { OPENCLAW_CONFIG_PATH: perCallConfig } }), '--config')).toBe(
        perCallConfig
      );

      delete process.env.OPENCLAW_CONFIG_PATH;
      expect(flagValue(buildOpenclawExecArgs('你好'), '--config')).toBe(
        path.join(os.homedir(), '.openclaw', 'openclaw.json')
      );
    } finally {
      if (previous === undefined) delete process.env.OPENCLAW_CONFIG_PATH;
      else process.env.OPENCLAW_CONFIG_PATH = previous;
    }
  });

  test('两次 prepare 各建一个 tmpDir 下的新 state dir；其它 env 与 TMPDIR 钉法不变', async () => {
    const tmpDir = path.join(sandbox, 'data', 'tmp');
    const configPath = path.join(sandbox, 'config.json');
    const adapter = createOpenclawAdapter({
      exec: true,
      tmpDir,
      env: { OPENCLAW_CONFIG_PATH: configPath, CHANNEL_ONLY: 'channel', SHARED: 'channel' },
    });
    const first = (await adapter.prepare?.({
      env: { PER_CALL: 'call', SHARED: 'call', TMPDIR: '/per-call-tmp' },
    })) ?? {};
    const second = (await adapter.prepare?.({})) ?? {};

    const firstState = first.env?.OPENCLAW_STATE_DIR;
    const secondState = second.env?.OPENCLAW_STATE_DIR;
    expect(firstState).toBeDefined();
    expect(secondState).toBeDefined();
    expect(firstState).not.toBe(secondState);
    for (const stateDir of [firstState, secondState]) {
      expect(path.dirname(stateDir ?? '')).toBe(tmpDir);
      expect(path.basename(stateDir ?? '')).toMatch(/^openclaw-exec-bootstrap-[0-9a-f-]{36}$/);
      expect(fs.statSync(stateDir ?? '').isDirectory()).toBe(true);
    }
    expect(first.env).toMatchObject({
      CHANNEL_ONLY: 'channel',
      PER_CALL: 'call',
      SHARED: 'call',
      TMPDIR: tmpDir,
      OPENCLAW_CONFIG_PATH: configPath,
    });
    expect(flagValue(adapter.buildArgs('你好', first), '--config')).toBe(first.env?.OPENCLAW_CONFIG_PATH);
  });

  test('一次性 exec 钉死 TSX_DISABLE_CACHE=1：通道 / 逐次 env 显式给 0 也不能重开磁盘缓存', async () => {
    const adapter = createOpenclawAdapter({
      exec: true,
      tmpDir: path.join(sandbox, 'cache-env'),
      env: { TSX_DISABLE_CACHE: '0' },
    });
    const prepared = (await adapter.prepare?.({ env: { TSX_DISABLE_CACHE: '0' } })) ?? {};
    expect(prepared.env?.TSX_DISABLE_CACHE).toBe('1');
  });

  test('tmpDir 缺席时在系统临时目录建 state dir，且不覆盖逐次 TMPDIR', async () => {
    const adapter = createOpenclawAdapter({ exec: true });
    const prepared = (await adapter.prepare?.({ env: { TMPDIR: '/per-call-tmp' } })) ?? {};
    expect(path.dirname(prepared.env?.OPENCLAW_STATE_DIR ?? '')).toBe(os.tmpdir());
    expect(fs.statSync(prepared.env?.OPENCLAW_STATE_DIR ?? '').isDirectory()).toBe(true);
    expect(prepared.env?.TMPDIR).toBe('/per-call-tmp');
  });
});

// ============================================================================
// 1c. R2：生产拼参与真实 bwrap / PID namespace 联跑（假 CLI，不联网）
// ============================================================================

describe('R2：真实 bwrap 中的 exec 配置与 state 隔离', () => {
  const bwrapAvailable =
    process.platform === 'linux' && spawnSync('bwrap', ['--version'], { stdio: 'ignore' }).status === 0;
  let sandbox = '';

  beforeAll(() => {
    if (!bwrapAvailable) return;
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ocexec-r2-bwrap-'));
  });

  afterAll(() => {
    if (sandbox) fs.rmSync(sandbox, { recursive: true, force: true });
  });

  (bwrapAvailable ? test : test.skip)(
    '假 openclaw 经生产 argv/prepare + buildPidNamespaceInvocation：新 PID ns、配置/state 隔离、tsx 磁盘缓存禁用',
    async () => {
      const tmpDir = path.join(sandbox, 'data', 'tmp');
      const configPath = path.join(sandbox, 'config', 'openclaw.json');
      const probeWorktree = path.join(sandbox, 'task-worktree');
      fs.mkdirSync(probeWorktree, { recursive: true });
      const fakeCli = path.join(sandbox, 'fake-openclaw.js');
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, '{"probe":"R2_CONFIG_OK"}\n');
      fs.writeFileSync(
        fakeCli,
        `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const args = process.argv.slice(2);
const configIndex = args.indexOf('--config');
if (configIndex < 0 || !args[configIndex + 1]) throw new Error('missing --config');
const configPath = args[configIndex + 1];
const configText = fs.readFileSync(configPath, 'utf8');
const stateDir = process.env.OPENCLAW_STATE_DIR;
if (!stateDir) throw new Error('missing OPENCLAW_STATE_DIR');
const entriesBefore = fs.readdirSync(stateDir);
const cwdEntries = fs.readdirSync(process.cwd());
const cacheDir = path.join(process.cwd(), '.openclaw', 'tmp');
let cacheMode = 'memory';
if (process.env.TSX_DISABLE_CACHE) {
  const cache = new Map();
  cache.set('probe', 'in-memory');
} else {
  cacheMode = 'disk';
  fs.mkdirSync(path.join(cacheDir, 'tsx-1000'), { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'tsx-1000', 'probe-cache'), 'disk-cache');
}
fs.writeFileSync(path.join(stateDir, 'probe.txt'), process.env.R2_PROBE_LABEL || '');
const result = {
  args,
  configPath,
  configText,
  stateDir,
  entriesBefore,
  stateText: fs.readFileSync(path.join(stateDir, 'probe.txt'), 'utf8'),
  pidNamespace: fs.readlinkSync('/proc/self/ns/pid'),
  label: process.env.R2_PROBE_LABEL,
  cwdEntries,
  tsxDisableCache: process.env.TSX_DISABLE_CACHE,
  cacheMode,
  cwdCacheExists: fs.existsSync(cacheDir),
};
process.stdout.write(JSON.stringify(result) + '\\n');
`,
        { mode: 0o755 }
      );

      const adapter = createOpenclawAdapter({ exec: true, tmpDir });
      const hostNamespace = readHostPidNamespace();
      const runProbe = async (label: string) => {
        const prepared = (await adapter.prepare?.({
          cwd: probeWorktree,
          env: { OPENCLAW_CONFIG_PATH: configPath, R2_PROBE_LABEL: label, TSX_DISABLE_CACHE: '0' },
        })) ?? {};
        const args = buildOpenclawExecArgs('只做离线探针', prepared);
        const invocation = buildPidNamespaceInvocation(fakeCli, args, hostNamespace, {
          roRoot: true,
          writableDirs: [tmpDir, probeWorktree],
        });
        const spawned = spawnSync(invocation.command, invocation.args, {
          cwd: probeWorktree,
          env: { ...process.env, ...prepared.env },
          encoding: 'utf8',
          timeout: 20000,
        });
        expect(spawned.error).toBeUndefined();
        expect(spawned.status).toBe(0);
        expect(spawned.stderr).toBe('');
        const payload = JSON.parse(spawned.stdout) as Record<string, unknown>;
        expect(spawned.stdout).toBe(`${JSON.stringify(payload)}\n`);
        return { payload, prepared };
      };

      const first = await runProbe('first');
      const second = await runProbe('second');
      for (const { payload, prepared } of [first, second]) {
        expect(payload.pidNamespace).not.toBe(hostNamespace);
        expect(payload.configPath).toBe(configPath);
        expect(payload.configText).toBe('{"probe":"R2_CONFIG_OK"}\n');
        expect(payload.stateDir).toBe(prepared.env?.OPENCLAW_STATE_DIR);
        expect(path.dirname(payload.stateDir as string)).toBe(tmpDir);
        expect(payload.entriesBefore).toEqual([]);
        expect(payload.stateText).toBe(payload.label);
        expect(payload.args).toEqual([...buildOpenclawExecArgs('只做离线探针', prepared)]);
        expect(payload.cwdEntries).toEqual([]);
        expect(payload.tsxDisableCache).toBe('1');
        expect(payload.cacheMode).toBe('memory');
        expect(payload.cwdCacheExists).toBe(false);
      }
      expect(first.payload.label).toBe('first');
      expect(second.payload.label).toBe('second');
      expect(first.payload.stateDir).not.toBe(second.payload.stateDir);
      expect(fs.existsSync(path.join(probeWorktree, '.openclaw', 'tmp'))).toBe(false);
    },
    30000
  );
});

// ============================================================================
// 2. --config-override 的内容
// ============================================================================

/**
 * 合同里的 deny 清单（前 19 项）—— 故意不 import 被测常量：测的就是「落到命令行上的与合同逐项一致」。
 * S00 证据 §6 实施清单第 2 条的 18 项，加第 3 条建议禁掉的 `process`；次序即合同顺序。
 */
const SPEC_DENY: readonly string[] = [
  'message',
  'group:messaging',
  'sessions_send',
  'conversations_send',
  'sessions_spawn',
  'sessions_yield',
  'subagents',
  'sessions_list',
  'sessions_history',
  'sessions_search',
  'gateway',
  'openclaw',
  'plugins',
  'cron',
  'automations',
  'nodes',
  'computer',
  'group:ui',
  'process',
];

/**
 * wave-a 评审收修 B06a-1 追加的 23 项（同样不 import 被测常量）。合同的 19 项禁完后 `coding` 档仍留给 worker
 * 41 件，密钥读取 / 对外发布 / 出网检索 / 读别的会话 / 读跨会话记忆 / 改 agent 级状态都还开着。
 */
const FIX_DENY: readonly string[] = [
  'secrets',
  'github_publish',
  'github_identity_status',
  'bundle-mcp',
  'code_execution',
  'sessions',
  'sessions_create',
  'session_project',
  'session_status',
  'conversations_list',
  'conversations_turn',
  'presence',
  'agents_wait',
  'group:memory',
  'ask_user',
  'suggest_task',
  'dismiss_task',
  'create_goal',
  'update_goal',
  'get_goal',
  'progress_card',
  'skill_workshop',
  'group:web',
];

/** 落到命令行上的完整清单：合同的 19 项在前（次序不变），收修补的 23 项追加在后。 */
const FULL_DENY: readonly string[] = [...SPEC_DENY, ...FIX_DENY];

/**
 * 上游 v2026.12.1 `coding` 档（58 件）禁完合同 19 项后 worker 还拿得到的 41 件 —— 取自上游工具表
 * （`dist/tool-catalog-Bd3m7MiS.mjs` 的 `resolveCoreToolProfilePolicy("coding")` 与组表），只读探针、没起任何
 * openclaw 进程。钉在这里是为了让「补的每一项都是真名字」「补完剩哪几件」有据可查；上游升版后这个快照要重取。
 */
const CODING_RESIDUAL_AFTER_CONTRACT: readonly string[] = [
  'agents_wait', 'apply_patch', 'ask_user', 'bundle-mcp', 'code_execution', 'conversations_list',
  'conversations_turn', 'create_goal', 'decision_evaluate', 'dismiss_task', 'edit', 'exec', 'get_goal',
  'github_identity_status', 'github_publish', 'image_generate', 'ls', 'memory_get', 'memory_search',
  'music_generate', 'personal_instructions', 'presence', 'progress_card', 'read', 'secrets', 'session_project',
  'session_status', 'sessions', 'sessions_create', 'skill_library', 'skill_workshop', 'skills_read',
  'skills_search', 'suggest_task', 'update_goal', 'video_generate', 'view_image', 'web_fetch', 'web_search',
  'write', 'x_search',
];

/** 这份清单用到的、在 41 件里有成员的两个上游工具组（v2026.12.1 组表）。 */
const GROUPS: Readonly<Record<string, readonly string[]>> = {
  'group:memory': ['memory_search', 'memory_get', 'personal_instructions'],
  'group:web': ['web_search', 'web_fetch', 'x_search'],
};

/** 全部禁完之后 worker 还拿得到的 14 件：文件 5 + exec + 模态生成 4 + 技能只读 3 + decision_evaluate。 */
const WORKER_TOOLS: readonly string[] = [
  'apply_patch', 'decision_evaluate', 'edit', 'exec', 'image_generate', 'ls', 'music_generate', 'read',
  'skill_library', 'skills_read', 'skills_search', 'video_generate', 'view_image', 'write',
];

/** `--config-override` 的完整内容（逐键）：合同的键值，deny 是整份清单。 */
const SPEC_OVERRIDE = {
  tools: {
    profile: 'coding',
    deny: FULL_DENY,
    elevated: { enabled: false },
  },
  agents: { defaults: { skills: [] } },
};

describe('exec 形态：--config-override 的内容（工具面按次收窄）', () => {
  test('openclawExecConfigOverride() 与合同逐键一致', () => {
    expect(openclawExecConfigOverride()).toEqual(SPEC_OVERRIDE);
  });

  test('真正落到 argv 上的那一项解析出来也与合同一致（序列化稳定，不含别的键）', () => {
    const args = buildOpenclawExecArgs('你好');
    const raw = flagValue(args, '--config-override');
    expect(raw).toBe(OVERRIDE_JSON);
    expect(JSON.parse(raw ?? '')).toEqual(SPEC_OVERRIDE);
    // 旗标在 --json 之前、只出现一次。
    expect(args.filter((arg) => arg === '--config-override')).toHaveLength(1);
    expect(args.indexOf('--config-override')).toBeLessThan(args.indexOf('--json'));
  });

  test('deny 清单：42 项（合同 19 项 + 收修 23 项）、次序固定、没有重复；导出常量与之一致且冻结', () => {
    const deny = openclawExecConfigOverride().tools.deny;
    expect([...deny]).toEqual(FULL_DENY);
    expect(deny).toHaveLength(42);
    expect(new Set(deny).size).toBe(42);
    expect([...OPENCLAW_EXEC_DENIED_TOOLS]).toEqual(FULL_DENY);
    expect(Object.isFrozen(OPENCLAW_EXEC_DENIED_TOOLS)).toBe(true);
    // 合同那 19 项原样在前（追加式：没有重排、没有删）。
    expect(FULL_DENY.slice(0, 19)).toEqual(SPEC_DENY);
    expect(FULL_DENY.slice(19)).toEqual(FIX_DENY);
  });

  test('收修补的 23 项（B06a-1）：每一项都是 coding 档里真有的工具或工具组；禁完之后 worker 只剩 14 件', () => {
    const expanded = new Set<string>();
    for (const entry of FIX_DENY) {
      const group = Object.prototype.hasOwnProperty.call(GROUPS, entry) ? GROUPS[entry] : null;
      if (group) {
        for (const name of group) {
          // 组里的每一件都得在那 41 件里（组名写错 = 静默不禁）。
          expect(CODING_RESIDUAL_AFTER_CONTRACT).toContain(name);
          expanded.add(name);
        }
      } else {
        expect(entry.startsWith('group:')).toBe(false);
        expect(CODING_RESIDUAL_AFTER_CONTRACT).toContain(entry);
        expanded.add(entry);
      }
    }
    // 27 件真工具被这 23 项禁掉（两个组各 3 件）；没有一件落在 41 件之外。
    expect(expanded.size).toBe(27);
    const left = CODING_RESIDUAL_AFTER_CONTRACT.filter((name) => !expanded.has(name)).sort();
    expect(left).toEqual([...WORKER_TOOLS].sort());
    // 要害的那些确实都禁了：密钥 / 对外发布 / 出网 / 读别的会话 / 跨会话记忆 / 拉新会话 / 向外发消息。
    for (const name of ['secrets', 'github_publish', 'web_fetch', 'web_search', 'x_search', 'bundle-mcp',
      'sessions', 'sessions_create', 'conversations_turn', 'memory_get', 'memory_search', 'code_execution']) {
      expect(expanded.has(name)).toBe(true);
    }
    // 干活要用的还在：文件 5 件 + exec + 模态生成。
    for (const name of ['read', 'write', 'edit', 'apply_patch', 'ls', 'exec', 'image_generate', 'view_image']) {
      expect(left).toContain(name);
    }
  });

  test('每次调用给一份新对象（调用方改了不会串到下一次拼参）', () => {
    const first = openclawExecConfigOverride();
    const second = openclawExecConfigOverride();
    expect(first).not.toBe(second);
    expect(first.tools).not.toBe(second.tools);
    expect(first.tools.deny).not.toBe(second.tools.deny);
    // 改第一次拿到的对象，不会串到第二次拼参上。
    (first.tools.deny as string[]).push('should-not-leak');
    expect(flagValue(buildOpenclawExecArgs('二'), '--config-override')).toBe(OVERRIDE_JSON);
  });
});

// ============================================================================
// 3. exec 形态：--json 信封解析
// ============================================================================

describe('exec 形态：--json 信封解析（纯函数）', () => {
  test('成功信封：final ⇒ message；usage / costUsd 挂在这条 message 上', () => {
    expect(parseOpenclawExecOutput(execEnvelope())).toEqual([
      { type: 'message', text: TEXT, usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
    ]);
  });

  test('pretty-print 的多行 JSON（上游 --json 的常态）与紧凑写法解析结果相同', () => {
    const pretty = JSON.stringify(JSON.parse(execEnvelope()) as unknown, null, 2);
    expect(pretty).toContain('\n');
    expect(parseOpenclawExecOutput(pretty)).toEqual(parseOpenclawExecOutput(execEnvelope()));
  });

  test('信封里带 sessionId 也不上送 session 事件（一轮一会话：报出去只会诱导上层去续接）', () => {
    const events = parseOpenclawExecOutput(execEnvelope({ sessionId: 'sess-once-1' }));
    expect(events.map((event) => event.type)).toEqual(['message']);
  });

  test('没给 usage / costUsd ⇒ message 上没有这两个键（事件形状与不带用量时逐字相同）', () => {
    expect(parseOpenclawExecOutput(execEnvelope({ usage: undefined, costUsd: undefined }))).toEqual([
      { type: 'message', text: TEXT, model: ENVELOPE_MODEL },
    ]);
  });

  test('usage 三个计数不全 ⇒ 整个 usage 不带；costUsd 独立判断（0 也是合法值）', () => {
    expect(parseOpenclawExecOutput(execEnvelope({ usage: { input: 1, output: 2 }, costUsd: 0 }))).toEqual([
      { type: 'message', text: TEXT, costUsd: 0, model: ENVELOPE_MODEL },
    ]);
    // 用量在、费用缺席 ⇒ 只有 usage。
    expect(parseOpenclawExecOutput(execEnvelope({ costUsd: null }))).toEqual([
      { type: 'message', text: TEXT, usage: USAGE, model: ENVELOPE_MODEL },
    ]);
  });

  test('计数不是「非负的有限数」（负数 / 字符串 / NaN / Infinity）⇒ 当没给，不换算不猜', () => {
    expect(parseOpenclawExecUsage({ usage: { input: -1, output: 2, total: 1 } })).toEqual({});
    expect(parseOpenclawExecUsage({ usage: { input: '120', output: 2, total: 122 } })).toEqual({});
    expect(parseOpenclawExecUsage({ usage: { input: Number.NaN, output: 2, total: 2 } })).toEqual({});
    expect(
      parseOpenclawExecUsage({ usage: { input: Number.POSITIVE_INFINITY, output: 2, total: 2 } })
    ).toEqual({});
    expect(parseOpenclawExecUsage({ usage: '120/30/150' })).toEqual({});
    expect(parseOpenclawExecUsage({ usage: null, costUsd: -0.5 })).toEqual({});
    expect(parseOpenclawExecUsage({})).toEqual({});
  });

  test('usage.cacheRead 合法 ⇒ usage 带 cached（只搬运不估算；cacheWrite 与它并存时只收 cacheRead）', () => {
    // 纯函数层：cacheRead=80 ⇒ usage={input, output, total, cached: 80}。
    expect(
      parseOpenclawExecUsage({ usage: { input: 120, output: 30, total: 150, cacheRead: 80 } })
    ).toEqual({ usage: { input: 120, output: 30, total: 150, cached: 80 } });
    // 信封层：cached 挂在 message 的 usage 上（与 costUsd / model 同一套可选字段纪律）。
    expect(
      parseOpenclawExecOutput(
        execEnvelope({ usage: { input: 120, output: 30, total: 150, cacheRead: 80 } })
      )
    ).toEqual([
      {
        type: 'message',
        text: TEXT,
        usage: { input: 120, output: 30, total: 150, cached: 80 },
        costUsd: 0.0012,
        model: ENVELOPE_MODEL,
      },
    ]);
    // cacheWrite 与 cacheRead 并存：cached 只收 cacheRead（写入不算命中）。
    expect(
      parseOpenclawExecUsage({ usage: { input: 1, output: 2, total: 3, cacheWrite: 500, cacheRead: 7 } })
    ).toEqual({ usage: { input: 1, output: 2, total: 3, cached: 7 } });
  });

  test('cacheRead 缺席 / 非法（负数 / NaN / Infinity / 字符串 / null）⇒ 只省略 cached，不拖丢合法 usage', () => {
    const expectNoCached = (fields: ReturnType<typeof parseOpenclawExecUsage>): void => {
      expect(fields).toEqual({ usage: { input: 1, output: 2, total: 3 } });
      // 键集逐字不变：cached 键**不存在**（不是「存在但为 undefined」）。
      expect(Object.keys(fields.usage ?? {})).not.toContain('cached');
    };
    // 缺席：usage 照常，没有 cached 键。
    expectNoCached(parseOpenclawExecUsage({ usage: { input: 1, output: 2, total: 3 } }));
    // 非法值：与「没给」同等待遇 —— 只省略 cached，合法 usage 照旧带。
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '80', null]) {
      expectNoCached(parseOpenclawExecUsage({ usage: { input: 1, output: 2, total: 3, cacheRead: bad } }));
    }
    // cacheWrite 单独存在（缓存写入）：不得产生 cached —— 写入 ≠ 命中。
    expectNoCached(parseOpenclawExecUsage({ usage: { input: 1, output: 2, total: 3, cacheWrite: 500 } }));
    // 三个计数不全 ⇒ 整个 usage 不带（cached 也不跟出来）。
    expect(parseOpenclawExecUsage({ usage: { input: 1, output: 2, cacheRead: 80 } })).toEqual({});
  });

  test('失败信封 error:{message, kind} ⇒ error{cli_error}，用量挂在它上面；final 为空 ⇒ 不编造 message', () => {
    expect(
      parseOpenclawExecOutput(
        errorEnvelope({ message: 'model not found: provider/role-model-1', kind: 'agent_error' })
      )
    ).toEqual([
      {
        type: 'error',
        message: 'model not found: provider/role-model-1',
        code: 'cli_error',
        usage: USAGE,
        costUsd: 0.0012,
        model: ENVELOPE_MODEL,
      },
    ]);
  });

  test('final 为空、但 payloads 里留着可见文本（失败前已经说出口的话）⇒ 那段文本照旧上送，排在 error 之前', () => {
    const events = parseOpenclawExecOutput(
      errorEnvelope(
        { message: 'boom', kind: 'agent_error' },
        { payloads: [{ type: 'text', text: '改到一半' }] }
      )
    );
    expect(events).toEqual([
      { type: 'message', text: '改到一半', usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
      { type: 'error', message: 'boom', code: 'cli_error', usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
    ]);
  });

  /** 超时信封那条 error 的期望值。 */
  const TIMED_OUT_ERROR = {
    type: 'error',
    message: 'Agent run timed out',
    code: 'timeout',
    callTimeout: 'call_timeout',
    usage: USAGE,
    costUsd: 0.0012,
    model: ENVELOPE_MODEL,
  };

  test('超时：error.kind === "timeout" ⇒ 那条 error 的码是 timeout', () => {
    expect(
      parseOpenclawExecOutput(
        errorEnvelope({ message: 'Agent run timed out', kind: 'timeout' }, { status: 'timeout' })
      )
    ).toEqual([TIMED_OUT_ERROR]);
  });

  test('超时：只凭 status === "timeout"（kind 缺席 / 是别的）也归超时', () => {
    expect(
      parseOpenclawExecOutput(errorEnvelope({ message: 'Agent run timed out' }, { status: 'timeout' }))
    ).toEqual([TIMED_OUT_ERROR]);
    expect(
      parseOpenclawExecOutput(
        errorEnvelope({ message: 'Agent run timed out', kind: 'agent_error' }, { status: 'timeout' })
      )
    ).toEqual([TIMED_OUT_ERROR]);
  });

  test('超时文案、但信封既没说 kind 也没说 status ⇒ 就是普通 CLI 报错（不凭文案猜超时）', () => {
    expect(parseOpenclawExecOutput(errorEnvelope({ message: 'Agent run timed out' }))).toEqual([
      { type: 'error', message: 'Agent run timed out', code: 'cli_error', usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
    ]);
  });

  test('限流语境照旧是 rate_limited（与网关路径同一口径）；限流比超时更具体，不被改写成 timeout', () => {
    const rateLimited = parseOpenclawExecOutput(
      errorEnvelope({ message: 'API Error: Request rejected (429)', kind: 'agent_error' })
    );
    expect(rateLimited).toHaveLength(1);
    expect(rateLimited[0]).toMatchObject({ type: 'error', code: 'rate_limited', usage: USAGE });

    const both = parseOpenclawExecOutput(
      errorEnvelope({ message: 'API Error: Request rejected (429)', kind: 'timeout' }, { status: 'timeout' })
    );
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({ type: 'error', code: 'rate_limited' });
  });

  test('error 没有 message ⇒ 兜底文案「openclaw 报错」', () => {
    expect(parseOpenclawExecOutput(errorEnvelope({ kind: 'agent_error' }))).toEqual([
      { type: 'error', message: 'openclaw 报错', code: 'cli_error', usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
    ]);
  });

  test('final 缺席 ⇒ 从 payloads 拼可见文本（推理 / 旁白 / 出错的 payload 不算）', () => {
    const events = parseOpenclawExecOutput(
      execEnvelope({
        final: undefined,
        payloads: [
          { type: 'text', text: '第一段', isCommentary: true },
          { type: 'text', text: '推理中…', isReasoning: true },
          { type: 'text', text: '工具报错原文', isError: true },
          { type: 'text', text: '第一段' },
          { type: 'text', text: '第二段' },
        ],
      })
    );
    expect(events).toEqual([{ type: 'message', text: '第一段\n第二段', usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL }]);
  });

  test('final 是空串、payloads 里也没有可见文本 ⇒ 一条 message 都不出（不编造空回复）', () => {
    expect(parseOpenclawExecOutput(execEnvelope({ final: '', payloads: [] }))).toEqual([]);
    expect(
      parseOpenclawExecOutput(
        execEnvelope({
          final: '',
          payloads: [{ type: 'text', text: '推理中', isReasoning: true }],
        })
      )
    ).toEqual([]);
  });

  test('不是 JSON / 空串 / 不是对象 ⇒ []', () => {
    expect(parseOpenclawExecOutput('')).toEqual([]);
    expect(parseOpenclawExecOutput('openclaw 2026.12.1')).toEqual([]);
    expect(parseOpenclawExecOutput('[1,2,3]')).toEqual([]);
  });
});

// ============================================================================
// 4. exec 形态：退出码 2 ⇒ 超时
// ============================================================================

describe('exec 形态：退出码 2 ⇒ 超时（纯函数）', () => {
  test('2 + stderr 尾巴 ⇒ error{timeout}，文案取 stderr 最后一行非空内容', () => {
    expect(openclawExecExitEvent(OPENCLAW_EXEC_EXIT_TIMEOUT, '加载插件…\nAgent run timed out\n')).toEqual({
      type: 'error',
      message: 'Agent run timed out',
      code: 'timeout',
      callTimeout: 'call_timeout',
    });
  });

  test('2 + stderr 只有空白 ⇒ 固定文案（不编造超时时长）', () => {
    expect(openclawExecExitEvent(OPENCLAW_EXEC_EXIT_TIMEOUT, '')).toEqual({
      type: 'error',
      message: OPENCLAW_EXEC_TIMEOUT_MESSAGE,
      code: 'timeout',
      callTimeout: 'call_timeout',
    });
    expect(openclawExecExitEvent(OPENCLAW_EXEC_EXIT_TIMEOUT, '  \n \n')).toEqual({
      type: 'error',
      message: OPENCLAW_EXEC_TIMEOUT_MESSAGE,
      code: 'timeout',
      callTimeout: 'call_timeout',
    });
  });

  test('其余退出码（0 / 1 / 130 / 143）⇒ null：一般失败交给既有的 nonzero_exit', () => {
    for (const exitCode of [0, 1, 130, 143]) {
      expect(openclawExecExitEvent(exitCode, 'Agent run timed out')).toBeNull();
    }
    expect(OPENCLAW_EXEC_EXIT_TIMEOUT).toBe(2);
  });

  test('stderr 很长（已被 runtime 截到尾巴）时仍取得到完整的最后一行', () => {
    const tail = `${'日志'.repeat(MAX_STDERR_TAIL)}\nAgent run timed out`;
    expect(openclawExecExitEvent(OPENCLAW_EXEC_EXIT_TIMEOUT, tail)).toEqual({
      type: 'error',
      message: 'Agent run timed out',
      code: 'timeout',
      callTimeout: 'call_timeout',
    });
  });
});

// ============================================================================
// 5. 开关关（缺省）：argv 兼容与 gateway 实跑用量
// ============================================================================

describe('开关关（缺省）：网关 argv 兼容与实跑用量', () => {
  const PROMPT = '把 README 改成中文';
  const SESSION = '0f0e0d0c-0b0a-4908-8706-050403020100';
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

  test('buildArgs：缺省 / 模型 / 会话 id / --local / --agent 的既有组合逐项不变', () => {
    const gateway = createOpenclawAdapter();
    expect(gateway.buildArgs(PROMPT)).toEqual(['agent', '--message', PROMPT, '--json']);
    expect(gateway.buildArgs(PROMPT, { model: MODEL })).toEqual([
      'agent',
      '--model',
      MODEL,
      '--message',
      PROMPT,
      '--json',
    ]);
    expect(gateway.buildArgs(PROMPT, { sessionId: SESSION })).toEqual([
      'agent',
      '--session-id',
      SESSION,
      '--message',
      PROMPT,
      '--json',
    ]);
    expect(gateway.buildArgs(PROMPT, { model: MODEL, sessionId: SESSION })).toEqual([
      'agent',
      '--model',
      MODEL,
      '--session-id',
      SESSION,
      '--message',
      PROMPT,
      '--json',
    ]);
    expect(createOpenclawAdapter({ local: true }).buildArgs(PROMPT, { model: MODEL, sessionId: SESSION })).toEqual([
      'agent',
      '--local',
      '--model',
      MODEL,
      '--session-id',
      SESSION,
      '--message',
      PROMPT,
      '--json',
    ]);
    // 调用方给了会话 id ⇒ 会话 id 胜过 --agent 路由（既有口径）。
    expect(createOpenclawAdapter({ agentId: 'ops' }).buildArgs(PROMPT, { model: MODEL })).toEqual([
      'agent',
      '--model',
      MODEL,
      '--agent',
      'ops',
      '--message',
      PROMPT,
      '--json',
    ]);
    expect(createOpenclawAdapter({ agentId: 'ops' }).buildArgs(PROMPT, { sessionId: SESSION })).toEqual([
      'agent',
      '--session-id',
      SESSION,
      '--message',
      PROMPT,
      '--json',
    ]);
  });

  test('prepare：无会话 id、无 agentId ⇒ 种 uuid（既有会话策略不变）', async () => {
    const prepared: SpawnOptions = (await createOpenclawAdapter().prepare?.({})) ?? {};
    expect(Object.keys(prepared)).toEqual(['sessionId']);
    expect(prepared.sessionId).toMatch(UUID);
    // 已有会话 id ⇒ 原样返回（不覆盖调用方给的）。
    expect(await createOpenclawAdapter().prepare?.({ sessionId: SESSION })).toEqual({ sessionId: SESSION });
    // agentId 路由 ⇒ 不种 uuid。
    expect(await createOpenclawAdapter({ agentId: 'ops' }).prepare?.({})).toEqual({});
  });

  test('prepare：通道级 env 与逐次 env 合并（逐次赢），不碰 TMPDIR', async () => {
    const prepared = await createOpenclawAdapter({ env: { OC_CHANNEL: 'channel', SHARED: 'channel' } }).prepare?.(
      { sessionId: SESSION, env: { PER_CALL: 'call', SHARED: 'call' } }
    );
    expect(prepared).toEqual({
      sessionId: SESSION,
      env: { OC_CHANNEL: 'channel', SHARED: 'call', PER_CALL: 'call' },
    });
  });

  test('parseLine 仍是网关信封的解析器（result 里取文本、各处取会话 id）', () => {
    const gateway = createOpenclawAdapter();
    expect(
      gateway.parseLine(
        JSON.stringify({ result: { payloads: [{ text: 'hi' }], meta: { agentMeta: { sessionId: 'sess-1' } } } })
      )
    ).toEqual([{ type: 'session', sessionId: 'sess-1' }, { type: 'message', text: 'hi' }]);
    // 同一份「exec 形状」的信封喂给网关解析器 ⇒ 仍是网关那套读法（本单没动它）。
    // 网关路径不报实跑模型（信封里的 model 在网关形状里不是这个键）⇒ 事件上没有 model 键。
    expect(gateway.parseLine(execEnvelope())).toEqual([
      { type: 'session', sessionId: 'sess-once-1' },
      { type: 'message', text: TEXT },
    ]);
  });

  test('真实网关嵌套形状：agentMeta 的 usage / cached / costUsd / 实跑 model 挂到 message', () => {
    expect(parseOpenclawOutput(gatewayEnvelope())).toEqual([
      { type: 'session', sessionId: 'sess-gateway-1' },
      {
        type: 'message',
        text: TEXT,
        usage: { input: 42_436, output: 1_105, total: 108_949, cached: 65_408 },
        costUsd: 0,
        model: 'glm-5.3-flash',
      },
    ]);
  });

  test('网关结构化 error 与 aborted error 都保留同一份 usage / costUsd / model', () => {
    const usageFields = {
      usage: { input: 42_436, output: 1_105, total: 108_949, cached: 65_408 },
      costUsd: 0,
      model: 'glm-5.3-flash',
    };
    expect(parseOpenclawOutput(gatewayEnvelope({ payloads: [], error: { message: 'gateway boom' } }))).toEqual([
      { type: 'session', sessionId: 'sess-gateway-1' },
      { type: 'error', message: 'gateway boom', code: 'cli_error', ...usageFields },
    ]);
    expect(parseOpenclawOutput(gatewayEnvelope({ payloads: [], aborted: true }))).toEqual([
      { type: 'session', sessionId: 'sess-gateway-1' },
      { type: 'error', message: 'openclaw 运行被中止', code: 'cli_error', ...usageFields },
    ]);
  });

  test('网关 cacheRead 缺席 / 非法只省 cached；cacheWrite 单独存在也不算缓存命中', () => {
    for (const usage of [
      { input: 1, output: 2, total: 3 },
      { input: 1, output: 2, total: 3, cacheRead: -1 },
      { input: 1, output: 2, total: 3, cacheRead: '80' },
      { input: 1, output: 2, total: 3, cacheRead: null },
      { input: 1, output: 2, total: 3, cacheWrite: 500 },
    ]) {
      const events = parseOpenclawOutput(gatewayEnvelope({ agentMeta: { ...GATEWAY_AGENT_META, usage } }));
      expect(events[1]).toEqual({
        type: 'message',
        text: TEXT,
        usage: { input: 1, output: 2, total: 3 },
        costUsd: 0,
        model: 'glm-5.3-flash',
      });
      expect(events[1]).not.toHaveProperty('usage.cached');
    }
  });

  test('网关 cached-only / 三项计数不全 / 无 usage 都不造 0 账；无用量与模型时旧键集逐字不变', () => {
    for (const usage of [{ cacheRead: 80 }, { input: 1, output: 2 }, { input: 1, total: 2 }, { output: 2, total: 2 }]) {
      const events = parseOpenclawOutput(gatewayEnvelope({ agentMeta: { ...GATEWAY_AGENT_META, usage } }));
      expect(events[1]).toEqual({
        type: 'message',
        text: TEXT,
        costUsd: 0,
        model: 'glm-5.3-flash',
      });
      expect(events[1]).not.toHaveProperty('usage');
    }
    expect(parseOpenclawOutput(gatewayEnvelope({ agentMeta: { sessionId: 'sess-gateway-1' } }))).toEqual([
      { type: 'session', sessionId: 'sess-gateway-1' },
      { type: 'message', text: TEXT },
    ]);
  });

  test('中止钩子照旧成对提供（终止后 chat.abort）；不挂退出码翻译', () => {
    const hooks = getRemoteStopHooks(createOpenclawAdapter());
    expect(hooks).not.toBeNull();
    expect(hooks?.buildStopArgs('sid')).toEqual([
      'gateway',
      'call',
      'chat.abort',
      '--params',
      JSON.stringify({ sessionKey: 'agent:main:explicit:sid' }),
      '--json',
      '--timeout',
      '6000',
    ]);
    for (const options of [
      {},
      { local: true },
      { agentId: 'ops' },
      { stopAgentId: 'worker' },
      { env: { A: '1' } },
    ] as const) {
      const adapter = createOpenclawAdapter(options);
      expect(adapter.parseExitCode).toBeUndefined();
      expect(getRemoteStopHooks(adapter) !== null).toBe(!('local' in options && options.local));
    }
  });

  test('exec:false 与不写这个键等价（buildArgs / prepare / parseLine / 钩子逐项相同）', async () => {
    const implicit = createOpenclawAdapter({ env: { OC_CHANNEL: '1' }, stopAgentId: 'worker' });
    const explicit = createOpenclawAdapter({ exec: false, env: { OC_CHANNEL: '1' }, stopAgentId: 'worker' });
    const spawn: SpawnOptions = { sessionId: SESSION, model: MODEL };
    expect(explicit.buildArgs(PROMPT, spawn)).toEqual(implicit.buildArgs(PROMPT, spawn));
    expect(explicit.parseLine(execEnvelope())).toEqual(implicit.parseLine(execEnvelope()));
    // prepare：两边都种一个 uuid（各是各的随机值），别的键一个不多一个不少。
    const explicitPrepared: SpawnOptions = (await explicit.prepare?.({})) ?? {};
    const implicitPrepared: SpawnOptions = (await implicit.prepare?.({})) ?? {};
    expect(Object.keys(explicitPrepared)).toEqual(Object.keys(implicitPrepared));
    expect(explicitPrepared.sessionId).toMatch(UUID);
    expect(implicitPrepared.sessionId).toMatch(UUID);
    expect(explicitPrepared.env).toEqual(implicitPrepared.env);
    expect(explicit.parseExitCode).toBeUndefined();
    expect(getRemoteStopHooks(explicit)?.buildStopArgs('sid')).toEqual(
      getRemoteStopHooks(implicit)?.buildStopArgs('sid')
    );
  });

  test('tmpDir 只在 exec 形态起作用：开关关着时 prepare 不碰 TMPDIR', async () => {
    const prepared = await createOpenclawAdapter({ tmpDir: '/data/never-created' }).prepare?.({
      sessionId: SESSION,
      env: { TMPDIR: '/per-call' },
    });
    expect(prepared).toEqual({ sessionId: SESSION, env: { TMPDIR: '/per-call' } });
    expect(fs.existsSync('/data/never-created')).toBe(false);
  });
});

// ============================================================================
// 5b. gateway 形态 × runtime（内存替身）
// ============================================================================

describe('gateway 形态 × runtime：实跑事实进入收尾事件', () => {
  const spawnGateway = async (stdout: string, exitCode = 0): Promise<TransportEvent[]> => {
    const fake = createFakeProcessFactory({ stdout: [stdout], stderr: ['something broke'], exitCode });
    return collect(createCliTransport(createOpenclawAdapter(), { factory: fake.factory }).spawn('干活'));
  };

  const usageFields = {
    usage: { input: 42_436, output: 1_105, total: 108_949, cached: 65_408 },
    costUsd: 0,
    model: 'glm-5.3-flash',
  };

  test('成功：message 与 done 都带 gateway usage / cached / costUsd / model', async () => {
    expect(await spawnGateway(gatewayEnvelope())).toEqual([
      { type: 'session', sessionId: 'sess-gateway-1' },
      { type: 'message', text: TEXT, ...usageFields },
      { type: 'done', exitCode: 0, text: TEXT, sessionId: 'sess-gateway-1', ...usageFields },
    ]);
  });

  test('正常 message 后 exit 1：nonzero_exit 保留最后见到的 usage / cached / costUsd / model', async () => {
    const events = await spawnGateway(gatewayEnvelope(), 1);
    expect(events.slice(0, 2)).toEqual([
      { type: 'session', sessionId: 'sess-gateway-1' },
      { type: 'message', text: TEXT, ...usageFields },
    ]);
    expect(events[2]).toMatchObject({
      type: 'error',
      message: 'something broke',
      code: 'nonzero_exit',
      deathChain: expect.stringContaining('"cat":"crash_exit"'),
      ...usageFields,
    });
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('CLI 自报 error 后 exit 1：首条 error 语义与用量不变，不补 done', async () => {
    const events = await spawnGateway(gatewayEnvelope({ payloads: [], error: { message: 'gateway boom' } }), 1);
    expect(events[0]).toEqual({ type: 'session', sessionId: 'sess-gateway-1' });
    expect(events[1]).toEqual({ type: 'error', message: 'gateway boom', code: 'cli_error', ...usageFields });
    expect(events[2]).toMatchObject({ type: 'error', code: 'nonzero_exit', ...usageFields });
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });
});

// ============================================================================
// 6. exec 形态 × runtime（内存替身）
// ============================================================================

describe('exec 形态 × runtime（内存替身）', () => {
  let sandbox = '';

  beforeAll(() => {
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ocexec-'));
  });

  afterAll(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  /** 每条用例各用一个尚不存在的 tmpDir（prepare 负责建出来）。 */
  const tmpDirFor = (name: string): string => path.join(sandbox, name, 'tmp');

  /** exec 形态的 adapter + 内存替身工厂。 */
  const spawnExec = async (
    spawnOptions: SpawnOptions = {},
    adapterOptions: { tmpDir?: string; env?: Readonly<Record<string, string>> } = {},
    factoryOptions: Parameters<typeof createFakeProcessFactory>[0] = { stdout: [execEnvelope()] },
    logger?: (line: string) => void
  ): Promise<{ events: TransportEvent[]; fake: ReturnType<typeof createFakeProcessFactory> }> => {
    const fake = createFakeProcessFactory(factoryOptions);
    const transport = createCliTransport(createOpenclawAdapter({ exec: true, ...adapterOptions }), {
      factory: fake.factory,
      ...(logger ? { logger } : {}),
    });
    return { events: await collect(transport.spawn('列目录', spawnOptions)), fake };
  };

  test('--cwd 与派单 cwd 同源：provider 给的目录既传给工厂、也进 argv', async () => {
    const fake = createFakeProcessFactory({ stdout: [execEnvelope()] });
    const transport = createCliTransport(createOpenclawAdapter({ exec: true }), {
      factory: fake.factory,
      cwdProvider: () => WORKTREE,
    });
    await collect(transport.spawn('列目录', { cwd: '/caller/said/this', model: MODEL }));

    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.args).toEqual([
      'agent',
      'exec',
      '--cwd',
      WORKTREE,
      '--model',
      MODEL,
      '--config',
      DEFAULT_CONFIG_PATH,
      '--config-override',
      OVERRIDE_JSON,
      '--json',
      '--',
      '列目录',
    ]);
    // 工厂拿到的 cwd（bwrap 里真正用的工作目录）与 argv 里的 --cwd 是同一个值。
    expect(fake.spawnOptions[0]?.cwd).toBe(WORKTREE);
    expect(flagValue(fake.calls[0]?.args ?? [], '--cwd')).toBe(fake.spawnOptions[0]?.cwd);
  });

  test('没有 provider ⇒ --cwd 取调用方给的 cwd；两处都没有 ⇒ 不带 --cwd、工厂 cwd 也是 undefined', async () => {
    const withCwd = await spawnExec({ cwd: '/caller/worktree' });
    expect(flagValue(withCwd.fake.calls[0]?.args ?? [], '--cwd')).toBe('/caller/worktree');
    expect(withCwd.fake.spawnOptions[0]?.cwd).toBe('/caller/worktree');

    const without = await spawnExec();
    expect(without.fake.calls[0]?.args).not.toContain('--cwd');
    expect(without.fake.spawnOptions[0]?.cwd).toBeUndefined();
  });

  test('TMPDIR 钉死：子进程拿到的是配置的那个（赢过逐次 env / STRATIX_CLI_ENV），目录由 prepare 建出来', async () => {
    const tmpDir = tmpDirFor('pin');
    expect(fs.existsSync(tmpDir)).toBe(false);
    const fake = createFakeProcessFactory({ stdout: [execEnvelope()] });
    const previous = process.env[CLI_ENV_JSON_VAR];
    process.env[CLI_ENV_JSON_VAR] = JSON.stringify({ TMPDIR: '/from-cli-env', FROM_CLI_ENV: '1' });
    try {
      await collect(
        createCliTransport(createOpenclawAdapter({ exec: true, tmpDir }), { factory: fake.factory }).spawn('你好', {
          env: { TMPDIR: '/per-call', PER_CALL: '1' },
        })
      );
    } finally {
      if (previous === undefined) delete process.env[CLI_ENV_JSON_VAR];
      else process.env[CLI_ENV_JSON_VAR] = previous;
    }

    const env = fake.spawnOptions[0]?.env ?? {};
    expect(env.TMPDIR).toBe(tmpDir);
    // 安全键之外，逐次 env / STRATIX_CLI_ENV 的其它键照旧带。
    expect(env.PER_CALL).toBe('1');
    expect(env.FROM_CLI_ENV).toBe('1');
    expect(fs.existsSync(tmpDir)).toBe(true);
  });

  test('没配 tmpDir ⇒ 不碰 TMPDIR（逐次 env 里的原样保留）；通道级 env 与逐次 env 合并（逐次赢）', async () => {
    const { fake } = await spawnExec(
      { env: { TMPDIR: '/per-call', SHARED: 'call' } },
      { env: { OC_CHANNEL: 'channel', SHARED: 'channel' } }
    );
    expect(fake.spawnOptions[0]?.env).toMatchObject({
      TMPDIR: '/per-call',
      SHARED: 'call',
      OC_CHANNEL: 'channel',
      OPENCLAW_CONFIG_PATH: DEFAULT_CONFIG_PATH,
    });
    expect(fake.spawnOptions[0]?.env?.OPENCLAW_STATE_DIR).toBeDefined();
  });

  test('成功：信封 ⇒ message（带用量）+ done（exitCode 0、sessionId 恒 null、带同一份用量）+ 一行用量日志', async () => {
    const lines: string[] = [];
    const { events, fake } = await spawnExec(
      {},
      { tmpDir: tmpDirFor('ok') },
      { stdout: [execEnvelope()] },
      (line) => lines.push(line)
    );

    expect(events).toEqual([
      { type: 'message', text: TEXT, usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
      { type: 'done', exitCode: 0, text: TEXT, sessionId: null, usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
    ]);
    expect(lines.filter((line) => line.includes('用量'))).toEqual([
      '[cli-transport] openclaw 用量 input=120 output=30 total=150 costUsd=0.0012',
    ]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.kills).toEqual([]); // 正常完成不杀树
  });

  test('信封带 usage.cacheRead ⇒ message 与 done 的 usage 都带 cached；用量日志行与无缓存形态逐字相同', async () => {
    const lines: string[] = [];
    const { events } = await spawnExec(
      {},
      { tmpDir: tmpDirFor('cached') },
      { stdout: [execEnvelope({ usage: { input: 120, output: 30, total: 150, cacheRead: 80 } })] },
      (line) => lines.push(line)
    );

    expect(events).toEqual([
      {
        type: 'message',
        text: TEXT,
        usage: { input: 120, output: 30, total: 150, cached: 80 },
        costUsd: 0.0012,
        model: ENVELOPE_MODEL,
      },
      {
        type: 'done',
        exitCode: 0,
        text: TEXT,
        sessionId: null,
        usage: { input: 120, output: 30, total: 150, cached: 80 },
        costUsd: 0.0012,
        model: ENVELOPE_MODEL,
      },
    ]);
    // 用量日志与无缓存形态逐字相同（这一行不带 cached ⇒ 日志键集不变）。
    expect(lines.filter((line) => line.includes('用量'))).toEqual([
      '[cli-transport] openclaw 用量 input=120 output=30 total=150 costUsd=0.0012',
    ]);
  });

  test('error 信封带 usage.cacheRead ⇒ 那条 error 的 usage 同样带 cached（exit 0 + CLI 自报错 ⇒ 只这一条 error，不补 done）', async () => {
    const { events } = await spawnExec(
      {},
      {},
      {
        stdout: [
          errorEnvelope(
            { message: 'model not found', kind: 'agent_error' },
            { usage: { input: 120, output: 30, total: 150, cacheRead: 80 } }
          ),
        ],
      }
    );
    expect(events).toEqual([
      {
        type: 'error',
        message: 'model not found',
        code: 'cli_error',
        usage: { input: 120, output: 30, total: 150, cached: 80 },
        costUsd: 0.0012,
        model: ENVELOPE_MODEL,
      },
    ]);
  });

  test('没给用量的信封 ⇒ done 上没有 usage / costUsd 键、不打用量日志（model 键照旧随事件走）', async () => {
    const lines: string[] = [];
    const { events } = await spawnExec(
      {},
      { tmpDir: tmpDirFor('no-usage') },
      { stdout: [execEnvelope({ usage: undefined, costUsd: undefined })] },
      (line) => lines.push(line)
    );
    expect(events).toEqual([
      { type: 'message', text: TEXT, model: ENVELOPE_MODEL },
      { type: 'done', exitCode: 0, text: TEXT, sessionId: null, model: ENVELOPE_MODEL },
    ]);
    expect(lines.filter((line) => line.includes('用量'))).toEqual([]);
  });

  test('调用方带了 sessionId ⇒ 准备阶段失败（spawn_failed），不拉进程、不建目录', async () => {
    const tmpDir = tmpDirFor('resume');
    const { events, fake } = await spawnExec({ sessionId: 'sess-from-before' }, { tmpDir });
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'spawn_failed' });
    expect(events[0]?.type === 'error' ? events[0].message : '').toContain('续接不了已有会话');
    expect(fake.calls).toHaveLength(0);
    expect(fs.existsSync(tmpDir)).toBe(false);
  });

  test('调用方给了空串当会话 id ⇒ 当没有：照常跑，done.sessionId 是 null', async () => {
    const { events } = await spawnExec({ sessionId: '' }, { tmpDir: tmpDirFor('empty-session') });
    expect(events[1]).toMatchObject({ type: 'done', sessionId: null });
  });

  test('取消：只杀树，不拉第二条（chat.abort）命令；文案是「调用被取消，已终止进程」', async () => {
    const fake = createFakeProcessFactory({ autoClose: false });
    const controller = new AbortController();
    const transport = createCliTransport(createOpenclawAdapter({ exec: true }), { factory: fake.factory });

    const pumping = collect(transport.spawn('你好', { signal: controller.signal }));
    // 等传输真的拉起了主命令再取消（否则取消发生在 spawn 之前，测不到「终止时不拉别的命令」）。
    await waitFor(() => fake.calls.length === 1);
    controller.abort();
    const events = await pumping;

    // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
    expect(events).toEqual([
      { type: 'error', message: '调用被取消，已终止进程', code: 'aborted', deathChain: expect.stringContaining('"cat":"cancelled"') },
    ]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]?.args.slice(0, 2)).toEqual(['agent', 'exec']);
    expect(fake.kills).toEqual(['SIGTERM']);
  });

  test('超时：同样只杀树、不拉第二条命令；文案以「墙钟超时」起头（带合同预算尾巴）', async () => {
    const { events, fake } = await spawnExec({ timeoutMs: 20 }, {}, { autoClose: false });
    // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
    expect(events).toEqual([
      {
        type: 'error',
        message: expect.stringMatching(/^墙钟超时，已终止进程（合同 timeout-ms=\d+，实际存活 \d+ms）$/),
        code: 'timeout',
        deathChain: expect.stringContaining('"cat":"timeout"'),
      },
    ]);
    expect(fake.calls).toHaveLength(1);
    expect(fake.kills).toEqual(['SIGTERM']);
  });

  test('退出码 2、信封拿不到 ⇒ error{timeout}（不是 nonzero_exit），文案取 stderr 最后一行', async () => {
    const { events, fake } = await spawnExec(
      {},
      {},
      { stderr: ['加载插件…', 'Agent run timed out'], exitCode: OPENCLAW_EXEC_EXIT_TIMEOUT }
    );
    expect(events).toEqual([
      { type: 'error', message: 'Agent run timed out', code: 'timeout', callTimeout: 'call_timeout' },
    ]);
    expect(fake.calls).toHaveLength(1); // 超时归类不去 chat.abort
  });

  test('退出码 2、stderr 也是空的 ⇒ 固定文案', async () => {
    const { events } = await spawnExec({}, {}, { exitCode: OPENCLAW_EXEC_EXIT_TIMEOUT });
    expect(events).toEqual([
      { type: 'error', message: OPENCLAW_EXEC_TIMEOUT_MESSAGE, code: 'timeout', callTimeout: 'call_timeout' },
    ]);
  });

  test('退出码 1 ⇒ 照旧 nonzero_exit（退出码翻译不揽一般失败）', async () => {
    const { events } = await spawnExec({}, {}, { stderr: ['something broke'], exitCode: 1 });
    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=crash_exit 一行），正文照旧原样透传。
    expect(events).toEqual([
      { type: 'error', message: 'something broke', code: 'nonzero_exit', deathChain: expect.stringContaining('"cat":"crash_exit"') },
    ]);
  });

  test('信封自报超时 + 退出码 2 ⇒ 先上送的是信封那条 timeout（上层只消费第一条 error）', async () => {
    const { events } = await spawnExec(
      {},
      {},
      {
        stdout: [errorEnvelope({ message: 'Agent run timed out', kind: 'timeout' }, { status: 'timeout' })],
        stderr: ['Agent run timed out'],
        exitCode: OPENCLAW_EXEC_EXIT_TIMEOUT,
      }
    );
    expect(events.map((event) => event.type)).toEqual(['error', 'error']);
    expect(events[0]).toEqual({
      type: 'error',
      message: 'Agent run timed out',
      code: 'timeout',
      callTimeout: 'call_timeout',
      usage: USAGE,
      costUsd: 0.0012,
      model: ENVELOPE_MODEL,
    });
    // 没有 done：失败与正常结束是两种语义，不同时出现。
    expect(events.some((event) => event.type === 'done')).toBe(false);
  });

  test('信封自报限流 ⇒ 立刻杀树、只有这一条 error、不拉中止命令', async () => {
    const { events, fake } = await spawnExec(
      {},
      {},
      {
        stdout: [
          errorEnvelope({ message: 'API Error: Request rejected (429)', kind: 'agent_error' }),
        ],
        exitCode: 1,
      }
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', code: 'rate_limited', usage: USAGE });
    expect(fake.calls).toHaveLength(1);
    expect(fake.kills).toEqual(['SIGTERM']);
  });
});

// ============================================================================
// 7. parseExitCode 钩子的 runtime 契约（与具体 CLI 无关）
// ============================================================================

/** 带退出码翻译钩子的最小 adapter（jsonl，什么都不解析）；传 undefined = 不带钩子。 */
function stubAdapter(parseExitCode: CliAdapter['parseExitCode']): CliAdapter {
  return {
    kind: 'openclaw',
    binary: 'openclaw',
    outputMode: 'jsonl',
    buildArgs: (prompt) => ['run', prompt],
    parseLine: () => [],
    parseExitCode,
  };
}

describe('parseExitCode 钩子的 runtime 契约', () => {
  test('交回 error ⇒ 原样上送，取代 nonzero_exit（不补 done、不补第二条 error）', async () => {
    const events = await collect(
      createCliTransport(stubAdapter(() => ({ type: 'error', message: '超时了', code: 'timeout' })), {
        factory: createFakeProcessFactory({ stderr: ['x'], exitCode: 2 }).factory,
      }).spawn('你好', {})
    );
    expect(events).toEqual([{ type: 'error', message: '超时了', code: 'timeout' }]);
  });

  test('钩子拿到的 stderr 尾巴已截断（MAX_STDERR_TAIL）', async () => {
    const seen: string[] = [];
    await collect(
      createCliTransport(
        stubAdapter((_exitCode, tail) => {
          seen.push(tail);
          return null;
        }),
        { factory: createFakeProcessFactory({ stderr: [`行\n${'长'.repeat(MAX_STDERR_TAIL + 50)}`], exitCode: 1 }).factory }
      ).spawn('你好', {})
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(MAX_STDERR_TAIL + 1); // 「…」+ 尾巴
    expect(seen[0]?.startsWith('…')).toBe(true);
  });

  test('交回 null ⇒ 回落既有的 nonzero_exit', async () => {
    const events = await collect(
      createCliTransport(stubAdapter(() => null), {
        factory: createFakeProcessFactory({ stderr: ['boom'], exitCode: 1 }).factory,
      }).spawn('你好', {})
    );
    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=crash_exit 一行），正文照旧原样透传。
    expect(events).toEqual([
      { type: 'error', message: 'boom', code: 'nonzero_exit', deathChain: expect.stringContaining('"cat":"crash_exit"') },
    ]);
  });

  test('交回的不是 error（如 message）⇒ 不上送它、回落 nonzero_exit（不编造结论）', async () => {
    const events = await collect(
      createCliTransport(stubAdapter(() => ({ type: 'message', text: '假装成功' })), {
        factory: createFakeProcessFactory({ stderr: ['boom'], exitCode: 1 }).factory,
      }).spawn('你好', {})
    );
    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=crash_exit 一行），正文照旧原样透传。
    expect(events).toEqual([
      { type: 'error', message: 'boom', code: 'nonzero_exit', deathChain: expect.stringContaining('"cat":"crash_exit"') },
    ]);
  });

  test('钩子抛错 ⇒ 一行日志 + 回落 nonzero_exit（不让整轮对话炸掉）', async () => {
    const lines: string[] = [];
    const events = await collect(
      createCliTransport(
        stubAdapter(() => {
          throw new Error('boom');
        }),
        { factory: createFakeProcessFactory({ stderr: ['boom'], exitCode: 1 }).factory, logger: (line) => lines.push(line) }
      ).spawn('你好', {})
    );
    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=crash_exit 一行），正文照旧原样透传。
    expect(events).toEqual([
      { type: 'error', message: 'boom', code: 'nonzero_exit', deathChain: expect.stringContaining('"cat":"crash_exit"') },
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toBe('[cli-transport] openclaw 退出码翻译失败：boom');
  });

  test('退出码 0 ⇒ 永远不调钩子（成功就是成功）', async () => {
    const calls: number[] = [];
    await collect(
      createCliTransport(
        stubAdapter((exitCode) => {
          calls.push(exitCode);
          return null;
        }),
        { factory: createFakeProcessFactory({ exitCode: 0 }).factory }
      ).spawn('你好', {})
    );
    expect(calls).toEqual([]);
  });

  test('已被取消 / 已超时 ⇒ 不调钩子（终止原因先胜出）', async () => {
    const calls: number[] = [];
    const adapter = stubAdapter((exitCode) => {
      calls.push(exitCode);
      return { type: 'error', message: '不该被采纳', code: 'timeout' };
    });
    const timedOut = await collect(
      createCliTransport(adapter, { factory: createFakeProcessFactory({ autoClose: false }).factory }).spawn('你好', {
        timeoutMs: 20,
      })
    );
    // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
    expect(timedOut).toEqual([
      {
        type: 'error',
        message: expect.stringMatching(/^墙钟超时，已终止进程（合同 timeout-ms=\d+，实际存活 \d+ms）$/),
        code: 'timeout',
        deathChain: expect.stringContaining('"cat":"timeout"'),
      },
    ]);

    const controller = new AbortController();
    const fake = createFakeProcessFactory({ autoClose: false });
    const pumping = collect(
      createCliTransport(adapter, { factory: fake.factory }).spawn('你好', { signal: controller.signal })
    );
    await waitFor(() => fake.calls.length === 1);
    controller.abort();
    expect(await pumping).toEqual([
      { type: 'error', message: '调用被取消，已终止进程', code: 'aborted', deathChain: expect.stringContaining('"cat":"cancelled"') },
    ]);
    expect(calls).toEqual([]);
  });

  test('没提供钩子的 adapter：非 0 退出照旧 nonzero_exit', async () => {
    const events = await collect(
      createCliTransport(stubAdapter(undefined), {
        factory: createFakeProcessFactory({ stderr: ['boom'], exitCode: 2 }).factory,
      }).spawn('你好', {})
    );
    // R7 起 error 事件带独立 deathChain 字段（链 JSON：cat=crash_exit 一行），正文照旧原样透传。
    expect(events).toEqual([
      { type: 'error', message: 'boom', code: 'nonzero_exit', deathChain: expect.stringContaining('"cat":"crash_exit"') },
    ]);
  });
});

// ============================================================================
// 8. runtime（真进程：真实 child_process + 磁盘上的假 openclaw）
// ============================================================================

/**
 * 仅测试用的假 `openclaw`：把 argv 追加写进 `$FAKE_OPENCLAW_ARGV_FILE`（每次调用以一行 `#call` 起头、
 * 一项一行），把**子进程自己看到的** pwd / TMPDIR 写进 `$FAKE_OPENCLAW_ENV_FILE`，再按
 * `FAKE_OPENCLAW_EXEC_MODE` 行为 —— ok：回一份 pretty-print 的信封（文本里带上它看到的 pwd / TMPDIR）；
 * sleep：拉一个 sleep 一起等（只能被 killTree 收掉）；timeout：往 stderr 写一行、以退出码 2 退出。
 */
const FAKE_OPENCLAW_EXEC_SCRIPT = `#!/usr/bin/env bash
set -u
{
  printf '#call\\n'
  for arg in "$@"; do printf '%s\\n' "$arg"; done
} >> "$FAKE_OPENCLAW_ARGV_FILE"
{
  printf 'pwd=%s\\n' "$PWD"
  printf 'tmpdir=%s\\n' "\${TMPDIR-<unset>}"
} > "$FAKE_OPENCLAW_ENV_FILE"
case "\${FAKE_OPENCLAW_EXEC_MODE-}" in
  ok)
    printf '{
  "status": "ok",
  "final": "pwd=%s tmpdir=%s",
  "payloads": [],
  "usage": { "input": 120, "output": 30, "total": 150 },
  "costUsd": 0.0012,
  "model": "provider/envelope-actual-model",
  "sessionId": "sess-fake-exec"
}\\n' "$PWD" "\${TMPDIR-<unset>}"
    exit 0 ;;
  sleep)
    sleep 600 &
    echo "$$ $!" >> "$FAKE_OPENCLAW_PID_FILE"
    wait ;;
  timeout)
    echo 'Agent run timed out' >&2
    exit 2 ;;
esac
exit 3
`;

/** 读假 CLI 落盘的调用记录（每次调用一组 argv）。 */
function readInvocations(file: string): string[][] {
  if (!fs.existsSync(file)) return [];
  const lines = fs.readFileSync(file, 'utf-8').split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const calls: string[][] = [];
  for (const line of lines) {
    if (line === '#call') {
      calls.push([]);
      continue;
    }
    if (calls.length === 0) continue;
    calls[calls.length - 1]?.push(line);
  }
  return calls;
}

/** 读假 CLI 落盘的 pid（空白分隔）。 */
function readPids(file: string): number[] {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf-8')
    .split(/\s+/)
    .map((item) => Number(item))
    .filter((pid) => Number.isInteger(pid) && pid > 0);
}

/** 进程还活着吗（signal 0 只做存在性检查，不真的发信号）。 */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('exec 形态 × runtime（真进程）', () => {
  const isPosix = process.platform !== 'win32';
  let binDir = '';
  let sandbox = '';
  let worktree = '';

  beforeAll(() => {
    // 假 openclaw 只出现在「被拉起的子进程」的 PATH 最前面（经工厂级 env 注入），本进程的 PATH 不动。
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ocexec-fake-'));
    fs.writeFileSync(path.join(binDir, 'openclaw'), FAKE_OPENCLAW_EXEC_SCRIPT, { mode: 0o755 });
    sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ocexec-real-'));
    worktree = path.join(sandbox, 'task-worktree');
    fs.mkdirSync(worktree);
  });

  afterAll(() => {
    fs.rmSync(binDir, { recursive: true, force: true });
    fs.rmSync(sandbox, { recursive: true, force: true });
  });

  const fileOf = (name: string): string => path.join(binDir, `${name}.exec`);
  const envFor = (name: string, mode: 'ok' | 'sleep' | 'timeout'): Record<string, string> => ({
    FAKE_OPENCLAW_ARGV_FILE: fileOf(`${name}.argv`),
    FAKE_OPENCLAW_ENV_FILE: fileOf(`${name}.env`),
    FAKE_OPENCLAW_PID_FILE: fileOf(`${name}.pid`),
    FAKE_OPENCLAW_EXEC_MODE: mode,
  });
  /** 真实工厂：PATH 里挂上假 openclaw；工厂级 env 里故意带一个别的 TMPDIR（必须被钉过去的那个赢）。 */
  const realFactory = (): ProcessFactory =>
    createNodeProcessFactory({
      env: { PATH: `${binDir}:${process.env.PATH ?? ''}`, TMPDIR: '/factory-level/tmp' },
    });

  (isPosix ? test : test.skip)(
    '① 子进程实际拿到的 cwd / TMPDIR 与 argv 里的 --cwd 同源；pretty-print 的信封被解析、用量带到 done',
    async () => {
      const env = envFor('ok', 'ok');
      const tmpDir = path.join(sandbox, 'data', 'tmp');
      expect(fs.existsSync(tmpDir)).toBe(false);
      const transport = createCliTransport(createOpenclawAdapter({ exec: true, tmpDir }), {
        factory: realFactory(),
      });

      const events = await collect(transport.spawn('列目录', { cwd: worktree, model: MODEL, env }));

      // 调用记录：只拉过这一次，argv 与纯函数拼出来的逐项一致。
      const calls = readInvocations(env.FAKE_OPENCLAW_ARGV_FILE);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual([...buildOpenclawExecArgs('列目录', { cwd: worktree, model: MODEL })]);
      expect(calls[0]).toEqual([
        'agent',
        'exec',
        '--cwd',
        worktree,
        '--model',
        MODEL,
        '--config',
        DEFAULT_CONFIG_PATH,
        '--config-override',
        OVERRIDE_JSON,
        '--json',
        '--',
        '列目录',
      ]);

      // 子进程自己看到的：工作目录 = argv 里的 --cwd；TMPDIR = 钉过去的那个（不是逐次 / 工厂级 / 宿主的）。
      const seen = fs.readFileSync(env.FAKE_OPENCLAW_ENV_FILE, 'utf-8');
      expect(seen).toBe(`pwd=${worktree}\ntmpdir=${tmpDir}\n`);
      expect(fs.existsSync(tmpDir)).toBe(true);

      const text = `pwd=${worktree} tmpdir=${tmpDir}`;
      expect(events).toEqual([
        { type: 'message', text, usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
        { type: 'done', exitCode: 0, text, sessionId: null, usage: USAGE, costUsd: 0.0012, model: ENVELOPE_MODEL },
      ]);
    },
    20000
  );

  (isPosix ? test : test.skip)(
    '② 取消：只杀这一棵树（假 CLI 本体与它拉的 sleep 都不在了），没有第二条命令',
    async () => {
      const env = envFor('cancel', 'sleep');
      const controller = new AbortController();
      const transport = createCliTransport(createOpenclawAdapter({ exec: true }), {
        factory: realFactory(),
      });

      const pumping = collect(transport.spawn('列目录', { cwd: worktree, env, signal: controller.signal }));
      await waitFor(() => readPids(env.FAKE_OPENCLAW_PID_FILE).length === 2);
      controller.abort();
      const events = await pumping;

      // R7 起 error 事件带独立 deathChain 字段（链 JSON 的 cat 按死因如实分派），正文照旧原样透传。
      expect(events).toEqual([
        { type: 'error', message: '调用被取消，已终止进程', code: 'aborted', deathChain: expect.stringContaining('"cat":"cancelled"') },
      ]);
      // 只拉过主命令这一条（没有 chat.abort）。
      expect(readInvocations(env.FAKE_OPENCLAW_ARGV_FILE)).toHaveLength(1);
      // 没有残留进程。
      const pids = readPids(env.FAKE_OPENCLAW_PID_FILE);
      expect(pids).toHaveLength(2);
      await waitFor(() => pids.every((pid) => !isAlive(pid)), 3000);
      for (const pid of pids) expect(isAlive(pid)).toBe(false);
    },
    20000
  );

  (isPosix ? test : test.skip)('③ 上游以退出码 2 退出 ⇒ 真实 stderr 的最后一行进了 error{timeout}', async () => {
    const env = envFor('timeout', 'timeout');
    const transport = createCliTransport(createOpenclawAdapter({ exec: true }), { factory: realFactory() });

    const events = await collect(transport.spawn('列目录', { cwd: worktree, env }));

    expect(events).toEqual([
      { type: 'error', message: 'Agent run timed out', code: 'timeout', callTimeout: 'call_timeout' },
    ]);
    expect(readInvocations(env.FAKE_OPENCLAW_ARGV_FILE)).toHaveLength(1);
  });
});
