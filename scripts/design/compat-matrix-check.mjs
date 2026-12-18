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
 *
 * 禁止事项：
 *   1. 不 spawn 任何外部二进制、不跑 git —— 纯读文件 + 文本对照；
 *   2. 不修改任何文件；
 *   3. WARN 不影响退出码（已知事实记录在案），PROBLEM 一律非零退出。
 *
 * 用法：node scripts/design/compat-matrix-check.mjs   （退出 0 = 文档与代码一致）
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const problems = [];
const warns = [];
const read = (rel) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const fail = (msg) => problems.push(msg);

// ---------------------------------------------------------------------------
// 1. capability.ts 的 fixture 目录常量（声明里 evidence 的拼接前缀，跟着源码走）
// ---------------------------------------------------------------------------
const capSrc = read('src/app/services/cli-transport/adapters/capability.ts');
function dirConst(name) {
  const m = capSrc.match(new RegExp(`export const ${name} = '([^']+)'`));
  if (!m) fail(`capability.ts 里找不到目录常量 ${name}`);
  return m ? m[1] : '';
}
const FIXTURE_DIRS = {
  compatFixture: dirConst('COMPAT_FIXTURE_DIR'),
  legacyFixture: dirConst('LEGACY_FIXTURE_DIR'),
  dshFixture: dirConst('DSH_FIXTURE_DIR'),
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
  return [...m[1].matchAll(/(compatFixture|legacyFixture|dshFixture)\('([^']+)'\)|'([^']+)'/g)]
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
// ---------------------------------------------------------------------------
for (const m of docSrc.matchAll(/`((?:src|reports|scripts|docs)\/[^`]+)`/g)) {
  const p = m[1].replace(/[#\s].*$/, '');
  if (!p) continue;
  if (!fs.existsSync(path.join(REPO_ROOT, p))) {
    fail(`文档引用的仓内路径不存在：${p}`);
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
  `aider 附录字段一致；全部仓内路径引用存在；版本公布段与 server.ts 一致。`
);
