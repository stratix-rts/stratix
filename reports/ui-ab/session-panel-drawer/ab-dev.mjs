#!/usr/bin/env node
/**
 * 「历史抽屉送进可视区」A/B 的 dev server 启动器：照抄 ../session-panel/ab-dev.mjs ——
 *   给一份检出起一个 vite dev server，world-sync / API 都指向同一个夹具（同数据）。
 * 用法：node ab-dev.mjs <root> <port> <ws://127.0.0.1:7841/ws/world-sync>
 */
import { createRequire } from 'node:module';

const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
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
  // 缓存目录按端口分开：基线（/tmp 导出树）与候选各自的预构建缓存不串。
  cacheDir: `/tmp/ab-session-panel-drawer/vite-cache-${portArg}`,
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
console.log(`抽屉 A/B dev：${root} → http://127.0.0.1:${portArg}/（world sync ${wsArg}）`);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
