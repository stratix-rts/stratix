/** 分步打点：定位 CDP 驱动在哪一步挂住（每步带毫秒时间戳，90s 硬超时）。 */
import { launchChromium, Cdp, openPage, evaluate, screenshot } from './cdp.mjs';

const t0 = Date.now();
const log = (...a) => console.log(`[+${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const withTimeout = (p, ms, tag) => Promise.race([
  p,
  new Promise((_, rej) => setTimeout(() => rej(new Error(`超时 ${tag} (${ms}ms)`)), ms)),
]);

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const PORT = Number(process.argv[3] || 9333);

log('启动 chromium…');
const { proc, port, version } = await launchChromium({ port: PORT });
log('chromium 起来了', version.Browser);

const cdp = await withTimeout(Cdp.connect(version.webSocketDebuggerUrl), 15000, 'Cdp.connect');
log('cdp 连上');

const { sessionId, targetId } = await withTimeout(openPage(cdp, URL, { width: 1920, height: 1080 }), 30000, 'openPage');
log('页面打开', targetId, sessionId);

const r1 = await withTimeout(evaluate(cdp, sessionId, '1 + 1'), 10000, 'evaluate 简单表达式');
log('evaluate 可用 →', r1);

const r2 = await withTimeout(evaluate(cdp, sessionId, 'document.title'), 10000, 'evaluate title');
log('title →', r2);

const r3 = await withTimeout(evaluate(cdp, sessionId, 'typeof window.__srfApp'), 10000, 'evaluate app');
log('__srfApp 类型 →', r3);

for (let i = 0; i < 30; i += 1) {
  await new Promise((r) => setTimeout(r, 1000));
  const has = await withTimeout(evaluate(cdp, sessionId, 'typeof window.__srfApp'), 5000, 'poll');
  if (has === 'object') { log(`第 ${i + 1}s：__srfApp 出现`); break; }
  if (i === 29) log('30s 内 __srfApp 没出现');
}

const snap = await withTimeout(evaluate(cdp, sessionId, `(() => {
  const app = window.__srfApp; if (!app) return null;
  const s = app.snapshot();
  return {
    units: (s.units || []).map((u) => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status })),
    selection: s.selection,
    tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status })),
  };
})()`), 15000, 'snapshot');
log('snapshot →', JSON.stringify(snap).slice(0, 2000));

await withTimeout(screenshot(cdp, sessionId, 'reports/ui-evidence/unit-todo-badge/_debug-shot.png'), 20000, 'screenshot');
log('截图写完');

cdp.close();
proc.kill('SIGKILL');
log('结束');
