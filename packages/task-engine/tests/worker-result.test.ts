/**
 * 单测：拉取式任务的结局裁决（packages/task-engine/src/worker-result.ts，SAC B04）—— 纯函数，不起 store、不碰总线。
 * 覆盖（SPEC 验收点名）：持有校验的拒绝（不存在 / 不归调用方 / 租约过期 / epoch 对不上 / 不带 epoch，SAC FIX2 · F-04）/
 *   显式 complete / fail / question 落 pipeline /
 *   回合结束无结果 ⇒ worker_exited_without_result（push 任务不受影响、阻塞提问挂起时不判失败）/
 *   回合结束的 fencing（带了这一轮的认领 epoch 时：已被重新认领 ⇒ 不动）。
 *
 * @since task-engine-extract-s1 自 core/task/__tests__/worker-result.test.ts 迁入本包
 *   （裁决逐字迁移，用例随之迁移并补边界缺口）。
 */

import {
  adjudicatePullTaskHolder,
  adjudicateWorkerRoundEnd,
  DEFAULT_QUESTION_TIMEOUT_MS,
  failReasonText,
  isPullQuestionTimedOut,
  isPullRoundCurrent,
  isPullTaskFailReasonCode,
  PULL_TASK_FAIL_REASON_CODES,
  PIPELINE_STAGE_DELIVERED,
  PIPELINE_STAGE_NEEDS_COPILOT,
  pendingBlockingQuestionOfTask,
  pipelineAfterDelivery,
  pipelineAfterFail,
  pipelineAfterQuestion,
  pipelineAfterQuestionTimeout,
  pipelineAfterRoundEnd,
  pipelineAfterSteerAnswer,
  QUESTION_TIMEOUT,
  WORKER_EXITED_WITHOUT_RESULT,
  WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS,
  workerRoundEndOutput,
  type PullTaskFailReasonCode,
  type PullTaskHoldVerdict,
} from '../src/worker-result';
import { createQueuedTask } from '../src/task-machine';
import {
  MAX_TASK_SUMMARY_LEN,
  PULL_TASK_UNASSIGNED_CHARACTER_ID,
  type CharacterTask,
  type TaskClaim,
} from '../src/types';

const NOW = 5_000_000;

function claim(patch: Partial<TaskClaim> = {}): TaskClaim {
  return {
    workerId: 'worker-a',
    epoch: 1,
    claimedAt: NOW - 1_000,
    leaseUntil: NOW + 60_000,
    ...patch,
  };
}

/** 造一条认领持有中的 pull 任务（缺省 running、worker-a、epoch 1）。 */
function heldTask(patch: Partial<CharacterTask> = {}): CharacterTask {
  return {
    ...createQueuedTask({
      id: 'task-1',
      characterId: PULL_TASK_UNASSIGNED_CHARACTER_ID,
      prompt: '# 标题\n\n正文',
      createdAt: 1_000,
      source: 'pull',
      pipeline: { stage: 'implementing', attempts: 1 },
    }),
    status: 'running',
    claim: claim(),
    ...patch,
  };
}

describe('worker-result：原因枚举', () => {
  it('fail 的原因枚举正好是 SPEC 点名的五个，次序不变', () => {
    expect(PULL_TASK_FAIL_REASON_CODES).toEqual([
      'spec_unclear',
      'cannot_reproduce',
      'out_of_scope_blocked',
      'environment',
      'other',
    ]);
  });

  it('isPullTaskFailReasonCode 只认枚举里的值', () => {
    for (const code of PULL_TASK_FAIL_REASON_CODES) expect(isPullTaskFailReasonCode(code)).toBe(true);
    expect(isPullTaskFailReasonCode('worker_exited_without_result')).toBe(false);
    expect(isPullTaskFailReasonCode('')).toBe(false);
    expect(isPullTaskFailReasonCode(undefined)).toBe(false);
  });
});

