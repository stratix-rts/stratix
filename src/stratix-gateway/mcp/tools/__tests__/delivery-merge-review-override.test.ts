/**
 * 文件职责：**假红裁决通道**（`stratix_delivery_merge review_override=true + review_evidence`，
 *   @since task_1798567595020_35）的契约测试。
 *
 * 事故形态（task_1798565207495_26 · 2026-12-30）：验收命令
 *   `test -n "$(git status --porcelain docs/ reports/)"` 在 worker 按合同提交后**恒空** ⇒ G2
 *   `verification_failed` 假红；交付内容完整（父会话 diff 抽查通过），但 merge 窄门把
 *   verification_failed 列入显式拒绝 ⇒ 只剩整轮 R2 零内容重交付。
 *
 * 钉住七件事：
 *   1. **对照组逐字不变**：不给 override ⇒ verification_failed 交付照拒（错误码 / 错误正文与既有
 *      用例同款）、零 git 动作、零台账；
 *   2. **override 开门**：review_override=true + 完整 review_evidence ⇒ 同一份信封并回成功，回执带
 *      `review_override`（来源 / 复核人 / 抽查范围 / 理由），合并端口收到 reviewOverride 上下文；
 *   3. **台账 append-only 留痕**：台账行多一个 reviewOverride 附加键（R2 互斥口径下 override
 *      只直调走正门默认档；默认档的 deliveredFromFailed:true 逐字不变）；
 *   4. **任务事件留痕**：任务挂了编组 ⇒ mission.checkpoint 记一条 review_override 事实（并回提交 +
 *      证据）；already_merged（没并上）不留；没挂编组静默跳过；
 *   5. **窄口**：override 只开 verification_failed 形态那一支 —— 其余失败码（write_scope_violation）、
 *      红证据原因不是 verification_failed、快照未成形 ⇒ 照拒（正文不变，details 带不适用原因）；
 *      门本来就放行 ⇒ override 不被消费、不留痕（留痕只记事实）；
 *   6. **形状把关**：缺证据 / 只给证据 / 表外键 / 空字段 / 超长 / 与 rescue 同给 ⇒ invalid_arguments，
 *      且发生在碰合并端口之前；
 *   7. **wire 形状**：经方言层（驼峰 ↔ 下划线双拼写）到 handler 的嵌套键 sampled_scope 往返不漂。
 *
 * 输入：隔离的 fake McpHost（taskResults / drivers / dataDir / deliveryLineage / mergeDelivery 替身 /
 *   dispatchCommand 记账）。
 * 输出：jest 断言。
 * 禁止事项：不打桩 git —— 拒收路径必须零 git 动作（合并端口被碰即炸）；不在测试里另写判据。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { TaskResultEnvelope } from '../../../../app/services/task-result';
import { createMemoryTaskDriverStateStore, createTaskDriverService } from '../../../../app/services/task-driver';
import { createStore } from '../../../../core/store';
import type { CharacterTask } from '../../../../core/types';
import { normalizeArgumentSpelling } from '../../arg-spelling';
import { McpToolError } from '../../envelope';
import { DEFAULT_MCP_TOOLS } from '../../server';
import type { DeliveryMergeReceipt, DeliveryReviewOverrideEvidence } from '../../../service/delivery-merge-node';
import type { JsonSchemaObject, McpHost } from '../../types';
import { collectSnakeArgKeys, withDialect } from '../../dialect';
import {
  DELIVERY_MERGES_AUDIT_FILE_NAME,
  MAX_REVIEW_EVIDENCE_CODE_POINTS,
  REVIEW_OVERRIDE_SOURCE,
  deliveryMergeTool,
} from '../orchestration';

// 夹具临时目录登记处：mkdtemp 出来的**真实路径**登记在这里，afterEach 统一删。
// 不删「字面前缀」—— mkdtemp 带随机后缀，rmSync('<前缀>-') 对不存在的路径静默成功，
// 每跑一轮漏一棵（/tmp inode 危机主力，见 reports/weak-model/task_1798585993122_3.md）。
const CREATED_TMP_DIRS: string[] = [];

/** 建一棵临时目录并登记真实路径；用完由 afterEach 删。 */
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  CREATED_TMP_DIRS.push(dir);
  return dir;
}

