import { spawn } from 'node:child_process';
import { chromium } from '@playwright/test';

const port = Number(process.env.WEBBOOT_PORT ?? 7749);
const root = new URL('..', import.meta.url);
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: root,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOutput = '';
server.stdout.on('data', (chunk) => { serverOutput += chunk.toString(); });
server.stderr.on('data', (chunk) => { serverOutput += chunk.toString(); });
let browser;
let result;
try {
  for (let attempt = 0; attempt < 100 && !serverOutput.includes('Local:'); attempt += 1) {
    if (server.exitCode !== null) throw new Error(`vite exited early (${server.exitCode})\n${serverOutput}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!serverOutput.includes('Local:')) throw new Error(`vite did not become ready\n${serverOutput}`);
  browser = await chromium.launch({ executablePath: process.env.WEBBOOT_CHROMIUM ?? chromium.executablePath(), headless: true });
  const page = await browser.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.stack ?? error.message));
  await page.goto(`http://127.0.0.1:${port}/?stratix-remote=1`, { waitUntil: 'domcontentloaded' });
  let overflowVisible = true;
  try {
    await page.locator('[data-role="overflow"]').waitFor({ state: 'visible', timeout: 30_000 });
  } catch {
    overflowVisible = false;
  }
  result = { url: page.url(), overflowVisible, pageErrors };
  console.log(JSON.stringify(result, null, 2));
  if (!overflowVisible || pageErrors.length > 0) process.exitCode = 1;
} catch (error) {
  console.error(error);
  console.error(serverOutput);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await new Promise((resolve) => {
    if (server.exitCode !== null) resolve();
    else server.once('exit', resolve);
  });
}
