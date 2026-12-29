/**
 * 文件职责：**收编转正**的读面端到端单测（@since task_1798573317412_3）—— 临时 dataDir 里放
 *   **真形状**的合并台账行（带 reviewOverride 附加键 · 取自真机 delivery-merges-audit.jsonl 第 182 行）+
 *   归属台账行，经 `stratix_mission_status` 读一次：
 *   ① 台账读口把 reviewOverride 键原样暴露（`readDeliveryMergeLedger`）；半截留痕按「没有这个键」；
 *   ② 读一次即转正：cancelled → done，回执 lineage_reevaluation.code=adopted-reinstated，
 *      检查点留痕「任务 id ↔ 合并提交 ↔ 复核人」；
 *   ③ 零 IO 预滤：名下没有 override 回执的墓碑不花探针预算（老墓碑不饿死）；
 *   ④ fail closed：合并提交不在基线图 / 人工放弃的墓碑 ⇒ 相位不动，结局码如实报。
 * 禁止事项：不读真实 dataDir（每用例一份临时目录，跑完即弃）；登记处进出文件原样放回。
 */

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import {
  createMissionManager,
  getMissionDeliveryMergeReceiptReader,
  getMissionMergeCommitProbe,
  setMissionDeliveryMergeReceiptReader,
  setMissionMergeCommitProbe,
  type MissionLineageProbe,
  type MissionLineageVerdict,
  type MissionManager,
} from '../../../core/mission';
import { createStore, type CoreStore } from '../../../core/store';
import type { MissionView, UnitView } from '../../../core/types';
import { createCoreMcpHost } from '../context';
import { DELIVERY_MISSION_BINDINGS_FILE_NAME } from '../tools/delivery-convergence';
import { readDeliveryMergeLedger } from '../tools/delivery-merge-ledger';
import { DELIVERY_MERGES_AUDIT_FILE_NAME } from '../tools/orchestration';
import { missionStatusTool } from '../tools/mission';
import type { McpHost } from '../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];
const TRIGGER = 'task_1798495653766_22';
const MERGE = '13c61a9f1cad508908a57311cd32b653cb0c57cd';
/** 真机台账行原文（脱 kind 之外的键逐字同形）。 */
const REAL_AUDIT_LINE = JSON.stringify({
  kind: 'delivery_merge',
  at: 1798573142399,
  actor: 'external:xunji',
  taskId: TRIGGER,
  branch: `stratix/${TRIGGER}`,
  baseCommit: 'cc7d558862b8e62a89256e08f87b910fb10383c3',
  mergeCommit: MERGE,
  outcome: 'merged',
  deliveredFromFailed: true,
  reviewOverride: {
    source: 'review_override',
    reviewer: '寻迹（父会话自动驾驶）',
    sampledScope: 'git ls-tree b3d9ce00 全树核验 q1-q5.json 五件齐（ls 计数 5>=5）',
    reason: '验收命令在交付树上复跑达标（n=5）；环境性假红，非交付缺陷',
    overrideFailureCode: 'verification_failed',
  },
});

const probeBeforeFile = getMissionMergeCommitProbe();
const readerBeforeFile = getMissionDeliveryMergeReceiptReader();
const tempDirs: string[] = [];

beforeEach(() => {
  setMissionDeliveryMergeReceiptReader(null);
  setMissionMergeCommitProbe(null);
});
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});
afterAll(() => {
  setMissionMergeCommitProbe(probeBeforeFile);
  setMissionDeliveryMergeReceiptReader(readerBeforeFile);
});

function emptyEvidenceVerdict(): MissionLineageVerdict {
  return { ok: true, violations: [], skipped: [], onMaster: [], onExternalHome: [] };
}

function probeOf(table: Record<string, ReturnType<MissionLineageProbe>>): MissionLineageProbe {
  return (commit) => table[commit] ?? 'off-master';
}

interface Fixture {
  readonly store: CoreStore;
  readonly mission: MissionView;
  readonly dataDir: string;
  readonly host: McpHost;
}

/** 真机形状：task-failed 连坐墓碑 + 任务离场 + 临时 dataDir + 挂了两口重评的真工具面宿主。 */
async function setup(cancelSource = 'task-failed'): Promise<Fixture> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-cancelled-adoption-'));
  tempDirs.push(dataDir);
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const manager: MissionManager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: () => emptyEvidenceVerdict(),
    lineageReevaluationCooldownMs: 0,
  });
  const mission = manager.createMission({ title: 'S6 qwen 车道选工具实测', unitIds: ['u1'] })!;
  manager.decideMission(mission.id, 'accept');
  manager.checkpointMission(
    mission.id,
    `取消（cancelled）：来源=${cancelSource}；原因=挂载任务 ${TRIGGER} failed 连坐中止（系统自动裁决，默认标注，` +
      `分类码=verification_failed；回报未携带人类可读原因）；任务=${TRIGGER}；操作者=driver`
  );
  expect(manager.cancelMission(mission.id)?.phase).toBe('cancelled');
  const host: McpHost = createCoreMcpHost({
    store,
    dataDir,
    missionLineageReevaluator: {
      reevaluateDeliveryLineage: (id, options) => manager.reevaluateDeliveryLineage(id, options),
      reevaluateCancelledAdoption: (id, options) => manager.reevaluateCancelledAdoption(id, options),
    },
  });
  return { store, mission, dataDir, host };
}

