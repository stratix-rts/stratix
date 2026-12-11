/**
 * SAC D12 · 能力画像报告（scripts/sac-capability-report.mjs）用例。
 *
 * 聚合纯函数直测（成功率 / 返修轮 / 零除边界）+ 渲染快照要点。
 * jest 是 CJS、不收 .mjs，所以经 `node --input-type=module -e` 注入调用真实模块
 * （与 tests/sac-release.test.ts 同手法）；这里按「一批调用一个子进程」批量注入，
 * 避免每个断言起一次 node。
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sac-capability-report.mjs');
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

/** 一批 (fn, args) 在一个 node 子进程里跑完，返回逐个结果（崩一个不影响其它）。
 *
 * Map 不能过 JSON 边界（attributeModel 收 Map、usageModelByTask 返 Map）——
 * 约定 `{ __map: [键值对...] }` 形状在子进程里复活成 Map、返回值里的 Map 拆回该形状。
 */
function callPureMany(calls: PureCall[]): PureResult[] {
  const script = `
import * as mod from ${JSON.stringify(SCRIPT)};
const calls = JSON.parse(process.argv[1]);
const revive = (v) => {
  if (Array.isArray(v)) return v.map(revive);
  if (v && typeof v === 'object') {
    if (Array.isArray(v.__map)) return new Map(revive(v.__map));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)]));
  }
  return v;
};
const devalue = (v) => {
  if (v instanceof Map) return { __map: [...v.entries()].map(([k, x]) => [k, devalue(x)]) };
  if (Array.isArray(v)) return v.map(devalue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, devalue(x)]));
  return v;
};
const results = [];
for (const call of calls) {
  try {
    results.push({ ok: true, value: devalue(mod[call.fn](...call.args.map(revive))) });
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

/** 复活注入边界拆掉的 Map（与子进程里的 revive 同一约定，仅类型侧用）。 */
function asMap(value: unknown): Map<string, unknown> {
  const shape = value as { __map: [string, unknown][] }
  return new Map(shape.__map.map(([k, v]) => [k, (v as { __map: [string, unknown][] | undefined }).__map !== undefined ? asMap(v) : v]))
}

function one(fn: string, ...args: unknown[]): unknown {
  const [result] = callPureMany([{ fn, args }])
  if (result === undefined) throw new Error(`调用 ${fn} 没有结果`)
  if (!result.ok) throw new Error(`${fn} 抛错：${result.error}`)
  return result.value
}

// ---------------------------------------------------------------------------
// 成功率 / 平均值（零除边界）
// ---------------------------------------------------------------------------

describe('successRateOf（成功率，零除边界）', () => {
  test('有成败：completed / (completed + failed)', () => {
    expect(one('successRateOf', 3, 1)).toBe(0.75)
  })

  test('零除边界：没有 completed 也没有 failed ⇒ null（没有结局就没有成功率，不编 0/1）', () => {
    expect(one('successRateOf', 0, 0)).toBeNull()
  })

  test('全败 ⇒ 0（合法读数，不是 null）', () => {
    expect(one('successRateOf', 0, 5)).toBe(0)
  })

  test('全成 ⇒ 1', () => {
    expect(one('successRateOf', 7, 0)).toBe(1)
  })
})

describe('avgOf（平均值，空集零除）', () => {
  test('正常均值', () => {
    expect(one('avgOf', [1, 2, 3])).toBe(2)
  })

  test('空集 ⇒ null（不产 NaN）', () => {
    expect(one('avgOf', [])).toBeNull()
  })

  test('单样本 = 本身', () => {
    expect(one('avgOf', [42])).toBe(42)
  })
})

// ---------------------------------------------------------------------------
// 任务行 coerce 与模型归属链
// ---------------------------------------------------------------------------

describe('coerceTaskRow（tolerant 行整形）', () => {
  const fullRow = {
    id: 'task_1',
    status: 'completed',
    model: 'newapi/glm-5.4',
    started_at: 1000,
    ended_at: 4000,
    task_meta: JSON.stringify({
      pipeline: { stage: 'gates_passed', attempts: 2 },
      labels: { kind: 'docs' },
      family: 'code', // family 是 task_meta 顶层键（与 task-record-dao 的键集同口径）
    }),
  }

  test('全字段：attempts / kind / family / durationMs 都取到', () => {
    const row = one('coerceTaskRow', fullRow) as Record<string, unknown>
    expect(row.id).toBe('task_1')
    expect(row.status).toBe('completed')
    expect(row.model).toBe('newapi/glm-5.4')
    expect(row.attempts).toBe(2)
    expect(row.kind).toBe('docs')
    expect(row.family).toBe('code')
    expect(row.durationMs).toBe(3000)
  })

  test('family 不在 TASK_FAMILIES 词表内 ⇒ null（与 DAO 读口同口径：脏形状丢弃）', () => {
    const meta = JSON.stringify({ family: 'not-a-family' })
    expect((one('coerceTaskRow', { ...fullRow, task_meta: meta }) as Record<string, unknown>).family).toBeNull()
  })

  test('task_meta 空串 / 坏 JSON：attempts / kind / family 如实为 null，不抛', () => {
    for (const meta of ['', '{not-json', 'null', JSON.stringify({ pipeline: {} })]) {
      const row = one('coerceTaskRow', { ...fullRow, task_meta: meta }) as Record<string, unknown>
      expect(row.attempts).toBeNull()
      expect(row.kind).toBeNull()
      expect(row.family).toBeNull()
    }
  })

  test('attempts 负值 / 非数 ⇒ null（不编轮次）', () => {
    for (const attempts of [-1, 'x', null]) {
      const meta = JSON.stringify({ pipeline: { attempts } })
      const row = one('coerceTaskRow', { ...fullRow, task_meta: meta }) as Record<string, unknown>
      expect(row.attempts).toBeNull()
    }
  })

  test('durationMs：ended < started（坏时钟）⇒ null；缺一端 ⇒ null', () => {
    expect((one('coerceTaskRow', { ...fullRow, ended_at: 500 }) as Record<string, unknown>).durationMs).toBeNull()
    expect((one('coerceTaskRow', { ...fullRow, ended_at: null }) as Record<string, unknown>).durationMs).toBeNull()
  })

  test('model 缺失 ⇒ 归入 (未判出) 桶', () => {
    const row = one('coerceTaskRow', { ...fullRow, model: null }) as Record<string, unknown>
    expect(row.model).toBe('(未判出)')
  })
})

describe('attributeModel（归属链：usage → 角色绑定 → 未判出）', () => {
  const byTask = { __map: [['task_1', { model: 'newapi/usage-model', at: 5 }]] }

  test('usage 关联的 model 最准，赢过角色绑定', () => {
    expect(one('attributeModel', { id: 'task_1', model: 'newapi/char-model' }, byTask)).toBe('newapi/usage-model')
  })

  test('usage 没有关联：回落 characters.model', () => {
    expect(one('attributeModel', { id: 'task_2', model: 'newapi/char-model' }, byTask)).toBe('newapi/char-model')
  })

  test('两级都拿不到 ⇒ (未判出)，不编', () => {
    expect(one('attributeModel', { id: 'task_3', model: null }, byTask)).toBe('(未判出)')
  })
})

describe('usageModelByTask（taskId → 最近班次的 model）', () => {
  test('同一任务多次班次取 at 最晚的一条', () => {
    const map = asMap(one('usageModelByTask', [
      { taskId: 't1', model: 'old', at: 1, inputTokens: 1, outputTokens: 1 },
      { taskId: 't1', model: 'new', at: 9, inputTokens: 1, outputTokens: 1 },
    ]))
    expect((map.get('t1') as { model: string }).model).toBe('new')
  })

  test('model 缺省的事件不占位（不给归属就别顶掉别的来源）', () => {
    const map = asMap(one('usageModelByTask', [
      { taskId: 't1', at: 99, inputTokens: 1, outputTokens: 1 },
      { taskId: 't1', model: 'kept', at: 1, inputTokens: 1, outputTokens: 1 },
    ]))
    expect((map.get('t1') as { model: string }).model).toBe('kept')
  })
})

describe('parseUsageJsonl（tolerant jsonl 解析）', () => {
  test('合法行读回；坏 JSON / 缺必需字段的行跳过不抛', () => {
    const good = JSON.stringify({ taskId: 't1', round: 1, model: 'm', inputTokens: 10, cachedTokens: 5, outputTokens: 2, at: 100 })
    const text = ['', 'not json', '{"taskId":""}', good, '{"taskId":"t2"}'].join('\n')
    const events = one('parseUsageJsonl', text) as Array<Record<string, unknown>>
    expect(events).toHaveLength(1)
    expect(events[0].taskId).toBe('t1')
    expect(events[0].model).toBe('m')
  })
})

// ---------------------------------------------------------------------------
// 聚合与建议
// ---------------------------------------------------------------------------

/** 测试任务工厂（只填聚合关心的字段）。 */
function task(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 't',
    status: 'completed',
    model: 'm1',
    family: null,
    kind: null,
    attempts: null,
    durationMs: null,
    ...overrides,
  }
}

describe('summarizeTaskOutcomes（按模型聚合任务结局）', () => {
  test('成败/取消/在办分桶；成功率只看 completed+failed；样本数如实', () => {
    const stats = one('summarizeTaskOutcomes', [
      task({ id: 'a', model: 'm1', status: 'completed', attempts: 1, durationMs: 100 }),
      task({ id: 'b', model: 'm1', status: 'failed', attempts: 3, durationMs: 300 }),
      task({ id: 'c', model: 'm1', status: 'cancelled', durationMs: 50 }),
      task({ id: 'd', model: 'm1', status: 'running' }),
      task({ id: 'e', model: 'm2', status: 'completed' }),
    ]) as Record<string, Record<string, unknown>>
    expect(Object.keys(stats)).toEqual(['m1', 'm2']) // 键序：码位升序
    expect(stats.m1.taskCount).toBe(4)
    expect(stats.m1.completed).toBe(1)
    expect(stats.m1.failed).toBe(1)
    expect(stats.m1.cancelled).toBe(1)
    expect(stats.m1.inFlight).toBe(1)
    expect(stats.m1.successRate).toBe(0.5)
    expect(stats.m1.avgRounds).toBe(2) // 样本 (1+3)/2；cancelled/running 无 attempts 不进样本
    expect(stats.m1.roundsSampled).toBe(2)
    expect(stats.m1.avgDurationMs).toBe(150) // (100+300)/2；cancelled 的 50 也计（有时长就有样本）
    expect(stats.m2.successRate).toBe(1)
  })

  test('零除边界：模型只有 cancelled/在办 ⇒ successRate/avgRounds/avgDurationMs 全 null', () => {
    const stats = one('summarizeTaskOutcomes', [
      task({ id: 'a', model: 'm1', status: 'cancelled' }),
      task({ id: 'b', model: 'm1', status: 'queued' }),
    ]) as Record<string, Record<string, unknown>>
    expect(stats.m1.successRate).toBeNull()
    expect(stats.m1.avgRounds).toBeNull()
    expect(stats.m1.avgDurationMs).toBeNull()
  })

  test('空输入 ⇒ 空统计（不炸）', () => {
    expect(one('summarizeTaskOutcomes', [])).toEqual({})
  })
})

describe('summarizeTokensByModel（token 聚合，复用 core 口径）', () => {
  test('byModel 折成 map；cachedRatio 零除 ⇒ 0（不产 NaN）', () => {
    const summary = one('summarizeTokensByModel', [
      { taskId: 't1', round: 1, model: 'm1', inputTokens: 10, cachedTokens: 30, outputTokens: 5, at: 1 },
      { taskId: 't2', round: 1, model: 'm2', inputTokens: 0, outputTokens: 5, at: 2 },
    ]) as Record<string, any>
    expect(summary.count).toBe(2)
    expect(summary.byModel.m1.count).toBe(1)
    expect(summary.byModel.m1.cachedRatio).toBeCloseTo(0.75, 5) // 30/(10+30)
    expect(summary.byModel.m2.cachedRatio).toBe(0) // 零除 ⇒ 0
  })
})

describe('buildTierSuggestions（分级建议：只建议，不改策略）', () => {
  test('掉队模型被点名：同维度 ≥2 条有结局、成功率差 ≥0.2', () => {
    const suggestions = one('buildTierSuggestions', [
      task({ id: 'a1', model: 'weak', kind: 'code', status: 'completed' }),
      task({ id: 'a2', model: 'weak', kind: 'code', status: 'failed' }),
      task({ id: 'a3', model: 'weak', kind: 'code', status: 'failed' }),
      task({ id: 'b1', model: 'strong', kind: 'code', status: 'completed' }),
      task({ id: 'b2', model: 'strong', kind: 'code', status: 'completed' }),
    ]) as Array<Record<string, unknown>>
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0].dimension).toBe('kind')
    expect(suggestions[0].key).toBe('code')
    expect(suggestions[0].model).toBe('weak')
    expect(suggestions[0].bestModel).toBe('strong')
    expect(String(suggestions[0].suggestion)).toContain('只建议')
  })

  test('数据太薄（各只有 1 条有结局）⇒ 不建议，不瞎说', () => {
    const suggestions = one('buildTierSuggestions', [
      task({ id: 'a1', model: 'weak', kind: 'code', status: 'failed' }),
      task({ id: 'b1', model: 'strong', kind: 'code', status: 'completed' }),
    ]) as unknown[]
    expect(suggestions).toEqual([])
  })

  test('差距不足（< 0.2）⇒ 不建议', () => {
    const suggestions = one('buildTierSuggestions', [
      task({ id: 'a1', model: 'weak', family: 'code', status: 'completed' }),
      task({ id: 'a2', model: 'weak', family: 'code', status: 'failed' }),
      task({ id: 'a3', model: 'weak', family: 'code', status: 'failed' }),
      task({ id: 'a4', model: 'weak', family: 'code', status: 'failed' }),
      task({ id: 'b1', model: 'strong', family: 'code', status: 'completed' }),
      task({ id: 'b2', model: 'strong', family: 'code', status: 'completed' }),
      task({ id: 'b3', model: 'strong', family: 'code', status: 'failed' }),
    ]) as unknown[]
    // weak 1/4 = 0.25，strong 2/3 ≈ 0.67，差 0.42 ≥ 0.2 —— 这组应该建议；换一组小差距验证
    const small = one('buildTierSuggestions', [
      task({ id: 'a1', model: 'weak', family: 'ui', status: 'completed' }),
      task({ id: 'a2', model: 'weak', family: 'ui', status: 'completed' }),
      task({ id: 'a3', model: 'weak', family: 'ui', status: 'failed' }),
      task({ id: 'a4', model: 'weak', family: 'ui', status: 'failed' }),
      task({ id: 'a5', model: 'weak', family: 'ui', status: 'completed' }),
      task({ id: 'b1', model: 'strong', family: 'ui', status: 'completed' }),
      task({ id: 'b2', model: 'strong', family: 'ui', status: 'completed' }),
      task({ id: 'b3', model: 'strong', family: 'ui', status: 'completed' }),
      task({ id: 'b4', model: 'strong', family: 'ui', status: 'failed' }),
    ]) as unknown[]
    expect(suggestions).toHaveLength(1) // 第一组（code，差距大）建议
    expect(small).toEqual([]) // 第二组（ui，weak 3/5=0.6 vs strong 3/4=0.75，差 0.15）不建议
    expect(suggestions[0]).toMatchObject({ key: 'code' })
  })

  test('cancelled / 在办不进建议分母', () => {
    const suggestions = one('buildTierSuggestions', [
      task({ id: 'a1', model: 'weak', kind: 'docs', status: 'cancelled' }),
      task({ id: 'a2', model: 'weak', kind: 'docs', status: 'running' }),
    ]) as unknown[]
    expect(suggestions).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// 渲染
// ---------------------------------------------------------------------------

describe('renderCapabilityReport（markdown 渲染要点）', () => {
  const rendered = one('renderCapabilityReport', {
    dateStr: '2026-12-11',
    generatedAtIso: '2026-12-11T09:00:00.000Z',
    dataDir: '/tmp/data',
    taskStats: {
      'newapi/glm-5.4': {
        taskCount: 4, completed: 3, failed: 1, cancelled: 0, inFlight: 0,
        successRate: 0.75, avgRounds: 1.5, roundsSampled: 2, avgDurationMs: 90000, durationSampled: 4,
      },
      '(未判出)': {
        taskCount: 1, completed: 0, failed: 0, cancelled: 1, inFlight: 0,
        successRate: null, avgRounds: null, roundsSampled: 0, avgDurationMs: null, durationSampled: 0,
      },
    },
    tokenSummary: {
      count: 2, totalInput: 100, totalCached: 0, totalOutput: 10, cachedRatio: 0, byModel: {},
    },
    suggestions: [{
      dimension: 'kind', key: 'code', model: 'weak', rate: 0.3, bestModel: 'strong', bestRate: 0.9,
      suggestion: '建议评估（只建议）',
    }],
    usageEventCount: 2,
    snapshotMtimeIso: '2026-12-11T08:00:00.000Z',
  }) as string

  test('每模型一段 + 成功率/返修轮/耗时/token 效率字段齐', () => {
    expect(rendered).toContain('### newapi/glm-5.4')
    expect(rendered).toContain('成功率：75.0%')
    expect(rendered).toContain('平均返修轮（pipeline.attempts）：1.50（样本 2 条）')
    expect(rendered).toContain('平均耗时：1.5min（样本 4 条）')
    expect(rendered).toContain('token 效率（cachedRatio）：—（usage 账里没有该模型的班次）')
  })

  test('null 成功率画横线不画 0%；有事件走总量行、不走「还没有数据」句', () => {
    expect(rendered).toContain('成功率：—')
    expect(rendered).toContain('事件 2 条｜input 100')
    expect(rendered).not.toContain('L2 落账还没有数据')
  })

  test('建议段有表格与「只建议，不自动改策略」边界句', () => {
    expect(rendered).toContain('## 分级建议（只建议，不自动改策略）')
    expect(rendered).toContain('建议评估（只建议）')
    expect(rendered).toContain('不写 dispatch-policy.json / capability-registry.json')
  })

  test('零建议段给判据说明，不空白', () => {
    const noSuggestion = one('renderCapabilityReport', {
      dateStr: '2026-12-11',
      generatedAtIso: '2026-12-11T09:00:00.000Z',
      dataDir: '/tmp/data',
      taskStats: {},
      tokenSummary: { count: 0, totalInput: 0, totalCached: 0, totalOutput: 0, cachedRatio: 0, byModel: {} },
      suggestions: [],
      usageEventCount: 0,
      snapshotMtimeIso: null,
    }) as string
    expect(noSuggestion).toContain('数据太薄时不瞎说')
    expect(noSuggestion).toContain('（任务库里没有任何任务行 —— 无画像可画。）')
  })
})

describe('小工具（时长 / 日期格式）', () => {
  test('formatDuration：ms / s / min / h 进位；非法画横线', () => {
    expect(one('formatDuration', 500)).toBe('500ms')
    expect(one('formatDuration', 1500)).toBe('1.5s')
    expect(one('formatDuration', 90000)).toBe('1.5min')
    expect(one('formatDuration', 7200000)).toBe('2.0h')
    expect(one('formatDuration', -1)).toBe('—')
    expect(one('formatDuration', Number.NaN)).toBe('—')
  })

  test('formatRate：null ⇒ —；否则百分比', () => {
    expect(one('formatRate', null)).toBe('—')
    expect(one('formatRate', 0.75)).toBe('75.0%')
  })

  test('localDateStr：本地时区 YYYY-MM-DD', () => {
    // 用本地时区构造正午时刻，避免 UTC 日期跑偏
    const at = new Date(2026, 11, 11, 12, 0, 0).getTime()
    expect(one('localDateStr', at)).toBe('2026-12-11')
  })
})
