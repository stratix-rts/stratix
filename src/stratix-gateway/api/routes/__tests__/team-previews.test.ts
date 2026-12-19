/**
 * 文件职责：一句话建队预览路由（`/api/team-previews/*`）的**404 分型**守卫
 *   （@since task_1797517670543_98 · 试墨）。
 *
 * ============ 钉住什么 ============
 *   ① 404 分型出**稳定错误码**（preview_not_found）+ 人话 hint
 *      （说清「预览随网关进程重启失效」与「请重新生成预览」）；
 *   ② GET /:id 与 POST /:id/confirm 两条 404 路径**同码同 hint**
 *      （对端只需认一个码 ⇒ 不会「两个 404 一个有指引一个没有」）；
 *   ③ 「不存在」与「已过期」**同一码**（预览只在网关进程内存里 ⇒ 查不到就是查不到，
 *      网关没有事实去区分，硬分两码等于让网关去猜）；
 *   ④ **合法路径既有回执语义逐字不变**（成功路径报文零变化：不多字段、不换码），
 *      其余失败路径（400 守门码 / 400 bad-request / 503）逐字不变。
 *
 * ============ 输入 / 输出 / 禁止事项 ============
 *   输入：真 express 路由 + 真 supertest（不打桩 HTTP 层 ⇒ 状态码与 JSON 封装照真跑）。
 *   输出：jest 断言。
 *   禁止事项：
 *     1. 不改 src/app/services/team-preview-service.ts（其他单在跑预览域）
 *        —— 服务侧用替身注入路由，路由自己的报文逻辑照真跑；
 *     2. 码与 hint 在本文件里**写字面值**（不从路由模块 import 常量）——
 *        否则改实现就等于改断言，守卫会自己给自己盖章。
 */

import express from 'express';
import request from 'supertest';

import {
  TeamPreviewError,
  type TeamPreview,
  type TeamPreviewConfirmResult,
  type TeamPreviewService,
} from '../../../../app/services/team-preview-service';
import { createTeamPreviewRoutes } from '../team-previews';

/** 网关 404 分型的稳定码（字面值：守卫不 import 实现常量）。 */
const EXPECTED_CODE = 'preview_not_found';

// ---------------------------------------------------------------- 夹具

const PREVIEW: TeamPreview = {
  version: 1,
  previewId: 'tprev_1_1755000000000',
  status: 'draft',
  goal: '做完自己改到通过',
  template: 'evaluator-optimizer',
  templateLabel: '做完自己改到通过（评估-优化自循环）',
  // 人数来源：用户没说人数 ⇒ 模板默认（evaluator-optimizer 整队固定，spec.size = 2）。
  headcountSource: {
    origin: 'template-default',
    label: '模板默认人数',
    requested: null,
    basis: 'template-default',
    applied: 2,
    templateDefault: 2,
    clamped: false,
    clampedFrom: null,
    note: '用户没说人数 · 按模板默认 2 人',
  },
  // 队形规格：逐字取自 team-intent-matcher 的 TEAM_TEMPLATE_SPECS['evaluator-optimizer']。
  formation: {
    template: 'evaluator-optimizer',
    label: '做完自己改到通过（评估-优化自循环）',
    seats: [
      { role: 'worker', roleLabel: '工人', count: 1 },
      { role: 'reviewer', roleLabel: '复核者', count: 1 },
    ],
    size: 2,
    summary: '评估-优化：一名工人实施、一名复核者独立评估，不通过带差异返修',
  },
  // 规范真相源：members 按队形位展开（工人 → 复核者；此模板无编排者位），
  //   与位置投影平铺（[orchestrator=队首, ...workers=中段, reviewer=末位]）逐字相等。
  members: [
    {
      role: 'worker',
      roleLabel: '工人',
      name: '目标工人',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '【工人】按目标协作',
      dutySource: {
        origin: 'template-default',
        label: '模板默认',
        duty: null,
        generic: true,
        note: '用户没点名这个位子的职责（通用成员，按模板补位）',
      },
    },
    {
      role: 'reviewer',
      roleLabel: '复核者',
      name: '目标复核者',
      agentKind: 'claude-code',
      skinId: 'skin-default',
      persona: '【复核者】按目标协作',
      dutySource: {
        origin: 'template-default',
        label: '模板默认',
        duty: null,
        generic: true,
        note: '用户没点名这个位子的职责（通用成员，按模板补位）',
      },
    },
  ],
  instanceId: 'wsp_alpha',
  createdAt: 1755000000000,
  // 位置投影（队首/中段/末位）：lead = 工人，middle = []，tail = 复核者 —— 平铺 = members。
  orchestrator: {
    role: 'worker',
    roleLabel: '工人',
    name: '目标工人',
    agentKind: 'claude-code',
    skinId: 'skin-default',
    persona: '【工人】按目标协作',
    dutySource: {
      origin: 'template-default',
      label: '模板默认',
      duty: null,
      generic: true,
      note: '用户没点名这个位子的职责（通用成员，按模板补位）',
    },
  },
  workers: [],
  reviewer: {
    role: 'reviewer',
    roleLabel: '复核者',
    name: '目标复核者',
    agentKind: 'claude-code',
    skinId: 'skin-default',
    persona: '【复核者】按目标协作',
    dutySource: {
      origin: 'template-default',
      label: '模板默认',
      duty: null,
      generic: true,
      note: '用户没点名这个位子的职责（通用成员，按模板补位）',
    },
  },
  guardrails: {
    verificationStopCondition: '真实验证作停止条件：验收命令全部 exit 0 才算完成。',
    maxReworkRounds: 3,
    timeoutMs: 900000,
    maxOutputEvents: 64,
    wipLimit: 4,
    singleDriver: true,
    confirmedBy: 'ui-copilot',
    haltEndpoint: 'POST /api/tasks/:taskId/evaluation/halt',
    // 护栏合同（@since task_1797684978433_28 · R4）：验收命令 + 写范围随队生成。
    verificationCommands: [{ name: 'typecheck', command: 'npm run typecheck' }],
    writeScope: {
      allowedPaths: [],
      forbiddenPaths: ['.github', 'package-lock.json'],
    },
  },
  plannedCommands: [
    { key: 'character.create#1', command: 'character.create', payload: { name: '目标工人' } },
    { key: 'character.create#2', command: 'character.create', payload: { name: '目标复核者' } },
    { key: 'mission.create', command: 'mission.create', payload: { title: '一句话建队 · 做完自己改到通过' } },
  ],
};

