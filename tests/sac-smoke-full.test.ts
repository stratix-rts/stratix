/**
 * SAC 真机四项冒烟（scripts/sac-smoke-full.mjs，W8）用例。
 *
 * 三块：
 *   · 纯函数（工具面判定 / 认领回执判定 / 交付判定 / 评审任务寻找 / 清理判定 / 请求形状构造 /
 *     报告渲染）—— jest 是 CJS、不收 .mjs，经 `node --input-type=module -e` 注入调用真实模块
 *     （同 sac-release / stratix-cli 口径）；
 *   · 编排（四步 + 清理）—— 子进程跑真脚本，起本地 mock MCP 端点（node:http）经
 *     STRATIX_MCP_URL 指过去，逐项断言四步的请求形状、安全阀（池首非冒烟任务拒领 /
 *     竞态误领归还）、清理（评审任务取消 + 终态回读）与报告内容；
 *   · 错误路径 —— 连接拒绝 / 工具面红 / 交付红 / 清理红，一律 exit 1 且报告落盘。
 *
 * 不连真实引擎（真机验收由 W8 报告的一次 --full 实跑闭环）；不删既有用例、不 skip。
 * spawn 用异步（E13 教训：spawnSync 会饿死同进程 mock 端点的事件循环）。
 */
import { spawn, spawnSync } from 'node:child_process'
import * as http from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sac-smoke-full.mjs')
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

type MockResponder = (req: { url: string; headers: http.IncomingHttpHeaders; body: RpcBody }) => {
  status?: number
  body: unknown
}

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
      requests.push({ url: req.url ?? '', headers: req.headers, body })
      const out = responder({ url: req.url ?? '', headers: req.headers, body })
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' })
      res.end(JSON.stringify(out.body))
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

type ToolResponse =
  | Record<string, unknown>
  | Array<Record<string, unknown>>
  | ((args: Record<string, unknown>) => Record<string, unknown> | { error: string })

/** 缺省 mock：tools/list 回固定名单（缺省 49 件 = 真机实测面，≥ 40）；tools/call 按工具名查表回信封。 */
function defaultResponder(tools: Record<string, ToolResponse>, toolNames?: string[]): MockResponder {
  const names = toolNames ?? [
    'stratix_world_snapshot',
    'stratix_driver_status',
    'stratix_driver_claim',
    'stratix_task_assign',
    'stratix_task_status',
    'stratix_task_result',
    'stratix_task_list',
    'stratix_task_wait',
    'stratix_task_cancel',
    'stratix_task_enqueue',
    'stratix_task_claim',
    'stratix_task_heartbeat',
    'stratix_task_complete',
    'stratix_task_fail',
    'stratix_task_question',
    'stratix_review_submit',
    'stratix_goal_get',
    'stratix_goal_propose',
    'stratix_goal_advance',
    'stratix_program_create',
    'stratix_program_get',
    'stratix_program_advance',
    ...Array.from({ length: 27 }, (_, i) => `stratix_misc_${i}`),
  ]
  return ({ body }) => {
    if (body.method === 'tools/list') {
      return { body: rpcResult(body.id, { tools: names.map((name) => ({ name })) }) }
    }
    if (body.method === 'tools/call') {
      const tool = body.params?.name ?? ''
      const make = tools[tool]
      if (make === undefined) {
        return {
          body: rpcResult(body.id, {
            content: [{ type: 'text', text: JSON.stringify(errEnvelope('invalid_arguments', `mock 未配置工具 ${tool}`)) }],
            structuredContent: errEnvelope('invalid_arguments', `mock 未配置工具 ${tool}`),
          }),
        }
      }
      const out = typeof make === 'function' ? make(body.params?.arguments ?? {}) : make
      if (out && typeof out === 'object' && 'error' in out && !('ok' in out)) {
        const envelope = errEnvelope('invalid_arguments', String((out as { error: string }).error))
        return { body: rpcResult(body.id, { structuredContent: envelope }) }
      }
      const envelope = Array.isArray(out) ? okEnvelope(out) : okEnvelope(out)
      return { body: rpcResult(body.id, { structuredContent: envelope }) }
    }
    return { status: 404, body: 'not found' }
  }
}

// ---------------------------------------------------------------------------
// 夹具（与线上回执同形：snake_case 线上名）
// ---------------------------------------------------------------------------

