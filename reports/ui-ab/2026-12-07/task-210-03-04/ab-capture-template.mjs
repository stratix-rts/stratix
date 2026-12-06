// 只读：从自动驾驶专用实例的 world-sync 取第一份全量 snapshot，存成 A/B 夹具的模板。
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { WebSocket } = require('ws');
const out = process.argv[2] || '/tmp/ab2100304/template.json';
const ws = new WebSocket('ws://127.0.0.1:7724/ws/world-sync');
const timer = setTimeout(() => { console.error('timeout'); process.exit(1); }, 15000);
ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', protocolVersion: 3, clientId: 'ab-template-capture' })));
ws.on('message', (data) => {
  let m; try { m = JSON.parse(String(data)); } catch { return; }
  if (m.type !== 'snapshot') return;
  fs.writeFileSync(out, JSON.stringify(m));
  console.log(JSON.stringify({ ok: true, seq: m.seq, characters: m.state?.characters?.length, units: m.state?.units?.length, tasks: m.state?.tasks?.length }));
  clearTimeout(timer); ws.close();
});
ws.on('error', (e) => { console.error(String(e)); process.exit(1); });
