#!/usr/bin/env node
/**
 * 文件职责：**传输矩阵公布文档 ↔ adapter 代码声明的一致性校对**（@since task_1797555037295_33，
   AGENT-COMPAT §8 P0 第 5 项「公布实际版本与传输矩阵」的配套门禁）。
 *
 * 干什么：
 *   1. 从 capability-registry.ts 解析内置七家注册表（kind → 声明常量 → adapter 文件）；
 *   2. 从各家 adapter 文件抽取 `*_ADAPTER_CAPABILITY` 声明块（含 evidence 数组，
 *      compatFixture / legacyFixture / dshFixture 按 capability.ts 的目录常量拼接）；
 *   3. 解析 docs/agent-compat-matrix.md §3 主表，与声明**逐字段对照**
 *      （kind / binary / streaming / schema / resume / resumeFlag / cancel / steer / cliVersion / 证据列表）；
 *      少一家、多一家、改一格不改表（或反过来）⇒ 非零退出；
 *   4. 校验文档中所有仓内路径引用（src/ reports/ scripts/ docs/ 开头）真实存在；
 *   5. 校验版本公布段：MCP_SERVER_VERSION 与 server.ts 常量一致、登记基点 commit 为 40 位 hex、
 *      校对命令在文档中有公布；
 *   6. aider 附录表：字段与 AIDER_ADAPTER_CAPABILITY 声明对照（**fatal**），
 *      证据路径按声明拼接解析 —— 已知声明侧死链（见文档 §6），解析不到只 WARN 不 fatal。
 *   7. 代码事实 ↔ 公布数字：MCP 协议版本（§1 公布表 + MCP-SPEC）、工具注册表件数
 *      （MCP-SPEC §5.6 / §2.0.3 / §2.1 示例 / MCP-TOOL-MATRIX 矩阵块行数）、
 *      worker 白名单件数（MCP-SPEC §5.6），外加 package.json 的 npm 入口。
 *   8. 四道传输矩阵公布面守卫（@since task_1797894463867_8 · S5）：
 *      ① 副驾面件数 —— 静态解析 copilot.ts 的 ATLAS_COPILOT_MCP_TOOL_NAMES，
 *         **展开 ...MEMO_MCP_TOOL_NAMES**（取的是展开后的有效件数，不是 56 的字面量）；
 *      ② package.json 的 version ↔ docs/agent-compat-matrix.md §1 公布值；
 *      ③ MCP_SERVER_VERSION ↔ 包版本（两者同值；发版同 PR 同改）；
 *      ④ MCP_PROTOCOL_VERSION 的暴露面口径 —— 唯一暴露点是 initialize 回执，
 *         world_snapshot 的 server 段与 GET /api/health 都不带协议版本。
 *
 * 禁止事项：
 *   1. 不 spawn 任何外部二进制、不跑 git —— 纯读文件 + 文本对照；
 *   2. 不修改任何文件；
 *   3. WARN 不影响退出码（已知事实记录在案），PROBLEM 一律非零退出。
 *
 * 用法：node scripts/design/compat-matrix-check.mjs   （退出 0 = 文档与代码一致）
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * 派生事实：跑映射表派生脚本（scripts/design/mcp-surface-derive.ts --json），
 *   把「MCP-TOOL-MATRIX 矩阵产物 / 旧 87 件映射表 ↔ 代码逐条核对 / 件数口径」一次取回来。
 *
 * why 本门禁要消费它（@since task_1798494506110_16 · 设计 §8 S5）：
 *   门禁的**期望值**不该是手抄清单（手抄 = 必然漂移），而该是「映射表 + 注册表事实」的派生产物。
 *   本文件自己那套静态解析保留（它是**另一条独立实现** —— 两边算出同一个数才认），
 *   派生脚本负责「映射表 ↔ 代码」那条新维度。
 *
 * 派生脚本跑不起来 ⇒ 直接判红（门禁不许静默跳过 —— 跳过 = 假装绿）。
 */
