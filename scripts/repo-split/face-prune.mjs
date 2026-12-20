/**
 * 文件职责：build-face **剪枝核心**（可测单元）—— 把「产物面剪枝」抽成迭代到不动点的纯逻辑。
 *
 * why 抽出来（R2 · mission_1797726637901_8）：
 *   R1 的 `--prune` 只跑**单趟**：保留判据 `runtimeRequired` 来自构建时全量 dist require 边
 *   （**含面→面边**）⇒ 被剪模块所依赖的其它面产物要等**下一趟**才变成孤儿。
 *   父会话在陈旧 dist 上实测：第 1 趟剪 56、第 2 趟剪 152、第 3 趟剪 78 ⇒ 多趟递减但
 *   **单命令内不收敛**（verify 报 world 归属残留 ⇒ exit 非 0）。
 *   ⇒ 本模块把剪枝改成**迭代到不动点**：循环【重算 dist require 边 → 剪本趟孤儿】，
 *     直到某一趟零删除；设趟数上限（DEFAULT_MAX_PRUNE_PASSES）防死循环，
 *     到上限仍有删除 ⇒ 返回 converged=false（**调用方必须报错退出，不许静默吞**）。
 *
 * 为什么是独立模块（而不是留在 backend-face.mjs 里 export）：
 *   jest 的 moduleFileExtensions 不含 mjs、ts-jest 的 transform 也不吃 .mjs
 *   （与 tests/contract/cli-face.test.ts、tests/sac-doctor.test.ts 同口径）
 *   ⇒ scripts 下的 .mjs 只能**子进程跑**才能被测。本模块 import 时**零副作用**
 *   （不读 manifest、不碰 dist）⇒ 子进程里造临时目录夹具即可直接调。
 *
 * 本模块只做「文件集合 + require 边」层面的纯逻辑，不认识 manifest / 面树 / 归属：
 *   哪些产物算「候选」（面产物）由调用方用 isCandidate 注入；
 *   产物怎么列（dist 全量 / 夹具全量）由调用方用 listFiles 注入。
 */

import fs from 'node:fs';
import path from 'node:path';

/** 剪枝趟数上限（防死循环）。到上限仍有删除 ⇒ 报错退出。 */
export const DEFAULT_MAX_PRUNE_PASSES = 64;

const REQUIRE_RE = /require\(\s*["']([^"']+)["']\s*\)/g;

/** 去掉注释再扫 require（口径同 pack-server.mjs：注释里的路径不算依赖）。 */
export function stripComments(source) {
  let out = '';
  let index = 0;
  let state = 'code';
  while (index < source.length) {
    const char = source[index];
    const pair = source.slice(index, index + 2);
    if (state === 'code') {
      if (pair === '//') { state = 'line'; index += 2; continue; }
      if (pair === '/*') { state = 'block'; index += 2; continue; }
      if (char === "'") { state = 'single'; out += char; index += 1; continue; }
      if (char === '"') { state = 'double'; out += char; index += 1; continue; }
      if (char === '`') { state = 'template'; out += char; index += 1; continue; }
      out += char; index += 1; continue;
    }
    if (state === 'line') {
      if (char === '\n') { state = 'code'; out += char; }
      index += 1; continue;
    }
    if (state === 'block') {
      if (pair === '*/') { state = 'code'; out += char; index += 2; continue; }
      index += 1; continue;
    }
    if (char === '\\') { out += source.slice(index, index + 2); index += 2; continue; }
    if ((state === 'single' && char === "'") || (state === 'double' && char === '"') || (state === 'template' && char === '`')) {
      out += char; state = 'code'; index += 1; continue;
    }
    out += char; index += 1;
  }
  return out;
}

/** 相对 require 解析：把 spec 解析成 rootDir 下的相对路径（解析不到 → null）。 */
export function resolveRelativeRequire(rootDir, fromRel, spec) {
  const base = path.normalize(path.join(rootDir, path.dirname(fromRel), spec));
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return path.relative(rootDir, candidate).split(path.sep).join('/');
    }
  }
  return null;
}

/**
 * 抽出源码里的 require 字面量（先去注释 ⇒ 注释里的路径不算依赖）。
 */
export function scanRequireSpecs(source) {
  const stripped = stripComments(source);
  const specs = [];
  REQUIRE_RE.lastIndex = 0;
  let match;
  while ((match = REQUIRE_RE.exec(stripped)) !== null) specs.push(match[1]);
  return specs;
}

