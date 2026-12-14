import WebSocket from 'ws';
import fs from 'node:fs';
const url = process.argv[2] || 'ws://127.0.0.1:7724/ws/world-sync';
const out = process.argv[3];
const ws = new WebSocket(url);
let n = 0;
ws.on('open', () => console.log('OPEN', url));
ws.on('message', (d) => {
  n += 1;
  const s = d.toString();
  console.log('MSG', n, s.length);
  if (out) fs.appendFileSync(out, s + '\n');
});
ws.on('error', (e) => console.log('ERR', e.message));
setTimeout(() => { ws.close(); process.exit(0); }, 8000);
