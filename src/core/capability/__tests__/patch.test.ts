/**
 * 文件职责：能力记录声明部分的 patch 合并（core/capability/patch）的单测 —— 键不在就新建、
 *   「给了的字段才动 / 映射逐键合并 / null 清除」的语义、标签必须在词表内、证据改不了、
 *   拒绝时入参一个字不动、changed 只列真正改变了取值的字段。
 * 输入：纯数据（登记表 + 键 + patch + 词表判据）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 打桩 —— 被测对象是纯函数，直接调；
 *   2. 只断言「被拒」—— 每类拒绝都断言 code 与带来的事实（不认识的字段、词表外的标签）。
 */

import { CAPABILITY_PATCH_FIELDS, applyCapabilityPatch } from '../patch';
import {
  MAX_CAPABILITY_RECORDS,
  MAX_PLAYBOOKS_PER_RECORD,
  emptyCapabilityRegistry,
  findCapability,
  parseCapabilityRecord,
} from '../registry';
import type { CapabilityRecord, CapabilityRegistry, CapabilityTemplates } from '../types';

const KEY = 'openclaw+newapi/qwen4-35b-a3b';
const OTHER_KEY = 'plan-b+minimax/M3.1-Flash';

/** 词表判据替身：只认 kind:* 与 lang:*（词表本身由调用方给，这里只给判据）。 */
const isKnownLabel = (label: string): boolean => /^(kind|lang):[a-z0-9-]+$/.test(label);

const options = { isKnownLabel };

/** 一条带证据与模板的完整记录（证据只由评测写入，patch 改不了它 —— 用它证这一点）。 */
function fullRecord(): CapabilityRecord {
  const record = parseCapabilityRecord({
    key: KEY,
    runtime: 'openclaw',
    model: 'newapi/qwen4-35b-a3b',
    competence: { code: 'medium', docs: 'hard' },
    evidence: {
      prior: { code: { firstPass: { simple: 0.92, medium: 0.71, hard: 0.18 }, outOfScope: 0, bench: 'sac-bench@1' } },
      record: { code: { outcomes: [{ difficulty: 'medium', passed: false, at: 2 }, { difficulty: 'medium', passed: false, at: 1 }] } },
      evaluatedAt: 1765300000000,
      stale: false,
    },
    modalities: { vision: { native: true, probe: 'probe-48 通过' }, image_gen: { native: false, viaTool: 'image_generate', granted: true } },
    labels: ['kind:tests', 'lang:ts'],
    pool: 'local',
    concurrency: 2,
    templates: { charter: '章程 v1', playbooks: { 'kind:tests': '剧本 A', 'kind:docs': '剧本 B' } },
  });
  if (record === null) throw new Error('测试夹具不是合法记录');
  return record;
}

function registryOf(...records: CapabilityRecord[]): CapabilityRegistry {
  return { records };
}

/** 必须成功：拿结果，失败就把拒绝码抛出来（测试自己炸得清楚）。 */
function mustApply(
  registry: CapabilityRegistry,
  key: string,
  patch: Parameters<typeof applyCapabilityPatch>[2]
): ReturnType<typeof applyCapabilityPatch> & { ok: true } {
  const result = applyCapabilityPatch(registry, key, patch, options);
  if (!result.ok) throw new Error(`期望 patch 成功，却被拒：${result.code} ${result.message}`);
  return result;
}

describe('applyCapabilityPatch：键不在就新建', () => {
  it('新键：created=true，四族 unknown、空证据、空模态、空标签，runtime / model 取自键', () => {
    const result = mustApply(emptyCapabilityRegistry(), KEY, { labels: ['lang:ts'] });
    expect(result.created).toBe(true);
    expect(result.record).toEqual({
      key: KEY,
      runtime: 'openclaw',
      model: 'newapi/qwen4-35b-a3b',
      competence: { code: 'unknown', docs: 'unknown', ui: 'unknown', analysis: 'unknown' },
      evidence: {},
      modalities: {},
      labels: ['lang:ts'],
    });
    expect(result.registry.records).toHaveLength(1);
    expect(result.changed).toEqual(['labels']);
  });

  it('新记录插进登记表后按 key 码位序排（稳定输出）', () => {
    const first = mustApply(emptyCapabilityRegistry(), OTHER_KEY, { pool: 'plan-b' });
    const second = mustApply(first.registry, KEY, { pool: 'local' });
    expect(second.registry.records.map((record) => record.key)).toEqual([KEY, OTHER_KEY]);
  });

  it('登记表已到上限时新建被拒（registry_full），入参一个字不动', () => {
    const full = registryOf(
      ...Array.from({ length: MAX_CAPABILITY_RECORDS }, (_, index) => ({
        ...fullRecord(),
        key: `openclaw+model-${index}`,
        model: `model-${index}`,
      }))
    );
    const before = JSON.stringify(full);
    const result = applyCapabilityPatch(full, OTHER_KEY, { pool: 'plan-b' }, options);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('registry_full');
    expect(JSON.stringify(full)).toBe(before);
  });
});

