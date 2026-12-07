/**
 * 单测：副驾工具栏的纯函数模型（hud/panels/copilot-toolbar-model.ts，task_222）。
 * 覆盖：resolveCopilotDriverState 的优先级矩阵 / 四个文案函数对四态的逐字输出 /
 *   receiptFromResult 对四种结果（含 degraded 元数据）/ copilotSummaryText 全表 / degradedReasonFromResult。
 * 零 DOM：模型文件不碰 document，本套在 node 环境直接跑。
 */

import type {
  AtlasCopilotPlannedSegment,
  AtlasCopilotResultSegment,
  AtlasCopilotRouteTarget,
  AtlasCopilotSubmitResult,
} from '../../core/project/atlas-copilot';
import type { ProjectDriverState } from '../../core/task/driver';
import {
  COPILOT_CLI_MISSING_REASON,
  DEFAULT_DEGRADED_REASON,
  RECEIPT_AUTO_COLLAPSE_MS,
  clampCopilotText,
  copilotBadgeText,
  copilotBadgeTitle,
  copilotMissionSummaryText,
  copilotPlaceholder,
  copilotRecipientLabel,
  copilotSegmentStatusLabel,
  copilotSummaryText,
  degradedReasonFromResult,
  receiptFromError,
  receiptFromResult,
  resolveCopilotDriverState,
  routesToCopilot,
} from '../panels/copilot-toolbar-model';
import type { CopilotDriverInput, CopilotDriverState } from '../panels/copilot-toolbar-model';

// —— 四态夹具 ——

const READY: CopilotDriverState = { kind: 'ready', agent: 'kimi' };
const READY_UNKNOWN: CopilotDriverState = { kind: 'ready', agent: null };
const EXTERNAL: CopilotDriverState = { kind: 'external', driver: '寻迹' };
const DEGRADED: CopilotDriverState = { kind: 'degraded', reason: '限流冷却中' };
const OFFLINE: CopilotDriverState = { kind: 'disconnected' };

const ME = 'inst-me';

function driver(instanceId: string, name: string): ProjectDriverState {
  return { instanceId, driver: name, updatedAt: 1 };
}

/** 「一切正常」的输入：在线、本副本是默认 driver、kimi 已装、没降级过。 */
function baseline(overrides: Partial<CopilotDriverInput> = {}): CopilotDriverInput {
  return {
    gateway: 'online',
    drivers: [driver(ME, 'ui-copilot')],
    instanceId: ME,
    copilotAgentKind: 'kimi',
    copilotAgentInstalled: true,
    degradedReason: null,
    ...overrides,
  };
}

// —— 结果夹具 ——

function target(instanceId: string, projectName: string): AtlasCopilotRouteTarget {
  return { instanceId, projectId: `proj-${instanceId}`, projectName };
}

function planned(prompt: string, instanceId: string, name: string): AtlasCopilotPlannedSegment {
  return { prompt, target: target(instanceId, name), routeReason: 'description', dependsOn: null };
}

function segment(prompt: string, instanceId: string, name: string, status: AtlasCopilotResultSegment['status']): AtlasCopilotResultSegment {
  return {
    ...planned(prompt, instanceId, name),
    segmentId: `seg-${instanceId}`,
    dependsOnTaskId: null,
    taskId: null,
    characterId: null,
    characterName: null,
    status,
    summary: '',
  };
}

