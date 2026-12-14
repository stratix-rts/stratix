// task-257 A/B 采集：快照路补任务事件气泡（远程模式 / 正式形态）。
//
// 数据面：**只有快照**（world-sync 夹具 world-sync，不下行任何 task.* 事件）
//   ⇒ 测的正是这个缺陷：正式形态下事件路是空的。
// 同数据：两页连**同一个**夹具 ⇒ 同一时刻收到同一份快照（硬保证）。
// 机器证据：每帧记下页面里的气泡事实（unitId / kind / 文案）+ 页面错误。
//   语义 verdict（气泡长什么样、位置对不对）由父会话看拼图评审 —— 本脚本只留机器事实。
//
// 用法：node ab-capture.mjs
//   环境：FIXTURE_PORT=7761 A_PORT=7741 B_PORT=7742 OUT=<输出目录>

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { chromium } = require('playwright');

const FIXTURE_PORT = Number(process.env.FIXTURE_PORT || 7761);
const A_PORT = Number(process.env.A_PORT || 7741);
const B_PORT = Number(process.env.B_PORT || 7742);
const OUT = process.env.OUT || path.join(path.dirname(new URL(import.meta.url).pathname), 'capture');
const WS_URL = `ws://127.0.0.1:${FIXTURE_PORT}/ws/world-sync`;
const CTL = `http://127.0.0.1:${FIXTURE_PORT}/__ctl/snapshot`;

const ACTORS = {
  shixin: 'character_1796478825287_2', // 开工气泡
  zhiju: 'character_1796478825289_3', // 完成气泡
  guanlan: 'character_1796484736671_1', // 报错气泡
  hengyu: 'character_1796484736672_2', // 存量完成态（首帧不补说）
};
const NAME_OF = {
  'character_1796478825287_2': '拾薪',
  'character_1796478825289_3': '执矩',
  'character_1796484736671_1': '观澜',
  'character_1796484736672_2': '衡宇',
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 文案池（**抄自** src/core/theme/bubble-copy.ts —— 证据脚本不引 TS 运行时）。
 * why 抄而不是引：采集脚本是 .mjs（纯 node），引 TS 运行时会把 jest/ts-jest 带进采集链路。
 * why 抄完要核对：脚本启动时把每条文案回查源文件（见 verifyPools）—— 抄错了当场失败，
 *   不让「过期副本」冒充证据。
 */
const POOLS = {
  'state:thinking': ['收到新任务，正在拆解', '让我想想怎么干', '先理个思路', '稍等，正在盘算'],
  'state:working': ['这个我来！', '开工了', '看我的', '收到，开挖'],
  'state:streaming': ['正在吐字…', '接收中', '数据流已接通', '一个字一个字往外蹦'],
  personality: ['咖啡呢？', '996 也是要充电的', '又是元气满满的一天', '先让我伸个懒腰'],
  'event:complete': ['任务完成', '该单已结', '交付完成', '任务已归档'],
  'event:error': ['任务卡住了', '执行受阻', '需要人工介入', '这一步走不通'],
  // 闲置彩蛋池（全场静默 15s 后抛的闲话 —— 与任务气泡无关，分类出来免得被读成任务气泡）。
  idle: [
    '小技巧：⌘K 打开命令面板',
    '右键地面 = 给选中编队下达移动指令',
    'Space 键把镜头拉回选中单位',
    'Ctrl/⌘ + A 一次选中全场',
    '1…9 召回编组，Ctrl/⌘ + 1…9 存编组',
    '双击单位 = 打开它的单独聊天框',
    '? 键随时翻出快捷键手册',
    'Shift + 点击 = 加选或减选',
    'Stratix 的战场没有地形阻挡，单位只听指挥。',
    '每个单位背后都站着一个 agent，活是它在干。',
    '这里的命令不走网络，全在本机跑。',
    '指挥官，今天的活还剩不少。',
  ],
};

/** 把气泡文案归到句池名（归不进去 → 'unknown'）。 */
function classify(text) {
  for (const [pool, lines] of Object.entries(POOLS)) {
    if (lines.includes(text)) return pool;
  }
  return 'unknown';
}

/** 回查：抄下来的文案池必须逐条在源文件里（抄错 ⇒ 证据失效 ⇒ 当场失败）。 */
function verifyPools() {
  const src = fs.readFileSync(
    path.join(process.cwd(), 'src/core/theme/bubble-copy.ts'),
    'utf8',
  );
  const missing = [];
  for (const [pool, lines] of Object.entries(POOLS)) {
    for (const line of lines) {
      if (!src.includes(line)) missing.push(`${pool}: ${line}`);
    }
  }
  return missing;
}

async function pushTasks(tasks) {
  const res = await fetch(CTL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tasks }),
  });
  return await res.json();
}

