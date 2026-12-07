/**
 * 文件职责：缺口账本的 Node 落盘 —— <dataDir>/gap-ledger.jsonl，一行一条被拒事件（只追加）。
 * 输入：dataDir 与纯逻辑（gap-ledger.ts）。
 * 输出：GapLedger 的生产实现（record 只追加；summary 全量读回并聚合）。
 * 禁止事项：
 *   1. 改写 / 截断账本 —— 只追加；读口发现坏行必须抛 GapLedgerReadError（不吞成「没有缺口」）；
 *   2. 让写失败打断被拒调用的回执 —— record 不抛错，失败如实返回并留在 last_write_error 里给副驾摘要看；
 *   3. 记正文 —— 进账本之前必须先过 sanitizeGapRejection。
 */

import fs from 'fs';
import path from 'path';

import {
  GapLedgerReadError,
  aggregateGapEvents,
  parseGapLedgerText,
  sanitizeGapRejection,
  serializeGapEvent,
  type GapEvent,
  type GapLedger,
  type GapLedgerFileFacts,
  type GapLedgerSummary,
  type GapRejectionInput,
  type GapRecordResult,
  type GapSummaryOptions,
} from '../gap-ledger';

export const GAP_LEDGER_FILE_NAME = 'gap-ledger.jsonl';

export interface NodeGapLedgerOptions {
  readonly dataDir: string;
  readonly now?: () => number;
  /** 写失败时的告警口（缺省 console.warn）；单测注入收集。 */
  readonly warn?: (message: string) => void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createNodeGapLedger(options: NodeGapLedgerOptions): GapLedger {
  const now = options.now ?? ((): number => Date.now());
  const warn = options.warn ?? ((message: string): void => {
    console.warn(`[gap-ledger] ${message}`);
  });
  const filePath = path.join(options.dataDir, GAP_LEDGER_FILE_NAME);
  let lastWriteError: string | null = null;

  const readAll = (): { readonly events: readonly GapEvent[]; readonly file: GapLedgerFileFacts } => {
    let text: string;
    try {
      text = fs.readFileSync(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { events: [], file: { events: 0, bytes: 0, truncated_tail: false } };
      }
      throw new GapLedgerReadError(`读缺口账本失败（${filePath}）：${describe(error)}`, 0);
    }
    const parsed = parseGapLedgerText(text);
    return {
      events: parsed.events,
      file: { events: parsed.events.length, bytes: Buffer.byteLength(text, 'utf8'), truncated_tail: parsed.truncatedTail },
    };
  };

  return {
    record(input: GapRejectionInput): GapRecordResult {
      const event = sanitizeGapRejection({ ...input, at: input.at ?? now() });
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.appendFileSync(filePath, serializeGapEvent(event), { encoding: 'utf8', flag: 'a' });
        lastWriteError = null;
        return { ok: true, error: null };
      } catch (error) {
        lastWriteError = `写缺口账本失败（${filePath}）：${describe(error)}`;
        warn(lastWriteError);
        return { ok: false, error: lastWriteError };
      }
    },
    summary(summaryOptions: GapSummaryOptions = {}): GapLedgerSummary {
      const { events, file } = readAll();
      return {
        ...aggregateGapEvents(events, { ...summaryOptions, now: summaryOptions.now ?? now(), file }),
        last_write_error: lastWriteError,
      };
    },
  };
}
