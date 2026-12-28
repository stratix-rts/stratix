#!/usr/bin/env node
/**
 * 文件职责：拆仓 move manifest 生成器（M0-2）。
 *
 *   输入：
 *     - reports/design/repo-split/PLAN.md（只读事实源：归属盘点 §1 + 阶段 1 机械搬移）
 *     - 主仓 src/ 全部文件（递归，含所有扩展名）
 *     - 对端仓 stratix-world 的 git 索引（--world → STRATIX_WORLD_PATH → <本仓父目录>/stratix-world，
 *       与 scripts/sync-dev-fallback.mjs 同序）—— src/{electron,hud,world} 物理出树后，
 *       World 面条目的 tracked 事实只在对端仓索引里，单看主仓索引会静默丢账
 *   输出：
 *     - scripts/repo-split/manifest.json（纯数据，按路径字典序稳定排序，两次生成逐字节一致）
 *     - docs/repo-split/move-manifest.md（人读报告：按目录计数汇总 + 与 PLAN §1 的差异说明）
 *
 *   归属三值（互斥、全覆盖）：
 *     server       —— 留守原仓（stratix server）
 *     stratix-world —— 迁移到 Stratix World 新仓
 *     contracts    —— 进入 @stratix/contracts 共享契约包（源码在 server，发布产物供两仓）
 *
 *   禁止事项：
 *     1. 不改 src/ —— 本脚本只读被测树；
 *     2. 不自行改判 PLAN 归属 —— PLAN 与现实冲突的条目只记录，不改判；
 *        唯一例外是 owner 裁决（G3，task_1797695801906_4）：服务端运行时闭包跨到
 *        World 归属文件的 5 个 src/app/services 文件族改判 server（详见
 *        OWNER_ADJUDICATION 与 reports/design/split-m2/build-face.md §3.4）。
 *     3. 不写时间戳等易变字段 —— manifest.json 必须两次生成逐字节一致。
 *
 *   自断言（任一不成立即非零退出并报出）：
 *     - manifest 覆盖「主仓 tracked ∪ world 仓 tracked」双源集合全部文件，零遗漏
 *       （对账缺口 ⇒ 非零退出；对端仓不可达 / 索引读不出同样非零退出，不静默降级成单源账本）；
 *     - manifest 零重复路径；
 *     - 归属值全部落在三值词表内；
 *     - contracts 集合非空且含 PLAN 共享符号宿主文件；
 *     - 抽查表的 manifest 归属与 PLAN §1 归属逐条一致。
 */

import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync, lstatSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');
const SRC_DIR = join(REPO_ROOT, 'src');
const PLAN_PATH = join(REPO_ROOT, 'reports/design/repo-split/PLAN.md');
const MANIFEST_PATH = join(REPO_ROOT, 'scripts/repo-split/manifest.json');
const REPORT_PATH = join(REPO_ROOT, 'docs/repo-split/move-manifest.md');
const WORLD_REPO_PATH = resolveWorldRepoPath();

const OWNERSHIP_VALUES = ['contracts', 'server', 'stratix-world'];
const FENCE = '```';

const toPosix = (p) => p.split('\\').join('/');
const relPath = (abs) => toPosix(relative(REPO_ROOT, abs));

/**
 * 定位对端仓 stratix-world：--world → STRATIX_WORLD_PATH → <本仓父目录>/stratix-world
 * （与 scripts/sync-dev-fallback.mjs 的解析顺序一致）。找不到返回 null ——
 * 双源集合缺一整侧时主流程会非零退出，绝不静默降级成单源账本。
 * [订阅契约 docs/design/world-subscription-contract.md §6/§7] env 那条是**契约消费点**（开发者显式 export，
 *   或服务从 world manifest 解出后经 env 交过来；服务侧不读此键）；目录候选只是**本机开发兜底**，
 *   不是服务 reach-in —— 是否改读 .stratix/world-manifest.json 归 world 侧执行单裁决（§7）。
 */
function resolveWorldRepoPath() {
  const flagIndex = process.argv.indexOf('--world');
  if (flagIndex !== -1 && process.argv[flagIndex + 1]) return resolve(process.argv[flagIndex + 1]);
  if (process.env.STRATIX_WORLD_PATH) return resolve(process.env.STRATIX_WORLD_PATH);
  const sibling = resolve(REPO_ROOT, '..', 'stratix-world');
  if (existsSync(join(sibling, '.git'))) return sibling;
  return null;
}

/** 递归收集 src/ 下全部普通文件；跳过符号链接（src/node_modules/@stratix-rts/task-engine 是构建期软链）。 */
function collectSrcFiles(dir, acc = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) collectSrcFiles(abs, acc);
    else if (entry.isFile()) acc.push(relPath(abs));
  }
  return acc;
}

/** 去掉注释，避免把注释里的路径当成 import。 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function readText(absPath) {
  try {
    return readFileSync(absPath, 'utf8');
  } catch {
    return '';
  }
}

/**
 * 按归属取文件内容：优先主仓磁盘；world-only 文件（主仓已物理出树）回读对端仓。
 * 两边都读不到返回空串 —— 该文件的 import 解析为空，不参与引用投票，但账面条目仍在。
 */
function readTextFor(relFilePath) {
  const localPath = join(REPO_ROOT, relFilePath);
  if (existsSync(localPath)) return readText(localPath);
  if (WORLD_REPO_PATH) return readText(join(WORLD_REPO_PATH, relFilePath));
  return '';
}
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
    base,
    base + '.ts',
    base + '.tsx',
    base + '.js',
    base + '.mjs',
    base + '.vue',
    base + '.json',
    join(base, 'index.ts'),
    join(base, 'index.tsx'),
    join(base, 'index.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && !candidate.endsWith('/')) {
      try {
        readFileSync(candidate);
        return relPath(candidate);
      } catch {
        continue;
      }
    }
  }
  return null;
}

const importCache = new Map();

