/**
 * 文件职责：**pixelfx 库根 + 皮肤 token 目录的解析链（唯一真相）**。
 *
 * 背景（拆仓段三b）：pixelfx 正本与皮肤 token 样式表的正本都在 stratix-world 检出里
 *   （本仓 vendor/pixelfx 降级为快照兜底；src/hud/theme 靠 sync-dev-fallback.mjs 物化出
 *   dev 回退副本）。此前六处烘焙/快照脚本面（bake-fx-release / generate-pixelfx-sheets /
 *   bench-pixelfx-runtime / fx-pipeline / fx-release-bake / fx-snapshot-manifest）各自硬编码
 *   「仓内 vendor/pixelfx」与「仓内 src/hud/theme」⇒ 随拆仓逐个漂移。本文件把两条候选链
 *   收敛到一处，脚本面全部委托到这里。
 *
 * 候选链序（与 scripts/run-world-build.mjs / sync-dev-fallback.mjs 的 world 解析链同构）：
 *   pixelfx：显式参数 / PIXELFX_DIR → STRATIX_WORLD_PATH 下 vendor/pixelfx
 *           → <本仓>/vendor/pixelfx → <本仓父目录>/stratix-world/vendor/pixelfx；
 *   tokens ：STRATIX_WORLD_PATH/src/hud/theme → <本仓>/stratix-world/src/hud/theme
 *           → <本仓父目录>/stratix-world/src/hud/theme → <repoRoot>/src/hud/theme 兜底
 *             （物化副本 / 夹具测试兜底，永不 throw）。
 *
 * 纪律：
 *   1. 只 import node 内建（node:fs / node:path）—— 本文件要能被 scripts/*.mjs 以**显式
 *      .ts 后缀**直接 import（node23 类型剥离；先例 scripts/isolate-replay-check.mjs:39-41、
 *      scripts/jest-changed-since.mjs:47-48），严禁 import 任何 src/ 或仓内 TS 邻件；
 *   2. 解析成功**打印一次**（模块级去重）—— loadSkinTokens 每皮肤一次 / renderSheet 每效果
 *      一次都会重复进来，不防重会刷屏；
 *   3. 环境变量设了但候选无效 ⇒ **硬报错带候选链与指引，禁静默回退**（「设了 = 用户意图」，
 *      跟着错误环境悄悄换源比当场报错更难查；run-world-build.mjs 同款语义）。
 */

import { existsSync } from 'node:fs';
import * as path from 'node:path';

/**
 * 仓库根锚点：CJS 面（ts-jest 编译的 tests/）有 __dirname ⇒ 从本文件位置（scripts/lib/）
 *   向上两级；ESM 面（tsx 直跑 scripts/*.ts、node 直跑 scripts/*.mjs 剥离类型）没有
 *   __dirname ⇒ 回退 process.cwd()——所有真实入口（npm run fx:bake / bench / jest）都以
 *   仓库根为 cwd（npm 脚本语义 + jest rootDir），故等价。
 * why 不用 import.meta：仓内 scripts/*.ts 零先例，且 ts-jest(CJS) 不支持 ⇒ 不引入两套写法。
 */
const REPO_ROOT = typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..', '..') : process.cwd();

/** pixelfx 库根判据：上游快照的 core 入口在位才认（存在 = 这份真的能离线渲染）。 */
function isPixelfxRoot(candidate: string): boolean {
  return existsSync(path.join(candidate, 'src', 'core', 'index.js'));
}

/** world 检出判据：src/hud 在位（与 sync-dev-fallback.mjs / run-world-build.mjs 同一把尺）。 */
function isWorldRoot(candidate: string): boolean {
  return existsSync(path.join(candidate, 'src', 'hud'));
}

/** 打印一次（模块级去重）：同一句话只出一次，防每皮肤/每效果调用刷屏。 */
const printed = new Set<string>();
function printOnce(message: string): void {
  if (printed.has(message)) return;
  printed.add(message);
  console.log(message);
}

export interface ResolvePixelfxRootOptions {
  /** 显式指定（优先级最高）；缺省看 PIXELFX_DIR 环境变量。 */
  readonly explicit?: string;
  /** 不打印解析结果（给不想产日志的调用面）；缺省打印一次。 */
  readonly quiet?: boolean;
}

/**
 * 解析 pixelfx 库根目录（候选链见文件头）。
 * @throws PIXELFX_DIR / STRATIX_WORLD_PATH 设了但候选无效，或全链落空 —— 都带候选链与指引。
 */
