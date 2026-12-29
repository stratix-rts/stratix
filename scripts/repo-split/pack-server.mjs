#!/usr/bin/env node
/**
 * 最小可安装的服务端 dev 包打包流程（拆仓 M2 准备①）。
 *
 * 做什么：
 *   1. 以 `dist/stratix-gateway/index.js` 为入口做**静态 require 闭包**（只跟相对 require，
 *      外部 npm 包记为运行时依赖）；
 *   2. 用 `scripts/repo-split/manifest.json` 的归属给每个产物文件贴标签
 *      （server / stratix-world / contracts；manifest 漂移文件按 PLAN 目录规则兜底）；
 *   3. 把闭包产物 + 仓内两个包（contracts / task-engine）的编译产物 + 服务端专用 manifest
 *      暂存成一个**独立包目录**，再 `npm pack` 出 tarball。
 *
 * 为什么不用「给根 package.json 加 files 白名单」：
 *   根 manifest 是整应用（Electron + Vite + HUD）的语义，且本次派单合同禁改既有条目；
 *   服务端 dev 包是**另一个层级**的包（PLAN「包的边界」第 3 条），需要自己的 manifest。
 *   完整理由见 `scripts/repo-split/server-pack/README.md`。
 *
 * 用法：
 *   node scripts/repo-split/pack-server.mjs --out-dir /tmp/m2-pack
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { builtinModules } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const BUILTINS = new Set([...builtinModules, ...builtinModules.map((m) => `node:${m}`)]);

/** PLAN 目录口径下的 World 整树（manifest 漂移文件按这套前缀兜底判 World）。 */
const WORLD_TREE_PREFIXES = [
  'src/hud/',
  'src/world/',
  'src/electron/',
  'src/app/main/',
  'src/app/dev/',
  'src/app/demo/',
  'src/app/fx/',
];

/** 仓内包（编译产物随包内嵌，路径保持仓库形状 ⇒ tsc-alias 的相对 require 不用改写）。 */
const EMBEDDED_PACKAGE_DIRS = ['packages/contracts/dist/cjs', 'packages/task-engine/dist/cjs'];

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const index = args.indexOf(flag);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}
const outDir = path.resolve(argValue('--out-dir', '/tmp/stratix-server-pack'));
const entryRel = argValue('--entry', 'dist/stratix-gateway/index.js');
const skipPack = args.includes('--skip-pack');
// --public 模式（task_1797678922719_3）：require 闭包与产物内容同缺省模式完全一致，
// 换的只是 manifest 层级 —— 公开 npm 包 `stratix`（bin `stratix`，非 private，MIT /
// repository / engines 等元数据齐全，带根仓 bin/stratix.js 薄壳）。缺省模式的
// `@stratix/service` 产物一字不改（World 消费方依赖），diff 由 smoke 与 pack-manifest 自证。
const publicMode = args.includes('--public');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'scripts/repo-split/manifest.json'), 'utf8'));
const rootPkg = readJson(path.join(root, 'package.json'));
const template = readJson(path.join(root, 'scripts/repo-split/server-pack/package.json.template'));

const ownership = new Map(manifest.files.map((f) => [f.path, f.ownership]));

/**
 * 公开包 repository 元数据：根 manifest 优先；根里没有就派生（package.json 只读禁改 ⇒
 * 不能往根 manifest 补字段）。派生事实源 = origin remote（GitHub 形态归一成 npm 约定的
 * git+https URL）；拿不到 remote 就让调用方中止 —— 公开发布合同要求 repository 齐备。
 */
function deriveRepository() {
  if (rootPkg.repository) return rootPkg.repository;
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: root, encoding: 'utf8' });
  if (remote.status !== 0) return null;
  let url = remote.stdout.trim();
  if (!url) return null;
  const ssh = url.match(/^git@([^:]+):(.+?)(?:\.git)?$/);
  if (ssh) url = `https://${ssh[1]}/${ssh[2]}`;
  url = url.replace(/\.git$/, '');
  return { type: 'git', url: `git+${url}.git` };
}

