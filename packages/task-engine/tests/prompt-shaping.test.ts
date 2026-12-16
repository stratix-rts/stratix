/**
 * 任务 prompt 拼装与回报文本抽取（packages/task-engine/src/prompt-shaping.ts）的单测
 * —— @since task-engine-extract-s2 自 src/app/__tests__/task-service.test.ts 迁入本包
 * （纯函数用例逐字迁移；夹具从 CharacterView 收窄为本包的 PromptCharacter 最小面，
 * 断言一字未改），并补齐边界缺口（askTitle 从无纯函数用例 / 空串 / 超长截断 / 含换行 /
 * 标记词变体 / snapshotOnly 快照通道提示）。
 *
 * 守的面：
 *   ① buildTaskPrompt 的拼装次序协议（角色设定 → 项目契约 → 工作区 → 引用会话 → 战场现状 →
 *      任务指令 → 标题要求 → 【工作方式】恒最后）与早返回口径；
 *   ② buildResumedTaskPrompt 的首发语义重建（计划审批节、不带项目契约块、带工作区块）；
 *   ③ buildTaskWorkspaceBlock 的「有 / 无工作区」如实呈现；
 *   ④ extractGeneratedTaskTitle / extractPlanDraft 的抽取口径。
 */

import type { PromptCharacter } from '../src/prompt-shaping';
import type { CharacterTask } from '../src/types';

import {
  buildResumedTaskPrompt,
  buildTaskPrompt,
  buildTaskWorkspaceBlock,
  extractGeneratedTaskTitle,
  extractPlanDraft,
  MAX_GENERATED_TASK_TITLE,
  TASK_PLAN_INSTRUCTION,
  TASK_TITLE_INSTRUCTION,
} from '../src/prompt-shaping';

/** prompt 拼装用角色最小面（app 层的 CharacterView 是它的超集，调用点零改动兼容）。 */
const character: PromptCharacter = {
  name: '阿尔法',
  persona: '冷静的战术分析师。',
};

/** plan-first 人设（task_049 路径①：手写标记 —— personaPlanFirst 判定的词）。 */
const planFirstCharacter: PromptCharacter = {
  name: '参谋长',
  persona: '严谨的参谋长。\n# 行为规则 RULES\n- 先出计划，经批准后再执行',
};

/** 续发重讲用的任务单夹具（只填 buildResumedTaskPrompt 要看的字段）。 */
const awaitingTask: CharacterTask = {
  id: 'task_1',
  characterId: 'ch-1',
  prompt: '原指令',
  status: 'awaiting_approval',
  createdAt: 1,
  startedAt: null,
  endedAt: null,
  output: '',
  plan: '计划全文',
};

describe('buildTaskPrompt：persona 内嵌（任务语境）', () => {
  test('引导语 + 角色设定 + 任务指令；设定在前指令在后；persona 空则只发原文', () => {
    const prompt = buildTaskPrompt(character, '侦察北门');
    expect(prompt).toContain('阿尔法');
    expect(prompt).toContain('冷静的战术分析师');
    expect(prompt).toContain('侦察北门');
    expect(prompt.indexOf('角色设定')).toBeLessThan(prompt.indexOf('任务指令'));

    expect(buildTaskPrompt({ ...character, persona: '   ' }, '干活')).toBe('干活');
  });
});

describe('buildTaskPrompt：plan-first 追加计划指令', () => {
  test('plan-first 人设 → 尾部追加【工作方式】节（含标记词与「单独一行」约束）', () => {
    const prompt = buildTaskPrompt(planFirstCharacter, '重构登录模块');
    expect(prompt).toContain('【任务指令】');
    expect(prompt.indexOf('【任务指令】')).toBeLessThan(prompt.indexOf('【工作方式】'));
    expect(prompt.endsWith(TASK_PLAN_INSTRUCTION)).toBe(true);
    expect(TASK_PLAN_INSTRUCTION).toContain('PLAN_WAIT');
    expect(TASK_PLAN_INSTRUCTION).toContain('单独一行');
  });

  test('普通人设不追加（没声明就不走门 —— 指令是协议义务，不能强加）', () => {
    const prompt = buildTaskPrompt(character, '干活');
    expect(prompt).not.toContain('PLAN_WAIT');
    expect(prompt).not.toContain('【工作方式】');
  });

  test('persona 空的 plan-first 退化为纯指令（空 persona 无从判定，也不内嵌）', () => {
    expect(buildTaskPrompt({ ...planFirstCharacter, persona: '   ' }, '干活')).toBe('干活');
  });
});

