import { Router } from 'express';

/**
 * 活体健康路由（/api/health）的选项。
 *
 * version / commit 是**运行身份字段的只读注入口**（与 /health 发布核实健康检查同源）：
 *   - version = 本进程 package.json 的 version 字段（缺席 ⇒ 'unknown'，不编数）；
 *   - commit  = git HEAD（40 位小写十六进制；STRATIX_GIT_COMMIT 显式覆盖，读不到 ⇒ null）。
 * 两个取值器在**构造处**完成一次性捕获（见 index.ts 的 captureRuntimePackageVersion /
 * captureRuntimeIdentity），不进请求热路径 —— 活体探针的 O(1) 承诺不因字段增多而破。
 * 两个注入口都缺席（路由被别处复用）时响应仍带字段，按 unknown / null 如实呈现。
 */
export interface HealthRoutesOptions {
  readonly isBooted: () => boolean;
  /** 本进程 package.json 的 version 字段；缺席 ⇒ 响应回 'unknown'。 */
  readonly version?: () => string;
  /** git HEAD（40 位小写十六进制）；缺席 ⇒ 响应回 null。 */
  readonly commit?: () => string | null;
}

export function createHealthRoutes(options: HealthRoutesOptions): Router {
  const router = Router();

  router.get('/api/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      booted: options.isBooted(),
      version: options.version?.() ?? 'unknown',
      commit: options.commit?.() ?? null,
      timestamp: Date.now(),
    });
  });

  return router;
}
