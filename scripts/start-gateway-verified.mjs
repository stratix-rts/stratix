#!/usr/bin/env node
/**
 * task_238：发布启动器 —— 自动驾驶切换 master 后用它替代裸 tsx 启动。
 *
 * 事故（4c093207 发布）：checkout 切新 commit 后直接 tsx，`@stratix-rts/task-engine`
 * 的 exports 指向 dist，dist 还是旧构建 → 「health 新 commit + 运行包旧代码」。
 * 本启动器把构建与 stale 检查硬编码进启动序列，任一步失败即非零退出、绝不起服务：
 *
 *   ① npm run build:task-engine   构建 workspace 包（含写 dist 指纹清单）
 *   ② write-dist-manifest --check 对 freshly 构建的 dist 再核对一次（防构建链漂移：
 *      清单缺失 / 指纹不一致 / 不可读都算失败）
 *   ③ node scripts/check-python-selftests.mjs   python 派单自测（task_1797440603134_10）：
 *      scripts/tests/*.py 与 scripts/__tests__/*.py 全套件跑（直跑 + `python3 -m unittest`
 *      模块两种形态），任一红 ⇒ 非零退出 ⇒ **不起服务**（红自测不得发版）
 *   ④ 网关 dist 新鲜度门（task_1797577352866_6 判定 / task_1797600251329_24 处置 /
 *      task_1798080502228_28 对账集合扩容）：
 *      **三类编译树**（src/app ↔ dist/app、packages/<pkg>/src ↔ packages/<pkg>/dist、
 *      src/stratix-gateway ↔ dist/stratix-gateway）同口径对账：源码比对应 dist 新 ⇒
 *      stale ⇒ 自动 npm run build:backend 重编一次并复检，仍 stale 才拒启；连续 3 次
 *      stale 拒启后熔断不再自动重编（取舍见下）
 *   ⑤ node_modules/@stratix 软链族门（task_1797577352866_6）：packages 下各包 package.json 里
 *      name 以 @stratix/ 开头的包，必须在 node_modules/@stratix/ 下有对应软链/目录
 *   ⓪ node 版本对账（task_1797593206731_1）：运行时 process.version 必须满足根 package.json
 *      的 engines.node 范围，不符即拒启（exit 1）；符合则留痕
 *      `[start:verified] node 版本对账： vX.Y.Z ✓ engines`。它排在所有构建/门禁之前 ——
 *      版本不对时构建链与后续门的绿不可信（实证：fs.rmSync 软链语义在 23 与 24 上不同，
 *      同一验证套件 24 全绿、23 红），先灭掉「验证结论依赖运行 node 大版本」这类漂移。
 *   ⑥ node scripts/check-no-src-artifacts.mjs   src 树产物守卫（task_1797602999508_1）：
 *      扫 packages 各包 src/ 与根 src/ 下的 *.js / *.d.ts（口径：*.d.ts 一律算产物；*.js 与
 *      同名 .ts/.tsx 并存或缺位即算产物），发现即非零退出并逐条点名文件路径（实证
 *      2026-12-18：tsc outDir 误指 packages/contracts/src 树混入 20 个产物，rollup 先命中
 *      陈旧 bus.js ⇒ build:frontend 红 ⇒ restart.sh 仅告警、WEB 面静默沿用旧 dist 两小时）。
 *   ⑦ spawn node dist/stratix-gateway/index.js（stdio / 环境变量 / 信号透传，argv 原样续接）
 *
 * 起服务前防漂移（task_1798329199353_1，**不是门**，warn-and-continue）：排在门⑥之后、⑦ spawn
 *   之前。七道门全绿只证明「检出内」自洽，没有一道拿检出外的 origin/master 当参照 ——
 *   2026-12-27 凌晨 autopilot 检出停在 9a4a5403 而 master 已到 7f0ca64e，restart 照起、真任务
 *   验证落在旧代码上，靠人工比对 hash 才发现（同夜两次）。本步补参照：git fetch origin master +
 *   git rev-parse HEAD origin/master；HEAD ≠ origin/master ⇒ stderr 一行警告（两侧短 hash +
 *   落后/超前方向 + 后果）后**照常起服务**；root 不是 git 检出根（裸文件部署 / 解包目录 / 裸仓 /
 *   嵌在别的仓里的目录）⇒ 静默跳过、连 fetch 都不发；是本检出根但
 *   取不到 origin（离线 / fetch 失败 / 超时）⇒ fail-open（stdout 一行提示，不拒起、不改退出码）；
 *   一致 ⇒ 零新增输出。口径照客户端先例 scripts/stratix-dispatch.py
 *   maybe_warn_stale_source_version（非阻断警示）。
 *
 * 七道门总序：⓪ node 版本对账 → ① 构建 → ② 指纹 → ③ python 自测 → ④ dist 新鲜度 →
 * ⑤ 软链族 → ⑥ src 树产物守卫 → ⑦ spawn。
 * （⑥ 与 ⑦ 之间另插一步起服务前防漂移：非门，只警告不拒起，见 warnIfCheckoutDrift。）
 *
 * task_1797549487579_12（启动链去壳，mission_1797549465200_22）：⑥ 从「tsx 直跑
 * src/stratix-gateway/index.ts」切到「node 直跑 dist」。收益：进程树里不再有 tsx loader
 * 与 esbuild service 常驻（RSS 基线 2026-12-18：npm 53,948 + verified 44,072 + tsx 52,246 +
 * esbuild 16,160 kB ≈ 97 MiB 壳层，去壳后 npm+verified 仍可留，tsx/esbuild 两层拿掉）。
 * ①②③三道门语义不变：照旧先构建校验与 dist 指纹对账，指纹不符拒启；且门②通过后追加
 * dist 入口在位检查（build 清单只对账 task-engine 的 dist，gateway 自己的 dist 缺文件
 * 不归它管 —— 启动器在这儿兜住，缺入口同样拒启）。
 *
 * task_1797577352866_6（部署守卫缺口）补两道门，缺口事实（2026-12-18 部署实测）：
 *   · 网关主 dist（dist/stratix-gateway，根 tsconfig.json 的 tsc 产物）**既不重建也不校验**：
 *     git checkout 换源码后 dist 还是旧构建（dist 不进 git）⇒ health 报新 commit、运行包旧代码。
 *     门②的指纹只管 @stratix-rts/task-engine 自己的 dist，管不到网关 dist。
 *   · 部署检出的新 dist 首启要求 node_modules/@stratix 软链族在位，缺失时启动只报
 *     「模块找不到」，没有明确提示 ⇒ 门⑤把它变成一条可读的门。
 *
 * 门④失败处置为什么从「只拦不自愈」改成「自愈一次 + 熔断」（task_1797600251329_24）：
 *   旧口径（只判 stale 并给修法）在「部署链漏了 build」场景是死循环：restart.sh 切检出后
 *   若没重编 dist，每次重启都在门④ 拒启 ⇒ transient 单元被 systemd 反复拉起（2026-12-18
 *   实证 NRestarts=5 崩溃循环，父会话手工 npm run build:backend 才救回）。新口径：
 *   判定不动（mtime 对账事实照旧，下面的对账范围取舍全部沿用），只改失败处置 ——
 *   stale 先自动 npm run build:backend 重编一次并复检（自愈动作与结果各留一行日志）；
 *   连续 BREAKER_LIMIT=3 次 stale 拒启后熔断，不再自动重编（防重启循环反复 build 烧 CPU），
 *   改报手动修法「手动 npm run build:backend 后再 systemctl --user restart stratix-autopilot」。
 *   构建失败仍会拒启（自愈不掩盖构建错误），门④ 绿即清零护栏 —— 手动修好后首次启动自动解除。
 *   熔断状态记 <os.tmpdir()>/start-gateway-verified-breaker-<root哈希>.json：不进检出树
 *   （不随 checkout 丢、不被部署链备份挪走），多检出按哈希隔离互不串账；状态文件丢了 =
 *   护栏归零，代价只是多一轮「自愈→复检」，不会放大故障。
 *
 * 门④的对账范围取舍（task_1798080502228_28 扩容前后）：
 *   · 扩容前只对账 src/stratix-gateway 子树 ↔ dist/stratix-gateway 子树（一一对应的那一对），
 *     理由是「根 tsconfig 还编译 src/app、src/core 等子树，它们对应 dist/app、dist/core 等
 *     **其它**目录；把它们拉进来会把非网关改动的 stale 误判成「网关 dist 旧」⇒ 误拒启」。
 *   · 扩容后（2026-12-24 事故复盘）：04:42–04:47 检出 16 提交**只动 src/app**，门④全绿放行，
 *     而网关运行时消费 dist/app ⇒ 已合并未上线；05:50 发版 3ad51acc 再踩同族盲区，靠父会话
 *     手工 build:backend 兜底。⇒ 门④扩到**三类编译树**同口径（src↔dist 对应树）：
 *       ① src/app ↔ dist/app
 *       ② packages/<pkg>/src ↔ packages/<pkg>/dist（逐包发现：packages 下带 src 子树的目录）
 *       ③ src/stratix-gateway ↔ dist/stratix-gateway（原口径，逐字保留）
 *     三类树用**同一套判定函数**（mtime 口径、同一套排除），任一树 stale 走既有自愈
 *     （build:backend 一次 + 复检 + 熔断），处置逻辑与熔断语义零改动。
 *   · 「同口径」= 同一判定函数 + 同一排除口径，不是「所有编译子树全收」：src/core、
 *     src/stratix-database 等根子树本次**未**纳入（它们对应 dist/core 等目录，与运行期
 *     消费链的关系另需取证；不在本单范围内，避免无据扩域）。
 *   · 扫描口径按产出 dist/ 的构建配置（tsconfig.build-backend.json）的 include（src 递归
 *     全树）+ exclude（*.test.ts / *.spec.ts）：测试文件被 exclude 明确排掉、不参与 tsc
 *     产物，计入只会造成无谓的 stale。
 *   · **不参与编译的源文件也要排掉**（新增口径）：构建配置的 exclude 里还有 repo-split
 *     生成面（如 src/app/main、src/app/services/remote-store 这类子树）—— 这些文件永远
 *     不进 dist，计入 src 侧最新 mtime 只会造成「重编后仍 stale ⇒ 误拒启」的假 stale。
 *     故 src 侧按构建配置的 exclude 逐条排除（glob 口径，见 globToRegExp）。
 *   · 已知保守项：src/stratix-gateway 下的 README.md / .env.example 之类非 TS 文件也参与对账
 *     （它们不喂 tsc 产物）—— 只改这类文件可能触发一次「重编」提示，重编后即自愈。
 *   · 已知局限：mtime 口径只能抓「源码比 dist 新」；抓不到「dist 由更老源码构建但 mtime 更晚」
 *     （如 dist 是从别处拷来的）。内容级口径是门②那套指纹（目前只覆盖 @stratix-rts/task-engine）。
 *
 * 门⑤的已知局限：只校验 node_modules/@stratix/<短名> **存在**（软链或目录；坏软链算缺失），
 *   不校验软链目标是否指向当前检出的 packages/（部署检出里可能出现指向别处的绝对软链）。
 *
 * 零 npm 依赖（node: 内置模块 + 仓库现有命令）。其余包如何纳入指纹门禁由
 * docs/POST-RELEASE-VERIFICATION.md 说明；python 自测门禁同文档「python 自测门禁」一节。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { versionSatisfies } from './lib/engines-range.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/**
 * 读根 package.json 的 engines.node；读不动/没写时不硬猜，返回 null（门⓪按「无法对账」拒启）。
 */
