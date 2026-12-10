#!/usr/bin/env node
/**
 * 会话面板 A/B 取证（mission_1796617749381_40；R2 返修 task_1796730398081_15 定稿）：
 *   基线与候选**同数据**（同一个夹具）、同窗口尺寸、同屏、同一交互路径、**同一版脚本**，
 *   各截四态（收起 / 展开 / 长内容 = 历史抽屉 / 示例会话对照），并在真浏览器里量
 *   `scrollWidth` vs `clientWidth`（横向溢出的硬指标）。
 *
 * why 四个态都要：面板的溢出只在**装满内容**时才现形 ——
 *   收起态只有一行标题栏（几乎不可能溢出）；
 *   展开态是会话列表（长标题 + 徽标）；
 *   长内容态是**历史抽屉**读回来的 40 条事件正文（长正文 + 长 URL）；
 *   示例会话对照态只为回答「被下掉的是什么、它造成的溢出有多宽」。
 *
 * ★ R2 改动（同数据）：long 态两侧**都展开历史抽屉**，且按 `data-session` 定位同一条会话
 *   （不靠行序 —— 行序取决于排序，定位取决于身份）。R1 版脚本在基线侧点的是「示例会话」、
 *   候选侧点的是抽屉 —— 两边内容不同，不能当同数据 A/B，R1 的图留档在 capture-r1/。
 *
 * ★ 示例会话对照（demo 态）：单独一遍页面加载，交互路径两侧一致 = 「点一下示例会话 chip」。
 *   基线有这个入口 ⇒ 打开后量 / 截；候选没有 ⇒ 点击落空、状态停在默认展开态，
 *   读数里 `hasDemoChip: false` 如实记下（不伪造、不跳过）。
 *
 * 每态三张图：`-panel-`（面板裁剪，看字）/ `-region-`（右栏区域 + 溢出范围，看版面）/
 *   `-full-`（整页，看落点）。
 *
 * 用法：node ab-capture.mjs <out-dir> <label> <base-url>
 *   例：node ab-capture.mjs reports/ui-ab/session-panel/capture before http://127.0.0.1:7812
 * 环境变量：AB_LONG_SESSION（long 态展开哪条会话，默认夹具里的 40 事件互聊会话）。
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const [OUT, LABEL, BASE] = process.argv.slice(2);
if (!OUT || !LABEL || !BASE) {
  console.error('usage: node ab-capture.mjs <out-dir> <label> <base-url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LONG_SESSION = process.env.AB_LONG_SESSION || 'session_peer_long';
const SCRIPT_VERSION = 'r2 (long = 历史抽屉，按 data-session 定位；demo = 对照镜头)';

/**
 * 镜头档位：宽屏 + 中屏 + 窄屏 + 紧档。
 * why 中屏（1000px）：右栏宽 = min(360px, 30vw) ⇒ 1000px 视口下右栏只剩 300px ——
 *   这是「面板在真实版面里最窄的一档」（容器查询断点 700px 以上，右栏仍绝对定位）。
 * why 紧档（360px）：容器查询生效后的文档流版面 —— 面板通栏，但整页只剩 360px。
 */
const LENSES = [
  { key: 'wide', width: 1440, height: 900, scale: 2 },
  { key: 'mid', width: 1000, height: 900, scale: 2 },
  { key: 'narrow', width: 640, height: 1200, scale: 2 },
  { key: 'tight', width: 360, height: 900, scale: 2 },
];

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});
const report = {
  capturedAt: new Date().toISOString(),
  label: LABEL,
  base: BASE,
  scriptVersion: SCRIPT_VERSION,
  longSession: LONG_SESSION,
  lenses: {},
};

