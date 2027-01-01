/**
 * 文件职责：**lineage 回执读口网关接线**（@since task_1798562094611_11 · mission_1798560228574_3 第二棒 R2）
 *   的读面单测 —— `stratix_mission_status` 在血统惰性重评**之前**把 dataDir 的两本账
 *   （`delivery-merges-audit.jsonl` 合并台账 + `delivery-mission-bindings.jsonl` 归属台账）读成 core 的
 *   **同步**读口（`setMissionDeliveryMergeReceiptReader`），让 core 已落的第四证据桶
 *   （`decideMergeReceiptFallback`）在生产读面上真的有数可读。钉三组：
 *   ① 读一次 mission_status 即自动关单：真机四连形状（守门空结论 + 任务离场）⇒ 账本回执 + 合并提交
 *      图可达 ⇒ phase=done、回执 lineage_reevaluation.code=auto-closed、检查点留痕「任务 id ↔ 并回提交」；
 *   ② fail closed：账本 missing / 账本 degraded / 没并成的账 / 合并提交不在基线图 / 归属拼不出 / 绑在别的
 *      编组名下 ⇒ 一律不关单（no-auditable-merge-evidence，相位仍 awaiting_review），detail 如实说清哪一态；
 *   ③ 读路径纪律：无待复核候选 / 宿主没挂重评口 ⇒ 不读盘（登记处原样不动）；宿主没有 dataDir ⇒ 读口回
 *      null（读不到账 ≠ 没有账）；列模式同样接线。
 * 输入：临时 dataDir 写两本账 + 真 core store / mission manager（**不**注入读口 ⇒ 缺省问登记处）+
 *   真工具面 missionStatusTool + 假复核探针（setMissionMergeCommitProbe）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 core —— 自动关单要真的过一遍相位机与门；
 *   2. 不留全局登记处残留 —— 探针与读口登记处进文件时记下、出文件时**原样放回**（同 worker 的后续测试
 *      文件看到的登记处与进来前一致；用例之间从「读口缺席」起步）；
 *   3. 不读真实 dataDir —— 每个用例一份临时目录，跑完即弃。
 */

import { execFileSync } from 'child_process';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { createGitDeliveryLineageProbeNode } from '../../../app/services/delivery-lineage-node';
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
import { DELIVERY_MERGES_AUDIT_FILE_NAME } from '../tools/orchestration';
import { missionStatusTool } from '../tools/mission';
import type { McpHost } from '../types';

const UNITS: UnitView[] = [{ id: 'u1', name: 'Neo', status: 'idle', missionId: null, power: 3 }];

/**
 * 登记处是进程级单例（core 零 IO 的代价）：进文件时记下原值，出文件时**原样放回** ——
 *   不把 null 留给同 worker 的后续测试文件（mission.ts 模块加载时登记的 git 探针要还在）。
 */
const probeBeforeFile = getMissionMergeCommitProbe();
const readerBeforeFile = getMissionDeliveryMergeReceiptReader();
/** 本文件建过的临时 dataDir（afterEach 整目录回收）。 */
const tempDirs: string[] = [];

