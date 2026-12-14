#!/usr/bin/env node
/**
 * 「项目抽屉打磨」A/B 取证（task_1797214550031_62）。
 *
 * A 侧 = 修前（基线代码），B 侧 = 修后（同一 worktree 改完后的版本）。
 * 两版**只差代码**：同一台 vite（root = 本 worktree）、同一台 service 7724、同一份数据、同一组视口。
 *
 * 取证口径（机器事实，全部来自真实浏览器：DOM 几何 / 计算样式 / 像素）：
 *   1. 顶栏元素顺序（data-topbar-item）+ **焦点顺序**（顶栏内真正可聚焦的元素，按 DOM 序）；
 *   2. 「项目」按钮左缘 − 品牌位右缘（设计规格 §1.4：≤ 24px）；
 *   3. 搜索框宽度（窄屏 ≥ 180px）；
 *   4. 抽屉盒子 + 遮罩盒子（遮罩在不在、盖不盖顶栏）；
 *   5. **残字**：往左栏注入一条确定性探针长文（保证复现条件），量
 *      「16px 缝隙」与「面板右缘」两处的露出宽度 + 命中测试（谁在最上层）
 *      + 该区域**像素亮度跨度**（文字与背景的可辨度）；
 *   6. 遮罩点击 = 关闭抽屉。
 *
 * 两处**探针干预**（只影响浏览器内的可见性，不碰后端数据，两侧同样施加）：
 *   · 残字探针：左栏注入一行长文（真实后端此刻左栏没有文字，不注入就没有复现条件）；
 *   · 窄屏左栏可见性：总览态下 ≤720px 按既有 CSS 规则隐藏左栏（既有产品规则），
 *     为了复现规格描述的「640 窄屏左栏被面板切断」场景，把 html[data-rts-overview] 置 false。
 *
 * 用法：
 *   OUT=<dir> SIDE=a|b BASE=http://127.0.0.1:7731 node ab-capture.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const OUT = process.env.OUT;
const SIDE = process.env.SIDE ?? 'x';
const BASE = process.env.BASE ?? 'http://127.0.0.1:7731';
if (!OUT) {
  console.error('usage: OUT=<dir> SIDE=a|b BASE=<url> node ab-capture.mjs');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LENSES = [
  { key: '1440x900', width: 1440, height: 900 },
  { key: '640x1200', width: 640, height: 1200 },
];

/** 页面内取事实（序列化后回传 Node）。 */
const facts = () => {
  const round = (n) => Math.round(n * 10) / 10;
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { left: round(r.left), top: round(r.top), right: round(r.right), bottom: round(r.bottom), width: round(r.width), height: round(r.height) };
  };
  /** 顶栏内真正可聚焦的元素（按 DOM 序）：自定义元素往下钻一层 shadow root；隐藏子树跳过。 */
  const focusablesIn = (rootEl) => {
    const out = [];
    const hidden = (el) => {
      let node = el;
      while (node) {
        if (node.hasAttribute?.('hidden')) return true;
        node = node.parentElement ?? (node.getRootNode()?.host ?? null);
      }
      return false;
    };
    const walk = (node) => {
      for (const child of node.children) {
        if (hidden(child)) continue;
        const shadow = child.shadowRoot;
        const inLight = child.matches('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])');
        const inner = shadow?.querySelector('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])');
        if (!inLight && inner) {
          out.push({
            host: child.getAttribute('data-role') ?? child.getAttribute('data-topbar-item') ?? child.tagName.toLowerCase(),
            tag: inner.tagName.toLowerCase(),
            disabled: inner.disabled === true,
          });
        } else if (inLight) {
          out.push({
            host: child.getAttribute('data-role') ?? child.getAttribute('data-topbar-item') ?? child.tagName.toLowerCase(),
            tag: child.tagName.toLowerCase(),
            disabled: child instanceof HTMLButtonElement && child.disabled === true,
          });
        }
        walk(child);
      }
    };
    walk(rootEl);
    return out;
  };
  /** 左栏里「有直接文字」的元素，按被抽屉面板切开的两侧算露出宽度。 */
  const residualOf = (rail, panelRect) => {
    const out = [];
    if (!rail || !panelRect) return out;
    for (const el of rail.querySelectorAll('*')) {
      const text = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => (n.textContent ?? '').trim()).join('');
      if (!text) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 0.5 || r.height <= 0.5) continue;
      if (r.bottom < 0 || r.top > innerHeight) continue;
      const gapWidth = Math.max(0, Math.min(r.right, panelRect.left) - r.left);
      const tailWidth = Math.max(0, r.right - Math.max(r.left, panelRect.right));
      if (gapWidth > 0.5 || tailWidth > 0.5) {
        out.push({ text: text.slice(0, 24), gapWidth: round(gapWidth), tailWidth: round(tailWidth), rect: rect(el) });
      }
    }
    return out;
  };

  const topbar = document.querySelector('.hud-topbar');
  const brand = document.querySelector('[data-topbar-item="brand"]');
  const toggle = document.querySelector('[data-role="project-drawer-toggle"]');
  const searchInput = document.querySelector('.hud-focus-search-input') ?? document.querySelector('[data-role="focus-search"] input');
  const capsule = document.querySelector('[data-topbar-item="capsule"]');
  const rail = document.querySelector('.hud-rail-left');
  const host = document.querySelector('strat-project-drawer');
  const root = host?.shadowRoot ?? null;
  const panel = root?.querySelector('.drawer') ?? null;
  const scrim = root?.querySelector('[data-role="project-drawer-scrim"]') ?? null;
  const probe = document.querySelector('#residual-text-probe');
  const brandRect = brand?.getBoundingClientRect() ?? null;
  const toggleRect = toggle?.getBoundingClientRect() ?? null;
  const panelRect = panel?.getBoundingClientRect() ?? null;
  const probeRect = probe?.getBoundingClientRect() ?? null;

  // 品牌位中心点命中最上层元素（验证宿主 / 遮罩不挡顶栏）
  const brandHit = brandRect
    ? (() => {
      const hit = document.elementFromPoint(brandRect.left + brandRect.width / 2, brandRect.top + brandRect.height / 2);
      if (!hit) return null;
      return hit === brand || brand.contains(hit) ? 'brand' : `${hit.tagName.toLowerCase()}.${String(hit.className).slice(0, 24)}`;
    })()
    : null;

  // 残字暴露区：探针行被面板切开后的「缝隙段」与「右缘尾段」
  let exposed = null;
  if (probeRect && panelRect) {
    const gap = {
      x: round(Math.max(0, probeRect.left)),
      width: round(Math.max(0, Math.min(probeRect.right, panelRect.left) - probeRect.left)),
      y: round(probeRect.top),
      height: round(probeRect.height),
    };
    const tail = {
      x: round(Math.max(probeRect.left, panelRect.right)),
      width: round(Math.max(0, probeRect.right - Math.max(probeRect.left, panelRect.right))),
      y: round(probeRect.top),
      height: round(probeRect.height),
    };
    exposed = { gap, tail };
  }

  return {
    viewport: [innerWidth, innerHeight],
    overviewAttr: document.documentElement.getAttribute('data-rts-overview'),
    topbarItems: topbar ? Array.from(topbar.querySelectorAll('[data-topbar-item]')).map((el) => el.getAttribute('data-topbar-item')) : [],
    focusOrder: topbar ? focusablesIn(topbar) : [],
    brand: rect(brand),
    toggle: toggle ? { ...rect(toggle), ariaExpanded: toggle.getAttribute('aria-expanded'), ariaControls: toggle.getAttribute('aria-controls') } : null,
    toggleGapPx: brandRect && toggleRect ? round(toggleRect.left - brandRect.right) : null,
    searchWidth: rect(searchInput),
    capsule: rect(capsule),
    drawerHost: host ? { hidden: host.hidden, id: host.id, box: rect(host), pointerEvents: getComputedStyle(host).pointerEvents } : null,
    panel: rect(panel),
    panelShadow: panel ? getComputedStyle(panel).boxShadow : null,
    scrim: scrim ? { box: rect(scrim), background: getComputedStyle(scrim).backgroundColor, zIndex: getComputedStyle(scrim).zIndex, pointerEvents: getComputedStyle(scrim).pointerEvents } : null,
    rail: rect(rail),
    probe: rect(probe),
    exposed,
    residual: residualOf(rail, panelRect),
    brandHit,
    scrollWidth: document.scrollingElement?.scrollWidth,
  };
};

