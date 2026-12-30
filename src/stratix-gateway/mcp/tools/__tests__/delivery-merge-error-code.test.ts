/**
 * 文件职责：`stratix_delivery_merge` 的 **error_code 透传契约**（@since task_1798577558521_1）——
 *   落盘侧窄门回执（errorCode='branch_ref_not_in_merge_root'）经工具层映射成
 *   `illegal_transition` 时，`details.error_code` 必须带上（调用方可机读处置：搬 ref 后重发）；
 *   git 通用失败（回执不带 errorCode）⇒ `details` **没有** error_code 键（形状与引入前逐字一致）。
 *
 * 输入：隔离的 fake McpHost（completed 主路信封 + mergeDelivery 替身，替身直接回 failed 回执）。
 * 输出：jest 断言。
 * 禁止事项：不打桩 git —— 合并端口是替身，工具层零 git 动作（碰了即炸）。
 */

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { judgeDeliveryHeadTip } from '@stratix-rts/task-engine';
import type { TaskResultEnvelope } from '../../../../app/services/task-result';
import { createMemoryTaskDriverStateStore, createTaskDriverService } from '../../../../app/services/task-driver';
import { createStore } from '../../../../core/store';
import type { CharacterTask } from '../../../../core/types';
import { McpToolError } from '../../envelope';
import { DELIVERY_MERGES_AUDIT_FILE_NAME } from '../orchestration';
import type { DeliveryMergeReceipt } from '../../../service/delivery-merge-node';
import type { McpHost } from '../../types';
import { deliveryMergeTool } from '../orchestration';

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

const INSTANCE = 'project-error-code';
const DRIVER = 'xunji';
const BASE_COMMIT = 'a'.repeat(40);
const HEAD_COMMIT = 'b'.repeat(40);
const TASK_ID = 'task_error_code_pass';
const BRANCH = 'stratix/task_error_code_pass';

/** completed 主路信封：快照成形 + G2 全绿（门禁证据足以放行合并）。 */
function passedEnvelope(): TaskResultEnvelope {
  return {
    taskId: TASK_ID,
    status: 'completed',
    characterId: 'ch_zhaoye',
    instanceId: INSTANCE,
    driver: DRIVER,
    goalTitle: 'error_code 透传契约',
    createdAt: 1000,
    startedAt: 1100,
    endedAt: 1200,
    timing: { durationMs: 100, completedAt: 1200 },
    workspace: {
      path: '/tmp/wsp/error-code',
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      wipCommit: null,
    },
    postMortem: null,
    g2: {
      status: 'passed',
      baseCommit: BASE_COMMIT,
      headCommit: HEAD_COMMIT,
      changes: ['src/demo.ts'],
      verification: [{
        command: 'npm run typecheck',
        exitCode: 0,
        passed: true,
        failed: 0,
        skipped: 0,
        logPath: '/tmp/log',
      }],
      auditPath: '/tmp/g2',
    },
  } as unknown as TaskResultEnvelope;
}

interface Setup {
  readonly host: McpHost;
  readonly dataDir: string;
}

function setup(receipt: DeliveryMergeReceipt): Setup {
  const drivers = createTaskDriverService({ store: createMemoryTaskDriverStateStore() });
  drivers.claim(INSTANCE, DRIVER);
  const store = createStore({ activeInstanceId: INSTANCE });
  const task: CharacterTask = {
    id: TASK_ID,
    characterId: 'ch_zhaoye',
    prompt: 'error_code 透传',
    status: 'completed',
    createdAt: 1_000,
    startedAt: 1_050,
    endedAt: 1_200,
    output: '',
  } as CharacterTask;
  store.setState((state) => ({ ...state, tasks: [...(state.tasks ?? []), task] }));
  const dataDir = makeTempDir('stratix-merge-error-code-');
  const host = {
    getWorldState: () => store.getState(),
    drivers,
    defaultDriver: DRIVER,
    dataDir,
    dispatchCommand: () => undefined,
    deliveryLineage: (): boolean | null => null,
    mergeDelivery: async (input: { branch: string; baseCommit: string }) => ({
      ...receipt,
      branch: input.branch,
      baseCommit: input.baseCommit,
    }),
    taskResults: {
      wait: async () => null,
      get: async (taskId: string) => (taskId === TASK_ID ? passedEnvelope() : null),
      list: async () => ({ tasks: [], nextCursor: null }),
    },
  } as unknown as McpHost;
  return { host, dataDir };
}

