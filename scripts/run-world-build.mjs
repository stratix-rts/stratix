#!/usr/bin/env node
/**
 * 前端构建委托器（拆仓段三a · task_1798031639802_1）。
 *
 * 文件职责：把 `npm run build:frontend` 的 vite 构建面**委托给 stratix-world 检出**执行——
 *   vite 编排面的正本已随拆仓迁 world 仓（vite.config.ts / index.html / 自有 build 链），
 *   主仓留的 tracked 正本只是零删除红线下的过渡件（vite.config.ts:6 还在 import 物化副本，
 *   这条耦合就是要切掉的）。委托后主仓不再用自家 vite.config.ts 组装前端构建：
 *   物化退回 dev 面兜底（prebuild:frontend 的 sync:dev-fallback 语义原样保留），
 *   生产语义的前端产物由 world 检出自己产（产物落 <world>/dist/frontend）。
 *
 * 纪律：
 *   1. world 路径解析**复用 scripts/sync-dev-fallback.mjs 的候选链**
 *      （--world → STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world）
 *      ——候选链单一来源，链序改了两处一起改；
 *   2. **打印所用 world 路径**（派单要求项），委托链在终端可追溯；
 *   3. world 缺失**报错并给指引**（不许静默跳过）——构建产物没有落点比构建失败更难查；
 *   4. **只读 world 仓**：构建跑 world 自己的构建链（<world>/node_modules/.bin/vite），
 *      产物落 world 的 dist/frontend（world 仓 gitignore 面）；本脚本不写 world 仓一个字节；
 *   5. 构建子进程**继承本进程环境**（STRATIX_SKIP_FX_BAKE / ANALYZE 等开关照常生效）。
 *
 * 用法：
 *   node scripts/run-world-build.mjs                    # 候选链解析 world
 *   node scripts/run-world-build.mjs --world <path>     # 显式指定
 * 退出码：0 = 委托构建成功；1 = world 缺失 / 构建链缺失 / 构建失败（并打印原因与指引）。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

/**
 * 定位 world 检出（与 scripts/sync-dev-fallback.mjs 的 resolveWorldRoot 同一条候选链）。
 * 返回 null = 候选全落空（调用方必须显式报错，不许静默跳过）。
 * [订阅契约 docs/design/world-subscription-contract.md §6/§7] STRATIX_WORLD_PATH 在这是**契约消费点**
 *   （服务从 world manifest 解出 world 根后经 env 交给脚本；服务侧不读此键）；两条目录候选只是
 *   **本机开发兜底**，不是服务 reach-in —— 是否改读 .stratix/world-manifest.json 归 world 侧执行单裁决（§7）。
 */
export function resolveWorldRoot(explicit = '') {
  const candidates = [];
  if (explicit) candidates.push(resolve(explicit));
  if (process.env.STRATIX_WORLD_PATH) candidates.push(resolve(process.env.STRATIX_WORLD_PATH));
  candidates.push(join(REPO_ROOT, 'stratix-world'));
  candidates.push(join(REPO_ROOT, '..', 'stratix-world'));
  for (const candidate of candidates) {
    // 「像不像 world 仓」的判据与 sync-dev-fallback 同源：src/hud 是 world 面的家目录。
    if (existsSync(join(candidate, 'src', 'hud'))) return candidate;
  }
  return null;
}

function main(argv) {
  let explicit = '';
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--world') explicit = argv[i + 1] ?? '';
  }

  const worldRoot = resolveWorldRoot(explicit);
  if (!worldRoot) {
    console.error('[run-world-build] 找不到 stratix-world 检出，前端构建无处委托。');
    console.error('  候选顺序：--world <path> → STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world');
    console.error('  指引：把 stratix-world 仓检出到本仓父目录，或 export STRATIX_WORLD_PATH=/path/to/stratix-world 后重跑。');
    process.exitCode = 1;
    return;
  }
  const viteBin = join(worldRoot, 'node_modules', '.bin', 'vite');
  if (!existsSync(viteBin)) {
    console.error(`[run-world-build] world 检出缺构建链：${viteBin} 不存在。`);
    console.error(`  指引：在 ${worldRoot} 里装好依赖（node_modules/.bin/vite 在位）后再委托构建。`);
    process.exitCode = 1;
    return;
  }

  // 要求项：打印所用 world 路径。
  console.log(`[run-world-build] world 检出 = ${worldRoot}`);
  console.log('[run-world-build] 前端构建委托 world 检出执行（vite build ⇒ 产物落 <world>/dist/frontend）');

  const res = spawnSync(viteBin, ['build'], {
    // why cwd=worldRoot：vite 编排面正本在 world 仓 —— root/configFile/entry/publicDir 全是它的。
    cwd: worldRoot,
    stdio: 'inherit',
    env: process.env,
  });
  if (res.error) {
    console.error(`[run-world-build] 无法启动 world 构建：${res.error.message}`);
    process.exitCode = 1;
    return;
  }
  if (res.status !== 0) {
    console.error(`[run-world-build] world 构建退出码 ${res.status}（≠0）`);
    process.exitCode = 1;
    return;
  }
  console.log('[run-world-build] ✓ 委托构建完成（产物在 <world>/dist/frontend）');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
