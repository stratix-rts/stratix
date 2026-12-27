/**
 * 已受理的增量授权账读口（@since task_1798292085197_5 · 结算管线缺陷一修面）。
 *
 * why 单独一份读口（而不是直接读登记处那份合同快照）：
 *   补授权受理时把增量写进 `task-artifacts/<taskId>/path-authorizations.jsonl`
 *   （append-only 审计账；与派生写范围台账 `derived-scope.jsonl` 同目录、同族语义 ——
 *   「谁在什么时候因为哪条依据放行了哪条路径」）。那份账是**受理事实**的单一出处；
 *   登记处 `task-workspaces/registry.json` 里那份合同快照是**派单合同**的投影，
 *   两者可能不同步。
 *
 *   实证（task_1798285067365_129 · mission_1798291092021_169）：
 *   审计账里明明有 `docs/MCP-SPEC.md` 的补授权受理记录（墙钟续期也照落），
 *   结算生成的合同快照 `delivery.json` 的 allowedPaths 却只有更早那笔
 *   （`src/stratix-gateway/api/routes/tasks.ts`）⇒ 交付核对判 write_scope_violation
 *   ⇒ 一单全绿的交付被判死 ⇒ 编组任务连坐 cancelled。
 *
 * 口径纪律（三条，写在这里是为了下一个人别把它改松）：
 *   ① **只加不减**：合并只往 `allowedPaths` 追加「账上已受理的增量」，合同其余键
 *      （forbiddenPaths / 验收命令 / 空白豁免登记 / 预置目录登记）逐字不动 ——
 *      门禁严格度零放宽（既有的 `normalizeTaskDeliveryContract` 会洗掉豁免登记键，
 *      所以这里**不**走那条归一，改成只拼 allowedPaths 的最小增量合并）；
 *   ② **forbidden 仍优先**：被 `forbiddenPaths` 盖住的路径即便在账里，判定时照旧判越界
 *      （`auditTaskWriteScope` 的 forbidden 优先级一字不动）；
 *   ③ **判不出 ≠ 判没了**：账读不到 / 行坏 ⇒ 当作「没有这笔授权」继续（门禁照旧判死），
 *      绝不因为读不出就放宽门禁。
 */

import { promises as fs } from 'fs';
import path from 'path';

import { normalizeRepoRelativePath } from '@stratix-rts/task-engine';

import type { TaskDeliveryContract } from '../../core/types';

/** 一笔已受理的补授权（只取裁决要用到的两样：受理时刻 + 增量路径）。 */
export interface AcceptedPathAuthorizationEntry {
  /** 受理时刻（epoch ms；账里没写则 0 —— 不参与判定，只作留痕）。 */
  readonly at: number;
  /** 这一笔真正新增的写范围路径（已归一：去尾斜杠的 repo-relative 前缀）。 */
  readonly addedPaths: readonly string[];
}

/** 一条任务账的读出结果。 */
export interface AcceptedPathAuthorizationLedger {
  /** 逐笔已受理的授权（按账内顺序）。 */
  readonly entries: readonly AcceptedPathAuthorizationEntry[];
  /** 全部增量的并集（保序去重）—— 合并进合同的就是这一份。 */
  readonly addedPaths: readonly string[];
  /** 读不懂 / 不像授权行的行数（留痕用；不阻断门禁）。 */
  readonly skippedLines: number;
}

/** 补授权审计账的落点（与组合根写账那一处同路径约定）。 */
export function pathAuthorizationLedgerPath(dataDir: string, taskId: string): string {
  return path.join(dataDir, 'task-artifacts', taskId, 'path-authorizations.jsonl');
}

/**
 * 读一条任务的补授权账 ⇒ 已受理的增量路径并集。
 *
 * 读不到（没有账 / 读失败）⇒ 空（门禁照旧判死，不放宽）。
 * 坏行（JSON 坏 / 形状不像授权行）⇒ 跳过并计数（**不**当授权、**不**放宽）。
 */
export async function readAcceptedPathAuthorizations(options: {
  readonly dataDir: string;
  readonly taskId: string;
  readonly logger?: (line: string) => void;
}): Promise<AcceptedPathAuthorizationLedger> {
  const filePath = pathAuthorizationLedgerPath(options.dataDir, options.taskId);
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      options.logger?.(
        `[task-path-authorization] 补授权账读不出来，按「没有增量授权」继续（${options.taskId}）：${describe(error)}`,
      );
    }
    return { entries: [], addedPaths: [], skippedLines: 0 };
  }

  const entries: AcceptedPathAuthorizationEntry[] = [];
  const addedPaths: string[] = [];
  let skippedLines = 0;
  for (const line of raw.split('\n')) {
    const text = line.trim();
    if (text.length === 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      skippedLines += 1;
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      skippedLines += 1;
      continue;
    }
    const record = parsed as Record<string, unknown>;
    // 墙钟延长行（kind: 'timeout_extension'）与补授权同文件，但不是授权行 ⇒ 跳过（不计入坏行）。
    if (record.kind === 'timeout_extension') continue;
    if (record.taskId !== undefined && record.taskId !== options.taskId) {
      skippedLines += 1;
      continue;
    }
    if (!Array.isArray(record.addedPaths)) {
      skippedLines += 1;
      continue;
    }
    const paths: string[] = [];
    for (const candidate of record.addedPaths) {
      if (typeof candidate !== 'string') {
        skippedLines += 1;
        continue;
      }
      try {
        const normalized = normalizeRepoRelativePath(candidate);
        if (!addedPaths.includes(normalized)) addedPaths.push(normalized);
        if (!paths.includes(normalized)) paths.push(normalized);
      } catch {
        // 形状非法的路径（绝对路径 / .. / 通配符等）⇒ 不当授权（门禁照旧判死）。
        skippedLines += 1;
      }
    }
    entries.push({
      at: typeof record.at === 'number' ? record.at : 0,
      addedPaths: paths,
    });
  }
  if (skippedLines > 0) {
    options.logger?.(
      `[task-path-authorization] 补授权账有 ${skippedLines} 行读不懂（${options.taskId}）：按「没有增量授权」继续`,
    );
  }
  return { entries, addedPaths, skippedLines };
}

/**
 * 把已受理的增量并进合同的 allowedPaths（**最小增量合并**）。
 *
 * why 不走 `normalizeTaskDeliveryContract`：那条归一会把「空白豁免登记」
 * （`whitespaceExemptPaths`）等条件键洗掉 —— 用它合并等于顺手改门禁语义。
 * 这里只拼 allowedPaths，合同其余键原样带过。
 */
export function mergeAcceptedAllowedPaths(
  contract: TaskDeliveryContract,
  addedPaths: readonly string[],
): TaskDeliveryContract {
  if (addedPaths.length === 0) return contract;
  const allowedPaths = [...contract.allowedPaths];
  for (const candidate of addedPaths) {
    if (!allowedPaths.includes(candidate)) allowedPaths.push(candidate);
  }
  if (allowedPaths.length === contract.allowedPaths.length) return contract;
  return { ...contract, allowedPaths };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