/** dist 相对路径 → 归属标签（manifest 命中优先；漂移文件按 PLAN 目录规则兜底）。 */
function classify(distRel) {
  const rel = distRel.replace(/^dist\//, '').replace(/\.d\.ts$/, '.ts').replace(/\.js$/, '.ts');
  const src = `src/${rel}`;
  const hit = ownership.get(src);
  if (hit) return { src, ownership: hit, manifestHit: true, drift: null };
  const inWorldTree = WORLD_TREE_PREFIXES.some((prefix) => src.startsWith(prefix));
  return {
    src,
    ownership: inWorldTree ? 'stratix-world' : 'server',
    manifestHit: false,
    drift: inWorldTree ? 'world-tree' : 'unclassified-default-server',
  };
}

function exists(rel) {
  return fs.existsSync(path.join(root, rel));
}

function resolveRelative(fromDir, spec) {
  const base = path.normalize(path.join(fromDir, spec));
  for (const candidate of [base, `${base}.js`, path.join(base, 'index.js')]) {
    if (exists(candidate) && fs.statSync(path.join(root, candidate)).isFile()) return candidate;
  }
  return null;
}

const REQUIRE_RE = /require\(\s*["']([^"']+)["']\s*\)/g;

/**
 * 去掉注释再扫 require。
 * why：仓里有「四式样（单/双引号、import … from 'x' / import('x') / export … from 'x' /
 * require('x')）」这类**说明性注释**，不剥注释会把 'x' 当成运行时依赖（幽灵依赖误报）。
 * 字符串字面量里的 `//`（如 URL）不算注释 ⇒ 扫描器显式跟踪引号状态。
 */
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
      out += char;
      index += 1;
      continue;
    }
    if (state === 'line') {
      if (char === '\n') { state = 'code'; out += char; }
      index += 1;
      continue;
    }
    if (state === 'block') {
      if (pair === '*/') { state = 'code'; index += 2; continue; }
      index += 1;
      continue;
    }
    if (char === '\\') { out += source.slice(index, index + 2); index += 2; continue; }
    if ((state === 'single' && char === "'") || (state === 'double' && char === '"') || (state === 'template' && char === '`')) {
      out += char;
      state = 'code';
      index += 1;
      continue;
    }
    out += char;
    index += 1;
  }
  return out;
}

/** 多入口 require 闭包。dist 内 + 仓内包产物内都跟；外部 npm 包只记账。 */
function computeClosure(entries) {
  const seen = new Set();
  const external = new Map();
  const edges = [];
  const unresolved = [];
  const queue = [...entries];

  while (queue.length > 0) {
    const rel = queue.pop();
    if (seen.has(rel)) continue;
    if (!exists(rel)) {
      unresolved.push(rel);
      continue;
    }
    seen.add(rel);
    const code = stripComments(fs.readFileSync(path.join(root, rel), 'utf8'));
    REQUIRE_RE.lastIndex = 0;
    let match;
    while ((match = REQUIRE_RE.exec(code)) !== null) {
      const spec = match[1];
      if (spec.startsWith('.')) {
        const target = resolveRelative(path.dirname(rel), spec);
        if (target) {
          edges.push([rel, target]);
          if (!seen.has(target)) queue.push(target);
        } else {
          unresolved.push(`${rel} -> ${spec}`);
        }
      } else if (!BUILTINS.has(spec)) {
        if (!external.has(spec)) external.set(spec, new Set());
        external.get(spec).add(rel);
      }
    }
  }
  return { seen, external, edges, unresolved };
}

const { seen, external, edges, unresolved } = computeClosure([entryRel, 'dist/stratix-gateway/cli/index.js']);

/* ------------------------------------------------------------------ *
 * 1. 归属统计（打包内容与 manifest 归属的对账）
 * ------------------------------------------------------------------ */
const distFiles = [...seen].filter((rel) => rel.startsWith('dist/')).sort();
const embeddedFiles = [...seen].filter((rel) => !rel.startsWith('dist/')).sort();

