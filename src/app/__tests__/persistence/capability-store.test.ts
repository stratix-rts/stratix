/**
 * 文件职责：能力登记表**Node 落盘**（capability-store）的单测 —— 路径与文件名、原子写、落盘往返
 *   （记录按 key 码位序）、坏文件降级为空表并打日志、写失败抛错且不留临时文件。
 * 输入：临时目录 + createNodeCapabilityStore（真 fs，不打桩）+ 收集日志的 logger 注入。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 打桩 fs —— 原子替换 / ENOENT 与其它错误的分界只能靠真文件验；
 *   2. 不断言「没抛」—— 写失败必须断言抛错；
 *   3. 只断言「降级了」—— 降级必须同时断言日志里留下了线索。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  MAX_CAPABILITY_RECORDS,
  emptyCapabilityRegistry,
  parseCapabilityRecord,
  type CapabilityRecord,
  type CapabilityRegistry,
} from '../../../core/capability';
import {
  CAPABILITY_REGISTRY_FILENAME,
  CAPABILITY_REGISTRY_FILE_VERSION,
  createNodeCapabilityStore,
  parseCapabilityRegistryFile,
  toCapabilityRegistryFile,
} from '../../services/persistence/capability-store';

const AT = Date.UTC(2026, 11, 10, 9, 30);
const KEY = 'openclaw+newapi/qwen4-35b-a3b';
const OTHER_KEY = 'plan-b+minimax/M3.1-Flash';

function record(key: string, model: string, patch: Record<string, unknown> = {}): CapabilityRecord {
  const parsed = parseCapabilityRecord({
    key,
    runtime: key.slice(0, key.indexOf('+')),
    model,
    ...patch,
  });
  if (parsed === null) throw new Error(`测试夹具不是合法记录：${key}`);
  return parsed;
}

const FULL = record(KEY, 'newapi/qwen4-35b-a3b', {
  competence: { code: 'medium', docs: 'hard', ui: 'simple' },
  evidence: {
    prior: { code: { firstPass: { simple: 0.92, medium: 0.71, hard: 0.18 }, outOfScope: 0, bench: 'sac-bench@1', at: 1765300000000 } },
    record: { code: { outcomes: [{ difficulty: 'medium', passed: false, at: 2 }, { difficulty: 'medium', passed: false, at: 1 }] } },
    evaluatedAt: 1765300000000,
    stale: true,
  },
  modalities: {
    vision: { native: true, probe: 'probe-48 @ 2026-12-09 通过' },
    image_gen: { native: false, viaTool: 'image_generate', granted: true },
  },
  labels: ['kind:tests', 'lang:ts'],
  pool: 'local',
  concurrency: 2,
  templates: { charter: '章程 v1', playbooks: { 'kind:tests': '剧本 A' } },
});

describe('能力登记表 · Node 落盘', () => {
  let dataDir: string;
  let target: string;
  let logs: string[];

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-capability-store-'));
    target = path.join(dataDir, CAPABILITY_REGISTRY_FILENAME);
    logs = [];
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeStore = () =>
    createNodeCapabilityStore({ dataDir, logger: (line) => logs.push(line), now: () => AT });

  it('文件不存在 ⇒ 空表，且不打日志（从没登记过是事实，不是故障）', () => {
    expect(makeStore().load()).toEqual({ records: [] });
    expect(logs).toEqual([]);
  });

  it('落盘往返：乱序保存两条记录 → 换一份 store 实例读回同样的内容，按 key 码位序', () => {
    // FIX4b · R3-08 起 pool 必填：夹具记录带 pool（缺 pool 的存量记录走下面的迁移 describe）。
    const other = record(OTHER_KEY, 'minimax/M3.1-Flash', { labels: ['kind:review'], pool: 'remote' });
    const first = makeStore();
    first.save({ records: [other, FULL] });

    const reread = makeStore().load();
    expect(reread.records.map((item) => item.key)).toEqual([KEY, OTHER_KEY]);
    expect(reread.records[0]).toEqual(FULL);
    expect(reread.records[1]).toEqual(other);
    expect(logs).toEqual([]);
  });

  it('文件落在 <dataDir>/capability-registry.json，是版本化的 JSON（version / savedAt / records）', () => {
    makeStore().save({ records: [FULL] });
    const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as Record<string, unknown>;
    expect(raw.version).toBe(CAPABILITY_REGISTRY_FILE_VERSION);
    expect(raw.savedAt).toBe(AT);
    expect((raw.records as unknown[]).length).toBe(1);
    expect(fs.readFileSync(target, 'utf8').endsWith('\n')).toBe(true);
  });

  it('save 不留临时文件（原子替换：目录里只有目标文件）', () => {
    const store = makeStore();
    store.save({ records: [FULL] });
    store.save(emptyCapabilityRegistry());
    expect(fs.readdirSync(dataDir)).toEqual([CAPABILITY_REGISTRY_FILENAME]);
    expect(makeStore().load()).toEqual({ records: [] });
  });

  it('dataDir 不存在时 save 自己建目录', () => {
    const nested = path.join(dataDir, 'a', 'b');
    const store = createNodeCapabilityStore({ dataDir: nested, logger: (line) => logs.push(line), now: () => AT });
    store.save({ records: [FULL] });
    expect(fs.existsSync(path.join(nested, CAPABILITY_REGISTRY_FILENAME))).toBe(true);
  });

  it('写失败：抛错、打日志、不留临时文件', () => {
    const store = makeStore();
    store.save({ records: [FULL] });
    // 目标被一个同名目录占住 ⇒ rename 必然失败。
    fs.rmSync(target);
    fs.mkdirSync(target);
    expect(() => store.save({ records: [record(OTHER_KEY, 'minimax/M3.1-Flash')] })).toThrow(
      /写能力登记表文件失败/
    );
    expect(logs.some((line) => line.includes('落盘失败'))).toBe(true);
    expect(fs.readdirSync(dataDir)).toEqual([CAPABILITY_REGISTRY_FILENAME]);
    expect(fs.statSync(target).isDirectory()).toBe(true);
  });

  describe('坏文件降级为空表（并打日志）', () => {
    const validFile = toCapabilityRegistryFile({ records: [FULL] }, AT);

    it.each([
      ['不是合法 JSON', '{ "version": 1, '],
      ['顶层不是对象', '"records"'],
      ['版本号不认识', JSON.stringify({ ...validFile, version: 2 })],
      ['缺 savedAt', JSON.stringify({ version: 1, records: [] })],
      ['records 不是数组', JSON.stringify({ version: 1, savedAt: AT, records: {} })],
      ['超条数上限', JSON.stringify({ ...validFile, records: Array.from({ length: MAX_CAPABILITY_RECORDS + 1 }, () => FULL) })],
      ['某条记录校验不过', JSON.stringify({ ...validFile, records: [{ key: KEY, runtime: 'openclaw' }] })],
      ['同一个键出现两次', JSON.stringify({ ...validFile, records: [FULL, FULL] })],
    ])('%s ⇒ 空表 + 一条日志', (_name, content) => {
      fs.writeFileSync(target, content, 'utf8');
      expect(makeStore().load()).toEqual({ records: [] });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(target);
    });

    it('读不出来（目标是个目录）⇒ 空表 + 一条日志', () => {
      fs.mkdirSync(target);
      expect(makeStore().load()).toEqual({ records: [] });
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('读取失败');
    });

    it('认识之外的枚举键不致命：新版本多出来的模态 / 任务族被跳过，记录还在', () => {
      const raw = JSON.parse(JSON.stringify(validFile)) as { records: Array<Record<string, unknown>> };
      raw.records[0].modalities = { ...(raw.records[0].modalities as object), telepathy: { native: true } };
      raw.records[0].competence = { ...(raw.records[0].competence as object), frontend: 'hard' };
      fs.writeFileSync(target, JSON.stringify(raw), 'utf8');
      const registry = makeStore().load();
      expect(logs).toEqual([]);
      expect(registry.records).toHaveLength(1);
      expect(registry.records[0]).toEqual(FULL);
    });
  });

  describe('文件形状的纯函数', () => {
    it('parseCapabilityRegistryFile：多余字段不致命；返回的记录按 key 码位序', () => {
      const other = record(OTHER_KEY, 'minimax/M3.1-Flash');
      const registry: CapabilityRegistry = parseCapabilityRegistryFile({
        version: 1,
        savedAt: AT,
        records: [other, FULL],
        note: '认识之外的多余字段',
      }) as CapabilityRegistry;
      expect(registry.records.map((item) => item.key)).toEqual([KEY, OTHER_KEY]);
    });

    it('toCapabilityRegistryFile → parseCapabilityRegistryFile 往返逐字相等', () => {
      const file = toCapabilityRegistryFile({ records: [FULL] }, AT);
      expect(parseCapabilityRegistryFile(JSON.parse(JSON.stringify(file)))).toEqual({ records: [FULL] });
    });
  });

  describe('pool 必填的迁移（SAC FIX4b · R3-08）', () => {
    /** 没写 pool 的存量记录（旧格式；parseCapabilityRecord 的 pool 本就可选）。 */
    const poolLess = record(OTHER_KEY, 'minimax/M3.1-Flash', { labels: ['kind:review'] });

    it('缺 pool + 给 defaultPool ⇒ 回填默认池、尽力写回盘、告警带 pool_required；盘上是回填后的表', () => {
      fs.writeFileSync(target, JSON.stringify(toCapabilityRegistryFile({ records: [poolLess] }, AT)), 'utf8');
      const store = createNodeCapabilityStore({
        dataDir,
        logger: (line) => logs.push(line),
        now: () => AT + 1,
        defaultPool: () => 'mini',
      });
      const loaded = store.load();
      expect(loaded.records).toHaveLength(1);
      expect(loaded.records[0]?.key).toBe(OTHER_KEY);
      expect(loaded.records[0]?.pool).toBe('mini');
      expect(logs.some((line) => line.includes('pool_required') && line.includes('已回填默认池「mini」'))).toBe(true);
      // 盘上已写回：换一个实例（同样带 defaultPool）读到 pool=mini，不再告警（没有缺 pool 的记录了）。
      const rereadLogs: string[] = [];
      const reread = createNodeCapabilityStore({
        dataDir,
        logger: (line) => rereadLogs.push(line),
        now: () => AT + 2,
        defaultPool: () => 'mini',
      }).load();
      expect(reread.records[0]?.pool).toBe('mini');
      expect(rereadLogs).toEqual([]);
    });

    it('缺 pool + 没给 defaultPool ⇒ 原样放行 + pool_required 告警（说明不进调度）；同一批键只告警一次', () => {
      fs.writeFileSync(target, JSON.stringify(toCapabilityRegistryFile({ records: [poolLess] }, AT)), 'utf8');
      const store = createNodeCapabilityStore({ dataDir, logger: (line) => logs.push(line), now: () => AT });
      const first = store.load();
      expect(first.records[0]?.pool).toBeUndefined();
      const second = store.load();
      expect(second.records[0]?.pool).toBeUndefined();
      // 盘上没被动过（没 defaultPool 不写回）；告警按键去重，两次读只刷一次屏。
      expect(JSON.parse(fs.readFileSync(target, 'utf8'))).toEqual(toCapabilityRegistryFile({ records: [poolLess] }, AT));
      expect(logs.filter((line) => line.includes('pool_required'))).toHaveLength(1);
      expect(logs.some((line) => line.includes('不进调度'))).toBe(true);
    });
  });
});
