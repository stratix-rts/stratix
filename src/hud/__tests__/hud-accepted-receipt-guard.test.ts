/**
 * HUD「受理 ≠ 完成」守卫（task_1797451913016_14 / AGENT-COMPAT §8 P0 第 4 条 UI 消费遗留）。
 *
 * 背景：P0-4（merge 0e99f5f6）把受理事实落在 app 侧 transport ——
 *   `SpawnOptions.runId` 注入才发流首 `accepted` 受理事件（receipt.status 恒 'accepted'，
 *   src/app/services/cli-transport/runtime.ts:927-932）；语义钉点是「受理 ≠ 完成」：
 *   done 才是成功 settle、error 才是失败 settle（transport.ts:317-320）。
 *   HUD 消费这一刀在 P0-4 之后遗留（AGENT-COMPAT §8 P0 第 4 条进展注：「UI 消费
 *   （accepted 不显示为完成）不在本刀，待后续任务接线」）。
 *
 * 本守卫把审计结论（逐条证据见 docs/rubric/agent_task_1797451913016_14.md）钉成**可执行断言**：
 *   ① 源码级棘轮 —— HUD（demo 回放除外）零引用受理语义（accepted / runId）：
 *      HUD 根本不认识受理，就不可能把受理显示成完成；
 *   ② 看板状态列 —— 受理态/未知态落「异常阻断」列，**绝不**落「已完成」列；
 *   ③ 看板卡面文案 —— 受理态的文案不含「完成」；
 *   ④ 演示回放的 accepted 拍是「接单」（与 transport 受理**无关**的另一概念），不抬终态；
 *   ⑤ 任务输出面板的终态集合不含受理 —— 受理中不回落终态文案。
 *
 * why 这条守卫值得存在：审计结论写在报告里会随时间腐坏。钉成断言后，将来谁要把受理接进 HUD
 *   （AGENT-COMPAT §8 P0 第 4 条的后续刀），必须同时补上「受理词表独立于终态集」的语义，
 *   本守卫会先红给他看 —— 而不是等有人把受理画成「已完成」。
 *
 * why 演示回放要单列一条：demo-task-replay.ts 里的 'accepted' 是**任务接单节拍**
 *   （会话 entry kind='spawn'，标签「接单」），与 transport 的受理回执同形不同义 ——
 *   混淆这两者是本单审计里最容易踩的坑，故单独钉死它是「接单」且不抬终态。
 */

import fs from 'node:fs';
import path from 'node:path';

import type { TaskResultEnvelope } from '../../app/services/task-result';
import type { CharacterTask, TaskStatus } from '../../core/types';
import { resolveTaskBoard, taskBoardColumn } from '../panels/task-board-catalog';
import {
  buildDemoReplaySteps,
  DEMO_REPLAY_STAGE_LABELS,
  type DemoTaskReplayData,
} from '../components/demo-mode/demo-task-replay';
import { resolveTaskOutputDisplay } from '../components/task-output/task-output-catalog';

/** HUD 源码目录（守卫扫的就是它）。 */
const HUD_DIR = path.join(__dirname, '..');

/** 递归列出 HUD 下的 .ts 源文件（相对 HUD_DIR 的 posix 路径），跳过测试目录。 */
function hudSourceFiles(dir: string = HUD_DIR): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...hudSourceFiles(full));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(path.relative(HUD_DIR, full).split(path.sep).join('/'));
    }
  }
  return out.sort();
}

/** 受理态 —— core 的 TaskStatus 六值里没有它（packages/task-engine/src/types.ts:131-137）。 */
const ACCEPTED_STATUS = 'accepted' as TaskStatus;

function envelope(status: TaskStatus): TaskResultEnvelope {
  return {
    taskId: 't_accept',
    characterId: 'ch_neo',
    instanceId: 'wsp_alpha',
    driver: 'ui-test',
    status,
    failureCode: null,
    workspace: {
      path: '/tmp/t_accept',
      branch: 'stratix/t_accept',
      baseCommit: 'a'.repeat(40),
      headCommit: null,
      wipCommit: null,
    },
    changes: { files: [], untracked: [] },
    verification: {
      command: 'npm test',
      exitCode: 0,
      passed: 0,
      failed: 0,
      skipped: null,
      logPath: '/tmp/t_accept/test.log',
    },
    artifacts: {
      reportPath: null,
      rescueDir: null,
      diffPath: null,
      sessionLogPath: null,
    },
    dependsOn: [],
    blockedBy: null,
    segments: [],
  };
}

