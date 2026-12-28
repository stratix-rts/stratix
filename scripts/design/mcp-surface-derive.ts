#!/usr/bin/env node
/**
 * 文件职责：**MCP 工具面派生脚本** —— 把「映射表（唯一事实源）+ 注册表事实」派生成
 *   ① MCP-TOOL-MATRIX 矩阵产物；② 旧 87 件的对账用例；③ 对外公布的件数口径。
 *   （@since task_1798494506110_16 · docs/design/mcp-surface-final-spec.md §8 S5
 *     「门禁重写：MCP-TOOL-MATRIX / compat 由映射表派生」）
 *
 * 干什么：
 *   --write  回填已发布面（docs/MCP-SPEC.md 的矩阵块 + 件数、docs/agent-compat-matrix.md 的三视图件数）
 *            并落派生产物到 reports/mcp-surface/；
 *   --check  只核对不改文件：已发布面与派生产物有任何差异 ⇒ 打印问题清单并**非零退出**；
 *   --json   把派生事实吐成 JSON（供 scripts/design/compat-matrix-check.mjs 消费）。
 *
 * 纪律：
 *   1. **不手抄任何数字** —— 件数、矩阵行、映射结论全部现算（手抄 = 两份漂移，本单消灭的就是它）；
 *   2. 数字锚点（哪一段文案里的哪个数字代表什么）与 compat-matrix-check.mjs 用同一套正则 ——
 *      回填与核对走同一处定义，check 与 write 天然对称；
 *   3. 只读不改业务代码 —— 本脚本不碰 src 下的实现，只读注册表事实。
 *
 * 用法（仓库根目录）：
 *   npx tsx scripts/design/mcp-surface-derive.ts --check   # 门禁（差异 ⇒ 退出码 1）
 *   npx tsx scripts/design/mcp-surface-derive.ts --write   # 回填已发布面 + 落派生产物
 *   npx tsx scripts/design/mcp-surface-derive.ts --json    # 派生事实（JSON）
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ATLAS_COPILOT_MCP_TOOL_NAMES } from '../../src/stratix-gateway/mcp/copilot';
import { DEFAULT_MCP_TOOLS } from '../../src/stratix-gateway/mcp/server';
import {
  deriveMatrixRows,
  derivePublishedCounts,
  deriveReconciliationCases,
  renderMatrixBlock,
  verifyDomainSurface,
  verifyLegacySurface,
  verifyMappingAgainstCode,
  type MatrixRow,
  type ReconciliationCase,
} from '../../src/stratix-gateway/mcp/surface-derivation';
import { EXECUTOR_ONBOARD_MCP_TOOLS } from '../../src/stratix-gateway/mcp/tools/executor-verify';
import { PIPELINE_MCP_TOOLS } from '../../src/stratix-gateway/mcp/tools/pipeline';
import { WORKER_MCP_TOOL_NAMES } from '../../src/stratix-gateway/mcp/worker';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel: string): string => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const write = (rel: string, content: string): void => {
  const abs = path.join(REPO_ROOT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

const SPEC = 'docs/MCP-SPEC.md';
const COMPAT_DOC = 'docs/agent-compat-matrix.md';
const MATRIX_START = '<!-- MCP-TOOL-MATRIX:START -->';
const MATRIX_END = '<!-- MCP-TOOL-MATRIX:END -->';

/* ────────────────────────── 派生事实 ────────────────────────── */

const tools = DEFAULT_MCP_TOOLS;
const matrixRows: MatrixRow[] = deriveMatrixRows(tools);
const cases: ReconciliationCase[] = deriveReconciliationCases(tools, {
  copilotNames: ATLAS_COPILOT_MCP_TOOL_NAMES,
});
const counts = derivePublishedCounts(tools, {
  copilotNames: ATLAS_COPILOT_MCP_TOOL_NAMES,
  workerNames: WORKER_MCP_TOOL_NAMES,
});
/** /mcp 端点的实际 tools/list 件数（组合根另挂管线三件 + 执行体上架两件）。 */
const composedMainFace = tools.length + PIPELINE_MCP_TOOLS.length + EXECUTOR_ONBOARD_MCP_TOOLS.length;

/* ────────────────────────── 数字锚点（回填与核对共用） ────────────────────────── */

interface NumberAnchor {
  readonly label: string;
  readonly file: string;
  /** 捕获组 1 = 上下文前缀，捕获组 2 = 数字，捕获组 3 = 上下文后缀。 */
  readonly pattern: RegExp;
  readonly value: number;
}

