/**
 * 文件职责：**service 侧任务快照的客户端**（前后端分离 A4 收尾 / task_158；读半边 @since task_159_01）——
 *   渲染层把「这条任务快照」交给 service 进程落（character_tasks 表），并从同一台 service
 *   读回该角色的任务列表与按角色×状态聚合的统计。
 *
 * why 需要它：与对话消息 / 经验事件同因（A3 退役了 Electron main 的 game:saveTask 写通道，
 *   却只补了读 API）⇒ 渲染层每条任务相位快照都在 electron.log 报一次
 *   「No handler registered for 'game:saveTask'」，任务历史一条不落。
 *
 * ============ 读半边为什么也归 service（@since task_159_01）============
 *   task_158 把**写**迁到了 service，读还留在 Electron main 的 IPC 通道（game:loadTasks /
 *   game:taskStats）—— 而 Electron main 直连**它自己**打开的 SQLite。
 *   ⇒ 写落 A 库、读出 B 库 = 两份真相（写进去的任务读不回来）。
 *   本单把读也切到 service 的只读 API（/api/storage/tasks/:characterId、/api/storage/task-stats）：
 *   写进去的那条，读回来就是那条（单一真相源）。
 *
 * ============ 本地直连模式的回退（铁律 7：旧路径保留可用）============
 *   旧读路径（Electron main 的 game:loadTasks / game:taskStats 通道）**保留**：
 *   本地直连模式下 service 可能压根没起（纯前端开发）—— 未要求副本过滤时，读任务历史仍走
 *   旧 IPC 通道，行为与本单之前一致。旧 game:loadTasks 不支持 instanceId 过滤；要求按副本
 *   读取时如实失败，不能把跨副本数据当作当前副本结果。远程模式**不回退**：壳是纯视图客户端，
 *   读 service 之外的地方 = 读一份陈旧副本（两份真相）。
 *
 * 输入：service 的 HTTP 基址（组合根给）+ fetch 实现。
 * 输出：TaskRecordApi（task-record.ts 的端口 —— 与 preload 的旧 IPC 面同形，换注入件即接管）。
 * 禁止事项：
 *   1. import electron / 主进程模块 —— 本文件进渲染 bundle；
 *   2. 自己判形状 —— 坏形状交给 service 的守卫（同一口径）；
 *   3. 假装写成功 —— service 不可达 / 拒收 ⇒ 如实回 ok=false；
 *   4. 缓存 / 预聚合 —— 每一行都现读（库里没有就是没有）。
 *
 * @since v3.x（task_158 / service-split A4 收尾）。
 *   v3.x（task_159_01 / B 轨收尾）追加：读半边 + 组合端口（service 优先 + 旧路兜底）。
 */

import type { ProjectInstanceId, TaskTimelineEntry } from '../../../core/types';

import type { TaskRecordApi, TaskRecordWriter } from './task-record';
import type { PersistedTaskRecord, PersistedTaskStatRow } from './task-record-dao';

/** service 侧任务快照 API 的路径（与 gateway 的挂载点 /api/storage 对齐）。 */
export const SERVICE_TASKS_PATH = '/api/storage/tasks';
/** service 侧任务统计聚合 API 的路径（与 gateway 的挂载点 /api/storage 对齐）。 */
export const SERVICE_TASK_STATS_PATH = '/api/storage/task-stats';
/** service 侧任务时间线 API 的路径（task-214 契约增补④；与 gateway 的挂载点 /api/storage 对齐）。 */
export const SERVICE_TASK_TIMELINE_PATH = '/api/storage/task-timeline';

/**
 * service 的 HTTP 基址缺省值（本机 gateway 的 7524 端口 —— 与 session-history 的缺省口径同值）。
 * why 这里再写一份常量而不是 import 会话面板那份：persistence 层不该反向依赖会话面板模块
 *   （依赖方向不倒挂）；两处同值、各自可读（与 chat-service-client 同一纪律）。
 */
export const DEFAULT_SERVICE_BASE_URL = 'http://127.0.0.1:7524';

