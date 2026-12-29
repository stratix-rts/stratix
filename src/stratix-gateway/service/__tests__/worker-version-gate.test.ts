import path from 'path';

import type { TaskTransportPort } from '../../../app/services/task-service';
import {
  workerVersionGatePrompt,
  workerPromptWithVersionGate,
  wrapTransportWithWorkerVersionGate,
} from '../task-execution';

// **同一事实源**：与被测函数同口径的仓根解析（源码布局上溯三层 = 仓根）。
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');

describe('worker spawn 版本门注入', () => {
  it('只给带任务工作区的 spawn 注入，幂等且 brief 原样保留（钉住仓内绝对路径调 CLI）', () => {
    expect(workerPromptWithVersionGate('ping', null)).toBe('ping');
    const prompt = workerPromptWithVersionGate('SPEC 原文', '/work/task');
    // ① 版本门走**仓内绝对路径**调 CLI：`node <repoRoot>/bin/stratix.js version --json`，
    //    剥离宿主 PATH 依赖（宿主解析不出裸 `stratix` ⇒ worker 领单即死的根治面）。
    expect(prompt).toContain(`node ${path.join(REPO_ROOT, 'bin', 'stratix.js')} version --json`);
    expect(prompt).toContain('bin/stratix.js version --json');
    // ② 「退出码非 0 即停止后续动作」语义保留（与 CLI.md 版本门口径一致）。
    expect(prompt).toContain('退出码非 0 时停止后续动作');
    // ③ 不再注入裸命令 `stratix version --json`（旧文案回退即红）。
    expect(prompt).not.toContain('执行 `stratix version');
    expect(prompt).toBe(`${workerVersionGatePrompt(REPO_ROOT)}\n\nSPEC 原文`);
    expect(workerPromptWithVersionGate(prompt, '/work/task')).toBe(prompt);
    expect(prompt).toContain('`stratix --help` 的输出即你的全部能力');
    expect(prompt).not.toContain('serve start');
    expect(prompt).not.toContain('stratix doctor');
  });

  it('文案工厂：repoRoot 直接决定注入的绝对路径（纯函数，不读环境）', () => {
    expect(workerVersionGatePrompt('/repo')).toContain('node /repo/bin/stratix.js version --json');
    expect(workerVersionGatePrompt('/repo')).toContain('退出码非 0 时停止后续动作');
    expect(workerVersionGatePrompt('/r/a')).not.toBe(workerVersionGatePrompt('/r/b'));
  });

  it('行为分档：有 workspacePath ⇒ 注入；无 workspacePath ⇒ 不注入（现状保持）', () => {
    expect(workerPromptWithVersionGate('ping', null)).toBe('ping');
    expect(workerPromptWithVersionGate('ping', undefined)).toBe('ping');
    expect(workerPromptWithVersionGate('ping', '')).toBe('ping');
    const prompt = workerPromptWithVersionGate('SPEC 原文', '/work/task');
    expect(prompt).toContain('bin/stratix.js version --json');
  });

  it('transport 事件与 options 原样交给上游，只改工作区任务 prompt', () => {
    const upstream = { spawn: jest.fn(() => 'events') } as unknown as TaskTransportPort;
    const wrapped = wrapTransportWithWorkerVersionGate(upstream);
    const options = { workspace: { path: '/work/task' }, marker: true };
    expect(wrapped.spawn('SPEC', options as never)).toBe('events');
    expect(upstream.spawn).toHaveBeenCalledWith(`${workerVersionGatePrompt(REPO_ROOT)}\n\nSPEC`, options);
    wrapped.spawn('ping');
    expect(upstream.spawn).toHaveBeenLastCalledWith('ping', undefined);
  });
});

describe('worker spawn 版本门注入（无 workspace 档 · 预热轮零变化钉）', () => {
  it('transport 包装层：无 workspace 的 spawn（预热 ping）逐字直通，prompt 不带版本门', () => {
    const upstream = { spawn: jest.fn(() => 'events') } as unknown as TaskTransportPort;
    const wrapped = wrapTransportWithWorkerVersionGate(upstream);
    wrapped.spawn('ping');
    expect(upstream.spawn).toHaveBeenLastCalledWith('ping', undefined);
    wrapped.spawn('ping', {});
    expect(upstream.spawn).toHaveBeenLastCalledWith('ping', {});
    wrapped.spawn('ping', { workspace: undefined } as never);
    expect(upstream.spawn).toHaveBeenLastCalledWith('ping', { workspace: undefined } as never);
  });
});
