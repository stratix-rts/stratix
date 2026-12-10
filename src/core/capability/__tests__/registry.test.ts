/**
 * 文件职责：能力登记表的键与记录校验（core/capability/registry）的单测 —— 键的解析 / 成形、
 *   「未知 JSON → 一条合法记录」的口径（认识的字段严格、认识之外的枚举键跳过）、查找与排序。
 * 输入：纯数据。
 * 输出：jest 断言。
 * 禁止事项：打桩 —— 被测对象是纯函数，直接调。
 */

import {
  CAPABILITY_KEY_MAX_LENGTH,
  MAX_CAPABILITY_RECORDS,
  MAX_CONCURRENCY,
  MAX_LABELS_PER_RECORD,
  MAX_MODEL_LENGTH,
  MAX_TRACK_OUTCOMES_PER_FAMILY,
  MAX_PLAYBOOKS_PER_RECORD,
  emptyCapabilityRegistry,
  findCapability,
  formatCapabilityKey,
  parseCapabilityKey,
  parseCapabilityRecord,
  sortCapabilityRecords,
} from '../registry';
import type { CapabilityRecord } from '../types';

const KEY = 'openclaw+newapi/qwen4-35b-a3b';

/** 一条合法的落盘记录（可按字段覆盖成坏值）。 */
function rawRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: KEY,
    runtime: 'openclaw',
    model: 'newapi/qwen4-35b-a3b',
    competence: { code: 'medium', docs: 'hard', ui: 'simple', analysis: 'unknown' },
    evidence: {},
    modalities: { vision: { native: true, probe: 'probe-48 @ 2026-12-09 通过' } },
    labels: ['kind:tests', 'lang:ts'],
    ...overrides,
  };
}

describe('键：<通道>+<模型>', () => {
  it('在第一个 + 处切；模型名里可以再有 +、/、-', () => {
    expect(parseCapabilityKey(KEY)).toEqual({ runtime: 'openclaw', model: 'newapi/qwen4-35b-a3b' });
    expect(parseCapabilityKey('claude-code+claude-sonnet-4-5')).toEqual({
      runtime: 'claude-code',
      model: 'claude-sonnet-4-5',
    });
    expect(parseCapabilityKey('custom:reviewer+glm-5.4')).toEqual({ runtime: 'custom:reviewer', model: 'glm-5.4' });
    expect(parseCapabilityKey('codex+gpt-5+mini')).toEqual({ runtime: 'codex', model: 'gpt-5+mini' });
  });

  it('不合法的键 ⇒ null', () => {
    for (const key of [
      '',
      'openclaw', // 没有 +
      '+model', // 没有通道
      'openclaw+', // 没有模型
      'Openclaw+model', // 通道大写
      'openclaw model+x', // 通道含空白
      '-openclaw+x', // 通道不以字母 / 数字开头
      'openclaw+two words', // 模型含空白
      `openclaw+${'m'.repeat(MAX_MODEL_LENGTH + 1)}`, // 模型超长
      'x'.repeat(CAPABILITY_KEY_MAX_LENGTH + 1), // 整体超长
    ]) {
      expect(parseCapabilityKey(key)).toBeNull();
    }
  });

  it('formatCapabilityKey 是 parseCapabilityKey 的逆运算；拼出解析不回来的键 ⇒ null', () => {
    expect(formatCapabilityKey('openclaw', 'newapi/qwen4-35b-a3b')).toBe(KEY);
    expect(formatCapabilityKey('Openclaw', 'm')).toBeNull();
    expect(formatCapabilityKey('openclaw', '')).toBeNull();
  });
});