/** 把场景句柄挂到 window 上（Phaser 的 SceneManager.update 钩子）。 */
async function installHook(page) {
  await page.waitForFunction(() => {
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((n) => /\/phaser\.js(\?|$)/.test(n));
    return urls.length > 0;
  }, null, { timeout: 60000 });
  await page.evaluate(async () => {
    const urls = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .filter((n) => /\/phaser\.js(\?|$)/.test(n));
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

/** 打开一页战场（远程模式），等到单位在场。 */
async function openPage(label, port, { width = 1440, height = 900 } = {}) {
  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    headless: true,
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  await context.addInitScript((wsUrl) => {
    window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: wsUrl } };
  }, WS_URL);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 300)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`.slice(0, 300));
  });
  await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForTimeout(1500);
  // 新手引导：跳过 + 进入项目。
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await page.evaluate(() => {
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
    if (hit) hit.click();
  });
  await page.waitForTimeout(2500);
  for (const sel of ['strat-onboarding-screen [data-action="skip"]', 'strat-onboarding-tour [data-role="skip"]']) {
    const el = page.locator(sel);
    if (await el.count()) await el.first().click({ timeout: 3000 }).catch(() => {});
  }
  await installHook(page);
  await page.waitForFunction(
    () => {
      const sm = window.__sxSM;
      if (!sm) return false;
      const scene = sm.getScenes(false).find((s) => s && typeof s.syncTasks === 'function');
      return !!scene && scene.units && scene.units.list().length >= 4;
    },
    null,
    { timeout: 90000 },
  );
  await page.waitForTimeout(6000); // 取景 / 入场仪式 / 纹理就位
  return { label, port, browser, context, page, errors, width, height };
}

/** 读战场事实：气泡 / 单位屏幕坐标 / 相位。 */
async function probe(s) {
  const raw = await s.page.evaluate(() => {
    const scene = window.__sxSM.getScenes(false).find((x) => x && typeof x.syncTasks === 'function');
    const cam = scene.cameras.main;
    const canvas = scene.game.canvas.getBoundingClientRect();
    const now = scene.time.now;
    const units = scene.units.list().map((u) => {
      const sx = canvas.left + (u.position.x - cam.worldView.x) * cam.zoom;
      const sy = canvas.top + (u.position.y - cam.worldView.y) * cam.zoom;
      return {
        id: u.id,
        characterId: u.characterId ?? null,
        x: u.position.x,
        y: u.position.y,
        sx: Math.round(sx),
        sy: Math.round(sy),
        phase: scene.unitLayer.hasTaskPhase(u.id)
          ? scene.unitLayer.taskPhases.phaseFor(u.id, now)
          : 'none',
      };
    });
    const board = scene.speechLayer?.board;
    return {
      at: Date.now(),
      sceneNow: now,
      zoom: cam.zoom,
      canvas: { left: canvas.left, top: canvas.top, w: canvas.width, h: canvas.height },
      units,
      bubbles: (board?.bubbles?.() ?? []).map((b) => ({
        unitId: b.unitId,
        kind: b.kind,
        text: b.text,
        ageMs: now - b.shownAtMs,
      })),
      seen: scene.taskPhaseSeen ? scene.taskPhaseSeen.size : null,
    };
  });
  // 句池归类在 **node 侧** 做（浏览器沙箱里拿不到本脚本的常量）。
  raw.bubbles = raw.bubbles.map((b) => ({ ...b, pool: classify(b.text) }));
  return raw;
}

async function shot(s, name) {
  const file = path.join(OUT, `${s.label}-${name}.png`);
  await s.page.screenshot({ path: file });
  return file;
}

/** 四个主角的包围盒（含头顶留白 —— 气泡挂在头顶上方）。 */
async function actorBox(s) {
  const p = await probe(s);
  const actors = p.units.filter((u) => Object.values(ACTORS).includes(u.characterId));
  if (actors.length === 0) return null;
  const xs = actors.map((u) => u.sx);
  const ys = actors.map((u) => u.sy);
  const padX = 120;
  const top = 150; // 气泡在头顶上方 ⇒ 上留白
  const bottom = 80;
  const x = Math.max(0, Math.floor(Math.min(...xs) - padX));
  const y = Math.max(0, Math.floor(Math.min(...ys) - top));
  return {
    x,
    y,
    width: Math.min(p.canvas.w - x, Math.ceil(Math.max(...xs) + padX - x)),
    height: Math.min(p.canvas.h - y, Math.ceil(Math.max(...ys) + bottom - y)),
  };
}

async function clipShot(s, name, box) {
  if (!box) return null;
  const file = path.join(OUT, `${s.label}-${name}-clip.png`);
  await s.page.screenshot({ path: file, clip: box });
  return file;
}

/* ------------------------------------------------------------------ *
 * 场景：四段快照
 * ------------------------------------------------------------------ */

const T0 = Date.now() - 600_000;

/** ① 基线：衡宇已经完成（存量）⇒ 首帧不得补说；其余空闲。 */
const BASELINE = [{ id: 'fx_stale_1', characterId: ACTORS.hengyu, status: 'completed' }];
/** ② 三人开工。 */
const STARTED = [
  ...BASELINE,
  { id: 'fx_run_1', characterId: ACTORS.shixin, status: 'running' },
  { id: 'fx_run_2', characterId: ACTORS.zhiju, status: 'running' },
  { id: 'fx_run_3', characterId: ACTORS.guanlan, status: 'running' },
];
/** ③ 执矩完成。 */
const COMPLETED = [
  ...STARTED.map((t) => (t.id === 'fx_run_2' ? { ...t, status: 'completed' } : t)),
];
/** ④ 观澜报错。 */
const FAILED = [
  ...COMPLETED.map((t) => (t.id === 'fx_run_3' ? { ...t, status: 'failed' } : t)),
];

const evidence = {
  startedAt: Date.now(),
  labels: ['a-baseline', 'b-candidate'],
  notes: [
    '数据面：**只有 world-sync 快照**（夹具不下行任何 task.* 事件）—— 正式形态下事件路是空的。',
    '同数据：A / B 两页连同一个夹具 ⇒ 同一时刻收到同一份快照。',
    'A = 基线（基线提交 62661ff5，无本任务改动）；B = 候选（本任务工作区）。',
    '窄屏（640×900）下产品的侧栏 HUD 覆盖整个视口（战场画布在 HUD 之下）—— 这是产品现状，',
    '  故窄屏额外出一份「仅战场画布」帧（narrow-*-canvas.png，临时隐藏 HUD 覆盖层），',
    '  两份都在，评审可自行取舍。',
    '语义 verdict（气泡长什么样、位置对不对）留给父会话看图评审；本文件只留机器事实。',
    '气泡按句池分类（pool 字段）：state:* = 状态池、event:* = 事件池、personality = 状态池的 20% 彩蛋替换、',
    '  idle = 闲置彩蛋（全场静默 15s 后的闲话，**与任务气泡无关** —— 基线页因为没有任务气泡而更容易触发）。',
  ],
  frames: {},
  failures: [],
};
const mark = (name, extra) => {
  evidence.frames[name] = { ...(evidence.frames[name] ?? {}), ...extra };
};

function check(condition, message) {
  if (!condition) evidence.failures.push(message);
}

/**
 * 临时隐藏 HUD 覆盖层（窄屏下侧栏盖住整个视口 ⇒ 只看战场画布层）。
 *
 * why 藏的是 #hud-side 而不是 #hud-root：#hud-root 是 #hud-side 的**子节点**
 *   （main-entry.ts 的挂载注释：#hud-side 是 #hud-root 的父级）⇒ 藏子节点藏不住覆盖层。
 */
async function withCanvasOnly(s, fn) {
  const handle = await s.page.addStyleTag({
    content: '#hud-side { display: none !important; }',
  });
  try {
    return await fn();
  } finally {
    await handle.evaluate((el) => el.remove()).catch(() => {});
  }
}

/** 一段：推快照 → 等 → 抓帧 + 记机器事实。 */
async function stage(pair, name, tasks, { settleMs = 0, alsoCanvas = false } = {}) {
  await pushTasks(tasks);
  if (settleMs > 0) await sleep(settleMs);
  const row = {};
  for (const s of pair) {
    const box = await actorBox(s);
    const facts = await probe(s);
    await shot(s, name);
    await clipShot(s, name, box);
    if (alsoCanvas) {
      await withCanvasOnly(s, async () => {
        await s.page.screenshot({ path: path.join(OUT, `${s.label}-${name}-canvas.png`) });
      });
    }
    row[s.label] = {
      bubbles: facts.bubbles,
      units: facts.units
        .filter((u) => Object.values(ACTORS).includes(u.characterId))
        .map((u) => ({ name: NAME_OF[u.characterId] ?? u.characterId, sx: u.sx, sy: u.sy, phase: u.phase })),
      phases: facts.units
        .filter((u) => Object.values(ACTORS).includes(u.characterId))
        .map((u) => ({ name: NAME_OF[u.characterId] ?? u.characterId, phase: u.phase })),
      box,
      errors: s.errors.slice(),
    };
    s.errors.length = 0;
  }
  mark(name, row);
  return row;
}

/** 跑一遍完整的四段（两页同时跑 ⇒ 同数据）。 */
async function runSequence(pair, prefix, { alsoCanvas = false } = {}) {
  // ① 基线快照（存量完成态）→ 首帧不补说。
  await stage(pair, `${prefix}00-baseline`, BASELINE, { settleMs: 2500, alsoCanvas });
  // ② 三人开工 → 状态气泡走沉降期（1200ms）⇒ 等 2.6s 再抓。
  await stage(pair, `${prefix}01-started`, STARTED, { settleMs: 2600, alsoCanvas });
  // ③ 完成（事件键，立即冒）—— 距上一条气泡 >5s ⇒ 冷却已过。
  await sleep(5500);
  await stage(pair, `${prefix}02-completed`, COMPLETED, { settleMs: 400, alsoCanvas });
  // ④ 报错（事件键，立即冒）。
  await sleep(5500);
  await stage(pair, `${prefix}03-failed`, FAILED, { settleMs: 400, alsoCanvas });
}

const a = await openPage('a-baseline', A_PORT, { width: 1440, height: 900 });
const b = await openPage('b-candidate', B_PORT, { width: 1440, height: 900 });
const pair = [a, b];

// 宽屏（1440×900）
await runSequence(pair, '');

// 窄屏（640×900）：重开两页（基线重新建立 ⇒ 首帧不补说可复验）。
await a.browser.close();
await b.browser.close();
const a2 = await openPage('a-baseline', A_PORT, { width: 640, height: 900 });
const b2 = await openPage('b-candidate', B_PORT, { width: 640, height: 900 });
await runSequence([a2, b2], 'narrow-', { alsoCanvas: true });

for (const s of [a2, b2]) {
  mark('errors', { [s.label]: s.errors });
  await s.browser.close();
}

/* ------------------------------------------------------------------ *
 * 机器判定（语义留给父会话看图）
 * ------------------------------------------------------------------ */

const bubblesOf = (frame, label) => (evidence.frames[frame]?.[label]?.bubbles ?? []).map((b) => b.text);
const poolsOf = (frame, label) => (evidence.frames[frame]?.[label]?.bubbles ?? []).map((b) => b.pool);
/**
 * 任务气泡（状态池 / 事件池）—— **不含闲置彩蛋**（idle 是静默 15s 后的闲话，与本任务无关）。
 *
 * why 含 personality：性格彩蛋是**状态池气泡的 20% 替换**（core/theme/bubble-copy.ts 的
 *   createSpeechCopyPicker）—— 冒出来的仍是那句「在开工」，只是被一句闲话顶了 ⇒ 算任务气泡。
 */
const taskPoolsOf = (frame, label) =>
  poolsOf(frame, label).filter(
    (p) => p.startsWith('state:') || p.startsWith('event:') || p === 'personality',
  );
const A = 'a-baseline';
const B = 'b-candidate';

// 抄下来的文案池必须与源文件一致（不然「同句池」的证据就失效了）。
for (const missing of verifyPools()) {
  check(false, `文案池与 src/core/theme/bubble-copy.ts 不一致：${missing}`);
}

// 首帧不补说：两页在基线帧都没有**任务气泡**（存量完成态不播报）。
check(taskPoolsOf('00-baseline', A).length === 0, 'A 基线帧不该有任务气泡');
check(taskPoolsOf('00-baseline', B).length === 0, 'B 基线帧不该有任务气泡（首帧不补说）');
// 开工：基线页没有，候选页有三枚（拾薪 / 执矩 / 观澜）。
check(taskPoolsOf('01-started', A).length === 0, 'A 开工帧不该有任务气泡（缺陷态）');
check(taskPoolsOf('01-started', B).length === 3, `B 开工帧应有 3 枚任务气泡，实到 ${taskPoolsOf('01-started', B).length}`);
// 完成：候选页有完成气泡，基线页没有。
check(taskPoolsOf('02-completed', A).length === 0, 'A 完成帧不该有任务气泡（缺陷态）');
check(taskPoolsOf('02-completed', B).length === 1, `B 完成帧应有 1 枚任务气泡，实到 ${taskPoolsOf('02-completed', B).length}`);
// 报错：候选页有报错气泡，基线页没有。
check(taskPoolsOf('03-failed', A).length === 0, 'A 报错帧不该有任务气泡（缺陷态）');
check(taskPoolsOf('03-failed', B).length === 1, `B 报错帧应有 1 枚任务气泡，实到 ${taskPoolsOf('03-failed', B).length}`);
// 窄屏同样成立。
check(taskPoolsOf('narrow-00-baseline', B).length === 0, 'B 窄屏基线帧不该有任务气泡');
check(taskPoolsOf('narrow-01-started', B).length === 3, `B 窄屏开工帧应有 3 枚任务气泡，实到 ${taskPoolsOf('narrow-01-started', B).length}`);
check(taskPoolsOf('narrow-02-completed', B).length === 1, `B 窄屏完成帧应有 1 枚任务气泡，实到 ${taskPoolsOf('narrow-02-completed', B).length}`);
check(taskPoolsOf('narrow-03-failed', B).length === 1, `B 窄屏报错帧应有 1 枚任务气泡，实到 ${taskPoolsOf('narrow-03-failed', B).length}`);
// 基线页在所有帧里都没有任务气泡（缺陷态的全量断言）。
for (const frame of Object.keys(evidence.frames)) {
  if (frame === 'errors') continue;
  check(taskPoolsOf(frame, A).length === 0, `A ${frame} 帧出现了任务气泡（缺陷态应为零）`);
}

// 同句池：完成气泡出自 event:complete 池、报错气泡出自 event:error 池；
//   开工气泡出自状态池（thinking / working）或性格彩蛋池（状态池的 20% 替换）——
//   两者都是**事件路同款**的机制（core/theme/bubble-copy.ts 的 createSpeechCopyPicker）。
for (const frame of ['02-completed', 'narrow-02-completed']) {
  check(poolsOf(frame, B).every((p) => p === 'event:complete'), `${frame}：完成气泡不在 event:complete 池（${poolsOf(frame, B).join(',')}）`);
}
for (const frame of ['03-failed', 'narrow-03-failed']) {
  check(poolsOf(frame, B).every((p) => p === 'event:error'), `${frame}：报错气泡不在 event:error 池（${poolsOf(frame, B).join(',')}）`);
}
for (const frame of ['01-started', 'narrow-01-started']) {
  check(
    poolsOf(frame, B).every((p) => p.startsWith('state:') || p === 'personality'),
    `${frame}：开工气泡不在状态池/性格池（${poolsOf(frame, B).join(',')}）`,
  );
}

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'ab-capture.json'), JSON.stringify(evidence, null, 1));
console.log('DONE', OUT, 'failures:', evidence.failures.length);
if (evidence.failures.length > 0) {
  for (const f of evidence.failures) console.log('  FAIL', f);
  process.exitCode = 1;
}
