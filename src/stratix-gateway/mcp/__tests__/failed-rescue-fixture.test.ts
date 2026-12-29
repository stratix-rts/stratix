/**
 * 文件职责：failed 交付的收割出路「fixture 四态」钉子（SPEC mission_1797814575958_7 · R2 返修）——
 *   上轮 task_1797812968636_3 落了实现（judgeFailedRescue 台账+血统双证判定、stratix_delivery_merge
 *   的 rescue=true 窄门、stratix_task_discard_delivery 的台账冲突拒收）；本轮 task_1797822358372_3
 *   修鸡蛋死锁 —— 判定扩成**两梯**：台账有账走台账梯（口径不变），台账没账走探针直证梯
 *   （信封交付分支头在当前基线血统上 ⇒ 已并回可证，mergeCommit 采信封 head）。
 *
 * 四态（替身注入，不碰真仓）：
 *   ① failed 已并回：rescue=true ⇒ 补录成功 —— 台账多一行 outcome=merged，台账读口 /
 *      未并回清单的排除立即生效，全程零 git 动作（合并端口被碰即炸）；
 *   ② failed 未并回：rescue=true 仍拒（illegal_transition，错误码与文案 hint 逐字钉死）；
 *      台账有账但探针证不出（不在当前基线血统）同样拒 —— 双证缺一不可；
 *   ③ completed 路径逐字不变：rescue 缺省照走合并主路，回执不带 source 键（既有用例零改动的旁证）；
 *   ④ discard 对「failed 且已并回」给台账冲突拒收（文案含台账里的 merge_commit，废弃账本零落盘）；
 *      failed 未并回（失败现场已落盘）照收 —— 冲突门不误伤合法废弃。
 *
 * 输入：隔离的 fake McpHost（taskResults / drivers / dataDir / deliveryLineage 探针替身）
 *   + 临时 dataDir（真台账文件，按写侧 appendAuditLine 同形状预置行）。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不打桩 git —— 救援补录与废弃标记都不许碰合并端口（端口被调 ⇒ 测试当场失败）；
 *   2. 不在测试里另写「并没并回」的规则 —— 判据只有实现里那一份（judgeFailedRescue / 探针）。
 *
 * @since task_1797822358372_3（2026-12-21 · mission_1797821540087_2）：⑤ ⑥ ⑦ 三态 ——
 *   ⑤ 无台账首行+已并回（信封 head 在血统）⇒ rescue 补录成功（死锁窄门的真契约）；
 *   ⑥ 无台账+未并回（head 不在血统 / 判不了）⇒ 拒收文案与 hint 逐字不变；
 *   ⑦ 探针判不了（null）≠ 已并回 —— 不猜结论，拒收照旧。
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { TaskResultEnvelope } from '../../../app/services/task-result';
import { createMemoryTaskDriverStateStore, createTaskDriverService } from '../../../app/services/task-driver';
import { DEFAULT_INSTANCE_ID } from '../../../core/types';
import type { DeliveryMergeReceipt } from '../../service/delivery-merge-node';
import { createStore } from '../../../core/store';
import type { McpHost } from '../types';
import { McpToolError } from '../envelope';
import { readDeliveryMergeLedger } from '../tools/delivery-merge-ledger';
import {
  DELIVERY_DISCARD_AUDIT_FILE_NAME,
  DELIVERY_DISCARDS_FILE_NAME,
  deliveryDiscardTool,
  unmergedDeliveriesTool,
} from '../tools/governance';
import { DELIVERY_MERGES_AUDIT_FILE_NAME, deliveryMergeTool } from '../tools/orchestration';

/** 活跃副本与活跃 driver（defaultDriver = 活跃身份 ⇒ 不传 driver 入参也过鉴权，审计 actor 即它）。
 *  副本用缺省沙盒口径：merge / discard / unmerged 三个工具的缺省作用域都与它对齐，替身零特判。 */
