/**
 * 文件职责：`core/needs-you/event-packet`（副驾事件包，SAC D11）的纯函数用例。
 * 覆盖：五类来源各一例（①）、specExcerpt 的 1500 码点硬预算、可选键缺省不出现键、
 *   jsonl 存档的滚动丢弃（③）与逐行编解码容错、取最近 N 条的方向与截幅、纯函数快照（④）。
 * 时钟一律显式传 now：纯函数的用例不依赖真实时钟。
 */

import {
  appendCopilotEventPacket,
  buildEventPacket,
  COPILOT_EVENTS_ARCHIVE_MAX,
  COPILOT_EVENTS_DEFAULT_LIMIT,
  encodeCopilotEventPacket,
  latestCopilotEventPackets,
  parseCopilotEventPackets,
  SPEC_EXCERPT_MAX_CODE_POINTS,
  taskQuestionReason,
  type CopilotEventPacket,
} from '../event-packet';

const NOW = 1_765_000_000_000;

describe('buildEventPacket：五类来源各一例（SAC D11 ①）', () => {
  test('gates_exhausted：门禁两轮未过 —— 带 gateSummary 与 spec 摘录', () => {
    const packet = buildEventPacket(
      {
        kind: 'gates_exhausted',
        taskId: 'task-1',
        title: '修登录页',
        spec: '修好登录页的表单校验',
        gateSummary: 'typecheck 2 处错误；eslint 1 处错误',
      },
      NOW,
    );
    expect(packet).toStrictEqual({
      kind: 'gates_exhausted',
      taskId: 'task-1',
      title: '修登录页',
      reason: '交付门禁两轮未过，转副驾处理',
      context: {
        specExcerpt: '修好登录页的表单校验',
        gateSummary: 'typecheck 2 处错误；eslint 1 处错误',
      },
      createdAt: NOW,
    });
  });

  test('review_changes_overflow：评审打回超限 —— diffStat 进 context', () => {
    const packet = buildEventPacket(
      {
        kind: 'review_changes_overflow',
        taskId: 'task-2',
        detail: '第 3 次评审仍是 request_changes',
        diffStat: ' 3 files changed, 42 insertions(+), 7 deletions(-)',
      },
      NOW,
    );
    expect(packet).toStrictEqual({
      kind: 'review_changes_overflow',
      taskId: 'task-2',
      title: '任务 task-2',
      reason: '第 3 次评审仍是 request_changes',
      context: { diffStat: ' 3 files changed, 42 insertions(+), 7 deletions(-)' },
      createdAt: NOW,
    });
  });

  test('unmatched：排队太久无人可领 —— 原因码进 context，detail 作 reason', () => {
    const packet = buildEventPacket(
      {
        kind: 'unmatched',
        taskId: 'task-3',
        unmatchedReason: 'no_worker',
        detail: '登记表里没有合格 worker 画像',
      },
      NOW,
    );
    expect(packet).toStrictEqual({
      kind: 'unmatched',
      taskId: 'task-3',
      title: '任务 task-3',
      reason: '登记表里没有合格 worker 画像',
      context: { unmatchedReason: 'no_worker' },
      createdAt: NOW,
    });
  });

  test('task_question：worker 阻塞提问 —— 提问原文进 context，带假设追加假设句', () => {
    const withAssumption = buildEventPacket(
      {
        kind: 'task_question',
        taskId: 'task-4',
        question: { text: '日志放哪？', assumption: '先放 /tmp' },
      },
      NOW,
    );
    expect(withAssumption).toStrictEqual({
      kind: 'task_question',
      taskId: 'task-4',
      title: '任务 task-4',
      reason: 'worker 阻塞在提问上，等回答：日志放哪？；worker 的假设：先放 /tmp',
      context: { question: '日志放哪？' },
      createdAt: NOW,
    });
    const withoutAssumption = buildEventPacket(
      { kind: 'task_question', taskId: 'task-4', question: { text: '用哪个分支？' } },
      NOW,
    );
    expect(withoutAssumption.reason).toBe('worker 阻塞在提问上，等回答：用哪个分支？');
    expect(withoutAssumption.context).toStrictEqual({ question: '用哪个分支？' });
  });

  test('worker_exited_without_result：回合结束没有交付', () => {
    const packet = buildEventPacket(
      { kind: 'worker_exited_without_result', taskId: 'task-5', spec: '跑完回归', detail: '会话结束，没报结局' },
      NOW,
    );
    expect(packet).toStrictEqual({
      kind: 'worker_exited_without_result',
      taskId: 'task-5',
      title: '任务 task-5',
      reason: '会话结束，没报结局',
      context: { specExcerpt: '跑完回归' },
      createdAt: NOW,
    });
  });
});

