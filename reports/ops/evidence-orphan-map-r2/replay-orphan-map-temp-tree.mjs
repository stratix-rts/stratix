#!/usr/bin/env node
/**
 * 文件职责：**R2 临时树孤儿 map 场景复演器**（R2 · mission_1797741538213_8）。
 *
 * why 单独造一个复演器（而不是只跑 jest）：
 *   R1 的 jest 回归（tests/contract/backend-face-orphan-map.test.ts）用**自造小清单**跑真脚本，
 *   钉的是**口径**；R2 要钉的是**「cherry-pick 到新基线后，孤儿 map 事故场景是否真的被收口」**
 *   —— 需要**真实清单**（618 个 world 归属文件、9 条面树）下的 A/B 对照。
 *
 * 方法沿用 R1 的 01/03 证据脚本（reports/ops/evidence-orphan-map/）：
 *   - 夹具：make-orphan-maps.mjs 的注入法（取 manifest 里 world 归属、面树内的源码路径，
 *     为每个源文件生成 x.d.ts.map + x.js.map，**不生成宿主** ⇒ 无宿主孤儿 map）；
 *   - 对照：control-original-backend-face.mjs（= 修复前的 backend-face.mjs 原件，R1 留下的对照组，
 *     已核对与 e3aa67c1 的原件逐字节相同）；
 *   - 隔离：脚本 ROOT 是按**自身路径**推的（path.resolve(SCRIPT_DIR, '..', '..')）
 *     ⇒ 把脚本 + face-prune.mjs + manifest.json 原样搬进临时树再跑（与 R1 测试同口径）。
 *
 * ★ 夹具里的对照物**必须用真实 manifest 路径**（不许自造 src 路径）：
 *   自造路径（如 src/world/doomed.ts）不在 manifest 里 ⇒ 落进「面树兜底」⇒ 被判成 world
 *   ⇒ 复演结果会自己把自己判红。真实路径保证归属判定唯一、可预期：
 *     - doomed ：src/app/services/persistence/chat-history.ts（world 归属、面树内、运行期无人 require）
 *     - keep   ：src/world/objects/replay-priority.ts（contracts 归属、面树内、被服务端入口 require）
 *     - server ：dist/server/util.js（服务端产物，不归面剪枝管）
 *
 * 三个场景：
 *   S1 控制组：注入 80 个孤儿 map（宿主源码仍在 manifest 里、world 归属）
 *              ⇒ 跑**修复前原件** --verify ⇒ 期望 exit 1（发版闸误杀现场）。
 *   S2 修复后：同一夹具 ⇒ 跑**修复后脚本** --prune --verify ⇒ 期望 exit 0（world=0），
 *              且孤儿 map 全剪、宿主被剪⇒map 同剪、运行期必需⇒宿主与 map 全留。
 *   S3 classify 单跑：注入「源码已从仓内删除」的孤儿 map ⇒ 跑修复后脚本 --verify（**不剪枝**）
 *              ⇒ 期望 exit 0（新口径：map 不再走面树兜底判 world）。
 *
 * 用法：node reports/ops/evidence-orphan-map-r2/replay-orphan-map-temp-tree.mjs
 * 退出码：三个场景全部符合预期 ⇒ 0；否则 1。
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT_SRC = path.join(ROOT, 'scripts', 'repo-split', 'backend-face.mjs');
const CORE_SRC = path.join(ROOT, 'scripts', 'repo-split', 'face-prune.mjs');
const MANIFEST_SRC = path.join(ROOT, 'scripts', 'repo-split', 'manifest.json');
const CONTROL_SRC = path.join(ROOT, 'reports', 'ops', 'evidence-orphan-map', 'control-original-backend-face.mjs');

/** 脚本内声明的面树（口径同 backend-face.mjs 的 FACE_TREES）——注入的宿主源码要落在面树里。 */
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

/** 服务端入口（脚本的 SERVER_ENTRY 口径）。 */
const ENTRY = 'dist/stratix-gateway/index.js';

