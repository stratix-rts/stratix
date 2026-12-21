/**
 * 文件职责：**合同↔验收一致性预检**的「读意图降噪 R1」契约测试
 *   （必读清单 / 裸读补口 + import_closure / test_impact 影响面降提示面）。
 *
 * 钉死四件事（缺一不可）：
 *   ① **纯调研单重放 = 零误报告警**：实证 task_1797854243999_10
 *      （mission_1797836469395_41，纯调研单）的 SPEC「必读清单」整串判**读来源**
 *      ⇒ 零自相矛盾告警、零补合同建议，读引用进 `readReferences`；
 *   ② **最长匹配纪律**：「必读」整词优先于内嵌的「读」、**不双算**
 *      （否则「必读清单」要么被降级成只向前的「读」、要么多发一个标记）；
 *   ③ **写语义不被吞**：「先读 A，改 B」里 B 仍是写落点（红线不动）；
 *   ④ **影响面只进 advisory**：`import_closure` / `test_impact` 是「会被波及」的
 *      文件，**不是**写目标 ⇒ 不进 uncovered / forbiddenConflicts /
 *      suggestedAllowedPaths；但必须**看得见**（能回答「这条为什么没报」）。
 *
 * why ①②③④ 必须**一起**钉：只钉① ⇒ 降噪降过头（真漏列被吞）没人发现；
 *   只钉②③ ⇒ 误报照旧（警报疲劳 + 派单方被诱导错误扩写域）；
 *   只钉①④ ⇒ 影响面变成「悄悄少报」（降噪降了什么没人答得上来）。
 *
 * 历史真实漏列三例（adapters/dsh.ts / 零残留验收 4 文件 / 真机证据目录）的
 * 回归在**同目录**的 `task-contract-consistency-noise-reduction.test.ts`
 * ② 组（降噪不许降过头 ⇒ 不许把真漏列一起吞掉）—— 本文件只补本轮新增口径。
 *
 * 仓视图是**夹具**（不出仓、不 spawn git）：本模块是纯判定层，仓内容的取数由
 *   task.ts 的 git 视图提供（受理路径上的真身）。
 */

import {
  extractDeclaredPathTokens,
  extractDeclaredReadReferences,
  findContractAcceptanceGaps,
  formatContractAcceptanceWarning,
  type ContractAcceptanceRepoView,
} from '../contract-consistency';

/** 夹具仓视图：文件清单 + 内容表（grep = 内容含任一字面量）。 */
function makeRepoView(contents: Record<string, string>): ContractAcceptanceRepoView {
  const entries = Object.entries(contents);
  return {
    files: entries.map(([file]) => file),
    grep(literals: readonly string[]): readonly string[] {
      return entries
        .filter(([, content]) => literals.some((literal) => content.includes(literal)))
        .map(([file]) => file);
    },
    read(file: string): string | null {
      return contents[file] ?? null;
    },
  };
}

