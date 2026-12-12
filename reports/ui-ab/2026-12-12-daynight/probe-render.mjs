#!/usr/bin/env node
/**
 * 渲染探针：查「为什么画面比 token 暗」——把 HUD 叠层与 canvas 原始像素分开量。
 *
 * what：① canvas 原始像素（去掉 HUD 叠层）② 叠层链的 opacity/filter/background ③ 相机背景。
 * how：复用捕获脚本那套 service + vite 装配（同一份壳），只做只读探测。
 * why：报告里的对比度读数必须对得上**屏幕上的颜色**，不能只对 token。
 *
 * 用法：node reports/ui-ab/2026-12-12-daynight/probe-render.mjs [day|night]
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright';

import { killTree, launch, log, must, portFree, waitFor } from '../../../e2e-tests/lib/service-harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..', '..');
const TSX = path.join(REPO, 'node_modules', '.bin', 'tsx');
const TSCONFIG = path.join(REPO, 'tsconfig.json');
const SERVICE_PROCESS = path.join(REPO, 'e2e-tests', 'qa-full-flow', 'qa-service-process.ts');
const VITE_SERVER = path.join(HERE, 'capture-vite-server.ts');
const INSTANCE_A = path.join(REPO, 'e2e-tests', 'fixtures', 'm2-instance-a');
const INSTANCE_B = path.join(REPO, 'e2e-tests', 'fixtures', 'm2-instance-b');
const USER_PORTS = [7523, 7524, 7525, 9222];
const VIEWPORT = { width: 1440, height: 900 };

async function pickFreePort(range) {
  for (let port = range[0]; port <= range[1]; port += 1) {
    if (USER_PORTS.includes(port)) continue;
    if (await portFree(port)) return port;
  }
  throw new Error('no free port');
}

const MODE = process.argv[2] === 'night' ? 'night' : 'day';

const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'stratix-probe-'));
const sandboxRoot = path.join(workdir, 'sandbox');
const instanceBRoot = path.join(workdir, 'instance-b');
const dataDir = path.join(workdir, 'data');
fs.mkdirSync(sandboxRoot, { recursive: true });
fs.cpSync(INSTANCE_A, sandboxRoot, { recursive: true });
fs.cpSync(INSTANCE_B, instanceBRoot, { recursive: true });

const vitePort = await pickFreePort([7600, 7699]);
const servicePort = await pickFreePort([7800, 7899]);
let service = null;
let vite = null;
let browser = null;
try {
  service = launch('probe-service', TSX, ['--tsconfig', TSCONFIG, SERVICE_PROCESS], {
    cwd: sandboxRoot,
    env: {
      PORT: String(servicePort),
      WS_PORT: String(servicePort),
      DATA_DIR: dataDir,
      BIND_ADDRESS: '127.0.0.1',
      NOCO_ENABLED: 'false',
      SX_QA_PORT: String(servicePort),
      SX_QA_DATA_DIR: dataDir,
      SX_QA_SANDBOX_ROOT: sandboxRoot,
      SX_QA_INSTANCE_B_ROOT: instanceBRoot,
    },
  });
  await waitFor('service ready', () => service.output.some((l) => l.includes('SX_QA_SERVICE_READY')), {
    timeoutMs: 120_000,
    intervalMs: 200,
  });
  vite = launch('probe-vite', TSX, ['--tsconfig', TSCONFIG, VITE_SERVER], {
    cwd: REPO,
    env: { SX_QA_VITE_PORT: String(vitePort), SX_QA_SERVICE_PORT: String(servicePort) },
  });
  await waitFor('vite ready', () => vite.output.some((l) => l.includes('SX_QA_VITE_READY')), {
    timeoutMs: 150_000,
    intervalMs: 250,
  });

  browser = await chromium.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 1 });
  await context.addInitScript((url) => {
    window.electronAPI = { env: { STRATIX_WORLD_SYNC_URL: url } };
  }, `ws://127.0.0.1:${servicePort}/ws/world-sync`);
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${vitePort}/?stratix-day-night=${MODE}`, { waitUntil: 'domcontentloaded' });
  await waitFor(
    'app ready',
    async () => (await page.evaluate(() => Boolean(window.__srfApp?.snapshot?.()?.tasks))) !== null,
    { timeoutMs: 60_000, intervalMs: 300 }
  );
  await new Promise((r) => setTimeout(r, 3000));

  const shot = async (name) => {
    const file = path.join(HERE, `probe-${name}-${MODE}.png`);
    await page.screenshot({ path: file });
    return file;
  };
  const beforeShot = await shot('with-overlay');
  const beforePixel = await page.evaluate(() => {
    const el = document.elementFromPoint(700, 300);
    return el ? el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') : null;
  });

  // 关掉首启向导（capture 里也这么做）—— 看画面亮度变化 ⇒ 有没有整屏压暗的叠层。
  await page.evaluate(() => {
    const skip = [...document.querySelectorAll('button, [role="button"]')].find((b) =>
      (b.textContent ?? '').includes('跳过引导')
    );
    skip?.click();
  });
  await new Promise((r) => setTimeout(r, 800));
  await page.evaluate(() => {
    const host = document.querySelector('#onboarding-host');
    while (host && host.firstChild) host.removeChild(host.firstChild);
  });
  await new Promise((r) => setTimeout(r, 1200));
  const afterShot = await shot('no-overlay');
  const afterPixel = await page.evaluate(() => {
    const el = document.elementFromPoint(700, 300);
    return el ? el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') : null;
  });
  console.log('PROBE_SHOTS', JSON.stringify({ beforeShot, afterShot, beforePixel, afterPixel }));

  const chain = await page.evaluate(() => {
    const canvas = document.querySelector('canvas');
    const describe = (el) => {
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        cls: (el.className && typeof el.className === 'string' ? el.className : '') || null,
        opacity: cs.opacity,
        filter: cs.filter,
        mixBlendMode: cs.mixBlendMode,
        background: cs.backgroundColor,
        zIndex: cs.zIndex,
        position: cs.position,
      };
    };
    const canvasChain = [];
    let node = canvas;
    while (node && canvasChain.length < 8) {
      canvasChain.push(describe(node));
      node = node.parentElement;
    }
    const atCenter = [];
    let hit = document.elementFromPoint(720, 450);
    while (hit && atCenter.length < 8) {
      atCenter.push(describe(hit));
      hit = hit.parentElement;
    }
    const rect = canvas?.getBoundingClientRect();
    return {
      canvasChain,
      atCenter,
      canvasRect: rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : null,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      htmlBackground: getComputedStyle(document.documentElement).backgroundColor,
    };
  });
  console.log(JSON.stringify(chain, null, 1));

  console.log('probe shots written');
} catch (error) {
  console.error('[probe] failed:', error);
} finally {
  if (browser) await browser.close().catch(() => undefined);
  if (vite) killTree(vite.pid);
  if (service) killTree(service.pid);
  fs.rmSync(workdir, { recursive: true, force: true });
}
