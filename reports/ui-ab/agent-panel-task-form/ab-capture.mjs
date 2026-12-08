#!/usr/bin/env node
/**
 * Agent 面板 A/B 取证 · 派任务表单滚入（mission_1796740696927_17）：照抄
 * reports/ui-ab/agent-panel-s2/ab-capture.mjs 的同一套（world-sync 假服务 + 同数据 + 几何探针 + 真浏览器），
 * 只换交互路径与量什么。
 *
 * 交互路径（两版逐字相同；全部真鼠标坐标点击 —— 不用会自动滚屏的 locator.click()）：
 *   1. 另开一条 world-sync 连接发 `unit.select`（set = [unit_alpha]）→ **详情态**：先量「派任务」按钮
 *      自己的位置（必须本来就在视口内、点得到；否则直接设 scrollTop 对位并如实记录）；
 *   2. 真鼠标点详情区「派任务」→ **表单 · 打开**：不滚动，读表单 / 三个输入框 / 派发 / 取消的矩形、
 *      中心点命中、各层滚动容器的 scrollTop；
 *   3. 打开后等满 2 秒 → **表单 · 统计已回**（夹具的统计读口延迟 600ms）：再读一次按钮位置；
 *   4. 真鼠标点「流水线」→ **流水线模式**；点第一个预设 → **预设**；点「自定义两站」→ **自定义**；
 *      点「单任务」→ **单任务（切回）**：各读一次（表单高度变了之后按钮在不在视口内）；
 *   5. 真鼠标点「取消」→ **表单收起**（按钮出视口时改程序化点击收场；真鼠标点了却没关上 —— 中心点被别的层盖住 ——
 *      则记 `swallowed: true` 并同样程序化点击收场）；
 *   6. `POST /__ab/broadcast` 一次 → 等面板重画 → 比滚动位（广播不许拽滚动）；
 *   7. 另一条连接发 `unit.select` 还原首帧选择集。
 *
 * 用法：node ab-capture.mjs <out-dir> <label> <base-url> <fixture-http-base>
 *   例：node ab-capture.mjs /tmp/tf-capture before http://127.0.0.1:7882 http://127.0.0.1:7881
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');
const { WebSocket } = require('ws');

const [OUT, LABEL, BASE, FIX_HTTP] = process.argv.slice(2);
if (!OUT || !LABEL || !BASE || !FIX_HTTP) {
  console.error('usage: node ab-capture.mjs <out-dir> <label> <base-url> <fixture-http-base>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 镜头档位：宽屏（1440×900 = 派发落到首屏外的那一档）+ 窄屏。与 S1 / S2 同档。 */
const LENSES = [
  { key: 'wide', width: 1440, height: 900, scale: 2 },
  { key: 'narrow', width: 640, height: 1200, scale: 2 },
];
const INITIAL_SELECTION = ['unit_alpha', 'unit_bravo', 'unit_gamma'];

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const report = { capturedAt: new Date().toISOString(), label: LABEL, base: BASE, lenses: {} };