describe('applyCapabilityPatch：给了的字段才动，映射逐键合并，null 清除', () => {
  it('competence 逐族合并：没给的族不动，给 null 的族回到 unknown', () => {
    const before = registryOf(fullRecord());
    const result = mustApply(before, KEY, { competence: { ui: 'simple', code: null } });
    expect(result.created).toBe(false);
    expect(result.record.competence).toEqual({ code: 'unknown', docs: 'hard', ui: 'simple', analysis: 'unknown' });
    expect(result.changed).toEqual(['competence']);
  });

  it('modalities 逐项合并：没给的项不动，给 null 的项撤掉声明（= 不支持）', () => {
    const before = registryOf(fullRecord());
    const result = mustApply(before, KEY, {
      modalities: {
        vision: null,
        browser: { native: false, viaTool: 'browser_use', granted: true },
      },
    });
    expect(Object.keys(result.record.modalities)).toEqual(['image_gen', 'browser']);
    expect(result.record.modalities.browser).toEqual({ native: false, viaTool: 'browser_use', granted: true });
    expect(result.changed).toEqual(['modalities']);
  });

  it('labels 整体替换：去重、码位序（不是逐个合并）', () => {
    const before = registryOf(fullRecord());
    const result = mustApply(before, KEY, { labels: ['lang:ts', 'kind:docs', 'lang:ts'] });
    expect(result.record.labels).toEqual(['kind:docs', 'lang:ts']);
    expect(result.changed).toEqual(['labels']);
  });

  it('pool / concurrency 给 null 即清掉（键不再出现）；给值即改', () => {
    const before = registryOf(fullRecord());
    const cleared = mustApply(before, KEY, { pool: null, concurrency: null });
    expect('pool' in cleared.record).toBe(false);
    expect('concurrency' in cleared.record).toBe(false);
    expect(cleared.changed).toEqual(['pool', 'concurrency']);

    const set = mustApply(cleared.registry, KEY, { pool: 'glm', concurrency: 3 });
    expect(set.record.pool).toBe('glm');
    expect(set.record.concurrency).toBe(3);
    expect(set.changed).toEqual(['pool', 'concurrency']);
  });

  it('templates.charter 给 null 清掉；playbooks 逐标签合并，给 null 删那一份', () => {
    const before = registryOf(fullRecord());
    const result = mustApply(before, KEY, {
      templates: { charter: null, playbooks: { 'kind:docs': null, 'kind:review': '剧本 C' } },
    });
    expect(result.record.templates).toEqual({ playbooks: { 'kind:review': '剧本 C', 'kind:tests': '剧本 A' } });
    expect(result.changed).toEqual(['templates']);
  });

  it('剧本删光后 templates 键整个消失（不留一个空壳）', () => {
    // 夹具只带剧本、不带章程：章程还在时 templates 要留着装它（见下一例）。
    const playbooksOnly = mustApply(registryOf(fullRecord()), KEY, { templates: { charter: null } });
    const result = mustApply(playbooksOnly.registry, KEY, {
      templates: { playbooks: { 'kind:tests': null, 'kind:docs': null } },
    });
    expect('templates' in result.record).toBe(false);
    expect(result.changed).toEqual(['templates']);
  });

  it('只删剧本不动章程：剧本删光后 templates 留下章程（不把章程一起丢掉）', () => {
    const before = registryOf(fullRecord());
    const result = mustApply(before, KEY, {
      templates: { playbooks: { 'kind:tests': null, 'kind:docs': null } },
    });
    expect(result.record.templates).toEqual({ charter: '章程 v1' });
    expect(result.changed).toEqual(['templates']);
  });

  it('证据改不了：patch 里没有它的入口，合完证据原样（先验 / 后验 / 评测时刻 / stale）', () => {
    const before = fullRecord();
    const result = mustApply(registryOf(before), KEY, { labels: ['lang:ts'], pool: 'glm' });
    expect(result.record.evidence).toEqual(before.evidence);
  });

  it('changed 只列真正改变了取值的字段；重发同一个 patch 不产生第二条记录、changed 为空', () => {
    const before = registryOf(fullRecord());
    const first = mustApply(before, KEY, { labels: ['kind:tests', 'lang:ts'], pool: 'local' });
    expect(first.changed).toEqual([]);
    const second = mustApply(first.registry, KEY, { labels: ['kind:tests', 'lang:ts'], pool: 'local' });
    expect(second.changed).toEqual([]);
    expect(second.registry.records).toHaveLength(1);
    expect(second.created).toBe(false);
  });

  it('成功时入参登记表与入参记录一个字不动（返回新对象）', () => {
    const record = fullRecord();
    const registry = registryOf(record);
    const snapshot = JSON.stringify(registry);
    const result = mustApply(registry, KEY, { labels: ['lang:python'], pool: null });
    expect(JSON.stringify(registry)).toBe(snapshot);
    expect(result.registry).not.toBe(registry);
    expect(result.record).not.toBe(record);
  });
});