describe('buildTaskPrompt：askTitle 标题回写指令（边界补：迁包前无纯函数用例）', () => {
  test('askTitle → 指令插在【任务指令】之后；plan-first 时仍在【工作方式】之前（尾部指令恒最后）', () => {
    const prompt = buildTaskPrompt(planFirstCharacter, '重构登录模块', undefined, undefined, {
      askTitle: true,
    });
    expect(prompt).toContain(TASK_TITLE_INSTRUCTION);
    expect(prompt.indexOf('【任务指令】')).toBeLessThan(prompt.indexOf('请在回复的第一行写出本次任务标题'));
    expect(prompt.indexOf('请在回复的第一行写出本次任务标题')).toBeLessThan(prompt.indexOf('【工作方式】'));
    expect(prompt.endsWith(TASK_PLAN_INSTRUCTION)).toBe(true);
    // 普通人设 + askTitle：只有标题要求，无计划指令
    const plain = buildTaskPrompt(character, '干活', undefined, undefined, { askTitle: true });
    expect(plain).toContain(TASK_TITLE_INSTRUCTION);
    expect(plain).not.toContain('【工作方式】');
  });

  test('边界：空串任务指令 + askTitle → 不早返回，拼装结构保留（【任务指令】下是空行内容）', () => {
    const prompt = buildTaskPrompt(character, '', undefined, undefined, { askTitle: true });
    expect(prompt).toContain('你将扮演');
    expect(prompt).toContain('【任务指令】\n');
    expect(prompt).toContain(TASK_TITLE_INSTRUCTION);
  });

  test('边界：askTitle 为 false / 缺省 → 不注入标题要求（缺省行为不变）', () => {
    // askTitle=false 与缺省同判（`!options?.askTitle`）；persona 空 + 无块才走早返回原文
    const bare = { ...character, persona: '   ' };
    expect(buildTaskPrompt(bare, '干活', undefined, undefined, { askTitle: false })).toBe('干活');
    expect(buildTaskPrompt(bare, '干活', undefined, undefined, {})).toBe('干活');
    expect(buildTaskPrompt(bare, '干活', undefined, undefined, { askTitle: undefined })).toBe('干活');
    // persona 非空时无早返回 —— 与 askTitle 无关，照常拼装
    expect(buildTaskPrompt(character, '干活', undefined, undefined, { askTitle: false })).toContain('【任务指令】');
  });
});

describe('extractPlanDraft：挂起检测与标记剥离（纯函数）', () => {
  test('独占一行的标记命中（容忍前后空白 / CRLF）；返回剥离后 trim 的计划草稿', () => {
    const output = '一、摸底\r\n二、动手\r\n  PLAN_WAIT  \r\n';
    expect(extractPlanDraft(output)).toBe('一、摸底\n二、动手');
  });

  test('多个标记行全部剥离；标记在中间也命中（后面的文本留在草稿里）', () => {
    expect(extractPlanDraft('PLAN_WAIT\n计划\nPLAN_WAIT')).toBe('计划');
    expect(extractPlanDraft('前半\nPLAN_WAIT\n后半')).toBe('前半\n后半');
  });

  test('空计划也挂起（空串草稿 —— 空卡自然会被驳回，检测不越权裁决）', () => {
    expect(extractPlanDraft('PLAN_WAIT\n')).toBe('');
  });

  test('没标记行 → null（普通收尾）；写进句子里的不算（必须是独占一行）', () => {
    expect(extractPlanDraft('计划如下：先 PLAN_WAIT 再继续')).toBeNull();
    expect(extractPlanDraft('正常输出，没有标记')).toBeNull();
    expect(extractPlanDraft('')).toBeNull();
  });

  test('边界：小写 / 粘连变体不认（标记词大小写敏感、必须独占一行）', () => {
    expect(extractPlanDraft('plan_wait')).toBeNull();
    expect(extractPlanDraft('PLAN_WAITextra')).toBeNull();
    expect(extractPlanDraft('PLAN_WAITPLAN_WAIT')).toBeNull();
  });

  test('边界：只有标记一行 → 空串草稿；LF 与 CRLF 同判', () => {
    expect(extractPlanDraft('PLAN_WAIT')).toBe('');
    expect(extractPlanDraft('计划\r\nPLAN_WAIT\r\n')).toBe('计划');
  });
});

