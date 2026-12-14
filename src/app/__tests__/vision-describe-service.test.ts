/**
 * 文件职责：视觉理解只读服务（app/services/vision-describe-service.ts）的单测 ——
 *   白名单闸、凭据口径、网关失败分类、回包翻译。
 * 输入：**注入的假 fetch 与假 fs** —— 本文件不真打网关、不读真盘。
 * 输出：jest 断言。
 * 禁止事项：
 *   1. 不真打 new-api —— 网关往返留给 reports/ 里的真机实验报告，单测里一律假 fetch；
 *   2. 不在测试里出现真凭据 —— 假 key 一律写成明显的占位串。
 */

import {
  createVisionDescribeService,
  detectImageMimeType,
  resolveVisionConfig,
  resolveVisionImage,
  VisionPathError,
  type VisionFs,
} from '../services/vision-describe-service';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function pngBytes(size = 32): Uint8Array {
  const bytes = new Uint8Array(size);
  PNG_MAGIC.forEach((byte, index) => {
    bytes[index] = byte;
  });
  return bytes;
}

interface FakeFile {
  readonly bytes: Uint8Array;
  /** 软链接指向（相对该文件自身的路径解析）。 */
  readonly linkTo?: string;
}

/** 假 fs：一张绝对路径 → 内容的表；软链接单独一张表。 */
function fakeFs(files: Record<string, FakeFile>): VisionFs {
  const normalize = (p: string): string => (p.endsWith('/') ? p.slice(0, -1) : p);
  const resolveLink = (p: string, depth = 0): string => {
    if (depth > 5) throw new Error('too many links');
    const entry = files[normalize(p)];
    if (!entry?.linkTo) return normalize(p);
    const target = entry.linkTo.startsWith('/')
      ? entry.linkTo
      : normalize(p).slice(0, normalize(p).lastIndexOf('/')) + '/' + entry.linkTo;
    return resolveLink(target, depth + 1);
  };
  return {
    realpathSync: (target: string) => {
      const resolved = resolveLink(target);
      if (!files[resolved]) throw new Error(`ENOENT: ${target}`);
      return resolved;
    },
    existsSync: (target: string) => Boolean(files[resolveLink(target)]),
    statSync: (target: string) => {
      const resolved = resolveLink(target);
      const entry = files[resolved];
      if (!entry) throw new Error(`ENOENT: ${target}`);
      return { size: entry.bytes.byteLength, isFile: () => true };
    },
    readFileSync: (target: string) => {
      const resolved = resolveLink(target);
      const entry = files[resolved];
      if (!entry) throw new Error(`ENOENT: ${target}`);
      return entry.bytes;
    },
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

describe('视觉服务：配置解析（凭据从 env / key 文件读，缺任一都不猜）', () => {
  it('env 给了 key ⇒ 用 env 那份，来源标 env', () => {
    const config = resolveVisionConfig({ SX_VISION_LLM_KEY: '  placeholder-key  ' });
    expect(config.apiKey).toBe('placeholder-key');
    expect(config.keySource).toBe('env');
  });

  it('env 没给 key、key 文件有内容 ⇒ 用文件那份，来源标 file', () => {
    const fsImpl = fakeFs({ '/home/u/.openclaw/newapi-key': { bytes: new TextEncoder().encode('file-key\n') } });
    const config = resolveVisionConfig({}, { fsImpl, homeDir: '/home/u' });
    expect(config.apiKey).toBe('file-key');
    expect(config.keySource).toBe('file');
  });

  it('两处都没有 ⇒ apiKey 为 null（不是空串），来源标 none', () => {
    const fsImpl = fakeFs({});
    const config = resolveVisionConfig({}, { fsImpl, homeDir: '/home/u' });
    expect(config.apiKey).toBeNull();
    expect(config.keySource).toBe('none');
  });

  it('端点与模型有缺省值（可被 env 覆盖）', () => {
    const fsImpl = fakeFs({});
    const fallback = resolveVisionConfig({}, { fsImpl, homeDir: '/home/u' });
    expect(fallback.baseUrl).toBe('http://127.0.0.1:3000/v1');
    expect(fallback.model).toBe('glm-5.4');
    const overridden = resolveVisionConfig(
      { SX_VISION_LLM_URL: 'http://127.0.0.1:3999/v1', SX_VISION_LLM_MODEL: 'glm-5.3-flash' },
      { fsImpl, homeDir: '/home/u' },
    );
    expect(overridden.baseUrl).toBe('http://127.0.0.1:3999/v1');
    expect(overridden.model).toBe('glm-5.3-flash');
  });
});

describe('视觉服务：图片路径白名单（不许任意读盘）', () => {
  const repoRoot = '/repo';
  const allowedRoots = ['/repo/reports'];

  it('白名单内的图片 ⇒ 解析出相对路径 / 字节 / MIME', () => {
    const fsImpl = fakeFs({
      '/repo/reports': { bytes: new Uint8Array(0) },
      '/repo/reports/a.png': { bytes: pngBytes(64) },
    });
    const ref = resolveVisionImage('reports/a.png', { repoRoot, allowedRoots, fsImpl });
    expect(ref.repoRelativePath).toBe('reports/a.png');
    expect(ref.bytes).toBe(64);
    expect(ref.mimeType).toBe('image/png');
  });

  it('白名单外的绝对路径 ⇒ path_not_allowed', () => {
    const fsImpl = fakeFs({ '/etc/passwd': { bytes: new TextEncoder().encode('root:x:0:0') } });
    expect(() => resolveVisionImage('/etc/passwd', { repoRoot, allowedRoots, fsImpl })).toThrow(VisionPathError);
    try {
      resolveVisionImage('/etc/passwd', { repoRoot, allowedRoots, fsImpl });
    } catch (error) {
      expect((error as VisionPathError).reason).toBe('path_not_allowed');
    }
  });

  it('`..` 逃逸 ⇒ path_not_allowed（resolve 之后再比）', () => {
    const fsImpl = fakeFs({
      '/repo/reports': { bytes: new Uint8Array(0) },
      '/etc/passwd': { bytes: new TextEncoder().encode('root:x:0:0') },
    });
    expect(() => resolveVisionImage('reports/../../etc/passwd', { repoRoot, allowedRoots, fsImpl })).toThrow(
      VisionPathError,
    );
  });

  it('软链接指向白名单外 ⇒ path_not_allowed（realpath 之后才比）', () => {
    const fsImpl = fakeFs({
      '/repo/reports': { bytes: new Uint8Array(0) },
      '/repo/reports/evil.png': { bytes: new Uint8Array(0), linkTo: '/etc/passwd' },
      '/etc/passwd': { bytes: new TextEncoder().encode('root:x:0:0') },
    });
    try {
      resolveVisionImage('reports/evil.png', { repoRoot, allowedRoots, fsImpl });
      throw new Error('应当被拒');
    } catch (error) {
      expect((error as VisionPathError).reason).toBe('path_not_allowed');
    }
  });

  it('同前缀目录不算在白名单里（/repo/reports-evil 不算 /repo/reports）', () => {
    const fsImpl = fakeFs({
      '/repo/reports': { bytes: new Uint8Array(0) },
      '/repo/reports-evil/a.png': { bytes: pngBytes() },
    });
    try {
      resolveVisionImage('/repo/reports-evil/a.png', { repoRoot, allowedRoots, fsImpl });
      throw new Error('应当被拒');
    } catch (error) {
      expect((error as VisionPathError).reason).toBe('path_not_allowed');
    }
  });

  it('魔数不是图片 ⇒ not_an_image（不信扩展名）', () => {
    const fsImpl = fakeFs({
      '/repo/reports': { bytes: new Uint8Array(0) },
      '/repo/reports/fake.png': { bytes: new TextEncoder().encode('not an image at all') },
    });
    try {
      resolveVisionImage('reports/fake.png', { repoRoot, allowedRoots, fsImpl });
      throw new Error('应当被拒');
    } catch (error) {
      expect((error as VisionPathError).reason).toBe('not_an_image');
    }
  });

  it('超过字节上限 ⇒ image_too_large', () => {
    const fsImpl = fakeFs({
      '/repo/reports': { bytes: new Uint8Array(0) },
      '/repo/reports/big.png': { bytes: pngBytes(2048) },
    });
    try {
      resolveVisionImage('reports/big.png', { repoRoot, allowedRoots, fsImpl, maxBytes: 1024 });
      throw new Error('应当被拒');
    } catch (error) {
      expect((error as VisionPathError).reason).toBe('image_too_large');
    }
  });

  it('文件不存在 ⇒ file_not_found', () => {
    const fsImpl = fakeFs({ '/repo/reports': { bytes: new Uint8Array(0) } });
    try {
      resolveVisionImage('reports/nope.png', { repoRoot, allowedRoots, fsImpl });
      throw new Error('应当被拒');
    } catch (error) {
      expect((error as VisionPathError).reason).toBe('file_not_found');
    }
  });
});

describe('视觉服务：MIME 魔数判定', () => {
  it('png / jpeg / gif / webp 各认各的，别的判不出来', () => {
    expect(detectImageMimeType(new Uint8Array(PNG_MAGIC))).toBe('image/png');
    expect(detectImageMimeType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]))).toBe('image/jpeg');
    expect(detectImageMimeType(new TextEncoder().encode('GIF89a....'))).toBe('image/gif');
    expect(
      detectImageMimeType(
        new TextEncoder().encode('RIFF____WEBPVP8 '),
      ),
    ).toBe('image/webp');
    expect(detectImageMimeType(new TextEncoder().encode('plain text file'))).toBeNull();
  });
});

