/**
 * Stratix 薄 CLI（scripts/stratix-cli.mjs，E13）用例。
 *
 * 跑法：起本地 mock MCP 端点（node:http），CLI 经 STRATIX_MCP_URL 指过去，
 * 逐命令断言：
 *   · 请求形状 —— initialize 握手 + tools/call 的工具名与入参逐字段核对；
 *   · session.json 往返 —— claim 存（0600），heartbeat / complete / fail 带出，成功后清；
 *   · 输出渲染 —— 人话与 --raw 两路；
 *   · 错误路径三连 —— 连接拒绝 / MCP isError / 缺参，另加 HTTP 401、JSON-RPC 错误、超时；
 *   · 转发 —— merge-train 参数透传、doctor 目标缺失的人话报错。
 * 不连真实引擎；不删既有用例、不 skip。
 */
import { spawn, spawnSync } from 'node:child_process'
import * as http from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'stratix-cli.mjs')
const NODE = process.execPath

interface RunResult {
  rc: number
  stdout: string
  stderr: string
}

interface RpcBody {
  id?: number | null
  method?: string
  params?: { name?: string; arguments?: Record<string, unknown> }
}

interface RecordedRequest {
  url: string
  headers: http.IncomingHttpHeaders
  body: RpcBody
}

interface MockResponderResult {
  status?: number
  headers?: Record<string, string>
  body: unknown
}

type MockResponder = (req: { url: string; headers: http.IncomingHttpHeaders; body: RpcBody }) => MockResponderResult

interface MockMcp {
  url: string
  requests: RecordedRequest[]
  close: () => Promise<void>
}

function startMockMcp(responder: MockResponder): Promise<MockMcp> {
  const requests: RecordedRequest[] = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      let body: RpcBody = {}
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as RpcBody
      } catch {
        body = {}
      }
      const record = { url: req.url ?? '', headers: req.headers, body }
      requests.push(record)
      const out = responder({ url: req.url ?? '', headers: req.headers, body })
      res.writeHead(out.status ?? 200, {
        'content-type': typeof out.body === 'string' ? 'text/event-stream' : 'application/json',
        ...(out.headers ?? {}),
      })
      res.end(typeof out.body === 'string' ? out.body : JSON.stringify(out.body))
    })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0
      resolve({
        url: `http://127.0.0.1:${port}/mcp`,
        requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      })
    })
  })
}

// ---------------------------------------------------------------------------
// mock 信封工具（与引擎 envelope.ts 同形）
// ---------------------------------------------------------------------------

function okEnvelope(data: unknown): Record<string, unknown> {
  return { ok: true, data }
}

function errEnvelope(code: string, message: string, hint = '按工具描述改参数'): Record<string, unknown> {
  return { ok: false, error: { code, message, retryable: false, hint } }
}

function rpcResult(id: number | null | undefined, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, result }
}

function rpcError(id: number | null | undefined, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }
}

function sse(obj: unknown): string {
  return `event: message\ndata: ${JSON.stringify(obj)}\n\n`
}

type ToolResponse =
  | Record<string, unknown>
  | Array<Record<string, unknown>>
  | ((args: Record<string, unknown>) => Record<string, unknown>)

/**
 * 夹具即数据：没带 ok 字段的裸 data 自动包成成功信封（引擎 envelope.ts 的 {ok,data} 同形）；
 * 已是信封的（errEnvelope 等）原样透出。
 */
function asEnvelope(v: Record<string, unknown> | Array<Record<string, unknown>>): Record<string, unknown> {
  if (!Array.isArray(v) && typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>).ok === 'boolean') {
    return v
  }
  return okEnvelope(v)
}

/** 缺省 mock：initialize 回握手 + 会话头；tools/call 按工具名查表回信封。 */
function defaultResponder(tools: Record<string, ToolResponse>): MockResponder {
  return ({ body }) => {
    if (body.method === 'initialize') {
      return {
        headers: { 'mcp-session-id': 'mock-session-1' },
        body: rpcResult(body.id, {
          protocolVersion: '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'mock-stratix', version: '0.1.0' },
        }),
      }
    }
    if (body.method === 'tools/call') {
      const tool = body.params?.name ?? ''
      const make = tools[tool]
      if (make === undefined) {
        return {
          body: rpcResult(body.id, {
            content: [{ type: 'text', text: JSON.stringify(errEnvelope('invalid_arguments', `mock 未配置工具 ${tool}`)) }],
            isError: true,
            structuredContent: errEnvelope('invalid_arguments', `mock 未配置工具 ${tool}`),
          }),
        }
      }
      const envelope = asEnvelope(typeof make === 'function' ? make(body.params?.arguments ?? {}) : make)
      return {
        body: rpcResult(body.id, {
          content: [{ type: 'text', text: JSON.stringify(envelope) }],
          structuredContent: envelope,
        }),
      }
    }
    return { status: 404, body: 'not found' }
  }
}

// ---------------------------------------------------------------------------
// 认领回执夹具（与 PullClaimReceipt 同形：snake_case 线上名）
// ---------------------------------------------------------------------------

const RECEIPT: Record<string, unknown> = {
  task_id: 'task_e13_test_1',
  identity: 'driver-fallback',
  worker_id: 'stratix-cli',
  workspace: { path: '/tmp/e13-worktree', branch: 'stratix/task_e13_test_1', baseCommit: 'abc1234def5678' },
  spec: { text: 'E13 测试合同：十命令薄 CLI，HTTP MCP 唯一后端。', version: 1 },
  delivery: { allowedPaths: ['reports/'], verificationCommands: ['echo ok'] },
  verification_commands: ['echo ok'],
  scope_token: 'st_e13token_abcd1234567890xyzq',
  claim_epoch: 1,
  lease_until: Date.now() + 900_000,
}

const CANDIDATES: Record<string, unknown> = {
  claim: false,
  candidates: [
    { task_id: 'task_e13_c1', title: '写薄 CLI 报告', kind: 'docs', priority: 'P1', waitingMs: 65_000 },
  ],
  excluded: [{ task_id: 'task_e13_x1', reason: 'dependency_unmet' }],
  returned: 1,
  total: 2,
  truncated: true,
}

const HEARTBEAT_RESULT: Record<string, unknown> = {
  task_id: RECEIPT.task_id,
  status: 'running',
  claim_epoch: 1,
  lease_until: Date.now() + 1_800_000,
  lease_ms: 900_000,
}

const COMPLETE_RESULT: Record<string, unknown> = {
  task_id: RECEIPT.task_id,
  status: 'completed',
  stage: 'delivered',
  commit: 'deadbee',
  claim_epoch: 1,
  identity: 'driver-fallback',
}

const FAIL_RESULT: Record<string, unknown> = {
  task_id: RECEIPT.task_id,
  status: 'failed',
  stage: 'failed',
  claim_epoch: 1,
  identity: 'driver-fallback',
}

const TASK_PAGE: Record<string, unknown> = {
  tasks: [
    {
      taskId: 'task_e13_c1',
      characterId: 'pool:unclaimed',
      instanceId: 'wsp_sandbox',
      driver: 'external:xunji',
      status: 'queued',
      failureCode: null,
      goalTitle: '写薄 CLI 报告',
    },
  ],
  next_cursor: null,
}

const DRIVER_ROWS: Array<Record<string, unknown>> = [
  { instance_id: 'wsp_sandbox', driver: 'external:xunji', updated_at: 1796504337400, external: true },
]

// ---------------------------------------------------------------------------
// CLI 执行助手
// ---------------------------------------------------------------------------

let workDir = ''

