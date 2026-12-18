#!/usr/bin/env node
/**
 * LOD 大地图远景 spike 实测驱动（task_1797597438772_6 · R4）。
 *
 * 用法：node spike/bench/run-lod-bench.mjs [--only=<filter>] [--frames=240] [--seed=20261218]
 *
 * why 要本文件（而不是直接跑 demo 页）：demo 页只负责「被测」（出图 + 报数），
 *   本文件负责「测量口径 + 取证 + 落盘」。口径必须与 spike/bench/run-bench.mjs 逐字一致
 *   （帧预算 66ms/帧；主指标 = 每帧「绘制 + 强制同步」耗时；WebGL 用 readPixels(1px)
 *   强制同步，canvas2d 用 getImageData(1px)；强制同步是必须的 —— Chromium 的
 *   gl.finish() 不等光栅化完成，见 spike/bench/pages/scenarios/common.js 文件头）。
 *
 * 三条纪律：
 *   1. 不改既有文件：本文件是新增；demo 页 src/world/scenes/spike/lod/lod-map.html
 *      原样读取，只在内存里把 module URL 改写成打包产物（不落盘、不改仓库里的页面）；
 *   2. 不许伪造图片：每张截图落盘前先做「非黑像素 + 不透明像素 + 颜色桶数」体检，
 *      全黑/空图会在结果里显式标红（verifyShot 的 verdict 字段）；
 *   3. 同机同口径：所有格子在同一浏览器实例、同一块画布（2048x1152）、同一 seed、
 *      同一帧数下串行跑；绝对毫秒因 SwiftShader 软光栅只作同口径相对趋势。
 */

import { createServer } from 'node:http';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const LOD_DIR = join(REPO, 'src', 'world', 'scenes', 'spike', 'lod');
const OUT_DIR = join(REPO, 'spike', 'results', 'lod');
const SHOT_DIR = join(REPO, 'reports', 'design', 'world-art-pipeline', 'ab');
/** 打包产物落临时目录（不入 git）。 */
const LAB_DIR = '/tmp/lod-lab';

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = args.find((a) => a.startsWith("--" + name + "="));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const only = argOf("only", null);
const frames = Number.parseInt(argOf("frames", "240"), 10);
const seed = Number.parseInt(argOf("seed", "20261218"), 10);
const switchFrames = Number.parseInt(argOf("switchFrames", "180"), 10);
const switchAt = Number.parseInt(argOf("switchAt", "60"), 10);
const CHROMIUM = argOf('chromium', '/usr/bin/chromium');

/** 帧预算（ms/帧，60fps 的 2 帧余量）—— 与仓内 bench 同值。 */
const FRAME_BUDGET_MS = 66;

/** 依赖解析：先走仓内 node_modules，再退回主检出的软链目标。 */
function loadDep(id) {
  const candidates = [
    id,
    join(REPO, 'node_modules', id),
    '/home/hotjp/Work/stratix-autopilot/node_modules/' + id,
  ];
  for (const c of candidates) {
    try {
      return require(c);
    } catch {
      /* 试下一个 */
    }
  }
  throw new Error('[lod-bench] 依赖不可用：' + id);
}

const { chromium } = loadDep('playwright-core');
const esbuild = loadDep('esbuild');

/** 压测格：renderer x N。 */
const PERF_CELLS = [];
// canvas2d 三变体（画布上下文写法的受控 A/B）：omit / cpu 在三档 N 上都跑；
// explicit-false 只跑两端档（它是「omit vs 显式 false」这组对照的中间项）。
for (const renderer of ['canvas2d', 'canvas2d-cpu']) {
  for (const n of [200, 500, 1000]) {
    PERF_CELLS.push({ mode: 'perf', renderer, n, frames, seed });
  }
}
for (const n of [200, 1000]) {
  PERF_CELLS.push({ mode: 'perf', renderer: 'canvas2d-accel', n, frames, seed });
}
for (const n of [200, 500, 1000]) {
  PERF_CELLS.push({ mode: 'perf', renderer: 'webgl', n, frames, seed });
}

/** 切档格：远景跑一段 → 帧内切近景 → 近景跑一段。 */
const SWITCH_CELLS = [];
for (const renderer of ['canvas2d', 'canvas2d-cpu', 'webgl']) {
  for (const n of [500, 1000]) {
    SWITCH_CELLS.push({ mode: 'switch', renderer, n, frames: switchFrames, switchAt, seed });
  }
}