describe('视觉服务：调用与失败分类', () => {
  const repoRoot = '/repo';
  const fsImpl = fakeFs({
    '/repo/reports': { bytes: new Uint8Array(0) },
    '/repo/reports/a.png': { bytes: pngBytes(64) },
  });
  const allowedRoots = ['/repo/reports'];

  const serviceWith = (
    fetchImpl: (input: string, init?: RequestInit) => Promise<Response>,
    overrides: Record<string, unknown> = {}
  ) =>
    createVisionDescribeService({
      apiKey: 'placeholder-key',
      baseUrl: 'http://127.0.0.1:3000/v1',
      model: 'glm-5.4',
      fetchImpl,
      fsImpl,
      repoRoot,
      allowedRoots,
      env: {},
      ...overrides,
    });

  it('成功回包 ⇒ 描述文本 + 网关回显的模型名 + 来源标注', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const service = serviceWith(async (url, init) => {
      calls.push({ url, init });
      return jsonResponse({
        model: 'glm-5.4',
        choices: [{ message: { content: '  画面里有 2 个单位。  ' } }],
        usage: { prompt_tokens: 4804, completion_tokens: 94, total_tokens: 4898 },
      });
    });
    const outcome = await service.describe({ imagePath: 'reports/a.png', question: '画面里有几个单位？' });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.data.description).toBe('画面里有 2 个单位。');
    expect(outcome.data.model).toBe('glm-5.4');
    expect(outcome.data.source).toBe('new-api');
    expect(outcome.data.endpoint).toBe('http://127.0.0.1:3000/v1/chat/completions');
    expect(outcome.data.image).toEqual({ path: 'reports/a.png', bytes: 64, mime_type: 'image/png' });
    expect(outcome.data.usage?.total_tokens).toBe(4898);

    // 请求体：带图（data URI）+ 固定前缀；Authorization 用的是注入的假 key。
    expect(calls).toHaveLength(1);
    const init = calls[0]?.init ?? {};
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer placeholder-key');
    const body = JSON.parse(String(init.body)) as {
      model: string;
      messages: Array<{ role: string; content: unknown }>;
    };
    expect(body.model).toBe('glm-5.4');
    const userContent = body.messages[body.messages.length - 1]?.content as Array<{
      type: string;
      text?: string;
      image_url?: { url: string };
    }>;
    expect(userContent.find((part) => part.type === 'image_url')?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true);
    expect(userContent.find((part) => part.type === 'text')?.text).toBe('画面里有几个单位？');
  });

  it('没有凭据 ⇒ no_credentials（不可重试），**不发请求**', async () => {
    let called = false;
    const service = createVisionDescribeService({
      apiKey: '',
      env: {},
      fsImpl,
      repoRoot,
      allowedRoots,
      fetchImpl: async () => {
        called = true;
        return jsonResponse({});
      },
    });
    // apiKey 显式给空串 ⇒ 走 env/key 文件那条路，而那两处都没有 ⇒ 无凭据。
    const outcome = await service.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.reason).toBe('no_credentials');
    expect(outcome.error.retryable).toBe(false);
    expect(called).toBe(false);
  });

  it('网关连不上 ⇒ gateway_unreachable（可重试）', async () => {
    const service = serviceWith(async () => {
      throw new Error('ECONNREFUSED 127.0.0.1:3000');
    });
    const outcome = await service.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.reason).toBe('gateway_unreachable');
    expect(outcome.error.retryable).toBe(true);
  });

  it('上游 500 ⇒ upstream_error（可重试）；上游 401 ⇒ upstream_error（不可重试）', async () => {
    const failing = serviceWith(async () => jsonResponse({ error: 'boom' }, 500));
    const server = await failing.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(server.ok).toBe(false);
    if (!server.ok) {
      expect(server.error.reason).toBe('upstream_error');
      expect(server.error.retryable).toBe(true);
    }

    const unauthorized = serviceWith(async () => jsonResponse({ error: 'bad key' }, 401));
    const denied = await unauthorized.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.reason).toBe('upstream_error');
      expect(denied.error.retryable).toBe(false);
    }
  });

  it('回包里没有描述文本 ⇒ bad_response', async () => {
    const service = serviceWith(async () => jsonResponse({ choices: [{ message: {} }] }));
    const outcome = await service.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.reason).toBe('bad_response');
  });

  it('超时 ⇒ gateway_unreachable（可重试，不重发）', async () => {
    let calls = 0;
    const service = serviceWith(
      async (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          calls += 1;
          init?.signal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        }),
      { timeoutMs: 20 },
    );
    const outcome = await service.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.reason).toBe('gateway_unreachable');
      expect(outcome.error.message).toContain('超时');
    }
    expect(calls).toBe(1);
  });

  it('路径越界 ⇒ 抛 VisionPathError（工具层再翻成 invalid_arguments）', async () => {
    const service = serviceWith(async () => jsonResponse({}));
    await expect(
      service.describe({ imagePath: '/etc/passwd', question: 'q' }),
    ).rejects.toBeInstanceOf(VisionPathError);
  });
});

