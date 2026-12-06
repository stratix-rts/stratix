// task_210_03_02 A/B 夹具公共函数（Playwright + 页面内探针）。
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
export { chromium };

export const WS_URL = 'ws://127.0.0.1:7751/ws/world-sync';
export const CTL = 'http://127.0.0.1:7751/__ctl/snapshot';

export async function pushTasks(tasks) {
  const res = await fetch(CTL, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tasks }) });
  return await res.json();
}

async function installHook(page) {
  await page.waitForFunction(() => {
    const urls = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\/phaser\.js(\?|$)/.test(n));
    return urls.length > 0;
  }, null, { timeout: 60000 });
  await page.evaluate(async () => {
    const urls = performance.getEntriesByType('resource').map((e) => e.name).filter((n) => /\/phaser\.js(\?|$)/.test(n));
    const mod = await import(urls[urls.length - 1]);
    const Phaser = mod.Scenes ? mod : mod.default;
    const proto = Phaser.Scenes.SceneManager.prototype;
    if (!proto.__sxp) {
      const orig = proto.update;
      proto.update = function (...a) {
        window.__sxSM = this;
        return orig.apply(this, a);
      };
      proto.__sxp = true;
    }
  });
}

const deepQuery = (sel) => {
  let hit = null;
  const walk = (r) => {
    if (hit) return;
    for (const el of r.querySelectorAll(sel)) {
      const b = el.getBoundingClientRect();
      if (b.width > 0 && b.height > 0) {
        hit = el;
        return;
      }
    }
    for (const el of r.querySelectorAll('*')) {
      if (hit) return;
      if (el.shadowRoot) walk(el.shadowRoot);
    }
  };
  walk(document);
  return hit;
};