beforeEach(() => {
  // 每个用例从「读口缺席」起步：这正是生产未接线时的形状 —— 读口由读面自己登记（本单被测的那条线）。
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

/**
 * 真机四连的守门结论形状：**空结论** —— 服务侧内存台账重启失忆 ⇒ 没有要判的交付 ⇒
 * violations / skipped / onMaster 全空（三态「全过」但零证据 ⇒ 兜底证据门落下）。
 */
function emptyEvidenceVerdict(): MissionLineageVerdict {
  return { ok: true, violations: [], skipped: [], onMaster: [], onExternalHome: [] };
}

/** 假复核探针：按「合并提交 → 结论」表判（表外一律 off-master —— 没在表里的提交不在基线上）。 */
function probeOf(table: Record<string, ReturnType<MissionLineageProbe>>): MissionLineageProbe {
  return (commit) => table[commit] ?? 'off-master';
}

/** 合并台账一行（写侧 recordMergeAudit 的形状：kind / at / actor / taskId / branch / baseCommit / mergeCommit / outcome）。 */
function auditLine(input: {
  readonly taskId: string;
  readonly mergeCommit: string;
  readonly outcome?: 'merged' | 'already_merged';
  readonly at?: number;
}): string {
  return JSON.stringify({
    kind: 'delivery_merge',
    at: input.at ?? 1_797_000_000_000,
    actor: 'driver:test',
    taskId: input.taskId,
    branch: `stratix/${input.taskId}`,
    baseCommit: 'b'.repeat(40),
    mergeCommit: input.mergeCommit,
    outcome: input.outcome ?? 'merged',
  });
}

/** 归属台账一行（写侧 appendMissionBinding 的形状）。 */
function bindingLine(taskId: string, missionId: string, at = 1_797_000_000_000): string {
  return JSON.stringify({ kind: 'delivery_mission_binding', at, taskId, missionId });
}

/** 往临时 dataDir 写两本账（空数组 = 不建这个文件 = missing）。 */
async function writeLedgers(
  dataDir: string,
  auditLines: readonly string[],
  bindingLines: readonly string[]
): Promise<void> {
  if (auditLines.length > 0) {
    await fs.writeFile(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), `${auditLines.join('\n')}\n`);
  }
  if (bindingLines.length > 0) {
    await fs.writeFile(path.join(dataDir, DELIVERY_MISSION_BINDINGS_FILE_NAME), `${bindingLines.join('\n')}\n`);
  }
}

interface SetupOptions {
  /** true（缺省）= 推到待复核并补血统检查点；false = 停在 running（板上零候选的形状）。 */
  readonly toReview?: boolean;
}

interface Fixture {
  readonly store: CoreStore;
  readonly manager: MissionManager;
  readonly mission: MissionView;
  readonly dataDir: string;
  readonly host: McpHost;
}

/**
 * 真机四连形状的夹具：临时 dataDir + 真 store / manager（守门 = 空结论；**不**注入读口 ⇒ 缺省问登记处）
 * + 挂了重评口的真工具面宿主。
 */
async function setup(options: SetupOptions = {}): Promise<Fixture> {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-lineage-merge-receipts-'));
  tempDirs.push(dataDir);
  const store = createStore({ units: UNITS });
  const seq = { mission: 0, notice: 0 };
  const manager = createMissionManager({
    store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: () => emptyEvidenceVerdict(),
    // 不给 deliveryMergeReceiptReader：manager 缺省问登记处 —— 登记处正是本单接的那条线。
    lineageReevaluationCooldownMs: 0,
  });
  const mission = manager.createMission({ title: '真机四连形状：收割后任务离场', unitIds: ['u1'] })!;
  expect(manager.decideMission(mission.id, 'accept')?.phase).toBe('running');
  if (options.toReview ?? true) {
    expect(manager.settleMission(mission.id)?.phase).toBe('awaiting_review');
    // 血统检查点手工补：空结论守门 verdict.ok=true ⇒ settle 那刻按零噪声口径不留越线痕
    // （真机那条痕是重启前的进程写的 —— 这里手工补上同一句）。
    manager.checkpointMission(
      mission.id,
      '交付血统检查：任务 t-gone 的交付 commit baf0c5ba 不在 master 血统（改动 src/app.ts）' +
        '（关单前须先合并进 master；纯报告交付豁免）'
    );
  }
  const host: McpHost = createCoreMcpHost({
    store,
    dataDir,
    missionLineageReevaluator: {
      reevaluateDeliveryLineage: (missionId, reevaluateOptions) =>
        manager.reevaluateDeliveryLineage(missionId, reevaluateOptions),
    },
  });
  return { store, manager, mission, dataDir, host };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' }).trim();
}

interface MergeRepoFixture {
  readonly repoDir: string;
  readonly base: string;
  readonly deliveryHead: string;
  readonly localMerge: string;
  readonly remoteMerge: string;
}

/** 本地 delivery_merge 与 GitHub 各造一笔不同 merge；origin/master 只指向后者。 */
async function makeMergeRepo(remoteMerged: boolean): Promise<MergeRepoFixture> {
  const repoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'stratix-lineage-real-git-'));
  tempDirs.push(repoDir);
  git(repoDir, ['init', '-q', '-b', 'master']);
  git(repoDir, ['config', 'user.email', 'stratix@example.invalid']);
  git(repoDir, ['config', 'user.name', 'Stratix Test']);
  await fs.writeFile(path.join(repoDir, 'delivery.txt'), 'base\n');
  git(repoDir, ['add', 'delivery.txt']);
  git(repoDir, ['commit', '-q', '-m', 'base']);
  const base = git(repoDir, ['rev-parse', 'HEAD']);
  git(repoDir, ['checkout', '-q', '-b', 'feature']);
  await fs.writeFile(path.join(repoDir, 'delivery.txt'), 'delivered\n');
  git(repoDir, ['commit', '-qam', 'delivery head']);
  const deliveryHead = git(repoDir, ['rev-parse', 'HEAD']);
  git(repoDir, ['checkout', '-q', 'master']);
  git(repoDir, ['merge', '-q', '--no-ff', 'feature', '-m', 'local delivery merge']);
  const localMerge = git(repoDir, ['rev-parse', 'HEAD']);

  git(repoDir, ['reset', '-q', '--hard', base]);
  let remoteMerge = base;
  if (remoteMerged) {
    git(repoDir, ['merge', '-q', '--no-ff', 'feature', '-m', 'GitHub PR merge']);
    remoteMerge = git(repoDir, ['rev-parse', 'HEAD']);
  }
  git(repoDir, ['update-ref', 'refs/remotes/origin/master', remoteMerge]);
  return { repoDir, base, deliveryHead, localMerge, remoteMerge };
}

