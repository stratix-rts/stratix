#!/usr/bin/env node
/**
 * task_238：发布启动器 —— 自动驾驶切换 master 后用它替代裸 tsx 启动。
 *
 * 事故（4c093207 发布）：checkout 切新 commit 后直接 tsx，`@stratix/task-engine`
 * 的 exports 指向 dist，dist 还是旧构建 → 「health 新 commit + 运行包旧代码」。
 * 本启动器把构建与 stale 检查硬编码进启动序列，任一步失败即非零退出、绝不起服务：
 *
 *   ① npm run build:task-engine   构建 workspace 包（含写 dist 指纹清单）
 *   ② write-dist-manifest --check 对 freshly 构建的 dist 再核对一次（防构建链漂移：
 *      清单缺失 / 指纹不一致 / 不可读都算失败）
 *   ③ node scripts/check-python-selftests.mjs   python 派单自测（task_1797440603134_10）：
 *      scripts/tests/*.py 与 scripts/__tests__/*.py 全套件跑（直跑 + `python3 -m unittest`
 *      模块两种形态），任一红 ⇒ 非零退出 ⇒ **不起服务**（红自测不得发版）
 *   ④ 网关 dist 新鲜度门（task_1797577352866_6）：src/stratix-gateway 比 dist/stratix-gateway
 *      新 ⇒ stale ⇒ 拒启（**不自带重编**，取舍见下）
 *   ⑤ node_modules/@stratix 软链族门（task_1797577352866_6）：packages 下各包 package.json 里
 *      name 以 @stratix/ 开头的包，必须在 node_modules/@stratix/ 下有对应软链/目录
 *   ⓪ node 版本对账（task_1797593206731_1）：运行时 process.version 必须满足根 package.json
 *      的 engines.node 范围，不符即拒启（exit 1）；符合则留痕
 *      `[start:verified] node 版本对账： vX.Y.Z ✓ engines`。它排在所有构建/门禁之前 ——
 *      版本不对时构建链与后续门的绿不可信（实证：fs.rmSync 软链语义在 23 与 24 上不同，
 *      同一验证套件 24 全绿、23 红），先灭掉「验证结论依赖运行 node 大版本」这类漂移。
 *   ⑥ spawn node dist/stratix-gateway/index.js（stdio / 环境变量 / 信号透传，argv 原样续接）
 *
 * 六道门总序：⓪ node 版本对账 → ① 构建 → ② 指纹 → ③ python 自测 → ④ dist 新鲜度 →
 * ⑤ 软链族 → ⑥ spawn。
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
 *     门②的指纹只管 @stratix/task-engine 自己的 dist，管不到网关 dist。
 *   · 部署检出的新 dist 首启要求 node_modules/@stratix 软链族在位，缺失时启动只报
 *     「模块找不到」，没有明确提示 ⇒ 门⑤把它变成一条可读的门。
 *
 * 门④为什么是「拒启」而不是「自动重编」：
 *   ① 自动重编会把**构建失败混进启动路径** —— tsc 报错会以「启动失败」的面貌出现，排障时
 *      要先分辨是构建炸了还是服务炸了。本启动器的既有哲学是「任一门失败即拒启」；门④自带
 *      重编就变成「检查者兼修复者」，红绿都由它自己说了算，这条语义被破坏。
 *   ② build:backend 会连 task-engine 一起重跑，与门①/门②的产物语义交叉，失败归因变浑。
 *   ③ 重编会永久抹掉「检出里的 dist 是谁构建的」这个线索，而部署事故要的恰恰是留证据。
 *   所以门④只判 stale 并给修法（npm run build:backend），重编交给人/发版脚本。
 *
 * 门④的对账范围取舍：
 *   · 范围取 src/stratix-gateway 子树 ↔ dist/stratix-gateway 子树（一一对应的那一对），
 *     **不是**根 tsconfig 编译全集（src/**）。根 tsconfig 还编译 src/app、src/core 等子树，
 *     它们对应 dist/app、dist/core 等**其它**目录；把它们拉进来会把非网关改动的 stale
 *     误判成「网关 dist 旧」⇒ 误拒启，而网关 dist 的新鲜度与那些子树互不相干。
 *   · 扫描口径按根 tsconfig.json 的 include（src 递归全树）+ exclude（*.test.ts / *.spec.ts）：
 *     测试文件被 tsconfig exclude 明确排掉、不参与 tsc 产物，计入只会造成无谓的 stale。
 *   · 已知保守项：src/stratix-gateway 下的 README.md / .env.example 之类非 TS 文件也参与对账
 *     （它们不喂 tsc 产物）—— 只改这类文件可能触发一次「重编」提示，重编后即自愈。
 *   · 已知局限：mtime 口径只能抓「源码比 dist 新」；抓不到「dist 由更老源码构建但 mtime 更晚」
 *     （如 dist 是从别处拷来的）。内容级口径是门②那套指纹（目前只覆盖 @stratix/task-engine）。
 *
 * 门⑤的已知局限：只校验 node_modules/@stratix/<短名> **存在**（软链或目录；坏软链算缺失），
 *   不校验软链目标是否指向当前检出的 packages/（部署检出里可能出现指向别处的绝对软链）。
 *
 * 零 npm 依赖（node: 内置模块 + 仓库现有命令）。其余包如何纳入指纹门禁由
 * docs/POST-RELEASE-VERIFICATION.md 说明；python 自测门禁同文档「python 自测门禁」一节。
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

/**
 * 判 process.version（如 v23.11.1）是否满足 engines 范围表达式（如 ">=23.11.0 <24"）。
 * 零依赖实现：只支持 and 连接的比较子（>= > = == != <= <），不支持 OR / 通配 ——
 * 当前 engines 全仓就一条表达式，够用；将来要 OR 再换 semver 库（不为过关先引依赖）。
 * 先按非数字切主前缀，段数不齐右侧补 0（1.2 == 1.2.0），逐段数值比较。
 */
