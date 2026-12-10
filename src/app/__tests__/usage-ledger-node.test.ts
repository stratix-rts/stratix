/**
 * 文件职责：usage 账目落账 + 读口薄封装（src/app/services/usage-ledger-node.ts）的单测 ——
 *   原子行落账（一天一个文件、一行一事件、按事件 at 归天）、append 失败不抛（只 warn），
 *   读口对坏行 tolerant、summarize 复用 core 聚合、date 过滤。
 * 输入：系统 /tmp 下的临时数据目录 + 内存事件夹具。
 * 输出：jest 断言。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { UsageEvent } from '../../core/usage/usage-extract';
import { createUsageLedger, usageDayFile, usageLedgerDir } from '../services/usage-ledger-node';

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-usage-ledger-'));
}

/** 事件夹具（at 决定归哪天的文件）。 */
function event(patch: Partial<UsageEvent>): UsageEvent {
  return {
    taskId: 'task_1',
    round: 1,
    inputTokens: 10,
    outputTokens: 5,
    at: new Date(2026, 11, 11, 12, 0, 0).getTime(),
    ...patch,
  };
}

describe('usage 账目（SAC L2 · usage-ledger-node）', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  test('append：一天一个文件、一行一事件（原子行）、按 at 的本地日归档', () => {
    const dataDir = tempDir();
    roots.push(dataDir);
    const warns: string[] = [];
    const ledger = createUsageLedger({ dataDir, warn: (line) => warns.push(line) });
    ledger.append(event({ taskId: 'a' }));
    ledger.append(event({ taskId: 'b', cachedTokens: 3 }));
    // 第二天的事件归第二天的文件。
    ledger.append(event({ taskId: 'c', at: new Date(2026, 11, 12, 0, 0, 1).getTime() }));

    const dir = usageLedgerDir(dataDir);
    expect(fs.readdirSync(dir).sort()).toEqual(['2026-12-11.jsonl', '2026-12-12.jsonl']);
    const day1 = fs.readFileSync(usageDayFile(dataDir, '2026-12-11'), 'utf8');
    expect(day1.split('\n')).toHaveLength(3); // 两行事件 + 末尾换行产生的空串
    expect(JSON.parse(day1.split('\n')[0] as string).taskId).toBe('a');
    expect(JSON.parse(day1.split('\n')[1] as string)).toMatchObject({ taskId: 'b', cachedTokens: 3 });
    expect(fs.readFileSync(usageDayFile(dataDir, '2026-12-12'), 'utf8').split('\n')).toHaveLength(2);
    expect(warns).toEqual([]);
  });

  test('append 失败不抛、只 warn（落账失败不影响主路径）—— dataDir 是不可写的文件', () => {
    const dataDir = tempDir();
    roots.push(dataDir);
    // 把 usage 目录的位置先占成一个普通文件 ⇒ mkdirSync / appendFileSync 必失败。
    fs.writeFileSync(usageLedgerDir(dataDir), 'not a dir');
    const warns: string[] = [];
    const ledger = createUsageLedger({ dataDir, warn: (line) => warns.push(line) });
    expect(() => ledger.append(event({}))).not.toThrow();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('[usage-ledger] 落账失败');
  });

  test('readDay / readAll：坏行跳过、空行跳过、缺文件回空数组', () => {
    const dataDir = tempDir();
    roots.push(dataDir);
    const ledger = createUsageLedger({ dataDir });
    const good = event({ taskId: 'good' });
    const dir = usageLedgerDir(dataDir);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      usageDayFile(dataDir, '2026-12-11'),
      [
        JSON.stringify(good),
        '半截行 {"taskId":',
        'null',
        '',
        '{"taskId":"bad","round":"x","inputTokens":1,"outputTokens":1,"at":1}', // 必需字段类型不对 ⇒ 跳
      ].join('\n'),
      'utf8'
    );
    expect(ledger.readDay('2026-12-11')).toEqual([good]);
    expect(ledger.readDay('1999-01-01')).toEqual([]);
    expect(ledger.readAll()).toEqual([good]);
    // 目录都没有 ⇒ readAll 空、不抛。
    const emptyDir = tempDir();
    roots.push(emptyDir);
    expect(createUsageLedger({ dataDir: emptyDir }).readAll()).toEqual([]);
  });

  test('summarize：复用 core 聚合；date 给了只聚那天，没给聚全量', () => {
    const dataDir = tempDir();
    roots.push(dataDir);
    const ledger = createUsageLedger({ dataDir });
    ledger.append(event({ taskId: 'a', inputTokens: 10, cachedTokens: 30, outputTokens: 2 }));
    ledger.append(event({ taskId: 'b', inputTokens: 20, outputTokens: 3, at: new Date(2026, 11, 12, 1, 0, 0).getTime() }));

    const all = ledger.summarize({ byModel: false });
    expect(all.count).toBe(2);
    expect(all.totalInput).toBe(30);
    expect(all.totalCached).toBe(30);
    expect(all.totalOutput).toBe(5);

    const onlyDay2 = ledger.summarize({ date: '2026-12-12' });
    expect(onlyDay2.count).toBe(1);
    expect(onlyDay2.totalInput).toBe(20);

    const byPool = ledger.summarize({ byPool: true, date: '2026-12-11' });
    // 事件没带 pool ⇒ 聚进占位键（不丢数，也不编造池名）。
    expect(byPool.groups).toHaveLength(1);
    expect(byPool.groups[0]).toMatchObject({ kind: 'pool', key: '(unknown)', count: 1 });
  });

  test('summarize 的 byPool：事件带了 pool 就有占位键之外的组', () => {
    const dataDir = tempDir();
    roots.push(dataDir);
    const ledger = createUsageLedger({ dataDir });
    ledger.append(event({ taskId: 'a', pool: 'mini', inputTokens: 1, outputTokens: 1 }));
    const summary = ledger.summarize({ byPool: true });
    expect(summary.groups).toHaveLength(1);
    expect(summary.groups[0]).toMatchObject({ kind: 'pool', key: 'mini', count: 1 });
  });
});
