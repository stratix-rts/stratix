import { defineConfig, devices } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const BASE_URL = 'http://127.0.0.1:7828';

export default defineConfig({
  testDir: __dirname,
  testMatch: ['**/session-panel.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  timeout: 90_000,
  outputDir: path.join(os.tmpdir(), 'session-panel-pw-output'),
  webServer: {
    command: 'npx vite --config tests/e2e/vite.session-panel.config.ts',
    cwd: ROOT,
    url: `${BASE_URL}/src/app/main/index.html`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
  use: {
    baseURL: BASE_URL,
    ...devices['Desktop Chrome'],
    launchOptions: {
      executablePath: process.env.SESSION_PANEL_CHROMIUM ?? '/usr/bin/chromium',
      args: ['--no-sandbox'],
    },
  },
});
