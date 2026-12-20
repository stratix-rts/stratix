/**
 * 合同↔验收一致性预检 —— **三实证例回归演示**（纯判定层 + git 背书仓视图）。
 *
 * 跑法（仓根）：
 *   env PATH="$(mise where node@23.11.1)/bin:$PATH" npx tsx \
 *     reports/ops/contract-acceptance-precheck/demo-precheck.ts
 *
 * 数据来源：contracts.json（三条实证的**真实合同面**，逐字取自
 *   /home/hotjp/Work/stratix-autopilot-data/task-artifacts/<taskId>/delivery.json
 *   的 writeScope.allowedPaths / writeScope.forbiddenPaths / verificationCommands，
 *   以及 G2 交付审计当时的**真实越界清单** writeScope.violations）。
 *
 * 仓视图：git 背书，**钉在该任务派单时的 baseCommit**（历史仓状态）——
 *   生产受理路径用的是**当前工作树**（task.ts 的 createContractAcceptanceRepoView），
 *   本脚本多一个 rev 参数只为把三条实证复现到它们各自的历史仓状态。
 *
 * 输出：每条实证的 ① 预检差集 ② 红线冲突 ③ 补合同建议 ④ 警告文案原文
 *   ⑤ 与真实越界清单的**逐条比对**（命中 / 漏报 / 多报）。
 */

import { execFileSync } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

import {
  findContractAcceptanceGaps,
  formatContractAcceptanceWarning,
  type ContractAcceptanceRepoView,
} from '../../../src/stratix-gateway/mcp/tools/contract-consistency';
import { isPathPrefix } from '../../../src/stratix-gateway/mcp/tools/deliverable-intent';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../..');

interface Case {
  taskId: string;
  label: string;
  mission: string;
  rev: string;
  revNote: string;
  status: string;
  failureCode: string;
  allowedPaths: string[];
  forbiddenPaths: string[];
  verificationCommands: string[];
  realViolations: string[];
  requirementTexts: string[];
  specNamedPaths: string[];
  provenance: Record<string, string>;
}

