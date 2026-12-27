/**
 * 文件职责：**任务侧阻塞提问状态位 · 读面可见 + 裁决解除**（@since task_1798143989943_23 ·
 *   mission_1798043221356_38「运行中任务的 blocking 问题仅靠父会话轮询拾取」）——
 *   任务记录上的「等人回答」位（pipeline.stage = needs_copilot + pipeline.question）必须能被
 *   派单方在 `stratix_task_status` 上**直接看见**（`blocked` 恒有键 + `pending_question` 段），
 *   且裁决（steer 回答）落下后位立即回落 —— 状态位无死态。
 *
 * 与 pending_questions 的对账口径（两个读数不同源，各钉各的）：
 *   · `pending_questions` = 工作区盘面文件 `.stratix-scratch/contract-question.json` 的实时读数
 *     （worker 写文件的第一拍就看得见，泵拾取前也在）；
 *   · `blocked` / `pending_question` = **任务记录**上的派生位（泵/worker 协议把问题抬进任务
 *     之后才挂起）。两条读数对账：文件已答而位仍挂 = 泵还没拍到清位那一拍。
 *
 * 夹具：真 store（世界态优先读面）+ 真 taskStatusTool 链路 —— 判据不 mock：位置位/清位
 *   都走 task-engine 的 `pipelineAfterQuestion` / `pipelineAfterSteerAnswer`（生产同款），
 *   status 读口只投影（判据单源：pendingBlockingQuestionOfTask）。
 *
 * 禁止事项：不调真 CLI、不碰运行实例、不 mock 数据库；读面零写盘（本文件不建工作区、
 *   不落提问文件 —— 盘面读数是 task-status-pending-questions.test.ts 那份夹具钉的）。
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  PIPELINE_STAGE_NEEDS_COPILOT,
  pipelineAfterQuestion,
  pipelineAfterSteerAnswer,
  type CharacterTask,
  type TaskPipeline,
} from '@stratix-rts/task-engine';
import { createStore, type CoreStore } from '../../../../core/store';
import { destroyDatabase, initializeDatabase } from '../../../../stratix-database';

import { createCoreMcpHost } from '../../context';
import type { McpHost } from '../../types';
import { taskStatusTool } from '../task';

const T0 = Date.now();
const SYSTEM_TMP_ROOT = '/tmp';
const TASK_ID = 'task_blocked_question_probe';
const QUESTION_TEXT = '落点 src/hud 不在合同的 allowedPaths 里，能扩域吗？';

interface ToolEnvelope {
  readonly ok: boolean;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly code: string; readonly message?: string };
}

/** 工具 handler 的回执（envelope）；工具抛错时由调用方兜住。 */
async function callStatus(host: McpHost, args: Record<string, unknown>): Promise<ToolEnvelope> {
  try {
    const result = (await taskStatusTool.handler(args, host)) as {
      structuredContent?: ToolEnvelope;
    };
    return result.structuredContent ?? { ok: false };
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String((error as { code: unknown }).code)
        : 'unknown';
    return { ok: false, error: { code } };
  }
}

describe('stratix_task_status · 任务侧阻塞提问状态位：提问可见 + 裁决解除（task_1798143989943_23）', () => {
  let root: string;

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(SYSTEM_TMP_ROOT, 'stratix-blocked-question-'));
    await initializeDatabase({ dataDir: root });
  });

  afterAll(() => {
    destroyDatabase();
    fs.rmSync(root, { recursive: true, force: true });
  });

  /** 真 store：世界态里放一条任务（status 工具的优先读面）。 */
  function makeHost(task: CharacterTask): McpHost {
    const store: CoreStore = createStore();
    store.setState((state) => ({ ...state, tasks: [task] }));
    return createCoreMcpHost({ store });
  }

  /** 跑一次 status 并取回 data（失败即抛 —— 读面契约不该靠「回执看着像成功」蒙混）。 */
  async function statusData(host: McpHost): Promise<Record<string, unknown>> {
    const envelope = await callStatus(host, { task_id: TASK_ID });
    expect(envelope.ok).toBe(true);
    expect(envelope.data).toBeDefined();
    return envelope.data as Record<string, unknown>;
  }

  /** running 任务（pipeline 由调用方给 —— 置位/清位都走引擎的生产路径）。 */
  function runningTask(pipeline: TaskPipeline | undefined): CharacterTask {
    return {
      id: TASK_ID,
      characterId: 'ch_probe',
      prompt: '阻塞提问状态位读面探针',
      status: 'running',
      createdAt: T0,
      startedAt: T0 + 1_000,
      endedAt: null,
      output: '',
      ...(pipeline !== undefined ? { pipeline } : {}),
    };
  }

  it('① 提问可见：worker 协议置位（pipelineAfterQuestion）后 status 立即带出 blocked + pending_question', async () => {
    const pipeline = pipelineAfterQuestion(
      { stage: 'implementing', attempts: 1 },
      { text: QUESTION_TEXT, assumption: '若被拒，改动内联进合同内文件。', askedAt: T0 + 2_000 },
      true,
    );
    expect(pipeline.stage).toBe(PIPELINE_STAGE_NEEDS_COPILOT);
    const host = makeHost(runningTask(pipeline));
    const data = await statusData(host);

    expect(data.blocked).toBe(true);
    expect(data.pending_question).toEqual({
      text: QUESTION_TEXT,
      assumption: '若被拒，改动内联进合同内文件。',
      asked_at: T0 + 2_000,
    });
    expect(data.status).toBe('running');
  });

  it('② 裁决解除：steer 回答清位（pipelineAfterSteerAnswer）后 blocked 落回 false（无死状态位）', async () => {
    const pipeline = pipelineAfterSteerAnswer(
      pipelineAfterQuestion(
        { stage: 'implementing', attempts: 1 },
        { text: QUESTION_TEXT, askedAt: T0 + 2_000 },
        true,
      ),
    );
    expect(pipeline.stage).not.toBe(PIPELINE_STAGE_NEEDS_COPILOT);
    const host = makeHost(runningTask(pipeline));
    const data = await statusData(host);

    expect(data.blocked).toBe(false);
    expect(data.pending_question).toBeNull();
  });

  it('③ 恒有键：无 pipeline / 非阻塞提问（阶段不动）/ 非 running ⇒ blocked=false + pending_question=null', async () => {
    const noPipeline = await statusData(makeHost(runningTask(undefined)));
    expect(noPipeline.blocked).toBe(false);
    expect(noPipeline.pending_question).toBeNull();

    const nonBlocking = await statusData(
      makeHost(
        runningTask(
          pipelineAfterQuestion({ stage: 'implementing', attempts: 1 }, { text: QUESTION_TEXT, askedAt: T0 + 3_000 }, false),
        ),
      ),
    );
    expect(nonBlocking.blocked).toBe(false);
    expect(nonBlocking.pending_question).toBeNull();

    const notRunning = await statusData(
      makeHost({ ...runningTask(undefined), status: 'completed', endedAt: T0 + 9_000 }),
    );
    expect(notRunning.blocked).toBe(false);
    expect(notRunning.pending_question).toBeNull();
  });
});
