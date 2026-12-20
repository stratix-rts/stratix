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
 * 纪律：
 *   1. **只读**对端仓 —— 本脚本不写 stratix-world 一个字节；
 *   2. 物化的副本**不进 git** —— 它们只是工作树里的未跟踪文件（dev 产物），
 *      任何提交都不会带上它们；仓内 .gitignore 与本地 info/exclude 都不动
 *      （why 不写忽略规则：本仓有「派单写范围 × .gitignore 冲突预检」功能会读真实忽略规则，
 *        往里塞规则会让它的两个守卫用例变假红）；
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
 *
 * 用法：
 *   node scripts/sync-dev-fallback.mjs                       # 缺省对端仓 = <本仓父目录>/stratix-world
 *   node scripts/sync-dev-fallback.mjs --world /path/to/stratix-world
 *   STRATIX_WORLD_PATH=/path/to/stratix-world node scripts/sync-dev-fallback.mjs
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

/** 需要物化的 World 面目录（相对仓库根）。 */
const WORLD_DIRS = ['src/electron', 'src/hud', 'src/world'];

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

  const wanted = worldFiles.filter((f) => {
    if (!WORLD_DIRS.some((d) => f === d || f.startsWith(`${d}/`))) return false;
    if (ownTracked.has(f)) return false;
    if (SKIP_PATTERNS.some((re) => re.test(f))) return false;
    return true;
  });

  // ---- 清掉上一次物化的残留（只清 World 面那几个目录里的「非跟踪文件」）
  for (const dir of WORLD_DIRS) {
    const abs = join(REPO_ROOT, dir);
    if (!existsSync(abs)) continue;
    for (const rel of listFiles(REPO_ROOT, dir)) {
      if (!ownTracked.has(rel) && !wanted.includes(rel)) rmSync(join(REPO_ROOT, rel), { force: true });
    }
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

  const manifest = { schemaVersion: 1, worldRoot: relative(REPO_ROOT, worldRoot) || worldRoot, files: [] };
  for (const rel of wanted) {
    const from = join(worldRoot, rel);
    if (!existsSync(from)) continue;
    const to = join(REPO_ROOT, rel);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(from, to);
    manifest.files.push({ path: rel, source: rel });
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
    setSkipWorktree(MANIFEST_RELATIVE_PATH, true);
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
  console.log(`[sync-dev-fallback] 已物化 ${manifest.files.length} 份 World 面副本（不进 git）`);
  if (workerModified) {
    console.log(`[sync-dev-fallback] 物化清单 ${MANIFEST_RELATIVE_PATH} 保留了他人的改动 ⇒ 对 git 可见（照旧走写范围审计）`);
  } else {
    console.log(`[sync-dev-fallback] 物化清单 ${MANIFEST_RELATIVE_PATH} 已对 git 隐形（skip-worktree）⇒ 不进改动清单 / 不进提交`);
    console.log(`[sync-dev-fallback]   要人工改这份清单：git update-index --no-skip-worktree -- ${MANIFEST_RELATIVE_PATH}`);
  }
}

main();