const TEST_TASK = 'task_smokefull_e2e_1'
const REVIEW_TASK = 'task_smokefull_review_1'
const DRIVER = 'external:xunji'

const DRIVER_ROWS: Array<Record<string, unknown>> = [
  { instance_id: 'wsp_sandbox', driver: DRIVER, updated_at: 1796504337400, external: true },
]

const RECEIPT: Record<string, unknown> = {
  task_id: TEST_TASK,
  identity: 'driver-fallback',
  worker_id: 'sac-smoke-full',
  workspace: { path: '/tmp/w8-worktree', branch: `stratix/${TEST_TASK}`, baseCommit: 'abc1234def5678' },
  spec: { text: 'sac-smoke-full 真机四项冒烟', version: 1 },
  verification_commands: ['echo sac-smoke-full-delivery-check'],
  scope_token: 'st_w8token_abcd1234567890xyzq',
  claim_epoch: 1,
  lease_until: Date.now() + 900_000,
}

const COMPLETE: Record<string, unknown> = {
  task_id: TEST_TASK,
  status: 'completed',
  stage: 'delivered',
  claim_epoch: 1,
  identity: 'driver-fallback',
}

/** 绿色路径整套夹具：按工具名分发，claim 按 claim 入参分支，task_status 按任务 id 分支。 */
function greenTools(opts: {
  headTaskId?: string
  receiptOverrides?: Record<string, unknown>
  completeError?: string
  reviewVisible?: boolean
  cancelError?: string
  reviewStatus?: string
  testStatusAfter?: string
} = {}): Record<string, ToolResponse> {
  const reviewVisible = opts.reviewVisible ?? true
  return {
    stratix_driver_status: DRIVER_ROWS,
    stratix_task_enqueue: { task_id: TEST_TASK, status: 'queued' },
    stratix_task_claim: (args) => {
      if (args.claim === false) {
        const head = opts.headTaskId ?? TEST_TASK
        return { claim: false, candidates: [{ task_id: head, title: '池首', kind: 'docs', priority: 'P0' }], excluded: [], returned: 1, total: 1, truncated: false }
      }
      const receipt = { ...RECEIPT, ...(opts.receiptOverrides ?? {}) }
      // 显式 undefined 的键从夹具里删掉（JSON 序列化后即「线上没带这个字段」）
      for (const key of Object.keys(opts.receiptOverrides ?? {})) {
        if (receipt[key] === undefined) delete receipt[key]
      }
      return receipt
    },
    stratix_task_complete: opts.completeError ? { error: opts.completeError } : COMPLETE,
    stratix_task_list: {
      tasks: reviewVisible
        ? [{ taskId: REVIEW_TASK, characterId: 'pool:unclaimed', status: 'queued', goalTitle: `评审：对任务 ${TEST_TASK} 的交付做跨模型评审` }]
        : [],
      next_cursor: null,
    },
    stratix_task_cancel: opts.cancelError ? { error: opts.cancelError } : (args) => ({
      task_id: args.task_id,
      status: 'cancelled',
      previous_status: 'queued',
    }),
    stratix_task_status: (args) => ({
      task_id: args.task_id,
      status: args.task_id === TEST_TASK ? (opts.testStatusAfter ?? 'completed') : (opts.reviewStatus ?? 'cancelled'),
      driver: DRIVER,
    }),
    stratix_task_fail: (args) => ({ task_id: args.task_id, status: 'failed', reason_code: args.reason_code }),
  }
}

// ---------------------------------------------------------------------------
// 执行助手
// ---------------------------------------------------------------------------

let workDir = ''

function reportPath(name: string): string {
  return path.join(workDir, name)
}

