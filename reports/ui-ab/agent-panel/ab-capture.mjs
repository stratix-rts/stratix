#!/usr/bin/env node
/**
 * Agent 面板 A/B 取证（mission_1796731602908_4 S1 R2，task_1796731727998_3）：基线与候选**同数据**
 * （同一个夹具）、同窗口尺寸、同一条交互路径，在真浏览器里量几何 + 截图。
 *
 * 交互路径（两版逐字相同）：
 *   1. 首帧 = **编组列表态**（夹具首帧选中 3 个单位）→ 量 + 截；
 *   2. 点阿尔法那一行的「查看详情」→ 夹具按 core 语义回 selection=[unit_alpha] → **详情展开态** → 量 + 截；
 *   3. 点详情里的 remove 按钮（基线「移出选择」/ 候选「取消选择」）→ 夹具 toggle 掉唯一选中的单位
 *      → **无选中态** → 量 + 截（③「取消选择真的清空选择」的真机证据）。
 *
 * 用法：node ab-capture.mjs <out-dir> <label> <base-url>
 *   例：node ab-capture.mjs reports/ui-ab/agent-panel/capture before http://127.0.0.1:7842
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

/** 镜头档位：宽屏 + 窄屏（窄屏 = 面板最窄的一档，长文案在这里现形）。 */
const LENSES = [
  { key: 'wide', width: 1440, height: 900, scale: 2 },
  { key: 'narrow', width: 640, height: 1200, scale: 2 },
];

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
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) {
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
  // 首帧世界状态落到侧栏：编组列表态（3 行）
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
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-rts-overview');
  });
  await sleep(400);

  const lensReport = { states: {}, errors };

  /** 进 shadow DOM 量：侧栏本体就是 Shadow DOM，几何在里面测才是真的。 */
  const measure = () =>
    page.evaluate(() => {
      const host = document.querySelector('strat-agent-panel');
      if (!host) return { missing: true };
      const root = host.shadowRoot;
      const q = (sel) => root?.querySelector(sel) ?? null;
      const round = (n) => Math.round(n * 10) / 10;
      const rectOf = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: round(r.x), y: round(r.y), width: round(r.width), height: round(r.height) };
      };
      const boxOf = (el) =>
        el ? { scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, rect: rectOf(el) } : null;
      const describe = (el) => {
        const cls = el.className && typeof el.className === 'string' ? `.${el.className.trim().replace(/\s+/g, '.')}` : '';
        return `${el.tagName.toLowerCase()}${cls}`;
      };
      const overflowing = [];
      const walk = (node, path) => {
        for (const el of node.querySelectorAll('*')) {
          const cs = getComputedStyle(el);
          if (cs.display === 'none') continue;
          if (el.scrollWidth > el.clientWidth + 1) {
            overflowing.push({
              path: `${path} ${describe(el)}`,
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              overflowX: cs.overflowX,
              kind: cs.overflowX === 'visible' ? 'real' : 'clipped',
              whiteSpace: cs.whiteSpace,
              text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80),
            });
          }
          if (el.shadowRoot) walk(el.shadowRoot, `${path} ${describe(el)} >`);
        }
      };
      walk(root ?? host, '');
      const caps = q('[data-role="capabilities"]');
      const detail = q('[data-role="detail"]');
      const removeButtons = Array.from(root?.querySelectorAll('button[data-action="remove"]') ?? []);
      return {
        summary: q('[data-role="summary"]')?.textContent ?? null,
        host: boxOf(host),
        panel: boxOf(q('.panel')),
        body: boxOf(q('[data-role="body"]')),
        powerExists: !!q('[data-role="power"]'),
        powerText: q('[data-role="power"]')?.textContent ?? null,
        factLabels: Array.from(root?.querySelectorAll('.facts .fact dt') ?? []).map((dt) => dt.textContent),
        detailTextHasZhanli: (detail?.textContent ?? '').includes('战力'),
        capabilities: caps
          ? {
              text: caps.textContent,
              state: caps.getAttribute('data-state'),
              rect: rectOf(caps),
              lineHeight: getComputedStyle(caps).lineHeight,
              fontSize: getComputedStyle(caps).fontSize,
              textAlign: getComputedStyle(caps).textAlign,
              // 行数 = 盒子高度里排得下几行（向上取整；含上下 padding，所以再给内容高度）
              contentLines: Math.max(
                1,
                Math.round(
                  (caps.clientHeight -
                    parseFloat(getComputedStyle(caps).paddingTop) -
                    parseFloat(getComputedStyle(caps).paddingBottom)) /
                    parseFloat(getComputedStyle(caps).lineHeight)
                )
              ),
            }
          : null,
        capabilityBarCount: root?.querySelectorAll('[data-cap]').length ?? 0,
        removeLabels: removeButtons.map((b) => b.textContent),
        removeTitles: removeButtons.map((b) => b.getAttribute('title')),
        legacyLabelsInDom: {
          移出选择: root?.innerHTML.includes('移出选择') ?? null,
          移出编组: root?.innerHTML.includes('移出编组') ?? null,
        },
        rows: Array.from(root?.querySelectorAll('.row') ?? []).map((row) => ({
          unit: row.getAttribute('data-unit'),
          text: (row.textContent || '').trim().replace(/\s+/g, ' '),
          meta: row.querySelector('.row-meta')?.textContent ?? null,
          rect: rectOf(row),
        })),
        overflowing,
      };
    });

  /** 截侧栏区域的图（评审要能看清字）+ 整屏图（看版面位置）。 */
  const shoot = async (state) => {
    await page.evaluate(() => {
      document.querySelector('strat-agent-panel')?.scrollIntoView({ block: 'center' });
    });
    await sleep(300);
    await page.evaluate(() => {
      document.documentElement.removeAttribute('data-rts-overview');
    });
    await sleep(200);
    const box = await page.evaluate(() => {
      const host = document.querySelector('strat-agent-panel');
      if (!host) return null;
      const r = host.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    if (box && box.width > 0 && box.height > 0) {
      const pad = 12;
      // 裁剪框必须落在视口内（视口外的裁剪会让 playwright 抛 "Clipped area ... outside"）。
      const x = Math.max(0, Math.min(box.x - pad, lens.width - 1));
      const y = Math.max(0, Math.min(box.y - pad, lens.height - 1));
      const width = Math.max(1, Math.min(box.width + pad * 2, lens.width - x));
      const height = Math.max(1, Math.min(box.height + pad * 2, lens.height - y));
      await page.screenshot({
        path: `${OUT}/${LABEL}-${lens.key}-panel-${state}.png`,
        clip: { x, y, width, height },
      });
    }
    await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-full-${state}.png`, fullPage: true });
  };

  /** 点侧栏里的一个按钮（真点击：走组件自己的事件链 → adapter.dispatch → 夹具 → 新快照）。 */
  const clickInPanel = (selector) =>
    page.evaluate((sel) => {
      const button = document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector(sel);
      if (!button) return false;
      button.click();
      return true;
    }, selector);

  // —— 态 1：编组列表态（首帧，选中 3 个）——
  lensReport.states.group = await measure();
  await shoot('group');

  // —— 态 2：详情展开态（点「查看详情」→ selection=[unit_alpha]）——
  lensReport.states.group.inspectClicked = await clickInPanel('button[data-action="inspect"][data-unit="unit_alpha"]');
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      return !!root?.querySelector('[data-role="detail"][data-unit="unit_alpha"]');
    },
    null,
    { timeout: 30000 },
  );
  await sleep(500);
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-rts-overview');
  });
  lensReport.states.detail = await measure();
  await shoot('detail');

  // —— 态 3：点详情里的 remove（取消选择）→ 无选中态 ——
  lensReport.states.detail.removeClicked = await clickInPanel('button[data-action="remove"][data-unit="unit_alpha"]');
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      return root?.querySelector('[data-role="summary"]')?.textContent === '未选中单位';
    },
    null,
    { timeout: 30000 },
  );
  await sleep(500);
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-rts-overview');
  });
  lensReport.states.cancelled = await measure();
  await shoot('cancelled');

  report.lenses[lens.key] = lensReport;
  await context.close();
}
} finally {
  await browser.close();
}
fs.writeFileSync(`${OUT}/ab-capture-${LABEL}.json`, JSON.stringify(report, null, 2));
// 摘要只打关键读数（全文在 JSON 里）
for (const [key, lensReport] of Object.entries(report.lenses)) {
  for (const [state, m] of Object.entries(lensReport.states)) {
    console.log(
      `[${LABEL}] ${key}/${state}: summary=${m.summary} power=${m.powerExists} facts=${JSON.stringify(m.factLabels)} ` +
        `caps=${JSON.stringify(m.capabilities?.text ?? null)} lines=${m.capabilities?.contentLines ?? '-'} ` +
        `remove=${JSON.stringify(m.removeLabels)} host=${m.host?.clientWidth}/${m.host?.scrollWidth} panel=${m.panel?.clientWidth}/${m.panel?.scrollWidth} ` +
        `overflowing=${m.overflowing.length} errors=${lensReport.errors.length}`
    );
  }
}