const ANCHORS: readonly NumberAnchor[] = [
  { label: 'MCP-SPEC §2.0 注册工具矩阵件数', file: SPEC, pattern: /(注册工具矩阵（)(\d+)( 件）)/, value: counts.mainFace },
  { label: 'MCP-SPEC §2.0.2 工具实现份数', file: SPEC, pattern: /(不落在 )(\d+)( 份工具实现里)/, value: counts.mainFace },
  { label: 'MCP-SPEC §2.0.2 compact 投影口径份数', file: SPEC, pattern: /(—— )(\d+)( 份口径必然漂移)/, value: counts.mainFace },
  { label: 'MCP-SPEC §2.0.3 worker 面件数', file: SPEC, pattern: /(\| worker 面 \| stdio（\x60src\/stratix-gateway\/mcp\/bin\/stratix-mcp\.ts\x60） \| )(\d+)( 件 worker 协议工具)/, value: counts.workerFace },
  { label: 'MCP-SPEC §2.0.3 副驾面件数', file: SPEC, pattern: /(\| 副驾面 \| HTTP \x60\/mcp\/copilot\x60 \| 副驾白名单 )(\d+)( 件)/, value: counts.copilotFace },
  { label: 'MCP-SPEC §2.0.3 主面件数', file: SPEC, pattern: /(\| 主面 \| HTTP \x60\/mcp\x60 \| 全量（\x60DEFAULT_MCP_TOOLS\x60，)(\d+)( 件）)/, value: counts.mainFace },
  { label: 'MCP-SPEC §2.0.3 /mcp 端点实际件数', file: SPEC, pattern: /(\x60\/mcp\x60 的 tools\/list 实际 )(\d+)( 件)/, value: composedMainFace },
  { label: 'MCP-SPEC §2.1 server 段示例 tool_count', file: SPEC, pattern: /("tool_count": )(\d+)()/, value: counts.mainFace },
  { label: 'MCP-SPEC §5.6 tool_count 公布值', file: SPEC, pattern: /(\x60tool_count\x60 —— 注册表件数（= \x60tools\/list\x60 会列出的件数，当前 )(\d+)()/, value: counts.mainFace },
  { label: 'MCP-SPEC §5.6 主面工具件数', file: SPEC, pattern: /(\| \x60\/mcp\x60（主面） \| HTTP \x60POST\x60 JSON（Streamable HTTP；GET 回 405） \| 全套 )(\d+)( 件 \|)/, value: counts.mainFace },
  { label: 'MCP-SPEC §5.6 副驾面件数', file: SPEC, pattern: /(\| \x60\/mcp\/copilot\x60（副驾面） \| HTTP \x60POST\x60 JSON（同一台 HTTP 路由） \| 副驾白名单 )(\d+)( 件)/, value: counts.copilotFace },
  { label: 'MCP-SPEC §5.6 worker 白名单件数', file: SPEC, pattern: /(\| \x60stratix-mcp --transport stdio\x60（worker 面） \| stdio \| worker 白名单 )(\d+)( 件 \|)/, value: counts.workerFace },
  { label: 'MCP-SPEC §5.6 验收面 tool_count', file: SPEC, pattern: /(tool_count 恒等注册表件数（)(\d+)(）)/, value: counts.mainFace },
];

/** 核对某个文件里某个锚点的数字；返回实际读到的数字（读不到 ⇒ null）。 */
function readAnchor(text: string, anchor: NumberAnchor): number | null {
  const match = text.match(anchor.pattern);
  if (!match) return null;
  return Number(match[2]);
}

/** 把某个文件里某个锚点的数字改成期望值（全部出现处一起改）。 */
function rewriteAnchor(text: string, anchor: NumberAnchor): string {
  return text.replace(
    anchor.pattern,
    (_full: string, pre: string, num: string, post: string) => `${pre}${anchor.value}${post}`,
  );
}

/* ────────────────────────── 派生产物（reports/） ────────────────────────── */