function loadDerivedFacts() {
  const script = path.join(REPO_ROOT, 'scripts', 'design', 'mcp-surface-derive.ts');
  try {
    const out = execFileSync(process.execPath, ['--import', 'tsx', script, '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return JSON.parse(out);
  } catch (error) {
    const detail = error && error.stderr ? String(error.stderr).trim() : String(error);
    fail(`派生脚本跑不起来（scripts/design/mcp-surface-derive.ts --json）：${detail.split('\n').slice(-3).join(' / ')}`);
    return null;
  }
}

const problems = [];
const warns = [];
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const fail = (msg) => problems.push(msg);

// ---------------------------------------------------------------------------
// 1. capability.ts 的 fixture 目录常量（声明里 evidence 的拼接前缀，跟着源码走）
// ---------------------------------------------------------------------------
const capSrc = read('src/app/services/cli-transport/adapters/capability.ts');
function dirConst(name) {
  // why 允许 `\s*=\s*`（含换行）：目录常量可能写成两行（`export const X =\n  '...'`）。
  const m = capSrc.match(new RegExp(`export const ${name}\\s*=\\s*'([^']+)'`));
  if (!m) fail(`capability.ts 里找不到目录常量 ${name}`);
  return m ? m[1] : '';
}
const FIXTURE_DIRS = {
  compatFixture: dirConst('COMPAT_FIXTURE_DIR'),
  legacyFixture: dirConst('LEGACY_FIXTURE_DIR'),
  dshFixture: dirConst('DSH_FIXTURE_DIR'),
  opencodeE2eFixture: dirConst('OPENCODE_E2E_FIXTURE_DIR'),
};

// ---------------------------------------------------------------------------
// 2. TS 声明块抽取（花括号配平，跳过字符串字面量里的花括号）
// ---------------------------------------------------------------------------
function extractBlock(src, constName) {
  const start = src.indexOf(`export const ${constName}`);
  if (start < 0) return null;
  const braceStart = src.indexOf('{', start);
  if (braceStart < 0) return null;
  let depth = 0;
  let quote = null; // 当前字符串字面量定界符（' " 或 `）
  for (let i = braceStart; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(braceStart, i + 1);
    }
  }
  return null;
}

function strField(block, name) {
  const m = block.match(new RegExp(`${name}:\\s*'([^']*)'`));
  return m ? m[1] : null;
}

function resumeFlagOf(block) {
  const m = block.match(/resumeFlag:\s*(?:'([^']*)'|null)/);
  if (!m) return undefined; // 字段缺席
  return m[1] !== undefined ? m[1] : null;
}

function evidenceOf(block) {
  const m = block.match(/evidence:\s*\[([\s\S]*?)\]/);
  if (!m) return [];
  return [...m[1].matchAll(/(compatFixture|legacyFixture|dshFixture|opencodeE2eFixture)\('([^']+)'\)|'([^']+)'/g)]
    .map((x) => (x[1] ? FIXTURE_DIRS[x[1]] + x[2] : x[3]));
}

// ---------------------------------------------------------------------------
// 3. registry：kind → 声明常量 → adapter 文件
// ---------------------------------------------------------------------------
const regSrc = read('src/app/services/cli-transport/adapters/capability-registry.ts');
const imports = {};
for (const m of regSrc.matchAll(/import \{\s*([A-Z_]+),?\s*\} from '\.\/(\w+)'/g)) {
  imports[m[1]] = `src/app/services/cli-transport/adapters/${m[2]}.ts`;
}
const registryEntries = [];
const tableMatch = regSrc.match(/ADAPTER_CAPABILITY_DECLARATIONS[\s\S]*?=\s*\{([\s\S]*?)\};/);
if (!tableMatch) {
  fail('capability-registry.ts 里找不到 ADAPTER_CAPABILITY_DECLARATIONS 表');
} else {
  for (const m of tableMatch[1].matchAll(/(?:'([\w-]+)'|([\w-]+)):\s*([A-Z_]+),/g)) {
    const kind = m[1] ?? m[2];
    const constName = m[3];
    if (!constName.endsWith('_ADAPTER_CAPABILITY')) continue;
    if (!imports[constName]) {
      fail(`registry 引用 ${constName} 但解析不到 import 来源`);
      continue;
    }
    registryEntries.push({ kind, constName, file: imports[constName] });
  }
}

const declarations = {};
for (const entry of registryEntries) {
  const src = read(entry.file);
  const block = extractBlock(src, entry.constName);
  if (!block) {
    fail(`${entry.kind}：${entry.file} 里找不到 ${entry.constName} 声明块`);
    continue;
  }
  declarations[entry.kind] = {
    kind: strField(block, 'kind'),
    binary: strField(block, 'binary'),
    streaming: strField(block, 'streaming'),
    schema: strField(block, 'schema'),
    resume: strField(block, 'resume'),
    resumeFlag: resumeFlagOf(block),
    cancel: strField(block, 'cancel'),
    steer: strField(block, 'steer'),
    cliVersion: strField(block, 'cliVersion'),
    evidence: evidenceOf(block),
    file: entry.file,
  };
  if (declarations[entry.kind].kind !== entry.kind) {
    fail(`${entry.kind}：声明块 kind=${declarations[entry.kind].kind} 与 registry key 不一致`);
  }
}

// ---------------------------------------------------------------------------
// 4. 文档解析
// ---------------------------------------------------------------------------
const DOC = 'docs/agent-compat-matrix.md';
const docSrc = read(DOC);

function sectionRows(doc, headingPrefix) {
  const lines = doc.split('\n');
  const rows = [];
  let inSection = false;
  for (const line of lines) {
    if (line.startsWith('## ') || line.startsWith('### ')) {
      inSection = line.startsWith(headingPrefix);
      continue;
    }
    if (!inSection || !line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2) continue;
    const first = cells[0].replace(/`/g, '');
    if (first === 'kind' || first === '维度' || /^-+$/.test(cells[0].replace(/[`-\s]/g, '')) || first.startsWith('---')) continue;
    rows.push({ cells, raw: line });
  }
  return rows;
}

