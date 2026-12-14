// 本单（mission_1796686831244_6 / R2 mission_1797217185263_4）A/B 取证脚本：
// 任务看板「角色任务」区段缝隙是否画布透底。
//
// 形态：**正式形态 main-entry**（走仓库根的 index.html / src/app/main/main-entry.ts），
//   连自动驾驶专用实例的 service（7724 网关 HTTP + world-sync WS）⇒ 看板里是真实任务结果信封，
//   背后是真实战场画布。
//
// 同数据保证：A / B 两轮连**同一个** service、**同一份**世界快照，只有代码版本不同。
//
// 判据（机器可算，不靠看图）：
//   ① DOM 几何：区段容器（.columns-caption / .columns / .column / .cards / .card）的
//      getBoundingClientRect 与 getComputedStyle(...).backgroundColor / backgroundImage。
//   ② 透底定量：**双标记法** —— 把画布藏掉、页面底色先刷 #ff00ff 再刷 #00ff00，各拍一张；
//      同一像素两次采样之差 = (1-a)·(标记色差) ⇒ 直接解出该像素上「实际绘制的不透明度 a」。
//      a < 1 ⇒ 该像素**没有不透明层挡住**，底下是什么就合成什么（画布透底）。
//   ③ 真实态对照：正常态同一像素 vs「隐藏 HUD 后同一坐标的画布像素」，
//      与 a·面板色 + (1-a)·画布色 的预测值比对 ⇒ 证明底下真是战场画布内容。
//
// R2 改编（相对 task_1797213095214_53 的上一版，见 git 历史）：
//   上版把**所有**探针点放在同一次滚动里采。实测本实例有 744 条任务结果信封：
//   「进行中」列高 502px、列区段之间的缝在滚动 900px 之外 ⇒ 探针落不进视口，
//   上版会把这记成 failures（"探针落在视口外"），拿不到干净的一轮。
//   改为：**逐探针滚动 + 逐探针一组采样**（滚动容器是 .hud-mission-slot，不是 window）。
//   另修：上版「画布参考」把 #battlefield 一起藏了 ⇒ 采到的是页面底色而不是战场画布；
//   本版只藏 HUD 层（.hud-root），战场画布留在原位 ⇒ 采到的才是真画布像素。
//
// 用法：LABEL=a node ab-capture.mjs
//   环境：BOARD_GAP_URL（默认 http://127.0.0.1:7741）、OUT（默认 ./capture）

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const { PNG } = require('pngjs');

const LABEL = process.env.LABEL || 'a';
const URL_BASE = process.env.BOARD_GAP_URL || 'http://127.0.0.1:7741';
const OUT = process.env.OUT || path.join(path.dirname(new URL(import.meta.url).pathname), 'capture');
const VIEWPORTS = [
  { name: 'wide', width: 1400, height: 900 },
  { name: 'narrow', width: 640, height: 900 },
];
const MARK_A = '#ff00ff'; // 标记底色一（洋红）
const MARK_B = '#00ff00'; // 标记底色二（绿）
const MARK_A_RGB = [255, 0, 255];
const MARK_B_RGB = [0, 255, 0];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 读 PNG 缓冲里某点的 RGB。 */
function readPixel(buffer, x, y) {
  const png = PNG.sync.read(buffer);
  const px = Math.round(x);
  const py = Math.round(y);
  if (px < 0 || py < 0 || px >= png.width || py >= png.height) return null;
  const i = (png.width * py + px) << 2;
  return [png.data[i], png.data[i + 1], png.data[i + 2]];
}

/**
 * 页内：把区段几何与探针候选量出来，探针元素存进 window.__boardGapProbes。
 * 每个探针 = { label, el, dy } —— dy 是「探针点相对 el 顶边」的像素偏移。
 */
