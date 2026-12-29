/**
 * 文件职责：**验收命令词形提示**（`git status --porcelain` / `-s` / `--short`，@since task_1798567595020_35）
 *   的契约测试 —— MCP 侧 `detectVerificationCommandLints` + 合同↔验收一致性预检里的警告级段
 *   + 与 scripts/stratix-dispatch.py 的**跨语言逐字同源**守卫。
 *
 * 事故形态（task_1798565207495_26 · 2026-12-30）：验收命令
 *   `test -n "$(git status --porcelain docs/ reports/)"` 只看**未提交**改动；交付要求 worker 先 commit、
 *   G2 在提交之后跑 ⇒ 输出恒空 ⇒ verification_failed 假红 ⇒ 好交付被 merge 窄门拒、被迫整轮 R2 重交付。
 *
 * 钉住四件事：
 *   1. 判据：真机词形（引号内命令替换 / 裸命令替换 / 全局选项 / -s / -sb / --porcelain=v2 / 反引号 /
 *      第二段）命中；字面量（echo "…"）、无 porcelain 旗标、`--show-stash`、非 git status 命令不命中；
 *   2. 警告级：lint 命中**不进差集**（uncovered / forbiddenConflicts / suggestedAllowedPaths 不受污染），
 *      文案段命中才渲染、零命中不渲染（零回归）；
 *   3. 跨语言同源：同一组向量喂给 Python 侧 `find_git_status_porcelain_commands` 与 TS 侧
 *      `detectVerificationCommandLints`，命中命令清单逐字相等；
 *   4. 成因文案同源：TS 的 GIT_STATUS_PORCELAIN_NOTE 与 Python 的 _GIT_STATUS_PORCELAIN_NOTE 逐字相等
 *      （从两份源文件里把那一段抠出来比 —— 抄一份当期望值等于用断言验证断言）。
 *
 * 跑法：npx jest src/stratix-gateway/mcp/tools/__tests__/contract-consistency-verification-lint.test.ts
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';

import {
  detectVerificationCommandLints,
  findContractAcceptanceGaps,
  formatContractAcceptanceWarning,
} from '../contract-consistency';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const DISPATCH_SCRIPT = path.join(REPO_ROOT, 'scripts', 'stratix-dispatch.py');
const CONTRACT_CONSISTENCY_SOURCE = path.join(REPO_ROOT, 'src', 'stratix-gateway', 'mcp', 'tools', 'contract-consistency.ts');

/** 真机事故命令（task_1798565207495_26）原样。 */
const DEAD_TASK_COMMAND = 'test -n "$(git status --porcelain docs/ reports/)"';

/** 两侧共通的判定向量：命令 → 是否命中。 */
const VECTORS: ReadonlyArray<readonly [string, boolean]> = [
  [DEAD_TASK_COMMAND, true],
  ['$(git status --porcelain docs/ reports/) | wc -l', true],
  ['git -C "$REPO" status --porcelain', true],
  ['git --no-optional-locks status -s', true],
  ['git status --short', true],
  ['git status -sb', true],
  ['git status --porcelain=v2 -b', true],
  ['npx jest src/a && git status --porcelain | wc -l', true],
  ['test -n "`git status --porcelain`"', true],
  ['echo "git status --porcelain"', false],
  ['git status', false],
  ['git log --oneline', false],
  ['git diff --name-only abc..HEAD', false],
  ['npm run typecheck', false],
  ['git status --show-stash', false],
];

function makeRepoView(files: Record<string, string>) {
  return {
    files: Object.keys(files),
    grep: (literals: readonly string[]) => Object.keys(files).filter((file) => literals.some((lit) => files[file].includes(lit))),
    read: (file: string) => files[file] ?? null,
  };
}

describe('判据：git status 的 porcelain 家族词形（detectVerificationCommandLints）', () => {
  it.each(VECTORS)('「$command」 ⇒ $expected', (command, expected) => {
    expect(detectVerificationCommandLints([command])).toEqual(
      expected ? [{ kind: 'git_status_porcelain', command }] : [],
    );
  });

  it('整条命令按序去重命中；空链 ⇒ []', () => {
    expect(detectVerificationCommandLints(['npm test', DEAD_TASK_COMMAND, DEAD_TASK_COMMAND, 'git status -s'])).toEqual([
      { kind: 'git_status_porcelain', command: DEAD_TASK_COMMAND },
      { kind: 'git_status_porcelain', command: 'git status -s' },
    ]);
    expect(detectVerificationCommandLints([])).toEqual([]);
  });
});