const INSTANCE = DEFAULT_INSTANCE_ID;
const DRIVER = 'xunji';
/** 交付三提交指称：基线 / 信封 head / 台账记下的真并回提交（cherry-pick 形态：head 永不在血统上）。 */
const BASE_COMMIT = 'a'.repeat(40);
const HEAD_COMMIT = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
/** 对照组的交付头（独立 commit）：与本任务无共享血统，探针判「未并回」留在清单里。 */
const OTHER_HEAD_COMMIT = 'd'.repeat(40);
const TASK_ID = 'task_rescue_1';
const BRANCH = 'autopilot/rescue';

interface JsonlRow {
  [key: string]: unknown;
}

function readJsonl(dataDir: string, fileName: string): JsonlRow[] {
  return readFileSync(path.join(dataDir, fileName), 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as JsonlRow);
}

/** failed 信封：failed 也留 workspace（保留工作区语义）—— 救援与废弃判定都按形状读它。 */
function failedEnvelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    status: 'failed',
    characterId: 'ch_kimi',
    instanceId: INSTANCE,
    driver: DRIVER,
    goalTitle: 'failed 收割出路 fixture',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/rescue',
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      wipCommit: null,
    },
    ...patch,
  } as unknown as TaskResultEnvelope;
}

/** completed 信封（带过门的 G2 证据）—— 未并回双胞胎与 completed 主路用。 */
function completedEnvelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    ...failedEnvelope(patch),
    status: 'completed',
    g2: {
      status: 'passed',
      failureCode: null,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      changes: [],
      verification: [{ command: 'npm run typecheck', exitCode: 0, passed: true, failed: 0, skipped: 0, logPath: '/tmp/log' }],
      auditPath: '/tmp/g2-audit',
    },
  } as unknown as TaskResultEnvelope;
}

/** 台账行（写侧 appendAuditLine 同形状：camelCase 键、kind=delivery_merge、只认 merged/already_merged）。 */
function ledgerRow(patch: { readonly taskId?: string; readonly outcome?: string } = {}): string {
  return JSON.stringify({
    kind: 'delivery_merge',
    at: 1_700_000_000_000,
    actor: 'father-session',
    taskId: patch.taskId ?? TASK_ID,
    branch: BRANCH,
    baseCommit: BASE_COMMIT,
    mergeCommit: MERGE_COMMIT,
    outcome: patch.outcome ?? 'merged',
  });
}

interface RescueHostOptions {
  /** 主信封：taskResults.get 按 taskId 命中它（merge / discard 的取信封口）。 */
  readonly envelope: TaskResultEnvelope;
  /** 读侧扫描窗：taskResults.list(view=done) 返回它们（未并回清单的扫描口）。 */
  readonly scanWindow?: readonly TaskResultEnvelope[];
  /** 探针替身：`head→base` 键 → true/false；缺键 = 判不了（null，与三态 unknown 档同口径）。 */
  readonly lineage?: Readonly<Record<string, boolean>>;
  /** 预置台账行（写侧同形状）；不给 = 没账（台账读口 missing）。 */
  readonly ledgerLines?: readonly string[];
  /** 缺省合并端口被碰即炸（零 git 动作断言）；completed 主路用例换成真回执。 */
  readonly mergeDelivery?: (input: { readonly branch: string; readonly baseCommit: string }) => Promise<DeliveryMergeReceipt>;
}