function parseCapabilityRow(cells, docLabel) {
  if (cells.length !== 10) {
    fail(`${docLabel}：表行应有 10 列，实际 ${cells.length} 列（${cells[0]}）`);
    return null;
  }
  const strip = (s) => s.replace(/`/g, '').trim();
  const evidence = strip(cells[9]).split('、').map((s) => s.trim()).filter(Boolean);
  return {
    kind: strip(cells[0]),
    binary: strip(cells[1]),
    streaming: strip(cells[2]),
    schema: strip(cells[3]),
    resume: strip(cells[4]),
    resumeFlag: strip(cells[5]),
    cancel: strip(cells[6]),
    steer: strip(cells[7]),
    cliVersion: strip(cells[8]),
    evidence,
  };
}

function compareDeclaration(row, decl, docLabel) {
  const fields = ['kind', 'binary', 'streaming', 'schema', 'resume', 'cancel', 'steer', 'cliVersion'];
  for (const f of fields) {
    if (row[f] !== decl[f]) fail(`${docLabel}：${row.kind}.${f} 文档=「${row[f]}」，代码声明=「${decl[f]}」`);
  }
  const declFlag = decl.resumeFlag === null ? 'null' : decl.resumeFlag;
  if (row.resumeFlag !== declFlag) {
    fail(`${docLabel}：${row.kind}.resumeFlag 文档=「${row.resumeFlag}」，代码声明=「${declFlag}」`);
  }
  if (row.evidence.length === 0) fail(`${docLabel}：${row.kind} 证据列为空（每行至少一个证据路径）`);
  return row.evidence;
}

// ---- §3 主表：与声明逐字段对照（fatal） ----
const mainRows = sectionRows(docSrc, '## 3.');
const docKinds = new Set();
for (const { cells } of mainRows) {
  const row = parseCapabilityRow(cells, '文档 §3');
  if (!row) continue;
  if (docKinds.has(row.kind)) fail(`文档 §3：kind=${row.kind} 出现多行`);
  docKinds.add(row.kind);
  const decl = declarations[row.kind];
  if (!decl) {
    fail(`文档 §3：kind=${row.kind} 不在 registry 注册表内（多出来的行？）`);
    continue;
  }
  const evidence = compareDeclaration(row, decl, '文档 §3');
  // 证据列表与声明逐字对照（顺序敏感：文档公布的就是声明的顺序）
  if (evidence.length !== decl.evidence.length || evidence.some((p, i) => p !== decl.evidence[i])) {
    fail(
      `文档 §3：${row.kind} 证据列表与声明不一致\n` +
      `    文档: ${evidence.join('\n    ')}\n` +
      `    声明: ${decl.evidence.join('\n    ')}`
    );
  }
}
for (const kind of Object.keys(declarations)) {
  if (!docKinds.has(kind)) fail(`文档 §3：缺 kind=${kind} 的行（registry 有、文档没有）`);
}

// ---- §6 aider 附录：字段 fatal；声明侧证据解析死链只 WARN ----
const aiderRows = sectionRows(docSrc, '### aider');
if (aiderRows.length === 0) {
  fail('文档 §6：找不到 aider 附录表行');
} else {
  const aiderSrc = read('src/app/services/cli-transport/adapters/aider.ts');
  const aiderBlock = extractBlock(aiderSrc, 'AIDER_ADAPTER_CAPABILITY');
  if (!aiderBlock) {
    fail('aider.ts 里找不到 AIDER_ADAPTER_CAPABILITY 声明块');
  } else {
    const binaryConst = aiderSrc.match(/export const AIDER_BINARY_NAME = '([^']+)'/);
    const decl = {
      kind: 'aider',
      binary: strField(aiderBlock, 'binary') === 'AIDER_BINARY_NAME' || strField(aiderBlock, 'binary') === null
        ? (binaryConst ? binaryConst[1] : null)
        : strField(aiderBlock, 'binary'),
      streaming: strField(aiderBlock, 'streaming'),
      schema: strField(aiderBlock, 'schema'),
      resume: strField(aiderBlock, 'resume'),
      resumeFlag: resumeFlagOf(aiderBlock),
      cancel: strField(aiderBlock, 'cancel'),
      steer: strField(aiderBlock, 'steer'),
      cliVersion: strField(aiderBlock, 'cliVersion'),
      evidence: evidenceOf(aiderBlock),
    };
    for (const { cells } of aiderRows) {
      const row = parseCapabilityRow(cells, '文档 §6 aider');
      if (!row) continue;
      compareDeclaration(row, decl, '文档 §6 aider');
      // 声明侧证据按 FIXTURE_DIRS 解析；解析不到的路径 = 已知声明侧死链（文档 §6 有记录），只 WARN
      for (const p of decl.evidence) {
        if (!fs.existsSync(path.join(REPO_ROOT, p))) {
          warns.push(`aider.ts 声明证据解析后不存在（文档 §6 已如实记录，声明侧修正留给能改 src 的任务）：${p}`);
        }
      }
      // 文档侧证据路径必须真实存在（存在性由 §7 全局校验兜底，这里再钉一次每行非空）
      if (row.evidence.length === 0) fail('文档 §6 aider：证据列为空');
    }
  }
}

// ---------------------------------------------------------------------------
// 5. 全局：文档里所有仓内路径引用必须真实存在
//    （`stratix-world/` 前缀 = 兄弟仓路径：本仓没有该目录，按兄弟仓核验；
//      兄弟仓不在本机时只 WARN —— 查不到不等于写错）
// ---------------------------------------------------------------------------
const SIBLING_PREFIX = 'stratix-world/';
function siblingRoot() {
  // [订阅契约 docs/design/world-subscription-contract.md §6/§7] env 那条是**契约消费点**（开发者显式 export，
  //   或服务从 world manifest 解出后经 env 交过来；服务侧不读此键）；向上找 stratix-world 目录只是
  //   **本机开发兜底**，不是服务 reach-in —— 是否改读 .stratix/world-manifest.json 归 world 侧执行单裁决（§7）。
  const env = process.env.STRATIX_WORLD_PATH;
  if (env && fs.existsSync(env)) return env;
  let dir = path.dirname(REPO_ROOT);
  for (let i = 0; i < 6; i += 1) {
    const cand = path.join(dir, 'stratix-world');
    if (fs.existsSync(cand)) return cand;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
const SIBLING_ROOT = siblingRoot();
for (const m of docSrc.matchAll(/`((?:src|reports|scripts|docs)\/[^`]+)`/g)) {
  const p = m[1].replace(/[#\s].*$/, '');
  if (!p) continue;
  if (!fs.existsSync(path.join(REPO_ROOT, p))) {
    fail(`文档引用的仓内路径不存在：${p}`);
  }
}
for (const m of docSrc.matchAll(/`(stratix-world\/[^`]+)`/g)) {
  const p = m[1].replace(/[#\s].*$/, '');
  if (!p) continue;
  if (!SIBLING_ROOT) {
    warns.push(`文档引用了兄弟仓路径但本机找不到兄弟仓（跳过存在性核验）：${p}`);
    continue;
  }
  if (!fs.existsSync(path.join(SIBLING_ROOT, p.slice(SIBLING_PREFIX.length)))) {
    fail(`文档引用的兄弟仓路径不存在：${p}（在 ${SIBLING_ROOT} 下找不到）`);
  }
}

// ---------------------------------------------------------------------------
// 6. 版本公布段
// ---------------------------------------------------------------------------
const serverSrc = read('src/stratix-gateway/mcp/server.ts');
const mcpVersion = (serverSrc.match(/MCP_SERVER_VERSION = '([^']+)'/) || [])[1];
if (!mcpVersion) {
  fail('server.ts 里解析不到 MCP_SERVER_VERSION');
} else if (!docSrc.includes(mcpVersion)) {
  fail(`文档版本公布段缺少 MCP_SERVER_VERSION 实际值 ${mcpVersion}`);
}
if (!docSrc.includes('MCP_SERVER_VERSION')) fail('文档版本公布段缺少 MCP_SERVER_VERSION 出处');
const commitMatch = docSrc.match(/登记基点 commit\s*`([0-9a-f]{7,40})`/);
if (!commitMatch) {
  fail('文档缺少「登记基点 commit」公布行（40 位或缩写 hex）');
}
if (!docSrc.includes('scripts/design/compat-matrix-check.mjs')) {
  fail('文档缺少校对命令公布（scripts/design/compat-matrix-check.mjs）');
}

// ---------------------------------------------------------------------------
// 7. §4 传输层公共维度表：每行至少一个测试/代码证据路径（全局存在性校验已兜底，
//    这里钉「每行非空」的验收合同）
// ---------------------------------------------------------------------------
const transportRows = sectionRows(docSrc, '## 4.');
if (transportRows.length < 6) {
  fail(`文档 §4：传输层公共维度表应有至少 6 行（runId+seq / accepted / 取消无孤儿 / 空闲超时 / 输出预算 / 杀树），实际 ${transportRows.length}`);
}
for (const { cells } of transportRows) {
  const last = cells[cells.length - 1];
  if (!/`(?:src|reports|scripts|docs)\//.test(last)) {
    fail(`文档 §4：行「${cells[0].replace(/`/g, '')}」的证据列没有仓内路径`);
  }
}

// ---------------------------------------------------------------------------
// 8. 代码事实 ↔ 公布数字（MCP 协议版本 / 工具件数 / worker 白名单 / npm 入口）
//    why 单独一节：§3 之外，docs/MCP-SPEC.md 也公布同一批数字（件数、协议版本），
//    两份公布面一起钉在同一份代码事实上，数字漂移即红。
// ---------------------------------------------------------------------------
const SPEC = 'docs/MCP-SPEC.md';
const specSrc = read(SPEC);

// ---- 8.1 注册表件数：从 DEFAULT_MCP_TOOLS 静态推导（展开 spread 组） ----
function bracketBody(src, constName) {
  const m = src.match(new RegExp(`export\\s+const\\s+${constName}[^=]*=\\s*\\[`));
  if (!m) return null;
  const start = m.index + m[0].length - 1;
  let depth = 0;
  let quote = null;
  for (let i = start; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '[') depth += 1;
    else if (c === ']') {
      depth -= 1;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  return null;
}

function splitTopLevel(body) {
  const out = [];
  let depth = 0;
  let quote = null;
  let cur = '';
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quote) {
      cur += c;
      if (c === '\\') { cur += body[i + 1] ?? ''; i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; cur += c; continue; }
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') depth -= 1;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

const TOOLS_DIR = 'src/stratix-gateway/mcp/tools';
const toolSrcByFile = {};
for (const f of fs.readdirSync(path.join(REPO_ROOT, TOOLS_DIR)).filter((x) => x.endsWith('.ts'))) {
  toolSrcByFile[f] = read(`${TOOLS_DIR}/${f}`);
}

function registryToolCount() {
  const body = bracketBody(serverSrc, 'DEFAULT_MCP_TOOLS');
  if (body === null) {
    fail('server.ts 里解析不到 DEFAULT_MCP_TOOLS 数组');
    return null;
  }
  const entries = splitTopLevel(body.replace(/\/\/[^\n]*/g, ''));
  let count = 0;
  for (const entry of entries) {
    const spread = entry.match(/^\.\.\.([A-Z][A-Z0-9_]*)$/);
    if (!spread) { count += 1; continue; }
    const groupName = spread[1];
    let groupSrc = null;
    for (const [file, src] of Object.entries(toolSrcByFile)) {
      if (new RegExp(`export\\s+const\\s+${groupName}\\b`).test(src)) { groupSrc = src; break; }
    }
    if (!groupSrc) {
      fail(`DEFAULT_MCP_TOOLS 里展开的 ${groupName} 组找不到声明文件`);
      return null;
    }
    const groupBody = bracketBody(groupSrc, groupName);
    if (groupBody === null) {
      fail(`${groupName} 组解析不到数组字面量`);
      return null;
    }
    count += splitTopLevel(groupBody.replace(/\/\/[^\n]*/g, '')).length;
  }
  return count;
}

const registryCount = registryToolCount();

// ---- 8.2 worker 白名单件数 ----
const workerSrc = read('src/stratix-gateway/mcp/worker.ts');
const workerBody = bracketBody(workerSrc, 'WORKER_MCP_TOOL_NAMES');
const workerCount = workerBody === null ? null : splitTopLevel(workerBody).length;
if (workerCount === null) fail('worker.ts 里解析不到 WORKER_MCP_TOOL_NAMES 数组');

// ---- 8.3 公布数字 ↔ 代码事实 ----
function expectNumber(label, src, regex, expected) {
  if (expected === null || expected === undefined) return;
  const m = src.match(regex);
  if (!m) {
    fail(`${label}：文档里找不到可核对的数字（${regex}）`);
    return;
  }
  if (Number(m[1]) !== expected) {
    fail(`${label}：文档=「${m[1]}」，代码=「${expected}」`);
  }
}

if (registryCount !== null) {
  expectNumber('MCP-SPEC §5.6 tool_count', specSrc, /`tool_count` —— 注册表件数（= `tools\/list` 会列出的件数，当前 (\d+)/, registryCount);
  expectNumber('MCP-SPEC §5.6 验收面 tool_count', specSrc, /tool_count 恒等注册表件数（(\d+)）/, registryCount);
  expectNumber('MCP-SPEC §5.6 主面工具件数', specSrc, /\| 全套 (\d+) 件 \|/, registryCount);
  expectNumber('MCP-SPEC §2.0.3 主面工具件数', specSrc, /全量（`DEFAULT_MCP_TOOLS`，(\d+) 件）/, registryCount);
  expectNumber('MCP-SPEC §2.1 server 段示例 tool_count', specSrc, /"tool_count": (\d+)/, registryCount);
  // §2.0.2 的两处散文件数（「78 份工具实现」/「78 份口径」）也是公布面 —— 一并钉住
  expectNumber('MCP-SPEC §2.0.2 工具实现份数', specSrc, /不落在 (\d+) 份工具实现里/, registryCount);
  expectNumber('MCP-SPEC §2.0.2 compact 投影口径份数', specSrc, /—— (\d+) 份口径必然漂移/, registryCount);
  // MCP-TOOL-MATRIX 矩阵块行数（由 registry.test.ts 逐行钉住；这里只核件数不漂）
  const matrixBlock = specSrc.match(/<!-- MCP-TOOL-MATRIX:START -->([\s\S]*?)<!-- MCP-TOOL-MATRIX:END -->/);
  if (!matrixBlock) {
    fail('MCP-SPEC.md 里找不到 MCP-TOOL-MATRIX 矩阵块');
  } else {
    const rows = matrixBlock[1].split('\n').filter((l) => /^\|\s*\d+\s*\|/.test(l));
    if (rows.length !== registryCount) {
      fail(`MCP-TOOL-MATRIX 矩阵块行数=${rows.length}，注册表件数=${registryCount}`);
    }
  }
}
expectNumber('MCP-SPEC §5.6 worker 白名单件数', specSrc, /worker 白名单 (\d+) 件/, workerCount);
expectNumber('MCP-SPEC §2.0.3 worker 面件数', specSrc, /\| worker 面 \| stdio（`src\/stratix-gateway\/mcp\/bin\/stratix-mcp.ts`） \| (\d+) 件 worker 协议工具/, workerCount);

// ---- 8.4 MCP 协议版本 ----
const mcpProtocolVersion = (serverSrc.match(/MCP_PROTOCOL_VERSION = '([^']+)'/) || [])[1];
if (!mcpProtocolVersion) {
  fail('server.ts 里解析不到 MCP_PROTOCOL_VERSION');
} else {
  const versionRows = sectionRows(docSrc, '## 1.').filter(({ cells }) => cells[0].includes('协议版本'));
  if (versionRows.length === 0) {
    fail('文档 §1 版本公布表缺「协议版本」行');
  } else {
    const published = versionRows[0].cells[1].replace(/`/g, '').trim();
    if (published !== mcpProtocolVersion) {
      fail(`文档 §1 协议版本=「${published}」，server.ts=「${mcpProtocolVersion}」`);
    }
    if (!versionRows[0].cells[2].includes('MCP_PROTOCOL_VERSION')) {
      fail('文档 §1 协议版本行没有注明代码出处 MCP_PROTOCOL_VERSION');
    }
  }
  if (!specSrc.includes(mcpProtocolVersion)) fail(`MCP-SPEC.md 里没有公布 MCP 协议版本 ${mcpProtocolVersion}`);
  if (!specSrc.includes('MCP_PROTOCOL_VERSION')) fail('MCP-SPEC.md 里没有公布 MCP_PROTOCOL_VERSION 出处');
  if (!specSrc.includes('protocolVersion')) fail('MCP-SPEC.md 里没有公布 protocolVersion 字段');
}

// ---- 8.5 npm scripts 入口 ----
const pkg = JSON.parse(read('package.json'));
const scriptEntry = pkg.scripts?.['check:compat-matrix'];
if (!scriptEntry) {
  fail("package.json 的 scripts 里没有 'check:compat-matrix' 入口");
} else if (!scriptEntry.includes('scripts/design/compat-matrix-check.mjs')) {
  fail(`package.json 的 check:compat-matrix 没有指向本脚本（实际：${scriptEntry}）`);
}
if (!docSrc.includes('npm run check:compat-matrix')) {
  fail('文档 §1 没有公布 npm run check:compat-matrix 入口');
}

// ---------------------------------------------------------------------------
// 9. 四道传输矩阵公布面守卫（S5 · task_1797894463867_8）
//
// why 单独一节：§8 钉的是「代码事实 ↔ MCP-SPEC 的公布数字」，本节钉的是**另外四个
// 公布面缺口**（m1 盘点 §2.5 / §4.5 抓到的四件）：副驾白名单的件数从来没公布过、
// 包版本与 MCP server 版本各自漂过、协议版本的暴露面没人写清。
// 每道守卫都是「代码事实 ↔ 公布面」的逐字对照：文档撒谎或代码漂了都红。
// ---------------------------------------------------------------------------

// ---- 9.0 解析用索引：MCP 目录下的常量声明位置与「ToolSpec 常量 → 工具名」 ----
const MCP_DIR = 'src/stratix-gateway/mcp';
const mcpFiles = [];
(function walkMcp(dir) {
  for (const entry of fs.readdirSync(path.join(REPO_ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name === '__tests__') continue;
      walkMcp(rel);
      continue;
    }
    if (entry.name.endsWith('.ts')) mcpFiles.push(rel);
  }
})(MCP_DIR);

// 常量名 → 声明所在文件（同名取先声明者）
const constDeclIndex = new Map();
for (const f of mcpFiles) {
  const src = read(f);
  for (const m of src.matchAll(/export\s+const\s+([A-Za-z_$][\w$]*)/g)) {
    if (!constDeclIndex.has(m[1])) constDeclIndex.set(m[1], { file: f, src });
  }
}

// 文件 → (ToolSpec 常量名 → 工具 name)
// why 取值窗口止于下一个 export const：否则会把邻接常量的 name 认领过来。
const specNameByFile = new Map();
for (const f of mcpFiles) {
  const src = read(f);
  const decls = [...src.matchAll(/export\s+const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]*)?=\s*\{/g)];
  const map = new Map();
  for (let i = 0; i < decls.length; i += 1) {
    const seg = src.slice(decls[i].index, i + 1 < decls.length ? decls[i + 1].index : src.length);
    const nm = seg.match(/name:\s*'(stratix_[a-z0-9_]+)'/);
    if (nm) map.set(decls[i][1], nm[1]);
  }
  specNameByFile.set(f, map);
}

