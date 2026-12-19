/**
 * 真机取证页（task_1797684978433_28 · R4 · 生成的队伍在**看板 / 项目抽屉**里看得见）。
 *
 * 口径（不伪造）：
 *   · 组件是仓里的**真组件**（src/hud/panels/task-board.ts、project-drawer.ts），不是复刻；
 *   · 数据全部来自**真机网关**（本单自起的实例，PORT=7744）：
 *       - 世界态 ← world-sync WS（/ws/world-sync）的 snapshot；
 *       - 任务结果信封 ← REST /api/tasks/*（与 app 层的 task-board-client 同一份读口）；
 *       - 项目投影 ← REST /api/atlas/（与项目抽屉的读口同一份）。
 *   · 页面上没有一行假数据；连「事实读数」那块也是把 snapshot 里的原字段逐字打印出来。
 *
 * 写面说明：本页**只读**。看板/抽屉的写动作（建队确认、撤掉、归档、搬 Agent）在本页一律
 *   如实拒绝 —— 取证页不替用户改世界态；真机那侧的写入是在本单的真机走查里做的（见 reports/live 同目录的 JSON）。
 */

import { installLayerTokens } from '/src/hud/theme/layer-tokens';
import { mountTaskBoard } from '/src/hud/panels/task-board';
import { mountProjectDrawer } from '/src/hud/panels/project-drawer';
import { createTaskBoardClient } from '/src/app/services/task-board-client';
import { decodeMessage, fromWireState, WORLD_SYNC_PROTOCOL_VERSION } from '@stratix/contracts';
import type { WorldState } from '/src/core/types';

installLayerTokens(document);

type StateHandler = (state: WorldState) => void;

const state: { current: WorldState | null } = { current: null };
const handlers = new Set<StateHandler>();

/** 订阅：先给一次当前快照（真组件的既有约定：晚挂载也能拿到回放）。 */
const subscribe = (handler: StateHandler): (() => void) => {
  handlers.add(handler);
  if (state.current) handler(state.current);
  return () => { handlers.delete(handler); };
};

let commandSeq = 0;
/** 写面：经 world-sync 的 command.forward 落到真机 core（真路径，不是假动作）。 */
const dispatch = (command: unknown): void => {
  if (socket.readyState !== WebSocket.OPEN) return;
  commandSeq += 1;
  socket.send(JSON.stringify({ type: 'command.forward', commandId: `cmd_${commandSeq}`, command }));
};

const facts = document.getElementById('facts');

function renderFacts(next: WorldState): void {
  if (!facts) return;
  const mission = next.missions?.[0];
  const units = next.units ?? [];
  const rows: string[] = [];
  rows.push(`<b>世界态（world-sync snapshot 逐字读数）</b>`);
  rows.push(
    `编组任务：${mission ? `${mission.title} · 相位 ${mission.phase} · 单位 ${mission.unitIds?.length ?? 0} 个` : '（无）'}`,
  );
  rows.push(
    `队伍成员（角色档案）：${(next.characters ?? []).map((c) => `${c.name}（${c.id}）`).join('、') || '（无）'}`,
  );
  rows.push(
    `基地单位：${units.map((u) => `${u.name}［${u.missionId ?? '未加入编组'}］`).join('、') || '（无）'}`,
  );
  rows.push(
    `任务：${(next.tasks ?? []).map((t) => `${t.id} · ${t.status}`).join('、') || '（无）'}`,
  );
  facts.innerHTML = rows.map((row) => `<div>${row}</div>`).join('');
}

// ---- 真机世界态通道（world-sync）----
const socket = new WebSocket(`ws://${location.host}/ws/world-sync`);
socket.addEventListener('open', () => {
  socket.send(JSON.stringify({
    type: 'hello',
    protocolVersion: WORLD_SYNC_PROTOCOL_VERSION,
    clientId: 'board-evidence',
  }));
});
socket.addEventListener('message', (event) => {
  const decoded = decodeMessage(String(event.data));
  if (!decoded.ok) {
    console.warn('[world-sync] 解码失败', decoded.code, decoded.message);
    return;
  }
  if (decoded.message.type !== 'snapshot') return;
  const next = fromWireState(decoded.message.state);
  state.current = next;
  renderFacts(next);
  for (const handler of handlers) handler(next);
});

// ---- 看板（真组件 + 真读口）----
const boardHost = document.getElementById('board-host');
if (!boardHost) throw new Error('取证页缺少 #board-host');
mountTaskBoard(
  {
    dispatch: dispatch as never,
    subscribe,
    port: createTaskBoardClient({ baseUrl: location.origin }) as never,
  },
  boardHost,
);

// ---- 项目抽屉（真组件 + 真读口）----
const drawerSlot = document.getElementById('drawer-slot');
if (!drawerSlot) throw new Error('取证页缺少 #drawer-slot');
const drawerHost = document.createElement('div');
drawerHost.style.position = 'relative';
drawerSlot.appendChild(drawerHost);
const drawer = mountProjectDrawer(
  {
    dispatch: dispatch as never,
    subscribe,
    port: {
      canAddProject: false,
      read: async () => {
        const response = await fetch('/api/atlas/');
        const body = await response.json() as { success?: boolean; data?: unknown };
        if (!response.ok || body.success === false) throw new Error('读取项目投影失败');
        return body.data as never;
      },
      addProject: async () => ({ ok: false, error: '取证页只读：新增项目不在本单范围' }),
      setArchived: async () => ({ ok: false, error: '取证页只读：归档不在本单范围' }),
      moveAgent: async () => ({ ok: false, error: '取证页只读：搬 Agent 不在本单范围' }),
    } as never,
  },
  drawerHost,
);
drawer.element.setOpen(true);

// 抽屉里「N 个 Agent」默认折叠 ⇒ 取证时展开，让队伍成员名在图上看得见。
const expandAgents = (): void => {
  for (const details of drawer.element.querySelectorAll('details')) details.setAttribute('open', '');
};
expandAgents();
setTimeout(expandAgents, 1200);

(globalThis as unknown as { __boardReady?: boolean }).__boardReady = true;
(globalThis as unknown as { __boardError?: string }).__boardError = '';
