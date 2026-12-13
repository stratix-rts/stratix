/**
 * 「需要你」收件箱读口（app/main/needs-you-port.ts，S3b-2 · task_1796782912289_3）：
 *   URL、信封透传与抛错口径（写法照 task-board-client.test.ts）。
 *
 * 替身只有 fetchImpl —— 也就是端口与外界之间的全部边界。断言打在「发了什么请求 / 回了什么 /
 * 抛了哪句话」上；文案逐条钉死（组件会把它原样画成「读不到：<原因>」）。
 */

import { NEEDS_YOU_SHAPE_ERROR_MESSAGE } from '../../hud/panels/needs-you-catalog';
import type { NeedsYouInboxData } from '../../hud/panels/needs-you-catalog';
import { createNeedsYouPort } from '../main/needs-you-port';
import { DEFAULT_SESSION_HISTORY_BASE_URL } from '../services/session-history/session-history';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** 成功信封（与 S3a 路由 `res.json({ success: true, data })` 同形）。 */
function ok(data: unknown, status = 200): Response {
  return jsonResponse({ success: true, data }, status);
}

/** 一份空收件箱（四路数据源都读得到）。 */
const INBOX: NeedsYouInboxData = {
  generatedAt: 1_700_000_000_000,
  oldestWaitingMs: null,
  items: [],
  counts: { task_approval: 0, mission_confirm: 0, requirement_gate: 0, eval_loop: 0, atlas_block: 0, task_question: 0, unmerged_delivery: 0 },
  sources: {
    world_state: { status: 'available' },
    requirement_gates: { status: 'available' },
    eval_loops: { status: 'available' },
    atlas_segments: { status: 'available' },
    task_results: { status: 'available' },
  },
};

/** 每次都回同一份响应的端口。 */
const portReturning = (response: Response) =>
  createNeedsYouPort({ fetchImpl: async () => response });

/**
 * 只够用的响应替身：`json()` 直接回给定的那个对象（**不经过序列化**）——
 * 只有这样才能用 `toBe`（同一个引用）证明端口把 `data` 原样透传、没有复制或改写。
 */
function fakeResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

test('200 ⇒ data 原样返回；URL 恰为 <baseUrl>/api/needs-you?instance_id=<编码后的 id>；方法 GET、不带请求体', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const port = createNeedsYouPort({
    baseUrl: 'http://127.0.0.1:7524/',
    fetchImpl: async (input, init) => {
      calls.push({ url: String(input), init });
      return fakeResponse({ success: true, data: INBOX });
    },
  });
  // 同一个对象引用回来 = 原样透传，不复制、不改写。
  await expect(port.read('wsp_sandbox')).resolves.toBe(INBOX);
  // 含空格 / 中文的 id：空格编成 %20、中文编成 UTF-8 百分号编码，裸字符不出现在 URL 里。
  await expect(port.read('wsp 沙箱')).resolves.toBe(INBOX);
  expect(calls.map((call) => call.url)).toEqual([
    'http://127.0.0.1:7524/api/needs-you?instance_id=wsp_sandbox',
    'http://127.0.0.1:7524/api/needs-you?instance_id=wsp%20%E6%B2%99%E7%AE%B1',
  ]);
  calls.forEach((call) => {
    expect(call.init?.method).toBe('GET');
    expect(call.init?.body).toBeUndefined();
  });
});

test('缺省：baseUrl = 本机 gateway；fetchImpl = 全局 fetch', async () => {
  const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
    fakeResponse({ success: true, data: INBOX }),
  );
  try {
    const port = createNeedsYouPort();
    await expect(port.read('wsp_1')).resolves.toBe(INBOX);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy).toHaveBeenCalledWith(
      `${DEFAULT_SESSION_HISTORY_BASE_URL}/api/needs-you?instance_id=wsp_1`,
      { method: 'GET' },
    );
  } finally {
    fetchSpy.mockRestore();
  }
});

test('不缓存、不重试：连读两次就是两次请求；失败的读不自己再发一次', async () => {
  let calls = 0;
  const port = createNeedsYouPort({
    fetchImpl: async () => {
      calls += 1;
      return calls === 2
        ? jsonResponse({ success: false, error: 'database unavailable' }, 503)
        : fakeResponse({ success: true, data: INBOX });
    },
  });
  await expect(port.read('wsp_1')).resolves.toBe(INBOX);
  await expect(port.read('wsp_1')).rejects.toThrow('database unavailable');
  expect(calls).toBe(2);
});