/** 造客户端的可选项。 */
export interface ServiceTaskClientOptions {
  /** service 的 HTTP 基址（缺省 = 本机 gateway 7524）。 */
  readonly baseUrl?: string;
  /** fetch 实现（单测注入假 fetch；缺省 = 全局 fetch）。 */
  readonly fetchImpl?: typeof fetch;
}

/** 读一次 JSON（坏 JSON 不炸 —— 返回 null，由调用方如实报失败）。 */
async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await response.text());
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 从响应里取一句人话错误（没有就说状态码 —— 不编造原因）。 */
function errorOf(payload: Record<string, unknown> | null, status: number): string {
  const message = payload?.error;
  if (typeof message === 'string' && message.length > 0) return message;
  return `http ${status}`;
}

/**
 * 造 service 侧任务快照客户端（写 + 读都经它 —— 写进哪张表，就从哪张表读）。
 *
 * @param options 基址 / fetch 实现（单测注入）。
 */
export function createServiceTaskClient(options: ServiceTaskClientOptions = {}): TaskRecordApi {
  const baseUrl = (options.baseUrl ?? DEFAULT_SERVICE_BASE_URL).replace(/\/+$/, '');
  const doFetch: typeof fetch = options.fetchImpl ?? ((...args) => fetch(...args));

  return {
    async saveTask(record: PersistedTaskRecord): Promise<{ ok: boolean; error?: string }> {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${SERVICE_TASKS_PATH}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id: record.id,
            characterId: record.characterId,
            prompt: record.prompt,
            status: record.status,
            output: record.output,
            createdAt: record.createdAt,
            startedAt: record.startedAt ?? null,
            endedAt: record.endedAt ?? null,
            artifacts: record.artifacts ?? null,
            ...(record.plan === undefined ? {} : { plan: record.plan }),
            // task-214 契约增补①/②：任务类型 / 批准时刻 / 取消时刻（白名单字段表 —— 漏一个 = 那一列永远写不进去）。
            ...(record.kind === undefined ? {} : { kind: record.kind }),
            ...(record.approvedAt === undefined ? {} : { approvedAt: record.approvedAt }),
            ...(record.cancelledAt === undefined ? {} : { cancelledAt: record.cancelledAt }),
            ...(record.pipelineId === undefined ? {} : { pipelineId: record.pipelineId }),
            ...(record.missionId === undefined ? {} : { missionId: record.missionId }),
            // 副本归属（@since task_161）：**白名单漏字段的教训** —— 载荷是手写字段表，
            //   少一个字段 = 那一列永远写不进去。instance_id 漏过一次 ⇒ 任务行永远落 NULL
            //   ⇒ 副本里派的任务落进沙盒池（读口按副本过滤时归属丢失，M2-10 的老账）。
            //   why 用「undefined / null 就不带该键」：缺省 = 未归属（DAO 写 NULL，
            //   COALESCE 保留旧归属），与 task-service.ts 的落库记录同一写法。
            ...(record.instanceId === undefined || record.instanceId === null
              ? {}
              : { instanceId: record.instanceId }),
          }),
        });
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      const payload = await readJson(response);
      if (!response.ok || payload?.success !== true) {
        return { ok: false, error: errorOf(payload, response.status) };
      }
      return { ok: true };
    },
    /**
     * 读某角色最近 limit 条任务（service 的只读 API）。
     *
     * why limit 走查询串：读 = GET（无请求体）—— 窗口参数与 chat 的 limit 同一手法。
     * why 缺省不传：service 侧缺省 20、上限 100（与 game:loadTasks 同口径）——
     *   客户端不必自己猜窗口，service 那边收紧一次就够（口径只有一份）。
     */
    async loadTasks(
      characterId: string,
      limit?: number,
      readOptions?: Parameters<TaskRecordApi['loadTasks']>[2]
    ): Promise<{ ok: boolean; tasks?: PersistedTaskRecord[]; error?: string }> {
      const query = new URLSearchParams();
      if (limit !== undefined) query.set('limit', String(limit));
      if (readOptions?.instanceId) query.set('instanceId', readOptions.instanceId);
      const search = query.toString();
      const url = `${baseUrl}${SERVICE_TASKS_PATH}/${encodeURIComponent(characterId)}${
        search === '' ? '' : `?${search}`
      }`;
      let response: Response;
      try {
        response = await doFetch(url, { method: 'GET' });
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      const payload = await readJson(response);
      if (!response.ok || payload?.success !== true) {
        return { ok: false, error: errorOf(payload, response.status) };
      }
      const data = payload.data as { tasks?: unknown } | undefined;
      const tasks = Array.isArray(data?.tasks) ? (data.tasks as PersistedTaskRecord[]) : [];
      return { ok: true, tasks };
    },
    /** 读按角色×状态聚合的任务统计（service 的只读 API；无入参）。 */
    async loadTaskStats(): Promise<{ ok: boolean; rows?: PersistedTaskStatRow[]; error?: string }> {
      let response: Response;
      try {
        response = await doFetch(`${baseUrl}${SERVICE_TASK_STATS_PATH}`, { method: 'GET' });
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      const payload = await readJson(response);
      if (!response.ok || payload?.success !== true) {
        return { ok: false, error: errorOf(payload, response.status) };
      }
      const data = payload.data as { rows?: unknown } | undefined;
      const rows = Array.isArray(data?.rows) ? (data.rows as PersistedTaskStatRow[]) : [];
      return { ok: true, rows };
    },
  };
}

