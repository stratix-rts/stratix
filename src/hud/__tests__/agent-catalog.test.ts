/**
 * 单测：Agent 侧栏视图模型派生与命令构造（hud/panels/agent-catalog.ts，纯逻辑，node 环境）。
 * 覆盖：空/单选/编组三形态、详情读数（状态/任务/能力/成长）、编组渲染上限、
 *   三条动作 → HudCommand 的映射、渲染签名的判重口径。
 *
 * 断言全部打在"从 WorldState 派生出什么"上 —— 不碰 DOM（DOM 在 agent-panel.test.ts 里测）。
 */

/**
 * @jest-environment node
 */

import type { CharacterTask, CharacterView, MissionView, UnitCapabilitiesView, UnitView, WorldState } from '../../core/types';
import {
  agentPanelSignature,
  buildAgentCommand,
  buildContractTaskPrompt,
  buildTaskApproveCommand,
  buildTaskAssignCommand,
  buildTaskCancelCommand,
  buildLaunchTaskCommand,
  buildTaskRejectCommand,
  CONTEXT_NOTE_OFF,
  CONTEXT_NOTE_ON,
  MAX_VISIBLE_GROUP_ROWS,
  resolveAgentPanel,
  resolveCharacterTaskQueue,
  resolveTaskApproval,
  truncateTaskSummary,
} from '../panels/agent-catalog';

const CAPS: UnitCapabilitiesView = {
  overall: 72,
  level: '优秀',
  dimensions: { offense: 80, defense: 60, mobility: 55, magic: 90, survivability: 65, utility: 40 },
};

const CHARACTER: CharacterView = {
  id: 'c-neo',
  name: 'Neo 档案',
  persona: '严谨的实现者',
  level: 3,
  experience: 120,
};

function unit(partial: Partial<UnitView> & { id: string }): UnitView {
  return { name: partial.id, status: 'idle', missionId: null, power: 0, ...partial };
}

function makeState(partial: Partial<WorldState> = {}): WorldState {
  return {
    units: [],
    missions: [],
    selection: { unitIds: [], previewUnitIds: [], revision: 0 },
    characters: [],
    notices: [],
    links: [],
    messages: [],
    ...partial,
  };
}

const selected = (...ids: string[]): WorldState =>
  makeState({ selection: { unitIds: ids, previewUnitIds: [], revision: ids.length } });

const MISSION: MissionView = {
  id: 'm-1',
  title: '联调 hello loop',
  phase: 'running',
  unitIds: ['u-neo'],
  createdAt: 1,
};

describe('形态判定：只认 WorldState.selection，面板本地不留副本', () => {
  test('还没收到 state → empty 形态', () => {
    const model = resolveAgentPanel(null);
    expect(model.mode).toBe('empty');
    expect(model.detail).toBeNull();
    expect(model.rows).toHaveLength(0);
  });

  test('没选中单位 → empty 形态并给出引导文案', () => {
    const model = resolveAgentPanel(makeState({ units: [unit({ id: 'u-neo' })] }));
    expect(model.mode).toBe('empty');
    expect(model.summary).toBe('未选中单位');
  });

  test('选中 1 个 → single 形态，summary 是单位名', () => {
    const model = resolveAgentPanel(makeState({ units: [unit({ id: 'u-neo', name: 'Neo' })], selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 } }));
    expect(model.mode).toBe('single');
    expect(model.summary).toBe('Neo');
    expect(model.detail?.id).toBe('u-neo');
  });

  test('选中 ≥2 个 → group 形态，行数与选择数一致', () => {
    const model = resolveAgentPanel(
      makeState({
        units: [unit({ id: 'u-neo' }), unit({ id: 'u-trinity' }), unit({ id: 'u-morpheus' })],
        selection: { unitIds: ['u-trinity', 'u-neo'], previewUnitIds: [], revision: 2 },
      })
    );
    expect(model.mode).toBe('group');
    expect(model.summary).toBe('已选中 2 个单位');
    // 顺序 = core 的选择顺序，hud 不重排
    expect(model.rows.map((r) => r.id)).toEqual(['u-trinity', 'u-neo']);
  });
});

