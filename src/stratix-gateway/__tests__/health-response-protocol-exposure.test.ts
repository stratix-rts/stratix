/**
 * 文件职责：/api/health 响应体解析器的**协议版本暴露面**守卫（@since task_1798255923638_19）。
 *
 * 背景：`scripts/design/compat-matrix-check.mjs` 的守卫 ④ 要确认「协议版本的唯一暴露点是
 * initialize 回执」—— 即 /api/health 的响应体里**不能**出现协议版本字段。它靠静态解析
 * health-routes.ts 的响应体来判。
 *
 * why 有这个用例：health-routes.ts 早期是 `res.json({ ... })` 内联字面量，后来改成
 * 「构造处一次成型 payload、再 `res.json(payload)`」的变量投影形态。只认内联字面量的解析器
 * 会在改形态后**恒解析不到** ⇒ 门禁把「解析不到」当事实不符报红（假红），
 * 同时把真正的协议版本泄露一起盖住（守卫静默失效）。本用例把解析器的两种形态都钉住，
 * 并确认**门禁没有因为这次兼容而被放宽**：响应体里真出现 protocol 字段时仍要被抓到。
 *
 * 输入：checker 源码里的解析函数（原样抽取，不复制实现 ⇒ 测的是本体不是副本）
 *      + 若干合成响应体源码。
 * 输出：断言失败即红。
 * 禁止事项：
 *   1. 不真起 gateway、不真发 HTTP —— 这是静态解析层的守卫；
 *   2. 不改 health-routes.ts —— 路由运行时行为不在本用例的职责面内。
 */

import * as fs from 'fs';
import * as path from 'path';

const CHECKER_PATH = path.resolve(__dirname, '../../../scripts/design/compat-matrix-check.mjs');
const HEALTH_ROUTES_PATH = path.resolve(__dirname, '../service/health-routes.ts');

/** 从 checker 源码里原样抽出一个顶层函数（顶层函数都以 `\n}\n` 收尾）。 */
function extractFunction(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) {
    throw new Error(`checker 源码里找不到函数 ${name} —— 解析器改名/搬家了？本用例需同步`);
  }
  const end = source.indexOf('\n}\n', start);
  if (end < 0) {
    throw new Error(`checker 源码里函数 ${name} 的结尾找不到 —— 本用例需同步`);
  }
  return source.slice(start, end + 3);
}

type JsonResponseBody = { body: string; extraKeys: string[] } | null;

const checkerSrc = fs.readFileSync(CHECKER_PATH, 'utf8');
const factory = new Function(
  [
    extractFunction(checkerSrc, 'braceBodyAfter'),
    extractFunction(checkerSrc, 'braceBodyAt'),
    extractFunction(checkerSrc, 'resolveJsonResponseBody'),
    'return { resolveJsonResponseBody };',
  ].join('\n'),
) as () => { resolveJsonResponseBody: (src: string) => JsonResponseBody };

const { resolveJsonResponseBody } = factory();

/** 合成一段 /api/health 路由源码。 */
function healthRoute(body: string): string {
  return `router.get('/api/health', (_req, res) => {\n${body}\n  });\n`;
}

describe('/api/health 响应体解析器（compat-matrix 守卫 ④ 的底座）', () => {
  it('真实 health-routes.ts 的响应体解析得出来（变量投影形态）', () => {
    const resolved = resolveJsonResponseBody(fs.readFileSync(HEALTH_ROUTES_PATH, 'utf8'));
    expect(resolved).not.toBeNull();
    expect(resolved?.body).toMatch(/status:\s*'ok'/);
    // payload.adapters = ... 是字面量之外补挂的键 —— 也是响应体的一部分。
    expect(resolved?.extraKeys).toContain('adapters');
    expect(resolved?.body).not.toMatch(/protocol/i);
  });

  it('两种响应体写法都解析得出来：内联字面量 + 变量投影', () => {
    const inline = resolveJsonResponseBody(
      healthRoute("    res.status(200).json({\n      status: 'ok',\n    });"),
    );
    expect(inline?.body).toMatch(/status:\s*'ok'/);

    const projected = resolveJsonResponseBody(
      healthRoute(
        [
          '    const payload: Record<string, unknown> = {',
          "      status: 'ok',",
          '    };',
          '    res.status(200).json(payload);',
        ].join('\n'),
      ),
    );
    expect(projected?.body).toMatch(/status:\s*'ok'/);
  });

  it('门禁没被放宽：两种写法里出现 protocol 字段都要被抓到', () => {
    const inline = resolveJsonResponseBody(
      healthRoute(
        [
          '    res.status(200).json({',
          "      status: 'ok',",
          "      protocolVersion: '2024-11-05',",
          '    });',
        ].join('\n'),
      ),
    );
    expect(inline).not.toBeNull();
    expect(`${inline?.body}\n${inline?.extraKeys.join('\n')}`).toMatch(/protocol/i);

    const projected = resolveJsonResponseBody(
      healthRoute(
        [
          '    const payload: Record<string, unknown> = {',
          "      status: 'ok',",
          '      protocolVersion: MCP_PROTOCOL_VERSION,',
          '    };',
          '    res.status(200).json(payload);',
        ].join('\n'),
      ),
    );
    expect(projected).not.toBeNull();
    expect(`${projected?.body}\n${projected?.extraKeys.join('\n')}`).toMatch(/protocol/i);
  });

  it('字面量之外补挂的 protocol 键也要被抓到', () => {
    const resolved = resolveJsonResponseBody(
      healthRoute(
        [
          '    const payload: Record<string, unknown> = {',
          "      status: 'ok',",
          '    };',
          '    payload.protocolVersion = MCP_PROTOCOL_VERSION;',
          '    res.status(200).json(payload);',
        ].join('\n'),
      ),
    );
    expect(resolved?.extraKeys).toContain('protocolVersion');
    expect(`${resolved?.body}\n${resolved?.extraKeys.join('\n')}`).toMatch(/protocol/i);
  });

  it('解析不出来时返回 null（门禁按「解析不到」报红，不静默放过）', () => {
    expect(resolveJsonResponseBody('// 根本没有 .json( 调用\n')).toBeNull();
    expect(resolveJsonResponseBody("router.get('/api/health', () => {});\n")).toBeNull();
  });
});