// tools/ 下定义过的全部工具名（用来验白名单里的每个名字都真有实现）
const knownToolNames = new Set();
for (const src of Object.values(toolSrcByFile)) {
  for (const m of src.matchAll(/name:\s*'(stratix_[a-z0-9_]+)'/g)) knownToolNames.add(m[1]);
}

// 解析一个「名字清单常量」：数组字面量（字面量 / ToolSpec 标识符 / ...展开）
// 与 `X.map((tool) => tool.name)` 两种形态都吃。**展开必须真展开** ——
// 副驾面的 60 件 = 56 件字面量 + ...MEMO_MCP_TOOL_NAMES 展开的 4 件。
function resolveNameList(constName, depth = 0) {
  if (depth > 8) return null;
  const decl = constDeclIndex.get(constName);
  if (!decl) return null;
  const { file, src } = decl;
  const body = bracketBody(src, constName);
  if (body !== null) {
    const cleaned = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    const out = [];
    for (const entry of splitTopLevel(cleaned)) {
      const lit = entry.match(/^'([^']+)'$/);
      if (lit) { out.push(lit[1]); continue; }
      const spread = entry.match(/^\.\.\.([A-Za-z_$][\w$]*)$/);
      if (spread) {
        const sub = resolveNameList(spread[1], depth + 1);
        if (sub === null) return null;
        out.push(...sub);
        continue;
      }
      const ident = entry.match(/^([A-Za-z_$][\w$]*)$/);
      if (ident) {
        const nm = (specNameByFile.get(file) || new Map()).get(ident[1]);
        if (!nm) return null;
        out.push(nm);
        continue;
      }
      return null;
    }
    return out;
  }
  // X.map((tool) => tool.name) 形态（MEMO_MCP_TOOL_NAMES 就是这一种）
  const mapM = src.match(new RegExp(`export\\s+const\\s+${constName}\\b[^=]*=\\s*([A-Za-z_$][\\w$]*)\\.map\\(`));
  if (mapM) return resolveNameList(mapM[1], depth + 1);
  return null;
}