describe('buildTaskPrompt：块与 plan-first 尾部指令共存（迁自上下文注入 task_053 用例）', () => {
  test('buildTaskPrompt 纯函数：块与 plan-first 尾部指令共存（【工作方式】恒在最后）', () => {
    const prompt = buildTaskPrompt(planFirstCharacter, '重构登录模块', '<stratix-context>块</stratix-context>');
    expect(prompt.indexOf('<stratix-context>')).toBeLessThan(prompt.indexOf('【任务指令】'));
    expect(prompt.indexOf('【任务指令】')).toBeLessThan(prompt.indexOf('【工作方式】'));
    // persona 空但块存在 → 保留拼装结构（不裸拼）
    const bare = buildTaskPrompt({ ...character, persona: '   ' }, '干活', '<stratix-context>块</stratix-context>');
    expect(bare).toContain('你将扮演');
    expect(bare).toContain('【任务指令】');
    expect(buildTaskPrompt({ ...character, persona: '   ' }, '干活', '')).toBe('干活');
  });

  test('buildResumedTaskPrompt：session 丢失重讲路径同样带块（首发语义重建）', () => {
    const resumed = buildResumedTaskPrompt(character, awaitingTask, '计划全文', '<stratix-context>块</stratix-context>');
    expect(resumed).toContain('<stratix-context>块</stratix-context>');
    expect(resumed.indexOf('<stratix-context>')).toBeLessThan(resumed.indexOf('【计划审批】'));
    // 不传块 → 与老行为一致
    expect(buildResumedTaskPrompt(character, awaitingTask, '计划全文')).not.toContain('<stratix-context>');
  });
});

describe('buildTaskPrompt：项目契约块位置（迁自 task_170 / M0-06 用例）', () => {
  test('buildTaskPrompt 纯函数：项目块在角色设定之后、任务指令之前；续发纯函数不带块', () => {
    const prompt = buildTaskPrompt(character, '干活', undefined, undefined, {
      projectBlock: '<stratix-project>契约</stratix-project>',
    });
    expect(prompt).toContain('<stratix-project>契约</stratix-project>');
    expect(prompt.indexOf('【角色设定】')).toBeLessThan(prompt.indexOf('<stratix-project>'));
    expect(prompt.indexOf('<stratix-project>')).toBeLessThan(prompt.indexOf('【任务指令】'));

    expect(buildResumedTaskPrompt(character, awaitingTask, '计划全文')).not.toContain('<stratix-project>');
  });
});