function renderMatrixArtifact(): string {
  const lines: string[] = [];
  lines.push('# MCP 工具面派生产物（由 scripts/design/mcp-surface-derive.ts 生成 —— 不要手改）');
  lines.push('');
  lines.push('> 生成时刻：' + new Date().toISOString() + '；事实源 = src/stratix-gateway/mcp/legacy-tool-mapping.ts（映射表）+ DEFAULT_MCP_TOOLS（注册表）。');
  lines.push('> 门禁：npx tsx scripts/design/mcp-surface-derive.ts --check（本文件与已发布面有差异即红）。');
  lines.push('');
  lines.push('## 件数口径');
  lines.push('');
  lines.push('| 口径 | 件数 |');
  lines.push('|---|---:|');
  lines.push('| 主面注册表（DEFAULT_MCP_TOOLS） | ' + counts.mainFace + ' |');
  lines.push('| /mcp 端点实际 tools/list（主面 + 管线三件 + 执行体上架两件） | ' + composedMainFace + ' |');
  lines.push('| 副驾面（ATLAS_COPILOT_MCP_TOOL_NAMES） | ' + counts.copilotFace + ' |');
  lines.push('| worker 面（WORKER_MCP_TOOL_NAMES） | ' + counts.workerFace + ' |');
  lines.push('| 18 域工具 | ' + counts.domainTools + ' |');
  lines.push('| 旧工具（映射表行数） | ' + counts.legacyTools + ' |');
  lines.push('');
  lines.push('## MCP-TOOL-MATRIX（派生）');
  lines.push('');
  lines.push(renderMatrixBlock(matrixRows));
  lines.push('');
  return lines.join('\n') + '\n';
}

function renderReconciliationArtifact(): string {
  const lines: string[] = [];
  lines.push('# 旧 87 工具 → 新路径 对账台账（由 scripts/design/mcp-surface-derive.ts 生成 —— 不要手改）');
  lines.push('');
  lines.push('> 生成时刻：' + new Date().toISOString() + '；件数：' + cases.length + '（映射表行数）。');
  lines.push('> 四类处置对应设计 §5：域工具 action / CLI 自举层 / world 侧 / 内部结算面。');
  lines.push('');
  lines.push('| # | 旧工具 | 处置 | 新路径 | 暴露面 | 参数面 | 处置依据 |');
  lines.push('|---:|---|---|---|---|---|---|');
  cases.forEach((item, index) => {
    const param =
      item.disposition === 'domain_action'
        ? item.missingInDomain.length === 0 && item.incompatibleParams.length === 0
          ? '等价'
          : '不等价（缺 ' + item.missingInDomain.join('/') + '；不兼容 ' + item.incompatibleParams.join('/') + '）'
        : '旧面自持';
    lines.push(
      '| ' + (index + 1) + ' | ' + item.legacy + ' | ' + item.disposition + ' | ' + item.newPath +
        ' | ' + item.exposure + ' | ' + param + ' | ' + item.note + ' |',
    );
  });
  lines.push('');
  return lines.join('\n') + '\n';
}

/* ────────────────────────── 已发布面：回填与核对 ────────────────────────── */

interface CheckResult {
  readonly problems: readonly string[];
  readonly wrote: readonly string[];
}

function checkPublishedSurfaces(writeMode: boolean): CheckResult {
  const problems: string[] = [];
  const wrote: string[] = [];

  // ① 矩阵块（MCP-SPEC.md 的标记之间）
  const specText = read(SPEC);
  const startAt = specText.indexOf(MATRIX_START);
  const endAt = specText.indexOf(MATRIX_END);
  const derivedBlock = renderMatrixBlock(matrixRows);
  if (startAt < 0 || endAt < 0 || endAt < startAt) {
    problems.push(SPEC + '：找不到 MCP-TOOL-MATRIX 矩阵块标记');
  } else {
    const current = specText
      .slice(startAt + MATRIX_START.length, endAt)
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const expected = derivedBlock.split('\n').map((line) => line.trim()).filter((line) => line !== '');
    if (current.join('\n') !== expected.join('\n')) {
      if (writeMode) {
        const next =
          specText.slice(0, startAt + MATRIX_START.length) +
          '\n' + derivedBlock + '\n' +
          specText.slice(endAt);
        write(SPEC, next);
        wrote.push(SPEC + '（矩阵块回填）');
      } else {
        problems.push(SPEC + '：MCP-TOOL-MATRIX 矩阵块与派生结果不一致（重跑 --write 回填）');
      }
    }
  }

  // ② 数字锚点
  for (const anchor of ANCHORS) {
    const text = read(anchor.file);
    const actual = readAnchor(text, anchor);
    if (actual === null) {
      problems.push(anchor.file + '：找不到「' + anchor.label + '」的数字锚点（文案结构变了？）');
      continue;
    }
    if (actual !== anchor.value) {
      if (writeMode) {
        write(anchor.file, rewriteAnchor(text, anchor));
        wrote.push(anchor.file + '（' + anchor.label + '：' + actual + ' → ' + anchor.value + '）');
      } else {
        problems.push(anchor.file + '：' + anchor.label + ' 文档=「' + actual + '」，派生=「' + anchor.value + '」');
      }
    }
  }

  // ③ agent-compat-matrix.md §1 传输矩阵三视图的件数
  {
    const text = read(COMPAT_DOC);
    const faceValue: Record<string, number> = {
      '主面': counts.mainFace,
      '副驾面': counts.copilotFace,
      'worker 面': counts.workerFace,
    };
    let changed = false;
    const next = text
      .split('\n')
      .map((line) => {
        if (!line.startsWith('|')) return line;
        const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
        if (cells.length < 3) return line;
        const face = cells[0].replace(/\x60/g, '');
        const expected = faceValue[face];
        if (expected === undefined) return line;
        if (!/(\d+)\s*件/.test(cells[2])) return line;
        const updated = cells[2].replace(/(\d+)\s*件/, expected + ' 件');
        if (updated === cells[2]) return line;
        changed = true;
        const nextCells = [...cells];
        nextCells[2] = updated;
        return '|' + nextCells.map((cell) => ' ' + cell + ' ').join('|') + '|';
      })
      .join('\n');
    if (changed) {
      if (writeMode) {
        write(COMPAT_DOC, next);
        wrote.push(COMPAT_DOC + '（§1 三视图件数回填）');
      } else {
        problems.push(COMPAT_DOC + '：§1 传输矩阵三视图的件数与派生值不一致（重跑 --write 回填）');
      }
    }
  }

  return { problems, wrote };
}