describe('applyCapabilityPatch：拒绝', () => {
  it('标签不在词表里 ⇒ unknown_label 并列出是哪些（保持 patch 里的顺序、去重）；入参不动', () => {
    const registry = registryOf(fullRecord());
    const snapshot = JSON.stringify(registry);
    const result = applyCapabilityPatch(
      registry,
      KEY,
      { labels: ['kind:tests', 'domain:hud', 'skill:vision', 'domain:hud'] },
      options
    );
    expect(result.ok).toBe(false);
    if (result.ok || result.code !== 'unknown_label') throw new Error('期望 unknown_label');
    expect(result.unknown).toEqual(['domain:hud', 'skill:vision']);
    expect(JSON.stringify(registry)).toBe(snapshot);
  });

  it('键不合法 ⇒ invalid_key（不碰登记表）', () => {
    for (const key of ['', 'openclaw', '+model', 'Openclaw+model', 'openclaw+', 'openclaw+has space']) {
      const result = applyCapabilityPatch(emptyCapabilityRegistry(), key, { pool: 'local' }, options);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.code).toBe('invalid_key');
    }
  });

  it.each([
    ['空对象', {}],
    ['不是对象', 'pool=local'],
    ['不认识的字段', { evidence: { stale: true } }],
    ['不认识的任务族', { competence: { frontend: 'hard' } }],
    ['不在词表里的能力档', { competence: { code: 'expert' } }],
    ['不认识的模态', { modalities: { telepathy: { native: true } } }],
    ['模态声明形状不对', { modalities: { vision: { native: 'yes' } } }],
    ['标签不是字符串数组', { labels: 'kind:tests' }],
    ['标签形式不合法', { labels: ['Kind:Tests'] }],
    ['池名形状不对', { pool: 'Local Pool' }],
    ['并发不是 1..64 的整数', { concurrency: 0 }],
    ['模板里只接受 charter / playbooks', { templates: { style: 'x' } }],
    ['章程是空白正文', { templates: { charter: '   ' } }],
    ['剧本的键不是标签', { templates: { playbooks: { tests: '正文' } } }],
  ])('%s ⇒ invalid_patch', (_name, patch) => {
    const registry = registryOf(fullRecord());
    const snapshot = JSON.stringify(registry);
    const result = applyCapabilityPatch(registry, KEY, patch as never, options);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('invalid_patch');
    expect(result.message.length).toBeGreaterThan(0);
    expect(JSON.stringify(registry)).toBe(snapshot);
  });

  it('合并后剧本超过上限 ⇒ invalid_patch（先删旧的再加）', () => {
    const playbooks: Record<string, string> = {};
    for (let index = 0; index < MAX_PLAYBOOKS_PER_RECORD; index += 1) {
      playbooks[`kind:p${index}`] = '正文';
    }
    const templates: CapabilityTemplates = { playbooks };
    // 从一条没有模板的记录起（空记录合并后恰好到上限），再加一份就超了。
    const bare = parseCapabilityRecord({ key: KEY, runtime: 'openclaw', model: 'newapi/qwen4-35b-a3b' });
    if (bare === null) throw new Error('测试夹具不是合法记录');
    const filled = mustApply(registryOf(bare), KEY, { templates });
    expect(Object.keys(filled.record.templates?.playbooks ?? {})).toHaveLength(MAX_PLAYBOOKS_PER_RECORD);
    const result = applyCapabilityPatch(
      filled.registry,
      KEY,
      { templates: { playbooks: { 'kind:overflow': '正文' } } },
      options
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe('invalid_patch');
  });

  it('patch 的六个字段就是回执 changed 的取值词表', () => {
    expect([...CAPABILITY_PATCH_FIELDS]).toEqual([
      'competence',
      'modalities',
      'labels',
      'pool',
      'concurrency',
      'templates',
    ]);
  });

  it('合完的记录一定能被落盘校验原样读回（归一后的形状自洽）', () => {
    const result = mustApply(registryOf(fullRecord()), KEY, {
      competence: { analysis: 'hard' },
      modalities: { audio_gen: { native: false, viaTool: 'tts', granted: false } },
      labels: ['kind:review'],
      pool: null,
      concurrency: 1,
      templates: { charter: '章程 v2', playbooks: { 'kind:review': '剧本' } },
    });
    const reread = parseCapabilityRecord(JSON.parse(JSON.stringify(result.record)));
    expect(reread).toEqual(result.record);
    expect(findCapability(result.registry, KEY)).toEqual(result.record);
  });
});

