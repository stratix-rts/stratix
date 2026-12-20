import * as path from 'path';

import { defineConfig } from '@playwright/test';

const repo = path.resolve(__dirname, '../../../..');

export default defineConfig({
  testDir: __dirname,
  testMatch: 'surface-tokens.browser.spec.ts',
  workers: 1,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:7623',
    headless: true,
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    },
  },
  webServer: {
    command: `cd ${repo} && npm run build:task-engine && ./node_modules/.bin/vite --host 127.0.0.1 --port 7623 --strictPort`,
    url: 'http://127.0.0.1:7623',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
