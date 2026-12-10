/**
 * Atlas Agent 移动的 HUD 命令通路（task_173）。
 * 拖拽与 `/move` 都只发 ATLAS_MOVE_REQUEST_EVENT；唯一监听器执行端口调用、执行中确认与
 * 确认后的 force 重试。这样两种入口不可能各自实现一套归属逻辑。
 */

export const ATLAS_MOVE_REQUEST_EVENT = 'stratix:atlas-agent-move';
export const ATLAS_UNASSIGNED_TARGET = 'unassigned';

export interface AtlasMoveRequest {
  readonly unitId: string;
  readonly targetInstanceId: string | null;
}

export type AtlasMoveActionResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly canceled?: boolean;
      readonly requiresConfirmation?: boolean;
      readonly error?: string;
    };

export interface AtlasMovePort {
  moveAgent(unitId: string, targetInstanceId: string | null, force?: boolean): Promise<AtlasMoveActionResult>;
}

interface AtlasMoveEventDetail extends AtlasMoveRequest {
  handled: boolean;
  respond: (result: AtlasMoveActionResult) => void;
}

export function parseAtlasMoveArguments(raw: string): AtlasMoveRequest | null {
  const parts = raw.trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 2 || !parts[0]?.startsWith('unit_')) return null;
  const rawTarget = parts[1] as string;
  return {
    unitId: parts[0] as string,
    targetInstanceId: rawTarget === ATLAS_UNASSIGNED_TARGET || rawTarget === 'null' ? null : rawTarget,
  };
}

/** 唯一执行函数：确认前与确认后走同一个 moveAgent 端口。 */
export async function executeAtlasAgentMove(
  port: AtlasMovePort,
  confirm: (message: string) => boolean | Promise<boolean>,
  request: AtlasMoveRequest,
): Promise<AtlasMoveActionResult> {
  const first = await port.moveAgent(request.unitId, request.targetInstanceId, false);
  if (first.ok || first.requiresConfirmation !== true) return first;
  let confirmed = false;
  try {
    confirmed = await confirm(first.error ?? 'Agent 正在执行。是否强制停止当前工作？');
  } catch {
    confirmed = false;
  }
  if (!confirmed) return { ok: false, canceled: true, error: '已取消移动，Agent 保持原归属' };
  return port.moveAgent(request.unitId, request.targetInstanceId, true);
}

/** 组合根常驻绑定；Atlas 是否打开都不影响 `/move` 命令。 */
export function bindAtlasAgentMoveCommands(
  port: AtlasMovePort,
  confirm: (message: string) => boolean | Promise<boolean>,
  doc: Document = document,
): () => void {
  const listener = (event: Event): void => {
    const detail = (event as CustomEvent<AtlasMoveEventDetail>).detail;
    if (!detail || detail.handled) return;
    detail.handled = true;
    void executeAtlasAgentMove(port, confirm, detail)
      .catch((error: unknown) => ({
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
      }))
      .then(detail.respond);
  };
  doc.addEventListener(ATLAS_MOVE_REQUEST_EVENT, listener);
  return () => doc.removeEventListener(ATLAS_MOVE_REQUEST_EVENT, listener);
}

/** 拖拽与命令面板共用的请求出口。 */
export function requestAtlasAgentMove(
  host: EventTarget,
  request: AtlasMoveRequest,
): Promise<AtlasMoveActionResult> {
  let detail: AtlasMoveEventDetail;
  const response = new Promise<AtlasMoveActionResult>((resolve) => {
    detail = {
      ...request,
      handled: false,
      respond: resolve,
    };
  });
  host.dispatchEvent(new CustomEvent<AtlasMoveEventDetail>(ATLAS_MOVE_REQUEST_EVENT, {
    bubbles: true,
    composed: true,
    detail: detail!,
  }));
  if (!detail!.handled) {
    return Promise.resolve({ ok: false, error: 'Agent 移动通道未连接，请刷新后重试' });
  }
  return response;
}