describe('worker-result：持有校验（只对调用方持有的在办 pull 任务生效）', () => {
  /** 调用方带了认领回执里的 epoch（fencing 是必选项，SAC FIX2 · F-04）。 */
  const holder = { taskId: 'task-1', workerId: 'worker-a', claimEpoch: 1 };
  /** 不带 epoch 的调用。 */
  const bare = { taskId: 'task-1', workerId: 'worker-a' };

  it('持有中的 pull 任务（带对的 epoch）⇒ 通过，带回认领记录', () => {
    const task = heldTask({ status: 'running', claim: claim() });
    expect(adjudicatePullTaskHolder(task, holder)).toEqual({ ok: true, claim: task.claim });
  });

  it('不带 epoch 的调用被拒（SAC FIX2 · F-04：fencing 是必选项）—— worker 对、租约没过期也不行 ⇒ claim_epoch_mismatch', () => {
    const task = heldTask({ status: 'running', claim: claim() });
    expect(adjudicatePullTaskHolder(task, bare)).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
      status: 'running',
      message: expect.stringContaining('调用没带 claim_epoch'),
    });
    // 顺序：先于 worker 归属（与显式 epoch 对不上时同一口径）；任务不动。
    expect(adjudicatePullTaskHolder(task, { ...bare, workerId: 'worker-b' })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
  });

  it('旧 epoch 晚到的结局被拒：同一个 worker 重新认领后（epoch 已递增），旧回合带旧 epoch / 不带 epoch 来报结局 ⇒ 一律 claim_epoch_mismatch', () => {
    // 只比 worker_id 挡不住这一种：新旧认领是同一个 worker。
    const reClaimed = heldTask({ status: 'running', claim: claim({ workerId: 'worker-a', epoch: 2 }) });
    expect(adjudicatePullTaskHolder(reClaimed, holder)).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
      message: expect.stringContaining('认领 epoch 是 2，调用给的是 1'),
    });
    expect(adjudicatePullTaskHolder(reClaimed, bare)).toMatchObject({ ok: false, code: 'claim_epoch_mismatch' });
    // 新回合自己（带新 epoch）照常通过。
    expect(adjudicatePullTaskHolder(reClaimed, { ...holder, claimEpoch: 2 })).toEqual({ ok: true, claim: reClaimed.claim });
  });

  it('认领记录上没有 epoch（任务快照缺这个字段）⇒ 无从比对，只看 worker 归属', () => {
    const epochless = claim();
    delete (epochless as { epoch?: number }).epoch;
    const task = heldTask({ status: 'running', claim: epochless });
    expect(adjudicatePullTaskHolder(task, bare)).toEqual({ ok: true, claim: epochless });
  });

  it('给了 epoch 且等于认领的 epoch ⇒ 通过', () => {
    const task = heldTask({ status: 'running', claim: claim({ epoch: 3 }) });
    expect(adjudicatePullTaskHolder(task, { ...holder, claimEpoch: 3 })).toEqual({ ok: true, claim: task.claim });
  });

  it('任务不存在 ⇒ task_not_found（status = null）', () => {
    expect(adjudicatePullTaskHolder(null, holder)).toEqual({
      ok: false,
      code: 'task_not_found',
      message: '任务 task-1 不存在',
      status: null,
    });
  });

  it('非本人任务 ⇒ task_not_held / other_worker', () => {
    const verdict = adjudicatePullTaskHolder(heldTask({ status: 'running', claim: claim() }), {
      ...holder,
      workerId: 'worker-b',
    });
    expect(verdict).toMatchObject({ ok: false, code: 'task_not_held', reason: 'other_worker', status: 'running' });
    // 不泄露持有者是谁。
    expect(JSON.stringify(verdict)).not.toContain('worker-a');
  });

  it.each<CharacterTask['status']>(['queued', 'awaiting_approval', 'completed', 'failed', 'cancelled'])(
    '非在办（%s）⇒ task_not_held / not_running',
    (status) => {
      expect(adjudicatePullTaskHolder(heldTask({ status, claim: claim() }), holder)).toMatchObject({
        ok: false,
        code: 'task_not_held',
        reason: 'not_running',
        status,
      });
    },
  );

  it('非 pull 任务 ⇒ task_not_held / not_pull（push 任务的结局不归 worker 协议管）', () => {
    expect(
      adjudicatePullTaskHolder(heldTask({ source: 'push', status: 'running', claim: claim() }), holder),
    ).toMatchObject({ ok: false, code: 'task_not_held', reason: 'not_pull' });
  });

  it('没有认领记录 ⇒ task_not_held / no_claim', () => {
    const task = heldTask({ status: 'running' });
    delete (task as { claim?: unknown }).claim;
    expect(adjudicatePullTaskHolder(task, holder)).toMatchObject({
      ok: false,
      code: 'task_not_held',
      reason: 'no_claim',
    });
  });

  it('租约已过期 ⇒ claim_epoch_mismatch（epoch 已递增，旧 epoch 一律作废）', () => {
    expect(
      adjudicatePullTaskHolder(heldTask({ status: 'running', claim: claim({ epoch: 2, expiredAt: NOW }) }), holder),
    ).toMatchObject({ ok: false, code: 'claim_epoch_mismatch', status: 'running' });
  });

  it('显式给的 epoch 与认领对不上 ⇒ claim_epoch_mismatch', () => {
    expect(
      adjudicatePullTaskHolder(heldTask({ status: 'running', claim: claim() }), { ...holder, claimEpoch: 2 }),
    ).toMatchObject({ ok: false, code: 'claim_epoch_mismatch' });
  });
});

