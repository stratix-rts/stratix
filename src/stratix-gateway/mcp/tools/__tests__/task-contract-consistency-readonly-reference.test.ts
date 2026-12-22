/**
 * 文件职责：**合同预检的只读引用放行 + 正则不拆假路径 + prose 引用降档**契约测试
 *   （m17 SPEC · task_1797926196239_11）。
 *
 * 钉死三件事（缺一不可）：
 *   ① **三态契约**（派单入口的判定面）：
 *      · 只读引用**不拦**（跑测试 / 跑检查只需要读 ⇒ 只读回归目录不必进写域；
 *        实证 S1 派单三次 + m18 派单一次：硬塞进写域 = 污染最小写域，
 *        验收命令被迫收缩到写域内单文件，目录级回归退回父会话收割跑）；
 *      · 写形状**仍拦**（命令往仓里写的落点：重定向 / tee / mkdir / touch /
 *        cp|mv 的目标 —— worker 无权写 ⇒ 命令注定失败）；
 *      · 正则**不拆假路径**（`--testPathPatterns "a|b"` 的旗标值按整体处理）。
 *   ② **prose 引用降档**（m18 r4 实证 · task_1797895777786_15）：SPEC 背景段的
 *      只读证据引用（案例文件）、开工先读清单、禁改声明原文里的路径 ⇒
 *      **不告警、不进补写域建议**（照建议做会制造跨车道冲突：建议指向另一条
 *      在途单正在改的文件）。
 *   ③ **降噪不许降过头**：真写落点照常进差集 / 补合同建议（历史真实漏列三例的
 *      回归由兄弟套件 `task-contract-consistency-noise-reduction.test.ts` ② 组钉住）。
 *
 * 仓视图是**夹具**（不出仓、不 spawn git）：本模块是纯判定层，仓内容的取数由
 *   task.ts 的 git 视图提供（受理路径上的真身）。
 */

