/**
 * 单测：**旧读者遇到新事件类型（session_tail）不崩**（@since task_1798252386551_8）。
 *
 * why 需要这组钉：session_tail 是**新增**的会话事件类型（与 task_started / step / output_tail /
 *   completed / failed 同列）。既有读面（day-replay 回放 / session-history 抽屉 / 压缩摘要 /
 *   滚动归档）都是按事件类型分派的 —— 新类型进来时，它们要么**安全跳过**、要么**透传**，
 *   但**绝不能崩**（崩了 = 一条新事件把整个会话面板/回放带下线）。
 *
 * 本组钉住四件事：
 *   ① day-replay：session_tail 不在回放词表内 ⇒ **安全跳过**（返回 null，不进时间轴）；
 *   ② session-history：session_tail ⇒ **透传**成一行展示（不抛、不猜含义之外的东西）；
 *   ③ 压缩摘要：session_tail 参与折叠时**不崩**（摘要能取到它的正文）；
 *   ④ 滚动归档：session_tail 行**原样搬走**（payload 照抄，不加工）。
 */

import { buildRuleSummary } from '../../../core/session/compress';
import { normalizeSessionEventDraft } from '../../../core/session/machine';
import { sessionEventToReplayEntry } from '../day-replay';
import { sessionEventToEntry } from '../session-history/session-history';
import {
  buildSessionEventArchiveLine,
  SESSION_EVENT_ARCHIVE_KIND,
} from '../persistence/session-event-archive';

/** 一条 session_tail 事件（载荷形状照 core 契约 v1）。 */
const tailPayload = {
  executor: 'claude-code',
  executorSessionRef: 'sess-abc',
  tail: 'assistant: 正在做 X',
  tailCount: 3,
  sourceTime: 1_700_000_000_000,
  truncated: false,
};

describe('旧读者遇到 session_tail（新事件类型）不崩', () => {
  it('① day-replay：不在回放词表内 ⇒ 安全跳过（不进时间轴）', () => {
    const entry = sessionEventToReplayEntry(
      {
        sessionId: 'session_task_run_1',
        seq: 3,
        type: 'session_tail',
        payload: tailPayload,
        createdAt: 1_700_000_000_000,
      },
      { characterId: 'ch_1', taskId: 'task_1' }
    );
    expect(entry).toBeNull();
  });

  it('② session-history：透传成一行展示（不抛）', () => {
    const entry = sessionEventToEntry({
      sessionId: 'session_task_run_1',
      seq: 3,
      type: 'session_tail',
      payload: tailPayload,
      createdAt: 1_700_000_000_000,
    });
    expect(entry.text).toContain('正在做 X');
    expect(entry.author).toContain('claude-code');
    expect(entry.at).toBe(1_700_000_000_000);
  });

  it('③ 压缩摘要：session_tail 参与折叠时能取到正文（不崩、不是空摘要）', () => {
    const event = normalizeSessionEventDraft({
      type: 'session_tail',
      payload: tailPayload,
      createdAt: 1_700_000_000_000,
    });
    expect(event.type).toBe('session_tail');
    const summary = buildRuleSummary(
      {
        id: 'session_task_run_1',
        kind: 'task_run',
        title: '任务会话',
        participants: ['ch_1'],
        status: 'closed',
        createdAt: 1,
        lastEventAt: 2,
        closedAt: null,
        eventCount: 1,
      },
      [
        {
          sessionId: 'session_task_run_1',
          seq: 1,
          type: 'session_tail',
          payload: event.payload,
          createdAt: 1_700_000_000_000,
        },
      ]
    );
    expect(summary.lastSummary).toContain('正在做 X');
  });

  it('④ 滚动归档：session_tail 行原样搬走（payload 照抄）', () => {
    const line = buildSessionEventArchiveLine(
      {
        sessionId: 'session_task_run_1',
        seq: 3,
        type: 'session_tail',
        payload: tailPayload,
        createdAt: 1_700_000_000_000,
      },
      'wsp_sandbox',
      1_700_000_000_001
    );
    expect(line.kind).toBe(SESSION_EVENT_ARCHIVE_KIND);
    expect(line.payload.type).toBe('session_tail');
    expect(line.payload.payload).toEqual(tailPayload);
  });
});
