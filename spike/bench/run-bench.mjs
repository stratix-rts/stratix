/**
 * spike 测量驱动（node + playwright-core + 系统 /usr/bin/chromium headless）。
 *
 * 用法：node bench/run-bench.mjs [--only=stacking] [--out=<dir>]
 *
 * 测量口径（与任务合同一致，不得改）：
 *   - 帧预算 66ms/帧。
 *   - 每格跑固定帧数（warmup 不计入），产出 fps / 每帧耗时原始数组。
 *   - WebGL 侧额外统计 gl.drawElements/drawArrays 调用数（draw call 计数补丁）。
 *
 * 产物：results/<cell>.json（原始数据）+ results/summary.json（汇总表）
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('/home/hotjp/Work/stratix-autopilot-data/task-workspaces/task_1797423972769_19/worktree/node_modules/playwright-core');

const HERE = dirname(fileURLToPath(import.meta.url));
const SPIKE = resolve(HERE, '..');
const REPO = resolve(SPIKE, '..');
const OUT = resolve(HERE, '..', 'results');

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};
const only = argOf('only', null);
const outDir = resolve(argOf('out', OUT));

const CELLS = [
  { scenario: 'stacking', tier: 'A' },
  { scenario: 'stacking', tier: 'C1' },
  { scenario: 'stacking', tier: 'B' },
  { scenario: 'stacking', tier: 'B2' },
  { scenario: 'grass', tier: 'A' },
  { scenario: 'grass', tier: 'B' },
  { scenario: 'lighting', tier: 'A' },
  { scenario: 'lighting', tier: 'B' },
  // 口径校准格：量 canvas2d 与 WebGL 在本机的填充率倍率（本机无 GPU ⇒ 软件光栅）
  { scenario: 'calibration', tier: 'canvas2d' },
  { scenario: 'calibration', tier: 'webgl' },
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

/** 静态服务：/vendor/pixi.mjs 映射到 spike/node_modules/pixi.js/dist/pixi.mjs */
function startServer() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      let filePath;
      if (url.pathname === '/vendor/pixi.mjs') {
        filePath = join(SPIKE, 'node_modules', 'pixi.js', 'dist', 'pixi.mjs');
      } else if (url.pathname.startsWith('/scenarios/')) {
        filePath = join(HERE, 'pages', url.pathname);
      } else {
        filePath = join(HERE, 'pages', url.pathname === '/' ? '/index.html' : url.pathname);
      }
      const body = await readFile(filePath);
      res.writeHead(200, { 'content-type': MIME[filePath.slice(filePath.lastIndexOf('.'))] ?? 'application/octet-stream' });
      res.end(body);
    } catch (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end(String(err && err.message));
    }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const { server, port } = await startServer();
  const base = `http://127.0.0.1:${port}`;

  const browser = await chromium.launch({
    executablePath: '/usr/bin/chromium',
    args: [
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--hide-scrollbars',
      '--mute-audio',
    ],
  });

  const env = await (async () => {
    const page = await browser.newPage();
    await page.goto(`${base}/index.html`);
    const info = await page.evaluate(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
      return {
        userAgent: navigator.userAgent,
        webgl2: !!gl,
        renderer: gl ? (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : null,
        vendor: gl ? (dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)) : null,
        hardwareConcurrency: navigator.hardwareConcurrency,
        deviceMemory: navigator.deviceMemory ?? null,
      };
    });
    await page.close();
    return info;
  })();

  const results = [];
  for (const cell of CELLS) {
    if (only && !`${cell.scenario}/${cell.tier}`.includes(only)) continue;
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    const url = `${base}/index.html?scenario=${cell.scenario}&tier=${cell.tier}`;
    process.stdout.write(`▶ ${cell.scenario}/${cell.tier} … `);
    let payload;
    try {
      await page.goto(url, { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(() => window.__BENCH_DONE__ === true, null, { timeout: 180000 });
      payload = await page.evaluate(() => window.__BENCH_RESULT__);
    } catch (err) {
      payload = { cell: `${cell.scenario}/${cell.tier}`, error: String(err && err.message) };
    }
    if (errors.length) payload.pageErrors = errors;
    payload.env = env;
    results.push(payload);
    await writeFile(join(outDir, `${cell.scenario}-${cell.tier}.json`), JSON.stringify(payload, null, 2));
    console.log(payload.error ? `✗ ${payload.error}` : `✓ ${payload.summary}`);
    await page.close();
  }

  await writeFile(join(outDir, 'summary.json'), JSON.stringify({ env, results }, null, 2));
  await browser.close();
  server.close();

  console.log('\n=== 汇总（帧预算 66ms/帧）===');
  console.log('cell'.padEnd(16), 'engine'.padEnd(38), 'avg(ms)'.padEnd(10), 'p95(ms)'.padEnd(10), 'fps(无节流)'.padEnd(13), '≤66ms');
  for (const r of results) {
    if (r.error) {
      console.log(`${r.cell}`.padEnd(16), `ERROR: ${r.error}`);
      continue;
    }
    console.log(
      String(r.cell).padEnd(16),
      String(r.engine).slice(0, 36).padEnd(38),
      String(r.avgMs).padEnd(10),
      String(r.p95Ms).padEnd(10),
      String(r.unthrottledFps).padEnd(13),
      r.withinBudget66 ? '是' : '否',
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
