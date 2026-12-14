#!/usr/bin/env node
/**
 * 窄屏左栏高度约束复测 · 真浏览器取证（mission_1796754020384_1）。
 *
 * 对照真实 service（7724）跑：非共享态夹具 ⇒ 选择集是**全局一份** —— 脚本对它的全部扰动只有
 *   「选中单位阿尔法 → 详情态」这一步，跑完立刻把选择集**设回首帧原值**（command.forward,
 *   unit.select set = 首帧 selection.unitIds），把对共享 service 的写入压到最小。
 *
 * 量什么（SPEC ③）：
 *   - 看板首行（.hud-mission-slot 内第一行）与「派发 / 取消」在三种滚动位下量
 *     rect / inViewport / 中心点 elementsFromPoint 命中（lightTop / shadowTop 都要是自家按钮）；
 *   - .hud-rail-left 的 clientHeight / scrollHeight / scrollTop / overflowY；
 *   - 1440×900 宽屏同量（回归对照，读数应与修复前一致）。
 *
 * 用法：node nr-capture.mjs <out-dir> <label> <base-url>
 *   例：node nr-capture.mjs /tmp/nr-out after http://127.0.0.1:7745
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire('/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797221265946_12/worktree/package.json');
const { chromium } = require('playwright');
const { WebSocket } = require('ws');

const [OUT, LABEL, BASE] = process.argv.slice(2);
if (!OUT || !LABEL || !BASE) {
  console.error('usage: node nr-capture.mjs <out-dir> <label> <base-url>');
  process.exit(2);
}
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const LENSES = [
  { key: 'wide', width: 1440, height: 900, scale: 2 },
  { key: 'narrow', width: 640, height: 1200, scale: 2 },
];

const browser = await chromium.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});

/** 另开一条 world-sync 连接：读首帧、发命令。返回首帧快照（用于还原）。 */
async function withControlWs(fn) {
  const ws = new WebSocket(BASE.replace(/^http/, 'ws') + '/ws/world-sync');
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
    setTimeout(() => reject(new Error('ws connect timeout')), 10000);
  });
  let first = null;
  ws.on('message', (m) => {
    const d = JSON.parse(String(m));
    if (!first && d.type === 'snapshot') first = d;
  });
  // 先握手再等快照：service **收 hello 才回全量快照**（协议 §重连语义），顺序不能反。
  ws.send(JSON.stringify({ type: 'hello', protocolVersion: 3, clientId: `nr-capture-${LABEL}` }));
  for (let i = 0; i < 100; i += 1) {
    if (first) break;
    await sleep(100);
  }
  if (!first) { ws.close(); throw new Error('ws 首帧快照没等到'); }
  const firstSelection = JSON.parse(JSON.stringify(first.state.selection?.unitIds ?? []));
  const firstUnitId = first.state.units?.[0]?.id ?? null;
  try {
    return await fn({
      firstUnitId,
      select: async (unitIds) => {
        ws.send(JSON.stringify({ type: 'command.forward', commandId: `nr-${Date.now()}`, command: { type: 'unit.select', mode: 'set', unitIds } }));
        await sleep(1500);
      },
      firstSelection,
    });
  } finally {
    // 还原：把选择集设回首帧原值（共享 service 是全局一份 —— 扰动最小化）。
    ws.send(JSON.stringify({ type: 'command.forward', commandId: `nr-restore-${Date.now()}`, command: { type: 'unit.select', mode: 'set', unitIds: firstSelection } }));
    await sleep(400);
    ws.close();
  }
}

const report = { capturedAt: new Date().toISOString(), label: LABEL, base: BASE, service: 'shared-7724', lenses: {} };

