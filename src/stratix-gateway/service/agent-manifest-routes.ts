/**
 * 文件职责：**Adapter Manifest 的只读 HTTP 投影**（task_217_03_01）——
 *   把 service 进程里那份 Adapter Manifest（七家内置，能力证据 + 本机事实）原样吐给客户端。
 *   角色屏的「Agent 能力表」消费的就是这一份。
 *
 * 输入：service 侧的探测句柄（ServiceAgentDetection；null = 本进程没起探测）。
 * 输出：一条 GET 路由 —— GET /api/agents/manifests ⇒ `{ manifests: [...] }`。
 *
 * 禁止事项：
 *   1. 在这里造 Manifest —— 事实源是 app/services/cli-transport/manifest.ts 的既有合同，
 *      本模块只做**投影**（不另造事实、不改证据状态）；
 *   2. 在这里跑 CLI / 探测 —— 探测由 service 进程启动时那一轮完成（booted.detection），
 *      路由**复用**那份句柄；重跑一次探测是慢操作，且会和健康监测抢 PATH；
 *   3. 把「没探测」说成「探测了但为空」—— 句柄缺席就 503 + 结构化 unavailable，
 *      **不返回空数组冒充已探测**（空数组会被角色屏读成「七家都测了、一条事实都没有」）；
 *   4. 探测认证 / 读任何秘密 —— auth 恒为 Manifest 里的既有状态（unknown/blocked），
 *      本模块不升级证据状态、不落任何凭据；
 *   5. 改 MCP 工具面 —— 本模块是 HTTP 只读面，不碰 MCP 注册表。
 *
 * why 单独成文件（而不是塞进 api/routes/）：那些路由的数据面是**库**，
 *   本路由的数据面是**内存里的探测句柄**；混在一起会让人误以为它也走存储件读口。
 *
 * @since task_217_03_01。
 */

import { Router, type Request, type Response } from 'express';

import type { ServiceAgentDetection } from './agent-detection';

/** 路由在本前缀下的路径（挂载点 = /api/agents ⇒ 全路径 /api/agents/manifests）。 */
export const AGENT_MANIFESTS_ROUTE_PATH = '/manifests';

/** 探测缺席时的结构化 unavailable（503）。 */
export interface AgentManifestUnavailable {
  readonly error: 'agent_detection_unavailable';
  readonly reason: 'detection_not_started';
  readonly message: string;
  /** 明确是 null —— 不是「测了但一条都没有」。 */
  readonly manifests: null;
}

/**
 * 造 Adapter Manifest 只读路由。
 *
 * @param detection service 侧探测句柄；null = 本进程未启用探测（boot 的 detectAgents=false）。
 */
export function createAgentManifestRoutes(detection: ServiceAgentDetection | null): Router {
  const router = Router();

  router.get(AGENT_MANIFESTS_ROUTE_PATH, (_req: Request, res: Response): void => {
    if (!detection) {
      // 如实说「没探测」，不说「探测了但空」：角色屏据此显示「未探测」而不是「七家全无能力」。
      const body: AgentManifestUnavailable = {
        error: 'agent_detection_unavailable',
        reason: 'detection_not_started',
        message: '本进程未启用本地 CLI agent 探测（detectAgents=false）—— 没有可投影的探测事实。',
        manifests: null,
      };
      res.status(503).json(body);
      return;
    }
    // 原样投影：证据状态完全来自既有 Manifest（HTTP 投影不升级 unknown → verified）。
    res.json({ manifests: detection.manifests });
  });

  return router;
}

export default createAgentManifestRoutes;
