/**
 * 文件职责：任务与 worker 的**硬条件**匹配（调度代码化 A0）—— 档位够不够、模态缺不缺。纯函数、零 IO。
 * 输入：一条能力记录、任务族、任务难度、任务需要的模态。
 * 输出：`DifficultyFit`（够不够 + 是否必须过评审）、模态缺口清单。
 * 禁止事项：
 *   1. 打分 —— 这里只回答「够不够得着」（可领与否的布尔条件）；谁更合适是泵的加权得分，不在本文件；
 *   2. 把 unknown 档当可领中等 / 难任务 —— 未知档只能领简单任务，且必须过评审（DESIGN.md §4.1）；
 *   3. 在 `modalityGap` 里判通道通不通 —— 它报的是「具不具备」；此刻可不可用另算
 *      （`isModalityAvailable`，通道状态由泵给）。
 *
 * 可领的完整条件见 DESIGN.md §5.3（档位 / 模态 / 标签 / 跨模型评审 / 空位与池 / 互斥）：
 *   本文件只落其中两条纯数据的（档位、模态具备），其余各条归各自的切片。
 */

import { hasModality, type ModalityHolder } from './modality';
import { tierCovers } from './tier';
import type { CapabilityRecord, CompetenceTier, Modality, TaskDifficulty, TaskFamily } from './types';

/** 档位够不够得着的结论。 */
export interface DifficultyFit {
  /** 档位够不够：简单谁都能领；中等要 medium 或 hard；难只要 hard。 */
  readonly ok: boolean;
  /** worker 在这个任务族上的档位（回显，泵排「档位刚好够」时用）。 */
  readonly tier: CompetenceTier;
  /**
   * 是否必须过评审：unknown 档领到的任何活都要过评审（没评测过的模型不许无人复核地交付）。
   * 已知档（simple / medium / hard）是否评审由评审策略另定，这里是 false。
   */
  readonly requireReview: boolean;
}

/**
 * worker 在某个任务族上，够不够得着某个难度的任务。
 * 档位缺席（记录里没有这个族）按 unknown 处理 —— 不猜。
 */
export function canTakeDifficulty(
  record: Readonly<Pick<CapabilityRecord, 'competence'>>,
  family: TaskFamily,
  difficulty: TaskDifficulty
): DifficultyFit {
  const tier: CompetenceTier = record.competence?.[family] ?? 'unknown';
  return {
    ok: tierCovers(tier, difficulty),
    tier,
    requireReview: tier === 'unknown',
  };
}

/**
 * 模态缺口：任务需要、但 worker 不具备的模态（按调用方给的顺序，已去重）。
 * 空清单 = 模态这一条满足。它只看「具不具备」—— 通道此刻通不通另算。
 */
export function modalityGap(record: ModalityHolder, needs: readonly Modality[]): Modality[] {
  const gap: Modality[] = [];
  for (const modality of needs) {
    if (!hasModality(record, modality) && !gap.includes(modality)) gap.push(modality);
  }
  return gap;
}