/** 页面内：等面板挂上、第一份世界状态落到面板。 */
const openPanel = async (context, lens, errors) => {
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) {
      errors.push(`console: ${m.text().slice(0, 200)}`);
    }
  });
  await page.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  // 会话面板挂上（组合根装配完成）
  await page.waitForFunction(
    () => document.querySelector('strat-session-panel') !== null,
    null,
    { timeout: 120000 },
  );
  // 等第一份世界状态落到面板（core 广播 → 面板订阅刷新）
  await page.waitForFunction(
    () => {
      const el = document.querySelector('strat-session-panel');
      const rows = el?.shadowRoot?.querySelectorAll('[data-role="row"]');
      return !!rows && rows.length > 0;
    },
    null,
    { timeout: 120000 },
  );
  await sleep(800);
  // 相机停在全景时 HTML 会挂 `data-rts-overview="true"` —— 窄屏（≤720px）下那条媒体查询
  // 会把整条右栏**藏掉**（看不见就没法量几何）。两版都摘掉这个属性：条件对称，
  // 量的仍是同一块面板（摘属性不改数据、不改面板自身布局）。
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-rts-overview');
  });
  await sleep(400);
  return page;
};

/**
 * 面板内所有横向溢出的元素（真浏览器几何）。
 * why 递归进 Shadow DOM：面板本体就是 Shadow DOM，overflow 在里面测才是真的。
 */
const measure = (page) =>
  page.evaluate(() => {
    const host = document.querySelector('strat-session-panel');
    if (!host) return { missing: true };
    const root = host.shadowRoot;
    const describe = (el) => {
      const cls = el.className && typeof el.className === 'string' ? `.${el.className.trim().replace(/\s+/g, '.')}` : '';
      return `${el.tagName.toLowerCase()}${cls}`;
    };
    const box = (el) => (el ? { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth } : null);
    const overflowing = [];
    const walk = (node, path) => {
      for (const el of node.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        if (cs.display === 'none') continue;
        const sw = el.scrollWidth;
        const cw = el.clientWidth;
        if (sw > cw + 1) {
          overflowing.push({
            path: `${path} ${describe(el)}`,
            scrollWidth: sw,
            clientWidth: cw,
            overflowX: cs.overflowX,
            // 「真实溢出」= overflow 可见 ⇒ 内容会**撑破**祖先容器（容器出现横向滚动条）。
            // 「自身截断」= overflow hidden/auto/scroll ⇒ 该元素自己截住（ellipsis 截断的既定口径），
            //   不会撑破祖先 —— 与容器是否溢出无关。
            kind: cs.overflowX === 'visible' ? 'real' : 'clipped',
            whiteSpace: cs.whiteSpace,
            text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80),
          });
        }
        if (el.shadowRoot) walk(el.shadowRoot, `${path} ${describe(el)} >`);
      }
    };
    walk(root ?? host, '');
    const rect = host.getBoundingClientRect();
    const slot = host.closest('.hud-session-slot');
    const rail = host.closest('.hud-rail-right');
    const demo = root?.querySelector('[data-role="demo-session"]') ?? null;
    const drawer = root?.querySelector('[data-role="drawer"]') ?? null;
    const realOverflows = overflowing.filter((o) => o.kind === 'real');
    return {
      host: { scrollWidth: host.scrollWidth, clientWidth: host.clientWidth, rectWidth: rect.width },
      panel: box(root?.querySelector('.panel') ?? null),
      body: box(root?.querySelector('[data-role="body"]') ?? null),
      slot: slot
        ? { scrollWidth: slot.scrollWidth, clientWidth: slot.clientWidth, rectWidth: slot.getBoundingClientRect().width }
        : null,
      rail: rail
        ? { scrollWidth: rail.scrollWidth, clientWidth: rail.clientWidth, rectWidth: rail.getBoundingClientRect().width }
        : null,
      document: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
      rows: box(root?.querySelector('[data-role="rows"]') ?? null),
      drawer: drawer
        ? { ...box(drawer), session: drawer.getAttribute('data-session'), title: drawer.getAttribute('title') }
        : null,
      demoBlock: demo ? { ...box(demo), list: box(demo.querySelector('[data-role="demo-list"]')) } : null,
      overflowing,
      realOverflowMax: realOverflows.length ? Math.max(...realOverflows.map((o) => o.scrollWidth - o.clientWidth)) : 0,
      hasDemoChip: !!root?.querySelector('button[data-action="demo-session"]'),
      chipLabels: Array.from(root?.querySelectorAll('button.chip') ?? [])
        .map((c) => (c.textContent || '').trim())
        .filter(Boolean),
      expandedRowSessions: Array.from(root?.querySelectorAll('[data-role="row"][data-expanded="true"]') ?? []).map(
        (r) => r.getAttribute('data-session'),
      ),
      rowCount: root?.querySelectorAll('[data-role="row"]').length ?? 0,
      entryCount: root?.querySelectorAll('[data-role="entry"]').length ?? 0,
      demoMessageCount:
        root?.querySelectorAll('[data-role="demo-message"], [data-role="rc-message"]').length ?? 0,
    };
  });

