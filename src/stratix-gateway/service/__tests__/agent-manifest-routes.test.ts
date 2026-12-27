/**
 * 文件职责：Adapter Manifest 只读 HTTP 投影（service/agent-manifest-routes.ts）的单测 ——
 *   验「角色屏 Agent 能力表」这条链的**服务侧**：真实探测接缝 → Manifest 投影 → HTTP 读出。
 * 输入：真 express（随机端口）+ 真 HTTP 请求 + 真 startAgentDetection（注入假 execFn）。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 手写 Manifest fixture 喂路由 —— 那样测的是「fixture 自己」，不是真实接缝；
 *      这里的 Manifest 一律由「探测 → 读回 → withProbeFacts」产生；
 *   2. 真调外部 CLI —— 探测是慢操作且依赖本机环境，测试必须自足（假 execFn）；
 *   3. 只测路由形状不回探测事实 —— 路径 / 安装来源 / 版本 / 诊断的合并才是本单的主戏。
 */

import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

import type { ExecOutcome } from '../../../app/services/agent-detector';
import { createStore } from '../../../core/store';
import { AGENT_KINDS } from '../../../core/types';

import { startAgentDetection } from '../agent-detection';
import { createAgentManifestRoutes } from '../agent-manifest-routes';
import { bootStratixService } from '../boot';