describe('resolveCopilotDriverState：优先级矩阵', () => {
  test('一切正常 ⇒ ready，agent = 副驾 CLI 种类', () => {
    expect(resolveCopilotDriverState(baseline())).toEqual({ kind: 'ready', agent: 'kimi' });
  });

  test('离线压过外部驱动：gateway=offline ⇒ disconnected，哪怕本副本是外部驱动且 CLI 没装', () => {
    const state = resolveCopilotDriverState(baseline({
      gateway: 'offline',
      drivers: [driver(ME, 'external:xunji')],
      copilotAgentInstalled: false,
      degradedReason: '限流冷却中',
    }));
    expect(state).toEqual({ kind: 'disconnected' });
  });

  test('外部驱动压过降级：本副本 driver=external:<名字> ⇒ external，名字去掉前缀（CLI 没装 / 降级过都不看）', () => {
    const state = resolveCopilotDriverState(baseline({
      drivers: [driver(ME, 'external:xunji')],
      copilotAgentInstalled: false,
      degradedReason: '限流冷却中',
    }));
    expect(state).toEqual({ kind: 'external', driver: 'xunji' });
  });

  test('外部驱动名字两端的空白去掉；external: 后面是空的 ⇒ 仍是外部驱动，名字退回标识原文', () => {
    expect(resolveCopilotDriverState(baseline({ drivers: [driver(ME, 'external:  xunji ')] })))
      .toEqual({ kind: 'external', driver: 'xunji' });
    expect(resolveCopilotDriverState(baseline({ drivers: [driver(ME, 'external:')] })))
      .toEqual({ kind: 'external', driver: 'external:' });
  });

  test('不带前缀的裸标识（stratix_driver_claim 的口径，例如 xunji / openclaw:main）同样是外部驱动；ui-copilot = 内置', () => {
    expect(resolveCopilotDriverState(baseline({ drivers: [driver(ME, 'xunji')] })))
      .toEqual({ kind: 'external', driver: 'xunji' });
    expect(resolveCopilotDriverState(baseline({ drivers: [driver(ME, 'openclaw:main')] })))
      .toEqual({ kind: 'external', driver: 'openclaw:main' });
    expect(resolveCopilotDriverState(baseline({ drivers: [driver(ME, 'ui-copilot')] })))
      .toEqual({ kind: 'ready', agent: 'kimi' });
  });

  test('副驾 CLI 未安装 ⇒ degraded，reason =「副驾 CLI 未安装」', () => {
    expect(resolveCopilotDriverState(baseline({ copilotAgentInstalled: false })))
      .toEqual({ kind: 'degraded', reason: COPILOT_CLI_MISSING_REASON });
    expect(COPILOT_CLI_MISSING_REASON).toBe('副驾 CLI 未安装');
  });

  test('最近一次结果降级 ⇒ degraded，reason 取结果里的原因', () => {
    expect(resolveCopilotDriverState(baseline({ degradedReason: '限流冷却中' })))
      .toEqual({ kind: 'degraded', reason: '限流冷却中' });
  });

  test('结果降级的原因与 CLI 未安装同时存在 ⇒ 取结果里的原因（更具体、更新）', () => {
    expect(resolveCopilotDriverState(baseline({ degradedReason: '会话不可用', copilotAgentInstalled: false })))
      .toEqual({ kind: 'degraded', reason: '会话不可用' });
  });

  test('gateway=null（没接探测，本地直连）⇒ 当在线', () => {
    expect(resolveCopilotDriverState(baseline({ gateway: null }))).toEqual({ kind: 'ready', agent: 'kimi' });
  });

  test('gateway=degraded（HTTP 通、WS 断）⇒ 不是离线：副驾提交走 HTTP，照常 ready', () => {
    expect(resolveCopilotDriverState(baseline({ gateway: 'degraded' }))).toEqual({ kind: 'ready', agent: 'kimi' });
  });

  test('drivers 里**别的副本**的外部驱动不影响本副本', () => {
    const state = resolveCopilotDriverState(baseline({
      drivers: [driver('inst-other', 'external:xunji'), driver(ME, 'ui-copilot')],
    }));
    expect(state).toEqual({ kind: 'ready', agent: 'kimi' });
  });

  test('在大厅（instanceId=null）⇒ 没有「本副本」⇒ 不判外部驱动', () => {
    const state = resolveCopilotDriverState(baseline({
      instanceId: null,
      drivers: [driver('inst-other', 'external:xunji')],
    }));
    expect(state).toEqual({ kind: 'ready', agent: 'kimi' });
  });

  test('drivers=null（读不到）⇒ 当没有外部驱动；agentKind=null ⇒ ready 但种类未知', () => {
    expect(resolveCopilotDriverState(baseline({ drivers: null, copilotAgentKind: null })))
      .toEqual({ kind: 'ready', agent: null });
  });

  test('CLI 装没装 = null（不知道）⇒ 不判降级（未知 ≠ 没装）', () => {
    expect(resolveCopilotDriverState(baseline({ copilotAgentInstalled: null })))
      .toEqual({ kind: 'ready', agent: 'kimi' });
  });

  test('降级原因截到 ≤12 字（单行化 + 超长加省略号）', () => {
    const state = resolveCopilotDriverState(baseline({ degradedReason: '这是一段非常非常长的降级原因说明文字\n第二行' }));
    expect(state.kind).toBe('degraded');
    if (state.kind !== 'degraded') throw new Error('unreachable');
    expect(Array.from(state.reason).length).toBeLessThanOrEqual(12);
    expect(state.reason.endsWith('…')).toBe(true);
    expect(state.reason).not.toContain('\n');
  });
});

