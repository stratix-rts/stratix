/**
 * 单测：BackgroundAgentService.startAgent 的 autoRestart / maxRestarts 重启契约
 * （task_1797202256678_20，收口 task_223 QA-03 死代码分诊 D-3 的 TODO）。
 *
 * 注入面：jest.mock 替换 AgentCheckpointManager（单测不碰真实 SQLite）——
 * saveCheckpoint 按 mock 指令成功 / 失败，即 startAgent 一次启动尝试的成功 / 失败；
 * 事件从 service.onEvent 收集，日志用 console spy 断言。
 */
import {
  BackgroundAgentService,
  type BackgroundAgentEvent,
} from '@/stratix-orchestration/background/BackgroundAgentService';
import { AgentCheckpointManager } from '@/stratix-orchestration/background/AgentCheckpoint';

jest.mock('@/stratix-orchestration/background/AgentCheckpoint', () => {
  const saveCheckpoint = jest.fn();
  const updateStatus = jest.fn();
  const updateHeartbeat = jest.fn();
  return {
    AgentCheckpointManager: {
      getInstance: () => ({ saveCheckpoint, updateStatus, updateHeartbeat }),
      // 测试从这句话柄拿 mock（工厂闭包，避免 TDZ）。
      __mocks: { saveCheckpoint, updateStatus, updateHeartbeat },
    },
  };
});

interface CheckpointMocks {
  saveCheckpoint: jest.Mock;
  updateStatus: jest.Mock;
  updateHeartbeat: jest.Mock;
}

function checkpointMocks(): CheckpointMocks {
  return (AgentCheckpointManager as unknown as { __mocks: CheckpointMocks }).__mocks;
}

/** 单例复位：拿一个全新 BackgroundAgentService（构造时从 mock 工厂取 checkpoint 句柄）。 */
function freshService(): BackgroundAgentService {
  (BackgroundAgentService as unknown as { instance: BackgroundAgentService | undefined }).instance = undefined;
  return BackgroundAgentService.getInstance();
}

function collectEvents(service: BackgroundAgentService): BackgroundAgentEvent[] {
  const events: BackgroundAgentEvent[] = [];
  service.onEvent((event) => events.push(event));
  return events;
}

/**
 * teardown：成功启动会留下 30s 的 heartbeat setInterval（AgentProcessInfo.heartbeatTimer），
 * 不清理会吊住 jest 进程 —— destroy() 停掉所有定时器并复位单例。
 */
function teardown(service: BackgroundAgentService): void {
  service.destroy();
  (BackgroundAgentService as unknown as { instance: BackgroundAgentService | undefined }).instance = undefined;
}