/** 窄屏左栏可见性干预：总览态下 ≤720px 既有 CSS 规则隐藏左栏；本单要复现「左栏被面板切断」的场景。 */
const forceRailVisible = () => {
  document.documentElement.setAttribute('data-rts-overview', 'false');
  const rail = document.querySelector('.hud-rail-left');
  if (rail) rail.style.removeProperty('display');
  return document.documentElement.getAttribute('data-rts-overview');
};

/** 往左栏注入一条确定性长文探针（复现「左栏被抽屉面板切断 ⇒ 缝隙与右缘露出半句残字」的条件）。 */
const injectProbe = () => {
  const rail = document.querySelector('.hud-rail-left');
  if (!rail) return false;
  const probe = document.createElement('div');
  probe.id = 'residual-text-probe';
  probe.dataset.role = 'residual-text-probe';
  probe.textContent = '残字探针这一行很长很长很长很长很长很长很长很长很长很长很长很长很长很长 —— 左栏被抽屉面板切断后从缝隙与面板右缘露出的半句残字 0123456789';
  probe.style.cssText = 'white-space:nowrap; font-size:13px; line-height:1.4; color:var(--srf-text,#e6e9ef);';
  rail.insertBefore(probe, rail.firstChild);
  return true;
};

const removeProbe = () => {
  document.querySelector('#residual-text-probe')?.remove();
};