describe('四态文案（逐字）', () => {
  test('徽标文字', () => {
    expect(copilotBadgeText(READY)).toBe('副驾 · kimi');
    expect(copilotBadgeText(READY_UNKNOWN)).toBe('副驾');
    expect(copilotBadgeText(EXTERNAL)).toBe('外部驱动 · 寻迹');
    expect(copilotBadgeText(DEGRADED)).toBe('未就绪 · 限流冷却中');
    expect(copilotBadgeText(OFFLINE)).toBe('网关离线');
  });

  test('收件人徽标（≤2 字）', () => {
    expect(copilotRecipientLabel(READY)).toBe('副驾');
    expect(copilotRecipientLabel(EXTERNAL)).toBe('外部');
    expect(copilotRecipientLabel(DEGRADED)).toBe('直派');
    expect(copilotRecipientLabel(OFFLINE)).toBe('离线');
  });

  test('占位文案（设计稿 F5）', () => {
    expect(copilotPlaceholder(READY)).toBe('跟副驾说一句话，回车派活（/ 开头走命令）…');
    expect(copilotPlaceholder(EXTERNAL)).toBe('外部驱动「寻迹」在听，回车派活（/ 开头走命令）…');
    expect(copilotPlaceholder(DEGRADED)).toBe('副驾未就绪（限流冷却中），回车直接发起任务（/ 开头走命令）…');
    expect(copilotPlaceholder(OFFLINE)).toBe('网关离线，暂时无法派活');
    // 旧文案承诺「直接派活」—— 四态里一律不许再出现
    for (const state of [READY, EXTERNAL, DEGRADED, OFFLINE]) {
      expect(copilotPlaceholder(state)).not.toContain('直接派活');
    }
  });

  test('徽标悬停提示（设计稿 D 表四句）', () => {
    expect(copilotBadgeTitle(READY)).toBe('内置副驾 kimi 已就绪。你在这里打的话会交给它，它可以直接回答、拆单派发，或先反问你。');
    expect(copilotBadgeTitle(READY_UNKNOWN)).toBe('内置副驾已就绪。你在这里打的话会交给它，它可以直接回答、拆单派发，或先反问你。');
    expect(copilotBadgeTitle(EXTERNAL)).toBe('副驾由外部 agent「寻迹」担任，输入照常发给它。点「收回」把副驾交还内置。');
    expect(copilotBadgeTitle(DEGRADED)).toBe('副驾未就绪（限流冷却中）。现在输入会退回「直接发起任务」，不经过副驾。');
    expect(copilotBadgeTitle(OFFLINE)).toBe('网关离线，暂时无法派活。恢复后自动回到副驾。');
  });

  test('是否交给副驾：除离线外都是 true', () => {
    expect(routesToCopilot(READY)).toBe(true);
    expect(routesToCopilot(EXTERNAL)).toBe(true);
    expect(routesToCopilot(DEGRADED)).toBe(true);
    expect(routesToCopilot(OFFLINE)).toBe(false);
  });
});

