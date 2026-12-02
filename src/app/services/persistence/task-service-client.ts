/**
 * 文件职责：**service 侧任务快照落库的客户端**（前后端分离 A4 收尾 / task_158）——
 *   渲染层把「这条任务快照」交给 service 进程落（character_tasks 表）。
 *
 * why 需要它：与对话消息 / 经验事件同因（A3 退役了 Electron main 的 game:saveTask 写通道，
 *   却只补了读 API）⇒ 渲染层每条任务相位快照都在 electron.log 报一次
 *   「No handler registered for 'game:saveTask'」，任务历史一条不落。
 *
 * 只做**写**这一半：读侧（loadTasks / taskStats）仍走 Electron main 的 IPC 读通道
 *   —— 读切 API 归 B 轨（docs/SERVICE-SPLIT-PLAN.md §3.1 第 3 条：读侧过渡，本期不动）。
 *
 * 输入：service 的 HTTP 基址（组合根给）+ fetch 实现。
 * 输出：TaskRecordWriter（task-record.ts 的写半边 —— 与渲染侧 persister 逐条同构）。
 * 禁止事项：
 *   1. import electron / 主进程模块 —— 本文件进渲染 bundle；
 *   2. 自己判形状 —— 坏形状交给 service 的守卫（同一口径）；
 *   3. 假装写成功 —— service 不可达 / 拒收 ⇒ 如实回 ok=false。
 *
 * @since v3.x（task_158 / service-split A4 收尾）。
 */

import type { TaskRecordWriter } from './task-record';
import type { PersistedTaskRecord } from './task-record-dao';

/** service 侧任务快照 API 的路径（与 gateway 的挂载点 /api/storage 对齐）。 */
export const SERVICE_TASKS_PATH = '/api/storage/tasks';

/** 造客户端的可选项。 */
export interface ServiceTaskWriterOptions {
  /** service 的 HTTP 基址（缺省 = 本机 gateway 7524）。 */
  readonly baseUrl?: string;
  /** fetch 实现（单测注入假 fetch；缺省 = 全局 fetch）。 */
  readonly fetchImpl?: typeof fetch;
}

/**
 * 造 service 侧任务快照写口。
 *
 * @param options 基址 / fetch 实现。
 */
export function createServiceTaskWriter(options: ServiceTaskWriterOptions = {}): TaskRecordWriter {
  const baseUrl = (options.baseUrl ?? 'http://127.0.0.1:7524').replace(/\/+$/, '');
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
            ...(record.pipelineId === undefined ? {} : { pipelineId: record.pipelineId }),
            ...(record.missionId === undefined ? {} : { missionId: record.missionId }),
          }),
        });
      } catch (error: unknown) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      let payload: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(await response.text());
        payload = parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        payload = null;
      }
      if (!response.ok || payload?.success !== true) {
        const message = payload?.error;
        return {
          ok: false,
          error: typeof message === 'string' && message.length > 0 ? message : `http ${response.status}`,
        };
      }
      return { ok: true };
    },
  };
}