function readEnginesNode() {
  try {
    const engines = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).engines;
    return typeof engines?.node === 'string' && engines.node.trim() !== '' ? engines.node : null;
  } catch {
    return null;
  }
}

/** 门⓪：node 版本对账。返回 {ok, version?, reason?, fixes?}。 */
function checkNodeVersion({ range }) {
  if (!range) {
    return {
      ok: false,
      reason: '根 package.json 没有 engines.node（或读不动）：无法对账运行时 node 版本',
      fixes: ['在 package.json 写 engines，例如 {"node": ">=22", "npm": ">=9"}'],
    };
  }
  const actual = process.version;
  if (!versionSatisfies(actual, range)) {
    return {
      ok: false,
      reason: `运行时 node ${actual} 不满足 engines.node = "${range}"`,
      fixes: [
        `mise exec node@23.11.1 -- npm run start:verified（开发机仍钉 node 23.11.x，.nvmrc / .mise.toml 同口径；`
          + `发布包对用户的口径是 engines.node = "${range}"）`,
        '确认服务单元 / restart 脚本的 NODE_BIN 指向满足 engines.node 的 node 版本（仓库外，改那里，不改本仓）',
      ],
    };
  }
  return { ok: true, version: actual, detail: `node ${actual} ✓ engines（${range}）` };
}

