#!/usr/bin/env node
/**
 * 窄屏左栏高度约束复测 · dev server 启动器（mission_1796754020384_1）。
 * 照抄 reports/ui-ab/agent-panel-task-form/ab-dev.mjs 的同一套（vite dev + /api /ws 代理到同一台 service），
 * 只换缓存目录前缀与缺省端口（候选 7745 / 基线 7746，SPEC 指定 7745）。
 * 用法：node nr-dev.mjs <root> <port> <ws://127.0.0.1:7724/ws/world-sync>
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 仓库根 = capture/ 上溯四层（reports/ui-ab/2026-12-14/narrow-rail/capture → 根）。
const require = createRequire(path.join(path.resolve(HERE, '../../../../..'), 'package.json'));
const { createServer } = require('vite');

const [root, portArg, wsArg] = process.argv.slice(2);
const ws = new URL(wsArg);
const httpBase = `${ws.protocol === 'wss:' ? 'https' : 'http'}://${ws.host}`;
process.env.STRATIX_REMOTE = '1';
process.env.STRATIX_WORLD_SYNC_URL = wsArg;
process.env.STRATIX_ONBOARDING_FORCE = '';

const server = await createServer({
  root,
  configFile: `${root}/vite.config.ts`,
  cacheDir: `/tmp/nr-rail/vite-cache-${portArg}`,
  server: {
    host: '127.0.0.1',
    port: Number(portArg),
    strictPort: true,
    proxy: {
      '/api': { target: httpBase, changeOrigin: true, ws: true },
      '/textures': { target: httpBase, changeOrigin: true },
      '/ws': { target: `ws://${ws.host}`, changeOrigin: true, ws: true },
    },
  },
});
await server.listen();
console.log(`窄屏左栏复测 dev：${root} → http://127.0.0.1:${portArg}/（world sync ${wsArg}）`);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
