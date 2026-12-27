/**
 * 文件职责：**「执行环消失的 running 任务」的管理出口**（@since task_1798300589217_37 ·
 *   mission_43 R2）—— `stratix_task_cancel` 的孤儿收尾面。
 *
 * 事故形状（2026-12-26，task_1798292976774_8 · 真机实证）：steer 遇 busy ⇒ 重投 12 次耗尽 ⇒
 *   指令退回受理表 ⇒ 执行环随轮消失 ⇒ 追加指令死信 ⇒ **任务长期 running**：既没有执行体，
 *   也没有管理出口 —— `stratix_task_cancel` 拒 `task_not_cancellable`（「本进程没有执行现场」）
 *   ⇒ 父会话只能干等重启对账。
 *
 * 钉的三件事：
 *   ① 执行环消失的 running 任务 ⇒ cancel **不再**拒 `task_not_cancellable`：按孤儿收尾落
 *      **既有**终态 failed，失败原因带契约前缀 ⇒ 失败码反推 `execution_body_lost`；
 *   ② 已按孤儿收过尾的任务 ⇒ 重复 cancel 是**同一次收尾的第二次观测**（幂等），不是「又停一次」；
 *   ③ 组合根接线守卫：执行体在场探针必须挂进**两个** MCP 宿主（公共端点 + 副驾端点）——
 *      探针缺席 ⇒ 事实恒「判不了」⇒ ① 整路不生效（这正是上轮的接线缺口）。
 *
 * 判据只有引擎那一份（@stratix-rts/task-engine 的 `classifyExecutionSite` /
 *   `isOrphanSettlementEligible`）；本文件只喂事实、走真实工具收口（core 任务写面）。
 */

import * as fs from 'fs';
import * as path from 'path';

import { ORPHAN_EXECUTION_FAILURE_CODE, ORPHAN_EXECUTION_FAILURE_PREFIX, taskFailureCode } from '@stratix-rts/task-engine';

import { emitCommand } from '../../../core/bus';
import { createCoreRuntime } from '../../../core/runtime';
import { createStore, type CoreStore } from '../../../core/store';
import { createTaskManager } from '../../../core/task';
import { DEFAULT_INSTANCE_ID, type WorldState } from '../../../core/types';
import type { TaskResultService } from '../../../app/services/task-result';
import { createCoreMcpHost } from '../context';
import { McpToolError } from '../envelope';
import { taskCancelTool } from '../tools/task';
import type { McpHost } from '../types';

function makeStore(): CoreStore {
  return createStore({
    characters: [
      {
        id: 'ch_kimi',
        name: 'Kimi',
        persona: '你是 Kimi',
        level: 7,
        experience: 120,
        agentKind: 'kimi',
      },
    ],
    units: [
      {
        id: 'unit_kimi',
        name: 'Kimi',
        status: 'idle',
        missionId: null,
        power: 0,
        characterId: 'ch_kimi',
        online: true,
      },
    ],
    activeInstanceId: DEFAULT_INSTANCE_ID,
  } as Partial<WorldState>);
}

/** 结果读口：明确回报「没有进行中的自循环」（缺省信封 ⇒ evaluation = null）。 */
function makeTaskResults(): TaskResultService {
  const envelope = {
    taskId: 'task_x',
    characterId: 'ch_kimi',
    instanceId: null,
    driver: null,
    status: 'running',
    failureCode: null,
    workspace: null,
    changes: { files: [], untracked: [] },
    verification: { commands: [], passed: 0, failed: 0, skipped: 0 },
    artifacts: { files: [] },
    dependsOn: [],
    blockedBy: null,
    segments: [],
    evaluation: null,
  };
  return {
    get: async () => envelope,
    list: async () => ({ tasks: [], nextCursor: null }),
    wait: async () => null,
  } as unknown as TaskResultService;
}