/** 网关 dist 对账的那一对目录（门④ 范围，见头注释）。 */
const GATEWAY_SRC_DIR = path.join(root, 'src', 'stratix-gateway');
const GATEWAY_DIST_DIR = path.join(root, 'dist', 'stratix-gateway');

function runStep(step, command, args, abortNote = '不得带旧 dist 启动，中止。') {
  console.log(`[start:verified] ${step}：${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', env: process.env });
  if (result.status !== 0 || result.error) {
    const reason = result.error ? result.error.message : `exit=${result.status}`;
    console.error(`[start:verified] ${step} 失败（${reason}）：${abortNote}`);
    process.exit(result.status ?? 1);
  }
}

/**
 * 跑一道「纯判定」门禁：门禁体返回 {ok, reason?, detail?, fixes?}；
 * 红 ⇒ 打印失败原因（+ 逐条修法）⇒ 非零退出 ⇒ **绝不起服务**。
 */
function runGate(step, gate, abortNote) {
  console.log(`[start:verified] ${step}：${gate.label}`);
  const outcome = gate.run();
  if (!outcome.ok) {
    console.error(`[start:verified] ${step} 失败（${outcome.reason}）：${abortNote}`);
    for (const fix of outcome.fixes ?? []) {
      console.error(`[start:verified]   修法：${fix}`);
    }
    process.exit(1);
  }
  console.log(`[start:verified] ${step} 通过：${outcome.detail}`);
}

/**
 * 递归扫目录下的**常规文件**，返回 {latest, latestFile, count}：
 * latest = 最新 mtime（ms），latestFile = 达成它的文件，count = 计入的文件数。
 * excludeTestFiles 口径同构建配置的 exclude（*.test.ts / *.spec.ts）。
 * excludePatterns：构建配置里「不参与编译」的路径形态（glob，相对 relativeBase）——
 *   这些文件永远不进 dist，计入 src 侧只会造成「重编后仍 stale ⇒ 误拒启」的假 stale。
 */
function scanTree(dir, { excludeTestFiles = false, excludePatterns = [], relativeBase = null } = {}) {
  let latest = 0;
  let latestFile = null;
  let count = 0;
  const excluded = excludePatterns.map(globToRegExp);
  const visit = (current) => {
    let dirents;
    try {
      dirents = readdirSync(current, { withFileTypes: true });
    } catch {
      return; // 目录不存在/不可读：当作这一层没有文件（由上层按 count 判定）
    }
    for (const dirent of dirents) {
      const full = path.join(current, dirent.name);
      if (dirent.isDirectory()) {
        visit(full);
        continue;
      }
      if (!dirent.isFile()) continue; // 软链 / 设备文件等不计入
      if (excludeTestFiles && /\.(test|spec)\.ts$/.test(dirent.name)) continue;
      if (excluded.length > 0 && relativeBase) {
        const relative = path.relative(relativeBase, full).split(path.sep).join('/');
        if (excluded.some((pattern) => pattern.test(relative))) continue;
      }
      let stat;
      try {
        stat = statSync(full);
      } catch {
        continue;
      }
      count += 1;
      if (stat.mtimeMs > latest) {
        latest = stat.mtimeMs;
        latestFile = full;
      }
    }
  };
  visit(dir);
  return { latest, latestFile, count };
}

/** 时间戳 → 可读串（报错里要能看出「谁更新」）。 */
function stampOf(ms) {
  return ms > 0 ? new Date(ms).toISOString() : '(无)';
}

/**
 * glob（构建配置 exclude 的形态）→ RegExp：支持 **（任意层级）、*（单层任意字符）、
 * ?（单字符）；「双星号 + 目录通配」的形态匹配「零层或多层」目录。
 * 另按 TypeScript 的 exclude 语义补一条：**无通配符**的条目是「目录 / 文件路径」，
 * 命中该路径本身**或其下的一切**（如 "node_modules" 排掉整棵 node_modules 子树）。
 * 只做这几形态 —— 构建配置的 exclude 里就用这几种，不引第三方 glob 依赖（启动器零依赖）。
 */
function globToRegExp(pattern) {
  const text = String(pattern);
  const escapeChar = (char) => char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  if (!/[*?]/.test(text)) {
    // 无通配符 ⇒ 目录语义：路径本身 + 其下的一切。
    return new RegExp(`^${escapeChar(text)}(/.*)?$`);
  }
  let source = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '*') {
      if (text[index + 1] === '*') {
        if (text[index + 2] === '/') {
          source += '(?:.*/)?';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      source += '[^/]';
      continue;
    }
    source += escapeChar(char);
  }
  return new RegExp(`^${source}$`);
}

/**
 * 从 tsconfig 文本里抠出 exclude 数组 —— tsconfig 是 JSONC（带行注释与块注释），
 * 不能直接 JSON.parse。用正则只取 "exclude" 那一段里的字符串字面量。
 * 读不动 / 没有 exclude ⇒ 返回空数组（不硬猜：没有排除口径就按「不排除」处理）。
 */
function readTsconfigExclude(tsconfigPath) {
  let text;
  try {
    text = readFileSync(tsconfigPath, 'utf8');
  } catch {
    return [];
  }
  const match = /"exclude"\s*:\s*\[([\s\S]*?)\]/.exec(text);
  if (!match) return [];
  return [...match[1].matchAll(/"([^"]*)"/g)].map((entry) => entry[1]);
}

/** packages 下带 src 子树的目录名（逐包发现，排序稳定）。 */
function listPackageSrcDirs() {
  const packagesDir = path.join(root, 'packages');
  let dirents;
  try {
    dirents = readdirSync(packagesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  return dirents
    .filter((dirent) => dirent.isDirectory())
    .map((dirent) => dirent.name)
    .filter((name) => existsSync(path.join(packagesDir, name, 'src')))
    .sort();
}

/**
 * 门④ 的对账集合（task_1798080502228_28）：三类编译树，同口径（src↔dist 对应树）。
 *   ① src/app ↔ dist/app
 *   ② packages/<pkg>/src ↔ packages/<pkg>/dist（逐包发现）
 *   ③ src/stratix-gateway ↔ dist/stratix-gateway（原口径，文案逐字保留）
 * 每棵树的 src 侧排除 = 产出对应 dist 的构建配置的 exclude（不参与编译的文件不进对账），
 * 另统一排掉 *.test.ts / *.spec.ts。
 */
function buildFreshnessTrees() {
  // 产出 dist/ 的构建配置是 tsconfig.build-backend.json；读不到退回根 tsconfig.json。
  const buildConfig = path.join(root, 'tsconfig.build-backend.json');
  const rootExcludes = readTsconfigExclude(
    existsSync(buildConfig) ? buildConfig : path.join(root, 'tsconfig.json')
  );
  const trees = [
    {
      key: 'gateway',
      label: 'src/stratix-gateway ↔ dist/stratix-gateway',
      srcDir: GATEWAY_SRC_DIR,
      distDir: GATEWAY_DIST_DIR,
      base: root,
      excludes: rootExcludes,
      wording: 'legacy', // 原口径的文案逐字保留（门④既有行不得改字）
    },
    {
      key: 'app',
      label: 'src/app ↔ dist/app',
      srcDir: path.join(root, 'src', 'app'),
      distDir: path.join(root, 'dist', 'app'),
      base: root,
      excludes: rootExcludes,
      wording: 'labeled',
    },
  ];
  for (const name of listPackageSrcDirs()) {
    const packageDir = path.join(root, 'packages', name);
    trees.push({
      key: `package:${name}`,
      label: `packages/${name}/src ↔ packages/${name}/dist`,
      srcDir: path.join(packageDir, 'src'),
      distDir: path.join(packageDir, 'dist'),
      base: packageDir,
      excludes: readTsconfigExclude(path.join(packageDir, 'tsconfig.json')),
      wording: 'labeled',
    });
  }
  return trees;
}

/** 对账集合缓存（一轮启动里结构不变；自愈复检复用同一份结构）。 */
let freshnessTreeCache = null;
function freshnessTrees() {
  if (!freshnessTreeCache) freshnessTreeCache = buildFreshnessTrees();
  return freshnessTreeCache;
}

/**
 * 单棵树的门④判定（只判事实，不含处置）：src 树最新 mtime > 对应 dist 树最新 mtime ⇒ stale。
 * 返回 {ok, reason?, detail?, skipped?}。
 */
function checkFreshnessTree(tree) {
  const distExists = existsSync(tree.distDir);
  const src = scanTree(tree.srcDir, {
    excludeTestFiles: true,
    excludePatterns: tree.excludes,
    relativeBase: tree.base,
  });
  const dist = scanTree(tree.distDir);
  const distLabel = path.relative(root, tree.distDir).split(path.sep).join('/');
  const srcLabel = path.relative(root, tree.srcDir).split(path.sep).join('/');
  if (tree.wording === 'legacy' && !distExists) {
    return {
      ok: false,
      reason: `网关 dist 目录缺失（${tree.distDir}）：dist 不进 git，新检出/未构建的检出没有它`,
    };
  }
  if (src.count === 0) {
    return {
      ok: true,
      skipped: true,
      detail: `无可比对源码（${srcLabel}），跳过新鲜度对账`,
    };
  }
  if (!distExists) {
    return {
      ok: false,
      reason:
        `对账树「${tree.label}」的产物目录缺失（${distLabel}）：dist 不进 git，` +
        `新检出/未构建的检出没有它`,
    };
  }
  if (dist.count === 0) {
    return {
      ok: false,
      reason: `对账树「${tree.label}」的产物目录为空（${distLabel}）`,
    };
  }
  const srcLatest = path.relative(root, src.latestFile).split(path.sep).join('/');
  const distLatest = path.relative(root, dist.latestFile).split(path.sep).join('/');
  if (src.latest > dist.latest) {
    return {
      ok: false,
      reason:
        tree.wording === 'legacy'
          ? `源码比 dist 新（src 最新：${srcLatest} @${stampOf(src.latest)}；` +
            `dist 最新：${distLatest} @${stampOf(dist.latest)}）`
          : `对账树「${tree.label}」源码比 dist 新（src 最新：${srcLatest} @${stampOf(src.latest)}；` +
            `dist 最新：${distLatest} @${stampOf(dist.latest)}）`,
    };
  }
  return {
    ok: true,
    detail:
      `dist 新鲜（src 最新 @${stampOf(src.latest)} ≤ dist 最新 @${stampOf(dist.latest)}，` +
      `src ${src.count} 文件 / dist ${dist.count} 文件）`,
  };
}

/**
 * 门④判定（只判事实，不含处置）：dist 新鲜度（src/app、packages/<pkg>/src、
 * src/stratix-gateway 三类编译树同口径）。
 * 任一树 stale ⇒ 整体 stale（先到先报，gateway 树排在最前 ⇒ 原口径的报错文案不变）。
 * stale 的处置（自愈一次 + 熔断）在 runGatewayFreshnessGate（task_1797600251329_24）。
 */
function checkGatewayDistFreshness() {
  const details = [];
  for (const tree of freshnessTrees()) {
    const outcome = checkFreshnessTree(tree);
    if (!outcome.ok) {
      return { ok: false, reason: outcome.reason };
    }
    details.push(tree.wording === 'legacy' ? outcome.detail : `对账树「${tree.label}」${outcome.detail}`);
  }
  return { ok: true, detail: details.join('；') };
}

// ---- 门④ 失败处置（task_1797600251329_24）：stale 先自愈一次，仍 stale 才拒启；
//      连续 BREAKER_LIMIT 次 stale 拒启后熔断，不再自动重编（防 systemd 重启循环反复
//      build 烧 CPU）。判定口径不动（checkGatewayDistFreshness 照旧），只改「红了怎么办」。
const FRESHNESS_GATE_LABEL = '④ 网关 dist 新鲜度';
const BREAKER_LIMIT = 3;
const MANUAL_FIX_HINT = '手动 npm run build:backend 后再 systemctl --user restart stratix-autopilot';

/**
 * 熔断状态文件：<os.tmpdir()>/start-gateway-verified-breaker-<root路径FNV-1a>.json。
 * 为什么放 tmpdir 而不放检出树：dist/ 与未跟踪文件都会被部署链挪动/重编，状态文件混进
 * 检出会跟着 checkout 丢或被误备份；按 root 哈希隔离多检出。并发重启的竞态最坏差一次
 * 计数（writeFileSync 原子覆盖），可容忍；写失败（只读 tmp 等）按无护栏降级 —— 只影响
 * 熔断计数，不影响门④判定本身。
 */
function breakerStatePath() {
  let hash = 0x811c9dc5;
  for (const byte of Buffer.from(root)) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return path.join(os.tmpdir(), `start-gateway-verified-breaker-${hash.toString(16)}.json`);
}

function readBreakerCount() {
  try {
    const count = JSON.parse(readFileSync(breakerStatePath(), 'utf8')).consecutiveStaleFailures;
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  } catch {
    return 0; // 读不到/坏 JSON：按无失败计（fail-open 只放宽自愈机会，判定口径不受影响）
  }
}

function writeBreakerCount(count) {
  try {
    if (count <= 0) {
      rmSync(breakerStatePath(), { force: true });
      return;
    }
    writeFileSync(
      breakerStatePath(),
      JSON.stringify({ consecutiveStaleFailures: count, root, updatedAt: new Date().toISOString() }) + '\n'
    );
  } catch {
    // 状态记不进去 = 护栏本轮失效（下次从 0 数起），门④ 判定与自愈动作不受影响
  }
}

/**
 * 门④ 执行器（task_1797600251329_24）：fresh ⇒ 通过（顺手清零护栏）；stale ⇒ 先自动
 * npm run build:backend 重编一次再复检，build 非零 / 仍 stale 才拒启并计数；计数 ≥
 * BREAKER_LIMIT ⇒ 熔断：不再自动重编，直接拒启并给手动修法。--gates-only 是取证模式：
 * 只判不动手（不自愈、不读不写护栏），照旧非零退出 —— 演练不许改写检出里的 dist。
 * 日志契约：自愈动作一行、自愈结果一行（build 输出 stdio inherit 直通 stdout/stderr；
 * 拒启走 stderr，与本文件既有门禁风格一致）。
 */
function runGatewayFreshnessGate({ selfHeal = true } = {}) {
  console.log(
    `[start:verified] ${FRESHNESS_GATE_LABEL}：` +
      'src/stratix-gateway ↔ dist/stratix-gateway（mtime 对账，排除 *.test.ts 与 *.spec.ts）' +
      `；对账集合已扩到三类编译树：${freshnessTrees().map((tree) => tree.label).join('、')}`
  );
  const outcome = checkGatewayDistFreshness();
  if (outcome.ok) {
    if (selfHeal) writeBreakerCount(0); // 门④绿（首验或自愈后复检都算）= 护栏解除
    console.log(`[start:verified] ${FRESHNESS_GATE_LABEL} 通过：${outcome.detail}`);
    return;
  }
  if (!selfHeal) {
    console.error(
      `[start:verified] ${FRESHNESS_GATE_LABEL} 失败（${outcome.reason}）：` +
        '--gates-only 只判不动手，不自愈不计数；先重编网关 dist 再演练，中止。'
    );
    console.error(`[start:verified]   修法：${MANUAL_FIX_HINT}`);
    process.exit(1);
  }
  const priorFailures = readBreakerCount();
  if (priorFailures >= BREAKER_LIMIT) {
    console.error(
      `[start:verified] ${FRESHNESS_GATE_LABEL} 熔断：连续 ${priorFailures} 次「stale→自愈→仍失败」，` +
        `本轮不再自动重编（再编也只是重复烧 CPU）；本次判定仍 stale（${outcome.reason}）。`
    );
    console.error(`[start:verified]   修法：${MANUAL_FIX_HINT}`);
    process.exit(1);
  }
  console.log(
    `[start:verified] ${FRESHNESS_GATE_LABEL} stale（${outcome.reason}）—— ` +
      `自愈：自动重编 npm run build:backend（护栏 第 ${priorFailures + 1}/${BREAKER_LIMIT} 轮）…`
  );
  const build = spawnSync(npmBin, ['run', 'build:backend'], { cwd: root, stdio: 'inherit', env: process.env });
  if (build.status !== 0 || build.error) {
    writeBreakerCount(priorFailures + 1);
    console.error(
      `[start:verified] ${FRESHNESS_GATE_LABEL} 自愈失败：build:backend 非零退出` +
        `（${build.error ? build.error.message : `exit=${build.status}`}），拒启不起服务；` +
        `连续失败 ${priorFailures + 1}/${BREAKER_LIMIT}。`
    );
    console.error(`[start:verified]   修法：${MANUAL_FIX_HINT}`);
    process.exit(1);
  }
  const recheck = checkGatewayDistFreshness();
  if (!recheck.ok) {
    writeBreakerCount(priorFailures + 1);
    console.error(
      `[start:verified] ${FRESHNESS_GATE_LABEL} 自愈无效：重编后复检仍 stale（${recheck.reason}），` +
        `拒启不起服务；连续失败 ${priorFailures + 1}/${BREAKER_LIMIT}。`
    );
    console.error(`[start:verified]   修法：${MANUAL_FIX_HINT}`);
    process.exit(1);
  }
  writeBreakerCount(0);
  console.log(
    `[start:verified] ${FRESHNESS_GATE_LABEL} 自愈成功：build:backend 后复检 dist 新鲜` +
      `（${recheck.detail}），继续启动链。`
  );
}

/**
 * 门⑤判定：node_modules/@stratix 软链族。
 * 必需集合从 packages 下各包 package.json 的 name 字段动态推导（name 以 @stratix/ 开头者）。
 * 逐个校验 node_modules/@stratix/<短名> 存在（软链或目录；坏软链 = 缺失）。
 */
function requiredScopePackages() {
  const packagesDir = path.join(root, 'packages');
  let dirents;
  try {
    dirents = readdirSync(packagesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const required = [];
  for (const dirent of dirents) {
    if (!dirent.isDirectory()) continue;
    const manifestPath = path.join(packagesDir, dirent.name, 'package.json');
    if (!existsSync(manifestPath)) continue;
    let name;
    try {
      name = JSON.parse(readFileSync(manifestPath, 'utf8')).name;
    } catch {
      continue; // 读不动/坏 JSON：不硬猜，跳过（起不来时另有报错）
    }
    // 12-27 发包改名后两 scope 并存：contracts=@stratix、task-engine=@stratix-rts，都进门⑤。
    const prefix = ['@stratix/', '@stratix-rts/'].find((candidate) => typeof name === 'string' && name.startsWith(candidate));
    if (typeof name !== 'string' || prefix === undefined) continue;
    required.push({ name, scope: prefix.slice(0, -1), shortName: name.slice(prefix.length), packageDir: dirent.name });
  }
  required.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return required;
}

function checkScopeLinks() {
  const required = requiredScopePackages();
  if (required.length === 0) {
    return { ok: true, detail: 'packages 下没有 @stratix/@stratix-rts/ 前缀的包，软链族检查无事可做' };
  }
  const missing = required.filter((pkg) => !existsSync(path.join(root, 'node_modules', pkg.scope, pkg.shortName)));
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `缺少 ${missing.length} 个 @stratix* 软链：${missing.map((pkg) => pkg.name).join('、')}`,
      fixes: missing.map(
        (pkg) =>
          `ln -sfn ../../packages/${pkg.packageDir} node_modules/${pkg.scope}/${pkg.shortName}` +
          `（${pkg.name} → packages/${pkg.packageDir}；相对链接优先，勿指向检出外的绝对路径）`
      ),
    };
  }
  return {
    ok: true,
    detail: `${required.length} 个 @stratix* 软链在位：${required.map((pkg) => pkg.name).join('、')}`,
  };
}

// ---- 起服务前防漂移（task_1798329199353_1）：**不是门** —— 只警告、不拒起、不改退出码。
//      七道门全绿只证明「检出内」自洽（node 版本 / dist 指纹 / src↔dist mtime / 软链 / 产物），
//      没有一道门拿检出外的 origin/master 当参照。实录（2026-12-27 凌晨，父会话运维日志 +
//      autopilot 检出 reflog + stratix-autopilot.service journal）：05:49 master 推进到 7f0ca64e，
//      05:51:01 restart 时检出仍在 9a4a5403（落后 8 提交）⇒ 七道门全绿照起，5.1「重启到最新
//      master」落空、真任务验证跑在旧代码上，05:52:18 人工切检出再重启才对上；07:45 master 到
//      4057bcdd 后检出再次落后（7f0ca64e，落后 6 提交）—— 同夜两次，全靠人工比对 hash。
//      本步补这个参照：
//        · HEAD ≠ origin/master ⇒ stderr 警告行（两侧短 hash + 落后/超前方向 + 后果）+ 修法行，
//          然后**照常起服务**；
//        · 取不到 origin（离线 / fetch 失败 / 超时）⇒ fail-open：stdout 一行提示，照常起服务
//          —— 提示而非静默，是为了让「零警告」只等于「已对账且一致」；
//        · root 不是 git 检出根（裸文件部署 / 解包目录 / 裸仓 / 嵌在别的仓里的目录）⇒ 本步不适用：
//          静默跳过，连 fetch 都不发（先例 maybe_warn_stale_source_version 同口径；这种目录每次启动
//          刷一行「无法对账」是噪音）；
//        · HEAD == origin/master ⇒ 零新增输出（既有启动输出零回归）。
//      放在门⑥之后、spawn 之前：警告紧挨「启动 gateway…」那行，读 journal 的人一眼看到「即将起
//      的服务是不是最新 master」；--gates-only（发版前自检）同样看得到；--version-check-only 在
//      门⓪后即退出，不带本步。注意 autopilot 检出是 detached HEAD（checkout 到 origin/master），
//      所以对账的是 hash，不是分支名。
const DRIFT_STEP_LABEL = '起服务前防漂移';
const DRIFT_WARNING_LABEL = '起服务前防漂移警告';
/** git 调用超时：挂起的 fetch（网络黑洞 / 凭据交互）最多拖住启动这么久，之后按取不到处理。 */const DRIFT_GIT_TIMEOUT_MS = 20_000;
const DRIFT_MANUAL_FIX_HINT =
  'git fetch origin master 后把检出切到 origin/master（autopilot 检出是 detached：' +
  'git checkout --detach origin/master），再 systemctl --user restart stratix-autopilot';

/**
 * 防漂移的唯一 git 调用口：三条只读查询 + fetch 刷新 remote-tracking ref，绝不 pull / checkout /
 * reset。stdio 全管道 —— git 自己的输出不直通，打什么由本步决定；带超时；GIT_TERMINAL_PROMPT=0 +
 * stdin 关闭 —— 凭据交互不得挂住 systemd 单元。
 */
function gitQuery(args) {
  return spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: DRIFT_GIT_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

/** 完整 sha（40 位；兼容 sha-256 仓的 64 位）：rev-parse 输出形态不对就按「取不到」处理，不硬猜。 */
function isFullSha(value) {
  return typeof value === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value);
}

/** git 调用失败的原因短语（一行）：超时 / 找不到 git 取 error.message，否则取 stderr 首行。 */
function gitFailureNote(result) {
  if (result.error) return result.error.message;
  const firstLine = String(result.stderr ?? '').trim().split(/\r?\n/)[0] ?? '';
  return firstLine !== '' ? firstLine : `exit=${result.status}`;
}

/**
 * 对账检出 HEAD 与 origin/master（只判事实，不打印、不退出）。
 * 返回 { state, head?, upstream?, ahead?, behind?, step?, note? }：
 *   state = 'in-sync'（HEAD == origin/master）| 'behind' | 'ahead' | 'diverged' | 'drift' | 'unknown'
 *         | 'not-a-checkout'（root 不是 git 检出根：非 git 目录 / 裸仓 / 嵌在别的仓里；本步不适用，
 *         调用方静默）
 *   'unknown' = 是本检出根但任一步取不到（fetch 失败 / rev-parse 失败 / 输出不是两个完整 hash /
 *   git 本身起不来），step + note 记原因；
 *   'drift'   = hash 已证实不一致、但方向取不到（rev-list 失败或计数不成形）。
 * 落后/超前计数取 git rev-list --left-right --count HEAD...origin/master（输出「超前\t落后」）；
 * 这一步失败不升级为 unknown —— hash 已证实不一致，方向只是缺省（照旧出警告）。
 */
function resolveCheckoutDrift(git = gitQuery) {
  // 先探「root 是不是 git 检出根」：不是 ⇒ 静默跳过，连 fetch 都不发（裸文件部署没有 origin 可对账）。
  // 归属口径：git rev-parse --is-inside-work-tree --show-prefix 两行一起看 ——「在工作区内」且
  // 「相对仓库顶层的路径为空」⇔ root 自己就是检出根（与先例 locate_source_checkout 的
  // 「--show-toplevel == 检出根」等价，但路径比较交给 git：软链 / 盘符大小写 / 分隔符都不用 JS 管）。
  // 为什么不能只看 --is-inside-work-tree：它对「嵌在别的仓里的目录」也答 true（git 向上走查摸到
  // 外层仓）⇒ 会对**别人的 origin** 发 fetch、拿别人的 HEAD 来比（假警告 / 假一致）。R2 实证
  // （task_1798330374565_4）：worker 的 TMPDIR 落在 workspace 仓内，取证实跑时「非 git 目录」替身
  // 被判成检出、fetch 报 'origin' does not appear to be a git repository。
  // 四种形态的真实输出（git 2.56 实测）：检出根 `true` + 空行；检出内子目录 / 嵌在别的仓里 `true` +
  // 非空路径；裸仓 `false` + 空行；非 git 目录 exit 128 —— 后三种都是 not-a-checkout（静默）。
  // git 本身起不来（ENOENT / 超时）不算「非检出」—— 检出可能是 git 仓只是 git 坏了，按 unknown 提示。
  const probeStep = 'git rev-parse --is-inside-work-tree --show-prefix';
  const probe = git(['rev-parse', '--is-inside-work-tree', '--show-prefix']);
  if (probe.error) return { state: 'unknown', step: probeStep, note: gitFailureNote(probe) };
  const [inside, prefix] = String(probe.stdout ?? '').split(/\r?\n/);
  if (probe.status !== 0 || inside !== 'true' || prefix !== '') {
    return { state: 'not-a-checkout' };
  }
  const fetch = git(['fetch', 'origin', 'master']);
  if (fetch.status !== 0 || fetch.error) {
    return { state: 'unknown', step: 'git fetch origin master', note: gitFailureNote(fetch) };
  }
  const rev = git(['rev-parse', 'HEAD', 'origin/master']);
  if (rev.status !== 0 || rev.error) {
    return { state: 'unknown', step: 'git rev-parse HEAD origin/master', note: gitFailureNote(rev) };
  }
  const [head, upstream] = String(rev.stdout ?? '')
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim());
  if (!isFullSha(head) || !isFullSha(upstream)) {
    return {
      state: 'unknown',
      step: 'git rev-parse HEAD origin/master',
      note: `输出不是两个完整 hash：${JSON.stringify(rev.stdout)}`,
    };
  }
  if (head === upstream) return { state: 'in-sync', head, upstream };
  const outcome = { head, upstream, ahead: null, behind: null };
  const counts = git(['rev-list', '--left-right', '--count', 'HEAD...origin/master']);
  const match =
    counts.status === 0 && !counts.error ? /^(\d+)\s+(\d+)$/.exec(String(counts.stdout ?? '').trim()) : null;
  if (match) {
    outcome.ahead = Number(match[1]); // 左侧 = HEAD 独有的提交 ⇒ 超前
    outcome.behind = Number(match[2]); // 右侧 = origin/master 独有的提交 ⇒ 落后
  }
  if (outcome.ahead === null || (outcome.ahead === 0 && outcome.behind === 0)) {
    return { ...outcome, state: 'drift' };
  }
  if (outcome.ahead > 0 && outcome.behind > 0) return { ...outcome, state: 'diverged' };
  if (outcome.behind > 0) return { ...outcome, state: 'behind' };
  return { ...outcome, state: 'ahead' };
}

/** 方向措辞：落后 / 超前 / 分叉 / 方向未知。 */
function describeDriftDirection({ state, ahead, behind }) {
  if (state === 'behind') return `落后 ${behind} 提交`;
  if (state === 'ahead') return `超前 ${ahead} 提交`;
  if (state === 'diverged') return `分叉：落后 ${behind} / 超前 ${ahead} 提交`;
  return '方向未知（git rev-list 计数取不到）';
}

/**
 * 起服务前防漂移执行器（只打印，绝不 process.exit、不改退出码）：
 *   in-sync / not-a-checkout ⇒ 零输出；unknown ⇒ stdout 一行提示；其余 ⇒ stderr 警告行 + 修法行。
 * 对账本身抛异常也按 unknown 处理 —— 本步任何意外都不得让服务起不来。
 */
function warnIfCheckoutDrift(git = gitQuery) {
  let outcome;
  try {
    outcome = resolveCheckoutDrift(git);
  } catch (error) {
    outcome = { state: 'unknown', step: '对账异常', note: error?.message ?? String(error) };
  }
  if (outcome.state === 'in-sync' || outcome.state === 'not-a-checkout') return;
  if (outcome.state === 'unknown') {
    console.log(
      `[start:verified] ${DRIFT_STEP_LABEL}：无法对账 origin/master（${outcome.step}：${outcome.note}），` +
        '跳过漂移比对，不拒起。'
    );
    return;
  }
  console.error(
    `[start:verified] ⚠ ${DRIFT_WARNING_LABEL}：检出 HEAD ${outcome.head.slice(0, 8)} ≠ origin/master ` +
      `${outcome.upstream.slice(0, 8)}（${describeDriftDirection(outcome)}）—— ` +
      '服务将以非最新 master 代码运行；5.1 要求重启到最新 master。本警告不拒起（warn-and-continue）。'
  );
  console.error(`[start:verified]   修法：${DRIFT_MANUAL_FIX_HINT}`);
}

// ⓪ node 版本对账门（task_1797593206731_1）：运行时 node 必须满足 engines.node 范围，
//    不符即拒启 —— 版本不对时构建链与后续门的绿不可信（fs.rmSync 软链语义 23/24 不同）。
//    排在门①之前：版本钉定是对账一切构建产物与验证结论的前提。
//    留痕行按任务契约固定格式：[start:verified] node 版本对账： vX.Y.Z ✓ engines（<范围>）。
const enginesRange = readEnginesNode();
const versionOutcome = checkNodeVersion({ range: enginesRange });
if (!versionOutcome.ok) {
  console.error(
    `[start:verified] ⓪ node 版本对账 失败（${versionOutcome.reason}）：` +
      'node 版本越界/无法对账，不得起服务；按修法切到 engines 钉定版本后再启动，中止。'
  );
  for (const fix of versionOutcome.fixes ?? []) {
    console.error(`[start:verified]   修法：${fix}`);
  }
  process.exit(1);
}
console.log(
  `[start:verified] node 版本对账： ${versionOutcome.version} ✓ engines（${enginesRange}）`
);
// `--version-check-only`（task_1797593206731_1）：只跑门⓪就退出（0/非零即对账结果），
//    不带后续构建与门禁 —— 越界版本取证用它，证据里不会混入其它门的噪音。
const argv = process.argv.slice(2);
const versionCheckOnly = argv.includes('--version-check-only');
// gatesOnly 在门④ 之前就要用（取证模式只判不自愈），提前到这里解析。
const gatesOnly = argv.includes('--gates-only');
if (versionCheckOnly) {
  console.log('[start:verified] --version-check-only：node 版本对账完成，按要求不跑后续门禁。');
  process.exit(0);
}

runStep('① 构建 task-engine', npmBin, ['run', 'build:task-engine']);
runStep(
  '② dist stale 检查',
  process.execPath,
  [path.join(root, 'packages', 'task-engine', 'scripts', 'write-dist-manifest.mjs'), '--check']
);
// ③ python 自测门禁（task_1797440603134_10）：红 ⇒ 非零退出 ⇒ 绝不起服务。
//    报告落 <dataDir>/artifacts/release-acceptance/python-selftests-<时间戳>.md（可读明细；
//    task_1797502190252_3：dataDir = STRATIX_DATA_DIR，未设或不可写回退 os.tmpdir()，不落仓库树）。
runStep(
  '③ python 自测',
  process.execPath,
  [path.join(root, 'scripts', 'check-python-selftests.mjs')],
  'python 自测红，不得起服务，不得发版，中止。'
);
// ④ 网关 dist 新鲜度门（task_1797577352866_6 判定口径 / task_1797600251329_24 失败处置）：
//    stale ⇒ 自动 npm run build:backend 重编一次并复检，仍 stale 才拒启；连续 3 次 stale
//    拒启后熔断不再自动重编（防 transient 单元重启循环反复 build）。门④/门⑤/门⑥ 排在
//    --gates-only 出口之前，于是「只跑门禁」的演练与真启动看到的是同一批判定。
runGatewayFreshnessGate({ selfHeal: !gatesOnly });
// ⑤ node_modules/@stratix 软链族门（task_1797577352866_6）：缺软链 ⇒ 拒启，
//    报错逐条给出 ln -sfn 修法（相对链接优先）。
runGate(
  '⑤ @stratix 软链族',
  {
    label: 'node_modules/@stratix/<短名>（必需集合从 packages 下各包 package.json 的 name 推导）',
    run: checkScopeLinks,
  },
  'node_modules/@stratix 软链族不全，不得起服务；按上面逐条 ln -sfn 修法补齐后再启动，中止。'
);

// ⑥ src 树产物守卫（task_1797602999508_1）：src 树混入 *.js / *.d.ts 构建产物 ⇒ 拒启。
//    排在门⑤之后、spawn 之前；判定逻辑与豁免清单都在守卫脚本里，这里照 runGate 模式接线。
runGate(
  '⑥ src 树产物守卫',
  {
    label: 'node scripts/check-no-src-artifacts.mjs（扫 packages/*/src 与 src 下的 *.js / *.d.ts）',
    run: () => {
      const result = spawnSync(
        process.execPath,
        [path.join(root, 'scripts', 'check-no-src-artifacts.mjs')],
        { cwd: root, encoding: 'utf8' }
      );
      if (result.status !== 0 || result.error) {
        // 守卫自身的 stderr（逐条点名的产物清单）必须透传 —— 管道捕获不转发就没人看得见。
        if (result.stderr) process.stderr.write(result.stderr);
        const reason = result.error
          ? `守卫脚本无法执行：${result.error.message}`
          : `守卫红（exit=${result.status}），产物逐条见上方 [check-no-src-artifacts] 输出`;
        return {
          ok: false,
          reason,
          fixes: [
            '按 [check-no-src-artifacts] 逐条点名的产物清掉（先查 tsc outDir 是否误指 src 树），例如 git clean -f packages/contracts/src',
          ],
        };
      }
      return {
        ok: true,
        detail: (result.stdout ?? '').trim().split('\n')[0] || 'src 树无 *.js / *.d.ts 产物混入',
      };
    },
  },
  'src 树混入构建产物（rollup 会先命中陈旧 *.js ⇒ 构建红、WEB 面静默沿用旧 dist），不得起服务，中止。'
);

// 起服务前防漂移（task_1798329199353_1）：不是门 —— 警告后照常起服务，取不到 origin ⇒ fail-open。
warnIfCheckoutDrift();

console.log(
  '[start:verified] node 版本对账 + 构建指纹核实 + python 自测 + 网关 dist 新鲜度 + @stratix 软链族 + src 树产物守卫通过，启动 gateway…'
);
// `--gates-only`：只跑门禁不起服务（发版前自检 / 取证演练用）。它**不能让红变绿** ——
// 七道门照样跑、照样非零退出，只是跑完不 spawn 服务（门④ 在此模式下也只判不自愈）。
const passThrough = argv.filter((arg) => arg !== '--gates-only');
if (gatesOnly) {
  console.log('[start:verified] --gates-only：门禁全绿，按要求不起服务。');
  process.exit(0);
}
// gateway dist 入口（task_1797549487579_12 去壳）：node 直跑编译产物，进程树里
// 不再有 tsx loader 与 esbuild service 常驻。
const gatewayDistEntry = path.join(root, 'dist', 'stratix-gateway', 'index.js');
const entryReady = existsSync(gatewayDistEntry);
if (!entryReady) {
  console.error(
    `[start:verified] gateway dist 入口缺失（${gatewayDistEntry}）：` +
      'task-engine 的指纹门只对账 task-engine 自己的 dist，gateway 的 dist 缺入口不归它管；' +
      '先 npm run build:backend 生成 dist 再启动，中止。'
  );
  process.exit(1);
}
console.log(`[start:verified] gateway dist 入口在位：${gatewayDistEntry}`);
const child = spawn(process.execPath, [gatewayDistEntry, ...passThrough], {
  cwd: root,
  stdio: 'inherit',
  env: process.env,
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    child.kill(signal);
  });
}
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0));
});