const INSTANCE = 'project-override';
const DRIVER = 'xunji';
const BASE_COMMIT = 'a'.repeat(40);
const HEAD_COMMIT = 'b'.repeat(40);
const MERGE_COMMIT = 'c'.repeat(40);
const TASK_ID = 'task_false_red_merge';
const BRANCH = 'stratix/task_false_red_merge';

const EVIDENCE = {
  reviewer: '寻迹（父会话）',
  sampled_scope: 'docs/rubric/agent_acceptance_presets.md 全文 + docs/MCP-SPEC.md 增量 2 行 + tests/contract 未动',
  reason: '验收命令 test -n "$(git status --porcelain docs/ reports/)" 在 worker 提交后恒空，红的是命令不是交付',
} as const;

interface JsonlRow {
  [key: string]: unknown;
}

function readJsonl(dataDir: string, fileName: string): JsonlRow[] {
  return readFileSync(path.join(dataDir, fileName), 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as JsonlRow);
}

/**
 * task_26 形态的 failed 信封：快照已成形 + 任务失败码 verification_failed + g2 段红
 * （status=failed、failureCode=verification_failed —— G2 失败码优先级链落到它，写范围 / 体积守卫都已过）。
 */
function falseRedEnvelope(patch: Partial<TaskResultEnvelope> = {}): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    status: 'failed',
    characterId: 'ch_zhaoye',
    instanceId: INSTANCE,
    driver: DRIVER,
    goalTitle: 'MCP 面派单预设补契约测试网',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    failureCode: 'verification_failed',
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/false-red',
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      wipCommit: null,
    },
    postMortem: null,
    g2: {
      status: 'failed',
      failureCode: 'verification_failed',
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      changes: ['docs/rubric/agent_acceptance_presets.md', 'docs/MCP-SPEC.md'],
      verification: [{
        command: 'npm run typecheck',
        exitCode: 0,
        passed: true,
        failed: 0,
        skipped: 0,
        logPath: '/tmp/log',
      }, {
        command: 'test -n "$(git status --porcelain docs/ reports/)"',
        exitCode: 1,
        passed: false,
        failed: 1,
        skipped: 0,
        logPath: '/tmp/log',
      }],
      auditPath: '/tmp/g2',
    },
    ...patch,
  } as unknown as TaskResultEnvelope;
}

interface MergeCall {
  branch: string;
  baseCommit: string;
  headCommit: string | null;
  reviewOverride?: DeliveryReviewOverrideEvidence | null;
}

interface HostOptions {
  readonly envelope: TaskResultEnvelope;
  /** 世界态里挂不挂这条任务（挂了带 missionId ⇒ checkpoint 留痕有归属）。 */
  readonly attachMission?: boolean;
  readonly mergeCalls?: MergeCall[];
  /** 合并端口替身的结局（缺省 merged）。 */
  readonly outcome?: DeliveryMergeReceipt['outcome'];
}

interface Setup {
  readonly host: McpHost;
  readonly dataDir: string;
  readonly commands: Array<{ type: string; missionId?: string; note?: string }>;
  readonly mergeCalls: MergeCall[];
}

function setup(options: HostOptions): Setup {
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim(INSTANCE, DRIVER);
  const store = createStore({ activeInstanceId: INSTANCE });
  if (options.attachMission) {
    const task: CharacterTask = {
      id: TASK_ID,
      characterId: 'ch_zhaoye',
      prompt: '假红交付',
      status: 'failed',
      createdAt: 1_000,
      startedAt: 1_050,
      endedAt: 1_200,
      output: '',
      missionId: 'mission_false_red',
    } as CharacterTask;
    store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), task] }));
  }
  const dataDir = makeTempDir('stratix-review-override-');
  const commands: Array<{ type: string; missionId?: string; note?: string }> = [];
  const mergeCalls = options.mergeCalls ?? [];
  const outcome = options.outcome ?? 'merged';
  const host = {
    getWorldState: () => store.getState(),
    drivers,
    defaultDriver: DRIVER,
    dataDir,
    dispatchCommand: (command: { type: string; missionId?: string; note?: string }) => {
      commands.push(command);
    },
    deliveryLineage: (head: string, base: string): boolean | null => {
      if (head === HEAD_COMMIT && base === BASE_COMMIT) return false;
      if (head === MERGE_COMMIT && base === BASE_COMMIT) return true;
      return null;
    },
    mergeDelivery: async (input: {
      branch: string;
      baseCommit: string;
      headCommit?: string | null;
      reviewOverride?: DeliveryReviewOverrideEvidence | null;
    }) => {
      mergeCalls.push({
        branch: input.branch,
        baseCommit: input.baseCommit,
        headCommit: input.headCommit ?? null,
        ...(input.reviewOverride ? { reviewOverride: input.reviewOverride } : {}),
      });
      return {
        outcome,
        mergeCommit: outcome === 'merged' ? MERGE_COMMIT : null,
        branch: input.branch,
        baseCommit: input.baseCommit,
        detail: outcome === 'already_merged' ? '幂等' : null,
        scene: null,
      } satisfies DeliveryMergeReceipt;
    },
    taskResults: {
      wait: async () => null,
      get: async (taskId: string) => (taskId === options.envelope.taskId ? options.envelope : null),
      list: async () => ({ tasks: [], nextCursor: null }),
    },
  } as unknown as McpHost;
  return { host, dataDir, commands, mergeCalls };
}

