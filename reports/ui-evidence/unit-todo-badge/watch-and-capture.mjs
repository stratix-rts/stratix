/**
 * 守株待兔：轮询「同一角色 ≥2 在办」的窗口，一命中就立刻跑 capture5 抓徽标。
 *
 * why 需要这个：HUD 徽标渲染条件是 `waiting > 0`（agent-panel.ts:1237），
 * 而 `waiting = 在办数 − 1`（agent-catalog.ts:473），在办 = queued|running|awaiting_approval。
 * ⇒ 单角色只有 1 条在办时徽标**根本不渲染**（不是样式/时序问题）。
 * 窗口是活的：同一角色挂 2 条在办（1 running + 1 queued/awaiting）才出 `+N`。
 *
 * 纪律：只读 —— 轮询只发 stratix_task_list；命中后由 capture5 发一条 HUD 瞬态
 *       unit.select（并还原采样前的选择集）。Never 立单/取消/确认任务，Never 改配置。
 */
import { spawn } from 'node:child_process';

const MCP = process.env.MCP_URL || 'http://127.0.0.1:7724/mcp';
const HUD = process.env.HUD_URL || 'http://127.0.0.1:7723/';
const TIMEOUT_S = Number(process.env.WATCH_TIMEOUT_S || 1800);
const INTERVAL_MS = Number(process.env.WATCH_INTERVAL_MS || 1500);
const CDP_PORT = Number(process.env.CDP_PORT || 9340);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

let rpcId = 0;
async function call(name, args) {
  rpcId += 1;
  const res = await fetch(MCP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: rpcId, method: 'tools/call', params: { name, arguments: args } }),
  });
  const raw = await res.json();
  const txt = raw?.result?.content?.[0]?.text;
  if (!txt) throw new Error(`空回包 ${name}`);
  const parsed = JSON.parse(txt);
  if (!parsed.ok) throw new Error(`${name} → ${txt.slice(0, 200)}`);
  return parsed.data;
}

const ACTIVE = new Set(['queued', 'running', 'awaiting_approval']);

while (Date.now() - t0 < TIMEOUT_S * 1000) {
  let tasks = [];
  try {
    tasks = (await call('stratix_task_list', { view: 'active', limit: 100 })).tasks || [];
  } catch (e) {
    log('task_list 失败：', e.message);
    await sleep(INTERVAL_MS);
    continue;
  }
  const byChar = new Map();
  for (const t of tasks) {
    if (!ACTIVE.has(t.status)) continue;
    if (!byChar.has(t.characterId)) byChar.set(t.characterId, []);
    byChar.get(t.characterId).push(t);
  }
  const hits = [...byChar.entries()].filter(([, l]) => l.length >= 2);
  if (hits.length) {
    const world = await call('stratix_world_snapshot', {});
    const names = new Map((world.units?.items || []).map((u) => [u.character_id, u.name]));
    const target = hits[0];
    const name = names.get(target[0]);
    log('★ 命中窗口：', name, JSON.stringify(target[1].map((t) => ({ id: t.taskId, status: t.status }))));
    log('立刻起 capture5 抓徽标……');
    const proc = spawn(process.execPath, [
      'reports/ui-evidence/unit-todo-badge/capture5.mjs', HUD, name || '', String(CDP_PORT), '140',
    ], { stdio: 'inherit' });
    const code = await new Promise((r) => proc.on('exit', r));
    log('capture5 退出码：', code);
    process.exit(0);
  }
  log(`未命中（在办 ${tasks.length} 条）｜${tasks.map((t) => `${t.status}:${t.taskId}`).sort().join(' ')}`);
  await sleep(INTERVAL_MS);
}
log('守候超时：窗口未出现');
process.exit(2);