describe('receiptFromResult：四种结果', () => {
  test('responded ⇒ 直答，正文 = reply', () => {
    expect(receiptFromResult({ kind: 'responded', requestId: 'r1', done: true, reply: '先这样。\n再那样。' }))
      .toEqual({ kind: 'responded', text: '先这样。\n再那样。' });
  });

  test('dispatched ⇒ count = 段数；段标题 = prompt 首行截 30 字；状态走 PHASE_LABELS，缺省查段状态词表，再缺省原样', () => {
    const longPrompt = `${'很长的段标题'.repeat(10)}\n第二行不该进标题`;
    const receipt = receiptFromResult({
      kind: 'dispatched',
      requestId: 'r2',
      done: false,
      reply: '已拆成 3 段',
      segments: [
        segment('第一段\n正文', 'a', '项目甲', 'running'),
        segment('第二段', 'b', '项目乙', 'queued'),
        segment(longPrompt, 'c', '项目丙', 'blocked'),
      ],
    });
    expect(receipt.kind).toBe('dispatched');
    if (receipt.kind !== 'dispatched') throw new Error('unreachable');
    expect(receipt.count).toBe(3);
    expect(receipt.reply).toBe('已拆成 3 段');
    expect(receipt.segments[0]).toEqual({ title: '第一段', status: '进行中' }); // PHASE_LABELS 有 running
    expect(receipt.segments[1]).toEqual({ title: '第二段', status: '排队中' }); // PHASE_LABELS 没有 ⇒ 段状态词表
    expect(receipt.segments[2]).toEqual({ title: `${'很长的段标题'.repeat(5).slice(0, 29)}…`, status: '已阻断' });
    expect(Array.from(receipt.segments[2].title).length).toBeLessThanOrEqual(30);
  });

  test('段状态词表：PHASE_LABELS 优先，其次本表，都没有才原样', () => {
    expect(copilotSegmentStatusLabel('running')).toBe('进行中');
    expect(copilotSegmentStatusLabel('cancelled')).toBe('已取消');
    expect(copilotSegmentStatusLabel('completed')).toBe('已完成');
    expect(copilotSegmentStatusLabel('awaiting_approval')).toBe('等待计划批准');
    expect(copilotSegmentStatusLabel('failed')).toBe('失败');
    expect(copilotSegmentStatusLabel('missing')).toBe('状态暂不可读');
    expect(copilotSegmentStatusLabel('never-heard-of')).toBe('never-heard-of');
  });

  test('dispatched 的 done=true 与 done=false 投影相同（轮询不在本模型）', () => {
    const base = {
      kind: 'dispatched' as const,
      requestId: 'r2',
      reply: '',
      segments: [segment('一段', 'a', '项目甲', 'completed')],
    };
    expect(receiptFromResult({ ...base, done: true })).toEqual(receiptFromResult({ ...base, done: false }));
  });

  test('confirmation-required ⇒ 候选带序号（0 起）与项目名，带 requestId', () => {
    const receipt = receiptFromResult({
      kind: 'confirmation-required',
      requestId: 'req-9',
      question: '你说的是哪个项目？',
      candidates: [target('a', '甲项目'), target('b', '乙项目')],
      proposedSegments: [planned('做点事', 'a', '甲项目')],
    });
    expect(receipt).toEqual({
      kind: 'confirmation',
      question: '你说的是哪个项目？',
      candidates: [
        { index: 0, label: '甲项目' },
        { index: 1, label: '乙项目' },
      ],
      requestId: 'req-9',
    });
  });

  test('rejected ⇒ 原因 = error', () => {
    expect(receiptFromResult({ kind: 'rejected', requestId: 'r3', error: '任务合同缺目标' }))
      .toEqual({ kind: 'rejected', reason: '任务合同缺目标' });
  });

  test('degraded 元数据不进回执模型（它只喂 driver 态）', () => {
    const receipt = receiptFromResult({ kind: 'responded', requestId: 'r1', done: true, reply: 'x', degraded: true, degradationReason: '限流' });
    expect(receipt).toEqual({ kind: 'responded', text: 'x' });
  });

  test('运行时形状不合法（未知 kind）⇒ 如实回一条拒绝回执，不返回 undefined', () => {
    const malformed = { kind: 'never-heard-of', requestId: 'r0' } as unknown as AtlasCopilotSubmitResult;
    expect(receiptFromResult(malformed)).toEqual({ kind: 'rejected', reason: '副驾返回了无法识别的结果' });
  });
});