/**
 * 直调 handler（缺省带 instance=本夹具的副本 id —— 作用域闸 `inInstanceScope` 要对得上信封的 instanceId）。
 */
async function callData(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const result = (await deliveryMergeTool.handler({ instance: INSTANCE, ...args }, host)) as {
    structuredContent: { ok: boolean; data: Record<string, unknown> };
  };
  expect(result.structuredContent.ok).toBe(true);
  return result.structuredContent.data;
}

async function callRejected(
  host: McpHost,
  args: Record<string, unknown>,
): Promise<McpToolError> {
  let caught: unknown = null;
  try {
    await deliveryMergeTool.handler({ instance: INSTANCE, ...args }, host);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(McpToolError);
  return caught as McpToolError;
}

const OVERRIDE_ARGS = { review_override: true, review_evidence: EVIDENCE } as const;

afterEach(() => {
  for (const dir of CREATED_TMP_DIRS.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('对照组：不给 override ⇒ verification_failed 交付照拒（行为逐字不变）', () => {
  it('merge_failed=true 不带 override ⇒ illegal_transition 点名 verification_failed + 零 git 动作 + 零台账', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host, dataDir } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const error = await callRejected(host, { task_id: TASK_ID, merge_failed: true });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('verification_failed');
    expect(error.message).toContain('不给并回');
    expect(error.details).toBeUndefined();
    expect(mergeCalls).toHaveLength(0);
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });

  it('直调默认档不带 override ⇒ 同样照拒', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const error = await callRejected(host, { task_id: TASK_ID });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('verification_failed');
    expect(mergeCalls).toHaveLength(0);
  });
});

describe('A 通道：review_override + review_evidence ⇒ 强开并回 + 三处留痕', () => {
  it('override 直调 ⇒ 走正门默认档并回成功，回执带 review_override 事实，端口收到复核上下文', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const data = await callData(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    expect(data).toEqual(expect.objectContaining({
      task_id: TASK_ID,
      status: 'merged',
      source: 'delivered-from-failed',
      merge_commit: MERGE_COMMIT,
      review_override: {
        source: REVIEW_OVERRIDE_SOURCE,
        reviewer: EVIDENCE.reviewer,
        sampled_scope: EVIDENCE.sampled_scope,
        reason: EVIDENCE.reason,
        override_failure_code: 'verification_failed',
      },
    }));
    expect(mergeCalls).toEqual([{
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      reviewOverride: {
        reviewer: EVIDENCE.reviewer,
        sampledScope: EVIDENCE.sampled_scope,
        reason: EVIDENCE.reason,
      },
    }]);
  });

  it('台账行记 override 事实（append-only：merged 账 + reviewOverride 附加键）', async () => {
    const { host, dataDir } = setup({ envelope: falseRedEnvelope() });

    await callData(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      kind: 'delivery_merge',
      actor: DRIVER,
      taskId: TASK_ID,
      mergeCommit: MERGE_COMMIT,
      outcome: 'merged',
      reviewOverride: {
        source: REVIEW_OVERRIDE_SOURCE,
        reviewer: EVIDENCE.reviewer,
        sampledScope: EVIDENCE.sampled_scope,
        reason: EVIDENCE.reason,
        overrideFailureCode: 'verification_failed',
      },
    }));
    // 直调默认档的既有附加键形状不变：deliveredFromFailed:true 与 reviewOverride 并存。
    expect(rows[0]).toEqual(expect.objectContaining({ deliveredFromFailed: true }));
  });

  it('override 与 merge_failed=true 同给 ⇒ invalid_arguments（R2 互斥：与 rescue / merge_failed / supersede 都互斥）', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const error = await callRejected(host, { task_id: TASK_ID, merge_failed: true, ...OVERRIDE_ARGS });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('review_override 与 rescue / merge_failed / supersede 不能同时给');
    expect(mergeCalls).toHaveLength(0);
  });

  it('override 与 rescue=true 同给 ⇒ invalid_arguments（互斥照 supersede 先例）', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const error = await callRejected(host, { task_id: TASK_ID, rescue: true, ...OVERRIDE_ARGS });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('review_override 与 rescue / merge_failed / supersede 不能同时给');
    expect(mergeCalls).toHaveLength(0);
  });

  it('override 与 supersede=true 同给 ⇒ invalid_arguments（互斥照 supersede 先例）', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const error = await callRejected(host, { task_id: TASK_ID, supersede: true, ...OVERRIDE_ARGS });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('review_override 与 rescue / merge_failed / supersede 不能同时给');
    expect(mergeCalls).toHaveLength(0);
  });

  it('override 直调默认档 ⇒ source=delivered-from-failed，台账 deliveredFromFailed:true 与 reviewOverride 并存（零回归钉）', async () => {
    const { host, dataDir } = setup({ envelope: falseRedEnvelope() });

    const data = await callData(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    expect(data).toEqual(expect.objectContaining({
      status: 'merged',
      source: 'delivered-from-failed',
      review_override: expect.objectContaining({ source: REVIEW_OVERRIDE_SOURCE, reviewer: EVIDENCE.reviewer }),
    }));
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({
      outcome: 'merged',
      deliveredFromFailed: true,
      reviewOverride: expect.objectContaining({ reviewer: EVIDENCE.reviewer, sampledScope: EVIDENCE.sampled_scope }),
    }));
  });

  it('任务事件留痕：任务挂了编组 ⇒ mission.checkpoint 记 override 事实（并回提交 + 复核人 / 抽查范围 / 理由）', async () => {
    const { host, commands } = setup({ envelope: falseRedEnvelope(), attachMission: true });

    await callData(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    // 两条 checkpoint：既有「并回事实」留痕（noteFailedMergeCheckpoint，文案逐字不变）+ 本单的 override 事实。
    const checkpoints = commands.filter((command) => command.type === 'mission.checkpoint');
    expect(checkpoints).toHaveLength(2);
    const overrideNotes = checkpoints.filter((command) => String(command.note).includes(`${REVIEW_OVERRIDE_SOURCE} 显式裁决并回`));
    expect(overrideNotes).toHaveLength(1);
    expect(overrideNotes[0].missionId).toBe('mission_false_red');
    const note = String(overrideNotes[0].note);
    expect(note).toContain(`${REVIEW_OVERRIDE_SOURCE} 显式裁决并回`);
    expect(note).toContain(`任务=${TASK_ID}`);
    expect(note).toContain(`并回提交=${MERGE_COMMIT}`);
    expect(note).toContain(`复核人=${EVIDENCE.reviewer}`);
    expect(note).toContain(`抽查范围=${EVIDENCE.sampled_scope}`);
    expect(note).toContain(`理由=${EVIDENCE.reason}`);
    expect(note).toContain('任务保持 failed');
    // 行首不撞血统检查点标记（读侧判据见 core/mission/lineage.ts）。
    expect(note.startsWith('交付血统检查：')).toBe(false);
  });

  it('任务没挂编组 ⇒ checkpoint 静默跳过（零放大），并回与台账照旧', async () => {
    const { host, dataDir, commands } = setup({ envelope: falseRedEnvelope() });

    const data = await callData(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    expect(data.status).toBe('merged');
    expect(commands).toHaveLength(0);
    expect(readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME)).toHaveLength(1);
  });

  it('already_merged（没并上）⇒ 回执带 override 事实但不记 checkpoint（留痕只记真的并上了的事实）', async () => {
    const { host, commands } = setup({ envelope: falseRedEnvelope(), attachMission: true, outcome: 'already_merged' });

    const data = await callData(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    expect(data).toEqual(expect.objectContaining({
      status: 'already_merged',
      review_override: expect.objectContaining({ source: REVIEW_OVERRIDE_SOURCE }),
    }));
    expect(commands).toHaveLength(0);
  });
});

