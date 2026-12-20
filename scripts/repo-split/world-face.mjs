#!/usr/bin/env node
/**
 * 文件职责：算出 **Stratix World 面**（本仓迁到 stratix-world 仓的文件全集），并可导出成
 *   git-filter-repo 的路径清单 / 搬移清单。
 *
 * 为什么需要它（背景）：
 *   拆仓（mission_1797765241912_65 / task_1797772826468_8）的第一步是「物理出树」——
 *   把 World 面的源码从主仓搬进新仓 src/{electron,hud,world}（+ src/app 侧的渲染侧文件）。
 *   搬哪些、留哪些，必须有**机器可复算**的口径，不能靠人肉清单：
 *     · 人工清单会漏（漏一个 ⇒ 主仓删完就编译红）；
 *     · 人工清单会多（多搬一个 ⇒ server 侧能力跟着跑到 World 仓，破坏「大脑在 service」的边界）。
 *   本脚本的判据是**依赖闭包 + 显式根集**，输出可与
 *   scripts/repo-split/manifest.json（三值归属：server / stratix-world / contracts）互相对账。
 *
 * 口径：
 *   1. **根集**（World 独占的三目录 + 渲染侧组合根）：
 *        src/electron、src/hud、src/world
 *        src/app/main（渲染进程组合根）、src/app/dev（dev 入口）、src/app/demo、src/app/fx
 *   2. **根集外**但只被 World 面用的模块：
 *        - src/app/services/remote-store/**、src/app/services/session-history/**（客户端存取面）
 *        - tsconfig.build-backend.json 的「repo-split build face (generated)」段列出的
 *          客户端服务文件（appearance / bake / backend-preferences / 各种 client）
 *   3. **测试**：src/app/__tests__/** 里**依赖 World 面**的用例（按 import 闭包判，不按目录名判）
 *   4. **静态资源**：assets/**、public/**（HUD 皮肤 / 字体 / 精灵表）
 *   5. **前端根配置**：index.html、vite.config.ts、tsconfig.app.json、tsconfig.electron.json、
 *      electron.config.json、playwright.config.ts
 *
 * 用法：
 *   node scripts/repo-split/world-face.mjs                 # 打印摘要
 *   node scripts/repo-split/world-face.mjs --paths         # 打印 filter-repo 路径清单
 *   node scripts/repo-split/world-face.mjs --files         # 打印逐文件清单
 *   node scripts/repo-split/world-face.mjs --paths --out <file>
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');

/** World 独占的源码根（整目录搬）。 */
const WORLD_ROOT_DIRS = [
  'src/electron',
  'src/hud',
  'src/world',
  'src/app/main',
  'src/app/dev',
  'src/app/demo',
  'src/app/fx',
];

/** World 独占的目录（根集之外，但内容是客户端面）。 */
const WORLD_EXTRA_DIRS = [
  'src/app/services/remote-store',
  'src/app/services/session-history',
  'assets',
  'public',
];

/** World 独占的根级文件（前端构建面）。 */
const WORLD_ROOT_FILES = [
  'index.html',
  'vite.config.ts',
  'tsconfig.app.json',
  'tsconfig.electron.json',
  'electron.config.json',
  'playwright.config.ts',
];

/** 客户端服务文件 —— 取自 tsconfig.build-backend.json 的机器生成段（server 侧跑 backend-face.mjs 生成）。 */
const BUILD_FACE_CONFIG = 'tsconfig.build-backend.json';

const EXT_CANDIDATES = ['', '.ts', '.tsx', '.d.ts', '.js', '.mjs', '.cjs', '.vue', '.json'];

// ------------------------------------------------------------------ 索引

function trackedFiles() {
  const out = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 1 << 28 });
  return out.split('\n').filter(Boolean);
}

