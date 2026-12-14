/** 计时探针：量出 DOM 查询各路线的成本，找到不挂死的取徽标路径。 */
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

const timed = async (tag, expr, ms = 15000) => {
  const s = Date.now();
  try {
    const v = await capped(evaluate(cdp, sessionId, expr), ms, tag);
    log(`${tag}：${Date.now() - s}ms →`, JSON.stringify(v)?.slice(0, 300));
    return v;
  } catch (e) {
    log(`${tag}：${Date.now() - s}ms 失败 →`, e.message);
    return undefined;
  }
};

await timed('元素总数', 'document.querySelectorAll("*").length');
await timed('querySelector str-panel', '(() => { const p = document.querySelector("strat-agent-panel"); return p ? { found: true, hasShadow: !!p.shadowRoot } : { found: false }; })()');
await timed('body 直接子节点', 'Array.from(document.body.children).map(e => e.tagName.toLowerCase())');
await timed('自定义元素名', '(() => { const s = new Set(); for (const e of document.querySelectorAll("*")) if (e.tagName.includes("-")) s.add(e.tagName.toLowerCase()); return Array.from(s).slice(0, 40); })()');

cdp.close();
proc.kill('SIGKILL');
log('结束');
