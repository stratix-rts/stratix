/**
 * 文件职责：护栏合同**读回口**（`/api/team-guardrails/*`）的守卫
 *   （@since task_1797684978433_28 · R4 · 拾薪）。
 *
 * ============ 钉住什么 ============
 *   ① 读回的是**世界态**（注入的 missions 读口）里的编组任务 —— 不是预览内存。
 *   ② 单条读回：合同形状逐字（wipLimit / verificationCommands / writeScope）。
 *   ③ 列表读回：只列**带合同**的编组任务（没合同的进不来 —— 不编造）。
 *   ④ 读不到 ⇒ 404 + 稳定码 + 人话 hint（不拿默认合同冒充读回结果）。
 *   ⑤ 非法 mission id ⇒ 400 bad-request（不查库）。
 */

import express from 'express';
import request from 'supertest';

import {
  defaultTeamGuardrailContract,
  renderTeamGuardrailBlock,
} from '../../../../app/services/team-guardrail-contract';
import type { MissionView } from '../../../../core/types';
import { createTeamGuardrailRoutes } from '../team-guardrails';

/** 网关 404 的稳定码（字面值：守卫不 import 实现常量）。 */
const EXPECTED_CODE = 'team_guardrails_not_found';

const CONTRACT = defaultTeamGuardrailContract();

/** 造一条带护栏合同的编组任务（世界态里的形状）。 */
function missionWithGuardrails(id: string, block: string): MissionView {
  return {
    id,
    title: '一句话建队 · 你看着分工（编排者-工人）',
    phase: 'running',
    unitIds: ['unit_char_a'],
    createdAt: 1755000000000,
    brief: {
      requirements: '围绕目标实现。',
      acceptance: '真实验证作停止条件。',
      deliverables: '改动 + 交付说明。',
      constraints: `确认前零写；……\n${block}`,
    },
    instanceId: 'wsp_alpha',
  } as MissionView;
}

/** 真 express 路由（真起 app，不打桩 HTTP 层）。 */
function app(missions: readonly MissionView[]) {
  const expressApp = express();
  expressApp.use(express.json());
  expressApp.use('/api/team-guardrails', createTeamGuardrailRoutes({ getMissions: () => missions }));
  return expressApp;
}

describe('护栏合同读回口（task_1797684978433_28 · R4）', () => {
  test('① 单条读回：合同逐字（读的是世界态里的 mission）', async () => {
    const block = renderTeamGuardrailBlock(CONTRACT);
    const res = await request(app([missionWithGuardrails('ms_1', block)]))
      .get('/api/team-guardrails/ms_1')
      .expect(200);

    expect(res.body.success).toBe(true);
    expect(res.body.data.missionId).toBe('ms_1');
    expect(res.body.data.instanceId).toBe('wsp_alpha');
    expect(res.body.data.contract.wipLimit).toBe(CONTRACT.wipLimit);
    expect(res.body.data.contract.verificationCommands).toEqual(CONTRACT.verificationCommands);
    expect(res.body.data.contract.writeScope).toEqual(CONTRACT.writeScope);
  });

  test('② 列表读回：只列带合同的编组任务（没合同的进不来）', async () => {
    const block = renderTeamGuardrailBlock(CONTRACT);
    const withGuardrails = missionWithGuardrails('ms_1', block);
    const withoutGuardrails = {
      ...missionWithGuardrails('ms_2', ''),
      brief: { requirements: '没有护栏合同的一条编组任务' },
    } as MissionView;

    const res = await request(app([withGuardrails, withoutGuardrails]))
      .get('/api/team-guardrails')
      .expect(200);

    expect(res.body.data.total).toBe(1);
    expect(res.body.data.entries.map((entry: { missionId: string }) => entry.missionId)).toEqual(['ms_1']);
  });

  test('③ 读不到 ⇒ 404 + 稳定码 + 人话 hint（不拿默认合同冒充）', async () => {
    const res = await request(app([])).get('/api/team-guardrails/ms_missing').expect(404);

    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe(EXPECTED_CODE);
    expect(typeof res.body.hint).toBe('string');
    expect(res.body.hint).toContain('建队回执');
    // 关键：报文体里**没有**任何合同字段（没有默认合同顶上来）。
    expect(res.body.contract).toBeUndefined();
    expect(res.body.data).toBeUndefined();
  });

  test('④ 非法 mission id ⇒ 400 bad-request（不查库）', async () => {
    const res = await request(app([])).get('/api/team-guardrails/bad!id').expect(400);
    expect(res.body).toEqual({ success: false, error: 'bad mission id', code: 'bad-request' });
  });
});
