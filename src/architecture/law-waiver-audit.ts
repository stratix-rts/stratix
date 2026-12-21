/**
 * 文件职责：**架构铁律豁免账本的账实核对**（@since task_1797822442958_5）。
 *
 *   账本（src/architecture/law-waivers.ts）里的每条豁免都对应一条**真实违规**；
 *   扫描器（law-scanner.ts）跑出来的违规清单用来核对这件事。三档结论：
 *
 *     · live         —— 扫描器仍扫到对应违规 ⇒ 豁免仍然需要（账实相符）。
 *     · stale        —— 扫描器**已覆盖**该路径却没扫到对应违规 ⇒ 违规真的消失了
 *                       ⇒ 过期豁免 ⇒ 门禁要求从账本里删掉这条（棘轮：只许变少不许变多）。
 *     · unverifiable —— 扫描器**没覆盖**该路径（本检出没有这棵树：dev 回退物化面
 *                       缺席 / 路径是软链被跳过）⇒ **判不了**违规是否消失
 *                       ⇒ 不记为过期豁免（不误判 stale），但也不假装它还活着。
 *
 *   why 单列「判不了」这一档（事故形态 @since task_1797822442958_5）：
 *     任务工作区里 dev 回退物化面（src/hud 等）是**软链**，扫描器按「只扫普通文件/目录」
 *     的口径跳过软链 ⇒ 该路径上的违规一条都扫不到 ⇒ 账本里那条豁免看起来「对应违规已消失」
 *     ⇒ 门禁假红（真实违规一直都在，只是被软链挡住了）。
 *     修法不是「关掉过期判定」（那会放走真过期），而是**把「没覆盖」与「已覆盖但没违规」
 *     分开判**：只有后者才判 stale。
 *
 *   禁止事项：
 *     1. 把「判不了」当成「还活着」—— 它只是「本检出判不了」，报告里照实说；
 *     2. 在这里改产品代码 —— 本模块只核对账实；
 *     3. 悄悄放宽 stale 判定 —— 已覆盖路径上的真过期照样判 stale。
 */

import * as path from 'path';

import { allFindings, type ScanReport } from './law-scanner';
import { LAW_WAIVERS, type LawWaiver } from './law-waivers';

/** 一条豁免的账实结论。 */
export type LawWaiverVerdict =
  /** 扫描器仍扫到对应违规（豁免仍然需要）。 */
  | 'live'
  /** 已覆盖该路径但没有对应违规（真过期，门禁要求删条）。 */
  | 'stale'
  /** 本检出没覆盖该路径（判不了，不记为过期）。 */
  | 'unverifiable';

/** 一条豁免的核对结果。 */
export interface LawWaiverAuditEntry {
  readonly waiver: LawWaiver;
  readonly verdict: LawWaiverVerdict;
  /** 人话原因（留痕用）。 */
  readonly detail: string;
}

/** 豁免键：铁律 + 文件 + 符号（与扫描器 finding 三段精确对齐）。 */
export function waiverKey(lawId: string, file: string, symbol: string): string {
  return `${lawId}|${file}|${symbol}`;
}

/**
 * 本轮扫描**是否覆盖**了某条豁免所在的路径。
 *
 * 口径：**按该豁免所属铁律自己的覆盖面**回答（不同铁律扫描面不同 ——
 *   LAW-5 从 src/ 往下走、跳过软链物化面；LAW-1 直接进 src/hud 会跟着软链走）。
 * 文件本身被扫到 ⇒ 覆盖；文件所在的目录被走到 ⇒ 覆盖（文件可能已被删掉 ⇒ 真过期）。
 * 两者都不成立 ⇒ 本检出没有这棵树（未物化 / 软链被跳过）⇒ 判不了。
 */
export function isWaiverAreaCovered(report: ScanReport, lawId: string, file: string): boolean {
  const result = report.results.find((item) => item.lawId === lawId);
  if (!result) return false;
  if (result.coveredFiles.includes(file)) return true;
  return result.coveredDirs.includes(path.posix.dirname(file));
}

/**
 * 核对豁免账本与扫描结果的账实。
 *
 * @param report 扫描器的一轮报告（带覆盖面信息）。
 * @param waivers 豁免账本（缺省 = 仓内账本）。
 */
export function auditLawWaivers(
  report: ScanReport,
  waivers: readonly LawWaiver[] = LAW_WAIVERS,
): readonly LawWaiverAuditEntry[] {
  const live = new Set(allFindings(report).map((f) => waiverKey(f.lawId, f.file, f.symbol)));
  return waivers.map((waiver) => {
    const key = waiverKey(waiver.lawId, waiver.file, waiver.symbol);
    if (live.has(key)) {
      return {
        waiver,
        verdict: 'live' as const,
        detail: '扫描器仍扫到对应违规 ⇒ 豁免仍需要。',
      };
    }
    if (!isWaiverAreaCovered(report, waiver.lawId, waiver.file)) {
      return {
        waiver,
        verdict: 'unverifiable' as const,
        detail:
          `本检出未覆盖 ${path.posix.dirname(waiver.file)}（未物化 / 软链被跳过）`
          + ' ⇒ 判不了对应违规是否已消失 ⇒ 不记为过期豁免。',
      };
    }
    return {
      waiver,
      verdict: 'stale' as const,
      detail: '扫描器已覆盖该路径但没有对应违规 ⇒ 过期豁免，请从账本里删除该条。',
    };
  });
}