/** 跑一次冒烟脚本（异步 spawn：mock 端点在 jest 同进程，spawnSync 会饿死它 —— E13 教训）。 */
function runSmokeFull(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawn(NODE, [SCRIPT, ...args], {
      cwd: workDir,
      env: { ...process.env, ...env },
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
    const killer = setTimeout(() => child.kill('SIGKILL'), 30000)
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
  workDir = mkdtempSync(path.join(tmpdir(), 'sac-smoke-full-w8-'))
})

afterEach(() => {
  rmSync(workDir, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------

describe('judgeToolSurface（第 a 项判定）', () => {
  const FULL_LIST = [
    'stratix_task_enqueue',
    'stratix_task_claim',
    'stratix_task_heartbeat',
    'stratix_task_complete',
    'stratix_goal_get',
    'stratix_goal_propose',
    'stratix_goal_advance',
    ...Array.from({ length: 42 }, (_, i) => `stratix_other_${i}`),
  ]

  test('49 件且四拍 + goal 三工具在线 → 绿', () => {
    const res = callPure('judgeToolSurface', [{ names: FULL_LIST }]) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect(res.value.ok).toBe(true)
    expect(res.value.count).toBe(49)
    expect(res.value.detail).toContain('全部在线')
  })

  test('只有 10 件 → 红（计数不达标）', () => {
    const res = callPure('judgeToolSurface', [{ names: FULL_LIST.slice(0, 10) }]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.detail).toContain('只有 10 件')
  })

  test('件数够但缺 goal 工具 → 红并点名缺失', () => {
    const list = FULL_LIST.filter((name) => !name.startsWith('stratix_goal_'))
    const res = callPure('judgeToolSurface', [{ names: list }]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    expect(res.value.detail).toContain('stratix_goal_advance')
    expect(res.value.detail).not.toContain('只有')
  })

  test('空输入 → 红，不炸', () => {
    const res = callPure('judgeToolSurface', [{ names: [] }]) as { ok: boolean; value: any }
    expect(res.value.ok).toBe(false)
    const bad = callPure('judgeToolSurface', [{}]) as { ok: boolean; value: any }
    expect(bad.value.ok).toBe(false)
  })
})

describe('请求形状构造（b/c/d 三步的唯一事实源）', () => {
  test('buildEnqueueArgs：轻量 docs + scratch 写面 + echo 验收 + driver 透传', () => {
    const res = callPure('buildEnqueueArgs', [{ driver: DRIVER, stamp: '20261211-120000' }]) as { ok: boolean; value: any }
    expect(res.ok).toBe(true)
    expect(res.value).toMatchObject({
      title: expect.stringContaining('[sac-smoke-full]'),
      kind: 'docs',
      family: 'docs',
      difficulty: 'simple',
      risk: 'low',
      priority: 'P0',
      timeout_ms: 120000,
      delivery: {
        allowedPaths: ['docs/sac-smoke-full-scratch'],
        verificationCommands: ['echo sac-smoke-full-delivery-check'],
      },
      driver: DRIVER,
    })
    expect(res.value.prompt).toContain('stratix_task_fail')
  })

  test('buildClaimArgs：claim:false 带 limit，claim:true 不带 limit', () => {
    const peek = callPure('buildClaimArgs', [{ driver: DRIVER, claim: false }]) as { value: any }
    expect(peek.value).toEqual({ worker_id: 'sac-smoke-full', driver: DRIVER, claim: false, limit: 3 })
    const take = callPure('buildClaimArgs', [{ driver: DRIVER, claim: true }]) as { value: any }
    expect(take.value).toEqual({ worker_id: 'sac-smoke-full', driver: DRIVER, claim: true })
    const custom = callPure('buildClaimArgs', [{ driver: DRIVER, workerId: 'w9', claim: false, limit: 1 }]) as { value: any }
    expect(custom.value.worker_id).toBe('w9')
    expect(custom.value.limit).toBe(1)
  })

  test('buildCompleteArgs：身份五件（driver + worker_id + claim_epoch + scope_token）+ task_id + summary', () => {
    const res = callPure('buildCompleteArgs', [{ taskId: 't1', driver: DRIVER, claimEpoch: 2, scopeToken: 'st_x' }]) as { value: any }
    expect(res.value).toMatchObject({
      task_id: 't1',
      driver: DRIVER,
      worker_id: 'sac-smoke-full',
      claim_epoch: 2,
      scope_token: 'st_x',
    })
    expect(String(res.value.summary)).toContain('冒烟工件')
  })

  test('buildCancelArgs：task_id + driver + reason', () => {
    const res = callPure('buildCancelArgs', [{ taskId: 't1', driver: DRIVER, reason: '清场' }]) as { value: any }
    expect(res.value).toEqual({ task_id: 't1', driver: DRIVER, reason: '清场' })
  })
})

describe('judgeClaimReceipt（第 c 项判定）', () => {
  const NOW = 1_800_000_000_000

  test('签发齐全 → 绿（identity / token / epoch / worktree / lease 全过）', () => {
    const res = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, lease_until: NOW + 1000 },
      expectedTaskId: TEST_TASK,
      nowMs: NOW,
    }]) as { value: any }
    expect(res.value.ok).toBe(true)
    expect(res.value.checks.every((c: any) => c.ok)).toBe(true)
  })

  test('scope_token 缺 / 非 st_ 前缀 → 红并点名', () => {
    const missing = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, scope_token: undefined, lease_until: NOW + 1000 },
      expectedTaskId: TEST_TASK,
      nowMs: NOW,
    }]) as { value: any }
    expect(missing.value.ok).toBe(false)
    expect(missing.value.checks.find((c: any) => c.key === 'scope_token').ok).toBe(false)

    const badPrefix = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, scope_token: 'not-a-token', lease_until: NOW + 1000 },
      expectedTaskId: TEST_TASK,
      nowMs: NOW,
    }]) as { value: any }
    expect(badPrefix.value.ok).toBe(false)
    expect(badPrefix.value.checks.find((c: any) => c.key === 'scope_token').detail).toContain('不是 st_ 前缀')
  })

  test('task_id 对不上 / identity 非 driver-fallback / 租约在过去 → 各自红', () => {
    const wrongTask = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, task_id: 'task_other', lease_until: NOW + 1000 },
      expectedTaskId: TEST_TASK,
      nowMs: NOW,
    }]) as { value: any }
    expect(wrongTask.value.ok).toBe(false)

    const wrongIdentity = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, identity: 'wake_ticket', lease_until: NOW + 1000 },
      expectedTaskId: TEST_TASK,
      nowMs: NOW,
    }]) as { value: any }
    expect(wrongIdentity.value.ok).toBe(false)

    const expiredLease = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, lease_until: NOW - 1000 },
      expectedTaskId: TEST_TASK,
      nowMs: NOW,
    }]) as { value: any }
    expect(expiredLease.value.ok).toBe(false)
    expect(expiredLease.value.checks.find((c: any) => c.key === 'lease').ok).toBe(false)
  })

  test('worktree 缺 / 分支名不带任务 id → 红（隔离分支按 stratix/<task_id> 命名）', () => {
    const noWs = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, workspace: null, lease_until: Date.now() + 1000 },
      expectedTaskId: TEST_TASK,
    }]) as { value: any }
    expect(noWs.value.ok).toBe(false)
    expect(noWs.value.checks.find((c: any) => c.key === 'worktree').ok).toBe(false)

    const badBranch = callPure('judgeClaimReceipt', [{
      receipt: { ...RECEIPT, workspace: { path: '/t', branch: 'stratix/other', baseCommit: 'abc' }, lease_until: Date.now() + 1000 },
      expectedTaskId: TEST_TASK,
    }]) as { value: any }
    expect(badBranch.value.ok).toBe(false)
    expect(badBranch.value.checks.some((c: any) => c.key === 'branch-name')).toBe(true)
  })
})