/** 双 host 同 dataDir：rescue 写下的台账行，读侧（同 dataDir 双胞胎）立即消费 —— 「排除立即生效」钉在这里。 */
function makeRescueHosts(options: RescueHostOptions): {
  readonly host: McpHost;
  readonly twinHost: McpHost;
  readonly dataDir: string;
} {
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim(INSTANCE, DRIVER);
  const store = createStore({ activeInstanceId: INSTANCE });
  const dataDir = makeTempDir('stratix-rescue-fixture-');
  if (options.ledgerLines && options.ledgerLines.length > 0) {
    writeFileSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME), options.ledgerLines.join('\n') + '\n', 'utf8');
  }
  const verdicts = options.lineage ?? {};
  const probe = (head: string, base: string): boolean | null => verdicts[`${head}→${base}`] ?? null;
  const taskResultsFor = (envelope: TaskResultEnvelope | null, window: readonly TaskResultEnvelope[]): McpHost['taskResults'] =>
    ({
      wait: async () => null,
      get: async (taskId: string) => (envelope && taskId === envelope.taskId ? envelope : null),
      list: async (filter: { view?: string }) =>
        filter.view === 'done'
          ? { tasks: window, nextCursor: null }
          : { tasks: [], nextCursor: null },
    }) as McpHost['taskResults'];
  const mergeDelivery =
    options.mergeDelivery ??
    (async (): Promise<DeliveryMergeReceipt> => {
      throw new Error('救援/废弃 fixture 不许跑 git：补录只记账，合并端口被碰即败');
    });
  const baseHost = {
    getWorldState: () => store.getState(),
    drivers,
    defaultDriver: DRIVER,
    dataDir,
    deliveryLineage: probe,
    mergeDelivery,
  };
  return {
    host: { ...baseHost, taskResults: taskResultsFor(options.envelope, []) } as unknown as McpHost,
    twinHost: { ...baseHost, taskResults: taskResultsFor(null, options.scanWindow ?? []) } as unknown as McpHost,
    dataDir,
  };
}

