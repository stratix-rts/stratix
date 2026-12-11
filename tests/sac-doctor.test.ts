/**
 * SAC D12 · doctor 七项自检（scripts/sac-doctor.mjs）用例。
 *
 * 判定函数（judge*）全是纯函数、依赖注入 —— 这里构造 stub 输入直测每项的 ✅/❌ 两路；
 * 第 7 项额外测 ⚠️ 路（合同：无数据 ⇒ ⚠️ 不算 ❌）；第 4 项额外测清理断言
 * （跑完不留测试任务：cleanup 报非终态 ⇒ ❌）。jest 不收 .mjs，经
 * `node --input-type=module -e` 注入调真实模块（与 tests/sac-release.test.ts 同手法），
 * 一批调用合一个子进程。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

import { TARGET_SCHEMA_VERSION } from '../src/stratix-database/schema-version';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sac-doctor.mjs');
const NODE = process.execPath;

interface PureCall {
  fn: string
  args: unknown[]
}

interface PureResult {
  ok: boolean
  value?: unknown
  error?: string
}

function callPureMany(calls: PureCall[]): PureResult[] {
  const script = `
import * as mod from ${JSON.stringify(SCRIPT)};
const calls = JSON.parse(process.argv[1]);
const results = [];
for (const call of calls) {
  try {
    results.push({ ok: true, value: mod[call.fn](...call.args) });
  } catch (e) {
    results.push({ ok: false, error: String((e && e.message) || e) });
  }
}
process.stdout.write(JSON.stringify(results));
`
  const res = spawnSync(NODE, ['--input-type=module', '-e', script, JSON.stringify(calls)], {
    cwd: __dirname,
    encoding: 'utf8',
  })
  if (res.status !== 0) throw new Error(`注入子进程失败 rc=${res.status}：${res.stderr}`)
  return JSON.parse(res.stdout) as PureResult[]
}

function one(fn: string, ...args: unknown[]): any {
  const [result] = callPureMany([{ fn, args }])
  if (result === undefined) throw new Error(`调用 ${fn} 没有结果`)
  if (!result.ok) throw new Error(`${fn} 抛错：${result.error}`)
  return result.value
}

interface Check {
  key: string
  label: string
  ok: boolean | 'warn'
  detail: string
}

const OK_STEP = { name: 'enqueue(交付拍)', ok: true, detail: 'task_id=t status=queued' }
const CLEANUP_OK = { ok: true, detail: '全部收进终态', nonTerminal: [] }

// ---------------------------------------------------------------------------
// ① schema 版本
// ---------------------------------------------------------------------------

describe('检查① judgeSchemaVersion', () => {
  test('✅：库版本 = 代码目标版本', () => {
    // 目标版本跟 TARGET_SCHEMA_VERSION 走（W4 已到 22；夹具硬编码版本号会在下一次 bump 再炸一遍）。
    const check = one('judgeSchemaVersion', { dbVersion: TARGET_SCHEMA_VERSION }) as Check
    expect(check.ok).toBe(true)
    expect(check.detail).toContain(String(TARGET_SCHEMA_VERSION))
  })

  test('❌：库版本落后 / 读不到', () => {
    expect((one('judgeSchemaVersion', { dbVersion: 20 }) as Check).ok).toBe(false)
    expect((one('judgeSchemaVersion', { dbVersion: null }) as Check).ok).toBe(false)
  })

  test('❌ 的 detail 给处置方向（先跑迁移 / 核对部署）', () => {
    expect((one('judgeSchemaVersion', { dbVersion: 19 }) as Check).detail).toContain('迁移')
  })
})

// ---------------------------------------------------------------------------
// ② 池配置完整性
// ---------------------------------------------------------------------------

const GOOD_POLICY = {
  version: 1,
  pools: {
    heavy: { modelFamilies: ['glm'], workers: ['w1'] },
    light: { modelFamilies: ['minimax'], workers: ['w2'] },
  },
  priority: { default: ['heavy', 'light'], byKind: {} },
  reserve: {},
  weights: { heavy: 1 },
  budgets: { light: 10 },
}

describe('检查② judgePoolConfig', () => {
  test('✅：策略文件不在 = 缺省空池，判定通过且如实注明（不算故障）', () => {
    const checks = one('judgePoolConfig', { policy: null, records: [], policyPath: '/p.json', registryPath: '/r.json' }) as Check[]
    expect(checks).toHaveLength(1)
    expect(checks[0].ok).toBe(true)
    expect(checks[0].detail).toContain('策略文件不在')
  })

  test('❌：策略文件坏了（引擎降级默认空池）—— ❌ 带原因与文件定位', () => {
    const checks = one('judgePoolConfig', {
      policy: { degraded: true, problem: '不是合法 JSON：Unexpected token' },
      records: [], policyPath: '/x/dispatch-policy.json', registryPath: '/r.json',
    }) as Check[]
    expect(checks[0].ok).toBe(false)
    expect(checks[0].detail).toContain('不是合法 JSON')
    expect(checks[0].detail).toContain('/x/dispatch-policy.json')
  })

  test('✅：池有模型映射 + registry 有该池 worker 记录 + 引用不悬空', () => {
    const checks = one('judgePoolConfig', {
      policy: GOOD_POLICY,
      records: [{ pool: 'heavy', workerId: 'w1' }, { pool: 'light', workerId: 'w2' }],
      policyPath: '/p.json', registryPath: '/r.json',
    }) as Check[]
    expect(checks).toHaveLength(1)
    expect(checks[0].ok).toBe(true)
  })

  test('❌：池缺模型映射（modelFamilies 空）—— ❌ 点名池', () => {
    const checks = one('judgePoolConfig', {
      policy: { ...GOOD_POLICY, pools: { heavy: { modelFamilies: [], workers: ['w1'] } } },
      records: [{ pool: 'heavy', workerId: 'w1' }],
      policyPath: '/p.json', registryPath: '/r.json',
    }) as Check[]
    expect(checks[0].ok).toBe(false)
    expect(checks[0].detail).toContain('「heavy」')
    expect(checks[0].detail).toContain('modelFamilies')
  })

  test('❌：池没有 worker 组（registry 无 pool=<名> 记录）—— ❌ 带.registryPath 定位', () => {
    const checks = one('judgePoolConfig', {
      policy: GOOD_POLICY,
      records: [{ pool: 'heavy', workerId: 'w1' }], // light 缺
      policyPath: '/p.json', registryPath: '/x/capability-registry.json',
    }) as Check[]
    const failing = checks.filter((check) => check.ok === false)
    expect(failing).toHaveLength(1)
    expect(failing[0].detail).toContain('「light」')
    expect(failing[0].detail).toContain('/x/capability-registry.json')
  })

  test('❌：引用悬空（priority/weights/budgets 提到不存在的池）—— ❌ 带字段路径', () => {
    const checks = one('judgePoolConfig', {
      policy: { ...GOOD_POLICY, weights: { heavy: 1, ghost: 2 } },
      records: [{ pool: 'heavy', workerId: 'w1' }, { pool: 'light', workerId: 'w2' }],
      policyPath: '/p.json', registryPath: '/r.json',
    }) as Check[]
    const failing = checks.filter((check) => check.ok === false)
    expect(failing).toHaveLength(1)
    expect(failing[0].detail).toContain('weights')
    expect(failing[0].detail).toContain('「ghost」')
  })
})

// ---------------------------------------------------------------------------
// ③ 账本投影一致性（L1 verify 判定）
// ---------------------------------------------------------------------------

describe('检查③ judgeLedgerVerify', () => {
  test('✅：rc=0，detail 带 L1 自己的汇总行', () => {
    const check = one('judgeLedgerVerify', { rc: 0, stdout: 'ledger verify：一致（tasks 440 / entries 440）' }) as Check
    expect(check.ok).toBe(true)
    expect(check.detail).toContain('ledger verify')
  })

  test('❌：rc=1 有漂移 —— 数量与任务 id 都点出来', () => {
    const check = one('judgeLedgerVerify', { rc: 1, stdout: 'DRIFT missing_entry\ttask_a\nDRIFT amount_mismatch\ttask_b' }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('2 条漂移')
    expect(check.detail).toContain('task_a')
    expect(check.detail).toContain('task_b')
  })

  test('❌：rc=2 命令本身失败（与漂移区分开）', () => {
    const check = one('judgeLedgerVerify', { rc: 2, stdout: '' }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('rc=2')
  })
})

// ---------------------------------------------------------------------------
// ⑤ MCP 工具面计数
// ---------------------------------------------------------------------------

function toolNames(count: number, omit: string[] = []): string[] {
  const base = [
    ...['stratix_task_enqueue', 'stratix_task_claim', 'stratix_task_heartbeat', 'stratix_task_complete'],
    ...['stratix_goal_get', 'stratix_goal_propose', 'stratix_goal_advance'],
  ].filter((name) => !omit.includes(name))
  const filler = Array.from({ length: Math.max(0, count - base.length) }, (_, i) => `filler_tool_${i}`)
  return [...base, ...filler]
}

describe('检查⑤ judgeToolSurface', () => {
  test('✅：46 件且四拍 + goal 三工具全在线（真机实测件数）', () => {
    const check = one('judgeToolSurface', { names: toolNames(46) }) as Check
    expect(check.ok).toBe(true)
    expect(check.detail).toContain('46')
  })

  test('❌：件数不足（< 40）', () => {
    const check = one('judgeToolSurface', { names: toolNames(39) }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('39')
  })

  test('❌：件数够但四拍 / goal 工具缺员 —— 点名缺谁', () => {
    const check = one('judgeToolSurface', { names: toolNames(46, ['stratix_task_claim', 'stratix_goal_advance']) }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('stratix_task_claim')
    expect(check.detail).toContain('stratix_goal_advance')
  })
})

// ---------------------------------------------------------------------------
// ④ worker 通道连通（回环判定 + 清理断言）
// ---------------------------------------------------------------------------

const ALL_STEPS_OK = [
  OK_STEP,
  { name: 'claim(只看候选)', ok: true, detail: '候选里看得见测试任务' },
  { name: 'cancel(A)', ok: true, detail: 'status=cancelled' },
  { name: 'enqueue(取消拍)', ok: true, detail: 'task_id=t2' },
  { name: 'cancel(B)', ok: true, detail: 'status=cancelled' },
]

describe('检查④ judgeWorkerChannel（回环 + 清理断言）', () => {
  test('✅：件数够、五步全通、清理干净（跑完不留测试任务）', () => {
    const check = one('judgeWorkerChannel', { toolCount: 46, steps: ALL_STEPS_OK, cleanup: CLEANUP_OK }) as Check
    expect(check.ok).toBe(true)
    expect(check.detail).toContain('无未收尾测试任务')
  })

  test('❌：某一步失败（候选里看不见自己的测试任务）—— detail 带步骤名与明细', () => {
    const steps = [...ALL_STEPS_OK.slice(0, 1), { name: 'claim(只看候选)', ok: false, detail: '候选 [] 里没有测试任务 task_x' }, ...ALL_STEPS_OK.slice(2)]
    const check = one('judgeWorkerChannel', { toolCount: 46, steps, cleanup: CLEANUP_OK }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('claim(只看候选)')
    expect(check.detail).toContain('task_x')
  })

  test('❌：清理断言 —— 测试任务没收进终态（跑完留了测试任务）⇒ 判 ❌ 点名 taskId', () => {
    const cleanup = { ok: false, detail: 'task_x 期望 completed 实际 running；', nonTerminal: ['task_x'] }
    const check = one('judgeWorkerChannel', { toolCount: 46, steps: ALL_STEPS_OK, cleanup }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('清理不干净')
    expect(check.detail).toContain('task_x')
  })

  test('❌：一条测试任务都没建成（无可对账终态）⇒ 判 ❌，不装绿', () => {
    const cleanup = { ok: false, detail: '一条测试任务都没建成（回环没有可对账的终态）', nonTerminal: [] }
    const check = one('judgeWorkerChannel', { toolCount: 46, steps: [{ name: 'enqueue(交付拍)', ok: false, detail: 'channel_closed' }], cleanup }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('一条测试任务都没建成')
  })

  test('⚠️：--skip-loop 跳过 ⇒ ok=warn（不算 ❌），detail 说明跳过', () => {
    const check = one('judgeWorkerChannel', { toolCount: 46, steps: [], cleanup: null, skipped: true, skipReason: '--skip-loop' }) as Check
    expect(check.ok).toBe('warn')
    expect(check.detail).toContain('--skip-loop')
  })

  test('❌：tools/list 不足也拖垮第 4 项', () => {
    const check = one('judgeWorkerChannel', { toolCount: 10, steps: ALL_STEPS_OK, cleanup: CLEANUP_OK }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('10')
  })
})

// ---------------------------------------------------------------------------
// ⑥ 发版一致性
// ---------------------------------------------------------------------------

describe('检查⑥ judgeRelease', () => {
  test('✅：HEAD 一致 + smoke PASS', () => {
    const check = one('judgeRelease', { deployHead: 'abc123def', originMasterHead: 'abc123def', smokeRc: 0, deployPath: '/deploy' }) as Check
    expect(check.ok).toBe(true)
    expect(check.detail).toContain('PASS')
  })

  test('❌：部署检出落后 origin/master', () => {
    const check = one('judgeRelease', { deployHead: 'aaa', originMasterHead: 'bbb', smokeRc: 0, deployPath: '/deploy' }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('/deploy')
  })

  test('❌：HEAD 一致但 D10 smoke 失败', () => {
    const check = one('judgeRelease', { deployHead: 'abc', originMasterHead: 'abc', smokeRc: 1, deployPath: '/deploy' }) as Check
    expect(check.ok).toBe(false)
    expect(check.detail).toContain('smoke 失败')
  })
})

// ---------------------------------------------------------------------------
// ⑦ usage 近 24h（⚠️ 路）
// ---------------------------------------------------------------------------

describe('检查⑦ judgeUsageFresh', () => {
  const NOW = 1_800_000_000_000

  test('✅：窗口内最近班次有账', () => {
    const check = one('judgeUsageFresh', { latestAt: NOW - 3600_000, eventCount: 3, now: NOW }) as Check
    expect(check.ok).toBe(true)
    expect(check.detail).toContain('3')
  })

  test('⚠️：usage 账没有事件 —— warn 不算 ❌（合同明点）', () => {
    const check = one('judgeUsageFresh', { latestAt: null, eventCount: 0, now: NOW }) as Check
    expect(check.ok).toBe('warn')
    expect(check.detail).toContain('不算故障')
  })

  test('⚠️：有账但超 24h 窗口 —— 也是 warn', () => {
    const check = one('judgeUsageFresh', { latestAt: NOW - 25 * 3600_000, eventCount: 1, now: NOW }) as Check
    expect(check.ok).toBe('warn')
    expect(check.detail).toContain('超过 24h')
  })
})

// ---------------------------------------------------------------------------
// 汇总与渲染
// ---------------------------------------------------------------------------

describe('judgeOverall（⚠️ 不失败、❌ 定退出码）', () => {
  const pass = { key: 'a', label: 'a', ok: true, detail: '' }
  const warn = { key: 'b', label: 'b', ok: 'warn' as const, detail: '' }
  const fail = { key: 'c', label: 'c', ok: false, detail: '' }

  test('全 ✅ + ⚠️ ⇒ 退出码 0', () => {
    const overall = one('judgeOverall', [pass, warn]) as { exitCode: number, summaryLine: string }
    expect(overall.exitCode).toBe(0)
    expect(overall.summaryLine).toContain('2 项')
    expect(overall.summaryLine).toContain('⚠️ 1')
    expect(overall.summaryLine).toContain('❌ 0')
  })

  test('有 ❌ ⇒ 退出码 1', () => {
    const overall = one('judgeOverall', [pass, warn, fail]) as { exitCode: number, failedCount: number, summaryLine: string }
    expect(overall.exitCode).toBe(1)
    expect(overall.failedCount).toBe(1)
    expect(overall.summaryLine).toContain('退出码 1')
  })
})

describe('renderDoctorOutput（逐项一行 + 汇总行，符号对位）', () => {
  const checks: Check[] = [
    { key: 'a', label: '甲项', ok: true, detail: '好了' },
    { key: 'b', label: '乙项', ok: 'warn', detail: '没数据' },
    { key: 'c', label: '丙项', ok: false, detail: '坏了' },
  ]
  const overall = one('judgeOverall', [checks[0], checks[1], checks[2]]) as { summaryLine: string }
  const rendered = one('renderDoctorOutput', checks, overall) as string

  test('✅/⚠️/❌ 各归各位，明细跟随', () => {
    expect(rendered).toContain('✅ 甲项 —— 好了')
    expect(rendered).toContain('⚠️  乙项 —— 没数据')
    expect(rendered).toContain('❌ 丙项 —— 坏了')
  })

  test('汇总行在最后一行', () => {
    const lines = rendered.split('\n')
    expect(lines[lines.length - 1]).toContain('doctor 汇总')
  })
})
