/**
 * 单测：评审任务的纯逻辑（core/review/review-task.ts，SAC C08）—— 不起 store、不碰总线。
 * 覆盖：worker id → 能力键的反解 / 实现者模型族线索（reviewOf）的记与不记（FIX3 口径：
 *   没依据不硬猜）/ 同目标未结评审任务的幂等扫描 / 评审指令文本（身份、diff 范围、门禁证据、
 *   裁决产出要求，总长钉在 MAX_TASK_PROMPT_LEN 内）。
 */

import { parseCapabilityRecord, type CapabilityRecord } from '../../capability';
import { defaultPolicy, type DispatchPolicy } from '../../dispatch-policy';
import { createQueuedTask } from '../../task';
import type { TaskReviewOf } from '@stratix-rts/task-engine';
import type { CharacterTask, TaskClaim } from '../../types';
import { MAX_TASK_PROMPT_LEN } from '../../types';
import {
  buildReviewTaskPrompt,
  capabilityKeyOfWorkerId,
  existingReviewTaskOf,
  implementerCluesOf,
  type ReviewPromptGates,
} from '../review-task';

const NOW = 5_000_000;

/** 缺省策略：两个池各一族 —— 与 dispatch 的 match.test 同款夹具（池名过 POOL_PATTERN）。 */
function policyWith(patch: Partial<DispatchPolicy> = {}): DispatchPolicy {
  return {
    ...defaultPolicy(),
    pools: {
      'mini-lane': { modelFamilies: ['mini'], concurrency: 4 },
      'pro-lane': { modelFamilies: ['pro'], concurrency: 2 },
    },
    priority: { default: ['mini-lane', 'pro-lane'], byKind: {} },
    ...patch,
  };
}

/** 造一条真实形状的能力记录（键 = `<通道>+<模型>`，池名不含斜杠 —— POOL_PATTERN 的尺）。 */
function record(pool: string, patch: Record<string, unknown> = {}): CapabilityRecord {
  const parsed = parseCapabilityRecord({
    key: `openclaw+${pool}`,
    runtime: 'openclaw',
    model: pool,
    competence: { code: 'medium', docs: 'medium', ui: 'medium', analysis: 'medium' },
    pool,
    ...patch,
  });
  if (!parsed) throw new Error(`夹具记录不合法：${pool}`);
  return parsed;
}

function claimOf(workerId: string): TaskClaim {
  return { workerId, epoch: 3, claimedAt: NOW, leaseUntil: NOW + 60_000 };
}

/** 一条已交付（gates_passed）的被评审任务：认领在 mini-lane 池的 worker 名下。 */
function reviewedTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    ...createQueuedTask({
      id: 'task_src',
      characterId: 'pool:unclaimed',
      prompt: '# 被评审的任务\n\n正文',
      createdAt: NOW - 120_000,
      source: 'pull',
      labels: { kind: 'bugfix' },
    }),
    status: 'completed',
    pipeline: { stage: 'gates_passed', attempts: 1 },
    claim: claimOf('openclaw+mini-a3b#2'),
    ...patch,
  };
}

describe('capabilityKeyOfWorkerId（worker id → 能力键）', () => {
  it('泵的并发位 id 剥掉末段位次后缀', () => {
    expect(capabilityKeyOfWorkerId('openclaw+newapi/mini-a3b#2')).toBe('openclaw+newapi/mini-a3b');
    expect(capabilityKeyOfWorkerId('openclaw+newapi/mini-a3b#0')).toBe('openclaw+newapi/mini-a3b');
  });

  it('不是位次形状的原样返回（手工 worker id 不瞎剥）', () => {
    expect(capabilityKeyOfWorkerId('openclaw+newapi/mini-a3b')).toBe('openclaw+newapi/mini-a3b');
    expect(capabilityKeyOfWorkerId('manual#not-a-number')).toBe('manual#not-a-number');
  });
});

describe('implementerCluesOf（实现者模型族线索）', () => {
  const policy = policyWith();

  it('登记表查得到、池在策略里且单族 → 记 taskId + pool + family', () => {
    const registry = [record('mini-a3b')];
    const clues = implementerCluesOf(reviewedTask(), registry, policyWith({
      pools: {
        'mini-lane': { modelFamilies: ['mini'], concurrency: 4 },
        'pro-lane': { modelFamilies: ['pro'], concurrency: 2 },
        'mini-a3b': { modelFamilies: ['mini'], concurrency: 1 },
      },
    }));
    expect(clues).toEqual({ taskId: 'task_src', pool: 'mini-a3b', family: 'mini' });
  });

  it('池不在策略里（族判不出）→ 只记 pool，不猜族', () => {
    const registry = [record('unknown-pool')];
    const clues = implementerCluesOf(
      reviewedTask({ claim: claimOf('openclaw+unknown-pool#1') }),
      registry,
      policy
    );
    expect(clues).toEqual({ taskId: 'task_src', pool: 'unknown-pool' });
  });

  it('登记表查不到这个 worker（手工注册 / 已下线）→ 只带 taskId（不排除 —— 没依据不硬猜）', () => {
    const clues = implementerCluesOf(reviewedTask(), [record('ghost-model')], policy);
    expect(clues).toEqual({ taskId: 'task_src' });
  });

  it('没有认领记录 → 只带 taskId', () => {
    const clues = implementerCluesOf(reviewedTask({ claim: undefined }), [record('mini-a3b')], policy);
    expect(clues).toEqual({ taskId: 'task_src' });
  });

  it('record.pool 缺省回退 key（与 match.ts 评审侧同一把尺）', () => {
    const registry = [record('mini-a3b', { pool: undefined, key: 'claw+mini-a3b', runtime: 'claw', model: 'mini-a3b' })];
    const clues = implementerCluesOf(
      reviewedTask({ claim: claimOf('claw+mini-a3b#0') }),
      registry,
      policyWith({ pools: { 'claw+mini-a3b': { modelFamilies: ['mini'], concurrency: 2 } } })
    );
    expect(clues).toEqual({ taskId: 'task_src', pool: 'claw+mini-a3b', family: 'mini' });
  });

  it('reviewOf 形状满足 FIX3 的排除语义：喂给 implementerFamiliesOf 能得到实现者族', () => {
    // 端到端的前半段：本函数产出的 reviewOf 正是 core/dispatch/match.ts 读的那份字段。
    const clues: TaskReviewOf = implementerCluesOf(reviewedTask(), [record('mini-a3b')], policy);
    const reviewTask = createQueuedTask({
      id: 'task_review',
      characterId: 'pool:unclaimed',
      prompt: '评审',
      createdAt: NOW,
      source: 'pull',
      labels: { kind: 'review', requires: ['skill:review'] },
      reviewOf: clues,
    });
    expect(reviewTask.reviewOf).toEqual({ taskId: 'task_src', pool: 'mini-a3b' });
  });
});

