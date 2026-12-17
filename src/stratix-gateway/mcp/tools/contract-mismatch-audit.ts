/**
 * 文件职责：**派单合同一致性豁免**的审计留痕 —— append-only 的 jsonl 台账。
 *
 * why 要落盘（而不只打日志）：显式豁免放行（`allowContractMismatch=true`）是
 *   「明知合同自相矛盾仍然派单」的决定 —— 事后要能核对「谁、何时、豁免了哪几条越界路径」。
 *   console.warn 会被日志轮转冲掉，回执只留在当次调用方手里 ⇒ 落盘台账才是证据链。
 *
 * 落点：`<dataDir>/contract-mismatch-audit.jsonl`（与 delivery-merges-audit.jsonl /
 *   escalations-audit.jsonl 同一层：网关数据根下的 append-only 账本）。
 *
 * 形状：一行一份 JSON（键名即线格式，snake_case 与既有台账一致）。
 * 滚动：500 行（超限丢最旧）—— 与既有台账同一纪律。
 *
 * 写入失败**不**把已受理的派单打成失败：台账写不进去时，如实打一行
 *   console.warn（留痕降级为日志），回执里的豁免记录照旧带全（谁/何时/哪些路径）。
 */

import { promises as fs } from 'fs';
import path from 'path';

/** 台账文件名（落在网关数据根下）。 */
export const CONTRACT_MISMATCH_AUDIT_FILE_NAME = 'contract-mismatch-audit.jsonl';

/** 台账滚动上限（行）。 */
export const CONTRACT_MISMATCH_AUDIT_MAX_LINES = 500;

/**
 * 一行豁免记录（谁、何时、哪些越界路径）。
 *
 * `actor` = 谁放行的（driver 标识）；`origin` = 走哪条通道派单（mcp / agent / script）。
 */
export interface ContractMismatchExemptionAuditLine {
  readonly kind: 'contract_mismatch_exemption';
  /** 何时（epoch 毫秒）。 */
  readonly at: number;
  /** 谁（放行方的 driver 标识）。 */
  readonly actor: string;
  /** 派单通道（origin）。 */
  readonly origin: string;
  /** 关联任务号；派单尚未建单时为 null。 */
  readonly taskId: string | null;
  /** 豁免放行的越界引用路径。 */
  readonly paths: readonly string[];
  /** 命中它的验收命令原文。 */
  readonly commands: readonly string[];
  /** 合同面生效的 allowedPaths（命不中的那把尺子）。 */
  readonly allowedPaths: readonly string[];
}

/**
 * 追加一行豁免记录（append-only；超上限滚动丢最旧）。
 *
 * why 自己实现而不复用 orchestration.ts 的私有口：那个口在本文件之外、且行类型是
 *   闭集 —— 抄一份同纪律的独立实现，比把网关工具层的私有函数翻成公共 API 便宜。
 */
export async function appendContractMismatchExemptionAudit(
  dataDir: string,
  line: ContractMismatchExemptionAuditLine,
): Promise<void> {
  const target = path.join(dataDir, CONTRACT_MISMATCH_AUDIT_FILE_NAME);
  let existing = '';
  try {
    existing = await fs.readFile(target, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const lines = existing.split('\n').filter((item) => item.trim().length > 0);
  const next = [...lines, JSON.stringify(line)];
  const kept = next.length > CONTRACT_MISMATCH_AUDIT_MAX_LINES
    ? next.slice(next.length - CONTRACT_MISMATCH_AUDIT_MAX_LINES)
    : next;
  if (kept.length === lines.length + 1) {
    // 没触发滚动：纯追加一行（常态路径 O(1) 写，不整档重写）。
    await fs.appendFile(target, `${JSON.stringify(line)}\n`, { encoding: 'utf8', flag: 'a' });
    return;
  }
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, `${kept.join('\n')}\n`, { encoding: 'utf8' });
}
