#!/usr/bin/env node
/**
 * 文件职责：把 **stratix-world 仓**的 World 面物化到**本仓（server 仓）的工作树**，
 *   让主仓在「物理出树」之后**仍然能构建、仍然能跑测试**。
 *
 * 背景（为什么主仓还需要 World 的源码）：
 *   本仓已把 src/{electron,hud,world} 从 git 里删掉（迁到 stratix-world 仓）。
 *   但主仓里**仍有一层渲染侧组合根**（src/app/main 的 main-entry.ts 等），
 *   它用相对路径 import World 的模块（`../../hud/…`）⇒ 不物化就编译红。
 *   PLAN（reports/design/repo-split/PLAN.md 阶段 1 / 阶段 2）的口径是**「保留 dev 回退」**：
 *   dev 期允许主仓从对端仓取一份副本回来；生产包里不得出现它。
 *
 * 物化形态（@since task_1798265281839_67，「缓存镜像 + 双锚点软链」）：
 *   副本不再直接落 src/ 原路径（旧机制会在主仓 src/ 长出几百份未跟踪实体文件），而是按
 *   world 相对路径镜像进仓根 `.dev-fallback/` 缓存（git 整目录忽略）；主仓 src/ 下只立
 *   4 条**目录软链** `src/{electron,hud,world,spike} -> ../.dev-fallback/src/<面>`（正向锚点），
 *   让主仓相对 import（`../../hud/…` ×86、`../../world/…` ×50 等）原样解析进缓存
 *   ⇒ tsconfig / jest / package.json **零改动**。副本反指主仓活文件的 import 边
 *   （world 副本 → `../core` ×16 / `../app` ×24；根级副本 → ply2d / adapters 等）由
 *   **缓存内反向锚点**闭路：`.dev-fallback/src/{app,core} -> ../../src/<…>`；
 *   目标不在位就不建（按需让位，不留悬空链）。清单的 `files[].path` 保持 world 相对语义
 *   （消费方按 path 豁免/核对的兼容根基），新增顶层 `cacheRoot` 字段标副本落点。
 *
 * 根级锚点的两种形态（@since task_1798702136223_1）：
 *   - `vendor` / `assets`：**整目录软链** `.dev-fallback/<名> -> ../<名>`（未受影响的根，保持原样）。
 *   - `spike` / `adapters`：**真实缓存目录 + 子项级反向锚点**
 *     （`.dev-fallback/<名>/<子项> -> ../../<名>/<子项>`）—— why 不再整目录软链：World 根级
 *     也有同名的 spike / adapters 子树（babylon / babylon-poc）⇒ 整目录软链会把 World 的同名
 *     子目录挡在门外（连带撞穿透守卫 ⇒ 一份都物化不出来）。真实目录后：server 自有子项逐链
 *     回主仓活树，World 物化子项落**并列路径**。
 *
 * 根级物化子项的**主仓根并列位**（@since task_1798702136223_1）：
 *   server 类型程序里，World 副本（`src/world/**`，走 `src/world -> ../.dev-fallback/src/world`
 *   目录软链）里的相对 import 按**文本路径**解析：tsgo / tsc 5.9 的 `--traceResolution` 实测
 *   候选位置逐字是 `<仓根>/adapters/babylon/…`、`<仓根>/spike/babylon-poc/…`，**不含
 *   `.dev-fallback/`**（TS 不把「经软链到达的包含文件」realpath 化再解相对路径）
 *   ⇒ 只在缓存里放一份，类型程序照样 TS2307。故物化完成后在主仓根建一条**指回缓存**的软链
 *   （`<仓根>/<根>/<子项> -> ../.dev-fallback/<根>/<子项>`）：字节仍只有缓存那一份（单一事实源），
 *   主仓活树里只多一条**未跟踪软链**（不落实体文件 ⇒ 不复现旧机制「主仓长出几百份未跟踪副本」
 *   的老坑）。主仓根级已有**自有**同名子项 ⇒ World 那份不物化、并列位软链不建（主仓优先）。
 *
 * 纪律：
 *   1. **只读**对端仓 —— 本脚本不写 stratix-world 一个字节；
 *   2. 物化的副本**不进 git** —— 忽略规则已在仓 .gitignore 里（`/src/{electron,hud,world,spike}`
 *      + `/.dev-fallback/`；锚点条目一律**无尾斜杠**：gitignore 的尾斜杠目录形态匹配不了
 *      目录软链，探针实测 `/src/hud/` 在位时软链布局下 `git status` 报 `?? src/`）；
 *      本脚本自身**不写任何忽略规则**（info/exclude 也不写 —— 本仓有「派单写范围 ×
 *      .gitignore 冲突预检」功能会读真实忽略规则，往里塞规则会让它的两个守卫用例变假红）；
 *   3. **不物化测试文件**（`*.test.ts`）—— 用例归 World 仓所有，主仓不重复跑；
 *      但**测试夹具**（`__tests__/helpers/**`）要物化 —— 主仓剩下的用例要靠它们。
 *   4. 每份副本记进 `scripts/repo-split/dev-fallback-manifest.json`（来源路径 + 来源 blob sha）⇒ 可逐条核对；
 *   5. **清单本身是「物化拥有」的 tracked 文件**（@since task_1797788719833_63）：本脚本把它
 *      改写成本机形态（worldRoot → 相对路径、worldCommit → 本机值）⇒ 它是「与合同无关的改动」
 *      却会落进收尾快照 / 交付复核的改动清单 ⇒ 2026-12-21 一天五单同因 write_scope_violation
 *      冤死（violations 里只有这一条）。口径：**纯物化改写对 git 隐形**（清单里声明
 *      ownedTrackedFiles + 自校验摘要 materializationDigest，交付面据此判定；本脚本把该路径
 *      标成 skip-worktree），**worker 真有意的改动不被抹掉**（摘要失配 ⇒ 本脚本不覆盖、
 *      也不隐形 ⇒ 该改动照旧出现在改动清单里，走合同修订回路补授权后仍可交付）。
 *   6. 主仓 src/ 下的四面目录**要么是软链、要么不存在**；旧机制遗留的实体目录迁移路径：
 *      全是未跟踪物化副本 ⇒ 整树换成软链（副本已镜像进缓存，内容不丢）；混进主仓 tracked
 *      源码 ⇒ 中止退出点名（不许静默把主仓源码吞进缓存）。
 *   7. 根级物化子项的**主仓根并列位软链**（@since task_1798702136223_1）是本脚本建的
 *      **未跟踪条目**（`<仓根>/adapters/babylon`、`<仓根>/spike/babylon-poc`）：它们指向
 *      `.dev-fallback/` 缓存里的实体副本，实体字节仍只在缓存里。交付面按「untracked 腿」
 *      口径单列留痕（observed_untracked / outOfScopeUntracked），**不判越界**；收尾快照的
 *      暂存范围吃生效写范围 ⇒ 这两条软链不会被卷进 WIP 提交。
 *
 * 用法：
 *   node scripts/sync-dev-fallback.mjs                       # 缺省对端仓 = <本仓父目录>/stratix-world
 *   node scripts/sync-dev-fallback.mjs --world /path/to/stratix-world
 *   STRATIX_WORLD_PATH=/path/to/stratix-world node scripts/sync-dev-fallback.mjs
 */

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