function braceBodyAfter(src, marker) {
  const at = src.indexOf(marker);
  if (at < 0) return null;
  const start = src.indexOf('{', at + marker.length - 1);
  if (start < 0) return null;
  return braceBodyAt(src, start);
}

/** 从 `src[start]` 处的 `{` 起做括号配平，取出大括号内的文本（配不平 ⇒ null）。 */
function braceBodyAt(src, start) {
  if (start < 0 || src[start] !== '{') return null;
  let depth = 0;
  let quote = null;
  for (let i = start; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start + 1, i);
    }
  }
  return null;
}

/**
 * 解析 `/api/health` 这条路由的响应体文本。
 *
 * why 两种写法都要吃：
 *   ① 内联对象字面量 —— `res.json({ ... })`；
 *   ② 变量投影 —— `const payload = { ... }; res.json(payload)`。
 *   ② 是 health-routes.ts 现在的形态（响应体先在构造处一次成型、adapters 键再按需补挂），
 *   只认 ① 的解析会把「解析不到」当成事实不符报红（假红），顺手把真正的协议版本泄露也一起盖住。
 *
 * 返回 `{ body, extraKeys }`；解析不出来 ⇒ null（调用方按「解析不到」处理）。
 */
function resolveJsonResponseBody(src) {
  // 只认 /api/health 这条路由里的 .json( —— 别处的 .json( 不是这个响应体。
  const routeAt = src.indexOf("'/api/health'");
  const at = src.indexOf('.json(', routeAt >= 0 ? routeAt : 0);
  if (at < 0) return null;
  const argStart = at + '.json('.length;
  // 取实参：从 .json( 的右括号起做圆括号配平。
  let depth = 1;
  let quote = null;
  let argEnd = -1;
  for (let i = argStart; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === '\\') { i += 1; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') { quote = c; continue; }
    if (c === '(' || c === '{' || c === '[') depth += 1;
    else if (c === ')' || c === '}' || c === ']') {
      depth -= 1;
      if (depth === 0) { argEnd = i; break; }
    }
  }
  if (argEnd < 0) return null;
  const argRaw = src.slice(argStart, argEnd);
  const arg = argRaw.trim();
  if (arg.startsWith('{')) {
    const body = braceBodyAt(src, argStart + (argRaw.length - argRaw.trimStart().length));
    return body === null ? null : { body, extraKeys: [] };
  }
  // ② 变量投影：实参是标识符 ⇒ 找它的对象字面量声明。
  const nameM = arg.match(/^[A-Za-z_$][\w$]*$/);
  if (!nameM) return null;
  const name = nameM[0];
  const decl = src.match(new RegExp(`(?:const|let|var)\\s+${name}\\b[^=]*=\\s*\\{`));
  if (!decl) return null;
  const body = braceBodyAt(src, decl.index + decl[0].length - 1);
  if (body === null) return null;
  // 字面量之后可能再往同一个变量上挂键（payload.adapters = ...）—— 那也是响应体的一部分。
  const extraKeys = [...src.matchAll(new RegExp(`\\b${name}\\.([A-Za-z_$][\\w$]*)\\s*=`, 'g'))].map((m) => m[1]);
  return { body, extraKeys };
}