/**
 * 截图（三张）：
 *   panel  —— 面板宿主裁剪（评审要能看清字）；
 *   region —— 右栏区域 + 宿主 scrollWidth 覆盖到的溢出范围（看「面板被顶多宽」）；
 *   full   —— 整页（看版面落点）。
 * 窄屏下右栏在文档流里（可能被推到首屏之下）—— 先把它滚进视口再量 / 截。
 * why block: 'start' 而不是 'center'：抽屉 / 示例会话态的面板比视口高，居中对齐会把**标题栏滚出画面**——
 *   而标题栏上的 chip 正是 A/B 要看的东西。顶对齐两侧条件对称（同一版脚本）。
 */
const shoot = async (page, lens, state) => {
  await page.evaluate(() => {
    document.querySelector('strat-session-panel')?.scrollIntoView({ block: 'start' });
  });
  await sleep(300);
  const boxes = await page.evaluate(() => {
    const host = document.querySelector('strat-session-panel');
    if (!host) return null;
    const r = host.getBoundingClientRect();
    const rail = host.closest('.hud-rail-right');
    const rr = rail ? rail.getBoundingClientRect() : r;
    return {
      host: { x: r.x, y: r.y, width: r.width, height: r.height },
      // 溢出范围：宿主 scrollWidth 超过自身宽度的部分也算进区域框（否则裁剪把溢出切掉 = 看不见问题）。
      region: {
        x: Math.min(r.x, rr.x),
        y: Math.min(r.y, rr.y),
        width: Math.max(r.width, rr.width, host.scrollWidth),
        height: Math.max(r.height, rr.height),
      },
    };
  });
  if (!boxes) return;
  const pad = 12;
  const clipOf = (b) => {
    // 裁剪框必须落在视口内（视口外的裁剪会让 playwright 抛 "Clipped area ... outside"）。
    const x = Math.max(0, Math.min(b.x - pad, lens.width - 1));
    const y = Math.max(0, Math.min(b.y - pad, lens.height - 1));
    const width = Math.max(1, Math.min(b.width + pad * 2, lens.width - x));
    const height = Math.max(1, Math.min(b.height + pad * 2, lens.height - y));
    return { x, y, width, height };
  };
  const hostClip = clipOf(boxes.host);
  if (boxes.host.width > 0 && boxes.host.height > 0) {
    await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-panel-${state}.png`, clip: hostClip });
  }
  await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-region-${state}.png`, clip: clipOf(boxes.region) });
  await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-full-${state}.png`, fullPage: true });
};

/** 等抽屉正文 / 示例会话阅读列真的渲染出来（读到条目才算装满内容），超时如实记 false。 */
const waitCount = async (page, selector, timeout) => {
  try {
    await page.waitForFunction(
      (sel) => (document.querySelector('strat-session-panel')?.shadowRoot?.querySelectorAll(sel).length ?? 0) > 0,
      selector,
      { timeout },
    );
    return true;
  } catch {
    return false;
  }
};

for (const lens of LENSES) {
  const context = await browser.newContext({
    viewport: { width: lens.width, height: lens.height },
    deviceScaleFactor: lens.scale,
    reducedMotion: 'reduce',
  });
  const lensReport = { width: lens.width, height: lens.height, states: {}, errors: [] };
  const errors = lensReport.errors;

  // —— 第一遍：展开 → 长内容（历史抽屉）→ 收起 ——
  {
    const page = await openPanel(context, lens, errors);

    // 态 1：展开（主屏挂载即展开）
    lensReport.states.expanded = await measure(page);
    await shoot(page, lens, 'expanded');

    // 态 2：长内容 —— 两侧**同一条路**：展开同一条会话的历史抽屉（真读口读回的 40 条事件）。
    const longMode = await page.evaluate((sessionId) => {
      const host = document.querySelector('strat-session-panel');
      const root = host?.shadowRoot;
      if (!root) return 'none';
      const trigger = root.querySelector(
        `[data-role="row"][data-session="${sessionId}"] [data-action="expand"]`,
      );
      if (trigger) {
        trigger.click();
        return 'drawer';
      }
      return 'none';
    }, LONG_SESSION);
    const entriesReady = longMode === 'drawer' ? await waitCount(page, '[data-role="entry"]', 30000) : false;
    await sleep(800);
    lensReport.states.long = await measure(page);
    lensReport.states.long.mode = longMode;
    lensReport.states.long.entriesReady = entriesReady;
    await shoot(page, lens, 'long');

    // 态 3：收起（只剩标题栏）
    await page.evaluate(() => {
      const root = document.querySelector('strat-session-panel')?.shadowRoot;
      root?.querySelector('button[data-action="collapse"]')?.click();
    });
    await sleep(400);
    lensReport.states.collapsed = await measure(page);
    await shoot(page, lens, 'collapsed');
    await page.close();
  }

  // —— 第二遍（独立加载）：示例会话对照 —— 交互路径两侧一致 = 「点一下示例会话 chip」。
  {
    const page = await openPanel(context, lens, errors);
    const demoMode = await page.evaluate(() => {
      const demo = document.querySelector('strat-session-panel')?.shadowRoot?.querySelector(
        'button[data-action="demo-session"]',
      );
      if (!demo) return 'none'; // 候选：入口已下线 —— 点击落空，状态停在默认展开态
      demo.click();
      return 'demo';
    });
    //   面板里的阅读列用的消息角色是 data-role="demo-message"（独立挂载时是 rc-message）—— 两种都数。
    const demoReady =
      demoMode === 'demo'
        ? await waitCount(page, '[data-role="demo-message"], [data-role="rc-message"]', 30000)
        : false;
    await sleep(1200);
    lensReport.states.demo = await measure(page);
    lensReport.states.demo.mode = demoMode;
    lensReport.states.demo.demoReady = demoReady;
    await shoot(page, lens, 'demo');
    await page.close();
  }

  report.lenses[lens.key] = lensReport;
  await context.close();
}

await browser.close();
fs.writeFileSync(`${OUT}/ab-capture-${LABEL}.json`, JSON.stringify(report, null, 2));
// 摘要：每档每态的宿主 / .panel 几何（全量在 JSON 里）。
for (const [key, lensReport] of Object.entries(report.lenses)) {
  for (const [state, m] of Object.entries(lensReport.states)) {
    console.log(
      `${LABEL} ${key}(${lensReport.width}) ${state}` +
        ` mode=${m.mode ?? '-'} host=${m.host?.scrollWidth}/${m.host?.clientWidth}` +
        ` panel=${m.panel?.scrollWidth}/${m.panel?.clientWidth}` +
        ` doc=${m.document?.scrollWidth}/${m.document?.clientWidth}` +
        ` entries=${m.entryCount} demoChip=${m.hasDemoChip} demoMsg=${m.demoMessageCount}` +
        ` realOverflowMax=${m.realOverflowMax}`,
    );
  }
  console.log(`${LABEL} ${key} errors=${lensReport.errors.length}`);
}