try {
  for (const lens of LENSES) {
    await withControlWs(async ({ select, firstUnitId }) => {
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
      await page.waitForFunction(() => document.querySelector('strat-agent-panel') !== null, null, { timeout: 120000 });
      // 真实 service 的首帧选择集往往是**空的**（共享环境）—— 面板此时没有单位行。
      // 不在这里等行：先经控制连接发 unit.select 造出详情态，再等行（见下方 waitDetailRows）。
      await sleep(1000);
      // 相机停在全景时窄屏媒体查询会把左栏藏掉 —— 摘掉属性（两版口径对称）。
      await page.evaluate(() => document.documentElement.removeAttribute('data-rts-overview'));
      await sleep(400);

      const lensReport = { states: {}, errors };
      const probe = () =>
        page.evaluate(() => {
          const vp = { w: window.innerWidth, h: window.innerHeight };
          const rail = document.querySelector('.hud-rail-left');
          const railBox = rail
            ? ((e) => { const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right }; })(rail)
            : null;
          const railMetrics = rail
            ? {
                clientHeight: rail.clientHeight,
                scrollHeight: rail.scrollHeight,
                scrollTop: rail.scrollTop,
                overflowY: getComputedStyle(rail).overflowY,
                position: getComputedStyle(rail).position,
              }
            : null;
          const doc = document.documentElement;
          const readBtn = (el) => {
            if (!el) return null;
            const r = el.getBoundingClientRect();
            const cx = r.x + r.width / 2;
            const cy = r.y + r.height / 2;
            // 保留**元素引用**：后面要穿 shadowRoot（标签名字符串上没有 .shadowRoot）。
            const lightEls = document.elementsFromPoint(cx, cy);
            const light = lightEls.map((e) => e.tagName.toLowerCase());
            let shadowTop = null;
            let shadowInside = false;
            for (const e of lightEls) {
              const sr = e.shadowRoot ?? null;
              if (!sr) continue;
              const stack = sr.elementsFromPoint(cx, cy);
              if (stack.length) {
                const top = stack[0];
                shadowTop = top.tagName.toLowerCase() + '.' + String(top.className || '').split(' ')[0];
                // 只有当影内顶层确实是目标按钮（或其内部元素）才算命中 —— 光 DOM 栈与影 DOM 栈同源时才有效。
                if (top === el || el.contains(top)) shadowInside = true;
                break;
              }
            }
            // 判定：光 DOM 若被面板截住，必须再确认影内顶层真是自家按钮（如 button.action）；
            // 未被截住（直接命中按钮本身）就是通过 —— 不做「进了面板就算数」的放宽。
            const hit = light.includes('strat-agent-panel') ? shadowInside : true;
            return { rect: { x: r.x, y: r.y, width: r.width, height: r.height, bottom: r.bottom, right: r.right }, inViewport: r.y >= 0 && r.bottom <= vp.h && r.x >= 0 && r.right <= vp.w, center: { cx, cy, lightTop: light[0] ?? null, shadowTop, lightOnHost: light.includes('strat-agent-panel'), shadowInside, hit } };
          };
          // 派任务表单：打开后 strat-agent-panel 影子里 .task-form 的按钮
          const panelSr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
          const submit = panelSr?.querySelector('button[data-action="task-submit"]');
          const cancel = panelSr?.querySelector('button[data-action="task-cancel"]');
          // 看板首行：主屏 mission-confirm 的第一行（在 .hud-mission-slot 里，穿过 strat-mission-confirm 影子）
          const boardHost = document.querySelector('.hud-mission-slot strat-task-board');
          const boardRow = boardHost?.shadowRoot?.querySelector('.hud-mission-confirm .row[data-mission-row]') ?? null;
          const occluder = (() => {
            const b = (submit && submit.getBoundingClientRect().height > 0) ? submit : cancel;
            if (!b) return null;
            const r = b.getBoundingClientRect();
            if (r.height === 0 || r.width === 0) return null;
            return document.elementsFromPoint(r.x + r.width / 2, r.y + r.height / 2)[0]?.tagName.toLowerCase() ?? null;
          })();
          const boardDiag = {
            slotChildren: document.querySelector('.hud-mission-slot')?.children.length ?? -1,
            slotRect: (() => { const r = document.querySelector('.hud-mission-slot')?.getBoundingClientRect(); return r ? { y: Math.round(r.y), h: Math.round(r.height) } : null; })(),
          };
          return {
            viewport: vp,
            railBox,
            rail: railMetrics,
            document: { scrollTop: doc.scrollTop, scrollHeight: doc.scrollHeight, clientHeight: doc.clientHeight, overflowY: getComputedStyle(doc).overflowY },
            submit: readBtn(submit),
            cancel: readBtn(cancel),
            boardRow: boardRow ? { ...readBtn(boardRow), text: (boardRow.textContent || '').slice(0, 24) } : null,
            occluder,
            boardDiag,
            formHidden: !submit || submit.getBoundingClientRect().height === 0,
          };
        });

      // 选中单位（控制连接首帧快照里的第一个单位）→ 详情态
      //   why 不读页面：共享 service 首帧选择集常为空，面板此时还没有行可查。
      const target = firstUnitId;
      if (!target) throw new Error('快照里没有可选择的单位');
      await select([target]);
      // 详情态判据是 `.detail`（真实数据下 `.row` 是 roster 行的类，详情态下没有 —— 夹具口径不可移植）。
      await page.waitForFunction(
        () => !!document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('.detail'),
        null,
        { timeout: 60000 },
      );
      await sleep(500);

      // ── 状态 1：详情态（表单关着）——看板首行基线读数
      lensReport.states.detail = { ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-detail.png` });
      // ── 状态 2：表单打开（真鼠标点「派任务」，两版交互同路径）
      const clicked = await page.evaluate(() => {
        const sr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
        const btn = sr?.querySelector('button[data-action="task-open"]') ?? null;
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        if (cy < 0 || cy > window.innerHeight || cx < 0 || cx > window.innerWidth) return false;
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: cx, clientY: cy }));
        return true;
      });
      await sleep(600);
      lensReport.states.formOpen = { dispatchClick: clicked, ...(await probe()) };
      // 截屏（formOpen 态：窄屏看派发是否可达，宽屏做对照）
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-formOpen.png` });

      // ── 状态 2b：切流水线模式（表单更高的一档；SPEC 蒙太奇要 单任务/流水线 两态）
      const pipClicked = await page.evaluate(() => {
        const sr = document.querySelector('strat-agent-panel')?.shadowRoot ?? null;
        const btn = sr?.querySelector('.mode-toggle[data-action="form-mode-pipeline"]') ?? null;
        if (!btn) return false;
        const r = btn.getBoundingClientRect();
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        if (cy < 0 || cy > window.innerHeight || cx < 0 || cx > window.innerWidth) return false;
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true, clientX: cx, clientY: cy }));
        return true;
      });
      await sleep(600);
      lensReport.states.pipeline = { dispatchClick: pipClicked, ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-pipeline.png` });

      // ── 状态 3：栏滚到最底（表单按钮若出视口，滚栏对位）—— 只读验证「栏可滚 + 按钮可达」
      const scrolled = await page.evaluate(() => {
        const rail = document.querySelector('.hud-rail-left');
        if (!rail) return { ok: false };
        const before = rail.scrollTop;
        const btn = rail.querySelector('strat-agent-panel')?.shadowRoot?.querySelector('button[data-action="task-submit"]');
        const target = btn ? btn.getBoundingClientRect().top + rail.scrollTop - rail.getBoundingClientRect().top : rail.scrollHeight;
        rail.scrollTop = Math.max(0, target - rail.clientHeight + 40);
        return { ok: true, before, after: rail.scrollTop, max: rail.scrollHeight - rail.clientHeight };
      });
      await sleep(400);
      lensReport.states.scrolled = { railScroll: scrolled, ...(await probe()) };
      await page.screenshot({ path: `${OUT}/${LABEL}-${lens.key}-scrolled.png` });

      // ── 状态 4：收场（选择集还原由 withControlWs 收尾）
      report.lenses[lens.key] = lensReport;
      await context.close();
    });
  }
} catch (err) {
  console.error('capture failed:', String(err).slice(0, 400));
  process.exitCode = 1;
} finally {
  await browser.close();
}
fs.writeFileSync(`${OUT}/nr-capture-${LABEL}.json`, JSON.stringify(report, null, 2));
console.log(`written ${OUT}/nr-capture-${LABEL}.json`);
