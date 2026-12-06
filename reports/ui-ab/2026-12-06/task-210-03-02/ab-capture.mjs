// task_210_03_02 A/B 采集 v2：在指定「跳变后年龄」把 Phaser 主循环冻结住再截图 —— A/B 两页停在同一动画年龄，
// 消除截图延迟；数据由同一个确定性 world-sync 夹具（7751）同时广播给两页。
// 用法：OUT=<dir> LABEL_A=a-master LABEL_B=b-r2 node capture2.mjs
import { open, probe, zoomIn, shot, pushTasks, saveJson, fastShot, dismissTour } from './lib.mjs';

const OUT = process.env.OUT;
const LA = process.env.LABEL_A || 'a-master';
const LB = process.env.LABEL_B || 'b-candidate';
const C = {
  zhiju: 'character_1796478825289_3',
  shixin: 'character_1796478825287_2',
  hengyu: 'character_1796484736672_2',
  guanlan: 'character_1796484736671_1',
  zhiyun: 'character_1796484736674_4',
  yanqing: 'character_1796484736673_3',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function mk(id, characterId, status, startedAt = null, endedAt = null) {
  const now = Date.now();
  return { id, characterId, status, createdAt: now - 600000, startedAt: startedAt ?? (status === 'running' || endedAt ? now - 5000 : null), endedAt: endedAt ?? (status === 'completed' || status === 'failed' ? now : null) };
}
const OLD = [mk('fx_old_1', C.guanlan, 'completed'), mk('fx_old_2', C.zhiyun, 'completed'), mk('fx_old_3', C.yanqing, 'completed')];

const evidence = { startedAt: Date.now(), labels: [LA, LB], events: [] };
const mark = (name, extra = {}) => evidence.events.push({ at: Date.now(), name, ...extra });

const SCENE = `window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function')`;

/** 在页面里布好「冻结哨兵」：目标单位的任务相位一变，就从那一刻起计时，到 ageMs 时把主循环 sleep 住。 */
async function armFreeze(s, actorName, ageMs) {
  await s.page.evaluate(({ actorName, ageMs, SCENE }) => {
    window.__sxFreeze = null;
    const tick = () => {
      if (window.__sxFreeze) return;
      const scene = eval(SCENE);
      const unit = scene.units.list().find((x) => (x.view?.name ?? x.name) === actorName);
      if (!unit) { requestAnimationFrame(tick); return; }
      const sig = `${scene.unitLayer.taskPhases.phaseFor(unit.id, scene.time.now)}|${unit.view?.status ?? ''}`;
      if (window.__sxArm === undefined || window.__sxArm.actor !== actorName) {
        window.__sxArm = { actor: actorName, ageMs, base: sig, tRef: null };
        requestAnimationFrame(tick);
        return;
      }
      if (window.__sxArm.tRef === null) {
        if (sig !== window.__sxArm.base) window.__sxArm.tRef = scene.time.now;
        requestAnimationFrame(tick);
        return;
      }
      if (scene.time.now - window.__sxArm.tRef >= window.__sxArm.ageMs) {
        const now = scene.time.now;
        const snap = (id) => {
          const n = scene.unitLayer.nodes.get(id);
          const a = scene.unitLayer.registry.get(id)?.animation;
          return { rig: n ? { rot: n.rig.rotation, sx: n.rig.scaleX, y: n.rig.y, alpha: n.rig.alpha } : null, gesture: a?.gesture ? { kind: a.gesture.kind, ageMs: now - a.gesture.atMs } : null };
        };
        window.__sxFreeze = {
          actor: actorName, tRef: window.__sxArm.tRef, now, ageMs: now - window.__sxArm.tRef,
          units: scene.units.list().map((u) => ({ id: u.id, name: u.view?.name ?? u.name, phase: scene.unitLayer.taskPhases.phaseFor(u.id, now), ...snap(u.id) })),
          bubbles: (scene.speechLayer?.board?.bubbles?.() ?? scene.speechLayer?.records ?? []).map((r) => ({ unitId: r.unitId, kind: r.kind, text: r.text, ageMs: now - r.shownAtMs })),
        };
        window.__sxArm = undefined;
        scene.game.loop.sleep();
        return;
      }
      requestAnimationFrame(tick);
    };
    window.__sxArm = undefined;
    requestAnimationFrame(tick);
  }, { actorName, ageMs, SCENE });
}

async function wake(s) {
  await s.page.evaluate(({ SCENE }) => {
    const scene = eval(SCENE);
    window.__sxArm = undefined;
    scene.game.loop.wake();
  }, { SCENE });
}

/** 冻结帧：两页都停在 ageMs 时，各截全幅 PNG 与裁剪 PNG，并记下页面里的机器可读事实。 */
async function frozen(pair, name) {
  const row = {};
  for (const s of pair) {
    try {
      await s.page.waitForFunction(() => !!window.__sxFreeze, null, { timeout: 15000 });
    } catch (error) {
      row[s.label] = { freezeFailed: String(error).slice(0, 200) };
    }
  }
  if (Object.values(row).some((r) => r?.freezeFailed)) {
    mark(name, { frozen: row });
    for (const s of pair) await wake(s).catch(() => {});
    return row;
  }
  for (const s of pair) {
    const facts = await s.page.evaluate(() => window.__sxFreeze);
    await shot(s, name);
    await s.page.screenshot({ path: `${OUT}/${s.label}-${name}-clip.png`, clip: s.clip });
    row[s.label] = facts;
  }
  for (const s of pair) await wake(s);
  mark(name, { frozen: row });
  return row;
}

async function still(pair, name, { full = true, clip = true } = {}) {
  const row = {};
  for (const s of pair) {
    const p = await probe(s);
    if (full) await shot(s, name);
    if (clip) await s.page.screenshot({ path: `${OUT}/${s.label}-${name}-clip.png`, clip: s.clip });
    row[s.label] = { zoom: p.zoom, canvas: p.canvas, units: p.units.map((u) => ({ name: u.name, sx: Math.round(u.sx), sy: Math.round(u.sy), gesture: u.gesture, rig: u.rig ? { rot: Number(u.rig.rotation.toFixed(4)), sx: Number(u.rig.scaleX.toFixed(4)), y: Number(u.rig.y.toFixed(2)) } : null, hasPhase: u.hasPhase })), bubbles: p.bubbles, personalities: p.personalities, seen: p.seen };
  }
  mark(name, { still: row });
  return row;
}

/** 一个事件：布哨 → 推快照 → 两页冻结在 ageMs → 截图 → 唤醒。 */
async function event(pair, name, actor, ageMs, tasks, settleMs = 2600) {
  for (const s of pair) await armFreeze(s, actor, ageMs);
  await pushTasks(tasks);
  const row = await frozen(pair, name);
  await sleep(settleMs);
  return row;
}

async function clipBox(s) {
  const p = await probe(s);
  const names = ['拾薪', '执矩', '衡宇', '织云'];
  const pts = p.units.filter((u) => names.includes(u.name));
  const xs = pts.map((u) => u.sx); const ys = pts.map((u) => u.sy);
  const padX = 110; const top = 150; const bottom = 60;
  const x = Math.max(0, Math.floor(Math.min(...xs) - padX));
  const y = Math.max(0, Math.floor(Math.min(...ys) - top));
  return { x, y, width: Math.min(p.canvas.w - x, Math.ceil(Math.max(...xs) + padX - x)), height: Math.min(p.canvas.h - y, Math.ceil(Math.max(...ys) + bottom - y)) };
}
async function prepare(label, port, opts) {
  const s = await open(label, port, opts);
  await zoomIn(s);
  s.clip = await clipBox(s);
  return s;
}

const a = await prepare(LA, 7731);
const b = await prepare(LB, 7732);
const pair = [a, b];
let tasks = [...OLD];
await still(pair, '00-idle');
// E1 接单开工：拾薪（敬礼）在 350ms（前倾峰值）
tasks = [...tasks, mk('fx_t1', C.shixin, 'running'), mk('fx_t2', C.zhiju, 'running'), mk('fx_t3', C.hengyu, 'running')];
await event(pair, '01-started-salute-350ms', '拾薪', 350, tasks);
await still(pair, '01-started-settled');
// E2 完工：执矩（转圈 + 口头禅）在 450ms（翻面 + 完成跳跃 + 气泡入场）
tasks = tasks.map((t) => (t.id === 'fx_t2' ? mk(t.id, t.characterId, 'completed') : t));
await event(pair, '02-completed-twirl-450ms', '执矩', 450, tasks, 900);
await still(pair, '02-completed-bubble'); // 事件后 ~4s 内：气泡仍应可见（存活 4s）
// E3 失败：衡宇（挠头）在 50ms（摆头峰值）
tasks = tasks.map((t) => (t.id === 'fx_t3' ? mk(t.id, t.characterId, 'failed') : t));
await event(pair, '03-failed-scratch-50ms', '衡宇', 10, tasks);
await still(pair, '03-failed-settled');
// E4 织云（超长口头禅 + 转圈）：先开工，再完工，冻在 1500ms（气泡完全展开，看截断）
tasks = [...tasks, mk('fx_t5', C.zhiyun, 'running')];
await pushTasks(tasks);
await sleep(2600);
tasks = tasks.map((t) => (t.id === 'fx_t5' ? mk(t.id, t.characterId, 'completed') : t));
await event(pair, '04-completed-long-1500ms', '织云', 1500, tasks);
await sleep(3600);
await still(pair, '04-completed-gone', { clip: false });

// 窄屏 640×900
for (const s of pair) await s.page.setViewportSize({ width: 640, height: 900 });
await sleep(1800);
// 窄屏断点下新手引导会带着遮罩延迟出现：等它出现、记下几何证据，再按用户路径点「跳过」并确认遮罩消失。
for (const s of pair) {
  const tourBefore = await s.page.evaluate(() => {
    let veil = null; let ring = null; let tip = null;
    const rectOf = (sel) => { let hit = null; const walk = (r) => { if (hit) return; for (const el of r.querySelectorAll(sel)) { const b = el.getBoundingClientRect(); if (b.width > 0 && b.height > 0) { hit = el; return; } } for (const el of r.querySelectorAll('*')) { if (hit) return; if (el.shadowRoot) walk(el.shadowRoot); } }; walk(document); return hit ? { rect: hit.getBoundingClientRect().toJSON(), text: hit.textContent?.replace(/\s+/g, ' ').slice(0, 160) ?? null } : null; };
    const deadline = performance.now() + 15000;
    return new Promise((resolve) => {
      const tick = () => {
        veil = rectOf('.veil-t'); ring = rectOf('.ring'); tip = rectOf('.bubble');
        if (veil || performance.now() > deadline) resolve({ veil, ring, tip }); else requestAnimationFrame(tick);
      };
      tick();
    });
  });
  const dismissed = await dismissTour(s.page, 6000);
  mark('tour-narrow', { label: s.label, tourBefore, dismissed });
}
for (const s of pair) s.clip = await clipBox(s);
await still(pair, '10-narrow-idle');
// E5 拾薪完工在窄屏（口头禅「搞定了。」），冻在 1500ms
tasks = tasks.map((t) => (t.id === 'fx_t1' ? mk(t.id, t.characterId, 'completed') : t));
await event(pair, '11-narrow-completed-bubble-1500ms', '拾薪', 1500, tasks);
// E6 砚青（敬礼 + 口头禅「好了。」）窄屏开工，冻在 350ms
tasks = [...tasks, mk('fx_t6', C.yanqing, 'running')];
await event(pair, '12-narrow-started-salute-350ms', '砚青', 350, tasks);
// E7 砚青窄屏完工，冻在 450ms
tasks = tasks.map((t) => (t.id === 'fx_t6' ? mk(t.id, t.characterId, 'completed') : t));
await event(pair, '13-narrow-completed-450ms', '砚青', 450, tasks);
for (const s of pair) {
  evidence.events.push({ name: 'errors', label: s.label, errors: s.errors });
  await s.browser.close();
}

// 动效降级（prefers-reduced-motion: reduce）
const ra = await prepare(`${LA}-reduced`, 7731, { reduced: true });
const rb = await prepare(`${LB}-reduced`, 7732, { reduced: true });
const rp = [ra, rb];
let rt = [...OLD];
rt = [...rt, mk('fx_t1', C.shixin, 'running'), mk('fx_t2', C.zhiju, 'running'), mk('fx_t3', C.hengyu, 'running')];
await event(rp, '20-reduced-started-350ms', '拾薪', 350, rt);
rt = rt.map((t) => (t.id === 'fx_t2' ? mk(t.id, t.characterId, 'completed') : t));
await event(rp, '21-reduced-completed-450ms', '执矩', 450, rt);
rt = rt.map((t) => (t.id === 'fx_t3' ? mk(t.id, t.characterId, 'failed') : t));
await event(rp, '22-reduced-failed-50ms', '衡宇', 10, rt);
for (const s of rp) {
  evidence.events.push({ name: 'errors', label: s.label, errors: s.errors });
  await s.browser.close();
}
saveJson('capture.json', evidence);
console.log('DONE', OUT, evidence.events.length, 'events');