function importSpecifiers(source) {
  const out = [];
  const re = /(?:from\s+|import\s*\(|import\s+|require\s*\()\s*["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(source))) out.push(m[1]);
  return out;
}

function resolveSpecifier(fromRel, spec, index) {
  let base;
  if (spec.startsWith('@/')) base = `src/${spec.slice(2)}`;
  else if (spec.startsWith('.')) base = relative('.', resolve(dirname(fromRel), spec)).split(sep).join('/');
  else return null;
  for (const ext of EXT_CANDIDATES) if (index.has(base + ext)) return base + ext;
  for (const ext of EXT_CANDIDATES) if (index.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  // why World 根目录要特判（不看 git 索引）：
  //   物理出树之后 src/{electron,hud,world} 已不在本仓的 git 索引里 ⇒ 靠索引解析会「解析不到」
  //   ⇒ 直接 import World 的用例会被漏判（清单随是否已删目录而漂移，不可复算）。
  //   World 根是**前缀**即可判，不需要知道具体文件与扩展名。
  if (WORLD_ROOT_DIRS.some((r) => base === r || base.startsWith(`${r}/`))) return base;
  return null;
}

// ------------------------------------------------------------------ 机器生成的 build face 段

/** 从 tsconfig.build-backend.json 里读出「repo-split build face (generated)」段的路径清单。 */
function generatedBuildFacePaths() {
  const abs = resolve(REPO_ROOT, BUILD_FACE_CONFIG);
  if (!existsSync(abs)) return [];
  const raw = readFileSync(abs, 'utf8');
  const start = raw.indexOf('>>> repo-split build face (generated) >>>');
  const end = raw.indexOf('<<< repo-split build face (generated) <<<');
  if (start < 0 || end < 0) return [];
  const block = raw.slice(start, end);
  const out = [];
  for (const line of block.split('\n')) {
    const m = line.match(/^\s*"([^"]+)"\s*,?\s*$/);
    if (m) out.push(m[1]);
  }
  return out;
}

// ------------------------------------------------------------------ 主流程

function computeWorldFace() {
  const tracked = trackedFiles();
  const index = new Set(tracked);
  const trackedSet = new Set(tracked);

  const worldFiles = new Set();

  // 1) 根目录（整目录搬）
  for (const dir of [...WORLD_ROOT_DIRS, ...WORLD_EXTRA_DIRS]) {
    for (const f of tracked) {
      if (f === dir || f.startsWith(`${dir}/`)) worldFiles.add(f);
    }
  }

  // 2) 根级文件
  for (const f of WORLD_ROOT_FILES) if (trackedSet.has(f)) worldFiles.add(f);

  // 3) 机器生成的 build face 段里的客户端服务文件（逐文件，不整目录）
  for (const p of generatedBuildFacePaths()) {
    if (p.endsWith('/**')) {
      const dir = p.slice(0, -3);
      for (const f of tracked) if (f.startsWith(`${dir}/`)) worldFiles.add(f);
    } else if (trackedSet.has(p)) {
      worldFiles.add(p);
    }
  }

  const isWorldPath = (p) => worldFiles.has(p)
    || WORLD_ROOT_DIRS.some((r) => p === r || p.startsWith(`${r}/`))
    || WORLD_EXTRA_DIRS.some((r) => p === r || p.startsWith(`${r}/`));

  // 4) **直接** import World 面的用例（src/app/__tests__ 等）。
  //
  // why 只看**直接**边、不看传递闭包：
  //   传递闭包会把 server 侧的生产代码一起卷进来（例：gateway 的用例经 app/services/chat-service
  //   摸到 world ⇒ 整条 gateway 链被误判成 World 面）。
  //   传递依赖的正确处置是**在 server 侧清引用**（把 import 改到 @stratix/contracts），
  //   而不是把 server 代码搬走 —— 搬走会破坏「大脑在 service」的边界。
  const candidates = tracked.filter((p) => p.endsWith('.test.ts') && !worldFiles.has(p));
  for (const candidate of candidates) {
    let source;
    try { source = readFileSync(resolve(REPO_ROOT, candidate), 'utf8'); } catch { continue; }
    for (const spec of importSpecifiers(source)) {
      const target = resolveSpecifier(candidate, spec, index);
      if (target && isWorldPath(target)) { worldFiles.add(candidate); break; }
    }
  }

  // 5) 直接 import World 面的**非测试**模块（生产代码）
  const prodCandidates = tracked.filter((p) => /\.(ts|tsx)$/.test(p) && !p.endsWith('.d.ts') && !worldFiles.has(p));
  for (const candidate of prodCandidates) {
    let source;
    try { source = readFileSync(resolve(REPO_ROOT, candidate), 'utf8'); } catch { continue; }
    for (const spec of importSpecifiers(source)) {
      const target = resolveSpecifier(candidate, spec, index);
      if (target && isWorldPath(target)) { worldFiles.add(candidate); break; }
    }
  }

  return [...worldFiles].sort();
}

function pathListForFilterRepo(files) {
  // 目录用目录本身（filter-repo --path 支持目录前缀），文件用文件本身。
  const dirs = new Set([...WORLD_ROOT_DIRS, ...WORLD_EXTRA_DIRS]);
  const singles = new Set(WORLD_ROOT_FILES);

  // 逐文件的客户端服务（build face 段里除去目录形式的那几条）
  for (const p of generatedBuildFacePaths()) {
    if (p.endsWith('/**')) continue;
    singles.add(p);
  }
  // backend-preferences-client 也是客户端面（hud 的 backend-preferences-port 依赖它）
  singles.add('src/app/services/backend-preferences-client.ts');
  // 依赖 World 面的用例（逐文件搬）
  for (const f of files) {
    if (f.startsWith('src/app/__tests__/') && !f.endsWith('/helpers/creation-assembly.ts')) singles.add(f);
  }
  singles.add('src/app/__tests__/helpers/creation-assembly.ts');
  // Electron 构建面脚本（只被 Electron 壳用）
  singles.add('scripts/bundle-electron.js');
  singles.add('scripts/fix-electron-require.js');

  return {
    dirs: [...dirs].sort(),
    singles: [...singles].filter((f) => existsSync(resolve(REPO_ROOT, f))).sort(),
  };
}

function main() {
  const args = process.argv.slice(2);
  const files = computeWorldFace();
  const byRoot = new Map();
  for (const f of files) {
    const key = f.split('/').slice(0, 3).join('/');
    byRoot.set(key, (byRoot.get(key) ?? 0) + 1);
  }
  console.log(`[world-face] 文件总数 = ${files.length}`);
  for (const [k, v] of [...byRoot].sort()) console.log(`  ${k.padEnd(42)} ${v}`);

  if (args.includes('--paths') || args.includes('--files')) {
    const outIndex = args.indexOf('--out');
    const outFile = outIndex >= 0 ? args[outIndex + 1] : null;
    if (args.includes('--files')) {
      const text = `${files.join('\n')}\n`;
      if (outFile) writeFileSync(outFile, text);
      else process.stdout.write(text);
    }
    if (args.includes('--paths')) {
      const { dirs, singles } = pathListForFilterRepo(files);
      const text = `${[...dirs, ...singles].join('\n')}\n`;
      if (outFile) writeFileSync(outFile, text);
      else process.stdout.write(text);
    }
  }
}

main();