const GEOMETRY_FN = () => {
  const board = document.querySelector('strat-task-board');
  if (!board || !board.shadowRoot) return null;
  const root = board.shadowRoot;
  const pick = (sel) => root.querySelector(sel);
  const rectOf = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height, top: r.top, bottom: r.bottom, left: r.left, right: r.right };
  };
  const styleOf = (el) => {
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      backgroundColor: cs.backgroundColor,
      backgroundImage: cs.backgroundImage,
      opacity: cs.opacity,
      padding: cs.padding,
      gap: cs.gap,
      gridTemplateColumns: cs.gridTemplateColumns,
    };
  };
  const caption = pick('[data-role="columns-caption"]');
  const columns = pick('[data-role="columns"]');
  const colEls = [...root.querySelectorAll('[data-role="column"]')];
  const cards = [...root.querySelectorAll('.card[data-task-card]')];
  const panel = pick('.panel');
  const backlog = pick('[data-role="backlog"]');

  const capRect = rectOf(caption);
  const colsRect = rectOf(columns);
  const probes = window.__computeProbes();
  window.__boardGapProbes = probes;
  const host = board;
  return {
    panel: { rect: rectOf(panel), style: styleOf(panel) },
    hostPanelToken: getComputedStyle(host).getPropertyValue('--srf-panel').trim(),
    hostPanelOverlayToken: getComputedStyle(host).getPropertyValue('--srf-panel-overlay').trim(),
    hostBgToken: getComputedStyle(host).getPropertyValue('--srf-bg').trim(),
    columnsCaption: { rect: capRect, style: styleOf(caption), text: caption?.textContent?.trim() ?? '' },
    columns: { rect: colsRect, style: styleOf(columns) },
    columnsDetail: colEls.map((el) => ({
      column: el.getAttribute('data-column'),
      open: el.hasAttribute('open'),
      rect: rectOf(el),
      style: styleOf(el),
    })),
    cards: cards.map((el) => ({
      taskId: el.getAttribute('data-task-card'),
      column: el.getAttribute('data-column'),
      open: el.hasAttribute('open'),
      rect: rectOf(el),
      style: styleOf(el),
    })),
    detailOpen: Boolean(pick('[data-role="detail"]')),
    horizontalOverflow: (() => {
      const el = root.querySelector('.panel');
      if (!el) return null;
      return { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, overflow: el.scrollWidth - el.clientWidth };
    })(),
    probeLabels: probes.map((p) => p.label),
  };
};

/**
 * 页内：算出所有「区段缝隙」探针（元素 + 相对偏移）。
 *
 * why 做成**注入页面的脚本**（page.addInitScript）而不是 Node 侧的函数：
 *   page.evaluate 会把函数**源码**搬进页面执行，Node 作用域里的辅助函数不在页面里
 *   （上一轮实测：page.evaluate: ReferenceError: computeProbes is not defined）。
 */
const PROBE_HELPER = `
window.__computeProbes = function () {
  const board = document.querySelector('strat-task-board');
  if (!board || !board.shadowRoot) return [];
  const root = board.shadowRoot;
  const caption = root.querySelector('[data-role="columns-caption"]');
  const columns = root.querySelector('[data-role="columns"]');
  const colEls = [...root.querySelectorAll('[data-role="column"]')];
  const cards = [...root.querySelectorAll('.card[data-task-card]')];
  const backlog = root.querySelector('[data-role="backlog"]');
  const rectOf = (el) => (el ? el.getBoundingClientRect() : null);

  const probes = [];
  const push = (label, el, dy, expect) => { if (el) probes.push({ label, el, dy, expect }); };

  const capRect = rectOf(caption);
  const colsRect = rectOf(columns);
  if (capRect && colsRect) {
    const mid = (capRect.bottom + colsRect.top) / 2;
    push('caption-to-columns', caption, mid - capRect.top, '面板底色（角色任务标题与首列之间的 grid 缝）');
  }
  const colRects = colEls.map((el) => ({ el, r: rectOf(el) })).filter((x) => x.r && x.r.height > 0);
  for (let i = 0; i + 1 < colRects.length; i += 1) {
    const a = colRects[i].r;
    const b = colRects[i + 1].r;
    if (b.top > a.bottom + 0.5) {
      const mid = (a.bottom + b.top) / 2;
      push('column-gap-' + i, colRects[i].el, mid - a.top, '面板底色（两列区段之间的 grid 缝）');
    }
  }
  const cardRects = cards.map((el) => ({ el, r: rectOf(el) })).filter((x) => x.r && x.r.height > 0);
  for (let i = 0; i + 1 < cardRects.length; i += 1) {
    const a = cardRects[i].r;
    const b = cardRects[i + 1].r;
    if (b.top > a.bottom + 0.5 && Math.abs(b.left - a.left) < 4) {
      const mid = (a.bottom + b.top) / 2;
      push('card-gap-' + i, cardRects[i].el, mid - a.top, '面板底色（同一列里两张卡之间的 grid 缝）');
      break;
    }
  }
  const blRect = rectOf(backlog);
  if (blRect && capRect && capRect.top > blRect.bottom + 0.5) {
    const mid = (blRect.bottom + capRect.top) / 2;
    push('backlog-to-caption', backlog, mid - blRect.top, '面板底色（待办区与角色任务标题之间的 grid 缝）');
  }
  return probes;
};
`;

