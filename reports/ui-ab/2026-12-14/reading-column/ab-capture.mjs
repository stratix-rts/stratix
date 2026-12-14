// A/B 采集：会话面板历史抽屉 —— 纯文本行（基线） vs 阅读列渲染（候选）。
//
// 数据面：**真服务**（world-sync + 会话事件 REST，基址 127.0.0.1:7724）——
//   两版（A / B）连**同一台 service**，拿同一份世界状态。
// 长会话样本（220 条事件，含 markdown 代码块与表格）由**页内 fetch 拦截**供给：
//   拦截只认会话事件这一条 REST 路径，其余请求一律放行 —— 读口（stratix_session_get
//   那一路）仍是面板自己的 SessionHistoryPort，不新增数据面。
//   why 拦截：真服务里没有 200+ 条的会话，样本得可控才能两版逐条同数据。
//
// 机器证据（ab-capture.json）：抽屉几何读数（scrollWidth / clientWidth）、
//   DOM 条数（窗口化）、渲染耗时、页面错误。语义 verdict（好不好看）由父会话看拼图。
//
// 用法：
//   LABEL=a|b PORT=7743 OUT=<目录> [SESSION_ID=<会话 id>]
//   （SESSION_ID 缺省 = 取列表里的第一条；B 跑时传 A 记录的 id ⇒ 两版同一条会话）

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const LABEL = process.env.LABEL || 'a';
const PORT = Number(process.env.PORT || 7743);
const SERVICE_PORT = Number(process.env.SERVICE_PORT || 7724);
const OUT = process.env.OUT || path.join(path.dirname(new URL(import.meta.url).pathname), 'capture');
const WS_URL = `ws://127.0.0.1:${SERVICE_PORT}/ws/world-sync`;
const SESSION_ID = process.env.SESSION_ID || '';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 220 条事件的样本（长会话 + markdown 代码块与表格）。 */
const EVENT_COUNT = 220;
const CODE_SAMPLE = [
  '门禁脚本跑完了，贴一下关键段：',
  '',
  '```ts',
  'const gate = await runGate({ task, model: "glm-5.3-flash" });',
  'if (!gate.ok) throw new Error(`门禁未过：${gate.reason}`);',
  '```',
  '',
  '就这一段，别的不用看。',
].join('\n');
const TABLE_SAMPLE = [
  '门禁五条的结果：',
  '',
  '| 门禁 | 结果 | 耗时 |',
  '| --- | --- | --- |',
  '| typecheck | 0 错 | 12s |',
  '| 单测 | 全绿 | 48s |',
  '| 复核 | 通过 | 31s |',
].join('\n');
const LONG_TEXT = '这是一条普通的发言，'.repeat(12);

/** 造样本事件（两版逐条相同 ⇒ 同数据）。 */
function buildEvents(sessionId) {
  const base = new Date(2026, 0, 1, 14, 32, 0).getTime();
  const events = [];
  for (let i = 0; i < EVENT_COUNT; i += 1) {
    const author = i % 3 === 0 ? '甲' : i % 3 === 1 ? '乙' : '丙';
    let type = 'message';
    let payload = { author, text: `第 ${i} 条：${LONG_TEXT}` };
    if (i === 7) { type = 'message'; payload = { author: '甲', text: CODE_SAMPLE }; }
    if (i === 8) { type = 'message'; payload = { author: '乙', text: TABLE_SAMPLE }; }
    if (i === 9) { type = 'round'; payload = { summary: '一轮结束' }; }
    if (i === 10) { type = 'interrupt'; payload = { reason: '超时中断' }; }
    if (i === 11) { type = 'message'; payload = { author: '我', text: '那我接着来。' }; }
    events.push({
      sessionId,
      seq: i + 1,
      type,
      payload,
      // 每三条跨一分钟 ⇒ 时间线分隔条有得画。
      createdAt: base + i * 25_000,
    });
  }
  return events;
}

/** 页内脚本：拦会话事件那一路 REST，返回可控的长会话样本。
 *  why 全部写在函数体内：页内脚本会被**序列化**后丢进浏览器 —— 模块作用域里的
 *  常量与函数（buildEvents / FIND_PANEL）在页内拿不到。 */