async function callRejected(host: McpHost): Promise<McpToolError> {
  let caught: unknown = null;
  try {
    await deliveryMergeTool.handler({ instance: INSTANCE, task_id: TASK_ID }, host);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(McpToolError);
  return caught as McpToolError;
}

afterEach(() => {
  for (const dir of CREATED_TMP_DIRS.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('delivery_merge 失败回执的 error_code 透传', () => {
  it('① 窄门死因（errorCode=branch_ref_not_in_merge_root）⇒ details.error_code 原样带出', async () => {
    const { host } = setup({
      outcome: 'failed',
      mergeCommit: null,
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      detail: '交付分支引用不在合并根 /root 里（refs/heads/x 缺席）。先在合并根执行 git fetch …',
      scene: '/root',
      errorCode: 'branch_ref_not_in_merge_root',
    });

    const error = await callRejected(host);

    expect(error.code).toBe('illegal_transition');
    expect(error.details).toBeDefined();
    expect(error.details?.error_code).toBe('branch_ref_not_in_merge_root');
    expect(error.details?.scene).toBe('/root');
    expect(error.details?.branch).toBe(BRANCH);
    expect(error.details?.base_commit).toBe(BASE_COMMIT);
    expect(error.details?.task_id).toBe(TASK_ID);
    expect(error.retryable).toBe(false);
  });

  it('② git 通用失败（回执不带 errorCode）⇒ details 没有 error_code 键（形状逐字不变）', async () => {
    const { host } = setup({
      outcome: 'failed',
      mergeCommit: null,
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      detail: '合并冲突（CONFLICT content）',
      scene: '/root',
    });

    const error = await callRejected(host);

    expect(error.code).toBe('illegal_transition');
    expect(error.details).toBeDefined();
    expect('error_code' in (error.details ?? {})).toBe(false);
    expect(error.details?.scene).toBe('/root');
  });

  it('③ 登记头 ↔ 分支 tip 分叉（并回资格门）⇒ details.error_code=delivery_head_tip_diverged，且台账零行', async () => {
    // 合并端口**不会**被派（拒绝发生在动手前）—— 回执给什么都无所谓，这里给「本会并成」的那笔。
    const { host } = setup({
      outcome: 'merged',
      mergeCommit: 'c'.repeat(40),
      branch: BRANCH,
      baseCommit: BASE_COMMIT,
      detail: null,
      scene: null,
    });
    // 同一份 verdict（判定只此一份，在 @stratix-rts/task-engine；git 探测在 gateway 组合根）。
    const diverged = judgeDeliveryHeadTip({
      branch: BRANCH,
      registeredHead: HEAD_COMMIT,
      branchTip: 'e'.repeat(40),
      uniqueCommitCount: 2,
      changedFiles: ['reports/weak-model/task_head_tip.md'],
      alreadyOnBaseline: false,
      sameTreeAsMergePoint: false,
    });
    const hostWithProbe = { ...host, deliveryHeadTip: () => diverged } as McpHost;

    const error = await callRejected(hostWithProbe);

    expect(error.code).toBe('illegal_transition');
    expect(error.details?.error_code).toBe('delivery_head_tip_diverged');
    expect(error.details?.registered_head).toBe(HEAD_COMMIT);
    expect(error.details?.branch_tip).toBe('e'.repeat(40));
    expect(error.details?.unique_commit_count).toBe(2);
    expect(error.details?.changed_files).toEqual(['reports/weak-model/task_head_tip.md']);
    // 台账零行：拒绝发生在任何台账写入之前（账本先写、审计后记的纪律不破）。
    const auditFile = path.join(host.dataDir as string, DELIVERY_MERGES_AUDIT_FILE_NAME);
    expect(existsSync(auditFile) ? readFileSync(auditFile, 'utf8').trim() : '').toBe('');
  });
});
