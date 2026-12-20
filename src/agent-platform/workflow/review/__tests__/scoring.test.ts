/**
 * 文件职责：**评测样本集与打分的测试**（@since v3.4，task_230 / mission_1796617749361_28）。
 *
 *   口径：`docs/REVIEW-PIPELINE.md` §5「事故即评测样本」——
 *   审查规则每次改动都要重打分，门槛写死在测试里（准确率 / 噪音率 / 漏报率 + 既有问题不泄漏）。
 */
// @deprecated 2026-12-20 —— agent-platform 编排域已退役（裁决在 core service）。下线文档：docs/deprecations/agent-platform-langchain.md。禁止新增引用；删除按该文档清单执行。

import { REVIEW_TRIAGE_SAMPLES, scoreRules } from '../index';

describe('审查发现治理：评测样本集', () => {
  it('样本集不少于 8 条', () => {
    expect(REVIEW_TRIAGE_SAMPLES.length).toBeGreaterThanOrEqual(8);
  });

  it('样本 id 唯一', () => {
    const ids = REVIEW_TRIAGE_SAMPLES.map((sample) => sample.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('覆盖四类必测场景：真实缺陷 / 纯风格噪音 / 既有问题 / 重复发现', () => {
    const verdicts = REVIEW_TRIAGE_SAMPLES.flatMap((sample) => Object.values(sample.truth));
    expect(verdicts).toContain('publish');
    expect(verdicts).toContain('drop');
    expect(verdicts).toContain('pre-existing');
    expect(verdicts).toContain('suppressed');
  });

  it('存在一条样本用风格类发现当噪音（两路命中仍丢弃）', () => {
    const styleSample = REVIEW_TRIAGE_SAMPLES.find((sample) =>
      sample.findings.some((finding) => finding.category === 'style')
    );
    expect(styleSample).toBeDefined();
    expect(styleSample!.findings.filter((finding) => finding.category === 'style')).toHaveLength(2);
  });
});

describe('审查发现治理：打分', () => {
  const score = scoreRules(REVIEW_TRIAGE_SAMPLES);

  it('准确率不低于 0.9', () => {
    expect(score.accuracy).toBeGreaterThanOrEqual(0.9);
  });

  it('噪音率不高于 0.1', () => {
    expect(score.noiseRate).toBeLessThanOrEqual(0.1);
  });

  it('漏报率不高于 0.1', () => {
    expect(score.missRate).toBeLessThanOrEqual(0.1);
  });

  it('既有问题不泄漏到发布结论（不怪本单作者）', () => {
    expect(score.preExistingLeak).toBe(0);
    expect(score.preExistingCorrect).toBeGreaterThanOrEqual(2);
  });

  it('上一轮已提过的结论不重复报告', () => {
    expect(score.suppressedLeak).toBe(0);
    expect(score.suppressedCorrect).toBeGreaterThanOrEqual(2);
  });

  it('发布出去的结论都有投票支撑', () => {
    expect(score.published).toBeGreaterThan(0);
    expect(score.falsePositives).toBe(0);
  });

  it('每条样本都记了分', () => {
    expect(score.perSample).toHaveLength(REVIEW_TRIAGE_SAMPLES.length);
  });
});