describe('worker-result：三件工具落 pipeline', () => {
  it('显式交付 ⇒ stage = delivered，提交号记进任务现场，上一次的 lastError 清掉', () => {
    const pipeline = pipelineAfterDelivery(
      { stage: 'implementing', attempts: 1, lastError: '旧的错' },
      'abc1234',
    );
    expect(pipeline).toEqual({ stage: 'delivered', attempts: 1, commit: 'abc1234' });
    // 没给提交号 ⇒ 不落 commit 键。
    expect(pipelineAfterDelivery(undefined, undefined)).toEqual({ stage: 'delivered', attempts: 0 });
  });

  it('显式失败 ⇒ lastError 同步成「原因码：说明」，阶段与 attempts 不动', () => {
    expect(pipelineAfterFail({ stage: 'implementing', attempts: 2 }, 'environment', 'node 起不来')).toEqual({
      stage: 'implementing',
      attempts: 2,
      lastError: 'environment：node 起不来',
    });
    // 没写说明 ⇒ 只有原因码。
    expect(pipelineAfterFail({ stage: 'implementing', attempts: 1 }, 'other', '  ')).toEqual({
      stage: 'implementing',
      attempts: 1,
      lastError: 'other',
    });
  });

  it('阻塞提问 ⇒ stage = needs_copilot + 挂起的提问；任务相位词表不新增', () => {
    expect(
      pipelineAfterQuestion({ stage: 'implementing', attempts: 1 }, { text: '用哪个分支？', askedAt: NOW }, true),
    ).toEqual({ stage: 'needs_copilot', attempts: 1, question: { text: '用哪个分支？', askedAt: NOW } });
  });

  it('非阻塞提问 ⇒ 只追加提问记录，阶段不动（worker 继续干）', () => {
    const question = { text: '日志放哪？', assumption: '先放 /tmp', askedAt: NOW };
    expect(pipelineAfterQuestion({ stage: 'implementing', attempts: 1 }, question, false)).toEqual({
      stage: 'implementing',
      attempts: 1,
      question,
    });
  });

  it('failReasonText：原因码与说明拼一行', () => {
    const code: PullTaskFailReasonCode = 'spec_unclear';
    expect(failReasonText(code, ' 验收第 3 条自相矛盾 ')).toBe('spec_unclear：验收第 3 条自相矛盾');
    expect(failReasonText('other', '')).toBe('other');
  });
});

