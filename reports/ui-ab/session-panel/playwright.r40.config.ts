/**
 * 阅读列 e2e 的 R2 返修专用配置（mission_1796730398081_40 · task_1796730398081_15）。
 *
 * why 另起一份而不是用 tests/e2e/playwright.reading-column.config.ts：
 *   那份写死 `baseURL: http://localhost:7523`（owner 的 dev 实例 —— 不许用、不许动）。
 *   这里把 baseURL 指到为候选检出现起的 vite（ab-dev.mjs，world-sync 指向 ab-fixture.mjs 假服务）。
 *
 * 与原配置逐项对齐：单文件、单 worker、不重试、90s 超时、Desktop Chrome 设备档；
 * testDir 仍指向仓库的 tests/e2e（spec 不复制 —— 验的是真文件）。
 *
 * 用法（从仓库根）：
 *   npx playwright test --config reports/ui-ab/session-panel/playwright.r40.config.ts
 * 注意：spec 把截图写到相对 cwd 的 `reports/shots`（已跟踪的证据图）——
 *   想保持工作区干净就从别的目录发起同一条命令（见 reports/weak-model/mission_40_r2_session_panel.md）。
 */

import { defineConfig, devices } from '@playwright/test';
import os from 'node:os';
import path from 'node:path';

/** 候选检出上 ab-dev.mjs 起的 vite 端口（AB_E2E_BASE_URL 可覆盖）。 */
const BASE_URL = process.env.AB_E2E_BASE_URL ?? 'http://127.0.0.1:7813';

export default defineConfig({
  testDir: path.resolve(__dirname, '../../../tests/e2e'),
  testMatch: ['**/reading-column.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  // 浏览器上下文的临时产物落到 /tmp —— 不往仓库里写未跟踪目录。
  outputDir: path.join(os.tmpdir(), 'm40r2-pw-output'),
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    ...devices['Desktop Chrome'],
    // 本机没装 playwright 自带的 headless shell（`npx playwright install` 要联网下二进制）——
    // 直接用系统 chromium（与 ab-capture.mjs 同一个可执行文件），不引入任何新依赖。
    launchOptions: {
      executablePath: process.env.AB_E2E_CHROMIUM ?? '/usr/bin/chromium',
      args: ['--no-sandbox'],
    },
  },
});