describe('① 纯调研单 SPEC 重放（必读清单）= 零误报告警', () => {
  // 实证 task_1797854243999_10（mission_1797836469395_41，纯调研单）的题面形态：
  //   SPEC 正文点名「必读清单」（十个文件），合同的 forbiddenPaths = src/**、packages/**。
  //   旧口径：「必读」不在只读标记表、裸「读」不是任何标记 ⇒ 整串清单被判
  //   declared_path「必须写」⇒ 连带 27 条 import_closure / test_impact 影响面
  //   全被报成「验收蕴含必须动但合同没覆盖 / 合同自相矛盾」⇒ 噪音盖住真缺陷。
  const requirementTexts = [
    '# WorkBuddy 车道兼容 R1 调研（task_1797854243999_10 · mission_1797836469395_41）\n'
      + '## 0. 目标\n'
      + '只调研、不改代码：产出兼容性结论。\n'
      + '## 1. 必读清单：adapters/custom.ts、capability-registry.ts、claude.ts、manifest.ts、'
      + 'claude-mcp-client.ts、src/core/custom-agent.ts、packages/contracts/src/core/types.ts、'
      + 'docs/UBIQUITOUS-LANGUAGE.md、docs/AGENT-COMPAT.md、docs/AGENT-MATRIX.md。\n'
      + '## 2. 交付\n'
      + '产出 reports/weak-model/task_1797854243999_10.md（兼容性矩阵与结论）。',
  ];
  // 合同面：allowedPaths **只有** reports/**（调研单的产出落点），
  //   forbiddenPaths = src/**、packages/**（源码与契约包一个字都不许动）。
  const allowedPaths = ['reports/**'];
  const forbiddenPaths = ['src/**', 'packages/**'];
  const verificationCommands = ['npm run -s typecheck'];
  const repo = makeRepoView({
    'src/app/services/cli-transport/adapters/custom.ts': 'export const custom = 1;',
    'src/app/services/cli-transport/adapters/capability-registry.ts': 'export const registry = 1;',
    'src/app/services/cli-transport/adapters/claude.ts': 'export const claude = 1;',
    'src/app/services/cli-transport/adapters/manifest.ts': 'export const manifest = 1;',
    'src/app/services/cli-transport/adapters/claude-mcp-client.ts': 'export const mcp = 1;',
    'src/core/custom-agent.ts': 'export const customAgent = 1;',
    'packages/contracts/src/core/types.ts': 'export type Contract = unknown;',
    'docs/UBIQUITOUS-LANGUAGE.md': '# 术语表',
    'docs/AGENT-COMPAT.md': '# 兼容矩阵',
    'docs/AGENT-MATRIX.md': '# 车矩阵',
  });

  const gap = findContractAcceptanceGaps({
    verificationCommands,
    requirementTexts,
    repo,
    allowedPaths,
    forbiddenPaths,
  });
  const reads = gap.readReferences.map((entry) => entry.token);

  it('零自相矛盾、零补合同建议（只读引用不再被当成必须写）', () => {
    expect(gap.uncovered).toEqual([]);
    expect(gap.forbiddenConflicts).toEqual([]);
    expect(gap.suggestedAllowedPaths).toEqual([]);
    const warning = formatContractAcceptanceWarning(gap);
    expect(warning).not.toContain('补合同建议');
    expect(warning).not.toContain('合同自相矛盾');
  });

  it('「必读清单」十个文件全部落 readReferences（降噪降了什么看得见）', () => {
    for (const token of [
      'adapters/custom.ts',
      'capability-registry.ts',
      'claude.ts',
      'manifest.ts',
      'claude-mcp-client.ts',
      'src/core/custom-agent.ts',
      'packages/contracts/src/core/types.ts',
      'docs/UBIQUITOUS-LANGUAGE.md',
      'docs/AGENT-COMPAT.md',
      'docs/AGENT-MATRIX.md',
    ]) {
      expect(reads).toContain(token);
    }
  });

  it('只读清单不产生任何强制触点（连坐源头就没了 ⇒ 27 条影响面不会复活）', () => {
    expect(gap.touchPoints).toEqual([]);
    expect(gap.impactAdvisories).toEqual([]);
  });

  it('合同内的交付落点（reports/**）仍被认成写落点（降噪不许吞真落点）', () => {
    // reports/weak-model/... 落在 allowedPaths（reports/**）里 ⇒ 不进差集。
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain(
      'reports/weak-model/task_1797854243999_10.md',
    );
    // 但它在写语义那一摞里（不是纯读引用）。
    const writes = extractDeclaredPathTokens(requirementTexts).map((entry) => entry.token);
    expect(writes).toContain('reports/weak-model/task_1797854243999_10.md');
  });
});

describe('② 读意图判定补口（必读整词优先 / 裸读只向前）', () => {
  const writesOf = (text: string): string[] =>
    extractDeclaredPathTokens([text]).map((entry) => entry.token);
  const readsOf = (text: string): string[] =>
    extractDeclaredReadReferences([text]).map((entry) => entry.token);

  it('「必读清单：X、Y」整串判读来源', () => {
    const text = '必读清单：src/app/services/cli-transport/adapters/custom.ts、'
      + 'src/app/services/cli-transport/adapters/manifest.ts。';
    expect(writesOf(text)).toEqual([]);
    expect(readsOf(text)).toEqual([
      'src/app/services/cli-transport/adapters/custom.ts',
      'src/app/services/cli-transport/adapters/manifest.ts',
    ]);
  });

  it('★ 最长匹配：「必读」整词优先于内嵌的「读」（后向也生效 ⇒ 证明不是裸「读」）', () => {
    // 若只认内嵌的裸「读」（只向前），路径**之前**的「必读」不会回头判读 ⇒ 落点会被判写。
    const text = 'src/app/services/cli-transport/adapters/custom.ts 必读';
    expect(writesOf(text)).toEqual([]);
    expect(readsOf(text)).toEqual(['src/app/services/cli-transport/adapters/custom.ts']);
  });

  it('★ 不双算：「必读」只发一个标记（不因内嵌「读」再发一个只向前的）', () => {
    // 「必读清单」后面紧跟清单：若「必读」与「读」各发一个标记，清单里**第一项**
    //   会落到「必读」（双向）与「读」（只向前）两个标记的交界处 —— 判定结果必须
    //   仍是「读」（不是写、也不是被降级）。这里钉住判定结果 + 清单整串一致。
    const text = '必读清单：src/a/custom.ts、src/b/manifest.ts、src/c/claude.ts。';
    expect(writesOf(text)).toEqual([]);
    expect(readsOf(text)).toEqual([
      'src/a/custom.ts',
      'src/b/manifest.ts',
      'src/c/claude.ts',
    ]);
  });

  it('裸「读」只向前作用（路径之后的裸「读」不回头判读）', () => {
    expect(readsOf('读 src/app/services/cli-transport/adapters/custom.ts')).toEqual([
      'src/app/services/cli-transport/adapters/custom.ts',
    ]);
    // 只向前 ⇒ 路径**之前**没有标记时，路径后的裸「读」不回头把它判成读引用。
    expect(readsOf('src/app/services/cli-transport/adapters/custom.ts 读')).toEqual([]);
  });

  it('★ 写语义不被吞：「先读 A，改 B」里 B 仍是写落点', () => {
    const text = '先读 src/app/services/cli-transport/adapters/custom.ts，'
      + '改 src/app/services/cli-transport/adapters/manifest.ts。';
    const writes = writesOf(text);
    expect(writes).toContain('src/app/services/cli-transport/adapters/manifest.ts');
    expect(writes).not.toContain('src/app/services/cli-transport/adapters/custom.ts');
    expect(readsOf(text)).toContain('src/app/services/cli-transport/adapters/custom.ts');
  });
});

