/**
 * 只读轮询：盯「有角色的在办任务数 ≥ 2」这个窗口。
 *
 * why 需要这个：HUD 徽标（data-role="queue-badge"）的渲染条件是
 *   agent-panel.ts:1237  →  detail.taskQueue.waiting > 0
 *   agent-catalog.ts:473 →  waiting = 在办数 − 1（在办 = queued|running|awaiting_approval）
 * ⇒ 徽标出现的充要条件是**同一角色同时挂 ≥2 条在办任务**（1 条 running + 1 条 queued）。
 * 单一 running 时 waiting=0，徽标根本不渲染（不是样式问题）。
 *
 * 纪律：只读。轮询只发 stratix_task_list（view=active）/ stratix_world_snapshot，
 *       Never 立单 / 取消 / 确认任何任务，Never 改网关配置。
 */
const MCP = process.env.MCP_URL || 'http://127.0.0.1:7724/mcp';
const TIMEOUT_S = Number(process.env.POLL_TIMEOUT_S || 1500);
const INTERVAL_MS = Number(process.env.POLL_INTERVAL_MS || 2000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

let id = 0;
async function call(name, args) {
  id += 1;
  const res = await fetch(MCP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({
      jsonrpc: '2.0', id,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  });
  const raw = await res.json();
  const txt = raw?.result?.content?.[0]?.text;
  if (!txt) throw new Error(`空回包 ${name}: ${JSON.stringify(raw).slice(0, 300)}`);
  const parsed = JSON.parse(txt);
  if (!parsed.ok) throw new Error(`${name} → ${txt.slice(0, 300)}`);
  return parsed.data;
}

const ACTIVE = new Set(['queued', 'running', 'awaiting_approval']);

while (Date.now() - t0 < TIMEOUT_S * 1000) {
  let data;
  try {
    data = await call('stratix_task_list', { view: 'active', limit: 100 });
  } catch (e) {
    log('task_list 失败：', e.message);
    await sleep(INTERVAL_MS);
    continue;
  }
  const tasks = data.tasks || [];
  const byChar = new Map();
  for (const t of tasks) {
    if (!ACTIVE.has(t.status)) continue;
    if (!byChar.has(t.characterId)) byChar.set(t.characterId, []);
    byChar.get(t.characterId).push(t);
  }
  const hits = [...byChar.entries()].filter(([, list]) => list.length >= 2);
  const snapshot = tasks
    .map((t) => `${t.status}:${t.taskId}`)
    .sort()
    .join(' ');
  if (hits.length) {
    // 命中：把角色名查出来，方便调用方直接喂给 capture 脚本
    let names = {};
    try {
      const world = await call('stratix_world_snapshot', {});
      for (const u of world.units?.items || []) names[u.character_id] = u.name;
    } catch { /* 名字查不到不影响判定 */ }
    const out = hits.map(([cid, list]) => ({
      characterId: cid,
      name: names[cid] || null,
      active: list.map((t) => ({ taskId: t.taskId, status: t.status, goalTitle: t.goalTitle })),
      expectedWaiting: list.length - 1,
    }));
    log('★ 命中窗口：', JSON.stringify(out, null, 2));
    console.log('__HIT__' + JSON.stringify(out));
    process.exit(0);
  }
  log(`未命中（在办 ${tasks.length} 条 / ${byChar.size} 个角色）｜${snapshot}`);
  await sleep(INTERVAL_MS);
}
log('轮询超时，未出现「同一角色 ≥2 在办」的窗口');
console.log('__MISS__');
process.exit(2);