describe('worker-result：回合结束不算交付', () => {
  it('在办的 pull 任务、没有显式结局 ⇒ 按失败收：原因 worker_exited_without_result，attempts + 1', () => {
    const verdict = adjudicateWorkerRoundEnd(
      heldTask({ status: 'running', claim: claim() }),
      '做了一半的输出',
    );
    expect(verdict.action).toBe('fail');
    if (verdict.action !== 'fail') throw new Error('上面已断言');
    expect(verdict.output).toContain(WORKER_EXITED_WITHOUT_RESULT);
    expect(verdict.output.endsWith('做了一半的输出')).toBe(true);
    expect(verdict.pipeline).toEqual({ stage: 'implementing', attempts: 2, lastError: WORKER_EXITED_WITHOUT_RESULT });
  });

  it('显式 complete / fail 之后回合才结束（已不在 running）⇒ 不动，不改写终态', () => {
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      expect(adjudicateWorkerRoundEnd(heldTask({ status, claim: claim() }), '尾巴')).toEqual({
        action: 'none',
        reason: 'already_settled',
        status,
      });
    }
  });

  it('阻塞提问挂起（stage = needs_copilot）⇒ 不判失败（worker 在等回答）', () => {
    expect(
      adjudicateWorkerRoundEnd(
        heldTask({ status: 'running', claim: claim(), pipeline: { stage: 'needs_copilot', attempts: 1 } }),
        '',
      ),
    ).toEqual({ action: 'none', reason: 'question_pending', status: 'running' });
  });

  it('push 任务不受影响：source 不是 pull ⇒ 不归本规则管', () => {
    expect(
      adjudicateWorkerRoundEnd(heldTask({ source: 'push', status: 'running' }), '尾巴'),
    ).toEqual({ action: 'none', reason: 'not_pull', status: 'running' });
    expect(adjudicateWorkerRoundEnd(null, '')).toEqual({ action: 'none', reason: 'task_not_found', status: null });
  });

  it('回合结束无结果后的 pipeline 与裁决里那份一致', () => {
    expect(pipelineAfterRoundEnd({ stage: 'implementing', attempts: 4 })).toEqual({
      stage: 'implementing',
      attempts: 5,
      lastError: WORKER_EXITED_WITHOUT_RESULT,
    });
  });
});