/** 截图格：远景 / 近景各出一张（切档前后）。 */
const SHOT_CELLS = [];
for (const renderer of ['canvas2d', 'webgl']) {
  for (const n of [200, 500, 1000]) {
    SHOT_CELLS.push({ mode: "far", renderer, n });
    SHOT_CELLS.push({ mode: "near", renderer, n });
  }
}
// canvas2d-cpu 只在 n=1000 出一组（与 canvas2d 逐像素对照，证明差异只在画布后端、不在画面）。
for (const renderer of ['canvas2d-cpu', 'canvas2d-accel']) {
  SHOT_CELLS.push({ mode: 'far', renderer, n: 1000 });
  SHOT_CELLS.push({ mode: 'near', renderer, n: 1000 });
}

const MIME_JS = 'text/javascript; charset=utf-8';

/** 打包 demo 页的 TS 模块（esbuild；phaser 走官方 esm 发行包，避免从源码重打 8MB）。 */
async function bundleLod() {
  await mkdir(LAB_DIR, { recursive: true });
  const outfile = join(LAB_DIR, 'lod-main.js');
  await esbuild.build({
    entryPoints: [join(LOD_DIR, 'lod-main.ts')],
    bundle: true,
    format: 'esm',
    target: 'es2020',
    platform: 'browser',
    outfile,
    alias: {
      // 用 UMD 发行包（官方 release build，CJS 语义）而不是 dist/phaser.esm.js：
      //   后者没有 default 导出（实测：其 export 语句里不含 " as default"；文件里那两处
      //   "as default" 在文档注释中）⇒ import Phaser from 'phaser' 在它上面直接编译失败。
      //   UMD 包走 esbuild 的 CJS 互操作 ⇒ default = module.exports = 完整 Phaser 命名空间
      //   （含 Core.Events），与仓内 vite dev 走 main 字段（CJS）口径一致。
      phaser: join(REPO, 'node_modules', 'phaser', 'dist', 'phaser.js'),
    },
    define: { 'process.env.NODE_ENV': '"production"', global: 'globalThis' },
    logLevel: 'warning',
  });
  return outfile;
}

/**
 * 静态服务：只服务两样东西。
 *   /lod-map.html —— 仓库里真实的 demo 页（仅内存改写 module URL，磁盘上的文件不动）；
 *   /lod-main.js  —— esbuild 打包产物。
 */
function startServer() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/lod-main.js') {
        const body = await readFile(join(LAB_DIR, 'lod-main.js'));
        res.writeHead(200, { 'content-type': MIME_JS });
        res.end(body);
        return;
      }
      const html = await readFile(join(LOD_DIR, 'lod-map.html'), 'utf8');
      const patched = html.replace('src="./lod-main.ts"', 'src="/lod-main.js"');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(patched);
    } catch (err) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(String(err && err.message));
    }
  });
  return new Promise((r) =>
    server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })),
  );
}

/** 等页面侧就绪（demo 页自己打 dataset.lodReady / dataset.lodError）。 */
async function waitReady(page) {
  await page.waitForFunction(
    () => document.body.dataset.lodReady === '1' || !!document.body.dataset.lodError,
    null,
    { timeout: 240000 },
  );
  return page.evaluate(() => document.body.dataset.lodError ?? null);
}

/** 截图体检：非黑比例 / 不透明比例 / 颜色桶数 / 平均亮度（全黑 ⇒ verdict=BLACK）。 */
async function verifyShot(page, dataUrl) {
  return page.evaluate(async (url) => {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let nonBlack = 0;
    let opaque = 0;
    let lumaSum = 0;
    const buckets = new Set();
    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a > 8) {
        opaque += 1;
        lumaSum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        buckets.add(
          String(data[i] >> 4) + ',' + String(data[i + 1] >> 4) + ',' + String(data[i + 2] >> 4),
        );
      }
      if (data[i] > 8 || data[i + 1] > 8 || data[i + 2] > 8) nonBlack += 1;
    }
    const px = canvas.width * canvas.height;
    const ratio = nonBlack / px;
    let verdict = 'OK';
    if (opaque === 0) verdict = "BLACK";
    else if (ratio < 0.01) verdict = 'NEAR_BLANK';
    else if (buckets.size < 4) verdict = 'FLAT';
    return {
      w: canvas.width,
      h: canvas.height,
      nonBlackRatio: Math.round(ratio * 10000) / 10000,
      opaqueRatio: Math.round((opaque / px) * 10000) / 10000,
      distinctColorBuckets: buckets.size,
      meanLuma: Math.round((lumaSum / Math.max(1, opaque)) * 100) / 100,
      verdict,
    };
  }, dataUrl);
}