// 任何一步抛错也要关浏览器（否则 crashpad 子进程残留）。
try {
for (const lens of LENSES) {
  const context = await browser.newContext({
    viewport: { width: lens.width, height: lens.height },
    deviceScaleFactor: lens.scale,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|net::ERR_|status of 404|status of 5\d\d/.test(m.text())) {
      errors.push(`console: ${m.text().slice(0, 200)}`);
    }
  });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  // Agent 侧栏挂上（组合根装配完成）
  await page.waitForFunction(
    () => document.querySelector('strat-agent-panel') !== null,
    null,
    { timeout: 120000 },
  );
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      const rows = root?.querySelectorAll('.row');
      return !!rows && rows.length >= 3;
    },
    null,
    { timeout: 120000 },
  );
  await sleep(800);
  // 相机停在全景时 HTML 会挂 `data-rts-overview="true"` —— 窄屏（≤720px）下那条媒体查询会把左栏
  // **藏掉**（看不见就没法量几何）。两版都摘掉这个属性：条件对称，量的仍是同一块面板。
  const clearOverview = () =>
    page.evaluate(() => {
      document.documentElement.removeAttribute('data-rts-overview');
    });
  await clearOverview();
  await sleep(400);

  const lensReport = { states: {}, errors };

  /** 进 shadow DOM 量：侧栏本体就是 Shadow DOM，几何在里面测才是真的。全程不滚动。 */
  const measure = (phase) =>
    page.evaluate((phase) => {
      const host = document.querySelector('strat-agent-panel');
      if (!host) return { phase, missing: true };
      const root = host.shadowRoot;
      const q = (sel) => root?.querySelector(sel) ?? null;
      const round = (n) => Math.round(n * 10) / 10;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const rectOf = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height), bottom: round(r.bottom), right: round(r.right) };
      };
      /** 中心点命中：明文 DOM 的第一命中必须是宿主（shadow 内容对 document 不可见），shadow 内第一命中必须落在它里面。 */
      const centerHit = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        const lightTop = document.elementsFromPoint(x, y)[0] ?? null;
        const shadowTop = root?.elementsFromPoint(x, y)?.[0] ?? null;
        const lightOnHost = !!lightTop && (lightTop === host || host.contains(lightTop));
        const shadowInside = !!shadowTop && (shadowTop === el || el.contains(shadowTop));
        return {
          cx: round(x),
          cy: round(y),
          lightTop: lightTop ? lightTop.tagName.toLowerCase() : null,
          shadowTop: shadowTop ? shadowTop.tagName.toLowerCase() : null,
          lightOnHost,
          shadowInside,
          hit: lightOnHost && shadowInside,
        };
      };
      const inViewport = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= vh && r.right <= vw;
      };
      const probe = (el) =>
        el
          ? {
              display: getComputedStyle(el).display,
              hidden: el.hidden,
              rect: rectOf(el),
              inViewport: inViewport(el),
              center: centerHit(el),
            }
          : null;
      const track = (node) =>
        node
          ? {
              scrollTop: round(node.scrollTop),
              scrollHeight: node.scrollHeight,
              clientHeight: node.clientHeight,
              overflowY: getComputedStyle(node).overflowY,
            }
          : null;
      const el = (role) => q(`[data-role="${role}"]`);
      const form = el('task-form');
      /** 表单往上（穿过 shadow 边界到文档根）所有 scrollTop / scrollLeft ≠ 0 的祖先：面板外的层被滚了也要现形。 */
      const scrolledAncestors = [];
      for (let node = form ?? host; node; ) {
        if (node.scrollTop > 0 || node.scrollLeft > 0) {
          const cls = typeof node.className === 'string' ? node.className.trim().replace(/\s+/g, '.') : '';
          scrolledAncestors.push({
            node: `${node.tagName.toLowerCase()}${cls ? `.${cls}` : ''}`,
            scrollTop: round(node.scrollTop),
            scrollLeft: round(node.scrollLeft),
            scrollHeight: node.scrollHeight,
            clientHeight: node.clientHeight,
            overflowY: getComputedStyle(node).overflowY,
          });
        }
        if (node.parentElement) node = node.parentElement;
        else if (node.getRootNode?.() instanceof ShadowRoot) node = node.getRootNode().host;
        else node = null;
      }
      return {
        phase,
        viewport: { innerWidth: vw, innerHeight: vh },
        summary: el('summary')?.textContent ?? null,
        detailPresent: !!el('detail'),
        formHidden: form ? form.hidden : null,
        activeElement: (() => {
          const active = root?.activeElement ?? null;
          return active ? (active.getAttribute('data-role') ?? active.tagName.toLowerCase()) : null;
        })(),
        form: probe(form),
        inputs: {
          goal: probe(el('task-goal')),
          location: probe(el('task-location')),
          delivery: probe(el('task-delivery')),
        },
        submit: probe(q('button[data-action="task-submit"]')),
        cancel: probe(q('button[data-action="task-cancel"]')),
        taskOpen: probe(q('button[data-action="task-open"]')),
        assigneeReasons: Array.from(root?.querySelectorAll('.assignee-reason') ?? []).map((node) => (node.textContent ?? '').trim()),
        queueHint: (el('queue-hint')?.textContent ?? '').trim(),
        scrolledAncestors,
        scroll: {
          document: track(document.scrollingElement),
          rail: track(document.querySelector('.hud-rail-left')),
          missionSlot: track(document.querySelector('.hud-mission-slot')),
          host: track(host),
          panel: track(q('.panel')),
          body: track(el('body')),
          form: track(form),
        },
      };
    }, phase);

  /** 只截左栏区域（不滚动、不截全屏）：裁剪框 = 左栏矩形 ∩ 视口。 */
  const shootRail = async (state) => {
    await clearOverview();
    const clip = await page.evaluate(() => {
      const rail = document.querySelector('.hud-rail-left');
      if (!rail) return null;
      const r = rail.getBoundingClientRect();
      const x = Math.max(0, r.x - 4);
      const y = Math.max(0, r.y - 4);
      return { x, y, width: Math.min(r.width + 8, window.innerWidth - x), height: Math.min(r.height + 8, window.innerHeight - y) };
    });
    if (!clip) return null;
    await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-rail-${state}.png`, clip });
    return `${LABEL}-${lens.key}-rail-${state}.png`;
  };

  /** 元素中心（CSS 像素）；元素不在 shadow 里 / 不存在 = null。 */
  const centerOf = (selector) =>
    page.evaluate((sel) => {
      const node = document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector(sel);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: r.width, height: r.height };
    }, selector);

  /** 真鼠标坐标点击（不走 locator.click —— 它会自动滚屏）。中心点出视口就不点，如实返回。 */
  const mouseClick = async (selector) => {
    const center = await centerOf(selector);
    if (!center) return { selector, clicked: false, reason: 'missing' };
    const inside = center.width > 0 && center.height > 0 && center.x >= 0 && center.y >= 0 && center.x < lens.width && center.y < lens.height;
    if (!inside) return { selector, clicked: false, reason: 'center-out-of-viewport', center };
    await page.mouse.click(center.x, center.y);
    return { selector, clicked: true, mode: 'mouse', center };
  };

  /** 另开一条 world-sync 连接（取证侧），用来发 unit.select。 */
  const wsBase = new URL(FIX_HTTP);
  wsBase.protocol = 'ws:';
  const wsBasePath = `${wsBase.host}/ws/world-sync`;
  const side = new WebSocket(`ws://${wsBasePath}`);
  await new Promise((resolve, reject) => {
    side.once('error', reject);
    side.once('message', resolve);
  });
  const sideSelect = (unitIds) =>
    side.send(
      JSON.stringify({
        type: 'command.forward',
        commandId: `ab-${Date.now()}-${Math.round(Math.random() * 1e6)}`,
        command: { type: 'unit.select', mode: 'set', unitIds },
      }),
    );

  // —— 态 1：详情态（另开连接发 unit.select → selection=[unit_alpha]）——
  sideSelect(['unit_alpha']);
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      return !!root?.querySelector('[data-role="detail"][data-unit="unit_alpha"]');
    },
    null,
    { timeout: 30000 },
  );
  await sleep(600);
  await clearOverview();
  lensReport.states.detail = await measure('detail');
  lensReport.shots = {};
  lensReport.shots.detail = await shootRail('detail');
  // 「派任务」按钮必须本来就在视口内、点得到；否则直接设左栏 scrollTop 对位并如实记录。
  const openProbe = lensReport.states.detail.taskOpen;
  if (openProbe && !(openProbe.inViewport && openProbe.center.hit)) {
    lensReport.taskOpenAligned = await page.evaluate(() => {
      const node = document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('button[data-action="task-open"]');
      const rail = document.querySelector('.hud-rail-left');
      if (!node || !rail) return null;
      const before = rail.scrollTop;
      rail.scrollTop = before + node.getBoundingClientRect().bottom - window.innerHeight + 24;
      return { before, after: rail.scrollTop };
    });
    await sleep(200);
    lensReport.states.detailAligned = await measure('detail-aligned');
  } else {
    lensReport.taskOpenAligned = null;
  }

  // —— 态 2：表单 · 打开（真鼠标点「派任务」，之后不滚动）——
  lensReport.taskOpenClick = await mouseClick('button[data-action="task-open"]');
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      const form = root?.querySelector('[data-role="task-form"]');
      return !!form && form.hidden === false;
    },
    null,
    { timeout: 30000 },
  );
  const openedAt = Date.now();
  await sleep(200);
  lensReport.states.formOpen = await measure('form-open');
  lensReport.shots.form = await shootRail('form');

  // —— 态 3：表单 · 打开后等满 2 秒（夹具的统计读口 600ms 回来 ⇒ 候选人卡片重画过）——
  await sleep(Math.max(0, 2000 - (Date.now() - openedAt)));
  lensReport.states.formOpen2s = await measure('form-open+2s');
  lensReport.shots.form2s = await shootRail('form-2s');

  // —— 态 4：切「流水线」→ 选预设 → 选「自定义两站」→ 切回「单任务」——
  lensReport.pipelineClick = await mouseClick('button[data-action="form-mode-pipeline"]');
  await sleep(350);
  lensReport.states.pipeline = await measure('pipeline-mode');

  lensReport.presetClick = await mouseClick('button[data-action="pipeline-preset"]:not([data-preset="custom"])');
  await sleep(350);
  lensReport.states.preset = await measure('pipeline-preset');

  lensReport.customClick = await mouseClick('button[data-action="pipeline-preset"][data-preset="custom"]');
  await sleep(350);
  lensReport.states.custom = await measure('pipeline-custom');
  lensReport.shots.custom = await shootRail('custom');

  lensReport.singleClick = await mouseClick('button[data-action="form-mode-single"]');
  await sleep(350);
  lensReport.states.singleAgain = await measure('single-again');

  // —— 态 5：点「取消」→ 表单收起、详情恢复（按钮出视口时改程序化点击并记录）——
  /** 程序化点击「取消」收场（真鼠标点不到 / 点了没关上时用），如实落进 JSON。 */
  const programmaticCancel = () =>
    page.evaluate(() => {
      const node = document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('button[data-action="task-cancel"]');
      if (!node) return false;
      node.click();
      return true;
    });
  lensReport.cancelClick = await mouseClick('button[data-action="task-cancel"]');
  if (!lensReport.cancelClick.clicked) {
    lensReport.cancelClick.programmaticFallback = await programmaticCancel();
  } else {
    // 真鼠标点了却没关上（R2 实测：640×1200 × 17 个在档角色时按钮进了视口，中心点却被 strat-minimap 盖住，
    // 点击落在小地图上）：如实记下没关上，再程序化点击收场 —— 后面的「取消后 / 广播后」读数才量得到。
    await sleep(350);
    const closed = await page.evaluate(
      () => document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('[data-role="task-form"]')?.hidden === true,
    );
    if (!closed) {
      lensReport.cancelClick.swallowed = true;
      lensReport.cancelClick.programmaticFallback = await programmaticCancel();
    }
  }
  await sleep(350);
  lensReport.states.afterCancel = await measure('after-cancel');

  // —— 态 6：一次状态广播（POST /__ab/broadcast）→ 等面板重画 → 比滚动位 ——
  await page.evaluate(() => {
    const detail = document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('[data-role="detail"]');
    if (detail) detail.setAttribute('data-ab-mark', '1');
  });
  const scrollBefore = await measure('before-broadcast');
  let broadcast = null;
  try {
    const response = await fetch(`${FIX_HTTP}/__ab/broadcast`, { method: 'POST' });
    broadcast = await response.json();
  } catch (error) {
    broadcast = { ok: false, error: String(error) };
  }
  let repaintDetected = true;
  try {
    await page.waitForFunction(
      () => {
        const detail = document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('[data-role="detail"]');
        return !!detail && detail.getAttribute('data-ab-mark') !== '1';
      },
      null,
      { timeout: 10000 },
    );
  } catch {
    repaintDetected = false;
  }
  await sleep(350);
  lensReport.broadcast = { ...broadcast, repaintDetected };
  lensReport.states.afterBroadcast = await measure('after-broadcast');
  lensReport.states.beforeBroadcast = scrollBefore;

  // —— 收尾：还原首帧选择集，关掉取证侧连接 ——
  sideSelect(INITIAL_SELECTION);
  await sleep(300);
  side.close();

  report.lenses[lens.key] = lensReport;
  await context.close();
}
} finally {
  await browser.close();
}
fs.writeFileSync(`${OUT}/ab-capture-${LABEL}.json`, JSON.stringify(report, null, 2));
// 摘要只打关键读数（全文在 JSON 里）
const line = (p) => (p ? `${p.rect.y}..${p.rect.bottom}(h${p.rect.height}) 视口内=${p.inViewport} 命中=${p.center?.hit}` : '缺');
for (const [key, lensReport] of Object.entries(report.lenses)) {
  for (const [state, m] of Object.entries(lensReport.states)) {
    const sc = m.scroll ?? {};
    console.log(
      `[${LABEL}] ${key}/${state}: vh=${m.viewport?.innerHeight} 表单=${line(m.form)} 派发=${line(m.submit)} 取消=${line(m.cancel)} ` +
        `目标=${m.inputs.goal?.inViewport} 位置=${m.inputs.location?.inViewport} 交付=${m.inputs.delivery?.inViewport} ` +
        `焦点=${m.activeElement} rail.scrollTop=${sc.rail?.scrollTop}/${sc.rail?.scrollHeight} slot.scrollTop=${sc.missionSlot?.scrollTop} doc.scrollTop=${sc.document?.scrollTop} ` +
        `已滚祖先=${JSON.stringify(m.scrolledAncestors.map((a) => `${a.node}@${a.scrollTop}`))} errors=${lensReport.errors.length}`
    );
  }
}
