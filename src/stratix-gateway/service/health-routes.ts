import { Router } from 'express';

import type { AdapterEndpointHealthSnapshot } from '../../app/services/cli-transport/dsh-endpoint';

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
  /**
   * **适配器端点配置态取值器**（@since task_1798214428791_27；可选取值器，构造处一次性捕获 ——
   * 与 version / commit 同一模式，不进请求热路径）。
   *
   * 缺席 ⇒ 响应**不带** `adapters` 键（按缺席如实呈现，不编数）；在场 ⇒ 原样透传
   * （含 `undefined` ⇒ `adapters` 为空对象，同样不编数）。载荷只出现 ok / invalid
   * 与稳定原因码 —— 密钥、环境变量值、原始 JSON、原始错误文案零回显。
   */
  readonly adapters?: () => AdapterEndpointHealthSnapshot | undefined;
}

export function createHealthRoutes(options: HealthRoutesOptions): Router {
  const router = Router();
  // 构造处一次性捕获（O(1) 热路径承诺）：之后取值器换绑也不影响本路由的投影。
  const adapters = options.adapters;

  router.get('/api/health', (_req, res) => {
    const adaptersSnapshot = adapters?.();
    const payload: Record<string, unknown> = {
      status: 'ok',
      booted: options.isBooted(),
      version: options.version?.() ?? 'unknown',
      commit: options.commit?.() ?? null,
      timestamp: Date.now(),
    };
    if (adapters) {
      payload.adapters = adaptersSnapshot ?? {};
    }
    res.status(200).json(payload);
  });

  return router;
}
