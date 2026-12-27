#!/usr/bin/env node
/**
 * 文件职责：server 构建面隔离（G1）的**清单生成 / 漂移门禁 / 产物面复算**三合一脚本。
 *
 * 背景（拆仓 M2 缺口 G1）：
 *   `tsconfig.build-backend.json` 继承根 `tsconfig.json` 的 `include`（整棵 src 树），
 *   ⇒ `npm run build:backend` 编译**整棵 src/**（含 src/hud、src/world、src/electron）
 *   ⇒ 产物 dist/ 拖着桌面面与游戏面 ⇒ npm 包 dist/ 因此体积偏大（_87 基线：装完 362MB）。
 *   本脚本把「server 构建面」定义成**可复算的排除面**，并让排除面与
 *   `scripts/repo-split/manifest.json` 的归属**同源**（防再次漂移）。
 *
 * 面定义（唯一事实源 = manifest 归属）：
 *   排除面 = ① manifest 判为 `stratix-world` 归属的文件（618 个）
 *          + ② 「面树」内的**全部**文件（含 2 个 contracts 归属的下沉 shim）——
 *            面树 = src/hud、src/world、src/electron、src/app/{main,dev,demo,fx}、
 *            src/app/services/{remote-store,session-history}
 *            （口径同 pack-server.mjs 的 WORLD_TREE_PREFIXES，外加 manifest 的整目录规则 W4/W5）
 *   面树清单是**声明的策略**，每次运行都对 manifest 校验：
 *     - 面树内出现 server 归属文件 ⇒ 越界排除（会把服务端文件踢出构建面）⇒ 报错；
 *     - 面树内出现 manifest 未收录的盘面文件 ⇒ 归属未知 ⇒ 保守起见报错（要求先补 manifest）。
 *
 * 三个子命令：
 *   --gen     生成/更新 `tsconfig.build-backend.json` 的 exclude 标记区块（逐字节稳定，可重复跑）
 *   --check   漂移门禁：只校验不改文件（区块内容 == manifest 派生值；roots 无面文件、无越界排除）
 *   --prune   构建后剪枝：把 dist/ 里「面文件」中**运行期不需要**的那些删掉
 *             （留存判据 = **server 入口闭包** ∪ 允许清单点名的模块族 ⇒ 运行期零风险）
 *             ★ R2（mission_1797726637901_8）：剪枝**迭代到不动点** —— 每趟重算 require 边再剪本趟孤儿，
 *               直到某趟零删除；单趟剪枝会漏掉「被剪模块所依赖的其它面产物」（面→面边保活），
 *               须等下一趟才成孤儿 ⇒ 陈旧 dist 上单命令不收敛、verify 报 world 残留 ⇒ exit 非 0。
 *   --verify  产物面复算：全 dist 面扫描 + 入口闭包复算，断言 0 命中（world=0 口径同 mission_78）
 *
 * ★ R6（task_1798047484380_9）：**「运行期必需」判据收窄 + world 显式允许清单**。
 *   事故：build 链末步 `--prune --verify` 恒红 —— 186 个 world 归属产物被判「运行期必需」剪不动。
 *   根因：旧留存判据是「**dist 全局 require 图**」（根 = dist 里每个 .js）⇒ 一个**测试辅助产物**
 *     （dist/app/__tests__/helpers/creation-assembly.js —— tsconfig.build-backend.json 的 exclude
 *      只排 *.test.ts / *.spec.ts，没排 __tests__ 目录 ⇒ 辅助件进了产物面）require 了 world 件
 *     ⇒ world 件被「面→面边」连环保活 ⇒ 剪不动 ⇒ world=0 断言不可达。
 *   修法（口径，不是绕过）：
 *     ① 留存判据 = **server 入口闭包**（dist/stratix-gateway/index.js 的静态 require 闭包，
 *        与 pack-server.mjs 的打包闭包同源）∪ 允许清单点名的模块族；
 *        ⇒ 测试辅助件不再是保活根 ⇒ world 件可剪 ⇒ world=0 重新可达；
 *     ② **闭包必需的 world 件必须逐条点名**（scripts/repo-split/backend-face-world-allowlist.json）：
 *        清单缺失/损坏 ⇒ 零豁免；闭包里的 world 件未点名 ⇒ verify 判红（防漂移不弱化）。
 *   残留（已知、已评估）：测试辅助产物 dist/app/__tests__/helpers/creation-assembly.js 里
 *     指向 world 件的 7 条 require 变悬空 —— 该辅助件不在 gateway 入口闭包（运行期死代码）、
 *     且被 npm files 白名单排除（files 里的「排除 dist 下 __tests__ 目录」一条）⇒ 不影响发布包与运行期；
 *     根治是 tsconfig.build-backend.json 补排 __tests__ 目录（不在本单写范围）。
 *
 * ★ R3（mission_1797736736583_10）：**孤儿 map（\*.map）收口**。
 *   事故：发版重启切 sha 后，dist 里留着上一时代的孤儿源映射（\*.d.ts.map / \*.js.map，
 *   宿主产物早已被剪掉）。旧口径下 verify 的 classify 把「不认识的路径」按面树前缀兜底判成
 *   stratix-world ⇒「产物面仍有 world 归属文件 246 个」误红 ⇒ 重启脚本快速失败、服务起不来。
 *   本次修两处（口径都在本脚本内，剪枝核心 face-prune.mjs 不动）：
 *     ① classify 对 \*.map 按「去 .map 后缀的产物归属」判（x.d.ts.map → x.d.ts → x.ts），
 *        **不再走面树兜底**（兜底只对真实产物路径生效）；
 *     ② 剪枝把 \*.map 与**宿主产物同生命周期**处理：宿主被剪 ⇒ 同名/对应 .map 同剪；
 *        宿主缺失（孤儿 map）⇒ 直接剪（按「对应产物缺失」判定）。
 *
 * ★ R4（mission_1797729320629_36）：**unknown-src 真陈旧残留 fail-loud 是特性（评审结论 A）**。
 *   dist 里出现「src 已从仓内删除」的产物（classify → src 不在 manifest ⇒ unknown-src）时：
 *   classify 走面树位置兜底判成 stratix-world ⇒ verify 红且带精确清单；但剪枝候选判据
 *   isFaceCandidate 只认 manifest 面归属（faceSet）⇒ unknown-src 永远 0 剪。
 *   这是**保守语义的刻意设计**（manifest 面归属 = 可复算闭集；「manifest 之外不自动动」；
 *   unknown 还可能是盘面漂移/衍生产物，opt-in 自动删不可逆）：不新增 --prune-unknown 剪枝面，
 *   verify 报错文案里给「已知不可自动剪 ⇒ 按清单人工删」指引。
 *   评审全文 + runbook + 重评触发条件：
 *   docs/design/dist-prune-unknown-src-semantics.md
 *
 * ★ R7（task_1798342079287_3）：**「manifest 未收录的 world 新产物」补再生命令与成因判断（指引面）**。
 *   事故（2026-12-27 起服实录）：world 仓 12-26 新件（src/hud/components/replay/now-card.*）合并后
 *   manifest 停在 12-22 口径，build:backend 编译零错，但链尾 --verify 对 dist 新发射的 world 产物
 *   fail-loud；报错只说「人工删除后重跑」与「补 manifest 重跑」，没给「怎么补」的一键命令与成因判断
 *   ⇒ start:verified 拒起约 25 分钟，父会话手工再生 manifest（2112→2361）才恢复。
 *   修法（只动指引面，门禁不弱化）：unknown-src 分支在 R4 文案之外**追加一行**——
 *   再生命令全文（manifest.json 本体只许生成器再生，不许手改）+ 成因判断
 *   （dist 有而 manifest 无 ⇒ 先按盘面前进处理：再生后重跑构建；再生后仍命中才是真陈旧 ⇒ 走 runbook）。
 *
 * 用法：
 *   node scripts/repo-split/backend-face.mjs --gen
 *   node scripts/repo-split/backend-face.mjs --check
 *   node scripts/repo-split/backend-face.mjs --prune --verify
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MAX_PRUNE_PASSES,
  describeNonConvergence,
  moduleStem,
  pruneToFixpoint,
  resolveRelativeRequire,
  scanRequireSpecs,
  stripComments,
} from './face-prune.mjs';
import {
  buildMaterializedTargetMap,
  buildWorldAllowlistMap,
  classifyUnknownFiles,
  worldArtifactStem,
} from '../lib/backend-face-classify.ts';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'scripts/repo-split/manifest.json');
/** dev-fallback 物化清单（sync-dev-fallback.mjs 维护；分型豁免的对账事实源）。 */
const DEV_FALLBACK_MANIFEST_PATH = path.join(ROOT, 'scripts/repo-split/dev-fallback-manifest.json');
/**
 * world 归属件的**显式允许清单**（逐条点名；仓内相对路径）。
 * why 独立成文件而不是脚本内常量：允许清单是「人做的决策」⇒ 必须可 diff、可评审、可追责；
 *   清单缺失 / 损坏 ⇒ 零豁免（判死口径不放宽）。
 */
