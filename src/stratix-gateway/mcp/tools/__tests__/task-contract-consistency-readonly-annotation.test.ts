/**
 * 文件职责：**合同预检的「只读标注」降噪 R3** 契约测试
 *   （@since task_1798274844503_91 · mission_1798268895840_94）。
 *
 * 事故原型（2026-12-26 task_1798268852485_80，纯报告盘点单）：
 *   SPEC 的「干活位置」列全是**只读引用**（X 仓 docs/DEMO-MODE.md、world 仓
 *   src/world/objects/ 等），合同 allowedPaths=reports/ 完全正确（零代码单本来
 *   就**不该**动那些文件）—— 派单预检却产出 **7 条 declared_path 告警**并称
 *   「合同自相矛盾（要求动却禁改）」。告警每单必响＝噪音，且会误导派单方
 *   **错误扩域**。
 *
 * 钉死四件事（缺一不可）：
 *   ① **修复方向**：肯定句里的**修饰性只读标注**（只读 / 只引用 / 禁碰 / 禁改 /
 *      read-only …）管辖的路径**不进** declared_path 触点集；
 *   ② **跨行作用域**：只读标注写在**清单头**时，它引入的那串清单项也在作用域内
 *      （实测根因之一：子句按 \n 切分后标记作用域断了）；
 *   ③ **降噪降什么看得见**：被只读标注降下来的路径进 `readReferences` 并带
 *      `readonlyAnnotation` 标记（「这条为什么没报」答得上来）；
 *   ④ **防误杀（不许降过头）**：**显式写**落点（写标记在路径之前 / 紧跟其后）
 *      仍然进 declared_path、仍然产矛盾告警；清单头的**兄弟条目**不被作用域吞掉。
 *
 * why ①②③④ 必须**一起**钉：只钉①② ⇒ 真漏列被吞（降噪降过头）没人发现；
 *   只钉④ ⇒ 误报照旧（警报疲劳 + 诱导派单方扩写域）；只钉①③ ⇒ 降噪变成
 *   「悄悄少报」。
 *
 * 既有各档的**对外语义一字未动**（红线 / 引文 / 纯读引用 / 写域声明）——
 *   它们的回归在同目录的兄弟套件里：
 *   `task-contract-consistency-read-intent.test.ts`、
 *   `task-contract-consistency-negative-prohibition.test.ts`、
 *   `task-contract-consistency-citation-intent.test.ts`、
 *   `task-contract-consistency-readonly-reference.test.ts`、
 *   `task-contract-consistency-noise-reduction.test.ts`。
 *
 * 仓视图是**夹具**（不出仓、不 spawn git）：本模块是纯判定层，仓内容的取数由
 * task.ts 的 git 视图提供（受理路径上的真身）。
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

describe('① 事故原型重放（task_1798268852485_80 纯报告单）= 零误报告警', () => {
  // 真实 SPEC 题面形态（浓缩）：「干活位置」列全是**只读引用**；合同面
  //   allowedPaths=reports（零代码单的产出落点）、forbiddenPaths=src/packages/
  //   scripts/docs（源码与文档一个字都不许动）。
  const requirementTexts = [
    '# 演示模式现状盘点与 M1 范围定义（纯报告）\n'
      + '## 目标\n'
      + 'docs/DEMO-MODE.md（2026-12-04 草案）的 §2 七冲击点清单已落后代码现实。\n'
      + '已知事实：task-building.ts 头注释明示「status 不再生成建筑三态」。\n'
      + '## 干活位置\n'
      + '- **只写**：reports/demo/demo-mode-inventory-2026-12-26.md、'
      + 'reports/weak-model/<任务号>.md。\n'
      + '- **读源码（全部只读）**：\n'
      + '  - world 共享检出 src/world/objects/（replay-*、task-building.ts）、'
      + 'src/hud/panels/、scripts/demo-mode-m0-evidence.mjs。\n'
      + '  - 主仓 docs/DEMO-MODE.md、docs/DEMO-PLAN.md、docs/UBIQUITOUS-LANGUAGE.md'
      + '（术语纪律：先读它，报告用标准术语）。\n'
      + '## 验收\n'
      + 'bash /home/hotjp/.openclaw/workspace/tmp/verify-demo-inventory.sh\n',
  ];
  const repo = makeRepoView({
    'docs/DEMO-PLAN.md': '# 演示计划',
    'docs/UBIQUITOUS-LANGUAGE.md': '# 术语表',
    'packages/contracts/src/world/task-building.ts': 'export const TASK = 1;',
    'src/stratix-gateway/mcp/tools/contract-consistency.ts': 'export const PREFLIGHT = 1;',
  });
  const gap = findContractAcceptanceGaps({
    verificationCommands: ['bash /home/hotjp/.openclaw/workspace/tmp/verify-demo-inventory.sh'],
    requirementTexts,
    repo,
    allowedPaths: ['reports'],
    forbiddenPaths: ['src', 'packages', 'scripts', 'docs'],
  });
  const reads = gap.readReferences.map((entry) => entry.token);

  it('★ 零误报告警（旧口径这里产出 7 条 declared_path 告警）', () => {
    expect(gap.uncovered).toEqual([]);
    expect(gap.forbiddenConflicts).toEqual([]);
    expect(gap.suggestedAllowedPaths).toEqual([]);
    const warning = formatContractAcceptanceWarning(gap);
    expect(warning).not.toContain('补合同建议');
    expect(warning).not.toContain('合同自相矛盾');
  });

  it('★ 只读引用逐条落 readReferences（降噪降了什么看得见）', () => {
    for (const token of [
      'docs/DEMO-MODE.md',
      'docs/DEMO-PLAN.md',
      'docs/UBIQUITOUS-LANGUAGE.md',
      'src/world/objects',
      'src/hud/panels',
      'scripts/demo-mode-m0-evidence.mjs',
      // 裸路径词：readReferences 记的是**路径词**本身（仓内唯一同名文件的解析
      //   发生在强制触点那一层）⇒ 这里留痕的是 task-building.ts。
      'task-building.ts',
    ]) {
      expect(reads).toContain(token);
    }
  });

  it('★ 合同内的交付落点（reports/**）仍是写落点（降噪不许吞真落点）', () => {
    const writes = extractDeclaredPathTokens(requirementTexts).map((entry) => entry.token);
    expect(writes).toContain('reports/demo/demo-mode-inventory-2026-12-26.md');
    expect(gap.uncovered.map((entry) => entry.path)).not.toContain(
      'reports/demo/demo-mode-inventory-2026-12-26.md',
    );
  });
});

describe('② 肯定句里的修饰性只读标注 = 不进 declared_path', () => {
  const writesOf = (text: string): string[] =>
    extractDeclaredPathTokens([text]).map((entry) => entry.token);
  const readsOf = (text: string): string[] =>
    extractDeclaredReadReferences([text]).map((entry) => entry.token);

  it('★ 行内只读标注：「（只读引用）」修饰的路径不是落点', () => {
    const text = '干活位置：X 仓 docs/DEMO-MODE.md（只读引用）。';
    expect(writesOf(text)).toEqual([]);
    expect(readsOf(text)).toEqual(['docs/DEMO-MODE.md']);
  });

  it('★ 行内禁改标注：「（禁碰，只引用）」修饰的路径不是落点', () => {
    const text = '干活位置：src/world/objects（禁碰，只引用）。';
    expect(writesOf(text)).toEqual([]);
    expect(readsOf(text)).toEqual(['src/world/objects']);
  });

  it('★ 英文只读标注：`read-only reference` 修饰的路径不是落点', () => {
    const text = 'working scope: src/world/objects (read-only reference)';
    expect(writesOf(text)).toEqual([]);
    expect(readsOf(text)).toEqual(['src/world/objects']);
  });

  it('★ 清单头跨行：只读标注管辖它引入的那串清单项', () => {
    // 根因之一：子句按 \n 切分 ⇒ 清单头的标注作用域原本断掉 ⇒ 整串清单回落成
    //   「默认写落点」。
    const text =
      '## 干活位置\n'
      + '- **读源码（全部只读）**：\n'
      + '  - src/world/objects/、src/hud/panels/。\n';
    expect(writesOf(text)).toEqual([]);
    expect(readsOf(text)).toEqual(['src/world/objects', 'src/hud/panels']);
  });

  it('★ 只读标注带 readonlyAnnotation 标记留痕（降噪降了什么可核对）', () => {
    const entries = extractDeclaredReadReferences(['docs/DEMO-MODE.md（只读引用）']);
    expect(entries).toHaveLength(1);
    expect(entries[0].readonlyAnnotation).toBe(true);
  });

  it('★ 只读标注作用域不越界到兄弟条目（同级下一条不在作用域内）', () => {
    const text =
      '- **读源码（全部只读）**：\n'
      + '  - src/world/objects。\n'
      + '- **改**：src/app/services/target.ts。\n';
    const writes = writesOf(text);
    expect(writes).toContain('src/app/services/target.ts');
    expect(writes).not.toContain('src/world/objects');
  });
});

describe('③ 防误杀：真漏列仍然告警（降噪不许降过头）', () => {
  const repo = makeRepoView({
    'src/app/services/target.ts': 'export const TARGET = 1;',
    'src/app/services/legacy.ts': 'export const LEGACY = 1;',
  });

  it('★ 显式写落点（写标记在路径之前）照旧进 declared_path', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: ['改 src/app/services/target.ts 的判定段。'],
      repo,
      allowedPaths: ['reports'],
      forbiddenPaths: ['src/app/services'],
    });
    expect(gap.uncovered.map((entry) => entry.path)).toContain('src/app/services/target.ts');
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).toContain(
      'src/app/services/target.ts',
    );
  });

  it('★ 后置写动词（路径 + 「要改」）照旧进 declared_path', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: ['落点：src/app/services/target.ts 要改。'],
      repo,
      allowedPaths: ['reports'],
      forbiddenPaths: ['src/app/services'],
    });
    expect(gap.uncovered.map((entry) => entry.path)).toContain('src/app/services/target.ts');
  });

  it('★ 同一路径既在只读清单里、又被显式点名要改 ⇒ 仍然告警（只读标注不许吞真落点）', () => {
    const requirementTexts = [
      '## 干活位置\n'
        + '- **只写**：src/app/services/target.ts。\n'
        + '- **读源码（全部只读）**：\n'
        + '  - src/app/services/target.ts、src/app/services/legacy.ts。\n',
    ];
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts,
      repo,
      allowedPaths: ['reports'],
      forbiddenPaths: ['src/app/services'],
    });
    const uncovered = gap.uncovered.map((entry) => entry.path);
    expect(uncovered).toContain('src/app/services/target.ts');
    expect(gap.forbiddenConflicts.map((entry) => entry.path)).toContain(
      'src/app/services/target.ts',
    );
    // 同清单里的**纯**只读引用不进差集。
    expect(uncovered).not.toContain('src/app/services/legacy.ts');
  });

  it('★ 无任何标注的真落点照旧进 declared_path（默认落点不被降掉）', () => {
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: ['src/app/services/target.ts 的判定段要动。'],
      repo,
      allowedPaths: ['reports'],
      forbiddenPaths: ['src/app/services'],
    });
    expect(gap.uncovered.map((entry) => entry.path)).toContain('src/app/services/target.ts');
  });

  it('★ 落点声明（「落点：X」）照旧进 declared_path（只读标注不许吞真落点）', () => {
    // 「落点：X」是写意图的明证 —— 即使同一文件也出现在只读清单里，仍然要告警。
    const requirementTexts = [
      '## 干活位置\n'
        + '- **读源码（全部只读）**：\n'
        + '  - src/app/services/target.ts、src/app/services/legacy.ts。\n'
        + '- 落点：src/app/services/target.ts 的判定段。\n',
    ];
    const gap = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts,
      repo,
      allowedPaths: ['reports'],
      forbiddenPaths: ['src/app/services'],
    });
    const uncovered = gap.uncovered.map((entry) => entry.path);
    expect(uncovered).toContain('src/app/services/target.ts');
    expect(uncovered).not.toContain('src/app/services/legacy.ts');
  });

  it('★ 既有各档对外语义零变化：红线 / 引文 / 纯读引用仍各归各档', () => {
    // 红线档：仍带 redline 标记，仍不进补写域建议。
    const redline = extractDeclaredReadReferences(['不要改 `src/app/services/target.ts`']);
    expect(redline[0].redline).toBe(true);
    expect(redline[0].readonlyAnnotation).toBeUndefined();
    // 纯读引用档：仍是无标记的普通读引用。
    const plain = extractDeclaredReadReferences(['先读 src/app/services/legacy.ts']);
    expect(plain[0].readonlyAnnotation).toBeUndefined();
    expect(plain[0].redline).toBeUndefined();
  });
});