function installRealGitProbe(repoDir: string): MissionLineageProbe {
  const nodeProbe = createGitDeliveryLineageProbeNode({ cwd: () => repoDir, extraBaselineRefs: [] });
  const probe: MissionLineageProbe = (commit) => {
    const result = nodeProbe(commit, '');
    return result === true ? 'ancestor' : result === false ? 'off-master' : 'unknown';
  };
  setMissionMergeCommitProbe(probe);
  return probe;
}

/** 模拟服务重启：同一个持久世界态，重建 manager，内存守门证据与重评冷却全部清零。 */
function restartFixture(fixture: Fixture): Fixture {
  const seq = { mission: 100, notice: 100 };
  const manager = createMissionManager({
    store: fixture.store,
    createId: (prefix) => `${prefix}-${++seq[prefix as 'mission' | 'notice']}`,
    deliveryLineageGuard: () => emptyEvidenceVerdict(),
    lineageReevaluationCooldownMs: 0,
  });
  const host: McpHost = createCoreMcpHost({
    store: fixture.store,
    dataDir: fixture.dataDir,
    missionLineageReevaluator: {
      reevaluateDeliveryLineage: (missionId, reevaluateOptions) =>
        manager.reevaluateDeliveryLineage(missionId, reevaluateOptions),
    },
  });
  return { ...fixture, manager, host };
}

function missionOf(store: CoreStore, missionId: string): MissionView | undefined {
  return store.getState().missions.find((mission) => mission.id === missionId);
}

function checkpoints(store: CoreStore, missionId: string): string {
  return (missionOf(store, missionId)?.checkpoints ?? []).map((item) => item.note).join('\n');
}

interface StatusData {
  mission?: {
    id: string;
    phase: string;
    checkpoints: { at: number; note: string }[];
    /** 血统惰性重评的结局（R4）：读路径如实报中间态用的那一份。 */
    lineage_reevaluation?: {
      code: string;
      closed: boolean;
      evaluated: boolean;
      detail: string | null;
    };
  };
}

/** 查编组任务（顺带触发读口接线 + 血统惰性重评）；missionId=null ⇒ 列模式。 */
async function callStatus(host: McpHost, missionId: string | null): Promise<StatusData> {
  const result = await missionStatusTool.handler(missionId === null ? {} : { mission_id: missionId }, host);
  const envelope = result.structuredContent as { ok: boolean; data: StatusData };
  expect(envelope.ok).toBe(true);
  return envelope.data;
}

