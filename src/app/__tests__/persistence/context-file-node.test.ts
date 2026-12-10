/**
 * 文件职责：项目级上下文文件（context.md）**Node 落盘**的单测 —— 路径、原子写、拒绝时文件不变、
 *   压缩归档、读失败不吞。
 * 输入：临时目录 + createNodeContextFileStore（真 fs，不打桩）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 fs —— 落盘语义（原子替换 / 归档 / ENOENT vs 其它错误）只能靠真文件验；
 *   2. 不断言"没抛" —— 每类拒绝都要断言 ContextFileError.code；
 *   3. 拒绝后不比对文件内容 —— "拒绝了但把文件改了"是最危险的一种错。
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { ContextFileError } from '../../services/context-file';
import { createNodeContextFileStore } from '../../services/persistence/context-file-node';

const INSTANCE = 'wsp_sandbox';
const AT = Date.UTC(2026, 11, 7, 22, 42);

/** 断言某次调用抛出指定错误码的 ContextFileError。 */
function expectCode(run: () => unknown, code: string): void {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(ContextFileError);
    expect((error as ContextFileError).code).toBe(code);
    return;
  }
  throw new Error(`期望抛出 ContextFileError('${code}')，但调用成功了`);
}

describe('项目级上下文文件 · Node 落盘', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-context-node-'));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('文件不存在时读回一个空快照（exists=false，不报错）', () => {
    const store = createNodeContextFileStore({ dataDir });
    const snapshot = store.read(INSTANCE);
    expect(snapshot.exists).toBe(false);
    expect(snapshot.content).toBe('');
    expect(snapshot.length).toBe(0);
    expect(snapshot.updatedAt).toBeNull();
    expect(snapshot.instanceId).toBe(INSTANCE);
  });

  it('追加两行后读回：每行以换行结尾、行首是 `- <UTC 分钟> [autopilot] `，路径是 <dataDir>/<instanceId>/context.md', () => {
    const store = createNodeContextFileStore({ dataDir });
    store.append(INSTANCE, { text: '第一条结论', source: 'autopilot', at: AT });
    const snapshot = store.append(INSTANCE, { text: '第二条结论', source: 'autopilot', at: AT });

    const lines = snapshot.content.split('\n').filter((line) => line.length > 0);
    expect(lines).toHaveLength(2);
    expect(snapshot.content.endsWith('\n')).toBe(true);
    for (const line of lines) {
      expect(line.startsWith('- 2026-12-07T22:42Z [autopilot] ')).toBe(true);
    }
    expect(snapshot.lineCount).toBe(2);
    expect(snapshot.exists).toBe(true);
    expect(fs.existsSync(path.join(dataDir, INSTANCE, 'context.md'))).toBe(true);
  });

  it('重启后仍在：同一个 dataDir 换一份 store 实例，读回同样的内容', () => {
    const first = createNodeContextFileStore({ dataDir });
    const written = first.append(INSTANCE, { text: '重启也还在', source: 'autopilot', at: AT });
    const second = createNodeContextFileStore({ dataDir });
    const reread = second.read(INSTANCE);
    expect(reread.content).toBe(written.content);
    expect(reread.length).toBe(written.length);
    expect(reread.lineCount).toBe(written.lineCount);
    expect(reread.exists).toBe(written.exists);
  });

  it('被拒的追加一个字都不改：空行 / 多行 / 超上限', () => {
    const store = createNodeContextFileStore({ dataDir });
    const file = path.join(dataDir, INSTANCE, 'context.md');

    store.append(INSTANCE, { text: '正常一行', source: 'autopilot', at: AT });
    const before = fs.readFileSync(file, 'utf8');

    expectCode(() => store.append(INSTANCE, { text: '   ', source: 'autopilot', at: AT }), 'blank');
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    expectCode(
      () => store.append(INSTANCE, { text: '两行\n两行', source: 'autopilot', at: AT }),
      'multiline'
    );
    expect(fs.readFileSync(file, 'utf8')).toBe(before);

    // 写到只剩不到一行空间，再追加即撞 2000 码点上限。
    const filler = 'x'.repeat(1980);
    fs.writeFileSync(file, `${filler}\n`, 'utf8');
    const nearLimit = fs.readFileSync(file, 'utf8');
    expectCode(
      () => store.append(INSTANCE, { text: '再来一条', source: 'autopilot', at: AT }),
      'capacity_exceeded'
    );
    expect(fs.readFileSync(file, 'utf8')).toBe(nearLimit);
  });

  it('压缩：正文换成新的，旧文归档进 context-history.md', () => {
    const store = createNodeContextFileStore({ dataDir });
    store.append(INSTANCE, { text: '旧的第一行', source: 'autopilot', at: AT });
    store.append(INSTANCE, { text: '旧的第二行', source: 'autopilot', at: AT });
    store.append(INSTANCE, { text: '旧的第三行', source: 'autopilot', at: AT });
    const before = store.read(INSTANCE).content;

    const snapshot = store.compact(INSTANCE, { text: '压短后的一行', source: 'autopilot', at: AT });
    expect(snapshot.content).toBe('压短后的一行\n');
    expect(snapshot.content.length).toBeLessThan(before.length);

    const history = fs.readFileSync(path.join(dataDir, INSTANCE, 'context-history.md'), 'utf8');
    expect(history).toContain('## 压缩于 2026-12-07T22:42Z（来源 autopilot）');
    expect(history).toContain('旧的第一行');
    expect(history).toContain('旧的第二行');
    expect(history).toContain('旧的第三行');
  });

  it('压缩不比现在短 → not_smaller，且 context.md 与归档文件都不变', () => {
    const store = createNodeContextFileStore({ dataDir });
    store.append(INSTANCE, { text: '旧的第一行', source: 'autopilot', at: AT });
    store.append(INSTANCE, { text: '旧的第二行', source: 'autopilot', at: AT });
    store.compact(INSTANCE, { text: '压短后的一行', source: 'autopilot', at: AT });

    const file = path.join(dataDir, INSTANCE, 'context.md');
    const historyFile = path.join(dataDir, INSTANCE, 'context-history.md');
    const beforeFile = fs.readFileSync(file, 'utf8');
    const beforeHistory = fs.readFileSync(historyFile, 'utf8');

    expectCode(
      () => store.compact(INSTANCE, { text: 'x'.repeat(200), source: 'autopilot', at: AT }),
      'not_smaller'
    );
    expect(fs.readFileSync(file, 'utf8')).toBe(beforeFile);
    expect(fs.readFileSync(historyFile, 'utf8')).toBe(beforeHistory);
  });

  it('文件为空时压缩 → nothing_to_compact', () => {
    const store = createNodeContextFileStore({ dataDir });
    expectCode(
      () => store.compact(INSTANCE, { text: '没什么可压的', source: 'autopilot', at: AT }),
      'nothing_to_compact'
    );
  });

  it('非法实例 id → invalid_instance，且 dataDir 里不多出任何东西', () => {
    const store = createNodeContextFileStore({ dataDir });
    expectCode(() => store.read('../evil'), 'invalid_instance');
    expectCode(() => store.read('a/b'), 'invalid_instance');
    expectCode(() => store.read(''), 'invalid_instance');
    expectCode(
      () => store.append('../evil', { text: 'x', source: 'autopilot', at: AT }),
      'invalid_instance'
    );
    expectCode(
      () => store.compact('a/b', { text: 'x', source: 'autopilot', at: AT }),
      'invalid_instance'
    );
    expect(fs.readdirSync(dataDir)).toEqual([]);
  });

  it('读失败不吞：实例目录被一个文件占住时读回 io（不是空文件）', () => {
    fs.writeFileSync(path.join(dataDir, INSTANCE), '我不是目录', 'utf8');
    const store = createNodeContextFileStore({ dataDir });
    expectCode(() => store.read(INSTANCE), 'io');
  });
});
