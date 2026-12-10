/**
 * 单测：评审裁决的 schema 与解析（core/review/verdict.ts，SAC C08）—— 纯函数，不起 store、不碰总线。
 * 覆盖：schema 校验（decision 两值 / findings 每条必含 severity 与 note / 边界全拒不截断）/
 *   parseVerdictOutput（围栏块优先、裸对象兜底、取最后一个合法候选、不猜自由文本）/
 *   nextStageOnVerdict（approve → review_passed；request_changes 按 MAX_GATE_ROUNDS 开返修轮，
 *   超限转副驾）/ 评审通过的 pipeline / 附注与摘要文本。
 */

import {
  MAX_REVIEW_FINDING_NOTE,
  MAX_REVIEW_FINDINGS,
  MAX_REVIEW_NOTE,
  parseVerdictOutput,
  pipelineAfterReviewApproved,
  nextStageOnVerdict,
  reviewFindingNote,
  reviewVerdictSummary,
  validateReviewVerdictInput,
} from '../verdict';

const VALID_FINDING = { file: 'src/a.ts', line: 12, severity: 'minor' as const, note: '命名与周边不一致' };

describe('validateReviewVerdictInput（schema 校验）', () => {
  it('最小合法裁决：decision + 空 findings（没发现也要给空数组）', () => {
    const verdict = validateReviewVerdictInput({ decision: 'approve', findings: [] });
    expect(verdict).toEqual({
      ok: true,
      input: { decision: 'approve', findings: [] },
    });
  });

  it('合法裁决：findings 归一（只留 file / line / severity / note，未知键丢弃）', () => {
    const verdict = validateReviewVerdictInput({
      decision: 'request_changes',
      findings: [{ ...VALID_FINDING, extra: '多余键' }],
      note: '整体方向对，两处要改',
    });
    expect(verdict).toEqual({
      ok: true,
      input: {
        decision: 'request_changes',
        findings: [VALID_FINDING],
        note: '整体方向对，两处要改',
      },
    });
  });

  it('非对象 / 数组 / null 一律拒', () => {
    expect(validateReviewVerdictInput(null).ok).toBe(false);
    expect(validateReviewVerdictInput('approve').ok).toBe(false);
    expect(validateReviewVerdictInput([]).ok).toBe(false);
  });

  it('decision 缺失 / 词表外拒', () => {
    const verdict = validateReviewVerdictInput({ findings: [] });
    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? [] : verdict.problems.join(';')).toContain('decision');
    expect(validateReviewVerdictInput({ decision: 'reject', findings: [] }).ok).toBe(false);
  });

  it('findings 不是数组拒', () => {
    expect(validateReviewVerdictInput({ decision: 'approve', findings: '无' }).ok).toBe(false);
  });

  it('finding 缺 severity / severity 词表外 / note 空 / note 超界 / line 非法 / file 超界，各自拒且报第几条', () => {
    const cases = [
      { file: 'a.ts', line: 1, note: '缺 severity' },
      { ...VALID_FINDING, severity: 'critical' },
      { ...VALID_FINDING, note: '   ' },
      { ...VALID_FINDING, note: '长'.repeat(MAX_REVIEW_FINDING_NOTE + 1) },
      { ...VALID_FINDING, line: 0 },
      { ...VALID_FINDING, line: 1.5 },
      { ...VALID_FINDING, file: 'f'.repeat(301) },
    ];
    for (const finding of cases) {
      const verdict = validateReviewVerdictInput({ decision: 'request_changes', findings: [finding] });
      expect(verdict.ok).toBe(false);
      if (!verdict.ok) expect(verdict.problems[0]).toContain('findings[0]');
    }
  });

  it('findings 超过条数上限拒', () => {
    const findings = Array.from({ length: MAX_REVIEW_FINDINGS + 1 }, () => ({ ...VALID_FINDING }));
    expect(validateReviewVerdictInput({ decision: 'request_changes', findings }).ok).toBe(false);
  });

  it('总体意见 note 空串 / 超界拒', () => {
    expect(validateReviewVerdictInput({ decision: 'approve', findings: [], note: '' }).ok).toBe(false);
    expect(
      validateReviewVerdictInput({ decision: 'approve', findings: [], note: '长'.repeat(MAX_REVIEW_NOTE + 1) }).ok
    ).toBe(false);
  });
});

