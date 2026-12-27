// 本单（task_1797434559915_12）A/B 取证用的**独立 vite 实例**配置。
//
// why 不用仓库根的 vite.config.ts：
//   ① 根配置带 Phaser / world-sync / 代理到默认实例（7523/7524）—— 取证页只需要两个 HUD 组件，
//      不需要战场画布与真服务（数据是脚本生成的夹具，UI-AB-REVIEW §2.2 允许）；
//   ② 根配置把 @stratix-rts/task-engine 解析到 node_modules 里那条指向**另一份检出**的软链，
//      仓外路径会被 vite 的 fs.allow 拒掉 ⇒ 这里显式指回仓内源。
//
// 同数据保证：A / B 两页 import **同一个** fixture-envelopes.ts 的同一个数组对象。

import { defineConfig } from 'vite';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// ROOT 由脚本自身位置反推（reports/ui-ab/2026-12-16-swimlane/ → 上三级是仓库根）。
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const PORT = Number(process.env.SWIMLANE_AB_PORT || 7757);

export default defineConfig({
  root: ROOT,
  base: './',
  // 缓存目录必须落在**本检出内**：vite 默认按 root 推 cacheDir，但 root 之上那层
  // 在任务工作区里不一定存在 ⇒ optimizeDeps 建目录直接 ENOENT（实测）。
  cacheDir: resolve(ROOT, '.vite-swimlane-ab-v2'),
  resolve: {
    alias: {
      '@': resolve(ROOT, 'src'),
      '@stratix-core': resolve(ROOT, 'src/stratix-core'),
      '@stratix-gateway': resolve(ROOT, 'src/stratix-gateway'),
      '@stratix-data-store': resolve(ROOT, 'src/stratix-data-store'),
      '@stratix/openclaw-adapter': resolve(ROOT, 'src/stratix-openclaw-adapter'),
      // 仓内 task-engine 源（不走 node_modules 那条指向别家检出的软链）。
      '@stratix-rts/task-engine': resolve(ROOT, 'packages/task-engine/src/index.ts'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: PORT,
    strictPort: true,
    fs: { allow: [ROOT] },
  },
  define: {
    'process.env': {},
    global: 'globalThis',
  },
});
