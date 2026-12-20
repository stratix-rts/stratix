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
 *             （剪枝前先跑 dist 全量静态 require 闭包，被任何产物 require 的文件一律不删 ⇒ 运行期零风险）
 *   --verify  产物面复算：全 dist 面扫描 + 入口闭包复算，断言 0 命中（world=0 口径同 mission_78）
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

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..', '..');
const MANIFEST_PATH = path.join(ROOT, 'scripts/repo-split/manifest.json');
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
function validateFaceTrees(manifest, faceSet) {
  const problems = [];
  const manifestPaths = new Set(manifest.files.map((f) => f.path));
  const diskFiles = collectSrcFiles(SRC_DIR);
  const onDisk = new Set(diskFiles);

  for (const tree of FACE_TREES) {
    const serverInside = manifest.files.filter(
      (f) => f.path.startsWith(tree) && f.ownership === 'server',
    );
    for (const f of serverInside) {
      problems.push(`面树 ${tree} 内有 server 归属文件 ${f.path} ⇒ 排除它会越界踢出服务端文件`);
    }
    const unknown = diskFiles.filter((p) => p.startsWith(tree) && !manifestPaths.has(p));
    for (const p of unknown) {
      problems.push(`面树 ${tree} 内的 ${p} 不在 manifest 里 ⇒ 归属未知（先补 manifest 再生成排除面）`);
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
  return { problems, drifted, driftedInTree, driftedOutside, onDisk };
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

/** dist 相对路径 → 归属标签（manifest 命中优先；漂移文件按面树规则兜底）。 */
function classify(distRel) {
  const rel = distRel.replace(/^dist\//, '').replace(/\.d\.ts$/, '.ts').replace(/\.js$/, '.ts');
  const src = `src/${rel}`;
  const hit = ownership.get(src);
  if (hit) return { src, ownership: hit, manifestHit: true };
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

/** 去掉注释再扫 require（口径同 pack-server.mjs：注释里的路径不算依赖）。 */
function stripComments(source) {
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

const REQUIRE_RE = /require\(\s*["']([^"']+)["']\s*\)/g;

function resolveRelative(fromDir, spec) {
  const base = path.normalize(path.join(ROOT, fromDir, spec));
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return relPath(candidate);
  }
  return null;
}

/**
 * dist 全量静态 require 边：谁在运行期 require 谁。
 * 返回 { required: Set<dist 相对路径>, edges: [[from, to], ...] }。
 */
function computeRuntimeEdges(distFiles) {
  const required = new Set();
  const edges = [];
  for (const rel of distFiles) {
    if (!rel.endsWith('.js')) continue;
    if (rel.startsWith('dist/frontend/')) continue;
    const code = stripComments(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    REQUIRE_RE.lastIndex = 0;
    let match;
    while ((match = REQUIRE_RE.exec(code)) !== null) {
      const spec = match[1];
      if (!spec.startsWith('.')) continue;
      const target = resolveRelative(path.dirname(rel), spec);
      if (!target) continue;
      edges.push([rel, target]);
      required.add(target);
    }
  }
  return { required, edges };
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
    REQUIRE_RE.lastIndex = 0;
    let match;
    while ((match = REQUIRE_RE.exec(code)) !== null) {
      const spec = match[1];
      if (!spec.startsWith('.')) continue;
      const target = resolveRelative(path.dirname(rel), spec);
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
const validation = validateFaceTrees(manifest, faceSet);

function reportValidation() {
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
  const dropped = [...inherited].filter((r) => !faceSet.has(r) && !roots.has(r));
  for (const r of dropped.slice(0, 20)) problems.push(`服务端文件被踢出构建 roots：${r}`);
  if (dropped.length > 20) problems.push(`…（被踢出共 ${dropped.length} 条）`);

  if (problems.length > 0) {
    console.error(`构建面漂移门禁失败（${problems.length} 项）：`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log(
    `构建面漂移门禁通过：排除区块 ${excludeList.length} 条与 manifest 派生值逐条一致；` +
      `roots ${roots.size} 条中面文件 0 条、服务端文件未被踢出。`,
  );
}

/** --prune：把 dist/ 里的面文件（运行期不需要的）删掉。 */
function runPrune() {
  if (!reportValidation()) process.exit(1);
  const distFiles = listDistFiles();
  const { required } = computeRuntimeEdges(distFiles);
  const candidates = distFiles.filter((rel) => faceSet.has(classify(rel).src));
  const removed = new Set();
  const kept = new Set();
  // 按「模块」分组处理：.js 与同名 .d.ts 是一个单元 ——
  //   .js 被运行期 require ⇒ 整个模块（含 .d.ts）必须留；否则两个一起剪。
  //   why 不按文件判：.d.ts 永远不会被 require（类型面不是运行期依赖），
  //   按文件判会把运行期必需模块的 .d.ts 剪掉 ⇒ 类型面出现悬空引用。
  const byModule = new Map();
  for (const rel of candidates) {
    const stem = rel.replace(/\.d\.ts$/, '').replace(/\.js$/, '');
    if (!byModule.has(stem)) byModule.set(stem, []);
    byModule.get(stem).push(rel);
  }
  for (const [stem, files] of byModule) {
    const runtimeRequired = files.some((f) => required.has(f));
    const siblings = [...files, `${stem}.d.ts`, `${stem}.js`].filter(
      (f, i, arr) => arr.indexOf(f) === i && fs.existsSync(path.join(ROOT, f)),
    );
    for (const sibling of siblings) {
      if (runtimeRequired) {
        kept.add(sibling);
        continue;
      }
      fs.rmSync(path.join(ROOT, sibling), { force: true });
      removed.add(sibling);
    }
  }
  const removedList = [...removed].sort();
  const keptList = [...kept].sort();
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
  if (removedList.length > 0) {
    console.log(
      `剪掉 ${removedList.length} 个面产物（运行期无引用）：${removedList.slice(0, 12).join(', ')}` +
        `${removedList.length > 12 ? ' …' : ''}`,
    );
  } else {
    console.log('剪枝：无面产物需要剪掉（产物面已干净）');
  }
  if (keptList.length > 0) {
    console.log(
      `保留 ${keptList.length} 个面产物（被产物 require ⇒ 运行期必需）：${keptList.join(', ')}`,
    );
  }
}

/** --verify：产物面复算 + 断言（world=0 口径同 mission_78）。 */
function runVerify() {
  if (!reportValidation()) process.exit(1);
  const distFiles = listDistFiles();
  const worldHits = [];
  const faceHits = [];
  const unknown = [];
  for (const rel of distFiles) {
    const info = classify(rel);
    if (info.ownership === 'stratix-world') worldHits.push(rel);
    else if (faceSet.has(info.src)) faceHits.push(rel);
    if (!info.manifestHit && !manifestPathInManifest.has(info.src)) unknown.push(rel);
  }

  const closure = computeEntryClosure(SERVER_ENTRY);
  const closureByOwnership = { server: 0, 'stratix-world': 0, contracts: 0 };
  for (const rel of closure) {
    const info = classify(rel);
    closureByOwnership[info.ownership] = (closureByOwnership[info.ownership] ?? 0) + 1;
  }

  console.log('--- 产物面复算（dist/ 全量扫描）---');
  console.log(`dist 文件（后端构建面区）: ${distFiles.length}`);
  console.log(`  world 归属命中: ${worldHits.length}${worldHits.length ? ` -> ${worldHits.join(', ')}` : ''}`);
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
  if (worldHits.length > 0) problems.push(`产物面仍有 world 归属文件 ${worldHits.length} 个：${worldHits.slice(0, 10).join(', ')}`);
  if (closureByOwnership['stratix-world'] > 0) {
    problems.push(`入口闭包 world≠0（${closureByOwnership['stratix-world']} 个）`);
  }
  // 面树路径命中必须全部是「运行期必需」的文件（被产物 require）
  const { required } = computeRuntimeEdges(distFiles);
  // 面树路径命中按「模块」判定：模块的 .js 被运行期 require ⇒ 该模块（.js + .d.ts）整体豁免
  const faceModules = new Map();
  for (const rel of faceHits) {
    const stem = rel.replace(/\.d\.ts$/, '').replace(/\.js$/, '');
    if (!faceModules.has(stem)) faceModules.set(stem, []);
    faceModules.get(stem).push(rel);
  }
  for (const [stem, files] of faceModules) {
    const runtimeRequired = files.some((f) => required.has(f));
    if (!runtimeRequired) {
      problems.push(`面树路径产物 ${files.join(', ')} 运行期无引用 ⇒ 应当被剪掉`);
      continue;
    }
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
  console.log('产物面复算通过：world=0、入口闭包 world=0、面树路径命中皆为运行期必需。');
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