describe('窄口：override 只开 verification_failed 形态那一支', () => {
  it('失败码是 write_scope_violation ⇒ 照拒（正文不变）+ details 点名不适用 + 零 git 动作', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host, dataDir } = setup({
      envelope: falseRedEnvelope({
        failureCode: 'write_scope_violation',
        g2: { ...(falseRedEnvelope().g2 as object), failureCode: 'write_scope_violation' },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    const error = await callRejected(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toBe('任务 task_false_red_merge 的交付被门禁或人工否决（write_scope_violation）—— 不给并回');
    expect(error.details).toEqual({
      review_override: { applied: false, why: expect.stringContaining('只对 verification_failed 形态开放') },
    });
    expect(mergeCalls).toHaveLength(0);
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });

  it('失败码是 verification_failed 但红证据原因不是它 ⇒ 照拒 + details 点名 + 零 git 动作', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({
      envelope: falseRedEnvelope({
        g2: { ...(falseRedEnvelope().g2 as object), failureCode: 'size_limit_exceeded' },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    const error = await callRejected(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    // 判序与既有路径一致：先 ②（任务失败码在否决集合里且 override 开不了）⇒ ② 的正文先出。
    expect(error.code).toBe('illegal_transition');
    expect(error.message).toBe('任务 task_false_red_merge 的交付被门禁或人工否决（verification_failed）—— 不给并回');
    expect(error.details).toEqual({
      review_override: { applied: false, why: expect.stringContaining('size_limit_exceeded') },
    });
    expect(mergeCalls).toHaveLength(0);
  });

  it('快照未成形 + override ⇒ 仍拒（资格门 ① 不因 override 放宽）', async () => {
    const mergeCalls: MergeCall[] = [];
    const base = falseRedEnvelope();
    const { host } = setup({
      envelope: falseRedEnvelope({
        workspace: { ...(base.workspace as object), headCommit: BASE_COMMIT },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
    });

    const error = await callRejected(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    expect(error.code).toBe('illegal_transition');
    expect(error.message).toContain('没留下交付快照');
    expect(mergeCalls).toHaveLength(0);
  });

  it('两道门本来就放行（非门禁红失败码 + 验尸绿）⇒ override 不被消费：照常并回、回执与台账不带 override 留痕', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host, dataDir, commands } = setup({
      envelope: falseRedEnvelope({
        failureCode: 'nonzero_exit',
        g2: null,
        postMortem: {
          status: 'passed',
          failureCode: null,
          baseCommit: BASE_COMMIT,
          headCommit: HEAD_COMMIT,
          changes: ['reports/delivery.md'],
          verification: [],
          auditPath: '/tmp/post-mortem',
        },
      } as Partial<TaskResultEnvelope>),
      mergeCalls,
      attachMission: true,
    });

    const data = await callData(host, { task_id: TASK_ID, ...OVERRIDE_ARGS });

    expect(data.status).toBe('merged');
    expect(data).not.toHaveProperty('review_override');
    expect(mergeCalls).toEqual([{ branch: BRANCH, baseCommit: BASE_COMMIT, headCommit: HEAD_COMMIT }]);
    expect(mergeCalls[0]).not.toHaveProperty('reviewOverride');
    const rows = readJsonl(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty('reviewOverride');
    expect(commands.filter((command) => String(command.note ?? '').includes(REVIEW_OVERRIDE_SOURCE))).toHaveLength(0);
  });
});

describe('形状把关：invalid_arguments 发生在碰合并端口之前', () => {
  it.each([
    ['缺 review_evidence', { review_override: true }],
    ['只给 review_evidence 不给开关', { review_evidence: EVIDENCE }],
    ['开关 false 却给了证据', { review_override: false, review_evidence: EVIDENCE }],
    ['表外键', { review_override: true, review_evidence: { ...EVIDENCE, extra: 'x' } }],
    ['字段缺失', { review_override: true, review_evidence: { reviewer: 'a', reason: 'b' } }],
    ['字段空白', { review_override: true, review_evidence: { ...EVIDENCE, reviewer: '   ' } }],
    ['字段类型错', { review_override: true, review_evidence: { ...EVIDENCE, reviewer: 42 } }],
    ['字段超长', { review_override: true, review_evidence: { ...EVIDENCE, reason: '长'.repeat(MAX_REVIEW_EVIDENCE_CODE_POINTS + 1) } }],
    ['证据不是对象', { review_override: true, review_evidence: ['x'] }],
  ])('%s ⇒ invalid_arguments + 零 git 动作', async (_label, args) => {
    const mergeCalls: MergeCall[] = [];
    const { host, dataDir } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const error = await callRejected(host, { task_id: TASK_ID, ...args });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('review_');
    expect(mergeCalls).toHaveLength(0);
    expect(existsSync(path.join(dataDir, DELIVERY_MERGES_AUDIT_FILE_NAME))).toBe(false);
  });

  it('字段恰好等于码点上限 ⇒ 放行（上限按码点算，含多字节字符）', async () => {
    const { host } = setup({ envelope: falseRedEnvelope() });

    const data = await callData(host, {
      task_id: TASK_ID,
      review_override: true,
      review_evidence: { ...EVIDENCE, reason: '理'.repeat(MAX_REVIEW_EVIDENCE_CODE_POINTS) },
    });

    expect(data.status).toBe('merged');
  });

  it('review_override 与 rescue=true 同给 ⇒ invalid_arguments（发生在碰合并端口之前）', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({ envelope: falseRedEnvelope(), mergeCalls });

    const error = await callRejected(host, { task_id: TASK_ID, rescue: true, ...OVERRIDE_ARGS });

    expect(error.code).toBe('invalid_arguments');
    expect(error.message).toContain('review_override 与 rescue / merge_failed / supersede 不能同时给');
    expect(mergeCalls).toHaveLength(0);
  });

  it('广播 schema：两个新入参都是可选项（required 只有 task_id），证据对象封闭且三字段必填', () => {
    const schema = deliveryMergeTool.inputSchema as JsonSchemaObject;
    const properties = schema.properties ?? {};
    expect(schema.required).toEqual(['task_id']);
    expect(properties.review_override).toEqual(expect.objectContaining({ type: 'boolean', default: false }));
    expect(properties.review_evidence).toEqual(expect.objectContaining({
      type: 'object',
      additionalProperties: false,
      required: ['reviewer', 'sampled_scope', 'reason'],
    }));
  });
});

describe('wire 形状：经方言层（驼峰 ↔ 下划线双拼写）到 handler 的嵌套键不漂', () => {
  it('下划线 wire 形状 → 归一 → 方言回转 → handler 读到 sampled_scope', async () => {
    const mergeCalls: MergeCall[] = [];
    const { host } = setup({ envelope: falseRedEnvelope(), mergeCalls });
    const dialectTool = withDialect(deliveryMergeTool, collectSnakeArgKeys(DEFAULT_MCP_TOOLS));
    // 协议边界两步：拼写归一（snake → camel，逐层）+ 方言回转（camel → 实现内部 snake，逐层）。
    const normalized = normalizeArgumentSpelling(dialectTool.inputSchema as JsonSchemaObject, {
      task_id: TASK_ID,
      instance: INSTANCE,
      review_override: true,
      review_evidence: { reviewer: '甲', sampled_scope: '乙', reason: '丙' },
    });
    expect(normalized.args).toEqual(expect.objectContaining({
      reviewOverride: true,
      reviewEvidence: { reviewer: '甲', sampledScope: '乙', reason: '丙' },
    }));

    const result = (await dialectTool.handler(normalized.args, host)) as {
      structuredContent: { ok: boolean; data: Record<string, unknown> };
    };
    expect(result.structuredContent.ok).toBe(true);
    expect(result.structuredContent.data.review_override).toEqual(expect.objectContaining({
      source: REVIEW_OVERRIDE_SOURCE,
      reviewer: '甲',
      sampled_scope: '乙',
      reason: '丙',
    }));
    expect(mergeCalls[0].reviewOverride).toEqual({ reviewer: '甲', sampledScope: '乙', reason: '丙' });
  });

  it('广播面只有驼峰拼写（下划线拼写一个都不许剩）', () => {
    const dialectTool = withDialect(deliveryMergeTool, collectSnakeArgKeys(DEFAULT_MCP_TOOLS));
    const properties = (dialectTool.inputSchema as JsonSchemaObject).properties ?? {};
    expect(Object.keys(properties)).toEqual(expect.arrayContaining(['reviewOverride', 'reviewEvidence']));
    expect(Object.keys(properties)).not.toContain('review_override');
    expect(Object.keys(properties)).not.toContain('review_evidence');
    const evidence = properties.reviewEvidence as JsonSchemaObject;
    expect(Object.keys(evidence.properties ?? {})).toEqual(['reviewer', 'sampledScope', 'reason']);
  });
});
