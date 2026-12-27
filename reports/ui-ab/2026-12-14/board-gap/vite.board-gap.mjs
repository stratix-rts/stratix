// 本单（mission_1796686831244_6）取证用的**独立 vite 实例**配置。
//
// why 不用仓库根的 vite.config.ts：
//   ① 根配置的 server.port 是 7523 / proxy 指向 7524+7525 —— 那是「本机默认 service」的端口，
//      本单的取证实例必须连**自动驾驶专用实例**（7724 网关 HTTP + world-sync WS），
//      才能拿到真实的任务结果信封与真实战场画布；
//   ② 根配置把 @stratix-rts/task-engine 解析到 node_modules 里那条指向**另一份检出**的软链，
//      仓外路径会被 vite 的 fs.allow 拒掉；
//   ③ 配置放 reports/ 下 ⇒ 不碰 scripts/ 与仓库根配置（写范围只允许 reports/** 与 src/hud/**）。
//
// 同数据保证：A / B 两轮都打这个实例（同一个 world-sync 源、同一个 service），
// 唯一变量是**代码版本**（A = 基线 task-board.ts，B = 修复后 task-board.ts）。

import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, statSync, createReadStream } from 'node:fs';
import { buildFxSnapshotManifest, fxSnapshotFingerprint } from '../../../../scripts/lib/fx-snapshot-manifest';

// why 用脚本自己的位置反推 ROOT（而不是写死上一轮 worktree 的绝对路径）：
//   取证配置要跟着「当前这一份检出」跑 —— 写死路径在本轮（另一条 worktree）里会
//   指向上一轮的检出，A/B 两侧就变成「两个不同检出」而不是「同一检出两个版本」。
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const PORT = Number(process.env.BOARD_GAP_PORT || 7741);
const GATEWAY_PORT = Number(process.env.BOARD_GAP_GATEWAY_PORT || 7724);
const WS_PORT = Number(process.env.BOARD_GAP_WS_PORT || 7725);

/**
 * fx 清单中间件（抄自仓库根 vite.config.ts 的 fxDevAssetsPlugin，**只读仓内快照**）。
 *
 * why 必须抄一份：根配置那份插件在根配置里；本单的配置放 reports/ 下（写范围限制），
 *   不能改根配置。没有它 ⇒ /fx/fx-bake-manifest.json 落到 SPA 兜底（返回 index.html）
 *   ⇒ Phaser 的 JSONFile 解析炸掉并 rethrow ⇒ 素材加载场景的 loader 永不完成
 *   （根配置注释里记的那条半瘫管线）。取证实例必须与正式实例同规格。
 */
function fxDevAssetsPlugin(root) {
  const assetsRoot = resolve(root, 'assets', 'fx');
  const urlPrefix = '/fx/';
  const manifestUrl = `${urlPrefix}fx-bake-manifest.json`;
  let cached = { fingerprint: null, body: null };
  const manifestBody = () => {
    const fingerprint = fxSnapshotFingerprint(assetsRoot);
    if (!cached || cached.fingerprint !== fingerprint) {
      const manifest = buildFxSnapshotManifest({ rootDir: root, assetsRoot });
      cached = { fingerprint, body: `${JSON.stringify(manifest, null, 2)}\n` };
    }
    return cached.body;
  };
  return {
    name: 'stratix:fx-dev-assets',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? '').split('?')[0];
        if (!url.startsWith(urlPrefix)) return next();
        if (url === manifestUrl) {
          const body = manifestBody();
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Length', Buffer.byteLength(body));
          res.end(req.method === 'HEAD' ? undefined : body);
          return;
        }
        const rel = decodeURIComponent(url.slice(urlPrefix.length));
        const file = resolve(assetsRoot, rel);
        if (!file.startsWith(resolve(assetsRoot) + '/') || !existsSync(file) || !statSync(file).isFile()) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('404 fx asset not found');
          return;
        }
        res.statusCode = 200;
        res.setHeader('Content-Type', file.endsWith('.png') ? 'image/png' : 'application/json');
        res.setHeader('Content-Length', statSync(file).size);
        if (req.method === 'HEAD') return res.end();
        createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  root: ROOT,
  base: './',
  plugins: [vue(), fxDevAssetsPlugin(ROOT)],
  resolve: {
    alias: {
      '@': resolve(ROOT, 'src'),
      '@stratix-core': resolve(ROOT, 'src/stratix-core'),
      '@stratix-gateway': resolve(ROOT, 'src/stratix-gateway'),
      '@stratix-data-store': resolve(ROOT, 'src/stratix-data-store'),
      '@stratix-openclaw-adapter': resolve(ROOT, 'src/stratix-openclaw-adapter'),
      // 仓内 task-engine 源（不走 node_modules 那条指向别家检出的软链）。
      '@stratix-rts/task-engine': resolve(ROOT, 'packages/task-engine/src/index.ts'),
      'pixelfx/fx': resolve(ROOT, 'vendor/pixelfx/src/fx'),
      pixelfx: resolve(ROOT, 'vendor/pixelfx/src/core/index.js'),
    },
  },
  publicDir: 'assets',
  server: {
    host: '127.0.0.1',
    port: PORT,
    strictPort: true,
    fs: { allow: [ROOT] },
    watch: {
      ignored: [
        '**/assets/spritesheets/**',
        '**/assets/sheet_definitions/**',
        '**/temp/lpc-upstream/**',
      ],
    },
    proxy: {
      '/api': { target: `http://127.0.0.1:${GATEWAY_PORT}`, changeOrigin: true, ws: true },
      '/textures': { target: `http://127.0.0.1:${GATEWAY_PORT}`, changeOrigin: true },
      '/ws': { target: `ws://127.0.0.1:${WS_PORT}`, changeOrigin: true, ws: true },
    },
  },
  optimizeDeps: {
    include: ['vue', 'axios', 'phaser', 'mitt'],
    exclude: ['lowdb', 'fs-extra', 'graceful-fs'],
  },
  define: {
    'process.env': {},
    global: 'globalThis',
    __STRATIX_ONBOARDING_FORCE__: JSON.stringify(process.env.STRATIX_ONBOARDING_FORCE ?? ''),
    // 远程模式（连 world-sync）—— 与自动驾驶专用实例同形态：数据源是 service 推的快照。
    __STRATIX_REMOTE__: JSON.stringify('1'),
    __STRATIX_WORLD_SYNC_URL__: JSON.stringify(`ws://127.0.0.1:${GATEWAY_PORT}/ws/world-sync`),
    __STRATIX_PEER_TURN_TIMEOUT_MS__: JSON.stringify(''),
    __STRATIX_TITLE_LLM_URL__: JSON.stringify(''),
    __STRATIX_TITLE_LLM_KEY__: JSON.stringify(''),
    __STRATIX_TITLE_LLM_MODEL__: JSON.stringify(''),
    __STRATIX_SESSION_COMPRESS_THRESHOLD__: JSON.stringify(''),
  },
});