const byOwnership = { server: 0, 'stratix-world': 0, contracts: 0 };
const crossOwnership = [];
const driftFiles = [];
for (const rel of distFiles) {
  const info = classify(rel);
  byOwnership[info.ownership] = (byOwnership[info.ownership] ?? 0) + 1;
  if (!info.manifestHit) driftFiles.push({ rel, src: info.src, drift: info.drift });
  if (info.ownership !== 'server') {
    const importers = edges.filter(([, target]) => target === rel).map(([from]) => from);
    crossOwnership.push({ src: info.src, compiled: rel, ownership: info.ownership, importedBy: importers });
  }
}

/* ------------------------------------------------------------------ *
 * 2. 运行时依赖推导（闭包里出现的外部 npm 包）
 * ------------------------------------------------------------------ */
const EMBEDDED_PACKAGE_NAMES = new Set(['@stratix-rts/task-engine', '@stratix/contracts']);
const dependencies = {};
const runtimeFromDevDependency = [];
for (const [spec, users] of [...external].sort()) {
  if (EMBEDDED_PACKAGE_NAMES.has(spec)) continue;
  const inDeps = rootPkg.dependencies?.[spec];
  const inDevDeps = rootPkg.devDependencies?.[spec];
  if (inDeps) dependencies[spec] = inDeps;
  else if (inDevDeps) {
    dependencies[spec] = inDevDeps;
    runtimeFromDevDependency.push(spec);
  } else {
    console.error(`[pack-server] 幽灵依赖：闭包需要 "${spec}"，根 package.json 未声明 ⇒ 中止打包`);
    process.exit(2);
  }
}

/* ------------------------------------------------------------------ *
 * 3. 暂存包目录
 * ------------------------------------------------------------------ */
const stageDir = path.join(outDir, 'stage');
fs.rmSync(stageDir, { recursive: true, force: true });
fs.mkdirSync(stageDir, { recursive: true });

function copyFile(relFrom, relTo) {
  const dest = path.join(stageDir, relTo);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(path.join(root, relFrom), dest);
}

/* 公开包的 CLI 支持面（--public 专属；不走 classify 归属对账 —— 它们是根仓工具面，非
 * dist 产物，塞进 packedFiles 会污染 manifest 漂移统计）。doctor 需要 doctor.mjs 及其
 * 两段 import（check-lockfile / runtime-paths）与 packaged-install 必查的 index.html；
 * bin 薄壳的 demo 子命令路由到 dev.mjs（及其 import 的 runtime-paths）。 */
const PUBLIC_CLI_SUPPORT_FILES = [
  'bin/stratix.js',
  'LICENSE',
  'index.html',
  'scripts/doctor.mjs',
  'scripts/check-lockfile.mjs',
  'scripts/runtime-paths.mjs',
  'scripts/dev.mjs',
  // doctor.mjs 的 engines 对账依赖面（与 start-gateway-verified.mjs 同源的那份比较器）。
  'scripts/lib/engines-range.mjs',
];
const cliSupportFiles = [];
if (publicMode) {
  for (const rel of PUBLIC_CLI_SUPPORT_FILES) {
    if (!exists(rel)) {
      console.error(`[pack-server] --public：CLI 支持文件缺失 "${rel}" ⇒ 中止打包`);
      process.exit(2);
    }
    copyFile(rel, rel);
    cliSupportFiles.push(rel);
  }
  /* doctor / dev.mjs 的运行时依赖面：dev.mjs 在 electron 可用性探测里 require('electron')。
   * why 要显式注入：闭包只扫 dist 产物，扫不到 scripts/*.mjs 的 import ⇒ 不补就是公开包
   * 装出来缺依赖（幽灵依赖的 scripts 面）。 */
  const electronSpec = rootPkg.dependencies?.electron ?? rootPkg.devDependencies?.electron;
  if (electronSpec) dependencies.electron = electronSpec;
}

