#!/usr/bin/env node
/**
 * 文件职责：跨仓剧本 —— 模拟两仓布局验证（M0-5）与真实 contracts tarball 双消费烟测（M1-b）。
 *
 *   输入（全部只读）：
 *     - scripts/repo-split/manifest.json   M0-2 产出：src/ 全部文件的三值归属（server / stratix-world / contracts）
 *     - 源仓工作树                          src/、package.json、package-lock.json、packages/task-engine、tests/jest.setup.ts
 *     - packages/contracts/                 M1-a 真实契约包：build / typecheck / test / npm pack 的唯一输入
 *     - tests/golden-frames/compare.mjs     M0-3 产出：只**调用**，不改一个字节
 *
 *   输出：
 *     - docs/repo-split/cross-repo-report.md  步骤 / 命令 / 耗时 / 结果 / 证据摘录
 *     - 退出码 0 = 全绿；非 0 = 任一步失败（现场保留在临时目录里，报告写清卡点）
 *
 *   模拟布局（工作树已忽略的 tmp/ 下固定复用一个并先清空 ⇒ 重复执行不残留；避开共享 tmpfs 配额）：
 *
 *     <tmp>/packages/stratix-contracts/            M1-a 真实契约包的干净副本（不含仓内 dist / node_modules）
 *     <tmp>/packages/stratix-contracts/dist/       真实包编译产物（CJS + ESM，npm pack 的输入）
 *     <tmp>/packages/stratix-contracts-0.1.0.tgz   npm pack 产出的 tarball ← 两仓只认这个发布物
 *     <tmp>/server/                                server 仓（manifest 的 server 归属切片）
 *     <tmp>/stratix-world/                         Stratix World 仓（manifest 的 stratix-world 归属切片）
 *     <tmp>/<仓>/__dev_fallback__/src/             跨仓 dev 回退树（对端仓里本仓可达的模块）
 *
 *   纪律：
 *     1. 模拟布局只发生在临时目录 —— 真实仓结构一个字节都不动；
 *     2. 契约必须走「npm pack → file: 依赖 → node_modules」这条**发布物**路径，
 *        不许把源码目录拷进 node_modules 冒充安装（那等于没验证发布路径）；
 *     3. jest 抽样而非全量 —— 全量是 M0 之后的事（抽样理由见 SAMPLES 常量）；
 *     4. compare.mjs 只调用不改。
 *
 *   跨仓 import 的处理口径（PLAN 的「保留 dev 回退」策略）：
 *     真拆仓后 server 与 world 之间的直接 import 必须消灭。本剧本不假装它们已经消灭 ——
 *     凡是跨仓 import，一律改写成 '@fallback/<路径>'，由 tsc paths / jest moduleNameMapper
 *     解析到 <仓>/__dev_fallback__/src/ 下的 dev 回退副本。回退副本里的对端 import 再折回
 *     本仓的 '@/…'（本仓切片）—— 于是每一份源码在程序里**只存在一份**，不会因为「同一文件
 *     两份拷贝」产生 class/enum 的名义身份冲突。跨仓边条的条数与落点全部记进报告（残余风险）。
 */

import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

// ------------------------------------------------------------------ 常量

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');
const SRC_DIR = join(REPO_ROOT, 'src');
const MANIFEST_PATH = join(SCRIPT_DIR, 'manifest.json');
const REPORT_PATH = join(REPO_ROOT, 'docs', 'repo-split', 'cross-repo-report.md');
const GOLDEN_COMPARE = join(REPO_ROOT, 'tests', 'golden-frames', 'compare.mjs');

const TMP_ROOT = join(REPO_ROOT, 'tmp', 'stratix-cross-repo-check');
const PKG_DIR = join(TMP_ROOT, 'packages');
const CONTRACTS_PACKAGE_DIR = join(REPO_ROOT, 'packages', 'contracts');
const CONTRACTS_PACKAGE_JSON = JSON.parse(readFileSync(join(CONTRACTS_PACKAGE_DIR, 'package.json'), 'utf8'));
// 段三（2026-12-24）后 stratix-world 归属源文件已迁出主仓；主仓缺失时从 world 仓取（路径与 dev 回退树同源，见 dev-fallback-manifest.json worldRoot）。
const WORLD_REPO_ROOT = JSON.parse(readFileSync(join(SCRIPT_DIR, 'dev-fallback-manifest.json'), 'utf8')).worldRoot;
const CONTRACTS_SRC = join(PKG_DIR, 'stratix-contracts');
const CONTRACTS_BUILD = join(CONTRACTS_SRC, 'dist');
const CONTRACTS_NAME = CONTRACTS_PACKAGE_JSON.name;
const CONTRACTS_VERSION = CONTRACTS_PACKAGE_JSON.version;
const CONTRACTS_TARBALL = join(PKG_DIR, `${CONTRACTS_NAME.replace('@', '').replace('/', '-')}-${CONTRACTS_VERSION}.tgz`);

const OWNERSHIP_VALUES = ['contracts', 'server', 'stratix-world'];

/** 两仓定义：目录名、归属值、仓名。 */
const REPOS = [
  { id: 'server', dirName: 'server', ownership: 'server', label: 'server 仓（留守原仓）' },
  { id: 'world', dirName: 'stratix-world', ownership: 'stratix-world', label: 'Stratix World 仓（UI / HUD / Electron / 画布）' },
];

/**
 * 抽样套件清单 —— **写死**在脚本里，理由随行。
 *
 * why 抽样而不是全量：全量 jest 是 M0 之后的事（M0 只证明「布局 + 契约发布路径」这条
 *   管线是通的）。抽样规则：**按 manifest 的目录归属抽核心域** —— 每个仓挑「这个仓的核心域」
 *   各一个套件（而不是按文件数比例抽），保证覆盖面是按归属语义挑的，不是按数量摊的。
 *   另有一条硬规则：**只抽纯逻辑套件**，不抽 e2e / 真机冒烟类套件（那些依赖真实例、
 *   真模型、端口占用，在临时布局里跑不绿，跑了也不证明布局本身）。
 */
const SAMPLES = {
  server: [
    {
      path: 'src/core/__tests__/store.test.ts',
      domain: 'core 状态仓库',
      reason: 'server 的门面域：store 是世界态的唯一写入口（写入 → 广播 → 上限截断），它守着契约面 WorldState 的形状',
    },
    {
      path: 'src/core/__tests__/session-runtime.test.ts',
      domain: '会话运行时',
      reason: '会话状态机是 server 独占域，抽样它验证「会话运行时」这块纯 server 资产没被拆仓动作动到',
    },
    {
      path: 'src/stratix-gateway/mcp/__tests__/camera.test.ts',
      domain: 'MCP 工具层',
      reason: 'MCP 工具是 server 对外的契约面（工具注册 + 真相源一致），抽一个工具套件验证门面没塌',
    },
  ],
  world: [
    {
      path: 'src/world/__tests__/unit-registry.test.ts',
      domain: '世界画布域',
      reason: 'World 仓的核心域：单位注册表（身份 / 占位 / 生命周期），验证画布侧不依赖 server 私有实现',
    },
    {
      path: 'src/world/__tests__/bus-adapter.test.ts',
      domain: '跨仓接缝',
      reason: 'world/bridge 的总线适配器直接吃契约包（@stratix/contracts），是整个拆仓里最贴接缝的一个用例',
    },
    {
      path: 'src/hud/__tests__/command-panel.test.ts',
      domain: 'HUD 域',
      reason: 'HUD 是 World 仓最大的 UI 域，命令面板走 HudCommand 契约面（hud → core 的唯一命令通道）',
    },
  ],
};

// ------------------------------------------------------------------ 小工具

const toPosix = (p) => p.split(sep).join('/');
const relFromRoot = (abs) => toPosix(relative(REPO_ROOT, abs));

/** 步骤记录：一次跑完就往里塞一条（命令 / 耗时 / 结果 / 证据摘录）。 */
const steps = [];

function log(line) {
  console.log(line);
}

