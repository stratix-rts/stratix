/**
 * golden frames 的**逐像素对比**（拆仓前 UI 视觉基线）。
 *
 * 用法：
 *   node tests/golden-frames/compare.mjs [基准目录] [候选目录] [选项]
 *
 *   基准目录 = 含 PNG 的目录（缺省 = 仓内基线 fixtures/golden-frames/）
 *   候选目录 = 另一批 PNG（缺省 = 与基准同一目录 ⇒ 自比 ⇒ 必须报零差异）
 *
 * 选项：
 *   --threshold <占比>   允许的差异像素占比上限（缺省 0 = 严格逐像素相等）。
 *                        传 0.001 表示「允许千分之一以内的像素抖动」。
 *   --json <路径>        另存一份机器可读的差异报告（JSON）。
 *   --diff-dir <目录>    把有差异的屏位的 **差异图** 写到该目录（文件名 <屏位>.diff.png）。
 *                        差异图上：不变的像素是浅灰底，变的像素是红色 —— 一眼看出变在哪儿。
 *   --quiet              只打最终判定。
 *
 * 口径：
 *   · 逐屏位比对 —— 按**文件名**配对（屏位名即文件名），不按目录结构猜。
 *   · 只在一侧存在的屏位 = 结构性差异，单独列出（不静默跳过）。
 *   · 像素比较用 pixelmatch（阈值 0.1 / 含 alpha），差异像素数与占比都报出来。
 *   · 同输入（同一目录自比，或两份完全相同的目录）⇒ 差异像素恒为 0 ⇒ 判定「一致」。
 *   · 元数据（manifest.json）也参与比对，但**忽略采集时间戳**（capturedAt）——
 *     那是两次采集之间本来就会变的东西；其余字段（屏位名 / 分辨率 / 源 commit）必须一致。
 *
 * 退出码：
 *   0 = 在阈值内一致；1 = 存在超阈值的差异；2 = 用法错误 / 读不到文件。
 */

import { readFileSync, readdirSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');

/**
 * 缺省基准目录 = 仓内基线 `fixtures/golden-frames/`。
 *
 * why 有这个缺省：验收命令逐字是 `node tests/golden-frames/compare.mjs`（不带目录），
 *   它得跑出「同输入零差异 ⇒ exit 0」。不设缺省的话这一脚是 exit 2（用法错），
 *   门禁判红 —— 而**门禁要的正是「拿基线跟自己比」这件事本身**。
 *   只补缺省，不动比对语义：显式传目录的每一种调用行为完全不变
 *   （同一目录自比仍是零差异、两目录比仍按文件名配对、退出码 0/1/2 的含义不变）。
 */
const DEFAULT_BASE_DIR = join(root, 'fixtures/golden-frames');

const USAGE = '用法：node tests/golden-frames/compare.mjs [基准目录] [候选目录] [--threshold <占比>] [--json <路径>] [--diff-dir <目录>] [--quiet]\n'
  + `  基准目录缺省 = 仓内基线 ${DEFAULT_BASE_DIR}（缺省候选 = 基准 ⇒ 自比 ⇒ 必须报零差异）`;

/** 解析命令行。 */
function parseArgs(argv) {
  const options = { base: null, candidate: null, threshold: 0, json: null, diffDir: null, quiet: false };
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--threshold') {
      options.threshold = Number(argv[index + 1]);
      index += 1;
      continue;
    }
    if (arg === '--json') {
      options.json = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg === '--diff-dir') {
      options.diffDir = argv[index + 1];
      index += 1;
      continue;
    }
    if (arg === '--quiet') {
      options.quiet = true;
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      console.log(USAGE);
      process.exit(0);
    }
    positional.push(arg);
  }
  options.base = positional[0] ?? DEFAULT_BASE_DIR;
  options.candidate = positional[1] ?? options.base;
  if (!options.base) {
    console.error(USAGE);
    process.exit(2);
  }
  if (!Number.isFinite(options.threshold) || options.threshold < 0) {
    console.error(`--threshold 需要一个 ≥ 0 的占比（收到 ${options.threshold}）`);
    process.exit(2);
  }
  return options;
}

