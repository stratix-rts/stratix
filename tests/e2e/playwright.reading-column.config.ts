/**
 * 阅读列专用 Playwright 配置：自起隔离 Vite，不依赖 owner 的 7523/7524 实例。
 *
 * 用法：npx playwright test --config=tests/e2e/playwright.reading-column.config.ts
 */

import { defineConfig, devices } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const BASE_URL = 'http://127.0.0.1:7827';

export default defineConfig({
  testDir: __dirname,
  testMatch: ['**/reading-column.spec.ts'],
  // 单文件、单 worker —— e2e 起浏览器是 CPU 大户，别并发。
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 90_000,
  outputDir: path.join(os.tmpdir(), 'reading-column-pw-output'),
  webServer: {
    command: 'npx vite --config tests/e2e/vite.reading-column.config.ts',
    cwd: ROOT,
    url: `${BASE_URL}/src/app/main/index.html`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
  use: {
    baseURL: BASE_URL,
    ...devices['Desktop Chrome'],
    launchOptions: {
      executablePath: process.env.READING_COLUMN_CHROMIUM ?? '/usr/bin/chromium',
      args: ['--no-sandbox'],
    },
  },
});