describe('existingReviewTaskOf（幂等扫描）', () => {
  function reviewTaskOf(id: string, patch: Partial<CharacterTask> = {}): CharacterTask {
    return {
      ...createQueuedTask({
        id,
        characterId: 'pool:unclaimed',
        prompt: '评审',
        createdAt: NOW,
        source: 'pull',
        labels: { kind: 'review', requires: ['skill:review'] },
        reviewOf: { taskId: 'task_src' },
      }),
      ...patch,
    };
  }

  it('同目标、未终态的评审任务被找到', () => {
    const pending = reviewTaskOf('task_review_1');
    expect(existingReviewTaskOf([reviewedTask(), pending], 'task_src')).toBe(pending);
  });

  it('终态（completed / failed / cancelled）的不算未结 —— 目标可以再排新的', () => {
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      expect(existingReviewTaskOf([reviewTaskOf('r', { status })], 'task_src')).toBeNull();
    }
  });

  it('其它 kind / 指向别的目标 / 没有 reviewOf 的任务不匹配', () => {
    const otherKind = reviewedTask({ id: 'plain' });
    const otherTarget = reviewTaskOf('r2', { reviewOf: { taskId: 'task_other' } });
    const noClues = reviewTaskOf('r3', { reviewOf: undefined });
    const tasks = [otherKind, otherTarget, noClues];
    expect(existingReviewTaskOf(tasks, 'task_src')).toBeNull();
  });
});

describe('buildReviewTaskPrompt（评审指令文本）', () => {
  const gates: ReviewPromptGates = {
    evidencePath: '/data/task-artifacts/task_src/gates/gates.json',
    score: 1,
    gates: [
      { name: 'typecheck', exit: 0, required: true, timedOut: false },
      { name: 'eslint', exit: 0, required: true, timedOut: false },
    ],
  };

  it('身份与纪律、被评审任务 id 与 SPEC、裁决产出要求都在', () => {
    const prompt = buildReviewTaskPrompt({
      reviewedTask: reviewedTask(),
      reviewOf: { taskId: 'task_src', pool: 'newapi/mini-a3b', family: 'mini' },
      implementerWorkerId: 'openclaw+newapi/mini-a3b#2',
    });
    expect(prompt).toContain('# 评审：对任务 task_src 的交付做跨模型评审');
    expect(prompt).toContain('只评审、不改代码');
    expect(prompt).toContain('- id：task_src');
    expect(prompt).toContain('# 被评审的任务');
    expect(prompt).toContain('模型族 mini');
    expect(prompt).toContain('stratix_review_submit');
    expect(prompt).toContain('"decision":"approve"');
    expect(prompt).toContain('没有合法的结构化裁决');
  });

  it('有工作区 → diff 范围段带 git 命令与基点；有门禁 → 证据段带路径与逐条门禁', () => {
    const prompt = buildReviewTaskPrompt({
      reviewedTask: reviewedTask(),
      reviewOf: { taskId: 'task_src', pool: 'newapi/mini-a3b' },
      workspace: { directory: '/data/worktrees/task_src', branch: 'stratix/task_src', baseCommit: 'abc123' },
      commit: 'def456',
      gates,
    });
    expect(prompt).toContain('git -C /data/worktrees/task_src diff abc123..HEAD');
    expect(prompt).toContain('- 交付提交：def456');
    expect(prompt).toContain('/data/task-artifacts/task_src/gates/gates.json（得分 1');
    expect(prompt).toContain('- typecheck（exit=0, required）');
  });

  it('没有工作区 / 没有门禁证据 → 对应段如实写缺席，不编路径', () => {
    const prompt = buildReviewTaskPrompt({
      reviewedTask: reviewedTask(),
      reviewOf: { taskId: 'task_src' },
    });
    expect(prompt).toContain('没有登记在案的工作区');
    expect(prompt).toContain('门禁证据文件缺席');
  });

  it('总长钉在 MAX_TASK_PROMPT_LEN 内（超长 SPEC 被裁尾，指令不爆）', () => {
    const prompt = buildReviewTaskPrompt({
      reviewedTask: reviewedTask({
        spec: { text: '很长的 SPEC。'.repeat(4000), version: 3, notes: ['附注一', '附注二'] },
      }),
      reviewOf: { taskId: 'task_src', pool: 'newapi/mini-a3b' },
      gates,
    });
    expect(Array.from(prompt).length).toBeLessThanOrEqual(MAX_TASK_PROMPT_LEN);
    expect(prompt).toContain('附注一；附注二');
  });
});