// ---- 守卫 ①：副驾面件数（展开后的有效件数） ----
const copilotNames = resolveNameList('ATLAS_COPILOT_MCP_TOOL_NAMES');
let copilotCount = null;
if (copilotNames === null) {
  fail('copilot.ts 里解析不到 ATLAS_COPILOT_MCP_TOOL_NAMES 的展开后名单');
} else {
  const distinct = new Set(copilotNames);
  if (distinct.size !== copilotNames.length) {
    fail(`副驾白名单有重名（展开后 ${copilotNames.length} 条、去重后 ${distinct.size} 条）`);
  }
  for (const name of copilotNames) {
    if (!knownToolNames.has(name)) fail(`副驾白名单里的 ${name} 在 tools/ 下找不到对应工具实现`);
  }
  copilotCount = distinct.size;
}
if (copilotCount !== null) {
  expectNumber('MCP-SPEC §2.0.3 副驾面件数', specSrc, /\| 副驾面 \| HTTP `\/mcp\/copilot` \| 副驾白名单 (\d+) 件/, copilotCount);
  expectNumber('MCP-SPEC §5.6 副驾面件数', specSrc, /\| `\/mcp\/copilot`（副驾面） \| HTTP `POST` JSON（同一台 HTTP 路由） \| 副驾白名单 (\d+) 件/, copilotCount);
}

