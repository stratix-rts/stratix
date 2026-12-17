/**
 * 备忘录存储（task_1797477892077_1 · 三层分域备忘录 · D1）单测。
 *
 * 覆盖：三层分域各落各的位置 / 同 scope 同 title 的 upsert / 删 / 读空表 /
 *   坏文件降级为空表并记日志 / 写失败抛错 / scope 形状校验（路径穿越被挡住）/
 *   条数上限 / **跨项目零串扰** / 车道画像种子 fixture（首条系统级备忘录）。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  MEMO_MAX_TITLE_CHARS,
  MEMO_SYSTEM_SCOPE,
  parseMemoScope,
  type MemoRecord,
} from '../services/memo-context-block';
import {
  createNodeMemoStore,
  MEMO_MAX_PER_SCOPE,
  memoScopeFilePath,
  parseMemoRecord,
  type MemoStore,
} from '../services/persistence/memo-store';

/**
 * 首条系统级备忘录种子 fixture（D5 · 车道画像）——
 * 系统级 = 副驾的操作记忆（车道画像 / 池规则 / 红线），**绝不**进 worker 注入块。
 */
export const SYSTEM_LANE_PROFILE_MEMO: MemoRecord = {
  scope: MEMO_SYSTEM_SCOPE,
  audience: 'copilot',
  title: '车道画像',
  content: '本机车道：claude-code 主力、kimi 次之；池规则按 channel 分，红线任务不派给弱模型。',
  updated_at: 1_700_000_000_000,
  updated_by: 'copilot',
};

function makeStore(overrides: { logger?: (line: string) => void } = {}): {
  store: MemoStore;
  dataDir: string;
  logs: string[];
} {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-store-'));
  const logs: string[] = [];
  const store = createNodeMemoStore({
    dataDir,
    logger: overrides.logger ?? ((line: string) => logs.push(line)),
    now: () => 1_700_000_000_000,
  });
  return { store, dataDir, logs };
}

function record(overrides: Partial<MemoRecord> = {}): MemoRecord {
  return {
    scope: 'project:stratix',
    audience: 'worker',
    title: '提交纪律',
    content: '提交前先跑门禁。',
    updated_at: 1_700_000_000_000,
    updated_by: 'copilot',
    ...overrides,
  };
}

describe('scope 形状（路径穿越的第一道闸）', () => {
  it('三种合法 scope 都能解析', () => {
    expect(parseMemoScope('system')).toEqual({ kind: 'system', id: null, scope: 'system' });
    expect(parseMemoScope('project:stratix')).toEqual({ kind: 'project', id: 'stratix', scope: 'project:stratix' });
    expect(parseMemoScope('task:task_1797477892077_1')).toEqual({
      kind: 'task',
      id: 'task_1797477892077_1',
      scope: 'task:task_1797477892077_1',
    });
  });

  it('形状不合法的 scope 一律 null（不猜、不清洗）', () => {
    for (const bad of ['', 'project:', 'task:', 'whatever', 'project:../../etc', 'project:a/b', 'system:extra']) {
      expect(parseMemoScope(bad)).toBeNull();
    }
  });

  it('scope 里的 id 形状不合规 ⇒ 落盘路径解析不出来（不拼路径）', () => {
    expect(memoScopeFilePath('/tmp/data', 'project:../escape')).toBeNull();
  });
});

describe('三层分域落位（系统级 / 项目级 / 任务级各落各的目录）', () => {
  it('系统级 → 全局配置区；项目级 → 项目数据目录；任务级 → 任务记录', () => {
    expect(memoScopeFilePath('/data', 'system')).toBe(path.join('/data', 'memos', 'system.json'));
    expect(memoScopeFilePath('/data', 'project:stratix')).toBe(
      path.join('/data', 'projects', 'stratix', 'memos.json'),
    );
    expect(memoScopeFilePath('/data', 'task:task_1')).toBe(
      path.join('/data', 'task-artifacts', 'task_1', 'memos.json'),
    );
  });

  it('写进去的文件真的落在那个位置', () => {
    const { store, dataDir } = makeStore();
    store.put(record({ scope: 'system', title: '车道画像' }));
    store.put(record({ scope: 'project:stratix', title: '规范面' }));
    store.put(record({ scope: 'task:task_1', title: '任务面' }));
    expect(fs.existsSync(path.join(dataDir, 'memos', 'system.json'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'projects', 'stratix', 'memos.json'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'task-artifacts', 'task_1', 'memos.json'))).toBe(true);
  });
});