/** 取出文件直接引用的仓内模块（相对路径 + @/ 别名 + @stratix-core/ 别名）。 */
function localImportsOf(relFilePath) {
  if (importCache.has(relFilePath)) return importCache.get(relFilePath);
  const text = stripComments(readTextFor(relFilePath));
  const specifiers = new Set();
  for (const m of text.matchAll(/(?:\bfrom|\bimport)\s*['"]([^'"]+)['"]/g)) specifiers.add(m[1]);
  for (const m of text.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.add(m[1]);
  for (const m of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.add(m[1]);
  const resolved = [];
  for (const specifier of specifiers) {
    const target = resolveSpecifier(relFilePath, specifier);
    if (target && target !== relFilePath) resolved.push(target);
  }
  importCache.set(relFilePath, resolved);
  return resolved;
}

const isTestFile = (relFilePath) =>
  /\.test\.ts$/.test(relFilePath) || /__tests__\//.test(relFilePath);

// ---------------------------------------------------------------- PLAN 解析

const planLines = readText(PLAN_PATH).split('\n');

/** 取出 PLAN.md 里所有 ```text 围栏块。 */
function planTextBlocks() {
  const blocks = [];
  let current = null;
  for (const line of planLines) {
    if (line.trim() === FENCE + 'text') {
      current = [];
      continue;
    }
    if (current !== null && line.trim() === FENCE) {
      blocks.push(current.join('\n'));
      current = null;
      continue;
    }
    if (current !== null) current.push(line);
  }
  return blocks;
}

/** PLAN「共享类型与独立发包策略」列出的 129 个共享符号。 */
function planSharedSymbols() {
  const block = planTextBlocks().find((b) => b.includes('AGENT_KINDS'));
  if (!block) throw new Error('PLAN.md 里找不到共享符号清单（含 AGENT_KINDS 的 ```text 块）');
  return block
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** 解析 PLAN「归属盘点」表格，返回 [{ path, ownership, files }]。 */
function planOwnershipTables() {
  const rows = [];
  let inTarget = false;
  for (const line of planLines) {
    if (line.startsWith('#')) {
      inTarget = /每个一级目录/.test(line) || /必须再细分/.test(line) || /全仓根目录/.test(line);
      continue;
    }
    if (!inTarget) continue;
    const m = line.match(/^\|\s*`([^`]+)`\s*\|([^|]*)\|\s*([\d,]+)\s*\|/);
    if (!m) continue;
    rows.push({ path: m[1], ownership: m[2].trim(), files: Number(m[3].replace(/,/g, '')) });
  }
  return rows;
}

/** PLAN 阶段 1 明示的 World 客户端文件（src/app/services 顶层）。 */
const PLAN_WORLD_SERVICE_FILES = [
  'appearance-environment.ts',
  'appearance-preview-game.ts',
  'appearance-preview-service.ts',
  'character-bake-service.ts',
  'character-bake-store.ts',
  'unit-sprite-source.ts',
  'backend-preferences.ts',
  'backend-preferences-client.ts',
  'world-focus-navigation.ts',
  'world-navigation-preferences.ts',
  'day-replay.ts',
  'agent-manifest-client.ts',
  'atlas-gateway-port.ts',
  'gateway-link.ts',
  'task-board-client.ts',
  'team-plan-client.ts',
  'copilot-agent-client.ts',
  'chat-transport-bridge.ts',
  'task-report.ts',
  'team-request-parser.ts',
];

/** PLAN 阶段 1 明示的本地回退 renderer persistence 适配文件。 */
const PLAN_WORLD_PERSISTENCE_FILES = [
  'agent-health-record.ts',
  'character-record.ts',
  'chat-history.ts',
  'exp-record.ts',
  'game-save-coordinator.ts',
  'pipeline-record.ts',
  'session-external-ref-client.ts',
  'task-record.ts',
];

/** PLAN 阶段 1 明示的整目录迁移目录。 */
const PLAN_WORLD_DIRS = [
  'src/hud',
  'src/world',
  'src/electron',
  'src/app/main',
  'src/app/dev',
  'src/app/demo',
  'src/app/fx',
];

/** PLAN 归属盘点明示的契约发包文件（src/core/types.ts 走 C1 规则解析，此处不重复列）。 */
const PLAN_CONTRACT_SOURCE_FILES = [
  { path: 'src/core/bus.ts', note: 'PLAN 契约化方案：@stratix/contracts 收录「本地 bus 小运行件」' },
  {
    path: 'src/stratix-gateway/api/websocket/world-sync/protocol.ts',
    note: 'PLAN 阶段 1：world-sync 协议移为包内 world-sync 子路径，gateway 保留 re-export',
  },
];

/** PLAN 归属盘点：src/architecture「跨仓规则进契约 CI」。 */
const PLAN_CONTRACT_ARCHITECTURE_FILES = [
  'src/architecture/law-scanner.ts',
  'src/architecture/law-waivers.ts',
  'src/architecture/__tests__/architecture-laws.test.ts',
  'src/architecture/command-parity.ts',
  'src/architecture/command-parity-ledger.ts',
  'src/architecture/__tests__/command-parity.test.ts',
];

/** 抽查表：manifest 归属必须与 PLAN §1 归属逐条一致，否则生成器非零退出。 */
const SPOT_CHECKS = [
  { path: 'src/hud/screens/lobby-catalog.ts', expected: 'stratix-world', plan: 'PLAN 归属盘点：src/hud 整目录迁移 World' },
  { path: 'src/world/bridge/bus-adapter.ts', expected: 'stratix-world', plan: 'PLAN 归属盘点：src/world 整目录迁移 World' },
  { path: 'src/electron/main.ts', expected: 'stratix-world', plan: 'PLAN 归属盘点：src/electron 整目录迁移 World' },
  { path: 'src/app/main/main-entry.ts', expected: 'stratix-world', plan: 'PLAN 归属盘点：src/app/main 归属 World' },
  { path: 'src/app/fx/pixelfx.d.ts', expected: 'stratix-world', plan: 'PLAN 归属盘点：src/app/fx 归属 World' },
  { path: 'src/app/services/remote-store/remote-store.ts', expected: 'stratix-world', plan: 'PLAN 阶段 1：src/app/services 中迁移 remote-store/**' },
  { path: 'src/app/services/persistence/character-record.ts', expected: 'server', plan: 'G3 owner 裁决（build-face §3.4）：服务端闭包跨到该文件，改判 server（PLAN 仍写 World，差异只记录）' },
  { path: 'src/app/services/task-service.ts', expected: 'server', plan: 'PLAN 阶段 1：src/app/services/** 默认留 server' },
  { path: 'src/stratix-gateway/mcp/tools/task.ts', expected: 'server', plan: 'PLAN 归属盘点：src/stratix-gateway 留守 server' },
  { path: 'src/core/task/manager.ts', expected: 'server', plan: 'PLAN 归属盘点：src/core runtime/store/managers 留 server' },
  { path: 'src/agent-platform/providers/registry.ts', expected: 'server', plan: 'PLAN 归属盘点：src/agent-platform server 留守' },
  { path: 'src/core/types.ts', expected: 'contracts', plan: 'PLAN 归属盘点：src/core 契约发包，types.ts 等纯契约进 @stratix/contracts' },
  { path: 'src/app/services/backend-preferences.ts', expected: 'server', plan: 'G3 owner 裁决（build-face §3.4）：服务端闭包跨到该文件，改判 server（PLAN 仍写 World，差异只记录）' },
  { path: 'src/world/objects/replay-priority.ts', expected: 'contracts', plan: 'G2 下沉（task_1797695801906_4）：本体已迁 @stratix/contracts，原路径是兼容 shim' },
];


// ------------------------------------------------------- 共享符号宿主解析

/** 解析一个模块的导出形态：本地定义、export ... from、export {...}（配合 import）。 */
function parseModuleExports(relFilePath) {
  const text = stripComments(readText(join(REPO_ROOT, relFilePath)));
  const localDefs = new Set();
  for (const m of text.matchAll(/(?:^|\n)\s*export\s+(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:const|let|var|function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) {
    localDefs.add(m[1]);
  }
  const importSpec = new Map();
  for (const m of text.matchAll(/(?:^|\n)\s*import\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    for (const piece of m[1].split(',')) {
      const parts = piece.trim().split(/\s+as\s+/);
      const original = parts[0].replace(/^type\s+/, '').trim();
      const local = (parts[1] || parts[0]).trim();
      if (original) importSpec.set(original, m[2]);
      if (local) importSpec.set(local, m[2]);
    }
  }
  const reexport = new Map();
  for (const m of text.matchAll(/(?:^|\n)\s*export\s+(?:type\s+)?\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    for (const piece of m[1].split(',')) {
      const parts = piece.trim().split(/\s+as\s+/);
      const exported = (parts[1] || parts[0]).replace(/^type\s+/, '').trim();
      if (exported) reexport.set(exported, m[2]);
    }
  }
  const plainReexport = new Map();
  for (const m of text.matchAll(/(?:^|\n)\s*export\s+(?:type\s+)?\{([^}]*)\}(?!\s*from)/g)) {
    for (const piece of m[1].split(',')) {
      const name = piece.trim().replace(/^type\s+/, '').trim();
      if (name && importSpec.has(name)) plainReexport.set(name, importSpec.get(name));
    }
  }
  return { localDefs, reexport, plainReexport };
}

/**
 * 沿 re-export 链解析共享符号的宿主文件（仓内）。
 * 符号若由仓外 npm 包（@stratix-rts/task-engine）定义，宿主仍记为再导出的那个仓内文件。
 */
function resolveSharedSymbolHost(symbol, startFile) {
  const queue = [startFile];
  const visited = new Set();
  while (queue.length > 0) {
    const file = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);
    const parsed = parseModuleExports(file);
    if (parsed.localDefs.has(symbol)) return file;
    const specifier = parsed.reexport.get(symbol) || parsed.plainReexport.get(symbol);
    if (!specifier) continue;
    const target = resolveSpecifier(file, specifier);
    if (target) queue.push(target);
    else return file;
  }
  return startFile;
}

const SHARED_SYMBOLS = planSharedSymbols();
const SHARED_SYMBOL_HOSTS = new Map();
for (const symbol of SHARED_SYMBOLS) {
  const host = resolveSharedSymbolHost(symbol, 'src/core/types.ts');
  if (!SHARED_SYMBOL_HOSTS.has(host)) SHARED_SYMBOL_HOSTS.set(host, []);
  SHARED_SYMBOL_HOSTS.get(host).push(symbol);
}

// ---------------------------------------------------------------- 归属规则

const RULE_TEXT = {
  C1: 'PLAN 共享符号宿主（129 个共享符号解析落点）',
  C2: 'PLAN 阶段 1 契约发包文件',
  C3: 'PLAN 归属盘点：src/architecture 跨仓规则进契约 CI',
  W1: 'PLAN 归属盘点：整目录迁移 World',
  W2: 'PLAN 阶段 1：src/app/services 迁移的客户端文件',
  W3: 'PLAN 阶段 1：本地回退 renderer persistence 适配',
  W4: 'PLAN 阶段 1：src/app/services 迁移 remote-store/**',
  W5: 'PLAN 阶段 1：src/app/services 迁移 session-history/**',
  T1: 'PLAN 归属盘点：测试随被测对象拆分（按被测对象定归属）',
  S1: 'PLAN 归属盘点：留守 server',
  S2: 'G3 owner 裁决（task_1797695801906_4）：服务端闭包跨 World 的文件族改判 server',
  S3: 'M2 拆仓 shim：指向 @stratix/contracts 公开入口的兼容再导出，归属 contracts',
};

const CONTRACT_SOURCE_SET = new Set(PLAN_CONTRACT_SOURCE_FILES.map((f) => f.path));
const CONTRACT_ARCHITECTURE_SET = new Set(PLAN_CONTRACT_ARCHITECTURE_FILES);
const WORLD_SERVICE_SET = new Set(PLAN_WORLD_SERVICE_FILES.map((n) => 'src/app/services/' + n));
const WORLD_PERSISTENCE_SET = new Set(PLAN_WORLD_PERSISTENCE_FILES.map((n) => 'src/app/services/persistence/' + n));

/**
 * G3 owner 裁决（build-face.md §3.4）：PLAN 阶段 1 把这 5 个文件判 World，但服务端
 * 入口闭包（dist/stratix-gateway/index.js 静态 require）实际跨到它们 —— 按原归属拆仓
 * 会导致 server 仓 MODULE_NOT_FOUND。owner 裁决改判 server；PLAN 与现实的差异只在
 * 报告里记录，不改 PLAN。改判优先于 W2/W3 规则。
 */
const OWNER_ADJUDICATED_SERVER = new Set([
  'src/app/services/backend-preferences.ts',
  'src/app/services/backend-preferences-client.ts',
  'src/app/services/persistence/character-record.ts',
  'src/app/services/persistence/task-record.ts',
  'src/app/services/task-report.ts',
  'src/app/services/team-request-parser.ts',
]);

/**
 * G2 下沉（同单）：两个纯契约文件迁入 packages/contracts/src/ 后，src/ 原路径只留
 * 「export * from '@stratix/contracts'」兼容 shim —— shim 本身归属 contracts。
 */
const CONTRACT_SHIM_FILES = new Set([
  'src/world/appearance/building-composer-version.ts',
  'src/world/objects/replay-priority.ts',
]);

function classifyNonTest(relFilePath) {
  if (CONTRACT_SHIM_FILES.has(relFilePath)) return { ownership: 'contracts', rule: 'S3' };
  if (OWNER_ADJUDICATED_SERVER.has(relFilePath)) return { ownership: 'server', rule: 'S2' };
  if (SHARED_SYMBOL_HOSTS.has(relFilePath)) return { ownership: 'contracts', rule: 'C1' };
  if (CONTRACT_SOURCE_SET.has(relFilePath)) return { ownership: 'contracts', rule: 'C2' };
  if (CONTRACT_ARCHITECTURE_SET.has(relFilePath)) return { ownership: 'contracts', rule: 'C3' };
  for (const dir of PLAN_WORLD_DIRS) {
    if (relFilePath === dir || relFilePath.startsWith(dir + '/')) return { ownership: 'stratix-world', rule: 'W1' };
  }
  if (WORLD_SERVICE_SET.has(relFilePath)) return { ownership: 'stratix-world', rule: 'W2' };
  if (WORLD_PERSISTENCE_SET.has(relFilePath)) return { ownership: 'stratix-world', rule: 'W3' };
  if (relFilePath.startsWith('src/app/services/remote-store/')) return { ownership: 'stratix-world', rule: 'W4' };
  if (relFilePath.startsWith('src/app/services/session-history/')) return { ownership: 'stratix-world', rule: 'W5' };
  return { ownership: 'server', rule: 'S1' };
}

const basenameNoExt = (p) => p.split('/').pop().replace(/\.[^.]+$/, '');
const testStem = (p) => basenameNoExt(p).replace(/\.test$/, '');

/** 找出测试文件的被测对象：优先同名直引模块，其次唯一直引模块，最后按归属兜底。 */
function resolveTestSubject(relFilePath, baseOwnership, diskSet) {
  const imports = localImportsOf(relFilePath).filter((i) => diskSet.has(i));
  const stem = testStem(relFilePath);
  const candidates = imports.filter((i) => !isTestFile(i) && baseOwnership.has(i));
  const sameName = candidates.filter((i) => basenameNoExt(i) === stem);
  if (sameName.length === 1) return { subject: sameName[0], basis: '同名直引' };
  if (sameName.length > 1) return { subject: sameName[0], basis: '同名直引（多候选取首个）' };
  if (candidates.length === 1) return { subject: candidates[0], basis: '唯一直引模块' };
  return { subject: null, basis: '无本地被测对象' };
}

/** PLAN 点名的契约文件（共享符号宿主 / 阶段 1 契约发包 / 跨仓规则），对测试文件同样生效。 */
function explicitContractRule(relFilePath) {
  if (SHARED_SYMBOL_HOSTS.has(relFilePath)) return 'C1';
  if (CONTRACT_SOURCE_SET.has(relFilePath)) return 'C2';
  if (CONTRACT_ARCHITECTURE_SET.has(relFilePath)) return 'C3';
  return null;
}

/** PLAN「整目录迁移 World」的目录 —— 对目录下的测试文件同样生效（整目录是整体搬移）。 */
function wholeDirWorldRule(relFilePath) {
  for (const dir of PLAN_WORLD_DIRS) {
    if (relFilePath === dir || relFilePath.startsWith(dir + '/')) return 'W1';
  }
  if (relFilePath.startsWith('src/app/services/remote-store/')) return 'W4';
  if (relFilePath.startsWith('src/app/services/session-history/')) return 'W5';
  return null;
}

/** 下沉 shim 的单测随 shim 归 contracts（否则 W1 整目录规则会把它带走）。 */
const contractShimRule = (relFilePath) =>
  CONTRACT_SHIM_FILES.has(relFilePath) ? 'S3' : null;

function classifyAll(srcFiles, diskSet) {
  const base = new Map();
  for (const file of srcFiles) {
    if (!isTestFile(file)) base.set(file, classifyNonTest(file));
  }
  const entries = new Map();
  for (const file of srcFiles) {
    const explicit = explicitContractRule(file);
    if (explicit) {
      entries.set(file, { ownership: 'contracts', rule: explicit, subject: null });
      continue;
    }
    const shim = contractShimRule(file);
    if (shim) {
      entries.set(file, { ownership: 'contracts', rule: shim, subject: null });
      continue;
    }
    const wholeDir = wholeDirWorldRule(file);
    if (wholeDir) {
      entries.set(file, { ownership: 'stratix-world', rule: wholeDir, subject: null });
      continue;
    }
    if (base.has(file)) {
      entries.set(file, { ...base.get(file), subject: null });
      continue;
    }
    const { subject, basis } = resolveTestSubject(file, base, diskSet);
    if (subject) {
      const owner = base.get(subject);
      entries.set(file, { ownership: owner.ownership, rule: owner.rule === 'S1' ? 'T1' : owner.rule, subject, basis });
      continue;
    }
    const imports = localImportsOf(file).filter((i) => base.has(i));
    const votes = imports.filter((i) => base.get(i).ownership !== 'contracts');
    const worldVotes = votes.filter((i) => base.get(i).ownership === 'stratix-world').length;
    const serverVotes = votes.filter((i) => base.get(i).ownership === 'server').length;
    const fallback = worldVotes > serverVotes ? 'stratix-world' : 'server';
    entries.set(file, { ownership: fallback, rule: 'T1', subject: null, basis });
  }
  return entries;
}

// ---------------------------------------------------------------- PLAN 差异

/** 从 PLAN 的「开工基线」块里取基线 SHA，用于解释文件数漂移。 */
function planBaselineSha() {
  for (const block of planTextBlocks()) {
    if (!block.includes('git rev-parse HEAD origin/master')) continue;
    const m = block.match(/\b[0-9a-f]{40}\b/);
    if (m) return m[0];
  }
  return null;
}

/** 基线之后 src/ 下新增 / 删除的文件（用于解释与 PLAN 的计数差异）。 */
function postBaselineChanges(baselineSha) {
  if (!baselineSha) return null;
  try {
    const out = execFileSync('git', ['diff', '--name-status', '--find-renames', baselineSha + '..HEAD', '--', 'src/'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const added = [];
    const removed = [];
    for (const line of out.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      const status = parts[0].charAt(0);
      const file = parts[parts.length - 1];
      if (status === 'A') added.push(file);
      else if (status === 'D') removed.push(file);
    }
    return { added: added.sort(), removed: removed.sort() };
  } catch {
    return null;
  }
}

/** 该路径在磁盘上是否是符号链接（符号链接不进扫描面）。 */
function isSymlinkPath(relFilePath) {
  try {
    return lstatSync(join(REPO_ROOT, relFilePath)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** 指定仓 `src/` 下 git 跟踪的文件清单（tracked = 覆盖率对账的独立事实源；工作树缺文件也照算）。 */
function gitTrackedSrcFiles(repoRoot) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--', 'src/'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\0').filter(Boolean).sort();
  } catch {
    return null;
  }
}

/**
 * 双源索引：主仓 tracked ∪ world 仓 tracked。
 * 单源（只看主仓）在 src/{electron,hud,world} 物理出树后会静默丢掉 World 侧条目
 * （2026-12-22 基线：538 条），拿这份账本做迁移决策会漏账 —— 所以必须并上对端仓索引。
 * 任一侧索引读不出（对端仓缺失 / 不是 git 仓）返回 null，主流程非零退出。
 */
function dualSourceIndex() {
  const mainTracked = gitTrackedSrcFiles(REPO_ROOT);
  if (!mainTracked) return null;
  const worldTracked = WORLD_REPO_PATH ? gitTrackedSrcFiles(WORLD_REPO_PATH) : null;
  if (!worldTracked) return null;
  const union = [...new Set([...mainTracked, ...worldTracked])].sort();
  const worldOnly = worldTracked.filter((file) => !mainTracked.includes(file));
  return { mainTracked, worldTracked, union, worldOnly };
}

/**
 * 找出 PLAN 表格没覆盖到的文件：既不在任何一行里，或只作为「有子行的父行」的直接子文件存在。
 * 例：src/app/README.md 落在 src/app 父行计数里，但 PLAN 的 src/app 子目录表没有它。
 */
function planUncoveredFiles(files, planRows) {
  const rows = planRows.filter((r) => r.path !== 'src');
  return files.filter((file) => {
    const covering = rows.filter((r) => file === r.path || file.startsWith(r.path + '/'));
    if (covering.length === 0) return true;
    const deepest = covering.sort((a, b) => b.path.length - a.path.length)[0];
    const deepestHasSubs = rows.some(
      (o) => o.path !== deepest.path && o.path.startsWith(deepest.path + '/'),
    );
    if (!deepestHasSubs) return false;
    const rest = file.slice(deepest.path.length + 1);
    return rest.length > 0 && !rest.includes('/');
  });
}

// ---------------------------------------------------------------- 报告渲染

function tableRow(cells) {
  return '| ' + cells.join(' | ') + ' |';
}

function renderReport(ctx) {
  const { srcFiles, entries, counts, driftRows, uncovered, baselineChanges, baselineSha, mixedTests, spotChecks, trackedFiles, untrackedFiles, dualIndex } = ctx;
  const L = [];
  L.push('# 拆仓 move manifest（src/ 归属清单）');
  L.push('');
  L.push('> 生成器：`scripts/repo-split/gen-manifest.mjs`（`node scripts/repo-split/gen-manifest.mjs`）。');
  L.push('> 事实源：`reports/design/repo-split/PLAN.md`（只读）——「归属盘点」与「阶段 1：机械搬移」。');
  L.push('> 数据产物：`scripts/repo-split/manifest.json`（纯数据，按路径字典序稳定排序，两次生成逐字节一致）。');
  L.push('> 本文件与 manifest.json 同源同规则；本文件只做汇总与差异说明，**不自行改判 PLAN 归属**。');
  L.push('');
  L.push('## 1. 归属词表');
  L.push('');
  L.push('| 归属值 | 含义 | PLAN 口径 |');
  L.push('|---|---|---|');
  L.push(tableRow(['`server`', '留守原仓（stratix server）', 'PLAN「归属盘点」server 留守 + 阶段 1 整目录保留']));
  L.push(tableRow(['`stratix-world`', '迁移到 Stratix World 新仓', 'PLAN「归属盘点」World 迁移 + 阶段 1 整目录迁移/客户端文件']));
  L.push(tableRow(['`contracts`', '进入 `@stratix/contracts` 共享契约包（源码在 server，发布产物供两仓）', 'PLAN「归属盘点」契约发包 + 阶段 1 contracts 段']));
  L.push('');
  L.push('三值互斥、全覆盖：`src/` 每一个文件恰有一个归属值。');
  L.push('');
  L.push('覆盖率自断言的事实源是 **双仓 git 索引并集**（主仓 `git ls-files src` ∪ 对端仓 stratix-world `git ls-files src`），不是生成器自己的扫描结果 —— 漏扫时 manifest 与扫描结果会同样缺，自证查不出来；用双源索引交叉核对才能把「漏文件」变成非零退出。当前主仓跟踪 ' + String(trackedFiles ? trackedFiles.length : srcFiles.length) + ' 个、对端仓跟踪 ' + String(dualIndex ? dualIndex.worldTracked.length : 0) + ' 个、并集 ' + String(dualIndex ? dualIndex.union.length : srcFiles.length) + ' 个；本地未跟踪但已被扫入的 ' + String(untrackedFiles.length) + ' 个；仅对端仓跟踪、主仓磁盘已物理出树的 ' + String(dualIndex ? dualIndex.worldOnly.length : 0) + ' 个（内容从对端仓回读参与 import 解析，跳过主仓磁盘存在性要求）。');
  L.push('');
  L.push('## 2. 总量');
  L.push('');
  L.push('| 归属值 | 文件数 |');
  L.push('|---|---:|');
  for (const value of OWNERSHIP_VALUES) L.push(tableRow([`\`${value}\``, String(counts[value])]));
  L.push(tableRow(['**合计**', '**' + String(srcFiles.length) + '**']));
  L.push('');
  L.push('## 3. 按目录计数汇总（对照 PLAN §1）');
  L.push('');
  L.push('| 目录 | PLAN §1 归属措辞 | PLAN §1 文件数 | 实际文件数 | 差值 | server | stratix-world | contracts |');
  L.push('|---|---|---:|---:|---:|---:|---:|---:|');
  for (const row of driftRows) {
    L.push(tableRow([
      '`' + row.path + '`',
      row.planOwnership,
      String(row.planFiles),
      String(row.actualFiles),
      row.actualFiles === row.planFiles ? '0' : (row.actualFiles > row.planFiles ? '+' : '') + String(row.actualFiles - row.planFiles),
      String(row.byOwnership.server),
      String(row.byOwnership['stratix-world']),
      String(row.byOwnership.contracts),
    ]));
  }
  L.push('');  L.push('## 4. contracts 集合展开');
  L.push('');
  L.push('### 4.1 PLAN 共享符号的宿主文件');
  L.push('');
  L.push('PLAN「共享类型与独立发包策略」列出 **' + String(SHARED_SYMBOLS.length) + '** 个共享符号。生成器把符号清单从 PLAN.md 解析出来，再沿 `src/core/types.ts` 的 re-export 链解析每个符号的真实落点，得到文件全集：');
  L.push('');
  L.push('| 宿主文件 | 宿主来源 | 符号数 |');
  L.push('|---|---|---:|');
  const coreTypesExports = parseModuleExports('src/core/types.ts');
  for (const [host, symbols] of SHARED_SYMBOL_HOSTS) {
    const viaExternal = symbols.filter((s) => {
      const spec = coreTypesExports.reexport.get(s) || coreTypesExports.plainReexport.get(s);
      return Boolean(spec) && !spec.startsWith('.');
    });
    const source = viaExternal.length > 0
      ? '仓内再导出面（' + String(viaExternal.length) + ' 个符号的真正定义在仓外 npm 包 `@stratix-rts/task-engine`，源码在 `packages/task-engine/`）'
      : '仓内定义';
    L.push(tableRow(['`' + host + '`', source, String(symbols.length)]));
  }
  L.push('');
  L.push('结论：**' + String(SHARED_SYMBOLS.length) + ' 个共享符号在被测树 `src/` 内的宿主文件集合为 ' +
    [...SHARED_SYMBOL_HOSTS.keys()].map((h) => '`' + h + '`').join('、') + '**；' +
    '其余符号的定义随 `@stratix-rts/task-engine` 走，不在 `src/` 扫描面内（PLAN 阶段 1：packages/task-engine 独立构建发包，contracts 以精确版本依赖它）。');
  L.push('');
  L.push('### 4.2 PLAN 阶段 1 直接点名进 contracts 的文件');
  L.push('');
  L.push('| 文件 | 归属 | PLAN 出处 |');
  L.push('|---|---|---|');
  for (const item of PLAN_CONTRACT_SOURCE_FILES) {
    L.push(tableRow(['`' + item.path + '`', '`contracts`', item.note]));
  }
  for (const item of PLAN_CONTRACT_ARCHITECTURE_FILES) {
    L.push(tableRow(['`' + item + '`', '`contracts`', 'PLAN 归属盘点：`src/architecture` 跨仓规则进契约 CI']));
  }
  L.push('');
  L.push('## 5. 与 PLAN §1 归属的差异说明');
  L.push('');
  L.push('### 5.1 文件数漂移');
  L.push('');
  if (baselineChanges) {
    L.push('PLAN 的计数锚定 `origin/master@' + String(baselineSha).slice(0, 8) + '`。基线之后 `src/` 新增 **' +
      String(baselineChanges.added.length) + '** 个文件、删除 **' + String(baselineChanges.removed.length) + '** 个文件，' +
      '这就是本表计数差的全部来源（逐条归属见下表）。');
    L.push('');
    L.push('| 新增文件 | 本 manifest 归属 |');
    L.push('|---|---|');
    for (const file of baselineChanges.added) {
      const owner = entries.get(file);
      L.push(tableRow(['`' + file + '`', owner ? '`' + owner.ownership + '`' : '（已不在扫描面）']));
    }
    if (baselineChanges.removed.length > 0) {
      L.push('');
      L.push('基线之后删除的文件：' + baselineChanges.removed.map((f) => '`' + f + '`').join('、'));
    }
    L.push('');
  } else {
    L.push('未能取到 PLAN 基线 SHA 或 git 差异；漂移原因见上表逐目录差值。');
    L.push('');
  }
  L.push('### 5.2 PLAN 子行未覆盖的文件');
  L.push('');
  if (uncovered.length === 0) {
    L.push('`src/` 下每个文件都被 PLAN「归属盘点」的某一行覆盖。');
  } else {
    L.push('下列文件落在 PLAN 的父行计数里，但不属于任何一行子目录归属，需要 PLAN 补一行才算齐（**本 manifest 不自行改判**）：');
    L.push('');
    L.push('| 文件 | 本 manifest 归属 | 说明 |');
    L.push('|---|---|---|');
    for (const file of uncovered) {
      const owner = entries.get(file);
      L.push(tableRow(['`' + file + '`', owner ? '`' + owner.ownership + '`' : '—', 'PLAN `src/app` 子目录表未列该文件']));
    }
  }
  L.push('');
  L.push('### 5.3 PLAN 归属与现实冲突（单独列出，不自行改判）');
  L.push('');
  const storeOwner = entries.get('src/core/store.ts');
  const busOwner = entries.get('src/core/bus.ts');
  const archAllContracts = PLAN_CONTRACT_ARCHITECTURE_FILES.every(
    (f) => entries.get(f) && entries.get(f).ownership === 'contracts',
  );
  L.push('| # | 条目 | PLAN 两处表述 | 本 manifest 的处置 |');
  L.push('|---|---|---|---|');
  L.push(tableRow([
    '1',
    '`src/core/store.ts`',
    '归属盘点写「runtime/store/managers 留 server」；契约化方案写 `@stratix/contracts` 收录「`CoreStore`/`StateListener` 等接口、无 IO 的初始状态」',
    storeOwner ? '按归属盘点判 `' + storeOwner.ownership + '`；接口与初始状态的抽取件留给 M1 单独立项' : '—',
  ]));
  L.push(tableRow([
    '2',
    '`src/core/bus.ts`',
    busOwner ? '归属盘点只点名 `types.ts 等纯契约`；契约化方案把「本地 bus 小运行件」写进 `@stratix/contracts`' : '—',
    busOwner ? '按「等纯契约」并入 `' + busOwner.ownership + '`（零 IO、零禁用依赖）' : '—',
  ]));
  L.push(tableRow([
    '3',
    '`src/app/__tests__` 内同时直引 World 与 server 模块的集成测试（**' + String(mixedTests.length) + '** 个）',
    '阶段 1 写「同时 import server 内部实现的集成测试移到跨仓 e2e，不复制 server 源码进 World 单测」',
    '跨仓 e2e 在双仓内没有落点，三值词表装不下；本 manifest 仍按被测对象归属，逐条列在 §5.4，跨仓剧本落地后需改判',
  ]));
  L.push(tableRow([
    '4',
    '`src/architecture` 的 6 个跨仓规则文件',
    '归属盘点写「架构测试随被测模块走；跨仓规则进契约 CI」',
    archAllContracts ? '判 `contracts`（跨仓规则进契约 CI）' : '—',
  ]));
  L.push('');
  L.push('### 5.4 跨仓 e2e 候选（PLAN 说移到跨仓 e2e，本 manifest 暂记被测对象归属）');
  L.push('');
  if (mixedTests.length === 0) {
    L.push('无。');
  } else {
    L.push('| 测试文件 | 本 manifest 归属 | 直引的 server 模块数 | 直引的 World 模块数 |');
    L.push('|---|---|---:|---:|');
    for (const item of mixedTests) {
      L.push(tableRow(['`' + item.file + '`', '`' + item.ownership + '`', String(item.serverImports), String(item.worldImports)]));
    }
  }
  L.push('');
  L.push('## 6. 抽查表（manifest 归属 vs PLAN §1 归属）');
  L.push('');
  L.push('| # | 文件 | manifest 归属 | PLAN §1 归属 | 一致 |');
  L.push('|---:|---|---|---|---|');
  for (const [index, check] of spotChecks.entries()) {
    L.push(tableRow([
      String(index + 1),
      '`' + check.path + '`',
      '`' + check.actual + '`',
      check.expected + '（' + check.plan + '）',
      check.actual === check.expected ? '✅' : '❌',
    ]));
  }
  L.push('');
  L.push('## 7. 复核命令');
  L.push('');
  L.push('```bash');
  L.push('node scripts/repo-split/gen-manifest.mjs && node scripts/repo-split/gen-manifest.mjs');
  L.push('git diff --check origin/master..HEAD');
  L.push('```');
  L.push('');
  L.push('生成器自带自断言：manifest 覆盖 `src/` 全部文件零遗漏、零重复、归属值全在三值词表内、contracts 集合非空且含共享符号宿主文件、抽查表逐条一致；任一不成立即非零退出并报出。');
  return L.join('\n') + '\n';
}
// ---------------------------------------------------------------- 主流程

