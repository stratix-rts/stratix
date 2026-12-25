/**
 * 单测：**dsh 端点配置解析结果登记（进程级快照）**（@since task_1798214428791_27）。
 *
 * 背景：2026-12-25 22:00 的 5.1 重挂把 `STRATIX_DSH_MODEL_ENDPOINT` 写成裸模型名，
 * 解析失败只在进程日志告警（然后按出厂路由运行），健康面完全看不到 —— dsh 车道
 * 带病两小时才被一次派单失败察觉。本面钉住：解析成功 / 失败都登记成进程级快照
 * （按适配器：ok / invalid + 稳定原因码），失败态不改变既有回退行为。
 *
 * 安全线：快照与 health 形态只出现 ok / invalid 与稳定原因码 —— 绝不回显
 * 密钥、环境变量值、原始 JSON、原始错误文案（哨兵串断言）。
 */

import {
  dshEndpointHealthSnapshot,
  noteDshModelEndpointParseResult,
  parseDshModelEndpoint,
  readDshModelEndpointParseRecord,
  resetDshModelEndpointParseRecordForTests,
} from '../dsh-endpoint';

/** 哨兵串：登记快照与 health 形态里不许出现它（配置串里可能混着密钥）。 */
const SENTINEL = 'sk-SENTINEL-DO-NOT-LOG';

/** 一份最小合法端点配置（JSON 串）。 */
const MINIMAL_JSON = JSON.stringify({
  provider: 'openai-gateway',
  api: 'openai-completions',
  baseURL: 'https://gateway.example/v1',
  model: 'stub-model-1',
  apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
});

// ============================================================================
// 1. 解析结果带稳定原因码（失败联合的新字段；错误文案纪律不变）
// ============================================================================

describe('parseDshModelEndpoint：失败结果带稳定原因码', () => {
  /** 跑一条失败用例：断言失败 + 文案不含哨兵 + 原因码命中期望。 */
  const expectReason = (json: string, reason: string): void => {
    const result = parseDshModelEndpoint(json);
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('不该通过');
    expect(result.reason).toBe(reason);
    expect(result.error).not.toContain(SENTINEL);
  };

  test('不是合法 JSON ⇒ invalid_json', () => {
    expectReason(`{ not json ${SENTINEL}`, 'invalid_json');
  });

  test('非 JSON 对象（数组 / 字符串 / null / 数字）⇒ not_object', () => {
    for (const json of [`["${SENTINEL}"]`, `"${SENTINEL}"`, 'null', '42']) {
      expectReason(json, 'not_object');
    }
  });

  test('未知键（手滑写了 apiKey）⇒ unknown_field，且不回显值', () => {
    expectReason(
      JSON.stringify({
        provider: 'openai-gateway',
        api: 'openai-completions',
        baseURL: 'https://gateway.example/v1',
        model: 'stub-model-1',
        apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
        apiKey: SENTINEL,
      }),
      'unknown_field'
    );
  });

  test('缺必填字段 ⇒ missing_field', () => {
    expectReason(
      JSON.stringify({ provider: 'openai-gateway', api: 'openai-completions' }),
      'missing_field'
    );
  });

  test('字段取值不合法 ⇒ invalid_field', () => {
    expectReason(
      JSON.stringify({
        provider: 'openai-gateway',
        api: 'bogus-wire',
        baseURL: 'https://gateway.example/v1',
        model: 'stub-model-1',
        apiKeyEnv: 'STRATIX_DSH_STUB_KEY',
      }),
      'invalid_field'
    );
  });

  test('裸模型名（5.1 重挂事故形态）⇒ invalid_json（裸 token 连合法 JSON 都不是，如实可判别）', () => {
    expectReason('deepseek-official:deepseek-flash', 'invalid_json');
  });
});

// ============================================================================
// 2. 登记：成功 / 失败都落快照；重复登记最后一次赢；可复位
// ============================================================================

describe('端点解析登记（进程级快照）', () => {
  beforeEach(() => {
    resetDshModelEndpointParseRecordForTests();
  });

  test('没人登记 ⇒ 读口如实返回 undefined（不编数）', () => {
    expect(readDshModelEndpointParseRecord()).toBeUndefined();
  });

  test('解析成功 ⇒ 快照 status = ok（不含原因码）', () => {
    noteDshModelEndpointParseResult(parseDshModelEndpoint(MINIMAL_JSON));
    const record = readDshModelEndpointParseRecord();
    expect(record?.status).toBe('ok');
    expect(record && 'reason' in record).toBe(false);
  });

  test('解析失败 ⇒ 快照 status = invalid + 稳定原因码', () => {
    noteDshModelEndpointParseResult(parseDshModelEndpoint(`{ 坏 ${SENTINEL}`));
    const record = readDshModelEndpointParseRecord();
    expect(record?.status).toBe('invalid');
    if (record?.status !== 'invalid') throw new Error('快照应为 invalid 态');
    expect(record.reason).toBe('invalid_json');
  });

  test('重复登记 ⇒ 最后一次赢（覆盖，不累积不无限增长）', () => {
    noteDshModelEndpointParseResult(parseDshModelEndpoint(`{ 坏 ${SENTINEL}`));
    noteDshModelEndpointParseResult(parseDshModelEndpoint(MINIMAL_JSON));
    expect(readDshModelEndpointParseRecord()?.status).toBe('ok');
  });
});

// ============================================================================
// 3. health 形态：缺席 ⇒ undefined；ok / invalid 如实呈现；零泄漏硬钉
// ============================================================================

describe('dshEndpointHealthSnapshot：health 载荷的 adapters 形态', () => {
  beforeEach(() => {
    resetDshModelEndpointParseRecordForTests();
  });

  test('无快照 ⇒ undefined（取值器据此让字段按缺席如实呈现）', () => {
    expect(dshEndpointHealthSnapshot(undefined)).toBeUndefined();
    expect(dshEndpointHealthSnapshot()).toBeUndefined();
  });

  test('ok ⇒ { dsh: { endpoint: { status: "ok" } } }，不带原因码键', () => {
    noteDshModelEndpointParseResult(parseDshModelEndpoint(MINIMAL_JSON));
    expect(dshEndpointHealthSnapshot()).toEqual({
      dsh: { endpoint: { status: 'ok' } },
    });
  });

  test('invalid ⇒ { dsh: { endpoint: { status: "invalid", reason } } }', () => {
    noteDshModelEndpointParseResult(parseDshModelEndpoint('deepseek-official:deepseek-flash'));
    expect(dshEndpointHealthSnapshot()).toEqual({
      dsh: { endpoint: { status: 'invalid', reason: 'invalid_json' } },
    });
  });

  test('零泄漏硬钉：含哨兵的非法配置 ⇒ 快照与 health 形态都不含哨兵、不含原始 JSON', () => {
    const raw = `{"provider":"openai-gateway","apiKey":"${SENTINEL}","baseURL":"https://secret-${SENTINEL}.example/v1"}`;
    noteDshModelEndpointParseResult(parseDshModelEndpoint(raw));
    const serializedRecord = JSON.stringify(readDshModelEndpointParseRecord());
    const serializedSnapshot = JSON.stringify(dshEndpointHealthSnapshot());
    expect(serializedRecord).not.toContain(SENTINEL);
    expect(serializedSnapshot).not.toContain(SENTINEL);
    expect(serializedSnapshot).not.toContain('secret-');
    expect(serializedSnapshot).not.toContain('openai-gateway');
  });
});
