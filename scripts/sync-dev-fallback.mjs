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
 *   4. 每份副本记进 `__dev_fallback__/MANIFEST.json`（来源路径 + 来源 blob sha）⇒ 可逐条核对。
 *
 * 用法：
 *   node scripts/sync-dev-fallback.mjs                       # 缺省对端仓 = <本仓父目录>/stratix-world
 *   node scripts/sync-dev-fallback.mjs --world /path/to/stratix-world
 *   STRATIX_WORLD_PATH=/path/to/stratix-world node scripts/sync-dev-fallback.mjs
 */

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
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
const MANIFEST_PATH = join(REPO_ROOT, 'scripts', 'repo-split', 'dev-fallback-manifest.json');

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
  writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);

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
}

main();