// ---- 守卫 ①b：主面 / 副驾 / worker 三视图三行都有数、且都被钉住 ----
for (const face of [
  { label: '主面', count: registryCount },
  { label: '副驾面', count: copilotCount },
  { label: 'worker 面', count: workerCount },
]) {
  if (face.count === null || face.count === undefined) continue;
  const rows = sectionRows(docSrc, '## 1.').filter(({ cells }) => cells[0].replace(/`/g, '').trim() === face.label);
  if (rows.length === 0) {
    fail(`文档 §1 传输矩阵三视图缺「${face.label}」行`);
    continue;
  }
  const m = (rows[0].cells[2] || '').match(/(\d+)\s*件/);
  if (!m) {
    fail(`文档 §1 传输矩阵三视图「${face.label}」行没有公布件数`);
    continue;
  }
  if (Number(m[1]) !== face.count) {
    fail(`文档 §1 传输矩阵三视图「${face.label}」件数：文档=「${m[1]}」，代码=「${face.count}」`);
  }
}

// ---- 守卫 ②：package.json 的 version ↔ 文档 §1 公布值 ----
const pkgVersion = typeof pkg.version === 'string' ? pkg.version : null;
if (!pkgVersion) {
  fail('package.json 里读不到 version 字段');
} else {
  const pkgRows = sectionRows(docSrc, '## 1.').filter(({ cells }) => cells[0].includes('包版本'));
  if (pkgRows.length === 0) {
    fail('文档 §1 版本公布表缺「包版本」行');
  } else {
    const published = (pkgRows[0].cells[1] || '').replace(/`/g, '').trim();
    if (published !== pkgVersion) {
      fail(`文档 §1 包版本=「${published}」，package.json=「${pkgVersion}」`);
    }
  }
}