describe('parseCapabilityRecord：合法记录归一后返回', () => {
  it('完整记录（能力档、证据、模态、标签、池、并发、模板）原样读回', () => {
    expect(
      parseCapabilityRecord(
        rawRecord({
          evidence: {
            prior: {
              code: { firstPass: { simple: 0.92, medium: 0.71, hard: 0.18 }, outOfScope: 0, bench: 'sac-bench@1', at: 1_700_000_000_000 },
            },
            record: { code: { outcomes: [{ difficulty: 'medium', passed: true, at: 20 }] } },
            evaluatedAt: 1_700_000_000_000,
            stale: false,
          },
          modalities: {
            image_gen: { native: false, viaTool: 'image_generate', granted: true },
            vision: { native: true, probe: 'probe-48 @ 2026-12-09 通过' },
          },
          pool: 'local',
          concurrency: 2,
          templates: {
            charter: '章程正文',
            playbooks: { 'kind:tests': '补测试的步骤', 'kind:docs': '写文档的步骤' },
          },
        })
      )
    ).toEqual({
      key: KEY,
      runtime: 'openclaw',
      model: 'newapi/qwen4-35b-a3b',
      competence: { code: 'medium', docs: 'hard', ui: 'simple', analysis: 'unknown' },
      evidence: {
        prior: {
          code: {
            firstPass: { simple: 0.92, medium: 0.71, hard: 0.18 },
            outOfScope: 0,
            bench: 'sac-bench@1',
            at: 1_700_000_000_000,
          },
        },
        record: { code: { outcomes: [{ difficulty: 'medium', passed: true, at: 20 }] } },
        evaluatedAt: 1_700_000_000_000,
        stale: false,
      },
      modalities: {
        vision: { native: true, probe: 'probe-48 @ 2026-12-09 通过' },
        image_gen: { native: false, viaTool: 'image_generate', granted: true },
      },
      labels: ['kind:tests', 'lang:ts'],
      pool: 'local',
      concurrency: 2,
      templates: {
        charter: '章程正文',
        playbooks: { 'kind:docs': '写文档的步骤', 'kind:tests': '补测试的步骤' },
      },
    });
  });

  it('最小记录：只有 key / runtime / model ⇒ 四族 unknown、空证据、空模态、空标签，可选项不出键', () => {
    expect(parseCapabilityRecord({ key: KEY, runtime: 'openclaw', model: 'newapi/qwen4-35b-a3b' })).toEqual({
      key: KEY,
      runtime: 'openclaw',
      model: 'newapi/qwen4-35b-a3b',
      competence: { code: 'unknown', docs: 'unknown', ui: 'unknown', analysis: 'unknown' },
      evidence: {},
      modalities: {},
      labels: [],
    });
  });

  it('认识的字段严格：下列任一情况整条判损坏（null），不半恢复', () => {
    const broken: ReadonlyArray<readonly [string, unknown]> = [
      ['不是对象', 'x'],
      ['缺 key', { runtime: 'openclaw', model: 'm' }],
      ['key 不是 <通道>+<模型>', rawRecord({ key: 'openclaw' })],
      ['runtime 与 key 对不上', rawRecord({ runtime: 'codex' })],
      ['model 与 key 对不上', rawRecord({ model: 'other' })],
      ['competence 不是对象', rawRecord({ competence: 'hard' })],
      ['档不在词表里', rawRecord({ competence: { code: 'expert' } })],
      ['模态声明缺 native', rawRecord({ modalities: { vision: { probe: 'p' } } })],
      ['模态声明 granted 不是布尔', rawRecord({ modalities: { vision: { native: true, granted: 1 } } })],
      ['labels 不是数组', rawRecord({ labels: 'kind:tests' })],
      ['labels 里有不合法的标签', rawRecord({ labels: ['kind:tests', 'kind:Bad'] })],
      ['pool 形状不对', rawRecord({ pool: 'Local Pool' })],
      ['pool 超长', rawRecord({ pool: 'x'.repeat(65) })],
      ['concurrency 是小数', rawRecord({ concurrency: 1.5 })],
      ['concurrency 为 0', rawRecord({ concurrency: 0 })],
      [`concurrency 超过 ${MAX_CONCURRENCY}`, rawRecord({ concurrency: MAX_CONCURRENCY + 1 })],
      ['先验评测的比率越界', rawRecord({ evidence: { prior: { code: { firstPass: { simple: 0.9, medium: 0.9, hard: 1.2 }, outOfScope: 0 } } } })],
      ['先验评测缺 firstPass', rawRecord({ evidence: { prior: { code: { outOfScope: 0 } } } })],
      ['先验评测的时刻为负', rawRecord({ evidence: { prior: { code: { firstPass: { simple: 0.9, medium: 0.9, hard: 0.1 }, outOfScope: 0, at: -1 } } } })],
      ['档案的难度不在三档里', rawRecord({ evidence: { record: { code: { outcomes: [{ difficulty: 'expert', passed: true, at: 1 }] } } } })],
      ['档案的 passed 不是布尔', rawRecord({ evidence: { record: { code: { outcomes: [{ difficulty: 'hard', passed: 'yes', at: 1 }] } } } })],
      ['档案超条数上限', rawRecord({ evidence: { record: { code: { outcomes: Array.from({ length: MAX_TRACK_OUTCOMES_PER_FAMILY + 1 }, () => ({ difficulty: 'hard', passed: true, at: 1 })) } } } })],
      ['evaluatedAt 不是时刻', rawRecord({ evidence: { evaluatedAt: '2026-12-09' } })],
      ['stale 不是布尔', rawRecord({ evidence: { stale: 'yes' } })],
      ['章程是空白', rawRecord({ templates: { charter: '   ' } })],
      ['剧本的键不是标签', rawRecord({ templates: { playbooks: { tests: '步骤' } } })],
      ['剧本的正文不是字符串', rawRecord({ templates: { playbooks: { 'kind:tests': 42 } } })],
      ['剧本超份数上限', rawRecord({ templates: { playbooks: Object.fromEntries(Array.from({ length: MAX_PLAYBOOKS_PER_RECORD + 1 }, (_, index) => [`kind:k${index}`, '步骤'])) } })],
    ];
    for (const [name, raw] of broken) {
      // 把用例名一起断言进去：失败时能直接看出是哪一种坏形状没被拒。
      expect({ name, parsed: parseCapabilityRecord(raw) }).toEqual({ name, parsed: null });
    }
  });

  it('标签超上限 ⇒ 损坏；恰好到上限合法', () => {
    const labels = (count: number): string[] =>
      Array.from({ length: count }, (_, index) => `kind:k${index}`);
    expect(parseCapabilityRecord(rawRecord({ labels: labels(MAX_LABELS_PER_RECORD + 1) }))).toBeNull();
    expect(parseCapabilityRecord(rawRecord({ labels: labels(MAX_LABELS_PER_RECORD) }))).not.toBeNull();
  });

  it('认识之外的枚举键跳过、多余字段不致命、缺席的任务族按 unknown', () => {
    const parsed = parseCapabilityRecord(
      rawRecord({
        competence: { code: 'hard', quantum: 'hard' }, // quantum 族不认识 ⇒ 跳过
        modalities: { vision: { native: true }, telepathy: { native: true } }, // telepathy 不认识 ⇒ 跳过
        evidence: { prior: { code: { firstPass: { simple: 0.9, medium: 0.9, hard: 0.9 }, outOfScope: 0 }, quantum: {} } },
        note: '多余字段不致命',
      })
    );
    expect(parsed).toMatchObject({
      competence: { code: 'hard', docs: 'unknown', ui: 'unknown', analysis: 'unknown' },
      modalities: { vision: { native: true } },
    });
    expect(parsed && Object.keys(parsed.modalities)).toEqual(['vision']);
    expect(parsed && parsed.evidence.prior && Object.keys(parsed.evidence.prior)).toEqual(['code']);
  });

  it('归一：标签去重排序、后验档案按时间排好、剧本按键排序', () => {
    const parsed = parseCapabilityRecord(
      rawRecord({
        labels: ['lang:ts', 'kind:tests', 'lang:ts', 'domain:hud'],
        evidence: {
          record: {
            code: {
              outcomes: [
                { difficulty: 'hard', passed: false, at: 30 },
                { difficulty: 'medium', passed: true, at: 10 },
                { difficulty: 'simple', passed: false, at: 20 },
              ],
            },
          },
        },
        templates: { playbooks: { 'kind:tests': 'b', 'kind:docs': 'a' } },
      })
    );
    expect(parsed?.labels).toEqual(['domain:hud', 'kind:tests', 'lang:ts']);
    expect(parsed?.evidence.record?.code?.outcomes.map((outcome) => outcome.at)).toEqual([10, 20, 30]);
    expect(parsed?.templates?.playbooks && Object.keys(parsed.templates.playbooks)).toEqual(['kind:docs', 'kind:tests']);
  });
});

