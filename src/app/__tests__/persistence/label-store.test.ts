/**
 * 文件职责：受控标签词表**Node 落盘**（label-store）的单测 —— 路径与文件名、原子写、落盘往返、
 *   坏文件降级为起始词表并打日志、写失败抛错且不留临时文件。
 * 输入：临时目录 + createNodeLabelStore（真 fs，不打桩）+ 收集日志的 logger 注入。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 打桩 fs —— 原子替换 / ENOENT 与其它错误的分界只能靠真文件验；
 *   2. 不断言「没抛」—— 写失败必须断言抛错，且目标文件内容不变；
 *   3. 只断言「降级了」—— 降级必须同时断言日志里留下了线索。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { INITIAL_LABEL_VOCABULARY, addLabel, createInitialVocabulary } from '../../../core/labels';
import {
  LABEL_VOCABULARY_FILENAME,
  LABEL_VOCABULARY_FILE_VERSION,
  createNodeLabelStore,
  parseLabelVocabularyFile,
  toLabelVocabularyFile,
} from '../../services/persistence/label-store';

const AT = Date.UTC(2026, 11, 10, 9, 30);

describe('标签词表 · Node 落盘', () => {
  let dataDir: string;
  let target: string;
  let logs: string[];

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-label-store-'));
    target = path.join(dataDir, LABEL_VOCABULARY_FILENAME);
    logs = [];
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const makeStore = () => createNodeLabelStore({ dataDir, logger: (line) => logs.push(line), now: () => AT });

  it('文件不存在 ⇒ 起始词表，且不打日志（从没写过是事实，不是故障）', () => {
    const vocabulary = makeStore().load();
    expect(vocabulary).toEqual(INITIAL_LABEL_VOCABULARY);
    expect(logs).toEqual([]);
  });

  it('落盘往返：加一个标签 → save → 换一份 store 实例读回同样的词表', () => {
    const first = makeStore();
    const added = addLabel(first.load(), 'domain:scheduler');
    if (!added.ok) throw new Error('夹具标签应可加');
    first.save(added.vocabulary);

    const reread = makeStore().load();
    expect(reread).toEqual(added.vocabulary);
    expect(reread.domain).toContain('scheduler');
    expect(reread.kind).toEqual(INITIAL_LABEL_VOCABULARY.kind);
    expect(logs).toEqual([]);
  });

  it('文件落在 <dataDir>/label-vocabulary.json，是版本化的 JSON（version / savedAt / labels 四类）', () => {
    const store = makeStore();
    store.save(createInitialVocabulary());
    const raw = JSON.parse(fs.readFileSync(target, 'utf8')) as Record<string, unknown>;
    expect(raw.version).toBe(LABEL_VOCABULARY_FILE_VERSION);
    expect(raw.savedAt).toBe(AT);
    expect(Object.keys(raw.labels as object)).toEqual(['kind', 'lang', 'domain', 'skill']);
    expect(fs.readFileSync(target, 'utf8').endsWith('\n')).toBe(true);
  });

  it('save 归一：未排序、重复的名字落盘后读回是去重 + 码位序', () => {
    const store = makeStore();
    store.save({ kind: ['tests', 'bugfix', 'tests'], lang: [], domain: [], skill: [] });
    expect(store.load().kind).toEqual(['bugfix', 'tests']);
  });

  it('每次 load 返回新对象：改它不影响下一次读', () => {
    const store = makeStore();
    const first = store.load();
    (first.kind as string[]).push('oops');
    expect(store.load().kind).not.toContain('oops');
  });

  it('save 不留临时文件（原子替换：目录里只有目标文件）', () => {
    const store = makeStore();
    store.save(createInitialVocabulary());
    store.save(createInitialVocabulary());
    expect(fs.readdirSync(dataDir)).toEqual([LABEL_VOCABULARY_FILENAME]);
  });

  it('dataDir 不存在时 save 自己建目录', () => {
    const nested = path.join(dataDir, 'a', 'b');
    const store = createNodeLabelStore({ dataDir: nested, logger: (line) => logs.push(line), now: () => AT });
    store.save(createInitialVocabulary());
    expect(fs.existsSync(path.join(nested, LABEL_VOCABULARY_FILENAME))).toBe(true);
  });

  it('写失败：抛错、打日志、目标文件不变、不留临时文件', () => {
    const store = makeStore();
    store.save(createInitialVocabulary());
    const before = fs.readFileSync(target, 'utf8');

    // 目标被一个同名目录占住 ⇒ rename 必然失败。
    fs.rmSync(target);
    fs.mkdirSync(target);
    const changed = addLabel(store.load(), 'domain:scheduler');
    if (!changed.ok) throw new Error('夹具标签应可加');
    expect(() => store.save(changed.vocabulary)).toThrow(/写标签词表文件失败/);
    expect(logs.some((line) => line.includes('落盘失败'))).toBe(true);
    expect(fs.readdirSync(dataDir)).toEqual([LABEL_VOCABULARY_FILENAME]);
    expect(fs.statSync(target).isDirectory()).toBe(true);
    expect(before.length).toBeGreaterThan(0);
  });

  describe('坏文件降级为起始词表（并打日志）', () => {
    it.each([
      ['不是合法 JSON', '{ "version": 1, '],
      ['顶层不是对象', '[]'],
      ['版本号不认识', JSON.stringify({ version: 2, savedAt: AT, labels: { kind: ['tests'] } })],
      ['缺 savedAt', JSON.stringify({ version: 1, labels: { kind: ['tests'] } })],
      ['labels 不是对象', JSON.stringify({ version: 1, savedAt: AT, labels: 'kind:tests' })],
      ['某个命名空间不是数组', JSON.stringify({ version: 1, savedAt: AT, labels: { kind: 'tests' } })],
      ['名字不合法', JSON.stringify({ version: 1, savedAt: AT, labels: { kind: ['Tests'] } })],
    ])('%s ⇒ 起始词表 + 一条日志', (_name, content) => {
      fs.writeFileSync(target, content, 'utf8');
      expect(makeStore().load()).toEqual(INITIAL_LABEL_VOCABULARY);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(target);
    });

    it('读不出来（目标是个目录）⇒ 起始词表 + 一条日志', () => {
      fs.mkdirSync(target);
      expect(makeStore().load()).toEqual(INITIAL_LABEL_VOCABULARY);
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain('读取失败');
    });

    it('降级丢的只是后加的标签：下一次成功落盘把坏文件盖掉', () => {
      fs.writeFileSync(target, 'not json', 'utf8');
      const store = makeStore();
      expect(store.load()).toEqual(INITIAL_LABEL_VOCABULARY);
      store.save(createInitialVocabulary());
      expect(logs).toHaveLength(1);
      expect(makeStore().load()).toEqual(INITIAL_LABEL_VOCABULARY);
    });
  });

  describe('文件形状的纯函数', () => {
    it('parseLabelVocabularyFile：缺席的命名空间按空清单、重复去重、多余字段不致命', () => {
      const vocabulary = parseLabelVocabularyFile({
        version: 1,
        savedAt: AT,
        labels: { kind: ['tests', 'tests', 'bugfix'] },
        note: '认识之外的多余字段',
      });
      expect(vocabulary).toEqual({ kind: ['bugfix', 'tests'], lang: [], domain: [], skill: [] });
    });

    it('toLabelVocabularyFile → parseLabelVocabularyFile 往返逐字相等', () => {
      const file = toLabelVocabularyFile(createInitialVocabulary(), AT);
      expect(parseLabelVocabularyFile(JSON.parse(JSON.stringify(file)))).toEqual(file.labels);
    });
  });
});