/** 需要物化的 World 面目录（相对仓库根）。
 *  src/app @since task_1798026126645_10：迁移段二把 src/app 的 World 面正本（main/fx/demo/dev/services
 *  World 侧）文件级删出主仓后，主仓残留用例仍 import 它们（remote-store / game-save-coordinator /
 *  fx-code-pixelfx 实测 TS2307）⇒ dev 回退物化面必须覆盖 src/app，否则主仓全量 jest 开红窗。
 *  why 整目录而非散件白名单：WIP 175c574c 删的是文件级清单，散件枚举追不平后续迁移波。 */
const WORLD_DIRS = ['src/electron', 'src/hud', 'src/world', 'src/spike', 'src/app'];

/**
 * 不在 WORLD_DIRS 里、但主仓测试/类型程序**实际引用**的 World 面散件白名单
 * （@since task_1798022358007_7 残项⑦）。追加条目前先在主仓 grep 引用面，只物化真实被引用的；
 * why 白名单而不是整目录：src/app/dev 下其余 dev 玩具入口（fx-code-dev / hello-loop 等）
 *   主仓类型程序不需要，多物化反而拖累全量门禁面。
 */
const WORLD_EXTRA_FILES = ['src/app/dev/global.d.ts',
  // @since task_1798026126645_10：三份根级散件随迁移段二正本迁 world；主仓 browser-node
  // build gate 用例与 vite build 仍按根路径加载 ⇒ 缺物化 = vite「Could not resolve …/vite.config.ts / index.html」。
  'vite.config.ts', 'playwright.config.ts', 'index.html'];

/**
 * 整包物化的「vendored runtime 包」目录（@since task_1798022358007_7 残项⑦）。
 * why 与 WORLD_DIRS 分开：这些目录带 **dist 构建产物**（对端仓 gitignore，`git ls-files`
 *   看不到）⇒ 权威清单不能只按 ls-files，须从对端**磁盘**枚举合并；且不进清理兜底之外的
 *   主目录面 —— 根级 spike/ 下还有与本仓无关的实验产物（bench/blender/results），整目录
 *   进 WORLD_DIRS 会把它们当残留误删（cpSync 只写文件不清目录，误删在 cleanup 循环）。
 * 现有成员：ply2d（src/spike/planet-lod 与 src/world/scenes/spike 的 import 真实指向它，
 *   缺物化 = TS2307 ×4，见本仓 typecheck 基线）。
 */
const WORLD_EXTRA_DIRS = ['spike/vendor/ply2d/package',
  // @since task_1798026126645_10：vendor/pixelfx 随迁移段二整包迁 world（gitignore 的 dist 也随盘）
  //   ⇒ jest 别名 <rootDir>/vendor/pixelfx/src/fx/*（jest.config.js:71）与 vite 同口径需要它回位。
  'vendor/pixelfx',
  // assets/fx @since task_1798026126645_10：dev 态 fx 快照素材（world 端 tracked，主仓端整目录迁出）
  //   ⇒ fx-dev-snapshot 等用例 scandir <rootDir>/assets/fx ENOENT。
  'assets/fx'];

/**
 * World **根级**目录里被 server 类型程序真实引用的最小文件集合
 * （@since task_1798702136223_1，P0 修 dev-fallback 根依赖 / typecheck 基线红：
 *   实测 12 行错 = 10 条 TS2307 缺模块 + 2 条伴生 implicit any）。
 *
 * why 需要「根级」这一层：server 类型程序里，**World 副本**（`src/world/**`，走
 *   `src/world -> ../.dev-fallback/src/world` 目录软链）里的相对 import 按**文本路径**解析 ——
 *   tsgo / tsc 5.9 的 `--traceResolution` 实测：候选位置逐字是
 *   `<worktree>/adapters/babylon/...`、`<worktree>/spike/babylon-poc/...`，
 *   **不含 `.dev-fallback/`**（TS 不把「含软链的包含文件」realpath 化再解相对路径）。
 *   ⇒ World 根级内容必须能在**仓根这一层**解析到；只在缓存里放一份 ⇒ 仍然 TS2307。
 * why 是最小集合（按 import 闭包逐条核对）：
 *   - `adapters/babylon/{index,gem-palette,scene-runtime}.ts`：`index` 只 re-export 另外两份，
 *     那两份**零 import**（纯结构化类型声明，引擎由调用方注入）⇒ 闭包 = 3 份 .ts。
 *     README / GLB / bench 结果 / 公共素材一律不搬。
 *   - `spike/babylon-poc/knobs.json` 与 `spike/babylon-poc/src/quality-presets.json`：
 *     分别被 `src/world/perf/knob-order.ts` 与 `src/world/scenes/babylon/quality.ts` 直接 import，
 *     两份都是**纯数据**（无引用）⇒ 闭包 = 2 份 JSON。POC 的 public/ / results/ / scripts/ 不搬。
 */
