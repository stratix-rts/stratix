#!/usr/bin/env node
/**
 * 发版验收链 · 门⑥ src 树产物守卫（task_1797602999508_1）
 * ---------------------------------------------------------------------------
 * 事故背景（实证 2026-12-18 21:10，重部署 2751f5c0）：专用检出 packages/contracts/src/
 * 下冒出 20 个 untracked 编译产物（bus.js / index.js / types.js 及各 *.d.ts，生成于当天
 * 15:29 —— 某次 tsc outDir 误指 src 树）。后果链：vite/rollup 解析
 * `import ... from './core/bus'` 时**先命中陈旧 bus.js**（无 emitCommand 导出）⇒
 * `npm run build:frontend` 红（"emitCommand" is not exported by
 * "packages/contracts/src/index.ts"）⇒ restart.sh 仅告警、WEB 面静默沿用旧 dist 两小时
 * 没人知道。src 树混入产物在这之前没有任何门拦 —— 本脚本就是那道门（npm run start:verified
 * 门⑥，排在门⑤ @stratix 软链族之后、spawn 之前）。
 *
 * 扫描范围：`<仓根>/src` 与 `<仓根>/packages/<包>/src`（递归全树；目录不存在则跳过；
 *   软链/设备文件不计入 —— 与 start-gateway-verified.mjs 的 scanTree 口径一致）。
 *   dist/ 不是 src 树，不扫。仓根按本文件位置向上推一级解析（守卫随检出走，不依赖 cwd）。
 *
 * 判定口径（对每个被扫目录里的普通文件）：
 *   · `git check-ignore` 命中的路径直接跳过：gitignored 文件不进 git 与发布面，物化副本
 *     由此放行；无 .git 仓或 git 不可用时回退为全部不忽略，保持原有拦截行为。
 *   · 未忽略的 `*.d.ts` 一律算产物 —— 仓内合法的**手写**环境/类型声明必须在豁免清单逐条列出。
 *   · `*.js` 与同目录同名 `.ts`/`.tsx` 并存 ⇒ 算产物（tsc 把产物贴源落盘的事故形态）。
 *   · `*.js` 同名 `.ts`/`.tsx` 缺位 ⇒ 仍算产物（默认不信任 src 树里的孤立 `.js`；仓内
 *     确有合法纯 JS 源/夹具时，必须在豁免清单显式列出并说明理由 —— 宁可显式豁免，
 *     不可静默放过）。
 *   · 其余扩展名（.ts / .tsx / .md / 数据夹具等）不在此门判定范围。
 *
 * 豁免清单（EXEMPT_SRC_ARTIFACTS）：仓库相对路径（posix 分隔符）+ 理由，逐条显式列出。
 * 条目防腐由 scripts/__tests__/check-no-src-artifacts.test.mjs 钉住：文件删了条目必须同删，
 * 真仓对本守卫必须保持绿。
 *
 * 用法：node scripts/check-no-src-artifacts.mjs（无参数；只判不修 —— 不自动删文件，红了
 *   按 stderr 逐条点名手工清除，例如 `git clean -f <涉事目录>`）。
 * 退出码：0 = 干净；1 = 混入产物（stderr 逐条点名文件路径）。
 * 零 npm 依赖（node: 内置模块）。
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PREFIX = '[check-no-src-artifacts]';

/**
 * 豁免清单：src 树里**手写**的 .d.ts / .js（不是任何 tsc/vite 的编译产物）。
 * 新增条目必须带理由；文件删除时同步删条目（测试钉住防腐）。
 *
 * @type {Array<{path: string, reason: string}>}
 */
