#!/usr/bin/env node
/**
 * 文件职责：**跨仓契约字节级一致性核对**（拆仓收尾 · 契约验证）。
 *
 * 背景（为什么需要这条独立于 jest 的检查）：
 *   拆仓后「契约测试两侧都过」有两种含义，缺一不可 ——
 *     ① **断言**两侧都过：`packages/contracts/tests/contracts.test.ts` 在两个仓各跑一遍；
 *     ② **被断言的东西**真的是同一份：两仓消费的是同一个 `@stratix/contracts` 源码。
 *   ① 只保证「各自的断言都绿」，不保证「断言的是同一份契约」——
 *   两边各自漂移、但各自内部自洽时，两边照样全绿。② 才是真正的「同一事实源」。
 *
 * 本脚本核对四件事（全部只读）：
 *   1. **契约测试文件逐字节相同**：server 仓的 `packages/contracts/tests/contracts.test.ts`
 *      与 World 仓的那一份 sha256 必须一致（World 仓放行 `packages/contracts/tests/` 专门为此）。
 *   2. **契约包源码逐字节相同**：World 仓工作树里物化过来的 `packages/contracts/src/**`
 *      与 server 仓的同名文件 sha256 必须一致（物化脚本是逐字复制，理论上恒等；
 *      这条核对是**对物化脚本的回归守卫** —— 哪天它开始改写字节，这里立刻红）。
 *   3. **解析口径同源**：两仓的 tsconfig `paths` 与 jest `moduleNameMapper` 都把
 *      `@stratix/contracts` 指到 `packages/contracts/src/index.ts`（**源码**口径，不走 dist 产物）。
 *   4. **dev 回退树可核对**：server 仓 `scripts/repo-split/dev-fallback-manifest.json` 里
 *      每一条的 `sourceBlob` 必须同时等于 ① World 仓对应路径的**跟踪 blob**
 *      ② server 仓工作树里那份物化副本的**实际内容哈希**（`git hash-object`）。
 *      ⇒ 「主仓工作树里跑的确实是 World 仓的那份源码」这条断言变成**逐条可验**的事实，
 *      而不是「物化脚本说是就是」。
 *
 * 用法：
 *   node scripts/repo-split/contract-parity-check.mjs [--world <stratix-world 仓路径>]
 *   STRATIX_WORLD_PATH=/path/to/stratix-world node scripts/repo-split/contract-parity-check.mjs
 *
 * 退出码：0 = 三项全过；1 = 有不一致（逐条点名）；2 = 用法 / IO 错误。
 */

import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');

/** 契约包的源码根（server 仓内相对路径）。 */
const CONTRACTS_SRC = 'packages/contracts/src';
/** 契约包自己的用例（两仓各存一份，必须逐字节相同）。 */
const CONTRACTS_TEST = 'packages/contracts/tests/contracts.test.ts';

function parseArgs(argv) {
  // [订阅契约 §6 · 契约消费点] 初值 = 契约传递键（服务从 world manifest 解出后经 env 交给脚本；服务侧不读此键）。
  const out = { world: process.env.STRATIX_WORLD_PATH || '' };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--world') out.world = argv[i + 1] ?? '';
    else if (argv[i] === '--help' || argv[i] === '-h') out.help = true;
  }
  return out;
}

/**
 * 定位 World 仓。
 * 候选顺序与 scripts/sync-dev-fallback.mjs 保持一致（同一个「对端仓在哪」的约定不许两处各写一套）。
 * [订阅契约 docs/design/world-subscription-contract.md §6/§7] env 那条是**契约消费点**（见 parseArgs）；
 *   两条目录候选只是**本机开发兜底**，不是服务 reach-in —— 是否改读 .stratix/world-manifest.json 归 world 侧执行单裁决（§7）。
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
  return null;
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** 递归列目录下的文件（相对路径）。 */
function listFiles(rootDir, relBase = '') {
  const abs = join(rootDir, relBase);
  if (!existsSync(abs)) return [];
  const out = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listFiles(rootDir, rel));
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