describe('单选详情：业务态读数全部来自 WorldState', () => {
  test('状态 / 任务 / 成长 / 能力都映射到可渲染读数', () => {
    const model = resolveAgentPanel(
      makeState({
        units: [
          unit({
            id: 'u-neo',
            name: 'Neo',
            status: 'busy',
            power: 5,
            missionId: 'm-1',
            characterId: 'c-neo',
            capabilities: CAPS,
          }),
        ],
        missions: [MISSION],
        characters: [CHARACTER],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );

    expect(model.detail).toMatchObject({
      id: 'u-neo',
      name: 'Neo',
      statusLabel: '忙碌',
      statusTone: 'busy',
      mission: { id: 'm-1', title: '联调 hello loop', phaseLabel: '进行中' },
      growth: { characterId: 'c-neo', name: 'Neo 档案', level: 3, experience: 120 },
    });
    // mission_34 R2：战力不再是侧栏读数 —— 视图模型里不许出现 power 字段
    //（UnitView.power 运行时恒为 0，夹具里的 5 只是契约必填字段，不是读数）
    expect(model.detail).not.toHaveProperty('power');
    // 能力维度按契约词表顺序展开，且标签来自 hud 侧词表、数值来自 core
    expect(model.detail?.capabilities?.bars).toEqual([
      { key: 'offense', label: '攻击', value: 80 },
      { key: 'defense', label: '防御', value: 60 },
      { key: 'mobility', label: '机动', value: 55 },
      { key: 'magic', label: '魔法', value: 90 },
      { key: 'survivability', label: '生存', value: 65 },
      { key: 'utility', label: '辅助', value: 40 },
    ]);
    expect(model.detail?.capabilities?.level).toBe('优秀');
  });

  test('空闲单位：任务为 null，未关联角色 → 成长 null', () => {
    const model = resolveAgentPanel(
      makeState({ units: [unit({ id: 'u-neo', name: 'Neo' })], selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 } })
    );
    expect(model.detail?.mission).toBeNull();
    expect(model.detail?.growth).toBeNull();
    expect(model.detail?.capabilities).toBeNull(); // 没数据就说没数据，不用 power 冒充六维
  });

  test('characterId 指向不存在的角色 → 成长 null（不编造档案）', () => {
    const model = resolveAgentPanel(
      makeState({
        units: [unit({ id: 'u-neo', characterId: 'c-ghost' })],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    expect(model.detail?.growth).toBeNull();
  });

  test('能力数值被夹到 0–100（core 算错也不撑破布局）', () => {
    const model = resolveAgentPanel(
      makeState({
        units: [
          unit({
            id: 'u-neo',
            capabilities: { overall: 120, level: '传说', dimensions: { offense: -5, defense: 300, mobility: 0, magic: 0, survivability: 0, utility: 0 } },
          }),
        ],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    expect(model.detail?.capabilities?.overall).toBe(100);
    expect(model.detail?.capabilities?.bars.find((b) => b.key === 'offense')?.value).toBe(0);
    expect(model.detail?.capabilities?.bars.find((b) => b.key === 'defense')?.value).toBe(100);
  });

  test('选择集里有、units 里已没有的悬空 id → 名字退化成 id，不崩', () => {
    const model = resolveAgentPanel(selected('u-ghost'));
    expect(model.mode).toBe('single');
    expect(model.detail?.id).toBe('u-ghost');
    expect(model.detail?.name).toBe('u-ghost');
  });
});

describe('编组列表：行字段与渲染上限', () => {
  test('行只带能一眼扫完的读数：状态 / 任务标题', () => {
    const model = resolveAgentPanel(
      makeState({
        units: [unit({ id: 'u-neo', name: 'Neo', status: 'busy', power: 5, missionId: 'm-1' })],
        missions: [MISSION],
        selection: { unitIds: ['u-neo', 'u-morpheus'], previewUnitIds: [], revision: 2 },
      })
    );
    expect(model.rows[0]).toEqual({
      id: 'u-neo',
      name: 'Neo',
      statusLabel: '忙碌',
      statusTone: 'busy',
      missionTitle: '联调 hello loop',
      online: true, // task_054：行模型新增在线位（缺省即在线）
    });
    // mission_34 R2：行模型不带 power（上面的 toEqual 是全量比对，多出 power 字段即红）
    // 悬空 id 仍出行，保证选中数与行数语义一致
    expect(model.rows[1]).toMatchObject({ id: 'u-morpheus', statusLabel: '离线' });
  });

  test('超大编组只渲染前 N 行并如实报出剩余数（不假装列全了）', () => {
    const units = Array.from({ length: MAX_VISIBLE_GROUP_ROWS + 7 }, (_, i) =>
      unit({ id: `u-${i}`, name: `Agent ${i}` })
    );
    const ids = units.map((u) => u.id);
    const model = resolveAgentPanel(
      makeState({ units, selection: { unitIds: ids, previewUnitIds: [], revision: 1 } })
    );

    expect(model.rows).toHaveLength(MAX_VISIBLE_GROUP_ROWS);
    expect(model.overflow).toBe(7);
    expect(model.summary).toBe(`已选中 ${ids.length} 个单位`);
  });
});

describe('命令构造：三条动作各自落到契约变体', () => {
  test('查看详情 → unit.select(set)：不新造"详情"命令，面板不持有第二份选中真相', () => {
    expect(buildAgentCommand('inspect', 'u-neo')).toEqual({
      type: 'unit.select',
      unitIds: ['u-neo'],
      mode: 'set',
    });
  });

  test('聚焦 → unit.focus（@since v3.2 相机命令，与选择无关）', () => {
    expect(buildAgentCommand('focus', 'u-neo')).toEqual({ type: 'unit.focus', unitId: 'u-neo' });
  });

  test('取消选择 → unit.select(toggle)：与 core 选择状态机同名同义', () => {
    expect(buildAgentCommand('remove', 'u-neo')).toEqual({
      type: 'unit.select',
      unitIds: ['u-neo'],
      mode: 'toggle',
    });
  });

  test('空 unitId 一律构造不出命令（不发半截命令给 core）', () => {
    expect(buildAgentCommand('focus', '')).toBeNull();
    expect(buildAgentCommand('inspect', '')).toBeNull();
    expect(buildAgentCommand('remove', '')).toBeNull();
  });
});

describe('渲染签名：只对"选中单位的可见读数"敏感', () => {
  const base = (): WorldState =>
    makeState({
      units: [unit({ id: 'u-neo', name: 'Neo', power: 5 }), unit({ id: 'u-other', name: 'Morpheus', power: 9 })],
      selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
    });

  test('选中单位的读数变了 → 签名变', () => {
    const before = agentPanelSignature(base());
    const after = agentPanelSignature(
      makeState({
        // 读数取状态（mission_34 R2：战力不再是侧栏读数，改用状态做「读数变了」的样本）
        units: [unit({ id: 'u-neo', name: 'Neo', power: 5, status: 'busy' }), unit({ id: 'u-other', name: 'Morpheus', power: 9 })],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    expect(after).not.toBe(before);
  });

  test('战力变了 → 签名不变（战力不是侧栏读数，不进签名）', () => {
    // mission_34 R2：UnitView.power 运行时恒为 0、侧栏不再展示 —— 它变化不该触发侧栏重画。
    // 旧行为对照：power 进签名时这条为红（签名会变）。
    const before = agentPanelSignature(base());
    const after = agentPanelSignature(
      makeState({
        units: [unit({ id: 'u-neo', name: 'Neo', power: 6 }), unit({ id: 'u-other', name: 'Morpheus', power: 9 })],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    expect(after).toBe(before);
  });

  test('没被选中的单位变了 → 签名不变（高频广播不必重绘侧栏）', () => {
    const before = agentPanelSignature(base());
    const after = agentPanelSignature(
      makeState({
        units: [unit({ id: 'u-neo', name: 'Neo', power: 5 }), unit({ id: 'u-other', name: 'Neo2', power: 1, status: 'error' })],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      })
    );
    expect(after).toBe(before);
  });

  test('能力 / 成长 / 任务变化都会改签名（否则"输入变了却不重画"）', () => {
    const withUnit = (extra: Partial<UnitView>, extraState: Partial<WorldState> = {}): string =>
      agentPanelSignature(
        makeState({
          units: [unit({ id: 'u-neo', name: 'Neo', ...extra })],
          selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
          ...extraState,
        })
      );

    const plain = withUnit({});
    expect(withUnit({ capabilities: CAPS })).not.toBe(plain);
    expect(withUnit({ characterId: 'c-neo' }, { characters: [CHARACTER] })).not.toBe(plain);
    expect(withUnit({ missionId: 'm-1' }, { missions: [MISSION] })).not.toBe(plain);
    // 同一个 id、任务换相位也算变化
    expect(
      withUnit({ missionId: 'm-1' }, { missions: [{ ...MISSION, phase: 'done' }] })
    ).not.toBe(withUnit({ missionId: 'm-1' }, { missions: [MISSION] }));
  });

  test('null state 有稳定签名', () => {
    expect(agentPanelSignature(null)).toBe('none');
  });
});
// ============================================================================
// 角色任务队列 + 派发命令（@since v3.17，task_038）
// ============================================================================

describe('角色任务队列读数：WorldState.tasks → 当前摘要 + 排队数', () => {
  const task = (id: string, status: CharacterTask['status'], prompt: string, createdAt = 1): CharacterTask => ({
    id,
    characterId: 'c-neo',
    prompt,
    status,
    createdAt,
    startedAt: null,
    endedAt: null,
    output: '',
  });

  test('tasks 缺省 / 没有在办任务 → 空读数（不编造）', () => {
    expect(resolveCharacterTaskQueue(undefined, 'c-neo')).toEqual({ summary: null, waiting: 0, items: [] });
    expect(
      resolveCharacterTaskQueue([task('t1', 'completed', '已收尾')], 'c-neo')
    ).toEqual({ summary: null, waiting: 0, items: [expect.objectContaining({ id: 't1', status: 'completed' })] });
  });

  test('running 优先于 queued：当前任务是正在跑的那条', () => {
    const queue = resolveCharacterTaskQueue(
      [task('t1', 'queued', '第一条排队', 1), task('t2', 'running', '正在跑', 2)],
      'c-neo'
    );
    expect(queue.summary).toBe('正在跑');
    expect(queue.waiting).toBe(1);
  });

  test('没有 running 时取 FIFO 队首的 queued', () => {
    const queue = resolveCharacterTaskQueue(
      [task('t1', 'queued', '第一条', 1), task('t2', 'queued', '第二条', 2)],
      'c-neo'
    );
    expect(queue.summary).toBe('第一条');
    expect(queue.waiting).toBe(1);
  });

  test('只统计该角色的任务（别人的队列不算进来）', () => {
    const queue = resolveCharacterTaskQueue(
      [task('t1', 'running', '我的'), { ...task('t9', 'running', '别人的', 3), characterId: 'c-trinity' }],
      'c-neo'
    );
    expect(queue.summary).toBe('我的');
    expect(queue.waiting).toBe(0);
  });

  test('摘要 40 字截断加省略号；未超长原样（trim 后计）', () => {
    expect(truncateTaskSummary('  短任务  ')).toBe('短任务');
    const long = '长'.repeat(50);
    expect(truncateTaskSummary(long)).toBe(`${'长'.repeat(40)}…`);
    expect(truncateTaskSummary(long).length).toBe(41);
    expect(truncateTaskSummary('整'.repeat(40))).toBe('整'.repeat(40));
  });

  test('首行 ATX 标题记号先剥再截断（与 deriveGoalTitle 同口径）', () => {
    expect(truncateTaskSummary('# 发版验收补：修 Pages 悬空 gitlink')).toBe('发版验收补：修 Pages 悬空 gitlink');
    expect(truncateTaskSummary('## 标题\n正文第一段')).toBe('标题\n正文第一段');
    expect(truncateTaskSummary('#tag 不是标题')).toBe('#tag 不是标题');
    expect(truncateTaskSummary(`# ${'长'.repeat(50)}`)).toBe(`${'长'.repeat(40)}…`);
  });
});

describe('派发命令构造：buildTaskAssignCommand', () => {
  test('有角色 + 非空指令 → task.assign（prompt 已 trim）', () => {
    expect(buildTaskAssignCommand('c-neo', '  写周报  ')).toEqual({
      type: 'task.assign',
      characterId: 'c-neo',
      prompt: '写周报',
    });
  });

  test('没角色 / 空白指令 → null（不发空命令）', () => {
    expect(buildTaskAssignCommand(null, '写周报')).toBeNull();
    expect(buildTaskAssignCommand(undefined, '写周报')).toBeNull();
    expect(buildTaskAssignCommand('c-neo', '   ')).toBeNull();
  });
});

describe('单选详情的队列字段（task_038）', () => {
  test('关联角色的单位带 characterId 与队列读数；未关联的角色字段为 null + 空读数', () => {
    const state = makeState({
      units: [unit({ id: 'u-neo', name: 'Neo', characterId: 'c-neo' })],
      characters: [CHARACTER],
      selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      tasks: [
        {
          id: 't1', characterId: 'c-neo', prompt: '正在跑的任务', status: 'running',
          createdAt: 1, startedAt: 1, endedAt: null, output: '',
        },
        {
          id: 't2', characterId: 'c-neo', prompt: '排队的任务', status: 'queued',
          createdAt: 2, startedAt: null, endedAt: null, output: '',
        },
      ],
    });
    const model = resolveAgentPanel(state);
    expect(model.detail?.characterId).toBe('c-neo');
    expect(model.detail?.taskQueue.summary).toBe('正在跑的任务');
    expect(model.detail?.taskQueue.waiting).toBe(1);

    const stateNoCharacter = makeState({
      units: [unit({ id: 'u-plain', name: '无角色单位' })],
      selection: { unitIds: ['u-plain'], previewUnitIds: [], revision: 1 },
    });
    const plain = resolveAgentPanel(stateNoCharacter);
    expect(plain.detail?.characterId).toBeNull();
    expect(plain.detail?.taskQueue).toEqual({ summary: null, waiting: 0, items: [] });
  });
});

// ============================================================================
// 队列完整列表 + 取消/重派命令（@since v3.23，task_047）
// ============================================================================

describe('队列完整列表：items 投影（在办在前，终态最近三条倒序）', () => {
  const task = (id: string, status: CharacterTask['status'], prompt: string, createdAt = 1): CharacterTask => ({
    id,
    characterId: 'c-neo',
    prompt,
    status,
    createdAt,
    startedAt: null,
    endedAt: null,
    output: '',
  });

  test('在办全显（FIFO 序）+ 终态最近三条倒序；徽标与按钮条件挂在条目上', () => {
    const queue = resolveCharacterTaskQueue(
      [
        task('t0', 'completed', '被挤出的最老历史', 0),
        task('t1', 'completed', '很老的完成', 1),
        task('t2', 'failed', '要重派的失败', 2),
        task('t3', 'cancelled', '刚取消的', 3),
        task('t4', 'queued', '排队的任务', 4),
        task('t5', 'running', '正在跑的', 5),
      ],
      'c-neo'
    );

    expect(queue.items.map((i) => i.id)).toEqual(['t4', 't5', 't3', 't2', 't1']);
    // 在办在前保持 FIFO（数组序），终态取最近三条（t0 被挤出）、新的在前
    const byId = Object.fromEntries(queue.items.map((i) => [i.id, i]));
    expect(byId.t4).toMatchObject({ canCancel: true, canReassign: false, statusLabel: '排队中' });
    expect(byId.t5).toMatchObject({ canCancel: false, canReassign: false, statusLabel: '执行中' }); // running 不可取消
    expect(byId.t3).toMatchObject({ canCancel: false, canReassign: false, statusLabel: '已取消' });
    expect(byId.t2).toMatchObject({ canCancel: false, canReassign: true, statusLabel: '已失败' }); // failed 有重派
    expect(byId.t0).toBeUndefined(); // 超出三条窗口的老历史不进列表
  });

  test('重派载荷是 prompt 全文不是摘要（截断后的文字不该成为新任务的指令）', () => {
    const long = '长'.repeat(60);
    const queue = resolveCharacterTaskQueue([task('t1', 'failed', long)], 'c-neo');
    const item = queue.items.find((i) => i.id === 't1');
    expect(item?.summary.length).toBe(41); // 渲染用截断
    expect(item?.prompt).toBe(long); // 载荷用全文
  });
});

describe('buildTaskCancelCommand（task_047）', () => {
  test('有 taskId → task.cancel 命令；空值 → null（渲染兑底不发空命令）', () => {
    expect(buildTaskCancelCommand('task_1')).toEqual({ type: 'task.cancel', taskId: 'task_1' });
    expect(buildTaskCancelCommand('')).toBeNull();
    expect(buildTaskCancelCommand(null)).toBeNull();
    expect(buildTaskCancelCommand(undefined)).toBeNull();
  });
});

describe('渲染签名：任务队列变化也算变化（否则队列读了旧数）', () => {
  test('选中单位的任务离队 / 排队数变化 → 签名变；别人任务变化 → 签名不变', () => {
    const makeTaskState = (
      tasks: readonly { id: string; status: CharacterTask['status']; characterId?: string }[]
    ): WorldState =>
      makeState({
        units: [unit({ id: 'u-neo', name: 'Neo', characterId: 'c-neo' })],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
        tasks: tasks.map(({ id, status, characterId }, i) => ({
          id,
          characterId: characterId ?? 'c-neo',
          prompt: `任务${id}`,
          status,
          createdAt: i,
          startedAt: null,
          endedAt: null,
          output: '',
        })),
      });

    // 收尾离队：队列从有读数变空闲
    expect(agentPanelSignature(makeTaskState([{ id: 't1', status: 'queued' }]))).not.toBe(
      agentPanelSignature(makeTaskState([{ id: 't1', status: 'completed' }]))
    );
    // 排队数变化：+1 条 queued → waiting 0→1
    expect(
      agentPanelSignature(makeTaskState([{ id: 't1', status: 'queued' }]))
    ).not.toBe(
      agentPanelSignature(makeTaskState([{ id: 't1', status: 'queued' }, { id: 't2', status: 'queued' }]))
    );
    // 别人的任务（同状态同指令）不进签名
    expect(agentPanelSignature(makeTaskState([{ id: 't1', status: 'queued' }]))).toBe(
      agentPanelSignature(
        makeTaskState([
          { id: 't1', status: 'queued' },
          { id: 't9', status: 'queued', characterId: 'c-trinity' },
        ])
      )
    );
  });
});


// ============================================================================
// 审批门（task_049）：审批卡读数 + 批准 / 驳回命令
// ============================================================================

describe('resolveTaskApproval：awaiting_approval → 审批卡读数（task_049）', () => {
  const task = (id: string, status: CharacterTask['status'], patch: Partial<CharacterTask> = {}): CharacterTask => ({
    id,
    characterId: 'c-neo',
    prompt: '重构登录模块',
    status,
    createdAt: 1,
    startedAt: null,
    endedAt: null,
    output: '',
    ...patch,
  });

  test('有一条 awaiting 任务 → 模型带计划全文与指令摘要；plan 缺省时空串不炸渲染', () => {
    const plan = '一、摸底\n二、动手';
    const approval = resolveTaskApproval(
      [task('t1', 'awaiting_approval', { plan })],
      'c-neo'
    );
    expect(approval).toEqual({
      taskId: 't1',
      characterId: 'c-neo',
      plan,
      summary: truncateTaskSummary('重构登录模块'),
    });
    // 极端边角：状态里 plan 丢了（老状态 / 手改）→ 空计划也出卡（用户看到空卡自然驳回）
    expect(resolveTaskApproval([task('t1', 'awaiting_approval')], 'c-neo')?.plan).toBe('');
  });

  test('没有 awaiting 任务 → null（卡片不渲染）', () => {
    for (const status of ['queued', 'running', 'completed', 'failed', 'cancelled'] as const) {
      expect(resolveTaskApproval([task('t1', status)], 'c-neo')).toBeNull();
    }
    expect(resolveTaskApproval(undefined, 'c-neo')).toBeNull();
  });

  test('别人的 awaiting 任务不出卡（单位卡只看自己角色的门）', () => {
    const plan = '一、摸底';
    expect(
      resolveTaskApproval([task('t1', 'awaiting_approval', { plan, characterId: 'c-trinity' })], 'c-neo')
    ).toBeNull();
  });

  test('单选详情：detail.approval 随 awaiting 任务出现 / 消失', () => {
    const state = (tasks: CharacterTask[]): WorldState =>
      makeState({
        units: [unit({ id: 'u-neo', characterId: 'c-neo' })],
        characters: [CHARACTER],
        tasks,
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      });

    const withAwaiting = resolveAgentPanel(state([task('t1', 'awaiting_approval', { plan: '计划' })]));
    expect(withAwaiting.detail?.approval).toMatchObject({ taskId: 't1', plan: '计划' });

    // 批准后（回 running）→ 卡消失
    const approved = resolveAgentPanel(state([task('t1', 'running', { plan: '计划' })]));
    expect(approved.detail?.approval).toBeNull();
  });

  test('awaiting 任务进队列列表：在办、不可取消、不可重派（驳回才是它的出口）', () => {
    const queue = resolveCharacterTaskQueue([task('t1', 'awaiting_approval', { plan: 'p' })], 'c-neo');
    expect(queue.items).toHaveLength(1);
    expect(queue.items[0]).toMatchObject({ id: 't1', statusLabel: '待审批', canCancel: false, canReassign: false });
  });

  test('渲染签名：awaiting ↔ running ↔ failed 的翻转必须触发重渲染（审批卡的生死线）', () => {
    const makeTaskState = (taskPatch: Partial<CharacterTask>): WorldState =>
      makeState({
        units: [unit({ id: 'u-neo', characterId: 'c-neo' })],
        characters: [CHARACTER],
        tasks: [task('t1', 'queued', { ...taskPatch })],
        selection: { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 },
      });
    const awaitingSig = agentPanelSignature(makeTaskState({ status: 'awaiting_approval', plan: 'p' }));
    expect(awaitingSig).not.toBe(agentPanelSignature(makeTaskState({ status: 'running' })));
    expect(awaitingSig).not.toBe(agentPanelSignature(makeTaskState({ status: 'failed', output: '计划被驳回', plan: 'p' })));
  });
});

describe('buildTaskApproveCommand / buildTaskRejectCommand（task_049）', () => {
  test('有 taskId → task.approve / task.reject 命令；空值 → null（不发空命令）', () => {
    expect(buildTaskApproveCommand('task_1')).toEqual({ type: 'task.approve', taskId: 'task_1' });
    expect(buildTaskRejectCommand('task_1')).toEqual({ type: 'task.reject', taskId: 'task_1' });
    expect(buildTaskApproveCommand('')).toBeNull();
    expect(buildTaskApproveCommand(null)).toBeNull();
    expect(buildTaskRejectCommand(undefined)).toBeNull();
  });
});

// ============================================================================
// 在线位读数（@since v3.30，task_054，agent 健康监测）：units.online → 详情 / 行模型
// 与渲染签名。断言面（规格⑤「灰显」的数据前提）：
//   1. 缺省（不写入）/ true → online 归一 true（老档 / 未探测不误伤）；
//   2. online === false → 模型带 false（面板据此灰显 + 「离线」徽标）；
//   3. 在线位翻转必须改渲染签名（否则灰显停在旧样貌，直到下一次忙闲变化才补画）。
// ============================================================================

describe('在线位读数：units.online → 模型（task_054）', () => {
  const selection = { unitIds: ['u-neo'], previewUnitIds: [], revision: 1 };

  test('缺省 / true 归一 online=true；false 原样（详情与行同一口径）', () => {
    const byOnline = (online: boolean | undefined) =>
      resolveAgentPanel(
        makeState({ units: [unit({ id: 'u-neo', ...(online === undefined ? {} : { online }) })], selection })
      );

    expect(byOnline(undefined).detail?.online).toBe(true); // 老档缺省 = 在线
    expect(byOnline(true).detail?.online).toBe(true);
    expect(byOnline(false).detail?.online).toBe(false);
  });

  test('编组行也带在线位（行内灰显同一数据源）', () => {
    const model = resolveAgentPanel(
      makeState({
        units: [unit({ id: 'u-a', online: false }), unit({ id: 'u-b' })],
        selection: { unitIds: ['u-a', 'u-b'], previewUnitIds: [], revision: 2 },
      })
    );
    const offline = model.rows.find((r) => r.id === 'u-a');
    const online = model.rows.find((r) => r.id === 'u-b');
    expect(offline?.online).toBe(false);
    expect(online?.online).toBe(true);
  });

  test('在线位翻转改渲染签名（离线灰显 / 恢复亮起都要重画）', () => {
    const stateOf = (online: boolean | undefined) =>
      makeState({ units: [unit({ id: 'u-neo', ...(online === undefined ? {} : { online }) })], selection });

    const plain = agentPanelSignature(stateOf(undefined));
    expect(agentPanelSignature(stateOf(false))).not.toBe(plain); // 掉线灰显
    expect(agentPanelSignature(stateOf(true))).not.toBe(agentPanelSignature(stateOf(false))); // 恢复亮起
  });
});

describe('提示词直发命令构造：buildLaunchTaskCommand（@since v3.11，task_155）', () => {
  /** 一个绑了 agent、有单位的角色（推荐算法要的人才）。 */
  const agentState = makeState({
    units: [unit({ id: 'u-neo', characterId: 'c-neo' })],
    characters: [{ ...CHARACTER, agentKind: 'claude-code' }],
  });

  test('提示词 → task.assign + 顺带立任务单（标题由 Agent 生成，命令里不带标题）', () => {
    const command = buildLaunchTaskCommand('  重构总线  ', agentState);

    expect(command).toEqual({
      type: 'task.assign',
      characterId: 'c-neo',
      prompt: '重构总线',
      createMission: { unitId: 'u-neo', brief: { requirements: '重构总线' } },
    });
  });

  test('角色没有单位 → 只派任务，不立任务单（无指派对象的任务单会永远停在草稿相位）', () => {
    const state = makeState({ characters: [{ ...CHARACTER, agentKind: 'claude-code' }] });
    const command = buildLaunchTaskCommand('重构总线', state);

    expect(command).toEqual({ type: 'task.assign', characterId: 'c-neo', prompt: '重构总线' });
  });

  test('空白提示词 / 没有承接角色 / 没有状态 → null（不发半截命令）', () => {
    expect(buildLaunchTaskCommand('   ', agentState)).toBeNull();
    expect(buildLaunchTaskCommand('重构总线', makeState())).toBeNull();
    expect(buildLaunchTaskCommand('重构总线', null)).toBeNull();
  });
});

// ============================================================================
// 合同式派单（task_1796739400801_15）：派任务表单单任务模式的三栏 → 固定三段 prompt
// ============================================================================

describe('合同式派单：buildContractTaskPrompt（task_1796739400801_15）', () => {
  /** 位置未填时的默认句（合同原文，钉字面）。 */
  const LOCATION_DEFAULT =
    '派单方未指定位置 —— 动手前先自行定位相关代码，并在报告里写清改了哪些文件及理由。';
  /** 交付未填时的默认句。 */
  const DELIVERY_DEFAULT =
    '派单方未指定交付条件 —— 完成改动并跑得通的验证，跑不了的验证如实写明卡在哪。';

  test('三栏全填：固定三段（# 目标 / ## 位置 / ## 交付）', () => {
    expect(
      buildContractTaskPrompt({
        goal: '补一条回归用例',
        location: 'src/hud/__tests__/agent-panel.test.ts',
        delivery: '三个测试文件全绿',
      })
    ).toBe('# 补一条回归用例\n\n## 位置\nsrc/hud/__tests__/agent-panel.test.ts\n\n## 交付\n三个测试文件全绿');
  });

  test('只填目标：位置 / 交付用默认句（原样，不改写措辞）；只缺一栏时另一栏用用户写的', () => {
    const prompt = buildContractTaskPrompt({ goal: '补一条回归用例', location: '', delivery: '' });
    expect(prompt).toBe(`# 补一条回归用例\n\n## 位置\n${LOCATION_DEFAULT}\n\n## 交付\n${DELIVERY_DEFAULT}`);
    expect(buildContractTaskPrompt({ goal: '补一条回归用例', location: 'src/hud', delivery: '   ' })).toBe(
      `# 补一条回归用例\n\n## 位置\nsrc/hud\n\n## 交付\n${DELIVERY_DEFAULT}`
    );
    expect(buildContractTaskPrompt({ goal: '补一条回归用例', location: '', delivery: '全绿' })).toBe(
      `# 补一条回归用例\n\n## 位置\n${LOCATION_DEFAULT}\n\n## 交付\n全绿`
    );
  });

  test('空目标 → 空串（调用方据此不派发），哪怕位置 / 交付有字', () => {
    expect(buildContractTaskPrompt({ goal: '', location: 'src/hud', delivery: '全绿' })).toBe('');
    expect(buildContractTaskPrompt({ goal: '   \n\t ', location: 'src/hud', delivery: '全绿' })).toBe('');
  });

  test('三栏都裁掉首尾空白（中间的空白与换行保留）', () => {
    expect(
      buildContractTaskPrompt({ goal: '  补一条\n回归用例  ', location: '\n src/hud \n', delivery: '\t全绿\t' })
    ).toBe('# 补一条\n回归用例\n\n## 位置\nsrc/hud\n\n## 交付\n全绿');
  });
});

// ============================================================================
// 「上下文：开 / 关」说明行文案（task_1796739400801_15）
// ============================================================================

describe('上下文开关说明行文案：CONTEXT_NOTE_ON / CONTEXT_NOTE_OFF（task_1796739400801_15）', () => {
  test('两句是非空常量且互不相同；开的那句写明时机、四节内容、4000 字上限与全局开关', () => {
    expect(CONTEXT_NOTE_ON.length).toBeGreaterThan(0);
    expect(CONTEXT_NOTE_OFF.length).toBeGreaterThan(0);
    expect(CONTEXT_NOTE_ON).not.toBe(CONTEXT_NOTE_OFF);
    for (const word of ['对话开头', '每次派任务', '一次', '档案', '同场角色', '近期任务', '最近话题', '4000', '全局开关']) {
      expect(CONTEXT_NOTE_ON).toContain(word);
    }
    expect(CONTEXT_NOTE_OFF).toBe('只发你写的内容，不附战场现状（省额度）。');
  });
});
