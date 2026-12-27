#!/usr/bin/env node
/**
 * build 门禁守卫（@since task_1797585252307_27，R4）。
 *
 *  why 要有它（历史）：
 *    build:backend / build:frontend 各自曾经**红**过，而两处红的机理都在「产物发射」这一层：
 *      · build:backend：根 tsconfig.json 是「源码口径」（'@stratix/contracts' 指
 *        packages/contracts/src/index.ts），但 tsc 要**发射产物** ⇒ 契约包源码被拉进编译程序
 *        ⇒ TS6059（不在 rootDir=./src 下）⇒ 产物形状与源码树同时被污染。
 *      · build:frontend：契约包对 '@stratix-rts/task-engine' 有**值 re-export**
 *        （core/types.ts / rest-dto/task-result.ts / rest-dto/team-plan.ts）
 *        ⇒ 前端模块图必然摸到 task-engine ⇒ Rollup 解析不到 ⇒ 构建红。
 *    两处的修法都是「构建口径与源码口径分离」（tsconfig.build-backend.json / vite alias）。
 *    但**口径分离**最容易被下一轮改动悄悄改回去（改一条 paths 就回到旧形状），
 *    而 tsc 带错仍会发射 ⇒ 「命令退出码红」不足以覆盖「产物形状已经变了」这类回归。
 *    ⇒ 本守卫把「构建必须绿」与「产物形状必须对」**并成一条可跑的验收**。
 *
 *  它断言什么（每条都对应一个真实踩过的坑，不是形式检查）：
 *    ① build:backend 退出码 0；② build:frontend 退出码 0；
 *    ③ dist/stratix-gateway/index.js 在位（非空）——后端入口形状（rootDir=./src ⇒ dist/<src 子树>）；
 *    ④（已随 task_1797937065440_7 S3 摘除）：dist/frontend/index.html 断言删除——
 *      「npm 只发服务」定调落地，package.json#files 不再含 index.html 与 dist/frontend/
 *      ⇒ 前端入口不再是本仓发布面的产物形状要求；build:frontend 本身仍跑（过渡期
 *      dev 前端面还在主仓），只是不再断言其产物进包；
 *    ⑤ 契约包编译物**不混进 dist 根**（没有 dist/contracts）——它是 packages/contracts/dist，
 *       混进 dist 根说明 rootDir 被放宽成了 '.'，产物形状已经漂了；
 *    ⑥ 产物里**不残留裸 '@stratix/...' 的 require**——tsc-alias 若把别名退化成了
 *       require("..") 之类，产物能生成但运行期 MODULE_NOT_FOUND（只查退出码查不出来）。
 *    ⑦（@since task_1798031639802_1 拆仓段三a）world 前端产物在位——build:frontend 已委托
 *       world 检出构建，产物落 `<world>/dist/frontend` ⇒ 断言对象从主仓 dist/frontend 改为
 *       world 检出的 dist/frontend/index.html；world 路径未解析时打印**明确 SKIP 理由**
 *       （含候选链与指引）——不许静默绿：跳过必须肉眼可见，否则断言面等于被悄悄掏空。
 *
 *    ⑧（@since task_1798047484380_9 拆仓段三d 物化缺口）**自带物化**：build 链不跑
 *       `sync:dev-fallback`（只有 `pretypecheck` 跑）⇒ 全新 checkout 上 `build:backend`
 *       的 tsc 会 TS2307（找不到 ../../../hud/bridge/bus-adapter 等）⇒ 完整链在全新 checkout
 *       上根本跑不到断言。修法：本守卫在 build 前**自己**跑一遍同一条物化链
 *       （与 pretypecheck 同脚本、同候选链 ⇒ 同口径），world 检出解析不到时打印**可见 SKIP**
 *       （不许静默绿：跳过不是绿，是省略了一项验收）。
 *
 *  用法：
 *    node scripts/check-build-green.mjs            # 完整链：物化 → build:backend → build:frontend → 断言
 *    node scripts/check-build-green.mjs --no-build # 只断言既有产物（不重跑构建）
 *  退出码：0 = 全绿；1 = 任一步失败（并打印失败原因）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveWorldRoot } from './run-world-build.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 物化步骤（World 面 dev 回退副本）。
 * why 必须自带（★ task_1798047484380_9 实测）：全新 checkout 上 `build:backend` 直接红 ——
 *   tsc TS2307 找不到 ../../../hud/bridge/bus-adapter 等 —— 因为 build 链不跑
 *   `sync:dev-fallback`（package.json 里只有 `pretypecheck` 挂它）⇒ 主检出能过全靠残留物化副本。
 *   口径与 pretypecheck 一致：同一个脚本、同一条 world 候选链（STRATIX_WORLD_PATH → …）。
 */
