// 只重拍整幅（1440 / 640）：等引导遮罩与瞬时提示都过去再截，避免把与改动无关的引导卡片 / 提示行拍进去。
import { open, zoomIn, shot, saveJson, dismissTour, probe } from './ab-capture-lib.mjs';
const OUT = process.env.OUT;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const e = { shots: [] };
for (const [label, port, opts, notches] of [['a-master', 7731, {}, 22], ['b-idle', 7732, {}, 22], ['a-master-narrow', 7731, { width: 640, height: 900 }, 12], ['b-idle-narrow', 7732, { width: 640, height: 900 }, 12]]) {
  const s = await open(label, port, opts);
  await zoomIn(s, notches);
  const tour1 = await dismissTour(s.page, 9000);
  await sleep(9000);
  const tour2 = await dismissTour(s.page, 4000);
  const veil = await s.page.evaluate(() => {
    let hit = null;
    const walk = (r) => { if (hit) return; for (const el of r.querySelectorAll('.veil-t')) { const b = el.getBoundingClientRect(); if (b.width > 0 && b.height > 0) { hit = true; return; } } for (const el of r.querySelectorAll('*')) { if (hit) return; if (el.shadowRoot) walk(el.shadowRoot); } };
    walk(document); return !!hit;
  });
  const p = await probe(s);
  const file = await shot(s, opts.width === 640 ? 'full-640' : 'full-1440');
  e.shots.push({ label, file, tour1, tour2, veilAfter: veil, units: p.units.map((u) => ({ name: u.name, sx: Math.round(u.sx), sy: Math.round(u.sy) })), errors: s.errors.slice(0, 5) });
  await s.browser.close();
}
saveJson('ab-capture-full.json', e);
console.log(JSON.stringify(e.shots.map((x) => ({ label: x.label, veil: x.veilAfter, tour1: x.tour1.clicked, tour2: x.tour2.clicked, units: x.units.length }))));