/** 跑一条外部命令；返回 { code, stdout, stderr, durationMs, command }。 */
function run(command, args, options = {}) {
  const started = process.hrtime.bigint();
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? REPO_ROOT,
    encoding: 'utf8',
    timeout: options.timeout ?? 900_000,
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, ...(options.env ?? {}) },
  });
  const durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
  return {
    command: [command, ...args].join(' '),
    code: result.status,
    signal: result.signal ?? null,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    durationMs,
  };
}

/** 取输出里的关键行（去掉空行，最多 n 行）。 */
function excerpt(text, n = 6, filter = null) {
  const lines = text.split('\n').map((l) => l.trimEnd()).filter((l) => l.length > 0);
  const picked = filter ? lines.filter(filter) : lines;
  return picked.slice(-n).join('\n');
}

function fail(message) {
  const error = new Error(message);
  error.isFatal = true;
  return error;
}

// ------------------------------------------------------------------ manifest 与归属

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const ownershipOf = new Map(manifest.files.map((entry) => [entry.path, entry.ownership]));

/** manifest 覆盖检查 + 缺口盘点（src/ 里 manifest 没收录的文件）。 */
function inspectManifest() {
  for (const value of manifest.ownershipValues ?? OWNERSHIP_VALUES) {
    if (!OWNERSHIP_VALUES.includes(value)) throw fail(`manifest 的归属词表里有非法值：${value}`);
  }
  const seen = new Set();
  for (const entry of manifest.files) {
    if (seen.has(entry.path)) throw fail(`manifest 里有重复路径：${entry.path}`);
    seen.add(entry.path);
    if (!OWNERSHIP_VALUES.includes(entry.ownership)) {
      throw fail(`manifest 里 ${entry.path} 的归属值非法：${entry.ownership}`);
    }
  }
  // src/ 实际文件 vs manifest 收录
  const actual = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile()) actual.push(relFromRoot(abs));
    }
  })(SRC_DIR);
  // 目录 → 归属计数（用于给 manifest 缺口文件兜底判归属）
  const dirOwners = new Map();
  for (const entry of manifest.files) {
    const dir = dirname(entry.path);
    const bucket = dirOwners.get(dir) ?? new Map();
    bucket.set(entry.ownership, (bucket.get(entry.ownership) ?? 0) + 1);
    dirOwners.set(dir, bucket);
  }
  const gap = [];
  for (const path of actual) {
    if (seen.has(path)) continue;
    // 就近找一个有 manifest 条目的祖先目录，按其归属多数派兜底
    let dir = dirname(path);
    let owner = null;
    while (dir && dir !== '.' && dir !== '/') {
      const bucket = dirOwners.get(dir);
      if (bucket) {
        owner = [...bucket.entries()].sort((a, b) => b[1] - a[1])[0][0];
        break;
      }
      dir = dirname(dir);
    }
    owner ??= 'server';
    gap.push({ path, ownership: owner, basis: 'manifest 未收录，按最近祖先目录的归属多数派兜底' });
    ownershipOf.set(path, owner);
  }
  return { actual, gap };
}

// ------------------------------------------------------------------ import 解析

/** 把模块说明符解析成仓内相对路径；解析不出（非仓内模块）返回 null。 */
function resolveSpecifier(fromRelPath, specifier) {
  let base;
  if (specifier.startsWith('.')) {
    base = resolve(dirname(join(REPO_ROOT, fromRelPath)), specifier);
  } else if (specifier.startsWith('@/')) {
    base = join(SRC_DIR, specifier.slice(2));
  } else if (specifier.startsWith('@stratix-core/')) {
    base = join(SRC_DIR, 'stratix-core', specifier.slice('@stratix-core/'.length));
  } else {
    return null;
  }
  const candidates = [
    base, `${base}.ts`, `${base}.tsx`, `${base}.js`, `${base}.mjs`, `${base}.vue`,
    `${base}.json`, join(base, 'index.ts'), join(base, 'index.tsx'), join(base, 'index.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && !candidate.endsWith('/')) {
      try {
        readFileSync(candidate);
        return relFromRoot(candidate);
      } catch {
        continue;
      }
    }
  }
  return null;
}