/** 假 execFn：两步探测分别应答（which → 版本命令）。 */
const fakeExec = async (command: string, args: readonly string[]): Promise<ExecOutcome> => {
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

/** Manifest 的 HTTP 投影形状（只取本单关心的字段；其余由既有合同保证）。 */
interface ManifestWire {
  readonly kind: string;
  readonly binary: string;
  readonly launchPath: { readonly status: string; readonly value: string | null };
  readonly installSource: { readonly status: string; readonly value: string | null };
  readonly version: { readonly status: string; readonly value: string | null };
  readonly auth: { readonly status: string; readonly value: string | null };
  readonly probeDiagnostics: readonly string[];
  readonly capabilities: Record<string, { readonly status: string }>;
}

/** 起一个真 HTTP 服务（随机端口）并返回它的基址。 */
async function listen(router: express.Router): Promise<{ server: Server; baseUrl: string }> {
  const app = express();
  app.use(express.json());
  app.use('/api/agents', router);
  const server = await new Promise<Server>((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const address = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${address.port}/api/agents/manifests` };
}

/** 读一次投影。 */
async function fetchManifests(baseUrl: string): Promise<{ status: number; body: any }> {
  const response = await fetch(baseUrl);
  return { status: response.status, body: await response.json() };
}

/** 轮询直到条件成立（探测是后台跑的，断言不能靠 sleep 猜）。 */
async function waitUntil(
  predicate: () => boolean,
  timeoutMs = 4000
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

describe('Adapter Manifest 只读 HTTP 投影（GET /api/agents/manifests）', () => {
  let server: Server;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      server = undefined as unknown as Server;
    }
  });

  it('真实探测接缝 → 七家稳定形状 + 本机事实合并（path / installSource / version）', async () => {
    const store = createStore();
    const detection = startAgentDetection(store, { execFn: fakeExec, logger: () => {} });
    await detection.wait();

    const listener = await listen(createAgentManifestRoutes(detection));
    server = listener.server;

    const { status, body } = await fetchManifests(listener.baseUrl);
    expect(status).toBe(200);
    expect(Array.isArray(body.manifests)).toBe(true);

    const manifests = body.manifests as ManifestWire[];
    // 七家、顺序恒与 AGENT_KINDS 一致（两次读到的顺序必须一样）。
    expect(manifests.map((manifest) => manifest.kind)).toEqual([...AGENT_KINDS]);
    expect(manifests).toHaveLength(7);

    const byKind = new Map(manifests.map((manifest) => [manifest.kind, manifest]));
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

    // 没装的那家：unsupported（明确没有），不是 unknown（未确认）。
    expect(byKind.get('kimi')?.launchPath).toMatchObject({ status: 'unsupported', value: null });
    // 诊断也合并进来了（干净成功才是空数组；这里 which 失败 ⇒ 有一条有界脱敏诊断）。
    expect(byKind.get('kimi')?.probeDiagnostics.length).toBeGreaterThan(0);
    for (const line of byKind.get('kimi')?.probeDiagnostics ?? []) {
      expect(line.length).toBeLessThanOrEqual(161); // MAX_PROBE_DIAGNOSTIC_LEN + 省略号
    }

    // 认证不因 HTTP 投影而升级：auth 仍 unknown（探测器不探认证）。
    expect(claude?.auth).toMatchObject({ status: 'unknown', value: null });

    // 七家同形：能力组十二个字段都在，证据状态取自既有词表。
    //   八个原字段 + 探针四字段（R1 task_1798344639199_1 起）—— 键集与 app 侧
    //   cli-transport-manifest.test.ts「七家形状键集完全一致」是同一份；逐维度语义由
    //   cli-transport-compat-contract-p0.test.ts「探针三维度守卫」钉住，这里只钉 HTTP 投影不漂移。
    for (const manifest of manifests) {
      expect(Object.keys(manifest.capabilities).sort()).toEqual([
        'canCommit',
        'canProbe', // 探针三维度·可探针（T4 判据）：非产出证据的探活信号是否存在。
        'canReadSession', // 探针三维度·会话可读（T2 判据）：读口能否读出并解析会话尾部事件。
        'canSteer', // 探针三维度·活体旁支提问（T3 判据）：执行体存储面有没有注入口。
        'deliveryMode',
        'drivability',
        'finalStructuredOutput',
        'machineEvents',
        'model',
        'session',
        'sessionTail', // 会话读口（T1 判据，带值字段）：读哪个路径 + 按哪种格式读；未实测家 value=null + unknown。
        'vision',
      ]);
    }

    // 稳定性：再读一次，顺序与内容一致（同一份事实，不许每次读漂移）。
    const again = await fetchManifests(listener.baseUrl);
    expect(again.status).toBe(200);
    expect((again.body.manifests as ManifestWire[]).map((manifest) => manifest.kind)).toEqual([
      ...AGENT_KINDS,
    ]);

    detection.stop();
  });

  it('逐条更新：第一家探到的事实先落位，后面那家还在探测中（不是整轮结束才回填）', async () => {
    let releaseCodex: () => void = () => { /* 占位 */ };
    const codexGate = new Promise<void>((resolve) => {
      releaseCodex = resolve;
    });
    const gatedExec = async (command: string, args: readonly string[]): Promise<ExecOutcome> => {
      if (command === 'which' && args[0] === 'codex') await codexGate;
      return fakeExec(command, args);
    };

    const store = createStore();
    const detection = startAgentDetection(store, { execFn: gatedExec, logger: () => {} });
    const listener = await listen(createAgentManifestRoutes(detection));
    server = listener.server;

    // 第一家（claude-code）探完 → 它的 launchPath 已 verified；第二家（codex）还卡着。
    const claudeUpdated = await waitUntil(() => {
      const manifests = detection.manifests;
      const claude = manifests.find((manifest) => manifest.kind === 'claude-code');
      return claude?.launchPath.status === 'verified';
    });
    expect(claudeUpdated).toBe(true);

    const midway = await fetchManifests(listener.baseUrl);
    expect(midway.status).toBe(200);
    const midwayByKind = new Map(
      (midway.body.manifests as ManifestWire[]).map((manifest) => [manifest.kind, manifest])
    );
    expect(midwayByKind.get('claude-code')?.launchPath).toMatchObject({
      status: 'verified',
      value: '/usr/local/bin/claude',
    });
    // codex 还没探到 ⇒ 仍是初始的 unknown（没编值），证明是**逐条**更新。
    expect(midwayByKind.get('codex')?.launchPath).toMatchObject({ status: 'unknown', value: null });

    releaseCodex();
    await detection.wait();

    const settled = await fetchManifests(listener.baseUrl);
    const settledByKind = new Map(
      (settled.body.manifests as ManifestWire[]).map((manifest) => [manifest.kind, manifest])
    );
    expect(settledByKind.get('codex')?.launchPath).toMatchObject({
      status: 'verified',
      value: '/home/u/.local/share/mise/shims/codex',
    });

    detection.stop();
  });

  it('探测未启用：503 + 结构化 unavailable（不返回空数组冒充已探测）', async () => {
    const booted = bootStratixService({ store: createStore(), detectAgents: false });
    expect(booted.detection).toBeNull();

    const listener = await listen(createAgentManifestRoutes(booted.detection));
    server = listener.server;

    const { status, body } = await fetchManifests(listener.baseUrl);
    expect(status).toBe(503);
    expect(body.error).toBe('agent_detection_unavailable');
    expect(body.reason).toBe('detection_not_started');
    expect(body.manifests).toBeNull();
    expect(Array.isArray(body.manifests)).toBe(false);

    booted.stop();
  });
});