/**
 * 页内：把第 index 个探针滚到可见位置（滚动容器是最近的 overflow:auto/scroll 祖先），
 * 返回该探针在视口里的坐标。
 *
 * why 每次都重算探针（不沿用 GEOMETRY_FN 里存下的元素引用）：
 *   world-sync 推新快照会让看板整块重画 ⇒ 上一次量到的卡片元素已脱树，
 *   脱树元素的 getBoundingClientRect() 全是 0 ⇒ 探针会落到视口外的空白处
 *   （上一轮实测：wide 视口的 card-gap-0 探针落到 x=4、alpha 量成 0，是假读数）。
 */
const SCROLL_PROBE_FN = (index) => {
  const probes = window.__computeProbes();
  window.__boardGapProbes = probes;
  const probe = probes[index];
  if (!probe) return null;
  const el = probe.el;
  const r = el.getBoundingClientRect();
  const pointY = r.top + probe.dy;
  // 找最近的、可滚动的祖先（看板面板装在 .hud-mission-slot 里，window 本身不滚）
  let scroller = el.getRootNode().host;
  while (scroller && scroller.parentElement) {
    const cs = getComputedStyle(scroller);
    if (/(auto|scroll)/.test(cs.overflowY) && scroller.scrollHeight > scroller.clientHeight + 1) break;
    scroller = scroller.parentElement;
  }
  if (scroller && scroller.scrollHeight > scroller.clientHeight + 1) {
    const sr = scroller.getBoundingClientRect();
    scroller.scrollTop += pointY - (sr.top + sr.height / 2);
  } else {
    window.scrollTo(0, window.scrollY + (pointY - window.innerHeight / 2));
  }
  const after = el.getBoundingClientRect();
  return {
    label: probe.label,
    expect: probe.expect,
    x: Math.round(after.left + Math.min(24, Math.max(4, after.width / 2))),
    y: Math.round(after.top + probe.dy),
    scroller: scroller?.className?.toString?.() ?? null,
    elementRect: { x: after.x, y: after.y, w: after.width, h: after.height },
  };
};

/**
 * 等页面「主线程可响应」。
 *
 * why 需要：真实实例里有 17 个角色，主线程要把每个角色的形象合成（逐层取图 + 合成 + 像素读回）
 *   做完才腾得出来 —— 那段时间里任何 Runtime.evaluate / waitForFunction 都排在后面等。
 *   这里用 CDP 的 Runtime.evaluate 直接探（比 Playwright 的 waitForFunction 更底层），
 *   每 3 秒探一次，探到就返回。
 */
async function waitResponsive(page, cdp, timeoutMs = 900000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await Promise.race([
        cdp.send('Runtime.evaluate', { expression: '1+1', returnByValue: true }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('probe timeout')), 4000)),
      ]);
      if (r && r.result && r.result.value === 2) return Date.now();
    } catch {
      // 还被占着 —— 继续等
    }
    await sleep(3000);
  }
  throw new Error('页面主线程在预算内没有恢复可响应');
}