function writeIfChanged(absPath, content) {
  if (existsSync(absPath) && readFileSync(absPath, 'utf8') === content) return false;
  mkdirSync(dirname(absPath), { recursive: true });
  writeFileSync(absPath, content, 'utf8');
  return true;
}

function main() {
  const dualIndex = dualSourceIndex();
  if (!dualIndex) {
    console.error('双源集合建不起来：主仓或对端仓 stratix-world 的 git 索引读不出（对端仓解析顺序：--world → STRATIX_WORLD_PATH → <本仓父目录>/stratix-world）。单源账本会静默丢 World 条目，生成器中止。');
    process.exit(1);
  }
  const srcFiles = collectSrcFiles(SRC_DIR).sort();
  if (srcFiles.length === 0) {
    console.error('src/ 下没扫到任何文件，生成器中止（不做空 manifest）。');
    process.exit(1);
  }
  const diskSet = new Set(srcFiles);
  // 双源并集 = manifest 的完整集合；仅对端仓跟踪的文件（主仓磁盘已出树）补进账本，
  // 深度扫描（import 解析 / 磁盘存在性）按 diskSet 区分，内容从对端仓回读。
  for (const file of dualIndex.worldOnly) {
    if (!diskSet.has(file)) srcFiles.push(file);
  }
  srcFiles.sort();
  const entries = classifyAll(srcFiles, diskSet);

  const counts = { server: 0, 'stratix-world': 0, contracts: 0 };
  for (const file of srcFiles) counts[entries.get(file).ownership] += 1;

  const manifestFiles = srcFiles.map((path) => {
    const entry = entries.get(path);
    const item = {
      path,
      ownership: entry.ownership,
      rule: entry.rule,
      ruleSource: RULE_TEXT[entry.rule] || '',
    };
    if (entry.subject) item.subject = entry.subject;
    return item;
  });

  const manifest = {
    schemaVersion: '1',
    planSource: 'reports/design/repo-split/PLAN.md',
    ownershipValues: OWNERSHIP_VALUES,
    counts: {
      total: srcFiles.length,
      server: counts.server,
      'stratix-world': counts['stratix-world'],
      contracts: counts.contracts,
    },
    files: manifestFiles,
  };
  const manifestText = JSON.stringify(manifest, null, 2) + '\n';

  const planRows = planOwnershipTables().filter((r) => r.path === 'src' || r.path.startsWith('src/'));
  const isNested = (row) =>
    planRows.some((other) => other.path !== 'src' && other.path !== row.path && row.path.startsWith(other.path + '/'));
  const topRows = planRows.filter((row) => row.path === 'src' || !isNested(row));
  const subRows = planRows.filter((row) => !(row.path === 'src' || !isNested(row)));
  const orderedRows = [
    ...topRows.filter((row) => row.path === 'src'),
    ...topRows.filter((row) => row.path !== 'src'),
    ...subRows,
  ];

  const driftRows = orderedRows.map((row) => {
    const under = srcFiles.filter((file) =>
      row.path === 'src' || file === row.path || file.startsWith(row.path + '/'),
    );
    const byOwnership = { server: 0, 'stratix-world': 0, contracts: 0 };
    for (const file of under) byOwnership[entries.get(file).ownership] += 1;
    return {
      path: row.path,
      planOwnership: row.ownership,
      planFiles: row.files,
      actualFiles: under.length,
      byOwnership,
    };
  });

  const uncovered = planUncoveredFiles(srcFiles, planRows);
  const baselineSha = planBaselineSha();
  const baselineChanges = postBaselineChanges(baselineSha);

  const mixedTests = [];
  for (const file of srcFiles) {
    if (!isTestFile(file)) continue;
    const imports = localImportsOf(file).filter((i) => entries.has(i) && !isTestFile(i));
    const worldImports = imports.filter((i) => entries.get(i).ownership === 'stratix-world');
    const serverImports = imports.filter((i) => entries.get(i).ownership === 'server');
    if (worldImports.length > 0 && serverImports.length > 0) {
      mixedTests.push({
        file,
        ownership: entries.get(file).ownership,
        serverImports: serverImports.length,
        worldImports: worldImports.length,
      });
    }
  }

  const spotChecks = SPOT_CHECKS.map((check) => {
    const entry = entries.get(check.path);
    return {
      path: check.path,
      expected: check.expected,
      plan: check.plan,
      actual: entry ? entry.ownership : '（manifest 缺该文件）',
    };
  });

  // ---- 自断言 ----
  const problems = [];
  if (manifestFiles.length !== srcFiles.length) {
    problems.push('manifest 文件数与 src/ 扫描数不一致：' + manifestFiles.length + ' vs ' + srcFiles.length);
  }
  const seen = new Set();
  for (const item of manifestFiles) {
    if (seen.has(item.path)) problems.push('manifest 出现重复路径：' + item.path);
    seen.add(item.path);
    if (!OWNERSHIP_VALUES.includes(item.ownership)) {
      problems.push('归属值非法：' + item.path + ' -> ' + item.ownership);
    }
  }
  for (const file of srcFiles) {
    if (!seen.has(file)) problems.push('manifest 遗漏文件：' + file);
  }
  const trackedFiles = gitTrackedSrcFiles(REPO_ROOT);
  if (!trackedFiles) {
    problems.push('主仓 git ls-files src 读不出，覆盖率对账没有事实源');
  }
  const untrackedFiles = trackedFiles
    ? srcFiles.filter((file) => !trackedFiles.includes(file))
    : [];
  // 覆盖率对账（双源）：主仓 ∪ world 的每一条 tracked 都必须在 manifest 里，缺口 ⇒ 非零退出。
  for (const file of dualIndex.union) {
    if (seen.has(file)) continue;
    // 符号链接不在扫描面内（src/node_modules/@stratix-rts/task-engine 是构建期软链）
    if (isSymlinkPath(file)) continue;
    problems.push('manifest 遗漏双源 tracked 文件：' + file + (dualIndex.worldOnly.includes(file) ? '（仅 world 仓跟踪）' : ''));
  }
  if (counts.contracts === 0) problems.push('contracts 集合为空');
  for (const host of SHARED_SYMBOL_HOSTS.keys()) {
    const entry = entries.get(host);
    if (!entry || entry.ownership !== 'contracts') {
      problems.push('PLAN 共享符号宿主文件未判为 contracts：' + host);
    }
  }
  for (const check of spotChecks) {
    if (check.actual !== check.expected) {
      problems.push('抽查不一致：' + check.path + ' manifest=' + check.actual + ' PLAN=' + check.expected);
    }
  }
  if (problems.length > 0) {
    console.error('move manifest 自断言失败（' + String(problems.length) + ' 项）：');
    for (const problem of problems) console.error('  - ' + problem);
    process.exit(1);
  }

  const reportText = renderReport({
    srcFiles, entries, counts, driftRows, uncovered, baselineChanges, baselineSha, mixedTests, spotChecks,
    trackedFiles, untrackedFiles, dualIndex,
  });

  const manifestChanged = writeIfChanged(MANIFEST_PATH, manifestText);
  const reportChanged = writeIfChanged(REPORT_PATH, reportText);

  console.log('move manifest 生成完成：src/ ' + String(srcFiles.length) + ' 个文件');
  console.log('  双源集合：主仓 tracked ' + String(dualIndex.mainTracked.length) + ' ∪ world tracked ' +
    String(dualIndex.worldTracked.length) + ' = 并集 ' + String(dualIndex.union.length) +
    '（仅 world 仓跟踪 ' + String(dualIndex.worldOnly.length) + '）');
  console.log('  contracts=' + String(counts.contracts) + ' server=' + String(counts.server) +
    ' stratix-world=' + String(counts['stratix-world']));
  console.log('  ' + (manifestChanged ? '已写入' : '未变（内容逐字节相同）') + '：' + relPath(MANIFEST_PATH));
  console.log('  ' + (reportChanged ? '已写入' : '未变（内容逐字节相同）') + '：' + relPath(REPORT_PATH));
  console.log('  自断言：覆盖零遗漏 / 零重复 / 归属值合法 / contracts 非空 / 抽查 ' +
    String(spotChecks.length) + ' 条全一致');
}

main();