describe('worker-result：回合结束的 fencing（这一轮已被重新认领顶掉 ⇒ 不动，DESIGN §9.6）', () => {
  const round = { claimEpoch: 1 };

  it('isPullRoundCurrent：epoch 相等 ⇒ 是；大 1 且已标过期 ⇒ 也是；其它 ⇒ 不是', () => {
    expect(isPullRoundCurrent(claim({ epoch: 1 }), round)).toBe(true);
    expect(isPullRoundCurrent(claim({ epoch: 2, expiredAt: NOW }), round)).toBe(true);
    // 已被重新认领的三种形态
    expect(isPullRoundCurrent(claim({ epoch: 3 }), round)).toBe(false); // 过期 → 回队列 → 再领
    expect(isPullRoundCurrent(claim({ epoch: 2 }), round)).toBe(false); // 没过期 → 回队列 → 再领
    expect(isPullRoundCurrent(claim({ epoch: 0 }), round)).toBe(false); // 不可能出现的倒退，同样不算
    expect(isPullRoundCurrent(undefined, round)).toBe(false); // 没有认领记录
  });

  it('带这一轮的 epoch、任务仍在这个认领下 ⇒ 照常按失败收', () => {
    const verdict = adjudicateWorkerRoundEnd(heldTask({ status: 'running', claim: claim() }), '尾巴', round);
    expect(verdict.action).toBe('fail');
  });

  it('带这一轮的 epoch、租约到点了但还没人重新认领（epoch 大 1、已标过期）⇒ 照常按失败收（不留死任务）', () => {
    const task = heldTask({ status: 'running', claim: claim({ epoch: 2, expiredAt: NOW }) });
    const verdict = adjudicateWorkerRoundEnd(task, '尾巴', round);
    expect(verdict.action).toBe('fail');
    if (verdict.action !== 'fail') throw new Error('上面已断言');
    expect(verdict.pipeline).toMatchObject({ attempts: 2, lastError: WORKER_EXITED_WITHOUT_RESULT });
  });

  it('任务已被重新认领（新认领的 epoch 不是这一轮的）⇒ 不动：stale_round，新 worker 的在办任务不被旧回合收走', () => {
    for (const nextClaim of [claim({ workerId: 'worker-b', epoch: 3 }), claim({ workerId: 'worker-b', epoch: 2 })]) {
      expect(adjudicateWorkerRoundEnd(heldTask({ status: 'running', claim: nextClaim }), '旧 worker 的尾巴', round)).toEqual({
        action: 'none',
        reason: 'stale_round',
        status: 'running',
      });
    }
  });

  it('带 epoch 而任务没有认领记录 ⇒ 不动（stale_round）', () => {
    const task = heldTask({ status: 'running' });
    delete (task as { claim?: unknown }).claim;
    expect(adjudicateWorkerRoundEnd(task, '尾巴', round)).toEqual({ action: 'none', reason: 'stale_round', status: 'running' });
  });

  it('没给这一轮的 epoch ⇒ 不做 fencing：在办就按失败收（SPEC 的字面规则，由调用方决定要不要带）', () => {
    expect(adjudicateWorkerRoundEnd(heldTask({ status: 'running', claim: claim({ workerId: 'worker-b', epoch: 3 }) }), '尾巴').action).toBe(
      'fail',
    );
  });

  it('已不在 running 的判断先于 fencing：显式交付后才结束的回合，带不带 epoch 都是 already_settled', () => {
    expect(adjudicateWorkerRoundEnd(heldTask({ status: 'completed', claim: claim() }), '尾巴', round)).toEqual({
      action: 'none',
      reason: 'already_settled',
      status: 'completed',
    });
  });
});

describe('worker-result：输出尾部', () => {
  it('output = 说明行 + 输出尾部，整段不超过摘要预算（尾部不被 core 摘要截掉）', () => {
    const output = workerRoundEndOutput('x'.repeat(5_000));
    expect(Array.from(output).length).toBe(WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS);
    expect(output.endsWith('x'.repeat(100))).toBe(true);
    // 没有输出 ⇒ 只有说明行（空串不编造尾部）。
    expect(workerRoundEndOutput('')).not.toContain('xxxx');
  });

  it('短输出的尾部原样保留（按码点切，不切坏代理对）', () => {
    const tail = `${'😀'.repeat(WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS)}结束`;
    const output = workerRoundEndOutput(tail);
    expect(output.endsWith('结束')).toBe(true);
    expect(output.includes('�')).toBe(false);
    expect(Array.from(output).length).toBeLessThanOrEqual(WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS);
  });

  it('调用方把整段输出交进来（百万字）：结果与只交尾部时逐字相同 —— 只按码点拆末尾一小截', () => {
    const ending = `${'😀'.repeat(WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS)}最后的尾巴`;
    const whole = `开头${'很长的输出'.repeat(200_000)}${ending}`;
    expect(whole.length).toBeGreaterThan(1_000_000);
    expect(workerRoundEndOutput(whole)).toBe(workerRoundEndOutput(ending));
    expect(workerRoundEndOutput(whole).endsWith('最后的尾巴')).toBe(true);
  });

  it('budget 比说明行还短 ⇒ 只有说明行（尾部留空，不把整段输出塞进去）', () => {
    const output = workerRoundEndOutput('尾巴', 10);
    expect(output.startsWith(`${WORKER_EXITED_WITHOUT_RESULT}：`)).toBe(true);
    expect(output).not.toContain('尾巴');
  });
});

