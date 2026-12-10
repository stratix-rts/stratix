/**
 * 文件职责：**copilot 事件档案的 node 实现**（SAC D11 ③ + E15 共享出口）——
 *   同一份 `<dataDir>/copilot-events.jsonl` 的追加（滚动）与读口，给 goal-service（写）、
 *   `GET /api/copilot-events` 路由（读）共用一个实例。
 * 与 dispatch-pump-service 自带的 archive **不同**：那份是懒加载一次性读（写它自己的面）；
 *   本件每次读都重读文件 —— 长驻进程不能缓存一份列表（CLI 或别的进程可能追加过），
 *   共享读的口径只有一条：**文件是真相**。容量滚动沿用 core 的 appendCopilotEventPacket。
 * 并发：进程内串行化（promise 链）—— 追加是读-改-写三步，并发追加会互相踩尾。
 * 禁止事项：不在缓存里囤列表；不在这里拼包（buildEventPacket 归调用方）。
 *
 * @since SAC E15（路由与读口落地；写口最初由 goal 爬山事件使用）。
 */

import { promises as fs } from 'fs';
import { join } from 'path';

import {
  appendCopilotEventPacket,
  COPILOT_EVENTS_ARCHIVE_MAX,
  COPILOT_EVENTS_FILE,
  encodeCopilotEventPacket,
  latestCopilotEventPackets,
  parseCopilotEventPackets,
  type CopilotEventPacket,
} from '../../../core/needs-you/event-packet';

export interface CopilotEventsArchive {
  /** 追加一份包（成品包 —— 拼装归调用方）；超上限滚动丢弃最旧。 */
  append(packet: CopilotEventPacket): Promise<void>;
  /** 最近至多 limit 条（最新的在前）；坏行计数如实带回。 */
  list(limit?: number): Promise<{ readonly packets: readonly CopilotEventPacket[]; readonly skipped: number }>;
  /** 档案文件的绝对路径（读口自证）。 */
  readonly file: string;
}

export function createCopilotEventsArchive(dataDir: string): CopilotEventsArchive {
  const file = join(dataDir, COPILOT_EVENTS_FILE);
  // 进程内串行化：append 是读-改-写，promise 链保证两次追加不互踩（失败不断链 —— 记在这里没 logger，让尾部调用方看）。
  let tail: Promise<unknown> = Promise.resolve();

  const readAll = async (): Promise<{ packets: CopilotEventPacket[]; skipped: number }> => {
    let raw: string;
    try {
      raw = await fs.readFile(file, 'utf8');
    } catch {
      return { packets: [], skipped: 0 };
    }
    const parsed = parseCopilotEventPackets(raw);
    return { packets: [...parsed.packets], skipped: parsed.skipped };
  };

  return {
    file,
    append: (packet): Promise<void> => {
      tail = tail.then(async () => {
        const { packets } = await readAll();
        const next = appendCopilotEventPacket(packets, packet, COPILOT_EVENTS_ARCHIVE_MAX);
        if (next.length === packets.length + 1) {
          // 没触发滚动：纯追加一行（O(1) 写，不整档重写 —— 常态路径）。
          await fs.appendFile(file, `${encodeCopilotEventPacket(packet)}\n`, 'utf8');
          return;
        }
        // 触发滚动（或边界翻转）：整档按滚动后的列表重写。
        const body = `${next.map(encodeCopilotEventPacket).join('\n')}${next.length === 0 ? '' : '\n'}`;
        await fs.writeFile(file, body, 'utf8');
      });
      return tail.then(() => undefined);
    },
    list: async (limit) => {
      const { packets, skipped } = await readAll();
      return { packets: latestCopilotEventPackets(packets, limit), skipped };
    },
  };
}
