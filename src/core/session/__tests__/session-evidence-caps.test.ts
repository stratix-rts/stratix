/**
 * 单测：**限流留证的有界上限**（@since task_1797157995870_15）——
 *   留证 step 的 detail 与留证类失败原因的 reason 走**各自的一份上限**（有界、但够用）。
 *
 * 背景（真机 2026-12-07 12:27–12:28）：
 *   ① 限流失败的 session.log 里「上游限流」step 的 detail **恰好 200 字符** ——
 *      JSON 在 message 中途被截断，evidence 整段丢失（事后分不出普通限流 vs 配额耗尽）；
 *   ② 失败原因里的「上游原文：」行同样被 200 截断 —— 只剩半句上游原话。
 *
 * 口径（本文件钉住）：
 *   - 留证 step（label = SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL）的 detail：上限
 *     MAX_SESSION_EVIDENCE_DETAIL_LEN，**完整 JSON**（可 JSON.parse，evidence 在里面）；
 *   - 留证类失败原因（带 SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER 行）：上限
 *     MAX_SESSION_FAILED_REASON_LEN，「上游原文：」那一行**完整**；
 *   - **其它 step / 其它失败原因的口径一字不改**（MAX_SESSION_TASK_SUMMARY_LEN = 200）。
 */

import { normalizeSessionEventDraft } from '../machine';
import {
  MAX_SESSION_EVIDENCE_DETAIL_LEN,
  MAX_SESSION_FAILED_REASON_LEN,
  MAX_SESSION_TASK_SUMMARY_LEN,
  SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER,
  SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL,
} from '../types';

/** 一条够长的上游原文摘录（真机口径：≤ 500 字符）。 */
const longEvidence = `429 {"error":{"message":"${'上游限流原文'.repeat(40)}"}}`;

/** 留证 JSON（键序：kind → retryAfterMs → message → evidence —— 与 app 层 rateLimitFailureOf 一致）。 */
const evidenceJson = JSON.stringify({
  kind: 'quota_exhausted',
  retryAfterMs: 1_800_000,
  message: 'CLI 触发上游限流：已达成 Token Plan 用量上限',
  evidence: longEvidence,
});

describe('限流留证：step 的 detail 上限（放行本类，其它 step 不变）', () => {
  test('留证 step 的 detail 不被 200 截断：完整 JSON、evidence 在里面', () => {
    expect(evidenceJson.length).toBeGreaterThan(MAX_SESSION_TASK_SUMMARY_LEN);
    const draft = normalizeSessionEventDraft({
      type: 'step',
      payload: { label: SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL, detail: evidenceJson },
      createdAt: 1,
    });
    expect(draft.type).toBe('step');
    if (draft.type !== 'step') throw new Error('类型收窄失败');
    const detail = draft.payload.detail ?? '';
    expect(detail).toBe(evidenceJson);
    // 完整 JSON ⇒ 机器读得到 evidence（这正是真机事故丢的那一段）。
    const parsed = JSON.parse(detail) as Record<string, unknown>;
    expect(parsed.kind).toBe('quota_exhausted');
    expect(parsed.evidence).toBe(longEvidence);
  });

  test('留证 step 的 detail 仍然**有界**（超上限按上限截断，不许无界增长）', () => {
    const huge = 'x'.repeat(MAX_SESSION_EVIDENCE_DETAIL_LEN + 500);
    const draft = normalizeSessionEventDraft({
      type: 'step',
      payload: { label: SESSION_RATE_LIMIT_EVIDENCE_STEP_LABEL, detail: huge },
      createdAt: 1,
    });
    if (draft.type !== 'step') throw new Error('类型收窄失败');
    expect(draft.payload.detail?.length).toBe(MAX_SESSION_EVIDENCE_DETAIL_LEN);
  });

  test('其它 step 的 detail 口径**一字不改**（仍是 200）', () => {
    const long = 'y'.repeat(500);
    const draft = normalizeSessionEventDraft({
      type: 'step',
      payload: { label: '工作区已创建', detail: long },
      createdAt: 1,
    });
    if (draft.type !== 'step') throw new Error('类型收窄失败');
    expect(draft.payload.detail?.length).toBe(MAX_SESSION_TASK_SUMMARY_LEN);
  });
});

describe('限流留证：failed 事件的 reason 上限（放行本类，其它失败原因不变）', () => {
  test('带「上游原文：」行的失败原因不被 200 截断：那一行完整', () => {
    const reason = `CLI 触发上游限流：已达成 Token Plan 用量上限\n${SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER}${longEvidence}`;
    expect(reason.length).toBeGreaterThan(MAX_SESSION_TASK_SUMMARY_LEN);
    const draft = normalizeSessionEventDraft({
      type: 'failed',
      payload: { reason },
      createdAt: 1,
    });
    if (draft.type !== 'failed') throw new Error('类型收窄失败');
    expect(draft.payload.reason).toBe(reason);
    expect(draft.payload.reason).toContain(SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER);
    expect(draft.payload.reason).toContain(longEvidence);
  });

  test('留证类失败原因仍然**有界**（超上限按上限截断）', () => {
    const huge = `${SESSION_RATE_LIMIT_EVIDENCE_REASON_MARKER}${'z'.repeat(MAX_SESSION_FAILED_REASON_LEN + 500)}`;
    const draft = normalizeSessionEventDraft({
      type: 'failed',
      payload: { reason: huge },
      createdAt: 1,
    });
    if (draft.type !== 'failed') throw new Error('类型收窄失败');
    expect(draft.payload.reason.length).toBe(MAX_SESSION_FAILED_REASON_LEN);
  });

  test('不带留证行的失败原因口径**一字不改**（仍是 200）', () => {
    const reason = 'w'.repeat(500);
    const draft = normalizeSessionEventDraft({
      type: 'failed',
      payload: { reason },
      createdAt: 1,
    });
    if (draft.type !== 'failed') throw new Error('类型收窄失败');
    expect(draft.payload.reason.length).toBe(MAX_SESSION_TASK_SUMMARY_LEN);
  });
});