describe('judgeCompleteReceipt / findReviewTask / judgeCleanup / judgeOverall', () => {
  test('judgeCompleteReceipt：completed+delivered 绿；相位不对红', () => {
    const good = callPure('judgeCompleteReceipt', [{ data: COMPLETE }]) as { value: any }
    expect(good.value.ok).toBe(true)
    expect(good.value.detail).toContain('completed')
    const bad = callPure('judgeCompleteReceipt', [{ data: { status: 'running', stage: 'delivering' } }]) as { value: any }
    expect(bad.value.ok).toBe(false)
    const none = callPure('judgeCompleteReceipt', [{ data: null }]) as { value: any }
    expect(none.value.ok).toBe(false)
  })

  test('findReviewTask：按标题指纹命中，跳过自身与无关任务；跨页扫描', () => {
    const page = {
      tasks: [
        { taskId: 'task_a', status: 'queued', goalTitle: '评审：对任务 task_other 的交付做跨模型评审' },
        { taskId: TEST_TASK, status: 'completed', goalTitle: `评审：对任务 ${TEST_TASK} 的交付做跨模型评审` },
        { taskId: REVIEW_TASK, status: 'queued', goalTitle: `评审：对任务 ${TEST_TASK} 的交付做跨模型评审` },
      ],
    }
    const res = callPure('findReviewTask', [page.tasks, TEST_TASK]) as { value: any }
    expect(res.value.taskId).toBe(REVIEW_TASK)
    const none = callPure('findReviewTask', [[], TEST_TASK]) as { value: any }
    expect(none.value).toBeNull()
    const scanned = callPure('scanPagesForReview', [[{ tasks: [] }, page], TEST_TASK]) as { value: any }
    expect(scanned.value.taskId).toBe(REVIEW_TASK)
  })

  test('judgeCleanup：终态 + 评审取消到位 → 绿；评审没取消到位 → 红；评审未出现 → 绿但注明', () => {
    const clean = callPure('judgeCleanup', [{
      testTaskId: TEST_TASK,
      testTaskStatus: 'completed',
      review: { found: true, taskId: REVIEW_TASK, cancelOk: true, statusAfter: 'cancelled' },
    }]) as { value: any }
    expect(clean.value.ok).toBe(true)
    expect(clean.value.lines.join('')).toContain('已取消')

    const dirty = callPure('judgeCleanup', [{
      testTaskId: TEST_TASK,
      testTaskStatus: 'completed',
      review: { found: true, taskId: REVIEW_TASK, cancelOk: false, statusAfter: 'queued' },
    }]) as { value: any }
    expect(dirty.value.ok).toBe(false)
    expect(dirty.value.problems.join('')).toContain('滞留待领池')

    const noReview = callPure('judgeCleanup', [{
      testTaskId: TEST_TASK,
      testTaskStatus: 'completed',
      review: { found: false },
    }]) as { value: any }
    expect(noReview.value.ok).toBe(true)
    expect(noReview.value.lines.join('')).toContain('未出现')

    const running = callPure('judgeCleanup', [{
      testTaskId: TEST_TASK,
      testTaskStatus: 'running',
      review: { found: false },
    }]) as { value: any }
    expect(running.value.ok).toBe(false)
    expect(running.value.problems.join('')).toContain('不是终态')
  })

  test('judgeOverall：全绿 + 清理绿 → exit 0；任一红 → exit 1', () => {
    const items = [
      { key: 'a', ok: true, detail: '' },
      { key: 'b', ok: true, detail: '' },
      { key: 'c', ok: true, detail: '' },
      { key: 'd', ok: true, detail: '' },
    ]
    const good = callPure('judgeOverall', [{ items, cleanup: { ok: true, lines: [], problems: [] } }]) as { value: any }
    expect(good.value.exitCode).toBe(0)
    expect(good.value.summary).toContain('PASS')
    const bad = callPure('judgeOverall', [{
      items: [{ ...items[0], ok: false }],
      cleanup: { ok: true, lines: [], problems: [] },
    }]) as { value: any }
    expect(bad.value.exitCode).toBe(1)
    const dirty = callPure('judgeOverall', [{ items, cleanup: { ok: false, lines: [], problems: ['x'] } }]) as { value: any }
    expect(dirty.value.exitCode).toBe(1)
    expect(dirty.value.summary).toContain('不干净')
  })
})

