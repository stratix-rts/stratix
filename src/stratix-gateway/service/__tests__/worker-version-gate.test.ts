import type { TaskTransportPort } from '../../../app/services/task-service';
import {
  WORKER_VERSION_GATE_PROMPT,
  workerPromptWithVersionGate,
  wrapTransportWithWorkerVersionGate,
} from '../task-execution';

describe('worker spawn 版本门注入', () => {
  it('只给带任务工作区的 spawn 注入，幂等且 brief 原样保留', () => {
    expect(workerPromptWithVersionGate('ping', null)).toBe('ping');
    const prompt = workerPromptWithVersionGate('SPEC 原文', '/work/task');
    expect(prompt).toBe(`${WORKER_VERSION_GATE_PROMPT}\n\nSPEC 原文`);
    expect(workerPromptWithVersionGate(prompt, '/work/task')).toBe(prompt);
    expect(prompt).toContain('开工第一步执行 `stratix version --json`');
    expect(prompt).toContain('`stratix --help` 的输出即你的全部能力');
    expect(prompt).not.toContain('serve start');
    expect(prompt).not.toContain('stratix doctor');
  });

  it('transport 事件与 options 原样交给上游，只改工作区任务 prompt', () => {
    const upstream = { spawn: jest.fn(() => 'events') } as unknown as TaskTransportPort;
    const wrapped = wrapTransportWithWorkerVersionGate(upstream);
    const options = { workspace: { path: '/work/task' }, marker: true };
    expect(wrapped.spawn('SPEC', options as never)).toBe('events');
    expect(upstream.spawn).toHaveBeenCalledWith(`${WORKER_VERSION_GATE_PROMPT}\n\nSPEC`, options);
    wrapped.spawn('ping');
    expect(upstream.spawn).toHaveBeenLastCalledWith('ping', undefined);
  });
});