const WORLD_ALLOWLIST_PATH = path.join(ROOT, 'scripts/repo-split/backend-face-world-allowlist.json');
const WORLD_ALLOWLIST_REL = 'scripts/repo-split/backend-face-world-allowlist.json';
const TSCONFIG_PATH = path.join(ROOT, 'tsconfig.build-backend.json');
const ROOT_TSCONFIG_PATH = path.join(ROOT, 'tsconfig.json');
const SRC_DIR = path.join(ROOT, 'src');
const DIST_DIR = path.join(ROOT, 'dist');

const require = createRequire(import.meta.url);
const ts = require('typescript');

/** 面树（声明的策略；每次运行对 manifest 校验）。口径同 pack-server.mjs 的 WORLD_TREE_PREFIXES。 */
const FACE_TREES = [
  'src/hud/',
  'src/world/',
  'src/electron/',
  'src/app/main/',
  'src/app/dev/',
  'src/app/demo/',
  'src/app/fx/',
  'src/app/services/remote-store/',
  'src/app/services/session-history/',
];

/** 根配置（tsconfig.json）已经排除的形态 —— 不重复列进本脚本生成的区块。 */
const INHERITED_EXCLUDE = ['**/*.test.ts', '**/*.spec.ts'];

/** 排除区块的标记（生成区可被反复重写，区块外的注释原样保留）。 */
const MARK_BEGIN = '// >>> repo-split build face (generated) >>>';
const MARK_END = '// <<< repo-split build face (generated) <<<';

/** 入口（server 侧运行期入口）—— 闭包复算的根。 */
const SERVER_ENTRY = 'dist/stratix-gateway/index.js';

const toPosix = (p) => p.split(path.sep).join('/');
const relPath = (abs) => toPosix(path.relative(ROOT, abs));

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/* ------------------------------------------------------------------ *
 * 1. 排除面派生（manifest 归属 = 唯一事实源）
 * ------------------------------------------------------------------ */

