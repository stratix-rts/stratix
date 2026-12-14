/** 定位 strat-agent-panel 与 queue-badge 的最短路径（限时、带预算，避免上次全 DOM 递归挂死）。 */
import { launchChromium, Cdp, openPage, evaluate } from './cdp.mjs';

const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const capped = (p, ms, tag) => Promise.race([
  p, new Promise((_, rej) => setTimeout(() => rej(new Error(`超时 ${tag}`)), ms)),
]);

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const { proc, port, version } = await launchChromium({ port: Number(process.argv[3] || 9333) });
const cdp = await capped(Cdp.connect(version.webSocketDebuggerUrl), 15000, 'connect');
const { sessionId } = await capped(openPage(cdp, URL, { width: 1920, height: 1080 }), 30000, 'openPage');
await capped(evaluate(cdp, sessionId, `(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch (e) {} return true; })()`), 10000, 'ls');
await new Promise((r) => setTimeout(r, 3000));

const info = await capped(evaluate(cdp, sessionId, `(() => {
  const hosts = [];
  let n = 0;
  const walk = (root, depth) => {
    if (depth > 6 || n > 20000) return;
    for (const el of root.querySelectorAll('*')) {
      n += 1;
      if (n > 20000) return;
      if (el.shadowRoot) {
        hosts.push({ tag: el.tagName.toLowerCase(), depth, count: el.shadowRoot.querySelectorAll('*').length });
        walk(el.shadowRoot, depth + 1);
      }
    }
  };
  walk(document, 0);
  return {
    total: n,
    hosts: hosts.slice(0, 60),
    panelInLight: !!document.querySelector('strat-agent-panel'),
    panelCount: document.querySelectorAll('strat-agent-panel').length,
    bodyChildren: Array.from(document.body.children).map((e) => e.tagName.toLowerCase()),
  };
})()`), 20000, 'dom-scan');
log(JSON.stringify(info, null, 2).slice(0, 4000));

cdp.close();
proc.kill('SIGKILL');
log('结束');
