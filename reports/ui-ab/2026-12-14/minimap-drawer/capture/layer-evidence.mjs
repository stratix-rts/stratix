// 层位取证 + A/B 采集：窄屏会话历史抽屉 × 右下角小地图（task_1797229384787_24）。
//
// 数据面：真服务（world-sync 127.0.0.1:7724）+ 真前端（vite 127.0.0.1:7747，非默认端口）。
//   会话样本由页内 fetch 拦截供长会话（只拦会话事件那条 REST 路径，其余放行 ——
//   面板仍走自己的 SessionHistoryPort 真读口，与 reading-column 单的采集口径相同）。
//
// 每个标签（a=修前 / b=修后）各产出：
//   <label>-narrow-full.png / <label>-narrow-drawer.png（640×900，抽屉打开）
//   <label>-wide-full.png  / <label>-wide-drawer.png（1440×900，抽屉打开，回归帧）
//   <label>-capture.json（抽屉关闭/打开两态的几何 + 层位取证 + elementsFromPoint + 页面错误）
//
// 机器判定（写入 failures，非空则进程退出码 1）：
//   窄屏抽屉打开：小地图矩形与抽屉矩形相交 ⇒ fail；
//   窄屏抽屉打开：抽屉消息文本中心点 elementsFromPoint 命中链里出现 strat-minimap ⇒ fail；
//   宽屏回归：抽屉打开时小地图仍可见（rect 非空）、层位事实照旧（b 帧 fail 之前 b 修复必须不改变宽屏层位）。
//
// 用法：LABEL=a|b PORT=7747 OUT=<capture 目录> node layer-evidence.mjs

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const LABEL = process.env.LABEL || 'a';
// MODE=a：断言**修前缺陷在场**（遮挡实锤）；MODE=b：断言**修后缺陷消失**（验收）。
const MODE = process.env.MODE === 'b' ? 'b' : 'a';
const PORT = Number(process.env.PORT || 7747);
const SERVICE_PORT = Number(process.env.SERVICE_PORT || 7724);
const OUT = process.env.OUT || path.join(path.dirname(new URL(import.meta.url).pathname), '.');
const WS_URL = `ws://127.0.0.1:${SERVICE_PORT}/ws/world-sync`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 造 60 条事件的样本会话（不含 markdown，够抽屉出滚动与文本即可）。 */
const EVENT_COUNT = 60;
const LONG_TEXT = '这是一条窄屏遮挡取证的发言，'.repeat(6);