const WORLD_ROOT_ITEM_FILES = [
  'adapters/babylon/index.ts',
  'adapters/babylon/gem-palette.ts',
  'adapters/babylon/scene-runtime.ts',
  'spike/babylon-poc/knobs.json',
  'spike/babylon-poc/src/quality-presets.json',
];

/**
 * 上面那批文件按「根级子项」归组（`adapters/babylon`、`spike/babylon-poc`）。
 * why 归组：物化落点是 `<缓存>/<根>/<子项>/…`，而**主仓根**的并列位（`<仓根>/<根>/<子项>`）
 *   是 server 类型程序唯一认的解析位置 ⇒ 落点与并列位必须按子项一一对应。
 */
const WORLD_ROOT_ITEMS = [...new Set(WORLD_ROOT_ITEM_FILES.map((f) => f.split('/').slice(0, 2).join('/')))];

/**
 * 副本缓存目录（@since task_1798265281839_67）：所有物化副本统一按 world 相对路径镜像到
 *   `<仓根>/.dev-fallback/` 下，主仓 src/ 原路径只留目录软链锚点。
 * why 专用缓存而不是 src/ 原路径：主仓工作树不再长未跟踪实体副本（`git status` 恒净、
 *   WIP 快照零误收），src/ 下的四面变成「软链在位即可判定」的单一形态。
 * 清单顶层 `cacheRoot` 字段与本值同源；旧清单缺该字段时消费方按 '.dev-fallback' 缺省解析。
 */
const CACHE_ROOT = '.dev-fallback';

/**
 * 主仓需要立**正向目录软链**的四面（相对仓根）。
 * why 不含 src/app：主仓 src/app 是真实源码目录（数百 tracked）⇒ 整树换软链会吞掉主仓源码；
 *   其「未来真有副本」的场景由缓存内 src/app 反向锚点让位承接（见 CACHE_MAIN_ANCHORS）。
 */
const MAIN_FACE_SYMLINK_DIRS = ['src/electron', 'src/hud', 'src/world', 'src/spike'];

/**
 * 缓存内**反向锚点**（键 = 缓存内 `src/` 下的名字，值 = 相对软链目标）：闭「副本 → 主仓
 *   活文件」的 import 边。实测发起面：world 副本反指 `../core` ×16、`../app` ×24（来自
 *   electron/main.ts、hud/sound-engine.ts、world/pixel-constitution.ts 等）。
 * why 目标不在位就跳过：守卫用例的临时仓没有 src/app、src/core ⇒ 不建悬空链。
 */
const CACHE_MAIN_ANCHORS = {
  app: '../../src/app',
  core: '../../src/core',
};

/**
 * 缓存根级**反向锚点**（目录名 = 主仓同名目录）：根级散件 / vendored 整包的副本（落
 *   `.dev-fallback/<名>/…`）反指主仓活树的同名目录（ply2d dist、adapters/phaser/SpriteStack
 *   等出面 import 的落点）。主仓同名目录不在位时跳过。
 * why 有 vendor/assets：vendored 整包（ply2d / pixelfx / fx 素材）的副本里也有出面 import
 *   （ply2d package → ../../../../vendor/…），锚点让这些边继续解析到主仓快照。
 *
 * 两种形态（@since task_1798702136223_1）：
 *   - `whole-dir`（vendor / assets）：整目录软链，**保持原样**（未受影响的根锚点）。
 *   - `item-anchored`（spike / adapters）：**真实缓存目录 + 子项级反向锚点**。
 *     why 不再整目录软链：World 根级也有同名的 spike / adapters 子树（babylon / babylon-poc）
 *     ⇒ 整目录软链会把 World 的同名子目录**挡在门外**（连带撞穿透守卫 ⇒ 一份都物化不出来）。
 *     改成真实目录后：server 自有子项逐个软链回主仓活树，World 物化子项落**并列路径**。
 */
const CACHE_ROOT_ANCHORS = {
  vendor: 'whole-dir',
  assets: 'whole-dir',
  spike: 'item-anchored',
  adapters: 'item-anchored',
};

/** 物化根全集 = 目录面 + 整包面 + 根级并列位（缓存的清理兜底只清这些根下的非 wanted 残留）。 */
const COPY_ROOTS = [...WORLD_DIRS, ...WORLD_EXTRA_DIRS, ...WORLD_ROOT_ITEMS];

/**
 * 物化时跳过的文件（用例归 World 仓所有；夹具不跳）。
 * why 连 `*.spec.ts`（playwright 浏览器用例）一起跳：
 *   根 tsconfig.json 的 exclude 里有 `**\/*.spec.ts`，但 tsconfig.test.json **覆盖**了 exclude
 *   （只留 node_modules/dist/tests-e2e/tests-utils）⇒ playwright 用例会落进主仓的「测试类型程序」。
 *   物化它们会把 playwright 用例拖进主仓类型门禁：它们依赖 DOM.Iterable（NodeListOf 迭代），
 *   而 DOM.Iterable 是被某个 **用例文件** 间接拉进来的（jsdom → @types/jsdom）⇒ 用例一被跳过，
 *   DOM.Iterable 就掉出程序 ⇒ 同一个文件报 TS2488（实测基线 b4771343 是绿的）。
 *   playwright 用例归 World 仓所有，主仓不重复跑 ⇒ 直接不物化。
 */
const SKIP_PATTERNS = [/(^|\/)[^/]*\.test\.ts$/, /(^|\/)[^/]*\.spec\.ts$/];

/**
 * 物化清单落盘位置。
 * why 落在 scripts/** 下而不是仓库根的 __dev_fallback__/：
 *   本单合同点名的写范围里没有仓库根的新目录 ⇒ 落在根上会被写范围审计判成越界。
 *   scripts/** 在写范围内，且「dev 回退」本来就是脚本行为。
 */
/**
 * 物化清单的仓内相对路径（**物化拥有面的权威来源**：清单里声明的 ownedTrackedFiles）。
 * 与 app 侧 src/app/services/task-workspace-lifecycle-node.ts 的
 * MATERIALIZED_OWNED_MANIFEST_PATH 必须同源（两份不一致 ⇒ 物化拥有面判空）。
 */
