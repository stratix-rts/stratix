/**
 * 文件职责：**候选演示任务的列举口** —— 把任务看板的批量视图读口（done / failed）
 *   翻成演示候选（真实历史终态任务）。
 * 输入：DemoCandidateSource（任务看板读口的**结构形状**，HUD 侧自定义；app 侧实现同构）。
 * 输出：DemoCandidateLister —— () => Promise<readonly DemoScenarioCandidate[]>。
 * 禁止事项：
 *   1. import app —— 铁律：hud 只认识端口形状，不认识 HTTP 实现；
 *   2. 造数据 —— 读不到就返回空数组（不编 task id、不造历史）；
 *   3. 无界拉取 —— 候选只看**最近若干条**（见 DEMO_CANDIDATE_HISTORY_LIMIT 的实测口径）。
 *
 * ============ 为什么必须走「历史」读口 ============
 *   WorldState.tasks 只是**在办队列**（开机时里面一条终态任务都没有）⇒
 *   演示要演「跑完过的真实任务」，历史在任务看板的批量视图读口（GET /api/tasks?view=done|failed）。
 *
 * ============ 为什么 limit 是 5 而不是 20 ============
 *   真机实测（service 7724，2026-12-16）：done 视图单条结果信封 ≈ 35KB
 *   （含改动清单 / 验证记录 / 交付物），limit=5 ≈ 290KB、limit=20 ≈ 1.4MB；
 *   两个视图各读一次 ⇒ limit=20 时一轮候选刷新就是 **2.8MB** 的 JSON 灌进浏览器。
 *   批量视图按「最近活动」排序 ⇒ 取最近 5 条足够挑出「最近一条真实终态任务」。
 *
 * @since task_1797434528762_10（R2：真机读取链 + 候选预取守卫）。
 */

import type { TaskStatus } from '../../../core/types';

import type { DemoCandidateLister } from './demo-registry';
import type { DemoScenarioCandidate } from './demo-scenario';
import { isTerminalDemoStatus } from './demo-task-replay';

/** 候选历史窗口：只看最近这么多条终态任务（payload 有界，实测口径见文件头）。 */
export const DEMO_CANDIDATE_HISTORY_LIMIT = 5;

/**
 * 任务看板批量视图里的一条结果信封（**结构子集** —— 只取候选挑选用得到的字段）。
 * why 自己声明而不是 import app 的 TaskResultEnvelope：hud 只认识形状（铁律：hud 不 import app）。
 */
export interface DemoCandidateEnvelope {
  readonly taskId: string;
  readonly status: TaskStatus;
  readonly characterId: string;
  readonly instanceId: string | null;
  readonly endedAt?: number | null;
  readonly startedAt?: number | null;
  readonly createdAt?: number | null;
}

/** 任务看板批量视图读口的一页（结构子集）。 */
export interface DemoCandidateSourcePage {
  readonly tasks: readonly DemoCandidateEnvelope[];
  readonly nextCursor?: string | null;
}

/** 任务看板批量视图读口（结构子集；app 侧的 TaskBoardReadPort 同构可传）。 */
export interface DemoCandidateSource {
  list(
    view: 'active' | 'done' | 'failed',
    cursor?: string,
    limit?: number,
  ): Promise<DemoCandidateSourcePage>;
}

/**
 * 把一条结果信封翻成候选。
 * why 终态过滤放在这里：批量视图是服务端投影，语义可能变宽（混入在办任务）⇒
 *   演示只演终态（回放在办任务 = 干扰在办任务，DEMO-MODE.md §3）。
 */
function toCandidate(envelope: DemoCandidateEnvelope): DemoScenarioCandidate | null {
  if (!envelope.taskId) return null;
  if (!isTerminalDemoStatus(envelope.status)) return null;
  return {
    taskId: envelope.taskId,
    status: envelope.status,
    characterId: envelope.characterId,
    instanceId: envelope.instanceId ?? null,
    finishedAt: envelope.endedAt ?? envelope.startedAt ?? envelope.createdAt ?? 0,
  };
}

/**
 * 构造候选列举口：读 done / failed 两个批量视图，合成一份候选清单。
 *
 * why 两个视图都要读：done 视图给「已完成」，failed 视图给「异常阻断 / 已取消」——
 *   演示优先演成功路径，但**没有成功任务时**失败任务也是真实的可回放历史。
 *
 * why 单个视图读失败不拖垮整体：另一路还能给候选（读不到就少一路，如实反映真实情况）。
 */
export function createDemoCandidateLister(
  source: DemoCandidateSource | null,
): DemoCandidateLister {
  return async (): Promise<readonly DemoScenarioCandidate[]> => {
    if (!source) return [];
    const pages = await Promise.all([
      source.list('done', undefined, DEMO_CANDIDATE_HISTORY_LIMIT).catch(() => null),
      source.list('failed', undefined, DEMO_CANDIDATE_HISTORY_LIMIT).catch(() => null),
    ]);
    const candidates: DemoScenarioCandidate[] = [];
    for (const page of pages) {
      for (const envelope of page?.tasks ?? []) {
        const candidate = toCandidate(envelope);
        if (candidate) candidates.push(candidate);
      }
    }
    return candidates;
  };
}