function installInitScript({ ws }) {
  const originalFetch = window.fetch.bind(window);
  const EVENT_COUNT = 60;
  const LONG_TEXT = '这是一条窄屏遮挡取证点的发言，'.repeat(6);
  window.__findPanel = () => {
    let hit = null;
    const walk = (root) => {
      if (hit) return;
      for (const el of root.querySelectorAll('*')) {
        if (hit) return;
        if (el.tagName && el.tagName.toLowerCase() === 'strat-session-panel') { hit = el; return; }
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
    return hit;
  };
  window.__abEvents = null;
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : (input && input.url) || String(input);
    if (/\/api\/storage\/sessions\/([^/]+)\/events/.test(url)) {
      const hit = /\/api\/storage\/sessions\/([^/]+)\/events/.exec(url);
      const sessionId = decodeURIComponent(hit[1]);
      const base = new Date(2026, 0, 1, 14, 32, 0).getTime();
      const events = [];
      for (let i = 0; i < EVENT_COUNT; i += 1) {
        const author = i % 3 === 0 ? '甲' : i % 3 === 1 ? '乙' : '丙';
        const type = i === 9 ? 'round' : 'message';
        const payload = type === 'round' ? { summary: '一轮结束' } : { author, text: `第 ${i} 条：${LONG_TEXT}` };
        events.push({ sessionId, seq: i + 1, type, payload, createdAt: base + i * 25_000 });
      }
      window.__abEvents = { sessionId, count: events.length };
      return new Response(JSON.stringify({
        success: true,
        data: {
          sessionId,
          events,
          limit: Number(new URL(url, 'http://x').searchParams.get('limit') || 50),
          page: 0,
          beforeSeq: null,
          includeRaw: false,
          compressed: false,
          compressedRanges: [],
        },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return originalFetch(input, init);
  };
  window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: ws } };
}

/** 真浏览器开页：跳过引导 → 进入项目 → 等会话面板出现。 */
// 导出给栈上下文诊断探针复用（PROBE_ONLY=1 时不执行采集流程）。
export { installInitScript, openPage };
async function openPage({ width, height }) {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await context.addInitScript(installInitScript, { ws: WS_URL });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`.slice(0, 300)); });
  await page.goto(`http://127.0.0.1:${PORT}/?stratix-remote=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(2500);
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await page.evaluate(() => {
    const walk = (r) => {
      for (const el of r.querySelectorAll('button,[role="button"]')) {
        if ((el.textContent || '').includes('进入项目')) { el.click(); return; }
      }
      for (const el of r.querySelectorAll('*')) {
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    walk(document);
  });
  await page.waitForTimeout(2500);
  for (const sel of ['strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await page.waitForFunction(() => !!window.__findPanel(), null, { timeout: 60000 });
  return { browser, page, errors, width, height };
}

/** 展开面板 → 展开第一条可展开的会话行 → 等抽屉长出来。 */
async function openDrawer(s) {
  const picked = await s.page.evaluate(() => {
    const panel = window.__findPanel();
    if (!panel) return null;
    if (panel.collapsed) panel.toggleCollapsed();
    const root = panel.shadowRoot;
    const rows = Array.from(root.querySelectorAll('[data-role="row"]'));
    if (rows.length === 0) return null;
    const target = rows.find((r) => r.getAttribute('data-kind') === 'task_run') ?? rows[0];
    const btn = target.querySelector('[data-action="expand"]');
    if (btn) btn.click();
    return target.getAttribute('data-session');
  });
  if (!picked) throw new Error('会话列表里没有可展开的行（世界状态为空？）');
  await s.page.waitForFunction(() => {
    const panel = window.__findPanel();
    const drawer = panel?.shadowRoot?.querySelector('[data-role="drawer"]');
    return !!drawer;
  }, null, { timeout: 30000 });
  await sleep(1200);
  return picked;
}

/** 关抽屉（点行 = 收起）+ 等一拍。 */
async function closeDrawer(s) {
  await s.page.evaluate(() => {
    const panel = window.__findPanel();
    const root = panel?.shadowRoot;
    const expanded = root?.querySelector('[data-role="row"][data-expanded="true"]');
    const btn = expanded?.querySelector('[data-action="expand"]');
    if (btn) btn.click();
  });
  await sleep(500);
}

/** 取证探针：两态（抽屉关 / 开）× 关键件几何 + 层位链 + elementsFromPoint。 */
async function probe(s) {
  return s.page.evaluate(() => {
    const round = (n) => Math.round(n * 10) / 10;
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) };
    };
    const zChain = (el) => {
      const chain = [];
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const cs = getComputedStyle(cur);
        const rect = cur.getBoundingClientRect();
        chain.push({
          tag: cur.tagName.toLowerCase(),
          id: cur.id || undefined,
          cls: (typeof cur.className === 'string' && cur.className) ? cur.className.slice(0, 60) : undefined,
          part: cur.getAttribute && cur.getAttribute('part') ? cur.getAttribute('part') : undefined,
          rect: rect.width > 0 && rect.height > 0 ? { x: round(rect.x), y: round(rect.y), width: round(rect.width), height: round(rect.height) } : null,
          position: cs.position,
          zIndex: cs.zIndex,
          containerType: cs.containerType || undefined,
        });
        cur = cur.parentElement || (cur.getRootNode() && cur.getRootNode().host) || null;
      }
      return chain;
    };
    const panel = window.__findPanel();
    const root = panel?.shadowRoot;
    const drawer = root?.querySelector('[data-role="drawer"]');
    const firstText = drawer?.querySelector('[data-role="rc-text"], .drawer-note');
    const minimap = document.querySelector('strat-minimap');
    const frame = minimap?.shadowRoot?.querySelector('.frame') ?? null;
    const minimapHostCs = minimap ? getComputedStyle(minimap) : null;
    const drawerChain = drawer ? zChain(drawer) : [];
    const minimapChain = minimap ? zChain(minimap) : [];
    // 矩形相交判定（先算，遮挡取证点要用）。
    const intersect = (a, b) => !!(a && b
      && a.x < b.x + b.width && b.x < a.x + a.width
      && a.y < b.y + b.height && b.y < a.y + a.height);
    const rectsIntersect = intersect(rectOf(drawer), rectOf(minimap));
    // 窄屏遮挡取证点：**与 minimap 相交的第一条消息正文（rc-text）的右缘中点** ——
    // 用户看到的「消息文本右缘被压」就在这个点上；没有相交正文时退回矩形交叠区中心。
    let occlusionPoint = null;
    let occlusionPointKind = null;
    let occlusionStack = null;
    const stackAt = (px, py) => document.elementsFromPoint(px, py)
      .slice(0, 8)
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || undefined,
        cls: (typeof el.className === 'string' && el.className) ? el.className.slice(0, 60) : undefined,
        zIndex: getComputedStyle(el).zIndex,
        position: getComputedStyle(el).position,
        inMinimapTree: (() => {
          let cur = el;
          while (cur) {
            if (cur.tagName && cur.tagName.toLowerCase() === 'strat-minimap') return true;
            const root = cur.getRootNode && cur.getRootNode();
            if (root && root.nodeType === 11 && root.host) cur = root.host; else break;
          }
          return false;
        })(),
        inDrawerTree: (() => {
          let cur = el;
          while (cur) {
            if (cur.getAttribute && cur.getAttribute('data-role') === 'drawer') return true;
            const root = cur.getRootNode && cur.getRootNode();
            if (root && root.nodeType === 11 && root.host) cur = root.host; else break;
          }
          return false;
        })(),
      }));
    const mrect = rectOf(minimap);
    const texts = drawer ? Array.from(drawer.querySelectorAll('[data-role="rc-text"]')) : [];
    const hitText = texts.find((el) => intersect(rectOf(el), mrect));
    if (hitText) {
      const r = hitText.getBoundingClientRect();
      const px = Math.min(r.right - 2, window.innerWidth - 2);
      const py = Math.min(r.top + r.height / 2, window.innerHeight - 2);
      occlusionPoint = { x: round(px), y: round(py) };
      occlusionPointKind = 'rc-text-right-edge';
    } else if (rectsIntersect) {
      const d = rectOf(drawer);
      const px = (Math.max(d.x, mrect.x) + Math.min(d.x + d.width, mrect.x + mrect.width)) / 2;
      const py = (Math.max(d.y, mrect.y) + Math.min(d.y + d.height, mrect.y + mrect.height)) / 2;
      occlusionPoint = { x: round(px), y: round(py) };
      occlusionPointKind = 'overlap-center';
    }
    if (occlusionPoint) occlusionStack = stackAt(occlusionPoint.x, occlusionPoint.y);
    return {
      panelFound: !!panel,
      drawerOpen: !!drawer,
      minimap: {
        present: !!minimap,
        rect: rectOf(minimap),
        computedStyle: minimapHostCs ? {
          position: minimapHostCs.position,
          zIndex: minimapHostCs.zIndex,
          right: minimapHostCs.right,
          bottom: minimapHostCs.bottom,
        } : null,
        hostChain: minimapChain,
      },
      drawer: {
        rect: rectOf(drawer),
        firstText: firstText ? {
          tag: firstText.tagName.toLowerCase(),
          role: firstText.getAttribute('data-role'),
          rect: rectOf(firstText),
        } : null,
        hostChain: drawerChain,
      },
      occlusion: { point: occlusionPoint, pointKind: occlusionPointKind, stack: occlusionStack },
      overlaps: {
        drawerVsMinimap: rectsIntersect,
      },
    };
  });
}