/**
 * 造 service 侧任务快照**写**口（只写那一半）。
 *
 * why 保留这个窄工厂（@since task_159_01）：落库回调工厂（makeTaskRecordPersister）只声明它要的
 *   那一半（端口即契约）—— 组合根可以只拿写口，不必知道读口长什么样。
 */
export function createServiceTaskWriter(options: ServiceTaskClientOptions = {}): TaskRecordWriter {
  const client = createServiceTaskClient(options);
  return {
    saveTask: (record) => client.saveTask(record),
  };
}

/**
 * 造组合根用的任务记录端口（service 优先，旧读路径兜底）。
 *
 * 写：**只认 service** —— SQLite 由 service 独占写（铁律 6），渲染层没有第二条写路。
 * 读：service 优先；service 读不到时，**仅本地直连模式**允许回退旧 IPC 读通道
 *   （铁律 7：旧路径保留可用；远程模式不回退 —— 壳不许读 service 之外的地方）。
 *   旧 game:loadTasks 不支持副本过滤：本次读取要求 instanceId 时拒绝回退并如实失败。
 */
export interface TaskRecordPortOptions {
  /** service 侧端口（唯一真相源；缺省 = 没有 service ⇒ 写不进去）。 */
  readonly service?: TaskRecordApi | null;
  /** 旧读路径（Electron IPC；本地直连模式的回退）。 */
  readonly legacy?: TaskRecordApi | null;
  /** 允许旧读路径兜底（本地直连 = true；远程模式 = false）。 */
  readonly allowLegacyFallback?: boolean;
  /** 当前副本；每次任务读取取一次快照，缺省 / null / 空串保持全副本读取。 */
  readonly getInstanceId?: () => ProjectInstanceId | null | undefined;
  /** 日志口（回退与失败各记一行）。缺省 = console.warn。 */
  readonly logger?: (line: string) => void;
}

/**
 * 造任务记录端口（写 = service；读 = service 优先 + 可选旧路兜底）。
 *
 * @param options service / 旧路 / 是否允许兜底 / 日志口。
 * @returns 端口；service 与允许使用的旧路都没有时返回 null（该路未附着 —— 面板如实说「未附着」）。
 */