describe('receiptFromError：端口 reject', () => {
  test('Error 取 message；非 Error 取 String；截 60 字', () => {
    expect(receiptFromError(new Error('Atlas 服务不可达'))).toEqual({ kind: 'rejected', reason: 'Atlas 服务不可达' });
    expect(receiptFromError('boom')).toEqual({ kind: 'rejected', reason: 'boom' });
    const long = receiptFromError(new Error('错'.repeat(80)));
    expect(long.kind).toBe('rejected');
    expect(Array.from((long as { reason: string }).reason).length).toBeLessThanOrEqual(60);
  });
});

describe('copilotSummaryText：全表', () => {
  const responded = receiptFromResult({ kind: 'responded', requestId: 'r1', done: true, reply: '首行回答\n第二行\n第三行' });
  const dispatched = receiptFromResult({
    kind: 'dispatched', requestId: 'r2', done: true, reply: '', segments: [segment('一', 'a', '甲', 'queued'), segment('二', 'b', '乙', 'queued')],
  });
  const confirmation = receiptFromResult({
    kind: 'confirmation-required', requestId: 'r3', question: '?', candidates: [target('a', '甲')], proposedSegments: [],
  });
  const rejected = receiptFromResult({ kind: 'rejected', requestId: 'r4', error: '没有可承接的角色' });

  test('忙碌压过一切（哪怕同时有回执）', () => {
    expect(copilotSummaryText(responded, 0)).toBe('副驾正在处理… 0s');
    expect(copilotSummaryText(responded, 12)).toBe('副驾正在处理… 12s');
    expect(copilotSummaryText(null, 34)).toBe('副驾正在处理… 34s');
  });

  test('没有回执 ⇒ 空串', () => {
    expect(copilotSummaryText(null, null)).toBe('');
  });

  test('responded =「副驾：<首行，截 40 字>」', () => {
    expect(copilotSummaryText(responded, null)).toBe('副驾：首行回答');
    const long = receiptFromResult({ kind: 'responded', requestId: 'r', done: true, reply: `${'长'.repeat(60)}\n第二行` });
    const text = copilotSummaryText(long, null);
    expect(text.startsWith('副驾：')).toBe(true);
    expect(text).not.toContain('第二行');
    expect(Array.from(text).length).toBeLessThanOrEqual('副驾：'.length + 40);
  });

  test('dispatched =「副驾已派单 n 段」', () => {
    expect(copilotSummaryText(dispatched, null)).toBe('副驾已派单 2 段');
  });

  test('confirmation =「副驾需要你确认」；rejected =「副驾拒绝：<原因，截 24 字>」；notice = 原文', () => {
    expect(copilotSummaryText(confirmation, null)).toBe('副驾需要你确认');
    expect(copilotSummaryText(rejected, null)).toBe('副驾拒绝：没有可承接的角色');
    const longReason = copilotSummaryText({ kind: 'rejected', reason: '因'.repeat(40) }, null);
    expect(Array.from(longReason).length).toBeLessThanOrEqual('副驾拒绝：'.length + 24);
    expect(copilotSummaryText({ kind: 'notice', text: '已取消' }, null)).toBe('已取消');
    expect(copilotSummaryText({ kind: 'notice', text: '已收回副驾控制权' }, null)).toBe('已收回副驾控制权');
  });
});

