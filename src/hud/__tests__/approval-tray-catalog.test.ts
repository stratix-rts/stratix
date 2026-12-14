/**
 * 单测（node 环境）：**战场审批门清单**的纯视图模型（@since task_1797266284879_67 · mission_74）。
 *
 * 覆盖派单要求 ④（并把「只收 awaiting_approval」这条契约钉死）：
 *   ① 非 awaiting_approval 的任务**一条都不进**清单（queued / running / completed / failed / cancelled）；
 *   ② 排序 = 先到先批（createdAt 升序，同刻按 taskId 升序 ⇒ 同状态必得同清单）；
 *   ③ 角色名只从 core 的 characters 读；查不到退回 characterId（不编名字）；
 *   ④ 驳回语义（§六-3）：驳回**保持** awaiting_approval ⇒ 条目仍在清单里，多出 rejected 留痕读数；
 *   ⑤ 渲染指纹：读数不变 ⇒ 指纹不变（perf：core 全量广播时不重建 DOM）。
 */

import type { CharacterTask, WorldState } from '../../core/types';
import {
  APPROVAL_TRAY_HEADLINE,
  APPROVAL_TRAY_NO_PLAN_LABEL,
  approvalTraySignature,
  deriveApprovalTray,
} from '../components/battlefield-approval-tray/approval-tray-catalog';

const NOW = 1_700_000_000_000;

function task(partial: Partial<CharacterTask> & { id: string; characterId: string }): CharacterTask {
  return {
    prompt: '实现战场审批入口',
    status: 'awaiting_approval',
    createdAt: NOW - 1000,
    startedAt: NOW - 900,
    endedAt: null,
    output: '',
    ...partial,
  };
}

function worldState(tasks: CharacterTask[], characters: WorldState['characters'] = []): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters,
    notices: [],
    links: [],
    messages: [],
    tasks,
  };
}

const character = {
  id: 'ch-1',
  name: '砚青',
  persona: '受控实验执行员',
  level: 4,
  experience: 540,
} as WorldState['characters'][number];

describe('战场审批门清单 · 纯视图模型', () => {
  test('抬头用术语表里的「审批门」', () => {
    expect(APPROVAL_TRAY_HEADLINE).toBe('审批门');
    expect(APPROVAL_TRAY_NO_PLAN_LABEL).toBe('未提交计划');
  });

  test('只有 awaiting_approval 进清单；别的相位一条都不进（契约：仅 awaiting 可批准/驳回）', () => {
    const tasks: CharacterTask[] = [
      task({ id: 't-queued', characterId: 'ch-1', status: 'queued' }),
      task({ id: 't-running', characterId: 'ch-1', status: 'running' }),
      task({ id: 't-awaiting', characterId: 'ch-1', status: 'awaiting_approval' }),
      task({ id: 't-completed', characterId: 'ch-1', status: 'completed', endedAt: NOW }),
      task({ id: 't-failed', characterId: 'ch-1', status: 'failed', endedAt: NOW }),
      task({ id: 't-cancelled', characterId: 'ch-1', status: 'cancelled', endedAt: NOW }),
    ];

    const model = deriveApprovalTray(worldState(tasks));

    expect(model.count).toBe(1);
    expect(model.items.map((item) => item.taskId)).toEqual(['t-awaiting']);
  });

  test('排序 = 先到先批；同刻按 taskId 升序（确定性）', () => {
    const tasks: CharacterTask[] = [
      task({ id: 't-c', characterId: 'ch-1', createdAt: NOW - 100 }),
      task({ id: 't-a', characterId: 'ch-1', createdAt: NOW - 300 }),
      task({ id: 't-b', characterId: 'ch-1', createdAt: NOW - 300 }),
    ];

    const model = deriveApprovalTray(worldState(tasks));

    expect(model.items.map((item) => item.taskId)).toEqual(['t-a', 't-b', 't-c']);
  });

  test('角色名取 core 的 characters；查不到退回 characterId（不编名字）', () => {
    const tasks = [
      task({ id: 't-known', characterId: 'ch-1' }),
      task({ id: 't-unknown', characterId: 'ch-ghost' }),
    ];

    const model = deriveApprovalTray(worldState(tasks, [character]));

    expect(model.items[0]?.characterName).toBe('砚青');
    expect(model.items[1]?.characterName).toBe('ch-ghost');
  });

  test('驳回保持待批：条目仍在清单里，并带 rejected 留痕读数（§六-3）', () => {
    const tasks = [
      task({ id: 't-rejected', characterId: 'ch-1', rejectedAt: NOW - 10, resubmissionCount: 2 }),
    ];

    const model = deriveApprovalTray(worldState(tasks));

    expect(model.count).toBe(1);
    expect(model.items[0]).toMatchObject({ taskId: 't-rejected', rejected: true, resubmissionCount: 2 });
  });

  test('标题 = 指令摘要（与 agent-panel 同一套 truncateTaskSummary：剥 ATX 标题记号后截断）；计划摘要取 plan 首行；无 plan ⇒ 空串', () => {
    const tasks = [
      task({
        id: 't-1',
        characterId: 'ch-1',
        prompt: '## 实现战场审批入口\n补一个常驻入口并跑门禁',
        plan: '一、读源码\n二、最小改动\n三、真实验证',
      }),
      task({ id: 't-2', characterId: 'ch-1', prompt: '另一条', plan: '' }),
    ];

    const model = deriveApprovalTray(worldState(tasks));

    // 标题记号被剥掉（清单里不出现 "## "），正文按摘要口径给全。
    expect(model.items[0]?.title).toBe('实现战场审批入口\n补一个常驻入口并跑门禁');
    expect(model.items[0]?.title).not.toContain('##');
    expect(model.items[0]?.planSummary).toBe('一、读源码');
    expect(model.items[1]?.planSummary).toBe('');
  });

  test('渲染指纹：读数不变 ⇒ 指纹不变；驳回留痕变化 ⇒ 指纹变', () => {
    const base = deriveApprovalTray(worldState([task({ id: 't-1', characterId: 'ch-1' })]));
    const same = deriveApprovalTray(worldState([task({ id: 't-1', characterId: 'ch-1' })]));
    const rejected = deriveApprovalTray(
      worldState([task({ id: 't-1', characterId: 'ch-1', rejectedAt: NOW - 10 })]),
    );
    const empty = deriveApprovalTray(worldState([]));

    expect(approvalTraySignature(base)).toBe(approvalTraySignature(same));
    expect(approvalTraySignature(base)).not.toBe(approvalTraySignature(rejected));
    expect(approvalTraySignature(empty)).toBe('empty');
  });

  test('空世界态 / 没有 tasks 字段 ⇒ 空清单，不抛错', () => {
    expect(deriveApprovalTray(null).count).toBe(0);
    expect(deriveApprovalTray(worldState([])).count).toBe(0);
    const noTasks = { ...worldState([]) } as WorldState;
    delete (noTasks as { tasks?: CharacterTask[] }).tasks;
    expect(deriveApprovalTray(noTasks).count).toBe(0);
  });
});