describe('lineage 回执读口网关接线（@since task_1798562094611_11 · R2）', () => {
  test('① 读一次 mission_status 即自动关单：账本回执 + 合并提交图可达 ⇒ done + auto-closed + 检查点点名「任务 id ↔ 并回提交」', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, mission, dataDir, host } = await setup();
    await writeLedgers(
      dataDir,
      [auditLine({ taskId: 'task_1798556009947_15', mergeCommit: '1c8040b3' })],
      [bindingLine('task_1798556009947_15', mission.id)]
    );
    // 名下零挂载任务（任务离开世界态）—— 结算门按空集放行；登记处此刻为空（生产未接线的形状）。
    expect(store.getState().tasks ?? []).toHaveLength(0);
    expect(getMissionDeliveryMergeReceiptReader()).toBeNull();

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(data.mission?.lineage_reevaluation?.code).toBe('auto-closed');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(true);
    expect(data.mission?.lineage_reevaluation?.evaluated).toBe(true);
    expect(data.mission?.lineage_reevaluation?.detail).toContain('按收割回执放行');
    const notes = checkpoints(store, mission.id);
    expect(notes).toContain('血统重评自动关单');
    expect(notes).toContain('按收割回执放行');
    expect(notes).toContain(
      '任务 task_1798556009947_15 经 stratix_delivery_merge 并回（合并提交 1c8040b3，merged）'
    );
    // 守门证据是空的：留痕里不许出现「已并回 master 血统」那句假证词（这次放行靠的是回执）。
    expect(notes).not.toContain('（已并回 master 血统）');
    // 读面登记的读口：同步、按编组答、这条编组名下就是账本那一行。
    const reader = getMissionDeliveryMergeReceiptReader();
    expect(typeof reader).toBe('function');
    expect(reader?.(mission.id)).toEqual([
      { taskId: 'task_1798556009947_15', mergeCommit: '1c8040b3', outcome: 'merged', at: 1_797_000_000_000 },
    ]);
  });

  test('① 列模式（不带 mission_id）同样接线：板上唯一待复核的那条被自动关单', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, mission, dataDir, host } = await setup();
    await writeLedgers(
      dataDir,
      [auditLine({ taskId: 't-gone', mergeCommit: '1c8040b3' })],
      [bindingLine('t-gone', mission.id)]
    );

    const data = await callStatus(host, null);

    expect(data).toBeDefined();
    expect(missionOf(store, mission.id)?.phase).toBe('done');
    expect(checkpoints(store, mission.id)).toContain('合并提交 1c8040b3');
  });

  test('② 账本 missing（两本账都还没建）⇒ 不关单：查了没有（读口回空，detail 说「没有 merged 回执」）', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, mission, dataDir, host } = await setup();
    expect(await fs.readdir(dataDir)).toEqual([]);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(false);
    expect(data.mission?.lineage_reevaluation?.evaluated).toBe(true);
    expect(data.mission?.lineage_reevaluation?.detail).toContain('没有这条编组名下任何任务的 merged 回执');
    expect(getMissionDeliveryMergeReceiptReader()?.(mission.id)).toEqual([]);
    expect(checkpoints(store, mission.id)).not.toContain('血统重评自动关单');
  });

  test('② 没并成的账（dirty_tree / failed）不是并回证据 ⇒ 与 missing 同形，不关单', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, mission, dataDir, host } = await setup();
    // 三行：一条别的任务的 merged 账（账本本身读得到 = ok），加本任务名下两行没并成的账 ——
    //   dirty_tree 带着合并提交（但没并成）、failed 的 mergeCommit 为 null。
    //   why 要先有一条有效账：整档没有一行有效会被读口判 degraded（账本坏了要人来看，不冒充「没并过」）——
    //   那是另一态（见下一条用例），本用例钉的是「没并成的账不算并回证据」。
    await fs.writeFile(
      path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME),
      `${auditLine({ taskId: 't-someone-else', mergeCommit: 'aaaaaaaa' })}\n${JSON.stringify({
        kind: 'delivery_merge',
        at: 1_797_000_000_000,
        actor: 'driver:test',
        taskId: 't-dirty',
        branch: 'stratix/t-dirty',
        baseCommit: 'b'.repeat(40),
        mergeCommit: 'deadbeef',
        outcome: 'dirty_tree',
      })}\n${JSON.stringify({
        kind: 'delivery_merge',
        at: 1_797_000_000_000,
        actor: 'driver:test',
        taskId: 't-failed',
        branch: 'stratix/t-failed',
        baseCommit: 'b'.repeat(40),
        mergeCommit: null,
        outcome: 'failed',
      })}\n`
    );
    await writeLedgers(dataDir, [], [
      bindingLine('t-someone-else', 'mission_other'),
      bindingLine('t-dirty', mission.id),
      bindingLine('t-failed', mission.id),
    ]);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(getMissionDeliveryMergeReceiptReader()?.(mission.id)).toEqual([]);
  });

  test('② 合并提交不在基线图（本地并了没推上远端）⇒ 不关单，detail 点名那个提交', async () => {
    // 探针表为空 ⇒ 任何提交都判 off-master。
    setMissionMergeCommitProbe(probeOf({}));
    const { store, mission, dataDir, host } = await setup();
    await writeLedgers(
      dataDir,
      [auditLine({ taskId: 't-gone', mergeCommit: 'localbeef' })],
      [bindingLine('t-gone', mission.id)]
    );

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(false);
    expect(data.mission?.lineage_reevaluation?.detail).toContain('localbeef');
    expect(data.mission?.lineage_reevaluation?.detail).toContain('不在基线血统上');
    expect(checkpoints(store, mission.id)).not.toContain('血统重评自动关单');
  });

  test('② 归属拼不出（回执的任务不在归属台账）⇒ 这笔账不归任何编组 ⇒ 不关单', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, mission, dataDir, host } = await setup();
    await writeLedgers(dataDir, [auditLine({ taskId: 't-orphan', mergeCommit: '1c8040b3' })], []);

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(data.mission?.lineage_reevaluation?.detail).toContain('没有这条编组名下任何任务的 merged 回执');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
  });

  test('② 回执绑在别的编组名下 ⇒ 不替别的单作证（这条编组查了没有，读口按编组分账）', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, mission, dataDir, host } = await setup();
    await writeLedgers(
      dataDir,
      [auditLine({ taskId: 't-other', mergeCommit: '1c8040b3' })],
      [bindingLine('t-other', 'mission_other')]
    );

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    const reader = getMissionDeliveryMergeReceiptReader();
    expect(reader?.(mission.id)).toEqual([]);
    expect(reader?.('mission_other')).toEqual([
      { taskId: 't-other', mergeCommit: '1c8040b3', outcome: 'merged', at: 1_797_000_000_000 },
    ]);
  });

  test('② 账本 degraded（合并台账整档坏行 / 归属台账整档坏行）⇒ 读口回 null（读不到账 ≠ 没有账），不关单', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));

    // 合并台账整档没有一行有效（不是 JSON 的行 + outcome=failed 的行）⇒ degraded。
    const brokenAudit = await setup();
    await fs.writeFile(
      path.join(brokenAudit.dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME),
      `{not json\n${JSON.stringify({ kind: 'delivery_merge', at: 1, taskId: 't', outcome: 'failed', mergeCommit: null })}\n`
    );
    await writeLedgers(brokenAudit.dataDir, [], [bindingLine('t', brokenAudit.mission.id)]);
    const brokenAuditData = await callStatus(brokenAudit.host, brokenAudit.mission.id);
    expect(brokenAuditData.mission?.phase).toBe('awaiting_review');
    expect(brokenAuditData.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(brokenAuditData.mission?.lineage_reevaluation?.detail).toContain('读不到账');
    expect(getMissionDeliveryMergeReceiptReader()?.(brokenAudit.mission.id)).toBeNull();

    // 归属台账整档坏行（回执读得到、归属读不到）⇒ 同样整路按读不到账处理，不猜归属。
    const brokenBindings = await setup();
    await writeLedgers(
      brokenBindings.dataDir,
      [auditLine({ taskId: 't-gone', mergeCommit: '1c8040b3' })],
      [`{not json`, JSON.stringify({ kind: 'delivery_mission_binding', at: 1, taskId: '', missionId: '' })]
    );
    const brokenBindingsData = await callStatus(brokenBindings.host, brokenBindings.mission.id);
    expect(brokenBindingsData.mission?.phase).toBe('awaiting_review');
    expect(brokenBindingsData.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(brokenBindingsData.mission?.lineage_reevaluation?.detail).toContain('读不到账');
    expect(getMissionDeliveryMergeReceiptReader()?.(brokenBindings.mission.id)).toBeNull();
  });

  test('③ 无待复核候选 ⇒ 不读盘、登记处原样不动（读路径不许变成 IO 热点）', async () => {
    const { store, mission, dataDir, host } = await setup({ toReview: false });
    expect(missionOf(store, mission.id)?.phase).toBe('running');
    // 哨兵读口：读面若重登记就会换掉它（引用相等 = 没碰）。
    const sentinel = () => null;
    setMissionDeliveryMergeReceiptReader(sentinel);
    // 账本里有本可放行的证据 —— 但板上没有待复核候选，读面不许去读它。
    await writeLedgers(
      dataDir,
      [auditLine({ taskId: 't-gone', mergeCommit: '1c8040b3' })],
      [bindingLine('t-gone', mission.id)]
    );
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));

    const data = await callStatus(host, mission.id);

    expect(data.mission?.phase).toBe('running');
    expect(getMissionDeliveryMergeReceiptReader()).toBe(sentinel);
  });

  test('③ 宿主没挂重评口 ⇒ 不读盘、登记处原样不动（重评整路缺席）', async () => {
    const { store, mission, dataDir } = await setup();
    const sentinel = () => null;
    setMissionDeliveryMergeReceiptReader(sentinel);
    await writeLedgers(
      dataDir,
      [auditLine({ taskId: 't-gone', mergeCommit: '1c8040b3' })],
      [bindingLine('t-gone', mission.id)]
    );
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const bareHost: McpHost = createCoreMcpHost({ store, dataDir });

    const data = await callStatus(bareHost, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(getMissionDeliveryMergeReceiptReader()).toBe(sentinel);
  });

  test('③ 宿主没有 dataDir ⇒ 读口回 null（读不到账 ≠ 没有账），不关单、看板照常出', async () => {
    setMissionMergeCommitProbe(probeOf({ '1c8040b3': 'ancestor' }));
    const { store, mission, host } = await setup();
    // 哨兵读口：没有 dataDir 也要**重登记**成回 null 的读口 —— 不许让上一任宿主的账留在登记处冒充本宿主的账。
    setMissionDeliveryMergeReceiptReader(() => [
      { taskId: 't-stale', mergeCommit: '1c8040b3', outcome: 'merged', at: 1 },
    ]);
    const hostWithoutDataDir: McpHost = { ...host, dataDir: undefined };

    const data = await callStatus(hostWithoutDataDir, mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(missionOf(store, mission.id)?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(data.mission?.lineage_reevaluation?.detail).toContain('读不到账');
    expect(getMissionDeliveryMergeReceiptReader()?.(mission.id)).toBeNull();
  });
});

describe('GitHub PR 合并后重启 · 真 git 第二父回执兜底', () => {
  test('本地 merge 非祖先、localMerge^2=feature head 且 head 在 origin/master ⇒ 真 mission_status 自动关单', async () => {
    const repo = await makeMergeRepo(true);
    const probe = installRealGitProbe(repo.repoDir);
    expect(repo.localMerge).not.toBe(repo.remoteMerge);
    expect(git(repo.repoDir, ['rev-parse', `${repo.localMerge}^2`])).toBe(repo.deliveryHead);
    expect(probe(repo.localMerge)).toBe('off-master');
    expect(probe(repo.deliveryHead)).toBe('ancestor');

    const beforeRestart = await setup();
    await writeLedgers(
      beforeRestart.dataDir,
      [auditLine({ taskId: 't-github-pr', mergeCommit: repo.localMerge })],
      [bindingLine('t-github-pr', beforeRestart.mission.id)]
    );
    const restarted = restartFixture(beforeRestart);

    const data = await callStatus(restarted.host, restarted.mission.id);

    expect(data.mission?.phase).toBe('done');
    expect(data.mission?.lineage_reevaluation?.code).toBe('auto-closed');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(true);
    expect(data.mission?.lineage_reevaluation?.detail).toContain(
      `本地合并提交 ${repo.localMerge} ↔ 交付 head ${repo.localMerge}^2`
    );
    expect(checkpoints(restarted.store, restarted.mission.id)).toContain(
      `本地合并提交 ${repo.localMerge} ↔ 交付 head ${repo.localMerge}^2`
    );
    expect(missionOf(restarted.store, restarted.mission.id)?.phase).toBe('done');
  });

  test('远端尚未并 feature：本地 merge 与第二父都不在 origin/master ⇒ 负例仍 awaiting_review', async () => {
    const repo = await makeMergeRepo(false);
    const probe = installRealGitProbe(repo.repoDir);
    expect(repo.remoteMerge).toBe(repo.base);
    expect(git(repo.repoDir, ['rev-parse', `${repo.localMerge}^2`])).toBe(repo.deliveryHead);
    expect(probe(repo.localMerge)).toBe('off-master');
    expect(probe(repo.deliveryHead)).toBe('off-master');

    const beforeRestart = await setup();
    await writeLedgers(
      beforeRestart.dataDir,
      [auditLine({ taskId: 't-not-on-remote', mergeCommit: repo.localMerge })],
      [bindingLine('t-not-on-remote', beforeRestart.mission.id)]
    );
    const restarted = restartFixture(beforeRestart);

    const data = await callStatus(restarted.host, restarted.mission.id);

    expect(data.mission?.phase).toBe('awaiting_review');
    expect(data.mission?.lineage_reevaluation?.code).toBe('no-auditable-merge-evidence');
    expect(data.mission?.lineage_reevaluation?.closed).toBe(false);
    expect(data.mission?.lineage_reevaluation?.detail).toContain(repo.localMerge);
    expect(data.mission?.lineage_reevaluation?.detail).toContain(`${repo.localMerge}^2`);
    expect(missionOf(restarted.store, restarted.mission.id)?.phase).toBe('awaiting_review');
    expect(checkpoints(restarted.store, restarted.mission.id)).not.toContain('血统重评自动关单');
  });
});
