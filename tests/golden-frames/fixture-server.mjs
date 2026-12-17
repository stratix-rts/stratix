/**
 * golden frames 的**夹具 service**（HTTP 只读面 + world-sync 状态面）。
 *
 * why 要自己起一台 service：
 *   采集要的是**确定性画面**。真 service 给不了两样东西：
 *     ① 时刻固定（活数据按到达时刻排序，相对时间随钟走 ⇒ 每次采集都不一样）；
 *     ② 数据固定（活实例里有没有任务、几条、什么状态，都随当天跑批变）。
 *   所以这里起一台**只读夹具 service**：数据来自 fixture-data.mjs，形状照抄真契约。
 *
 *   但**渲染路径一个字都没换**：
 *     浏览器 → （真前端）→ task-board-client / session-history / remote-store
 *            → 本机这台夹具 service → （真组件）→ 屏幕。
 *   组件、样式、读口、协议全是生产代码；夹具只顶替「那台 service」。
 *
 * 两个面：
 *   · HTTP（/api/**）：任务信封批量视图、单条信封、任务原始输出、会话列表、会话事件流、
 *     「需要你」收件箱。路径与响应信封（{success,data} / {success,error}）照抄真网关。
 *   · WS（/ws/world-sync）：world-sync 协议 v3 —— 收 hello 回一份全量 snapshot；
 *     收 command.forward 回一份 command.ack（ok=true）—— 采集期不做真裁决，
 *     但**不假装失败**：命令落到夹具端就是「已受理」。
 *
 * 端口：默认 7833（避开 7523-7525 / 7723-7725 / 7730-7732 / 7827-7828 这些仓内 dev 端口）。
 *   前端读 service 基址的方式是「从 world-sync 的 ws 地址换协议得出」（main-entry 的
 *   serviceBaseUrl），所以采集时把 world-sync 端点指到本机即可，**不需要改生产代码**。
 */

import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';

import {
  fixtureSessionEvents,
  fixtureTaskEnvelopes,
  fixtureTaskOutput,
  fixtureWorldState,
} from './fixture-data.mjs';

const DEFAULT_PORT = 7833;

/**
 * 跨域头（why 必须有）。
 *
 * 采集时页面在 vite dev server（7831），service 在 7833 ⇒ **跨源**。
 * 没有 CORS 头时浏览器会把响应丢掉，前端只看到「Failed to fetch」——
 * 而请求其实已经到达夹具（这正是本任务第一版采集失败的原因）。
 * 真网关在 dev 下也带 CORS（前端与网关分端口是既有形态），这里照同一口径放行。
 */
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
};

/** 成功信封（真网关同一套：{success:true,data}）。 */
function ok(res, data) {
  const body = JSON.stringify({ success: true, data });
  res.writeHead(200, {
    ...CORS_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/** 失败信封（真网关同一套：{success:false,error}）。 */
function fail(res, status, error) {
  const body = JSON.stringify({ success: false, error });
  res.writeHead(status, {
    ...CORS_HEADERS,
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

/**
 * 起一台夹具 service。
 *
 * @param {{port?: number}} [options]
 * @returns {Promise<{port: number, httpBase: string, wsUrl: string, close: () => Promise<void>, requests: string[]}>}
 */
export async function startFixtureService(options = {}) {
  const port = options.port ?? DEFAULT_PORT;
  const envelopes = fixtureTaskEnvelopes();
  /** 收到的请求路径（诊断用：采集日志里能看出前端读了哪些面）。 */
  const requests = [];

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const path = url.pathname;
    requests.push(`${req.method} ${path}${url.search}`);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }

    if (req.method !== 'GET') {
      // 采集期不写：写面一律如实报「未实现」，不假装成功。
      fail(res, 405, '夹具 service 只提供只读面');
      return;
    }

    if (path === '/health') {
      ok(res, { status: 'ok', role: 'golden-frames-fixture' });
      return;
    }

    // —— 任务结果信封：批量视图 ——
    if (path === '/api/tasks') {
      const view = url.searchParams.get('view') ?? 'active';
      if (view === 'active') {
        ok(res, { tasks: [envelopes.running, envelopes.reviewing], nextCursor: null });
        return;
      }
      if (view === 'done') {
        ok(res, { tasks: [envelopes.completed], nextCursor: null });
        return;
      }
      if (view === 'failed') {
        ok(res, { tasks: [envelopes.blocked], nextCursor: null });
        return;
      }
      fail(res, 400, 'view must be active, done or failed');
      return;
    }

    // —— 任务结果信封：单条 ——
    const resultMatch = /^\/api\/tasks\/([^/]+)\/result$/.exec(path);
    if (resultMatch) {
      const taskId = decodeURIComponent(resultMatch[1]);
      const found = Object.values(envelopes).find((item) => item.taskId === taskId);
      if (!found) {
        fail(res, 404, `任务 ${taskId} 不存在`);
        return;
      }
      ok(res, found);
      return;
    }

    // —— 任务原始输出 ——
    const outputMatch = /^\/api\/storage\/tasks\/([^/]+)\/output$/.exec(path);
    if (outputMatch) {
      const taskId = decodeURIComponent(outputMatch[1]);
      ok(res, { output: fixtureTaskOutput(taskId) });
      return;
    }

    // —— 会话列表 ——
    if (path === '/api/storage/sessions') {
      const kind = url.searchParams.get('kind');
      const all = fixtureWorldState().sessions;
      const sessions = kind ? all.filter((item) => item.kind === kind) : all;
      ok(res, { sessions });
      return;
    }

    // —— 会话事件流 ——
    const eventsMatch = /^\/api\/storage\/sessions\/([^/]+)\/events$/.exec(path);
    if (eventsMatch) {
      const sessionId = decodeURIComponent(eventsMatch[1]);
      const events = fixtureSessionEvents(sessionId);
      if (events.length === 0) {
        fail(res, 404, `会话 ${sessionId} 不存在`);
        return;
      }
      ok(res, { events });
      return;
    }

    // —— 「需要你」收件箱 ——
    if (path === '/api/needs-you') {
      ok(res, { items: [], counts: {}, sources: {} });
      return;
    }

    fail(res, 404, `夹具 service 未实现这条路由：${path}`);
  });

  // —— world-sync 状态面（协议 v3）——
  const wss = new WebSocketServer({ server, path: '/ws/world-sync' });
  const state = fixtureWorldState();
  wss.on('connection', (socket) => {
    socket.on('message', (raw) => {
      let message;
      try {
        message = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (message?.type === 'hello') {
        // 协议：收到 hello 立即回一份全量快照（seq 从 1 起）。
        socket.send(JSON.stringify({ type: 'snapshot', seq: 1, state, delta: null }));
        return;
      }
      if (message?.type === 'command.forward') {
        // 采集期没有真裁决：回「已受理」，不假装失败也不假装真落库。
        socket.send(
          JSON.stringify({
            type: 'command.ack',
            commandId: message.commandId,
            ok: true,
            seq: 1,
          }),
        );
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  return {
    port,
    httpBase: `http://127.0.0.1:${port}`,
    wsUrl: `ws://127.0.0.1:${port}/ws/world-sync`,
    requests,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise((resolve) => wss.close(resolve));
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