async function writeLedgers(dataDir: string, auditLines: readonly string[], missionId: string): Promise<void> {
  if (auditLines.length > 0) {
    await fs.writeFile(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), `${auditLines.join('\n')}\n`);
  }
  await fs.writeFile(
    path.join(dataDir, DELIVERY_MISSION_BINDINGS_FILE_NAME),
    `${JSON.stringify({ kind: 'delivery_mission_binding', at: 1798495653788, taskId: TRIGGER, missionId, instanceId: 'wsp_sandbox' })}\n`
  );
}

interface StatusData {
  mission?: { id: string; phase: string; checkpoints: { at: number; note: string }[]; lineage_reevaluation?: { code: string; closed: boolean; detail: string | null } };
}

async function callStatus(host: McpHost, missionId: string): Promise<StatusData> {
  const result = await missionStatusTool.handler({ mission_id: missionId }, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('收编转正 · 读面端到端（真 dataDir 账本夹具 · @since task_1798573317412_3）', () => {
  test('① 台账读口把 reviewOverride 附加键原样暴露；半截留痕按「没有这个键」（账行仍是有效并回账）', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-adoption-ledger-'));
    tempDirs.push(dataDir);
    const half = JSON.stringify({ ...JSON.parse(REAL_AUDIT_LINE), taskId: 't-half', reviewOverride: { source: 'review_override', reviewer: '只有复核人' } });
    await fs.writeFile(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), `${REAL_AUDIT_LINE}\n${half}\n`);
    const view = await readDeliveryMergeLedger(dataDir);
    expect(view.state).toBe('ok');
    expect(view.records.get(TRIGGER)?.reviewOverride).toEqual({
      source: 'review_override',
      reviewer: '寻迹（父会话自动驾驶）',
      sampledScope: 'git ls-tree b3d9ce00 全树核验 q1-q5.json 五件齐（ls 计数 5>=5）',
      reason: '验收命令在交付树上复跑达标（n=5）；环境性假红，非交付缺陷',
      overrideFailureCode: 'verification_failed',
    });
    expect(view.records.get('t-half')).toMatchObject({ mergeCommit: MERGE, outcome: 'merged' });
    expect(view.records.get('t-half')?.reviewOverride).toBeUndefined();
  });

  test('② 读一次 mission_status 即转正：cancelled → done + adopted-reinstated + 检查点留痕「任务 id ↔ 合并提交 ↔ 复核人」', async () => {
    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const { store, mission, dataDir, host } = await setup();
    await writeLedgers(dataDir, [REAL_AUDIT_LINE], mission.id);
    const data = await callStatus(host, mission.id);
    expect(data.mission?.phase).toBe('done');
    expect(data.mission?.lineage_reevaluation).toMatchObject({ code: 'adopted-reinstated', closed: true });
    const notes = (store.getState().missions.find((item) => item.id === mission.id)?.checkpoints ?? []).map((item) => item.note);
    expect(notes[0]).toContain('来源=task-failed');
    expect(notes.at(-1)).toContain(`任务 ${TRIGGER} 经 review_override 收编并回（合并提交 ${MERGE}`);
    expect(notes.at(-1)).toContain('复核人=寻迹（父会话自动驾驶）');
    expect(notes.at(-1)).toContain('stratix_mission_status 读面（收编转正）');
  });

  test('③ 预滤：名下只有普通回执（无 reviewOverride）的墓碑 ⇒ 读面不花探针预算（port 零调用），相位不动、回执无 lineage_reevaluation 键', async () => {
    const { mission, dataDir, host } = await setup();
    const plain = { ...JSON.parse(REAL_AUDIT_LINE), reviewOverride: undefined };
    delete plain.reviewOverride;
    await writeLedgers(dataDir, [JSON.stringify(plain)], mission.id);
    let calls = 0;
    const spied: McpHost = {
      ...host,
      missionLineageReevaluator: {
        reevaluateDeliveryLineage: host.missionLineageReevaluator!.reevaluateDeliveryLineage,
        reevaluateCancelledAdoption: (id, options) => {
          calls += 1;
          return host.missionLineageReevaluator!.reevaluateCancelledAdoption!(id, options);
        },
      },
    };
    const data = await callStatus(spied, mission.id);
    expect(calls).toBe(0);
    expect(data.mission?.phase).toBe('cancelled');
    expect(data.mission?.lineage_reevaluation).toBeUndefined();
  });

  test('④ fail closed：合并提交不在基线图 / 人工放弃的墓碑 ⇒ 相位仍 cancelled，结局码如实报', async () => {
    setMissionMergeCommitProbe(probeOf({}));
    const off = await setup();
    await writeLedgers(off.dataDir, [REAL_AUDIT_LINE], off.mission.id);
    const offData = await callStatus(off.host, off.mission.id);
    expect(offData.mission?.phase).toBe('cancelled');
    expect(offData.mission?.lineage_reevaluation).toMatchObject({ code: 'no-adoption-evidence', closed: false });

    setMissionMergeCommitProbe(probeOf({ [MERGE]: 'ancestor' }));
    const manual = await setup('mission-cancel');
    await writeLedgers(manual.dataDir, [REAL_AUDIT_LINE], manual.mission.id);
    const manualData = await callStatus(manual.host, manual.mission.id);
    expect(manualData.mission?.phase).toBe('cancelled');
    expect(manualData.mission?.lineage_reevaluation).toMatchObject({ code: 'not-task-failed-cancel', closed: false });
  });
});