/** 冻结动画循环：让世界画布停在最后一帧 —— 取证期间像素不再漂移，两次标记采样才可比。 */
async function freezeRaf(page) {
  await page.evaluate(() => {
    if (window.__boardGapRafFrozen) return;
    window.__boardGapRafFrozen = true;
    window.requestAnimationFrame = () => 0;
  });
}

async function openBoard(page) {
  // 看板出现 + 有卡片
  await page.waitForFunction(() => {
    const board = document.querySelector('strat-task-board');
    if (!board || !board.shadowRoot) return false;
    return board.shadowRoot.querySelectorAll('.card[data-task-card]').length > 0;
  }, null, { timeout: 600000, polling: 2000 });
  // 展开所有列（区段之间的缝只有在多列同屏时才有）
  await page.evaluate(() => {
    const root = document.querySelector('strat-task-board')?.shadowRoot;
    if (!root) return;
    for (const col of root.querySelectorAll('[data-role="column"]')) {
      if (!col.hasAttribute('open')) col.querySelector('summary')?.click();
    }
  });
  await sleep(600);
  // 点开一张卡（进行中列优先），进展开态
  await page.evaluate(() => {
    const root = document.querySelector('strat-task-board')?.shadowRoot;
    if (!root) return;
    const cards = [...root.querySelectorAll('.card[data-task-card]')];
    const target =
      cards.find((c) => c.getAttribute('data-column') === 'running' && !c.hasAttribute('open')) ||
      cards.find((c) => !c.hasAttribute('open')) ||
      cards[0];
    target?.querySelector('summary')?.click();
  });
  // 详情是异步拉取（GET /result）——等它落地
  await page.waitForFunction(() => {
    const root = document.querySelector('strat-task-board')?.shadowRoot;
    return Boolean(root?.querySelector('[data-role="detail"]'));
  }, null, { timeout: 60000 });
  await sleep(800);
}

/** 采一组：正常态 + 画布参考 + 双标记。 */
async function sampleGroup(page, probe, outDir, label, vpName) {
  const shot = async (name) => {
    const p = path.join(outDir, name);
    await page.screenshot({ path: p });
    return fs.readFileSync(p);
  };

  const fullBuf = await shot(`${label}-${vpName}-${probe.label}-normal.png`);
  // 画布参考：**只藏 HUD 层**，战场画布留在原位 ⇒ 同一坐标采到的是真画布像素。
  // why 不用 document.querySelector('.hud-root')：HUD 装在 shadow root 里，
  // document 里查不到 ⇒ 上一轮「藏 HUD」等于没藏，采到的还是面板像素（假对照）。
  // 这里从看板自身往上爬出所有 shadow root，藏到最外层宿主为止。
  const hudInfo = await page.evaluate(() => {
    const board = document.querySelector('strat-task-board');
    let node = board;
    const chain = [];
    while (node) {
      chain.push(node.tagName + (node.className ? '.' + String(node.className).split(' ').join('.') : ''));
      const root = node.getRootNode();
      if (root && root.host) node = root.host;
      else break;
    }
    const top = node;
    if (top && top !== document.body && top !== document.documentElement) top.style.visibility = 'hidden';
    return { chain, hidden: top?.tagName ?? null };
  });
  await sleep(600);
  const canvasBuf = await shot(`${label}-${vpName}-${probe.label}-canvas-ref.png`);
  await page.evaluate(() => {
    const board = document.querySelector('strat-task-board');
    let node = board;
    while (node) {
      const root = node.getRootNode();
      if (root && root.host) node = root.host;
      else break;
    }
    if (node && node !== document.body && node !== document.documentElement) node.style.visibility = '';
  });
  await sleep(400);
  probe.hudChain = hudInfo;

  const markerShots = {};
  for (const [name, color] of [['markA', MARK_A], ['markB', MARK_B]]) {
    await page.evaluate((c) => {
      const bf = document.querySelector('#battlefield');
      if (bf) bf.style.visibility = 'hidden';
      document.documentElement.style.background = c;
      document.body.style.background = c;
    }, color);
    await sleep(600);
    markerShots[name] = await shot(`${label}-${vpName}-${probe.label}-${name}.png`);
  }
  await page.evaluate(() => {
    document.documentElement.style.background = '';
    document.body.style.background = '';
    const bf = document.querySelector('#battlefield');
    if (bf) bf.style.visibility = '';
  });
  await sleep(300);
  return { fullBuf, canvasBuf, markerShots };
}

