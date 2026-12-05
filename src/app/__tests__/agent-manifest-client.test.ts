/**
 * 文件职责：Agent 能力清单 HTTP 客户端（app/services/agent-manifest-client.ts）的单测 ——
 *   验「角色屏能力表」这条链的**客户端侧**：形状校验 + 失败口径。
 *
 * 输入：假 fetch（真 Response 形状的最小替身）+ 服务侧真实载荷形状。
 * 输出：断言失败即红。
 *
 * 禁止事项：
 *   1. 手写「期望的能力事实」当断言基准 —— 这里断言的是**形状与失败口径**，
 *      能力事实的真相在 service 侧的 manifest 合同里（另由 cli-transport-manifest.test.ts 守着）；
 *   2. 真发 HTTP —— 客户端的 IO 面就是那一个 fetch 替身，真链路由父会话在真机验。
 */

import {
  AGENT_MANIFESTS_API_PATH,
  createAgentManifestClient,
} from '../services/agent-manifest-client';

/** 服务侧载荷的最小合法条目（字段名与 AgentManifest 对齐）。 */
function validManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'claude-code',
    binary: 'claude',
    outputMode: 'streamJson',
    launchPath: { status: 'verified', value: '/usr/local/bin/claude' },
    installSource: { status: 'verified', value: 'system-path' },
    version: { status: 'verified', value: '2.1.337' },
    auth: { status: 'unknown', value: null, note: '现有探测器不执行认证探测' },
    probeDiagnostics: [],
    capabilities: {
      drivability: { status: 'verified', note: '实测可指挥', evidence: ['a.jsonl'] },
      machineEvents: { status: 'verified' },
      finalStructuredOutput: { status: 'verified' },
      session: { status: 'verified' },
      vision: { status: 'unknown', note: '未探测' },
      model: { status: 'verified' },
    },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function brokenJsonResponse(status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      throw new Error('Unexpected token < in JSON');
    },
  } as unknown as Response;
}

describe('Agent 能力清单 HTTP 客户端', () => {
  test('200：取回清单并投影成只读形状（值 + 证据状态 + 口径说明都带过来）', async () => {
    const calls: string[] = [];
    const client = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787/',
      fetchImpl: async (input) => {
        calls.push(input);
        return jsonResponse({ manifests: [validManifest()] });
      },
    });

    const manifests = await client.list();
    expect(calls).toEqual([`http://127.0.0.1:8787${AGENT_MANIFESTS_API_PATH}`]);
    expect(manifests).toHaveLength(1);
    const first = manifests[0];
    expect(first?.kind).toBe('claude-code');
    expect(first?.binary).toBe('claude');
    expect(first?.outputMode).toBe('streamJson');
    expect(first?.version).toMatchObject({ status: 'verified', value: '2.1.337' });
    expect(first?.capabilities.drivability.status).toBe('verified');
    expect(first?.capabilities.drivability.note).toBe('实测可指挥');
    expect(first?.capabilities.drivability.evidence).toEqual(['a.jsonl']);
    expect(first?.capabilities.vision.status).toBe('unknown');
  });

  test('503（探测未启用）：抛错并带服务侧真实原因 —— 不降级成空数组', async () => {
    const client = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: async () =>
        jsonResponse(
          {
            error: 'agent_detection_unavailable',
            reason: 'detection_not_started',
            message: '本进程未启用本地 CLI agent 探测（detectAgents=false）—— 没有可投影的探测事实。',
            manifests: null,
          },
          503
        ),
    });

    await expect(client.list()).rejects.toThrow(/detectAgents=false/);
    // 失败必须以 Error 抛出（屏据此显示「读取失败 + 重试」），绝不能 resolve 成空数组。
    await expect(client.list().catch((error: unknown) => error)).resolves.toBeInstanceOf(Error);
  });

  test('信封形状（data.manifests）也认 —— 同一份清单换个外壳不炸', async () => {
    const client = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: async () => jsonResponse({ success: true, data: { manifests: [validManifest()] } }),
    });
    const manifests = await client.list();
    expect(manifests).toHaveLength(1);
  });

  test('形状不合法：条目缺能力组 / 状态不在词表 ⇒ 抛错（不宽容补默认值）', async () => {
    const broken = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: async () => jsonResponse({ manifests: [{ kind: 'claude-code' }] }),
    });
    await expect(broken.list()).rejects.toThrow(/manifests\[0\]/);

    const badStatus = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: async () =>
        jsonResponse({
          manifests: [
            validManifest({
              capabilities: {
                ...(validManifest().capabilities as Record<string, unknown>),
                vision: { status: 'probably-fine' },
              },
            }),
          ],
        }),
    });
    await expect(badStatus.list()).rejects.toThrow(/证据状态不合法/);
  });

  test('响应里没有 manifests 数组 ⇒ 抛错（不当作「测了但为空」）', async () => {
    const client = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: async () => jsonResponse({ ok: true }),
    });
    await expect(client.list()).rejects.toThrow(/没有 manifests 数组/);
  });

  test('网络失败 / 响应不是 JSON ⇒ 抛错并说明原因', async () => {
    const offline = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    });
    await expect(offline.list()).rejects.toThrow(/ECONNREFUSED/);

    const notJson = createAgentManifestClient({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: async () => brokenJsonResponse(),
    });
    await expect(notJson.list()).rejects.toThrow(/响应不是 JSON/);
  });
});
