/**
 * 文件职责：需求门账本的 Node 落盘 —— <dataDir>/requirement-gates.jsonl，一行一条事件（登记 / 裁定，只追加）。
 * 输入：dataDir 与纯逻辑（requirement-gate.ts）。
 * 输出：RequirementGateLedger 的生产实现（启动时全量读回折叠成现状；之后只追加）。
 * 禁止事项：
 *   1. 改写 / 截断账本 —— 只追加；整个文件读不了必须抛 RequirementGateReadError（不吞成「没有需求门」）；
 *   2. 让写失败打断记账 —— append 失败不向外抛，内存状态照常更新，原因留在 lastWriteError()；
 *   3. 在这里做裁决 —— 解析与裁决全在 requirement-gate.ts。
 *
 * @since mission_1796617749310_16 R1
 */

import fs from 'fs';
import path from 'path';

import {
  RequirementGateReadError,
  createRequirementGateLedger,
  parseRequirementGateText,
  type RequirementGateLedger,
} from '../requirement-gate';

export const REQUIREMENT_GATE_FILE_NAME = 'requirement-gates.jsonl';

export interface NodeRequirementGateLedgerOptions {
  readonly dataDir: string;
  readonly now?: () => number;
  /** 写失败时的告警口（缺省 console.warn）；单测注入收集。 */
  readonly warn?: (message: string) => void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createNodeRequirementGateLedger(options: NodeRequirementGateLedgerOptions): RequirementGateLedger {
  const now = options.now ?? ((): number => Date.now());
  const warn = options.warn ?? ((message: string): void => {
    console.warn(`[requirement-gate] ${message}`);
  });
  const filePath = path.join(options.dataDir, REQUIREMENT_GATE_FILE_NAME);

  let text: string;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      // 文件不存在 = 还没有任何需求门（这是事实，不是错误）。
      text = '';
    } else {
      throw new RequirementGateReadError(`读需求门账本失败（${filePath}）：${describe(error)}`);
    }
  }
  const parsed = parseRequirementGateText(text);

  return createRequirementGateLedger({
    now,
    initialEvents: parsed.events,
    append: (line: string): void => {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.appendFileSync(filePath, line, { encoding: 'utf8', flag: 'a' });
      } catch (error) {
        warn(`写需求门账本失败（${filePath}）：${describe(error)}`);
        throw error;
      }
    },
  });
}