describe('parseVerdictOutput（从输出文本解析裁决）', () => {
  const verdictJson = JSON.stringify({
    decision: 'request_changes',
    findings: [VALID_FINDING],
    note: '总体可合，两处要改',
  });

  it('```json 围栏块 + 前后散文 → 提取成功', () => {
    const outcome = parseVerdictOutput(`我看了 diff。\n\n主要问题：\n- 命名\n\n\`\`\`json\n${verdictJson}\n\`\`\`\n完。`);
    expect(outcome).toEqual({
      ok: true,
      input: { decision: 'request_changes', findings: [VALID_FINDING], note: '总体可合，两处要改' },
    });
  });

  it('裸 ``` 围栏块（不带 json 标记）也认', () => {
    const outcome = parseVerdictOutput(`结论：\n\`\`\`\n${verdictJson}\n\`\`\``);
    expect(outcome.ok).toBe(true);
  });

  it('没有围栏时兜底认裸 JSON 对象（花括号配平，字符串里的花括号不干扰）', () => {
    const outcome = parseVerdictOutput(`说明 {"像": "json}的"} 文本。\n${verdictJson}`);
    expect(outcome.ok).toBe(true);
  });

  it('多个候选取最后一个合法的（约定裁决在结尾，后面的新鲜结论盖过前面）', () => {
    const draft = JSON.stringify({ decision: 'approve', findings: [] });
    const outcome = parseVerdictOutput(`\`\`\`json\n${draft}\n\`\`\`\n再想想：\n\`\`\`json\n${verdictJson}\n\`\`\``);
    expect(outcome.ok).toBe(true);
    expect(outcome.ok ? outcome.input.decision : '').toBe('request_changes');
  });

  it('候选带未知键放行（模型输出常带多余字段）', () => {
    const outcome = parseVerdictOutput(`\`\`\`json\n${JSON.stringify({ ...JSON.parse(verdictJson), reviewer: 'gpt' })}\n\`\`\``);
    expect(outcome.ok).toBe(true);
  });

  it('纯散文 → 解析不出，原因如实', () => {
    const outcome = parseVerdictOutput('看了一遍，没问题，approve。');
    expect(outcome).toEqual({
      ok: false,
      reason: expect.stringContaining('没有可识别的评审裁决 JSON'),
    });
  });

  it('结构不对的 JSON → 带上最后候选的校验问题（评审者能对着改）', () => {
    const outcome = parseVerdictOutput(`\`\`\`json\n${JSON.stringify({ decision: 'reject', findings: [] })}\n\`\`\``);
    expect(outcome.ok).toBe(false);
    expect(outcome.ok ? '' : outcome.reason).toContain('decision');
  });

  it('合法候选之后跟着一个坏候选 → 前面的合法结论仍被采用（从后往前，坏的被跳过）', () => {
    const outcome = parseVerdictOutput(
      `\`\`\`json\n${verdictJson}\n\`\`\`\n补充：\n\`\`\`json\n{"decision":"approve" 缺 findings}\n\`\`\``
    );
    expect(outcome.ok).toBe(true);
    expect(outcome.ok ? outcome.input.decision : '').toBe('request_changes');
  });
});

describe('nextStageOnVerdict（裁决驱动被评审任务）', () => {
  it('approve → review_passed（不看 attempts）', () => {
    expect(nextStageOnVerdict({ decision: 'approve' }, 0)).toEqual({ action: 'approve', stage: 'review_passed' });
    expect(nextStageOnVerdict({ decision: 'approve' }, 7)).toEqual({ action: 'approve', stage: 'review_passed' });
  });

  it('request_changes：attempts + 1 ≤ 2 开返修轮，超限转副驾（与 C07 门禁返修同一把尺）', () => {
    expect(nextStageOnVerdict({ decision: 'request_changes' }, 1)).toEqual({ action: 'rework' });
    expect(nextStageOnVerdict({ decision: 'request_changes' }, 2)).toEqual({ action: 'needs_copilot' });
  });
});

describe('pipelineAfterReviewApproved（评审通过的下一份 pipeline）', () => {
  it('阶段 review_passed，其余现场字段保留', () => {
    const pipeline = pipelineAfterReviewApproved({
      stage: 'gates_passed',
      attempts: 1,
      lastGateRun: '/data/task-artifacts/t1/gates/gates.json',
    });
    expect(pipeline).toEqual({
      stage: 'review_passed',
      attempts: 1,
      lastGateRun: '/data/task-artifacts/t1/gates/gates.json',
    });
  });

  it('没有 pipeline 的任务按 attempts 0 归一', () => {
    expect(pipelineAfterReviewApproved(undefined)).toEqual({ stage: 'review_passed', attempts: 0 });
  });
});

describe('reviewFindingNote / reviewVerdictSummary（附注与摘要文本）', () => {
  it('finding 附注：有位置带 file:line，无位置只带 severity', () => {
    expect(reviewFindingNote(VALID_FINDING)).toBe('[minor] src/a.ts:12 命名与周边不一致');
    expect(reviewFindingNote({ severity: 'blocker', note: '登录态没清' })).toBe('[blocker] 登录态没清');
  });

  it('finding 附注超界按码点截尾', () => {
    const note = reviewFindingNote({ severity: 'major', note: '长'.repeat(MAX_REVIEW_FINDING_NOTE + 10) });
    expect(Array.from(note).length).toBe(MAX_REVIEW_FINDING_NOTE);
    expect(note.startsWith('[major] ')).toBe(true);
  });

  it('裁决摘要：决定 + 分级计数 + 总体意见', () => {
    const summary = reviewVerdictSummary({
      decision: 'request_changes',
      findings: [
        { severity: 'blocker', note: '第一条' },
        { severity: 'minor', note: '第二条' },
        { severity: 'blocker', note: '第三条' },
      ],
      note: '两处必须修',
    });
    expect(summary).toBe('评审 request_changes（blocker 2 / major 0 / minor 1） —— 两处必须修');
  });

  it('没有总体意见时落到首条发现；approve 且无 findings 就只有决定段', () => {
    expect(
      reviewVerdictSummary({ decision: 'request_changes', findings: [{ severity: 'major', note: '首条' }] })
    ).toBe('评审 request_changes（blocker 0 / major 1 / minor 0） —— 首条');
    expect(reviewVerdictSummary({ decision: 'approve', findings: [] })).toBe(
      '评审 approve（blocker 0 / major 0 / minor 0）'
    );
  });
});
