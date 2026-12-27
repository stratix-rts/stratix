#!/usr/bin/env node
/**
 * 新手引导窄屏 A/B 的 dev server 启动器（2026-12-14 · task_1797202187842_18）
 *
 * 给一份检出起一个 vite dev server，world-sync / API 都指向同一个夹具（同数据）。
 * 用法：node dev.mjs <root> <port> <ws://127.0.0.1:7793/ws/world-sync>
 */
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { createServer } = require('vite');

const [root, portArg, wsArg] = process.argv.slice(2);
/**
 * 仓外依赖（@stratix-rts/task-engine）在 node_modules 里是指向主检出的软链；本检出是
 * 独立 worktree ⇒ 解析会落到仓外路径。做法：把包别名到**本检出自己构建的 dist**，
 * 并把主检出路径加进 fs.allow（只影响 dev server 的文件服务白名单，不改产品代码）。
 */
const MAIN_REPO = '/home/hotjp/Work/stratix-autopilot';
const ws = new URL(wsArg);
const httpBase = `${ws.protocol === 'wss:' ? 'https' : 'http'}://${ws.host}`;
process.env.STRATIX_REMOTE = '1';
process.env.STRATIX_WORLD_SYNC_URL = wsArg;
process.env.STRATIX_ONBOARDING_FORCE = '';

const server = await createServer({
  root,
  configFile: `${root}/vite.config.ts`,
  cacheDir: `/tmp/ab-tour/vite-cache-${portArg}`,
  resolve: {
    alias: {
      '@stratix-rts/task-engine': path.join(root, 'packages/task-engine/dist/esm/index.js'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: Number(portArg),
    strictPort: true,
    fs: { allow: [root, MAIN_REPO] },
    proxy: {
      '/api': { target: httpBase, changeOrigin: true, ws: true },
      '/textures': { target: httpBase, changeOrigin: true },
      '/ws': { target: `ws://${ws.host}`, changeOrigin: true, ws: true },
    },
  },
});
await server.listen();
console.log(`引导窄屏 A/B dev：${root} → http://127.0.0.1:${portArg}/（world sync ${wsArg}）`);
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await server.close();
    process.exit(0);
  });
}