/** 递归收集 src/ 下全部普通文件（跳过符号链接，与 gen-manifest.mjs 同口径）。 */
function collectSrcFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) collectSrcFiles(abs, acc);
    else if (entry.isFile()) acc.push(relPath(abs));
  }
  return acc;
}

/**
 * 排除面 = manifest 判 world 归属的文件 ∪ 面树内的全部文件。
 * 返回 Map<src 相对路径, 命中理由>。
 */
function deriveFaceSet(manifest) {
  const face = new Map();
  for (const file of manifest.files) {
    const inTree = FACE_TREES.some((prefix) => file.path.startsWith(prefix));
    if (file.ownership === 'stratix-world') face.set(file.path, 'world-ownership');
    else if (inTree) face.set(file.path, 'face-tree');
  }
  return face;
}

/**
 * 面树声明的自校验（防越界排除 / 防归属未知）。
 * 返回问题清单（空 = 通过）。
 */
function validateFaceTrees(manifest, faceSet, materializedTargets, cacheCandidates) {
  const problems = [];
  const manifestPaths = new Set(manifest.files.map((f) => f.path));
  const diskFiles = collectSrcFiles(SRC_DIR);
  const onDisk = new Set(diskFiles);

  // 面树内「manifest 未收录」的候选未知文件，先过分型（★ R5 · mission_1798002913055_2）：
  //   2026-12-23 拒启事故 —— sync-dev-fallback 物化的 planet-bundle 副本（gitignored 未跟踪）
  //   落在面树内但 manifest 不收录 ⇒ 旧口径把合法物化副本当归属未知判死 ⇒ build:backend 拒启网关。
  //   分型口径唯一出处：scripts/lib/backend-face-classify.ts（物化清单对账命中 ⇒ 豁免，其余 ⇒ 判死）。
  const candidatesByTree = new Map(
    FACE_TREES.map((tree) => [
      tree,
      diskFiles.filter((p) => p.startsWith(tree) && !manifestPaths.has(p)),
    ]),
  );
  const classification = classifyUnknownFiles({
    candidatePaths: [...candidatesByTree.values()].flat().concat(cacheCandidates),
    manifestPaths,
    materializedTargets,
  });
  const driftSet = new Set(classification.unknownDrift);

  for (const tree of FACE_TREES) {
    const serverInside = manifest.files.filter(
      (f) => f.path.startsWith(tree) && f.ownership === 'server',
    );
    for (const f of serverInside) {
      problems.push(`面树 ${tree} 内有 server 归属文件 ${f.path} ⇒ 排除它会越界踢出服务端文件`);
    }
    // unknownDrift 维持现行判死；报错文案带类型标注〔源码漂移/未收录〕+ 双清单补录指引。
    for (const p of candidatesByTree.get(tree).filter((cand) => driftSet.has(cand))) {
      problems.push(
        `面树 ${tree} 内的 ${p} 不在 manifest 里 ⇒ 归属未知〔源码漂移/未收录〕` +
          `（先补 manifest 再生成排除面；若属 dev-fallback 物化副本，先补 dev-fallback-manifest 登记）`,
      );
    }
    const worldInside = manifest.files.filter(
      (f) => f.path.startsWith(tree) && f.ownership === 'stratix-world',
    );
    if (worldInside.length === 0) {
      problems.push(`面树 ${tree} 内已无 world 归属文件 ⇒ 面树声明陈旧（请复核是否该删这条声明）`);
    }
  }

  // 排除面必须覆盖 manifest 里全部 world 归属文件
  const uncovered = manifest.files
    .filter((f) => f.ownership === 'stratix-world' && !faceSet.has(f.path))
    .map((f) => f.path);
  for (const p of uncovered) problems.push(`world 归属文件 ${p} 未进排除面`);

  // manifest 外的盘面文件（漂移）：按 server 处理（gen-manifest 的缺省归属）⇒ 只记账不报错
  //   why 不报错：HUD 面天天有新文件落进 src/hud/，那是正常演进，不是「排除面写错」。
  //   面树内的漂移文件按**位置**归面（树内即面文件），树外的漂移文件按 server 处理。
  const drifted = diskFiles.filter((p) => !manifestPaths.has(p));
  const driftedInTree = drifted.filter((p) => FACE_TREES.some((prefix) => p.startsWith(prefix)));
  const driftedOutside = drifted.filter((p) => !FACE_TREES.some((prefix) => p.startsWith(prefix)));
  return {
    problems,
    drifted,
    driftedInTree,
    driftedOutside,
    onDisk,
    /** 物化副本豁免清单（对账命中，必须可审计呈现，不许静默跳过）。 */
    exemptedMaterialized: classification.materializedCopies,
  };
}

/**
 * 生成 exclude 清单：
 *   - 面树模式（覆盖整棵树）
 *   - 面树之外、且根配置还没排除的 world 归属文件（逐条列路径）
 * 根配置已排除的形态（*.test.ts / *.spec.ts）不重复列。
 */
function computeExcludeList(manifest, faceSet) {
  const inheritedRoots = parseConfigRoots(ROOT_TSCONFIG_PATH);
  const explicit = [];
  for (const file of manifest.files) {
    if (file.ownership !== 'stratix-world') continue;
    if (FACE_TREES.some((prefix) => file.path.startsWith(prefix))) continue;
    if (!inheritedRoots.has(file.path)) continue; // 已被根配置的 exclude 形态排除
    explicit.push(file.path);
  }
  explicit.sort();
  return [...FACE_TREES.map((prefix) => `${prefix}**`), ...explicit];
}