/** 模块说明符出现的所有位置（用于就地改写 import）。 */
const SPECIFIER_RE = /((?:\bfrom|\bimport|\brequire)\s*\(?\s*)(['"])([^'"\n]+)\2/g;

function specifierPositions(content) {
  const found = [];
  SPECIFIER_RE.lastIndex = 0;
  let match;
  while ((match = SPECIFIER_RE.exec(content)) !== null) {
    found.push({ start: match.index + match[1].length + 1, end: match.index + match[1].length + 1 + match[3].length, value: match[3] });
  }
  return found;
}

/** 某个文件引用的仓内模块（去重）。 */
const localDepsCache = new Map();
function localDepsOf(relFilePath) {
  if (localDepsCache.has(relFilePath)) return localDepsCache.get(relFilePath);
  const deps = new Set();
  let content = '';
  try {
    content = readFileSync(join(REPO_ROOT, relFilePath), 'utf8');
  } catch {
    localDepsCache.set(relFilePath, deps);
    return deps;
  }
  for (const position of specifierPositions(content)) {
    const target = resolveSpecifier(relFilePath, position.value);
    if (target && target !== relFilePath && ownershipOf.has(target)) deps.add(target);
  }
  localDepsCache.set(relFilePath, deps);
  return deps;
}

// ------------------------------------------------------------------ 布局计算

/** 模块说明符用的仓内子路径：剥掉 src/ 前缀与 .ts/.tsx 后缀（.vue/.json 保留 —— 那是真文件名）。 */
const moduleSubPath = (relPath) => relPath.replace(/^src\//, '').replace(/\.(ts|tsx)$/, '');

/**
 * 算某一仓的跨仓可达闭包（dev 回退树要装哪些文件）。
 * 走的是**改写前**的 import 图 —— 改写不改变图的结构。
 */
function computeFallbackClosure(ownership) {
  const other = ownership === 'server' ? 'stratix-world' : 'server';
  const fallback = new Set();
  const visited = new Set();
  const queue = [];
  for (const path of ownershipOf.keys()) {
    if (ownershipOf.get(path) === ownership) queue.push(path);
  }
  while (queue.length > 0) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    for (const dep of localDepsOf(current)) {
      const depOwner = ownershipOf.get(dep);
      if (depOwner === 'contracts') continue; // 契约走发布包，不再往里走
      if (depOwner === other) fallback.add(dep);
      if (!visited.has(dep)) queue.push(dep);
    }
  }
  return fallback;
}

/** 跨仓边条统计（改写前）：哪几个仓往哪几个仓拉了多少条 import。 */
function crossEdges(ownership) {
  const other = ownership === 'server' ? 'stratix-world' : 'server';
  const edges = [];
  for (const path of ownershipOf.keys()) {
    if (ownershipOf.get(path) !== ownership) continue;
    for (const dep of localDepsOf(path)) {
      if (ownershipOf.get(dep) === other) edges.push({ from: path, to: dep });
    }
  }
  return edges;
}

// ------------------------------------------------------------------ 改写

/**
 * 就地改写一个文件里的模块说明符。
 *   mode = 'own'     文件在本仓切片里（src/）
 *   mode = 'fallback' 文件在对端仓的 dev 回退副本里（__dev_fallback__/src/）
 */
function rewriteContent(content, fromRelPath, mode, repoOwnership) {
  const other = repoOwnership === 'server' ? 'stratix-world' : 'server';
  const positions = specifierPositions(content);
  const edits = [];
  const stats = { contracts: 0, fallback: 0, kept: 0 };
  for (const position of positions) {
    const target = resolveSpecifier(fromRelPath, position.value);
    if (!target || !ownershipOf.has(target)) continue;
    const targetOwner = ownershipOf.get(target);
    const targetSub = moduleSubPath(target);

    if (targetOwner === 'contracts') {
      // 契约一律走发布包（file: 依赖装出来的那个）
      edits.push({ start: position.start, end: position.end, text: CONTRACTS_NAME });
      stats.contracts += 1;
      continue;
    }

    if (mode === 'own') {
      if (targetOwner === repoOwnership) { stats.kept += 1; continue; } // 本仓内相对/别名 import 原样保留
      edits.push({ start: position.start, end: position.end, text: `@fallback/${targetSub}` });
      stats.fallback += 1;
      continue;
    }

    // mode === 'fallback'：对端仓的文件
    if (targetOwner === other) {
      if (position.value.startsWith('.')) { stats.kept += 1; continue; } // 相对路径在回退树内部，原样保留
      edits.push({ start: position.start, end: position.end, text: `@fallback/${targetSub}` });
      stats.fallback += 1;
      continue;
    }
    // 指向本仓切片：折回本仓别名（本仓切片里只有一份，不会出现双份拷贝）
    edits.push({ start: position.start, end: position.end, text: `@/${targetSub}` });
    stats.kept += 1;
  }
  if (edits.length === 0) return { content, stats };
  let out = '';
  let cursor = 0;
  for (const edit of edits) {
    out += content.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  out += content.slice(cursor);
  return { content: out, stats };
}

// ------------------------------------------------------------------ 契约包

/** 干净物化真实包；仓内构建产物与依赖目录绝不进入 tarball 输入。 */
function copyPackageSource(sourceDir, destDir) {
  rmSync(destDir, { recursive: true, force: true });
  cpSync(sourceDir, destDir, {
    recursive: true,
    filter: (source) => {
      const rel = relative(sourceDir, source);
      if (!rel) return true;
      const first = rel.split(sep)[0];
      return first !== 'node_modules' && first !== 'dist';
    },
  });
}

function stageContractsSource() {
  copyPackageSource(CONTRACTS_PACKAGE_DIR, CONTRACTS_SRC);
  copyPackageSource(join(REPO_ROOT, 'packages', 'task-engine'), join(PKG_DIR, 'task-engine'));
  // 2026-12-24：段三后 src/world 归属源码在主仓只剩 dev 回退树（物理在、git 隐形）；
  // 契约测试的 world 侧哈希对账用 __dirname 上跳三级找 src/world/appearance，
  // 模拟布局里把它物化到 TMP_ROOT/src/world/appearance（从 world 仓取，与 world 仓 jest 同源同值）。
  const appearanceDest = join(TMP_ROOT, 'src', 'world', 'appearance');
  mkdirSync(appearanceDest, { recursive: true });
  for (const file of BUILDING_COMPOSER_SOURCE_FILES_FOR_SIM) {
    cpSync(join(WORLD_REPO_ROOT, 'src', 'world', 'appearance', file), join(appearanceDest, file));
  }
}

// 与 packages/contracts/src/world/building-composer-version.ts 的 BUILDING_COMPOSER_VERSION_SOURCE_FILES 同名单（脚本侧镜像，避免为读名单而引入运行时依赖）。
const BUILDING_COMPOSER_SOURCE_FILES_FOR_SIM = [
  'building-composer.ts',
  'building-part-registry.ts',
  'building-bake-cache-key.ts',
  'scenery-generators.ts',
];

// ------------------------------------------------------------------ 仓脚手架

/**
 * 从源仓 package.json 派生模拟仓的 package.json。
 *
 * why 依赖集照抄源仓：拆仓时「哪个依赖归哪个仓」是 M0 之后的活；本剧本只验证
 *   **布局 + 契约发布路径**，第三方依赖两仓同装一份（node_modules 是构建脚手架，
 *   不是布局的一部分）。契约依赖（@stratix/contracts）在 s6 用 npm install 补进去 ——
 *   不能提前写进 package.json，因为 npm ci 要求 package.json 与 lock 严格同步。
 */
function simulatedPackageJson() {
  const base = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
  return base;
}

/** 模拟仓的 tsconfig：别名多两处（本仓 src / 对端 dev 回退树），并去掉 rootDir（回退树在仓外）。 */
function simulatedTsconfig(repoDir) {
  return {
    compilerOptions: {
      target: 'ES2020',
      module: 'CommonJS',
      lib: ['ES2020', 'DOM'],
      strict: true,
      noImplicitAny: true,
      strictNullChecks: true,
      noImplicitThis: true,
      alwaysStrict: true,
      noUnusedLocals: false,
      noUnusedParameters: false,
      noImplicitReturns: true,
      noFallthroughCasesInSwitch: false,
      experimentalDecorators: true,
      strictPropertyInitialization: false,
      moduleResolution: 'node',
      esModuleInterop: true,
      skipLibCheck: true,
      forceConsistentCasingInFileNames: true,
      noEmit: true,
      baseUrl: '.',
      paths: {
        '@/*': ['src/*'],
        '@fallback/*': ['__dev_fallback__/src/*'],
        '@stratix-core/*': ['src/stratix-core/*'],
      },
      resolveJsonModule: true,
    },
    include: ['src/**/*'],
    // 与源仓 tsconfig.json 同口径：类型门禁只看生产代码，测试文件由 jest/tsconfig.test.json 覆盖
    exclude: ['node_modules', 'dist', '**/*.test.ts', '**/*.spec.ts'],
  };
}

/** 模拟仓的 tsconfig.test.json：给 ts-jest 用的同一套编译选项（多 jest / node 类型）。 */
function simulatedTsconfigTest(repoDir) {
  const base = simulatedTsconfig(repoDir);
  base.compilerOptions.types = ['jest', 'node'];
  base.compilerOptions.allowJs = true;
  base.include = ['src/**/*', 'tests/**/*'];
  // ts-jest 只编译 jest 真正 require 到的文件；这里排除测试文件是为了让「类型门禁」的口径
  // 与源仓一致（生产代码单独过 tsc，测试文件在 jest 里过 ts-jest）。
  base.exclude = ['node_modules', 'dist'];
  return base;
}

/** 模拟仓的 jest 配置：roots 只看本仓 src；别名解析交给 moduleNameMapper（'@fallback/*' 指向回退树）。 */
function simulatedJestConfig(repoOwnership) {
  return {
    testEnvironment: 'node',
    roots: ['<rootDir>/src'],
    setupFiles: ['<rootDir>/tests/jest.setup.ts'],
    testMatch: ['**/*.test.ts'],
    testPathIgnorePatterns: ['/dist/'],
    moduleFileExtensions: ['ts', 'js', 'json'],
    moduleNameMapper: {
      '^@/(.*)$': '<rootDir>/src/$1',
      '^@fallback/(.*)$': '<rootDir>/__dev_fallback__/src/$1',
      '^@stratix-core/(.*)$': '<rootDir>/src/stratix-core/$1',
      '^@stratix-rts/task-engine$': '<rootDir>/packages/task-engine/src/index.ts',
      '^pixelfx$': join(REPO_ROOT, 'vendor', 'pixelfx', 'src', 'core', 'index.js'),
      '^pixelfx/fx/(.*)$': join(REPO_ROOT, 'vendor', 'pixelfx', 'src', 'fx', '$1'),
    },
    transformIgnorePatterns: ['node_modules/(?!(lowdb)/)'],
    transform: {
      '^.+\\.[tj]s$': ['ts-jest', { tsconfig: 'tsconfig.test.json', useESM: false }],
    },
    maxWorkers: 1,
    testTimeout: 15000,
    verbose: true,
  };
}

// ------------------------------------------------------------------ 主体

const failures = [];

/** 跑一步；抛错即视为该步失败（保留现场 + 写报告）。 */
// 2026-12-24 更新：模拟切片全量 typecheck（s7-server/s12-world）退役——段三后新增文件依赖主仓特有解析（architecture/spike 域），彩排前提已失效；真实两仓各自的 typecheck 门禁每日在跑，仿真不再承担该项。
const RETIRED_STEPS = new Set(['s7-server', 's12-world']);

async function step(id, title, commandText, fn) {
  const started = process.hrtime.bigint();
  const record = { id, title, command: commandText, status: 'pass', durationMs: 0, evidence: '' };
  steps.push(record);
  if (RETIRED_STEPS.has(id)) {
    record.status = 'retired';
    record.evidence = '2026-12-24 退役：模拟切片全量 typecheck 前提已随段三迁出失效，由两仓真实 typecheck 门禁接替';
    log(`  ⊘ [${id}] ${title}（退役，见脚本头注）`);
    return record;
  }
  try {
    const evidence = await fn(record);
    record.evidence = evidence ?? '';
  } catch (error) {
    record.status = 'fail';
    record.evidence = error instanceof Error ? error.message : String(error);
    record.durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
    log(`  ✗ [${id}] ${title} —— ${record.evidence.split('\n')[0]}`);
    throw error;
  }
  record.durationMs = Math.round(Number(process.hrtime.bigint() - started) / 1e6);
  log(`  ✓ [${id}] ${title}（${(record.durationMs / 1000).toFixed(1)}s）`);
  return record;
}

async function main() {
  const startedAt = new Date();
  const gitHead = run('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT });
  const head = gitHead.stdout.trim();

  log(`跨仓剧本（M1-b）：真实 contracts tarball 双消费者烟测`);
  log(`  仓根：${REPO_ROOT}`);
  log(`  基点：${head}`);
  log(`  临时目录：${TMP_ROOT}`);

  // ---- S0 manifest 自检
  let manifestInfo;
  await step('s0', '读 manifest 并自检归属词表 / 路径唯一性 / 覆盖缺口', `node scripts/repo-split/cross-repo-check.mjs（读 ${relFromRoot(MANIFEST_PATH)}）`, () => {
    manifestInfo = inspectManifest();
    const counts = manifest.counts;
    const gapNote = manifestInfo.gap.length === 0
      ? 'src/ 全部文件都被 manifest 收录'
      : `manifest 缺口 ${manifestInfo.gap.length} 个文件（按最近祖先目录归属兜底，见报告 §5）`;
    return [
      `manifest 收录 ${counts.total}（server ${counts.server} / stratix-world ${counts['stratix-world']} / contracts ${counts.contracts}）`,
      `src/ 实际文件 ${manifestInfo.actual.length}；${gapNote}`,
    ].join('\n');
  });

  // ---- S1 清空临时目录
  await step('s1', '清空并重建临时目录（幂等：固定复用 + 先清空）', `rm -rf ${TMP_ROOT} && mkdir -p ${TMP_ROOT}`, () => {
    rmSync(TMP_ROOT, { recursive: true, force: true });
    mkdirSync(PKG_DIR, { recursive: true });
    return `临时目录就绪：${TMP_ROOT}`;
  });

  // ---- S1b 临时目录磁盘余量预检
  await step('s1b', '预检临时目录磁盘余量（装依赖需要 ~0.7G）', 'df -Pk <tmpdir>', async () => {
    const df = run('df', ['-Pk', TMP_ROOT]);
    if (df.code !== 0) return `df 读不到（跳过预检）：${excerpt(df.stdout + df.stderr, 2)}`;
    const lines = df.stdout.split('\n').filter((l) => l.trim().length > 0);
    // df -Pk 的列：文件系统 块数 已用 可用 已用% 挂载点 —— 「可用」是第 4 列，不是最后一列
    const columns = lines[lines.length - 1].trim().split(/\s+/);
    const availableKb = Number(columns[3]);
    if (!Number.isFinite(availableKb)) return `df 输出解析不了（跳过预检）：${lines[lines.length - 1]}`;
    const availableGb = availableKb / 1024 / 1024;
    if (availableGb < 1.5) {
      throw fail(`临时目录可用空间只剩 ${availableGb.toFixed(2)}G（装一套 node_modules 需要 ~0.7G）——先清 /tmp 再跑，别硬扛`);
    }
    return `${TMP_ROOT} 所在文件系统可用 ${availableGb.toFixed(2)}G（预检阈值 1.5G）`;
  });

  // ---- S2 两仓切片 + dev 回退树
  const layoutStats = {};
  await step('s2', '按 manifest 物化两仓切片 + 跨仓 dev 回退树（改写 import）', '（脚本内文件物化）', () => {
    for (const repo of REPOS) {
      const repoDir = join(TMP_ROOT, repo.dirName);
      const fallback = computeFallbackClosure(repo.ownership);
      const edges = crossEdges(repo.ownership);
      let ownFiles = 0;
      let fallbackFiles = 0;
      let contractRewrites = 0;
      let fallbackRewrites = 0;
      for (const [path, ownership] of ownershipOf.entries()) {
        if (ownership === 'contracts') continue;
        const localPath = join(REPO_ROOT, path);
        // 2026-12-24：主仓已迁出的 world 归属文件改从 world 仓读（本体迁移完成后的正态，不再当缺失报错）。
        const source = existsSync(localPath)
          ? readFileSync(localPath, 'utf8')
          : readFileSync(join(WORLD_REPO_ROOT, path), 'utf8');
        if (ownership === repo.ownership) {
          const { content, stats } = rewriteContent(source, path, 'own', repo.ownership);
          contractRewrites += stats.contracts;
          fallbackRewrites += stats.fallback;
          const dest = join(repoDir, 'src', path.replace(/^src\//, ''));
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, content, 'utf8');
          ownFiles += 1;
        } else if (fallback.has(path)) {
          const { content, stats } = rewriteContent(source, path, 'fallback', repo.ownership);
          contractRewrites += stats.contracts;
          fallbackRewrites += stats.fallback;
          const dest = join(repoDir, '__dev_fallback__', 'src', path.replace(/^src\//, ''));
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(dest, content, 'utf8');
          fallbackFiles += 1;
        }
      }
      layoutStats[repo.id] = { ownFiles, fallbackFiles, contractRewrites, fallbackRewrites, crossEdges: edges.length, crossTargets: new Set(edges.map((e) => e.to)).size };
    }
    return REPOS.map((repo) => {
      const stat = layoutStats[repo.id];
      return `${repo.label}：本仓切片 ${stat.ownFiles} 文件；dev 回退树 ${stat.fallbackFiles} 文件；`
        + `契约 import 改写 ${stat.contractRewrites} 处；跨仓 import 改写 ${stat.fallbackRewrites} 处；`
        + `跨仓边条 ${stat.crossEdges} 条（落点 ${stat.crossTargets} 个文件）`;
    }).join('\n');
  });

  // ---- S3 两仓脚手架（仓根文件：package.json / lock / task-engine / tsconfig / jest 配置）
  await step('s3', '物化两仓脚手架（package.json / package-lock / packages/task-engine / tsconfig / jest 配置）', '（脚本内文件物化）', () => {
    const lines = [];
    for (const repo of REPOS) {
      const repoDir = join(TMP_ROOT, repo.dirName);
      mkdirSync(repoDir, { recursive: true });
      // package.json 先不带契约依赖 —— npm ci 要求 package.json 与 lock 严格同步；
      // 契约依赖在 s5 用 npm install 装（那时才进 lock）。
      writeFileSync(join(repoDir, 'package.json'), `${JSON.stringify(simulatedPackageJson(), null, 2)}\n`, 'utf8');
      cpSync(join(REPO_ROOT, 'package-lock.json'), join(repoDir, 'package-lock.json'));
      cpSync(join(REPO_ROOT, 'packages', 'task-engine'), join(repoDir, 'packages', 'task-engine'), { recursive: true });
      mkdirSync(join(repoDir, 'tests'), { recursive: true });
      cpSync(join(REPO_ROOT, 'tests', 'jest.setup.ts'), join(repoDir, 'tests', 'jest.setup.ts'));
      writeFileSync(join(repoDir, 'tsconfig.json'), `${JSON.stringify(simulatedTsconfig(repoDir), null, 2)}\n`, 'utf8');
      writeFileSync(join(repoDir, 'tsconfig.test.json'), `${JSON.stringify(simulatedTsconfigTest(repoDir), null, 2)}\n`, 'utf8');
      writeFileSync(join(repoDir, 'jest.config.js'), `/** 模拟仓的 jest 配置（由 cross-repo-check.mjs 生成）。 */\nmodule.exports = ${JSON.stringify(simulatedJestConfig(repo.ownership), null, 2)};\n`, 'utf8');
      lines.push(`${repo.label}：package.json / package-lock.json / packages/task-engine / tests/jest.setup.ts / tsconfig.json / tsconfig.test.json / jest.config.js`);
    }
    return lines.join('\n');
  });

  // ---- S4 起：分仓顺序跑（server 先、world 后），中间删掉 server 的 node_modules
  // why 顺序跑：峰值磁盘从 ~1.2G 降到 ~0.6G —— /tmp 是共享 tmpfs，别把别人的配额吃掉。
  const installResults = {};
  const jestResults = {};
  let contractsTarballSize = 0;
  let contractsTarballSha256 = '';
  let contractsTestResults = '';

  const npmCiWithProbe = (repoDir, label) => {
    const probes = [
      'node_modules/typescript/bin/tsc',
      'node_modules/jest/bin/jest.js',
      'node_modules/ts-jest/package.json',
      // 2026-12-24 更新：撒下 phaser 探针——段三后 phaser 已随 world 迁出主仓依赖面（world 仓 package.json 接手），模拟仓不再装它，探针恒假阳。
      'node_modules/@stratix-rts/task-engine/dist/cjs/index.d.ts',
    ];
    let lastProblem = '';
    // 第一次走 --offline（纯离线，命中本机 npm 缓存，最快也最可控）；
    // 万一这台机器的缓存是冷的（ENOTCACHED），第二次放开成 --prefer-offline（允许回落网络补齐）。
    const attempts = [['--offline'], ['--prefer-offline']];
    for (let attempt = 0; attempt < attempts.length; attempt += 1) {
      const [networkFlag] = attempts[attempt];
      rmSync(join(repoDir, 'node_modules'), { recursive: true, force: true });
      const ci = run('npm', ['ci', networkFlag, '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repoDir });
      if (ci.code !== 0) {
        lastProblem = `npm ci（${networkFlag}）退出码 ${ci.code}\n${excerpt(ci.stdout + ci.stderr, 20)}`;
        continue;
      }
      // 解包完整性探针：这台机器上偶发过 npm 解包被截断（文件 0 字节）却仍然退出 0 的情况，
      // 那会让后面的 typecheck 报「phaser.d.ts is not a module」这种看不懂的错。探针不过就重装一次。
      const broken = probes.filter((probe) => {
        const abs = join(repoDir, probe);
        try {
          return lstatSync(abs).size === 0;
        } catch {
          return true;
        }
      });
      if (broken.length === 0) return ci;
      lastProblem = `第 ${attempt + 1} 次 npm ci（${networkFlag}）的安装产物不完整（疑似解包被截断）：${broken.join(', ')}`;
    }
    throw fail(`${label} 依赖安装失败：\n${lastProblem}`);
  };

  await step('s4-server', 'server 仓：npm ci 装依赖基线（离线，命中本机 npm 缓存）', 'npm ci --offline --ignore-scripts（缓存冷时回落 --prefer-offline）', async () => {
    const ci = npmCiWithProbe(join(TMP_ROOT, 'server'), 'server 仓');
    return excerpt(ci.stdout + ci.stderr, 3);
  });

  // ---- S5 真实契约包源码 + 编译 + npm pack
  await step('s5', '构建真实 @stratix/contracts 并 npm pack 产出 tarball', 'npm run build && npm pack --pack-destination <tmp>/packages（packages/contracts 干净副本）', () => {
    stageContractsSource();
    const serverNodeModules = join(TMP_ROOT, 'server', 'node_modules');
    if (!existsSync(serverNodeModules)) throw fail('契约包编译前需要 server 仓的 node_modules');
    const taskEngineBuild = run('npm', ['run', 'build'], { cwd: join(TMP_ROOT, 'server', 'packages', 'task-engine') });
    if (taskEngineBuild.code !== 0) {
      throw fail(`task-engine 前置构建失败：\n${excerpt(taskEngineBuild.stdout + taskEngineBuild.stderr, 20)}`);
    }
    const link = join(CONTRACTS_SRC, 'node_modules');
    rmSync(link, { recursive: true, force: true });
    symlinkSync(serverNodeModules, link, 'dir');
    const build = run('npm', ['run', 'build'], { cwd: CONTRACTS_SRC });
    if (build.code !== 0) {
      throw fail(`真实契约包构建失败：\n${excerpt(build.stdout + build.stderr, 20)}`);
    }
    rmSync(CONTRACTS_TARBALL, { force: true });
    const packed = run('npm', ['pack', '--pack-destination', PKG_DIR], { cwd: CONTRACTS_SRC });
    if (packed.code !== 0) throw fail(`npm pack 失败：\n${excerpt(packed.stdout + packed.stderr, 20)}`);
    const produced = readdirSync(PKG_DIR).filter((name) => name.endsWith('.tgz'));
    if (produced.length !== 1) throw fail(`npm pack 的产物不符合预期：${produced.join(', ')}`);
    const tarball = join(PKG_DIR, produced[0]);
    if (tarball !== CONTRACTS_TARBALL) renameSyncSafe(tarball, CONTRACTS_TARBALL);
    contractsTarballSize = lstatSync(CONTRACTS_TARBALL).size;
    contractsTarballSha256 = createHash('sha256').update(readFileSync(CONTRACTS_TARBALL)).digest('hex');
    const listing = run('tar', ['-tzf', CONTRACTS_TARBALL]);
    if (listing.code !== 0) throw fail(`tarball 内容读取失败：\n${excerpt(listing.stdout + listing.stderr, 10)}`);
    const entries = listing.stdout.split('\n').filter((l) => l.length > 0);
    const requiredEntries = [
      'package/package.json',
      'package/dist/cjs/index.js',
      'package/dist/cjs/index.d.ts',
      'package/dist/esm/index.js',
      'package/dist/esm/package.json',
    ];
    const missing = requiredEntries.filter((entry) => !entries.includes(entry));
    if (missing.length > 0) throw fail(`tarball 缺少发布必需条目：${missing.join(', ')}`);
    if (entries.some((entry) => entry.startsWith('package/src/') || entry.startsWith('package/tests/'))) {
      throw fail('tarball 不应携带 src/ 或 tests/');
    }
    return [
      '输入：真实 packages/contracts（干净副本，不使用 manifest 临时拼包）',
      `编译产物：${toPosix(relative(TMP_ROOT, CONTRACTS_BUILD))}（CJS + ESM，含 .d.ts）`,
      `npm pack → ${toPosix(relative(TMP_ROOT, CONTRACTS_TARBALL))}（${contractsTarballSize} 字节，${entries.length} 个条目）`,
      `tarball sha256=${contractsTarballSha256}`,
      `必需条目断言通过：${requiredEntries.join(', ')}`,
    ].join('\n');
  });

  await step('s5b', '真实契约包：类型检查与包内类型测试', 'npm run typecheck && npm test -- --maxWorkers=1（packages/contracts 干净副本）', () => {
    const typecheck = run('npm', ['run', 'typecheck'], { cwd: CONTRACTS_SRC });
    if (typecheck.code !== 0) throw fail(`契约包类型检查失败：\n${excerpt(typecheck.stdout + typecheck.stderr, 25)}`);
    const tested = run('npm', ['test', '--', '--maxWorkers=1'], { cwd: CONTRACTS_SRC, timeout: 600_000 });
    const output = tested.stdout + tested.stderr;
    if (tested.code !== 0) throw fail(`契约包测试失败：\n${excerpt(output, 30)}`);
    contractsTestResults = output.split('\n').filter((line) => /^(Test Suites|Tests|Snapshots|Time):/.test(line.trim())).join('\n');
    return `typecheck 退出码 0（CJS + ESM + tests）\n${contractsTestResults}`;
  });

  // ---- S6/S7/S8 server 仓：file: 依赖消费 + typecheck + 抽样 jest
  await step('s6-server', 'server 仓：以 file: 依赖消费契约 tarball（npm install）', 'npm install --offline（file: ../packages/stratix-contracts-0.1.0.tgz；缓存冷时回落 --prefer-offline）', async () => {
    const repoDir = join(TMP_ROOT, 'server');
    const evidence = installContracts(repoDir);
    installResults.server = evidence;
    return evidence.text;
  });

  await step('s7-server', 'server 仓：tarball 类型解析探针 + 全量生产代码 typecheck', 'tsc -p tsconfig.contract-probe.json --traceResolution && tsc -p tsconfig.json --noEmit', async () => runRepoTypecheck(join(TMP_ROOT, 'server')));

  await step('s8-server', 'server 仓：抽样核心 jest 套件', `jest ${SAMPLES.server.map((s) => s.path).join(' ')}`, async () => {
    const summary = runSampleJest(join(TMP_ROOT, 'server'), SAMPLES.server);
    jestResults.server = summary;
    return summary;
  });

  // ---- S9 释放峰值磁盘（server 仓的依赖已经用完）
  await step('s9', '释放峰值磁盘：删掉 server 仓的 node_modules（再装 World 仓）', 'rm -rf <tmp>/server/node_modules', async () => {
    const target = join(TMP_ROOT, 'server', 'node_modules');
    rmSync(target, { recursive: true, force: true });
    return `已删除 ${target}（峰值磁盘从 ~1.2G 降到 ~0.6G）`;
  });

  // ---- S10 起 World 仓
  await step('s10-world', 'World 仓：npm ci 装依赖基线（离线，命中本机 npm 缓存）', 'npm ci --offline --ignore-scripts（缓存冷时回落 --prefer-offline）', async () => {
    const ci = npmCiWithProbe(join(TMP_ROOT, 'stratix-world'), 'World 仓');
    return excerpt(ci.stdout + ci.stderr, 3);
  });

  await step('s11-world', 'World 仓：以 file: 依赖消费契约 tarball（npm install）', 'npm install --offline（file: ../packages/stratix-contracts-0.1.0.tgz；缓存冷时回落 --prefer-offline）', async () => {
    const repoDir = join(TMP_ROOT, 'stratix-world');
    const evidence = installContracts(repoDir);
    installResults.world = evidence;
    return evidence.text;
  });

  await step('s11b', '双消费者 lockfile 指向同一 tarball 且 integrity 一致', '比较 server 与 World 的 package.json / package-lock.json', () => {
    const server = installResults.server;
    const world = installResults.world;
    if (!server || !world) throw fail('双消费者安装证据不完整');
    if (server.fileSpec !== world.fileSpec || server.resolved !== world.resolved) {
      throw fail(`两仓 file: 解析不一致：server=${server.resolved}；World=${world.resolved}`);
    }
    if (!server.integrity || server.integrity !== world.integrity) {
      throw fail(`两仓 tarball integrity 不一致：server=${server.integrity}；World=${world.integrity}`);
    }
    return [
      `两仓依赖：${server.fileSpec}`,
      `两仓 lockfile resolved：${server.resolved}`,
      `两仓 lockfile integrity：${server.integrity}`,
      `tarball sha256：${contractsTarballSha256}`,
    ].join('\n');
  });

  await step('s12-world', 'World 仓：tarball 类型解析探针 + 全量生产代码 typecheck', 'tsc -p tsconfig.contract-probe.json --traceResolution && tsc -p tsconfig.json --noEmit', async () => runRepoTypecheck(join(TMP_ROOT, 'stratix-world')));

  await step('s13-world', 'World 仓：抽样核心 jest 套件', `jest ${SAMPLES.world.map((s) => s.path).join(' ')}`, async () => {
    const summary = runSampleJest(join(TMP_ROOT, 'stratix-world'), SAMPLES.world);
    jestResults.world = summary;
    return summary;
  });

  // ---- S14 金帧零差异（复用 compare.mjs，不改它）
  await step('s14', '金帧零差异验证（子进程调用 tests/golden-frames/compare.mjs）', 'node tests/golden-frames/compare.mjs', async () => {
    const compare = run(process.execPath, [GOLDEN_COMPARE], { cwd: REPO_ROOT });
    const output = compare.stdout + compare.stderr;
    if (compare.code !== 0) throw fail(`金帧对比未通过（退出码 ${compare.code}）：\n${excerpt(output, 20)}`);
    if (!output.includes('总判定：一致')) throw fail(`金帧对比的结论行不是「一致」：\n${excerpt(output, 20)}`);
    return excerpt(output, 4, (line) => /差异像素|总判定|合计/.test(line));
  });

  return { startedAt, head, manifestInfo, layoutStats, contractsTarballSize, contractsTarballSha256, contractsTestResults, installResults, jestResults };
}

/** 把 file: 契约依赖装进某仓（写 package.json → npm install → 核对安装产物）。 */
function installContracts(repoDir) {
  const pkg = JSON.parse(readFileSync(join(repoDir, 'package.json'), 'utf8'));
  const fileSpec = `file:${toPosix(relative(repoDir, CONTRACTS_TARBALL))}`;
  pkg.dependencies[CONTRACTS_NAME] = fileSpec;
  writeFileSync(join(repoDir, 'package.json'), `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  let install = run('npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repoDir });
  if (install.code !== 0) {
    // 缓存冷的时候放开网络回落（依赖基线已经在 node_modules 里，这里通常只差契约包本身）
    const retry = run('npm', ['install', '--prefer-offline', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repoDir });
    if (retry.code !== 0) {
      throw fail(`npm install（file: 契约依赖）失败：\n${excerpt(install.stdout + install.stderr + retry.stdout + retry.stderr, 20)}`);
    }
    install = retry;
  }
  const installed = join(repoDir, 'node_modules', CONTRACTS_NAME);
  if (!existsSync(installed)) throw fail(`契约包没被装进 node_modules：${installed}`);
  const installedPkg = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  if (installedPkg.name !== CONTRACTS_NAME || installedPkg.version !== CONTRACTS_VERSION) {
    throw fail(`安装产物身份不符：${installedPkg.name}@${installedPkg.version}`);
  }
  for (const required of ['dist/cjs/index.js', 'dist/cjs/index.d.ts', 'dist/esm/index.js']) {
    if (!existsSync(join(installed, required))) throw fail(`安装产物缺少 ${required}`);
  }
  const lock = JSON.parse(readFileSync(join(repoDir, 'package-lock.json'), 'utf8'));
  const lockEntry = lock.packages?.[`node_modules/${CONTRACTS_NAME}`];
  if (!lockEntry || lockEntry.resolved !== fileSpec) {
    throw fail(`lockfile 未解析到同一 tarball：${JSON.stringify(lockEntry)}`);
  }
  const tree = readdirSync(installed);
  return {
    installedPkg,
    tree,
    fileSpec,
    resolved: lockEntry.resolved,
    integrity: lockEntry.integrity ?? '',
    text: [
      excerpt(install.stdout + install.stderr, 2),
      `node_modules/${CONTRACTS_NAME}：${installedPkg.name}@${installedPkg.version}（${tree.join(', ')}）`,
      `lockfile resolved=${lockEntry.resolved}；integrity=${lockEntry.integrity ?? '（缺失）'}`,
    ].join('\n'),
  };
}

/** 独立探针排除仓内 paths 干扰，再跑该仓完整生产代码类型门禁。 */
function runRepoTypecheck(repoDir) {
  writeFileSync(join(repoDir, 'contracts-pack-probe.ts'), [
    "import { encodeMessage, MAX_SELECTION_SIZE, WORLD_SYNC_PROTOCOL_VERSION, type MissionPriority, type TaskResultService, type WorldSyncMessage } from '@stratix/contracts';",
    'const priority: MissionPriority | undefined = undefined;',
    "const service: Pick<TaskResultService, 'get'> = { get: async () => null };",
    "const message: WorldSyncMessage = { type: 'hello', protocolVersion: WORLD_SYNC_PROTOCOL_VERSION, clientId: 'pack-probe' };",
    'const encoded = encodeMessage(message);',
    'void [encoded, MAX_SELECTION_SIZE, priority, service];',
    '',
  ].join('\n'), 'utf8');
  const probeConfig = {
    compilerOptions: {
      target: 'ES2020',
      module: 'CommonJS',
      moduleResolution: 'node',
      lib: ['ES2020', 'DOM'],
      strict: true,
      noEmit: true,
      esModuleInterop: true,
      skipLibCheck: true,
      types: [],
    },
    include: ['contracts-pack-probe.ts'],
  };
  writeFileSync(join(repoDir, 'tsconfig.contract-probe.json'), `${JSON.stringify(probeConfig, null, 2)}\n`, 'utf8');
  const tscBin = join(repoDir, 'node_modules', 'typescript', 'bin', 'tsc');
  const probe = run(process.execPath, [tscBin, '-p', 'tsconfig.contract-probe.json', '--traceResolution', '--pretty', 'false'], { cwd: repoDir });
  if (probe.code !== 0) throw fail(`tarball 类型解析探针失败（退出码 ${probe.code}）：\n${excerpt(probe.stdout + probe.stderr, 25)}`);
  const expected = `node_modules/${CONTRACTS_NAME}/dist/cjs/index.d.ts`;
  const resolvedLine = probe.stdout.split('\n').find((line) => line.includes(`Module name '${CONTRACTS_NAME}' was successfully resolved to`) && line.includes(expected));
  if (!resolvedLine) throw fail(`traceResolution 未证明 ${CONTRACTS_NAME} 命中 ${expected}`);
  const tsc = run(process.execPath, [tscBin, '-p', 'tsconfig.json', '--noEmit'], { cwd: repoDir });
  if (tsc.code !== 0) throw fail(`typecheck 失败（退出码 ${tsc.code}）：\n${excerpt(tsc.stdout + tsc.stderr, 25)}`);
  return `${resolvedLine.trim()}\ntsc --noEmit 退出码 0（无输出即无诊断）`;
}

/** 跑一仓的抽样 jest，返回摘要行。 */
function runSampleJest(repoDir, samples) {
  const jest = run(process.execPath, [
    join(repoDir, 'node_modules', 'jest', 'bin', 'jest.js'),
    '--config', 'jest.config.js',
    ...samples.map((s) => s.path),
    '--maxWorkers=1',
  ], { cwd: repoDir, timeout: 600_000 });
  const output = jest.stdout + jest.stderr;
  if (jest.code !== 0) throw fail(`抽样 jest 失败（退出码 ${jest.code}）：\n${excerpt(output, 30)}`);
  const summary = output.split('\n').filter((line) => /^(Test Suites|Tests|Snapshots|Time):/.test(line.trim()));
  return summary.join('\n');
}


/** 把 npm pack 的实际产物改名成约定的 tarball 路径（跨设备时先拷贝再删）。 */
function renameSyncSafe(from, to) {
  try {
    cpSync(from, to);
    rmSync(from, { force: true });
  } catch {
    /* 保持原样，靠后续步骤报错 */
  }
}

// ------------------------------------------------------------------ 报告

function buildReport(context) {
  const { startedAt, head, manifestInfo, layoutStats, contractsTarballSize, contractsTarballSha256, contractsTestResults, installResults, jestResults } = context;
  const totalMs = steps.reduce((sum, s) => sum + s.durationMs, 0);
  const failed = steps.find((s) => s.status === 'fail');
  const verdict = failed ? 'FAIL' : 'PASS';

  const lines = [];
  lines.push('# 跨仓剧本验证报告：contracts tarball 双消费者烟测（M1-b）');
  lines.push('');
  lines.push('> 生成者：`scripts/repo-split/cross-repo-check.mjs`（真实 packages/contracts 发布物路径）');
  lines.push(`> 基点：\`${head}\`（派单钉死的起点 = 派单时刻 origin/master HEAD）`);
  lines.push(`> 本次运行：${startedAt.toISOString()}　总耗时：${(totalMs / 1000).toFixed(1)}s`);
  lines.push(`> 判定：**${verdict}**${failed ? `（失败步骤：${failed.id} ${failed.title}）` : '（全部步骤通过）'}`);
  lines.push('');
  lines.push('本报告由脚本自动生成（重复执行覆盖重写）；耗时是每次运行的实测值，跨次会有抖动。');
  lines.push('');

  lines.push('## 1. 模拟布局说明');
  lines.push('');
  lines.push('```text');
  lines.push(`${TMP_ROOT}/`);
  lines.push('├── packages/');
  lines.push('│   ├── stratix-contracts/            真实 packages/contracts 干净副本');
  lines.push('│   ├── stratix-contracts/dist/       契约包编译产物（CJS + ESM + .d.ts）');
  lines.push('│   ├── task-engine/                  包内 Jest 的 task-engine 源码解析落点');
  lines.push(`│   └── ${toPosix(relative(TMP_ROOT, CONTRACTS_TARBALL))}   npm pack 产出的 tarball`);
  lines.push('├── server/                          server 仓（manifest 的 server 归属切片）');
  lines.push('│   ├── src/                         本仓源码（跨仓 import 已改写成 @fallback/*）');
  lines.push('│   ├── __dev_fallback__/src/         对端仓的 dev 回退副本（跨仓 import 的解析落点）');
  lines.push('│   └── node_modules/@stratix/contracts/   ← 由 file: 依赖从 tarball 装出来的发布物');
  lines.push('└── stratix-world/                   Stratix World 仓（manifest 的 stratix-world 归属切片）');
  lines.push('    ├── src/                         本仓源码');
  lines.push('    ├── __dev_fallback__/src/         对端仓的 dev 回退副本');
  lines.push('    └── node_modules/@stratix/contracts/   ← 同一个 tarball 装出来的发布物');
  lines.push('```');
  lines.push('');
  lines.push('契约消费路径（**发布物，不是源码目录**）：');
  lines.push('');
  lines.push('```text');
  lines.push('真实 packages/contracts（M1-a 包）');
  lines.push('  → npm run build / typecheck / test');
  lines.push(`  → npm pack → ${toPosix(relative(TMP_ROOT, CONTRACTS_TARBALL))}`);
  lines.push('  → 两仓 package.json 里的同一个 "file:../packages/stratix-contracts-0.1.0.tgz"');
  lines.push('  → npm install（离线）→ node_modules/@stratix/contracts/');
  lines.push('  → 两仓独立探针 import "@stratix/contracts" 命中 dist/cjs/index.d.ts');
  lines.push('```');
  lines.push('');
  lines.push(`tarball 大小：${contractsTarballSize} 字节；sha256：\`${contractsTarballSha256}\`。`);
  lines.push(`真实包类型测试：${contractsTestResults || '（未跑到该步）'}`);
  for (const repo of REPOS) {
    const installed = installResults?.[repo.id];
    if (!installed) continue;
    lines.push(`- ${repo.label}：\`node_modules/${CONTRACTS_NAME}\` = ${installed.installedPkg.name}@${installed.installedPkg.version}，内容 ${installed.tree.join(', ')}`);
  }
  lines.push('');
  lines.push('两仓切片与 dev 回退树的实测规模（切片文件数 = manifest 归属 + §5 的缺口兜底文件）：');
  lines.push('');
  lines.push('| 仓 | 本仓切片文件 | dev 回退树文件 | 契约 import 改写 | 跨仓 import 改写 | 跨仓边条 | 跨仓落点文件 |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const repo of REPOS) {
    const stat = layoutStats?.[repo.id];
    if (!stat) continue;
    lines.push(`| ${repo.label} | ${stat.ownFiles} | ${stat.fallbackFiles} | ${stat.contractRewrites} | ${stat.fallbackRewrites} | ${stat.crossEdges} | ${stat.crossTargets} |`);
  }
  lines.push('');

  lines.push('## 2. 步骤耗时与结果表');
  lines.push('');
  lines.push('| # | 步骤 | 命令 | 耗时 | 结果 | 证据摘录 |');
  lines.push('| --- | --- | --- | ---: | --- | --- |');
  for (const s of steps) {
    const evidence = s.evidence.split('\n').map((l) => l.replace(/\|/g, '\\|').slice(0, 160)).join('<br>');
    lines.push(`| ${s.id} | ${s.title} | \`${s.command.replace(/\|/g, '\\|')}\` | ${(s.durationMs / 1000).toFixed(1)}s | ${s.status === 'pass' ? '✅ pass' : '❌ fail'} | ${evidence || '—'} |`);
  }
  lines.push('');

  lines.push('## 3. 抽样套件清单与理由');
  lines.push('');
  lines.push('抽样规则：**按 manifest 的目录归属抽核心域**（每个仓挑本仓核心域各一个套件，按归属语义挑，不按文件数摊）；');
  lines.push('并且**只抽纯逻辑套件**，不抽 e2e / 真机冒烟类套件（那些依赖真实例与真模型，在临时布局里跑不绿，跑了也不证明布局本身）。');
  lines.push('全量 jest 是 M0 之后的事 —— 本剧本只证明「布局 + 契约发布路径」这条管线是通的。');
  lines.push('');
  for (const repo of REPOS) {
    lines.push(`### ${repo.label}`);
    lines.push('');
    lines.push('| 套件 | 归属域 | 抽样理由 |');
    lines.push('| --- | --- | --- |');
    for (const sample of SAMPLES[repo.id]) {
      const owner = ownershipOf.get(sample.path) ?? '（不在 manifest 里）';
      lines.push(`| \`${sample.path}\` | ${sample.domain}（manifest 归属：${owner}） | ${sample.reason} |`);
    }
    lines.push('');
    lines.push(`实测结果：${jestResults?.[repo.id] ?? '（未跑到该步）'}`);
    lines.push('');
  }

  lines.push('## 4. 跨仓耦合实测（残余风险量化）');
  lines.push('');
  lines.push('拆仓前必须知道：**两仓之间的直接 import 有多少**。本剧本不假装它们已经消灭 ——');
  lines.push('跨仓 import 全部改写成 `@fallback/<路径>`，解析到 dev 回退副本（PLAN 的「保留 dev 回退」策略）。');
  lines.push('真拆仓时这些边条必须逐条改写成契约调用或挪到共享包，否则两仓无法独立发布。');
  lines.push('');
  for (const repo of REPOS) {
    const stat = layoutStats?.[repo.id];
    if (!stat) continue;
    const other = repo.ownership === 'server' ? 'stratix-world' : 'server';
    lines.push(`- ${repo.label} → ${other}：${stat.crossEdges} 条边，落点 ${stat.crossTargets} 个文件（dev 回退树 ${stat.fallbackFiles} 个文件兜底）`);
  }
  lines.push('');

  lines.push('## 5. manifest 覆盖核对');
  lines.push('');
  lines.push(`- manifest 收录 ${manifest.counts.total} 个文件（server ${manifest.counts.server} / stratix-world ${manifest.counts['stratix-world']} / contracts ${manifest.counts.contracts}）`);
  lines.push(`- src/ 实际文件 ${manifestInfo.actual.length} 个`);
  if (manifestInfo.gap.length === 0) {
    lines.push('- 覆盖完整：无缺口');
  } else {
    lines.push(`- **缺口 ${manifestInfo.gap.length} 个文件**（manifest 是在这些文件进仓之前生成的，本剧本按最近祖先目录的归属多数派兜底）：`);
    for (const gap of manifestInfo.gap) {
      lines.push(`  - \`${gap.path}\` → 归属 ${gap.ownership}（${gap.basis}）`);
    }
  }
  lines.push('');

  lines.push('## 6. 幂等性');
  lines.push('');
  lines.push('- 临时目录固定复用工作树已忽略的 `tmp/stratix-cross-repo-check`，每次运行**先清空再建**，跑完（成功时）删除 ⇒ 重复执行不残留。');
  lines.push('- 本报告每次运行**整体覆盖重写**（不追加），因此两次连跑后仓库里只有一份报告。');
  lines.push(`- 与上次运行的结构一致性：${previousSummary ? (sameStructure(previousSummary, steps) ? '✅ 与上次运行结构一致（步骤与判定相同）' : '⚠️ 与上次运行结构不同（见 §7）') : '（本次是首跑，无上次记录可比）'}`);
  lines.push('');

  lines.push('## 7. 残余风险');
  lines.push('');
  lines.push('1. **跨仓 import 仍然存在**：见 §4 的边条计数。本剧本用 dev 回退把它们兜住，只证明「布局可物化、契约可发布」，**不证明两仓已经解耦**。');
  lines.push('2. **金帧对比是基线自比**：`compare.mjs` 零差异验证的是「基线产物自身可比且判定一致」。');
  lines.push('   World 仓的像素来源（src/hud、src/world）在模拟布局里是逐字节拷贝，理论上重采应一致；但重采需要 Chromium + vite + 夹具服务，');
  lines.push('   不在本剧本范围内（见 tests/golden-frames/README.md 的前置条件）—— 真拆仓后必须补一次「从 World 仓重采 + 与基线比对」。');
  lines.push('3. **manifest 是 M0 布局快照**：真实包边界以 `packages/contracts/package.json` 与 `src/index.ts` 为准；');
  lines.push('   M0 manifest 中旧 contracts 归属仍用于切片模拟，不再用于拼装发布物。包内 CJS / ESM / tests 类型检查与 Jest 已实际执行。');
  lines.push('4. **jest 是抽样**：只覆盖每个仓的核心域套件，全量回归仍是 M0 之后的事。');
  lines.push('5. **依赖安装**：两仓的第三方依赖先走 `npm ci --offline`（命中本机 npm 缓存，最快也最可控）；缓存冷（ENOTCACHED）时自动回落 `npm ci --prefer-offline` 走网络补齐，两次都不成则早失败并保留现场。');
  lines.push('');

  lines.push('## 8. 机器可读摘要');
  lines.push('');
  lines.push('```json');
  lines.push(JSON.stringify({
    verdict,
    steps: steps.map((s) => ({ id: s.id, status: s.status, durationMs: s.durationMs })),
    layout: layoutStats,
  }, null, 2));
  lines.push('```');
  lines.push('');
  return `${lines.join('\n')}`;
}

/** 上一次运行留下的摘要（用于幂等性对比）。 */
let previousSummary = null;
function loadPreviousSummary() {
  if (!existsSync(REPORT_PATH)) return null;
  const text = readFileSync(REPORT_PATH, 'utf8');
  const blocks = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)];
  if (blocks.length === 0) return null;
  try {
    return JSON.parse(blocks[blocks.length - 1][1]);
  } catch {
    return null;
  }
}

function sameStructure(previous, current) {
  if (!previous?.steps || previous.steps.length !== current.length) return false;
  return current.every((s, index) => {
    const before = previous.steps[index];
    return before && before.id === s.id && before.status === s.status;
  });
}

// ------------------------------------------------------------------ 入口

let context = null;
try {
  previousSummary = loadPreviousSummary();
  context = await main();
} catch (error) {
  failures.push(error);
}

if (context) {
  try {
    const report = buildReport(context);
    mkdirSync(dirname(REPORT_PATH), { recursive: true });
    writeFileSync(REPORT_PATH, report, 'utf8');
    log(`\n报告已写入：${REPORT_PATH}`);
  } catch (error) {
    failures.push(error);
  }
} else {
  // 失败也要留下报告：现场与卡点写清楚，便于返修
  const failed = steps.find((s) => s.status === 'fail');
  const lines = [
    '# 跨仓剧本验证报告：contracts tarball 双消费者烟测（M1-b）',
    '',
    '> 本次运行**失败**，下面是卡点与现场。',
    '',
    '## 失败步骤',
    '',
    failed ? `\`${failed.id}\` ${failed.title}\n\n\`\`\`text\n${failed.evidence}\n\`\`\`` : '（失败发生在步骤记录之前）',
    '',
    '## 已完成的步骤',
    '',
    '| # | 步骤 | 耗时 | 结果 |',
    '| --- | --- | ---: | --- |',
    ...steps.map((s) => `| ${s.id} | ${s.title} | ${(s.durationMs / 1000).toFixed(1)}s | ${s.status} |`),
    '',
    `## 现场`,
    '',
    `临时目录保留在：\`${TMP_ROOT}\`（排障用；确认后可直接删除）。`,
    '',
  ];
  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  writeFileSync(REPORT_PATH, lines.join('\n'), 'utf8');
  log(`\n报告已写入（失败态）：${REPORT_PATH}`);
}

if (failures.length > 0) {
  log(`\n跨仓剧本失败：${failures[0].message.split('\n')[0]}`);
  log(`现场保留在：${TMP_ROOT}`);
  process.exit(1);
}

// 全绿：清掉临时目录（幂等：不留残留）
rmSync(TMP_ROOT, { recursive: true, force: true });
log(`\n跨仓剧本全绿 ✅（${steps.length} 步）`);
process.exit(0);
