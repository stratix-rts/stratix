#!/usr/bin/env node
// task_254_01 A/B：从专用实例 7724 的 world-sync（HTTP 端口同端口；7725 是 agent-link 的 WS，回的是别的消息） 抓一份只读全量快照当模板（hello → snapshot）。
// 用法：node snapshot-grab.mjs <out.json>
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocket } = require('ws');
const [out] = process.argv.slice(2);
const ws = new WebSocket('ws://127.0.0.1:7724/ws/world-sync');
const timer = setTimeout(() => { console.error('timeout waiting for snapshot'); process.exit(1); }, 15000);
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', protocolVersion: 3, clientId: 'ab-224-s1-template-grab' })));
ws.on('error', (e) => { console.error('ws error', String(e)); process.exit(1); });
ws.on('message', (raw) => {
  const m = JSON.parse(String(raw));
  if (m.type !== 'snapshot') return;
  fs.writeFileSync(out, JSON.stringify(m));
  console.log(`saved ${out} seq=${m.seq} characters=${m.state.characters.length} units=${m.state.units.length}`);
  clearTimeout(timer);
  ws.close();
});
