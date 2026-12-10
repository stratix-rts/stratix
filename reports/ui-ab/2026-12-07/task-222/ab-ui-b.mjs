// task_222 A/B：B 侧 vite（HTTP → 7724，/ws → 7725），与 7723 现状同一台 service。
import { createRequire } from 'node:module';
const require = createRequire('/home/hotjp/Work/stratix-autopilot/package.json');
const { createServer } = require('vite');
const [root, portArg] = process.argv.slice(2);
process.env.STRATIX_REMOTE = '1';
process.env.STRATIX_WORLD_SYNC_URL = 'ws://127.0.0.1:7724/ws/world-sync';
process.env.STRATIX_ONBOARDING_FORCE = '';
const server = await createServer({
  root,
  configFile: `${root}/vite.config.ts`,
  cacheDir: `/tmp/ab222/vite-cache-${portArg}`,
  server: {
    host: '127.0.0.1',
    port: Number(portArg),
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:7724', changeOrigin: true, ws: true },
      '/textures': { target: 'http://127.0.0.1:7724', changeOrigin: true },
      '/ws': { target: 'ws://127.0.0.1:7725', changeOrigin: true, ws: true },
    },
  },
});
await server.listen();
console.log(`UI ${root} → http://127.0.0.1:${portArg}/ (api 7724, ws 7725)`);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => { await server.close(); process.exit(0); });
}