/* 3.1 服务端编译产物（闭包内 dist 文件 + 同名 .d.ts） */
const packedFiles = [];
for (const rel of distFiles) {
  copyFile(rel, rel);
  packedFiles.push(rel);
  const dts = rel.replace(/\.js$/, '.d.ts');
  if (exists(dts)) {
    copyFile(dts, dts);
    packedFiles.push(dts);
  }
}

/* 3.2 仓内两个包：清单 + 整棵 cjs 产物内嵌（保持 packages/<name>/ 形状 ⇒ 相对 require 原样可用） */
const embeddedCopies = [];
for (const dir of EMBEDDED_PACKAGE_DIRS) {
  const packageDir = dir.split('/dist/')[0];
  for (const file of ['package.json', 'README.md', 'LICENSE']) {
    const rel = `${packageDir}/${file}`;
    if (!exists(rel)) continue;
    copyFile(rel, rel);
    embeddedCopies.push(rel);
  }
  const walk = (current) => {
    for (const entry of fs.readdirSync(path.join(root, current), { withFileTypes: true })) {
      const rel = path.join(current, entry.name);
      if (entry.isDirectory()) walk(rel);
      else if (entry.name.endsWith('.js') || entry.name.endsWith('.d.ts')) {
        copyFile(rel, rel);
        embeddedCopies.push(rel);
      }
    }
  };
  if (fs.existsSync(path.join(root, dir))) walk(dir);
}

/* 3.3 打包期路径改写：仓内包产物里的具名 require 改成包内相对路径（仅改暂存副本，不动仓内构建产物） */
const taskEngineEntry = 'packages/task-engine/dist/cjs/index.js';
const rewrites = [];
for (const rel of embeddedCopies) {
  if (!rel.endsWith('.js')) continue;
  const abs = path.join(stageDir, rel);
  const original = fs.readFileSync(abs, 'utf8');
  let rewritten = original;
  for (const name of EMBEDDED_PACKAGE_NAMES) {
    const spec = `require("${name}")`;
    if (!rewritten.includes(spec)) continue;
    const target = path
      .relative(path.dirname(rel), taskEngineEntry)
      .split(path.sep)
      .join('/');
    const replacement = `require("${target.startsWith('.') ? target : `./${target}`}")`;
    rewritten = rewritten.split(spec).join(replacement);
    rewrites.push({ file: rel, from: name, to: replacement });
  }
  if (rewritten !== original) fs.writeFileSync(abs, rewritten);
}

