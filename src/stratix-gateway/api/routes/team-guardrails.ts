/**
 * 文件职责：一句话建队**护栏合同的读回口** —— 从**世界态**（core store 的 missions）里
 *   把随队落下的那份护栏合同（在制品上限 / 验收命令 / 写范围）读回。
 *
 * ============ 为什么要有这个读口 ============
 *   护栏合同在**确认建队**时随编组任务的 brief 落进世界态（也随 world-snapshot.json 落盘），
 *   但落进去的是**一行带标记的 JSON**（brief 的字段是自由文本，没有结构化扩展位）。
 *   ⇒ 需要一个读口把它**读回结构化**的合同形状：
 *   · 单条：`GET /api/team-guardrails/:missionId`；
 *   · 列表：`GET /api/team-guardrails`（本实例里所有带护栏合同的编组任务）。
 *
 * ============ 读回的是「世界态」而不是「内存里的预览」============
 *   预览只在网关进程内存里活着（进程一重启就失效）；世界态里的编组任务不是。
 *   ⇒ 这个读口在网关重启后照样读得到合同（读的是世界态快照恢复回来的 mission）。
 *
 * 禁止事项：
 *   1. **不在这里改状态** —— 纯只读投影；
 *   2. **读不到就编一份默认合同** —— 读不回就 404 / 列表里不出现（如实说没读到）；
 *   3. **自己维护一份合同副本** —— 合同形状与解析只有一份（team-guardrail-contract）。
 */

import { Router, type Request, type Response } from 'express';

import {
  parseTeamGuardrailBlock,
  type TeamGuardrailContract,
} from '../../../app/services/team-guardrail-contract';
import type { MissionView } from '../../../core/types';

/** 读口依赖：世界态的编组任务读面（由组合根注入 core store 的现读口）。 */
export interface TeamGuardrailReadOptions {
  /** 读世界态里的编组任务（现读，不缓存）。 */
  readonly getMissions: () => readonly MissionView[];
}

/** 一条读回结果（合同 + 它挂在哪条编组任务上）。 */
export interface TeamGuardrailReadEntry {
  readonly missionId: string;
  readonly missionTitle: string;
  readonly missionPhase: string;
  readonly instanceId: string | null;
  readonly contract: TeamGuardrailContract;
}

/** 任务 id 的形状（与既有 mission id 口径一致；不合法直接 400，不查）。 */
const MISSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** 从世界态里把带护栏合同的编组任务挑出来（逐条解析；读不回的那条不出现）。 */
function collectEntries(missions: readonly MissionView[]): readonly TeamGuardrailReadEntry[] {
  const entries: TeamGuardrailReadEntry[] = [];
  for (const mission of missions) {
    const brief = mission.brief;
    if (!brief) continue;
    const contract = parseTeamGuardrailBlock(brief.constraints);
    if (!contract) continue;
    entries.push({
      missionId: mission.id,
      missionTitle: mission.title,
      missionPhase: mission.phase,
      instanceId: mission.instanceId ?? null,
      contract,
    });
  }
  return entries;
}

export function createTeamGuardrailRoutes(options: TeamGuardrailReadOptions): Router {
  const router = Router();

  // GET /api/team-guardrails —— 列表（世界态里所有带护栏合同的编组任务）。
  router.get('/', (_req: Request, res: Response): void => {
    let entries: readonly TeamGuardrailReadEntry[];
    try {
      entries = collectEntries(options.getMissions());
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
        code: 'internal-error',
      });
      return;
    }
    res.json({ success: true, data: { total: entries.length, entries } });
  });

  // GET /api/team-guardrails/:missionId —— 单条读回。
  router.get('/:missionId', (req: Request, res: Response): void => {
    const missionId = String(req.params.missionId ?? '');
    if (!MISSION_ID_PATTERN.test(missionId)) {
      res.status(400).json({ success: false, error: 'bad mission id', code: 'bad-request' });
      return;
    }
    let entry: TeamGuardrailReadEntry | undefined;
    try {
      entry = collectEntries(options.getMissions()).find((item) => item.missionId === missionId);
    } catch (error) {
      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
        code: 'internal-error',
      });
      return;
    }
    if (!entry) {
      // 404 与「这条编组任务没有护栏合同」是同一件事的两种可能 ——
      //   分不开就分不开（不编造「任务不存在」或「合同缺失」当事实），一句话说清两种可能。
      res.status(404).json({
        success: false,
        error: '这条编组任务没有护栏合同（或任务不在本进程的世界态里）',
        code: 'team_guardrails_not_found',
        hint: '护栏合同随一句话建队确认时写进编组任务的 brief —— 请确认 mission id 来自建队回执',
      });
      return;
    }
    res.json({ success: true, data: entry });
  });

  return router;
}
