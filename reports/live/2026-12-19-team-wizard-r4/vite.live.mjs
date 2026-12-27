/**
 * 真机取证页的 vite 配置（task_1797684978433_28 · R4 · 看板 / 项目抽屉）。
 *
 * why 自己起一个 dev server：仓里 root vite.config.ts 是**游戏前端**的装配（要整套素材与 fx），
 *   本单只要两块真面板（看板 / 项目抽屉），起整套前端既慢又与本单无关。
 * why 走 proxy 而不是直连 7744：同源 ⇒ fetch 不撞 CORS，WS 也走同一条代理。
 * why 要两条 alias：同 A/B 取证页 —— node_modules 里 @stratix-rts/task-engine 那条软链指向**另一份检出**
 *   （在仓外 ⇒ fs.allow 拒绝）；@stratix/contracts 的入口指向未构建的 dist/。
 */
import { defineConfig } from 'vite';
import { resolve } from 'path';

const root = process.cwd();

/** 真机网关（本单自起的那个实例：PORT=7744 / WS_PORT=7745，WS 与 HTTP 同端口）。 */
const GATEWAY = process.env.EVIDENCE_GATEWAY ?? 'http://127.0.0.1:7744';

export default defineConfig({
  root,
  server: {
    host: '127.0.0.1',
    port: 7733,
    strictPort: true,
    fs: { allow: [root] },
    watch: { ignored: ['**/reports/**'] },
    proxy: {
      '/api': { target: GATEWAY, changeOrigin: false },
      '/ws': { target: GATEWAY, ws: true },
    },
  },
  resolve: {
    alias: {
      '@stratix-rts/task-engine': resolve(root, 'packages/task-engine/src/index.ts'),
      '@stratix/contracts': resolve(root, 'packages/contracts/src/index.ts'),
    },
  },
});