describe('worker-result：阻塞提问超时（SAC FIX2 · F-03）', () => {
  const asked = { text: '合并前要不要先跑全量测试？', askedAt: NOW };
  /** 认领持有中、停在 needs_copilot 等回答的 pull 任务（NOW 提的问）。 */
  const waiting = (patch: Partial<CharacterTask> = {}): CharacterTask =>
    heldTask({ pipeline: pipelineAfterQuestion({ stage: 'implementing', attempts: 1 }, asked, true), ...patch });

  it('缺省 4 小时；自提问起过了这么久才算（恰好到点算，差一毫秒不算）；上限换了按换的算', () => {
    expect(DEFAULT_QUESTION_TIMEOUT_MS).toBe(4 * 60 * 60 * 1000);
    const task = waiting();
    expect(isPullQuestionTimedOut(task, NOW, DEFAULT_QUESTION_TIMEOUT_MS)).toBe(false);
    expect(isPullQuestionTimedOut(task, NOW + DEFAULT_QUESTION_TIMEOUT_MS - 1, DEFAULT_QUESTION_TIMEOUT_MS)).toBe(false);
    expect(isPullQuestionTimedOut(task, NOW + DEFAULT_QUESTION_TIMEOUT_MS, DEFAULT_QUESTION_TIMEOUT_MS)).toBe(true);
    expect(isPullQuestionTimedOut(task, NOW + 10 * DEFAULT_QUESTION_TIMEOUT_MS, DEFAULT_QUESTION_TIMEOUT_MS)).toBe(true);
    expect(isPullQuestionTimedOut(task, NOW + 5 * 60_000, 5 * 60_000)).toBe(true);
  });

  it('只认「在办 pull 任务 + needs_copilot + 挂起的提问」，别的一律不算', () => {
    const muchLater = NOW + 100 * DEFAULT_QUESTION_TIMEOUT_MS;
    const hour = DEFAULT_QUESTION_TIMEOUT_MS;
    // 不是 pull 任务 / 已不在办。
    expect(isPullQuestionTimedOut(waiting({ source: 'push' }), muchLater, hour)).toBe(false);
    for (const status of ['queued', 'completed', 'failed', 'cancelled'] as const) {
      expect(isPullQuestionTimedOut(waiting({ status }), muchLater, hour)).toBe(false);
    }
    // 阶段挪出去了（回答了）⇒ 不算，哪怕提问记录还留着。
    expect(isPullQuestionTimedOut(waiting({ pipeline: { stage: 'implementing', attempts: 1, question: asked } }), muchLater, hour)).toBe(false);
    // 停在 needs_copilot 但没有挂起的提问 ⇒ 没有起点，不算。
    expect(isPullQuestionTimedOut(waiting({ pipeline: { stage: 'needs_copilot', attempts: 1 } }), muchLater, hour)).toBe(false);
    // 非阻塞提问（阶段不动）照常计租约，不走这条。
    expect(isPullQuestionTimedOut(heldTask({ pipeline: pipelineAfterQuestion(undefined, asked, false) }), muchLater, hour)).toBe(false);
  });

  it('超时后的 pipeline：attempts + 1、lastError = question_timeout、阶段与挂起的提问原样留着（现场）', () => {
    expect(QUESTION_TIMEOUT).toBe('question_timeout');
    expect(pipelineAfterQuestionTimeout({ stage: 'needs_copilot', attempts: 2, question: asked, lastError: '别的错' })).toEqual({
      stage: 'needs_copilot',
      attempts: 3,
      question: asked,
      lastError: 'question_timeout',
    });
    expect(pipelineAfterQuestionTimeout(undefined)).toEqual({ stage: 'queued', attempts: 1, lastError: 'question_timeout' });
  });
});