/* ────────────────────────── 主流程 ────────────────────────── */

const args = process.argv.slice(2);
const jsonMode = args.includes('--json');
const writeMode = args.includes('--write');
const checkMode = args.includes('--check') || (!jsonMode && !writeMode);

const verification = verifyMappingAgainstCode(tools, { copilotNames: ATLAS_COPILOT_MCP_TOOL_NAMES });
const domainProblems = verifyDomainSurface(tools);
const legacyProblems = verifyLegacySurface(tools, ATLAS_COPILOT_MCP_TOOL_NAMES);

if (jsonMode) {
  process.stdout.write(
    JSON.stringify(
      {
        mainFace: counts.mainFace,
        composedMainFace,
        copilotFace: counts.copilotFace,
        workerFace: counts.workerFace,
        domainTools: counts.domainTools,
        legacyTools: counts.legacyTools,
        matrixRows: matrixRows.map((row) => ({
          index: row.index,
          name: row.name,
          domain: row.domain,
          verb: row.verb,
          order: row.order,
          readOnly: row.readOnly,
        })),
        matrixBlock: renderMatrixBlock(matrixRows),
        cases: cases.map((item) => ({
          legacy: item.legacy,
          disposition: item.disposition,
          newPath: item.newPath,
          domainTool: item.domainTool,
          action: item.action,
          via: item.via,
          exposure: item.exposure,
          missingInDomain: item.missingInDomain,
          incompatibleParams: item.incompatibleParams,
        })),
        dispositionCounts: verification.dispositionCounts,
        problems: [...verification.problems, ...domainProblems, ...legacyProblems],
      },
      null,
      2,
    ) + '\n',
  );
  process.exit(0);
}

const problems: string[] = [];
const wrote: string[] = [];

if (checkMode || writeMode) {
  const surface = checkPublishedSurfaces(writeMode);
  problems.push(...surface.problems);
  wrote.push(...surface.wrote);
}

problems.push(...verification.problems);
problems.push(...domainProblems);
problems.push(...legacyProblems);

if (writeMode) {
  write('reports/mcp-surface/mcp-tool-matrix.md', renderMatrixArtifact());
  write('reports/mcp-surface/legacy-tool-reconciliation.md', renderReconciliationArtifact());
  wrote.push('reports/mcp-surface/mcp-tool-matrix.md（矩阵产物）');
  wrote.push('reports/mcp-surface/legacy-tool-reconciliation.md（对账台账）');
}

for (const item of wrote) console.log('WROTE: ' + item);

if (problems.length > 0) {
  for (const problem of problems) console.error('PROBLEM: ' + problem);
  console.error('\nmcp-surface-derive：' + problems.length + ' 处不一致（已发布面与派生产物必须逐字一致）。');
  process.exit(1);
}

console.log(
  'mcp-surface-derive：OK —— 映射表 ' + counts.legacyTools + ' 行（domain_action ' + verification.dispositionCounts.domain_action +
    ' / worker_cli ' + verification.dispositionCounts.worker_cli + ' / world_side ' + verification.dispositionCounts.world_side +
    ' / rest_internal ' + verification.dispositionCounts.rest_internal + '）↔ 代码逐条核对一致；矩阵产物 ' + matrixRows.length +
    ' 行；件数口径：主面 ' + counts.mainFace + ' / /mcp 实际 ' + composedMainFace + ' / 副驾面 ' + counts.copilotFace +
    ' / worker 面 ' + counts.workerFace + ' / 域工具 ' + counts.domainTools + '。',
);