function sessionPath(): string {
  return path.join(workDir, 'session.json')
}

function readSessionFile(): Record<string, unknown> {
  return JSON.parse(readFileSync(sessionPath(), 'utf8')) as Record<string, unknown>
}

/**
 * 跑一次 CLI。为什么用异步 spawn 而不是 spawnSync：mock MCP 端点就跑在 jest
 * 同一个进程里 —— spawnSync 会阻塞事件循环，mock 的请求处理器永远轮不到执行，
 * CLI 只能干等 30s 超时（第一批用例全红的根因，见 2026-12-11 E13 报告 §偏差）。
 */
function runCli(args: string[], opts: { cwd?: string; env?: Record<string, string> } = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(NODE, [SCRIPT, ...args], {
      cwd: opts.cwd ?? workDir,
      env: {
        ...process.env,
        STRATIX_SESSION_FILE: sessionPath(),
        ...(opts.env ?? {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (c: Buffer) => {
      stdout += c.toString('utf8')
    })
    child.stderr?.on('data', (c: Buffer) => {
      stderr += c.toString('utf8')
    })
    const killer = setTimeout(() => child.kill('SIGKILL'), 15000)
    child.on('close', (code) => {
      clearTimeout(killer)
      resolve({ rc: code ?? 1, stdout, stderr })
    })
  })
}

/** 经 node ESM 子进程调真模块的纯函数（jest CJS 不能直接 import .mjs，同 sac-release 口径）。 */
function callPure(fn: string, args: unknown[]): { ok: boolean; value?: unknown; error?: string } {
  const script = `
import * as mod from ${JSON.stringify(SCRIPT)};
const args = JSON.parse(process.argv[1]);
try {
  process.stdout.write(JSON.stringify({ ok: true, value: mod[${JSON.stringify(fn)}](...args) }));
} catch (e) {
  process.stdout.write(JSON.stringify({ ok: false, error: String((e && e.message) || e) }));
}
`
  const res = spawnSync(NODE, ['--input-type=module', '-e', script, JSON.stringify(args)], {
    cwd: __dirname,
    encoding: 'utf8',
  })
  expect(res.status).toBe(0)
  return JSON.parse(res.stdout ?? '{}') as { ok: boolean; value?: unknown; error?: string }
}

beforeEach(() => {
  workDir = mkdtempSync(path.join(tmpdir(), 'stratix-cli-e13-'))
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// worker 四拍：请求形状 + session 往返
// ---------------------------------------------------------------------------

describe('ready（候选列表）', () => {
  test('默认：initialize 握手在前，tools/call 形状 = claim:false + 自报 worker_id，候选人性化打印', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: CANDIDATES }))
    try {
      const res = await runCli(['ready', '--raw'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests).toHaveLength(2)
      const [init, call] = mock.requests
      expect(init.body.method).toBe('initialize')
      expect((init.body.params as Record<string, unknown>).protocolVersion).toBe('2024-11-05')
      expect(((init.body.params as Record<string, unknown>).clientInfo as Record<string, unknown>).name).toBe('stratix-cli')
      expect(call.body.method).toBe('tools/call')
      expect(call.body.params?.name).toBe('stratix_task_claim')
      expect(call.body.params?.arguments).toEqual({ claim: false, worker_id: 'stratix-cli' })
      // 握手拿到的会话头要带到后续调用上
      expect(call.headers['mcp-session-id']).toBe('mock-session-1')
      // --raw 原样透出统一信封
      expect(JSON.parse(res.stdout)).toEqual({ ok: true, data: CANDIDATES })
    } finally {
      await mock.close()
    }
  })

  test('人性化输出：候选行 + 排除原因 + 下一步', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: CANDIDATES }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(res.stdout).toContain('待领候选 1 条')
      expect(res.stdout).toContain('task_e13_c1 [docs/P1] 写薄 CLI 报告')
      expect(res.stdout).toContain('task_e13_x1（dependency_unmet）')
      expect(res.stdout).toContain('stratix claim')
    } finally {
      await mock.close()
    }
  })

  test('--limit 与 --worker-id / --ticket 透传；--limit 出界客户端先拒', async () => {
    const mock = await startMockMcp(
      defaultResponder({ stratix_task_claim: () => CANDIDATES }),
    )
    try {
      let res = await runCli(['ready', '--limit', '2', '--worker-id', 'w1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      // 每次进程调用都有握手：第 n 次 CLI 调用的 tools/call 落在 requests[2n-1]
      expect(mock.requests[1].body.params?.arguments).toEqual({ claim: false, worker_id: 'w1', limit: 2 })

      res = await runCli(['ready', '--ticket', 'tk1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.arguments).toEqual({ claim: false, wake_ticket: 'tk1' })

      res = await runCli(['ready', '--limit=0'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('1–3')
      // 出界在客户端就死了：没有第三次 HTTP 调用
      expect(mock.requests).toHaveLength(4)
    } finally {
      await mock.close()
    }
  })
})

describe('claim（认领 → session.json）', () => {
  test('请求形状 + 回执落盘（关键字段 / 0600 权限）+ SPEC 全文与脱敏令牌打印', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT }))
    try {
      const res = await runCli(['claim', '--worker-id', 'w1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.name).toBe('stratix_task_claim')
      expect(mock.requests[1].body.params?.arguments).toEqual({ claim: true, worker_id: 'w1' })

      expect(existsSync(sessionPath())).toBe(true)
      const session = readSessionFile()
      expect(session.task_id).toBe(RECEIPT.task_id)
      expect(session.scope_token).toBe(RECEIPT.scope_token)
      expect(session.claim_epoch).toBe(1)
      // worker_id 存的是回执里的（服务端认定的身份），不是 CLI 入参
      expect(session.worker_id).toBe(RECEIPT.worker_id)
      expect(session.workspace).toEqual(RECEIPT.workspace)
      expect(session.lease_until).toBe(RECEIPT.lease_until)
      expect(typeof session.claimed_at).toBe('string')
      expect((statSync(sessionPath()).mode & 0o777)).toBe(0o600)

      expect(res.stdout).toContain('已认领 task_e13_test_1')
      expect(res.stdout).toContain('E13 测试合同：十命令薄 CLI')
      expect(res.stdout).not.toContain(RECEIPT.scope_token as string)
      expect(res.stdout).toContain('…')
    } finally {
      await mock.close()
    }
  })

  test('带票认领：arguments 用 wake_ticket 且不带 worker_id，票进会话', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT }))
    try {
      const res = await runCli(['claim', '--ticket', 'wt_e13'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ claim: true, wake_ticket: 'wt_e13' })
      expect(readSessionFile().wake_ticket).toBe('wt_e13')
    } finally {
      await mock.close()
    }
  })

  test('claim 被拒（no_claimable_task）：exit 1 + 人话，不写会话', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_claim: errEnvelope('no_claimable_task', '当前没有排队的拉取式任务', '等入队后再认领'),
      }),
    )
    try {
      const res = await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('no_claimable_task')
      expect(res.stderr).toContain('等入队后再认领')
      expect(existsSync(sessionPath())).toBe(false)
    } finally {
      await mock.close()
    }
  })
})