/** 真实 manifest 路径：① 会被剪的 world 模块 ② 运行期必需的 contracts shim。 */
const DOOMED_SRC = 'src/app/services/persistence/chat-history.ts';
const KEEP_SRC = 'src/world/objects/replay-priority.ts';

/** 注入孤儿 map 的源文件数（每个源文件 2 个 map ⇒ 40 个源文件 = 80 个孤儿 map）。 */
const SOURCE_COUNT = 40;

const manifest = JSON.parse(fs.readFileSync(MANIFEST_SRC, 'utf8'));

/** 取 manifest 里 world 归属、面树内的源码路径（排除 src/electron/ —— dist/electron 是桌面构建面产物区，脚本会跳过）。 */
function worldSources() {
  return manifest.files
    .filter((f) => f.ownership === 'stratix-world')
    .map((f) => f.path)
    .filter((p) => FACE_TREES.some((prefix) => p.startsWith(prefix)) && !p.startsWith('src/electron/'));
}

/** 源路径 ⇒ 它的两个 map 产物路径（不生成宿主 ⇒ 孤儿）。 */
function mapPathsFor(srcPath) {
  const stem = srcPath.replace(/^src\//, 'dist/').replace(/\.ts$/, '');
  return [`${stem}.d.ts.map`, `${stem}.js.map`];
}

/** 产物路径（由源路径推导）。 */
function artifactsFor(srcPath) {
  const stem = srcPath.replace(/^src\//, 'dist/').replace(/\.ts$/, '');
  return {
    js: `${stem}.js`,
    dts: `${stem}.d.ts`,
    jsMap: `${stem}.js.map`,
    dtsMap: `${stem}.d.ts.map`,
  };
}

/** 临时树里现存的全部文件（相对树根，正斜杠；跳过 node_modules 软链）。 */
function listFiles(root, dir = root, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue;
      listFiles(root, abs, acc);
    } else if (entry.isFile()) {
      acc.push(path.relative(root, abs).split(path.sep).join('/'));
    }
  }
  return acc.sort();
}

/**
 * 搭一棵临时树：脚本 + 核心 + **真实清单** + 空 src/ + node_modules 软链 + 夹具产物。
 * @param {Record<string,string>} dist 夹具产物（相对树根）
 * @param {boolean} withControl 是否把「修复前原件」也搬进去（对照组用）
 */
