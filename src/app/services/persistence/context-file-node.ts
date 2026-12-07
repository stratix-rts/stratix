/**
 * 文件职责：项目级上下文文件的 Node 落盘 —— <dataDir>/<instanceId>/context.md，原子替换。
 * 输入：dataDir 与纯逻辑（context-file.ts）。
 * 输出：ContextFileStore 的生产实现。
 * 禁止事项：
 *   1. 吞掉读失败 —— 读不到就抛 io（由工具层报 internal_error），绝不回一个空文件假装「没有上下文」；
 *   2. 非原子写 —— 一律临时文件 + rename（照 backend-preferences-node.ts 的 writeState）；
 *   3. 让实例 id 拼出 dataDir 之外的路径 —— 形状校验在拼路径之前。
 */

import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';

import {
  buildAppendedContent,
  buildHistoryBlock,
  isValidContextFileInstanceId,
  normalizeCompactedContent,
  contextFileLength,
  contextFileSnapshot,
  validateContextSource,
  validateContextText,
  ContextFileError,
  type ContextFileEntry,
  type ContextFileStore,
} from '../context-file';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readText(filePath: string): { readonly content: string; readonly updatedAt: number | null } {
  try {
    return {
      content: fs.readFileSync(filePath, 'utf8'),
      updatedAt: fs.statSync(filePath).mtimeMs,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { content: '', updatedAt: null };
    }
    throw new ContextFileError('io', `读上下文文件失败（${filePath}）：${describe(error)}`);
  }
}

function writeTextAtomically(filePath: string, content: string): void {
  const temporary = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(temporary, content, { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporary, filePath);
  } catch (error) {
    throw new ContextFileError('io', `写上下文文件失败（${filePath}）：${describe(error)}`);
  } finally {
    try {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    } catch {
      // 清理临时文件失败不影响结果（rename 成功时它已不存在）。
    }
  }
}

export interface NodeContextFileStoreOptions {
  readonly dataDir: string;
}

export function createNodeContextFileStore(options: NodeContextFileStoreOptions): ContextFileStore {
  const directoryOf = (instanceId: string): string => {
    if (!isValidContextFileInstanceId(instanceId)) {
      throw new ContextFileError(
        'invalid_instance',
        `实例 id「${instanceId}」不能当目录名（只允许字母 / 数字 / _ / -，1–64 位，以字母或数字开头）`
      );
    }
    return path.join(options.dataDir, instanceId);
  };
  const contextPath = (instanceId: string): string => path.join(directoryOf(instanceId), 'context.md');

  return {
    read(instanceId) {
      const filePath = contextPath(instanceId);
      const { content, updatedAt } = readText(filePath);
      return contextFileSnapshot(instanceId, content, updatedAt, updatedAt !== null);
    },
    append(instanceId, input) {
      const filePath = contextPath(instanceId);
      const entry: ContextFileEntry = {
        text: validateContextText(input.text),
        source: validateContextSource(input.source),
        at: input.at,
      };
      const { content } = readText(filePath);
      const next = buildAppendedContent(content, entry);
      writeTextAtomically(filePath, next);
      return contextFileSnapshot(instanceId, next, entry.at, true);
    },
    compact(instanceId, input) {
      const filePath = contextPath(instanceId);
      validateContextSource(input.source);
      const { content } = readText(filePath);
      if (content.length === 0) {
        throw new ContextFileError('nothing_to_compact', '上下文文件是空的，没有可压缩的内容');
      }
      const next = normalizeCompactedContent(input.text);
      if (contextFileLength(next) >= contextFileLength(content)) {
        throw new ContextFileError(
          'not_smaller',
          `压缩后的正文（${contextFileLength(next)} 码点）不比现在的（${contextFileLength(content)}）短`
        );
      }
      const historyPath = path.join(directoryOf(instanceId), 'context-history.md');
      try {
        fs.mkdirSync(path.dirname(historyPath), { recursive: true });
        fs.appendFileSync(historyPath, buildHistoryBlock(content, input), {
          encoding: 'utf8',
          flag: 'a',
        });
      } catch (error) {
        throw new ContextFileError('io', `写上下文归档失败（${historyPath}）：${describe(error)}`);
      }
      writeTextAtomically(filePath, next);
      return contextFileSnapshot(instanceId, next, input.at, true);
    },
  };
}
