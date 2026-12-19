#!/usr/bin/env node
/**
 * 性能测量专用 vite dev server 子进程启动器（task_1797688935198_40 · 试锋）。
 *
 * why 不直接跑 `vite` CLI：dsh 通道写白名单仅 worktree 本体，node_modules 为软链且只读，
 *   vite 默认 cacheDir=node_modules/.vite ⇒ EROFS（实测 2026-12-19 探针）。
 *   本启动器复用仓库 vite.config.ts（configFile 指回原文件，零复制、零源码改动），仅 inline 覆写：
 *     cacheDir → tmp/perf-task40/<runId>/vite-cache（PERF_VITE_CACHE_DIR）
 *     server.port / strictPort / host（PERF_VITE_PORT）
 *     watch ignored 追加 reports/ 与 tmp/（防 chokidar 扫符号环，12-16 轮事故先例；
 *       vite mergeConfig 对数组取并集，不会覆盖原 config 的 ignored 素材排除）
 *     clearScreen 关闭，日志降噪便于采样窗口读日志
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..', '..');

const port = Number(process.env.PERF_VITE_PORT || '7523');
const cacheDir = process.env.PERF_VITE_CACHE_DIR;
if (!cacheDir) {
  console.error('[vite-server] PERF_VITE_CACHE_DIR 必填（测量缓存必须落 tmp/）');
  process.exit(2);
}

const { createServer } = await import('vite');

const server = await createServer({
  configFile: path.join(root, 'vite.config.ts'),
  cacheDir,
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port,
    strictPort: true,
    watch: {
      ignored: ['**/reports/**', '**/tmp/**'],
    },
  },
});
await server.listen();
server.printUrls();
const shut = async () => {
  await server.close();
  process.exit(0);
};
process.on('SIGTERM', () => void shut());
process.on('SIGINT', () => void shut());