describe('applyCapabilityPatch：池必须在调度策略里（wave-a 评审收修 A2-4）', () => {
  /** 调用方给的判据：这个池名在不在调度策略的 pools 里（策略本身不进 core/capability，只给判据）。 */
  const pools = (known: readonly string[]) => ({
    isKnownLabel,
    isKnownPool: (pool: string): boolean => known.includes(pool),
  });

  it('给了判据：pool 命中策略里已有的池名 ⇒ 写到记录上', () => {
    const result = applyCapabilityPatch(emptyCapabilityRegistry(), KEY, { pool: 'mini' }, pools(['mini', 'plan-b']));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.record.pool).toBe('mini');
    expect(result.changed).toEqual(['pool']);
  });

  it('给了判据：对不上 ⇒ unknown_pool，带出那个池名；入参登记表一个字不动', () => {
    const registry = registryOf(fullRecord());
    const before = JSON.stringify(registry);
    const result = applyCapabilityPatch(registry, KEY, { pool: 'strong' }, pools(['mini', 'plan-b']));
    expect(result).toEqual({
      ok: false,
      code: 'unknown_pool',
      message: expect.stringContaining('「strong」'),
      pool: 'strong',
    });
    expect(JSON.stringify(registry)).toBe(before);
  });

  it('逐字比：差一个字符不算命中（plan_b 不是 plan-b），判据不会被跳过或做归一', () => {
    const near = applyCapabilityPatch(emptyCapabilityRegistry(), KEY, { pool: 'plan_b' }, pools(['plan-b', 'mini']));
    expect(near).toMatchObject({ ok: false, code: 'unknown_pool', pool: 'plan_b' });
  });

  it('没给判据 ⇒ 不查策略（只做 patch 合并的调用方照旧）；pool: null 是清除，不用查', () => {
    const unchecked = applyCapabilityPatch(emptyCapabilityRegistry(), KEY, { pool: 'not-in-any-policy' }, options);
    expect(unchecked.ok && unchecked.record.pool).toBe('not-in-any-policy');
    const cleared = applyCapabilityPatch(registryOf(fullRecord()), KEY, { pool: null }, pools(['mini']));
    expect(cleared.ok).toBe(true);
    if (!cleared.ok) return;
    expect(cleared.record.pool).toBeUndefined();
  });
});
