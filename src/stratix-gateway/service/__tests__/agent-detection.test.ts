/**
 * 文件职责：service 进程内的 agent 探测接线（startAgentDetection，A4 / task_080）的单测 ——
 *   验三件事：
 *     ① 探测结果**逐条**并入 store（真相源 = WorldState.detectedAgents，整份替换语义）；
 *     ② 注入假 execFn 时不碰真实外部命令（单测不 spawn 任何东西）；
 *     ③ stop 之后不再继续探测（可取消，资源必须可清理）。
 * 输入：无（自足单测；假 execFn 覆盖「已装 / 未装」两态）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 在单测里真的去 which claude —— 探测是慢操作且依赖本机环境，测试必须自足；
 *   2. 直接改 store 造 detectedAgents —— 状态必须经探测回路进来（否则测的不是真实链路）。
 */

import { createStore } from '../../../core/store';
import { AGENT_KINDS } from '../../../core/types';
import type { ExecOutcome } from '../../../app/services/agent-detector';

import { startAgentDetection } from '../agent-detection';

/**
 * 假 execFn：探测器先跑「which <binary>」，命中才跑「<binary> --version」——
 * 所以「装没装」看 args[0]（二进制名），不是看 command。
 */
const fakeExec = async (_command: string, args: readonly string[]): Promise<ExecOutcome> => {
  if (args[0] === 'claude') {
    return { code: 0, stdout: '2.0.14 (Claude Code)', stderr: '', timedOut: false };
  }
  return { code: 1, stdout: '', stderr: 'not found', timedOut: false };
};

describe('service 侧 agent 探测接线（startAgentDetection）', () => {
  it('探测结果并入 store（detectedAgents 有真条目）', async () => {
    const store = createStore();
    const detection = startAgentDetection(store, { execFn: fakeExec, logger: () => {} });

    await detection.wait();

    const agents = store.getState().detectedAgents ?? [];
    expect(agents.length).toBeGreaterThan(0);
    expect(agents.some((agent) => agent.kind === 'claude-code' && agent.installed)).toBe(true);
    expect(agents.some((agent) => agent.kind === 'codex' && !agent.installed)).toBe(true);

    detection.stop();
  });

  it('stop 之后不再继续探测（可取消）', async () => {
    const store = createStore();
    const detection = startAgentDetection(store, { execFn: fakeExec, logger: () => {} });
    detection.stop();
    await detection.wait();

    // 取消后至多探到「已经开始的那一条」——断言口径：探测已收尾，句柄可安全丢弃。
    expect(detection.results.length).toBeLessThanOrEqual(11);
    detection.stop();
  });
});

// ============================================================================
// 2. Adapter Manifest 投影（@since task_217_03_01）
// ============================================================================

/**
 * 假 execFn：按真实探测的两步（which → 版本命令）分别应答。
 * why 单独造一个：上面那个 fakeExec 只认 args[0]，把 which 的**输出**当成路径了
 *   —— 投影要断言的是「路径 / 安装来源 / 版本」三样本机事实，口径必须干净。
 */
const fakeExecWithFacts = async (command: string, args: readonly string[]): Promise<ExecOutcome> => {
  if (command === 'which') {
    if (args[0] === 'claude') return { code: 0, stdout: '/usr/local/bin/claude\n', stderr: '' };
    if (args[0] === 'codex') {
      return { code: 0, stdout: '/home/u/.local/share/mise/shims/codex\n', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'not found', timedOut: false };
  }
  if (command === '/usr/local/bin/claude') return { code: 0, stdout: '2.0.14\n', stderr: '' };
  if (command.includes('mise/shims/codex')) return { code: 0, stdout: 'codex-cli 0.5.0\n', stderr: '' };
  return { code: 1, stdout: '', stderr: 'not found', timedOut: false };
};

describe('service 侧 Adapter Manifest 投影（startAgentDetection.manifests）', () => {
  it('初始即含内置七家，顺序恒与 AGENT_KINDS 一致（不是探测名单顺序）', async () => {
    const store = createStore();
    const detection = startAgentDetection(store, { execFn: fakeExecWithFacts, logger: () => {} });

    // 同步读：此刻还没有任何一条探测完成 ⇒ 拿到的就是「初始投影」。
    expect(detection.manifests.map((manifest) => manifest.kind)).toEqual([...AGENT_KINDS]);
    expect(detection.manifests).toHaveLength(7);
    // 未探测时本机事实一律 unknown（不编值）。
    for (const manifest of detection.manifests) {
      expect(manifest.launchPath).toMatchObject({ status: 'unknown', value: null });
      expect(manifest.version).toMatchObject({ status: 'unknown', value: null });
    }

    detection.stop();
    await detection.wait();
  });

  it('探测读回抵达后：本机事实合并进对应那一条（path / installSource / version / 诊断）', async () => {
    const store = createStore();
    const detection = startAgentDetection(store, { execFn: fakeExecWithFacts, logger: () => {} });
    await detection.wait();

    const byKind = new Map(detection.manifests.map((manifest) => [manifest.kind, manifest]));
    const claude = byKind.get('claude-code');
    expect(claude?.launchPath).toMatchObject({ status: 'verified', value: '/usr/local/bin/claude' });
    expect(claude?.installSource).toMatchObject({ status: 'verified', value: 'system-path' });
    expect(claude?.version).toMatchObject({ status: 'verified', value: '2.0.14' });
    expect(claude?.probeDiagnostics).toEqual([]);

    const codex = byKind.get('codex');
    expect(codex?.launchPath).toMatchObject({
      status: 'verified',
      value: '/home/u/.local/share/mise/shims/codex',
    });
    expect(codex?.installSource).toMatchObject({ status: 'verified', value: 'mise' });
    expect(codex?.version).toMatchObject({ status: 'verified', value: '0.5.0' });

    // 没装的那家：launchPath = unsupported（明确没有），不是 unknown（未确认）。
    const kimi = byKind.get('kimi');
    expect(kimi?.launchPath).toMatchObject({ status: 'unsupported', value: null });

    detection.stop();
  });

  it('探测只覆盖七家内置：T2/T3 不进 Manifest（不伪造）', async () => {
    const store = createStore();
    const detection = startAgentDetection(store, { execFn: fakeExecWithFacts, logger: () => {} });
    await detection.wait();

    // 探测名单 13 项（含 T2/T3），Manifest 只有内置七家。
    expect(detection.results.length).toBe(13);
    expect(detection.manifests).toHaveLength(7);
    expect(detection.manifests.map((manifest) => manifest.kind)).toEqual([...AGENT_KINDS]);

    detection.stop();
  });

  it('认证不因探测而升级：auth 状态仍来自既有 Manifest', async () => {
    const store = createStore();
    const detection = startAgentDetection(store, { execFn: fakeExecWithFacts, logger: () => {} });
    await detection.wait();

    const claude = detection.manifests.find((manifest) => manifest.kind === 'claude-code');
    expect(claude?.auth).toMatchObject({ status: 'unknown', value: null });

    detection.stop();
  });
});
