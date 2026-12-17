/**
 * 文件职责：取消审计链检查点正文 builder（`missionCancelAuditNote`）的单测
 *   （task_1797480260230_14）。
 * 输入：纯函数入参（来源 / 原因 / 任务 id）。
 * 输出：jest 断言（正文逐字形状 + 缺省标注口径）。
 * 禁止事项：不断言时间戳 —— 时间戳由检查点本体（`{at, note}`）携带，正文故意不含
 *   （双份时间戳 = 双份真相源，违背单一真相源纪律）。
 */

import { missionCancelAuditNote } from '../src/mission-machine';

describe('missionCancelAuditNote（取消审计链正文 · 口径只有一份）', () => {
  it('三个来源各自落对来源标记（task-failed / mission-cancel / mission-halt）', () => {
    expect(missionCancelAuditNote({ source: 'task-failed', taskId: 'task_1' })).toContain('来源=task-failed');
    expect(missionCancelAuditNote({ source: 'mission-cancel', reason: '建错了' })).toContain('来源=mission-cancel');
    expect(missionCancelAuditNote({ source: 'mission-halt', reason: '卡住了' })).toContain('来源=mission-halt');
  });

  it('正文四要素齐整：来源 / 原因 / 任务 / 操作者（守卫口径：原因 + 操作者 + 相位外的时间戳）', () => {
    const note = missionCancelAuditNote({ source: 'mission-halt', reason: '需求门死锁', taskId: 'task_9' });
    expect(note).toBe(
      '取消（cancelled）：来源=mission-halt；原因=需求门死锁；任务=task_9；操作者=driver'
    );
  });

  it('缺省原因 ⇒ 默认来源标注（不拒绝 —— 入口硬拒会打死 failed 连坐自动链）', () => {
    expect(missionCancelAuditNote({ source: 'task-failed', taskId: 'task_1' })).toContain(
      '原因=未提供原因（默认标注：调用方未携带）'
    );
    expect(missionCancelAuditNote({ source: 'mission-halt' })).toContain(
      '原因=未提供原因（默认标注：调用方未携带）'
    );
  });

  it('空白原因视同缺省（trim 后落默认标注，不留一段空白的「原因」）', () => {
    const note = missionCancelAuditNote({ source: 'mission-cancel', reason: '   ' });
    expect(note).toContain('原因=未提供原因（默认标注：调用方未携带）');
    // trim 掉无效空白后不再有「原因=   ;」这种脏形态。
    expect(note).not.toContain('原因= ');
  });

  it('带空白的原因被 trim（调用方手滑不进账）', () => {
    expect(missionCancelAuditNote({ source: 'mission-halt', reason: '  改道了  ' })).toContain(
      '原因=改道了'
    );
  });

  it('缺省任务 id ⇒ `-`（放弃 / 叫停路径没有触发任务）', () => {
    expect(missionCancelAuditNote({ source: 'mission-cancel', reason: '不要了' })).toContain('任务=-');
  });

  it('时间戳不进正文（检查点本体的 {at, note} 由 core 盖章，正文不重复）', () => {
    const note = missionCancelAuditNote({ source: 'task-failed', taskId: 'task_1' });
    // 正文里唯一非中文的机器记号是来源 / 字段名 —— 不该出现纯数字时间戳形态。
    expect(note).not.toMatch(/\d{10,}/);
  });
});
