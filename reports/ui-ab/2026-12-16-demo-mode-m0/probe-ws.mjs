/**
 * 探针：world-sync 到底在哪个端口？（R1 根因①的原始证据）
 *
 * 用法：node probe-ws.mjs [port ...]        默认打 7724 / 7725
 *
 * 直连 ws://127.0.0.1:<port>/ws/world-sync，发一帧 hello，然后打印回来的首帧。
 * 判读：
 *   - 7724（service）  ⇒ {"type":"snapshot","seq":…,"state":{…,"projectInstances":[…]}}
 *   - 7725（历史 StatusSync / 网关）⇒ {"eventType":"stratix:agent_status_update",…}
 */
import WebSocket from 'ws';

const ports = process.argv.slice(2).length > 0
  ? process.argv.slice(2).map(Number)
  : [7724, 7725];

for (const port of ports) {
  const url = `ws://127.0.0.1:${port}/ws/world-sync`;
  process.stdout.write(`\n=== ${url} ===\n`);
  const ws = new WebSocket(url);
  const done = (code) => {
    try { ws.close(); } catch { /* ignore */ }
    process.exitCode = code;
  };
  const timer = setTimeout(() => {
    process.stdout.write('TIMEOUT: 5s 内没等到任何帧\n');
    done(1);
  }, 5000);
  ws.on('open', () => {
    process.stdout.write('open → send hello\n');
    ws.send(JSON.stringify({ type: 'hello', clientId: 'probe', protocolVersion: 1 }));
  });
  ws.on('message', (raw) => {
    const text = raw.toString();
    process.stdout.write(`<< ${text.slice(0, 400)}\n`);
    // 提炼关键断言：world-sync 的首帧是 snapshot 且带实例清单。
    try {
      const frame = JSON.parse(text);
      if (frame.type === 'snapshot') {
        const instances = (frame.state?.projectInstances ?? []).map((item) => item.instanceId);
        process.stdout.write(
          `   [提炼] type=snapshot seq=${frame.seq} activeInstanceId=${frame.state?.activeInstanceId ?? '—'} `
          + `projectInstances=[${instances.join(', ')}]\n`,
        );
      } else {
        process.stdout.write(`   [提炼] type=${frame.type ?? '—'} eventType=${frame.eventType ?? '—'}\n`);
      }
    } catch {
      process.stdout.write('   [提炼] 非 JSON 帧\n');
    }
    clearTimeout(timer);
    done(0);
  });
  ws.on('error', (error) => {
    process.stdout.write(`ERROR ${error.message}\n`);
    clearTimeout(timer);
    done(1);
  });
  await new Promise((resolve) => ws.on('close', resolve));
  clearTimeout(timer);
}
