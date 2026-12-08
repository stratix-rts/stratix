#!/usr/bin/env node
/**
 * Agent 面板 A/B 取证 · S2（mission_1796734106314_1 第 2 片，task_1796739400801_15）：派任务表单改合同式
 * + 上下文开关说明行 + 编组行「取消选择」悬停说明。照抄 reports/ui-ab/agent-panel/ab-capture.mjs（S1）
 * 的同一套（world-sync 假服务 + 同数据 + 几何探针 + 真浏览器），只换交互路径与量什么。
 *
 * 交互路径（两版逐字相同）：
 *   1. 首帧 = **编组列表态**：量编组行「取消选择」的 title（不截图）；
 *   2. 点阿尔法那一行的「查看详情」→ selection=[unit_alpha] → **详情展开态** → 量 + 截（上下文按钮与说明行）；
 *   3. 点「派任务」→ **派任务表单 · 单任务模式**（空）→ 量 + 截；
 *   4. 往可见的输入框里打同一段草稿 → **表单 · 已填写** → 量 + 截（长文案在窄栏下的折行与溢出）；
 *   5. 点「上下文：开」→ 夹具按命令翻转 contextEnabled 并回新快照 → **详情 · 上下文关** → 量 + 截。
 *
 * 同一段草稿：基线只有一个文本框，三段信息写在同一个框里；候选分三栏 —— 信息相同，入口不同。
 *
 * 用法：node ab-capture.mjs <out-dir> <label> <base-url>
 *   例：node ab-capture.mjs /tmp/m34s2-capture before http://127.0.0.1:7872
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

const GOAL = '给派任务表单补一条「空目标不可派发」的回归用例，并跑通三个受影响的测试文件';
const LOCATION = 'src/hud/__tests__/agent-panel.test.ts';
const DELIVERY = '新增用例全绿；报告写明改了哪些既有断言';

/** 镜头档位：宽屏 + 窄屏（窄屏 = 面板最窄的一档，长文案在这里现形）。与 S1 同档。 */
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
  const clearOverview = () =>
    page.evaluate(() => {
      document.documentElement.removeAttribute('data-rts-overview');
    });
  await clearOverview();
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
      /** 一个输入框此刻看不看得见：null = 这一版没有这个元素（基线没有合同三栏）。 */
      const seen = (el) => {
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { hiddenAttr: el.hidden, display: cs.display, rect: rectOf(el) };
      };
      const field = (role) => q(`[data-role="${role}"]`);
      const form = q('[data-role="task-form"]');
      const contract = q('[data-role="contract-fields"]');
      const note = q('[data-role="context-note"]');
      const noteLines = note
        ? Math.round(
            (note.clientHeight -
              parseFloat(getComputedStyle(note).paddingTop) -
              parseFloat(getComputedStyle(note).paddingBottom)) /
              parseFloat(getComputedStyle(note).lineHeight)
          )
        : null;
      const button = (sel) => {
        const b = q(sel);
        return b
          ? { text: (b.textContent || '').trim(), disabled: b.disabled, title: b.getAttribute('title'), rect: rectOf(b) }
          : null;
      };
      return {
        summary: q('[data-role="summary"]')?.textContent ?? null,
        host: boxOf(host),
        panel: boxOf(q('.panel')),
        body: boxOf(q('[data-role="body"]')),
        form: form ? { hidden: form.hidden, scrollWidth: form.scrollWidth, clientWidth: form.clientWidth, rect: rectOf(form) } : null,
        contractFields: seen(contract),
        contractLabels: Array.from(contract?.querySelectorAll('.contract-label') ?? []).map((el) =>
          (el.textContent || '').trim()
        ),
        inputs: {
          taskInput: field('task-input')
            ? { ...seen(field('task-input')), placeholder: field('task-input').getAttribute('placeholder'), value: field('task-input').value }
            : null,
          taskGoal: field('task-goal')
            ? { ...seen(field('task-goal')), placeholder: field('task-goal').getAttribute('placeholder'), value: field('task-goal').value, maxlength: field('task-goal').getAttribute('maxlength') }
            : null,
          taskLocation: field('task-location')
            ? { ...seen(field('task-location')), placeholder: field('task-location').getAttribute('placeholder'), value: field('task-location').value, maxlength: field('task-location').getAttribute('maxlength') }
            : null,
          taskDelivery: field('task-delivery')
            ? { ...seen(field('task-delivery')), placeholder: field('task-delivery').getAttribute('placeholder'), value: field('task-delivery').value, maxlength: field('task-delivery').getAttribute('maxlength') }
            : null,
        },
        submit: button('button[data-action="task-submit"]'),
        assigneeCards: root?.querySelectorAll('.assignee').length ?? 0,
        contextToggle: (() => {
          const b = q('button[data-action="context-toggle"]');
          return b
            ? { text: (b.textContent || '').trim(), enabled: b.getAttribute('data-enabled'), rect: rectOf(b) }
            : null;
        })(),
        contextNote: note
          ? {
              text: note.textContent,
              rect: rectOf(note),
              contentLines: noteLines,
              color: getComputedStyle(note).color,
              fontSize: getComputedStyle(note).fontSize,
              overflowWrap: getComputedStyle(note).overflowWrap,
            }
          : null,
        rowRemoveTitles: Array.from(root?.querySelectorAll('.row button[data-action="remove"]') ?? []).map((b) =>
          b.getAttribute('title')
        ),
        detailRemoveTitle: q('[data-role="detail"] button[data-action="remove"]')?.getAttribute('title') ?? null,
        overflowing,
      };
    });

  /**
   * 截**面板里的一个元素**（评审要能看清字）：先把它滚进视口，裁剪框 = 元素矩形 + 12px 衬边，
   * 与视口求交（视口外的裁剪会让 playwright 抛 "Clipped area ... outside"）。
   * 另存一张整屏图（只留在输出目录，不进 git）。
   */
  const shoot = async (state, selector) => {
    // ':host' = 整块侧栏（宿主元素不在自己的 shadowRoot 里，要从 document 取）；其它选择器在 shadowRoot 里找。
    await page.evaluate((sel) => {
      const el =
        sel === ':host'
          ? document.querySelector('strat-agent-panel')
          : document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector(sel);
      if (el) el.scrollIntoView({ block: 'center' });
    }, selector);
    await sleep(300);
    await clearOverview();
    await sleep(200);
    const box = await page.evaluate((sel) => {
      const el =
        sel === ':host'
          ? document.querySelector('strat-agent-panel')
          : document.querySelector('strat-agent-panel')?.shadowRoot?.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }, selector);
    if (box && box.width > 0 && box.height > 0) {
      const pad = 12;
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

  /** 打草稿：只往**看得见**的输入框里写（基线 = task-input；候选 = 合同三栏），赋值 + input 事件。 */
  const typeDraft = () =>
    page.evaluate(
      ({ goal, location, delivery }) => {
        const root = document.querySelector('strat-agent-panel')?.shadowRoot;
        const write = (role, value) => {
          const el = root?.querySelector(`[data-role="${role}"]`);
          if (!el || el.hidden || getComputedStyle(el).display === 'none') return false;
          el.value = value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        };
        const inContract = [
          write('task-goal', goal),
          write('task-location', location),
          write('task-delivery', delivery),
        ].some(Boolean);
        const inIssue = write('task-input', `${goal}\n位置：${location}\n交付：${delivery}`);
        return { contract: inContract, issue: inIssue };
      },
      { goal: GOAL, location: LOCATION, delivery: DELIVERY }
    );

  // —— 态 1：编组列表态（首帧，选中 3 个）：只量编组行的悬停说明 ——
  lensReport.states.group = await measure();

  // —— 态 2：详情展开态（点「查看详情」→ selection=[unit_alpha]）——
  lensReport.states.group.inspectClicked = await clickInPanel(
    'button[data-action="inspect"][data-unit="unit_alpha"]'
  );
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      return !!root?.querySelector('[data-role="detail"][data-unit="unit_alpha"]');
    },
    null,
    { timeout: 30000 }
  );
  await sleep(500);
  await clearOverview();
  lensReport.states.detail = await measure();
  await shoot('detail', ':host');

  // —— 态 3：派任务表单 · 单任务模式（空）——
  lensReport.states.detail.taskOpenClicked = await clickInPanel('button[data-action="task-open"]');
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      const form = root?.querySelector('[data-role="task-form"]');
      return !!form && form.hidden === false;
    },
    null,
    { timeout: 30000 }
  );
  await sleep(500);
  await clearOverview();
  lensReport.states.form = await measure();
  await shoot('form', '[data-role="task-form"]');

  // —— 态 4：表单 · 已填写（同一段草稿）——
  lensReport.states.form.typed = await typeDraft();
  await sleep(400);
  await clearOverview();
  lensReport.states['form-filled'] = await measure();
  await shoot('form-filled', '[data-role="task-form"]');

  // —— 态 5：详情 · 上下文关（点「上下文：开」→ 夹具翻转开关位 → 新快照）——
  // 先关表单（取消）：说明行在详情区底部，表单关掉后它回到视口里。
  await clickInPanel('button[data-action="task-cancel"]');
  await sleep(300);
  lensReport.states.detail.contextToggleClicked = await clickInPanel('button[data-action="context-toggle"]');
  await page.waitForFunction(
    () => {
      const root = document.querySelector('strat-agent-panel')?.shadowRoot;
      return (root?.querySelector('button[data-action="context-toggle"]')?.textContent ?? '') === '上下文：关';
    },
    null,
    { timeout: 30000 }
  );
  await sleep(500);
  await clearOverview();
  lensReport.states['detail-off'] = await measure();
  await shoot('detail-off', ':host');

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
    const vis = (v) => (v ? `${v.display}/${v.rect.width}x${v.rect.height}` : 'absent');
    console.log(
      `[${LABEL}] ${key}/${state}: summary=${m.summary} panel=${m.panel?.clientWidth}/${m.panel?.scrollWidth} ` +
        `form=${m.form ? `${m.form.clientWidth}/${m.form.scrollWidth}` : '-'} contract=${vis(m.contractFields)} ` +
        `issue=${vis(m.inputs.taskInput)} goal=${vis(m.inputs.taskGoal)} loc=${vis(m.inputs.taskLocation)} del=${vis(m.inputs.taskGoal ? m.inputs.taskDelivery : null)} ` +
        `submit=${m.submit ? `${m.submit.disabled ? 'off' : 'on'}/${(m.submit.title ?? '-').slice(0, 14)}` : '-'} ` +
        `ctx=${m.contextToggle?.text ?? '-'} note=${m.contextNote ? `${m.contextNote.contentLines}行/${(m.contextNote.text ?? '').slice(0, 16)}…` : 'absent'} ` +
        `rowTitles=${JSON.stringify(m.rowRemoveTitles)} detailTitle=${JSON.stringify(m.detailRemoveTitle)} ` +
        `overflowing=${m.overflowing.length} errors=${lensReport.errors.length}`
    );
  }
}