export function createTaskRecordPort(options: TaskRecordPortOptions): TaskRecordApi | null {
  const service = options.service ?? null;
  const legacy = options.legacy ?? null;
  const allowLegacy = options.allowLegacyFallback === true;
  const logger = options.logger ?? ((line: string): void => console.warn(line));
  if (!service && (!allowLegacy || !legacy)) return null;

  return {
    saveTask: async (record): Promise<{ ok: boolean; error?: string }> => {
      if (!service) {
        // 写侧没有第二条路：service 不在 = 写不进去（如实说清，不假装成功）。
        logger('[TaskRecord] 任务落库未接上：service 未附着（写侧只认 service —— 铁律 6）');
        return { ok: false, error: 'service not attached' };
      }
      return service.saveTask(record);
    },
    /**
     * 读某角色最近 limit 条任务（service 优先；本地直连模式的未过滤读取可回退旧 IPC）。
     *
     * why 回退只发生在**读**上：写侧只有 service 一条路（铁律 6）——
     *   读回退是「旧路径保留可用」（铁律 7），写回退等于第二个写者（两份真相）。
     *   旧 game:loadTasks 没有副本过滤能力；有 instanceId 时拒绝回退，避免返回跨副本数据。
     */
    loadTasks: async (characterId, limit) => {
      const instanceId = options.getInstanceId?.();
      if (service) {
        try {
          const result = options.getInstanceId
            ? await service.loadTasks(characterId, limit, {
                instanceId: instanceId ?? undefined,
              })
            : await service.loadTasks(characterId, limit);
          if (result.ok) return result;
          if (!allowLegacy || !legacy) return result;
          logger(
            `[TaskRecord] service 读失败，回退旧读路径（${characterId}）：${result.error ?? 'unknown'}`
          );
        } catch (error: unknown) {
          if (!allowLegacy || !legacy) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
          logger(
            `[TaskRecord] service 读异常，回退旧读路径（${characterId}）：${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
      if (!legacy) return { ok: false, error: 'no task source' };
      if (instanceId) {
        return {
          ok: false,
          error: `legacy IPC game:loadTasks does not support instanceId filtering（副本过滤）；refusing unscoped fallback for ${instanceId}`,
        };
      }
      return legacy.loadTasks(characterId, limit);
    },
    /** 读按角色×状态聚合的任务统计（service 优先；本地直连模式可回退旧 IPC 读通道）。 */
    loadTaskStats: async () => {
      if (service) {
        try {
          const result = await service.loadTaskStats();
          if (result.ok) return result;
          if (!allowLegacy || !legacy) return result;
          logger(`[TaskRecord] service 读失败，回退旧读路径（task-stats）：${result.error ?? 'unknown'}`);
        } catch (error: unknown) {
          if (!allowLegacy || !legacy) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) };
          }
          logger(
            `[TaskRecord] service 读异常，回退旧读路径（task-stats）：${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
      }
      if (!legacy) return { ok: false, error: 'no task source' };
      return legacy.loadTaskStats();
    },
  };
}

/**
 * 追加一条任务时间线条目（task-214 契约增补④）—— 渲染侧 → service 的写口。
 *
 * why 单独一个函数而不是塞进 `createServiceTaskClient`：时间线**不是任务快照**，
 *   两者的端口面（TaskRecordApi）形状不同 —— 硬塞进去会让「读口」也带着一条写口，
 *   端口就不再是它声称的那半边了。
 *
 * @param entry 条目（append-only；service 侧只 INSERT，没有改写口）。
 * @param options 基址 / fetch 实现（单测注入）。
 */
export async function appendServiceTimeline(
  entry: TaskTimelineEntry,
  options: ServiceTaskClientOptions = {}
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const baseUrl = (options.baseUrl ?? DEFAULT_SERVICE_BASE_URL).replace(/\/+$/, '');
  const doFetch: typeof fetch = options.fetchImpl ?? ((...args) => fetch(...args));
  try {
    const response = await doFetch(`${baseUrl}${SERVICE_TASK_TIMELINE_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        taskId: entry.taskId,
        characterId: entry.characterId,
        type: entry.type,
        at: entry.at,
        day: entry.day,
        ...(entry.payload === undefined ? {} : { payload: entry.payload }),
      }),
    });
    const payload = await readJson(response);
    if (!response.ok || payload?.success !== true) {
      return { ok: false, error: errorOf(payload, response.status) };
    }
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