test('网络异常 ⇒ 读取「需要你」收件箱失败（<原因>）；原因取 Error.message，非 Error 取 String', async () => {
  const refused = createNeedsYouPort({
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  await expect(refused.read('wsp_1')).rejects.toThrow(/^读取「需要你」收件箱失败（ECONNREFUSED）$/);

  const weird = createNeedsYouPort({ fetchImpl: () => Promise.reject('网关挂了') });
  await expect(weird.read('wsp_1')).rejects.toThrow(/^读取「需要你」收件箱失败（网关挂了）$/);
});

test('响应不是 JSON ⇒ 读取「需要你」收件箱失败（HTTP <状态码>，响应不是 JSON）—— 网关错误页与 200 都一样', async () => {
  const htmlPage = (status: number): Response =>
    new Response('<html><body>Bad Gateway</body></html>', { status });
  await expect(
    portReturning(htmlPage(502)).read('wsp_1'),
  ).rejects.toThrow(/^读取「需要你」收件箱失败（HTTP 502，响应不是 JSON）$/);
  await expect(
    portReturning(htmlPage(200)).read('wsp_1'),
  ).rejects.toThrow(/^读取「需要你」收件箱失败（HTTP 200，响应不是 JSON）$/);
});

test('503 带 error / 200 但 success:false ⇒ 抛信封里的 error 原话', async () => {
  await expect(
    portReturning(
      jsonResponse({ success: false, error: 'needs-you host not attached', code: 'unavailable' }, 503),
    ).read('wsp_1'),
  ).rejects.toThrow(/^needs-you host not attached$/);  await expect(
    portReturning(jsonResponse({ success: false, error: '数据库不可用' })).read('wsp_1'),
  ).rejects.toThrow(/^数据库不可用$/);
});

test('非成功但没有 error ⇒ 读取「需要你」收件箱失败（HTTP <状态码>）', async () => {
  await expect(
    portReturning(jsonResponse({ success: false, code: 'bad-request' }, 400)).read('wsp_1'),
  ).rejects.toThrow(/^读取「需要你」收件箱失败（HTTP 400）$/);
  // 声称成功却是 5xx：状态码说了算，不把 5xx 的 data 当收件箱。
  await expect(
    portReturning(ok(INBOX, 500)).read('wsp_1'),
  ).rejects.toThrow(/^读取「需要你」收件箱失败（HTTP 500）$/);
  // 信封是 JSON 但不是对象（null）：等于什么都没说。
  await expect(
    portReturning(jsonResponse(null, 502)).read('wsp_1'),
  ).rejects.toThrow(/^读取「需要你」收件箱失败（HTTP 502）$/);
});

test('data 缺失 ⇒ 读取「需要你」收件箱返回了空数据（不把空信封画成「没有事等你」）', async () => {
  await expect(
    portReturning(jsonResponse({ success: true })).read('wsp_1'),
  ).rejects.toThrow(/^读取「需要你」收件箱返回了空数据$/);
});

test.each<[string, unknown]>([
  ['items 不是数组', { ...INBOX, items: 'nope' }],
  ['items 缺失', { ...INBOX, items: undefined }],
  ['counts 缺失', { ...INBOX, counts: undefined }],
  ['counts 是数组', { ...INBOX, counts: [] }],
  ['sources 缺失', { ...INBOX, sources: undefined }],
  ['sources 是 null', { ...INBOX, sources: null }],
  ['data 是 null', null],
  ['data 不是对象', 'oops'],
])('形状不对（%s）⇒ reject「返回的数据形状不对」', async (_label, data) => {
  await expect(portReturning(ok(data)).read('wsp_1')).rejects.toThrow(/^返回的数据形状不对$/);
});

test('形状出错的文案与 HUD 组件自己画 shape error 的那一句逐字相同（两处不漂移）', () => {
  expect(NEEDS_YOU_SHAPE_ERROR_MESSAGE).toBe('返回的数据形状不对');
});