const MANIFEST_RELATIVE_PATH = 'scripts/repo-split/dev-fallback-manifest.json';
const MANIFEST_PATH = join(REPO_ROOT, MANIFEST_RELATIVE_PATH);

const EXT_CANDIDATES = ['', '.ts', '.tsx', '.d.ts', '.js', '.mjs', '.cjs', '.vue', '.json'];

function parseArgs(argv) {
  // [订阅契约 §6 · 契约消费点] 初值 = 契约传递键：服务从 world manifest 解出 world 根后经 env 交给本脚本
  //   （npm pre-hook 收不了 argv）；服务侧不读此键。--world 显式参数优先。
  const out = { world: process.env.STRATIX_WORLD_PATH || '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--world') out.world = argv[i + 1] ?? '';
    else if (argv[i] === '--help' || argv[i] === '-h') out.help = true;
  }
  return out;
}

function gitFiles(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
  } catch {
    return null;
  }
}

/**
 * 定位对端仓（stratix-world）。
 * 顺序：--world → STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world。
 * why 两个默认候选都留：本仓内的那份是本任务落在工作树里的**新仓产物**，
 *   父目录那份是「对端仓已独立成仓」之后的常规布局。
 * [订阅契约 docs/design/world-subscription-contract.md §6/§7] env 那条是**契约消费点**（见 parseArgs）；
 *   两条目录候选只是**本机开发兜底**（手工跑脚本时没人注入 env），不是服务 reach-in ——
 *   服务侧已不读 env、不探邻居目录；脚本候选链是否改读 .stratix/world-manifest.json 归 world 侧执行单裁决（§7）。
 */
function resolveWorldRoot(explicit) {
  const candidates = [];
  if (explicit) candidates.push(resolve(explicit));
  if (process.env.STRATIX_WORLD_PATH) candidates.push(resolve(process.env.STRATIX_WORLD_PATH));
  candidates.push(join(REPO_ROOT, 'stratix-world'));
  candidates.push(join(REPO_ROOT, '..', 'stratix-world'));
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'src', 'hud'))) return candidate;
  }
  return candidates[0];
}

/**
 * 物化正文的**规范形态**（摘要的输入）—— 与 app 侧 canonicalMaterializationBody 同算法。
 * why 规范化而不是原始字节：清单正文带着自己的摘要键 ⇒ 原始字节自引用（算不出稳定摘要）。
 *   去掉该键后再按「两空格缩进 + 末尾换行」序列化 ⇒ 两端同算法 ⇒ 摘要可比。
 */
function canonicalMaterializationBody(manifest) {
  const rest = { ...manifest };
  delete rest.materializationDigest;
  return `${JSON.stringify(rest, null, 2)}\n`;
}

/** 物化正文摘要（sha256；写进清单，供交付面独立判定「这还是不是物化自己写的那份」）。 */
function computeMaterializationDigest(manifest) {
  return `sha256:${createHash('sha256').update(canonicalMaterializationBody(manifest), 'utf8').digest('hex')}`;
}

/** 读现有清单：{ raw, parsed, selfConsistent } 或 null（没有清单）。 */
function readExistingManifest() {
  if (!existsSync(MANIFEST_PATH)) return null;
  const raw = readFileSync(MANIFEST_PATH, 'utf8');
  let parsed = null;
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value;
  } catch {
    parsed = null;
  }
  const hasDigest = parsed !== null && typeof parsed.materializationDigest === 'string';
  const selfConsistent = hasDigest
    && parsed.materializationDigest === computeMaterializationDigest(parsed);
  return { raw, parsed, hasDigest, selfConsistent };
}

/** HEAD 上那份清单的原文（读不到 ⇒ null）。 */
function gitShowHead(relative) {
  try {
    return execFileSync('git', ['-C', REPO_ROOT, 'show', `HEAD:${relative}`], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    });
  } catch {
    return null;
  }
}

/**
 * 物化拥有面的**索引标记**（skip-worktree / no-skip-worktree）。
 * why 用索引状态而不是改文件内容：交付复核的「改动清单」采集发生在**合同命令之后**
 *   （合同命令 ⇒ pretypecheck ⇒ 物化重跑 ⇒ 清单再次变脏）⇒ 任何「采集前还原一次」的
 *   动作都会被随后的物化重新弄脏 ⇒ 改内容在时序上不成立；
 *   索引状态不受物化重写影响 ⇒ 采集时 git 天然看不见该路径（时序上成立）。
 */
function setSkipWorktree(relative, skip) {
  try {
    execFileSync(
      'git',
      ['-C', REPO_ROOT, 'update-index', skip ? '--skip-worktree' : '--no-skip-worktree', '--', relative],
      { stdio: 'pipe' },
    );
    return true;
  } catch {
    return false;
  }
}