/** 用 TypeScript 自己的解析器取某配置文件的 root 文件集合（include∩¬exclude）。 */
function parseConfigRoots(configPath) {
  const raw = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(
    raw.config,
    ts.sys,
    path.dirname(configPath),
    undefined,
    configPath,
  );
  return new Set(parsed.fileNames.map((f) => relPath(f)));
}

/* ------------------------------------------------------------------ *
 * 2. tsconfig.build-backend.json 的 exclude 区块
 * ------------------------------------------------------------------ */

/** 生成区块的文本（逐字节稳定）。 */
function renderBlock(excludeList) {
  const lines = excludeList.map((entry) => `    ${JSON.stringify(entry)},`);
  return [`    ${MARK_BEGIN}`, ...lines, `    ${MARK_END}`].join('\n');
}

/** 从 tsconfig 文本里取出当前生成区块的内容（缺失 → null）。 */
function readBlock(text) {
  const begin = text.indexOf(MARK_BEGIN);
  const end = text.indexOf(MARK_END);
  if (begin < 0 || end < 0 || end < begin) return null;
  return text
    .slice(begin + MARK_BEGIN.length, end)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//'))
    .map((line) => JSON.parse(line.replace(/,$/, '')));
}

/** 把 exclude 区块写进 tsconfig（保留区块外的一切：注释、paths、既有 exclude 形态）。 */
function writeBlock(text, block) {
  const begin = text.indexOf(MARK_BEGIN);
  const end = text.indexOf(MARK_END);
  const next =
    begin >= 0 && end >= 0
      ? text.slice(0, begin) + block + text.slice(end + MARK_END.length)
      : appendBlock(text, block);
  fs.writeFileSync(TSCONFIG_PATH, next);
}

/** 首次生成：在根对象闭合前插入 exclude 数组（手写部分 + 生成区块）。 */
function appendBlock(text, block) {
  const trimmed = text.trimEnd();
  if (!trimmed.endsWith('}')) throw new Error('tsconfig.build-backend.json 形状异常（末尾不是 }）');
  const head = trimmed.slice(0, trimmed.lastIndexOf('}')).trimEnd();
  const headWithComma = head.endsWith(',') ? head : `${head},`;
  const manual = [
    '  "exclude": [',
    '    "node_modules",',
    '    "dist",',
    '    "**/*.test.ts",',
    '    "**/*.spec.ts",',
  ].join('\n');
  return `${headWithComma}\n${manual}\n${block}\n  ]\n}\n`;
}

/* ------------------------------------------------------------------ *
 * 3. 产物面复算（dist/ 口径，同 pack-server.mjs 的 classify 口径）
 * ------------------------------------------------------------------ */

const manifest = readJson(MANIFEST_PATH);
const ownership = new Map(manifest.files.map((f) => [f.path, f.ownership]));
const faceSet = deriveFaceSet(manifest);
/**
 * dev-fallback 物化目标路径映射（分型豁免的对账输入）。
 * 清单缺失/损坏 ⇒ 空映射 ⇒ 无豁免 ⇒ 判死口径不放宽（宁可误红不漏放）。
 */
const devFallbackManifest = fs.existsSync(DEV_FALLBACK_MANIFEST_PATH)
  ? readJson(DEV_FALLBACK_MANIFEST_PATH)
  : null;
const materializedTargets = devFallbackManifest
  ? buildMaterializedTargetMap(devFallbackManifest)
  : new Map();
/**
 * 缓存镜像布局的分型候选补集（@since task_1798265281839_67）。
 * 副本进 .dev-fallback/ 缓存、主仓面树只留目录软链 ⇒ collectSrcFiles 跳过软链后
 * 「树内发现」的物化候选恒空，豁免审计行（物化副本 N 处已分型豁免）随之消失
 * ⇒ isolate-replay face-gate 绿路径断言落空。补法：从**物化清单**（cacheRoot 在它身上，
 *   不在归属台账上）取面树内路径、扣掉归属台账已收录的（那些不进分型器 —— 防御分支会
 *   按漂移判死）、且副本在缓存**真实在盘**（跟着缓存路径 stat）的，并入候选池喂同一台
 *   分型器 —— 判死口径不变（分型器唯一出处），只是候选面回到完整集；
 *   旧实体布局下缓存侧无副本 ⇒ 补集为空 ⇒ 行为与旧口径逐字一致。
 */
const cacheCandidates = devFallbackManifest
  ? devFallbackManifest.files
      .map((f) => f.path)
      .filter((p) => FACE_TREES.some((tree) => p.startsWith(tree)))
      .filter((p) => !manifest.files.some((f) => f.path === p))
      .filter((p) => {
        const cacheRootDir =
          typeof devFallbackManifest.cacheRoot === 'string' && devFallbackManifest.cacheRoot.length > 0
            ? devFallbackManifest.cacheRoot
            : '.dev-fallback';
        return fs.existsSync(path.join(ROOT, cacheRootDir, p));
      })
  : [];
/**
 * world 显式允许清单：模块主干名 → 理由（★ R6 · task_1798047484380_9）。
 * 清单缺失 / 损坏 ⇒ 空映射 ⇒ **零豁免**（闭包里的 world 件仍判红，防漂移不放宽）。
 */
const worldAllowlist = fs.existsSync(WORLD_ALLOWLIST_PATH)
  ? buildWorldAllowlistMap(readJson(WORLD_ALLOWLIST_PATH))
  : new Map();