describe('登记表的查找与排序', () => {
  const record = (key: string): CapabilityRecord => {
    const parsed = parseCapabilityRecord({ key, runtime: key.split('+')[0], model: key.split('+').slice(1).join('+') });
    if (!parsed) throw new Error(`夹具 key「${key}」不合法`);
    return parsed;
  };

  it('emptyCapabilityRegistry 是空表；findCapability 查不到回 undefined', () => {
    expect(emptyCapabilityRegistry()).toEqual({ records: [] });
    expect(findCapability(emptyCapabilityRegistry(), KEY)).toBeUndefined();
  });

  it('按 key 查；按 key 码位序排（稳定输出）', () => {
    const a = record('codex+gpt-5');
    const b = record('openclaw+glm-5.4');
    const c = record('openclaw+newapi/qwen4-35b-a3b');
    const registry = { records: [c, a, b] };
    expect(findCapability(registry, 'openclaw+glm-5.4')).toBe(b);
    expect(sortCapabilityRecords(registry.records).map((item) => item.key)).toEqual([
      'codex+gpt-5',
      'openclaw+glm-5.4',
      'openclaw+newapi/qwen4-35b-a3b',
    ]);
    // 排序不改入参。
    expect(registry.records.map((item) => item.key)).toEqual([
      'openclaw+newapi/qwen4-35b-a3b',
      'codex+gpt-5',
      'openclaw+glm-5.4',
    ]);
    void MAX_CAPABILITY_RECORDS;
  });
});