const CONFIRM_RESULT: TeamPreviewConfirmResult = {
  previewId: PREVIEW.previewId,
  instanceId: PREVIEW.instanceId,
  idempotencyKey: 'tw_tprev_1_1755000000000_abc',
  status: 'succeeded',
  steps: [
    { key: 'character.create#1', command: 'character.create', executed: true, ref: { kind: 'character', id: 'ch_a' } },
    { key: 'mission.create', command: 'mission.create', executed: true, ref: { kind: 'mission', id: 'ms_1' } },
    // G3 确认链补开工步（task_1797530690518_1）：mission.create 成功后立即接单开工。
    { key: 'mission.confirm', command: 'mission.confirm', executed: true, ref: { kind: 'mission', id: 'ms_1' } },
  ],
  characterIds: ['ch_a'],
  missionId: 'ms_1',
  // G3：最终编组相位如实随回执（running = 已开工）。
  missionPhase: 'running',
  failedKey: null,
  error: null,
};

/** 路由用的服务替身（只覆盖路由真正用到的方法）。 */
function fakeService(overrides: Partial<TeamPreviewService> = {}): TeamPreviewService {
  return {
    pendingCount: () => 1,
    preview: () => PREVIEW,
    confirm: async () => CONFIRM_RESULT,
    get: (previewId: string) => (previewId === PREVIEW.previewId ? PREVIEW : null),
    ...overrides,
  };
}

/** 真 express 路由（真起 app，不打桩 HTTP 层）。 */
function app(service: TeamPreviewService | null) {
  const expressApp = express();
  expressApp.use(express.json());
  expressApp.use('/api/team-previews', createTeamPreviewRoutes(service));
  return expressApp;
}

/** confirm 的合法请求体（逐字带 confirmed / instanceId / driverId / idempotencyKey）。 */
const CONFIRM_BODY = {
  confirmed: true,
  instanceId: 'wsp_alpha',
  driverId: 'ui-copilot',
  idempotencyKey: 'tw_tprev_1_1755000000000_abc',
};

// ---------------------------------------------------------------- 守卫