import {
  extractDeclaredPathTokens,
  extractDeclaredReadReferences,
  extractVerificationReferences,
  findContractAcceptanceGaps,
  findContractMismatchFindings,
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

describe('① 三态契约：只读引用不拦 / 写形状仍拦 / 正则不拆假路径', () => {
  const ALLOWED = ['src/app', 'reports/weak-model'];

  it('★ 只读引用不拦：jest 引用合同外的测试目录 ⇒ 零越界（放行）', () => {
    // 事故原型（task_1797527722434_1 的命令原样）：jest 只**读**那份测试文件 ⇒
    //   不要求它进写域（进写域 = 污染最小写域）。
    const command =
      'npx jest src/app/__tests__/… src/stratix-gateway/api/routes/__tests__/team-previews.test.ts --silent';
    expect(findContractMismatchFindings([command], ALLOWED)).toEqual([]);
    // 形状留痕：读形状可见（「为什么这条没报」答得上来）。
    expect(extractVerificationReferences(command)).toEqual([
      { path: 'src/app/__tests__/…', shape: 'read' },
      { path: 'src/stratix-gateway/api/routes/__tests__/team-previews.test.ts', shape: 'read' },
    ]);
  });

  it('★ 写形状仍拦：命令往仓里写的落点必须进写域', () => {
    const cases: readonly [string, string][] = [
      ['npx jest src/app/__tests__/x.test.ts > reports/release/out.json', 'reports/release/out.json'],
      ['tee reports/release/out.json < src/app/a.ts', 'reports/release/out.json'],
      ['mkdir -p reports/release/dir', 'reports/release/dir'],
      ['touch src/other/a.ts', 'src/other/a.ts'],
      ['cp /tmp/x src/other/b.ts', 'src/other/b.ts'],
      ['mv src/other/c.ts src/other/d.ts', 'src/other/d.ts'],
    ];
    for (const [command, path] of cases) {
      expect(findContractMismatchFindings([command], ALLOWED).map((f) => f.path)).toEqual([path]);
    }
  });

  it('★ 写落点在合同内 ⇒ 放行（零命中）', () => {
    expect(findContractMismatchFindings(
      ['npx jest src/app/__tests__/x.test.ts > reports/weak-model/out.json'],
      ALLOWED,
    )).toEqual([]);
  });

  it('★ 输入重定向（<）是**读** ⇒ 不是落点（源文件不需要写权限）', () => {
    expect(findContractMismatchFindings(
      ['tee reports/weak-model/out.json < src/other/a.ts'],
      ALLOWED,
    )).toEqual([]);
  });

  it('★ 正则不拆假路径：旗标值按**整体**处理（不拆成两条、不当怪路径）', () => {
    // ① 旗标值整条不抽（--testPathPatterns 是取值型旗标）。
    expect(extractVerificationReferences(
      'npx jest --testPathPatterns "src/a.test.ts|src/b.test.ts"',
    )).toEqual([]);
    // ② 整条正则也不被当成一条「怪路径」报进越界名单。
    expect(findContractMismatchFindings(
      ['npx jest --testPathPatterns "src/a.test.ts|src/b.test.ts"'],
      ALLOWED,
    )).toEqual([]);
    // ③ --testMatch 同理（通配值不是位置参数）。
    expect(extractVerificationReferences(
      'npx jest --testMatch "*.test.ts" src/app/__tests__/x.test.ts',
    )).toEqual([{ path: 'src/app/__tests__/x.test.ts', shape: 'read' }]);
  });

  it('★ 正则不拆假路径：正文里的正则串不产生半截假路径', () => {
    const writes = extractDeclaredPathTokens([
      '回归命令：`npx jest --testPathPatterns "src/a.test.ts|src/b.test.ts"` 0 红。',
    ]).map((entry) => entry.token);
    expect(writes).not.toContain('src/a.test.ts');
    expect(writes).not.toContain('src/b.test.ts');
  });
});

describe('② m18 r4 三例 prose 引用重放 = 不告警、不进补写域建议', () => {
  // m18 派单（task_1797895777786_15）的三段 prose 形态：
  //   ① 背景段的**只读证据引用**（案例文件）；
  //   ② **开工先读清单**；
  //   ③ **禁改声明原文**（长清单 + 尾部的「禁改」）。
  const repo = makeRepoView({
    'src/app/services/task-delivery-node.ts': 'export const INJECT = 1;',
    'src/app/services/delivery-gate-service.ts': 'export const GATE = 1;',
    'docs/MCP-SPEC.md': '# MCP 契约',
    'docs/AGENT-COMPAT.md': '# 兼容面',
    'package.json': '{"name":"stratix"}',
    'package-lock.json': '{"lockfileVersion":3}',
  });
  const allowedPaths = ['src/app/services/task-delivery-node.ts', 'reports/weak-model'];
  const forbiddenPaths = ['src/app/services/delivery-gate-service.ts', 'docs', 'package.json'];

  const requirementTexts = [
    '## 背景（实证必读）\n'
      + '- 实证案例（真机，2026-12-22）：只读证据引用（案例文件 '
      + '`src/app/services/task-delivery-node.ts` 的合同命令循环 ~:853）。\n'
      + '- 开工先读清单：`src/app/services/task-delivery-node.ts` 全文、'
      + '`docs/MCP-SPEC.md` 相关节。\n'
      + '- 禁改声明原文：`src/app/services/delivery-gate-service.ts`、`docs/MCP-SPEC.md`、'
      + '`docs/AGENT-COMPAT.md`、`package.json`、`package-lock.json` 禁改。\n',
  ];

  const gap = findContractAcceptanceGaps({
    verificationCommands: ['npm run -s typecheck'],
    requirementTexts,
    repo,
    allowedPaths,
    forbiddenPaths,
  });
  const uncovered = gap.uncovered.map((entry) => entry.path);
  const warning = formatContractAcceptanceWarning(gap);

  it('★ 零差集：三例 prose 引用都不进强制触点', () => {
    expect(uncovered).toEqual([]);
    expect(gap.forbiddenConflicts).toEqual([]);
    expect(gap.touchPoints).toEqual([]);
  });

  it('★ 零补合同建议（建议指向的是另一条在途单正在改的文件 ⇒ 制造跨车道冲突）', () => {
    expect(gap.suggestedAllowedPaths).toEqual([]);
    expect(warning).not.toContain('补合同建议');
    expect(warning).not.toContain('package.json');
    expect(warning).not.toContain('delivery-gate-service.ts');
  });

  it('禁改声明里的路径**绝不**进补写域建议（红线不放宽、也不当落点）', () => {
    for (const forbidden of [
      'src/app/services/delivery-gate-service.ts',
      'docs/MCP-SPEC.md',
      'docs/AGENT-COMPAT.md',
      'package.json',
      'package-lock.json',
    ]) {
      expect(gap.suggestedAllowedPaths).not.toContain(forbidden);
      expect(uncovered).not.toContain(forbidden);
    }
  });

  it('降噪掉的引用**看得见**（案例引用 / 先读清单进 readReferences）', () => {
    const reads = gap.readReferences.map((entry) => entry.token);
    expect(reads).toContain('src/app/services/task-delivery-node.ts');
    expect(reads).toContain('docs/MCP-SPEC.md');
  });

  it('禁改声明里的路径带**红线标记**留痕（可核对「这条是禁改的」）', () => {
    const entries = extractDeclaredReadReferences(requirementTexts);
    const redline = entries.find((entry) => entry.token === 'package.json');
    expect(redline?.redline).toBe(true);
    // 禁改声明里的路径**不进**写落点那一摞。
    expect(extractDeclaredPathTokens(requirementTexts).map((entry) => entry.token))
      .not.toContain('package.json');
  });

  it('否定语义（验收不依赖 X）也是读引用（不必动 ⇒ 不是落点）', () => {
    const writes = extractDeclaredPathTokens([
      '验收不依赖 `src/app/services/task-delivery-node.ts` 的改动。',
    ]).map((entry) => entry.token);
    expect(writes).toEqual([]);
    expect(extractDeclaredReadReferences([
      '验收不依赖 `src/app/services/task-delivery-node.ts` 的改动。',
    ]).map((entry) => entry.token)).toContain('src/app/services/task-delivery-node.ts');
  });

  it('★ 降噪不许降过头：同一段正文里的**真写落点**照常进差集 / 建议', () => {
    const mixed = findContractAcceptanceGaps({
      verificationCommands: ['npm run -s typecheck'],
      requirementTexts: [
        '禁改声明原文：`package.json` 禁改。\n'
          + '产出 `reports/weak-model/task_1797926196239_11.md`（自报模型与轮数）。\n',
      ],
      repo: makeRepoView({
        'package.json': '{"name":"stratix"}',
        'reports/weak-model/task_1797926196239_11.md': '# 自报',
      }),
      allowedPaths: ['src/app'],
      forbiddenPaths: [],
    });
    expect(mixed.suggestedAllowedPaths).toContain(
      'reports/weak-model/task_1797926196239_11.md',
    );
    expect(mixed.suggestedAllowedPaths).not.toContain('package.json');
  });
});