/**
 * @since task-engine-extract-s1 迁包时补的边界用例（逐分支对照原实现补缺口）：
 *   错误码字符串逐字 / 枚举成员完整性 / 拒绝原因齐全 / 阶段词与预算逐字。
 */
describe('worker-result：迁包边界（错误码逐字 / 枚举完整 / 拒绝原因齐全）', () => {
  const holder = { taskId: 'task-1', workerId: 'worker-a', claimEpoch: 1 };

  it('失败码 / 阶段词 / 原因码逐字不变（MCP 侧原样透出，动了就串协议）', () => {
    expect(PIPELINE_STAGE_DELIVERED).toBe('delivered');
    expect(PIPELINE_STAGE_NEEDS_COPILOT).toBe('needs_copilot');
    expect(WORKER_EXITED_WITHOUT_RESULT).toBe('worker_exited_without_result');
    expect(QUESTION_TIMEOUT).toBe('question_timeout');
  });

  it('失败原因枚举冻结：五个成员、次序不变、逐字', () => {
    expect(Object.isFrozen(PULL_TASK_FAIL_REASON_CODES)).toBe(true);
    expect([...PULL_TASK_FAIL_REASON_CODES]).toEqual([
      'spec_unclear',
      'cannot_reproduce',
      'out_of_scope_blocked',
      'environment',
      'other',
    ]);
  });

  it('输出尾部预算 = 任务摘要上限（2000 码点）—— 尾部不会被摘要截掉', () => {
    expect(MAX_TASK_SUMMARY_LEN).toBe(2_000);
    expect(WORKER_RESULT_OUTPUT_TAIL_CODE_POINTS).toBe(MAX_TASK_SUMMARY_LEN);
  });

  it('持有校验的三个失败码逐字：task_not_found / task_not_held / claim_epoch_mismatch', () => {
    expect(adjudicatePullTaskHolder(null, holder)).toMatchObject({ ok: false, code: 'task_not_found' });
    expect(adjudicatePullTaskHolder(heldTask({ source: 'push', status: 'running', claim: claim() }), holder)).toMatchObject({
      ok: false,
      code: 'task_not_held',
    });
    expect(adjudicatePullTaskHolder(heldTask({ status: 'running', claim: claim({ epoch: 9 }) }), holder)).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
    });
  });

  it('task_not_held 的四个具体原因齐全：not_pull / not_running / no_claim / other_worker', () => {
    /** 拒判时给出的具体原因（通过时没有这一项）。 */
    const reasonOf = (verdict: PullTaskHoldVerdict): string | undefined =>
      verdict.ok ? undefined : verdict.reason;

    const noClaim = heldTask({ status: 'running' });
    delete (noClaim as { claim?: unknown }).claim;

    const reasons = new Set<string>();
    reasons.add(String(reasonOf(adjudicatePullTaskHolder(heldTask({ source: 'push', status: 'running', claim: claim() }), holder))));
    reasons.add(String(reasonOf(adjudicatePullTaskHolder(heldTask({ status: 'queued', claim: claim() }), holder))));
    reasons.add(String(reasonOf(adjudicatePullTaskHolder(noClaim, holder))));
    reasons.add(String(reasonOf(adjudicatePullTaskHolder(heldTask({ status: 'running', claim: claim() }), { ...holder, workerId: 'worker-b' }))));

    expect([...reasons].sort()).toEqual(['no_claim', 'not_pull', 'not_running', 'other_worker']);
  });

  it('租约过期与 epoch 对不上：两条消息的关键词逐字保留（MCP 侧原样透出）', () => {
    expect(
      adjudicatePullTaskHolder(heldTask({ status: 'running', claim: claim({ epoch: 2, expiredAt: NOW }) }), holder),
    ).toMatchObject({ ok: false, code: 'claim_epoch_mismatch', message: expect.stringContaining('租约已过期') });
    expect(adjudicatePullTaskHolder(heldTask({ status: 'running', claim: claim() }), { ...holder, claimEpoch: 7 })).toMatchObject({
      ok: false,
      code: 'claim_epoch_mismatch',
      message: expect.stringContaining('旧 epoch 的调用一律作废'),
    });
  });

  it('回合结束裁决的五个「不动」理由齐全：task_not_found / not_pull / already_settled / stale_round / question_pending', () => {
    const reasons = new Set<string>();
    const collect = (verdict: ReturnType<typeof adjudicateWorkerRoundEnd>): void => {
      if (verdict.action === 'none') reasons.add(verdict.reason);
    };
    collect(adjudicateWorkerRoundEnd(null, ''));
    collect(adjudicateWorkerRoundEnd(heldTask({ source: 'push', status: 'running' }), ''));
    collect(adjudicateWorkerRoundEnd(heldTask({ status: 'completed', claim: claim() }), ''));
    collect(adjudicateWorkerRoundEnd(heldTask({ status: 'running', claim: claim({ workerId: 'worker-b', epoch: 3 }) }), '', { claimEpoch: 1 }));
    collect(
      adjudicateWorkerRoundEnd(
        heldTask({ status: 'running', claim: claim(), pipeline: { stage: 'needs_copilot', attempts: 1 } }),
        '',
      ),
    );

    expect([...reasons].sort()).toEqual([
      'already_settled',
      'not_pull',
      'question_pending',
      'stale_round',
      'task_not_found',
    ]);
  });
});

