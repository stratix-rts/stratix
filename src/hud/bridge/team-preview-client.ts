/**
 * 文件职责：一句话建队向导的 **HTTP 适配器**（后端三条 team-previews 端点）。
 *
 * ============ 层次说明（为什么这个文件在 bridge 而不是 app/services）============
 *   本仓的默认分层是「HUD 只认注入的端口，HTTP 客户端住在 app 层」
 *   （见 src/hud/screens/agent-manifest-port.ts 的分层说明）。
 *   本单的**写域**限定在 src/hud（后端与 app 层零改动）⇒ 客户端只能落在 HUD 的
 *   对外边界层 `src/hud/bridge/`（这一层本就是 HUD 与外部世界打交道的地方）。
 *   ⇒ 组件仍然只认 `TeamWizardPort`（见 components/team-wizard/team-wizard-port.ts），
 *     不认识 fetch、不认识 URL、不认识端口号 ——
 *     将来 app 层若接管，只要在组合根注入同一个端口的 app 实现，
 *     向导组件**一行都不用改**（这是把适配器收敛成端口的全部意义）。
 *
 * ============ 失败口径（诚实，不吞错）============
 *   · 网络失败 ⇒ TeamWizardRequestError('network-error', 真实原因)；
 *   · HTTP 失败 ⇒ 错误码取后端给的 code，message **原样**用后端的 error，
 *     suggestion **原样**用后端的 suggestion（不重写、不美化、不吞掉）；
 *   · 响应不是 JSON ⇒ 'invalid-response'（带 HTTP 状态码）。
 *   任何一条都**不降级成空预览 / 空结果** —— 空值会被屏画成「建了个空队」。
 *
 * ============ 基址口径 ============
 *   · 浏览器里同源（vite dev server 7523）⇒ 用**相对路径** `/api/...`
 *     （dev 由 vite proxy 转发到网关 7524；生产由网关自己发前端 ⇒ 同源）；
 *   · file:// 打开的产物（Electron 生产包）⇒ 同源不存在 ⇒ 回落到网关绝对地址。
 *   两条都由 `resolveTeamPreviewBaseUrl()` 一处判定，测试可注入。
 */

import {
  TeamWizardRequestError,
  type TeamWizardConfirmResult,
  type TeamWizardPort,
  type TeamWizardPreview,
} from '../components/team-wizard/team-wizard-port';

/** 网关默认端口（与 src/app/services/session-history/session-history.ts 的缺省口径同源）。 */
export const DEFAULT_GATEWAY_BASE_URL = 'http://127.0.0.1:7524';

export interface TeamPreviewClientOptions {
  /** 缺省按页面形态推导（见文件头）；测试可注入固定基址。 */
  readonly baseUrl?: string;
  /** 注入 fetch（测试用；缺省用全局 fetch）。 */
  readonly fetchImpl?: typeof fetch;
}

/**
 * 基址推导：同源走相对路径，file:// 走网关绝对地址。
 *
 * why 不写死 7524 相对路径：file:// 页面里 `/api/...` 会被解析成 file:///api/...（必坏）。
 * why 不一律写死绝对地址：dev 下页面在 7523、网关在 7524，写死绝对地址虽也能通，
 *   但绕开了 vite 已有的 proxy 口径（多一条路径 = 多一处漂移）。
 */
export function resolveTeamPreviewBaseUrl(location?: { protocol: string }): string {
  const proto = location?.protocol ?? (typeof globalThis !== 'undefined'
    ? (globalThis as { location?: { protocol?: string } }).location?.protocol ?? ''
    : '');
  return proto === 'file:' ? DEFAULT_GATEWAY_BASE_URL : '';
}

/** 后端错误体的形状（只取我们要的字段；其余忽略）。 */
interface ApiErrorBody {
  readonly success?: boolean;
  readonly error?: string;
  readonly code?: string;
  readonly suggestion?: string;
  /** 成功时的载荷（预览 / 确认回执）。 */
  readonly data?: unknown;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 把后端错误体变成结构化错误（message / suggestion 原样透出）。
 *
 * why 不用后端的 error 当 message 时再加工：兜底文案（「这句话同时认出了 2 类…」）
 *   是后端写给人看的原话，前端一改写就变成第二份事实源。
 */
function toRequestError(status: number, body: ApiErrorBody): TeamWizardRequestError {
  const message = typeof body.error === 'string' && body.error.length > 0
    ? body.error
    : `请求失败（HTTP ${status}）`;
  const suggestion = typeof body.suggestion === 'string' && body.suggestion.length > 0
    ? body.suggestion
    : null;
  const code = typeof body.code === 'string' && body.code.length > 0 ? body.code : 'http-error';
  return new TeamWizardRequestError(code, message, suggestion, status);
}

export function createTeamPreviewClient(options: TeamPreviewClientOptions = {}): TeamWizardPort {
  const baseUrl = (options.baseUrl ?? resolveTeamPreviewBaseUrl()).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  const request = async (
    url: string,
    label: string,
    init: RequestInit,
  ): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetchImpl(url, init);
    } catch (error) {
      throw new TeamWizardRequestError('network-error', `${label}失败（连不上后端：${describe(error)}）`);
    }
    let body: ApiErrorBody;
    try {
      body = await response.json() as ApiErrorBody;
    } catch {
      throw new TeamWizardRequestError(
        'invalid-response',
        `${label}失败（HTTP ${response.status}，响应不是 JSON）`,
        null,
        response.status,
      );
    }
    if (!response.ok || body.success === false) {
      throw toRequestError(response.status, body);
    }
    if (body.success !== true || body.data === undefined) {
      throw new TeamWizardRequestError(
        'invalid-response',
        `${label}失败（HTTP ${response.status}，响应里没有成功数据）`,
        null,
        response.status,
      );
    }
    return body.data;
  };

  const post = (url: string, label: string, payload: Record<string, unknown>): Promise<unknown> =>
    request(url, label, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });

  return {
    async preview(goal: string, instanceId: string): Promise<TeamWizardPreview> {
      return await post(`${baseUrl}/api/team-previews`, '生成团队预览', { goal, instanceId }) as TeamWizardPreview;
    },

    async confirm(
      previewId: string,
      input: { readonly instanceId: string; readonly driverId: string; readonly idempotencyKey: string },
    ): Promise<TeamWizardConfirmResult> {
      return await post(
        `${baseUrl}/api/team-previews/${encodeURIComponent(previewId)}/confirm`,
        '确认建队',
        {
          confirmed: true,
          instanceId: input.instanceId,
          driverId: input.driverId,
          idempotencyKey: input.idempotencyKey,
        },
      ) as TeamWizardConfirmResult;
    },

    async read(previewId: string): Promise<TeamWizardPreview> {
      return await request(
        `${baseUrl}/api/team-previews/${encodeURIComponent(previewId)}`,
        '读回团队预览',
        { method: 'GET' },
      ) as TeamWizardPreview;
    },
  };
}
