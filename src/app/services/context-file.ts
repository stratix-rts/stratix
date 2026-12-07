/**
 * 文件职责：项目级上下文文件（context.md）的纯逻辑 —— 行格式、上限、校验、压缩归档块的拼接。
 * 输入：实例 id、要追加的一条结论（文本 + 来源 + 时间）、压缩后的新正文。
 * 输出：格式化后的行 / 校验结果 / 归档块。读写文件在 persistence/context-file-node.ts。
 * 禁止事项：
 *   1. 在这里碰 fs —— 落盘只在 *-node.ts；
 *   2. 调模型做自动摘要 —— 压缩由调用方（agent）读完自己压，这里只管形状与上限；
 *   3. 把任务级检查点塞进来 —— 编组任务检查点（stratix_mission_checkpoint）是任务级、随任务走；
 *      本文件是项目级、跨任务跨会话。
 *   4. 与 project-context.ts（.stratix 项目契约块，注入派单 prompt）混为一谈 —— 那是只读的契约快照，
 *      这里是 agent 自己读写的短结论文件。
 */

/** 全文上限（码点）。 */
export const CONTEXT_FILE_LIMIT_CODE_POINTS = 2000;
/** 单条追加的上限（码点）。 */
export const CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS = 400;
/** 来源标记：1–32 位小写字母 / 数字 / `_` `.` `:` `-`，以字母或数字开头。 */
export const CONTEXT_FILE_SOURCE_PATTERN = /^[a-z0-9][a-z0-9_.:-]{0,31}$/;
/** 实例 id 可当目录名的形状（防路径穿越）。 */
const INSTANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** 剩余不足这个数就提醒压缩。 */
export const CONTEXT_FILE_COMPACT_HINT_CODE_POINTS = 200;

export type ContextFileErrorCode =
  | 'invalid_instance' // 实例 id 不能当目录名
  | 'invalid_source' // 来源标记不合法
  | 'blank' // 空行 / 纯空白
  | 'multiline' // 追加的条目只能是一行
  | 'entry_too_long' // 单条超过 400 码点
  | 'capacity_exceeded' // 追加后会超过 2000 码点上限
  | 'invalid_content' // 压缩正文不合法
  | 'nothing_to_compact' // 文件是空的，没东西可压
  | 'not_smaller' // 压缩后的正文不比现在的短
  | 'io'; // 读 / 写失败（带原因，不吞）

export class ContextFileError extends Error {
  readonly code: ContextFileErrorCode;

  constructor(code: ContextFileErrorCode, message: string) {
    super(message);
    this.name = 'ContextFileError';
    this.code = code;
  }
}

export interface ContextFileEntry {
  /** 一条结论（追加：单行；压缩：新正文，可多行）。 */
  readonly text: string;
  /** 来源标记：谁写的（autopilot / copilot / 角色名…）。 */
  readonly source: string;
  /** 写入时间（epoch 毫秒）。 */
  readonly at: number;
}

export interface ContextFileSnapshot {
  readonly instanceId: string;
  /** 文件全文（文件不存在 = 空串）。 */
  readonly content: string;
  /** 全文码点数。 */
  readonly length: number;
  /** 上限（码点）。 */
  readonly limit: number;
  /** 还能写多少（码点）。 */
  readonly remaining: number;
  /** 非空行数。 */
  readonly lineCount: number;
  /** 文件是否存在。 */
  readonly exists: boolean;
  /** 最后一次写入时间（epoch 毫秒；文件不存在 = null）。 */
  readonly updatedAt: number | null;
}

export interface ContextFileStore {
  /** 读全文；读失败抛 ContextFileError('io')，绝不吞成空结果。 */
  read(instanceId: string): ContextFileSnapshot;
  /** 追加一行；会超上限 / 空行 / 多行一律拒绝并抛 ContextFileError，文件不变。 */
  append(instanceId: string, entry: ContextFileEntry): ContextFileSnapshot;
  /** 压缩：用调用方给的更短正文替换全文，旧文归档；文件不变除非全部校验通过。 */
  compact(instanceId: string, entry: ContextFileEntry): ContextFileSnapshot;
}