/**
 * dist 相对路径 → 归属标签（manifest 命中优先；未收录的按面树位置兜底）。
 *
 * ★ \*.map 口径（R3 · mission_1797736736583_10 §2.2）：源映射是**宿主产物的附属产物**，
 *   归属必须跟着宿主走：x.d.ts.map → x.d.ts → x.ts、x.js.map → x.js → x.ts。
 *   why 不能走面树兜底：旧口径把 map **自身的路径**当源码路径（src/world/x.d.ts.map）
 *   ⇒ 落进面树前缀 ⇒ 判成 stratix-world ⇒ 陈旧孤儿 map 把 verify 打成红（发版闸误杀）。
 *   新口径：先还原宿主产物再走产物归属链；manifest 查不到 ⇒ 归属未知（unknown），
 *   **面树兜底只对真实产物路径生效**（map 不再兜底）。
 */
function classify(distRel) {
  const rel = distRel.replace(/^dist\//, '');
  const isMap = rel.endsWith('.map');
  const artifact = isMap ? rel.slice(0, -'.map'.length) : rel;
  const src = `src/${artifact.replace(/\.d\.ts$/, '.ts').replace(/\.js$/, '.ts')}`;
  const hit = ownership.get(src);
  if (hit) return { src, ownership: hit, manifestHit: true };
  if (isMap) return { src, ownership: 'unknown', manifestHit: false };
  const inFaceTree = FACE_TREES.some((prefix) => src.startsWith(prefix));
  return {
    src,
    ownership: inFaceTree ? 'stratix-world' : 'server',
    manifestHit: false,
  };
}

/** 遍历 dist/（跳过前端产物区、临时区、tsbuildinfo、electron 产物区）。 */
function listDistFiles(dir = DIST_DIR, acc = []) {
  if (!fs.existsSync(dir)) return acc;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    const rel = relPath(abs);
    if (entry.isDirectory()) {
      if (rel === 'dist/frontend' || rel === 'dist/electron' || rel === 'dist/.tsbuildinfo') continue;
      if (rel.startsWith('dist/_')) continue;
      listDistFiles(abs, acc);
    } else if (entry.isFile()) {
      acc.push(rel);
    }
  }
  return acc;
}

/**
 * 留存集 = **server 入口闭包** ∪ 允许清单点名的模块族 ∪「宿主模块在留存集」的 map 附属产物。
 * （require 扫描口径的**单一事实源**仍是 face-prune.mjs；本脚本只做接线。）
 *
 * ★ R6（task_1798047484380_9）：留存判据从「dist 全局 require 图」**收窄到「server 入口闭包」**。
 *   why（旧口径恒红的根因）：旧判据的根是「dist 里的每个 .js」⇒ 一个**测试辅助产物**
 *     （dist/app/__tests__/helpers/creation-assembly.js —— tsconfig.build-backend.json 的 exclude
 *      只排 *.test.ts / *.spec.ts，没排 __tests__ 目录 ⇒ 辅助件进了产物面）
 *     require 了 world 件 ⇒ 186 个 world 产物被判「运行期必需」⇒ 剪不动 ⇒ verify 恒红。
 *   收窄后：「运行期必需」= **gateway 入口真正跑得到的**（静态 require 闭包）
 *     ⇒ 测试辅助件不再是保活根 ⇒ world 件可剪 ⇒ world=0 断言重新可达。
 *   防漂移**不弱化**：闭包里的 world 件仍由 verify 判红，除非在允许清单里**逐条点名**
 *     （scripts/repo-split/backend-face-world-allowlist.json）—— 点名而非全局跳过。
 *
 * ★ R3 语义延续：返回的是**留存集合** —— 源映射与宿主产物**同生命周期**
 *   （宿主被剪 ⇒ 同名/对应 .map 同剪；宿主留着 ⇒ map 留着）；
 *   宿主缺失（孤儿 map）⇒ 不进留存集合 ⇒ 剪枝按孤儿处理（直接剪）。
 */
function computeRetainedSet(distFiles) {
  const fileSet = new Set(distFiles);
  const retained = new Set(computeEntryClosure(SERVER_ENTRY));
  // 允许清单点名的模块族（.js + .d.ts + 两个 .map）
  for (const stem of worldAllowlist.keys()) {
    for (const suffix of ['.js', '.d.ts', '.js.map', '.d.ts.map']) {
      const rel = `${stem}${suffix}`;
      if (fileSet.has(rel)) retained.add(rel);
    }
  }
  for (const rel of [...retained]) {
    if (!rel.endsWith('.js')) continue;
    const stem = rel.slice(0, -'.js'.length);
    for (const [host, map] of [
      [`${stem}.js`, `${stem}.js.map`],
      [`${stem}.d.ts`, `${stem}.d.ts.map`],
    ]) {
      if (fileSet.has(host) && fileSet.has(map)) retained.add(map);
    }
  }
  return retained;
}

/** 入口闭包（server 运行期入口 → 静态 require 闭包）。 */
function computeEntryClosure(entryRel) {
  const seen = new Set();
  const queue = [entryRel];
  while (queue.length > 0) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    if (!fs.existsSync(path.join(ROOT, rel))) continue;
    seen.add(rel);
    const code = stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    for (const spec of scanRequireSpecs(code)) {
      if (!spec.startsWith('.')) continue;
      const target = resolveRelativeRequire(ROOT, rel, spec);
      if (target && !seen.has(target)) queue.push(target);
    }
  }
  return seen;
}

/* ------------------------------------------------------------------ *
 * 4. 子命令
 * ------------------------------------------------------------------ */

const args = process.argv.slice(2);
const wants = (flag) => args.includes(flag);

const manifestPathInManifest = new Set(manifest.files.map((f) => f.path));
const validation = validateFaceTrees(manifest, faceSet, materializedTargets, cacheCandidates);