export const MATERIALIZE_STEPS = [
  { label: 'sync:dev-fallback', args: ['run', '-s', 'sync:dev-fallback'] },
];

/** 构建步骤（顺序有依赖：contracts 的声明文件要先于后端 tsc 存在）。 */
export const BUILD_STEPS = [
  { label: 'build:backend', args: ['run', '-s', 'build:backend'] },
  { label: 'build:frontend', args: ['run', '-s', 'build:frontend'] },
];

/** 产物形状断言：路径 → 最小字节数（0 表示只要存在；正数表示还要非空）。 */
export const ARTIFACTS = [
  { rel: 'dist/stratix-gateway/index.js', label: '后端入口', minBytes: 1 },
];

/**
 * 解析 npm 的调用方式。
 * why 分两种：在 `npm run` 里被调起时 npm_execpath 指向 npm-cli.js（最稳，不依赖 PATH）；
 * 直接 `node scripts/check-build-green.mjs` 时退回 PATH 上的 npm。
 */
export function npmInvocation() {
  const execPath = process.env.npm_execpath;
  if (execPath && fs.existsSync(execPath)) {
    return { cmd: process.execPath, prefix: [execPath] };
  }
  return { cmd: 'npm', prefix: [] };
}

/** 跑一条构建步骤，继承 stdio（构建日志原样可见）。返回 true = 退出码 0。 */
export function runBuildStep(step, cwd = root) {
  const { cmd, prefix } = npmInvocation();
  console.log(`\n── [check-build-green] ${step.label} ${'─'.repeat(Math.max(0, 40 - step.label.length))}`);
  const res = spawnSync(cmd, [...prefix, ...step.args], { cwd, stdio: 'inherit', env: process.env });
  if (res.error) {
    console.error(`[check-build-green] ${step.label} 无法启动：${res.error.message}`);
    return false;
  }
  if (res.status !== 0) {
    console.error(`[check-build-green] ${step.label} 退出码 ${res.status}（≠0）`);
    return false;
  }
  return true;
}

/** 递归列出目录下的 .js 文件（相对 rootDir）。 */
function listJsFiles(dir, acc = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listJsFiles(full, acc);
    else if (entry.name.endsWith('.js')) acc.push(full);
  }
  return acc;
}

/**
 * 产物形状断言。返回问题清单（空数组 = 全对）。
 * 逐条对应的坑见文件头注释。
 */