/** 码点长度（不是 UTF-16 长度）。 */
export function contextFileLength(text: string): number {
  return [...text].length;
}

/** 时间戳：UTC、分钟精度（16 字符，如 2026-12-07T22:42Z）。 */
export function formatContextTimestamp(at: number): string {
  return `${new Date(at).toISOString().slice(0, 16)}Z`;
}

/** 行格式：`- <UTC 分钟> [<source>] <text>`。 */
export function formatContextLine(entry: ContextFileEntry): string {
  return `- ${formatContextTimestamp(entry.at)} [${entry.source}] ${entry.text}`;
}

export function isValidContextFileInstanceId(instanceId: string): boolean {
  return INSTANCE_ID_PATTERN.test(instanceId);
}

/** 追加条目的文本校验：单行、trim 后非空、≤ 400 码点；返回 trim 后的文本。 */
export function validateContextText(text: string): string {
  if (/[\r\n\u2028\u2029]/.test(text)) {
    throw new ContextFileError('multiline', '上下文条目只能是一行（不含换行）');
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    throw new ContextFileError('blank', '上下文条目不能是空行或纯空白');
  }
  if (contextFileLength(trimmed) > CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS) {
    throw new ContextFileError(
      'entry_too_long',
      `单条上下文最多 ${CONTEXT_FILE_ENTRY_LIMIT_CODE_POINTS} 码点（现 ${contextFileLength(trimmed)}）`
    );
  }
  return trimmed;
}

/** 来源标记校验。 */
export function validateContextSource(source: string): string {
  if (!CONTEXT_FILE_SOURCE_PATTERN.test(source)) {
    throw new ContextFileError(
      'invalid_source',
      '来源标记只能是 1–32 位小写字母 / 数字 / _ . : -，且以字母或数字开头'
    );
  }
  return source;
}

/** 追加后的全文（以单个换行收尾）；会超上限就抛 capacity_exceeded。 */
export function buildAppendedContent(current: string, entry: ContextFileEntry): string {
  const base = current.length === 0 || current.endsWith('\n') ? current : `${current}\n`;
  const next = `${base}${formatContextLine(entry)}\n`;
  if (contextFileLength(next) > CONTEXT_FILE_LIMIT_CODE_POINTS) {
    throw new ContextFileError(
      'capacity_exceeded',
      `追加后会到 ${contextFileLength(next)} 码点，超过上限 ${CONTEXT_FILE_LIMIT_CODE_POINTS}；先压缩再追加`
    );
  }
  return next;
}

/** 压缩正文归一：统一换行、去行尾空白、去首尾空行、单个换行收尾；空 / 超上限即拒。 */
export function normalizeCompactedContent(content: string): string {
  const lines = content
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  while (lines.length > 0 && lines[0] === '') lines.shift();
  const next = lines.length === 0 ? '' : `${lines.join('\n')}\n`;
  if (next.length === 0) {
    throw new ContextFileError('invalid_content', '压缩后的正文不能为空');
  }
  if (contextFileLength(next) > CONTEXT_FILE_LIMIT_CODE_POINTS) {
    throw new ContextFileError(
      'invalid_content',
      `压缩后的正文 ${contextFileLength(next)} 码点，超过上限 ${CONTEXT_FILE_LIMIT_CODE_POINTS}`
    );
  }
  return next;
}

/** 归档块：压缩时追加到 context-history.md 末尾（旧文一字不丢）。 */
export function buildHistoryBlock(previous: string, entry: ContextFileEntry): string {
  const body = previous.endsWith('\n') ? previous : `${previous}\n`;
  return `\n## 压缩于 ${formatContextTimestamp(entry.at)}（来源 ${entry.source}）\n\n${body}`;
}

export function contextFileSnapshot(
  instanceId: string,
  content: string,
  updatedAt: number | null,
  exists: boolean
): ContextFileSnapshot {
  const length = contextFileLength(content);
  return {
    instanceId,
    content,
    length,
    limit: CONTEXT_FILE_LIMIT_CODE_POINTS,
    remaining: CONTEXT_FILE_LIMIT_CODE_POINTS - length,
    lineCount: content.split('\n').filter((line) => line.trim().length > 0).length,
    exists,
    updatedAt,
  };
}