/** 跑一格压测/切档。 */
async function runCell(browser, base, cell) {
  const page = await browser.newPage({ viewport: { width: 2100, height: 1300 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const params = new URLSearchParams({
    mode: cell.mode,
    renderer: cell.renderer,
    n: String(cell.n),
    frames: String(cell.frames),
    seed: String(cell.seed),
    switchAt: String(cell.switchAt ?? 60),
  });
  const url = base + '/lod-map.html?' + params.toString();
  process.stdout.write('▶ ' + cell.mode + '/' + cell.renderer + '/n=' + cell.n + ' … ');
  let payload;
  let pageError = null;
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    pageError = await waitReady(page);
    payload = await page.evaluate(() => window.__lodPerf ?? window.__lodSwitch ?? null);
  } catch (err) {
    payload = { error: String(err && err.message) };
  }
  await page.close();
  if (errors.length) payload = { ...(payload ?? {}), pageErrors: errors };
  if (pageError) payload = { ...(payload ?? {}), pageError };
  return payload;
}

/** 出一张图（落盘 + 体检）。 */
async function shootCell(browser, base, cell, fileName) {
  const page = await browser.newPage({ viewport: { width: 2100, height: 1300 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const params = new URLSearchParams({
    mode: cell.mode,
    renderer: cell.renderer,
    n: String(cell.n),
    seed: String(seed),
  });
  const url = base + '/lod-map.html?' + params.toString();
  process.stdout.write('📷 ' + cell.mode + '/' + cell.renderer + '/n=' + cell.n + ' → ' + fileName + ' … ');
  let record;
  try {
    await page.goto(url, { waitUntil: 'load', timeout: 60000 });
    const pageError = await waitReady(page);
    if (pageError) throw new Error('页面报错：' + pageError);
    const dataUrl = await page.evaluate(() => window.__lod.snapshot());
    const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
    await mkdir(SHOT_DIR, { recursive: true });
    await writeFile(join(SHOT_DIR, fileName), buf);
    const check = await verifyShot(page, dataUrl);
    record = {
      cell: cell.mode + '/' + cell.renderer + '/n=' + cell.n,
      file: fileName,
      bytes: buf.length,
      check,
      pageErrors: errors,
    };
  } catch (err) {
    record = {
      cell: cell.mode + '/' + cell.renderer + '/n=' + cell.n,
      file: fileName,
      error: String(err && err.message),
      pageErrors: errors,
    };
  }
  await page.close();
  return record;
}

/** 并排拼图（demo 页自带 montage API）。 */
async function shootMontage(browser, base, cell, fileName) {
  const page = await browser.newPage({ viewport: { width: 2100, height: 1300 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const params = new URLSearchParams({
    mode: "far",
    renderer: cell.renderer,
    n: String(cell.n),
    seed: String(seed),
  });
  process.stdout.write('🧩 montage/' + cell.renderer + '/n=' + cell.n + ' → ' + fileName + ' … ');
  let record;
  try {
    await page.goto(base + '/lod-map.html?' + params.toString(), { waitUntil: 'load', timeout: 60000 });
    const pageError = await waitReady(page);
    if (pageError) throw new Error('页面报错：' + pageError);
    const dataUrl = await page.evaluate(() => window.__lod.montage());
    const buf = Buffer.from(dataUrl.split(',')[1], 'base64');
    await mkdir(SHOT_DIR, { recursive: true });
    await writeFile(join(SHOT_DIR, fileName), buf);
    const check = await verifyShot(page, dataUrl);
    record = {
      cell: 'montage/' + cell.renderer + '/n=' + cell.n,
      file: fileName,
      bytes: buf.length,
      check,
      pageErrors: errors,
    };
  } catch (err) {
    record = {
      cell: 'montage/' + cell.renderer + '/n=' + cell.n,
      file: fileName,
      error: String(err && err.message),
      pageErrors: errors,
    };
  }
  await page.close();
  return record;
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const bundle = await bundleLod();
  console.log('[lod-bench] 打包完成：' + bundle);
  const { server, port } = await startServer();
  const base = 'http://127.0.0.1:' + port;

  const browser = await chromium.launch({
    executablePath: CHROMIUM,
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--enable-precise-memory-info',
      '--hide-scrollbars',
      '--mute-audio',
    ],
  });

  const env = await (async () => {
    const page = await browser.newPage();
    await page.goto(base + '/lod-map.html?mode=far&n=1');
    const info = await page.evaluate(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2') ?? c.getContext('webgl');
      const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return {
        userAgent: navigator.userAgent,
        webgl: !!gl,
        renderer: gl
          ? dbg
            ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)
            : gl.getParameter(gl.RENDERER)
          : null,
        vendor: gl
          ? dbg
            ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL)
            : gl.getParameter(gl.VENDOR)
          : null,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: navigator.deviceMemory ?? null,
        precisionMemory: !!(performance && performance.memory),
      };
    });
    await page.close();
    return info;
  })();
  console.log('[lod-bench] 渲染器：' + env.renderer + '（厂商 ' + env.vendor + '）');
  console.log('[lod-bench] 堆读数可用：' + env.precisionMemory);

  const perfResults = [];
  for (const cell of PERF_CELLS) {
    const key = cell.mode + '/' + cell.renderer + '/n=' + cell.n;
    if (only && !key.includes(only)) continue;
    const payload = await runCell(browser, base, cell);
    perfResults.push({ cell: key, ...payload });
    const f = payload && payload.frameMs;
    console.log(
      f
        ? '✓ p50=' + f.p50 + 'ms p95=' + f.p95 + 'ms calls=' + payload.drawCalls.p50 + ' memΔ=' + payload.memory.heapDeltaMB + 'MB within66=' + payload.withinBudget66
        : '✗ ' + JSON.stringify(payload).slice(0, 200)
    );
    await writeFile(join(OUT_DIR, cell.renderer + '-n' + cell.n + '-perf.json'), JSON.stringify(payload, null, 2));
  }

  const switchResults = [];
  for (const cell of SWITCH_CELLS) {
    const key = cell.mode + '/' + cell.renderer + '/n=' + cell.n;
    if (only && !key.includes(only)) continue;
    const payload = await runCell(browser, base, cell);
    switchResults.push({ cell: key, ...payload });
    console.log(
      payload && payload.switchFrameMs !== undefined
        ? '✓ 切档帧=' + payload.switchFrameMs + 'ms（切档 op=' + payload.switchOpMs + 'ms）'
        : '✗ ' + JSON.stringify(payload).slice(0, 200)
    );
    await writeFile(join(OUT_DIR, cell.renderer + '-n' + cell.n + '-switch.json'), JSON.stringify(payload, null, 2));
  }

  const shotResults = [];
  for (const cell of SHOT_CELLS) {
    const key = cell.mode + '/' + cell.renderer + '/n=' + cell.n;
    if (only && !key.includes(only)) continue;
    const fileName = 'lod-' + cell.mode + '-' + cell.renderer + '-n' + cell.n + '.png';
    const record = await shootCell(browser, base, cell, fileName);
    shotResults.push(record);
    console.log(
      record.check
        ? '✓ ' + record.file + ' ' + record.check.verdict + ' 非黑=' + record.check.nonBlackRatio + ' 桶=' + record.check.distinctColorBuckets
        : '✗ ' + record.file + ' ' + record.error
    );
  }

for (const renderer of ['canvas2d', 'canvas2d-cpu', 'canvas2d-accel', 'webgl']) {
  const fileName = 'lod-montage-' + renderer + '-n1000.png';
  const record = await shootMontage(browser, base, { renderer, n: 1000 }, fileName);
  shotResults.push(record);
  console.log(
    record.check
      ? '✓ ' + record.file + ' ' + record.check.verdict + ' 非黑=' + record.check.nonBlackRatio + ' 桶=' + record.check.distinctColorBuckets
      : '✗ ' + record.file + ' ' + record.error
  );
}

await writeFile(join(OUT_DIR, 'summary.json'), JSON.stringify({ env, perf: perfResults, switch: switchResults, shots: shotResults }, null, 2));

await browser.close();
server.close();

console.log('\n=== 汇总（帧预算 66ms/帧 · SwiftShader 软光栅 · 绝对毫秒只作同口径相对趋势）===');
console.log('cell'.padEnd(30) + 'p50'.padEnd(9) + 'p95'.padEnd(9) + 'calls'.padEnd(8) + 'memMB'.padEnd(10) + '≤66ms');
for (const r of perfResults) {
  const f = r.frameMs;
  if (!f) {
    console.log(String(r.cell).padEnd(30) + 'ERROR');
    continue;
  }
  console.log(
    String(r.cell).padEnd(30) +
      String(f.p50).padEnd(9) +
      String(f.p95).padEnd(9) +
      String(r.drawCalls.p50).padEnd(8) +
      String(r.memory.heapDeltaMB).padEnd(10) +
      (r.withinBudget66 ? '是' : '否')
  );
}
console.log('\n=== 截图体检 ===');
for (const s of shotResults) {
  console.log(
    String(s.file ?? '(none)').padEnd(38) +
      (s.check ? s.check.verdict + ' 非黑=' + s.check.nonBlackRatio + ' 桶=' + s.check.distinctColorBuckets : 'ERROR')
  );
}
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
