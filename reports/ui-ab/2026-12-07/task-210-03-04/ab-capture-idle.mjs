// task_210_03_04 A/B 采集：静止单位的帧行为（原地踏步 vs idle）。
// - 机器可读事实：页面内 rAF 录 4.2s 的「精灵帧名跳变」时间线（A 应每 125ms 跳一次 walk 列；B 应只在 idle 帧之间跳）。
// - 冻结帧：在「帧名等于目标」的那一刻把 Phaser 主循环 sleep 住再截图（A/B 同一冻结规则，排除截图延迟）。
// 用法：OUT=<dir> PORT_A=7731 PORT_B=7732 node capture-idle.mjs
import fs from 'node:fs';
import { open, probe, zoomIn, shot, saveJson, chromium } from './ab-capture-lib.mjs';

const OUT = process.env.OUT;
const PORT_A = Number(process.env.PORT_A || 7731);
const PORT_B = Number(process.env.PORT_B || 7732);
const LA = 'a-master';
const LB = 'b-idle';
const ACTOR = process.env.ACTOR || '执矩';
const RECORD_MS = 4200;
const SCENE = `window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function')`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 录制帧名跳变时间线（不动画面）。 */
async function recordFrames(s, ms) {
  return await s.page.evaluate(async ({ ms, SCENE }) => {
    const scene = eval(SCENE);
    const last = new Map();
    const events = [];
    const samples = [];
    const t0 = scene.time.now;
    await new Promise((resolve) => {
      const tick = () => {
        const now = scene.time.now;
        if (now - t0 >= ms) { resolve(); return; }
        const row = { t: Math.round(now - t0) };
        for (const [id, node] of scene.unitLayer.nodes) {
          const name = node.sprite?.frame?.name ?? null;
          if (name === null) continue;
          row[node.rig?.name ?? id] = name;
          if (last.get(id) !== name) {
            last.set(id, name);
            events.push({ t: Math.round(now - t0), id, name });
          }
        }
        samples.push(row);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    return {
      t0,
      transitions: events,
      // 逐 125ms 采样的帧名序列（按单位），便于肉眼核对节奏。
      sampled: Object.fromEntries([...scene.unitLayer.nodes].map(([id, node]) => {
        const names = samples.map((r) => r[node.rig?.name ?? id]).filter((x) => x !== undefined);
        const uniqAll = [];
        for (let i = 0; i < names.length; i += 6) uniqAll.push(names[i]); // 约每 100ms 取一个
        return [node.rig?.name ?? id, uniqAll];
      })),
      directions: Object.fromEntries([...scene.unitLayer.nodes].map(([id, node]) => [node.rig?.name ?? id, node.direction])),
      textures: Object.fromEntries([...scene.unitLayer.nodes].map(([id, node]) => [node.rig?.name ?? id, node.sprite?.texture?.key ?? null])),
      framesDefined: (() => {
        const first = [...scene.unitLayer.nodes].find(([, n]) => n.sprite);
        if (!first) return null;
        const tex = first[1].sprite.texture;
        const names = Object.keys(tex.frames ?? {}).sort();
        return { total: names.length, sample: names.slice(0, 40) };
      })(),
    };
  }, { ms, SCENE });
}

/** 布哨：帧名满足谓词时冻结主循环（谓词用页面内字符串，收到 name / t 参数）。 */
async function freezeWhen(s, predicateSrc, timeoutMs = 6000) {
  await s.page.evaluate(({ SCENE, predicateSrc, ACTOR, timeoutMs }) => {
    window.__sxFreeze = null;
    const scene = eval(SCENE);
    const tArm = scene.time.now;
    const predicate = new Function('name', 't', `return (${predicateSrc});`);
    const tick = () => {
      if (window.__sxFreeze) return;
      const now = scene.time.now;
      const unit = scene.units.list().find((x) => (x.view?.name ?? x.name) === ACTOR);
      const node = unit ? scene.unitLayer.nodes.get(unit.id) : null;
      const name = node?.sprite?.frame?.name ?? null;
      if (now - tArm > timeoutMs) {
        window.__sxFreeze = { timeout: true, lastName: name };
        scene.game.loop.sleep();
        return;
      }
      if (name !== null && predicate(name, now - tArm)) {
        window.__sxFreeze = { actor: ACTOR, name, armAgeMs: Math.round(now - tArm) };
        scene.game.loop.sleep();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { SCENE, predicateSrc, ACTOR, timeoutMs });
  await s.page.waitForFunction(() => !!window.__sxFreeze, null, { timeout: timeoutMs + 4000 });
  const facts = await s.page.evaluate(() => window.__sxFreeze);
  const p = await probe(s);
  const u = p.units.find((x) => x.name === ACTOR);
  return { facts, unit: u ? { sx: u.sx, sy: u.sy } : null, zoom: p.zoom };
}

async function wake(s) {
  await s.page.evaluate(({ SCENE }) => {
    const scene = eval(SCENE);
    window.__sxFreeze = null;
    scene.game.loop.wake();
  }, { SCENE });
  await sleep(120);
}

async function clipShot(s, file, unit, half = 90, up = 150, down = 40) {
  const box = { x: Math.max(0, Math.round(unit.sx - half)), y: Math.max(0, Math.round(unit.sy - up)), width: half * 2, height: up + down };
  await s.page.screenshot({ path: file, clip: box });
  return box;
}

const evidence = { startedAt: Date.now(), labels: [LA, LB], actor: ACTOR };
const sides = {};
sides[LA] = await open(LA, PORT_A);
sides[LB] = await open(LB, PORT_B);
for (const s of Object.values(sides)) {
  await zoomIn(s);
  s.pageErrors = [];
}
// 等入场走位 / 纹理就位：所有带精灵的单位都在动之后再多等 2s。
await sleep(2500);

evidence.frames = {};
for (const [label, s] of Object.entries(sides)) evidence.frames[label] = await recordFrames(s, RECORD_MS);

// 冻结帧：A 取四个不同 walk 列；B 取 idle 的两种帧（优先 i 前缀；没有就如实记录）。
const plan = {
  [LA]: ["name.endsWith('-1')", "name.endsWith('-3')", "name.endsWith('-5')", "name.endsWith('-7')"],
  [LB]: ["name.startsWith('i') && name.endsWith('-0')", "name.startsWith('i') && name.endsWith('-1')", "name.startsWith('i') && name.endsWith('-0') && t > 1200", "name.startsWith('i') && name.endsWith('-1') && t > 1200"],
};
evidence.frozen = {};
for (const [label, s] of Object.entries(sides)) {
  evidence.frozen[label] = [];
  for (let i = 0; i < plan[label].length; i += 1) {
    try {
      const f = await freezeWhen(s, plan[label][i]);
      const file = `${OUT}/${label}-f${i + 1}-clip.png`;
      f.file = file;
      if (f.unit) f.box = await clipShot(s, file, f.unit);
      evidence.frozen[label].push(f);
      await wake(s);
    } catch (error) {
      evidence.frozen[label].push({ error: String(error).slice(0, 240) });
      await wake(s).catch(() => {});
    }
  }
}
// 全幅（1440）各一张：同一时刻语义 = 都是静止站立的战场。
for (const [label, s] of Object.entries(sides)) await shot(s, 'full-1440');
// 640 窄屏全幅各一张。
for (const [label, port] of [[LA, PORT_A], [LB, PORT_B]]) {
  const n = await open(`${label}-narrow`, port, { width: 640, height: 900 });
  await zoomIn(n, 12);
  await shot(n, 'full-640');
  await n.browser.close();
}
saveJson('ab-capture.json', evidence);
for (const s of Object.values(sides)) await s.browser.close();
console.log(JSON.stringify({ ok: true, transitions: Object.fromEntries(Object.entries(evidence.frames).map(([k, v]) => [k, v.transitions.length])) }));