// ---- 守卫 ③：MCP_SERVER_VERSION ↔ 包版本（两者同值） ----
if (mcpVersion && pkgVersion && mcpVersion !== pkgVersion) {
  fail(`MCP_SERVER_VERSION=「${mcpVersion}」与 package.json 的 version=「${pkgVersion}」不同值 —— MCP server 就装在这个包里，两者必须同值（发版同 PR 同改）`);
}
{
  const serverVerRows = sectionRows(docSrc, '## 1.').filter(({ cells }) => cells[0].includes('Stratix MCP server 版本'));
  if (serverVerRows.length === 0) {
    fail('文档 §1 版本公布表缺「Stratix MCP server 版本」行');
  } else if (mcpVersion) {
    const published = (serverVerRows[0].cells[1] || '').replace(/`/g, '').trim();
    if (published !== mcpVersion) {
      fail(`文档 §1 MCP server 版本=「${published}」，server.ts=「${mcpVersion}」`);
    }
  }
}

// ---- 守卫 ④：MCP_PROTOCOL_VERSION 的暴露面口径（唯一暴露点 = initialize 回执） ----
{
  const worldSrc = read('src/stratix-gateway/mcp/tools/world.ts');
  const worldServerBody = braceBodyAfter(worldSrc, 'data.server =');
  if (worldServerBody === null) {
    fail('world.ts 里解析不到 data.server 投影（server 段三键）');
  } else {
    const keys = [...worldServerBody.matchAll(/([A-Za-z_][\w]*)\s*:/g)].map((m) => m[1]);
    if (keys.some((k) => /protocol/i.test(k))) {
      fail(`world_snapshot 的 server 段带了协议版本键（实际键：${keys.join(' / ')}）—— 协议版本的唯一暴露点是 initialize 回执`);
    }
  }
  const healthSrc = read('src/stratix-gateway/service/health-routes.ts');
  const health = resolveJsonResponseBody(healthSrc);
  if (health === null) {
    fail('health-routes.ts 里解析不到 /api/health 的响应体');
  } else {
    const healthText = `${health.body}\n${health.extraKeys.join('\n')}`;
    if (/protocol/i.test(healthText)) {
      fail('/api/health 的响应体里出现了协议版本字段 —— 协议版本的唯一暴露点是 initialize 回执');
    }
  }
  if (!/protocolVersion:\s*MCP_PROTOCOL_VERSION/.test(serverSrc)) {
    fail('server.ts 里找不到 initialize 回执的 protocolVersion: MCP_PROTOCOL_VERSION（唯一暴露点）');
  }
  const exposureRows = sectionRows(docSrc, '## 1.').filter(({ cells }) => cells[0].includes('协议版本暴露面'));
  if (exposureRows.length === 0) {
    fail('文档 §1 版本公布表缺「MCP 协议版本暴露面」行');
  } else {
    const value = exposureRows[0].cells[1] || '';
    if (!value.includes('initialize')) fail('文档 §1「协议版本暴露面」行没写清唯一暴露点是 initialize 回执');
    if (!/唯一|仅/.test(value)) fail('文档 §1「协议版本暴露面」行没有声明「唯一」这一口径');
    if (!(exposureRows[0].cells[2] || '').includes('server.ts')) fail('文档 §1「协议版本暴露面」行没有注明代码出处');
  }
  if (!specSrc.includes('协议版本暴露面')) {
    fail('MCP-SPEC.md 里没有「协议版本暴露面」口径小段');
  }
}

// ---------------------------------------------------------------------------
// 10. 映射表派生面对账（@since task_1798494506110_16 · 设计 §8 S5「门禁重写：
//    MCP-TOOL-MATRIX / compat 由映射表派生」）
//
//    本节把门禁的期望值从「手抄清单」换成「映射表 + 注册表事实」的派生产物：
//      ① 跑派生脚本（scripts/design/mcp-surface-derive.ts --json）取派生产物；
//      ② 映射表 ↔ 代码逐条核对零问题（87 件旧工具的新路径必须与代码一致）；
//      ③ 已发布面（docs/MCP-SPEC.md 的 MCP-TOOL-MATRIX 块）逐行等于派生产物；
//      ④ 本文件自己的静态解析与派生脚本**两个独立实现**必须算出同一个数。
//
//    why ④ 要交叉验：本文件的静态解析是「从源码文本数出来的」，派生脚本是「从注册表跑出来的」
//      —— 两条独立路径同数才认；一边漂了另一边没漂会当场暴露（而不是等下一个批次才发现）。
// ---------------------------------------------------------------------------
const derived = loadDerivedFacts();
if (derived !== null) {
  // ② 映射表 ↔ 代码逐条核对
  for (const problem of derived.problems ?? []) {
    fail(`映射表派生核对：${problem}`);
  }
  // ③ 已发布矩阵块逐行等于派生产物
  const derivedBlock = (derived.matrixBlock ?? '').split('\n').filter((line) => line.trim() !== '');
  const publishedBlock = (specSrc.match(/<!-- MCP-TOOL-MATRIX:START -->([\s\S]*?)<!-- MCP-TOOL-MATRIX:END -->/) ?? ['', ''])[1]
    .split('\n')
    .filter((line) => line.trim() !== '');
  if (derivedBlock.length === 0) {
    fail('派生脚本没吐出矩阵产物（matrixBlock 为空）');
  } else if (publishedBlock.join('\n') !== derivedBlock.join('\n')) {
    fail(
      `MCP-TOOL-MATRIX 矩阵块与派生产物不一致：已发布 ${publishedBlock.length} 行 / 派生 ${derivedBlock.length} 行` +
        '（重跑 npx tsx scripts/design/mcp-surface-derive.ts --write 回填）',
    );
  }
  // ④ 两条独立实现交叉验
  if (registryCount !== null && registryCount !== derived.mainFace) {
    fail(`主面件数：静态解析=${registryCount}，派生=${derived.mainFace}（两条独立实现不同数）`);
  }
  if (copilotCount !== null && copilotCount !== derived.copilotFace) {
    fail(`副驾面件数：静态解析=${copilotCount}，派生=${derived.copilotFace}（两条独立实现不同数）`);
  }
  if (workerCount !== null && workerCount !== derived.workerFace) {
    fail(`worker 面件数：静态解析=${workerCount}，派生=${derived.workerFace}（两条独立实现不同数）`);
  }
  // 旧 87 件对账用例的件数口径
  if (derived.cases?.length !== 87) {
    fail(`旧工具对账用例件数=${derived.cases?.length}，应为 87（映射表行数）`);
  }
  if (derived.legacyTools !== 87) {
    fail(`派生事实里的旧工具件数=${derived.legacyTools}，应为 87`);
  }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------
for (const w of warns) console.log(`WARN: ${w}`);
if (problems.length > 0) {
  for (const p of problems) console.error(`PROBLEM: ${p}`);
  console.error(`\ncompat-matrix-check：${problems.length} 处不一致（文档与代码必须逐字一致）。`);
  process.exit(1);
}
console.log(
  `compat-matrix-check：OK —— 内置 ${Object.keys(declarations).length} 家声明 ↔ 文档 §3 逐字段一致；` +
  `aider 附录字段一致；全部仓内路径引用存在；版本公布段与 server.ts 一致；` +
  `MCP 协议版本 ${mcpProtocolVersion} / 工具件数 ${registryCount} / worker 白名单 ${workerCount} 件 ` +
  `↔ docs/MCP-SPEC.md 公布一致；` +
  `四道公布面守卫：副驾面 ${copilotCount} 件（展开后）↔ MCP-SPEC §2.0.3/§5.6 与本文 §1 三视图、` +
  `包版本 ${pkgVersion} ↔ 本文 §1、MCP_SERVER_VERSION ${mcpVersion} ↔ 包版本、协议版本暴露面 = initialize 回执。` +
  (derived !== null
    ? `映射表派生面对账：旧 87 件 ↔ 代码逐条核对零问题、MCP-TOOL-MATRIX 矩阵块 = 派生产物、` +
      `静态解析与派生脚本两条独立实现同数（主面 ${derived.mainFace} / 副驾面 ${derived.copilotFace} / worker 面 ${derived.workerFace}）。`
    : '（映射表派生面对账：派生脚本跑不起来 ⇒ 已判红）')
);