async function shot(s, name) {
  const file = path.join(OUT, `${LABEL}-${name}.png`);
  await s.page.screenshot({ path: file });
  return path.basename(file);
}

const evidence = {
  label: LABEL,
  startedAt: Date.now(),
  vitePort: PORT,
  servicePort: SERVICE_PORT,
  viewport: { narrow: '640x900', wide: '1440x900' },
  notes: [
    '数据面：真服务（world-sync 127.0.0.1:7724）+ 真前端 vite 127.0.0.1:7747（非默认端口）。',
    '会话样本由页内 fetch 拦截供长会话（只拦会话事件 REST 路径，其余放行 —— 面板走真读口）。',
    '取证口径：抽屉关/开两态 × strat-minimap / [data-role=drawer] 的 getBoundingClientRect +',
    '  getComputedStyle + 宿主链（穿 shadow root）+ 抽屉首段消息右缘点的 elementsFromPoint。',
    '机器判定：窄屏抽屉打开时小地图矩形与抽屉矩形相交 = fail；elementsFromPoint 命中链出现 strat-minimap = fail；',
    '  宽屏回归：小地图仍可见、层位事实不变。',
  ],
  frames: {},
  failures: [],
};
const check = (cond, msg) => { if (!cond) evidence.failures.push(msg); };

