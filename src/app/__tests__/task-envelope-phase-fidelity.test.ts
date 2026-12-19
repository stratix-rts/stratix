/**
 * 文件职责：**结果信封的终态保真**（@since task_1797645446676_17）——
 *   「库里已是终态、core 还停在活态」时，**以库里的终态为准**。
 *
 * 为什么这是本单的根问题面（不是渲染层的兜底）：
 *   core 相位优先是既有口径，但它假设「core 一定收到了终态迁移」。进程在**落库之后、
 *   回报 core 之前**死掉（收尾写到一半就没了），或对账通道已把行判死而 core 还没收到 ——
 *   这两种形态下 core 仍是 running ⇒ 看板卡与 agent list 一直显示「进行中 / 执行中」。
 *   残留的孤儿进程让这个窗口更容易被拖长（worker 不退出 ⇒ 收尾那一拍迟迟不来）。
 *
 * 判定依据是**状态机的不变量**（task-engine：终态不可迁出），不是「库永远对」。
 *
 * @since task_1797645446676_17
 */

import { resolveEnvelopePhase } from '../services/task-result-node';

describe('结果信封 · 终态保真的相位裁决', () => {
  it('库里已是终态、core 还停在活态 ⇒ 取库里的终态（终态保真）', () => {
    expect(resolveEnvelopePhase({ persistedStatus: 'completed', coreStatus: 'running' })).toEqual({
      status: 'completed',
      terminalFromPersisted: true,
    });
    expect(resolveEnvelopePhase({ persistedStatus: 'failed', coreStatus: 'running' })).toEqual({
      status: 'failed',
      terminalFromPersisted: true,
    });
    expect(resolveEnvelopePhase({ persistedStatus: 'cancelled', coreStatus: 'queued' })).toEqual({
      status: 'cancelled',
      terminalFromPersisted: true,
    });
  });

  it('两边都是终态 ⇒ 取 core 的（core 更细：它知道失败分类与收尾时刻）', () => {
    expect(resolveEnvelopePhase({ persistedStatus: 'completed', coreStatus: 'failed' })).toEqual({
      status: 'failed',
      terminalFromPersisted: false,
    });
  });

  it('库里还不是终态 ⇒ 取 core 的活态（既有口径逐字不变）', () => {
    expect(resolveEnvelopePhase({ persistedStatus: 'running', coreStatus: 'running' })).toEqual({
      status: 'running',
      terminalFromPersisted: false,
    });
    expect(resolveEnvelopePhase({ persistedStatus: null, coreStatus: 'awaiting_approval' })).toEqual({
      status: 'awaiting_approval',
      terminalFromPersisted: false,
    });
  });

  it('库里没有这一行（null）⇒ 不编造终态', () => {
    expect(resolveEnvelopePhase({ persistedStatus: null, coreStatus: 'running' })).toEqual({
      status: 'running',
      terminalFromPersisted: false,
    });
  });
});