describe('一句话建队预览路由（404 分型 · task_1797517670543_98）', () => {
  test('① GET /:id 未知 id ⇒ 404 + 稳定码 + 人话 hint', async () => {
    const res = await request(app(fakeService())).get('/api/team-previews/tprev_missing').expect(404);

    expect(res.body.success).toBe(false);
    expect(res.body.code).toBe(EXPECTED_CODE);
    // 码换掉了：旧的裸 'not-found' 不再是 404 的对外身份。
    expect(res.body.code).not.toBe('not-found');
    // hint 说清两件事：为什么会失效 + 下一步怎么办。
    expect(typeof res.body.hint).toBe('string');
    expect(res.body.hint).toContain('进程');
    expect(res.body.hint).toContain('重启');
    expect(res.body.hint).toContain('重新生成预览');
    // 抬头是人话（不是裸英文短语）。
    expect(res.body.error).toBe('预览不存在或已过期');
    // 报文形状固定（多一个字段就漂 ⇒ 逐键钉死）。
    expect(Object.keys(res.body).sort()).toEqual(['code', 'error', 'hint', 'success']);
  });

  test('② confirm 侧 404（服务报 not-found）⇒ 与 GET 侧同码同 hint', async () => {
    const service = fakeService({
      confirm: async () => {
        throw new TeamPreviewError('not-found', '预览 tprev_missing 不存在');
      },
    });
    const res = await request(app(service))
      .post('/api/team-previews/tprev_missing/confirm')
      .send(CONFIRM_BODY)
      .expect(404);

    expect(res.body.code).toBe(EXPECTED_CODE);
    expect(res.body.hint).toContain('重新生成预览');
    expect(Object.keys(res.body).sort()).toEqual(['code', 'error', 'hint', 'success']);
  });

  test('③ 两条 404 路径给的是**同一个**回执体（对端只需认一个码）', async () => {
    const service = fakeService({
      confirm: async () => {
        throw new TeamPreviewError('not-found', '预览 tprev_missing 不存在');
      },
    });
    const getRes = await request(app(fakeService())).get('/api/team-previews/tprev_missing').expect(404);
    const confirmRes = await request(app(service))
      .post('/api/team-previews/tprev_missing/confirm')
      .send(CONFIRM_BODY)
      .expect(404);

    expect(confirmRes.body).toEqual(getRes.body);
  });

  test('④ 合法路径既有回执语义逐字不变（成功路径零变化）', async () => {
    const service = fakeService();

    // GET 读回：成功体只有 success + data（不多码、不多 hint）。
    const getRes = await request(app(service)).get(`/api/team-previews/${PREVIEW.previewId}`).expect(200);
    expect(getRes.body).toEqual({ success: true, data: PREVIEW });

    // POST 生成预览：成功体同样只有 success + data。
    const createRes = await request(app(service))
      .post('/api/team-previews')
      .send({ goal: '做完自己改到通过', instanceId: 'wsp_alpha' })
      .expect(200);
    expect(createRes.body).toEqual({ success: true, data: PREVIEW });

    // POST confirm：成功体同样只有 success + data。
    const confirmRes = await request(app(service))
      .post(`/api/team-previews/${PREVIEW.previewId}/confirm`)
      .send(CONFIRM_BODY)
      .expect(200);
    expect(confirmRes.body).toEqual({ success: true, data: CONFIRM_RESULT });
  });

  test('⑤ 其余失败路径逐字不变（400 守门码 / 400 bad-request / 503）', async () => {
    // 确认侧其它预写守门码：状态码、报文、无 hint。
    const guardService = fakeService({
      confirm: async () => {
        throw new TeamPreviewError('instance-mismatch', '确认所在项目与预览生成项目不一致');
      },
    });
    const guardRes = await request(app(guardService))
      .post(`/api/team-previews/${PREVIEW.previewId}/confirm`)
      .send(CONFIRM_BODY)
      .expect(400);
    expect(guardRes.body).toEqual({
      success: false,
      error: '确认所在项目与预览生成项目不一致',
      code: 'instance-mismatch',
    });

    // 预览侧的意图兜底码（含 suggestion）逐字不变。
    const fallbackService = fakeService({
      preview: () => {
        throw new TeamPreviewError('no-template-match', '这句话里没认出建队方式', '四类说法任选其一');
      },
    });
    const fallbackRes = await request(app(fallbackService))
      .post('/api/team-previews')
      .send({ goal: '随便一句', instanceId: 'wsp_alpha' })
      .expect(400);
    expect(fallbackRes.body).toEqual({
      success: false,
      error: '这句话里没认出建队方式',
      code: 'no-template-match',
      suggestion: '四类说法任选其一',
    });

    // 非法预览 id：仍是 bad-request 400。
    const badIdRes = await request(app(fakeService())).get('/api/team-previews/bad!id').expect(400);
    expect(badIdRes.body).toEqual({ success: false, error: 'bad preview id', code: 'bad-request' });

    // 服务未附着：仍是 unavailable 503。
    const downRes = await request(app(null)).get(`/api/team-previews/${PREVIEW.previewId}`).expect(503);
    expect(downRes.body).toEqual({
      success: false,
      error: 'team preview service not attached',
      code: 'unavailable',
    });
  });
});
