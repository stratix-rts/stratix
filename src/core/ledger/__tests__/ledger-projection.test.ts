/**
 * 单测：任务账本投影的纯模型（core/ledger/ledger-projection.ts，SAC 域一 L1）。
 * 覆盖（合同「测试」节）：
 *   - 渲染器：全字段 / 缺字段（—）/ 长文本截断 / trail ≤3 条与「（无）」/ 文件结尾恒一个换行；
 *   - 映射：claim / pipeline / 终态 → trail 的派生顺序；poolHint 逗号连接；updatedAt 触达链；
 *     坏形状（workerId 缺失等）不产 trail 行、不抛；
 *   - md 契约操作件：notes 提取 / 追加 / compose+extract 往返不变式（rebuild 幂等的根）；
 *   - 文件名安全化。
 */

import {
  LEDGER_LINE_TEXT_MAX_LEN,
  LEDGER_NOTES_HEADING,
  LEDGER_TRAIL_LINE_MAX_LEN,
  LEDGER_TRAIL_MAX_LINES,
  appendLedgerNote,
  composeLedgerFile,
  extractLedgerNotes,
  ledgerTaskFileName,
  ledgerTaskRelPath,
  ledgerTaskRowFromRecord,
  renderLedgerTask,
  type LedgerTaskRow,
} from '../ledger-projection';

const FULL_ROW: LedgerTaskRow = {
  id: 'task_289_18',
  title: '修好账本投影',
  phase: 'running',
  pool: 'glm, minimax',
  priority: 'P1',
  dependsOn: ['task_289_10', 'task_289_11'],
  specPath: 'specs/L1.md',
  reportPath: 'reports/L1.md',
  goalText: '两天内账本域可自愈',
  goalPhase: 'wave-1',
  trail: ['claim worker=wk_7 epoch=2', 'stage=implementing attempts=1'],
  updatedAt: 1_700_000_300_000,
};