describe('任务工作区块（task_1796751133278_9）：纯函数面迁包', () => {
  const fake = { cwd: '/tmp/fake-worktree', branch: 'stratix/fake-task' };
  /** 整条块 = 标题行 + 逐行正文（拼装函数的输出形态）。 */
  const block = (...body: string[]): string => ['【任务工作区】', ...body].join('\n');
  /** 只认「以 prefix 开头的整行」（不拿子串凑：正文别的行里也可能提到「分支」两个字）。 */
  const hasLine = (text: string, prefix: string): boolean =>
    text.split('\n').some((line) => line.startsWith(prefix));

  describe('buildTaskWorkspaceBlock：纯函数', () => {
    test('有工作区 → 标题 + 任务号 + 绝对路径 + 分支 +「先 cd」+ git rev-parse --abbrev-ref HEAD', () => {
      const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_1', cwd: fake.cwd, branch: fake.branch });
      expect(text).toBe(
        block(
          '任务号：task_ws_1',
          '工作区绝对路径：/tmp/fake-worktree',
          '分支：stratix/fake-task',
          '本任务的全部改动只落在这个目录里。进程的初始目录不一定是它：每条命令都先 cd 进上面这个路径再执行。',
          '报告开头贴出你开工时在这个目录里执行 pwd 与 git rev-parse --abbrev-ref HEAD 的输出（实际工作目录与分支）。'
        )
      );
      expect(text).toContain('【任务工作区】');
      expect(text).toContain('task_ws_1');
      expect(text).toContain('/tmp/fake-worktree');
      expect(text).toContain('stratix/fake-task');
      expect(text).toContain('先 cd');
      expect(text).toContain('git rev-parse --abbrev-ref HEAD');
      expect(text).not.toContain('无独立工作区');
    });

    test('没有独立工作区（cwd: null）→ 写明「无独立工作区」、只要 pwd；不出路径行 / 分支行 / git 指令', () => {
      const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_2', cwd: null, branch: null });
      expect(text).toBe(
        block(
          '任务号：task_ws_2',
          '无独立工作区（本次任务不建独立 worktree）。',
          '报告开头贴出你开工时执行 pwd 的输出（实际工作目录）。'
        )
      );
      expect(text).toContain('无独立工作区');
      expect(text).toContain('task_ws_2');
      expect(text).not.toContain('工作区绝对路径');
      expect(text).not.toContain('分支：');
      expect(text).not.toContain('git rev-parse');
      // 有路径才算有工作区：cwd 为 null 时即便给了分支名也不写分支行
      const strayBranch = buildTaskWorkspaceBlock({ taskId: 'task_ws_2', cwd: null, branch: fake.branch });
      expect(strayBranch).toBe(text);
    });

    test('cwd 非空而 branch 为 null → 分支行省略，其余照旧（不抛错）', () => {
      const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_3', cwd: fake.cwd, branch: null });
      expect(hasLine(text, '分支：')).toBe(false);
      expect(text).toContain('任务号：task_ws_3');
      expect(text).toContain('工作区绝对路径：/tmp/fake-worktree');
      expect(text).toContain('先 cd');
      expect(text).toContain('git rev-parse --abbrev-ref HEAD');
      expect(text).not.toContain('无独立工作区');
    });

    test('「非空」才算有：空串 / undefined 的 cwd 按无独立工作区，空串的分支按无分支', () => {
      for (const cwd of ['', undefined as unknown as null]) {
        const text = buildTaskWorkspaceBlock({ taskId: 'task_ws_4', cwd, branch: fake.branch });
        expect(text).toContain('无独立工作区');
        expect(text).not.toContain('工作区绝对路径');
        expect(hasLine(text, '分支：')).toBe(false);
      }
      const emptyBranch = buildTaskWorkspaceBlock({ taskId: 'task_ws_5', cwd: fake.cwd, branch: '' });
      expect(hasLine(emptyBranch, '分支：')).toBe(false);
      expect(emptyBranch).toContain('工作区绝对路径：/tmp/fake-worktree');
      const undefinedBranch = buildTaskWorkspaceBlock({
        taskId: 'task_ws_5',
        cwd: fake.cwd,
        branch: undefined as unknown as null,
      });
      expect(undefinedBranch).toBe(emptyBranch);
    });

    test('边界：snapshotOnly → 追加快照通道提示行（禁 commit / bundle / HANDOFF / 临时 GIT_DIR）；缺省与 false 不加', () => {
      const snap = buildTaskWorkspaceBlock({ taskId: 'task_ws_6', cwd: fake.cwd, branch: fake.branch, snapshotOnly: true });
      expect(snap).toContain('仅快照交付');
      expect(snap).toContain('不要执行 git commit');
      expect(snap).toContain('WIP 快照');
      // 快照行插在分支之后、「全部改动只落在」之前
      expect(snap.indexOf('分支：stratix/fake-task')).toBeLessThan(snap.indexOf('仅快照交付'));
      expect(snap.indexOf('仅快照交付')).toBeLessThan(snap.indexOf('本任务的全部改动只落在这个目录里'));
      expect(buildTaskWorkspaceBlock({ taskId: 'task_ws_6', cwd: fake.cwd, branch: fake.branch })).not.toContain('仅快照交付');
      expect(
        buildTaskWorkspaceBlock({ taskId: 'task_ws_6', cwd: fake.cwd, branch: fake.branch, snapshotOnly: false })
      ).not.toContain('仅快照交付');
      // 无独立工作区 + snapshotOnly → 同样提示（如实写「没有工作区」并不妨碍快照纪律）
      const snapBare = buildTaskWorkspaceBlock({ taskId: 'task_ws_7', cwd: null, branch: null, snapshotOnly: true });
      expect(snapBare).toContain('无独立工作区');
      // 无独立工作区走早返回分支（快照行在其后）⇒ 快照提示不出现 —— 现状口径，逐字迁移不补行为
      expect(snapBare).not.toContain('仅快照交付');
    });

    test('边界：纯空白 cwd 按无独立工作区（trim 口径）；空白分支按无分支', () => {
      const ws = buildTaskWorkspaceBlock({ taskId: 'task_ws_8', cwd: '   ', branch: '  ' });
      expect(ws).toContain('无独立工作区');
      expect(ws).not.toContain('工作区绝对路径');
      expect(hasLine(ws, '分支：')).toBe(false);
      // 非空白但带首尾空白的分支 → trim 后照写
      const padded = buildTaskWorkspaceBlock({ taskId: 'task_ws_8', cwd: fake.cwd, branch: ' feat/x ' });
      expect(padded).toContain('分支：feat/x');
    });

    test('边界：任务号 / 路径含换行 → 原样拼入（纯拼装不清洗，行结构由调用方保证）', () => {
      const text = buildTaskWorkspaceBlock({ taskId: 'task\nws', cwd: '/odd\ndir', branch: null });
      expect(text.startsWith('【任务工作区】\n任务号：task\nws\n')).toBe(true);
      expect(text).toContain('工作区绝对路径：/odd\ndir');
      // 空任务号 → 任务号行为空值（现状口径：不校验、不兜底）
      const emptyId = buildTaskWorkspaceBlock({ taskId: '', cwd: null, branch: null });
      expect(emptyId.startsWith('【任务工作区】\n任务号：\n')).toBe(true);
    });
  });

  describe('buildTaskPrompt：workspaceBlock 的位置与缺省不变', () => {
    const workspaceBlock = buildTaskWorkspaceBlock({ taskId: 'task_ws_10', cwd: fake.cwd, branch: fake.branch });

    test('块在【角色设定】之后、【任务指令】之前；具体在项目契约块之后、引用会话之前', () => {
      const prompt = buildTaskPrompt(
        character,
        '干活',
        '<stratix-context>块</stratix-context>',
        '<引用会话>块</引用会话>',
        { projectBlock: '<stratix-project>契约</stratix-project>', workspaceBlock }
      );
      const order = ['【角色设定】', '<stratix-project>', '【任务工作区】', '<引用会话>', '<stratix-context>', '【任务指令】'].map(
        (marker) => prompt.indexOf(marker)
      );
      order.forEach((index) => expect(index).toBeGreaterThan(-1));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    test('plan-first 人设：【工作方式】仍在最后', () => {
      const prompt = buildTaskPrompt(planFirstCharacter, '重构登录模块', undefined, undefined, { workspaceBlock });
      expect(prompt.indexOf('【角色设定】')).toBeLessThan(prompt.indexOf('【任务工作区】'));
      expect(prompt.indexOf('【任务工作区】')).toBeLessThan(prompt.indexOf('【任务指令】'));
      expect(prompt.indexOf('【任务指令】')).toBeLessThan(prompt.indexOf('【工作方式】'));
      expect(prompt.endsWith(TASK_PLAN_INSTRUCTION)).toBe(true);
    });

    test('不传 workspaceBlock → 与既有输出逐字相同（同一个 character / prompt 对比）', () => {
      // 逐字钉住改动前的首发拼装：引导语 + 角色设定 + 任务指令
      const legacy =
        '你将扮演「阿尔法」这个角色执行任务，请全程保持角色设定一致。\n\n【角色设定】\n冷静的战术分析师。\n\n【任务指令】\n侦察北门';
      expect(buildTaskPrompt(character, '侦察北门')).toBe(legacy);
      expect(buildTaskPrompt(character, '侦察北门', undefined, undefined, {})).toBe(legacy);
      expect(buildTaskPrompt(character, '侦察北门', undefined, undefined, { workspaceBlock: undefined })).toBe(legacy);
      expect(buildTaskPrompt(character, '侦察北门', undefined, undefined, { workspaceBlock: '' })).toBe(legacy);
      // 带项目契约块时同理：多一个空的 workspaceBlock 不改变输出
      const projectBlock = '<stratix-project>契约</stratix-project>';
      expect(
        buildTaskPrompt(character, '侦察北门', undefined, undefined, { projectBlock, workspaceBlock: undefined })
      ).toBe(buildTaskPrompt(character, '侦察北门', undefined, undefined, { projectBlock }));
    });

    test('早返回只多一项条件：全空且无标题要求、无工作区块 → 原样返回；只有工作区块 → 保留拼装结构', () => {
      const bare = { ...character, persona: '   ' };
      expect(buildTaskPrompt(bare, '干活')).toBe('干活');
      expect(buildTaskPrompt(bare, '干活', undefined, undefined, {})).toBe('干活');
      const prompt = buildTaskPrompt(bare, '干活', undefined, undefined, { workspaceBlock });
      expect(prompt).toContain('你将扮演');
      expect(prompt.indexOf('【任务工作区】')).toBeLessThan(prompt.indexOf('【任务指令】'));
      expect(prompt.endsWith('【任务指令】\n干活')).toBe(true);
    });
  });
});

describe('extractGeneratedTaskTitle：首行口径', () => {
  test('带「标题：」标记 → 取标记后的内容', () => {
    expect(extractGeneratedTaskTitle('标题：重构总线\n正文…')).toBe('重构总线');
    expect(extractGeneratedTaskTitle('任务标题: 侦察北门')).toBe('侦察北门');
  });

  test('没标记 → 首行整行就是标题（兜底口径）', () => {
    expect(extractGeneratedTaskTitle('重构总线\n正文…')).toBe('重构总线');
  });

  test('markdown 前缀被剥掉（worker 常给标题加 # 或 -）', () => {
    expect(extractGeneratedTaskTitle('## 重构总线')).toBe('重构总线');
    expect(extractGeneratedTaskTitle('- 重构总线')).toBe('重构总线');
  });

  test('空输出 → null（没有标题就不写回）', () => {
    expect(extractGeneratedTaskTitle('')).toBeNull();
    expect(extractGeneratedTaskTitle('   \n  \n')).toBeNull();
  });

  test('超长截断到上限（末尾补省略号）', () => {
    const long = '标'.repeat(50);
    const title = extractGeneratedTaskTitle(long);
    expect(title).not.toBeNull();
    expect((title as string).length).toBe(MAX_GENERATED_TASK_TITLE);
    expect(title?.endsWith('…')).toBe(true);
  });

  test('边界：恰好等于上限 → 原样返回不截（省略号只花在真超长的行）', () => {
    const exact = '题'.repeat(MAX_GENERATED_TASK_TITLE);
    expect(extractGeneratedTaskTitle(exact)).toBe(exact);
    expect(extractGeneratedTaskTitle(exact)).not.toContain('…');
  });

  test('边界：截断保首 29 字 + 省略号（slice 口径逐字钉住）', () => {
    const raw = 'a'.repeat(MAX_GENERATED_TASK_TITLE + 1);
    expect(extractGeneratedTaskTitle(raw)).toBe(`${'a'.repeat(MAX_GENERATED_TASK_TITLE - 1)}…`);
  });

  test('边界：标题里的换行 → 只取首行（后续行不进标题）；CRLF 同判', () => {
    expect(extractGeneratedTaskTitle('第一行\n第二行\n第三行')).toBe('第一行');
    expect(extractGeneratedTaskTitle('标题：CRLF 标题\r\n正文\r\n')).toBe('CRLF 标题');
    expect(extractGeneratedTaskTitle('\n\n\n标题在第三行')).toBe('标题在第三行');
  });

  test('边界：markdown 变体（* / >）同剥；「标题：」后无内容 → 兜底回整行（正则要求非空捕获，现状口径）', () => {
    expect(extractGeneratedTaskTitle('* 星号标题')).toBe('星号标题');
    expect(extractGeneratedTaskTitle('> 引用行标题')).toBe('引用行标题');
    expect(extractGeneratedTaskTitle('标题：')).toBe('标题：');
    expect(extractGeneratedTaskTitle('## ')).toBeNull();
  });
});

describe('buildResumedTaskPrompt：续发重讲边界补', () => {
  test('边界：计划全文含换行 → 原样嵌进【计划审批】节（不清洗不缩进）', () => {
    const plan = '一、摸底\n二、动手\n三、验收';
    const resumed = buildResumedTaskPrompt(character, awaitingTask, plan);
    expect(resumed).toContain(`【计划审批】\n以下是此前输出的执行计划，已获批准：\n\n${plan}\n\n请按上述计划继续执行并给出结果。`);
  });

  test('边界：空串计划 → 结构保留（【计划审批】节照出，空计划由审批门驳回，不在拼装层裁决）', () => {
    const resumed = buildResumedTaskPrompt(character, awaitingTask, '');
    expect(resumed).toContain('【计划审批】');
    expect(resumed).toContain('请按上述计划继续执行并给出结果。');
  });

  test('边界：工作区块 + 战场现状块同时传 → 工作区在前（与首发同一张次序协议）', () => {
    const workspaceBlock = buildTaskWorkspaceBlock({ taskId: 'task_r_1', cwd: '/tmp/wt', branch: null });
    const resumed = buildResumedTaskPrompt(character, awaitingTask, '计划全文', '<stratix-context>块</stratix-context>', undefined, {
      workspaceBlock,
    });
    expect(resumed.indexOf('【任务工作区】')).toBeLessThan(resumed.indexOf('<stratix-context>'));
    expect(resumed.indexOf('<stratix-context>')).toBeLessThan(resumed.indexOf('【计划审批】'));
  });
});