export const EXEMPT_SRC_ARTIFACTS = [
  {
    path: 'src/app/dev/global.d.ts',
    reason: '手写环境声明：让 tsc 认识 vite 的 *.css?inline 字符串导入（HUD token CSS 注入 <style> 的 dev 链路依赖）',
  },
  {
    path: 'src/app/fx/pixelfx.d.ts',
    reason: '手写类型声明：vendor 库 pixelfx（仓内 vendor、无随包 .d.ts）在本仓实际用到的 API 声明（task_162 / task_194）',
  },
  {
    path: 'src/hud/global.d.ts',
    reason: '手写环境声明：*.css 作为字符串导入的模块声明（HUD token 注入）',
  },
  {
    path: 'src/stratix-core/types/index.d.ts',
    reason: '手写全局类型声明：declare namespace Stratix 的全局类型扩展',
  },
  {
    path: 'src/spike/carve-stack/assets.d.ts',
    reason: '手写环境声明：carve-stack spike 的资产模块声明（图片导入的 *.d.ts，随 e6cd96a spike 落仓）',
  },
  {
    path: 'src/app/services/cli-transport/adapters/__fixtures__/task-1797539918077_27/stdin-echo.js',
    reason: '手写测试夹具：stdin/argv 接线证据脚本（node 直跑，task_1797539918077_27），不是任何 TS 的编译产物',
  },
  {
    path: 'src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/argv-echo.js',
    reason: '手写测试夹具：CLI argv 直拼证据脚本（node 直跑，task_1797729270906_42），不是任何 TS 的编译产物',
  },
  {
    path: 'src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/permission-probe.js',
    reason: '手写测试夹具：CLI 权限旗标透传证据脚本（node 直跑，task_1797729270906_42），不是任何 TS 的编译产物',
  },
  {
    path: 'src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/schema-target.js',
    reason: '手写测试夹具：custom JSON/schema 校验证据脚本（node 直跑，task_1797729270906_42），不是任何 TS 的编译产物',
  },
  {
    path: 'src/app/services/cli-transport/adapters/__fixtures__/task-1797729270906_42/stdin-json-echo.js',
    reason: '手写测试夹具：stdin JSON 回显证据脚本（node 直跑，task_1797729270906_42），不是任何 TS 的编译产物',
  },
];