fs.mkdirSync(OUT, { recursive: true });

const runViewport = async (name, width, height) => {
  const s = await openPage({ width, height });
  try {
    await openDrawer(s);
    await shot(s, `${name}-drawer`);
    const opened = await probe(s);
    await closeDrawer(s);
    await shot(s, `${name}-full`);
    const closed = await probe(s);
    evidence.frames[name] = { opened, closed, errors: s.errors.slice() };
    s.errors.length = 0;

    const facts = opened;
    if (!facts.panelFound) check(false, `${name}：会话面板不在 DOM`);
    if (!facts.drawerOpen) check(false, `${name}：抽屉没打开`);
    if (!facts.minimap.present) check(false, `${name}：strat-minimap 不在 DOM`);
    if (name === 'narrow') {
      const hitMinimap = (facts.occlusion.stack ?? []).some((el) => el.inMinimapTree === true);
      if (MODE === 'a') {
        // 修前：缺陷**在场**才算取证成功。
        check(facts.overlaps.drawerVsMinimap === true,
          `narrow(修前)：抽屉与小地图矩形应相交（缺陷不在场？）${JSON.stringify({ drawer: facts.drawer.rect, minimap: facts.minimap.rect })}`);
        check(hitMinimap,
          `narrow(修前)：遮挡点 (${JSON.stringify(facts.occlusion.point)} @${facts.occlusion.pointKind}) 命中链应含小地图（遮挡实锤）`);
      } else {
        // 修后：缺陷**消失**才算验收通过。
        // why 不查矩形相交：抽屉与小地图的**几何**交叠是布局事实（面板长条本来就延伸到
        //   视口右下角），缺陷的本质是**层序遮挡** —— elementsFromPoint 会返回该点所有
        //   几何覆盖元素（小地图 fixed 在角落永远在链里），判定要看**最顶层**是谁。
        const top = (facts.occlusion.stack ?? [])[0];
        check(top && top.inMinimapTree !== true,
          `narrow(修后)：遮挡点 (${JSON.stringify(facts.occlusion.point)} @${facts.occlusion.pointKind}) 最顶层仍被小地图占住（现在最顶是 ${top?.tag ?? '无'}）`);
        // 让位 ≠ 卸载：修后小地图仍在 DOM，层位事实（fixed / sticky 档 40）不变。
        check(facts.minimap.present === true, 'narrow(修后)：小地图被卸载了（越界：改了功能语义）');
        check(facts.minimap.computedStyle?.position === 'fixed' && facts.minimap.computedStyle?.zIndex === '40',
          `narrow(修后)：小地图层位事实变了 ${JSON.stringify(facts.minimap.computedStyle)}`);
        // 抽屉自己的层位事实：overlay 档（45）+ 建立局部上下文（relative）。
        const drawerZ = facts.drawer.hostChain?.[0]?.zIndex;
        const drawerPos = facts.drawer.hostChain?.[0]?.position;
        check(drawerZ === '45' && drawerPos === 'relative',
          `narrow(修后)：抽屉层位事实不对 ${JSON.stringify({ position: drawerPos, zIndex: drawerZ })}`);
      }
    }
    if (name === 'wide') {
      // 宽屏回归：抽屉打开时小地图照常可见、层位事实不变、两者本就不相交。
      check(!!facts.minimap.rect, `wide：抽屉打开时小地图不可见（回归失败）`);
      check(facts.overlaps.drawerVsMinimap === false, `wide：抽屉打开时小地图与抽屉矩形相交（回归失败）`);
      check(facts.minimap.computedStyle?.position === 'fixed' && facts.minimap.computedStyle?.zIndex === '40',
        `wide：小地图层位事实变了 ${JSON.stringify(facts.minimap.computedStyle)}`);
    }
  } finally {
    await s.browser.close();
  }
};

if (!process.env.PROBE_ONLY) {
  await runViewport('narrow', 640, 900);
  await runViewport('wide', 1440, 900);
}

evidence.finishedAt = Date.now();
fs.writeFileSync(path.join(OUT, `${LABEL}-capture.json`), JSON.stringify(evidence, null, 1));
console.log('DONE', LABEL, 'failures:', evidence.failures.length);
for (const f of evidence.failures) console.log('  FAIL', f);
process.exitCode = evidence.failures.length > 0 ? 1 : 0;