function reportValidation() {
  // ★ R5 豁免可审计行：物化副本逐条列出（不许静默跳过 —— 审计要能对回 dev-fallback-manifest）。
  if (validation.exemptedMaterialized.length > 0) {
    console.log(
      `物化副本 ${validation.exemptedMaterialized.length} 处已分型豁免` +
        `（dev-fallback-manifest 对账命中 ⇒ 合法物化副本，不判死）：`,
    );
    for (const p of validation.exemptedMaterialized) console.log(`  - ${p}`);
  }
  const driftNote =
    validation.drifted.length > 0
      ? `\n  注：manifest 未收录的盘面文件 ${validation.drifted.length} 个` +
        `（面树内 ${validation.driftedInTree.length} / 树外 ${validation.driftedOutside.length}）` +
        '⇒ 按 gen-manifest 缺省归属处理：树外按 server（不进排除面），树内按位置归面。'
      : '';
  if (validation.problems.length === 0) {
    if (driftNote) console.log(driftNote.trim());
    return true;
  }
  console.error('面定义校验失败：');
  for (const problem of validation.problems.slice(0, 40)) console.error(`  - ${problem}`);
  if (validation.problems.length > 40) {
    console.error(`  …（其余 ${validation.problems.length - 40} 项略）`);
  }
  return false;
}

/** --gen：把 manifest 派生的排除面写进 tsconfig 的标记区块。 */
function runGen() {
  if (!reportValidation()) process.exit(1);
  const excludeList = computeExcludeList(manifest, faceSet);
  const text = fs.readFileSync(TSCONFIG_PATH, 'utf8');
  writeBlock(text, renderBlock(excludeList));
  console.log(
    `排除面已写入 tsconfig.build-backend.json：面树 ${FACE_TREES.length} 条 + 逐条路径 ` +
      `${excludeList.length - FACE_TREES.length} 条（manifest world 归属 ${manifest.counts['stratix-world']} 个）`,
  );
}