describe('buildEventPacket：拼装口径', () => {
  test('specExcerpt 按码点截到 1500（不切坏代理对）；没给 spec 不出现键', () => {
    // 1499 个 BMP 字符 + 1 个增补平面字符 = 1500 码点；再补 5 个码点必被截。
    const head = '字'.repeat(1499);
    const spec = `${head}𝄞𝄞𝄞`;
    const packet = buildEventPacket({ kind: 'gates_exhausted', taskId: 't', spec, gateSummary: 'g' }, NOW);
    expect(Array.from(packet.context.specExcerpt ?? '').length).toBe(SPEC_EXCERPT_MAX_CODE_POINTS);
    // 截断落在增补平面字符的边界上：末尾字符必须是完整的 𝄞，不出现孤立代理项。
    expect((packet.context.specExcerpt ?? '').codePointAt(1499)).toBe(0x1d11e);
    const bare = buildEventPacket({ kind: 'gates_exhausted', taskId: 't', gateSummary: 'g' }, NOW);
    expect('specExcerpt' in bare.context).toBe(false);
  });

  test('缺省 reason 按 kind 给；空白 taskId / title 不出现 taskId 键、标题回退「任务」', () => {
    const packet = buildEventPacket({ kind: 'unmatched', taskId: '  ', unmatchedReason: 'pool_budget' }, NOW);
    expect('taskId' in packet).toBe(false);
    expect(packet.title).toBe('任务');
    expect(packet.reason).toBe('排队超过时限仍无人可领（pool_budget）');
    expect(packet.context).toStrictEqual({ unmatchedReason: 'pool_budget' });
  });

  test('now 缺省取调用时刻；非有限数（NaN）同样回缺省，不进包', () => {
    const before = Date.now();
    const packet = buildEventPacket({ kind: 'unmatched', taskId: 't', unmatchedReason: 'mutex' });
    const after = Date.now();
    expect(packet.createdAt).toBeGreaterThanOrEqual(before);
    expect(packet.createdAt).toBeLessThanOrEqual(after);
    const nanPacket = buildEventPacket({ kind: 'unmatched', taskId: 't', unmatchedReason: 'mutex' }, Number.NaN);
    expect(nanPacket.createdAt).toBeGreaterThanOrEqual(before);
    expect(nanPacket.createdAt).toBeLessThanOrEqual(Date.now());
  });
});

describe('taskQuestionReason：与 needs-you task_question detail 同一句（SAC D11 ② 的钉子）', () => {
  test('带 / 不带假设的两句逐字一致', () => {
    expect(taskQuestionReason({ text: '日志放哪？', assumption: '先放 /tmp' })).toBe(
      'worker 阻塞在提问上，等回答：日志放哪？；worker 的假设：先放 /tmp',
    );
    expect(taskQuestionReason({ text: '用哪个分支？' })).toBe('worker 阻塞在提问上，等回答：用哪个分支？');
  });
});