/**
 * 产物全量静态 require 边 ⇒ 被运行期 require 的文件集合。
 * 只看 .js（.d.ts 是类型面，永远不会被 require）。
 */
export function computeRequiredSet(rootDir, files) {
  const required = new Set();
  for (const rel of files) {
    if (!rel.endsWith('.js')) continue;
    let code;
    try {
      code = fs.readFileSync(path.join(rootDir, rel), 'utf8');
    } catch {
      continue; // 竞态删除（文件已不在盘上）⇒ 跳过，不当依赖
    }
    for (const spec of scanRequireSpecs(code)) {
      if (!spec.startsWith('.')) continue;
      const target = resolveRelativeRequire(rootDir, rel, spec);
      if (target) required.add(target);
    }
  }
  return required;
}

/** 模块主干名：foo.js / foo.d.ts ⇒ foo。 */
export function moduleStem(rel) {
  return rel.replace(/\.d\.ts$/, '').replace(/\.js$/, '');
}

/** 按模块主干名分组（.js 与同名 .d.ts 是同一个模块单元）。 */
export function groupByModule(files) {
  const map = new Map();
  for (const rel of files) {
    const stem = moduleStem(rel);
    if (!map.has(stem)) map.set(stem, []);
    map.get(stem).push(rel);
  }
  return map;
}

/**
 * 一趟剪枝的**计划**（不落盘）：算出本趟该删与该留的文件。
 *
 * why 按「模块」而不是按文件判：
 *   .d.ts 永远不会被 require（类型面不是运行期依赖）⇒ 按文件判会把
 *   **运行期必需模块**的 .d.ts 剪掉 ⇒ 类型面出现悬空引用。
 *   ⇒ .js 被运行期 require ⇒ 整个模块（.js + .d.ts）都留；否则两个一起剪。
 */
export function planPrunePass({ files, required, isCandidate }) {
  const remove = [];
  const keep = [];
  const modules = groupByModule(files.filter((rel) => isCandidate(rel)));
  for (const [stem, groupFiles] of modules) {
    const runtimeRequired = groupFiles.some((file) => required.has(file));
    const siblings = [...groupFiles];
    for (const extra of [`${stem}.js`, `${stem}.d.ts`]) {
      if (!siblings.includes(extra) && files.includes(extra)) siblings.push(extra);
    }
    if (runtimeRequired) keep.push(...siblings);
    else remove.push(...siblings);
  }
  return { remove, keep };
}

/**
 * 迭代剪枝到不动点。
 *
 * 每趟：重算 require 边（基于**当前盘上**的文件）→ 剪本趟孤儿（候选且无人 require）。
 * 某趟零删除 ⇒ 已达不动点（converged=true）。
 * 达到 maxPasses 仍有删除 ⇒ converged=false（调用方**必须**报错退出）。
 *
 * @returns {{ converged: boolean, passes: Array<{pass: number, removed: string[]}>,
 *             totalRemoved: number, kept: string[], maxPasses: number }}
 */
export function pruneToFixpoint({
  rootDir,
  listFiles,
  isCandidate,
  removeFile = (rel) => fs.rmSync(path.join(rootDir, rel), { force: true }),
  computeRequired = computeRequiredSet,
  maxPasses = DEFAULT_MAX_PRUNE_PASSES,
  onPass = () => {},
}) {
  const passes = [];
  let totalRemoved = 0;
  let kept = [];

  for (let pass = 1; pass <= maxPasses; pass += 1) {
    const files = listFiles();
    const required = computeRequired(rootDir, files);
    const plan = planPrunePass({ files, required, isCandidate });

    const removed = [];
    for (const rel of plan.remove) {
      removeFile(rel);
      removed.push(rel);
    }

    passes.push({ pass, removed });
    totalRemoved += removed.length;
    kept = plan.keep;
    onPass({ pass, removed, removedCount: removed.length });

    if (removed.length === 0) {
      return { converged: true, passes, totalRemoved, kept, maxPasses };
    }
  }

  return { converged: false, passes, totalRemoved, kept, maxPasses };
}

/**
 * 未收敛时的报错文案（脚本与用例共用同一句 ⇒ 文案漂移会被用例抓到）。
 */
export function describeNonConvergence(result) {
  const last = result.passes[result.passes.length - 1];
  const removedInLast = last ? last.removed.length : 0;
  return (
    `剪枝未在 ${result.maxPasses} 趟内收敛（最后一趟仍剪掉 ${removedInLast} 个产物）` +
    ` ⇒ 报错退出（不许静默吞）`
  );
}