describe('renderLedgerTask（交付一：纯渲染器）', () => {
  it('全字段：固定段落逐行落位，机器可切', () => {
    const md = renderLedgerTask(FULL_ROW);
    const lines = md.split('\n');
    expect(lines[0]).toBe('# task_289_18 修好账本投影');
    expect(lines[1]).toBe('- phase: running');
    expect(lines[2]).toBe('- pool: glm, minimax  priority: P1');
    expect(lines[3]).toBe('- depends_on: task_289_10, task_289_11');
    expect(lines[4]).toBe('- spec: specs/L1.md  report: reports/L1.md');
    expect(lines[5]).toBe('- goal: wave-1 两天内账本域可自愈');
    expect(lines[6]).toBe('- updated_at: 2023-11-14T22:18:20.000Z');
    expect(lines[7]).toBe('## recent trail');
    expect(lines[8]).toBe('- claim worker=wk_7 epoch=2');
    expect(lines[9]).toBe('- stage=implementing attempts=1');
    // 文件结尾恒一个换行（无尾随空行）。
    expect(md.endsWith('\n')).toBe(true);
    expect(md.endsWith('\n\n')).toBe(false);
    // taskId 在第一行 —— grep -l 一发命中的合同。
    expect(md.startsWith('# task_289_18 ')).toBe(true);
  });

  it('缺字段：逐项渲染 —（对 v20 前没有 goal 列的 tolerant 纪律）', () => {
    const md = renderLedgerTask({
      id: 'task_x',
      title: '裸任务',
      phase: 'queued',
      updatedAt: 0,
    });
    expect(md).toBe(
      [
        '# task_x 裸任务',
        '- phase: queued',
        '- pool: —  priority: —',
        '- depends_on: —',
        '- spec: —  report: —',
        '- goal: — —',
        '- updated_at: 1970-01-01T00:00:00.000Z',
        '## recent trail',
        '- （无）',
        '',
      ].join('\n')
    );
  });

  it('长文本截断：标题 / goalText 折行超上限掐到 80 码点加省略号', () => {
    const longTitle = '很'.repeat(LEDGER_LINE_TEXT_MAX_LEN + 10);
    const md = renderLedgerTask({
      id: 'task_long',
      title: longTitle,
      phase: 'queued',
      goalText: `g${'o'.repeat(LEDGER_LINE_TEXT_MAX_LEN + 5)}`,
      updatedAt: 0,
    });
    expect(md).toContain(`# task_long ${'很'.repeat(LEDGER_LINE_TEXT_MAX_LEN)}…`);
    expect(md).toContain(`- goal: — go${'o'.repeat(LEDGER_LINE_TEXT_MAX_LEN - 2)}…`);
    // 多行文本压成一行（md 行纪律：一行就是一行）。
    const multiline = renderLedgerTask({
      id: 'task_ml',
      title: '第一行\n第二行\r\n第三行',
      phase: 'queued',
      updatedAt: 0,
    });
    expect(multiline.split('\n')[0]).toBe('# task_ml 第一行 第二行 第三行');
  });

  it('trail 最多 3 条；空 trail 渲染（无）', () => {
    const many: LedgerTaskRow = {
      ...FULL_ROW,
      trail: Array.from({ length: LEDGER_TRAIL_MAX_LINES + 2 }, (_, i) => `step ${i}`),
    };
    const md = renderLedgerTask(many);
    expect(md.match(/^- step \d$/gm)).toHaveLength(LEDGER_TRAIL_MAX_LINES);
    expect(md).not.toContain('- （无）');
    // 超长 trail 行掐到行上限。
    const longLine = renderLedgerTask({
      ...FULL_ROW,
      trail: ['x'.repeat(LEDGER_TRAIL_LINE_MAX_LEN + 5)],
    });
    expect(longLine).toContain(`- ${'x'.repeat(LEDGER_TRAIL_LINE_MAX_LEN)}…`);
  });

  it('纯函数：同输入同输出（零 IO 的合同）', () => {
    expect(renderLedgerTask(FULL_ROW)).toBe(renderLedgerTask(FULL_ROW));
  });
});

describe('ledgerTaskRowFromRecord（现有任务行 → 投影输入行）', () => {
  it('pull 任务：claim → stage → outcome 的 trail 派生顺序与字段', () => {
    const row = ledgerTaskRowFromRecord({
      id: 'task_p1',
      prompt: '实现账本投影\n第二行不该出现在标题',
      status: 'completed',
      createdAt: 1_700_000_000_000,
      startedAt: 1_700_000_100_000,
      endedAt: 1_700_000_300_000,
      priority: 'P2',
      poolHint: ['glm'],
      claim: { workerId: 'wk_1', epoch: 1, expiredAt: 9 },
      pipeline: { stage: 'delivered', attempts: 2, commit: 'abc1234', lastError: '上轮失败\n详情略' },
    });
    expect(row.title).toBe('实现账本投影');
    expect(row.phase).toBe('completed');
    expect(row.pool).toBe('glm');
    expect(row.priority).toBe('P2');
    expect(row.updatedAt).toBe(1_700_000_300_000);
    expect(row.trail).toEqual([
      'claim worker=wk_1 epoch=1 expired',
      'stage=delivered attempts=2 commit=abc1234 err=上轮失败',
      'outcome completed at=2023-11-14T22:18:20.000Z',
    ]);
  });

  it('push 任务：无 claim / pipeline，终态才有 outcome 行；queued 无 trail', () => {
    const running = ledgerTaskRowFromRecord({
      id: 'task_r1',
      prompt: '在办任务',
      status: 'running',
      createdAt: 1_000,
      startedAt: 2_000,
      endedAt: null,
    });
    expect(running.trail).toBeUndefined();
    const failed = ledgerTaskRowFromRecord({
      id: 'task_f1',
      prompt: '挂了的任务',
      status: 'failed',
      createdAt: 1_000,
      startedAt: 2_000,
      endedAt: 3_000,
    });
    expect(failed.trail).toEqual(['outcome failed at=1970-01-01T00:00:03.000Z']);
  });

  it('updatedAt 触达链：endedAt > startedAt > createdAt', () => {
    const base = { id: 't', prompt: 'p', status: 'queued', createdAt: 100 };
    expect(ledgerTaskRowFromRecord(base).updatedAt).toBe(100);
    expect(ledgerTaskRowFromRecord({ ...base, startedAt: 200 }).updatedAt).toBe(200);
    expect(ledgerTaskRowFromRecord({ ...base, startedAt: 200, endedAt: 300 }).updatedAt).toBe(300);
  });

  it('坏形状不抛也不产脏行：workerId 空 / stage 缺失各自跳过', () => {
    const row = ledgerTaskRowFromRecord({
      id: 'task_bad',
      prompt: '脏形状任务',
      status: 'failed',
      createdAt: 1_000,
      endedAt: 2_000,
      claim: { workerId: '  ', epoch: 1 },
      pipeline: { stage: '', attempts: 0 },
    });
    // 两条坏 trail 行都跳过，只剩 outcome。
    expect(row.trail).toEqual(['outcome failed at=1970-01-01T00:00:02.000Z']);
  });

  it('空 prompt 兜底（无标题）占位；goal 字段给了就透传', () => {
    const row = ledgerTaskRowFromRecord({
      id: 'task_g',
      prompt: '',
      status: 'queued',
      createdAt: 1_000,
      goalText: '目标全文',
      goalPhase: 'G1',
    });
    expect(row.title).toBe('（无标题）');
    expect(row.goalText).toBe('目标全文');
    expect(row.goalPhase).toBe('G1');
  });
});