export async function open(label, port, { width = 1440, height = 900, reduced = false } = {}) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await context.addInitScript((wsUrl) => {
    window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: wsUrl } };
    const Native = window.WebSocket;
    window.__wsLog = [];
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args);
        if (!String(args[0]).includes('/ws/world-sync')) return;
        window.__wsLog.push({ ev: 'open', url: String(args[0]), at: Date.now() });
        this.addEventListener('message', (e) => {
          Promise.resolve().then(() => {
            try {
              window.__wsLog.push({ ev: 'msg', type: JSON.parse(String(e.data)).type, at: Date.now() });
            } catch {}
          });
        });
      }
      send(d) {
        try {
          const m = JSON.parse(String(d));
          if (m.type === 'command.forward') window.__wsLog.push({ ev: 'cmd', type: m.command?.type, at: Date.now() });
        } catch {}
        return super.send(d);
      }
    };
  }, WS_URL);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`.slice(0, 300));
  });
  await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(1500);
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  const entered = await page.evaluate((q) => {
    let hit = null;
    const walk = (r) => {
      if (hit) return;
      for (const el of r.querySelectorAll('button,[role="button"]')) {
        if (!(el.textContent || '').includes('进入项目')) continue;
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) {
          hit = el;
          return;
        }
      }
      for (const el of r.querySelectorAll('*')) {
        if (hit) return;
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    if (hit) {
      hit.click();
      return true;
    }
    return false;
  });
  await page.waitForTimeout(2500);
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await installHook(page);
  // 等到战场场景里出现夹具的 6 个单位。
  await page.waitForFunction(() => {
    const sm = window.__sxSM;
    if (!sm) return false;
    const scene = sm.getScenes(false).find((s) => s && typeof s.syncTasks === 'function');
    return !!scene && scene.units && scene.units.list().length >= 6;
  }, null, { timeout: 60000 });
  await page.waitForTimeout(6000); // 取景 / 入场仪式 / 纹理就位
  const tour = await dismissTour(page, 4000);
  const cdp = await context.newCDPSession(page);
  return { label, port, browser, context, page, cdp, errors, entered, tour };
}

/** 读战场事实：相机、单位屏幕坐标、手势槽、相位、气泡。 */
export async function probe(s) {
  return await s.page.evaluate(() => {
    const scene = window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function');
    const cam = scene.cameras.main;
    const canvas = scene.game.canvas.getBoundingClientRect();
    const now = scene.time.now;
    const units = scene.units.list().map((u) => {
      const node = scene.unitLayer.nodes.get(u.id);
      const anim = scene.unitLayer.registry.get(u.id)?.animation;
      const sx = canvas.left + (u.position.x - cam.worldView.x) * cam.zoom;
      const sy = canvas.top + (u.position.y - cam.worldView.y) * cam.zoom;
      return {
        id: u.id,
        name: u.view?.name ?? u.name ?? null,
        characterId: u.characterId ?? u.view?.characterId ?? null,
        x: u.position.x,
        y: u.position.y,
        sx,
        sy,
        rig: node?.rig ? { x: node.rig.x, y: node.rig.y, rotation: node.rig.rotation, scaleX: node.rig.scaleX, scaleY: node.rig.scaleY, visible: node.rig.visible, alpha: node.rig.alpha } : null,
        gesture: anim?.gesture ? { ...anim.gesture, ageMs: now - anim.gesture.atMs } : null,
        completedAt: anim?.completedAtMs ?? null,
        hasPhase: scene.unitLayer.hasTaskPhase(u.id),
      };
    });
    return {
      at: Date.now(),
      sceneNow: now,
      zoom: cam.zoom,
      worldView: { x: cam.worldView.x, y: cam.worldView.y, w: cam.worldView.width, h: cam.worldView.height },
      canvas: { left: canvas.left, top: canvas.top, w: canvas.width, h: canvas.height },
      units,
      bubbles: (scene.speechLayer?.board?.bubbles?.() ?? scene.speechLayer?.records ?? []).map((r) => ({ unitId: r.unitId, kind: r.kind, text: r.text, ageMs: now - r.shownAtMs })),
      personalities: scene.personalities ? [...scene.personalities.entries()].map(([k, v]) => [k, v]) : null,
      seen: scene.taskPhaseSeen ? scene.taskPhaseSeen.size : null,
    };
  });
}


/** 新手引导可能带遮罩延迟出现：等到它出现再点「跳过」，并确认遮罩消失。 */
export async function dismissTour(page, waitMs = 12000) {
  const find = (sel) => {
    let hit = null;
    const walk = (r) => {
      if (hit) return;
      for (const el of r.querySelectorAll(sel)) {
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) {
          hit = el;
          return;
        }
      }
      for (const el of r.querySelectorAll('*')) {
        if (hit) return;
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return hit;
  };
  const deadline = Date.now() + waitMs;
  let clicked = 0;
  let seen = false;
  while (Date.now() < deadline) {
    const skip = await page.evaluate((q) => {
      let hit = null;
      const walk = (r) => {
        if (hit) return;
        for (const el of r.querySelectorAll(q)) {
          const b = el.getBoundingClientRect();
          if (b.width > 0 && b.height > 0) {
            hit = el;
            return;
          }
        }
        for (const el of r.querySelectorAll('*')) {
          if (hit) return;
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(document);
      if (hit) {
        hit.click();
        return true;
      }
      return false;
    }, 'strat-onboarding-tour [data-role="skip"]');
    if (skip) {
      clicked += 1;
      await page.waitForTimeout(600);
      continue;
    }
    // 没有可点的跳过：看遮罩是否在；不在就再等一会儿确认它不会再冒出来。
    const veil = await page.evaluate(() => {
      let hit = null;
      const walk = (r) => {
        if (hit) return;
        for (const el of r.querySelectorAll('.veil-t')) {
          const b = el.getBoundingClientRect();
          if (b.width > 0 && b.height > 0) {
            hit = el;
            return;
          }
        }
        for (const el of r.querySelectorAll('*')) {
          if (hit) return;
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      };
      walk(document);
      return hit ? hit.getBoundingClientRect().toJSON() : null;
    });
    if (veil) seen = true;
    if (!veil && clicked > 0) return { clicked, seen };
    if (!veil && Date.now() > deadline - waitMs + 2500 && clicked === 0 && !seen) {
      // 等了 2.5 秒既没引导也没遮罩：按未出现处理（窄屏断点下它可能更晚出现，调用方可再调一次）。
      return { clicked, seen };
    }
    await page.waitForTimeout(500);
  }
  return { clicked, seen, timeout: true };
}

export async function zoomIn(s, notches = 22) {
  const p = await probe(s);
  await s.page.mouse.move(p.canvas.left + p.canvas.w / 2, p.canvas.top + p.canvas.h / 2);
  for (let i = 0; i < notches; i += 1) {
    await s.page.mouse.wheel(0, -120);
    await s.page.waitForTimeout(40);
  }
  await s.page.waitForTimeout(900);
  return await probe(s);
}

export async function shot(s, name) {
  const file = `${process.env.OUT}/${s.label}-${name}.png`;
  await s.page.screenshot({ path: file });
  return file;
}

export function saveJson(name, data) {
  fs.writeFileSync(`${process.env.OUT}/${name}`, JSON.stringify(data, null, 1));
}

/** 快拍（CDP JPEG）：绕开 Playwright 截图的 PNG 编码等待，用于 700–900ms 的手势连拍。 */
export async function fastShot(s, file, clip) {
  const params = { format: 'jpeg', quality: 90, captureBeyondViewport: false };
  if (clip) params.clip = { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 };
  const { data } = await s.cdp.send('Page.captureScreenshot', params);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  return file;
}