/**
 * 从一份 json / js 配置文本里抠出某个别名的解析目标（粗粒度够用即可）。
 * 键的写法有两种，都要认：
 *   · tsconfig paths：`"@stratix/contracts": ["packages/contracts/src/index.ts"]`
 *   · jest moduleNameMapper：`'^@stratix/contracts$': '<rootDir>/packages/contracts/src/index.ts'`（键是正则）
 */
function aliasTargets(text, alias) {
  const out = [];
  const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const key = `["'](?:\\^)?${escaped}(?:\\$)?["']`;
  const re = new RegExp(`${key}\\s*:\\s*\\[?\\s*["']([^"']+)["']`, 'g');
  let m;
  while ((m = re.exec(text)) !== null) out.push(m[1]);
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法: node scripts/repo-split/contract-parity-check.mjs [--world <stratix-world 仓路径>]');
    return;
  }

  const worldRoot = resolveWorldRoot(args.world);
  if (!worldRoot) {
    console.error('[contract-parity] 找不到 stratix-world 仓');
    console.error('  候选顺序：--world <path> → STRATIX_WORLD_PATH → <本仓>/stratix-world → <本仓父目录>/stratix-world');
    process.exitCode = 2;
    return;
  }

  const failures = [];
  const notes = [];

  // ---- 1) 契约测试文件逐字节相同
  const localTest = join(REPO_ROOT, CONTRACTS_TEST);
  const worldTest = join(worldRoot, CONTRACTS_TEST);
  if (!existsSync(localTest)) {
    failures.push(`server 仓缺契约用例：${CONTRACTS_TEST}`);
  } else if (!existsSync(worldTest)) {
    failures.push(`World 仓缺契约用例：${CONTRACTS_TEST}（.gitignore 需放行 packages/contracts/tests/）`);
  } else {
    const a = sha256(localTest);
    const b = sha256(worldTest);
    if (a !== b) failures.push(`契约用例两侧不是同一份：server=${a.slice(0, 16)} world=${b.slice(0, 16)}`);
    else notes.push(`契约用例两侧同一份（sha256 ${a.slice(0, 16)}…）：${CONTRACTS_TEST}`);
  }

  // ---- 2) 契约包源码逐字节相同
  const worldSrc = join(worldRoot, CONTRACTS_SRC);
  if (!existsSync(worldSrc)) {
    failures.push(`World 仓没物化契约包源码：${CONTRACTS_SRC}（先跑 npm run sync:dev-fallback）`);
  } else {
    const files = listFiles(join(REPO_ROOT, CONTRACTS_SRC));
    let same = 0;
    for (const rel of files) {
      const a = join(REPO_ROOT, CONTRACTS_SRC, rel);
      const b = join(worldSrc, rel);
      if (!existsSync(b)) {
        failures.push(`World 仓缺契约源码：${CONTRACTS_SRC}/${rel}`);
        continue;
      }
      if (sha256(a) !== sha256(b)) {
        failures.push(`契约源码两侧字节不同：${CONTRACTS_SRC}/${rel}`);
        continue;
      }
      same += 1;
    }
    if (same === files.length && files.length > 0) {
      notes.push(`契约包源码两侧逐字节相同（${same}/${files.length} 个文件）：${CONTRACTS_SRC}/**`);
    }
  }

  // ---- 3) 解析口径同源（tsconfig paths + jest moduleNameMapper）
  const alias = '@stratix/contracts';
  const localTs = readFileSync(join(REPO_ROOT, 'tsconfig.json'), 'utf8');
  const worldTs = readFileSync(join(worldRoot, 'tsconfig.json'), 'utf8');
  const localTsTargets = aliasTargets(localTs, alias);
  const worldTsTargets = aliasTargets(worldTs, alias);
  if (localTsTargets.length === 0 || worldTsTargets.length === 0) {
    failures.push(`tsconfig 里找不到 ${alias} 的 paths 映射（server=${localTsTargets.join(',') || '无'} world=${worldTsTargets.join(',') || '无'}）`);
  } else if (localTsTargets[0] !== worldTsTargets[0]) {
    failures.push(`${alias} 的解析口径两侧不一致：server=${localTsTargets[0]} world=${worldTsTargets[0]}`);
  } else {
    notes.push(`${alias} 的 tsconfig paths 两侧同源：${localTsTargets[0]}`);
  }

  const localJest = readFileSync(join(REPO_ROOT, 'jest.config.js'), 'utf8');
  const worldJest = readFileSync(join(worldRoot, 'jest.config.js'), 'utf8');
  const localMapper = aliasTargets(localJest, alias);
  const worldMapper = aliasTargets(worldJest, alias);
  if (localMapper.length === 0 || worldMapper.length === 0) {
    failures.push(`jest moduleNameMapper 里找不到 ${alias}（server=${localMapper.join(',') || '无'} world=${worldMapper.join(',') || '无'}）`);
  } else if (localMapper[0].replace('<rootDir>/', '') !== worldMapper[0].replace('<rootDir>/', '')) {
    failures.push(`${alias} 的 jest 映射两侧不一致：server=${localMapper[0]} world=${worldMapper[0]}`);
  } else {
    notes.push(`${alias} 的 jest 映射两侧同源：${localMapper[0]}`);
  }

  // ---- 4) dev 回退树可核对（清单 blob ↔ World 仓跟踪 blob ↔ 工作树实际内容）
  const manifestPath = join(REPO_ROOT, 'scripts', 'repo-split', 'dev-fallback-manifest.json');
  if (!existsSync(manifestPath)) {
    failures.push('缺 dev 回退清单：scripts/repo-split/dev-fallback-manifest.json（先跑 npm run sync:dev-fallback）');
  } else {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const entries = Array.isArray(manifest.files) ? manifest.files : [];
    if (entries.length === 0) {
      failures.push('dev 回退清单里没有条目');
    } else {
      // World 仓的跟踪 blob（`git ls-files -s`：`<mode> <sha> <stage>\t<path>`）
      const worldBlobs = new Map();
      const ls = execFileSync('git', ['-C', worldRoot, 'ls-files', '-s'], { encoding: 'utf8', maxBuffer: 1 << 28 });
      for (const line of ls.split('\n')) {
        if (!line.trim()) continue;
        const [meta, path] = line.split('\t');
        const sha = meta?.split(/\s+/)[1];
        if (path && sha) worldBlobs.set(path, sha);
      }
      let ok = 0;
      for (const entry of entries) {
        if (!entry.sourceBlob) {
          failures.push(`回退清单缺来源 blob sha：${entry.path}（清单生成逻辑可能又坏了）`);
          continue;
        }
        const worldBlob = worldBlobs.get(entry.source);
        if (worldBlob !== entry.sourceBlob) {
          failures.push(`回退清单与 World 仓跟踪 blob 不一致：${entry.path}`);
          continue;
        }
        // 副本落点 = 缓存目录（@since task_1798265281839_67，清单顶层 cacheRoot 声明）；
        //   旧清单无该字段 ⇒ 按 '.dev-fallback' 缺省（与 sync 的 CACHE_ROOT 同源）。
        const abs = join(REPO_ROOT, manifest.cacheRoot ?? '.dev-fallback', entry.path);
        if (!existsSync(abs)) {
          failures.push(`回退副本不在工作树里：${entry.path}`);
          continue;
        }
        const actual = execFileSync('git', ['hash-object', '--', abs], { encoding: 'utf8' }).trim();
        if (actual !== entry.sourceBlob) {
          failures.push(`回退副本内容与来源 blob 不一致：${entry.path}`);
          continue;
        }
        ok += 1;
      }
      if (ok === entries.length) {
        notes.push(`dev 回退树逐条可核对（${ok}/${entries.length} 条：清单 blob = World 仓跟踪 blob = 工作树内容哈希）`);
      }
    }
  }

  // ---- 输出
  console.log(`[contract-parity] server 仓 = ${REPO_ROOT}`);
  console.log(`[contract-parity] World 仓  = ${worldRoot}`);
  for (const note of notes) console.log(`  ✓ ${note}`);
  if (failures.length > 0) {
    for (const f of failures) console.error(`  ✗ ${f}`);
    console.error(`[contract-parity] 不一致 ${failures.length} 项`);
    process.exitCode = 1;
    return;
  }
  console.log('[contract-parity] 四项核对全过 —— 两仓消费的是同一份契约，回退树逐条可核对。');
}

main();
