/**
 * 文件职责：**「需要你」收件箱读口的实现**（@since task_1796782912289_3，编组任务 mission_1796770596007_7 的 S3b-2 切片）
 *   —— 把 S3a 的只读 HTTP 读口（`GET /api/needs-you`）包成 HUD 组件吃的 `NeedsYouReadPort`。
 *   契约 `NeedsYouReadPort` / `NeedsYouInboxData` 在 HUD 一处（hud/panels/needs-you-catalog.ts），
 *   app 层只实现、不另写一份 —— 与相机视图态端口（camera-view-port.ts）同一纪律。
 *
 * 输入：可选的 service HTTP 基址 + 可注入的 fetch（测试替身）。
 * 输出：`NeedsYouReadPort` —— `read(instanceId)` 回一份收件箱快照，读不到就 reject（原因进 message）。
 * 禁止事项：
 *   1. **只读** —— 只有 GET；不提供任何写口（处理待办走既有命令口 / MCP）；
 *   2. 缓存 / 重试 —— 每次读都是当下的一份快照，失败了由组件画「读不到」，不在这里补救；
 *   3. 把失败变成空收件箱 —— 没读到就说没读到，不拿「没有事等你」冒充；
 *   4. 逐条校验条目与数据源的字段 —— 这里只拦「整段形状不对」（组件读不到的字段自己按「读不到」画）。
 *
 * 抛错口径（与 task-board-client 同一套信封语义，文案供组件原样画成「读不到：<原因>」）：
 *   网络异常            ⇒ 读取「需要你」收件箱失败（<原因>）
 *   响应不是 JSON       ⇒ 读取「需要你」收件箱失败（HTTP <状态码>，响应不是 JSON）
 *   非 2xx / 非成功信封 ⇒ 信封里的 error；没有 ⇒ 读取「需要你」收件箱失败（HTTP <状态码>）
 *   data 缺失           ⇒ 读取「需要你」收件箱返回了空数据
 *   整段形状不对        ⇒ 返回的数据形状不对
 */

import type {
  NeedsYouInboxData,
  NeedsYouReadPort,
} from '../../hud/panels/needs-you-catalog';
import { DEFAULT_SESSION_HISTORY_BASE_URL } from '../services/session-history/session-history';

export interface NeedsYouPortOptions {
  /** service 的 HTTP 基址（末尾斜杠可有可无）；缺省 = 本机 gateway。 */
  readonly baseUrl?: string;
  /** fetch 替身（测试用）；缺省 = 全局 fetch。 */
  readonly fetchImpl?: typeof fetch;
}

/** 报错文案的主语（与其它 service 客户端同一句式）。 */
const LABEL = '读取「需要你」收件箱';

/** 整段形状不对时的说法（与 HUD 组件画 shape error 的那一句逐字相同；用例钉住两处不漂移）。 */
const SHAPE_ERROR_MESSAGE = '返回的数据形状不对';

interface ApiBody {
  readonly success?: unknown;
  readonly error?: unknown;
  readonly data?: unknown;
}

/** 原因的人读形式：Error 取 message，其余 String。 */
function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 是不是一个「对象」：null 与数组都不算（counts / sources 是键值表，数组不算）。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 最小形状校验：是一个对象；items 是数组；counts / sources 是对象。
 * why 只查这三样：组件（needs-you-catalog 的 shapeOk）还会按自己的口径再查一遍，
 *   这里只负责把「根本不是收件箱」的东西挡在端口外 —— 两处各写一套完整校验必然漂移。
 */
function shapeOk(data: unknown): data is NeedsYouInboxData {
  return isRecord(data) && Array.isArray(data.items) && isRecord(data.counts) && isRecord(data.sources);
}

/** 建「需要你」收件箱读口：`GET <baseUrl>/api/needs-you?instance_id=<副本 id>`，只读、不缓存、不重试。 */
export function createNeedsYouPort(options: NeedsYouPortOptions = {}): NeedsYouReadPort {
  const baseUrl = (options.baseUrl ?? DEFAULT_SESSION_HISTORY_BASE_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));

  return {
    async read(instanceId: string): Promise<NeedsYouInboxData> {
      // 模板串 + encodeURIComponent（而不是 URL.searchParams）：空格编成 %20 而不是 +，URL 逐字可预期。
      const url = `${baseUrl}/api/needs-you?instance_id=${encodeURIComponent(instanceId)}`;
      let response: Response;
      try {
        response = await fetchImpl(url, { method: 'GET' });
      } catch (error) {
        throw new Error(`${LABEL}失败（${describe(error)}）`);
      }

      let raw: unknown;
      try {
        raw = await response.json();
      } catch {
        throw new Error(`${LABEL}失败（HTTP ${response.status}，响应不是 JSON）`);
      }
      // 信封不是对象（null / 数组 / 标量）：按「什么都没说」处理 —— 走下面的非成功 / 空数据分支。
      const body: ApiBody = isRecord(raw) ? (raw as ApiBody) : {};

      if (!response.ok || body.success === false) {
        const error = typeof body.error === 'string' ? body.error : '';
        throw new Error(error !== '' ? error : `${LABEL}失败（HTTP ${response.status}）`);
      }
      const data = body.data;
      if (data === undefined) throw new Error(`${LABEL}返回了空数据`);
      if (!shapeOk(data)) throw new Error(SHAPE_ERROR_MESSAGE);
      return data;
    },
  };
}