function listFiles(rootDir, relBase = '') {
  const abs = join(rootDir, relBase);
  if (!existsSync(abs)) return [];
  const out = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(rootDir, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/**
 * 落点的任一段是软链 ⇒ 写入会**穿透锚点**写进软链目标（主仓活树）⇒ 该落点禁写。
 * why 需要：缓存内某些子树是反向锚点（如 `.dev-fallback/src/app -> 主仓 src/app`）——
 *   往锚点子树里复制副本等于把未跟踪文件塞进主仓源码目录（本机制要根除的事故形态）。
 */
function writesThroughSymlink(abs, stopAt) {
  let cur = dirname(abs);
  while (cur.startsWith(stopAt) && cur !== stopAt) {
    let st = null;
    try {
      st = lstatSync(cur);
    } catch {
      st = null;
    }
    if (st && st.isSymbolicLink()) return true;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

/**
 * 仅当「路径不存在 + 软链目标在位」时建目录软链（相对目标）；已有任何形态（软链 / 真目录 /
 * 悬空链）一律不动。缓存内反向锚点用（按需让位，不留悬空链）。
 */
function ensureMissingSymlink(linkAbs, targetRel) {
  let st = null;
  try {
    st = lstatSync(linkAbs);
  } catch {
    st = null;
  }
  if (st) return false;
  if (!existsSync(resolve(dirname(linkAbs), targetRel))) {
    console.log(`[sync-dev-fallback] 跳过缓存锚点 ${relative(REPO_ROOT, linkAbs)}：目标 ${targetRel} 不在位（按需让位，不建悬空链）`);
    return false;
  }
  mkdirSync(dirname(linkAbs), { recursive: true });
  symlinkSync(targetRel, linkAbs, 'dir');
  return true;
}

/** lstat 的「不存在就是 null」形态（少一处 try/catch，形态统一）。 */
function lstatOrNull(abs) {
  try {
    return lstatSync(abs);
  } catch {
    return null;
  }
}

/**
 * 缓存根级锚点：**真实缓存目录 + 子项级反向锚点**（@since task_1798702136223_1）。
 * why：整目录软链会把 World 的同名子目录挡在门外（见 CACHE_ROOT_ANCHORS 的 why）。
 *   真实目录 + 子项级软链 ⇒ server 自有子项逐链回主仓活树，World 物化子项落并列路径。
 * why 子项级仍逐链回主仓：主仓活树是权威（主仓自有文件字节不能被物化覆盖）。
 * why 旧的整目录软链要换成真实目录：它是**本脚本建的**（缓存目录，git 不可见）⇒ 只删软链
 *   本体，主仓活树一个字节都不动。
 */
function ensureItemAnchoredRoot(cacheRoot, name) {
  const abs = join(cacheRoot, name);
  const st = lstatOrNull(abs);
  if (st && st.isSymbolicLink()) {
    // 旧形态（整目录软链）⇒ 换成真实目录。
    unlinkSync(abs);
  } else if (st && !st.isDirectory()) {
    rmSync(abs, { force: true });
  }
  mkdirSync(abs, { recursive: true });

  const serverRoot = join(REPO_ROOT, name);
  if (!existsSync(serverRoot)) return [];
  const anchored = [];
  for (const entry of readdirSync(serverRoot, { withFileTypes: true })) {
    const targetRel = `../../${name}/${entry.name}`;
    const linkAbs = join(abs, entry.name);
    const linkSt = lstatOrNull(linkAbs);
    if (linkSt && linkSt.isSymbolicLink()) {
      if (readlinkSync(linkAbs) === targetRel) {
        anchored.push(entry.name);
        continue;
      }
      // 本脚本建的锚点指错目标 ⇒ 重钉（软链本体，删了不伤主仓）。
      unlinkSync(linkAbs);
    } else if (linkSt) {
      // 实体目录/文件 = 上一轮物化进来的 World 副本 ⇒ **主仓自有优先** ⇒ 副本让位、改锚点。
      rmSync(linkAbs, { recursive: true, force: true });
    }
    if (ensureMissingSymlink(linkAbs, targetRel)) anchored.push(entry.name);
  }
  return anchored;
}

/** 主仓根级是否已有**自有**的同名子项（不含本脚本自己建的「指回缓存」的软链）。 */
function serverOwnsRootItem(root, item) {
  const abs = join(REPO_ROOT, root, item);
  const st = lstatOrNull(abs);
  if (!st) return false;
  if (st.isSymbolicLink()) return !isOwnCacheLink(abs);
  return true;
}

/** 该软链是不是本脚本建的「指回缓存」软链（= 可安全重钉/回收的物化产物）。 */
function isOwnCacheLink(abs) {
  const st = lstatOrNull(abs);
  if (!st || !st.isSymbolicLink()) return false;
  const target = resolve(dirname(abs), readlinkSync(abs));
  return target === join(REPO_ROOT, CACHE_ROOT) || target.startsWith(`${join(REPO_ROOT, CACHE_ROOT)}${sep}`);
}

/**
 * World 根级物化子项在**主仓根**的并列位软链（@since task_1798702136223_1）。
 * why 必须有：TS（tsgo / tsc）按**文本路径**解析 World 副本里的相对 import ⇒
 *   `src/world/scenes/babylon/projection.ts` 的 `../../../../adapters/babylon/gem-palette`
 *   落点是 `<仓根>/adapters/babylon/gem-palette` ⇒ 只在缓存里放一份，类型程序照样 TS2307。
 * why 用软链而不是实体副本：实体副本会在主仓活树里长出**未跟踪实体文件**
 *   （旧机制的老坑：WIP 快照误收 286 份）；软链只有一条未跟踪条目，字节只存在缓存里
 *   （单一事实源 + 清理面收敛在缓存内）。
 * why 主仓自有优先：主仓已有同名子项（实体文件/目录/别人的软链）⇒ 一律不动，
 *   且那份 World 副本也不物化（主仓那份就是权威）。
 * @returns 'linked' | 'kept' | 'server-owned' | 'no-target'
 */
function ensureRootItemLink(root, item) {
  const abs = join(REPO_ROOT, root, item);
  const targetRel = `../${CACHE_ROOT}/${root}/${item}`;
  const st = lstatOrNull(abs);
  if (st) {
    if (st.isSymbolicLink() && readlinkSync(abs) === targetRel) return 'kept';
    if (!isOwnCacheLink(abs)) return 'server-owned';
    // 本脚本建的软链指错目标 ⇒ 回收后重钉。
    unlinkSync(abs);
  }
  const target = join(REPO_ROOT, CACHE_ROOT, root, item);
  if (!existsSync(target)) return 'no-target';
  mkdirSync(dirname(abs), { recursive: true });
  symlinkSync(targetRel, abs, 'dir');
  return 'linked';
}

/** 回收本脚本在主仓根建的并列位软链（World 那份不再被引用时）。 */
function removeOwnRootItemLink(root, item) {
  const abs = join(REPO_ROOT, root, item);
  const st = lstatOrNull(abs);
  if (!st || !st.isSymbolicLink()) return false;
  if (!isOwnCacheLink(abs)) return false;
  unlinkSync(abs);
  return true;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node scripts/sync-dev-fallback.mjs [--world <stratix-world 仓路径>]');
    return;
  }

  const worldRoot = resolveWorldRoot(args.world);
  if (!worldRoot || !existsSync(join(worldRoot, 'src', 'hud'))) {
    console.error(`[sync-dev-fallback] 找不到 stratix-world 仓：${worldRoot ?? '(候选路径都不存在)'}`);
    console.error('  候选顺序：--world <path> → STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world');
    process.exitCode = 1;
    return;
  }

  // 对端仓的跟踪文件 = 权威清单
  const tracked = gitFiles(worldRoot, ['ls-files', '-z']);
  const worldFiles = tracked
    ? tracked.split('\0').filter(Boolean)
    : WORLD_DIRS.flatMap((d) => listFiles(worldRoot, d));
  const worldSet = new Set(worldFiles);

  // 本仓已经跟踪的文件**不物化**（避免覆盖主仓自己的源码）
  const ownTracked = new Set((gitFiles(REPO_ROOT, ['ls-files', '-z']) ?? '').split('\0').filter(Boolean));
  // 例外：索引里仍挂着但**工作树已删**的路径（`git ls-files --deleted`）= 主仓已放弃归属
  //   （迁出波文件级删除，如 ply2d → world 仓）⇒ 不算「自有源码」，允许物化为 dev 回退副本。
  //   why 必须豁免：删除波只动工作树（本仓 gitdir 只读，索引无法更新）⇒ 这些路径仍在
  //   `git ls-files` 里，不豁免则回退件永远物化不出来（ply2d 实测：缺它 = typecheck TS2307 ×4）。
  //   物化副本与 HEAD 内容一致（blob 同源）⇒ git status 对它们不可见，删除清单语义不受扰。
  const deletedFromWorktree = new Set(
    (gitFiles(REPO_ROOT, ['ls-files', '--deleted', '-z']) ?? '').split('\0').filter(Boolean),
  );

  // vendored runtime 包：ls-files 看不到 dist 构建产物 ⇒ 从对端磁盘枚举合并（仅这些目录）。
  const seen = new Set(worldFiles);
  for (const dir of WORLD_EXTRA_DIRS) {
    for (const rel of listFiles(worldRoot, dir)) {
      if (!seen.has(rel)) {
        worldFiles.push(rel);
        seen.add(rel);
      }
    }
  }

  const wanted = worldFiles.filter((f) => {
    const inDirs = WORLD_DIRS.some((d) => f === d || f.startsWith(`${d}/`));
    const isExtraFile = WORLD_EXTRA_FILES.includes(f);
    const isExtraDir = WORLD_EXTRA_DIRS.some((d) => f === d || f.startsWith(`${d}/`));
    // 根级并列位（@since task_1798702136223_1）：World 根级的 babylon / babylon-poc
    //   是 server 类型程序真实引用的面 ⇒ 进物化集合（详见 WORLD_ROOT_ITEM_FILES 的 why）。
    const isRootItemFile = WORLD_ROOT_ITEM_FILES.includes(f);
    if (!inDirs && !isExtraFile && !isExtraDir && !isRootItemFile) return false;
    if (ownTracked.has(f) && !deletedFromWorktree.has(f)) return false;
    if (SKIP_PATTERNS.some((re) => re.test(f))) return false;
    return true;
  });
  // why 要 Set：清理兜底对每个文件问一次「还 wanted 吗」⇒ 数组线性查是 O(文件数 × wanted)，
  //   物化面 ~500 份时白烧 CPU（性能纪律：热路径不许无界扫描）。
  const wantedSet = new Set(wanted);

  // ---- 缓存镜像布置（@since task_1798265281839_67）--------------------------
  // ① 缓存内反向锚点先立（副本反指主仓活文件的边）：目标不在位就跳过（守卫临时仓
  //    没有 src/app / src/core ⇒ 不建悬空链）。
  const cacheRoot = join(REPO_ROOT, CACHE_ROOT);
  mkdirSync(cacheRoot, { recursive: true });
  for (const [face, target] of Object.entries(CACHE_MAIN_ANCHORS)) {
    if (ensureMissingSymlink(join(cacheRoot, 'src', face), target)) {
      console.log(`[sync-dev-fallback] 缓存锚点 src/${face} -> ${target}`);
    }
  }
  for (const [name, mode] of Object.entries(CACHE_ROOT_ANCHORS)) {
    if (mode === 'item-anchored') {
      const anchored = ensureItemAnchoredRoot(cacheRoot, name);
      console.log(`[sync-dev-fallback] 缓存根 ${name}：真实目录 + 子项级锚点（${anchored.length} 项）`);
      continue;
    }
    if (ensureMissingSymlink(join(cacheRoot, name), `../${name}`)) {
      console.log(`[sync-dev-fallback] 缓存锚点 ${name} -> ../${name}`);
    }
  }

  // ② 缓存清理兜底：只清物化根下「非 wanted」的实体残留；锚点软链不进 listFiles 枚举
  //    （readdir dirent 的 isDirectory/isFile 对软链都是 false）⇒ 天然不碰。
  //    why 清缓存而不是清主仓：新机制下主仓 src/ 只剩软链（指进缓存 / 主仓活树），
  //    清理动作碰不到主仓任何自有源码。src/app 的「不清」语义（@since task_1798026126645_10，
  //    isolate-replay 钻孔 src/app/demo/rogue.ts 红触发依赖「sync 清不掉它」）由缓存锚点
  //    天然继承：主仓活树里的 rogue.ts 不归本脚本管，缓存侧是锚点、无可清之物。
  //    why 还要穿透守卫（@since task_1798702136223_1）：子项级锚点（`.dev-fallback/spike/vendor`
  //    → 主仓 `spike/vendor`）**下面就是主仓活树** ⇒ listFiles 会顺着软链枚举主仓文件，
  //    旧形态（整目录软链）同样会摸到主仓的 `spike/vendor/ply2d/package` ⇒ 未跟踪文件
  //    会被当残留删掉。SPEC 口径：缓存清理只清非 wanted 的 World 物化残留，不得顺软链删主仓文件。
  for (const dir of COPY_ROOTS) {
    const abs = join(cacheRoot, dir);
    const st = lstatOrNull(abs);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    if (writesThroughSymlink(abs, cacheRoot)) continue;
    for (const rel of listFiles(abs)) {
      const full = `${dir}/${rel}`;
      if (!ownTracked.has(full) && !wantedSet.has(full)) rmSync(join(abs, rel), { force: true });
    }
  }
  // 根级并列位的缓存目录：World 那份不再被引用 ⇒ 整棵清掉（不留空壳当残留）。
  for (const itemRoot of WORLD_ROOT_ITEMS) {
    const abs = join(cacheRoot, itemRoot);
    const st = lstatOrNull(abs);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) continue;
    if (writesThroughSymlink(abs, cacheRoot)) continue;
    if (listFiles(abs).length === 0) rmSync(abs, { recursive: true, force: true });
  }

  mkdirSync(dirname(MANIFEST_PATH), { recursive: true });

  // ── 覆盖保护：worker 真有意改过清单 ⇒ 不覆盖（保住他的意图）──
  // 判据：现有内容既不等于 HEAD 上的那份（= 从没被物化动过），其自校验摘要也失配
  //   （= 有人在物化之后动过它）⇒ 视为「有意改动」。
  // why 要保护：物化在 pretypecheck 钩子里跑，而**合同命令**本身就是 npm run typecheck
  //   ⇒ 交付复核跑合同命令时物化会再跑一次 ⇒ 不保护的话 worker 的有意改动当场被抹掉，
  //   「有意改动仍可经合同修订回路授权交付」这条就永远做不到。
  const existing = readExistingManifest();
  const headBlob = gitShowHead(MANIFEST_RELATIVE_PATH);
  // why 要「有摘要」这一条：**旧 schema（无自校验摘要）的清单 = 修复前的物化产物**
  //   ⇒ 一律按物化改写处理（顺手升级到新 schema）。这与修复前的行为逐字一致（旧脚本本来
  //   就每次覆盖它），也让「修复前就已物化过的工作区」能升级到新口径 —— 否则它们会永远
  //   带着无摘要的旧清单 ⇒ 交付面判不出是不是物化改写 ⇒ 冤死延续。
  const workerModified = existing !== null
    && existing.raw !== headBlob
    && existing.hasDigest
    && !existing.selfConsistent;
  let manifestHidden = true;

  const manifest = { schemaVersion: 1, worldRoot: relative(REPO_ROOT, worldRoot) || worldRoot, files: [] };
  // why cacheRoot 进清单：消费方（contract-parity-check 等）按它解析副本落点；
  //   files[].path/source 保持 world 相对语义不变（按 path 豁免的消费方零适配）。
  manifest.cacheRoot = CACHE_ROOT;
  // 主仓根级「自有优先」判定（@since task_1798702136223_1）：主仓根级已有**自有**同名子项
  //   ⇒ 那份 World 副本不物化（主仓那份就是权威），并列位软链也不建 —— 不覆盖主仓自有文件。
  const serverOwnedRootItems = new Set(
    WORLD_ROOT_ITEMS.filter((itemRoot) => {
      const [root, item] = itemRoot.split('/');
      return serverOwnsRootItem(root, item);
    }),
  );
  const materialized = [];
  for (const rel of wanted) {
    const owner = WORLD_ROOT_ITEMS.find((itemRoot) => rel.startsWith(`${itemRoot}/`));
    if (owner && serverOwnedRootItems.has(owner)) {
      console.warn(`[sync-dev-fallback] 跳过 ${rel}：主仓根级已有自有子项 ${owner}（主仓那份优先，不覆盖）`);
      continue;
    }
    const from = join(worldRoot, rel);
    if (!existsSync(from)) continue;
    const to = join(cacheRoot, rel);
    // why 穿透守卫：缓存内某些子树是反向锚点（如 src/app -> 主仓 src/app）⇒ 往里复制
    //   会穿进主仓源码树。宁可少物化并点名（该面需迁移波次重新规划），不许写主仓活树。
    if (writesThroughSymlink(to, cacheRoot)) {
      console.warn(`[sync-dev-fallback] 跳过 ${rel}：缓存落点穿透锚点软链（不往主仓活树写副本）`);
      continue;
    }
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    manifest.files.push({ path: rel, source: rel });
    materialized.push(rel);
  }

  // ④ 根级并列位软链（@since task_1798702136223_1）：server 类型程序按**文本路径**解析
  //    World 副本里的相对 import ⇒ 落点是 `<仓根>/<根>/<子项>`（不是缓存路径）⇒
  //    物化完成后在主仓根建一条指回缓存的软链（字节仍只有缓存那一份）。
  const rootItemLinks = [];
  for (const itemRoot of WORLD_ROOT_ITEMS) {
    const [root, item] = itemRoot.split('/');
    const active = materialized.some((rel) => rel.startsWith(`${itemRoot}/`));
    if (!active) {
      if (removeOwnRootItemLink(root, item)) {
        console.log(`[sync-dev-fallback] 回收并列位软链 ${root}/${item}（World 那份已不再被引用）`);
      }
      continue;
    }
    const state = ensureRootItemLink(root, item);
    if (state === 'server-owned') {
      console.warn(`[sync-dev-fallback] 主仓根级 ${root}/${item} 是主仓自有 ⇒ 不建并列位软链`);
      continue;
    }
    if (state === 'no-target') continue;
    rootItemLinks.push(`${root}/${item}`);
    console.log(`[sync-dev-fallback] 并列位软链 ${root}/${item} -> ../${CACHE_ROOT}/${root}/${item}（${state}）`);
  }
  // 清单留痕：并列位软链是本脚本建的物化产物（未跟踪条目）⇒ 写进清单便于交付面核对。
  manifest.rootItemLinks = rootItemLinks;

  // ③ 主面软链（正向锚点）：主仓相对 import（../../hud/* 等）由此解析进缓存。
  //    实体目录（旧机制遗留）：全是未跟踪副本 ⇒ 整树换软链（副本已镜像进缓存）；
  //    混进主仓 tracked 源码 ⇒ 中止退出（不静默吞源码）。
  for (const dir of MAIN_FACE_SYMLINK_DIRS) {
    const face = dir.slice('src/'.length);
    const linkAbs = join(REPO_ROOT, dir);
    const expectedTarget = `../${CACHE_ROOT}/src/${face}`;
    let st = null;
    try {
      st = lstatSync(linkAbs);
    } catch {
      st = null;
    }
    if (st && st.isSymbolicLink()) {
      if (readlinkSync(linkAbs) === expectedTarget) continue;
      console.log(`[sync-dev-fallback] 重钉主面软链 ${dir}（原目标 ${readlinkSync(linkAbs)} → ${expectedTarget}）`);
      unlinkSync(linkAbs);
    } else if (st) {
      const owned = listFiles(linkAbs).filter((rel) => ownTracked.has(`${dir}/${rel}`));
      if (owned.length > 0) {
        console.error(`[sync-dev-fallback] ✗ ${dir} 里有主仓跟踪文件（${owned.length} 份）⇒ 不能换软链锚点（需迁移波次先处理）`);
        process.exitCode = 1;
        return;
      }
      rmSync(linkAbs, { recursive: true, force: true });
    }
    // why 缓存侧在位才建：该面 0 份副本时建链反而是无用软链（守卫临时仓的场景）。
    if (existsSync(join(cacheRoot, 'src', face))) {
      mkdirSync(dirname(linkAbs), { recursive: true });
      symlinkSync(expectedTarget, linkAbs, 'dir');
      console.log(`[sync-dev-fallback] 主面软链 ${dir} -> ${expectedTarget}`);
    }
  }

  // 来源 blob sha（可核对性）
  let worldSha = 'unknown';
  const blobShas = new Map();
  try {
    worldSha = execFileSync('git', ['-C', worldRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const ls = gitFiles(worldRoot, ['ls-files', '-s']) ?? '';
    for (const line of ls.split('\n')) {
      if (!line.trim()) continue;
      // why 只拆两段：`git ls-files -s` 的行格式是
      //   `<mode> <objectname> <stage>\t<path>` —— **一个 tab**，stage 在 meta 段里。
      //   拆三段（`[meta, , path]`）会把 path 取成 undefined ⇒ blob sha 永远是 null
      //   ⇒ 清单里「来源 blob sha」这一栏形同虚设（实测：286 条全是 null）。
      const [meta, path] = line.split('\t');
      const sha = meta?.split(/\s+/)[1];
      if (path && sha) blobShas.set(path, sha);
    }
  } catch { /* 对端不是 git 仓也不致命 */ }
  for (const entry of manifest.files) entry.sourceBlob = blobShas.get(entry.source) ?? null;
  manifest.worldCommit = worldSha;
  manifest.fileCount = manifest.files.length;
  // 物化拥有面声明：这份清单自身 = 物化流程改写的那个 tracked 文件（归物化拥有）。
  // 交付面（app/services/task-workspace-lifecycle-node.ts）按这份声明决定哪些路径
  //   要对 git 隐形 —— 权威来源就是这份清单本身。
  manifest.ownedTrackedFiles = [MANIFEST_RELATIVE_PATH];
  // 自校验摘要（写进清单）：交付面据此判定「这还是不是物化自己写的那份」。
  manifest.materializationDigest = computeMaterializationDigest(manifest);

  if (workerModified) {
    // 保留 worker 的有意改动 ⇒ 它照旧出现在改动清单里（需合同修订回路补授权后才可交付）。
    console.log(`[sync-dev-fallback] 清单已被他人改动（自校验摘要失配）⇒ 保留现状、不覆盖：${MANIFEST_RELATIVE_PATH}`);
    console.log('[sync-dev-fallback]   需要它进交付时请走合同修订回路补授权（.stratix-scratch/contract-question.json）');
    setSkipWorktree(MANIFEST_RELATIVE_PATH, false);
  } else {
    writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);
    // 纯物化改写 ⇒ 对 git 隐形（不进改动清单 / 不进任何提交）。
    // why 接住返回值：worktree gitdir 只读的环境打不上索引标记（本机实测）—— 日志要诚实，
    //   此场景由交付面按 ownedTrackedFiles + 摘要兜底豁免（归一化两态用例钉住该行为）。
    manifestHidden = setSkipWorktree(MANIFEST_RELATIVE_PATH, true);
    if (!manifestHidden) {
      console.warn('[sync-dev-fallback] ⚠ skip-worktree 未生效（索引只读？）⇒ 清单改动由交付面兜底豁免');
    }
  }

  // ---- 不写任何 git 忽略规则（重要）
  //
  // why 曾经试过写 <common-dir>/info/exclude 把物化副本藏起来，后来撤掉了：
  //   本仓有一条既有功能「派单写范围 × .gitignore 冲突预检」（src/stratix-gateway/mcp/tools/…）
  //   会**读仓库真实的忽略规则**来判断派单落点是否被忽略。
  //   在 info/exclude 里塞 /src/electron/ 这类规则，会让那两个守卫用例
  //   （task-deliverable-gitignore-preflight / task-precheck-shell-gitignore）变成假红
  //   —— 实测：加了规则 ⇒ 两个套件红；撤掉规则 ⇒ 两个套件绿。
  //   ⇒ 物化副本就以**未跟踪文件**的形态留在工作树里（dev 产物，不进 git、不进任何提交）。

  console.log(`[sync-dev-fallback] world 仓 = ${worldRoot} @ ${worldSha.slice(0, 8)}`);
  console.log(`[sync-dev-fallback] 已镜像 ${manifest.files.length} 份副本进 ${CACHE_ROOT}/ 缓存（不进 git）`);
  if (workerModified) {
    console.log(`[sync-dev-fallback] 物化清单 ${MANIFEST_RELATIVE_PATH} 保留了他人的改动 ⇒ 对 git 可见（照旧走写范围审计）`);
  } else if (!manifestHidden) {
    console.log(`[sync-dev-fallback] 物化清单 ${MANIFEST_RELATIVE_PATH} 本机索引只读 ⇒ skip-worktree 未生效（交付面兜底豁免）`);
  } else {
    console.log(`[sync-dev-fallback] 物化清单 ${MANIFEST_RELATIVE_PATH} 已对 git 隐形（skip-worktree）⇒ 不进改动清单 / 不进提交`);
    console.log(`[sync-dev-fallback]   要人工改这份清单：git update-index --no-skip-worktree -- ${MANIFEST_RELATIVE_PATH}`);
  }
}

main();