describe('BackgroundAgentService.startAgent 重启契约（autoRestart / maxRestarts）', () => {
  let errorSpy: jest.SpyInstance;
  /** 逐例登记：本用例建过的 service，afterEach 统一 destroy() 停掉 heartbeat 定时器并复位单例。 */
  const createdServices: BackgroundAgentService[] = [];

  /** 登记并返回一个全新 service（freshService + teardown 登记，二合一）。 */
  function newService(): BackgroundAgentService {
    const service = freshService();
    createdServices.push(service);
    return service;
  }

  beforeEach(() => {
    const mocks = checkpointMocks();
    mocks.saveCheckpoint.mockReset();
    mocks.updateStatus.mockReset();
    mocks.updateHeartbeat.mockReset();
    mocks.updateStatus.mockResolvedValue(undefined);
    mocks.updateHeartbeat.mockResolvedValue(undefined);
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // 逐例 teardown（不依赖全局 afterAll）：heartbeat 定时器不清理会吊住 jest。
    for (const service of createdServices) teardown(service);
    createdServices.length = 0;
  });

  test('autoRestart=true + maxRestarts=3 且始终失败：启动尝试恰 4 次，重启事件恰 3 次，放弃后发 exhausted（attempts=3）', async () => {
    const service = newService();
    const events = collectEvents(service);
    checkpointMocks().saveCheckpoint.mockRejectedValue(new Error('checkpoint boom'));

    const result = await service.startAgent('agent-n3', 'zone-a', { autoRestart: true, maxRestarts: 3 });

    expect(result).toBe(false);
    // 1 次首启 + N=3 次重启 = 4 次启动尝试（saveCheckpoint 是每次尝试的第一步）。
    expect(checkpointMocks().saveCheckpoint).toHaveBeenCalledTimes(4);
    expect(events.filter((e) => e.type === 'agent_restart_attempted')).toHaveLength(3);
    const exhausted = events.filter((e) => e.type === 'agent_restart_exhausted');
    expect(exhausted).toHaveLength(1);
    expect(exhausted[0].attempts).toBe(3);
    expect(exhausted[0].reason).toBe('restart_budget_exhausted');
    // 放弃后留在失败终态：内存无残留进程、checkpoint 状态 error。
    expect(service.getAgentInfo('agent-n3')).toBeNull();
    expect(checkpointMocks().updateStatus).toHaveBeenLastCalledWith('agent-n3', 'error', expect.any(String));
    // 事件之外还有日志记录（可观察记录的第二通道）。
    const errorLines = errorSpy.mock.calls.map((c) => String(c[0] ?? '') + String(c[1] ?? ''));
    expect(errorLines.some((line) => line.includes('exhausting restart budget'))).toBe(true);
  });

  test('autoRestart=true + maxRestarts=0：只启动 1 次，重启 0 次，仍发 exhausted（attempts=0）', async () => {
    const service = newService();
    const events = collectEvents(service);
    checkpointMocks().saveCheckpoint.mockRejectedValue(new Error('boom'));

    const result = await service.startAgent('agent-n0', 'zone-a', { autoRestart: true, maxRestarts: 0 });

    expect(result).toBe(false);
    expect(checkpointMocks().saveCheckpoint).toHaveBeenCalledTimes(1);
    expect(events.filter((e) => e.type === 'agent_restart_attempted')).toHaveLength(0);
    const exhausted = events.filter((e) => e.type === 'agent_restart_exhausted');
    expect(exhausted).toHaveLength(1);
    expect(exhausted[0].attempts).toBe(0);
  });

  test('autoRestart=true 且第 2 次尝试成功：重启恰 1 次，成功后 agent_started 只发一次，无 exhausted', async () => {
    const service = newService();
    const events = collectEvents(service);
    checkpointMocks().saveCheckpoint
      .mockRejectedValueOnce(new Error('first attempt fails'))
      .mockResolvedValue(undefined);

    const result = await service.startAgent('agent-recover', 'zone-a', { autoRestart: true, maxRestarts: 5 });

    expect(result).toBe(true);
    expect(checkpointMocks().saveCheckpoint).toHaveBeenCalledTimes(2);
    expect(events.filter((e) => e.type === 'agent_restart_attempted')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'agent_restart_exhausted')).toHaveLength(0);
    expect(events.filter((e) => e.type === 'agent_started')).toHaveLength(1);
    expect(service.getAgentInfo('agent-recover')?.status).toBe('running');
  });

  test('缺省（未传 options）失败即失败：只启动 1 次，无任何重启事件 —— 与改动前行为一致', async () => {
    const service = newService();
    const events = collectEvents(service);
    checkpointMocks().saveCheckpoint.mockRejectedValue(new Error('boom'));

    const result = await service.startAgent('agent-default', 'zone-a');

    expect(result).toBe(false);
    expect(checkpointMocks().saveCheckpoint).toHaveBeenCalledTimes(1);
    expect(events.filter((e) => e.type === 'agent_restart_attempted')).toHaveLength(0);
    expect(events.filter((e) => e.type === 'agent_restart_exhausted')).toHaveLength(0);
    expect(checkpointMocks().updateStatus).toHaveBeenLastCalledWith('agent-default', 'error', expect.any(String));
    expect(errorSpy.mock.calls.some((c) => String(c[0]).includes('Failed to start agent'))).toBe(true);
  });

  test('options={} 与 autoRestart=false 都不走重启循环（契约缺省口径的另两个入口）', async () => {
    checkpointMocks().saveCheckpoint.mockRejectedValue(new Error('boom'));

    const withEmpty = newService();
    const emptyEvents = collectEvents(withEmpty);
    expect(await withEmpty.startAgent('agent-empty', 'zone-a', {})).toBe(false);
    expect(checkpointMocks().saveCheckpoint).toHaveBeenCalledTimes(1);
    expect(emptyEvents.filter((e) => e.type.startsWith('agent_restart_'))).toHaveLength(0);

    const withFalse = newService();
    const falseEvents = collectEvents(withFalse);
    expect(await withFalse.startAgent('agent-false', 'zone-a', { autoRestart: false, maxRestarts: 9 })).toBe(false);
    expect(checkpointMocks().saveCheckpoint).toHaveBeenCalledTimes(2); // 上一例 1 次 + 本例 1 次
    expect(falseEvents.filter((e) => e.type.startsWith('agent_restart_'))).toHaveLength(0);
  });

  test('缺省 + autoRestart=true 但 maxRestarts 非有限数：回落缺省上限 3（重启恰 3 次）', async () => {
    const service = newService();
    const events = collectEvents(service);
    checkpointMocks().saveCheckpoint.mockRejectedValue(new Error('boom'));

    const result = await service.startAgent('agent-nan', 'zone-a', {
      autoRestart: true,
      maxRestarts: Number.NaN,
    });

    expect(result).toBe(false);
    expect(checkpointMocks().saveCheckpoint).toHaveBeenCalledTimes(4); // 1 + 3
    expect(events.filter((e) => e.type === 'agent_restart_attempted')).toHaveLength(3);
    expect(events.find((e) => e.type === 'agent_restart_exhausted')?.attempts).toBe(3);
  });
});