describe('md 契约操作件（notes / compose / 文件名）', () => {
  const row: LedgerTaskRow = { id: 'task_n', title: 't', phase: 'queued', updatedAt: 0 };

  it('appendLedgerNote：无 notes 段先补标题行；有则追加到段尾；多行压一行', () => {
    const body = renderLedgerTask(row);
    const once = appendLedgerNote(body, '第一条备注');
    expect(once).toContain(`${LEDGER_NOTES_HEADING}\n- 第一条备注\n`);
    const twice = appendLedgerNote(once, '第二条备注');
    expect(twice).toContain('- 第一条备注\n- 第二条备注\n');
    const multiline = appendLedgerNote(body, '一行\n两行');
    expect(multiline).toContain('- 一行 两行\n');
    expect(multiline).not.toContain('两行\n-');
  });

  it('compose + extract 往返不变式：重渲染保 notes、幂等的根', () => {
    const withNotes = appendLedgerNote(renderLedgerTask(row), '人工救场记录');
    const notes = extractLedgerNotes(withNotes);
    expect(notes).not.toBeNull();
    // 同一行重渲染 + 同一段 notes = 逐字节相同（sync / rebuild / verify 三方同源的根）。
    expect(composeLedgerFile(row, notes)).toBe(withNotes);
    // 没有文件时 compose = 纯正文。
    expect(composeLedgerFile(row, null)).toBe(renderLedgerTask(row));
    // 尾部多余换行不进 notes 段（规整后稳定）。
    expect(extractLedgerNotes(`${withNotes}\n\n`)).toBe(extractLedgerNotes(withNotes));
  });

  it('extractLedgerNotes：没有 notes 段返回 null', () => {
    expect(extractLedgerNotes(renderLedgerTask(row))).toBeNull();
  });

  it('文件名安全化：白名单字符外替换成 _，路径仍是 tasks/<file>', () => {
    expect(ledgerTaskFileName('task_289_18')).toBe('task_289_18.md');
    expect(ledgerTaskFileName('weird/id\\x')).toBe('weird_id_x.md');
    expect(ledgerTaskRelPath('task_1')).toBe('tasks/task_1.md');
  });
});
