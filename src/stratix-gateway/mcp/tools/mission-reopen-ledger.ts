import { appendLedgerRecord, readLedgerRecords } from './append-only-ledger';

export const MISSION_REOPEN_LEDGER_FILE_NAME = 'mission-reopens.jsonl';

export interface MissionReopenRecord {
  readonly kind: 'mission_reopen';
  readonly mission_id: string;
  readonly from_phase: 'cancelled';
  readonly to_phase: 'pending';
  readonly task_id: string | null;
  readonly reason: string;
  readonly by: string;
  readonly at: number;
}

export function readMissionReopenRecords(dataDir: string, missionId: string): Promise<MissionReopenRecord[]> {
  return readLedgerRecords<MissionReopenRecord>(
    dataDir,
    MISSION_REOPEN_LEDGER_FILE_NAME,
    'mission_reopen',
    (record) => record.mission_id === missionId,
  );
}

export function appendMissionReopen(dataDir: string, record: MissionReopenRecord): Promise<void> {
  return appendLedgerRecord(dataDir, MISSION_REOPEN_LEDGER_FILE_NAME, { ...record });
}