describe('③ 影响面降提示面（import_closure / test_impact 只进 advisory）', () => {
  // 夹具：一条**真漏列**（种子 declared_path，合同没覆盖且落在 forbiddenPaths 内）
  //   + 它的两条影响面（一个真的 import 它的文件、一个引用它的测试文件）。
  const seed = 'src/app/services/dsh-adapter.ts';
  const consumer = 'src/app/services/consumer.ts';
  const impacted = 'src/app/services/dsh-adapter.test.ts';
  const repo = makeRepoView({
    [seed]: 'export const DSH = 1;',
    // 真的 import 了种子（模块说明符以种子模块路径结尾 ⇒ import_closure 命中）。
    [consumer]: "import { DSH } from '@/app/services/dsh-adapter';",
    // 真的引用了种子模块（测试文件 ⇒ test_impact 命中）。
    [impacted]: "import { DSH } from './dsh-adapter';",
  });
  const requirementTexts = ['改 src/app/services/dsh-adapter.ts 落地。'];
  const gap = findContractAcceptanceGaps({
    verificationCommands: ['npm run -s typecheck'],
    requirementTexts,
    repo,
    allowedPaths: ['reports/weak-model'],
    forbiddenPaths: ['src/app/services'],
  });
  const uncovered = gap.uncovered.map((entry) => entry.path);
  const advisories = gap.impactAdvisories.map((entry) => entry.path);

  it('真漏列（种子）照旧被抓到（降噪不许降过头）', () => {
    expect(uncovered).toContain(seed);
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).toContain(seed);
  });

  it('影响面不进 uncovered / forbiddenConflicts / suggestedAllowedPaths', () => {
    expect(uncovered).not.toContain(consumer);
    expect(uncovered).not.toContain(impacted);
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).not.toContain(consumer);
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).not.toContain(impacted);
    expect(gap.suggestedAllowedPaths).not.toContain(consumer);
    expect(gap.suggestedAllowedPaths).not.toContain(impacted);
  });

  it('影响面只进 advisory 字段（成因分得清）', () => {
    expect(advisories).toContain(consumer);
    expect(advisories).toContain(impacted);
    const kinds = new Map(gap.impactAdvisories.map((entry) => [entry.path, entry.kind]));
    expect(kinds.get(consumer)).toBe('import_closure');
    expect(kinds.get(impacted)).toBe('test_impact');
    for (const advisory of gap.impactAdvisories) {
      expect(advisory.reason.length).toBeGreaterThan(0);
    }
  });

  it('★ 警告文本能回答「这条为什么没报」（信息段逐条点名 + 说明不进差集）', () => {
    const warning = formatContractAcceptanceWarning(gap);
    expect(warning).toContain('影响面');
    expect(warning).toContain('不进差集');
    expect(warning).toContain(consumer);
    expect(warning).toContain(impacted);
    // 影响面**不得**出现在差集逐条名单里（那才是「报」出去的地方）。
    expect(warning).not.toContain(`· ${consumer}（成因`);
    expect(warning).not.toContain(`· ${impacted}（成因`);
    // 红线矛盾那一行只点真漏列，不带影响面。
    const conflictLine = warning
      .split('\n')
      .find((line) => line.includes('合同自相矛盾'));
    expect(conflictLine).toBeDefined();
    expect(conflictLine).not.toContain(consumer);
    expect(conflictLine).not.toContain(impacted);
  });

  it('已被合同覆盖的影响面不进 advisory（没人关心的不占位）', () => {
    const covered = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts,
      repo,
      allowedPaths: ['src/app/services/consumer.ts', 'reports/weak-model'],
      forbiddenPaths: [],
    });
    expect(covered.impactAdvisories.map((entry) => entry.path)).not.toContain(consumer);
  });
});
