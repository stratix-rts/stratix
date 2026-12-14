import type { ReplayBeat, TaskStatus, TaskTimelineEntry } from '../../core/types';

interface TimelineProjectionPayload {
  readonly kind?: unknown;
}

function payloadOf(entry: TaskTimelineEntry): TimelineProjectionPayload {
  if (!entry.payload) return {};
  try {
    const parsed: unknown = JSON.parse(entry.payload);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as TimelineProjectionPayload
      : {};
  } catch {
    return {};
  }
}

function replayStatus(type: TaskTimelineEntry['type']): TaskStatus | null {
  switch (type) {
    case 'queued':
    case 'enqueued':
      return 'queued';
    case 'claimed':
    case 'started':
    case 'approved':
      return 'running';
    case 'awaiting_approval':
    case 'rejected':
    case 'resubmitted':
      return 'awaiting_approval';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'cancelled';
    default:
      return null;
  }
}

export function taskTimelineEntryToReplayBeat(entry: TaskTimelineEntry): ReplayBeat | null {
  const taskStatus = replayStatus(entry.type);
  if (taskStatus === null) return null;
  const payload = payloadOf(entry);
  return {
    at: entry.at,
    kind: taskStatus === 'completed'
      ? 'done'
      : taskStatus === 'failed' || taskStatus === 'cancelled'
        ? 'error'
        : taskStatus === 'queued'
          ? 'spawn'
          : 'work',
    characterId: entry.characterId,
    taskId: entry.taskId,
    taskStatus,
    ...(typeof payload.kind === 'string' ? { taskKind: payload.kind } : {}),
  };
}

export function taskTimelineToReplayBeats(
  entries: readonly TaskTimelineEntry[]
): ReplayBeat[] {
  return entries
    .map(taskTimelineEntryToReplayBeat)
    .filter((beat): beat is ReplayBeat => beat !== null);
}