describe('视觉服务：推理型模型把预算吃光（2026-12-14 真机踩到）', () => {
  const repoRoot = '/repo';
  const fsImpl = fakeFs({
    '/repo/reports': { bytes: new Uint8Array(0) },
    '/repo/reports/a.png': { bytes: pngBytes(64) },
  });

  it('content 空串 + finish_reason=length ⇒ bad_response，但话术说清是「预算不够」不是「回包坏了」', async () => {
    const service = createVisionDescribeService({
      apiKey: 'placeholder-key',
      baseUrl: 'http://127.0.0.1:3000/v1',
      model: 'glm-5.3-flash',
      fetchImpl: async () =>
        jsonResponse({
          model: 'glm-5.3-flash',
          choices: [{ finish_reason: 'length', message: { content: '', reasoning_content: '…' } }],
        }),
      fsImpl,
      repoRoot,
      allowedRoots: ['/repo/reports'],
      env: {},
    });
    const outcome = await service.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.error.reason).toBe('bad_response');
    expect(outcome.error.message).toContain('截断');
    expect(outcome.error.hint).toContain('SX_VISION_MAX_TOKENS');
  });

  it('max_tokens / timeout 可由 env 覆盖（取不到正数就回落缺省）', async () => {
    const seen: number[] = [];
    const service = createVisionDescribeService({
      apiKey: 'placeholder-key',
      fetchImpl: async (_url, init) => {
        seen.push(JSON.parse(String(init?.body)).max_tokens as number);
        return jsonResponse({ choices: [{ message: { content: 'ok' } }] });
      },
      fsImpl,
      repoRoot,
      allowedRoots: ['/repo/reports'],
      env: { SX_VISION_MAX_TOKENS: '3333', SX_VISION_TIMEOUT_MS: 'not-a-number' },
    });
    await service.describe({ imagePath: 'reports/a.png', question: 'q' });
    expect(seen).toEqual([3333]);
  });
});