describe('renderReport（报告渲染）', () => {
  test('四项表 + 清理 + 时间线 + 口径都在，红项打 ❌', () => {
    const run = {
      mcpUrl: 'http://127.0.0.1:9/mcp',
      driver: DRIVER,
      driverSource: 'stratix_driver_status 检测（实例 wsp_sandbox)',
      workerId: 'sac-smoke-full',
      startedAt: '2026-12-11 12:00:00',
      finishedAt: '2026-12-11 12:01:00',
      exitCode: 1,
      verdict: '冒烟红了',
      items: [
        { key: 'a', ok: true, detail: 'tools/list 49 件' },
        { key: 'b', ok: true, detail: 'task_id=t1' },
        { key: 'c', ok: false, detail: 'scope_token 缺失' },
        { key: 'd', ok: false, detail: '交付被拒：claim_epoch_mismatch' },
      ],
      cleanupLines: ['测试任务 t1 终态回读：cancelled ❌'],
      steps: [{ label: 'a 工具面', tool: 'tools/list', ok: true, detail: '49 件', durationMs: 12 }],
    }
    const res = callPure('renderReport', [run]) as { value: string }
    expect(res.value).toContain('# SAC 真机四项冒烟报告（smoke-full）')
    expect(res.value).toContain('| a | tools/list 计数 ≥ 40 且含四拍 + goal 三工具 | ✅ |')
    expect(res.value).toContain('| c | claim（driver-fallback）签发断言 | ❌ |')
    expect(res.value).toContain('scope_token 缺失')
    expect(res.value).toContain('## 2. 清理')
    expect(res.value).toContain('## 4. 口径与说明')
    expect(res.value).toContain('拒绝认领')
    expect(res.value).toContain('评审任务')
  })
})