/** --check：漂移门禁 —— 区块内容 == manifest 派生值；roots 无面文件；无越界排除。 */
function runCheck() {
  if (!reportValidation()) process.exit(1);
  const excludeList = computeExcludeList(manifest, faceSet);
  const text = fs.readFileSync(TSCONFIG_PATH, 'utf8');
  const current = readBlock(text);
  const problems = [];
  if (current === null) {
    problems.push('tsconfig.build-backend.json 里没有生成区块（跑 --gen 生成）');
  } else if (current.length !== excludeList.length || current.some((v, i) => v !== excludeList[i])) {
    problems.push(
      `排除区块与 manifest 派生值不一致（区块 ${current.length} 条 / 派生 ${excludeList.length} 条）：` +
        `\n      区块多出：${current.filter((v) => !excludeList.includes(v)).join(', ') || '（无）'}` +
        `\n      区块缺失：${excludeList.filter((v) => !current.includes(v)).join(', ') || '（无）'}`,
    );
  }

  // roots 口径：解析真实配置 ⇒ 面文件不得进 roots；服务端文件不得被踢出 roots
  const roots = parseConfigRoots(TSCONFIG_PATH);
  const inherited = parseConfigRoots(ROOT_TSCONFIG_PATH);
  const faceRoots = [...roots].filter((r) => faceSet.has(r));
  for (const r of faceRoots.slice(0, 20)) problems.push(`面文件仍进了构建 roots：${r}`);
  if (faceRoots.length > 20) problems.push(`…（面文件 roots 共 ${faceRoots.length} 条）`);
  // dropped 口径（★ R5）：物化副本豁免 —— 面树 glob（如 src/world/**）会把合法物化副本
  //   踢出构建 roots，那是排除面的正常作用，不是「服务端文件被踢」；
  //   不豁免 ⇒ 主检出只要物化了 dev-fallback 副本，--check 必假红（32/31 一致事故同族）。
  const dropped = [...inherited].filter(
    (r) => !faceSet.has(r) && !materializedTargets.has(r) && !roots.has(r),
  );
  for (const r of dropped.slice(0, 20)) problems.push(`服务端文件被踢出构建 roots：${r}`);
  if (dropped.length > 20) problems.push(`…（被踢出共 ${dropped.length} 条）`);

  if (problems.length > 0) {
    console.error(`构建面漂移门禁失败（${problems.length} 项）：`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(
    `构建面漂移门禁通过：排除区块 ${excludeList.length} 条与 manifest 派生值逐条一致；` +
      `roots ${roots.size} 条中面文件 0 条、服务端文件未被踢出` +
      (validation.exemptedMaterialized.length > 0
        ? `；物化副本 ${validation.exemptedMaterialized.length} 处已分型豁免。`
        : '。'),
  );
}

/**
 * 剪枝候选判定（面侧产物）。
 *   ① 归属源路径在 manifest 的面归属集合（faceSet）里 ⇒ 候选（维持原口径，不扩大剪枝面）；
 *   ② `*.map` 且**宿主产物已不在盘上**（孤儿 map）⇒ 按「宿主路径的位置」判面侧：
 *      孤儿的源码可能已从仓内删除 ⇒ manifest 查不到 ⇒ 用面树位置兜底
 *      （只对 map 生效：非 map 产物的剪枝面维持原口径）。
 */
function isFaceCandidate(distRel) {
  const src = classify(distRel).src;
  if (faceSet.has(src)) return true;
  if (!distRel.endsWith('.map')) return false;
  const host = distRel.slice(0, -'.map'.length);
  if (fs.existsSync(path.join(ROOT, host))) return false; // 宿主在位 ⇒ 随宿主走（不是孤儿）
  const hostSrc = classify(host).src;
  return FACE_TREES.some((prefix) => hostSrc.startsWith(prefix));
}

/**
 * --prune：把 dist/ 里的面文件（运行期不需要的）删掉。
 *
 * ★ R2（mission_1797726637901_8）：**迭代到不动点**。
 *   why 必须迭代：保留判据来自 dist 全量 require 边（**含面→面边**）⇒ 被剪模块所依赖的
 *   其它面产物要等**下一趟**才变成孤儿。单趟剪枝在陈旧 dist 上不收敛（verify 报 world 残留 ⇒ exit 非 0）。
 *   循环：【重算 require 边 → 剪本趟孤儿】直到某趟零删除；上限 DEFAULT_MAX_PRUNE_PASSES 趟，
 *   到上限仍有删除 ⇒ 报错退出（describeNonConvergence），**不许静默吞**。
 */
function runPrune() {
  if (!reportValidation()) process.exit(1);
  // ★ R6：留存判据 = server 入口闭包 ⇒ 入口不在位时「运行期必需」无判据 ⇒ 拒绝盲剪。
  if (!fs.existsSync(path.join(ROOT, SERVER_ENTRY))) {
    console.error(
      `剪枝拒绝执行：server 入口 ${SERVER_ENTRY} 不在位 ⇒「运行期必需」无判据（拒绝盲剪）。` +
        '先跑一次 build:backend 产出入口，再重跑剪枝。',
    );
    process.exit(1);
  }
  const result = pruneToFixpoint({
    rootDir: ROOT,
    listFiles: () => listDistFiles(),
    isCandidate: isFaceCandidate,
    // ★ R3：留存判据带上 map 附属产物 ⇒ *.map 与宿主同生命周期（宿主必需 ⇒ map 留）
    computeRequired: (_rootDir, files) => computeRetainedSet(files),
    removeFile: (rel) => fs.rmSync(path.join(ROOT, rel), { force: true }),
    maxPasses: DEFAULT_MAX_PRUNE_PASSES,
    onPass: ({ pass, removedCount }) => {
      console.log(`第 ${pass} 趟：剪掉 ${removedCount} 个面产物`);
    },
  });

  if (!result.converged) {
    console.error(describeNonConvergence(result));
    process.exit(1);
  }

  const removedList = [...new Set(result.passes.flatMap((p) => p.removed))].sort();
  const keptList = [...new Set(result.kept)].sort();
  // 剪完的目录若空了（只剩空壳目录）⇒ 一并清掉，避免产物树里留空壳面目录
  for (const dir of new Set(removedList.map((f) => path.dirname(f)))) {
    let current = dir;
    while (current.startsWith('dist/') && current !== 'dist') {
      if (!fs.existsSync(current)) break;
      if (fs.readdirSync(current).length > 0) break;
      fs.rmdirSync(current);
      current = path.dirname(current);
    }
  }
  console.log(
    `剪枝收敛：${result.passes.length} 趟（含末趟零删除），共剪掉 ${removedList.length} 个面产物` +
      `（运行期无引用）${removedList.length > 0 ? `：${removedList.slice(0, 12).join(', ')}${removedList.length > 12 ? ' …' : ''}` : ''}`,
  );
  if (keptList.length > 0) {
    console.log(
      `保留 ${keptList.length} 个面产物（入口闭包 ∪ 允许清单 ⇒ 运行期必需）：${keptList.join(', ')}`,
    );
  }
}

/** --verify：产物面复算 + 断言（world=0 口径同 mission_78）。 */
function runVerify() {
  if (!reportValidation()) process.exit(1);
  const distFiles = listDistFiles();
  const worldHits = [];
  const allowedWorld = []; // ★ R6：允许清单**逐条点名**豁免的 world 产物（可审计，不静默）
  const faceHits = [];
  const unknown = [];
  for (const rel of distFiles) {
    const info = classify(rel);
    if (info.ownership === 'stratix-world') {
      // ★ R6：点名豁免（模块粒度）—— 命中允许清单 ⇒ 不算漂移，但必须逐条可审计。
      if (worldAllowlist.has(worldArtifactStem(rel))) allowedWorld.push(rel);
      else worldHits.push(rel);
    } else if (faceSet.has(info.src)) faceHits.push(rel);
    if (!info.manifestHit && !manifestPathInManifest.has(info.src)) unknown.push(rel);
  }

  const closure = computeEntryClosure(SERVER_ENTRY);
  const closureByOwnership = { server: 0, 'stratix-world': 0, contracts: 0, unknown: 0 };
  const closureWorld = [];
  for (const rel of closure) {
    const info = classify(rel);
    closureByOwnership[info.ownership] = (closureByOwnership[info.ownership] ?? 0) + 1;
    if (info.ownership === 'stratix-world') closureWorld.push(rel);
  }
  // ★ R6：闭包必需的 world 件**必须逐条点名**（允许清单）—— 点名而非全局跳过。
  const closureWorldUnlisted = closureWorld.filter((rel) => !worldAllowlist.has(worldArtifactStem(rel)));

  console.log('--- 产物面复算（dist/ 全量扫描）---');
  console.log(`dist 文件（后端构建面区）: ${distFiles.length}`);
  console.log(
    `  world 归属命中: ${worldHits.length}${worldHits.length ? ` -> ${worldHits.join(', ')}` : ''}` +
      `（不含允许清单点名豁免 ${allowedWorld.length} 个）`,
  );
  if (allowedWorld.length > 0) {
    console.log('  允许清单点名豁免（world 归属但经审）:');
    for (const rel of allowedWorld) {
      const reason = worldAllowlist.get(worldArtifactStem(rel)) ?? '';
      console.log(`    - ${rel}${reason ? `（理由：${reason}）` : ''}`);
    }
  }
  console.log(
    `  面树路径命中: ${faceHits.length}${faceHits.length ? ` -> ${faceHits.join(', ')}` : ''}` +
      '（面树内只剩 contracts 归属的下沉 shim ⇒ 属运行期必需，见下）',
  );
  console.log(
    `--- 入口闭包复算（${SERVER_ENTRY}）---\n  闭包 ${closure.size} 文件：` +
      `server ${closureByOwnership.server} / contracts ${closureByOwnership.contracts} / ` +
      `stratix-world ${closureByOwnership['stratix-world']}`,
  );

  const problems = [];
  if (worldHits.length > 0) {
    problems.push(
      `产物面仍有 world 归属文件 ${worldHits.length} 个：${worldHits.slice(0, 10).join(', ')}`,
    );
    // ★ R4（mission_1797729320629_36 · 评审结论 A）：unknown-src 真陈旧残留**已知不可自动剪**。
    //   剪枝候选 = manifest 面归属（可复算闭集），unknown-src（src 不在 manifest）不在其内 ⇒
    //   prune 永不触及；fail-loud 是特性。处置：核对清单 → 收录或人工删 → 重跑。
    const unknownSrcHits = worldHits
      .filter((rel) => !manifestPathInManifest.has(classify(rel).src))
      .sort();
    if (unknownSrcHits.length > 0) {
      problems.push(
        `其中 ${unknownSrcHits.length} 个属「已知不可自动剪」（对应 src 不在 manifest，` +
          `多为 src 已删除的真陈旧产物）：fail-loud 是特性，剪枝不会清它们 ⇒ ` +
          `先核对是否盘面漂移（是则补 manifest 重跑），确属陈旧则按上面清单人工删除后重跑构建。` +
          `语义评审与 runbook：docs/design/dist-prune-unknown-src-semantics.md`,
      );
      // ★ R7（task_1798342079287_3 · 指引面）：manifest 未收录的 world 新产物，
      //   补「怎么补」的一键命令与成因判断（追加一行，不改动/不吞并上一行 R4 文案；
      //   exit 码与命中清单不变 ⇒ fail-loud 门禁零弱化）。
      problems.push(
        `成因判断：dist 里有而 manifest 无，先按「盘面在 manifest 再生后前进了」处理 ⇒ ` +
          `先再生 manifest：node scripts/repo-split/gen-manifest.mjs，再重跑构建；` +
          `若再生后仍命中才走人工删除/归属评审 runbook：docs/design/dist-prune-unknown-src-semantics.md`,
      );
    }
  }
  if (closureWorldUnlisted.length > 0) {
    problems.push(
      `入口闭包 world≠0（${closureWorldUnlisted.length} 个）：${closureWorldUnlisted.slice(0, 10).join(', ')}` +
        ` ⇒ 闭包必需的 world 归属件必须在 ${WORLD_ALLOWLIST_REL} 里**逐条点名**（不许全局跳过）；` +
        `未点名的即「world 面回流 backend 产物面」⇒ 防漂移红线`,
    );
  }
  // 面树路径命中必须全部是「运行期必需」的文件（被产物 require）
  //   ★ R3：留存集合含「宿主模块必需」的 map 附属产物 ⇒ 正常产物的 map 不被判成「应当被剪掉」
  const required = computeRetainedSet(distFiles);
  // 面树路径命中按「模块」判定：模块的 .js 被运行期 require ⇒ 该模块（.js + .d.ts）整体豁免
  const faceModules = new Map();
  for (const rel of faceHits) {
    const stem = moduleStem(rel);
    if (!faceModules.has(stem)) faceModules.set(stem, []);
    faceModules.get(stem).push(rel);
  }
  for (const [stem, files] of faceModules) {
    const runtimeRequired = files.some((f) => required.has(f));
    if (!runtimeRequired) {
      problems.push(`面树路径产物 ${files.join(', ')} 运行期无引用 ⇒ 应当被剪掉`);
      continue;
    }
    // ★ R3：map 附属产物单独成组（moduleStem 不吃 .map）⇒ 它没有自己的 .d.ts，
    //   类型面完整性由**宿主模块**那一组负责 ⇒ 这里跳过。
    if (stem.endsWith('.map')) continue;
    // 运行期必需的面产物，其同名 .d.ts 也必须在位（类型面完整，不留悬空引用）
    const dts = `${stem}.d.ts`;
    if (!distFiles.includes(dts)) {
      problems.push(`运行期必需的面产物 ${stem}.js 的类型面 ${dts} 缺失 ⇒ 类型面有悬空引用`);
    }
  }
  if (problems.length > 0) {
    console.error(`产物面复算失败（${problems.length} 项）：`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(
    `产物面复算通过：world=0（允许清单点名豁免 ${allowedWorld.length} 个）、` +
      `入口闭包 world=0（未点名 ${closureWorldUnlisted.length} 个）、面树路径命中皆为运行期必需。`,
  );
}

let ran = false;
if (wants('--gen')) { runGen(); ran = true; }
if (wants('--check')) { runCheck(); ran = true; }
if (wants('--prune')) { runPrune(); ran = true; }
if (wants('--verify')) { runVerify(); ran = true; }
if (!ran) {
  console.error('用法：node scripts/repo-split/backend-face.mjs [--gen|--check|--prune|--verify]');
  process.exit(2);
}