describe('worker-result：任务侧阻塞提问状态位（mission_1798043221356_38 · 判据单源）', () => {
  const asked = { text: '落点 src/hud 不在合同的 allowedPaths 里，能扩域吗？', askedAt: NOW };

  /** running + needs_copilot + 挂着提问 = 位挂起（走 pipelineAfterQuestion 这条置位路径造）。 */
  const blocked = (patch: Partial<CharacterTask> = {}): CharacterTask =>
    heldTask({ pipeline: pipelineAfterQuestion({ stage: 'implementing', attempts: 1 }, asked, true), ...patch });

  it('提问置位后位即挂起：running + needs_copilot + 非空问题 ⇒ 返回那段提问', () => {
    expect(pendingBlockingQuestionOfTask(blocked())).toEqual(asked);
  });

  it('裁决解除后位即落下：steer 回答清了提问键、阶段回 implementing ⇒ null（无死状态位）', () => {
    const cleared = pipelineAfterSteerAnswer(blocked().pipeline);
    expect(cleared).toEqual({ stage: 'implementing', attempts: 1 });
    expect(pendingBlockingQuestionOfTask({ ...blocked(), pipeline: cleared })).toBeNull();
  });

  it('其余一律不算：非 running / 无 pipeline / 阶段词表外 / 空正文 / undefined 任务', () => {
    expect(pendingBlockingQuestionOfTask(blocked({ status: 'queued' }))).toBeNull();
    expect(pendingBlockingQuestionOfTask(blocked({ status: 'completed' }))).toBeNull();
    expect(pendingBlockingQuestionOfTask(blocked({ status: 'failed' }))).toBeNull();
    expect(pendingBlockingQuestionOfTask(blocked({ pipeline: undefined }))).toBeNull();
    expect(
      pendingBlockingQuestionOfTask(
        blocked({ pipeline: { stage: 'implementing', attempts: 1, question: asked } }),
      ),
    ).toBeNull();
    expect(
      pendingBlockingQuestionOfTask(
        blocked({ pipeline: { stage: 'needs_copilot', attempts: 1, question: { ...asked, text: '   ' } } }),
      ),
    ).toBeNull();
    expect(pendingBlockingQuestionOfTask(undefined)).toBeNull();
  });
});