/* 3.4 bin 包装（显式调 startGatewayService：被 require 时 module.parent 非空 ⇒ 不会自动起服务） */
if (!publicMode) {
  const binDir = path.join(stageDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.writeFileSync(
    path.join(binDir, 'stratix-service.js'),
    `#!/usr/bin/env node
'use strict';
// 内部 dev 包的服务启动器：置 STANDALONE_MODE='true' 后 require 服务入口，
// 由入口自己的 standalone 分支启动（**恰好启动一次**）。
// why 这里不显式调 startGatewayService()：入口的 standalone 分支判
//   \`process.env.STANDALONE_MODE === 'true' || !module.parent\`
// —— 宿主环境若已经带着 STANDALONE_MODE=true（实测 Stratix worker 沙箱就是），
// 再显式调一次就是**两次并发启动** ⇒ 两个 startGatewayService 抢同一个 SQLite 初始化
// ⇒ 实测报 "Database not initialized. Call initialize() first."。
process.env.STANDALONE_MODE = 'true';
require('../dist/stratix-gateway/index.js');
`,
  );
  fs.chmodSync(path.join(binDir, 'stratix-service.js'), 0o755);
} else {
  /* 公开包 bin：根仓薄壳 `bin/stratix.js`（doctor / start / demo 子命令路由，无业务逻辑）。
   * why 不复制内部包的 stratix-service 包装器：公开 CLI 面是 `stratix`（根 bin 语义），
   *   `stratix start` 与 `npm start` 同一事实源（dist/stratix-gateway/index.js）。 */
  fs.chmodSync(path.join(stageDir, 'bin', 'stratix.js'), 0o755);
}

/* 3.5 manifest + README */
const pkg = { ...template, version: rootPkg.version, dependencies };
if (publicMode) {
  /* 公开包 manifest：包名 `stratix`、bin `stratix`、非 private，元数据对齐根仓（MIT /
   * repository / engines / author / keywords）。engines **取根 package.json**（单一事实源）——
   * 模板里那份是仓库固定工具链的旧上限（Node 23.11+ / npm 10.9+），照抄会把 engines
   * 放宽（issue #225）挡在发布面之外：源码仓放开了，发到 npm 的包还挡着 node 22 用户。 */
  pkg.name = 'stratix';
  delete pkg.private;
  pkg.description = '本地多 Agent 编排服务：统一接入 claude-code、Codex、Kimi、MiniMax 等编码 Agent，指挥官拆解派单、worktree 隔离执行、交付门禁验收（headless 服务端，MIT 开源）';
  pkg.license = 'MIT';
  pkg.author = rootPkg.author;
  pkg.keywords = [
    'stratix',
    'ai-agents',
    'agent-orchestration',
    'multi-agent',
    'coding-agents',
    'claude-code',
    'codex',
    'kimi',
    'minimax',
    'deepseek',
    'mcp',
    'worktree',
    'local-first',
    'delivery-gates',
    'tailscale',
  ];
  const repository = deriveRepository();
  if (!repository) {
    console.error('[pack-server] --public：repository 无事实源（根 manifest 缺字段且 origin remote 不可用）⇒ 中止打包（公开发布合同要求）');
    process.exit(2);
  }
  pkg.repository = repository;
  pkg.bin = { stratix: 'bin/stratix.js' };
  /* engines 跟根 manifest 走（根 manifest 是发布面声明的事实源；模板那份是仓库工具链旧上限）。 */
  if (rootPkg.engines) pkg.engines = rootPkg.engines;
  /* why 不带 pack-manifest.json：那是内部包的归属对账台账（server / stratix-world 分类），
   * 内部信息不进公开面；公开包的「内容自证」由 npm-publish-verify.mjs 承担。 */
  pkg.files = [
    'bin/stratix.js',
    'dist/',
    'packages/',
    'index.html',
    'scripts/doctor.mjs',
    'scripts/check-lockfile.mjs',
    'scripts/runtime-paths.mjs',
    'scripts/dev.mjs',
    // doctor.mjs 的 engines 对账依赖面（比较器本体）。
    'scripts/lib/engines-range.mjs',
    'README.md',
    'LICENSE',
  ];
}
fs.writeFileSync(path.join(stageDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`);
if (publicMode) {
  fs.writeFileSync(
    path.join(stageDir, 'README.md'),
    `# stratix

一个跑在本地的多 Agent 编排服务：把设备上的编码 Agent（claude code / Codex / Kimi / MiniMax / DSH / OpenClaw 等）接进同一个网关——统一派单、统一状态、统一历史。

- **指挥官编排**：指定一个指挥官 Agent 下达目标，它拆解任务、按角色派单；Agent 认领任务（LRA 锁防抢），在独立 git worktree 中执行
- **验收门禁**：交付走门禁校验，结果结构化回传看板
- **headless 服务**：无桌面依赖；REST / WebSocket / MCP 三面接入，自带任务看板
- **本地优先**：数据不出机器；MIT 开源

## 安装

\`\`\`bash
npm i -g stratix
\`\`\`

## 快速开始

\`\`\`bash
stratix doctor   # 环境自检
stratix start    # 启动服务（默认 http://localhost:7523；PORT / WS_PORT / STRATIX_DATA_DIR / STRATIX_LOG_DIR 可覆盖）
\`\`\`

> 桌面指挥台（RTS 可视化界面）属于 Stratix World 客户端，不在本包内；本包为纯服务端（headless）。

源码与文档：https://github.com/stratix-rts/stratix · 问题反馈：https://github.com/stratix-rts/stratix/issues

MIT License. 构建证据：Stratix 仓 \`reports/design/split-m2/npm-public-package.md\`。
`,
  );
} else {
  fs.writeFileSync(
    path.join(stageDir, 'README.md'),
    `# @stratix/service（内部 dev 包）

Stratix 服务端构建产物的内部包，供 Stratix World 以 devDependency 消费（\`STRATIX_REMOTE!=1\` 本地回退模式）。

- 入口：\`dist/stratix-gateway/index.js\`（\`node dist/stratix-gateway/index.js\` 起独立服务）
- CLI：\`stratix-service\`（\`node_modules/.bin/stratix-service\`）
- 内容：服务端归属的编译产物 + 仓内 \`@stratix/contracts\` / \`@stratix-rts/task-engine\` 的产物
- 打包清单：\`pack-manifest.json\`（逐文件归属 + 交叉归属清单）

本包 \`private: true\`，**不做公开发布**。构建与烟测证据见 \`reports/design/split-m2/build-face.md\`。
`,
  );
}

/* 3.6 打包清单（逐文件归属 —— 「包内容清单与 manifest 归属自洽」的对账依据） */
const packManifest = {
  schemaVersion: '1',
  generatedBy: 'scripts/repo-split/pack-server.mjs',
  /* 内部包「一字不改」：mode / cliSupportFiles / public-cli-support 条目只在 --public 注入。 */
  ...(publicMode ? { mode: 'public' } : {}),
  entry: entryRel,
  packageName: pkg.name,
  packageVersion: pkg.version,
  counts: {
    distFiles: distFiles.length,
    embeddedPackageFiles: embeddedCopies.length,
    ...(publicMode ? { cliSupportFiles: cliSupportFiles.length } : {}),
    total: packedFiles.length + embeddedCopies.length + cliSupportFiles.length,
    byOwnership,
  },
  crossOwnership,
  manifestDrift: driftFiles,
  runtimeDependencies: dependencies,
  runtimeFromDevDependency,
  requireRewrites: rewrites,
  files: [
    ...packedFiles.map((rel) => {
      const info = classify(rel.replace(/\.d\.ts$/, '.js'));
      return { path: rel, ownership: info.ownership, manifestHit: info.manifestHit, kind: 'dist' };
    }),
    ...embeddedCopies.map((rel) => ({ path: rel, ownership: 'embedded-workspace-package', manifestHit: null, kind: 'embedded' })),
    ...(publicMode ? cliSupportFiles.map((rel) => ({ path: rel, ownership: 'public-cli-support', manifestHit: null, kind: 'public-cli-support' })) : []),
  ],
};
fs.writeFileSync(path.join(stageDir, 'pack-manifest.json'), `${JSON.stringify(packManifest, null, 2)}\n`);

/* ------------------------------------------------------------------ *
 * 4. npm pack
 * ------------------------------------------------------------------ */
let tarball = null;
if (!skipPack) {
  const result = spawnSync('npm', ['pack', '--pack-destination', outDir], {
    cwd: stageDir,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    console.error(result.stdout);
    console.error(result.stderr);
    process.exit(3);
  }
  const name = result.stdout.trim().split('\n').filter(Boolean).pop();
  tarball = path.join(outDir, name);
}

const summary = {
  outDir,
  stageDir,
  tarball,
  ...(publicMode ? { mode: 'public' } : {}),
  tarballBytes: tarball ? fs.statSync(tarball).size : null,
  entry: entryRel,
  closure: {
    total: seen.size,
    distFiles: distFiles.length,
    embeddedPackageFiles: embeddedCopies.length,
    ...(publicMode ? { cliSupportFiles: cliSupportFiles.length } : {}),
    byOwnership,
  },
  crossOwnership,
  manifestDrift: { count: driftFiles.length, sample: driftFiles.slice(0, 12) },
  runtimeDependencies: dependencies,
  runtimeFromDevDependency,
  requireRewrites: rewrites,
  unresolvedRelativeRequires: unresolved,
};
console.log(JSON.stringify(summary, null, 2));