describe('R2：摘要位的兜底链（task_222 R2 —— 忙碌 > 待确认 > 回执摘要 > 在办任务摘要 > 空）', () => {
  const responded = receiptFromResult({ kind: 'responded', requestId: 'r1', done: true, reply: '首行回答' });
  const confirmation = receiptFromResult({
    kind: 'confirmation-required', requestId: 'r2', question: '?', candidates: [target('a', '甲')], proposedSegments: [],
  });
  const mission = copilotMissionSummaryText({ title: '限流分类两处缺口', phaseLabel: '进行中' });

  test('在办任务摘要 =「在办任务 · <标题> · <相位>」', () => {
    expect(mission).toBe('在办任务 · 限流分类两处缺口 · 进行中');
    // 标题不截断：显示层用单行省略，完整文本进 title
    const long = copilotMissionSummaryText({ title: '长'.repeat(80), phaseLabel: '进行中' });
    expect(Array.from(long)).toHaveLength('在办任务 · '.length + 80 + ' · 进行中'.length);
  });

  test('没有回执、没有待确认 ⇒ 摘要位出在办任务摘要；没有在办任务 ⇒ 空串', () => {
    expect(copilotSummaryText(null, null, { pendingCount: 0, mission })).toBe(mission);
    expect(copilotSummaryText(null, null, { pendingCount: 0, mission: null })).toBe('');
    // 老调用（不传兜底）逐字不变
    expect(copilotSummaryText(null, null)).toBe('');
  });

  test('待确认压过回执摘要；但回执本身就是那条确认回执时仍用回执自己的文案', () => {
    expect(copilotSummaryText(responded, null, { pendingCount: 1, mission })).toBe('副驾需要你确认（1 项）');
    expect(copilotSummaryText(confirmation, null, { pendingCount: 1, mission })).toBe('副驾需要你确认');
    expect(copilotSummaryText(null, null, { pendingCount: 2, mission })).toBe('副驾需要你确认（2 项）');
  });

  test('忙碌仍然压过一切（含待确认与在办任务摘要）', () => {
    expect(copilotSummaryText(responded, 3, { pendingCount: 1, mission })).toBe('副驾正在处理… 3s');
    expect(copilotSummaryText(null, 0, { pendingCount: 1, mission })).toBe('副驾正在处理… 0s');
  });
});

describe('degradedReasonFromResult', () => {
  test('degraded=true ⇒ 原因（截 12 字）；没给原因 ⇒「规则路由」', () => {
    expect(degradedReasonFromResult({ kind: 'responded', requestId: 'r', done: true, reply: '', degraded: true, degradationReason: '限流冷却中' }))
      .toBe('限流冷却中');
    expect(degradedReasonFromResult({ kind: 'responded', requestId: 'r', done: true, reply: '', degraded: true }))
      .toBe(DEFAULT_DEGRADED_REASON);
    expect(DEFAULT_DEGRADED_REASON).toBe('规则路由');
    const long = degradedReasonFromResult({ kind: 'responded', requestId: 'r', done: true, reply: '', degraded: true, degradationReason: '原'.repeat(30) });
    expect(long).not.toBeNull();
    expect(Array.from(long ?? '').length).toBeLessThanOrEqual(12);
  });

  test('没有 degraded 标记 ⇒ null（哪怕写了原因 / mode=rules）', () => {
    expect(degradedReasonFromResult({ kind: 'responded', requestId: 'r', done: true, reply: '' })).toBeNull();
    expect(degradedReasonFromResult({ kind: 'rejected', requestId: 'r', error: 'x', mode: 'rules', degradationReason: '限流' })).toBeNull();
  });

  test('degraded=false ⇒ null', () => {
    expect(degradedReasonFromResult({ kind: 'responded', requestId: 'r', done: true, reply: '', degraded: false, degradationReason: '限流' })).toBeNull();
  });
});

describe('常量与工具', () => {
  test('自动收起时间：responded 8s / dispatched 12s / rejected 8s / notice 8s / 待确认不自动收起', () => {
    expect(RECEIPT_AUTO_COLLAPSE_MS).toEqual({
      responded: 8_000,
      dispatched: 12_000,
      confirmation: null,
      rejected: 8_000,
      notice: 8_000,
    });
  });

  test('clampCopilotText 按码点截断，不劈开代理对', () => {
    expect(clampCopilotText('短', 12)).toBe('短');
    expect(clampCopilotText('一二三四五', 3)).toBe('一二…');
    expect(Array.from(clampCopilotText('🧭'.repeat(20), 5))).toHaveLength(5);
  });

  it('类型占位：结果联合类型四种都构造得出（编译期覆盖）', () => {
    const results: AtlasCopilotSubmitResult[] = [
      { kind: 'responded', requestId: 'a', done: true, reply: '' },
      { kind: 'dispatched', requestId: 'b', done: true, reply: '', segments: [] },
      { kind: 'confirmation-required', requestId: 'c', question: '', candidates: [], proposedSegments: [] },
      { kind: 'rejected', requestId: 'd', error: '' },
    ];
    expect(results.map((result) => receiptFromResult(result).kind)).toEqual([
      'responded', 'dispatched', 'confirmation', 'rejected',
    ]);
  });
});