describe('goal 爬山的四个状态变化（SAC E15）', () => {
  test('goal_converged：一轮事实（分数 / 轮次 / 版本）进 context 的 goal* 字段', () => {
    const packet = buildEventPacket(
      { kind: 'goal_converged', taskId: 'task-1', score: 100, round: 3, goalVersion: 2 },
      NOW,
    );
    expect(packet.kind).toBe('goal_converged');
    expect(packet.taskId).toBe('task-1');
    expect(packet.context).toStrictEqual({ goalScore: 100, goalRound: 3, goalVersion: 2 });
    expect(packet.reason).toBe('goal 达成（门禁全绿 + 评审通过），爬山收敛');
  });

  test('goal_accepted：spec 摘录与 gateSummary 可与事实字段共存（截到 1500 码点）', () => {
    const packet = buildEventPacket(
      {
        kind: 'goal_accepted',
        taskId: 'task-1',
        spec: 'x'.repeat(SPEC_EXCERPT_MAX_CODE_POINTS + 7),
        gateSummary: 'jest 5/5 绿',
        score: 57,
        round: 1,
        goalVersion: 2,
      },
      NOW,
    );
    expect(packet.context).toStrictEqual({
      specExcerpt: 'x'.repeat(SPEC_EXCERPT_MAX_CODE_POINTS),
      gateSummary: 'jest 5/5 绿',
      goalScore: 57,
      goalRound: 1,
      goalVersion: 2,
    });
    expect(packet.reason).toBe('goal 改写被采纳（严格更优），继续下一轮爬山');
  });

  test('aborted / 半轮 / 不可信分数 ⇒ 对应键不出现（缺省即「这个事实不存在」，不冒充 0）', () => {
    const aborted = buildEventPacket({ kind: 'goal_aborted', taskId: 'task-1', round: null, score: null, goalVersion: 4 }, NOW);
    expect(aborted.context).toStrictEqual({ goalVersion: 4 });
    const halfRound = buildEventPacket({ kind: 'goal_stalled', score: Number.NaN, round: 2.5, goalVersion: -1 }, NOW);
    expect(halfRound.context).toStrictEqual({});
  });

  test('jsonl 往返：goal kind 的包经 encode ⇄ parse 无损（词表已扩）', () => {
    const packet = buildEventPacket(
      { kind: 'goal_stalled', taskId: 'task-1', score: 60, round: 5, goalVersion: 1 },
      NOW,
    );
    const parsed = parseCopilotEventPackets(encodeCopilotEventPacket(packet));
    expect(parsed).toStrictEqual({ packets: [packet], skipped: 0 });
  });
});

describe('扇出闸拦截（SAC W1）', () => {
  test('fanout_blocked：撞的哪条上限（reason / limit）与父任务 id 进 context；缺省 reason 指向砍枝', () => {
    const packet = buildEventPacket(
      {
        kind: 'fanout_blocked',
        title: '挂到 wave 下的活',
        spec: 'SPEC 正文',
        detail: '父任务 wave 已在第 3 层，新任务会到第 4 层（上限 3 层）',
        fanoutReason: 'depth',
        fanoutLimit: 3,
        fanoutParentId: 'mission-1',
      },
      NOW,
    );
    expect(packet.kind).toBe('fanout_blocked');
    expect(packet.title).toBe('挂到 wave 下的活');
    expect(packet.context).toStrictEqual({
      specExcerpt: 'SPEC 正文',
      fanoutReason: 'depth',
      fanoutLimit: 3,
      fanoutParentId: 'mission-1',
    });
    expect(packet.reason).toBe('父任务 wave 已在第 3 层，新任务会到第 4 层（上限 3 层）');
  });

  test('fanout 原因不带父任务 id ⇒ 不出 fanoutParentId 键；spec 缺省 ⇒ 不出 specExcerpt；缺省 reason 兜底', () => {
    const packet = buildEventPacket(
      { kind: 'fanout_blocked', fanoutReason: 'fanout', fanoutLimit: 8 },
      NOW,
    );
    expect(packet.context).toStrictEqual({ fanoutReason: 'fanout', fanoutLimit: 8 });
    expect(packet.reason).toBe('任务树扇出超上限，入队被拦');
  });

  test('jsonl 往返：fanout_blocked 的包经 encode ⇄ parse 无损', () => {
    const packet = buildEventPacket(
      {
        kind: 'fanout_blocked',
        taskId: 'task-1',
        fanoutReason: 'fanout',
        fanoutLimit: 8,
        fanoutParentId: 'mission-1',
      },
      NOW,
    );
    const parsed = parseCopilotEventPackets(encodeCopilotEventPacket(packet));
    expect(parsed).toStrictEqual({ packets: [packet], skipped: 0 });
  });
});