async function run() {
  fs.mkdirSync(OUT, { recursive: true });
  const failures = [];
  const results = { label: LABEL, url: URL_BASE, viewports: [] };

  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-gl=swiftshader', '--enable-unsafe-swiftshader'],
  });

  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    await page.addInitScript({ content: PROBE_HELPER });
    const pageErrors = [];
    const pageWarnings = [];
    page.on('pageerror', (e) => pageErrors.push(String(e?.message ?? e)));
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = `console: ${msg.text()}`;
      // why 把「资源 404」记成 warning 而不是 failure：
      //   本实例有角色的素材在盘上缺失（角色形象回落占位图，探针日志里看得到
      //   「素材全缺失，回落占位形象」），这是**存量资产问题**、与看板缝隙无关，
      //   也不是本单能改的（assets/ 与 src/world 都在禁区）。记进 failures 会把
      //   「取证本身有没有跑干净」和「实例有没有资源缺失」两件事混在一起。
      if (/Failed to load resource/i.test(text)) pageWarnings.push(text);
      else pageErrors.push(text);
    });

    // waitUntil 'commit'：模块图加载 + 角色形象合成会把主线程占满很久（真实实例 17 个角色），
    // 'domcontentloaded' 会一直等在那儿。真正要等的是「看板出卡片」，见 openBoard。
    await page.goto(`${URL_BASE}/?stratix-remote=1`, { waitUntil: 'commit', timeout: 90000 });
    const cdp = await context.newCDPSession(page);
    const responsiveAt = await waitResponsive(page, cdp);
    console.log(`[${LABEL}/${vp.name}] 主线程恢复可响应于 ${responsiveAt}ms（起算自脚本开始）`);
    await sleep(4000); // 等 world-sync 首帧快照
    await openBoard(page);
    await sleep(3000);
    await freezeRaf(page);
    await sleep(1000);

    const geometry = await page.evaluate(GEOMETRY_FN);
    if (!geometry) {
      failures.push(`${vp.name}: 看板 shadowRoot 不存在，量不到几何`);
    }
    const probeLabels = geometry?.probeLabels ?? [];

    // ① 整屏 + 看板裁剪（给人看）
    await page.screenshot({ path: path.join(OUT, `${LABEL}-${vp.name}-full.png`) });
    const clip = await page.evaluate(() => {
      const root = document.querySelector('strat-task-board')?.shadowRoot;
      const el = root?.querySelector('.panel');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const x = Math.max(0, r.x - 4);
      const y = Math.max(0, r.y - 4);
      return { x, y, width: Math.min(window.innerWidth - x, r.width + 8), height: Math.min(window.innerHeight - y, r.height + 8) };
    });
    if (clip) await page.screenshot({ path: path.join(OUT, `${LABEL}-${vp.name}-board.png`), clip });

    // ② 逐探针：滚动 → 采样 → 解算
    const panelColor = (() => {
      const bg = geometry?.panel?.style?.backgroundColor ?? '';
      const m = bg.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const parts = m[1].split(',').map((s) => Number(s.trim()));
      return { rgb: [parts[0], parts[1], parts[2]], alpha: parts.length > 3 ? parts[3] : 1 };
    })();

    const probeResults = [];
    for (let i = 0; i < probeLabels.length; i += 1) {
      const probe = await page.evaluate(SCROLL_PROBE_FN, i);
      if (!probe) {
        failures.push(`${vp.name}: 探针 ${probeLabels[i]} 定位不到`);
        continue;
      }
      await sleep(400);
      if (probe.x < 0 || probe.y < 0 || probe.x >= vp.width || probe.y >= vp.height) {
        failures.push(`${vp.name}: 探针 ${probe.label} 滚动后仍落在视口外（${probe.x},${probe.y}）`);
        continue;
      }
      const { fullBuf, canvasBuf, markerShots } = await sampleGroup(page, probe, OUT, LABEL, vp.name);
      const pMarkA = readPixel(markerShots.markA, probe.x, probe.y);
      const pMarkB = readPixel(markerShots.markB, probe.x, probe.y);
      const pNormal = readPixel(fullBuf, probe.x, probe.y);
      const pCanvas = readPixel(canvasBuf, probe.x, probe.y);
      if (!pMarkA || !pMarkB || !pNormal || !pCanvas) {
        failures.push(`${vp.name}: 探针 ${probe.label} 像素读不出`);
        continue;
      }
      // p = a·P + (1-a)·M  ⇒  (1-a) = (pA - pB) / (MA - MB)
      const num = [0, 1, 2].map((k) => pMarkA[k] - pMarkB[k]);
      const den = [0, 1, 2].map((k) => MARK_A_RGB[k] - MARK_B_RGB[k]);
      const ch = den.map((d, k) => [Math.abs(d), k]).sort((x, y) => y[0] - x[0])[0][1];
      const oneMinusA = num[ch] / den[ch];
      const alpha = 1 - oneMinusA;
      let predicted = null;
      let residual = null;
      if (panelColor) {
        predicted = [0, 1, 2].map((k) => Math.round(alpha * panelColor.rgb[k] + (1 - alpha) * pCanvas[k]));
        residual = Math.max(...[0, 1, 2].map((k) => Math.abs(predicted[k] - pNormal[k])));
      }
      probeResults.push({
        label: probe.label,
        expect: probe.expect,
        scroller: probe.scroller,
        hudChain: probe.hudChain,
        x: probe.x,
        y: probe.y,
        panelColor,
        pixelNormal: pNormal,
        pixelCanvasRef: pCanvas,
        pixelMarkA: pMarkA,
        pixelMarkB: pMarkB,
        alphaMeasured: Number(alpha.toFixed(4)),
        bleedRatio: Number((1 - alpha).toFixed(4)),
        predictedFromCanvas: predicted,
        residualMax: residual === null ? null : Number(residual.toFixed(2)),
        showsCanvas: alpha < 0.99,
      });
    }

    results.viewports.push({
      viewport: vp,
      pageErrors: pageErrors.slice(0, 20),
      pageWarnings: pageWarnings.slice(0, 20),
      geometry,
      probes: probeResults,
    });
    if (pageErrors.length > 0) failures.push(`${vp.name}: 页面有 ${pageErrors.length} 条错误`);
    if (pageWarnings.length > 0) console.log(`[${LABEL}/${vp.name}] 资源类告警 ${pageWarnings.length} 条（不计 failure）：${pageWarnings[0]}`);
    await context.close();
  }

  await browser.close();
  results.failures = failures;
  fs.writeFileSync(path.join(OUT, `ab-capture-${LABEL}.json`), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({
    label: LABEL,
    failures,
    probes: results.viewports.map((v) => ({
      viewport: `${v.viewport.width}x${v.viewport.height}`,
      panelBg: v.geometry?.panel?.style?.backgroundColor ?? null,
      panelBgImage: v.geometry?.panel?.style?.backgroundImage ?? null,
      srfPanelToken: v.geometry?.hostPanelToken ?? null,
      srfPanelOverlayToken: v.geometry?.hostPanelOverlayToken ?? null,
      srfBgToken: v.geometry?.hostBgToken ?? null,
      overflow: v.geometry?.horizontalOverflow ?? null,
      probes: v.probes.map((p) => ({
        label: p.label,
        alpha: p.alphaMeasured,
        bleed: p.bleedRatio,
        residual: p.residualMax,
        normal: p.pixelNormal,
        canvas: p.pixelCanvasRef,
      })),
    })),
  }, null, 2));
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