/** 量一块区域的像素亮度跨度（文字 vs 背景的可辨度）：截图 → 浏览器 canvas 解码 → 统计。 */
async function measureRegion(page, clip) {
  const buf = await page.screenshot({ clip });
  const b64 = buf.toString('base64');
  return await page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const lums = [];
    for (let i = 0; i < pixels.length; i += 4) {
      lums.push(0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]);
    }
    lums.sort((a, b) => a - b);
    const at = (q) => lums[Math.min(lums.length - 1, Math.floor(lums.length * q))] ?? 0;
    const p05 = at(0.05);
    const p95 = at(0.95);
    return {
      width: canvas.width,
      height: canvas.height,
      min: Math.round(lums[0] ?? 0),
      max: Math.round(lums[lums.length - 1] ?? 0),
      p05: Math.round(p05),
      p95: Math.round(p95),
      spread: Math.round(p95 - p05),
    };
  }, b64);
}

/** 在「暴露区」里取一块可测的矩形（优先右缘尾段，太窄则用缝隙段）。 */
function pickClip(exposed, viewport) {
  if (!exposed) return null;
  const tail = exposed.tail;
  const gap = exposed.gap;
  const candidates = [];
  if (tail.width >= 24) candidates.push({ name: 'tail', ...tail });
  if (gap.width >= 3) candidates.push({ name: 'gap', ...gap });
  if (candidates.length === 0) return null;
  const picked = candidates[0];
  const x = Math.max(0, Math.min(picked.x, viewport[0] - 4));
  const width = Math.max(1, Math.min(picked.width, viewport[0] - x));
  const y = Math.max(0, Math.min(picked.y, viewport[1] - 4));
  const height = Math.max(1, Math.min(picked.height, viewport[1] - y));
  return { name: picked.name, clip: { x, y, width, height } };
}

const browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const result = { side: SIDE, base: BASE, capturedAt: new Date().toISOString(), lenses: {}, failures: [] };