describe('heartbeat / complete / fail（读会话带出令牌）', () => {
  test('heartbeat：带 task_id + scope_token，成功后刷新会话里的租约', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT, stratix_task_heartbeat: HEARTBEAT_RESULT }))
    try {
      expect((await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })).rc).toBe(0)
      const res = await runCli(['heartbeat'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.name).toBe('stratix_task_heartbeat')
      expect(mock.requests[3].body.params?.arguments).toEqual({ task_id: RECEIPT.task_id, scope_token: RECEIPT.scope_token })
      expect(readSessionFile().lease_until).toBe(HEARTBEAT_RESULT.lease_until)
      expect(res.stdout).toContain('已续租 task_e13_test_1')
    } finally {
      await mock.close()
    }
  })

  test('heartbeat：无会话 → exit 1 人话指路', async () => {
    const mock = await startMockMcp(defaultResponder({}))
    try {
      const res = await runCli(['heartbeat'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('没有在办会话')
      expect(res.stderr).toContain('stratix claim')
    } finally {
      await mock.close()
    }
  })

  test('complete：带 summary + 会话身份四件，成功后清会话', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT, stratix_task_complete: COMPLETE_RESULT }))
    try {
      expect((await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })).rc).toBe(0)
      const res = await runCli(['complete', '--summary', '十命令落地，mock 全绿'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.name).toBe('stratix_task_complete')
      expect(mock.requests[3].body.params?.arguments).toEqual({
        task_id: RECEIPT.task_id,
        summary: '十命令落地，mock 全绿',
        worker_id: RECEIPT.worker_id,
        claim_epoch: 1,
        scope_token: RECEIPT.scope_token,
      })
      expect(existsSync(sessionPath())).toBe(false)
      expect(res.stdout).toContain('已交付 task_e13_test_1，status=completed，stage=delivered，commit=deadbee')
      expect(res.stdout).toContain('会话已关闭')
    } finally {
      await mock.close()
    }
  })

  test('complete：带票会话用 wake_ticket 鉴权（不带 worker_id），--commit 透传', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_complete: COMPLETE_RESULT }))
    try {
      writeFileSync(
        sessionPath(),
        JSON.stringify({
          version: 1,
          task_id: 'task_e13_tk',
          wake_ticket: 'wt_9',
          worker_id: 'pump-worker',
          scope_token: null,
          claim_epoch: 2,
          workspace: null,
          lease_until: 0,
          claimed_at: '2026-12-11T00:00:00.000Z',
        }),
      )
      const res = await runCli(['complete', '--summary', 's', '--commit', 'abc123'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({
        task_id: 'task_e13_tk',
        summary: 's',
        wake_ticket: 'wt_9',
        claim_epoch: 2,
        commit: 'abc123',
      })
    } finally {
      await mock.close()
    }
  })

  test('complete：缺 --summary → exit 1 用法提示；无 scope_token 的会话只带 task_id 心跳', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_heartbeat: { task_id: 'task_ns', status: 'running', claim_epoch: 1, lease_until: 1797000000000, lease_ms: 900_000 },
      }),
    )
    try {
      let res = await runCli(['complete'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('--summary')

      writeFileSync(
        sessionPath(),
        JSON.stringify({ version: 1, task_id: 'task_ns', scope_token: null, claim_epoch: null, worker_id: null, wake_ticket: null, workspace: null, lease_until: 0, claimed_at: '' }),
      )
      res = await runCli(['heartbeat'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_ns' })
    } finally {
      await mock.close()
    }
  })

  test('fail：reason_code 枚举校验 + detail 透传 + 成功后清会话', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_claim: RECEIPT, stratix_task_fail: FAIL_RESULT }))
    try {
      expect((await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })).rc).toBe(0)
      const res = await runCli(['fail', '--reason', 'environment', '--detail', 'bwrap 起不来'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.arguments).toEqual({
        task_id: RECEIPT.task_id,
        reason_code: 'environment',
        detail: 'bwrap 起不来',
        worker_id: RECEIPT.worker_id,
        claim_epoch: 1,
        scope_token: RECEIPT.scope_token,
      })
      expect(existsSync(sessionPath())).toBe(false)
      expect(res.stdout).toContain('已报失败 task_e13_test_1')
    } finally {
      await mock.close()
    }
  })

  test('fail：缺 --reason / --detail / 码不在枚举 → exit 1 且报可选码', async () => {
    const mock = await startMockMcp(defaultResponder({}))
    try {
      writeFileSync(
        sessionPath(),
        JSON.stringify({ version: 1, task_id: 'task_f', scope_token: null, claim_epoch: null, worker_id: 'w', wake_ticket: null, workspace: null, lease_until: 0, claimed_at: '' }),
      )
      let res = await runCli(['fail', '--detail', 'd'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('--reason')
      expect(res.stderr).toContain('spec_unclear')

      res = await runCli(['fail', '--reason', 'nonsense', '--detail', 'd'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('out_of_scope_blocked')

      res = await runCli(['fail', '--reason', 'other'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('--detail')
    } finally {
      await mock.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 救场三件
// ---------------------------------------------------------------------------

describe('task list / show / reset', () => {
  test('task list：--phase 映射到 view，人性化行读 camelCase 字段，--raw 出信封', async () => {
    const mock = await startMockMcp(defaultResponder({ stratix_task_list: TASK_PAGE }))
    try {
      let res = await runCli(['task', 'list'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ view: 'active' })
      expect(res.stdout).toContain('task_e13_c1 [queued] 写薄 CLI 报告')

      res = await runCli(['task', 'list', '--phase', 'done', '--raw'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.arguments).toEqual({ view: 'done' })
      expect(JSON.parse(res.stdout)).toEqual({ ok: true, data: TASK_PAGE })

      res = await runCli(['task', 'list', '--phase', 'bogus'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('active / done / failed')
    } finally {
      await mock.close()
    }
  })

  test('task show：<task_id> 直传 stratix_task_status；缺 id → exit 1', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_status: {
          taskId: 'task_e13_c1',
          status: 'queued',
          output: '排队中',
        },
      }),
    )
    try {
      let res = await runCli(['task', 'show', 'task_e13_c1'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_e13_c1' })
      expect(res.stdout).toContain('任务 task_e13_c1')
      expect(res.stdout).toContain('状态：queued')
      expect(res.stdout).toContain('排队中')

      res = await runCli(['task', 'show'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('task show')
    } finally {
      await mock.close()
    }
  })

  test('task reset cancelled：走 stratix_task_cancel', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_cancel: { task_id: 'task_e13_c1', status: 'cancelled', idempotent: false },
      }),
    )
    try {
      const res = await runCli(['task', 'reset', 'task_e13_c1', 'cancelled', '--detail', '派错了'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.name).toBe('stratix_task_cancel')
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_e13_c1', reason: '派错了' })
      expect(res.stdout).toContain('已取消 task_e13_c1')
    } finally {
      await mock.close()
    }
  })

  test('task reset failed：无会话 → 受控停止（cancel）；会话对上 → stratix_task_fail（缺省 other）+ 清会话', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_cancel: { task_id: 'task_other', status: 'failed', idempotent: false },
        stratix_task_fail: FAIL_RESULT,
      }),
    )
    try {
      let res = await runCli(['task', 'reset', 'task_other', 'failed'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[1].body.params?.name).toBe('stratix_task_cancel')
      expect(mock.requests[1].body.params?.arguments).toEqual({ task_id: 'task_other', reason: expect.stringContaining('stratix task reset') })

      writeFileSync(
        sessionPath(),
        JSON.stringify({ version: 1, task_id: 'task_mine', scope_token: 'st_x', claim_epoch: 1, worker_id: 'w', wake_ticket: null, workspace: null, lease_until: 0, claimed_at: '' }),
      )
      res = await runCli(['task', 'reset', 'task_mine', 'failed'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(mock.requests[3].body.params?.name).toBe('stratix_task_fail')
      expect(mock.requests[3].body.params?.arguments).toEqual({
        task_id: 'task_mine',
        reason_code: 'other',
        detail: expect.stringContaining('救场收尾'),
        worker_id: 'w',
        claim_epoch: 1,
        scope_token: 'st_x',
      })
      expect(existsSync(sessionPath())).toBe(false)

      res = await runCli(['task', 'reset', 'task_mine', 'queued'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('cancelled / failed')
    } finally {
      await mock.close()
    }
  })

  test('task 子命令名错误 → exit 1', async () => {
    const mock = await startMockMcp(defaultResponder({}))
    try {
      const res = await runCli(['task', 'purge'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('list / show / reset')
    } finally {
      await mock.close()
    }
  })
})

// ---------------------------------------------------------------------------
// status（一屏三调用）
// ---------------------------------------------------------------------------

describe('status（运维一屏）', () => {
  test('三调用：driver_status + task_list(active) + task_list(failed)，输出含在线/驱动者/条数', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_driver_status: DRIVER_ROWS,
        stratix_task_list: TASK_PAGE,
      }),
    )
    try {
      const res = await runCli(['status'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      const calls = mock.requests.slice(1).map((r) => [r.body.params?.name, (r.body.params?.arguments as Record<string, unknown>)?.view])
      expect(calls).toEqual([
        ['stratix_driver_status', undefined],
        ['stratix_task_list', 'active'],
        ['stratix_task_list', 'failed'],
      ])
      expect(res.stdout).toContain(`服务：在线（${mock.url}）`)
      expect(res.stdout).toContain('wsp_sandbox → external:xunji（外部编排）')
      expect(res.stdout).toContain('在办任务（view=active）：1 条')
      expect(res.stdout).toContain('最近失败（近 5 条）：1 条')
    } finally {
      await mock.close()
    }
  })

  test('status --raw：三份 data 合成一个 JSON', async () => {
    const mock = await startMockMcp(
      defaultResponder({ stratix_driver_status: DRIVER_ROWS, stratix_task_list: TASK_PAGE }),
    )
    try {
      const res = await runCli(['status', '--raw'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      const parsed = JSON.parse(res.stdout) as { ok: boolean; data: Record<string, unknown> }
      expect(parsed.ok).toBe(true)
      expect(parsed.data.driver).toEqual(DRIVER_ROWS)
      expect(parsed.data.active).toEqual(TASK_PAGE)
      expect(parsed.data.failed).toEqual(TASK_PAGE)
    } finally {
      await mock.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 错误路径（连接拒绝 / 401 / isError / JSON-RPC 错误 / 超时 / SSE 兼容）
// ---------------------------------------------------------------------------

describe('错误路径', () => {
  test('连接拒绝 → exit 1 人话指路（带真实 errno）', async () => {
    // 先开再关一个端口：保证这是个真的没有监听、connect 必吃 RST 的端口
    const victim = http.createServer()
    await new Promise<void>((resolve) => victim.listen(0, '127.0.0.1', resolve))
    const addr = victim.address()
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0
    await new Promise<void>((resolve) => victim.close(() => resolve()))
    const res = await runCli(['status'], { env: { STRATIX_MCP_URL: `http://127.0.0.1:${port}/mcp` } })
    expect(res.rc).toBe(1)
    expect(res.stderr).toContain('连不上 MCP 端点')
    expect(res.stderr).toContain('ECONNREFUSED')
    expect(res.stderr).toContain('STRATIX_MCP_URL')
  })

  test('HTTP 401 → exit 1 鉴权人话', async () => {
    const mock = await startMockMcp(() => ({ status: 401, body: 'unauthorized' }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('HTTP 401')
      expect(res.stderr).toContain('鉴权')
    } finally {
      await mock.close()
    }
  })

  test('HTTP 500 → exit 1', async () => {
    const mock = await startMockMcp(() => ({ status: 500, body: 'boom' }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('HTTP 500')
    } finally {
      await mock.close()
    }
  })

  test('MCP isError 信封 → exit 1，码 + 文案 + 下一步都在', async () => {
    const mock = await startMockMcp(
      defaultResponder({
        stratix_task_claim: errEnvelope('claim_conflict', '票面的任务已被别人领走', '改用 details.next_candidate 重新认领'),
      }),
    )
    try {
      const res = await runCli(['claim'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('claim_conflict')
      expect(res.stderr).toContain('已被别人领走')
      expect(res.stderr).toContain('下一步')
    } finally {
      await mock.close()
    }
  })

  test('JSON-RPC 协议错误 → exit 1', async () => {
    const mock = await startMockMcp(({ body }) => ({ body: rpcError(body.id, -32601, 'method not found') }))
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('MCP 协议错误')
      expect(res.stderr).toContain('-32601')
    } finally {
      await mock.close()
    }
  })

  test('SSE 响应体（data: 行）与 JSON 一样能解析', async () => {
    const mock = await startMockMcp((req) => {
      if (req.body.method === 'initialize') {
        return { body: sse(rpcResult(req.body.id, { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 's', version: '0' } })) }
      }
      return { body: sse(rpcResult(req.body.id, { content: [], structuredContent: okEnvelope(CANDIDATES) })) }
    })
    try {
      const res = await runCli(['ready'], { env: { STRATIX_MCP_URL: mock.url } })
      expect(res.rc).toBe(0)
      expect(res.stdout).toContain('task_e13_c1')
    } finally {
      await mock.close()
    }
  })

  test('请求超时 → exit 1 人话（STRATIX_MCP_TIMEOUT_MS 生效）', async () => {
    const server = http.createServer(() => {
      /* 故意不响应 */
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    const port = typeof addr === 'object' && addr !== null ? addr.port : 0
    try {
      const res = await runCli(['ready'], {
        env: { STRATIX_MCP_URL: `http://127.0.0.1:${port}/mcp`, STRATIX_MCP_TIMEOUT_MS: '300' },
      })
      expect(res.rc).toBe(1)
      expect(res.stderr).toContain('超时')
    } finally {
      server.close()
    }
  })
})

// ---------------------------------------------------------------------------
// 转发（merge-train / doctor）
// ---------------------------------------------------------------------------

describe('转发', () => {
  test('merge-train：参数透传到 scripts/sac-merge-train.mjs（缺必填参数回它自己的 rc=2 用法）', async () => {
    const res = await runCli(['merge-train'])
    expect(res.rc).toBe(2)
    expect(res.stderr).toContain('缺 --repo')
    expect(res.stderr).toContain('用法')
  })

  test('merge-train：未知参数也原样到达目标脚本', async () => {
    const res = await runCli(['merge-train', '--e13-bogus'])
    expect(res.stderr + res.stdout).toContain('--e13-bogus')
  })

  test('doctor：转发目标存在（D12 已合入）；forward 的缺失分支条件成立', () => {
    // D12 合入后 sac-doctor.mjs 在场 ⇒ doctor 转发目标存在（不再走「缺失 → die」分支）。
    // 路径断言用测试文件自身的相对位置（tests/..=项目根），不依赖 callPure 的 temp 加载 __dirname。
    expect(existsSync(path.join(__dirname, '..', 'scripts', 'sac-doctor.mjs'))).toBe(true)
    expect(existsSync(path.join(__dirname, '..', 'scripts', 'sac-no-such-doctor.mjs'))).toBe(false)
  })

  test('resolveForwardTarget 解析到 scripts/ 目录', () => {
    const res = callPure('resolveForwardTarget', ['sac-merge-train.mjs']) as { ok: boolean; value: string }
    expect(res.ok).toBe(true)
    expect(res.value).toBe(path.resolve(__dirname, '..', 'scripts', 'sac-merge-train.mjs'))
  })
})

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------

describe('纯函数', () => {
  test('parseCliArgs：--flag 值 / --flag=值 / bool / bool=false / positionals', () => {
    const spec = { flags: { raw: 'bool', limit: 'int', summary: 'string' }, flagRanges: { limit: [1, 3] } } as const
    const res = callPure('parseCliArgs', [['--raw', '--limit=2', '--summary', 'hello world', 'task_1', 'done'], spec]) as {
      ok: boolean
      value?: { flags: Record<string, unknown>; positionals: string[] }
    }
    expect(res.ok).toBe(true)
    expect(res.value?.flags).toEqual({ raw: true, limit: 2, summary: 'hello world' })
    expect(res.value?.positionals).toEqual(['task_1', 'done'])
  })

  test('parseCliArgs：未知 flag / 缺值 / 非整数 / 越界都拒', () => {
    const spec = { flags: { limit: 'int', summary: 'string' }, flagRanges: { limit: [1, 3] } } as const
    const unknown = callPure('parseCliArgs', [['--bogus'], spec]) as { ok: boolean; error?: string }
    expect(unknown.ok).toBe(false)
    expect(unknown.error).toContain('--bogus')

    const missing = callPure('parseCliArgs', [['--summary'], spec]) as { ok: boolean; error?: string }
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('需要一个值')

    const notInt = callPure('parseCliArgs', [['--limit', '1.5'], spec]) as { ok: boolean; error?: string }
    expect(notInt.ok).toBe(false)
    expect(notInt.error).toContain('整数')

    const outOfRange = callPure('parseCliArgs', [['--limit', '9'], spec]) as { ok: boolean; error?: string }
    expect(outOfRange.ok).toBe(false)
    expect(outOfRange.error).toContain('1–3')
  })

  test('maskToken：露头 6 尾 4；短串与空值不炸', () => {
    const mask = callPure('maskToken', ['st_e13token_abcd1234567890xyzq']) as { ok: boolean; value: string }
    expect(mask.value).toBe('st_e13…xyzq')
    const short = callPure('maskToken', ['st_short']) as { ok: boolean; value: string }
    expect(short.value).not.toBe('st_short')
    expect(short.value).toContain('st_s')
    const empty = callPure('maskToken', ['']) as { ok: boolean; value: string }
    expect(empty.value).toBe('')
  })

  test('formatLeaseUntil：毫秒 → 本地可读时间；非法值给「未知」', () => {
    const ok = callPure('formatLeaseUntil', [1797000000000]) as { ok: boolean; value: string }
    expect(ok.ok).toBe(true)
    expect(ok.value).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
    const bad = callPure('formatLeaseUntil', [0]) as { ok: boolean; value: string }
    expect(bad.value).toBe('未知')
  })

  test('buildSessionFromReceipt：带票 / 不带票两形，凭据字段原样', () => {
    const withTicket = callPure('buildSessionFromReceipt', [
      { task_id: 't1', scope_token: 'st_x', claim_epoch: 3, workspace: null, lease_until: 5, identity: 'wake_ticket', worker_id: 'w' },
      { wakeTicket: 'wt1', claimedAt: '2026-12-11T00:00:00.000Z' },
    ]) as { ok: boolean; value: Record<string, unknown> }
    expect(withTicket.value).toEqual({
      version: 1,
      task_id: 't1',
      identity: 'wake_ticket',
      worker_id: 'w',
      wake_ticket: 'wt1',
      scope_token: 'st_x',
      claim_epoch: 3,
      workspace: null,
      lease_until: 5,
      claimed_at: '2026-12-11T00:00:00.000Z',
    })

    const noTicket = callPure('buildSessionFromReceipt', [
      { task_id: 't1', scope_token: null, claim_epoch: 1, workspace: { path: '/p', branch: 'b', baseCommit: 'c' }, lease_until: 5 },
      { claimedAt: 'x' },
    ]) as { ok: boolean; value: Record<string, unknown> }
    expect(noTicket.value).toEqual({
      version: 1,
      task_id: 't1',
      identity: null,
      worker_id: null,
      scope_token: null,
      claim_epoch: 1,
      workspace: { path: '/p', branch: 'b', baseCommit: 'c' },
      lease_until: 5,
      claimed_at: 'x',
    })
    expect('wake_ticket' in noTicket.value).toBe(false)
  })

  test('renderOutcome / renderErrorEnvelope / phaseToView / resetTarget / parseRpcBody', () => {
    const outcome = callPure('renderOutcome', [
      { task_id: 't1', status: 'completed', stage: 'delivered', commit: 'abc', claim_epoch: 1, identity: 'driver-fallback' },
      '交付',
    ]) as { ok: boolean; value: string }
    expect(outcome.value).toContain('已交付 t1')
    expect(outcome.value).toContain('status=completed')
    expect(outcome.value).toContain('commit=abc')

    const err = callPure('renderErrorEnvelope', [
      'stratix_task_claim',
      { ok: false, error: { code: 'claim_conflict', message: '被抢', retryable: true, hint: '换一条' }, details: { task_id: 't1' } },
    ]) as { ok: boolean; value: string }
    expect(err.value).toContain('claim_conflict')
    expect(err.value).toContain('可重试')
    expect(err.value).toContain('换一条')
    expect(err.value).toContain('"task_id":"t1"')

    const view = callPure('phaseToView', ['DONE']) as { ok: boolean; value: string }
    expect(view.value).toBe('done')
    const badView = callPure('phaseToView', ['archive']) as { ok: boolean; error?: string }
    expect(badView.ok).toBe(false)
    expect(badView.error).toContain('active / done / failed')

    const canceled = callPure('resetTarget', ['Canceled']) as { ok: boolean; value: { target: string } }
    expect(canceled.value.target).toBe('cancelled')
    const failed = callPure('resetTarget', ['failed']) as { ok: boolean; value: { target: string } }
    expect(failed.value.target).toBe('failed')
    const badTarget = callPure('resetTarget', ['queued']) as { ok: boolean; error?: string }
    expect(badTarget.ok).toBe(false)

    const sseParsed = callPure('parseRpcBody', ['event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{}}\n\n']) as {
      ok: boolean
      value: Record<string, unknown>
    }
    expect(sseParsed.value.result).toEqual({})
    const garbage = callPure('parseRpcBody', ['totally not json']) as { ok: boolean; error?: string }
    expect(garbage.ok).toBe(false)
    expect(garbage.error).toContain('无法解析')
  })
})

// ---------------------------------------------------------------------------
// status 完整版（W7 一屏）：MCP 三调用不变 + 本地段（注入桩）+ 快照 + 降级
// ---------------------------------------------------------------------------

/** doctor 输出桩（renderDoctorOutput 同形：mark + 标签 + ` —— ` 明细；⚠️ 后带空格）。 */
const STUB_DOCTOR_OUTPUT = [
  '✅ 库 schema 版本 = 当前 —— 库版本 = 22，代码目标版本 = 22',
  '✅ 池配置完整性 —— 策略 2 个池（eval、plan-b），worker 记录 3 条；模型映射 / worker 组 / 引用完整',
  '✅ 账本投影一致性（L1 verify） —— ledger verify：ok',
  '✅ MCP 工具面计数（≥ 40 + 四拍 + goal 三工具） —— tools/list 46 件 ≥ 40；worker 四拍与 goal 三工具全部在线',
  '⚠️  worker 通道连通（回环） —— 真机回环被跳过（--skip-loop）—— 只读检查照跑，通道连通性本次未验证',
  '❌ 发版一致性（部署 HEAD == origin/master + D10 smoke） —— 部署 HEAD a1b2c3d4e5f6 ≠ origin/master e9c1d4e5f6a7 @ /deploy',
  '✅ L2 usage 落账近 24h 有数据 —— 最近一条班次账目在 2026-12-11T20:00:00.000Z（12 条事件在窗口内）',
  'doctor 汇总：7 项 —— ✅ 5 / ⚠️ 1 / ❌ 1（有 ❌，退出码 1）',
].join('\n')

function makeDoctorStub(dir: string, opts: { rc?: number; output?: string } = {}): string {
  const file = path.join(dir, 'doctor-stub.mjs')
  const output = (opts.output ?? STUB_DOCTOR_OUTPUT) + '\n'
  writeFileSync(file, `process.stdout.write(${JSON.stringify(output)});\nprocess.exit(${opts.rc ?? 1});\n`)
  return file
}

function makeSystemctlStub(dir: string, body = "echo 'ActiveState=active'\necho 'SubState=running'\necho 'NRestarts=0'\necho 'MainPID=1234'\n"): string {
  const file = path.join(dir, 'systemctl-stub.sh')
  writeFileSync(file, `#!/bin/sh\n${body}`, { mode: 0o755 })
  return file
}

/** 本地时区的 YYYY-MM-DD（usage 账目文件名；与 core usageDayKey 同口径，测试内独立实现）。 */
function localDayKey(at: number): string {
  const d = new Date(at)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

const STATUS_POLICY: Record<string, unknown> = {
  version: 1,
  pools: {
    'plan-b': { modelFamilies: ['glm'], concurrency: 3 },
    local: { modelFamilies: ['qwen'], concurrency: 2 },
  },
}

const STATUS_REGISTRY: Record<string, unknown> = {
  records: [{ key: 'a+glm', pool: 'plan-b' }, { key: 'b+qwen', pool: 'local' }, { key: 'c+qwen', pool: 'local' }],
}

/** 租约时刻取过去固定值 ——「已过期」分支确定，快照稳定。 */
const STATUS_LEASE: Record<string, unknown> = {
  version: 1,
  holderId: 'pump-w7',
  acquiredAt: 1,
  renewedAt: 2,
  expiresAt: 1700000000000,
}

/** 数据目录夹具：策略 + 登记 + 租约 + 一天 usage 账（3 条全在窗口内，合计固定）。 */
function makeStatusDataDir(baseDir: string): string {
  const dataDir = path.join(baseDir, 'data')
  mkdirSync(path.join(dataDir, 'usage'), { recursive: true })
  writeFileSync(path.join(dataDir, 'dispatch-policy.json'), JSON.stringify(STATUS_POLICY))
  writeFileSync(path.join(dataDir, 'capability-registry.json'), JSON.stringify(STATUS_REGISTRY))
  writeFileSync(path.join(dataDir, 'dispatch-pump-leader.json'), JSON.stringify(STATUS_LEASE))
  const at = Date.now() - 3_600_000
  const events = [
    { taskId: 'task_u1', round: 1, model: 'glm-5.4', inputTokens: 1000, cachedTokens: 500, outputTokens: 100, at },
    { taskId: 'task_u2', round: 1, model: 'glm-5.4', inputTokens: 1000, cachedTokens: 500, outputTokens: 100, at: at - 60_000 },
    { taskId: 'task_u3', round: 2, model: 'qwen', inputTokens: 1000, cachedTokens: 500, outputTokens: 100, at: at - 120_000 },
  ]
  writeFileSync(
    path.join(dataDir, 'usage', `${localDayKey(at)}.jsonl`),
    `${events.map((e) => JSON.stringify(e)).join('\n')}\n`,
  )
  return dataDir
}

function gitInitWithTag(dir: string, tag: string): void {
  mkdirSync(dir, { recursive: true })
  const run = (args: string[]): void => {
    const res = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' })
    expect(res.status).toBe(0)
  }
  expect(spawnSync('git', ['init', dir]).status).toBe(0)
  run(['config', 'user.email', 'w7-test@example.invalid'])
  run(['config', 'user.name', 'w7-test'])
  run(['commit', '--allow-empty', '-m', 'init'])
  run(['tag', tag])
}

function maskForSnapshot(text: string, subs: Array<[string, string]>): string {
  let out = text
  for (const [from, to] of subs) out = out.split(from).join(to)
  return out
}

describe('status 完整版（W7 一屏）', () => {
  test('MCP 三调用不变 + 本地段全量注入 → 人话一屏（快照）', async () => {
    const dataDir = makeStatusDataDir(workDir)
    const systemctlStub = makeSystemctlStub(workDir)
    const doctorStub = makeDoctorStub(workDir, { rc: 1 })
    const deployDir = path.join(workDir, 'deploy')
    gitInitWithTag(deployDir, 'v-w7-snap')
    const mock = await startMockMcp(
      defaultResponder({ stratix_driver_status: DRIVER_ROWS, stratix_task_list: TASK_PAGE }),
    )
    try {
      const res = await runCli(['status'], {
        env: {
          STRATIX_MCP_URL: mock.url,
          STRATIX_DATA_DIR: dataDir,
          STRATIX_STATUS_SYSTEMCTL: systemctlStub,
          STRATIX_STATUS_DEPLOY: deployDir,
          STRATIX_STATUS_DOCTOR: doctorStub,
        },
      })
      expect(res.rc).toBe(0)
      // MCP 仍是三拍，顺序与 view 不变（W7 只加本地段，不动 MCP 面）
      const calls = mock.requests.slice(1).map((r) => [r.body.params?.name, (r.body.params?.arguments as Record<string, unknown>)?.view])
      expect(calls).toEqual([
        ['stratix_driver_status', undefined],
        ['stratix_task_list', 'active'],
        ['stratix_task_list', 'failed'],
      ])
      expect(res.stdout).toContain(`服务：在线（${mock.url}）`)
      expect(res.stdout).toContain('在途班次 0（running 0、awaiting_approval 0）｜队列深度 1（queued）')
      expect(res.stdout).toContain('池位（策略 2 池，合计 5 位）—— 在办占用 0（running+awaiting_approval）')
      expect(res.stdout).toContain('泵：leader 在位 —— holder=pump-w7')
      expect(res.stdout).toContain('L2 usage 近 24h：3 条 —— input 3000 / cached 1500（33.3%）/ output 300')
      expect(res.stdout).toContain(
        '自检速览（doctor 七项 --skip-loop）：✅库版本 ✅池配置 ✅账本投影 ✅工具面 ⚠️通道 ❌发版 ✅usage —— ✅ 5 / ⚠️ 1 / ❌ 1（详情：stratix doctor）',
      )
      // 快照（动态量打码：端口 / 数据目录 / 部署目录；顺序 = 先长后短）
      const masked = maskForSnapshot(res.stdout, [
        [mock.url, '<MCP_URL>'],
        [deployDir, '<DEPLOY>'],
        [dataDir, '<DATA_DIR>'],
        [workDir, '<WORK_DIR>'],
      ])
      expect(masked).toMatchSnapshot('w7-status-screen')
    } finally {
      await mock.close()
    }
  })

  test('status --json：三份原样信封 + 新段结构（机器可读）', async () => {
    const dataDir = makeStatusDataDir(workDir)
    const systemctlStub = makeSystemctlStub(workDir)
    const doctorStub = makeDoctorStub(workDir, { rc: 1 })
    const deployDir = path.join(workDir, 'not-a-repo') // 存在但非 git 仓库 → tag 读不到
    mkdirSync(deployDir, { recursive: true })
    const mock = await startMockMcp(
      defaultResponder({ stratix_driver_status: DRIVER_ROWS, stratix_task_list: TASK_PAGE }),
    )
    try {
      const res = await runCli(['status', '--json'], {
        env: {
          STRATIX_MCP_URL: mock.url,
          STRATIX_DATA_DIR: dataDir,
          STRATIX_STATUS_SYSTEMCTL: systemctlStub,
          STRATIX_STATUS_DEPLOY: deployDir,
          STRATIX_STATUS_DOCTOR: doctorStub,
        },
      })
      expect(res.rc).toBe(0)
      const parsed = JSON.parse(res.stdout) as { ok: boolean; data: Record<string, unknown> }
      expect(parsed.ok).toBe(true)
      const data = parsed.data as {
        driver: unknown
        active: unknown
        failed: unknown
        service: { url: string; props: Record<string, unknown>; tag: string | null; deployMissing: boolean }
        shifts: Record<string, unknown>
        pools: { state: string; pools: Array<Record<string, unknown>>; totalSlots: number }
        pump: Record<string, unknown>
        usage: { count: number; totalInput: number; totalCached: number; totalOutput: number; cachedRatio: number }
        selfcheck: { rc: number; error: string | null; items: unknown[]; counts: Record<string, number> }
      }
      // 三份原样（既有语义不动）
      expect(data.driver).toEqual(DRIVER_ROWS)
      expect(data.active).toEqual(TASK_PAGE)
      expect(data.failed).toEqual(TASK_PAGE)
      // 服务段（D10 describe 口径）
      expect(data.service).toMatchObject({
        url: mock.url,
        props: { activeState: 'active', subState: 'running', nRestarts: 0, mainPid: '1234' },
        tag: null,
        deployMissing: false,
      })
      // 班次 / 池位 / 泵 / usage / 自检
      expect(data.shifts).toEqual({ total: 1, running: 0, awaitingApproval: 0, queued: 1, truncated: false })
      expect(data.pools).toMatchObject({
        state: 'ok',
        pools: [
          { name: 'local', concurrency: 2, workers: 2 },
          { name: 'plan-b', concurrency: 3, workers: 1 },
        ],
        totalSlots: 5,
      })
      expect(data.pump).toMatchObject({ state: 'held', holderId: 'pump-w7' })
      expect(data.usage).toMatchObject({ count: 3, totalInput: 3000, totalCached: 1500, totalOutput: 300 })
      expect(data.usage.cachedRatio).toBeCloseTo(1 / 3, 5)
      expect(data.selfcheck).toMatchObject({ rc: 1, error: null, counts: { pass: 5, warn: 1, fail: 1 } })
      expect(data.selfcheck.items.length).toBe(7)
    } finally {
      await mock.close()
    }
  })

  test('本地降级全空：systemctl 失败 / 部署不存在 / doctor 脚本缺失 / 空数据目录 → 各段人话，exit 0', async () => {
    const emptyDataDir = path.join(workDir, 'empty-data')
    mkdirSync(emptyDataDir, { recursive: true })
    const mock = await startMockMcp(
      defaultResponder({ stratix_driver_status: DRIVER_ROWS, stratix_task_list: TASK_PAGE }),
    )
    try {
      const res = await runCli(['status'], {
        env: {
          STRATIX_MCP_URL: mock.url,
          STRATIX_DATA_DIR: emptyDataDir,
          STRATIX_STATUS_SYSTEMCTL: '/bin/false',
          STRATIX_STATUS_DEPLOY: path.join(workDir, 'no-such-deploy'),
          STRATIX_STATUS_DOCTOR: path.join(workDir, 'no-such-doctor.mjs'),
        },
      })
      expect(res.rc).toBe(0)
      expect(res.stdout).toContain('  systemd：读不到（')
      expect(res.stdout).toContain('  部署：部署检出不存在（')
      expect(res.stdout).toContain('池位：策略文件不在（')
      expect(res.stdout).toContain('泵：无租约文件 —— 泵没在跑或未启用（')
      expect(res.stdout).toContain('L2 usage 近 24h：无落账（')
      expect(res.stdout).toContain('自检速览：❌（doctor 跑不了：脚本不在')
    } finally {
      await mock.close()
    }
  })

  test('doctor 退出码 2 且无检查行 → 自检速览 ❌，其余段照常', async () => {
    const dataDir = makeStatusDataDir(workDir)
    const doctorStub = makeDoctorStub(workDir, { rc: 2, output: '' })
    const mock = await startMockMcp(
      defaultResponder({ stratix_driver_status: DRIVER_ROWS, stratix_task_list: TASK_PAGE }),
    )
    try {
      const res = await runCli(['status'], {
        env: {
          STRATIX_MCP_URL: mock.url,
          STRATIX_DATA_DIR: dataDir,
          STRATIX_STATUS_SYSTEMCTL: makeSystemctlStub(workDir),
          STRATIX_STATUS_DEPLOY: path.join(workDir, 'deploy-empty'),
          STRATIX_STATUS_DOCTOR: doctorStub,
        },
      })
      expect(res.rc).toBe(0)
      expect(res.stdout).toContain('自检速览：❌（doctor 没吐出检查行（退出码 2）')
      expect(res.stdout).toContain('L2 usage 近 24h：3 条')
    } finally {
      await mock.close()
    }
  })

  test('最近失败展示上限 3 条（合同「最近 3 条告警/失败」），超出折叠', async () => {
    const failedFive: Record<string, unknown> = {
      tasks: [1, 2, 3, 4, 5].map((i) => ({
        taskId: `task_f${i}`,
        status: i === 4 ? 'cancelled' : 'failed',
        failureCode: i === 4 ? null : `env_${i}`,
        goalTitle: `失败任务${i}`,
      })),
      next_cursor: null,
    }
    const mock = await startMockMcp(
      defaultResponder({
        stratix_driver_status: DRIVER_ROWS,
        stratix_task_list: (args: Record<string, unknown>) => (args?.view === 'failed' ? failedFive : TASK_PAGE),
      }),
    )
    try {
      const res = await runCli(['status'], {
        env: {
          STRATIX_MCP_URL: mock.url,
          STRATIX_DATA_DIR: path.join(workDir, 'no-data'),
          STRATIX_STATUS_SYSTEMCTL: '/bin/false',
          STRATIX_STATUS_DEPLOY: path.join(workDir, 'no-deploy'),
          STRATIX_STATUS_DOCTOR: '/bin/true',
        },
      })
      expect(res.rc).toBe(0)
      expect(res.stdout).toContain('最近失败（近 5 条）：5 条')
      expect(res.stdout).toContain('  - task_f1（失败码 env_1）')
      expect(res.stdout).toContain('  - task_f3（失败码 env_3）')
      expect(res.stdout).toContain('  （更早 2 条略 —— task list --phase failed 看全）')
      expect(res.stdout).not.toContain('task_f4')
    } finally {
      await mock.close()
    }
  })
})

describe('status 完整版纯函数（W7）', () => {
  test('parseDoctorOutput：七项对号短名 + 计数；未知标签截断兜底', () => {
    const res = callPure('parseDoctorOutput', [`${STUB_DOCTOR_OUTPUT}\ndoctor 汇总：7 项 —— …`]) as {
      ok: boolean
      value?: { items: Array<{ mark: string; label: string; short: string }>; counts: Record<string, number> }
    }
    expect(res.ok).toBe(true)
    expect(res.value?.items.map((i) => `${i.mark}${i.short}`)).toEqual([
      '✅库版本',
      '✅池配置',
      '✅账本投影',
      '✅工具面',
      '⚠️通道',
      '❌发版',
      '✅usage',
    ])
    expect(res.value?.items.every((i) => !i.label.includes(' —— '))).toBe(true)
    expect(res.value?.counts).toEqual({ pass: 5, warn: 1, fail: 1 })

    const unknown = callPure('parseDoctorOutput', ['✅ 某个新增的长长长标签 —— 明细']) as {
      ok: boolean
      value?: { items: Array<{ short: string }> }
    }
    expect(unknown.value?.items[0].short).toBe('某个新增的长')
  })

  test('shiftCountsOf：running / awaiting_approval / queued 分桶（awaiting 算在途持有）', () => {
    const res = callPure('shiftCountsOf', [
      [
        { status: 'running' },
        { status: 'awaiting_approval' },
        { status: 'awaiting_approval' },
        { status: 'queued' },
        { status: 'queued' },
        { status: 'queued' },
      ],
    ]) as { ok: boolean; value?: Record<string, number> }
    expect(res.value).toEqual({ total: 6, running: 1, awaitingApproval: 2, queued: 3 })
    const empty = callPure('shiftCountsOf', [null]) as { ok: boolean; value?: Record<string, number> }
    expect(empty.value).toEqual({ total: 0, running: 0, awaitingApproval: 0, queued: 0 })
  })

  test('usageInWindow：24h 窗口过滤（未来账与 25h 前的都不要），latestAt 取全量最新', () => {
    const now = 1_797_000_000_000
    const events = [
      { taskId: 'a', round: 1, inputTokens: 100, cachedTokens: 10, outputTokens: 5, at: now - 3_600_000 },
      { taskId: 'b', round: 1, inputTokens: 200, cachedTokens: 20, outputTokens: 10, at: now - 25 * 3_600_000 },
      { taskId: 'c', round: 1, inputTokens: 300, cachedTokens: 30, outputTokens: 15, at: now + 3_600_000 },
      { taskId: 'd', round: 1, inputTokens: 400, cachedTokens: 40, outputTokens: 20, at: now - 23 * 3_600_000 },
    ]
    const res = callPure('usageInWindow', [events, { now }]) as {
      ok: boolean
      value?: { windowEvents: unknown[]; summary: Record<string, number>; total: number; latestAt: number }
    }
    expect(res.value?.windowEvents.map((e) => (e as { taskId: string }).taskId)).toEqual(['a', 'd'])
    expect(res.value?.summary.totalInput).toBe(500)
    expect(res.value?.summary.totalCached).toBe(50)
    expect(res.value?.summary.totalOutput).toBe(25)
    expect(res.value?.total).toBe(4)
    expect(res.value?.latestAt).toBe(now + 3_600_000)
  })

  test('poolRowsOf：按池名码点序 + workers 计数；absent / degraded 都给空行集', () => {
    const policy = { version: 1, pools: { 'plan-b': { concurrency: 3 }, local: { concurrency: 2 } } }
    const records = [{ pool: 'local' }, { pool: 'local' }, { pool: 'plan-b' }, { pool: 'other' }]
    const res = callPure('poolRowsOf', [policy, records]) as { ok: boolean; value?: Array<Record<string, unknown>> }
    expect(res.value).toEqual([
      { name: 'local', concurrency: 2, workers: 2 },
      { name: 'plan-b', concurrency: 3, workers: 1 },
    ])
    expect((callPure('poolRowsOf', [null, records]) as { value?: unknown[] }).value).toEqual([])
    expect((callPure('poolRowsOf', [{ degraded: true, problem: 'x' }, records]) as { value?: unknown[] }).value).toEqual([])
  })

  test('tagFromDescribe：describe 成功且前缀内才算 tag；失败 / 前缀外都给 null（D10 口径）', () => {
    const ok = callPure('tagFromDescribe', [{ rc: 0, stdout: 'v-wave-d2\n' }]) as { value?: string | null }
    expect(ok.value).toBe('v-wave-d2')
    const foreign = callPure('tagFromDescribe', [{ rc: 0, stdout: 'v3.2\n' }]) as { value?: string | null }
    expect(foreign.value).toBeNull()
    const failed = callPure('tagFromDescribe', [{ rc: 128, stdout: '' }]) as { value?: string | null }
    expect(failed.value).toBeNull()
  })

  test('renderPumpLine：held 未过期 / 已过期 / absent / corrupt 四形', () => {
    const now = 1_797_000_000_000
    const held = callPure('renderPumpLine', [
      { lease: { state: 'held', holderId: 'pump-1', expiresAt: now + 90_000 }, leasePath: '/d/lease', now },
    ]) as { value?: string }
    expect(held.value).toContain('leader 在位 —— holder=pump-1')
    expect(held.value).toContain('剩 1.5min')
    const expired = callPure('renderPumpLine', [
      { lease: { state: 'held', holderId: 'pump-1', expiresAt: now - 1 }, leasePath: '/d/lease', now },
    ]) as { value?: string }
    expect(expired.value).toContain('已过期 —— 泵可能停摆')
    expect(callPure('renderPumpLine', [{ lease: { state: 'absent' }, leasePath: '/d/lease', now }]).value).toContain('无租约文件')
    expect(callPure('renderPumpLine', [{ lease: { state: 'corrupt' }, leasePath: '/d/lease', now }]).value).toContain('读不出来')
  })

  test('renderAlertsSection：上限 3 条 + 折叠行；无失败码的（cancelled）带状态标注', () => {
    const tasks: Array<Record<string, unknown>> = [1, 2, 3, 4, 5].map((i) => ({
      taskId: `task_f${i}`,
      status: 'failed',
      failureCode: `env_${i}`,
    }))
    tasks[3] = { taskId: 'task_f4', status: 'cancelled', failureCode: null }
    const res = callPure('renderAlertsSection', [{ tasks }]) as { value?: string[] }
    expect(res.value?.[0]).toBe('最近失败（近 5 条）：5 条')
    expect(res.value?.filter((l) => l.startsWith('  - ')).length).toBe(3)
    expect(res.value?.[4]).toBe('  （更早 2 条略 —— task list --phase failed 看全）')
    const cancelled = callPure('renderAlertsSection', [{ tasks: [{ taskId: 'task_x', status: 'cancelled', failureCode: null }] }]) as {
      value?: string[]
    }
    expect(cancelled.value?.[1]).toBe('  - task_x（cancelled）')
  })

  test('renderSelfcheckSection：错误 / 无检查行 / 正常速览三形', () => {
    const err = callPure('renderSelfcheckSection', [{ rc: null, stdout: '', error: 'doctor 跑不了：脚本不在 /x' }]) as {
      value?: string[]
    }
    expect(err.value).toEqual(['自检速览：❌（doctor 跑不了：脚本不在 /x）'])
    const empty = callPure('renderSelfcheckSection', [{ rc: 2, stdout: '', error: null }]) as { value?: string[] }
    expect(empty.value?.[0]).toContain('doctor 没吐出检查行，退出码 2')
    const ok = callPure('renderSelfcheckSection', [{ rc: 1, stdout: STUB_DOCTOR_OUTPUT, error: null }]) as {
      value?: string[]
    }
    expect(ok.value?.[0]).toContain('✅库版本 ✅池配置 ✅账本投影 ✅工具面 ⚠️通道 ❌发版 ✅usage')
    expect(ok.value?.[0]).toContain('—— ✅ 5 / ⚠️ 1 / ❌ 1（详情：stratix doctor）')
  })
})