function installInitScript({ ws }) {
  // 先抓住原 fetch —— 拿到的是**被换之前**的那个（否则会自己调自己）。
  const originalFetch = window.fetch.bind(window);
  const EVENT_COUNT = 220;
  const CODE_SAMPLE = [
    '门禁脚本跑完了，贴一下关键段：',
    '',
    '```ts',
    'const gate = await runGate({ task, model: "glm-5.3-flash" });',
    'if (!gate.ok) throw new Error(`门禁未过：${gate.reason}`);',
    '```',
    '',
    '就这一段，别的不用看。',
  ].join('\n');
  const TABLE_SAMPLE = [
    '门禁五条的结果：',
    '',
    '| 门禁 | 结果 | 耗时 |',
    '| --- | --- | --- |',
    '| typecheck | 0 错 | 12s |',
    '| 单测 | 全绿 | 48s |',
    '| 复核 | 通过 | 31s |',
  ].join('\n');
  const LONG_TEXT = '这是一条普通的发言，'.repeat(12);
  const buildEvents = (sessionId) => {
    const base = new Date(2026, 0, 1, 14, 32, 0).getTime();
    const events = [];
    for (let i = 0; i < EVENT_COUNT; i += 1) {
      const author = i % 3 === 0 ? '甲' : i % 3 === 1 ? '乙' : '丙';
      let type = 'message';
      let payload = { author, text: `第 ${i} 条：${LONG_TEXT}` };
      // 代码块 / 表格样本**两头各放一份**（开头 7/8 与末尾 208/209）：
      //   基线（A）首绘在顶部 ⇒ 看到开头那份；候选（B）首绘贴底（看最新）⇒ 看到末尾那份。
      //   两份内容相同 ⇒ 两版的帧里都有代码块与表格可比。
      if (i === 7 || i === EVENT_COUNT - 4) { type = 'message'; payload = { author: '甲', text: CODE_SAMPLE }; }
      if (i === 8 || i === EVENT_COUNT - 3) { type = 'message'; payload = { author: '乙', text: TABLE_SAMPLE }; }
      if (i === 9 || i === EVENT_COUNT - 10) { type = 'round'; payload = { summary: '一轮结束' }; }
      if (i === 10 || i === EVENT_COUNT - 9) { type = 'interrupt'; payload = { reason: '超时中断' }; }
      if (i === 11 || i === EVENT_COUNT - 8) { type = 'message'; payload = { author: '我', text: '那我接着来。' }; }
      events.push({
        sessionId,
        seq: i + 1,
        type,
        payload,
        // 每三条跨一分钟 ⇒ 时间线分隔条有得画。
        createdAt: base + i * 25_000,
      });
    }
    return events;
  };
  /** 深搜（穿影子 DOM）找会话面板。 */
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
    const hit = /\/api\/storage\/sessions\/([^/]+)\/events/.exec(url);
    if (hit) {
      const sessionId = decodeURIComponent(hit[1]);
      const events = buildEvents(sessionId);
      window.__abEvents = { sessionId, count: events.length };
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            sessionId,
            events,
            limit: Number(new URL(url, 'http://x').searchParams.get('limit') || 50),
            beforeSeq: null,
            includeRaw: false,
            compressed: false,
            compressedRanges: [],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    return originalFetch(input, init);
  };
  window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: ws } };
}

async function openPage(label, { width, height }) {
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
  // 新手引导：跳过 + 进入项目。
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
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await page.waitForFunction(() => !!window.__findPanel(), null, { timeout: 60000 });
  return { label, browser, context, page, errors, width, height };
}