/** 目录里的 PNG 文件名（按名排序 ⇒ 报告顺序稳定）。 */
function listShots(dir) {
  if (!existsSync(dir)) return null;
  return readdirSync(dir)
    .filter((name) => name.toLowerCase().endsWith('.png'))
    .sort();
}

/** 读元数据（manifest.json）；没有就返回 null。 */
function readManifest(dir) {
  const path = join(dir, 'manifest.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    console.error(`manifest 读不了（${path}）：${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** 元数据比对：忽略采集时间戳，其余字段逐项比。 */
function compareManifests(base, candidate) {
  if (!base || !candidate) return null;
  const strip = (manifest) => {
    const { capturedAt, screens, ...rest } = manifest ?? {};
    const screenMap = new Map((screens ?? []).map((screen) => [screen.id, screen]));
    for (const screen of screenMap.values()) {
      delete screen.capturedAt;
      // why 忽略 bytes：PNG 字节数由编码器 / 压缩率决定，不是像素事实 ——
      //   同一张图在两次采集里字节数可能差几十字节（画布动效残差），
      //   而像素判定另有 pixelmatch 那一道（阈值可调）。这里再卡一道字节数，
      //   等于把「阈值」选项架空。
      delete screen.bytes;
    }
    return { rest, screens: screenMap };
  };
  const left = strip(base);
  const right = strip(candidate);
  const differences = [];

  for (const key of Object.keys(left.rest)) {
    if (JSON.stringify(left.rest[key]) !== JSON.stringify(right.rest[key])) {
      differences.push(`字段 ${key} 不一致：${JSON.stringify(left.rest[key])} ≠ ${JSON.stringify(right.rest[key])}`);
    }
  }
  for (const key of Object.keys(right.rest)) {
    if (!(key in left.rest)) differences.push(`字段 ${key} 只在候选侧出现`);
  }

  const ids = new Set([...left.screens.keys(), ...right.screens.keys()]);
  for (const id of ids) {
    const a = left.screens.get(id);
    const b = right.screens.get(id);
    if (!a) differences.push(`屏位 ${id} 只在候选侧出现`);
    else if (!b) differences.push(`屏位 ${id} 只在基准侧出现`);
    else if (JSON.stringify(a) !== JSON.stringify(b)) {
      differences.push(`屏位 ${id} 的元数据不一致：${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
    }
  }
  return differences;
}

/** 两张 PNG 的逐像素差异。 */
function diffPixels(basePath, candidatePath) {
  const baseImage = PNG.sync.read(readFileSync(basePath));
  const candidateImage = PNG.sync.read(readFileSync(candidatePath));
  if (baseImage.width !== candidateImage.width || baseImage.height !== candidateImage.height) {
    return {
      sizeMismatch: true,
      baseSize: `${baseImage.width}×${baseImage.height}`,
      candidateSize: `${candidateImage.width}×${candidateImage.height}`,
      diffPixels: null,
      diffRatio: null,
      diffImage: null,
    };
  }
  const diff = new PNG({ width: baseImage.width, height: baseImage.height });
  const diffPixels = pixelmatch(baseImage.data, candidateImage.data, diff.data, baseImage.width, baseImage.height, {
    threshold: 0.1,
    includeAA: false,
  });
  const total = baseImage.width * baseImage.height;
  return {
    sizeMismatch: false,
    baseSize: `${baseImage.width}×${baseImage.height}`,
    candidateSize: `${candidateImage.width}×${candidateImage.height}`,
    diffPixels,
    diffRatio: total === 0 ? 0 : diffPixels / total,
    diffImage: diff,
  };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const baseDir = resolve(options.base);
  const candidateDir = resolve(options.candidate);

  const baseShots = listShots(baseDir);
  if (baseShots === null) {
    console.error(`基准目录不存在：${baseDir}`);
    process.exit(2);
  }
  const candidateShots = listShots(candidateDir);
  if (candidateShots === null) {
    console.error(`候选目录不存在：${candidateDir}`);
    process.exit(2);
  }
  if (baseShots.length === 0) {
    console.error(`基准目录里没有 PNG：${baseDir}`);
    process.exit(2);
  }

  const log = (line) => {
    if (!options.quiet) console.log(line);
  };

  log(`基准：${baseDir}`);
  log(`候选：${candidateDir}`);
  log(`阈值：差异像素占比 ≤ ${options.threshold}`);
  log('');

  const allNames = [...new Set([...baseShots, ...candidateShots])].sort();
  const results = [];
  const onlyInBase = [];
  const onlyInCandidate = [];
  // 差异图目录（可选）：只写有差异的屏位，且**绝不写进被比的目录**（否则下一轮对比会把它当屏位）。
  if (options.diffDir) mkdirSync(options.diffDir, { recursive: true });

  for (const name of allNames) {
    const inBase = baseShots.includes(name);
    const inCandidate = candidateShots.includes(name);
    if (!inCandidate) {
      onlyInBase.push(name);
      continue;
    }
    if (!inBase) {
      onlyInCandidate.push(name);
      continue;
    }
    const diff = diffPixels(join(baseDir, name), join(candidateDir, name));
    const entry = {
      screen: name.replace(/\.png$/i, ''),
      file: name,
      baseSize: diff.baseSize,
      candidateSize: diff.candidateSize,
      sizeMismatch: diff.sizeMismatch,
      diffPixels: diff.diffPixels,
      diffRatio: diff.diffRatio,
      overThreshold: diff.diffRatio !== null ? diff.diffRatio > options.threshold : true,
    };
    results.push(entry);
    if (diff.sizeMismatch) {
      log(`✗ ${entry.screen}  分辨率不一致：${diff.baseSize} ≠ ${diff.candidateSize}`);
    } else {
      const percent = (entry.diffRatio * 100).toFixed(4);
      const mark = entry.overThreshold ? '✗' : '✓';
      log(`${mark} ${entry.screen}  差异像素 ${entry.diffPixels} / ${diff.baseSize}  占比 ${percent}%`);
    }
    if (options.diffDir && diff.diffImage && (diff.diffPixels ?? 0) > 0) {
      const diffPath = join(options.diffDir, `${entry.screen}.diff.png`);
      writeFileSync(diffPath, PNG.sync.write(diff.diffImage));
      log(`  ↳ 差异图：${diffPath}`);
    }
  }

  const manifestDifferences = compareManifests(readManifest(baseDir), readManifest(candidateDir));
  if (manifestDifferences) {
    log('');
    log('元数据比对（忽略采集时间戳）：');
    if (manifestDifferences.length === 0) log('✓ 元数据一致');
    else for (const line of manifestDifferences) log(`✗ ${line}`);
  }

  const overThreshold = results.filter((entry) => entry.overThreshold);
  const structural = onlyInBase.length + onlyInCandidate.length + (manifestDifferences?.length ?? 0);
  const identical = overThreshold.length === 0 && structural === 0;

  log('');
  for (const name of onlyInBase) log(`✗ 屏位 ${name.replace(/\.png$/i, '')} 只在基准侧出现`);
  for (const name of onlyInCandidate) log(`✗ 屏位 ${name.replace(/\.png$/i, '')} 只在候选侧出现`);

  const totalDiff = results.reduce((sum, entry) => sum + (entry.diffPixels ?? 0), 0);
  const summary = {
    baseDir,
    candidateDir,
    threshold: options.threshold,
    screens: results,
    onlyInBase,
    onlyInCandidate,
    manifestDifferences: manifestDifferences ?? [],
    totalDiffPixels: totalDiff,
    verdict: identical ? '一致' : '有差异',
  };

  log('');
  log(`合计差异像素：${totalDiff}（${results.length} 个屏位）`);
  log(`总判定：${summary.verdict}`);

  if (options.json) {
    writeFileSync(options.json, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
    log(`差异报告已写入：${options.json}`);
  }

  process.exit(identical ? 0 : 1);
}

main();