function buildTree(dist, withControl) {
  const tree = mkdtempSync(path.join(tmpdir(), 'face-orphan-r2-'));
  const scriptDir = path.join(tree, 'scripts', 'repo-split');
  mkdirSync(scriptDir, { recursive: true });
  fs.copyFileSync(SCRIPT_SRC, path.join(scriptDir, 'backend-face.mjs'));
  fs.copyFileSync(CORE_SRC, path.join(scriptDir, 'face-prune.mjs'));
  fs.copyFileSync(MANIFEST_SRC, path.join(scriptDir, 'manifest.json'));
  if (withControl) fs.copyFileSync(CONTROL_SRC, path.join(scriptDir, 'control-original-backend-face.mjs'));

  // src/ 必须是空目录：面树自校验会把「面树内 manifest 未收录的盘面文件」判成归属未知 ⇒ 报错。
  mkdirSync(path.join(tree, 'src'), { recursive: true });

  // 脚本 require('typescript')（createRequire 从脚本自身位置解析）⇒ 软链仓内 node_modules。
  symlinkSync(path.join(ROOT, 'node_modules'), path.join(tree, 'node_modules'), 'dir');

  for (const [rel, content] of Object.entries(dist)) {
    const abs = path.join(tree, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
  return tree;
}

/** 在临时树里跑脚本（子进程），返回退出码 + 输出 + 跑完后剩余文件。 */
function run(tree, scriptRel, args) {
  const result = spawnSync(process.execPath, [path.join(tree, scriptRel), ...args], {
    cwd: tree,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    remaining: listFiles(tree),
  };
}

const MAP_BODY = JSON.stringify({ version: 3, sources: [], names: [], mappings: '' });

/** 夹具：80 个孤儿 map + 3 组生命周期对照物（宿主/归属全部用真实 manifest 路径）。 */
function scenarioFixture() {
  const dist = {};
  // ① 孤儿 map：宿主源码仍在 manifest 里（world 归属），但 dist 里**只有 map、没有宿主**。
  const sources = worldSources().slice(0, SOURCE_COUNT);
  for (const src of sources) {
    for (const rel of mapPathsFor(src)) dist[rel] = MAP_BODY;
  }
  // ② doomed：world 归属、面树内、运行期无人 require ⇒ 宿主与它的两个 map 同剪。
  const doomed = artifactsFor(DOOMED_SRC);
  dist[doomed.js] = 'exports.doomed = 1;\n';
  dist[doomed.dts] = 'export declare const doomed: number;\n';
  dist[doomed.jsMap] = MAP_BODY;
  dist[doomed.dtsMap] = MAP_BODY;
  // ③ keep：contracts 归属、面树内、被服务端入口 require ⇒ 宿主与它的两个 map 全留。
  const keep = artifactsFor(KEEP_SRC);
  dist[ENTRY] = `require('../world/objects/replay-priority.js');\nexports.entry = 1;\n`;
  dist[keep.js] = 'exports.keep = 1;\n';
  dist[keep.dts] = 'export declare const keep: number;\n';
  dist[keep.jsMap] = MAP_BODY;
  dist[keep.dtsMap] = MAP_BODY;
  // ④ server：服务端产物（不归面剪枝管）⇒ 全留。
  dist['dist/server/util.js'] = 'exports.util = 1;\n';
  dist['dist/server/util.js.map'] = MAP_BODY;
  return { dist, orphanCount: sources.length * 2, doomed, keep };
}

const failures = [];

function check(name, ok, detail) {
  const mark = ok ? '✓' : '✗';
  console.log(`  ${mark} ${name}${detail ? ` —— ${detail}` : ''}`);
  if (!ok) failures.push(`${name}${detail ? ` —— ${detail}` : ''}`);
}

function banner(title) {
  console.log('');
  console.log('='.repeat(78));
  console.log(title);
  console.log('='.repeat(78));
}

const { dist: fixtureDist, orphanCount, doomed, keep } = scenarioFixture();
const orphanSample = mapPathsFor(worldSources()[0])[1];

// ---------------------------------------------------------------------------
// S1 控制组：修复前原件（= R1 留下的 control-original-backend-face.mjs）
// ---------------------------------------------------------------------------
banner('S1 控制组（修复前原件 · --verify）：孤儿 map 把产物面复算打成红');
const tree1 = buildTree(fixtureDist, true);
try {
  console.log(`夹具：孤儿 map ${orphanCount} 个（宿主一律不生成）+ 3 组生命周期对照物`);
  const r1 = run(tree1, 'scripts/repo-split/control-original-backend-face.mjs', ['--verify']);
  console.log(`---- 原样输出（exit ${r1.status}）----`);
  console.log(r1.stdout.trim());
  if (r1.stderr.trim()) console.log(r1.stderr.trim());
  console.log('---- 结束 ----');
  check('控制组 verify 误红（exit 1）', r1.status === 1, `实际 exit ${r1.status}`);
  check('控制组报「产物面仍有 world 归属文件」', r1.stderr.includes('产物面仍有 world 归属文件'));
  const hit1 = r1.stdout.match(/world 归属命中: (\d+)/);
  check(
    '控制组把孤儿 map 判成 world 命中（误杀机制成立）',
    hit1 !== null && Number(hit1[1]) >= orphanCount,
    hit1 ? `命中 ${hit1[1]}（孤儿 map ${orphanCount} 个）` : '未解析到命中数',
  );
  check('控制组命中清单含孤儿 map 样本', r1.stdout.includes(orphanSample), orphanSample);
} finally {
  rmSync(tree1, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// S2 修复后：--prune --verify ⇒ 剪枝后 verify 绿
// ---------------------------------------------------------------------------
banner('S2 修复后（--prune --verify）：同一夹具 ⇒ 剪枝后 verify 绿');
const tree2 = buildTree(fixtureDist, false);
try {
  const r2 = run(tree2, 'scripts/repo-split/backend-face.mjs', ['--prune', '--verify']);
  console.log(`---- 原样输出（exit ${r2.status}）----`);
  console.log(r2.stdout.trim());
  if (r2.stderr.trim()) console.log(r2.stderr.trim());
  console.log('---- 结束 ----');
  check('修复后剪枝+verify 通过（exit 0）', r2.status === 0, `实际 exit ${r2.status}`);
  check('verify 打印「产物面复算通过」', r2.stdout.includes('产物面复算通过'));
  const hit2 = r2.stdout.match(/world 归属命中: (\d+)/);
  check('修复后 world 归属命中 = 0', hit2 !== null && Number(hit2[1]) === 0, hit2 ? `命中 ${hit2[1]}` : '未解析到命中数');
  check(
    '孤儿 map 全部消失',
    r2.remaining.filter((f) => f.endsWith('.map') && f !== keep.jsMap && f !== keep.dtsMap && f !== 'dist/server/util.js.map').length === 0,
    `残留：${r2.remaining.filter((f) => f.endsWith('.map')).join(', ')}`,
  );
  check(
    '宿主被剪 ⇒ 宿主与 map 同剪',
    !r2.remaining.includes(doomed.js) && !r2.remaining.includes(doomed.dts) && !r2.remaining.includes(doomed.jsMap) && !r2.remaining.includes(doomed.dtsMap),
    `残留：${r2.remaining.filter((f) => f.includes('chat-history')).join(', ') || '（无）'}`,
  );
  check(
    '运行期必需 ⇒ 宿主与 map 全留',
    r2.remaining.includes(keep.js) && r2.remaining.includes(keep.dts) && r2.remaining.includes(keep.jsMap) && r2.remaining.includes(keep.dtsMap),
  );
  check('服务端产物与 map 全留', r2.remaining.includes('dist/server/util.js') && r2.remaining.includes('dist/server/util.js.map'));
  const pass1 = r2.stdout.split('\n').find((line) => line.includes('第 1 趟')) ?? '';
  check('第 1 趟剪掉 84 个（80 孤儿 map + doomed 的 4 个）', pass1.includes('剪掉 84 个'), pass1);
} finally {
  rmSync(tree2, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// S3 classify 单跑（不剪枝）：源码已删除的孤儿 map ⇒ 不再被面树兜底判 world
// ---------------------------------------------------------------------------
banner('S3 修复后（--verify 单跑 · 不剪枝）：源码已从仓内删除的孤儿 map 不误红');
const tree3 = buildTree(
  {
    'dist/world/deleted-source.js.map': MAP_BODY,
    'dist/world/deleted-source.d.ts.map': MAP_BODY,
  },
  true,
);
try {
  const control = run(tree3, 'scripts/repo-split/control-original-backend-face.mjs', ['--verify']);
  const fixed = run(tree3, 'scripts/repo-split/backend-face.mjs', ['--verify']);
  console.log(`---- 修复前原件（exit ${control.status}）----`);
  console.log(control.stdout.trim());
  if (control.stderr.trim()) console.log(control.stderr.trim());
  console.log(`---- 修复后（exit ${fixed.status}）----`);
  console.log(fixed.stdout.trim());
  if (fixed.stderr.trim()) console.log(fixed.stderr.trim());
  console.log('---- 结束 ----');
  check('修复前原件误红（exit 1）', control.status === 1, `实际 exit ${control.status}`);
  check('修复后 verify 不红（exit 0）', fixed.status === 0, `实际 exit ${fixed.status}`);
  check('修复后 world 归属命中 = 0', /world 归属命中: 0/.test(fixed.stdout));
  check('修复后打印「产物面复算通过」', fixed.stdout.includes('产物面复算通过'));
} finally {
  rmSync(tree3, { recursive: true, force: true });
}

console.log('');
if (failures.length === 0) {
  console.log('复演结论：三个场景全部符合预期（R2 cherry-pick 后孤儿 map 事故场景已收口）。');
  process.exit(0);
}
console.log(`复演结论：${failures.length} 项不符合预期 ——`);
for (const f of failures) console.log(`  - ${f}`);
process.exit(1);