for (const lens of LENSES) {
  const context = await browser.newContext({ viewport: { width: lens.width, height: lens.height }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  const httpFailures = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${String(m.text()).slice(0, 200)}`); });
  page.on('response', (r) => { if (r.status() >= 400) httpFailures.push(`${r.status()} ${r.url()}`); });
  const entry = { errors, httpFailures };
  try {
    await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForSelector('.hud-topbar', { timeout: 60000 });
    await page.waitForSelector('[data-role="project-drawer-toggle"]', { timeout: 60000 });
    await sleep(9000);

    // ── 关态测量（注入探针 → 量 → 取掉探针 → 截图，截图保持干净）──
    entry.overviewFix = await page.evaluate(forceRailVisible);
    await sleep(300);
    const probeOkClosed = await page.evaluate(injectProbe);
    await sleep(250);
    entry.closed = await page.evaluate(facts);
    if (probeOkClosed && entry.closed.exposed) {
      const picked = pickClip(entry.closed.exposed, entry.closed.viewport);
      if (picked) {
        entry.closed.pixels = await measureRegion(page, picked.clip);
        entry.closed.pixelsRegion = { where: picked.name, ...picked.clip };
      }
    }
    await page.evaluate(removeProbe);
    await sleep(250);
    await page.screenshot({ path: `${OUT}/${SIDE}-${lens.key}-closed.png` });

    // ── 开态 ──
    await page.locator('[data-role="project-drawer-toggle"]').first().click({ timeout: 15000 });
    await page.waitForSelector('strat-project-drawer:not([hidden])', { state: 'attached', timeout: 15000 });
    await sleep(2500);

    entry.open = await page.evaluate(facts);
    await page.screenshot({ path: `${OUT}/${SIDE}-${lens.key}-open.png` });

    // ── 开态 + 探针：残字取证 ──
    const probeOkOpen = await page.evaluate(injectProbe);
    await sleep(300);
    entry.residual = await page.evaluate(facts);
    if (probeOkOpen && entry.residual.exposed) {
      const picked = pickClip(entry.residual.exposed, entry.residual.viewport);
      if (picked) {
        entry.residual.pixels = await measureRegion(page, picked.clip);
        entry.residual.pixelsRegion = { where: picked.name, ...picked.clip };
      }
      // 命中测试：缝隙位置最上层是谁（残字是否被遮罩盖住）
      entry.residual.hitAtGap = await page.evaluate(() => {
        const host = document.querySelector('strat-project-drawer');
        const panel = host?.shadowRoot?.querySelector('.drawer');
        if (!panel) return null;
        const r = panel.getBoundingClientRect();
        const x = Math.max(1, r.left - 4);
        const y = Math.max(1, r.top + 40);
        const hit = document.elementFromPoint(x, y);
        return { x, y, tag: hit?.tagName.toLowerCase() ?? null, role: hit?.getAttribute?.('data-role') ?? null };
      });
    }
    await page.evaluate(removeProbe);
    await sleep(200);

    // ── 遮罩点击 = 关闭抽屉 ──
    const scrimInfo = entry.open.scrim;
    if (scrimInfo) {
      const box = scrimInfo.box;
      const clickX = Math.round(Math.max(2, Math.min(box.right - 8, box.left + box.width - 8)));
      const clickY = Math.round(Math.max(2, Math.min(box.bottom - 8, box.top + 60)));
      await page.mouse.click(clickX, clickY);
      await sleep(700);
      entry.scrimClick = await page.evaluate(() => {
        const host = document.querySelector('strat-project-drawer');
        return {
          hidden: host?.hidden ?? null,
          ariaExpanded: document.querySelector('[data-role="project-drawer-toggle"]')?.getAttribute('aria-expanded') ?? null,
        };
      });
      entry.scrimClick.clickedAt = { x: clickX, y: clickY };
    } else {
      entry.scrimClick = { skipped: '修前没有遮罩元素' };
    }
  } catch (error) {
    entry.failure = String(error).slice(0, 500);
    result.failures.push(`${SIDE}/${lens.key}: ${entry.failure}`);
  }
  await context.close();
  result.lenses[lens.key] = entry;
  const summary = {
    errors: entry.errors?.length ?? 0,
    httpFailures: entry.httpFailures ?? [],
    failure: entry.failure ?? null,
    toggleGapPx: entry.open?.toggleGapPx ?? null,
    focusOrder: entry.open?.focusOrder?.map((f) => f.host) ?? null,
    searchWidth: entry.open?.searchWidth?.width ?? null,
    scrim: entry.open?.scrim ? { top: entry.open.scrim.box.top, z: entry.open.scrim.zIndex } : null,
    residualGap: entry.residual?.residual?.[0]?.gapWidth ?? null,
    residualTail: entry.residual?.residual?.[0]?.tailWidth ?? null,
    closedSpread: entry.closed?.pixels?.spread ?? null,
    openSpread: entry.residual?.pixels?.spread ?? null,
    scrimClick: entry.scrimClick,
  };
  console.log(`${SIDE} ${lens.key}: ${JSON.stringify(summary)}`);
}

await browser.close();
fs.writeFileSync(`${OUT}/facts-${SIDE}.json`, JSON.stringify(result, null, 2));
console.log(`written ${OUT}/facts-${SIDE}.json (failures=${result.failures.length})`);