/** 展开面板 → 打开某条会话的历史抽屉 → 等抽屉长出来。 */
async function openDrawer(s, sessionId) {
  const picked = await s.page.evaluate((wanted) => {
    const panel = window.__findPanel();
    if (!panel) return null;
    if (panel.collapsed) panel.toggleCollapsed();
    const rows = Array.from(panel.shadowRoot.querySelectorAll('[data-role="row"]'));
    if (rows.length === 0) return null;
    // 优先挑 task_run（它走**会话事件那一路**读口 ⇒ 页内拦截能供上长会话样本）；
    //   mission_run 走 WorldState 投影（不是事件流），拿不到样本。
    const target =
      (wanted ? rows.find((r) => r.getAttribute('data-session') === wanted) : null) ??
      rows.find((r) => r.getAttribute('data-kind') === 'task_run') ??
      rows[0];
    if (!target) return null;
    const id = target.getAttribute('data-session');
    const btn = target.querySelector('[data-action="expand"]');
    if (btn) btn.click();
    return id;
  }, sessionId);
  if (!picked) throw new Error('会话列表里没有可展开的行（世界状态为空？）');
  await s.page.waitForFunction(
    () => {
      const panel = window.__findPanel();
      if (!panel) return false;
      const root = panel.shadowRoot;
      const drawer = root.querySelector('[data-role="drawer"]');
      if (!drawer) return false;
      // 有内容（阅读列的宿主，或旧渲染的条目行）。
      return !!root.querySelector('[data-role="drawer-reading"]') || !!root.querySelector('[data-role="entry"]');
    },
    null,
    { timeout: 30000 },
  );
  await s.page.waitForTimeout(1200); // 让窗口化与测量跑完
  // 两版都**滚到底**（看最新）—— 同一段内容、同一处位置，才谈得上 A/B。
  //   基线的滚动容器是抽屉体；候选的滚动容器是阅读列的列表。
  await s.page.evaluate(() => {
    const panel = window.__findPanel();
    if (!panel) return;
    const root = panel.shadowRoot;
    const list = root.querySelector('[data-role="rc-list"]') ?? root.querySelector('[data-role="drawer-body"]');
    if (list) list.scrollTop = list.scrollHeight;
  });
  await s.page.waitForTimeout(900);
  return picked;
}

/** 读几何 + 机器事实。 */
async function probe(s) {
  return s.page.evaluate(() => {
    const panel = window.__findPanel();
    if (!panel) return { error: '面板不在' };
    const root = panel.shadowRoot;
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        clientWidth: el.clientWidth,
        scrollWidth: el.scrollWidth,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
      };
    };
    const drawer = root.querySelector('[data-role="drawer"]');
    const body = root.querySelector('[data-role="drawer-body"]');
    const list = root.querySelector('[data-role="rc-list"]');
    const texts = Array.from(root.querySelectorAll('[data-role="entry-text"]'));
    return {
      panel: rect(panel),
      panelParent: rect(panel.parentElement),
      drawer: rect(drawer),
      drawerBody: rect(body),
      readingList: rect(list),
      // 横向溢出：容器自己滚（scrollWidth > clientWidth 的那块是内容自己滚，不是溢出到外面）。
      panelOverflowX: panel.scrollWidth > panel.clientWidth,
      drawerOverflowX: drawer ? drawer.scrollWidth > drawer.clientWidth : null,
      entriesInDom: root.querySelectorAll('[data-role="entry"]').length,
      codeBlocks: root.querySelectorAll('[data-role="entry-text"] pre').length,
      tables: root.querySelectorAll('[data-role="entry-text"] table').length,
      mdClass: texts.filter((t) => t.classList.contains('md-content')).length,
      // 旧渲染（纯文本行）的痕迹：没有阅读列 ⇒ 条目是 .entry > .entry-text 纯文本。
      legacyEntryText: root.querySelectorAll('.entry-text').length,
      readingHost: !!root.querySelector('[data-role="drawer-reading"]'),
    };
  });
}

async function shot(s, name, clip = null) {
  const file = path.join(OUT, `${s.label}-${name}.png`);
  if (clip) await s.page.screenshot({ path: file, clip });
  else await s.page.screenshot({ path: file });
  return file;
}