function versionSatisfies(version, range) {
  /** 'v23.11.1' → [23,11,1]；含非数字段（无法解析）返回 null —— 宁拒启不放过。 */
  const toParts = (text) => {
    const parts = String(text).trim().replace(/^v/, '').split('.').map(Number);
    return parts.length > 0 && parts.every((n) => Number.isFinite(n)) ? parts : null;
  };
  const actual = toParts(version);
  if (!actual) return false;
  // npm engines 口径：多个比较子用空格（或 and）连接，语义都是 AND —— 必须都满足。
  const clauses = String(range).split(/\s+and\s+|\s+/i).filter(Boolean);
  return clauses.every((clause) => {
    const match = /^(>=|<=|==|!=|=|>|<)\s*(.+)$/.exec(clause);
    if (!match) return false; // 认不出的子句按不满足处理（宁拒启不放过）
    const expected = toParts(match[2]);
    if (!expected) return false;
    const rank = (() => {
      const width = Math.max(actual.length, expected.length, 3);
      for (let i = 0; i < width; i += 1) {
        const a = actual[i] ?? 0;
        const b = expected[i] ?? 0;
        if (a !== b) return a > b ? 1 : -1;
      }
      return 0;
    })();
    switch (match[1]) {
      case '>=': return rank >= 0;
      case '<=': return rank <= 0;
      case '>': return rank > 0;
      case '<': return rank < 0;
      case '=':
      case '==': return rank === 0;
      case '!=': return rank !== 0;
      default: return false;
    }
  });
}