describe('执行环消失的 running 任务：cancel 管理出口（mission_43 R2）', () => {
  let store: CoreStore;
  let stopRuntime: () => void;

  beforeEach(() => {
    store = makeStore();
    const runtime = createCoreRuntime({ store });
    stopRuntime = runtime.start();
  });

  afterEach(() => {
    stopRuntime();
  });

  /**
   * 造「执行环消失」的现场：任务写着 running，但本进程没有它的执行现场
   * （app 层 stopTask 的既有结局 = `no-active-run`；app 层探针 = `gone`）。
   */
  function makeRingGoneHost(): McpHost {
    return createCoreMcpHost({
      store,
      dispatch: emitCommand,
      taskResults: makeTaskResults(),
      // app 层 stopTask 的既有结局：状态说在跑、本进程没有执行现场。
      stopTask: async (taskId: string) => ({
        ok: false as const,
        code: 'no-active-run' as const,
        status: 'running' as const,
        message: `任务「${taskId}」在本进程没有执行现场，无法受控停止`,
      }),
      // app 层 taskExecutionSite 的既有语义：派单式任务、本进程没有现场 ⇒ gone。
      taskExecutionSite: async () => 'gone',
    });
  }

  it('① 执行环消失 ⇒ cancel 不再拒 task_not_cancellable：按孤儿收尾落 failed（execution_body_lost）', async () => {
    const manager = createTaskManager({ store });
    const task = manager.assignTask({ characterId: 'ch_kimi', prompt: '执行环消失的活' });
    expect(task).not.toBeNull();
    const taskId = task!.id;
    expect(manager.startTask(taskId)).not.toBeNull();
    expect(store.getState().tasks?.find((entry) => entry.id === taskId)?.status).toBe('running');

    const host = makeRingGoneHost();
    const result = await taskCancelTool.handler({ task_id: taskId }, host);
    const envelope = result.structuredContent as {
      ok: boolean;
      data: {
        task_id: string;
        status: string;
        previous_status: string;
        stopped: boolean;
        orphan_settled: boolean;
        idempotent: boolean;
        reason: string;
      };
    };
    expect(envelope.ok).toBe(true);
    // 不是「停不掉」：孤儿收尾面给出既有终态 failed（不新增相位）。
    expect(envelope.data.status).toBe('failed');
    expect(envelope.data.previous_status).toBe('running');
    expect(envelope.data.stopped).toBe(true);
    expect(envelope.data.orphan_settled).toBe(true);
    expect(envelope.data.idempotent).toBe(false);
    // 失败原因带契约前缀 ⇒ 失败码反推 execution_body_lost（失败码词表不加新词）。
    expect(envelope.data.reason.startsWith(ORPHAN_EXECUTION_FAILURE_PREFIX)).toBe(true);
    // 真的落库了（core 任务写面）：相位 failed + 失败码 execution_body_lost。
    const failed = store.getState().tasks?.find((entry) => entry.id === taskId);
    expect(failed?.status).toBe('failed');
    expect(taskFailureCode({ status: failed!.status, output: failed!.output })).toBe(
      ORPHAN_EXECUTION_FAILURE_CODE,
    );
  });

  it('② 已按孤儿收过尾 ⇒ 重复 cancel 是幂等观测（不再拒 task_not_cancellable，也不二次收尾）', async () => {
    const manager = createTaskManager({ store });
    const task = manager.assignTask({ characterId: 'ch_kimi', prompt: '已收尾的活' });
    expect(task).not.toBeNull();
    const taskId = task!.id;
    expect(manager.startTask(taskId)).not.toBeNull();
    const host = makeRingGoneHost();

    const first = await taskCancelTool.handler({ task_id: taskId }, host);
    const firstData = (first.structuredContent as { data: { status: string } }).data;
    expect(firstData.status).toBe('failed');

    // 第二次 cancel：同一次收尾的第二次观测 ⇒ 幂等成功，不是「又停一次」。
    const second = await taskCancelTool.handler({ task_id: taskId }, host);
    const secondData = (second.structuredContent as {
      data: { status: string; idempotent: boolean; orphan_settled: boolean };
    }).data;
    expect(secondData.idempotent).toBe(true);
    expect(secondData.orphan_settled).toBe(true);
    expect(secondData.status).toBe('failed');
  });

  it('③ 判不了的现场 ⇒ 维持既有拒绝措辞（宁可不收，不可误杀正在跑的活儿）', async () => {
    const manager = createTaskManager({ store });
    const task = manager.assignTask({ characterId: 'ch_kimi', prompt: '判不了的活' });
    expect(task).not.toBeNull();
    const taskId = task!.id;
    expect(manager.startTask(taskId)).not.toBeNull();
    // 探针答「unknown」⇒ 事实判不了 ⇒ 不按孤儿收尾。
    const host = createCoreMcpHost({
      store,
      dispatch: emitCommand,
      taskResults: makeTaskResults(),
      stopTask: async (taskId: string) => ({
        ok: false as const,
        code: 'no-active-run' as const,
        status: 'running' as const,
        message: `任务「${taskId}」在本进程没有执行现场，无法受控停止`,
      }),
      taskExecutionSite: async () => 'unknown',
    });

    await expect(taskCancelTool.handler({ task_id: taskId }, host)).rejects.toBeInstanceOf(
      McpToolError,
    );
    // 状态没被改写（判不了就不收）。
    expect(store.getState().tasks?.find((entry) => entry.id === taskId)?.status).toBe('running');
  });
});

describe('组合根接线守卫：执行体在场探针挂进两个 MCP 宿主（mission_43 R2）', () => {
  const source = fs.readFileSync(
    path.join(__dirname, '..', '..', 'index.ts'),
    'utf8',
  );

  it('公共端点与副驾端点都挂上探针（探针缺席 ⇒ ① 整路不生效：事实恒「判不了」）', () => {
    const wirings = source.match(/\.\.\.\(taskExecutionSite \? \{ taskExecutionSite \} : \{\}\),/g);
    expect(wirings).not.toBeNull();
    // 两个端点各一处（公共 /mcp + 副驾 /mcp/copilot）——同一把尺子。
    expect(wirings).toHaveLength(2);
  });

  it('探针的权威实现是 app 层 task-service（执行环那一份语义）', () => {
    expect(source).toContain('const taskExecutionSite = service.taskService?.taskExecutionSite');
  });
});