/** git 背书的仓视图（钉在某个 rev 上）。 */
function createGitRepoView(repoRoot: string, rev: string): ContractAcceptanceRepoView {
  const git = (args: string[]): { code: number; stdout: string } => {
    try {
      const stdout = execFileSync('git', args, {
        cwd: repoRoot,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      return { code: 0, stdout };
    } catch (error) {
      const code = (error as { status?: number }).status;
      return { code: typeof code === 'number' ? code : 1, stdout: '' };
    }
  };
  const files = git(['ls-tree', '-r', '--name-only', rev]).stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const cache = new Map<string, readonly string[]>();
  return {
    files,
    grep(literals: readonly string[]): readonly string[] {
      if (literals.length === 0) return [];
      const key = [...literals].sort().join('\u0000');
      const cached = cache.get(key);
      if (cached) return cached;
      const args = ['grep', '-l', '-F'];
      for (const literal of literals) args.push('-e', literal);
      args.push(rev, '--');
      const result = git(args);
      // git grep 退出码：0 = 有命中；1 = 无命中；≥2 = 判不了（⇒ 当空清单）。
      const hits = result.code <= 1
        ? result.stdout
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          .map((line) => line.replace(`${rev}:`, ''))
        : [];
      cache.set(key, hits);
      return hits;
    },
    read(relativePath: string): string | null {
      const result = git(['show', `${rev}:${relativePath}`]);
      return result.code === 0 ? result.stdout : null;
    },
  };
}

const contracts = JSON.parse(
  execFileSync('cat', [path.join(HERE, 'contracts.json')], { encoding: 'utf8' }),
) as { cases: Case[] };

const line = (char = '─'): string => char.repeat(78);

for (const testCase of contracts.cases) {
  console.log('');
  console.log(line('═'));
  console.log(`${testCase.label}`);
  console.log(`  task=${testCase.taskId}  mission=${testCase.mission}`);
  console.log(`  仓视图 rev=${testCase.rev.slice(0, 8)}（${testCase.revNote}）`);
  console.log(`  历史结局：status=${testCase.status}  failureCode=${testCase.failureCode}`);
  console.log(line('═'));

  const repo = createGitRepoView(REPO_ROOT, testCase.rev);
  console.log(`  仓视图规模：${repo.files.length} 个被跟踪文件`);

  const gap = findContractAcceptanceGaps({
    verificationCommands: testCase.verificationCommands,
    requirementTexts: testCase.requirementTexts,
    repo,
    allowedPaths: testCase.allowedPaths,
    forbiddenPaths: testCase.forbiddenPaths,
  });
  const predicted = gap.uncovered.map((point) => point.path);

  console.log('');
  console.log('  ── ① 预检差集（uncovered）───────────────────────────────');
  if (gap.uncovered.length === 0) console.log('    （空 ⇒ 零新键零告警）');
  for (const point of gap.uncovered) {
    console.log(`    · ${point.path}`);
    console.log(`        成因=${point.kind}  证据=${point.evidence.replace(/\s+/g, ' ').slice(0, 110)}`);
  }

  console.log('');
  console.log('  ── ② 红线冲突（forbidden_conflicts）──────────────────────');
  if (gap.forbiddenConflicts.length === 0) console.log('    （空）');
  for (const point of gap.forbiddenConflicts) {
    console.log(`    · ${point.path}  ⇒ 合同自相矛盾；**永不放宽**，不进建议清单`);
  }

  console.log('');
  console.log('  ── ③ 补合同建议（suggested_allowed_paths）──────────────────');
  if (gap.suggestedAllowedPaths.length === 0) console.log('    （空）');
  for (const entry of gap.suggestedAllowedPaths) console.log(`    · ${entry}`);

  console.log('');
  console.log('  ── ④ 警告文案原文（回执 contract_acceptance_consistency.warning）──');
  if (gap.uncovered.length === 0) {
    console.log('    （零差集 ⇒ 不产告警，回执**连键都不带**）');
  } else {
    for (const text of formatContractAcceptanceWarning(gap).split('\n')) console.log(`    ${text}`);
  }

  console.log('');
  console.log('  ── ⑤ SPEC 点名路径的覆盖裁决 ─────────────────────────────');
  for (const named of testCase.specNamedPaths) {
    const coveredBy = testCase.allowedPaths.find((allowed) => isPathPrefix(allowed, named));
    const hitBy = predicted.find((entry) => isPathPrefix(entry, named));
    const forbiddenBy = testCase.forbiddenPaths.find((forbidden) => isPathPrefix(forbidden, named));
    const verdict = forbiddenBy
      ? `落在 forbiddenPaths「${forbiddenBy}」内 ⇒ 合同自相矛盾（红线不放宽）`
      : coveredBy
        ? `已被 allowedPaths「${coveredBy}」覆盖 ⇒ 已在合同内，**不需要**补（不报、不建议）`
        : hitBy
          ? `未被覆盖，已被预检点名（建议清单命中）`
          : '未被覆盖，但预检未点名（漏报）';
    console.log(`    · ${named}`);
    console.log(`        ${verdict}`);
  }

  console.log('');
  console.log('  ── ⑥ 与 G2 真实越界清单的逐条比对 ────────────────────────');
  const hits: string[] = [];
  const misses: string[] = [];
  for (const violation of testCase.realViolations) {
    const covered = predicted.some((entry) => isPathPrefix(entry, violation));
    (covered ? hits : misses).push(violation);
  }
  const extras = predicted.filter(
    (entry) => !testCase.realViolations.some((violation) => isPathPrefix(entry, violation)),
  );
  console.log(`    真实越界 ${testCase.realViolations.length} 条 —— 预检命中 ${hits.length} / 漏报 ${misses.length}`);
  for (const hit of hits) console.log(`      ✓ 命中：${hit}`);
  for (const miss of misses) console.log(`      ✗ 漏报：${miss}`);
  if (extras.length > 0) {
    console.log(`    多报（预检更保守，实际未越界）：${extras.length} 条`);
    for (const extra of extras) console.log(`      · ${extra}`);
  } else {
    console.log('    多报：0 条');
  }
}

console.log('');
console.log(line('═'));
console.log('差集为空 ⇒ 零新键零告警（对照用例）');
console.log(line('═'));
const cleanRepo = createGitRepoView(REPO_ROOT, 'HEAD');
const cleanGap = findContractAcceptanceGaps({
  verificationCommands: ['npx tsc -p tsconfig.build-backend.json --noEmit'],
  requirementTexts: ['只动 src/app/services/agent-detector.ts 及其测试。'],
  repo: cleanRepo,
  allowedPaths: ['src/app/services', 'src/app/__tests__'],
  forbiddenPaths: ['src/core'],
});
console.log(`  uncovered=${cleanGap.uncovered.length}  suggested=${cleanGap.suggestedAllowedPaths.length}  forbidden=${cleanGap.forbiddenConflicts.length}`);
console.log(`  ⇒ 零差集：回执不带 contract_acceptance_consistency 键（形状与旧版逐字不变）`);
console.log('');
