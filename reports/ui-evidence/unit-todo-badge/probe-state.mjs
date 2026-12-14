import { launchChromium, Cdp, openPage, evaluate } from './cdp.mjs';

const URL = process.argv[2] || 'http://127.0.0.1:7723/';
const { proc, port } = await launchChromium({ port: 9333 });
const cdp = await Cdp.connect(`ws://127.0.0.1:${port}/devtools/browser/${(await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl.split('/').pop()}`);
const { sessionId } = await openPage(cdp, URL, { width: 1920, height: 1080 });

// 关掉首启向导（只影响本次浏览器 profile 的 localStorage，不动服务端）
await evaluate(cdp, sessionId, `(() => { try { localStorage.setItem('stratix.onboarding.tour.done','1'); } catch(e){} return true; })()`);

let snap = null;
for (let i = 0; i < 40; i += 1) {
  await new Promise((r) => setTimeout(r, 1000));
  snap = await evaluate(cdp, sessionId, `(() => {
    const app = window.__srfApp;
    if (!app) return null;
    const s = app.snapshot();
    return {
      units: (s.units || []).map((u) => ({ id: u.id, name: u.name, characterId: u.characterId, status: u.status, position: u.position })),
      characters: (s.characters || []).map((c) => ({ id: c.id, name: c.name, displayName: c.displayName })),
      selection: s.selection,
      taskCount: (s.tasks || []).length,
      tasks: (s.tasks || []).map((t) => ({ id: t.id, characterId: t.characterId, status: t.status })),
      instances: (s.instances || []).map((i) => ({ id: i.id, name: i.name })),
    };
  })()`);
  if (snap) break;
}
console.log(JSON.stringify(snap, null, 2));
cdp.close();
proc.kill('SIGKILL');