/** 读根 package.json 的 engines.node；读不动/没写时不硬猜，返回 null（门⓪按「无法对账」拒启）。 */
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
      fixes: ['在 package.json 写 engines，例如 {"node": ">=23.11.0 <24", "npm": ">=10.9.0 <11"}'],
    };
  }
  const actual = process.version;
  if (!versionSatisfies(actual, range)) {
    return {
      ok: false,
      reason: `运行时 node ${actual} 不满足 engines.node = "${range}"`,
      fixes: [
        `mise exec node@23.11.1 -- npm run start:verified（仓库钉定 node 23.11.x，.nvmrc / .mise.toml 同口径）`,
        '确认服务单元 / restart 脚本的 NODE_BIN 指向 node 23.11.1（仓库外，改那里，不改本仓）',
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
 * excludeTestFiles 口径同根 tsconfig.json 的 exclude（*.test.ts / *.spec.ts）。
 */
function scanTree(dir, { excludeTestFiles = false } = {}) {
  let latest = 0;
  let latestFile = null;
  let count = 0;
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
 * 门④判定：网关 dist 新鲜度（stale ⇒ 拒启，**不自带重编**）。
 * src/stratix-gateway 树最新 mtime > dist/stratix-gateway 树最新 mtime ⇒ stale。
 */
function checkGatewayDistFreshness() {
  if (!existsSync(GATEWAY_DIST_DIR)) {
    return {
      ok: false,
      reason: `网关 dist 目录缺失（${GATEWAY_DIST_DIR}）：dist 不进 git，新检出/未构建的检出没有它`,
    };
  }
  const src = scanTree(GATEWAY_SRC_DIR, { excludeTestFiles: true });
  const dist = scanTree(GATEWAY_DIST_DIR);
  if (src.count === 0) {
    return {
      ok: true,
      detail: `无可比对源码（${path.relative(root, GATEWAY_SRC_DIR)}），跳过新鲜度对账`,
    };
  }
  if (dist.count === 0) {
    return { ok: false, reason: `网关 dist 目录为空（${GATEWAY_DIST_DIR}）` };
  }
  if (src.latest > dist.latest) {
    return {
      ok: false,
      reason:
        `源码比 dist 新（src 最新：${path.relative(root, src.latestFile)} @${stampOf(src.latest)}；` +
        `dist 最新：${path.relative(root, dist.latestFile)} @${stampOf(dist.latest)}）`,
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
    if (typeof name !== 'string' || !name.startsWith('@stratix/')) continue;
    required.push({ name, shortName: name.slice('@stratix/'.length), packageDir: dirent.name });
  }
  required.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return required;
}

function checkScopeLinks() {
  const required = requiredScopePackages();
  if (required.length === 0) {
    return { ok: true, detail: 'packages 下没有 @stratix/ 前缀的包，软链族检查无事可做' };
  }
  const scopeDir = path.join(root, 'node_modules', '@stratix');
  const missing = required.filter((pkg) => !existsSync(path.join(scopeDir, pkg.shortName)));
  if (missing.length > 0) {
    return {
      ok: false,
      reason: `缺少 ${missing.length} 个 @stratix 软链：${missing.map((pkg) => pkg.name).join('、')}`,
      fixes: missing.map(
        (pkg) =>
          `ln -sfn ../../packages/${pkg.packageDir} node_modules/@stratix/${pkg.shortName}` +
          `（${pkg.name} → packages/${pkg.packageDir}；相对链接优先，勿指向检出外的绝对路径）`
      ),
    };
  }
  return {
    ok: true,
    detail: `${required.length} 个 @stratix 软链在位：${required.map((pkg) => pkg.name).join('、')}`,
  };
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
// ④ 网关 dist 新鲜度门（task_1797577352866_6）：stale ⇒ 拒启，**不自带重编**
//    （取舍见头注释：构建失败不许混进启动路径）。门④/门⑤ 排在 --gates-only 之前，
//    于是「只跑门禁」的演练与真启动看到的是同一批判定。
runGate(
  '④ 网关 dist 新鲜度',
  {
    label: 'src/stratix-gateway ↔ dist/stratix-gateway（mtime 对账，排除 *.test.ts 与 *.spec.ts）',
    run: checkGatewayDistFreshness,
  },
  '网关 dist 比源码旧（或缺失），不得起服务；先 npm run build:backend 重编网关 dist 再启动，中止。'
);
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

console.log(
  '[start:verified] node 版本对账 + 构建指纹核实 + python 自测 + 网关 dist 新鲜度 + @stratix 软链族通过，启动 gateway…'
);
// `--gates-only`：只跑门禁不起服务（发版前自检 / 取证演练用）。它**不能让红变绿** ——
// 六道门照样跑、照样非零退出，只是跑完不 spawn 服务。
const gatesOnly = argv.includes('--gates-only');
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