export function resolvePixelfxRoot(options: ResolvePixelfxRootOptions = {}): string {
  const report = (candidate: string, source: string): string => {
    if (!options.quiet) printOnce(`[pixelfx] 库根 = ${candidate}（来源：${source}）`);
    return candidate;
  };

  const explicit = options.explicit ?? process.env.PIXELFX_DIR;
  if (explicit !== undefined && explicit !== '') {
    const candidate = path.resolve(explicit);
    if (!isPixelfxRoot(candidate)) {
      throw new Error(
        `[pixelfx] PIXELFX_DIR=${explicit} 不是可用的 pixelfx 库根（判据 <根>/src/core/index.js 不在位）。` +
          '请指向 pixelfx 仓根（如 stratix-world 检出下的 vendor/pixelfx），或 unset 该变量走候选链。',
      );
    }
    return report(candidate, 'PIXELFX_DIR 显式指定');
  }

  const worldPath = process.env.STRATIX_WORLD_PATH;
  if (worldPath) {
    const candidate = path.resolve(worldPath, 'vendor', 'pixelfx');
    if (!isPixelfxRoot(candidate)) {
      // 设了 = 用户意图 ⇒ 不静默滑链（下一级是快照兜底，跟着错误环境走更难查）。
      throw new Error(
        `[pixelfx] STRATIX_WORLD_PATH=${worldPath} 下找不到 vendor/pixelfx` +
          '（判据 <根>/src/core/index.js 不在位）。请指向 stratix-world 检出根，或 unset 该变量走候选链。',
      );
    }
    return report(candidate, `STRATIX_WORLD_PATH（${worldPath}）`);
  }

  const chain: ReadonlyArray<readonly [candidate: string, source: string]> = [
    [path.join(REPO_ROOT, 'vendor', 'pixelfx'), '仓内 vendor/pixelfx（快照兜底）'],
    [path.resolve(REPO_ROOT, '..', 'stratix-world', 'vendor', 'pixelfx'), '<本仓父目录>/stratix-world'],
  ];
  for (const [candidate, source] of chain) {
    if (!isPixelfxRoot(candidate)) continue;
    return report(candidate, source);
  }
  throw new Error(
    '[pixelfx] 找不到可用的 pixelfx 库根。已试候选链：\n' +
      chain.map(([candidate, source]) => `  - ${source}: ${candidate}`).join('\n') +
      '\n  请设 PIXELFX_DIR=<pixelfx 仓根> 或 STRATIX_WORLD_PATH=<stratix-world 检出根>。',
  );
}

/**
 * 解析皮肤 token 样式表目录（tokens-<skin>.css 所在）。
 *
 * world 检出在位 ⇒ 用 world 正本（判据 src/hud 在位）；否则兜底 `<repoRoot>/src/hud/theme`
 *   —— 那里放的是 sync-dev-fallback.mjs 物化出的 dev 回退副本（本仓 untracked 物化件），
 *   夹具/单测传临时 rootDir 也靠这一兜底落到自己的夹具面。永不 throw（最后一兜底随
 *   repoRoot 参数走）；唯一例外是 STRATIX_WORLD_PATH 设了但 src/hud 不在位 —— 同 pixelfx
 *   链的「设了 = 意图」语义，硬报错不静默滑链。
 */
export function resolveThemeTokensDir(repoRoot: string): string {
  const worldPath = process.env.STRATIX_WORLD_PATH;
  if (worldPath) {
    if (!isWorldRoot(path.resolve(worldPath))) {
      throw new Error(
        `[pixelfx] STRATIX_WORLD_PATH=${worldPath} 不是 stratix-world 检出（判据 <根>/src/hud 不在位）。` +
          '请指向检出根，或 unset 该变量走兜底链。',
      );
    }
    const candidate = path.resolve(worldPath, 'src', 'hud', 'theme');
    printOnce(`[pixelfx] 皮肤 token 目录 = ${candidate}（来源：STRATIX_WORLD_PATH）`);
    return candidate;
  }

  for (const base of [
    path.join(REPO_ROOT, 'stratix-world'),
    path.resolve(REPO_ROOT, '..', 'stratix-world'),
  ]) {
    if (!isWorldRoot(base)) continue;
    const candidate = path.join(base, 'src', 'hud', 'theme');
    printOnce(`[pixelfx] 皮肤 token 目录 = ${candidate}（来源：${base}）`);
    return candidate;
  }

  const fallback = path.join(repoRoot, 'src', 'hud', 'theme');
  printOnce(`[pixelfx] 皮肤 token 目录 = ${fallback}（来源：仓内 src/hud/theme 兜底/物化副本）`);
  return fallback;
}
