/**
 * 文件职责：项目级上下文文件（context.md）**纯逻辑**的单测 —— 行格式、上限、校验、压缩归一、归档块。
 * 输入：纯函数（context-file.ts，零 IO）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 在这里碰 fs —— 落盘另有单测（persistence/context-file-node.test.ts）；
 *   2. 只测"不抛" —— 每一类拒绝都要断言**具体错误码**（模型据此决定下一步）。
 */

import {
  CONTEXT_FILE_COMPACT_HINT_CODE_POINTS,
  CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS,
  CONTEXT_FILE_LIMIT_CODE_POINTS,
  ContextFileError,
  buildAppendedContent,
  buildHistoryBlock,
  contextFileLength,
  contextFileSnapshot,
  formatContextLine,
  formatContextTimestamp,
  isValidContextFileInstanceId,
  normalizeCompactedContent,
  validateContextSource,
  validateContextText,
  type ContextFileEntry,
} from '../services/context-file';

/** 固定时刻：2026-12-07T22:42Z（分钟精度）。 */
const AT = Date.UTC(2026, 11, 7, 22, 42);
const ENTRY: ContextFileEntry = { text: '下一轮从 X 接', source: 'autopilot', at: AT };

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

describe('项目级上下文文件 · 纯逻辑', () => {
  it('时间戳按 UTC 分钟精度截断', () => {
    expect(formatContextTimestamp(0)).toBe('1970-01-01T00:00Z');
    expect(formatContextTimestamp(AT)).toBe('2026-12-07T22:42Z');
  });

  it('行格式是 `- <UTC 分钟> [<source>] <text>`', () => {
    expect(formatContextLine(ENTRY)).toBe('- 2026-12-07T22:42Z [autopilot] 下一轮从 X 接');
  });

  it('追加文本：trim 后非空、单行、≤ 400 码点', () => {
    expect(validateContextText('  有用  ')).toBe('有用');
    expectCode(() => validateContextText(''), 'blank');
    expectCode(() => validateContextText('   '), 'blank');
    expectCode(() => validateContextText('\t'), 'blank');
    expectCode(() => validateContextText('a\nb'), 'multiline');
    expectCode(() => validateContextText('a\rb'), 'multiline');
    expectCode(() => validateContextText('a\u2028b'), 'multiline');
    expectCode(() => validateContextText('a\u2029b'), 'multiline');
    // 码点口径：😀 算 1 个码点（不是 2 个 UTF-16 单元）。
    expect(validateContextText('😀'.repeat(CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS))).toBe(
      '😀'.repeat(CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS)
    );
    expectCode(
      () => validateContextText('😀'.repeat(CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS + 1)),
      'entry_too_long'
    );
  });

  it('来源标记：1–32 位小写字母 / 数字 / _ . : -，以字母或数字开头', () => {
    expect(validateContextSource('autopilot')).toBe('autopilot');
    expect(validateContextSource('xunji.v2:cron')).toBe('xunji.v2:cron');
    expectCode(() => validateContextSource(''), 'invalid_source');
    expectCode(() => validateContextSource('Auto'), 'invalid_source');
    expectCode(() => validateContextSource('-bad'), 'invalid_source');
    expectCode(() => validateContextSource('a b'), 'invalid_source');
    expectCode(() => validateContextSource('a'.repeat(33)), 'invalid_source');
  });

  it('实例 id 必须能当目录名（防路径穿越）', () => {
    expect(isValidContextFileInstanceId('wsp_sandbox')).toBe(true);
    expect(isValidContextFileInstanceId('Proj-1')).toBe(true);
    expect(isValidContextFileInstanceId('')).toBe(false);
    expect(isValidContextFileInstanceId('../evil')).toBe(false);
    expect(isValidContextFileInstanceId('a/b')).toBe(false);
    expect(isValidContextFileInstanceId('.hidden')).toBe(false);
    expect(isValidContextFileInstanceId('a'.repeat(65))).toBe(false);
  });

  it('追加：空文件得到「行 + 换行」，旧文缺尾换行时先补一个', () => {
    const line = formatContextLine(ENTRY);
    expect(buildAppendedContent('', ENTRY)).toBe(`${line}\n`);
    expect(buildAppendedContent('abc', ENTRY)).toBe(`abc\n${line}\n`);
  });

  it('追加：全文恰好到上限通过，超一个码点即拒绝', () => {
    const lineLength = contextFileLength(formatContextLine(ENTRY)) + 1; // 行 + 尾换行
    const current = 'x'.repeat(CONTEXT_FILE_LIMIT_CODE_POINTS - lineLength - 1);
    const next = buildAppendedContent(current, ENTRY);
    expect(contextFileLength(next)).toBe(CONTEXT_FILE_LIMIT_CODE_POINTS);
    // 多一个 emoji（1 个码点）就撞墙。
    expectCode(
      () => buildAppendedContent(`${current}😀`, ENTRY),
      'capacity_exceeded'
    );
  });

  it('压缩正文：换行归一、去行尾空白、去首尾空行、单个换行收尾', () => {
    expect(normalizeCompactedContent('a  \r\nb  \r\n')).toBe('a\nb\n');
    expect(normalizeCompactedContent('\n\na\nb\n\n')).toBe('a\nb\n');
    expect(normalizeCompactedContent('只有一行')).toBe('只有一行\n');
  });

  it('压缩正文：空 / 超上限一律拒绝', () => {
    expectCode(() => normalizeCompactedContent(''), 'invalid_content');
    expectCode(() => normalizeCompactedContent('\n\n'), 'invalid_content');
    expectCode(
      () => normalizeCompactedContent('x'.repeat(CONTEXT_FILE_LIMIT_CODE_POINTS + 1)),
      'invalid_content'
    );
  });

  it('归档块：以压缩标题开头，旧文以换行收尾', () => {
    const block = buildHistoryBlock('第一行\n第二行\n', ENTRY);
    expect(block.startsWith('\n## 压缩于 2026-12-07T22:42Z（来源 autopilot）\n\n')).toBe(true);
    expect(block.endsWith('第一行\n第二行\n')).toBe(true);
    expect(block).toContain('第一行');
    expect(block).toContain('第二行');
  });

  it('长度按码点算，快照只数非空行', () => {
    expect(contextFileLength('😀')).toBe(1);
    const snapshot = contextFileSnapshot('wsp_sandbox', 'a\n\nb\n', 123, true);
    expect(snapshot.length).toBe(5);
    expect(snapshot.limit).toBe(CONTEXT_FILE_LIMIT_CODE_POINTS);
    expect(snapshot.remaining).toBe(CONTEXT_FILE_LIMIT_CODE_POINTS - 5);
    expect(snapshot.lineCount).toBe(2);
    expect(snapshot.exists).toBe(true);
    expect(snapshot.updatedAt).toBe(123);
  });

  it('压缩提醒阈值：不足 200 码点就该提醒压缩', () => {
    expect(CONTEXT_FILE_COMPACT_HINT_CODE_POINTS).toBe(200);
  });
});