describe('jsonl 存档纯逻辑（SAC D11 ③）', () => {
  const packetAt = (n: number): CopilotEventPacket =>
    buildEventPacket({ kind: 'unmatched', taskId: `task-${n}`, unmatchedReason: 'no_worker' }, NOW + n);

  test('append 超上限滚动丢弃最旧：500 → 501 丢第一条，留下的是最后 500 条', () => {
    let archive: readonly CopilotEventPacket[] = [];
    for (let n = 1; n <= COPILOT_EVENTS_ARCHIVE_MAX + 1; n += 1) {
      archive = appendCopilotEventPacket(archive, packetAt(n));
    }
    expect(archive.length).toBe(COPILOT_EVENTS_ARCHIVE_MAX);
    expect(archive[0]).toStrictEqual(packetAt(2));
    expect(archive[archive.length - 1]).toStrictEqual(packetAt(COPILOT_EVENTS_ARCHIVE_MAX + 1));
  });

  test('append 的上限可用入参收窄；非正 / 非有限的上限回缺省 500', () => {
    let archive: readonly CopilotEventPacket[] = [];
    for (let n = 1; n <= 4; n += 1) archive = appendCopilotEventPacket(archive, packetAt(n), 3);
    expect(archive.map((p) => p.taskId)).toStrictEqual(['task-2', 'task-3', 'task-4']);
    expect(appendCopilotEventPacket([packetAt(1)], packetAt(2), Number.NaN).length).toBe(2);
  });

  test('encode ⇄ parse 往返：逐行编码后整体解析回同一份列表', () => {
    const packets = [packetAt(1), packetAt(2), packetAt(3)];
    const content = packets.map(encodeCopilotEventPacket).join('\n');
    expect(parseCopilotEventPackets(content)).toStrictEqual({ packets, skipped: 0 });
    expect(parseCopilotEventPackets('')).toStrictEqual({ packets: [], skipped: 0 });
    expect(parseCopilotEventPackets(null)).toStrictEqual({ packets: [], skipped: 0 });
  });

  test('坏行跳过并计数（残缺 JSON / kind 不在词表 / 字段缺型），不冒充「没有事件」', () => {
    const good = encodeCopilotEventPacket(packetAt(1));
    const content = [
      good,
      '{broken json',
      JSON.stringify({ kind: 'not_a_kind', title: 'x', reason: 'y', context: {}, createdAt: NOW }),
      JSON.stringify({ kind: 'unmatched', title: 'x', reason: 'y', createdAt: NOW }), // context 缺
      JSON.stringify({ kind: 'unmatched', title: 'x', reason: 'y', context: {}, createdAt: 'soon' }), // createdAt 非数
      '',
    ].join('\n');
    const parsed = parseCopilotEventPackets(content);
    expect(parsed.packets.length).toBe(1);
    expect(parsed.packets[0]).toStrictEqual(packetAt(1));
    expect(parsed.skipped).toBe(4);
  });

  test('latestCopilotEventPackets：最新的在前；limit 缺省 50；上限收到 500；0 / 负数给空', () => {
    const archive: readonly CopilotEventPacket[] = Array.from({ length: 60 }, (_, i) => packetAt(i + 1));
    const recent = latestCopilotEventPackets(archive);
    expect(recent.length).toBe(COPILOT_EVENTS_DEFAULT_LIMIT);
    expect(recent[0]).toStrictEqual(packetAt(60));
    expect(recent[recent.length - 1]).toStrictEqual(packetAt(11));
    expect(latestCopilotEventPackets(archive, 2).map((p) => p.taskId)).toStrictEqual(['task-60', 'task-59']);
    expect(latestCopilotEventPackets(archive, 0)).toStrictEqual([]);
    expect(latestCopilotEventPackets(archive, -3)).toStrictEqual([]);
    expect(latestCopilotEventPackets(archive, Number.NaN)).toStrictEqual([]);
  });
});