// ---------------------------------------------------------------------------
// 编排：四步请求形状 + 安全阀 + 清理（子进程 + mock 端点）
// ---------------------------------------------------------------------------

describe('sac-smoke-full.mjs 编排', () => {
  test('绿色路径：五段请求形状逐字段核对 + 报告落盘 + rc 0', async () => {
    const mock = await startMockMcp(defaultResponder(greenTools()))
    const out = reportPath('green.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.stderr).toBe('')
      expect(res.rc).toBe(0)

      // 请求序列：tools/list → driver_status → enqueue → claim(peek) → claim(take)
      //   → complete → task_list → cancel(评审) → status(评审) → status(测试任务)
      // tools/list 是 JSON-RPC method 不是工具名，统一映射成「method:name」再断言序列
      const calls = mock.requests.map((r) =>
        r.body.method === 'tools/list' ? 'tools/list' : r.body.params?.name,
      )
      expect(calls).toEqual([
        'tools/list',
        'stratix_driver_status',
        'stratix_task_enqueue',
        'stratix_task_claim',
        'stratix_task_claim',
        'stratix_task_complete',
        'stratix_task_list',
        'stratix_task_cancel',
        'stratix_task_status',
        'stratix_task_status',
      ])
      const argOf = (i: number) => mock.requests[i].body.params?.arguments ?? {}
      // driver 检测在前，入队带检测出的 driver
      expect(argOf(1)).toEqual({})
      expect(argOf(2)).toMatchObject({ driver: DRIVER, kind: 'docs', priority: 'P0', delivery: { allowedPaths: ['docs/sac-smoke-full-scratch'], verificationCommands: ['echo sac-smoke-full-delivery-check'] } })
      // 入队在先，认领前 peek：claim:false + 自报身份 + limit 3
      expect(argOf(3)).toEqual({ worker_id: 'sac-smoke-full', driver: DRIVER, claim: false, limit: 3 })
      // 真认领不带 limit
      expect(argOf(4)).toEqual({ worker_id: 'sac-smoke-full', driver: DRIVER, claim: true })
      // 交付带身份五件（driver + worker_id + epoch + token 第二载体；driver 缺省端点身份会被
      // 别的编排 driver 挡成 driver_not_active —— W8 真机实测踩过）
      expect(argOf(5)).toMatchObject({ task_id: TEST_TASK, driver: DRIVER, worker_id: 'sac-smoke-full', claim_epoch: 1, scope_token: RECEIPT.scope_token })
      // 清理：取消评审任务带 driver + 原因；终态回读先评审后测试任务
      expect(argOf(7)).toMatchObject({ task_id: REVIEW_TASK, driver: DRIVER })
      expect(String(argOf(7).reason)).toContain('评审任务')
      expect(argOf(8)).toEqual({ task_id: REVIEW_TASK })
      expect(argOf(9)).toEqual({ task_id: TEST_TASK })

      expect(res.stdout).toContain('a ✅')
      expect(res.stdout).toContain('d ✅')
      expect(res.stdout).toContain('PASS')
      expect(existsSync(out)).toBe(true)
      const report = readFileSync(out, 'utf8')
      expect(report).toContain('真机四项全绿且清理干净')
      expect(report).toContain('退出码：0')
      expect(report).toContain(`task_id=${TEST_TASK}`)
      expect(report).toContain('评审任务')
    } finally {
      await mock.close()
    }
  })

  test('工具面红（只有 3 件）→ rc 1，后面三步一步不发', async () => {
    const mock = await startMockMcp(defaultResponder(greenTools(), ['stratix_world_snapshot', 'stratix_driver_status', 'stratix_task_status']))
    const out = reportPath('surface-red.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.rc).toBe(1)
      expect(mock.requests.map((r) => r.body.method)).toEqual(['tools/list'])
      expect(res.stdout).toContain('a ❌')
      expect(res.stdout).toContain('FAIL')
      const report = readFileSync(out, 'utf8')
      expect(report).toContain('只有 3 件')
      expect(report).toContain('退出码：1')
      expect(report).toContain('（没跑到清理')
    } finally {
      await mock.close()
    }
  })

  test('连接拒绝 → rc 1（协议错误进报告），不炸不挂', async () => {
    const dead = await startMockMcp(defaultResponder(greenTools()))
    const url = dead.url
    await dead.close()
    const out = reportPath('dead.md')
    const res = await runSmokeFull(['--mcp-url', url, '--out', out])
    expect(res.rc).toBe(1)
    expect(res.stdout).toContain('a ❌')
    expect(readFileSync(out, 'utf8')).toContain('连不上端点')
  })

  test('池首安全阀：池首是真实任务 → 拒绝认领、取消自己的测试任务、rc 1', async () => {
    const mock = await startMockMcp(defaultResponder(greenTools({ headTaskId: 'task_real_1' })))
    const out = reportPath('head-guard.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.rc).toBe(1)
      const calls = mock.requests.map((r) => `${r.body.method}:${r.body.params?.name}`)
      // 真认领与交付一次都不发；取消只打自己的测试任务
      expect(calls.join(',')).not.toContain('stratix_task_complete')
      const claimCalls = mock.requests.filter((r) => r.body.params?.name === 'stratix_task_claim')
      expect(claimCalls.every((r) => r.body.params?.arguments?.claim === false)).toBe(true)
      const cancelCall = mock.requests.find((r) => r.body.params?.name === 'stratix_task_cancel')
      expect(cancelCall?.body.params?.arguments).toMatchObject({ task_id: TEST_TASK, driver: DRIVER })
      expect(res.stdout).toContain('c ❌')
      const report = readFileSync(out, 'utf8')
      expect(report).toContain('池首')
      expect(report).toContain('拒绝')
    } finally {
      await mock.close()
    }
  })

  test('竞态误领：回执 task_id 不是冒烟任务 → 误领任务原路 fail 归还 + 冒烟任务取消 + rc 1', async () => {
    const mock = await startMockMcp(defaultResponder({
      ...greenTools(),
      stratix_task_claim: (args) => {
        if (args.claim === false) {
          return { claim: false, candidates: [{ task_id: TEST_TASK, title: '池首', kind: 'docs', priority: 'P0' }], excluded: [], returned: 1, total: 1, truncated: false }
        }
        // 冒烟任务在 peek 与 claim 之间被别人抢走：回执给了别人的任务
        return { ...RECEIPT, task_id: 'task_real_2', worker_id: 'sac-smoke-full' }
      },
    }))
    const out = reportPath('misclaim.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.rc).toBe(1)
      const failCall = mock.requests.find((r) => r.body.params?.name === 'stratix_task_fail')
      expect(failCall?.body.params?.arguments).toMatchObject({ task_id: 'task_real_2', reason_code: 'other', driver: DRIVER })
      expect(String(failCall?.body.params?.arguments?.detail)).toContain(TEST_TASK)
      // 冒烟任务与误领任务都不许被交付
      expect(mock.requests.some((r) => r.body.params?.name === 'stratix_task_complete')).toBe(false)
      expect(res.stdout).toContain('c ❌')
      expect(readFileSync(out, 'utf8')).toContain('竞态误领')
    } finally {
      await mock.close()
    }
  })

  test('签发断言红（回执缺 scope_token）→ 在办任务 stratix_task_fail 受控停止 + rc 1，交付不发', async () => {
    const mock = await startMockMcp(defaultResponder(greenTools({ receiptOverrides: { scope_token: null } })))
    const out = reportPath('receipt-red.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.rc).toBe(1)
      expect(mock.requests.some((r) => r.body.params?.name === 'stratix_task_complete')).toBe(false)
      // cancel 只认 queued；在办任务的受控停止必须走 stratix_task_fail（W8 真机实测 cancel 撞 task_not_cancellable）
      expect(mock.requests.some((r) => r.body.params?.name === 'stratix_task_cancel')).toBe(false)
      const failCall = mock.requests.find((r) => r.body.params?.name === 'stratix_task_fail')
      expect(failCall?.body.params?.arguments).toMatchObject({
        task_id: TEST_TASK, driver: DRIVER, worker_id: 'sac-smoke-full', claim_epoch: 1, reason_code: 'other',
      })
      expect(res.stdout).toContain('c ❌')
      expect(readFileSync(out, 'utf8')).toContain('scope_token')
    } finally {
      await mock.close()
    }
  })

  test('交付红 → d 项红 + 在办 fail 受控停止 + 清理回读，rc 1', async () => {
    const mock = await startMockMcp(defaultResponder(greenTools({
      completeError: 'claim_epoch_mismatch 租约已过期',
      testStatusAfter: 'failed',
      reviewVisible: false,
    })))
    const out = reportPath('complete-red.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.rc).toBe(1)
      expect(res.stdout).toContain('d ❌')
      // 在办清场走 stratix_task_fail（cancel 只认 queued）
      const failCall = mock.requests.find((r) => r.body.params?.name === 'stratix_task_fail')
      expect(failCall?.body.params?.arguments).toMatchObject({ task_id: TEST_TASK, reason_code: 'other', driver: DRIVER })
      const report = readFileSync(out, 'utf8')
      expect(report).toContain('claim_epoch_mismatch')
      // 评审窗口没等到评审任务 → 清理注明不算红；但 d 红整体红
      expect(report).toContain('未出现')
      // 清理终态回读把受控停止的 failed 读回来
      expect(report).toContain('终态回读：failed')
    } finally {
      await mock.close()
    }
  })

  test('评审任务取消失败 → 清理红（评审滞留待领池是要人工跟进的遗留），rc 1', async () => {
    const mock = await startMockMcp(defaultResponder(greenTools({ cancelError: 'task_not_cancellable 引擎拒绝' })))
    const out = reportPath('cancel-red.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.rc).toBe(1)
      // 四项本身全绿，红在清理
      expect(res.stdout).toContain('d ✅')
      expect(res.stdout).toContain('FAIL')
      const report = readFileSync(out, 'utf8')
      expect(report).toContain('没取消到位')
      expect(report).toContain('滞留待领池')
    } finally {
      await mock.close()
    }
  })

  test('--driver 显式指定：不做 driver_status 检测，全部调用带给定 driver；--worker-id 覆盖自报身份', async () => {
    const mock = await startMockMcp(defaultResponder(greenTools()))
    const out = reportPath('driver-override.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out, '--driver', 'external:me', '--worker-id', 'w8-probe'])
      expect(res.rc).toBe(0)
      expect(mock.requests.some((r) => r.body.params?.name === 'stratix_driver_status')).toBe(false)
      const claim = mock.requests.find((r) => r.body.params?.name === 'stratix_task_claim' && r.body.params?.arguments?.claim === true)
      expect(claim?.body.params?.arguments).toMatchObject({ worker_id: 'w8-probe', driver: 'external:me', claim: true })
      const report = readFileSync(out, 'utf8')
      expect(report).toContain('external:me')
      expect(report).toContain('--driver 显式指定')
    } finally {
      await mock.close()
    }
  })

  test('评审任务在第 2 页（next_cursor 翻页）也能找到并取消', async () => {
    const mock = await startMockMcp(defaultResponder({
      ...greenTools(),
      stratix_task_list: (args) => {
        if (!args.cursor) {
          return { tasks: [{ taskId: 'task_noise', status: 'queued', goalTitle: '别的任务' }], next_cursor: 'cur-2' }
        }
        return { tasks: [{ taskId: REVIEW_TASK, status: 'queued', goalTitle: `评审：对任务 ${TEST_TASK} 的交付做跨模型评审` }], next_cursor: null }
      },
    }))
    const out = reportPath('page2.md')
    try {
      const res = await runSmokeFull(['--mcp-url', mock.url, '--out', out])
      expect(res.rc).toBe(0)
      const listCalls = mock.requests.filter((r) => r.body.params?.name === 'stratix_task_list')
      expect(listCalls).toHaveLength(2)
      expect(listCalls[1].body.params?.arguments).toMatchObject({ view: 'active', limit: 100, cursor: 'cur-2' })
      expect(readFileSync(out, 'utf8')).toContain('已取消')
    } finally {
      await mock.close()
    }
  })

  test('用法错误：未知参数 → 退出码 2 + 用法文本', () => {
    const res = spawnSync(NODE, [SCRIPT, '--nope'], { cwd: workDir, encoding: 'utf8' })
    expect(res.status).toBe(2)
    expect(res.stderr).toContain('未知参数')
    expect(res.stderr).toContain('用法')
  })
})