export function checkArtifacts(cwd = root) {
  const problems = [];

  // ③ 入口产物在位且非空。
  for (const art of ARTIFACTS) {
    const abs = path.join(cwd, art.rel);
    if (!fs.existsSync(abs)) {
      problems.push(`产物缺失：${art.rel}（${art.label}）`);
      continue;
    }
    const size = fs.statSync(abs).size;
    if (size < art.minBytes) {
      problems.push(`产物为空：${art.rel}（${art.label}，${size} 字节 < ${art.minBytes}）`);
    }
  }

  // ⑦ world 前端产物在位（build:frontend 已委托 world 构建 ⇒ 产物在 <world>/dist/frontend）。
  //    why 不进 ARTIFACTS：它是**跨仓**断言（<world>/... 不是主仓相对路径，join(cwd, rel) 语义不对），
  //    且 world 未解析时要的是「可见的 SKIP」而不是失败——与主仓产物缺失（硬失败）语义不同。
  const worldRoot = resolveWorldRoot();
  if (!worldRoot) {
    console.log(
      '[check-build-green] SKIP ⑦ world 前端产物断言：stratix-world 检出未解析'
        + '（候选：--world/--world → STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world）；'
        + '请检出到本仓父目录或 export STRATIX_WORLD_PATH 后重跑——跳过不是绿，是省略了一项验收。',
    );
  } else {
    const frontendIndex = path.join(worldRoot, 'dist', 'frontend', 'index.html');
    if (!fs.existsSync(frontendIndex)) {
      problems.push(
        `world 前端产物缺失：${frontendIndex}（build:frontend 委托 world 构建，产物应落 <world>/dist/frontend；`
          + '先跑通 npm run build:frontend 再验收）',
      );
    }
  }

  // ⑤ 契约包编译物不得混进 dist 根（它住在 packages/contracts/dist）。
  const contractsInDist = path.join(cwd, 'dist', 'contracts');
  if (fs.existsSync(contractsInDist)) {
    problems.push('契约包编译物混进了 dist 根（dist/contracts 存在）——rootDir 口径漂了，产物形状不对');
  }

  // ⑥ 产物里不得残留裸 '@stratix/...' 的 require（tsc-alias 别名退化 ⇒ 运行期 MODULE_NOT_FOUND）。
  const distDir = path.join(cwd, 'dist');
  const offenders = [];
  for (const file of listJsFiles(distDir)) {
    const text = fs.readFileSync(file, 'utf8');
    if (/require\(["']@stratix\//.test(text)) {
      offenders.push(path.relative(cwd, file));
    }
  }
  if (offenders.length > 0) {
    problems.push(
      `产物里残留裸 '@stratix/...' 的 require（${offenders.length} 个文件，例：${offenders.slice(0, 3).join(', ')}）` +
        '——tsc-alias 别名未生效，运行期会 MODULE_NOT_FOUND',
    );
  }

  return problems;
}

export function main(argv = process.argv.slice(2)) {
  const skipBuild = argv.includes('--no-build');

  if (!skipBuild) {
    // ⑧ 物化先行：build 链不跑 sync:dev-fallback ⇒ 全新 checkout 的 build:backend 会 TS2307。
    //   world 检出解析不到 ⇒ 打印**可见 SKIP** 后继续（build 真需要物化时它会红 ⇒ 不静默绿）。
    if (!resolveWorldRoot()) {
      console.log(
        '[check-build-green] SKIP ⑧ 物化步骤：stratix-world 检出未解析'
          + '（候选：--world/--world → STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world）；'
          + '未物化时全新 checkout 的 build:backend 会 TS2307 —— 跳过不是绿，是省略了一项验收。',
      );
    } else {
      for (const step of MATERIALIZE_STEPS) {
        if (!runBuildStep(step)) {
          console.error(`\n[check-build-green] 失败于 ${step.label}`);
          process.exitCode = 1;
          return;
        }
      }
    }
    for (const step of BUILD_STEPS) {
      if (!runBuildStep(step)) {
        console.error(`\n[check-build-green] 失败于 ${step.label}`);
        process.exitCode = 1;
        return;
      }
    }
  } else {
    console.log('[check-build-green] --no-build：跳过构建，只断言既有产物');
  }

  const problems = checkArtifacts(root);
  if (problems.length > 0) {
    console.error('\n[check-build-green] 产物形状断言失败：');
    for (const p of problems) console.error(`  ✗ ${p}`);
    process.exitCode = 1;
    return;
  }

  console.log('\n[check-build-green] ✓ 构建全绿，产物形状正确：');
  for (const art of ARTIFACTS) console.log(`  ✓ ${art.rel}（${art.label}）`);
  const worldRoot = resolveWorldRoot();
  if (worldRoot) {
    console.log(`  ✓ ${path.join(worldRoot, 'dist', 'frontend', 'index.html')}（world 前端产物）`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