describe('读写删', () => {
  it('读空 scope ⇒ 空表（不是故障，不记日志）', () => {
    const { store, logs } = makeStore();
    expect(store.list('project:nothing')).toEqual([]);
    expect(logs).toEqual([]);
  });

  it('写一条 ⇒ 读得回（六字段逐字一致）', () => {
    const { store } = makeStore();
    const memo = record({ title: '代码风格', content: '注释用中文' });
    store.put(memo);
    expect(store.list('project:stratix')).toEqual([memo]);
  });

  it('同 scope 同 title ⇒ upsert（覆盖，不新增一条）', () => {
    const { store } = makeStore();
    store.put(record({ title: '代码风格', content: '旧内容' }));
    store.put(record({ title: '代码风格', content: '新内容', updated_at: 1_700_000_001_000 }));
    const listed = store.list('project:stratix');
    expect(listed).toHaveLength(1);
    expect(listed[0].content).toBe('新内容');
    expect(listed[0].updated_at).toBe(1_700_000_001_000);
  });

  it('同 scope 不同 title ⇒ 两条并存', () => {
    const { store } = makeStore();
    store.put(record({ title: 'A' }));
    store.put(record({ title: 'B' }));
    expect(store.list('project:stratix')).toHaveLength(2);
  });

  it('删一条 ⇒ 真的没了；删不存在的 ⇒ false（不是失败）', () => {
    const { store } = makeStore();
    store.put(record({ title: '要删的' }));
    expect(store.remove('project:stratix', '要删的')).toBe(true);
    expect(store.list('project:stratix')).toEqual([]);
    expect(store.remove('project:stratix', '要删的')).toBe(false);
  });

  it('写失败（目录不可写）⇒ 抛错（不假装写成功）', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'memo-store-ro-'));
    // 把 projects 目录造成一个**文件** ⇒ mkdir 必失败。
    fs.writeFileSync(path.join(dataDir, 'projects'), 'not-a-dir');
    const logs: string[] = [];
    const store = createNodeMemoStore({ dataDir, logger: (line) => logs.push(line) });
    expect(() => store.put(record())).toThrow();
    expect(logs.join('\n')).toContain('备忘录落盘失败');
  });

  it('单 scope 条数有上限（超限即拒，不静默丢条）', () => {
    const { store } = makeStore();
    for (let index = 0; index < MEMO_MAX_PER_SCOPE; index += 1) {
      store.put(record({ title: `条目${index}` }));
    }
    expect(store.list('project:stratix')).toHaveLength(MEMO_MAX_PER_SCOPE);
    expect(() => store.put(record({ title: '再来一条' }))).toThrow();
    expect(store.list('project:stratix')).toHaveLength(MEMO_MAX_PER_SCOPE);
  });
});

describe('坏文件降级（读不出来 / JSON 坏 / 形状不对 ⇒ 空表 + 日志）', () => {
  it('JSON 坏了 ⇒ 空表并记日志', () => {
    const { store, dataDir, logs } = makeStore();
    const file = path.join(dataDir, 'projects', 'stratix', 'memos.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{ 这不是 JSON');
    expect(store.list('project:stratix')).toEqual([]);
    expect(logs.join('\n')).toContain('不是合法 JSON');
  });

  it('版本不对 ⇒ 空表并记日志', () => {
    const { store, dataDir, logs } = makeStore();
    const file = path.join(dataDir, 'projects', 'stratix', 'memos.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 99, scope: 'project:stratix', savedAt: 1, memos: [] }));
    expect(store.list('project:stratix')).toEqual([]);
    expect(logs.join('\n')).toContain('校验不过');
  });

  it('条目形状不对 ⇒ 整份判损坏（不半恢复）', () => {
    const { store, dataDir } = makeStore();
    const file = path.join(dataDir, 'projects', 'stratix', 'memos.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        scope: 'project:stratix',
        savedAt: 1,
        memos: [{ scope: 'project:stratix', audience: 'worker', title: '', content: 'x', updated_at: 1, updated_by: 'y' }],
      }),
    );
    expect(store.list('project:stratix')).toEqual([]);
  });
});

describe('跨项目零串扰', () => {
  it('A 项目的读口里没有 B 项目的条目', () => {
    const { store } = makeStore();
    store.put(record({ scope: 'project:alpha', title: 'A 规范' }));
    store.put(record({ scope: 'project:beta', title: 'B 规范' }));
    expect(store.list('project:alpha').map((memo) => memo.title)).toEqual(['A 规范']);
    expect(store.list('project:beta').map((memo) => memo.title)).toEqual(['B 规范']);
  });

  it('任务级条目不进项目级读口（层与层不串）', () => {
    const { store } = makeStore();
    store.put(record({ scope: 'task:task_1', title: '任务面' }));
    expect(store.list('project:stratix')).toEqual([]);
  });

  it('listAll 收系统级 + 各级项目级（任务级不进全量清单）', () => {
    const { store } = makeStore();
    store.put(SYSTEM_LANE_PROFILE_MEMO);
    store.put(record({ scope: 'project:alpha', title: 'A 规范' }));
    store.put(record({ scope: 'task:task_1', title: '任务面' }));
    const all = store.listAll();
    expect(all.map((memo) => memo.title).sort()).toEqual(['A 规范', '车道画像']);
  });
});

describe('车道画像种子 fixture（D5 · 首条系统级备忘录）', () => {
  it('形状合法（能过单条校验）', () => {
    expect(parseMemoRecord(SYSTEM_LANE_PROFILE_MEMO)).toEqual(SYSTEM_LANE_PROFILE_MEMO);
  });

  it('落进系统级分域（全局配置区），且不进项目级读口', () => {
    const { store, dataDir } = makeStore();
    store.put(SYSTEM_LANE_PROFILE_MEMO);
    expect(store.list(MEMO_SYSTEM_SCOPE)).toEqual([SYSTEM_LANE_PROFILE_MEMO]);
    expect(store.list('project:stratix')).toEqual([]);
    expect(fs.existsSync(path.join(dataDir, 'memos', 'system.json'))).toBe(true);
  });

  it('受众是副驾（copilot）—— 系统级是副驾的操作记忆', () => {
    expect(SYSTEM_LANE_PROFILE_MEMO.audience).toBe('copilot');
  });
});

describe('单条形状校验', () => {
  it('标题超长 / 正文超长 / 受众非法 / 写入者空 ⇒ 都不合法', () => {
    expect(parseMemoRecord(record({ title: 'x'.repeat(MEMO_MAX_TITLE_CHARS + 1) }))).toBeNull();
    expect(parseMemoRecord(record({ content: 'x'.repeat(900) }))).toBeNull();
    expect(parseMemoRecord(record({ audience: 'all' as never }))).toBeNull();
    expect(parseMemoRecord(record({ updated_by: '  ' }))).toBeNull();
    expect(parseMemoRecord(record({ updated_at: -1 }))).toBeNull();
  });
});