describe('警告级：进 gap、进文案，但不进差集', () => {
  const buildGap = (verificationCommands: readonly string[]) =>
    findContractAcceptanceGaps({
      verificationCommands,
      requirementTexts: ['只动 docs/MCP-SPEC.md。'],
      repo: makeRepoView({ 'docs/MCP-SPEC.md': '# spec\n' }),
      allowedPaths: ['docs'],
      forbiddenPaths: ['src/core'],
    });

  it('lint 命中 ⇒ gap.verificationLints 带出命令原文；差集 / 红线 / 补合同建议零污染', () => {
    const gap = buildGap([DEAD_TASK_COMMAND]);
    expect(gap.verificationLints).toEqual([{ kind: 'git_status_porcelain', command: DEAD_TASK_COMMAND }]);
    expect(gap.uncovered).toEqual([]);
    expect(gap.forbiddenConflicts).toEqual([]);
    expect(gap.suggestedAllowedPaths).toEqual([]);
  });

  it('文案段：命中才渲染，点名词形 / 成因 / 事故出处 / 改法，并声明警告放行', () => {
    const text = formatContractAcceptanceWarning(buildGap([DEAD_TASK_COMMAND]));
    expect(text).toContain('验收命令词形提示（**不进差集**，共 1 条）');
    expect(text).toContain('git status --porcelain');
    expect(text).toContain('只看未提交改动');
    expect(text).toContain('非空断言恒红（假红）、空断言恒真（验收失效）');
    expect(text).toContain('task_1798565207495_26');
    expect(text).toContain('git diff --name-only <base>..HEAD');
    expect(text).toContain(`命令「${DEAD_TASK_COMMAND}」`);
  });

  it('零命中 ⇒ 字段为空、文案无该段（无该词形的既有预检输出一字不变）', () => {
    const gap = buildGap(['npm run -s typecheck', 'npx jest src/a']);
    expect(gap.verificationLints).toEqual([]);
    expect(formatContractAcceptanceWarning(gap)).not.toContain('验收命令词形提示');
  });
});

describe('跨语言逐字同源（MCP 层 ↔ 脚本层）', () => {
  it('同一组向量：Python find_git_status_porcelain_commands 与 TS detectVerificationCommandLints 命中清单相等', () => {
    const harness = [
      'import importlib.util, json, sys',
      `spec = importlib.util.spec_from_file_location("stratix_dispatch", ${JSON.stringify(DISPATCH_SCRIPT)})`,
      'dispatch = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(dispatch)',
      'out = [dispatch.find_git_status_porcelain_commands([command]) for command in json.loads(sys.argv[1])]',
      'print(json.dumps(out, ensure_ascii=False))',
    ].join('\n');
    const commands = VECTORS.map(([command]) => command);
    const result = spawnSync('python3', ['-c', harness, JSON.stringify(commands)], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(result.status).toBe(0);
    const pythonSide = JSON.parse(result.stdout) as string[][];
    const tsSide = commands.map((command) => detectVerificationCommandLints([command]).map((lint) => lint.command));
    expect(pythonSide).toEqual(tsSide);
    // 比对面非空：真机事故命令两侧都命中、字面量两侧都不命中（否则「相等」是空对空）。
    expect(tsSide[0]).toEqual([DEAD_TASK_COMMAND]);
    expect(tsSide[VECTORS.findIndex(([command]) => command === 'echo "git status --porcelain"')]).toEqual([]);
  });

  it('成因文案同源：TS 的 GIT_STATUS_PORCELAIN_NOTE 与 Python 的 _GIT_STATUS_PORCELAIN_NOTE 逐字相等', () => {
    // why 从源文件里抠：抄一份字面量当期望值 = 用断言验证断言（两侧都漂了用例照样绿）。
    const tsSource = readFileSync(CONTRACT_CONSISTENCY_SOURCE, 'utf8');
    const tsNoteMatch = tsSource.match(/const GIT_STATUS_PORCELAIN_NOTE =\s*'([^']*)'\s*\+ '([^']*)';/);
    expect(tsNoteMatch).not.toBeNull();
    const tsNote = `${tsNoteMatch![1]}${tsNoteMatch![2]}`;
    const pythonSource = readFileSync(DISPATCH_SCRIPT, 'utf8');
    const pyNoteMatch = pythonSource.match(/_GIT_STATUS_PORCELAIN_NOTE = \(\s*"([^"]*)"\s*"([^"]*)"\s*\)/);
    expect(pyNoteMatch).not.toBeNull();
    expect(`${pyNoteMatch![1]}${pyNoteMatch![2]}`).toBe(tsNote);
    expect(tsNote).toContain('只看未提交改动');
  });
});