/** 抽屉区域的裁剪框（面板的屏幕矩形）。 */
async function panelClip(s) {
  const box = await s.page.evaluate(() => {
    const panel = window.__findPanel();
    if (!panel) return null;
    const r = panel.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      x: Math.max(0, Math.floor(r.x)),
      y: Math.max(0, Math.floor(r.y)),
      width: Math.ceil(r.width),
      height: Math.ceil(r.height),
    };
  });
  if (!box) return null;
  const vp = s.page.viewportSize();
  if (!vp) return null;
  const width = Math.min(box.width, vp.width - box.x);
  const height = Math.min(box.height, vp.height - box.y);
  if (width <= 0 || height <= 0) return null;
  return { x: box.x, y: box.y, width, height };
}

const evidence = {
  label: LABEL,
  startedAt: Date.now(),
  servicePort: SERVICE_PORT,
  vitePort: PORT,
  notes: [
    '数据面：真服务（world-sync + 会话事件 REST，127.0.0.1:' + SERVICE_PORT + '）—— A / B 连同一台。',
    '长会话样本（220 条事件，含 markdown 代码块与表格）由页内 fetch 拦截供给：',
    '  只拦会话事件这一条 REST 路径，其余放行 —— 面板仍走自己的 SessionHistoryPort（真读口）。',
    'A = 基线（纯文本行）；B = 候选（阅读列渲染）。两版同一条会话、同一份样本。',
    '语义 verdict（好不好看）留给父会话看拼图；本文件只留机器事实。',
  ],
  frames: {},
  failures: [],
};
const mark = (name, extra) => { evidence.frames[name] = { ...(evidence.frames[name] ?? {}), ...extra }; };
const check = (cond, msg) => { if (!cond) evidence.failures.push(msg); };

fs.mkdirSync(OUT, { recursive: true });

/* —— 宽屏（1440×900）—— */
const wide = await openPage(LABEL, { width: 1440, height: 900 });
const wideSession = await openDrawer(wide, SESSION_ID);
const t0 = Date.now();
const wideFacts = await probe(wide);
const wideMs = Date.now() - t0;
const wideClip = await panelClip(wide);
await shot(wide, 'wide-full');
await shot(wide, 'wide-panel', wideClip);
mark('wide', {
  sessionId: wideSession,
  facts: wideFacts,
  probeMs: wideMs,
  clip: wideClip,
  errors: wide.errors.slice(),
});
wide.errors.length = 0;

/* —— 窄屏（640×900）—— */
await wide.browser.close();
const narrow = await openPage(LABEL, { width: 640, height: 900 });
const narrowSession = await openDrawer(narrow, wideSession);
const narrowFacts = await probe(narrow);
const narrowClip = await panelClip(narrow);
await shot(narrow, 'narrow-full');
await shot(narrow, 'narrow-panel', narrowClip);
mark('narrow', {
  sessionId: narrowSession,
  facts: narrowFacts,
  clip: narrowClip,
  errors: narrow.errors.slice(),
});
await narrow.browser.close();

/* —— 机器判定 —— */
for (const [name, facts] of [['wide', wideFacts], ['narrow', narrowFacts]]) {
  if (!facts || facts.error) { check(false, `${name}：没读到几何事实（${facts?.error ?? '面板不在'}）`); continue; }
  check(!facts.panelOverflowX, `${name}：面板横向溢出（scrollWidth ${facts.panel.scrollWidth} > clientWidth ${facts.panel.clientWidth}）`);
  check(facts.drawerOverflowX === false, `${name}：抽屉横向溢出`);
  check(facts.entriesInDom > 0, `${name}：抽屉里一条历史都没画出来`);
  check(facts.drawer && facts.drawer.clientHeight > 0, `${name}：抽屉没有高度（没画出来？）`);
}
check(wideSession === narrowSession, '宽屏与窄屏不是同一条会话（样本不可比）');

evidence.sessionId = wideSession;
fs.writeFileSync(path.join(OUT, `${LABEL}-capture.json`), JSON.stringify(evidence, null, 1));
console.log('DONE', LABEL, OUT, 'session:', wideSession, 'failures:', evidence.failures.length);
for (const f of evidence.failures) console.log('  FAIL', f);
process.exitCode = evidence.failures.length > 0 ? 1 : 0;