describe('HUD「受理 ≠ 完成」守卫（task_1797451913016_14）', () => {
  test('① 源码级棘轮：HUD 零引用 transport 受理语义（accepted / runId）', () => {
    const files = hudSourceFiles();
    expect(files.length).toBeGreaterThan(0);

    // 受理语义只允许出现在演示回放里（那里 'accepted' 是「接单」节拍，不是 transport 回执）。
    const withAccepted = files.filter((file) =>
      fs.readFileSync(path.join(HUD_DIR, file), 'utf8').includes('accepted'),
    );
    expect(withAccepted).toEqual(['components/demo-mode/demo-task-replay.ts']);

    // run 上下文（runId / seq）HUD 零消费：HUD 不认识「哪一轮」，也就不可能拿受理当完成。
    const withRunId = files.filter((file) =>
      fs.readFileSync(path.join(HUD_DIR, file), 'utf8').includes('runId'),
    );
    expect(withRunId).toEqual([]);
  });

  test('② 看板状态列：受理态/未知态落异常阻断列，绝不落已完成列', () => {
    expect(taskBoardColumn(envelope(ACCEPTED_STATUS))).toBe('failed');
    expect(taskBoardColumn(envelope('completed'))).toBe('completed');
    expect(taskBoardColumn(envelope('running'))).toBe('running');
    // 词表外的一律进「异常阻断」——fail-safe 方向是「不谎报完成」，不是「默认完成」。
    expect(taskBoardColumn(envelope('受理中' as TaskStatus))).toBe('failed');
  });

  test('③ 看板卡面文案：受理态不含「完成」', () => {
    const board = resolveTaskBoard([envelope(ACCEPTED_STATUS)], null);
    expect(board.columns.completed.count).toBe(0);
    const card = board.columns.failed.cards.find((item) => item.result.taskId === 't_accept');
    expect(card).toBeDefined();
    expect(String(card!.statusLabel)).not.toContain('完成');
    expect(String(card!.statusLabel)).not.toContain('完工');
  });

  test('④ 演示回放：accepted 拍是「接单」，与终态拍分立', () => {
    expect(DEMO_REPLAY_STAGE_LABELS.accepted).toBe('接单');
    const data: DemoTaskReplayData = {
      result: { ...(envelope('completed') as unknown as DemoTaskReplayData['result']) },
      entries: [
        { at: 1000, kind: 'spawn', characterId: 'ch_neo', taskId: 't_accept', label: '实现真实任务', sessionId: 's1' },
        { at: 2000, kind: 'work', characterId: 'ch_neo', taskId: 't_accept', label: '改实现', sessionId: 's1' },
        { at: 5000, kind: 'done', characterId: 'ch_neo', taskId: 't_accept', label: '完成', sessionId: 's1' },
      ],
    };
    const steps = buildDemoReplaySteps(data);
    const acceptedStep = steps.find((step) => step.stage === 'accepted');
    expect(acceptedStep).toBeDefined();
    // 接单拍的 kind 是 spawn，不是 done —— 受理不抬终态。
    expect(acceptedStep!.beat.kind).toBe('spawn');
    // 终态另起一拍，两拍并存（接单 ≠ 完工）。
    expect(steps.some((step) => step.stage === 'terminal')).toBe(true);
    expect(DEMO_REPLAY_STAGE_LABELS.terminal).toContain('完工');
  });

  test('⑤ 任务输出面板：受理态不是终态，不回落终态文案', () => {
    const acceptedTask = {
      id: 't_accept',
      characterId: 'ch_neo',
      prompt: '做一件事',
      status: ACCEPTED_STATUS,
      createdAt: 1,
      startedAt: 2,
      endedAt: null,
      output: '（这条任务还在受理中，没有终态输出）',
    } as unknown as CharacterTask;

    const display = resolveTaskOutputDisplay(null, acceptedTask);
    expect(display.visible).toBe(true);
    // 受理中：不回落任务输出（只有终态任务才回落 output 文案）。
    expect(display.text).toBe('');
    expect(display.phase).toBe(ACCEPTED_STATUS);
  });
});