/** 目录存在且可读（readdir 试探，不额外 stat）。 */
function isReadableDirectory(dir) {
  try {
    readdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

/** 被扫的 src 树清单：`src` 与 `packages/<包>/src`（按仓库相对路径排序，保证输出确定性）。 */
function collectSrcRoots(root) {
  const roots = [];
  const topSrc = path.join(root, 'src');
  if (isReadableDirectory(topSrc)) roots.push({ rel: 'src', abs: topSrc });
  let packageDirents = [];
  try {
    packageDirents = readdirSync(path.join(root, 'packages'), { withFileTypes: true });
  } catch {
    packageDirents = []; // 无 packages/ 目录：只扫 src（若在）
  }
  for (const dirent of packageDirents) {
    if (!dirent.isDirectory()) continue;
    const abs = path.join(root, 'packages', dirent.name, 'src');
    if (!isReadableDirectory(abs)) continue;
    roots.push({ rel: `packages/${dirent.name}/src`, abs });
  }
  roots.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  return roots;
}

const toPosix = (p) => p.split(path.sep).join('/');

/** 目标是否落在检出根内（软链跟入的边界：检出外树不扫，node_modules 已另挡）。 */
function isInsideRoot(target, root) {
  const relative = path.relative(root, target);
  return relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative);
}

/**
 * 单文件判定：是产物返回规则说明，不是产物返回 null。
 * siblingNames = 同目录全部文件名（同名 .ts/.tsx 并存判定用）。
 */
function artifactKind(name, siblingNames) {
  if (name.endsWith('.d.ts')) {
    return '*.d.ts（一律算产物；手写声明须进豁免清单）';
  }
  if (!name.endsWith('.js')) return null;
  const stem = name.slice(0, -'.js'.length);
  const hasSiblingTs = siblingNames.has(`${stem}.ts`) || siblingNames.has(`${stem}.tsx`);
  return hasSiblingTs
    ? '*.js 与同名 .ts/.tsx 并存（tsc 产物贴源落盘的形态）'
    : '*.js 同名 .ts/.tsx 缺位（src 树里的孤立 *.js 默认按产物处理，合法例外须进豁免清单）';
}

/** 批量判定 gitignore；任何失败都回退为空集合，避免沙箱或 git 故障放松守卫。 */
function findGitIgnoredPaths(root, candidates) {
  if (candidates.length === 0) return new Set();
  const result = spawnSync('git', ['check-ignore', '--stdin', '-z'], {
    cwd: root,
    input: `${candidates.map((entry) => entry.rel).join('\0')}\0`,
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) return new Set();
  return new Set(result.stdout.split('\0').filter(Boolean));
}

/**
 * 全量扫描：返回 {ok, offenders, exempted, scannedRoots, totalFiles}。
 * offenders/exempted 按仓库相对路径排序 —— stderr 点名次序确定，测试与人都可复现。
 */
export function findSrcArtifacts(root) {
  const exemptSet = new Set(EXEMPT_SRC_ARTIFACTS.map((entry) => entry.path));
  const roots = collectSrcRoots(root);
  const candidates = [];
  const exempted = [];
  let totalFiles = 0;

  for (const srcRoot of roots) {
    const namesByDir = new Map();
    const visit = (dir) => {
      let dirents;
      try {
        dirents = readdirSync(dir, { withFileTypes: true });
      } catch {
        return; // 不可读的一层当作没有文件（与启动器 scanTree 同口径）
      }
      for (const dirent of dirents) {
        // node_modules 一律不扫：那是依赖/别名树（安装形本就是产物集中地），不是手写 src。
        if (dirent.name === 'node_modules') continue;
        if (dirent.isDirectory()) {
          visit(path.join(dir, dirent.name));
          continue;
        }
        if (dirent.isSymbolicLink()) {
          // 物化形态（43b0e85c）：src/{hud,world,electron} 是指向 .dev-fallback 缓存的软链——
          // 守卫只判不修，只读跟入才不盲区；但 node_modules 与检出外目标不跟
          // （防把共享检出/别家树扫进来，也防环）。
          if (dirent.name === 'node_modules') continue;
          const linkPath = path.join(dir, dirent.name);
          let target;
          try {
            target = realpathSync(linkPath);
          } catch {
            continue; // 坏链：无文件可扫
          }
          if (!isInsideRoot(target, root)) continue;
          if (!isReadableDirectory(target)) continue;
          visit(linkPath);
          continue;
        }
        if (!dirent.isFile()) continue; // 其余非常规文件不计入
        totalFiles += 1;
        if (!namesByDir.has(dir)) namesByDir.set(dir, new Set());
        namesByDir.get(dir).add(dirent.name);
      }
    };
    visit(srcRoot.abs);

    for (const [dir, names] of namesByDir) {
      for (const name of names) {
        const rel = toPosix(path.relative(root, path.join(dir, name)));
        if (exemptSet.has(rel)) {
          exempted.push(rel);
          continue;
        }
        const kind = artifactKind(name, names);
        if (kind) candidates.push({ rel, kind });
      }
    }
  }

  const ignored = findGitIgnoredPaths(root, candidates);
  const offenders = candidates.filter((entry) => !ignored.has(entry.rel));
  offenders.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  exempted.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    ok: offenders.length === 0,
    offenders,
    exempted,
    scannedRoots: roots.map((entry) => entry.rel),
    totalFiles,
  };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const result = findSrcArtifacts(root);
  if (result.ok) {
    console.log(
      `${PREFIX} 扫描 ${result.scannedRoots.length} 个 src 树` +
        `（${result.scannedRoots.join('、') || '无 src 树'}），共 ${result.totalFiles} 个文件：` +
        '无 *.js / *.d.ts 构建产物混入'
    );
    console.log(
      `${PREFIX} 豁免清单命中 ${result.exempted.length} 处` +
        '（手写声明/夹具等合法例外，见脚本头 EXEMPT_SRC_ARTIFACTS）'
    );
    process.exit(0);
  }
  console.error(
    `${PREFIX} src 树混入构建产物：${result.offenders.length} 个文件` +
      '（口径：*.d.ts 一律算产物；*.js 与同名 .ts/.tsx 并存或缺位即算产物，合法例外须进豁免清单）'
  );
  for (const offender of result.offenders) {
    console.error(`${PREFIX}   产物：${offender.rel}（${offender.kind}）`);
  }
  const dirs = [...new Set(result.offenders.map((offender) => path.posix.dirname(offender.rel)))];
  console.error(
    `${PREFIX} 修法：先查产物来源（某次 tsc 的 outDir 是否误指了 src 树），再清除点名的文件，例如：` +
      `${dirs.map((dir) => `git clean -f ${dir}`).join('；')}` +
      '；清掉后重跑 npm run build:frontend 确认绿'
  );
  process.exit(1);
}

// 只在「被直接执行」时跑 main；被测试/其它脚本 import 时零副作用（node --test 需要）。
const invokedDirectly =
  process.argv[1] != null && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  main();
}
