#!/usr/bin/env node
/**
 * 性能测量专用 vite dev server 子进程启动器（task_1797688935198_40 · 试锋）。
 *
 * why 不直接跑 `vite` CLI：dsh 通道写白名单仅 worktree 本体，node_modules 为软链且只读，
 *   vite 默认 cacheDir=node_modules/.vite ⇒ EROFS（实测 2026-12-19 探针）。
 *   本启动器仅 inline 覆写：
 *     cacheDir → tmp/perf-task40/<runId>/vite-cache（PERF_VITE_CACHE_DIR）
 *     server.port / strictPort / host（PERF_VITE_PORT）
 *     watch ignored 追加 reports/ 与 tmp/（防 chokidar 扫符号环，12-16 轮事故先例；
 *       vite mergeConfig 对数组取并集，不会覆盖原 config 的 ignored 素材排除）
 *     clearScreen 关闭，日志降噪便于采样窗口读日志
 *
 * 拆仓段三a（task_1798031639802_1）：vite 编排面正本已迁 world 检出 ⇒ root/configFile
 *   改指 world（与 run-world-build / sync-dev-fallback 同一条候选链）；perf 测量的
 *   前端面就是 world 仓的 dev 面。既有 CLI 参数（PERF_VITE_PORT / PERF_VITE_CACHE_DIR）
 *   语义不破坏；root=world 后主仓的 reports/ 与 tmp/ 本就不在 watch 面里，
 *   ignored 追加项保留为纵深防御（不依赖 root 位置假设）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, '..', '..');

/** world 检出候选链（与 scripts/sync-dev-fallback.mjs 的 resolveWorldRoot 同源）。
 *  [订阅契约 docs/design/world-subscription-contract.md §6/§7] STRATIX_WORLD_PATH 在这是**契约消费点**
 *  （perf 基线脚本由 measure-*.sh 显式传入；服务侧不读此键）；两条目录候选只是**本机开发兜底**，
 *  不是服务 reach-in —— 是否改读 .stratix/world-manifest.json 归 world 侧执行单裁决（§7）。 */
function resolveWorldRoot() {
  const candidates = [];
  if (process.env.STRATIX_WORLD_PATH) candidates.push(path.resolve(process.env.STRATIX_WORLD_PATH));
  candidates.push(path.join(root, 'stratix-world'));
  candidates.push(path.join(root, '..', 'stratix-world'));
  for (const candidate of candidates) {
    // 「像不像 world 仓」的判据与 sync-dev-fallback 同源：src/hud 是 world 面的家目录。
    if (fs.existsSync(path.join(candidate, 'src', 'hud'))) return candidate;
  }
  return null;
}

const port = Number(process.env.PERF_VITE_PORT || '7523');
const cacheDir = process.env.PERF_VITE_CACHE_DIR;
if (!cacheDir) {
  console.error('[vite-server] PERF_VITE_CACHE_DIR 必填（测量缓存必须落 tmp/）');
  process.exit(2);
}

const worldRoot = resolveWorldRoot();
if (!worldRoot) {
  console.error('[vite-server] 找不到 stratix-world 检出（vite 编排面正本在 world 仓），perf 探针无处起。');
  console.error('  候选顺序：STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world');
  process.exit(2);
}
console.log(`[vite-server] vite 编排面 = world 检出 ${worldRoot}`);

const { createServer } = await import('vite');

const server = await createServer({
  root: worldRoot,
  configFile: path.join(worldRoot, 'vite.config.ts'),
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