async function callData(
  tool: { handler(args: Record<string, unknown>, host: McpHost): Promise<unknown> | unknown },
  host: McpHost,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = (await tool.handler(args, host)) as {
    structuredContent: { ok: boolean; data: Record<string, unknown> };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

/** 在 dataDir 下落一份失败现场（discard 的前置门：delivery.json / workspace.diff 任一份在盘上）。 */
function plantFailureScene(dataDir: string, fileName: 'delivery.json' | 'workspace.diff'): void {
  mkdirSync(path.join(dataDir, 'task-artifacts', TASK_ID), { recursive: true });
  writeFileSync(path.join(dataDir, 'task-artifacts', TASK_ID, fileName), '{}\n', 'utf8');
}

/**
 * @since task_1798585993122_3（mission_1798580513017_12）：夹具临时目录登记处。
 * 此前 afterEach 删的是不带随机后缀的字面前缀（force:true 静默成功）⇒ 每跑一轮漏一棵
 * （/tmp 实测积 2,522 棵）。现在删的就是建出来的那棵。
 */
const CREATED_TMP_DIRS: string[] = [];

function makeTempDir(prefix: string): string {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  CREATED_TMP_DIRS.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of CREATED_TMP_DIRS.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe('failed 交付的收割出路 · fixture 四态（SPEC mission_1797814575958_7）', () => {
  it('① failed 已并回：rescue=true 补台账 —— 回执 source=failed_rescued，台账多一行 outcome=merged，读口与未并回清单立即排除，零 git 动作', async () => {
    // 同信封双面：写侧 host 用 failed 信封走 rescue 补录；读侧 host 把同一交付「若是 completed」
    //   的双胞胎（task_rescue_1）与一份台账没账的真未并回对照组（task_rescue_other）放进扫描窗
    //   （未并回清单只扫 completed 信封 —— failed 在资格筛就判 unknown，不进判定）。
    const otherEnvelope = completedEnvelope({ taskId: 'task_rescue_other' });
    const scanned = [
      completedEnvelope(),
      // 对照组独立交付头（本任务 head 的血统判定不得外溢到它头上）。
      { ...otherEnvelope, workspace: { ...otherEnvelope.workspace, headCommit: OTHER_HEAD_COMMIT } } as unknown as TaskResultEnvelope,
    ];
    const { host, twinHost, dataDir } = makeRescueHosts({
      envelope: failedEnvelope(),
      scanWindow: scanned,
      lineage: {
        [`${HEAD_COMMIT}→${BASE_COMMIT}`]: false,
        [`${MERGE_COMMIT}→${BASE_COMMIT}`]: true,
        [`${OTHER_HEAD_COMMIT}→${BASE_COMMIT}`]: false,
      },
      // 预置台账只记主任务一笔（父会话已并回的既成账）：对照组不记账，靠探针 false 留在清单里。
      ledgerLines: [ledgerRow({})],
    });
    const before = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME).length;

    const data = await callData(deliveryMergeTool, host, { task_id: TASK_ID, rescue: true });

    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      source: 'failed_rescued',
      branch: BRANCH,
      base_commit: BASE_COMMIT,
      merge_commit: MERGE_COMMIT,
      audit_file: DELIVERY_MERGES_AUDIT_FILE_NAME,
    }));
    // 台账多一行：outcome=merged、actor=过鉴权身份、mergeCommit=台账原账那笔。
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(before + 1);
    expect(rows[rows.length - 1]).toEqual(expect.objectContaining({
      kind: 'delivery_merge',
      actor: DRIVER,
      taskId: TASK_ID,
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      mergeCommit: MERGE_COMMIT,
      outcome: 'merged',
    }));
    // 台账读口立即认账：同一 dataDir 重读，该任务命中台账条目。
    const ledger = await readDeliveryMergeLedger(dataDir);
    expect(ledger.state).toBe('ok');
    expect(ledger.records.get(TASK_ID)?.mergeCommit).toBe(MERGE_COMMIT);
    // 未并回清单立即排除：task_rescue_1 的台账补录后按台账提交判「在血统上」⇒ 不列；
    //   对照组 task_rescue_other 台账没账、信封 head 又不在血统 ⇒ 照列（排除双证缺一不可，
    //   清单一路不会被救援台账误伤）。
    const list = await callData(unmergedDeliveriesTool, twinHost, {});
    expect((list.items as Array<{ task_id: string }>).map((item) => item.task_id)).toEqual(['task_rescue_other']);
    expect(list.merged_excluded_count).toBe(1);
    expect(list.unmerged_count).toBe(1);
    expect(list.merge_ledger_state).toBe('ok');
  });

  it('② failed 未并回：rescue=true 仍拒 —— illegal_transition，错误码与文案 hint 逐字不变，零台账落盘', async () => {
    // 没台账、探针无证：三块证一块都没有。
    const { host, dataDir } = makeRescueHosts({ envelope: failedEnvelope() });
    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID, rescue: true }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    const error = caught as McpToolError;
    expect(error.code).toBe('illegal_transition');
    expect(error.message).toBe(`任务 ${TASK_ID} 已 failed，且没有「交付已并回基线」的证据 —— 没有可补录的账`);
    expect(error.hint).toBe(
      '补录的前提是并回**真的发生过**（合并台账有账且探针证实血统）——没并回的失败交付走 stratix_task_discard_delivery 废弃',
    );
    // 拒收零落盘：台账文件连建都没建。
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });

  it('② 补：台账有账但探针证不出（台账提交不在当前基线血统）⇒ rescue=true 同样拒 —— 双证缺一不可，不拿单账假绿', async () => {
    const { host } = makeRescueHosts({
      envelope: failedEnvelope(),
      lineage: { [`${MERGE_COMMIT}→${BASE_COMMIT}`]: false },
      ledgerLines: [ledgerRow({})],
    });
    await expect(deliveryMergeTool.handler({ task_id: TASK_ID, rescue: true }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
    });
  });

  it('③ completed 路径逐字不变：rescue 缺省照走合并主路（救援窄门不劫持 completed），回执不带 source 键、台账照记 outcome=merged', async () => {
    // 既有用例（orchestration.test.ts）零改动的旁证：无台账无探针的最小 host，主路行为与回执形状原样。
    const { host, dataDir } = makeRescueHosts({
      envelope: completedEnvelope(),
      mergeDelivery: async (input) => ({
        outcome: 'merged',
        mergeCommit: MERGE_COMMIT,
        branch: input.branch,
        baseCommit: input.baseCommit,
        detail: null,
        scene: null,
      }),
    });
    const data = await callData(deliveryMergeTool, host, { task_id: TASK_ID });
    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      branch: BRANCH,
      merge_commit: MERGE_COMMIT,
    }));
    // 主路回执没有救援键：source 只在 failed_rescued 回执出现。
    expect(data.source).toBeUndefined();
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ taskId: TASK_ID, outcome: 'merged', mergeCommit: MERGE_COMMIT }));
  });

  it('④ discard 对「failed 且已并回」给台账冲突拒收 —— 文案报出台账里的 merge_commit，废弃账本零落盘', async () => {
    const { host, dataDir } = makeRescueHosts({
      envelope: failedEnvelope(),
      lineage: { [`${MERGE_COMMIT}→${BASE_COMMIT}`]: true },
      ledgerLines: [ledgerRow({})],
    });
    // 失败现场已落盘（discard 的前置门）：现场在也过不了台账冲突门 —— 先过现场门、撞台账门。
    plantFailureScene(dataDir, 'delivery.json');
    let caught: unknown = null;
    try {
      await deliveryDiscardTool.handler({ task_id: TASK_ID, reason: '试着废弃一笔已并回的失败交付' }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    const error = caught as McpToolError;
    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain(`merge_commit=${MERGE_COMMIT}`);
    expect(error.message).toContain('已并回');
    // 冲突拒收零落盘：废弃账本与审计都没写。
    expect(existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
  });

  it('④ 补：failed 未并回（台账没账）且失败现场已落盘 ⇒ discard 照收 —— 冲突门不误伤合法废弃，回执带 task_status=failed', async () => {
    const { host, dataDir } = makeRescueHosts({ envelope: failedEnvelope() });
    plantFailureScene(dataDir, 'workspace.diff');
    const data = await callData(deliveryDiscardTool, host, { task_id: TASK_ID, reason: '失败交付未并回，宣告作废' });
    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'discarded',
      verdict: 'unknown',
      task_status: 'failed',
    }));
    expect(existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(true);
  });

  it('⑤ 鸡蛋死锁修复（task_1797822358372_3）：failed + 已并回（cherry-pick，信封 head 在基线血统上）+ 无台账首行 ⇒ rescue 探针直证补录成功，merge_commit 采信封 head，零 git 动作', async () => {
    // 产线形态：父会话手工 cherry-pick 并回交付头 —— 信封 head 恰在当前基线血统上，但台账
    //   写口只通 completed 主路与 rescue 成功后 ⇒ 手工并回的 failed 交付永远欠着首行账。
    //   旧判定要求「台账有账才开探针」⇒ 恒拒（真机 task_1797817991848_18 实证）；本态钉住
    //   梯二：没账 + head 在血统 ⇒ 补录成功。
    const { host, twinHost, dataDir } = makeRescueHosts({
      envelope: failedEnvelope(),
      scanWindow: (() => {
        const other = completedEnvelope({ taskId: 'task_rescue_other' });
        // 对照组独立交付头（本任务 head 的血统判定不得外溢到它头上）。
        return [{ ...other, workspace: { ...other.workspace, headCommit: OTHER_HEAD_COMMIT } } as unknown as TaskResultEnvelope];
      })(),
      // 无 ledgerLines —— 台账连文件都没有（missing，产线手工并回的真形态）。
      lineage: {
        [`${HEAD_COMMIT}→${BASE_COMMIT}`]: true,
        [`${MERGE_COMMIT}→${BASE_COMMIT}`]: false,
        [`${OTHER_HEAD_COMMIT}→${BASE_COMMIT}`]: false,
      },
    });
    const data = await callData(deliveryMergeTool, host, { task_id: TASK_ID, rescue: true });

    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      source: 'failed_rescued',
      branch: BRANCH,
      base_commit: BASE_COMMIT,
      // merge_commit = 探得的信封交付分支头（不是台账账目 —— 台账本来就没账）。
      merge_commit: HEAD_COMMIT,
      audit_file: DELIVERY_MERGES_AUDIT_FILE_NAME,
    }));
    // 台账多一行：outcome=merged、mergeCommit=信封 head（补的就是欠着的那笔首行账）。
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      kind: 'delivery_merge',
      actor: DRIVER,
      taskId: TASK_ID,
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      mergeCommit: HEAD_COMMIT,
      outcome: 'merged',
    }));
    // 台账读口立即认账（同 dataDir 重读）：排除事实从「没有账」变「已并回」。
    const ledger = await readDeliveryMergeLedger(dataDir);
    expect(ledger.state).toBe('ok');
    expect(ledger.records.get(TASK_ID)?.mergeCommit).toBe(HEAD_COMMIT);
    // 未并回清单立即排除（读侧 twin 同 dataDir）：双胞胎交付的信封 head 恰是新台账行的
    //   mergeCommit 且探针 true ⇒ 血统判定直接判 merged（台账排除还没参与，计数如实 0）；
    //   对照组照列 —— 排除面没有被死锁修复误伤。
    const list = await callData(unmergedDeliveriesTool, twinHost, {});
    expect((list.items as Array<{ task_id: string }>).map((item) => item.task_id)).toEqual(['task_rescue_other']);
    expect(list.merged_excluded_count).toBe(0);
  });

  it('⑥ 鸡蛋死锁修复的反面：failed + 未并回（信封 head 不在基线血统上）+ 无台账首行 ⇒ 拒收文案与 hint 逐字不变，零台账落盘', async () => {
    // 没账 + head 探明「不在血统」：探针直证也证不出已并回 ⇒ 拒收 —— 死锁修复不放水。
    const { host, dataDir } = makeRescueHosts({
      envelope: failedEnvelope(),
      lineage: { [`${HEAD_COMMIT}→${BASE_COMMIT}`]: false },
    });
    let caught: unknown = null;
    try {
      await deliveryMergeTool.handler({ task_id: TASK_ID, rescue: true }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    const error = caught as McpToolError;
    expect(error.code).toBe('illegal_transition');
    // 拒收文案逐字不变（本单红线：证不出 ⇒ 文案一个字不动）。
    expect(error.message).toBe(`任务 ${TASK_ID} 已 failed，且没有「交付已并回基线」的证据 —— 没有可补录的账`);
    expect(error.hint).toBe(
      '补录的前提是并回**真的发生过**（合并台账有账且探针证实血统）——没并回的失败交付走 stratix_task_discard_delivery 废弃',
    );
    // 拒收零落盘：台账文件连建都没建。
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });

  it('⑥ 补：探针判不了（head 不可达 / git 不可用 ⇒ null）≠ 已并回 —— 无台账首行时同样拒收，不猜结论', async () => {
    // 探针替身缺键 = null（与三态 unknown 档同口径）：证不出就拒，不把「判不了」当「已并回」。
    const { host } = makeRescueHosts({ envelope: failedEnvelope() });
    await expect(deliveryMergeTool.handler({ task_id: TASK_ID, rescue: true }, host)).rejects.toMatchObject({
      code: 'illegal_transition',
      message: `任务 ${TASK_ID} 已 failed，且没有「交付已并回基线」的证据 —— 没有可补录的账`,
    });
  });

  it('⑦ discard 对「无台账首行 + 信封 head 在血统（探针直证已并回）」的 failed 交付同样冲突拒收 —— 补录资格即废弃冲突资格，废弃账本零落盘', async () => {
    // 死锁修复后 judgeFailedRescue 梯二也能证得已并回 ⇒ discard 的台账冲突门对这批
    //   手工并回的 failed 交付同样拦得住（判定同一份实现，两侧消费方自动同口径）。
    const { host, dataDir } = makeRescueHosts({
      envelope: failedEnvelope(),
      lineage: { [`${HEAD_COMMIT}→${BASE_COMMIT}`]: true },
    });
    plantFailureScene(dataDir, 'delivery.json');
    let caught: unknown = null;
    try {
      await deliveryDiscardTool.handler({ task_id: TASK_ID, reason: '试着废弃一笔探针直证已并回的失败交付' }, host);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(McpToolError);
    const error = caught as McpToolError;
    expect(error.code).toBe('illegal_transition');
    // 冲突文案报出台账行的 merge_commit（= 梯二探得的信封 head）。
    expect(error.message).toContain(`merge_commit=${HEAD_COMMIT}`);
    expect(error.message).toContain('已并回');
    expect(existsSync(path.join(dataDir, DELIVERY_DISCARDS_FILE_NAME))).toBe(false);
    expect(existsSync(path.join(dataDir, DELIVERY_DISCARD_AUDIT_FILE_NAME))).toBe(false);
  });
});
